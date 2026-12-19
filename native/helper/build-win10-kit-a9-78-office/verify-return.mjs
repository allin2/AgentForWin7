#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectV26Pe, verifyStreamingEvidence, verifyV26ManagedEvidence } from '../../../scripts/release/a9-v26-return-evidence.mjs';
import { readZipEntries, readZipEntry } from '../../../scripts/release/zip-utils.mjs';
import { hash, officeLock, verifyKit } from './prepare-kit.mjs';
import { verifyPdfKit } from './prepare-pdf-kit.mjs';
import {
  checkBuildCapture, checkLegacySmoke, checkPe, checkToolchain, currentUserRequestKeys, currentUserToken, drivePath, equal,
  exactKeys, executionReady, expectedDigest, noHostJob, parse, parseLines, requireThat, samePath, text, uint, validPid,
} from './d017-return-evidence.mjs';

const win = path.win32;
const kitCopies = ['PACKAGE_MANIFEST.json', 'input-lock.json', 'build-profile.json', 'helper.exe.manifest'];
const overlayMarker = 'D013_FORBIDDEN_OVERLAY_VALUE';
const boxCommand = 'printf %s A9_BOX_FILE > busybox-marker.txt && printf %s A9_BOX_OK';
const rejected = {
  'wrong-path': ['SHELL_HOST_REJECTED', 'packaged executable is outside its fixed package path'],
  'wrong-declared-hash': ['SHELL_IDENTITY_REJECTED', 'packaged executable does not match the declared SHA-256'],
  'replaced-image': ['SHELL_IDENTITY_REJECTED', 'packaged BusyBox does not match its built-in SHA-256 pin'],
  'bad-argv': ['SHELL_HOST_REJECTED', 'packaged BusyBox argv does not match its fixed template'],
  'legacy-schema': ['JSON_PARSE_FAILED', 'invalid request: packaged program requires protocol v3'],
  'explicit-shell': ['JSON_PARSE_FAILED', 'invalid request: packaged program requires package_fixed shell source'],
  'managed-reject': ['JSON_PARSE_FAILED', 'invalid request: packaged program requires foreground execution'],
  'python-bad-argv': ['SHELL_HOST_REJECTED', 'packaged Python argv does not match its fixed template'],
  'python-replaced-image': ['SHELL_IDENTITY_REJECTED', 'packaged Python does not match its built-in SHA-256 pin'],
  'env-overlay-reject': ['JSON_PARSE_FAILED', 'invalid request: packaged program requires an empty environment overlay'],
  'pdf-bad-argv': ['SHELL_HOST_REJECTED', 'packaged PDF argv does not match its fixed template'],
  'pdf-wrong-path': ['SHELL_HOST_REJECTED', 'packaged executable is outside its fixed package path'],
  'pdf-wrong-hash': ['SHELL_IDENTITY_REJECTED', 'packaged executable does not match the declared SHA-256'],
  'pdf-replaced-image': ['SHELL_IDENTITY_REJECTED', 'packaged PDF does not match its built-in SHA-256 pin'],
};
const frameIdentity = ['schemaVersion', 'requestId', 'type', 'profileId'];
const countKeys = ['rawBytesRead', 'emittedBytes', 'omittedBytes'];

function openArchive(file) {
  requireThat(fs.statSync(file).size <= 40 * 1024 * 1024, 'ARCHIVE_SIZE');
  const entries = readZipEntries(file);
  const files = new Map(entries.filter((item) => !item.directory).map((item) => [item.name, item]));
  requireThat(files.size > 0 && files.size <= 256 && Array.from(files.values()).every((item) =>
    item.size <= 4 * 1024 * 1024), 'ENTRY_SIZE');
  const rawHash = hash(entries[0].archive);
  requireThat(fs.readFileSync(file + '.sha256', 'ascii').trimEnd() === `${rawHash}  ${path.basename(file)}`, 'SIDECAR');
  return {
    files, rawHash,
    read(name) {
      requireThat(files.has(name), `MISSING:${name}`);
      return readZipEntry(files.get(name));
    },
  };
}

