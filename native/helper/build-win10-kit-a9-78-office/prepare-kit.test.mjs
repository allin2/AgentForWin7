import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractZip, getZipEntry, readZipEntries, writeDeterministicZip } from '../../../scripts/release/zip-utils.mjs';
import { hash, officeLock, profileId, revision, sourceCommit, stager, verifyKit } from './prepare-kit.mjs';
import { verifyReturns } from './verify-return.mjs';
import { syntheticOfficeReturn } from './return-test-fixture.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const kitPath = 'native/helper/build-win10-kit-a9-78-office';
const r2Templates = 'b5e4b0f881dc8dfe3a55bd5788bd9cb2367d7f6e';
const pdfR2Source = '595576b6702fa5b5e3ff5fc41cb80498c9a61a14';
const perfVersion = 'win7-agent-helper 1.4.5-d013-v27-office-pdf win7-x64 profiles=v1-low-risk,v2-current-user,v3-streaming,v3-managed-release,v3-package-office,v3-package-office-pdf';
const temporary = (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-78-d017-test-'));
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    assert.equal(fs.existsSync(directory), false);
  });
  return directory;
};

function historicalPreparation(directory) {
  const fixture = path.join(fs.realpathSync(directory), 'source-fixture');
  const git = (args) => execFileSync('git', ['--no-replace-objects', ...args], { cwd: repo });
  execFileSync('git', ['init', '--quiet', fixture]);
  const objects = git(['rev-parse', '--path-format=absolute', '--git-path', 'objects']).toString().trim();
  fs.writeFileSync(path.join(fixture, '.git/objects/info/alternates'), objects + '\n');
  const nativeFiles = git(['ls-tree', '--name-only', sourceCommit, 'native/helper/']).toString().trim().split('\n')
    .filter((name) => /(?:CMakeLists\.txt|\.(?:cpp|h))$/.test(name));
  const templates = ['prepare-kit.mjs', 'build.ps1.patch', 'README_BUILD.md', 'office-smoke.ps1', 'office-probe.py']
    .map((file) => `${kitPath}/${file}`);
  for (const [commit, files] of [[sourceCommit, [...nativeFiles, officeLock, stager, 'LICENSE']],
    [r2Templates, [...templates, 'scripts/release/zip-utils.mjs']]]) {
    for (const file of files) {
      const target = path.join(fixture, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, git(['show', `${commit}:${file}`]));
    }
  }
  return (output) => JSON.parse(execFileSync(process.execPath,
    [path.join(fixture, kitPath, 'prepare-kit.mjs'), 'prepare', output], { stdio: ['ignore', 'pipe', 'pipe'] }));
}

test('two source kit exports are byte-identical and all 13 source blobs come from the pinned Git commit', (t) => {
  const dir = temporary(t);
  const prepareKit = historicalPreparation(dir);
  const a = path.join(dir, 'A', 'office.zip');
  const b = path.join(dir, '中文 空格', 'office.zip');
  const first = prepareKit(a);
  const second = prepareKit(b);
  assert.equal(first.revision, revision);
  assert.equal(first.source_commit, sourceCommit);
  assert.equal(first.source_files, 13);
  assert.equal(first.files, 26);
  assert.equal(first.sha256, 'd718d84b018721643e71ee55ad9c108df3b1daa021c2f3438c59f2ca8c52c8df');
  assert.equal(second.sha256, first.sha256);
  assert.deepEqual(fs.readFileSync(a), fs.readFileSync(b));
  assert.equal(verifyKit(a, first.sha256).status, 'KIT_BYTES_VERIFIED');
  const lock = JSON.parse(getZipEntry(a, 'input-lock.json'));
  assert.equal(lock.profile, profileId);
  const sources = lock.sources.filter((entry) => entry.path.startsWith('src/'));
  assert.equal(sources.length, 13);
  for (const entry of [...sources, ...lock.sources.filter((item) => [officeLock, stager].includes(item.path))]) {
    const source = entry.path.startsWith('src/') ? 'native/helper/' + entry.path.slice(4) : entry.path;
    const bytes = execFileSync('git', ['show', `${sourceCommit}:${source}`], { cwd: repo });
    assert.deepEqual(getZipEntry(a, entry.path), bytes);
    assert.equal(entry.sha256, hash(bytes));
  }
  assert.equal(readZipEntries(a).some(({ name }) => name.endsWith('.exe')), false);
});

