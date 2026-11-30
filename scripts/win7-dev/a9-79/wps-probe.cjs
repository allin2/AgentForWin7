'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { inflateRawSync } = require('zlib');

const MAX_FIXTURE = 16 * 1024 * 1024;
const MAX_OUTPUT = 32 * 1024 * 1024;
const WORKER = path.join(__dirname, 'wps-worker.ps1');
const CONFIG_KEYS = new Set(['package-root', 'manifest-sha256', 'wps-exe', 'wps-sha256', 'powershell-sha256', 'fixture']);

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function sha256(file, limit) {
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || !before.size || before.size > limit) throw fail('WPS_FILE_LIMIT');
    const digest = crypto.createHash('sha256');
    const block = Buffer.alloc(64 * 1024);
    let total = 0;
    let count;
    while ((count = fs.readSync(fd, block, 0, block.length, null)) > 0) {
      total += count;
      if (total > before.size) throw fail('WPS_FILE_CHANGED');
      digest.update(block.subarray(0, count));
    }
    const after = fs.fstatSync(fd);
    if (total !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw fail('WPS_FILE_CHANGED');
    return { bytes: total, sha256: digest.digest('hex') };
  } finally {
    fs.closeSync(fd);
  }
}

function pin(file, expected, limit) {
  if (!/^[a-f0-9]{64}$/i.test(expected || '')) throw fail('WPS_PIN_INVALID');
  if (sha256(file, limit).sha256 !== expected.toLowerCase()) throw fail('WPS_PIN_MISMATCH');
}

function fixtureType(fixture, wpsPath) {
  const suffix = path.win32.extname(fixture).toLowerCase();
  const exe = path.win32.basename(wpsPath).toLowerCase();
  if (suffix === '.doc' && exe === 'wps.exe') return 'doc';
  if (suffix === '.ppt' && exe === 'wpp.exe') return 'ppt';
  throw fail('WPS_FIXTURE_OR_HOST_INVALID');
}

