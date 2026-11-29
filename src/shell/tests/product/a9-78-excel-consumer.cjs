'use strict';
// Run with Electron 22 in Node mode and PYTHONPATH pointing at the locked wheel closure.
// Arguments: Python executable, Electron ABI 110 SQLite root, optional extracted app root.
// Win10: --packaged-win10, package SQLite root, extracted app root, fixture directory.
// The macOS Python subprocess is a development surrogate for the Windows Runner.
const assert = require('assert/strict');
const { execFile: rawExecFile } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(rawExecFile);
async function verify() {
  assert.equal(process.versions.electron, '22.3.27');
  assert.equal(process.versions.modules, '110');
  const python = process.argv[2] || 'python3';
  const win10 = python === '--packaged-win10';
  const sqliteRoot = process.argv[3];
  assert.ok(sqliteRoot, 'Provide the Electron ABI 110 SQLite directory');
  const packagedApp = process.argv[4] && path.resolve(process.argv[4]);
  const fixtureDirectory = process.argv[5];
  const product = path.join(packagedApp || path.resolve(__dirname, '../..'), 'product');
  const workspace = packagedApp ? require(path.join(packagedApp, 'workspace/dist')) : require('../../../workspace/dist');
  const { createOfficeService } = require(path.join(product, 'a9-office-service'));
  const { createOfficeWorkflow, createOfficeApprovalAuthority } = require(path.join(product, 'a9-office-workflow'));
  const runtime = packagedApp && require(path.join(product, 'a9-package-runtime')).loadA9PackageRuntime({ argv: ['--portable'], env: {} });
  if (packagedApp) {
    assert.ok(runtime, 'Missing packaged runtime descriptor');
    assert.equal(runtime.releaseId, 'WIN7-CODING-AGENT-A9-78-DEV');
    assert.equal(runtime.runnerHelperProtocol, 3);
    assert.equal(runtime.packagedOffice.python.version, '3.8.10');
    assert.ok(runtime.packagedOffice.busybox.path.endsWith(path.join('office', 'busybox', 'busybox64.exe')));
  }
  if (win10) {
    assert.equal(process.platform, 'win32');
    assert.equal(process.arch, 'x64');
    assert.ok(runtime && fixtureDirectory, 'Provide the extracted package and Excel fixtures');
    assert.equal(await fs.realpath(sqliteRoot), runtime.storageRoot);
  }
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'win7-agent-a9-78-excel-')));
  const root = path.join(temporary, '工作 区');
  const indexId = createHash('sha256').update(root).digest('hex');
  const source = path.resolve(__dirname, '../../office-runtime/python');
  const pythonPaths = packagedApp ? [path.join(packagedApp, 'office-runtime/python'), source] : [source];
  const env = { ...process.env, PYTHONPATH: [...pythonPaths, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
    PYTHONDONTWRITEBYTECODE: '1' };
  const jobs = [];
  let office;
  try {
    await fs.mkdir(root);
    let executePackaged;
    if (win10) {
      const { createTrustedShellLoopAdapter, StdioHelperTransport, TrustedShellRunner } = require(path.join(packagedApp, 'runner/dist'));
      const runner = new TrustedShellRunner({ helperTransport: new StdioHelperTransport(runtime.runnerHelper),
        helperProtocolVersion: runtime.runnerHelperProtocol, packagedOffice: runtime.packagedOffice, logDir: path.join(temporary, 'logs') });
      executePackaged = createTrustedShellLoopAdapter(runner).executePackagedOffice;
      const { withPythonScript } = require(path.join(product, 'a9-office-python'));
      const check = { cwd: root, timeoutMs: 15_000, maxOutputBytes: 4096 };
      const busybox = await runner.executePackagedOffice('busybox', { ...check, command: "printf A9_78_BUSYBOX_OK | grep A9_78_BUSYBOX_OK" });
      assertProbe(busybox, 'A9_78_BUSYBOX_OK');
      const pythonScript = 'import sys, openpyxl, xlrd, et_xmlfile\nassert sys.version_info[:3] == (3, 8, 10)\nassert sys.flags.utf8_mode == 1\nprint("A9_78_PYTHON_中文")\n';
      const portablePython = await withPythonScript(pythonScript, undefined, filename =>
        runner.executePackagedOffice('python', { ...check, command: filename }));
      assertProbe(portablePython, 'A9_78_PYTHON_中文');
    }
    const service = new workspace.A9WorkspaceService(root);
    office = createOfficeService({ workspaceRoot: root, workspace, workspaceService: service,
      documentIndex: () => ({ dataRoot: temporary, file: path.join(temporary, `a9-document-index-${indexId}.sqlite`),
        sqliteModule: require.resolve(path.join(sqliteRoot, 'node_modules', 'better-sqlite3')) }),
      executePython: async (filename, cwd, signal) => {
        jobs.push(cwd);
        if (executePackaged) return executePackaged('python', filename, { cwd, signal, timeoutMs: 30_000, maxOutputBytes: 4096 });
        try {
          const result = await execFile(python, ['-X', 'utf8', '-B', filename], { cwd, signal, timeout: 10_000, env });
          return { ...result, status: 'exited', exitCode: 0, processTreeReaped: true };
        } catch (error) {
          return { stdout: error.stdout, status: 'exited', exitCode: error.code, processTreeReaped: true };
        }
      } });
    const authority = createOfficeApprovalAuthority();
    const identity = turnId => ({ turnId, workspaceId: 'local', conversationId: 'excel-fixture' });
    const workflow = createOfficeWorkflow({ service, authority, identity,
      documents: { extract: office.extractDocument, search: office.searchDocuments },
      reconcileExcel: (args, signal, publish) => office.reconcileExcel(args, signal, publish ? result => publish(result,
        () => workspace.officePath(root, args.output, true)) : undefined) });
    const request = details => ({ request: JSON.stringify(details) });
    const fixtureScript = [
      'from pathlib import Path', 'from test_a9_excel_reconcile import make_xlsx, make_biff2',
      'Path("甲 表.xlsx").write_bytes(make_xlsx({"数据": [("KEY", "AMOUNT"), ("A01", "0.1"), ("A01", "0.2")]}))',
      'Path("乙 表.xlsx").write_bytes(make_xlsx({"数据": [("KEY", "AMOUNT"), ("A01", "0.31")]}))',
      'Path("丙 表.xls").write_bytes(make_biff2())',
    ].join('\n');
    const names = ['甲 表.xlsx', '乙 表.xlsx', '丙 表.xls'];
    if (win10) {
      for (const [index, name] of names.entries()) {
        const fixture = `${['a', 'b', 'c'][index]}${path.extname(name)}`;
        await fs.copyFile(path.join(fixtureDirectory, fixture), path.join(root, name));
      }
    } else {
      await execFile(python, ['-X', 'utf8', '-B', '-c', fixtureScript], { cwd: root, env, timeout: 10_000 });
    }
    const sources = names.map((filename, index) => ({
      path: filename, role: ['A', 'B', 'C'][index], sheets: [index === 2 ? 'Sheet 1' : '数据'], keyColumn: 'KEY', amountColumn: 'AMOUNT',
    }));
    const turn = 'review-turn';
    const preview = await workflow.read('excel_reconcile_preview', request({ sources }), turn);
    assert.deepEqual(preview.counts, { matched: 0, missing: 0, different: 1 });
    assert.match(preview.data, /-0\.01/);
    const xls = await workflow.read('document_extract', request({ path: '丙 表.xls' }), turn);
    assert.match(xls.data, /<untrusted_document_data>/);
    assert.match(xls.data, /A01/);
    const beforeIndex = jobs.length;
    const search = request({ paths: ['丙 表.xls'], query: 'A01' });
    const firstMatch = await workflow.read('document_search', search, turn);
    assert.match(firstMatch.data, /A01/);
    assert.match(firstMatch.data, new RegExp(xls.fileSha256));
    assert.equal(jobs.length, beforeIndex + 1);
    assert.equal(firstMatch.refreshedFiles, 1);
    assert.deepEqual(await workflow.read('document_search', search, turn), { ...firstMatch, refreshedFiles: 0 });
    assert.equal(jobs.length, beforeIndex + 1);
    const xlsPath = path.join(root, '丙 表.xls');
    const originalXls = await fs.readFile(xlsPath);
    const changedXls = Buffer.from(originalXls);
    const keyPosition = changedXls.indexOf('A01');
    assert.ok(keyPosition >= 0);
    changedXls.write('A02', keyPosition, 'ascii');
    await fs.writeFile(xlsPath, changedXls);
    const refreshed = await workflow.read('document_search', search, turn);
    assert.equal(refreshed.total, 0);
    assert.equal(refreshed.refreshedFiles, 1);
    assert.match((await workflow.read('document_search', request({ paths: ['丙 表.xls'], query: 'A02' }), turn)).data, /A02/);
    await fs.writeFile(xlsPath, originalXls);
    const output = '对账 副本.xlsx';
    const form = request({ sources, output, planSha256: preview.planSha256 });
    const prepared = await workflow.prepare('excel_reconcile_write', form, turn);
    const grant = { approvalId: 'fixture-approved', bindingSha256: prepared.bindingSha256 };
    await assert.rejects(workflow.execute('excel_reconcile_write', form, 'other-turn', grant), /A9_OFFICE_APPROVAL_STALE/);
    const sourcePath = path.join(root, sources[0].path);
    const original = await fs.readFile(sourcePath);
    await fs.appendFile(sourcePath, Buffer.from('drift'));
    await assert.rejects(workflow.execute('excel_reconcile_write', form, turn, grant), /A9_EXCEL_PREVIEW_CHANGED/);
    await assert.rejects(fs.stat(path.join(root, output)), { code: 'ENOENT' });
    await fs.writeFile(sourcePath, original);

    const written = await workflow.execute('excel_reconcile_write', form, turn, grant);
    assert.equal(written.created, true);
    assert.deepEqual(await fs.readFile(sourcePath), original);
    const outputPath = path.join(root, output);
    const outputBytes = await fs.readFile(outputPath);
    const restored = new workspace.A9WorkspaceService(root);
    await fs.writeFile(outputPath, 'user edited');
    assert.equal(restored.getCheckpointManager().undoTurn(turn).drifted.length, 1);
    assert.equal(await fs.readFile(outputPath, 'utf8'), 'user edited');
    await fs.writeFile(outputPath, outputBytes);
    assert.deepEqual(restored.getCheckpointManager().undoTurn(turn).errors, []);
    await assert.rejects(fs.stat(outputPath), { code: 'ENOENT' });
    for (const directory of jobs) await assert.rejects(fs.stat(directory), { code: 'ENOENT' });
  } finally {
    try { await office?.close(); }
    finally { await fs.rm(temporary, { force: true, recursive: true }); }
  }
  await assert.rejects(fs.stat(temporary), { code: 'ENOENT' });
  console.log(JSON.stringify({ status: 'PASS', evidence: win10 ? 'Win10 packaged D-013 and SQLite' : 'macOS Python surrogate',
    electron: process.versions.electron, node: process.versions.node, abi: process.versions.modules, jobs: jobs.length,
    ...(packagedApp ? { packagedApp } : {}), ...(win10 ? { python: 'PASS', busybox: 'PASS', sqlite: 'PASS', xls: 'PASS', reconciliation: 'PASS' } : {}) }));
}

function assertProbe(result, marker) {
  assert.equal(result.status, 'exited', result.error || result.stderr);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), marker);
  assert.equal(result.termination.containment, 'job_object');
  assert.equal(result.termination.processTreeReaped, true);
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
