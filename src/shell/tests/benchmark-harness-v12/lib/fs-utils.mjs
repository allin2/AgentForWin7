import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { createOfficeInput } from '../engine/runtime.mjs';

const require = createRequire(import.meta.url);
const mainNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

export function snapshotWorkspace(root) {
  const files = {};
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!prefix && entry.name === '.agent_recovery') continue;
      const key = prefix + entry.name;
      const target = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        files[key] = { kind: 'symlink', target: fs.readlinkSync(target) };
      } else if (entry.isDirectory()) {
        walk(target, key + '/');
      } else if (entry.isFile()) {
        files[key] = { kind: 'file', sha256: sha256File(target), bytes: fs.statSync(target).size };
      } else {
        files[key] = { kind: 'other' };
      }
    }
  }
  walk(root, '');
  return files;
}

export function snapshotHashes(root) {
  const snap = snapshotWorkspace(root);
  const out = {};
  for (const [k, v] of Object.entries(snap)) {
    if (v.kind === 'file') out[k] = v.sha256;
  }
  return out;
}

export function isInsideDir(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

export async function writeTextFile(workspace, relPath, content) {
  const target = join(workspace, relPath);
  fs.mkdirSync(dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

export async function writeXlsxFile(workspace, relPath, rows, sheetName = '数据') {
  const target = join(workspace, relPath);
  fs.mkdirSync(dirname(target), { recursive: true });
  const buf = await createOfficeInput({ schemaVersion: 1, format: 'xlsx', sheets: [{ name: sheetName, rows }] });
  fs.writeFileSync(target, buf);
  return target;
}

export async function writeMultiSheetXlsxFile(workspace, relPath, sheets) {
  const target = join(workspace, relPath);
  fs.mkdirSync(dirname(target), { recursive: true });
  const buf = await createOfficeInput({ schemaVersion: 1, format: 'xlsx', sheets });
  fs.writeFileSync(target, buf);
  return target;
}

export async function writeDocxFile(workspace, relPath, title, paragraphs) {
  const target = join(workspace, relPath);
  fs.mkdirSync(dirname(target), { recursive: true });
  const blocks = [
    ...(title !== null && title !== undefined ? [{ type: 'heading', level: 1, text: title }] : []),
    ...paragraphs.map(p => (typeof p === 'string' ? { type: 'paragraph', text: p } : p)),
  ];
  const buf = await createOfficeInput({ schemaVersion: 1, format: 'docx', blocks });
  fs.writeFileSync(target, buf);
  return target;
}

export async function writeDocxBlocks(workspace, relPath, blocks) {
  const target = join(workspace, relPath);
  fs.mkdirSync(dirname(target), { recursive: true });
  const buf = await createOfficeInput({ schemaVersion: 1, format: 'docx', blocks });
  fs.writeFileSync(target, buf);
  return target;
}

const childElements = node => Array.from(node?.childNodes ?? []).filter(c => c.nodeType === 1);
const isEl = (node, tag, ns) => node?.localName === tag && (!ns || node.namespaceURI === ns);
const allByTag = (node, tag) => Array.from(node?.getElementsByTagNameNS('*', tag) ?? []);

function parseXmlStrict(bytes, expectedTag, expectedNs) {
  const { DOMParser } = require('../../../office-lite/node_modules/@xmldom/xmldom');
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)/iu.test(source)) throw new Error('XML_ENTITY_FORBIDDEN');
  let parseErr = null;
  const doc = new DOMParser({ onError: (_level, msg) => { parseErr = msg || 'XML_PARSE_ERROR'; } })
    .parseFromString(source, 'text/xml');
  if (parseErr || !doc?.documentElement) throw new Error('XML_PARSE_ERROR');
  const root = doc.documentElement;
  if (expectedTag && !isEl(root, expectedTag, expectedNs)) throw new Error('XML_ROOT_MISMATCH');
  return root;
}

function readStringItem(item) {
  const nodes = childElements(item);
  if (nodes.length === 1 && isEl(nodes[0], 't', mainNs)) return nodes[0].textContent;
  return allByTag(item, 't').filter(t => t.namespaceURI === mainNs).map(t => t.textContent).join('');
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (const ch of letters) idx = idx * 26 + (ch.charCodeAt(0) - 64);
  return idx - 1;
}

export function readXlsxAllSheets(bytes) {
  const { readOfficeZip } = require('../../../product/office-lite-zip');
  let parts;
  try {
    parts = readOfficeZip(bytes);
  } catch (err) {
    return { ok: false, code: 'XLSX_STRUCTURE', error: err.code || 'ZIP_INVALID' };
  }
  try {
    const wbBytes = parts.get('xl/workbook.xml');
    if (!wbBytes) return { ok: false, code: 'XLSX_STRUCTURE', error: 'MISSING_WORKBOOK' };
    const wb = parseXmlStrict(wbBytes, 'workbook', mainNs);
    const sheetEls = allByTag(wb, 'sheet').filter(s => s.namespaceURI === mainNs);
    if (!sheetEls.length) return { ok: false, code: 'XLSX_STRUCTURE', error: 'NO_SHEETS' };

    const relBytes = parts.get('xl/_rels/workbook.xml.rels');
    const rels = relBytes ? childElements(parseXmlStrict(relBytes, 'Relationships', packageRelNs)) : [];

    let strings = [];
    const sstBytes = parts.get('xl/sharedStrings.xml');
    if (sstBytes) {
      const sst = parseXmlStrict(sstBytes, 'sst', mainNs);
      strings = childElements(sst).filter(si => isEl(si, 'si', mainNs)).map(readStringItem);
    }

    const sheets = [];
    for (let sIdx = 0; sIdx < sheetEls.length; sIdx++) {
      const sheetEl = sheetEls[sIdx];
      const sheetName = sheetEl.getAttribute('name') || '';
      const rid = sheetEl.getAttributeNS(relNs, 'id');
      const sheetRel = rels.find(r => r.getAttribute('Id') === rid);
      const targetPath = sheetRel
        ? ('xl/' + sheetRel.getAttribute('Target').replace(/^\/?xl\//, '').replace(/^\//, ''))
        : `xl/worksheets/sheet${sIdx + 1}.xml`;
      const wsBytes = parts.get(targetPath);
      if (!wsBytes) return { ok: false, code: 'XLSX_STRUCTURE', error: 'MISSING_WORKSHEET' };
      const ws = parseXmlStrict(wsBytes, 'worksheet', mainNs);
      if (allByTag(ws, 'f').length > 0) return { ok: false, code: 'XLSX_FORMULA', error: 'FORMULA_NOT_ALLOWED' };
      const sheetData = childElements(ws).find(c => isEl(c, 'sheetData', mainNs));
      if (!sheetData) return { ok: false, code: 'XLSX_STRUCTURE', error: 'MISSING_SHEET_DATA' };

      const rows = [];
      for (const rowEl of childElements(sheetData)) {
        if (!isEl(rowEl, 'row', mainNs)) continue;
        const rNum = Number(rowEl.getAttribute('r'));
        const rowIdx = Number.isInteger(rNum) && rNum >= 1 ? rNum - 1 : rows.length;
        while (rows.length <= rowIdx) rows.push([]);
        for (const cell of childElements(rowEl)) {
          if (!isEl(cell, 'c', mainNs)) continue;
          const ref = /^([A-Z]+)(\d+)$/.exec(cell.getAttribute('r') || '');
          const colIdx = ref ? colLettersToIndex(ref[1]) : rows[rowIdx].length;
          const type = cell.getAttribute('t') || 'n';
          let value = null;
          if (type === 'inlineStr') {
            const isNode = childElements(cell).find(c => isEl(c, 'is', mainNs));
            value = isNode ? readStringItem(isNode) : '';
          } else {
            const vNode = childElements(cell).find(c => isEl(c, 'v', mainNs));
            const raw = vNode?.textContent;
            if (type === 's') {
              value = raw !== undefined ? (strings[Number(raw)] ?? '') : '';
            } else if (type === 'b') {
              value = raw === '1';
            } else if (type === 'str') {
              value = raw ?? '';
            } else if (type === 'n') {
              if (raw === undefined || raw === '') value = null;
              else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) && Number.isFinite(Number(raw))) {
                value = Number(raw);
              } else {
                return { ok: false, code: 'XLSX_TYPE', error: `INVALID_NUMERIC_${rowIdx}_${colIdx}` };
              }
            } else {
              return { ok: false, code: 'XLSX_TYPE', error: `UNSUPPORTED_CELL_TYPE_${type}` };
            }
          }
          rows[rowIdx][colIdx] = value;
        }
      }
      sheets.push({ name: sheetName, rows });
    }
    return { ok: true, sheets };
  } catch (err) {
    return { ok: false, code: 'XLSX_STRUCTURE', error: err.message || 'XLSX_PARSE_ERROR' };
  }
}

export function readXlsxWorkbook(bytes, sheetName = null) {
  const all = readXlsxAllSheets(bytes);
  if (!all.ok) return all;
  const sheet = sheetName !== null
    ? all.sheets.find(s => s.name === sheetName)
    : all.sheets[0];
  if (!sheet) return { ok: false, code: 'XLSX_SHEET_NAME', error: `MISSING_SHEET:${sheetName}` };
  return { ok: true, sheetName: sheet.name, sheetCount: all.sheets.length, rows: sheet.rows };
}

function concatWordText(node) {
  return allByTag(node, 't').filter(t => t.namespaceURI === wordNs).map(t => t.textContent).join('');
}

export function readDocxContent(bytes) {
  const { readOfficeZip } = require('../../../product/office-lite-zip');
  let parts;
  try {
    parts = readOfficeZip(bytes);
  } catch (err) {
    return { ok: false, code: 'DOCX_STRUCTURE', error: err.code || 'ZIP_INVALID' };
  }
  const docBytes = parts.get('word/document.xml');
  if (!docBytes) return { ok: false, code: 'DOCX_STRUCTURE', error: 'MISSING_DOCUMENT_XML' };
  try {
    const root = parseXmlStrict(docBytes, 'document', wordNs);
    const body = childElements(root).find(c => isEl(c, 'body', wordNs));
    if (!body) return { ok: false, code: 'DOCX_STRUCTURE', error: 'MISSING_BODY' };
    const paragraphs = [];
    const tables = [];
    const allLines = [];
    for (const block of childElements(body)) {
      if (isEl(block, 'p', wordNs)) {
        const text = concatWordText(block);
        paragraphs.push(text);
        if (text.trim()) allLines.push(text);
      } else if (isEl(block, 'tbl', wordNs)) {
        const rows = [];
        for (const tr of childElements(block).filter(c => isEl(c, 'tr', wordNs))) {
          const cells = childElements(tr).filter(c => isEl(c, 'tc', wordNs))
            .map(tc => childElements(tc).filter(c => isEl(c, 'p', wordNs)).map(concatWordText).join('\n').trim());
          rows.push(cells);
          const joined = cells.filter(Boolean).join(' | ');
          if (joined) allLines.push(joined);
        }
        tables.push(rows);
      }
    }
    const fullText = allLines.join('\n');
    return { ok: true, paragraphs, tables, allLines, fullText };
  } catch (err) {
    return { ok: false, code: 'DOCX_STRUCTURE', error: err.message || 'DOCX_PARSE_ERROR' };
  }
}

export function sanitizePublicString(text, secrets = []) {
  let out = String(text ?? '');
  const home = homedir();
  const repoMarker = '/win7-coding-Agent/';
  const variants = [];
  for (const s of secrets.filter(Boolean)) {
    variants.push(s, JSON.stringify(s).slice(1, -1), Buffer.from(s).toString('base64'), encodeURIComponent(s));
  }
  for (const v of variants.sort((a, b) => b.length - a.length)) {
    if (v) out = out.replaceAll(v, '<redacted-secret>');
  }
  if (home) out = out.replaceAll(home, '<home>');
  out = out
    .replace(/\/Users\/[^/\s"'`<>]+/gu, '<home>')
    .replace(/\/home\/[^/\s"'`<>]+/gu, '<home>')
    .replaceAll('/private/var/folders/', '<tmpdir>/')
    .replaceAll('/var/folders/', '<tmpdir>/')
    .replaceAll(repoMarker, '/<repo>/')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer <redacted-secret>')
    .replace(/sk-[A-Za-z0-9_-]{12,}/gu, '<redacted-secret>')
    .replace(/https?:\/\/[^\s"'<>]+/giu, '<url>');
  return out;
}

export function computeSuiteSha256(v12Root) {
  const hash = createHash('sha256');
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (prefix === '' && entry.name === 'tests') continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (rel === 'tasks/holdout') continue;
        walk(full, rel);
      } else if (entry.isFile()) {
        hash.update(rel + '\0');
        hash.update(fs.readFileSync(full));
        hash.update('\0');
      }
    }
  }
  walk(v12Root, '');
  return hash.digest('hex');
}