function localFile(file) {
  if (typeof file !== 'string' || !/^[a-z]:\\[^:*?"<>|\x00-\x1f]+$/i.test(file)) throw fail('WPS_PATH_INVALID');
  const canonical = fs.realpathSync.native(file);
  if (!/^[a-z]:\\/i.test(canonical) || !fs.statSync(canonical).isFile()) throw fail('WPS_PATH_INVALID');
  return canonical;
}

function buildWpsRequest({ requestPath, cwd, powershell, shellHash, shellVersion, runId }) {
  const encode = value => Buffer.from(value, 'utf8').toString('base64');
  const utf8 = value => "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encode(value) + "'))";
  const command = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '& (' + utf8(WORKER) + ') -RequestPath (' + utf8(requestPath) + ')',
    'exit $LASTEXITCODE',
  ].join('\r\n');
  return {
    schemaVersion: 3, requestId: runId, profileId: 'a9-trusted-shell-current-user-v2',
    executable: powershell, shellKind: 'powershell', shellPath: powershell, shellVersion,
    shellIdentity: shellHash, shellSource: 'automatic', command, cwd, envOverlay: { TEMP: cwd, TMP: cwd },
    argv: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64')],
    maxStdoutBytes: 4096, maxStderrBytes: 4096, outputEncoding: { stdout: 'utf-8', stderr: 'utf-8' },
    managed: false, deadlineMode: 'fixed', timeoutMs: 30_000,
  };
}

const WORKER_RESULTS = new Map([
  ['WPS_OK', 'complete'], ['WPS_PREFLIGHT_FAILED', 'preflight'], ['WPS_SESSION_IN_USE', 'preflight'],
  ['WPS_OWNERSHIP_UNPROVEN', 'ownership'], ['WPS_SILENT_MODE_UNPROVEN', 'configure'], ['WPS_OPEN_FAILED', 'open'],
  ['WPS_CONVERSION_FAILED', 'save'], ['WPS_CLOSE_FAILED', 'close'],
]);
const CLOSE_CODES = new Set(['WPS_CLOSE_FAILED', 'WPS_EXIT_FAILED', 'WPS_EXIT_UNCONFIRMED']);

async function runContainedWps(request, { invoke, hasCompleteHelperCleanupProof }, signal) {
  const stdout = [];
  const transport = await invoke(request, signal, undefined, frame => {
    if (frame.type === 'output_chunk' && frame.stream === 'stdout') stdout.push(Buffer.from(frame.dataBase64, 'base64'));
  });
  if (transport.kind !== 'response') {
    return { code: transport.cleanupConfirmed === true
      ? { spawn_failed: 'WPS_START_FAILED', cancelled: 'WPS_CANCELLED', watchdog_timeout: 'WPS_TIMEOUT' }[transport.kind] || 'WPS_D013_FAILED'
      : 'WPS_CLEANUP_UNPROVEN', processCleanup: transport.cleanupConfirmed === true ? 'PASS' : 'UNKNOWN' };
  }
  const response = transport.response;
  if (response.type !== 'execution_result' || response.requestId !== request.requestId || response.schemaVersion !== 3
      || response.profileId !== request.profileId || response.tokenAudit?.integrityRid !== 8192
      || !hasCompleteHelperCleanupProof(response)) return { code: 'WPS_CLEANUP_UNPROVEN', processCleanup: 'UNKNOWN' };

  const result = code => ({ code, processCleanup: 'PASS' });
  if (response.canceled || signal?.aborted) return result('WPS_CANCELLED');
  if (response.timedOut || response.idleTimedOut) return result('WPS_TIMEOUT');
  if (response.outputTruncated || response.stderr.rawBytesRead !== 0) return result('WPS_WORKER_FAILED');
  try {
    const worker = JSON.parse(Buffer.concat(stdout).toString('utf8'));
    const validCloseCode = worker.closeCode === undefined
      || (CLOSE_CODES.has(worker.closeCode) && worker.code !== 'WPS_OK' && worker.ownedPid > 0);
    if (worker.schemaVersion !== 1 || !WORKER_RESULTS.has(worker.code) || WORKER_RESULTS.get(worker.code) !== worker.phase
        || !Number.isInteger(worker.ownedPid) || worker.ownedPid < 0 || worker.ownedPid > 0xffffffff
        || !validCloseCode
        || (worker.code === 'WPS_OK') !== (response.exitCode === 0)
        || (['complete', 'configure', 'open', 'save', 'close'].includes(worker.phase) !== (worker.ownedPid > 0))) {
      return result('WPS_WORKER_FAILED');
    }
    return {
      ...result(worker.code),
      phase: worker.phase,
      ...(worker.ownedPid ? { ownedPid: worker.ownedPid } : {}),
      ...(worker.closeCode ? { closeCode: worker.closeCode } : {}),
    };
  } catch (_error) {
    return result('WPS_WORKER_FAILED');
  }
}

function entryText(fd, entry, endOfData) {
  const maxXml = 1024 * 1024;
  if (!entry || entry.compressed > maxXml || entry.uncompressed > maxXml || entry.position + 30 > endOfData) {
    throw fail('WPS_OUTPUT_INVALID');
  }
  const header = Buffer.alloc(30);
  if (fs.readSync(fd, header, 0, header.length, entry.position) !== header.length || header.readUInt32LE() !== 0x04034b50
      || (header.readUInt16LE(6) & 1) || header.readUInt16LE(8) !== entry.method) throw fail('WPS_OUTPUT_INVALID');
  const start = entry.position + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + entry.compressed > endOfData) throw fail('WPS_OUTPUT_INVALID');
  const data = Buffer.alloc(entry.compressed);
  if (fs.readSync(fd, data, 0, data.length, start) !== data.length) throw fail('WPS_OUTPUT_INVALID');
  try {
    const xml = entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: maxXml });
    if (xml.length !== entry.uncompressed) throw fail('WPS_OUTPUT_INVALID');
    return new TextDecoder('utf-8', { fatal: true }).decode(xml);
  } catch (_error) {
    throw fail('WPS_OUTPUT_INVALID');
  }
}

