'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildWpsRequest, parseArgs, runContainedWps, verifyConverted } = require('./wps-probe.cjs');

const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const cwd = 'C:\\Users\\agent\\AppData\\Local\\Temp\\a9-79 空格';
const requestPath = path.win32.join(cwd, '数据 a.json');
const shellHash = 'a'.repeat(64);
const request = buildWpsRequest({ requestPath, cwd, powershell, shellHash, shellVersion: 'file-1-2', runId: 'fixture-17' });

function result(options = {}) {
  return {
    kind: 'response',
    response: { schemaVersion: 3, type: 'execution_result', requestId: request.requestId,
      profileId: request.profileId, exitCode: 0, tokenAudit: { integrityRid: 8192 }, stderr: { rawBytesRead: 0 }, ...options },
  };
}

function simulate(reply, worker, proof = true) {
  return {
    async invoke(probeRequest, _signal, onEnv, onOutput) {
      assert.equal(probeRequest, request);
      assert.equal(onEnv, undefined);
      if (worker) {
        onOutput({ type: 'output_chunk', stream: 'stdout',
          dataBase64: Buffer.from(JSON.stringify({ schemaVersion: 1, ...worker })).toString('base64') });
      }
      return reply;
    },
    hasCompleteHelperCleanupProof(fact) { return fact === reply.response && proof; },
  };
}