test('repackaging changed source and making a matching sidecar still fails Git-bound verification', (t) => {
  const dir = temporary(t);
  const prepareKit = historicalPreparation(dir);
  const original = path.join(dir, 'original.zip');
  const modified = path.join(dir, 'modified.zip');
  const tree = path.join(dir, 'extract');
  prepareKit(original);
  extractZip(original, tree);
  const changed = 'src/whitelist.cpp';
  fs.appendFileSync(path.join(tree, changed), '\n// Unreviewed source edit.\n');
  for (const name of ['input-lock.json', 'PACKAGE_MANIFEST.json']) {
    const filename = path.join(tree, name);
    const manifest = JSON.parse(fs.readFileSync(filename));
    for (const entry of manifest.sources || manifest.files) {
      if (entry.path !== changed && entry.path !== 'input-lock.json') continue;
      const bytes = fs.readFileSync(path.join(tree, entry.path));
      entry.size = bytes.length;
      entry.sha256 = hash(bytes);
    }
    fs.writeFileSync(filename, JSON.stringify(manifest, null, 2) + '\n');
  }
  const timestamp = JSON.parse(getZipEntry(original, 'input-lock.json')).source_commit_timestamp;
  writeDeterministicZip(tree, modified, Date.parse(timestamp) / 1000);
  const digest = hash(fs.readFileSync(modified));
  fs.writeFileSync(modified + '.sha256', `${digest}  modified.zip\n`);
  assert.throws(() => verifyKit(modified, digest), /KIT_ARCHIVE_NOT_CANONICAL/);
  assert.throws(() => verifyKit(original, digest), /KIT_ARCHIVE_SHA256_MISMATCH/);
});

test('ZIP/sidecar paths cannot be reused and the verified source kit is not a build return', (t) => {
  const dir = temporary(t);
  const prepareKit = historicalPreparation(dir);
  const archive = path.join(dir, 'office.zip');
  const prepared = prepareKit(archive);
  const sidecar = fs.readFileSync(archive + '.sha256');
  assert.throws(() => prepareKit(archive), /KIT_OUTPUT_MUST_BE_NEW_ZIP/);
  assert.equal(hash(fs.readFileSync(archive)), prepared.sha256);
  assert.deepEqual(fs.readFileSync(archive + '.sha256'), sidecar);
  const reserved = path.join(dir, 'sidecar-owned.zip');
  fs.writeFileSync(reserved + '.sha256', sidecar);
  assert.throws(() => prepareKit(reserved), /KIT_OUTPUT_MUST_BE_NEW_ZIP/);
  assert.equal(fs.existsSync(reserved), false);
  assert.throws(() => verifyReturns(archive, prepared.sha256, archive, archive), /MISSING:RETURN_PACKAGE_MANIFEST/);
});

const exactR1 = process.env.A9_78_REPLAY_EXACT_R1 === '1';
const r1ZipSha = '8299d53b292af134c68106759162c001139941732647d696d36022dd271c68a5';
const r1VerifierSha = '36ffc88d6ac5beae759dbfa59fe0e61d115a5588bae7a355289f3c1b0972d175';

async function returnKit(dir) {
  if (exactR1) {
    const zip = path.join(repo, 'outputs/a9-78/A9_78_D013_OFFICE_BUILDKIT_r1.zip');
    const module = path.join(repo, 'outputs/a9-78/r1-review-input/verify-return.mjs');
    assert.equal(hash(fs.readFileSync(module)), r1VerifierSha);
    const baseline = await import(pathToFileURL(module).href);
    return { zip, sha: r1ZipSha, verify: baseline.verifyReturns };
  }
  const zip = path.join(dir, 'r2-kit.zip');
  return { zip, sha: historicalPreparation(dir)(zip).sha256, verify: verifyReturns };
}

function jsonEdit(name, edit) {
  return (files) => {
    const value = JSON.parse(files.get(name));
    edit(value);
    files.set(name, JSON.stringify(value) + '\n');
  };
}

function jsonlEdit(name, edit) {
  return (files) => {
    // SOURCE wrappers can produce LF or CRLF in the underlying file.
    const frames = files.get(name).trimEnd().split(/\r?\n/).map(JSON.parse);
    edit(frames);
    files.set(name, frames.map((frame) => JSON.stringify(frame)).join('\n') + '\n');
  };
}

