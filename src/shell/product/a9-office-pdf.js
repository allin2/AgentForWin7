'use strict';

const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const exitErrors = new Map([
  [3, new Set(['A9_PDF_INVALID', 'A9_PDF_INPUT_UNREADABLE'])],
  [4, new Set(['A9_PDF_ENCRYPTED_UNSUPPORTED'])],
  [5, new Set(['A9_PDF_INPUT_LIMIT'])],
  [6, new Set(['A9_PDF_SCANNED_UNSUPPORTED'])],
]);

function fail(code) { throw Object.assign(new Error(code), { code }); }

async function extractPdfSnapshot(snapshot, execute, signal) {
  if (snapshot.buffer.length > 4 * 1024 * 1024) fail('A9_PDF_INPUT_LIMIT');
  if (signal.aborted) fail('A9_OFFICE_CANCELLED');
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, 'win7-agent-pdf-'));
  try {
    const input = path.join(directory, 'input.pdf');
    if (process.platform === 'win32' && input.length > 240) fail('A9_OFFICE_PATH_TOO_LONG');
    await fs.writeFile(input, snapshot.buffer, { flag: 'wx', mode: 0o600 });
    if (signal.aborted) fail('A9_OFFICE_CANCELLED');
    const result = await execute(directory, signal);
    if (result.residueRisk) {
      throw Object.assign(new Error('A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN'), {
        code: 'A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN', residueRisk: true,
      });
    }
    if (signal.aborted || result.status === 'cancelled') fail('A9_OFFICE_CANCELLED');
    if (result.status === 'timeout') fail('A9_OFFICE_TIMEOUT');
    if (result.status !== 'exited' || result.processTreeReaped !== true || result.truncated) fail('A9_PDF_PROCESS_FAILED');
    if (result.exitCode !== 0) {
      const code = result.stderr.trim();
      fail(!result.stdout && exitErrors.get(result.exitCode)?.has(code) ? code : 'A9_PDF_PROCESS_FAILED');
    }
    if (result.stderr || !result.stdout || Buffer.byteLength(result.stdout, 'utf8') > 1024 * 1024) fail('A9_DOCUMENT_PDF_RESULT_INVALID');
    return { path: snapshot.path, sha256: snapshot.sha256, pdfOutput: result.stdout };
  } finally {
    try { await fs.rm(directory, { force: true, recursive: true }); }
    catch (_error) {
      throw Object.assign(new Error('A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN'), {
        code: 'A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN', residueRisk: true,
      });
    }
  }
}

function pdfFragments(output) {
  if (typeof output !== 'string') fail('A9_DOCUMENT_PDF_UNAVAILABLE');
  let document;
  try { document = JSON.parse(output); }
  catch (_error) { fail('A9_DOCUMENT_PDF_RESULT_INVALID'); }
  if (document?.schemaVersion !== 1 || Object.keys(document).length !== 2 ||
      !Array.isArray(document.pages) || document.pages.length < 1 || document.pages.length > 256) {
    fail('A9_DOCUMENT_PDF_RESULT_INVALID');
  }
  const fragments = [];
  for (const [index, page] of document.pages.entries()) {
    if (page?.page !== index + 1 || Object.keys(page).length !== 2 ||
        typeof page.text !== 'string' || page.text.includes('\0')) fail('A9_DOCUMENT_PDF_RESULT_INVALID');
    for (const [line, row] of page.text.split(/\r\n|\r|\n/).entries()) {
      if (!row.trim()) continue;
      // Bound escaped JSON even when a long tabular row is returned as both text and cells.
      let part = 0;
      for (const [cleanText] of row.matchAll(/[\s\S]{1,768}/gu)) {
        part++;
        if (fragments.length >= 10_000) fail('A9_DOCUMENT_FRAGMENT_LIMIT');
        fragments.push({ location: { kind: 'page_line', page: page.page, line: line + 1, part },
          cleanText, tables: cleanText.includes('\t') ? [cleanText.split('\t')] : [] });
      }
    }
  }
  if (!fragments.length) fail('A9_DOCUMENT_PDF_RESULT_INVALID');
  return fragments;
}

module.exports = { extractPdfSnapshot, pdfFragments };
