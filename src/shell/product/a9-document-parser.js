'use strict';
const { TextDecoder } = require('util');
const path = require('path');

const textExtensions = new Set(['.txt', '.md', '.csv', '.tsv', '.log', '.json', '.ini']);
function fail(code) { throw Object.assign(new Error(code), { code }); }

function documentFormat(target) {
  const ext = path.extname(target).toLowerCase();
  if (textExtensions.has(ext)) return 'text';
  if (['.docx', '.xlsx', '.xls', '.eml', '.pdf'].includes(ext)) return ext.slice(1);
  fail('A9_DOCUMENT_FORMAT_UNSUPPORTED');
}

function decodePlainText(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch (_error) { fail('A9_DOCUMENT_ENCODING_UNSUPPORTED'); }
}

function textFragments(text, kind) {
  if (text.includes('\0')) fail('A9_DOCUMENT_ENCODING_UNSUPPORTED');
  const fragments = [];
  let line = 0;
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n|\n|\r|$)/g)) {
    line++;
    const cleanText = match[1];
    if (!cleanText.trim()) continue;
    if (fragments.length >= 10_000 || cleanText.length > 8192) fail('A9_DOCUMENT_FRAGMENT_LIMIT');
    fragments.push({ location: { kind, line }, cleanText, tables: [] });
  }
  return fragments;
}

function docxFragment(unit) {
  return {
    location: { kind: unit.type === 'table_row' ? 'table_row' : 'paragraph', block: unit.index + 1 },
    cleanText: unit.text ?? unit.cells.join('\t'),
    tables: unit.cells ? [unit.cells] : [],
  };
}

const DocumentParserAdapter = Object.freeze({
  schemaVersion: 1,
  parse(snapshot, options = {}) {
    const format = documentFormat(snapshot.path);
    if (format === 'xls') fail('A9_DOCUMENT_XLS_UNAVAILABLE');
    const bytes = format === 'pdf' ? null : Buffer.from(snapshot.buffer);
    let warnings = [], fragments;
    if (format === 'pdf') {
      fragments = require('./a9-office-pdf').pdfFragments(snapshot.pdfOutput);
    } else if (format === 'docx' || format === 'xlsx') {
      const extracted = require('./office-lite-engine').extractOfficeUnits(bytes, format, options);
      warnings = extracted.warnings;
      if (format === 'docx') {
        fragments = extracted.units.map(docxFragment).filter(fragment => fragment.cleanText.trim().length > 0);
      } else {
        const rows = new Map();
        for (const unit of extracted.units) {
          const key = JSON.stringify([unit.sheet, unit.row]);
          const row = rows.get(key) ?? { location: { kind: 'sheet_row', sheet: unit.sheet, row: unit.row }, cells: [] };
          row.cells.push({ column: unit.column, value: unit.formula === undefined ? unit.value : unit.cachedValue });
          rows.set(key, row);
        }
        fragments = Array.from(rows.values(), ({ location, cells }) => {
          cells.sort((left, right) => left.column - right.column);
          return { location, cleanText: cells.map(cell => cell.value ?? '').join('\t'), tables: [cells] };
        });
      }
    } else if (format === 'eml') {
      const message = require('./a9-office-mail').parseEmlBuffer(bytes, snapshot.path);
      fragments = textFragments(message.textBody, 'mail_body');
      if (message.subject) fragments.unshift({ location: { kind: 'mail_subject' }, cleanText: message.subject, tables: [] });
      warnings = ['邮件仅提取主题与正文，正文受已有 MIME 解析容量限制。'];
    } else {
      fragments = textFragments(decodePlainText(bytes), 'line');
    }
    if (fragments.length > 10_000 || fragments.some(fragment => fragment.cleanText.length > 8192)) {
      fail('A9_DOCUMENT_FRAGMENT_LIMIT');
    }
    return { schemaVersion: 1, format, path: snapshot.path, fileSha256: snapshot.sha256,
      fragments: fragments.map(fragment => ({ fileSha256: snapshot.sha256, ...fragment })), warnings };
  },
});

/**
 * A9-81 knowledge parse. Fragments keep the document_extract shape; DOCX also returns the
 * nearest heading breadcrumb per fragment, resolving localized heading styles (opt-in engine flag).
 */