const phase = (name, kind = 'request.json') => 'a9-78-office-' + name + '-' + kind;
const editOfficeFrames = (name, edit) => jsonlEdit(phase(name, 'stdout.jsonl'), edit);
const alterText = (name, next) => (files) => files.set(name, next);
const forgery = 'a'.repeat(64);
const changeStagedPin = (name) => jsonEdit('a9-78-office-inputs-manifest.json', (doc) => {
  const file = doc.files.find((entry) => name.test(entry.path));
  assert.ok(file, String(name));
  file.sha256 = forgery;
});
const legacyStderr = ['smoke', 'cancel-smoke', 'v25-smoke', 'v25-cancel-smoke', 'v25-env-overlay-reject'];
const originalRejections = ['wrong-path', 'wrong-declared-hash', 'replaced-image', 'bad-argv', 'legacy-schema', 'explicit-shell', 'managed-reject'];
const newRejections = ['python-bad-argv', 'python-replaced-image', 'env-overlay-reject'];

const reviewCases = [
  ['PE extracted manifest asks for elevation', 'PE_MANIFEST', (files) => {
    const xml = files.get('pe-helper-manifest.xml').toString('utf8');
    assert.match(xml, /level="asInvoker"/);
    files.set('pe-helper-manifest.xml', xml.replace('level="asInvoker"', 'level="requireAdministrator"'));
  }],
  ['PE extracted manifest disagrees with the embedded resource', 'PE_MANIFEST', (files) =>
    files.set('pe-helper-manifest.xml', files.get('pe-helper-manifest.xml').toString('utf8').replace('SPIKE 02', 'Other app'))],
  ['PE headers are empty', 'PE_HEADERS', alterText('pe-helper-headers.txt', '')],
  ['PE header OS version disagrees with the binary', 'PE_HEADERS', (files) =>
    files.set('pe-helper-headers.txt', files.get('pe-helper-headers.txt').replace('6.01 operating', '6.00 operating'))],
  ['PE analysis adds a second unrelated image', 'PE_ANALYSIS', jsonEdit('pe-api-crt-analysis.json', (doc) => { doc.files.push(doc.files[0]); })],
  ...Object.entries({
    status: 'FAIL', x64: false, win7_console: false, as_invoker: false, imported_dlls: ['USER32.DLL'],
    forbidden_imports: ['CreatePseudoConsole'], dynamic_crt_dependencies: ['UCRTBASE.DLL'], unexpected_dlls: ['OTHER.DLL'],
  }).map(([field, value]) => ['PE analysis ' + field, 'PE_ANALYSIS',
    jsonEdit('pe-api-crt-analysis.json', (doc) => { doc.files[0][field] = value; })]),
  ['D-017 wrong tool names and duplicate paths', 'TOOLCHAIN', jsonEdit('d017-toolchain.json', (doc) => {
    for (const file of doc.files) file.path = 'C:\\bogus\\notepad.exe';
  })],
  ['D-017 correct MSVC name in the wrong directory', 'TOOLCHAIN', jsonEdit('d017-toolchain.json', (doc) => {
    doc.files.find((file) => file.path.endsWith('\\link.exe')).path = 'C:\\bogus\\link.exe';
  })],
  ['D-017 libraries do not match the selected SDK', 'TOOLCHAIN', jsonEdit('d017-toolchain.json', (doc) => {
    doc.libraries[1] = 'C:\\other-sdk\\lib';
  })],
  ['Build B v26 tool digest disagrees with the D-017 record', 'TOOLCHAIN', jsonEdit('v26-tools.json', (doc) => {
    doc.tools[0].sha256 = forgery;
  })],
  ['Build B v26 tool path disagrees with the D-017 record', 'TOOLCHAIN', jsonEdit('v26-tools.json', (doc) => {
    doc.tools[0].path = 'C:\\bogus\\cl.exe';
  })],
  ['validation binding claims a smoke exited unsuccessfully', 'EXIT_CODES', (_files, binding) => {
    binding.exit_codes.v2_overlay_reject = 1;
  }],
  ['validation binding omits an exit code', 'EXIT_CODES', (_files, binding) => { delete binding.exit_codes.logic; }],
  ['stager standard output is empty', 'OFFICE_STAGE', alterText('office-stage-stdout.txt', '')],
  ['stager reports the wrong file count', 'OFFICE_STAGE', jsonEdit('office-stage-stdout.txt', (doc) => { doc.files++; })],
  ['stager emits an error', 'OFFICE_STAGE', alterText('office-stage-stderr.txt', 'stage failed')],
  ...[
    ['BusyBox GPLv2 license', /^busybox\/LICENSE$/], ['BusyBox corresponding source', /^busybox\/.+\.tgz$/],
    ['openpyxl license', /openpyxl-.+\/LICENCE\.rst$/], ['et-xmlfile license', /et_xmlfile-.+\/LICENCE\.rst$/],
    ['et-xmlfile Python notice', /et_xmlfile-.+\/LICENCE\.python$/], ['xlrd license', /xlrd-.+\/LICENSE$/],
    ['Python isolated package path', /^python\/python38\._pth$/],
  ].map(([name, file]) => ['staged ' + name + ' digest changes', 'OFFICE_STAGING', changeStagedPin(file)]),
  ['staging contains a case-folded duplicate path', 'OFFICE_STAGING', (files) => {
    jsonEdit('a9-78-office-inputs-manifest.json', (doc) => { doc.files.push({ ...doc.files[0], path: 'busybox/license' }); })(files);
    jsonEdit('office-stage-stdout.txt', (doc) => { doc.files++; })(files);
  }],
  ['capture self-test failed', 'CAPTURE', jsonEdit('capture-selftest.json', (doc) => { doc.exit_code = 1; })],
  ['capture self-test stderr is not empty', 'CAPTURE', alterText('capture-selftest-stderr.bin', 'unexpected')],
  ['build transcript is empty', 'BUILD_TRANSCRIPT', alterText('build-transcript.txt', '')],
  ['build transcript has no final helper binding', 'BUILD_TRANSCRIPT', alterText('build-transcript.txt', 'SURROGATE\n')],
  ...legacyStderr.map((stem) => ['legacy ' + stem + ' writes stderr', 'LEGACY',
    alterText(stem + '-stderr.txt', 'unexpected')]),
  ['v1 healthy child exits nonzero', 'LEGACY_V1', jsonEdit('smoke-stdout.txt', (doc) => { doc.exitCode = 4; })],
  ['v1 success marker is missing', 'LEGACY_V1', jsonEdit('smoke-stdout.txt', (doc) => { doc.stdoutBase64 = ''; })],
  ['v1 response belongs to another request', 'LEGACY_V1', jsonEdit('smoke-stdout.txt', (doc) => { doc.requestId = 'unrelated'; })],
  ['v1 token contains Administrators', 'LEGACY_V1', jsonEdit('smoke-stdout.txt', (doc) => { doc.tokenAudit.administratorsRestrictedSid = true; })],
  ['v1 protected directory lacks deny_ace proof', 'LEGACY_V1', jsonEdit('smoke-stdout.txt', (doc) => { doc.aclChanges[1].mechanism = 'low_integrity_label'; })],
  ['v2 healthy child exits nonzero', 'LEGACY_V2', (files) => {
    jsonlEdit('v25-smoke-stdout.txt', (frames) => { frames[1].exitCode = 4; })(files);
    files.set('v25-smoke-response.jsonl', files.get('v25-smoke-stdout.txt'));
  }],
  ['v2 success marker is missing', 'LEGACY_V2', (files) => {
    jsonlEdit('v25-smoke-stdout.txt', (frames) => { frames[1].stdoutBase64 = ''; })(files);
    files.set('v25-smoke-response.jsonl', files.get('v25-smoke-stdout.txt'));
  }],
  ['v2 command evidence lost the verbatim quotes', 'LEGACY_V2', jsonEdit('v25-smoke-request.json', (doc) => {
    doc.command = doc.command.replaceAll('"%A9_D013_MARKER_PATH%"', '%A9_D013_MARKER_PATH%');
    doc.argv[3] = doc.command;
  })],
  ['v2 response copy and captured stdout differ', 'LEGACY_V2', alterText('v25-smoke-response.jsonl', '{}\n')],
  ['v2 rejection leaks the forbidden overlay value', 'LEGACY_V2', jsonEdit('v25-env-overlay-reject-stdout.txt', (doc) => {
    doc.message += ' D013_FORBIDDEN_OVERLAY_VALUE';
  })],
  ['Office request has a nonempty overlay in a healthy case', 'OFFICE_REQUEST', jsonEdit(phase('python'), (doc) => {
    doc.envOverlay.A9_MODE = 'unexpected';
  })],
  ['Office request reports the wrong output encoding', 'OFFICE_REQUEST', jsonEdit(phase('busybox'), (doc) => { doc.outputEncoding.stdout = 'cp936'; })],
  ['Office Python shell version is not locked', 'OFFICE_REQUEST', jsonEdit(phase('python'), (doc) => { doc.shellVersion = '3.9.0'; })],
  ['Office BusyBox command is not the fixed smoke command', 'OFFICE_REQUEST', jsonEdit(phase('busybox'), (doc) => {
    doc.command = 'printf %s A9_BOX_OK';
    doc.argv[2] = doc.command;
  })],
  ['Office ready frame includes an unrelated field', 'OFFICE_FRAME', editOfficeFrames('python', (frames) => { frames[0].extra = true; })],
  ['Office chunk includes an unrelated field', 'OFFICE_CHUNK', editOfficeFrames('busybox', (frames) => { frames[1].extra = true; })],
  ['Office terminal frame includes an unrelated field', 'OFFICE_FRAME', editOfficeFrames('busybox', (frames) => { frames[2].extra = true; })],
  ...Object.entries({ source: 'parent', tokenType: 'impersonation', lowIntegrity: true, integritySid: 'S-1-16-4096' })
    .map(([key, value]) => ['Office token ' + key, 'OFFICE_JOB_TOKEN_LIFECYCLE', editOfficeFrames('python', (frames) => {
      frames[0].tokenAudit[key] = value;
    })]),
  ['Office terminal status is not completed', 'OFFICE_JOB_TOKEN_LIFECYCLE', editOfficeFrames('busybox', (frames) => { frames[2].status = 'failed'; })],
  ['Office Host Job claims explicit breakaway', 'OFFICE_JOB_TOKEN_LIFECYCLE', editOfficeFrames('busybox', (frames) => { frames[2].hostJob.breakaway = 'explicit'; })],
  ['Office cancellation control has an unrelated field', 'OFFICE_CANCELED_TREE', jsonEdit(phase('cancel', 'control.json'), (doc) => { doc.extra = true; })],
  ['Office cancellation creation ticks are all zero', 'OFFICE_CANCELED_TREE', (files) => {
    jsonEdit('a9-78-office.json', (doc) => {
      for (const name of ['helper', 'root', 'child']) doc.cancel[name + '_start_ticks'] = '0';
    })(files);
    editOfficeFrames('cancel', (frames) => {
      const marker = Buffer.from('A9_RELEASE_CHILD:413:0\r\n');
      frames[1].dataBase64 = marker.toString('base64');
      frames[1].byteLength = marker.length;
      frames[2].stdout.rawBytesRead = frames[2].stdout.emittedBytes = marker.length;
    })(files);
  }],
  ['Office cancellation took as long as the natural timeout', 'OFFICE_CANCELED_TREE',
    jsonEdit('a9-78-office.json', (doc) => { doc.cancel.elapsed_ms = 60000; })],
  ['Office capture helper exited unsuccessfully', 'OFFICE_CANCELED_TREE',
    jsonEdit('a9-78-office.json', (doc) => { doc.cancel.helper_exit_code = 2; })],
  ...originalRejections.map((name) => ['Office rejection message ' + name, 'OFFICE_REJECTION',
    editOfficeFrames(name, (frames) => { frames[0].message = 'generic failure'; })]),
];

