'use strict';
// A9-81: pure chunk builder shared by the index worker. No I/O; zero model tokens.
// Each chunk keeps the literal fragment text (`body`) and a searchable context
// (Word heading breadcrumb, `Sheet | header: value` rows, Markdown headings, memory title/tags).

const crypto = require('crypto');
const MAX_CONTEXT_CHARS = 2048;
const MAX_TEXT_CHARS = 8192;
const LABELS = Object.freeze({ memory: '[已确认记忆]', wiki: '[知识卡]', document: '[原始文档]' });

function redactedPath(target) {
  return '[redacted]:' + crypto.createHash('sha256').update(target).digest('hex');
}

function fail(code) { throw Object.assign(new Error(code), { code }); }
function clip(value, max) {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : value;
}
function columnName(index) {
  let name = '';
  for (let value = index; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  return name;
}
/** XLSX numeric values and formula caches arrive as XML literals. Legacy XLS can supply numbers. */
function literal(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function sheetChunks(fragments) {
  const headers = new Map();
  return fragments.map((fragment) => {
    const { sheet, row } = fragment.location;
    const cells = Array.isArray(fragment.tables?.[0]) ? fragment.tables[0].filter(cell => cell && literal(cell.value).trim()) : [];
    let header = headers.get(sheet);
    if (!header) {
      // The first non-empty row of each sheet is its header row.
      header = { row, labels: new Map(cells.map(cell => [cell.column, clip(literal(cell.value).trim(), 64)])) };
      headers.set(sheet, header);
      const text = `${sheet} | 表头: ${cells.map(cell => header.labels.get(cell.column)).join(' | ')}`;
      return { location: { kind: 'sheet_header', sheet, row }, context: text, text, cells };
    }
    const pairs = cells.map(cell => `${header.labels.get(cell.column) || `${columnName(cell.column)}列`}: ${literal(cell.value)}`);
    const text = `${sheet} | ${pairs.join(' | ')}`;
    return { location: { kind: 'sheet_row', sheet, row, headerRow: header.row }, context: text, text, cells };
  });
}

function markdownChunks(fragments) {
  const stack = [];
  return fragments.map((fragment) => {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(fragment.cleanText);
    if (heading) {
      stack.length = heading[1].length - 1;
      stack[heading[1].length - 1] = heading[2];
    }
    const headingPath = stack.filter(Boolean);
    return { location: { ...fragment.location, ...(headingPath.length ? { headingPath } : {}) }, context: headingPath.join(' > ') };
  });
}

function memoryChunks(memory) {
  const meta = {
    id: memory.id, title: memory.title, status: memory.status, sourceType: memory.sourceType,
    createdAt: memory.createdAt, updatedAt: memory.updatedAt, tags: memory.tags,
    ...['sourceSessionId', 'externalId', 'supersedes', 'supersededBy', 'supersededAt', 'supersededReason']
      .reduce((acc, key) => (memory[key] !== undefined ? { ...acc, [key]: memory[key] } : acc), {}),
  };
  const context = [memory.title, ...memory.tags].join(' ');
  const chunks = [];
  const lines = memory.body.split('\n');
  let start = 0;
  const flush = (end) => {
    const text = lines.slice(start, end).join('\n').trim();
    if (text) {
      for (const [index, piece] of (text.match(/[\s\S]{1,2048}/gu) || []).entries()) {
        chunks.push({ location: { kind: 'memory', id: memory.id, line: memory.bodyLine + start, ...(index ? { part: index + 1 } : {}) },
          context, text: piece, body: piece, data: { memory: meta }, memoryStatus: memory.status });
      }
    }
    start = end + 1;
  };
  lines.forEach((line, index) => { if (!line.trim()) flush(index); });
  flush(lines.length);
  if (!chunks.length) {
    chunks.push({ location: { kind: 'memory', id: memory.id, line: memory.bodyLine }, context, text: memory.title, body: memory.title,
      data: { memory: meta }, memoryStatus: memory.status });
  }
  return chunks;
}

/** Builds the stored chunks for one parsed file. `document.fragments` keep their document_extract shape. */
function buildChunks(document) {
  if (!document || !['document', 'wiki', 'memory'].includes(document.category)) fail('A9_KNOWLEDGE_DOCUMENT_INVALID');
  let chunks;
  if (document.category === 'memory') {
    if (!document.memory || typeof document.memory.body !== 'string') fail('A9_KNOWLEDGE_DOCUMENT_INVALID');
    chunks = memoryChunks(document.memory);
  } else {
    const fragments = document.fragments;
    if (!Array.isArray(fragments) || fragments.length > 10_000) fail('A9_KNOWLEDGE_DOCUMENT_INVALID');
    let extra;
    if (document.format === 'xlsx' || document.format === 'xls') extra = sheetChunks(fragments);
    else if (document.format === 'docx' && Array.isArray(document.headingPaths)) {
      extra = fragments.map((fragment, index) => {
        const headingPath = document.headingPaths[index] || [];
        return { location: { ...fragment.location, ...(headingPath.length ? { headingPath } : {}) }, context: headingPath.join(' > ') };
      });
    } else if (document.format === 'text' && /\.md$/i.test(document.path)) extra = markdownChunks(fragments);
    else if (document.format === 'eml') {
      const subject = fragments.find(fragment => fragment.location?.kind === 'mail_subject')?.cleanText || '';
      extra = fragments.map(() => ({ context: subject }));
    } else extra = fragments.map(() => ({}));
    chunks = fragments.map((fragment, index) => ({
      location: extra[index].location || fragment.location,
      context: extra[index].context || '',
      text: extra[index].text || fragment.cleanText,
      body: fragment.cleanText,
      data: extra[index].cells ? { ...fragment, cells: extra[index].cells } : fragment,
    }));
  }
  return chunks.map(chunk => ({ ...chunk, context: clip(chunk.context, MAX_CONTEXT_CHARS), text: clip(chunk.text, MAX_TEXT_CHARS) }));
}

function wrapKnowledge(value) {
  const json = JSON.stringify(value).replace(/[<>&]/g, char => '\\u00' + char.charCodeAt(0).toString(16));
  return '<untrusted_knowledge_data>\n' + json + '\n</untrusted_knowledge_data>';
}

/**
 * A9-81 phase 2: inverse of wrapKnowledge for the host's own inspector projection. The marker protects the
 * model context; the Renderer shows every field with textContent only and never treats it as instructions.
 */
function unwrapKnowledge(text) {
  const match = typeof text === 'string' ? /^<untrusted_knowledge_data>\n(.*)\n<\/untrusted_knowledge_data>$/s.exec(text) : null;
  if (!match) fail('A9_KNOWLEDGE_DATA_INVALID');
  const value = JSON.parse(match[1]);
  if (!Array.isArray(value)) fail('A9_KNOWLEDGE_DATA_INVALID');
  return value;
}

module.exports = { LABELS, buildChunks, wrapKnowledge, unwrapKnowledge, literal, redactedPath };
