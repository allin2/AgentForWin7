// SURROGATE only. These generated ZIPs exercise the real return verifier.
// They are never Windows build artifacts or executable runtime evidence.
import fs from 'node:fs';
import path from 'node:path';
import { getZipEntry, writeDeterministicZip } from '../../../scripts/release/zip-utils.mjs';
import { syntheticV25Pe } from '../../../scripts/release/test/v25-evidence-fixture.mjs';
import { syntheticV26Evidence, syntheticV26ManagedEvidence } from '../../../scripts/release/test/v26-evidence-fixture.mjs';
import { hash, officeLock } from './prepare-kit.mjs';

const win = path.win32;
const kitCopies = ['PACKAGE_MANIFEST.json', 'input-lock.json', 'build-profile.json', 'helper.exe.manifest'];
const exitChecks = ['logic', 'capture', 'version', 'v1_smoke', 'v1_cancel', 'v2_smoke', 'v2_cancel', 'v2_overlay_reject', 'v3_streaming'];
const asJson = (value) => JSON.stringify(value) + '\n';
const asJsonl = (values) => values.map(asJson).join('');
const asBytes = (value) => Buffer.isBuffer(value) ? value : Buffer.from(value);
const asEntry = ([path, value]) => ({ path, size: asBytes(value).length, sha256: hash(asBytes(value)) });

const tokenAudit = {
  source: 'suspended_child_process_token', verified: true, tokenMode: 'current_user', tokenType: 'primary',
  sameUser: true, restrictedToken: false, lowIntegrity: false, integritySid: 'S-1-16-8192', integrityRid: 8192,
};
const hostJob = { detected: false, breakaway: 'none', limitFlags: 0, childJobAssignmentVerified: true };
const ready = { childJobAssignmentVerified: true, inputDetached: true, stdoutCaptureReady: true, stderrCaptureReady: true };
const boxCommand = 'printf %s A9_BOX_FILE > busybox-marker.txt && printf %s A9_BOX_OK';
const cmdExe = 'C:\\Windows\\System32\\cmd.exe';
const overlayMarker = 'D013_FORBIDDEN_OVERLAY_VALUE';

const officeRejections = {
  'pdf-bad-argv': ['SHELL_HOST_REJECTED', 'packaged PDF argv does not match its fixed template'],
  'pdf-wrong-path': ['SHELL_HOST_REJECTED', 'packaged executable is outside its fixed package path'],
  'pdf-wrong-hash': ['SHELL_IDENTITY_REJECTED', 'packaged executable does not match the declared SHA-256'],
  'pdf-replaced-image': ['SHELL_IDENTITY_REJECTED', 'packaged PDF does not match its built-in SHA-256 pin'],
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
};

// Digests come from the locked upstream artifacts or the stager's literal bytes.
const stagedFiles = [
  { path: 'busybox/LICENSE', bytes: 18348, sha256: 'bbfc9843646d483c334664f651c208b9839626891d8f17604db2146962f43548' },
  { path: 'python/LICENSE.txt', bytes: 32628, sha256: 'f830ec5b33c5ce41bf667d7fb4e395c5ee6fe20a108baebc99be565f0ef0907d' },
  { path: 'python/Lib/site-packages/openpyxl-3.1.5.dist-info/LICENCE.rst', bytes: 1131, sha256: '0c84bb42f5d367e5ebf9fc2dde35b16141df5ee0fdc189250858bc6c5560f69e' },
  { path: 'python/Lib/site-packages/et_xmlfile-2.0.0.dist-info/LICENCE.rst', bytes: 1131, sha256: '0c84bb42f5d367e5ebf9fc2dde35b16141df5ee0fdc189250858bc6c5560f69e' },
  { path: 'python/Lib/site-packages/et_xmlfile-2.0.0.dist-info/LICENCE.python', bytes: 14688, sha256: '4ccdaaebc0f44b83720ec0399bb7ab329adce067dd62f73c5535a2dc05628ab2' },
  { path: 'python/Lib/site-packages/xlrd-1.2.0.dist-info/LICENSE', bytes: 3771, sha256: 'b5a5dbce60265e305a815a6cb83ed07f24519d8ba644f2a307994488bced8815' },
  { path: 'python/python38._pth', bytes: 33, sha256: '80fe2242bfbee90f38a6458f3a7d32e69c6f99fb6e2a80c10c68e9bafcd11715' },
];
const modules = ['openpyxl', 'et_xmlfile', 'xlrd'];
const stagedModulePath = (name) => 'python/Lib/site-packages/' + name + '/__init__.py';
const fakeHash = (label) => hash(Buffer.from(label, 'utf8'));