const r2OnlyCases = [
  ['Office BusyBox bad argv merges the suffix into the command', 'OFFICE_REQUEST:bad-argv',
    jsonEdit(phase('bad-argv'), (request) => { request.argv[2] += request.argv.pop(); })],
  ['v1 raw request is unrelated to the approved smoke', 'LEGACY_V1', jsonlEdit('smoke-stdin.jsonl', ([request]) => {
    request.argv[3] = 'echo unrelated';
  })],
  ['v2 raw canceled input has the wrong control ID', 'LEGACY_V2', jsonlEdit('v25-cancel-smoke-stdin.jsonl', ([, control]) => {
    control.requestId = 'unrelated';
  })],
  ['build tool digest changes consistently across the two per-build records', 'INDEPENDENT_BUILDS_OR_REPRODUCIBILITY',
    (files) => {
      jsonEdit('v26-tools.json', (doc) => { doc.tools[0].sha256 = forgery; })(files);
      jsonEdit('d017-toolchain.json', (doc) => { doc.files[0].sha256 = forgery; })(files);
    }],
  ['staged file content differs across builds', 'INDEPENDENT_BUILDS_OR_REPRODUCIBILITY',
    changeStagedPin(/openpyxl\/__init__\.py$/)],
  ...newRejections.map((name) => ['Office rejection message ' + name, 'OFFICE_REJECTION',
    editOfficeFrames(name, (frames) => { frames[0].message = 'generic failure'; })]),
];

