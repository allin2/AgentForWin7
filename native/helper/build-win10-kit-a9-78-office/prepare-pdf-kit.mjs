#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readZipEntries, readZipEntry, writeDeterministicZip } from '../../../scripts/release/zip-utils.mjs';
import { hash, verifyKit } from './prepare-kit.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const kitDir = 'native/helper/build-win10-kit-a9-78-office';
const baseSha = 'd718d84b018721643e71ee55ad9c108df3b1daa021c2f3438c59f2ca8c52c8df';
const historicalPdfSha = '2cedac87c936c5790f53a474f13d3282ca1e6014858cff71d6a8b85faf23a3be';
const candidatePdfSha = 'c31290ce1d80108568809635c9b1005f77b09fd702ab09d4996afa032ae169d5';
const pdfCases = ['pdf', 'pdf-bad-argv', 'pdf-wrong-path', 'pdf-wrong-hash'];
const profileSuffix = 'win7-x64 profiles=v1-low-risk,v2-current-user,v3-streaming,v3-managed-release,v3-package-office,v3-package-office-pdf';
// Each historical source revision is identified only by its exact version banner
// and built-in PDF pin. Newer v27/perf sources must also satisfy the explicit
// concurrency contract below so a stale DrainStreaming tree cannot be rebuilt
// under the new revision.
const variants = [
  { revision: 'a9-78-office-pdf-r3', version: 'win7-agent-helper 1.4.5-d013-v27-office-pdf ' + profileSuffix, pdfSha: candidatePdfSha, perf: true },
  { revision: 'a9-78-office-pdf-r2', version: 'win7-agent-helper 1.4.4-d013-a9-78-office-pdf ' + profileSuffix, pdfSha: candidatePdfSha, perf: false },
  { revision: 'a9-78-office-pdf-r1', version: 'win7-agent-helper 1.4.3-d013-a9-78-office-pdf ' + profileSuffix, pdfSha: historicalPdfSha, perf: false },
];
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const entry = ([name, bytes]) => ({ path: name, size: bytes.length, sha256: hash(bytes) });

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: root, maxBuffer: 4 * 1024 * 1024 });
}

function substitute(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('PDF_KIT_UNEXPECTED_BASE: ' + before);
  return source.replace(before, () => after);
}