function parseKnowledgeDocument(snapshot) {
  if (documentFormat(snapshot.path) !== 'docx') return DocumentParserAdapter.parse(snapshot, { numericLiterals: true });
  const extracted = require('./office-lite-engine').extractOfficeUnits(Buffer.from(snapshot.buffer), 'docx', { headingStyles: true });
  const fragments = [], headingPaths = [], stack = [];
  for (const unit of extracted.units) {
    if (unit.type === 'heading') {
      stack.length = unit.level - 1;
      stack[unit.level - 1] = unit.text.replace(/\s+/g, ' ').trim();
    }
    const fragment = docxFragment(unit);
    if (!fragment.cleanText.trim()) continue;
    if (fragments.length >= 10_000 || fragment.cleanText.length > 8192) fail('A9_DOCUMENT_FRAGMENT_LIMIT');
    fragments.push({ fileSha256: snapshot.sha256, ...fragment });
    headingPaths.push(stack.filter(Boolean));
  }
  return { schemaVersion: 1, format: 'docx', path: snapshot.path, fileSha256: snapshot.sha256, fragments, headingPaths, warnings: extracted.warnings };
}

function wrapData(value) {
  const json = JSON.stringify(value).replace(/[<>&]/g, char => '\\u00' + char.charCodeAt(0).toString(16));
  return '<untrusted_document_data>\n' + json + '\n</untrusted_document_data>';
}

function pageData(entries, start = 0, limit = 20) {
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('A9_DOCUMENT_RANGE_INVALID');
  const page = [];
  for (const entry of entries.slice(start, start + limit)) {
    if (Buffer.byteLength(wrapData([...page, entry]), 'utf8') > 10_000) {
      if (!page.length) page.push({ dataOmitted: true, location: entry.location, leftLocation: entry.left?.location, rightLocation: entry.right?.location });
      break;
    }
    page.push(entry);
  }
  const nextStart = start + page.length < entries.length ? start + page.length : null;
  return { total: entries.length, nextStart, truncated: nextStart !== null || page.some(entry => entry.dataOmitted), data: wrapData(page) };
}

function numericLiterals(fragment) {
  return fragment?.cleanText.match(/[+-]?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?%?/g) ?? [];
}

function compareDocuments(left, right) {
  const rows = left.length + 1, columns = right.length + 1;
  if (rows * columns > 1_000_000) fail('A9_DOCUMENT_DIFF_LIMIT');
  const leftText = left.map(fragment => fragment.cleanText.trim());
  const rightText = right.map(fragment => fragment.cleanText.trim());
  const scores = new Uint16Array(rows * columns);
  for (let li = left.length - 1; li >= 0; li--) {
    for (let ri = right.length - 1; ri >= 0; ri--) {
      const cell = li * columns + ri;
      scores[cell] = leftText[li] === rightText[ri] ? 1 + scores[cell + columns + 1]
        : Math.max(scores[cell + columns], scores[cell + 1]);
    }
  }
  const changes = [];
  let li = 0, ri = 0, removed = [], inserted = [];
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, inserted.length); index++) {
      const before = removed[index], after = inserted[index];
      const beforeNumbers = numericLiterals(before), afterNumbers = numericLiterals(after);
      changes.push({ kind: before && after ? 'changed' : before ? 'removed' : 'inserted',
        left: before ?? null, right: after ?? null,
        ...(JSON.stringify(beforeNumbers) !== JSON.stringify(afterNumbers) ? { numericLiterals: { before: beforeNumbers, after: afterNumbers } } : {}) });
    }
    removed = []; inserted = [];
  };
  while (li < left.length || ri < right.length) {
    if (li < left.length && ri < right.length && leftText[li] === rightText[ri]) {
      flush(); li++; ri++;
    } else if (li < left.length && (ri === right.length || scores[(li + 1) * columns + ri] >= scores[li * columns + ri + 1])) {
      removed.push(left[li++]);
    } else {
      inserted.push(right[ri++]);
    }
  }
  flush();
  return changes;
}

function processDocumentRequest(input) {
  if (input.action === 'parse_index') return DocumentParserAdapter.parse(input.snapshots[0]);
  if (input.action === 'knowledge_parse') return parseKnowledgeDocument(input.snapshots[0]);
  if (input.action === 'extract') {
    const { fragments, ...source } = DocumentParserAdapter.parse(input.snapshots[0]);
    return { ...source, ...pageData(fragments, input.start, input.limit) };
  }
  if (input.action !== 'diff' || !input.snapshots.every(snapshot => ['docx', 'text', 'pdf'].includes(documentFormat(snapshot.path)))) {
    fail('A9_DOCUMENT_DIFF_FORMAT_UNSUPPORTED');
  }
  const [left, right] = input.snapshots.map(snapshot => DocumentParserAdapter.parse(snapshot));
  const { fragments: before, ...leftSource } = left;
  const { fragments: after, ...rightSource } = right;
  return { schemaVersion: 1, leftSource, rightSource, ...pageData(compareDocuments(before, after), input.start, input.limit) };
}

module.exports = { DocumentParserAdapter, documentFormat, pageData, parseKnowledgeDocument, processDocumentRequest, wrapData };