function checkFiles(entries, names, read) {
  requireThat(Array.isArray(entries) && entries.length === names.length &&
    equal(entries.map((entry) => entry.path).sort(), [...names].sort()), 'MANIFEST_FILES');
  for (const entry of entries) {
    const bytes = read(entry.path);
    requireThat(entry.size === bytes.length && entry.sha256 === hash(bytes), `FILE_DRIFT:${entry.path}`);
  }
}

function checkOfficeFrames(frames, request, name) {
  requireThat(frames.every((frame) => frame?.requestId === request.requestId && frame.schemaVersion === request.schemaVersion),
    'OFFICE_FRAME_IDENTITY:' + name);
  if (rejected[name]) {
    const [error, message] = rejected[name];
    requireThat(frames.length === 1 && equal(frames[0], {
      schemaVersion: request.schemaVersion, requestId: request.requestId, type: 'error', error, message,
    }), 'OFFICE_REJECTION:' + name);
    return;
  }
  const [started, ...chunks] = frames;
  const terminal = chunks.pop();
  requireThat(exactKeys(started, [...frameIdentity, 'helperPid', 'childPid', 'tokenAudit', 'ready']) &&
    exactKeys(terminal, [...frameIdentity, 'status', 'exitCode', 'executionTimeMs', 'timedOut', 'idleTimedOut', 'canceled',
      'outputTruncated', 'containmentVerified', 'inputDetached', 'cleanupConfirmed', 'workDirAclModified',
      'tokenAudit', 'hostJob', 'lastOutputSeq', 'stdout', 'stderr']) &&
    frames.every((frame) => frame.profileId === request.profileId), 'OFFICE_FRAME_SHAPE:' + name);
  requireThat(started.type === 'execution_started' && terminal.type === 'execution_result' && terminal.status === 'completed' &&
    [started, terminal].every((frame) => currentUserToken(frame.tokenAudit)) &&
    validPid(started.helperPid) && validPid(started.childPid) && started.helperPid !== started.childPid &&
    executionReady(started.ready) && uint(terminal.executionTimeMs) && terminal.containmentVerified === true &&
    terminal.cleanupConfirmed === true && terminal.inputDetached === true && terminal.workDirAclModified === false &&
    noHostJob(terminal.hostJob) && terminal.canceled === (name === 'cancel') && terminal.exitCode === (name === 'cancel' ? 1 : 0) &&
    terminal.timedOut === false && terminal.idleTimedOut === false && terminal.outputTruncated === false,
  'OFFICE_JOB_TOKEN_LIFECYCLE:' + name);
  let offset = 0;
  const output = chunks.map((frame, index) => {
    requireThat(exactKeys(frame, [...frameIdentity, 'seq', 'stream', 'streamOffset', 'byteLength', 'dataBase64']) &&
      frame.type === 'output_chunk' && frame.stream === 'stdout' && frame.seq === index + 1 &&
      frame.streamOffset === offset && typeof frame.dataBase64 === 'string', 'OFFICE_CHUNK:' + name);
    const bytes = Buffer.from(frame.dataBase64, 'base64');
    requireThat(bytes.length > 0 && frame.byteLength === bytes.length && bytes.toString('base64') === frame.dataBase64 &&
      offset + bytes.length <= request.maxStdoutBytes, 'OFFICE_CHUNK:' + name);
    offset += bytes.length;
    return bytes;
  });
  requireThat(offset > 0 && terminal.lastOutputSeq === chunks.length &&
    exactKeys(terminal.stdout, countKeys) && equal(terminal.stdout, { rawBytesRead: offset, emittedBytes: offset, omittedBytes: 0 }) &&
    exactKeys(terminal.stderr, countKeys) && equal(terminal.stderr, { rawBytesRead: 0, emittedBytes: 0, omittedBytes: 0 }),
  'OFFICE_BYTE_COUNTS:' + name);
  return { started, output: text(Buffer.concat(output)) };
}