function verifyConverted(file, kind, expectedText) {
  const product = sha256(file, MAX_OUTPUT);
  const fd = fs.openSync(file, 'r');
  try {
    const tail = Buffer.alloc(Math.min(product.bytes, 65_557));
    fs.readSync(fd, tail, 0, tail.length, product.bytes - tail.length);
    const eocd = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
    if (eocd < 0 || eocd + 22 > tail.length || eocd + 22 + tail.readUInt16LE(eocd + 20) !== tail.length
        || tail.readUInt32LE(eocd + 4) !== 0 || tail.readUInt16LE(eocd + 8) !== tail.readUInt16LE(eocd + 10)) {
      throw fail('WPS_OUTPUT_INVALID');
    }
    const size = tail.readUInt32LE(eocd + 12);
    const offset = tail.readUInt32LE(eocd + 16);
    if (size > 1024 * 1024 || offset + size !== product.bytes - tail.length + eocd) throw fail('WPS_OUTPUT_INVALID');
    const directory = Buffer.alloc(size);
    if (fs.readSync(fd, directory, 0, size, offset) !== size) throw fail('WPS_OUTPUT_INVALID');
    const entries = new Map();
    let cursor = 0;
    while (cursor + 46 <= size) {
      if (directory.readUInt32LE(cursor) !== 0x02014b50) throw fail('WPS_OUTPUT_INVALID');
      const namesize = directory.readUInt16LE(cursor + 28);
      const end = cursor + 46 + namesize;
      if (end > size) throw fail('WPS_OUTPUT_INVALID');
      const name = directory.toString('utf8', cursor + 46, end);
      if (entries.has(name) || /(?:^|\/)vbaProject\.bin$/i.test(name)) throw fail('WPS_OUTPUT_INVALID');
      const method = directory.readUInt16LE(cursor + 10);
      entries.set(name, {
        method, compressed: directory.readUInt32LE(cursor + 20), uncompressed: directory.readUInt32LE(cursor + 24),
        position: directory.readUInt32LE(cursor + 42),
      });
      cursor = end + directory.readUInt16LE(cursor + 30) + directory.readUInt16LE(cursor + 32);
    }
    const primary = kind === 'doc' ? 'word/document.xml' : 'ppt/presentation.xml';
    if (cursor !== size || entries.size !== tail.readUInt16LE(eocd + 10) || !entries.has(primary) || !entries.has('[Content_Types].xml')) {
      throw fail('WPS_OUTPUT_INVALID');
    }
    if (expectedText) {
      const target = kind === 'doc' ? primary : 'ppt/slides/slide1.xml';
      const entry = entries.get(target);
      if (!entry || ![0, 8].includes(entry.method)) throw fail('WPS_OUTPUT_INVALID');
      if (!entryText(fd, entry, offset).includes(expectedText)) throw fail('WPS_OUTPUT_TEXT_MISSING');
    }
    return { ...product, ...(expectedText && { expectedTextPresent: true }) };
  } finally {
    fs.closeSync(fd);
  }
}