function makeToolchain(profile, runId) {
  const x86Programs = 'C:\\Program Files (x86)';
  const visualStudio = win.join(x86Programs, 'Microsoft Visual Studio', '2019', 'BuildTools');
  const msvcVersion = '14.29.30133';
  const vc = win.join(visualStudio, 'VC', 'Tools', 'MSVC', msvcVersion);
  const vcBin = win.join(vc, 'bin', 'Hostx64', 'x64');
  const sdk = win.join(x86Programs, 'Windows Kits', '10');
  const sdkVersion = profile.build_host.windows_sdk_version;
  const sdkInclude = win.join(sdk, 'Include', sdkVersion);
  const sdkLib = win.join(sdk, 'Lib', sdkVersion);
  const libraries = [win.join(vc, 'lib', 'x64'), win.join(sdkLib, 'ucrt', 'x64'), win.join(sdkLib, 'um', 'x64')];
  const compiler = win.join(vcBin, 'cl.exe');
  const buildPython = 'D:\\tools\\Python 3.8\\python.exe';
  const tools = [
    compiler, win.join(vcBin, 'dumpbin.exe'), win.join(sdk, 'bin', sdkVersion, 'x64', 'mt.exe'),
    win.join(x86Programs, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', buildPython,
    ...['link.exe', 'c1xx.dll', 'c2.dll'].map((name) => win.join(vcBin, name)),
    ...['libcmt.lib', 'libcpmt.lib', 'libvcruntime.lib'].map((name) => win.join(libraries[0], name)),
    win.join(libraries[1], 'libucrt.lib'),
    ...['kernel32.lib', 'advapi32.lib', 'user32.lib'].map((name) => win.join(libraries[2], name)),
  ];
  const files = tools.map((filename) => ({
    path: filename, size: 4096, sha256: fakeHash(win.basename(filename)), version: filename.endsWith('.lib') ? null : '1.0.0.0',
  }));
  return {
    environment: {
      schema_version: 1, status: 'PASS', os_probe: 'runtime-version+readonly-HKLM', os_caption: 'Windows 10 Pro',
      os_version: '10.0.19045.0', os_build: '19045', os_installation_type: 'Client', os_update_revision: 123,
      visual_studio_path: visualStudio, visual_studio_version: '16.11.40.0', msvc_version: msvcVersion, compiler,
      build_python: buildPython, powershell: '5.1.19041.1', windows_sdk_version: sdkVersion, platform_toolset: 'v142',
      identity_schema_version: 1, identity_probe: 'win32-process-token',
      ordinary_user: true, token_is_elevated: false, token_elevation_type: 1, integrity_sid: 'S-1-16-8192',
      integrity_rid: 8192, job_probe_ok: true, in_host_job: false, network_required: false, session_id: 1,
      user_sid: 'S-1-5-21-1-2-3-1001',
    },
    toolchain: {
      schema_version: 1, run_id: runId, files, libraries,
      includes: [win.join(vc, 'include'), ...['ucrt', 'shared', 'um', 'winrt'].map((name) => win.join(sdkInclude, name))],
      compile_flags: profile.build_flags.compile, link_flags: profile.build_flags.link, path_map: profile.build_flags.path_map,
    },
    v26Tools: { schema_version: 1, tools: files.slice(0, 5).map(({ path, sha256 }) => ({ path, sha256 })) },
  };
}

function legacyEvidence(evidence, fixtureRoot) {
  const smokeRoot = win.join(fixtureRoot, 'legacy');
  for (const [stem, canceled] of [['smoke', false], ['cancel-smoke', true]]) {
    const response = JSON.parse(evidence.get(stem + '-stdout.txt'));
    const cwd = win.join(smokeRoot, canceled ? 'cancel-allowed' : 'allowed');
    const protectedDir = win.join(smokeRoot, 'protected');
    const request = {
      schema_version: 1, requestId: response.requestId,
      executable: canceled ? win.join(win.dirname(cmdExe), 'ping.exe') : cmdExe,
      argv: canceled ? ['-t', '127.0.0.1'] : ['/d', '/s', '/c', 'echo D013_NATIVE_SMOKE'],
      workingDirectory: cwd, timeoutMs: 10000, idleTimeoutMs: 5000, maxOutputSize: 4096,
      allowedDirectories: [cwd], protectedDirectories: canceled ? [] : [protectedDir],
      aclPolicy: { acceptanceRoot: fixtureRoot, perRunRoot: smokeRoot },
    };
    const input = canceled ? [request, { schema_version: 1, type: 'cancel', requestId: request.requestId }] : [request];
    evidence.set(stem + '-stdin.jsonl', asJsonl(input));
    response.exitCode = canceled ? 1 : 0;
    response.executionTimeMs = 12;
    response.hostJob = hostJob;
    response.outputTruncated = false;
    response.stdoutBase64 = Buffer.from(canceled ? '' : 'D013_NATIVE_SMOKE\r\n').toString('base64');
    response.stderrBase64 = '';
    response.stdoutSize = Buffer.from(response.stdoutBase64, 'base64').length;
    response.stderrSize = 0;
    response.aclChanges[0].path = cwd;
    if (!canceled) response.aclChanges[1].path = protectedDir;
    evidence.set(stem + '-stdout.txt', asJson(response));
  }
  const cwd = win.join(smokeRoot, 'v25-current-user');
  const cmd = 'if defined AZURE_OPENAI_KEY (exit /b 41) else if defined CUSTOM_PROVIDER_KEY (exit /b 42) ' +
    'else if defined NODE_EXTRA_CA_CERTS (exit /b 43) else if defined SSLKEYLOGFILE (exit /b 44) ' +
    'else if defined NODE_DEBUG (exit /b 45) else if defined NODE_DEBUG_NATIVE (exit /b 46) ' +
    'else if defined NODE_PRESERVE_SYMLINKS (exit /b 47) else if defined NODE_ICU_DATA (exit /b 48) ' +
    'else if defined NODE_NO_WARNINGS (exit /b 49) else (> "%A9_D013_MARKER_PATH%" <nul set /p "=%A9_D013_SMOKE%" & type "%A9_D013_MARKER_PATH%")';
  const request = {
    schemaVersion: 2, profileId: 'a9-trusted-shell-current-user-v1', requestId: 'd013-v25-smoke',
    executable: cmdExe, shellPath: cmdExe, shellKind: 'cmd', shellSource: 'automatic',
    shellVersion: '10.0.19041.1', shellIdentity: fakeHash('cmd.exe'), cwd, command: cmd, argv: ['/d', '/s', '/c', cmd],
    envOverlay: { A9_D013_SMOKE: 'D013_V25_CURRENT_USER', A9_D013_MARKER_PATH: win.join(cwd, '中文 空格', 'cmd-current-user.txt') },
    maxStdoutBytes: 4096, maxStderrBytes: 4096, managed: false, deadlineMode: 'none',
  };
  evidence.set('v25-smoke-request.json', JSON.stringify(request));
  const v2Cancel = {
    ...request, requestId: 'd013-v25-cancel', managed: true, envOverlay: {},
    command: 'ping -t 127.0.0.1', argv: ['/d', '/s', '/c', 'ping -t 127.0.0.1'],
  };
  evidence.set('v25-cancel-smoke-stdin.jsonl', asJsonl([v2Cancel, {
    schemaVersion: 2, type: 'cancel', requestId: v2Cancel.requestId,
  }]));
  const overlay = { ...request, requestId: 'd013-v25-env-overlay-reject', envOverlay: { NODE_DEBUG: overlayMarker } };
  evidence.set('v25-env-overlay-reject-stdin.jsonl', asJson(overlay));
  evidence.set('v25-env-overlay-reject-stdout.txt', asJson({
    schemaVersion: 2, requestId: overlay.requestId, type: 'error', error: 'JSON_PARSE_FAILED',
    message: 'invalid request: invalid or forbidden environment overlay entry',
  }));
  for (const [stem, canceled] of [['v25-smoke', false], ['v25-cancel-smoke', true]]) {
    const [start, finish] = evidence.get(stem + '-stdout.txt').split('\n').map(JSON.parse);
    Object.assign(start, { helperPid: 122, tokenAudit });
    Object.assign(finish, {
      exitCode: canceled ? 1 : 0, executionTimeMs: 12, tokenAudit, hostJob, outputTruncated: false, stderrBase64: '',
      stdoutSize: Buffer.from(finish.stdoutBase64, 'base64').length, stderrSize: 0,
    });
    const output = asJsonl([start, finish]);
    evidence.set(stem + '-stdout.txt', output);
    if (!canceled) evidence.set('v25-smoke-response.jsonl', output);
  }
}

function officeEvidence(evidence, { caseNames, fixtureRoot, runId, revision, source, helperSha, officeLockBytes, pdfSha }) {
  const lock = JSON.parse(officeLockBytes);
  const officeSha = hash(officeLockBytes);
  const pkg = win.join(fixtureRoot, '中文 空格');
  const native = win.join(pkg, 'resources', 'native');
  const alternate = win.join(fixtureRoot, 'replacement', 'resources', 'native');
  const runner = win.join('runner', 'spike02_helper.exe');
  const pythonExe = win.join(native, 'office', 'python', 'python.exe');
  const busyboxExe = win.join(native, 'office', 'busybox', 'busybox64.exe');
  const sourcePackage = lock.busybox.correspondingSource;
  const inputs = {
    schemaVersion: 1, profileId: lock.profileId, status: 'PRE_ADMISSION', inputLockSha256: officeSha,
    files: [
      ...stagedFiles,
      { path: 'python/python.exe', bytes: 101000, sha256: lock.python.pythonExeSha256 },
      { path: 'python/python38.dll', bytes: 4100000, sha256: lock.python.pythonDllSha256 },
      { path: 'busybox/busybox64.exe', bytes: lock.busybox.bytes, sha256: lock.busybox.sha256 },
      { path: 'busybox/' + sourcePackage.filename, bytes: sourcePackage.bytes, sha256: sourcePackage.sha256 },
      { path: 'busybox/SOURCE.txt', bytes: 256, sha256: fakeHash('BusyBox source notice') },
      ...modules.map((name) => ({ path: stagedModulePath(name), bytes: 100, sha256: fakeHash(name) })),
    ],
  };
  const manifest = asJson(inputs);
  evidence.set('a9-78-office-inputs-manifest.json', manifest);
  evidence.set('office-stage-stdout.txt', asJson({ status: 'PRE_ADMISSION', files: inputs.files.length, inputLockSha256: officeSha }));
  evidence.set('office-stage-stderr.txt', '');
  evidence.set('a9-78-office-busybox-marker.bin', 'A9_BOX_FILE');
  const cancel = {
    helper_pid: 411, root_pid: 412, child_pid: 413, root_parent_pid: 411, child_parent_pid: 412,
    helper_start_ticks: '639000000000000001', root_start_ticks: '639000000000000002', child_start_ticks: '639000000000000003',
    root_exit_code: 1, child_exit_code: 1, helper_exit_code: 0, control_written: true, identity_pinned_before_control: true,
    root_alive_after_helper_exit: false, child_alive_after_helper_exit: false, lifecycle_settled: true,
    frame_times_ms: [60, 360, 626], elapsed_ms: 645,
  };
  evidence.set('a9-78-office.json', asJson({
    schema_version: 1, run_id: runId, source_commit: source, revision, helper_sha256: helperSha,
    tested_helper_path: win.join(native, runner), replacement_helper_path: win.join(alternate, runner),
    office_input_lock_sha256: officeSha, office_manifest_sha256: fakeHash(manifest), cases: caseNames, cancel,
  }));
  for (const name of caseNames) {
    const python = ['python', 'cancel', 'python-bad-argv', 'python-replaced-image'].includes(name);
    const pdf = name === 'pdf' || name.startsWith('pdf-');
    const isCancel = name === 'cancel';
    const isReplacement = name === 'replaced-image' || name === 'python-replaced-image';
    const schemaVersion = name === 'legacy-schema' ? 2 : 3;
    const requestId = 'd013-a9-78-' + name;
    const profileId = 'a9-trusted-shell-current-user-v' + (schemaVersion - 1);
    const cwd = win.join(pkg, ['python', 'busybox', 'pdf'].includes(name) ? '中文 work' : isCancel ? 'cancel' : 'rejections');
    const pdfDirectory = name === 'pdf-wrong-path' ? win.join(pkg, '中文 work') :
      win.join(name === 'pdf-replaced-image' ? alternate : native, 'office', 'pdf');
    const executable = pdf ? win.join(pdfDirectory, 'a9_pdf_text.exe')
      : isReplacement ? win.join(alternate, 'office', python ? 'python\\python.exe' : 'busybox\\busybox64.exe')
      : name === 'wrong-path' ? win.join(pkg, 'busybox64.exe') : python ? pythonExe : busyboxExe;
    const command = pdf ? '--text-v1' : python ? win.join(isCancel ? cwd : win.join(pkg, '中文 work'), 'a9-run.py') : boxCommand;
    const request = {
      schemaVersion, profileId, requestId, executable, shellPath: executable, shellKind: pdf ? 'pdf' : python ? 'python' : 'busybox',
      shellSource: name === 'explicit-shell' ? 'workspace_explicit' : 'package_fixed',
      shellVersion: pdf ? 'text-v1' : python ? lock.python.version : lock.busybox.version,
      shellIdentity: pdf ? (name === 'pdf-wrong-hash' ? 'a'.repeat(64) :
        name === 'pdf-replaced-image' ? lock.python.pythonExeSha256 : pdfSha) :
        isReplacement || name === 'wrong-declared-hash' ? fakeHash('replacement-' + (python ? 'python' : 'busybox'))
        : python ? lock.python.pythonExeSha256 : lock.busybox.sha256,
      command, argv: pdf ? [command] : python ? ['-X', 'utf8', '-B', command] : ['ash', '-c', command], cwd,
      envOverlay: name === 'env-overlay-reject' ? { A9_MODE: overlayMarker } : {},
      managed: name === 'managed-reject', deadlineMode: 'none', maxStdoutBytes: 8192, maxStderrBytes: 8192,
    };
    if (schemaVersion === 3) request.outputEncoding = { stdout: 'utf-8', stderr: 'utf-8' };
    if (name === 'bad-argv') {
      // Preserve the historical r1 surrogate for the exact verifier replay.
      if (revision === 'a9-78-office-r1') request.argv[2] += '; printf BAD_ARGV';
      else request.argv.push('; printf BAD_ARGV');
    }
    if (name === 'python-bad-argv') request.argv = ['-c', 'print("BAD_ARGV")'];
    if (name === 'pdf-bad-argv') request.argv.push('other.pdf');
    const stem = 'a9-78-office-' + name;
    evidence.set(stem + '-request.json', asJson(request));
    evidence.set(stem + '-stderr.bin', '');
    if (officeRejections[name]) {
      const [error, message] = officeRejections[name];
      evidence.set(stem + '-stdout.jsonl', asJson({ schemaVersion, requestId, type: 'error', error, message }));
      continue;
    }
    const marker = pdf ? asJson({ schemaVersion: 1, pages: [
      { page: 1, text: '中文中文\r\nAmount\t12.50' }, { page: 2, text: 'Page two, total 25.00' },
    ] }) : isCancel ? 'A9_RELEASE_CHILD:' + cancel.child_pid + ':' + cancel.child_start_ticks + '\r\n'
      : python ? asJson({
        marker: 'A9_D013_中文', runtime: lock.python.version, utf8_mode: 1, no_bytecode: true,
        cwd, script: command, executable: pythonExe,
        wheels: Object.fromEntries(modules.map((name, index) => [name, lock.python.wheels[index].version])),
        wheel_files: Object.fromEntries(modules.map((name) => [name, win.join(native, 'office', stagedModulePath(name))])),
      }) : 'A9_BOX_OK';
    const output = Buffer.from(marker);
    const id = { schemaVersion, requestId, profileId };
    evidence.set(stem + '-stdout.jsonl', asJsonl([
      { ...id, type: 'execution_started', helperPid: cancel.helper_pid, childPid: cancel.root_pid, ready, tokenAudit },
      { ...id, type: 'output_chunk', seq: 1, stream: 'stdout', streamOffset: 0, byteLength: output.length, dataBase64: output.toString('base64') },
      {
        ...id, type: 'execution_result', status: 'completed', exitCode: isCancel ? 1 : 0, executionTimeMs: 600,
        timedOut: false, idleTimedOut: false, canceled: isCancel, outputTruncated: false, containmentVerified: true,
        inputDetached: true, cleanupConfirmed: true, workDirAclModified: false, tokenAudit, hostJob, lastOutputSeq: 1,
        stdout: { rawBytesRead: output.length, emittedBytes: output.length, omittedBytes: 0 },
        stderr: { rawBytesRead: 0, emittedBytes: 0, omittedBytes: 0 },
      },
    ]));
    if (isCancel) evidence.set(stem + '-control.json', asJson({ schemaVersion, type: 'cancel', requestId }));
  }
}

function syntheticHelperPe(apis, additionalApisInAdvapi32) {
  if (!Array.isArray(apis) || apis.length === 0) throw new Error('SURROGATE_APIS_REQUIRED');
  const bytes = syntheticV25Pe({ api: apis[0] });
  let thunk = 0x288;
  if (additionalApisInAdvapi32) {
    // Leave the first KERNEL32 thunk followed by its zero terminator.
    thunk += 8;
    const descriptor = 0x214;
    bytes.writeUInt32LE(60, 0x98 + 124);
    bytes.writeUInt32LE(0xe00 + thunk, descriptor);
    bytes.writeUInt32LE(0x1120, descriptor + 12);
    bytes.writeUInt32LE(0xe00 + thunk, descriptor + 16);
    bytes.write('ADVAPI32.dll', 0x320, 'ascii');
  }
  // Names occupy unused .rdata between the first import name and the resource tree.
  let name = Math.ceil((0x342 + Buffer.byteLength(apis[0], 'ascii') + 1) / 8) * 8;
  for (const api of apis.slice(1)) {
    const nameRva = 0xe00 + name;
    bytes.writeUInt32LE(nameRva, thunk);
    bytes.write(api, name + 2, 'ascii');
    thunk += 8;
    name += Math.ceil((api.length + 3 + 7) / 8) * 8;
  }
  if (thunk > 0x300 || name > 0x400) throw new Error('SURROGATE_PE_IMPORT_OVERFLOW');
  return bytes;
}

export function syntheticOfficeReturn(kit, directory, label, buildNumber, mutate = () => {}, options = {}) {
  const runId = buildNumber === 1 ? 'ce58262a-ebbb-4cb3-b0a1-c417f8f9fa5a' : '88caea75-4857-407e-ba18-9357eee7160c';
  const fixtureRoot = 'C:\\Users\\Long Build User\\AppData\\Local\\Temp\\a9-78-d017-' + runId.slice(0, 12);
  const readKit = (name) => getZipEntry(kit, name);
  const kitLock = JSON.parse(readKit('input-lock.json'));
  const profile = JSON.parse(readKit('build-profile.json'));
  const identity = { run_id: runId, source_commit: kitLock.source_commit, status: 'PASS' };
  const requiredApis = profile.office_contract.perf_contract?.required_kernel32_apis ?? [];
  const importedApis = options.importedApis ?? ['GetLastError', ...requiredApis];
  const helper = syntheticHelperPe(importedApis, options.additionalApisInAdvapi32);
  const manifest = readKit('helper.exe.manifest');
  // RT_MANIFEST #1 starts at these offsets in the shared structural PE fixture.
  helper.writeUInt32LE(manifest.length, 0x44c);
  helper.writeUInt32LE(0xc00, 0x98 + 132);
  manifest.copy(helper, 0x500);
  const helperSha = hash(helper);
  const { environment, toolchain, v26Tools } = makeToolchain(profile, runId);
  const evidence = new Map(Object.entries({ ...syntheticV26Evidence(), ...syntheticV26ManagedEvidence() }));
  evidence.set('environment.json', asJson(environment));
  evidence.set('input-verification.json', asJson({
    schema_version: 1, status: 'PASS', sources: kitLock.sources.map((entry) => ({ ...entry, status: 'PASS' })),
  }));
  evidence.set('build-result.json', asJson({
    ...identity, schema_version: 4, stage: 'COMPLETE', candidate_eligible: false, profile: profile.profile,
    revision: profile.revision, helper_profile: profile.office_contract.helper_profile, helper_protocol: 3,
    win7_validation: 'NOT_PERFORMED', fixture_cleanup: 'PASS', office_smoke: 'PASS', logic_tests: 'PASS',
    process_capture_selftest: 'PASS', win10_smoke: 'PASS', pe_api_crt_analysis: 'PASS',
    artifacts: [asEntry(['helper.exe', helper])],
  }));
  evidence.set('d017-toolchain.json', asJson(toolchain));
  evidence.set('v26-tools.json', asJson(v26Tools));
  evidence.set('build-python-stdout.txt', 'cpython 3.8.10 8 win-amd64\r\n');
  evidence.set('build-python-stderr.txt', '');
  evidence.set('pe-helper-manifest.xml', manifest);
  evidence.set('pe-helper-headers.txt', '8664 machine (x64)\r\n20B magic # (PE32+)\r\n' +
    '6.01 operating system version\r\n6.01 subsystem version\r\n3 subsystem (Windows CUI)\r\n');
  const importedDlls = ['KERNEL32.DLL'];
  const extraDllSection = options.additionalApisInAdvapi32 ? '    ADVAPI32.dll\r\n' : '';
  if (extraDllSection) {
    importedDlls.push('ADVAPI32.DLL');
    evidence.set('pe-helper-dependents.txt', '    KERNEL32.dll\r\n' + extraDllSection);
  }
  // The text keeps every API under KERNEL32 even in the DLL mismatch fixture.
  evidence.set('pe-helper-imports.txt', '    KERNEL32.dll\r\n' + importedApis.map((api, index) =>
    '                ' + (0x42 + index).toString(16).toUpperCase().padStart(2, '0') + ' ' + api + '\r\n').join('') + extraDllSection);
  evidence.set('pe-api-crt-analysis.json', asJson({
    schema_version: 1, status: 'PASS', dumpbin: toolchain.files[1].path, files: [{
      path: 'helper.exe', sha256: helperSha, status: 'PASS', x64: true, win7_console: true, as_invoker: true,
      imported_dlls: importedDlls, forbidden_imports: [], dynamic_crt_dependencies: [], unexpected_dlls: [],
    }],
  }));
  evidence.set('version-stdout.txt', profile.office_contract.helper_version + '\r\n');
  evidence.set('build-transcript.txt', 'SURROGATE transcript\nA9_78_D017_RUN ' + runId + ' ' + kitLock.source_commit +
    '\nA9_78_D017_COMPLETE ' + runId + ' ' + helperSha + '\n');
  legacyEvidence(evidence, fixtureRoot);
  officeEvidence(evidence, {
    caseNames: profile.office_contract.cases, fixtureRoot, runId, revision: profile.revision,
    source: kitLock.source_commit, helperSha, officeLockBytes: readKit(officeLock), pdfSha: profile.office_contract.pdf_sha256,
  });
  const binding = {
    ...identity, schema_version: 1, profile: profile.profile, helper_sha256: helperSha,
    exit_codes: Object.fromEntries(exitChecks.map((name) => [name, 0])),
  };
  // Apply a single semantic mutation before binding both manifests.
  mutate(evidence, binding);
  const staged = asBytes(evidence.get('a9-78-office-inputs-manifest.json'));
  const summary = JSON.parse(evidence.get('a9-78-office.json'));
  summary.office_manifest_sha256 = hash(staged);
  evidence.set('a9-78-office.json', asJson(summary));
  const files = new Map([['output/helper.exe', helper], ...kitCopies.map((name) => [name, readKit(name)])]);
  const bound = profile.delivery.evidence.filter((name) => name !== 'evidence/validation-binding.json');
  for (const name of bound) {
    const bytes = evidence.get(name.slice('evidence/'.length));
    if (bytes === undefined) throw new Error('SURROGATE_EVIDENCE_MISSING:' + name);
    files.set(name, bytes);
  }
  binding.files = bound.map((name) => asEntry([name, files.get(name)]));
  files.set('evidence/validation-binding.json', asJson(binding));
  files.set('RETURN_PACKAGE_MANIFEST.json', asJson({
    ...identity, schema_version: 1, candidate_eligible: false,
    authorized_inputs: {
      input_lock_sha256: hash(readKit('input-lock.json')),
      package_manifest_sha256: hash(readKit('PACKAGE_MANIFEST.json')),
    },
    files: Array.from(files, asEntry),
  }));
  const tree = path.join(directory, 'SURROGATE-' + label);
  for (const [name, bytes] of files) {
    const file = path.join(tree, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  const zip = tree + '.zip';
  writeDeterministicZip(tree, zip, 1787443200);
  fs.writeFileSync(zip + '.sha256', hash(fs.readFileSync(zip)) + '  ' + path.basename(zip) + '\n');
  return zip;
}