test('synthetic return contract accepts two healthy builds and rejects each rebound mismatch', async (t) => {
  const dir = temporary(t);
  const { zip, sha, verify } = await returnKit(dir);
  const a = syntheticOfficeReturn(zip, dir, 'healthy-a', 1);
  const b = syntheticOfficeReturn(zip, dir, 'healthy-b', 2);
  await t.test('SURROGATE healthy control', () => {
    const result = verify(zip, sha, a, b);
    assert.equal(result.status, 'READY_FOR_INDEPENDENT_RETURN_REVIEW');
    assert.equal(result.win7_validation, 'NOT_PERFORMED');
    assert.notEqual(result.builds[0].run_id, result.builds[1].run_id);
    assert.equal(result.builds[0].helper_sha256, result.builds[1].helper_sha256);
  });
  const cases = exactR1 ? reviewCases : [...reviewCases, ...r2OnlyCases];
  for (const [index, [label, reason, mutate]] of cases.entries()) {
    await t.test('SURROGATE ' + label, () => {
      const edited = syntheticOfficeReturn(zip, dir, 'case-' + index, 2, mutate);
      assert.throws(() => verify(zip, sha, a, edited), new RegExp('A9_78_RETURN_' + reason));
    });
  }
});

test('temp normalization is applied before creating the fixture root', async (t) => {
  const { zip } = await returnKit(temporary(t));
  const build = getZipEntry(zip, 'build.ps1').toString('ascii');
  const normalizer = build.match(/function Get-A9CanonicalTempDirectory\([^]*?\r?\n\}/)?.[0];
  assert.ok(normalizer, 'kit has no handle-based temp normalizer');
  assert.match(normalizer, /Assert-A9RealDirectory \$fullPath[\s\S]*GetFinalPathNameByHandleW[\s\S]*Assert-A9RealDirectory \$resolved/);
  assert.match(normalizer, /::CreateFileW\([^\r\n]*0x02200000/);
  assert.match(build, /\$tempParent = Get-A9CanonicalTempDirectory \(\[IO\.Path\]::GetTempPath\(\)\)\r?\n    \$newFixtureRoot = Join-Path \$tempParent/);
});

test('PDF support requires the replacement fixture hash, package path and exact built-in pin rejection', (t) => {
  const dir = temporary(t);
  const base = path.join(dir, 'office-r2.zip');
  historicalPreparation(dir)(base);
  const kit = path.join(dir, 'office-pdf-r2.zip');
  const result = JSON.parse(execFileSync(process.execPath,
    [path.join(repo, kitPath, 'prepare-pdf-kit.mjs'), 'prepare', base, pdfR2Source, kit]));
  assert.equal(result.revision, 'a9-78-office-pdf-r2');
  assert.equal(JSON.parse(getZipEntry(kit, 'build-profile.json')).office_contract.perf_contract, undefined);
  assert.equal(result.sha256, '387bcc19faa5103f5e5c03c0917999d48e9edeaa0ac162e713f7982e4c9091b1');
  const a = syntheticOfficeReturn(kit, dir, 'a', 1);
  const verify = (b) => verifyReturns(kit, result.sha256, a, b, { base, commit: pdfR2Source });
  assert.equal(verify(syntheticOfficeReturn(kit, dir, 'b', 2)).status, 'READY_FOR_INDEPENDENT_RETURN_REVIEW');
  const request = 'a9-78-office-pdf-replaced-image-request.json';
  const frames = 'a9-78-office-pdf-replaced-image-stdout.jsonl';
  const cases = [
    [jsonEdit(request, (row) => { row.shellIdentity = 'a'.repeat(64); }), /OFFICE_REQUEST_PIN:pdf-replaced-image/],
    [jsonEdit(request, (row) => {
      row.executable = row.executable.replace('replacement', 'outside');
      row.shellPath = row.executable;
    }), /OFFICE_REQUEST:pdf-replaced-image/],
    [jsonlEdit(frames, (rows) => {
      rows[0].message = 'packaged executable does not match the declared SHA-256';
    }), /OFFICE_REJECTION:pdf-replaced-image/],
  ];
  for (const [index, [mutate, reason]] of cases.entries()) {
    const altered = syntheticOfficeReturn(kit, dir, 'altered-' + index, 2, mutate);
    assert.throws(() => verify(altered), reason);
  }
});

test('v27 perf r3 kit built from the public commit is byte-reproducible and rejects legacy rebinding', async (t) => {
  const perfSource = execFileSync('git', ['--no-replace-objects', 'rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const lockPath = 'release/win7-product-v3/a9-78-pdf-r3-dev-input-lock.json';
  const developmentLock = JSON.parse(execFileSync('git', ['--no-replace-objects', 'show', `${perfSource}:${lockPath}`], { cwd: repo }));
  const runner = developmentLock.inputs.runner_return_zip;
  const dir = temporary(t);
  const base = path.join(dir, 'office-r2.zip');
  historicalPreparation(dir)(base);
  const one = path.join(dir, 'A', 'pdf-r3.zip');
  const two = path.join(dir, '中文 空格', 'pdf-r3.zip');
  fs.mkdirSync(path.dirname(one), { recursive: true });
  fs.mkdirSync(path.dirname(two), { recursive: true });
  const prepare = (output) => JSON.parse(execFileSync(process.execPath,
    [path.join(repo, kitPath, 'prepare-pdf-kit.mjs'), 'prepare', base, perfSource, output]));
  const first = prepare(one);
  const second = prepare(two);
  assert.equal(first.revision, 'a9-78-office-pdf-r3');
  assert.equal(first.source_commit, perfSource);
  assert.equal(first.sha256, hash(fs.readFileSync(one)));
  assert.equal(first.manifest_sha256, hash(getZipEntry(one, 'PACKAGE_MANIFEST.json')));
  assert.notEqual(first.sha256, runner.build_kit.sha256);
  assert.equal(second.sha256, first.sha256);
  assert.deepEqual(fs.readFileSync(one), fs.readFileSync(two));
  const profile = JSON.parse(getZipEntry(one, 'build-profile.json'));
  assert.equal(profile.revision, 'a9-78-office-pdf-r3');
  assert.equal(profile.office_contract.helper_version, perfVersion);
  assert.deepEqual(profile.office_contract.perf_contract, {
    schema_version: 1, revision: 'v27', helper_version: perfVersion,
    reader_threads: true, pipe_buffer_bytes: 65536, writer_queue_bytes: 262144,
    backpressure_wait_ms: 5000, single_file_sha256: true,
    required_kernel32_apis: ['InitializeConditionVariable', 'SleepConditionVariableCS', 'WakeAllConditionVariable'],
  });
  const lock = JSON.parse(getZipEntry(one, 'input-lock.json'));
  assert.equal(lock.source_commit, perfSource);
  for (const [file, digest] of Object.entries(runner.public_source_snapshot.files_sha256)) {
    assert.equal(hash(getZipEntry(one, `src/${path.basename(file)}`)), digest, file);
  }
  assert.equal(lock.base_build.kit_sha256, 'd718d84b018721643e71ee55ad9c108df3b1daa021c2f3438c59f2ca8c52c8df');
  assert.equal(JSON.parse(getZipEntry(one, 'PACKAGE_MANIFEST.json')).revision, 'a9-78-office-pdf-r3');
  assert.ok(getZipEntry(one, 'src/helper.cpp').includes(Buffer.from('1.4.5-d013-v27-office-pdf')));
  assert.equal(getZipEntry(one, 'src/helper.cpp').includes(Buffer.from('DrainStreaming')), false);
  assert.equal(getZipEntry(one, 'src/stream_writer.cpp').includes(Buffer.from('DrainStreaming')), false);
  for (const api of ['InitializeConditionVariable', 'SleepConditionVariableCS', 'WakeAllConditionVariable']) {
    assert.ok(getZipEntry(one, 'src/stream_writer.cpp').includes(Buffer.from(api)), api);
  }
  const verified = JSON.parse(execFileSync(process.execPath,
    [path.join(repo, kitPath, 'prepare-pdf-kit.mjs'), 'verify', base, perfSource, one, first.sha256]));
  assert.equal(verified.status, 'KIT_BYTES_VERIFIED');
  const verify = (b) => verifyReturns(one, first.sha256, a, b, { base, commit: perfSource });
  const a = syntheticOfficeReturn(one, dir, 'healthy-a', 1);
  const healthy = verify(syntheticOfficeReturn(one, dir, 'healthy-b', 2));
  assert.equal(healthy.status, 'READY_FOR_INDEPENDENT_RETURN_REVIEW');
  assert.equal(healthy.revision, 'a9-78-office-pdf-r3');
  assert.equal(healthy.builds[0].helper_sha256, healthy.builds[1].helper_sha256);
  const missingApis = syntheticOfficeReturn(one, dir, 'missing-kernel32-apis', 2, undefined, {
    importedApis: ['GetLastError'],
  });
  assert.throws(() => verify(missingApis), /A9_78_RETURN_PERF_KERNEL32_API/);
  const missingOneApi = syntheticOfficeReturn(one, dir, 'missing-one-kernel32-api', 2, undefined, {
    importedApis: ['GetLastError', 'InitializeConditionVariable', 'SleepConditionVariableCS'],
  });
  assert.throws(() => verify(missingOneApi), /A9_78_RETURN_PERF_KERNEL32_API/);
  const negatives = [
    [alterText('version-stdout.txt', 'win7-agent-helper 1.4.4-d013-a9-78-office-pdf win7-x64 profiles=v1-low-risk,v2-current-user,v3-streaming,v3-managed-release,v3-package-office,v3-package-office-pdf\r\n'), /A9_78_RETURN_VERSION/],
    [jsonEdit('build-result.json', (doc) => { doc.revision = 'a9-78-office-pdf-r2'; }), /A9_78_RETURN_RUN_BINDING/],
  ];
  for (const [index, [mutate, reason]] of negatives.entries()) {
    const altered = syntheticOfficeReturn(one, dir, 'negative-' + index, 2, mutate);
    assert.throws(() => verify(altered), reason);
  }
  const tree = path.join(dir, 'tampered');
  extractZip(one, tree);
  fs.appendFileSync(path.join(tree, 'src/stream_writer.cpp'), '\n// stale edit\n');
  const tampered = path.join(dir, 'tampered.zip');
  const timestamp = Date.parse(lock.source_commit_timestamp) / 1000;
  writeDeterministicZip(tree, tampered, timestamp);
  const digest = hash(fs.readFileSync(tampered));
  fs.writeFileSync(tampered + '.sha256', digest + '  tampered.zip\n');
  assert.throws(() => verifyReturns(tampered, digest, a, a, { base, commit: perfSource }), /PDF_KIT_BYTES_MISMATCH/);

  await t.test('SURROGATE R3 rejects required APIs under ADVAPI32 in the PE and KERNEL32 in dumpbin', () => {
    const options = { additionalApisInAdvapi32: true };
    const wrongDllA = syntheticOfficeReturn(one, dir, 'wrong-dll-a', 1, undefined, options);
    const wrongDllB = syntheticOfficeReturn(one, dir, 'wrong-dll-b', 2, undefined, options);
    assert.throws(() => verifyReturns(one, first.sha256, wrongDllA, wrongDllB, { base, commit: perfSource }),
      { message: 'A9_78_RETURN_PERF_KERNEL32_API' });
  });

  await t.test('SURROGATE R3 rejects a required API missing from dumpbin', () => {
    const missingDumpbinApi = syntheticOfficeReturn(one, dir, 'missing-dumpbin-api', 2, (files) => {
      const name = 'pe-helper-imports.txt';
      files.set(name, files.get(name).replace(/^ +[0-9A-F]+ WakeAllConditionVariable\r\n/m, ''));
    });
    assert.throws(() => verify(missingDumpbinApi), { message: 'A9_78_RETURN_PERF_KERNEL32_API' });
  });
});
