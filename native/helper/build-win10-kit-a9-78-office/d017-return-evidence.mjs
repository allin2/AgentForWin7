import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspectV26Pe } from '../../../scripts/release/a9-v26-return-evidence.mjs';
import { hash } from './prepare-kit.mjs';

export const requireThat = (condition, code) => { if (!condition) throw new Error('A9_78_RETURN_' + code); };
export const expectedDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const equal = isDeepStrictEqual;
export const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export const uint = (value) => Number.isSafeInteger(value) && value >= 0;
export const text = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
export const parse = (bytes) => JSON.parse(text(bytes));
export const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  equal(Object.keys(value).sort(), [...keys].sort());

export function parseLines(bytes, code) {
  const raw = text(bytes);
  requireThat(raw.endsWith('\n'), code);
  const lines = raw.slice(0, -1).split('\n');
  requireThat(lines.every((line) => Buffer.byteLength(line) <= 32768), code);
  try { return lines.map((line) => JSON.parse(line)); }
  catch (_error) { throw new Error('A9_78_RETURN_' + code); }
}

const win = path.win32;
export function drivePath(value) {
  return typeof value === 'string' && /^[A-Za-z]:\\[^\\]+/.test(value) &&
    value.slice(3).split('\\').every((part) => part.length > 0 && !/[ .]$/.test(part) && !/[:/<>"|?*\u0000-\u001f]/.test(part));
}

const samePathList = (actual, expected) => Array.isArray(actual) && actual.length === expected.length &&
  actual.every((item, i) => samePath(item, expected[i]));
const series = (directory, names) => names.map((name) => win.join(directory, name));

export function checkToolchain(read, environment, build, profile) {
  const d017 = parse(read('evidence/d017-toolchain.json'));
  const v26 = parse(read('evidence/v26-tools.json'));
  requireThat(d017.schema_version === 1 && d017.run_id === build.run_id && Array.isArray(d017.files) &&
    d017.files.length === 16 && d017.files.every((f) => exactKeys(f, ['path', 'size', 'sha256', 'version']) &&
      drivePath(f.path) && expectedDigest(f.sha256) && uint(f.size) && f.size > 0) &&
    new Set(d017.files.map((f) => f.path.toLowerCase())).size === 16 &&
    equal(d017.compile_flags, profile.build_flags.compile) && equal(d017.link_flags, profile.build_flags.link) &&
    d017.path_map === profile.build_flags.path_map && drivePath(environment.visual_studio_path) &&
    drivePath(environment.build_python) && win.basename(environment.build_python).toLowerCase() === 'python.exe' &&
    typeof environment.powershell === 'string' && /^5\.1\.\d+\.\d+$/.test(environment.powershell) &&
    text(read('evidence/build-python-stdout.txt')).trim() === 'cpython 3.8.10 8 win-amd64' &&
    read('evidence/build-python-stderr.txt').length === 0, 'TOOLCHAIN');
  const [, dumpbin, mt, , powershell] = d017.files;
  const sdkVersion = profile.build_host.windows_sdk_version;
  const sdkTail = '\\Windows Kits\\10\\bin\\' + sdkVersion + '\\x64\\mt.exe';
  requireThat(mt.path.toLowerCase().endsWith(sdkTail.toLowerCase()) &&
    powershell.path.toLowerCase().endsWith('\\system32\\windowspowershell\\v1.0\\powershell.exe'), 'TOOLCHAIN_PATH');
  const programsX86 = mt.path.slice(0, -sdkTail.length);
  const vc = win.join(environment.visual_studio_path, 'VC', 'Tools', 'MSVC', environment.msvc_version);
  const vcBin = win.join(vc, 'bin', 'Hostx64', 'x64');
  const sdk = win.join(programsX86, 'Windows Kits', '10');
  const sdkInclude = win.join(sdk, 'Include', sdkVersion);
  const sdkLib = win.join(sdk, 'Lib', sdkVersion);
  const libraries = [win.join(vc, 'lib', 'x64'), win.join(sdkLib, 'ucrt', 'x64'), win.join(sdkLib, 'um', 'x64')];
  const expected = [
    ...series(vcBin, ['cl.exe', 'dumpbin.exe']),
    win.join(sdk, 'bin', sdkVersion, 'x64', 'mt.exe'),
    win.join(programsX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
    powershell.path, environment.build_python,
    ...series(vcBin, ['link.exe', 'c1xx.dll', 'c2.dll']),
    ...series(libraries[0], ['libcmt.lib', 'libcpmt.lib', 'libvcruntime.lib']),
    win.join(libraries[1], 'libucrt.lib'),
    ...series(libraries[2], ['kernel32.lib', 'advapi32.lib', 'user32.lib']),
  ];
  requireThat(samePathList(d017.files.map((f) => f.path), expected) && samePath(environment.compiler, expected[0]) &&
    samePathList(d017.includes, [win.join(vc, 'include'), ...series(sdkInclude, ['ucrt', 'shared', 'um', 'winrt'])]) &&
    samePathList(d017.libraries, libraries), 'TOOLCHAIN_PATH');
  const overlapping = d017.files.slice(0, 5);
  requireThat(v26.schema_version === 1 && Array.isArray(v26.tools) && v26.tools.length === overlapping.length &&
    overlapping.every((tool) => v26.tools.some((e) => exactKeys(e, ['path', 'sha256']) &&
      samePath(e.path, tool.path) && e.sha256 === tool.sha256)), 'TOOLCHAIN_V26_BINDING');
  const identity = (files) => hash(Buffer.from(JSON.stringify(files.map((f) =>
    [win.basename(f.path).toLowerCase(), f.sha256]).sort((a, b) => a[0].localeCompare(b[0])))));
  return {
    dumpbin: dumpbin.path,
    system32: win.resolve(powershell.path, '../../..'),
    d017Sha: identity(d017.files),
    v26Sha: identity(v26.tools),
  };
}

// inspectV26Pe validates RVAs and the manifest policy. Follow RT_MANIFEST/#1
// here as well to compare its actual language payloads with the mt capture.
function manifestResources(helper, pe, optional) {
  const u16 = (position) => helper.readUInt16LE(position);
  const u32 = (position) => helper.readUInt32LE(position);
  const sectionStart = optional + u16(pe + 20);
  const sections = Array.from({ length: u16(pe + 6) }, (_, index) => {
    const offset = sectionStart + index * 40;
    return { rva: u32(offset + 12), size: u32(offset + 16), raw: u32(offset + 20) };
  });
  const rvaOffset = (rva, size) => {
    const matches = sections.filter((s) => rva >= s.rva && rva + size <= s.rva + s.size);
    requireThat(size > 0 && matches.length === 1, 'PE_MANIFEST_RESOURCE');
    return matches[0].raw + rva - matches[0].rva;
  };
  const resourceRva = u32(optional + 128);
  const resourceSize = u32(optional + 132);
  const offsetAt = (relative, size) => {
    requireThat(relative + size <= resourceSize, 'PE_MANIFEST_RESOURCE');
    return rvaOffset(resourceRva + relative, size);
  };
  const entries = (relative) => {
    const offset = offsetAt(relative, 16);
    const count = u16(offset + 12) + u16(offset + 14);
    requireThat(count > 0 && count < 1024, 'PE_MANIFEST_RESOURCE');
    return Array.from({ length: count }, (_, index) => {
      const entry = offsetAt(relative + 16 + index * 8, 8);
      return { id: u32(entry), target: u32(entry + 4) };
    });
  };
  const directoryFor = (relative, id) => {
    const matching = entries(relative).filter((entry) => entry.id === id);
    requireThat(matching.length === 1 && (matching[0].target & 0x80000000) !== 0, 'PE_MANIFEST_RESOURCE');
    return matching[0].target & 0x7fffffff;
  };
  const languages = entries(directoryFor(directoryFor(0, 24), 1));
  requireThat(new Set(languages.map(({ id }) => id)).size === languages.length, 'PE_MANIFEST_RESOURCE');
  return languages.map(({ target }) => {
    const entry = offsetAt(target, 16);
    const size = u32(entry + 4);
    requireThat(size > 0 && size <= 65536, 'PE_MANIFEST_RESOURCE');
    const offset = rvaOffset(u32(entry), size);
    return helper.subarray(offset, offset + size);
  });
}

function normalizeManifest(bytes) {
  // mt can change comments, declarations, whitespace and attribute ordering.
  // Compare the XML text after normalizing those serialization details.
  const xml = text(bytes).replace(/\0$/, '').trim().replace(/^<\?xml\b[^?]*\?>/, '')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').trim();
  requireThat(xml.length > 0 && !/<[!?]/.test(xml) && !xml.includes('\0'), 'PE_MANIFEST');
  return xml.replace(/<([\w:.-]+)([^<>]*)><\/\1>/g, '<$1$2/>')
    .replace(/<([\w:.-]+)([^<>]*)>/g, (_, name, suffix) => {
      const attributes = [...suffix.matchAll(/\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
      const end = suffix.replace(/\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*')/g, '').trim();
      const keys = attributes.map((a) => a[1]);
      requireThat((end === '' || end === '/') && new Set(keys).size === keys.length, 'PE_MANIFEST');
      return '<' + name + attributes.map((a) => ' ' + a[1] + '="' + (a[2] ?? a[3]) + '"').sort().join('') + end + '>';
    });
}

const supportedWindows = (xml) => [...xml.matchAll(/<(?:[\w.-]+:)?supportedOS Id="\{([0-9a-f-]+)\}"\/>/gi)]
  .map((match) => match[1].toLowerCase()).sort();
const win7Guid = '35138b9a-5d96-4fbd-8e2d-a2440225f93a';
const dllLines = (raw) => [...raw.matchAll(/^\s*([A-Z0-9_.-]+\.DLL)\s*$/gim)].map((match) => match[1].toUpperCase());
const distinctSorted = (items) => [...new Set(items)].sort();
const emptyArray = (value) => Array.isArray(value) && value.length === 0;

export function checkPe(read, helper, helperSha, profile, dumpbin, kitManifest) {
  const { dlls, apis } = inspectV26Pe(helper, profile);
  const pe = helper.readUInt32LE(0x3c);
  const optional = pe + 24;
  const version = (offset) => helper.readUInt16LE(optional + offset) + '.' +
    String(helper.readUInt16LE(optional + offset + 2)).padStart(2, '0');
  const requiredHeaders = [
    '8664 machine (x64)', '20b magic # (pe32+)', version(40) + ' operating system version',
    version(48) + ' subsystem version', '3 subsystem (windows cui)',
  ];
  const headers = text(read('evidence/pe-helper-headers.txt')).split(/\r?\n/).map((line) => line.trim().toLowerCase());
  requireThat(version(48) === '6.01' && requiredHeaders.every((line) => headers.filter((entry) => entry === line).length === 1),
    'PE_HEADERS');
  const manifest = normalizeManifest(read('evidence/pe-helper-manifest.xml'));
  const authorizedOS = supportedWindows(normalizeManifest(kitManifest));
  requireThat((manifest.match(/<(?:[\w.-]+:)?requestedExecutionLevel(?=[ />])/g) || []).length === 1 &&
    /<(?:[\w.-]+:)?requestedExecutionLevel level="asInvoker" uiAccess="false"\/>/.test(manifest) &&
    authorizedOS.includes(win7Guid) && equal(supportedWindows(manifest), authorizedOS) &&
    manifestResources(helper, pe, optional).every((payload) => normalizeManifest(payload) === manifest), 'PE_MANIFEST');
  const dependencies = text(read('evidence/pe-helper-dependents.txt'));
  const imports = text(read('evidence/pe-helper-imports.txt'));
  const imported = distinctSorted(dlls);
  const importTokens = new Set(imports.split(/[^A-Za-z0-9_?@$]+/));
  const insensitiveTokens = new Set([...importTokens].map((token) => token.toLowerCase()));
  requireThat(imported.every((dll) => profile.office_contract.allowed_helper_import_dlls.includes(dll)) &&
    equal(distinctSorted(dllLines(dependencies)), imported) && equal(distinctSorted(dllLines(imports)), imported) &&
    apis.every((api) => importTokens.has(api)) &&
    !profile.forbidden_imports.some((api) => insensitiveTokens.has(api.toLowerCase())) &&
    !/\b(?:VCRUNTIME[0-9_A-Z]*|MSVCP[0-9_A-Z]*|UCRTBASE|API-MS-WIN-CRT-[0-9A-Z-]+)\.DLL\b/i
      .test(dependencies + '\n' + imports), 'PE_RAW_EVIDENCE');
  const analysis = parse(read('evidence/pe-api-crt-analysis.json'));
  const file = analysis.files?.[0];
  requireThat(analysis.schema_version === 1 && analysis.status === 'PASS' && samePath(analysis.dumpbin, dumpbin) &&
    Array.isArray(analysis.files) && analysis.files.length === 1 && file?.path === 'helper.exe' && file.sha256 === helperSha &&
    file.status === 'PASS' && file.x64 === true && file.win7_console === true && file.as_invoker === true &&
    Array.isArray(file.imported_dlls) && equal([...file.imported_dlls].sort(), imported) &&
    [file.forbidden_imports, file.dynamic_crt_dependencies, file.unexpected_dlls].every(emptyArray), 'PE_ANALYSIS');
}

const exitChecks = ['logic', 'capture', 'version', 'v1_smoke', 'v1_cancel', 'v2_smoke', 'v2_cancel', 'v2_overlay_reject', 'v3_streaming'];
export function checkBuildCapture(read, binding, build, helperSha, helperVersion) {
  requireThat(exactKeys(binding.exit_codes, exitChecks) && Object.values(binding.exit_codes).every((code) => code === 0),
    'EXIT_CODES');
  requireThat(/^logic_tests: ALL PASS$/m.test(text(read('evidence/logic-tests.txt')).replaceAll('\r\n', '\n')),
    'LOGIC_EVIDENCE');
  const capture = parse(read('evidence/capture-selftest.json'));
  const stdout = read('evidence/capture-selftest-stdout.bin');
  const stderr = read('evidence/capture-selftest-stderr.bin');
  requireThat(capture.status === 'PASS' && capture.schema_version === 1 && capture.exit_code === 0 &&
    capture.output_object_count === 1 && capture.raw_bytes_persisted_before_decode === true && capture.strict_utf8 === true &&
    capture.stdout_size === stdout.length && capture.stderr_size === stderr.length && capture.decoded_marker === 'D013_中文' &&
    stdout.equals(Buffer.from(capture.decoded_marker, 'utf8')) && stderr.length === 0, 'CAPTURE');
  const lines = text(read('evidence/build-transcript.txt')).split(/\r?\n/).map((line) => line.trim());
  const runLine = 'A9_78_D017_RUN ' + build.run_id + ' ' + build.source_commit;
  const completeLine = 'A9_78_D017_COMPLETE ' + build.run_id + ' ' + helperSha;
  requireThat(lines.filter((line) => line === runLine).length === 1 && lines.filter((line) => line === completeLine).length === 1 &&
    lines.indexOf(runLine) < lines.indexOf(completeLine), 'BUILD_TRANSCRIPT');
  requireThat(text(read('evidence/version-stdout.txt')).trim() === helperVersion &&
    read('evidence/version-stderr.txt').length === 0, 'VERSION');
}

export const currentUserRequestKeys = [
  'schemaVersion', 'profileId', 'requestId', 'executable', 'shellPath', 'shellKind', 'shellSource',
  'shellVersion', 'shellIdentity', 'command', 'argv', 'cwd', 'envOverlay', 'managed', 'deadlineMode',
  'maxStdoutBytes', 'maxStderrBytes',
];
const currentUserTokenEvidence = {
  source: 'suspended_child_process_token', verified: true, tokenMode: 'current_user', tokenType: 'primary', sameUser: true,
  restrictedToken: false, lowIntegrity: false, integritySid: 'S-1-16-8192', integrityRid: 8192,
};
const readyEvidence = {
  childJobAssignmentVerified: true, inputDetached: true, stdoutCaptureReady: true, stderrCaptureReady: true,
};
const noHostJobEvidence = { detected: false, breakaway: 'none', limitFlags: 0, childJobAssignmentVerified: true };
export const currentUserToken = (token) => equal(token, currentUserTokenEvidence);
export const executionReady = (ready) => equal(ready, readyEvidence);
export const noHostJob = (job) => equal(job, noHostJobEvidence);
export const validPid = (pid) => uint(pid) && pid > 0 && pid <= 0xffffffff;

const legacyOverlayMarker = 'D013_FORBIDDEN_OVERLAY_VALUE';
const legacyMarker = 'D013_V25_CURRENT_USER';
const blockedEnvironment = [
  'AZURE_OPENAI_KEY', 'CUSTOM_PROVIDER_KEY', 'NODE_EXTRA_CA_CERTS', 'SSLKEYLOGFILE', 'NODE_DEBUG', 'NODE_DEBUG_NATIVE',
  'NODE_PRESERVE_SYMLINKS', 'NODE_ICU_DATA', 'NODE_NO_WARNINGS',
];
const verbatimCommand = blockedEnvironment.map((name, index) => 'if defined ' + name + ' (exit /b ' + (41 + index) + ')')
  .concat('(> "%A9_D013_MARKER_PATH%" <nul set /p "=%A9_D013_SMOKE%" & type "%A9_D013_MARKER_PATH%")').join(' else ');

function checkLegacyResult(result, requestId, canceled, marker, code) {
  requireThat(result?.type === 'execution_result' && result.requestId === requestId && result.status === 'completed' &&
    result.canceled === canceled && result.exitCode === (canceled ? 1 : 0) && uint(result.executionTimeMs) &&
    result.containmentVerified === true && result.inputDetached === true && result.timedOut === false &&
    result.idleTimedOut === false && result.outputTruncated === false && noHostJob(result.hostJob) &&
    typeof result.stdoutBase64 === 'string' && result.stderrBase64 === '' && result.stderrSize === 0, code);
  const output = Buffer.from(result.stdoutBase64, 'base64');
  requireThat(output.toString('base64') === result.stdoutBase64 && output.length === result.stdoutSize &&
    output.length <= 4096 && (canceled || text(output).replace(/\r?\n$/, '') === marker), code);
}

export function checkLegacySmoke(read, fixtureRoot, system32) {
  const legacy = win.join(fixtureRoot, 'legacy');
  const cmd = win.join(system32, 'cmd.exe');
  for (const stem of ['smoke', 'cancel-smoke', 'v25-smoke', 'v25-cancel-smoke', 'v25-env-overlay-reject']) {
    requireThat(read('evidence/' + stem + '-stderr.txt').length === 0, 'LEGACY_STDERR:' + stem);
  }
  for (const [name, canceled] of [['smoke', false], ['cancel-smoke', true]]) {
    const code = 'LEGACY_V1:' + name;
    const id = 'd013-' + name;
    const rawInput = parseLines(read('evidence/' + name + '-stdin.jsonl'), code);
    const [request, control] = rawInput;
    const result = parse(read('evidence/' + name + '-stdout.txt'));
    const cwd = win.join(legacy, canceled ? 'cancel-allowed' : 'allowed');
    const protectedDir = win.join(legacy, 'protected');
    const argv = canceled ? ['-t', '127.0.0.1'] : ['/d', '/s', '/c', 'echo D013_NATIVE_SMOKE'];
    requireThat(rawInput.length === (canceled ? 2 : 1) && exactKeys(request, ['schema_version', 'requestId', 'executable',
      'argv', 'workingDirectory', 'timeoutMs', 'idleTimeoutMs', 'maxOutputSize', 'allowedDirectories', 'protectedDirectories', 'aclPolicy']) &&
      request.schema_version === 1 && request.requestId === id && samePath(request.executable, canceled ? win.join(system32, 'ping.exe') : cmd) &&
      equal(request.argv, argv) && samePath(request.workingDirectory, cwd) && request.timeoutMs === 10000 && request.idleTimeoutMs === 5000 &&
      request.maxOutputSize === 4096 && samePathList(request.allowedDirectories, [cwd]) &&
      samePathList(request.protectedDirectories, canceled ? [] : [protectedDir]) &&
      exactKeys(request.aclPolicy, ['acceptanceRoot', 'perRunRoot']) && samePath(request.aclPolicy.acceptanceRoot, fixtureRoot) &&
      samePath(request.aclPolicy.perRunRoot, legacy) && (!canceled || equal(control, { schema_version: 1, type: 'cancel', requestId: id })), code);
    checkLegacyResult(result, id, canceled, 'D013_NATIVE_SMOKE', code);
    const token = result.tokenAudit;
    requireThat(result.schema_version === 1 && token?.source === 'suspended_child_process_token' &&
      token.verified === true && token.isRestricted === true && token.tokenType === 'primary' &&
      token.restrictedSidSetVerified === true && token.userRestrictedSid === true && token.worldRestrictedSid === true &&
      token.administratorsRestrictedSid === false && uint(token.restrictedSidCount) && token.restrictedSidCount >= 2 &&
      token.integritySid === 'S-1-16-4096' && token.integrityRid === 4096, code);
    const aclTargets = canceled ? [['low_integrity_label', cwd]] : [['low_integrity_label', cwd], ['deny_ace', protectedDir]];
    requireThat(Array.isArray(result.aclChanges) && result.aclChanges.length === aclTargets.length &&
      aclTargets.every(([mechanism, target]) => result.aclChanges.some((entry) => entry.mechanism === mechanism &&
        samePath(entry.path, target) && entry.applied === true && entry.verified === true && entry.rolledBack === true)), code);
  }

  const v2Code = 'LEGACY_V2';
  const v2Profile = 'a9-trusted-shell-current-user-v1';
  const v2Cwd = win.join(legacy, 'v25-current-user');
  const request = parse(read('evidence/v25-smoke-request.json'));
  const out = read('evidence/v25-smoke-stdout.txt');
  requireThat(exactKeys(request, currentUserRequestKeys) && request.schemaVersion === 2 &&
    request.requestId === 'd013-v25-smoke' && request.profileId === v2Profile && request.shellKind === 'cmd' &&
    request.shellSource === 'automatic' && samePath(request.executable, cmd) && samePath(request.shellPath, cmd) &&
    samePath(request.cwd, v2Cwd) && typeof request.shellVersion === 'string' && request.shellVersion.trim().length > 0 &&
    expectedDigest(request.shellIdentity) && request.deadlineMode === 'none' && request.managed === false &&
    request.maxStdoutBytes === 4096 && request.maxStderrBytes === 4096 && request.command === verbatimCommand &&
    equal(request.argv, ['/d', '/s', '/c', verbatimCommand]) &&
    exactKeys(request.envOverlay, ['A9_D013_MARKER_PATH', 'A9_D013_SMOKE']) &&
    request.envOverlay.A9_D013_SMOKE === legacyMarker &&
    samePath(request.envOverlay.A9_D013_MARKER_PATH, win.join(v2Cwd, '中文 空格', 'cmd-current-user.txt')) &&
    read('evidence/v25-smoke-marker.bin').equals(Buffer.from(legacyMarker)) &&
    read('evidence/v25-smoke-response.jsonl').equals(out), v2Code);
  const [cancel, control, ...extra] = parseLines(read('evidence/v25-cancel-smoke-stdin.jsonl'), v2Code);
  const [rejected, ...extraRejected] = parseLines(read('evidence/v25-env-overlay-reject-stdin.jsonl'), v2Code);
  requireThat(extra.length === 0 && extraRejected.length === 0 && equal(cancel, {
    ...request, requestId: 'd013-v25-cancel', managed: true, command: 'ping -t 127.0.0.1',
    argv: ['/d', '/s', '/c', 'ping -t 127.0.0.1'], envOverlay: {},
  }) && equal(control, { schemaVersion: 2, type: 'cancel', requestId: 'd013-v25-cancel' }) &&
    equal(rejected, { ...request, requestId: 'd013-v25-env-overlay-reject', envOverlay: { NODE_DEBUG: legacyOverlayMarker } }), v2Code);
  for (const [stem, id, canceled] of [['v25-smoke', request.requestId, false], ['v25-cancel-smoke', cancel.requestId, true]]) {
    const code = v2Code + ':' + stem;
    const frames = parseLines(read('evidence/' + stem + '-stdout.txt'), code);
    const [started, terminal] = frames;
    requireThat(frames.length === 2 && frames.every((frame) => frame.schemaVersion === 2 && frame.requestId === id &&
      frame.profileId === v2Profile && currentUserToken(frame.tokenAudit)) && started.type === 'execution_started' &&
      validPid(started.helperPid) && validPid(started.childPid) && started.helperPid !== started.childPid &&
      executionReady(started.ready) && terminal.cleanupConfirmed === true && terminal.workDirAclModified === false, code);
    checkLegacyResult(terminal, id, canceled, legacyMarker, code);
  }
  const rejectOutput = read('evidence/v25-env-overlay-reject-stdout.txt');
  requireThat(!text(rejectOutput).includes(legacyOverlayMarker) && equal(parse(rejectOutput), {
    schemaVersion: 2, requestId: rejected.requestId, type: 'error', error: 'JSON_PARSE_FAILED',
    message: 'invalid request: invalid or forbidden environment overlay entry',
  }), v2Code + ':OVERLAY_REJECTION');
}
