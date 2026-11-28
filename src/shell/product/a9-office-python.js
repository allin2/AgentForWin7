'use strict';

const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');

function fail(code) { throw Object.assign(new Error(code), { code }); }

async function withPythonScript(script, signal, execute) {
  if (typeof script !== 'string' || !script.trim() || script.includes('\0') || Buffer.byteLength(script) > 128 * 1024) {
    fail('A9_OFFICE_PYTHON_SCRIPT_INVALID');
  }
  if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, 'win7-agent-office-'));
  const filename = path.join(directory, 'a9-run.py');
  try {
    if (process.platform === 'win32' && filename.length > 240) fail('A9_OFFICE_PATH_TOO_LONG');
    await fs.writeFile(filename, script, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
    return await execute(filename);
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
}

async function runExcelJob({ action, files, scale, planSha256, signal, execute }) {
  const script = await fs.readFile(path.join(__dirname, '../office-runtime/python/a9_excel_reconcile.py'), 'utf8');
  return withPythonScript(script, signal, async filename => {
    const directory = path.dirname(filename);
    for (const [index, { snapshot }] of files.entries()) {
      if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
      await fs.writeFile(path.join(directory, `${index}.workbook`), snapshot.buffer, { flag: 'wx' });
    }
    await fs.writeFile(path.join(directory, 'request.json'), JSON.stringify({ action, scale, planSha256,
      sources: files.map(({ spec }) => spec) }), { encoding: 'utf8', flag: 'wx' });
    if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
    const processResult = await execute(filename, directory, signal);
    if (processResult.residueRisk) throw Object.assign(new Error('A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN'), { residueRisk: true });
    if (signal?.aborted || processResult.status === 'cancelled') fail('A9_OFFICE_CANCELLED');
    if (processResult.status === 'timeout') fail('A9_OFFICE_TIMEOUT');
    if (processResult.status !== 'exited' || processResult.exitCode !== 0 || !processResult.processTreeReaped) {
      const code = processResult.stdout?.trim();
      fail(/^A9_EXCEL_[A-Z_]+$/.test(code || '') ? code : 'A9_EXCEL_PROCESS_FAILED');
    }
    const summaryPath = path.join(directory, 'result.json');
    const summaryLimit = action === 'extract_xls' ? 2 * 1024 * 1024 : 128 * 1024;
    if ((await fs.stat(summaryPath)).size > summaryLimit) fail('A9_EXCEL_RESULT_INVALID');
    const result = JSON.parse(await fs.readFile(summaryPath, 'utf8'));
    if (result.schemaVersion !== 1) fail('A9_EXCEL_RESULT_INVALID');
    if (action === 'extract_xls') {
      if (result.fileSha256 !== files[0].snapshot.sha256 || !Array.isArray(result.fragments)) fail('A9_EXCEL_RESULT_INVALID');
      return { ...result, format: 'xls', path: files[0].snapshot.path,
        fragments: result.fragments.map(fragment => ({ fileSha256: result.fileSha256, ...fragment })),
        warnings: ['仅提取已有单元格值。'] };
    }
    if (!/^[a-f0-9]{64}$/.test(result.planSha256)) fail('A9_EXCEL_RESULT_INVALID');
    if (action === 'preview') {
      if (!Array.isArray(result.sources) || result.sources.length !== files.length ||
          files.some(({ snapshot }, index) => snapshot.sha256 !== result.sources[index]?.sha256)) fail('A9_EXCEL_RESULT_INVALID');
      return result;
    }
    if (result.planSha256 !== planSha256) fail('A9_EXCEL_PREVIEW_CHANGED');
    const output = path.join(directory, 'result.xlsx');
    if ((await fs.stat(output)).size > 8 * 1024 * 1024) fail('A9_EXCEL_RESULT_INVALID');
    const bytes = await fs.readFile(output);
    if (createHash('sha256').update(bytes).digest('hex') !== result.outputSha256) fail('A9_EXCEL_RESULT_INVALID');
    return { ...result, bytes };
  });
}

module.exports = { withPythonScript, runExcelJob };