function buildPdfKit(baseKit, commit, directory) {
  const base = verifyKit(baseKit, baseSha);
  if (!/^[a-f0-9]{40}$/.test(commit) || git('rev-parse', commit + '^{commit}').toString().trim() !== commit) {
    throw new Error('PDF_KIT_SOURCE_COMMIT_REQUIRED');
  }
  const baseMembers = readZipEntries(baseKit);
  if (hash(baseMembers[0].archive) !== baseSha) throw new Error('PDF_KIT_BASE_CHANGED');
  const files = new Map(baseMembers.map((member) => [member.name, readZipEntry(member)]));
  const oldBuildSha = hash(files.get('build.ps1'));
  const source = (name) => git('show', commit + ':' + name);
  for (const name of files.keys()) {
    if (name.startsWith('src/')) files.set(name, source('native/helper/' + path.posix.basename(name)));
  }
  const helperText = files.get('src/helper.cpp').toString('utf8');
  const whitelistText = files.get('src/whitelist.cpp').toString('utf8');
  const writerText = files.get('src/stream_writer.cpp').toString('utf8');
  const variant = variants.find((item) => helperText.includes(item.version));
  if (!variant || !whitelistText.includes(`L"${variant.pdfSha}"`)) throw new Error('PDF_KIT_NATIVE_PIN_MISMATCH');
  if (variant.perf) {
    if (!helperText.includes('OutputReaderShared') || helperText.includes('DrainStreaming') ||
        writerText.includes('DrainStreaming') || !helperText.includes('ComputeFileSha256Handle') ||
        helperText.includes('ComputeFileSha256(') || !helperText.includes('ScopedCloseHandle')) {
      throw new Error('PDF_KIT_PERF_SOURCE_CONTRACT');
    }
    for (const api of ['InitializeConditionVariable', 'SleepConditionVariableCS', 'WakeAllConditionVariable']) {
      if (!writerText.includes(api)) throw new Error('PDF_KIT_PERF_API_MISSING:' + api);
    }
  } else if (!helperText.includes('DrainStreaming')) {
    throw new Error('PDF_KIT_NATIVE_PIN_MISMATCH');
  }
  const candidate = variant.pdfSha === candidatePdfSha;
  const pdfSha = variant.pdfSha;
  const revision = variant.revision;
  const version = variant.version;
  const profile = JSON.parse(files.get('build-profile.json'));
  const oldProfile = profile.profile;
  profile.profile = oldProfile.replace('-OFFICE-', '-OFFICE-PDF-');
  profile.revision = revision;
  profile.source_contract.origin = 'native/helper at ' + commit;
  profile.delivery.pass_return_package = 'A9_78_D013_OFFICE_PDF_ARTIFACTS_<run-id>.zip';
  profile.delivery.partial_fail_return_package = 'A9_78_D013_OFFICE_PDF_DIAGNOSTICS_<run-id>.zip';
  for (const name of candidate ? [...pdfCases, 'pdf-replaced-image'] : pdfCases) {
    profile.office_contract.cases.push(name);
    for (const suffix of ['request.json', 'stdout.jsonl', 'stderr.bin']) {
      profile.delivery.evidence.push(`evidence/a9-78-office-${name}-${suffix}`);
    }
  }
  profile.office_contract.helper_version = version;
  profile.office_contract.helper_profile = 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user';
  profile.office_contract.pdf_sha256 = pdfSha;
  if (variant.perf) {
    profile.source_contract.concurrency = '64k-blocking-reader-threads+256k-bounded-backpressure+single-file-sha256';
    profile.office_contract.perf_contract = {
      schema_version: 1, revision: 'v27', helper_version: version,
      reader_threads: true, pipe_buffer_bytes: 65536, writer_queue_bytes: 262144,
      backpressure_wait_ms: 5000, single_file_sha256: true,
      required_kernel32_apis: ['InitializeConditionVariable', 'SleepConditionVariableCS', 'WakeAllConditionVariable'],
    };
  }
  files.set('build-profile.json', json(profile));

  let build = files.get('build.ps1').toString('utf8');
  for (const [before, after] of [
    [base.revision, revision], [base.source_commit, commit], [oldProfile, profile.profile],
    ['A9_78_D013_OFFICE_BUILD_KIT', 'A9_78_D013_OFFICE_PDF_BUILD_KIT'],
    ['A9_78_D013_OFFICE_ARTIFACTS_', 'A9_78_D013_OFFICE_PDF_ARTIFACTS_'],
    ['A9_78_D013_OFFICE_DIAGNOSTICS_', 'A9_78_D013_OFFICE_PDF_DIAGNOSTICS_'],
    ["'office-smoke.ps1','office-probe.py','input-lock.json'", "'office-smoke.ps1','office-probe.py','pdf-smoke.ps1','pdf-fixture.pdf','input-lock.json'"],
    ['foreach ($inputFile in $officeInputs) {', "$officeInputs += [pscustomobject]@{ filename = 'a9_pdf_text.exe'; sha256 = $profile.office_contract.pdf_sha256 }\nforeach ($inputFile in $officeInputs) {"],
    [". (Join-Path $KitRoot 'office-smoke.ps1')", ". (Join-Path $KitRoot 'office-smoke.ps1')\n. (Join-Path $KitRoot 'pdf-smoke.ps1')"],
  ]) build = substitute(build, before, after);
  files.set('build.ps1', Buffer.from(build));
  const extraSmokeArgs = candidate ? ' $replacementHelper $OfficeLock' : '';
  const officeSmoke = substitute(files.get('office-smoke.ps1').toString('utf8'),
    '    if (@(Get-ChildItem -LiteralPath $negativeWork -Force)',
    '    Invoke-A9PdfSmoke $helper $helperSha $work $negativeWork $officeRoot $ArtifactsRoot' +
    extraSmokeArgs + '\n    if (@(Get-ChildItem -LiteralPath $negativeWork -Force)');
  files.set('office-smoke.ps1', Buffer.from(officeSmoke));
  files.set('pdf-smoke.ps1', source(kitDir + '/pdf-smoke.ps1'));
  const fixtureBuilder = source('native/pdf-text/smoke.py');
  const fixture = execFileSync('python3', ['-I', '-B', '-c', [
    "import sys",
    "ns = {'__name__': 'kit_fixture'}",
    "exec(compile(sys.stdin.buffer.read(), 'pdf-smoke-source', 'exec'), ns)",
    "t = ns['text']",
    "first = t(b'Income and expenses') + t(b'Amount', y=690) + t(b'12.50', x=200, y=690) + t(b'ABAB', y=660, font=b'F2')",
    "sys.stdout.buffer.write(ns['document']([first, t(b'Page two, total 25.00')]))",
  ].join('\n')], { input: fixtureBuilder });
  files.set('pdf-fixture.pdf', fixture);
  files.set('README_BUILD.md', source(kitDir + '/README_PDF_BUILD.md'));
  const time = git('show', '-s', '--format=%cI', commit).toString().trim();
  const identity = { schema_version: 1, profile: profile.profile, revision, source_commit: commit, source_commit_timestamp: time };
  files.set('SOURCE_COMMIT.txt', Buffer.from(commit + '\n'));
  files.set('SOURCE_COMMIT_TIMESTAMP.txt', Buffer.from(time + '\n'));
  files.delete('input-lock.json');
  files.delete('PACKAGE_MANIFEST.json');
  files.set('input-lock.json', json({
    ...identity,
    base_build: { revision: base.revision, kit_sha256: baseSha, script_sha256: oldBuildSha },
    sources: Array.from(files, entry),
  }));
  files.set('PACKAGE_MANIFEST.json', json({
    ...identity, package: 'A9_78_D013_OFFICE_PDF_BUILD_KIT', status: 'READY_FOR_INDEPENDENT_REVIEW',
    files: Array.from(files, entry),
  }));
  const stage = path.join(directory, 'stage');
  for (const [name, bytes] of files) {
    const file = path.join(stage, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  }
  const generated = path.join(directory, 'kit.zip');
  writeDeterministicZip(stage, generated, Date.parse(time) / 1000);
  const members = readZipEntries(generated);
  if (members.length !== files.size || members.some((row) => !readZipEntry(row).equals(files.get(row.name)))) {
    throw new Error('PDF_KIT_ARCHIVE_MISMATCH');
  }
  return { files, bytes: fs.readFileSync(generated), identity };
}

export function verifyPdfKit(baseKit, commit, archive, expectedSha256) {
  return actOnKit('verify', baseKit, commit, archive, expectedSha256);
}

function actOnKit(action, baseKit, commit, archive, expectedSha256) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-78-pdf-d017-'));
  try {
    const { files, bytes, identity } = buildPdfKit(baseKit, commit, directory);
    const sha256 = hash(bytes);
    const sidecar = archive + '.sha256';
    const checksum = `${sha256}  ${path.basename(archive)}\n`;
    if (action === 'prepare') {
      if ([archive, sidecar].some((file) => fs.lstatSync(file, { throwIfNoEntry: false }))) throw new Error('PDF_KIT_OUTPUT_EXISTS');
      fs.writeFileSync(archive, bytes, { flag: 'wx' });
      fs.writeFileSync(sidecar, checksum, { flag: 'wx' });
    } else if (expectedSha256 !== sha256 || !fs.readFileSync(archive).equals(bytes) ||
        fs.readFileSync(sidecar, 'ascii') !== checksum) throw new Error('PDF_KIT_BYTES_MISMATCH');
    return {
      status: action === 'prepare' ? 'READY_FOR_INDEPENDENT_REVIEW' : 'KIT_BYTES_VERIFIED',
      ...identity, sha256, archive: path.resolve(archive), files: files.size,
      manifest_sha256: hash(files.get('PACKAGE_MANIFEST.json')),
      win10_build: 'NOT_PERFORMED', win7_validation: 'NOT_PERFORMED',
    };
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [action, base, commit, archive, expected, ...extra] = process.argv.slice(2);
    if (!base || !commit || !archive?.endsWith('.zip') || extra.length ||
        (action !== 'prepare' && action !== 'verify') ||
        (action === 'prepare' ? expected !== undefined : !/^[a-f0-9]{64}$/.test(expected || ''))) {
      throw new Error('usage: prepare-pdf-kit.mjs prepare|verify <r2-kit.zip> <source-commit> <pdf-kit.zip> [expected-sha256]');
    }
    process.stdout.write(JSON.stringify(actOnKit(action, base, commit, archive, expected), null, 2) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