// License hashes come from the verified upstream archives in the frozen office
// input lock. The _pth bytes are the literal payload written by the stager.
const lockedNotices = [
  ['busybox/LICENSE', 18348, 'bbfc9843646d483c334664f651c208b9839626891d8f17604db2146962f43548'],
  ['python/LICENSE.txt', 32628, 'f830ec5b33c5ce41bf667d7fb4e395c5ee6fe20a108baebc99be565f0ef0907d'],
  ['python/Lib/site-packages/openpyxl-3.1.5.dist-info/LICENCE.rst', 1131, '0c84bb42f5d367e5ebf9fc2dde35b16141df5ee0fdc189250858bc6c5560f69e'],
  ['python/Lib/site-packages/et_xmlfile-2.0.0.dist-info/LICENCE.rst', 1131, '0c84bb42f5d367e5ebf9fc2dde35b16141df5ee0fdc189250858bc6c5560f69e'],
  ['python/Lib/site-packages/et_xmlfile-2.0.0.dist-info/LICENCE.python', 14688, '4ccdaaebc0f44b83720ec0399bb7ab329adce067dd62f73c5535a2dc05628ab2'],
  ['python/Lib/site-packages/xlrd-1.2.0.dist-info/LICENSE', 3771, 'b5a5dbce60265e305a815a6cb83ed07f24519d8ba644f2a307994488bced8815'],
  ['python/python38._pth', 33, '80fe2242bfbee90f38a6458f3a7d32e69c6f99fb6e2a80c10c68e9bafcd11715'],
];