function parseArgs(args) {
  const options = {};
  for (const arg of args) {
    if (arg === '--isolated-fixture-session' && !options.isolated) {
      options.isolated = true;
      continue;
    }
    const match = /^--([a-z0-9-]+)=(.+)$/.exec(arg);
    if (!match || (!CONFIG_KEYS.has(match[1]) && match[1] !== 'expect-text') || Object.hasOwn(options, match[1])) {
      throw fail('WPS_CONFIG_INVALID');
    }
    options[match[1]] = match[2];
  }
  if (!options.isolated || [...CONFIG_KEYS].some(key => !options[key])) throw fail('WPS_CONFIG_INVALID');
  if (options['expect-text'] && !/^[\p{L}\p{N}_-]{1,100}$/u.test(options['expect-text'])) throw fail('WPS_CONFIG_INVALID');
  fixtureType(options.fixture, options['wps-exe']);
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (process.platform !== 'win32' || process.arch !== 'x64' || os.release() !== '6.1.7601'
      || process.versions.electron !== '22.3.27' || process.versions.node !== '16.17.1') throw fail('WPS_RUNTIME_REQUIRED');

  const powershell = localFile(path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const installerExe = localFile(options['wps-exe']);
  const fixture = localFile(options.fixture);
  const kind = fixtureType(fixture, installerExe);
  const source = sha256(fixture, MAX_FIXTURE);
  pin(powershell, options['powershell-sha256'], MAX_FIXTURE);
  pin(installerExe, options['wps-sha256'], 128 * 1024 * 1024);
  if (!/^[a-z]:\\/i.test(options['package-root'])) throw fail('WPS_PATH_INVALID');
  const releaseRoot = fs.realpathSync.native(options['package-root']);
  if (!/^[a-z]:\\/i.test(releaseRoot)) throw fail('WPS_PATH_INVALID');
  pin(localFile(path.join(releaseRoot, 'release-manifest.json')), options['manifest-sha256'], MAX_FIXTURE);
  const productRoot = path.join(releaseRoot, 'resources', 'app', 'product');
  const { loadA9PackageRuntime } = require(path.join(productRoot, 'a9-package-runtime.js'));
  const runtime = loadA9PackageRuntime({ productRoot });
  if (!runtime || runtime.runnerHelperProtocol !== 3 || runtime.runnerHelperProfile !== 'D-013-v26-managed-a9-trusted-shell-current-user') {
    throw fail('WPS_D013_REQUIRED');
  }
  const { StdioHelperTransport, hasCompleteHelperCleanupProof, resolveShellFileIdentity } = require(path.join(runtime.applicationRoot, 'runner', 'dist'));
  const identity = resolveShellFileIdentity(powershell);
  if (identity.sha256 !== options['powershell-sha256'].toLowerCase()) throw fail('WPS_PIN_MISMATCH');

  const runId = crypto.randomUUID();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-79-wps-'));
  const inputPath = path.join(cwd, 'fixture.' + kind);
  const outputPath = path.join(cwd, 'converted.' + kind + 'x');
  const requestPath = path.join(cwd, 'request.json');
  let result;
  let output;
  let primaryError;
  process.once('SIGINT', cancel);
  try {
    fs.copyFileSync(fixture, inputPath, fs.constants.COPYFILE_EXCL);
    if (sha256(inputPath, MAX_FIXTURE).sha256 !== source.sha256) throw fail('WPS_FIXTURE_CHANGED');
    fs.chmodSync(inputPath, 0o444);
    fs.writeFileSync(requestPath, JSON.stringify({ kind, wpsPath: installerExe, wpsHash: options['wps-sha256'].toLowerCase(),
      inputPath, outputPath }), { encoding: 'utf8', flag: 'wx' });
    const request = buildWpsRequest({ requestPath, cwd, powershell, shellHash: identity.sha256, shellVersion: identity.version, runId });
    const transport = new StdioHelperTransport(runtime.runnerHelper, 128 * 1024, 15_000);
    result = await runContainedWps(request, { invoke: transport.invoke.bind(transport), hasCompleteHelperCleanupProof }, controller.signal);
    if (result.code === 'WPS_OK') output = verifyConverted(outputPath, kind, options['expect-text']);
    if (sha256(fixture, MAX_FIXTURE).sha256 !== source.sha256) throw fail('WPS_FIXTURE_CHANGED');
  } catch (error) {
    primaryError = error;
  } finally {
    process.off('SIGINT', cancel);
    try {
      if (fs.existsSync(inputPath)) fs.chmodSync(inputPath, 0o600);
      fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      if (fs.existsSync(cwd)) throw fail('WPS_TEMP_CLEANUP_FAILED');
    } catch (_error) {
      console.log(JSON.stringify({ schemaVersion: 1, runId, code: 'WPS_TEMP_CLEANUP_FAILED',
        processCleanup: result?.processCleanup || 'UNKNOWN', tempCleanup: 'UNKNOWN' }));
      process.exitCode = 1;
      return;
    }
  }
  if (primaryError) result = { processCleanup: 'UNKNOWN', ...result,
    code: /^WPS_[A-Z0-9_]+$/.test(primaryError.code || '') ? primaryError.code : 'WPS_PROBE_FAILED' };
  console.log(JSON.stringify({ schemaVersion: 1, runId, ...result, tempCleanup: 'PASS', source, ...(output && { output }) }));
  if (result.code !== 'WPS_OK') process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ schemaVersion: 1, code: /^WPS_[A-Z0-9_]+$/.test(error.code || '') ? error.code : 'WPS_PROBE_FAILED' }));
    process.exitCode = 1;
  });
}

module.exports = { buildWpsRequest, parseArgs, runContainedWps, verifyConverted };