test('constructs the pinned D-013 protocol 3 PowerShell request with a fixed deadline and no live WPS command line', () => {
  assert.deepEqual(request.argv.slice(0, 6), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
  const command = Buffer.from(request.argv[6], 'base64').toString('utf16le');
  assert.equal(command, request.command);
  assert.match(command, /wps|RequestPath/);
  assert.equal(command.includes(requestPath), false);
  const configPath = [...command.matchAll(/FromBase64String\('([^']+)'\)/g)].map(match => Buffer.from(match[1], 'base64').toString('utf8'));
  assert.equal(configPath[1], requestPath);
  assert.equal(request.shellPath, powershell);
  assert.equal(request.executable, powershell);
  assert.equal(request.shellIdentity, shellHash);
  assert.equal(request.managed, false);
  assert.equal(request.deadlineMode, 'fixed');
  assert.equal(request.timeoutMs, 30000);
  assert.deepEqual(request.envOverlay, { TMP: cwd, TEMP: cwd });
  assert.equal(request.maxStdoutBytes, 4096);
});

test('CLI requires isolated-fixture acknowledgement and consistent document and host types', () => {
  const args = ['--isolated-fixture-session', '--package-root=C:\\A9 Package', '--manifest-sha256=' + shellHash,
    '--wps-exe=C:\\WPS\\wpp.exe', '--wps-sha256=' + shellHash, '--powershell-sha256=' + shellHash,
    '--fixture=C:\\测试夹具\\case.ppt'];
  assert.equal(parseArgs(args).fixture, 'C:\\测试夹具\\case.ppt');
  assert.throws(() => parseArgs(args.slice(1)), { code: 'WPS_CONFIG_INVALID' });
  assert.throws(() => parseArgs([...args.slice(0, -1), '--fixture=C:\\测试夹具\\case.doc']), { code: 'WPS_FIXTURE_OR_HOST_INVALID' });
  assert.throws(() => parseArgs([...args, '--timeout=1']), { code: 'WPS_CONFIG_INVALID' });
});

test('allows only matching worker evidence after Medium identity and native cleanup are confirmed', async () => {
  const good = { code: 'WPS_OK', phase: 'complete', ownedPid: 101 };
  assert.deepEqual(await runContainedWps(request, simulate(result(), good)),
    { code: 'WPS_OK', phase: 'complete', ownedPid: 101, processCleanup: 'PASS' });
  for (const [reply, fixture, proof, code] of [
    [result(), good, false, 'WPS_CLEANUP_UNPROVEN'],
    [result({ requestId: 'old-request' }), good, true, 'WPS_CLEANUP_UNPROVEN'],
    [result({ tokenAudit: { integrityRid: 12288 } }), good, true, 'WPS_CLEANUP_UNPROVEN'],
    [result({ timedOut: true, exitCode: 1 }), undefined, true, 'WPS_TIMEOUT'],
    [result({ canceled: true, exitCode: 1 }), undefined, true, 'WPS_CANCELLED'],
    [result({ stderr: { rawBytesRead: 1 } }), good, true, 'WPS_WORKER_FAILED'],
    [result({ outputTruncated: true }), good, true, 'WPS_WORKER_FAILED'],
    [result(), { code: 'WPS_OTHER', ownedPid: 0 }, true, 'WPS_WORKER_FAILED'],
    [result(), { ...good, ownedPid: 0 }, true, 'WPS_WORKER_FAILED'],
    [result({ exitCode: 1 }), { code: 'WPS_SESSION_IN_USE', phase: 'preflight', ownedPid: 0 }, true, 'WPS_SESSION_IN_USE'],
    [result({ exitCode: 1 }), { code: 'WPS_OWNERSHIP_UNPROVEN', phase: 'ownership', ownedPid: 0 }, true, 'WPS_OWNERSHIP_UNPROVEN'],
    [result({ exitCode: 1 }), { code: 'WPS_OPEN_FAILED', phase: 'open', ownedPid: 101 }, true, 'WPS_OPEN_FAILED'],
    [result({ exitCode: 0 }), { ...good, closeCode: 'WPS_EXIT_UNCONFIRMED' }, true, 'WPS_WORKER_FAILED'],
    [result({ exitCode: 1 }), { code: 'WPS_OPEN_FAILED', phase: 'open', ownedPid: 101, closeCode: 'INVALID' }, true, 'WPS_WORKER_FAILED'],
    [result({ exitCode: 1 }), { code: 'WPS_OWNERSHIP_UNPROVEN', phase: 'ownership', ownedPid: 0, closeCode: 'WPS_EXIT_FAILED' }, true, 'WPS_WORKER_FAILED'],
    [{ kind: 'watchdog_timeout', cleanupConfirmed: false }, undefined, true, 'WPS_CLEANUP_UNPROVEN'],
  ]) {
    const actual = await runContainedWps(request, simulate(reply, fixture, proof));
    assert.equal(actual.code, code);
    assert.equal(actual.processCleanup, code === 'WPS_CLEANUP_UNPROVEN' ? 'UNKNOWN' : 'PASS');
  }
  assert.deepEqual(
    await runContainedWps(request, simulate(result({ exitCode: 1 }), { code: 'WPS_OPEN_FAILED', phase: 'open', ownedPid: 101, closeCode: 'WPS_EXIT_FAILED' })),
    { code: 'WPS_OPEN_FAILED', phase: 'open', ownedPid: 101, closeCode: 'WPS_EXIT_FAILED', processCleanup: 'PASS' },
  );
  assert.deepEqual(
    await runContainedWps(request, simulate(result({ exitCode: 1 }), { code: 'WPS_CLOSE_FAILED', phase: 'close', ownedPid: 101, closeCode: 'WPS_EXIT_UNCONFIRMED' })),
    { code: 'WPS_CLOSE_FAILED', phase: 'close', ownedPid: 101, closeCode: 'WPS_EXIT_UNCONFIRMED', processCleanup: 'PASS' },
  );
});

test('actual PowerShell gates all document operations behind exact process ownership', () => {
  const worker = fs.readFileSync(path.join(__dirname, 'wps-worker.ps1'), 'utf8');
  const ownership = worker.slice(worker.indexOf('function Assert-Owner'), worker.indexOf("\ntry {"));
  assert.match(ownership, /GetWindowThreadProcessId\(\$window, \[ref\]\$owner\)/);
  assert.match(ownership, /\$owner -ne \$Process\.Id.*\$Process\.HasExited/);
  assert.match(worker, /\$start\.UseShellExecute = \$false/);
  assert.match(worker, /GetActiveObject\(\$progId\)/);
  assert.match(worker, /GetActiveObject\(\$progId\)\s*\}\s*catch\s*\{/);
  assert.doesNotMatch(worker, /taskkill|Stop-Process|\.Kill\(|GetProcessesByName|New-Object\s+-ComObject/i);
  const firstOwnership = worker.indexOf('Assert-Owner $process $app');
  const mainModuleCheck = worker.indexOf('$process.MainModule.FileName');
  assert.ok(firstOwnership > worker.indexOf('GetActiveObject($progId)'));
  assert.ok(mainModuleCheck > firstOwnership);
  assert.ok(mainModuleCheck < worker.indexOf('$ownsApp = $true'));
  assert.ok(firstOwnership < worker.indexOf('$app.AutomationSecurity = 3'));
  assert.ok(worker.indexOf('$process.WaitForExit(5000)') > worker.indexOf('ReleaseComObject($app)'));
  assert.match(worker, /Assert-Owner \$process \$app\s+if \(\$request\.kind -eq 'doc'\) \{\s+# ConfirmConversions=false, ReadOnly=true/);
  assert.match(worker, /Presentations\.Open\(\$request\.inputPath, -1, 0, 0\)/);
  assert.match(worker, /if \(\$ownsApp\) \{\s+if \(\$process\.HasExited\) \{\s+\$closeCode = 'WPS_EXIT_FAILED'\s+\} else \{\s+try \{\s+Assert-Owner \$process \$app/);
});

function packageMarkers(names, textEntry) {
  let offset = 0;
  const local = [];
  const entries = [];
  for (const name of names) {
    const filename = Buffer.from(name);
    const data = name === textEntry ? Buffer.from('<document>A9探测</document>') : Buffer.alloc(0);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, data);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    entries.push(directory, filename);
    offset += header.length + filename.length + data.length;
  }
  const central = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}

test('conversion evidence accepts the expected OOXML package markers and rejects wrong or macro output', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-79-wps-test-'));
  try {
    const output = path.join(root, '转换 样本.docx');
    for (const kind of ['doc', 'ppt']) {
      const main = kind === 'doc' ? 'word/document.xml' : 'ppt/presentation.xml';
      const textEntry = kind === 'doc' ? main : 'ppt/slides/slide1.xml';
      const good = packageMarkers([...new Set(['[Content_Types].xml', main, textEntry])], textEntry);
      fs.writeFileSync(output, good);
      assert.equal(verifyConverted(output, kind).bytes, good.length);
      assert.equal(verifyConverted(output, kind, 'A9探测').expectedTextPresent, true);
      assert.throws(() => verifyConverted(output, kind, 'missing'), { code: 'WPS_OUTPUT_TEXT_MISSING' });
      assert.throws(() => verifyConverted(output, kind === 'doc' ? 'ppt' : 'doc'), { code: 'WPS_OUTPUT_INVALID' });
      fs.writeFileSync(output, packageMarkers(['[Content_Types].xml', main, 'word/vbaProject.bin']));
      assert.throws(() => verifyConverted(output, kind), { code: 'WPS_OUTPUT_INVALID' });
    }
    fs.writeFileSync(output, Buffer.from('legacy binary'));
    assert.throws(() => verifyConverted(output, 'doc'), { code: 'WPS_OUTPUT_INVALID' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(fs.existsSync(root), false);
  }
});