function checkStaging(read, staged, lock, lockSha) {
  const stageStdout = read('evidence/office-stage-stdout.txt');
  requireThat(read('evidence/office-stage-stderr.txt').length === 0, 'OFFICE_STAGE_STDERR');
  const [report, ...extra] = parseLines(stageStdout, 'OFFICE_STAGE_STDOUT');
  requireThat(extra.length === 0 && Array.isArray(staged.files) && equal(report, {
    status: 'PRE_ADMISSION', files: staged.files.length, inputLockSha256: lockSha,
  }), 'OFFICE_STAGE_BINDING');
  const files = new Map();
  const normalizedNames = new Set();
  for (const file of staged.files) {
    requireThat(exactKeys(file, ['path', 'bytes', 'sha256']) && typeof file.path === 'string' &&
      /^(?:busybox|python)\/[^/]/.test(file.path) &&
      file.path.split('/').every((part) => part.length > 0 && !/[ .]$/.test(part) && !/[:\\<>"|?*\u0000-\u001f]/.test(part)) &&
      uint(file.bytes) && expectedDigest(file.sha256), 'OFFICE_STAGING_ENTRY');
    const normalized = file.path.toLowerCase();
    requireThat(!normalizedNames.has(normalized), 'OFFICE_STAGING_DUPLICATE');
    normalizedNames.add(normalized);
    files.set(file.path, file);
  }
  const source = lock.busybox.correspondingSource;
  const required = [
    ...lockedNotices,
    ['python/python.exe', null, lock.python.pythonExeSha256],
    ['python/python38.dll', null, lock.python.pythonDllSha256],
    ['busybox/busybox64.exe', lock.busybox.bytes, lock.busybox.sha256],
    ['busybox/' + source.filename, source.bytes, source.sha256],
  ];
  for (const [name, size, digest] of required) {
    const item = files.get(name);
    requireThat(item?.sha256 === digest && (size === null ? item.bytes > 0 : item.bytes === size), 'OFFICE_STAGING_PIN:' + name);
  }
  for (const wheel of lock.python.wheels) {
    requireThat(wheel.licenseArchivePaths.every((name) => files.has('python/Lib/site-packages/' + name)), 'OFFICE_STAGING_WHEEL_NOTICE');
  }
  requireThat(files.get('busybox/SOURCE.txt')?.bytes > 0, 'OFFICE_STAGING_SOURCE_NOTICE');
  return files;
}

const windowsDateTimeTicks = (value) => typeof value === 'string' && /^[1-9][0-9]{17,18}$/.test(value) &&
  BigInt(value) >= 504911232000000000n && BigInt(value) <= 3155378975999999999n;

function checkOfficeCancel(read, summary, request, frames, result) {
  const control = parse(read('evidence/a9-78-office-cancel-control.json'));
  const c = summary.cancel;
  const marker = /^A9_RELEASE_CHILD:(\d+):(\d+)\r?\n$/.exec(result.output);
  requireThat(exactKeys(c, [
    'helper_pid', 'helper_start_ticks', 'root_pid', 'root_parent_pid', 'root_start_ticks',
    'child_pid', 'child_parent_pid', 'child_start_ticks', 'root_exit_code', 'child_exit_code', 'helper_exit_code',
    'control_written', 'identity_pinned_before_control', 'root_alive_after_helper_exit', 'child_alive_after_helper_exit',
    'lifecycle_settled', 'frame_times_ms', 'elapsed_ms',
  ]), 'OFFICE_CANCELED_TREE');
  const pids = [c.helper_pid, c.root_pid, c.child_pid];
  const ticks = [c.helper_start_ticks, c.root_start_ticks, c.child_start_ticks];
  requireThat(equal(control, { schemaVersion: 3, type: 'cancel', requestId: request.requestId }) &&
    marker && marker[1] === String(c.child_pid) && marker[2] === c.child_start_ticks &&
    pids.every(validPid) && new Set(pids).size === 3 && ticks.every(windowsDateTimeTicks) &&
    BigInt(ticks[0]) <= BigInt(ticks[1]) && BigInt(ticks[1]) <= BigInt(ticks[2]) &&
    result.started.helperPid === c.helper_pid && result.started.childPid === c.root_pid &&
    c.root_parent_pid === c.helper_pid && c.child_parent_pid === c.root_pid && c.control_written === true &&
    c.identity_pinned_before_control === true && c.lifecycle_settled === true && c.root_exit_code === 1 &&
    c.child_exit_code === 1 && c.helper_exit_code === 0 &&
    c.root_alive_after_helper_exit === false && c.child_alive_after_helper_exit === false &&
    uint(c.elapsed_ms) && c.elapsed_ms > 0 && c.elapsed_ms < 30000 &&
    Array.isArray(c.frame_times_ms) && c.frame_times_ms.length === frames.length && c.frame_times_ms.every((t, i, all) =>
      uint(t) && t <= c.elapsed_ms && (i === 0 || t >= all[i - 1])), 'OFFICE_CANCELED_TREE');
}

function checkPythonOutput(output, request, lock, officePath, stagedFiles) {
  const probe = JSON.parse(output);
  const modules = ['openpyxl', 'et_xmlfile', 'xlrd'];
  requireThat(exactKeys(probe, ['marker', 'runtime', 'utf8_mode', 'no_bytecode', 'cwd', 'script', 'executable', 'wheels', 'wheel_files']) &&
    probe.marker === 'A9_D013_中文' && probe.runtime === lock.python.version && probe.utf8_mode === 1 && probe.no_bytecode === true &&
    samePath(probe.cwd, request.cwd) && samePath(probe.script, request.command) && samePath(probe.executable, request.executable) &&
    exactKeys(probe.wheels, modules) && exactKeys(probe.wheel_files, modules), 'OFFICE_PYTHON_OUTPUT');
  const site = win.join(officePath, 'python', 'Lib', 'site-packages');
  for (const [index, module] of modules.entries()) {
    const moduleFile = probe.wheel_files[module];
    const relative = drivePath(moduleFile) ? win.relative(site, moduleFile) : '';
    requireThat(probe.wheels[module] === lock.python.wheels[index].version && relative.startsWith(module + '\\') &&
      stagedFiles.has('python/Lib/site-packages/' + relative.replaceAll('\\', '/')), 'OFFICE_WHEEL_BINDING:' + module);
  }
}

function checkOffice(read, build, helperSha, lockBytes, contract) {
  const summary = parse(read('evidence/a9-78-office.json'));
  const manifest = read('evidence/a9-78-office-inputs-manifest.json');
  const manifestSha = hash(manifest);
  const staged = parse(manifest);
  const lock = parse(lockBytes);
  const lockSha = hash(lockBytes);
  requireThat(summary.schema_version === 1 && summary.run_id === build.run_id && summary.source_commit === build.source_commit &&
    summary.revision === build.revision && summary.helper_sha256 === helperSha && equal(summary.cases, contract.cases) &&
    summary.office_input_lock_sha256 === lockSha && summary.office_manifest_sha256 === manifestSha &&
    staged.schemaVersion === 1 && staged.inputLockSha256 === lockSha && staged.profileId === lock.profileId && staged.status === 'PRE_ADMISSION',
  'OFFICE_RUN_BINDING');
  const stagedFiles = checkStaging(read, staged, lock, lockSha);
  requireThat(drivePath(summary.tested_helper_path) && drivePath(summary.replacement_helper_path), 'OFFICE_PHYSICAL_LAYOUT');
  const pkg = win.resolve(summary.tested_helper_path, '../../../..');
  const fixtureRoot = win.dirname(pkg);
  const runner = 'resources\\native\\runner\\spike02_helper.exe';
  const replacement = win.join(fixtureRoot, 'replacement');
  requireThat(win.basename(pkg) === '中文 空格' && win.basename(fixtureRoot) === 'a9-78-d017-' + build.run_id.slice(0, 12) &&
    samePath(summary.tested_helper_path, win.join(pkg, runner)) &&
    samePath(summary.replacement_helper_path, win.join(replacement, runner)), 'OFFICE_PHYSICAL_LAYOUT');
  const officePath = win.join(pkg, 'resources', 'native', 'office');
  const replacementOffice = win.join(replacement, 'resources', 'native', 'office');
  const work = win.join(pkg, '中文 work');
  const requests = new Map();
  for (const name of contract.cases) {
    const stem = 'evidence/a9-78-office-' + name + '-';
    const request = parse(read(stem + 'request.json'));
    requests.set(name, request);
    const schema = name === 'legacy-schema' ? 2 : 3;
    const python = ['python', 'cancel', 'python-bad-argv', 'python-replaced-image'].includes(name);
    const pdf = name === 'pdf' || name.startsWith('pdf-');
    const replacementImage = ['replaced-image', 'python-replaced-image', 'pdf-replaced-image'].includes(name);
    const relativeExe = pdf ? 'pdf\\a9_pdf_text.exe' : python ? 'python\\python.exe' : 'busybox\\busybox64.exe';
    const executable = name === 'pdf-wrong-path' ? win.join(work, 'a9_pdf_text.exe') :
      name === 'wrong-path' ? win.join(pkg, 'busybox64.exe') :
      win.join(replacementImage ? replacementOffice : officePath, relativeExe);
    const cwd = ['python', 'busybox', 'pdf'].includes(name) ? work : win.join(pkg, name === 'cancel' ? 'cancel' : 'rejections');
    const command = pdf ? '--text-v1' : python ? win.join(name === 'cancel' ? cwd : work, 'a9-run.py') : boxCommand;
    let argv = pdf ? [command] : python ? ['-X', 'utf8', '-B', command] : ['ash', '-c', command];
    if (name === 'pdf-bad-argv') argv.push('other.pdf');
    // The frozen PS 5.1 fixture appends a fourth argument through array addition.
    if (name === 'bad-argv') argv.push('; printf BAD_ARGV');
    if (name === 'python-bad-argv') argv = ['-c', 'print("BAD_ARGV")'];
    const keys = schema === 3 ? [...currentUserRequestKeys, 'outputEncoding'] : currentUserRequestKeys;
    const overlay = name === 'env-overlay-reject' ? { A9_MODE: overlayMarker } : {};
    requireThat(exactKeys(request, keys) && request.requestId === 'd013-a9-78-' + name && request.schemaVersion === schema &&
      request.profileId === 'a9-trusted-shell-current-user-v' + (schema - 1) &&
      request.shellKind === (pdf ? 'pdf' : python ? 'python' : 'busybox') &&
      request.shellSource === (name === 'explicit-shell' ? 'workspace_explicit' : 'package_fixed') &&
      request.shellVersion === (pdf ? 'text-v1' : python ? lock.python.version : lock.busybox.version) &&
      request.managed === (name === 'managed-reject') && request.deadlineMode === 'none' && samePath(request.cwd, cwd) &&
      request.command === command && equal(request.argv, argv) && equal(request.envOverlay, overlay) &&
      (schema === 2 || equal(request.outputEncoding, { stdout: 'utf-8', stderr: 'utf-8' })) &&
      expectedDigest(request.shellIdentity) && samePath(request.executable, executable) && samePath(request.shellPath, executable) &&
      request.maxStdoutBytes === 8192 && request.maxStderrBytes === 8192 &&
      read(stem + 'stderr.bin').length === 0, 'OFFICE_REQUEST:' + name);
    const pin = pdf ? contract.pdf_sha256 : python ? lock.python.pythonExeSha256 : lock.busybox.sha256;
    requireThat(expectedDigest(pin) &&
      (request.shellIdentity !== pin) === (name === 'wrong-declared-hash' || name === 'pdf-wrong-hash' || replacementImage) &&
      (name !== 'pdf-wrong-hash' || request.shellIdentity === 'a'.repeat(64)) &&
      (name !== 'pdf-replaced-image' || request.shellIdentity === lock.python.pythonExeSha256),
      'OFFICE_REQUEST_PIN:' + name);
    const frames = parseLines(read(stem + 'stdout.jsonl'), 'OFFICE_FRAME_CAPTURE:' + name);
    const result = checkOfficeFrames(frames, request, name);
    if (name === 'python') checkPythonOutput(result.output, request, lock, officePath, stagedFiles);
    if (name === 'busybox') requireThat(result.output === 'A9_BOX_OK' &&
      read('evidence/a9-78-office-busybox-marker.bin').equals(Buffer.from('A9_BOX_FILE')), 'OFFICE_BUSYBOX_OUTPUT');
    if (name === 'cancel') checkOfficeCancel(read, summary, request, frames, result);
    if (name === 'pdf') {
      const payload = JSON.parse(result.output);
      requireThat(payload.schemaVersion === 1 && Array.isArray(payload.pages) &&
        equal(payload.pages.map((page) => page.page), [1, 2]) &&
        payload.pages[0].text.includes('中文中文') && payload.pages[0].text.includes('Amount\t12.50') &&
        payload.pages[1].text.includes('Page two, total 25.00'), 'OFFICE_PDF_TEXT');
    }
  }
  requireThat(requests.get('wrong-declared-hash').shellIdentity === requests.get('replaced-image').shellIdentity,
    'OFFICE_REPLACEMENT_BINDING');
  return { fixtureRoot, manifestSha };
}

function checkPerfContract(profile) {
  const contract = profile.office_contract.perf_contract;
  if (profile.revision !== 'a9-78-office-pdf-r3') {
    requireThat(contract === undefined, 'PERF_CONTRACT');
    return null;
  }
  requireThat(profile.office_contract.helper_version ===
    'win7-agent-helper 1.4.5-d013-v27-office-pdf win7-x64 profiles=v1-low-risk,v2-current-user,v3-streaming,v3-managed-release,v3-package-office,v3-package-office-pdf' &&
    profile.source_contract?.concurrency === '64k-blocking-reader-threads+256k-bounded-backpressure+single-file-sha256' &&
    exactKeys(contract, ['schema_version', 'revision', 'helper_version', 'reader_threads', 'pipe_buffer_bytes',
      'writer_queue_bytes', 'backpressure_wait_ms', 'single_file_sha256', 'required_kernel32_apis']) &&
    contract.schema_version === 1 && contract.revision === 'v27' &&
    contract.helper_version === profile.office_contract.helper_version &&
    contract.reader_threads === true && contract.pipe_buffer_bytes === 65536 &&
    contract.writer_queue_bytes === 262144 && contract.backpressure_wait_ms === 5000 &&
    contract.single_file_sha256 === true &&
    equal(contract.required_kernel32_apis, ['InitializeConditionVariable', 'SleepConditionVariableCS', 'WakeAllConditionVariable']),
  'PERF_CONTRACT');
  return contract;
}

function dumpbinKernel32Apis(raw) {
  const sections = new Map();
  let current = null;
  for (const line of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const dll = /^\s*([A-Z0-9_.-]+\.DLL)\s*$/i.exec(line);
    if (dll) {
      current = dll[1].toUpperCase();
      if (!sections.has(current)) sections.set(current, new Set());
      continue;
    }
    if (/^\s*Summary\s*$/i.test(line)) { current = null; continue; }
    if (current === null) continue;
    const api = /^\s+[0-9A-Fa-f]+\s+([A-Za-z_][A-Za-z0-9_?@$]*)\s*$/.exec(line);
    if (api) sections.get(current).add(api[1]);
  }
  return sections;
}

function checkPerfKernel32Apis(read, helper, profile, contract) {
  if (contract === null) return;
  const actual = inspectV26Pe(helper, profile).importsByDll.get('kernel32.dll');
  const listed = dumpbinKernel32Apis(text(read('evidence/pe-helper-imports.txt'))).get('KERNEL32.DLL');
  requireThat(Array.isArray(contract.required_kernel32_apis) && contract.required_kernel32_apis.length > 0 &&
    contract.required_kernel32_apis.every((api) => actual?.includes(api) && listed?.has(api)), 'PERF_KERNEL32_API');
}

function checkBuild(archive, kit, profile) {
  const perfContract = checkPerfContract(profile);
  const { files, rawHash, read } = archive;
  const description = parse(read('RETURN_PACKAGE_MANIFEST.json'));
  const build = parse(read('evidence/build-result.json'));
  const binding = parse(read('evidence/validation-binding.json'));
  const environment = parse(read('evidence/environment.json'));
  const kitLock = parse(kit.read('input-lock.json'));
  const evidence = profile.delivery.evidence;
  const helper = read('output/helper.exe');
  const helperSha = hash(helper);
  const required = ['output/helper.exe', ...kitCopies, ...evidence];
  const actual = [...files.keys()].filter((name) => name !== 'RETURN_PACKAGE_MANIFEST.json');
  requireThat(equal(actual.sort(), [...required].sort()), 'FILE_SET');
  for (const name of kitCopies) requireThat(read(name).equals(kit.read(name)), `KIT_BINDING:${name}`);
  checkFiles(description.files, required, read);
  checkFiles(binding.files, evidence.filter((name) => name !== 'evidence/validation-binding.json'), read);
  requireThat([description, build, binding].every((record) =>
    record.run_id === build.run_id && record.source_commit === kitLock.source_commit && record.status === 'PASS') &&
    description.schema_version === 1 && binding.schema_version === 1 && build.schema_version === 4 &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(build.run_id) &&
    description.candidate_eligible === false && build.candidate_eligible === false &&
    build.profile === profile.profile && binding.profile === profile.profile && build.revision === profile.revision &&
    binding.helper_sha256 === helperSha && build.helper_profile === profile.office_contract.helper_profile && build.helper_protocol === 3 &&
    build.win7_validation === 'NOT_PERFORMED' && build.fixture_cleanup === 'PASS' && build.office_smoke === 'PASS' &&
    ['logic_tests', 'process_capture_selftest', 'win10_smoke', 'pe_api_crt_analysis'].every((key) => build[key] === 'PASS') &&
    description.authorized_inputs.input_lock_sha256 === hash(kit.read('input-lock.json')) &&
    description.authorized_inputs.package_manifest_sha256 === hash(kit.read('PACKAGE_MANIFEST.json')), 'RUN_BINDING');
  checkFiles(build.artifacts, ['helper.exe'], (name) => read(`output/${name}`));
  const checks = parse(read('evidence/input-verification.json'));
  requireThat(checks.status === 'PASS' && checks.sources?.length === kitLock.sources.length &&
    checks.sources.every((actual, index) => {
      const expected = kitLock.sources[index];
      return actual.path === expected.path && actual.sha256 === expected.sha256 &&
        actual.size === expected.size && actual.status === 'PASS';
    }), 'SOURCE_CLOSURE');
  requireThat(environment.os_probe === 'runtime-version+readonly-HKLM' && /^Windows 10 /.test(environment.os_caption) &&
    /^10\.0\./.test(environment.os_version) && Number(environment.os_build) >= 10240 && Number(environment.os_build) < 22000 &&
    /^16\.11\./.test(environment.visual_studio_version) && /^14\.29\./.test(environment.msvc_version) &&
    environment.windows_sdk_version === '10.0.19041.0' && environment.platform_toolset === 'v142' &&
    environment.ordinary_user === true && environment.token_is_elevated === false && [1, 3].includes(environment.token_elevation_type) &&
    environment.integrity_sid === 'S-1-16-8192' && environment.integrity_rid === 8192 &&
    environment.job_probe_ok === true && environment.in_host_job === false && environment.network_required === false &&
    Number.isInteger(environment.session_id) && environment.session_id > 0 && /^S-1-[0-9]+(?:-[0-9]+){2,}$/.test(environment.user_sid),
  'ORDINARY_USER_ENVIRONMENT');
  const toolchain = checkToolchain(read, environment, build, profile);
  checkBuildCapture(read, binding, build, helperSha, profile.office_contract.helper_version);
  checkPerfKernel32Apis(read, helper, profile, perfContract);
  checkPe(read, helper, helperSha, profile, toolchain.dumpbin, kit.read('helper.exe.manifest'));
  verifyStreamingEvidence(read);
  verifyV26ManagedEvidence(read);
  const office = checkOffice(read, build, helperSha, kit.read(officeLock), profile.office_contract);
  checkLegacySmoke(read, office.fixtureRoot, toolchain.system32);
  return {
    run_id: build.run_id, zip_sha256: rawHash, helper_sha256: helperSha,
    toolchain_sha256: toolchain.d017Sha, v26_tools_sha256: toolchain.v26Sha, office_manifest_sha256: office.manifestSha,
  };
}

export function verifyReturns(kitFile, expectedKitSha, first, second, pdfBasis) {
  requireThat(expectedDigest(expectedKitSha), 'EXPECTED_KIT_HASH_REQUIRED');
  const kitCheck = pdfBasis ? verifyPdfKit(pdfBasis.base, pdfBasis.commit, kitFile, expectedKitSha)
    : verifyKit(kitFile, expectedKitSha);
  const kit = openArchive(kitFile);
  requireThat(kit.rawHash === expectedKitSha, 'KIT_CHANGED_AFTER_VERIFICATION');
  const profile = parse(kit.read('build-profile.json'));
  const builds = [first, second].map((file) => checkBuild(openArchive(file), kit, profile));
  const [a, b] = builds;
  requireThat(a.run_id !== b.run_id && a.zip_sha256 !== b.zip_sha256 && a.helper_sha256 === b.helper_sha256 &&
    a.toolchain_sha256 === b.toolchain_sha256 && a.v26_tools_sha256 === b.v26_tools_sha256 &&
    a.office_manifest_sha256 === b.office_manifest_sha256, 'INDEPENDENT_BUILDS_OR_REPRODUCIBILITY');
  return { status: 'READY_FOR_INDEPENDENT_RETURN_REVIEW', revision: kitCheck.revision, source_commit: kitCheck.source_commit, builds,
    win7_validation: 'NOT_PERFORMED' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 && args.length !== 6) {
      throw new Error('usage: verify-return.mjs <kit.zip> <expected-kit-sha256> <return-a.zip> <return-b.zip> [<r2-kit.zip> <pdf-source-commit>]');
    }
    const [kit, sha, first, second, base, commit] = args;
    process.stdout.write(JSON.stringify(verifyReturns(kit, sha, first, second, base ? { base, commit } : undefined), null, 2) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
