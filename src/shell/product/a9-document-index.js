'use strict';
const fs = require('fs');
const path = require('path');
const { pageData } = require('./a9-document-parser');
const { LABELS, buildChunks, wrapKnowledge, redactedPath } = require('./a9-knowledge-chunks');

// A9-81 (ADR-0416): the cache schema is user_version 2. A version 1 cache (ADR-0373) is a
// rebuildable cache, so it is dropped and recreated in one transaction. document_search keeps
// its result format (schemaVersion 1) and its own source rows.
const INDEX_SCHEMA_VERSION = 2;
const DOCUMENT_RESULT_VERSION = 1;
const PAGE_BYTES = 4096;
const DEFAULT_MAX_PAGES = 65536; // 256 MiB
const MIN_MAX_PAGES = 2048; // 8 MiB
const MAX_QUERY_CHARS = 128;
const SELECTED_SOURCE = 'workspace-selected';
const WORKSPACE_SOURCE = 'workspace';
const RESULT_BYTES = 12_000;
const CANDIDATES = 200;
/** Skips that depend on the moment (locks, races, absent runtime) are retried at the next sync. */
const TRANSIENT_SKIPS = new Set(['FILE_LOCKED', 'FILE_CHANGED_DURING_SYNC', 'RUNTIME_UNAVAILABLE', 'ACCESS_DENIED']);
/** Skips decided by the scan itself, without reading content; they follow the current scan verdict. */
const SCAN_SKIPS = new Set(['LEGACY_DOC_UNSUPPORTED', 'FORMAT_UNSUPPORTED', 'FILE_TOO_LARGE', 'PATH_TOO_LONG', 'FILE_COUNT_LIMIT']);

const SCHEMA_V2 = `
  CREATE TABLE sources (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('workspace', 'external_readonly')),
    root TEXT NOT NULL, last_sync_at TEXT, last_sync_json TEXT
  );
  CREATE TABLE files (
    source_id TEXT NOT NULL, path TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('document', 'wiki', 'memory')),
    sha256 TEXT, size_bytes INTEGER NOT NULL, mtime TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('indexed', 'skipped')), skip_reason TEXT, indexed_at TEXT NOT NULL,
    PRIMARY KEY (source_id, path)
  ) WITHOUT ROWID;
  CREATE TABLE chunks (
    id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, path TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('document', 'wiki', 'memory')),
    ordinal INTEGER NOT NULL, location TEXT NOT NULL,
    memory_status TEXT CHECK (memory_status IS NULL OR memory_status IN ('active', 'superseded')),
    file_sha256 TEXT NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX chunks_file ON chunks(source_id, path);
  CREATE VIRTUAL TABLE text_index USING fts5(context, body, tokenize='trigram');
  CREATE VIRTUAL TABLE gram_index USING fts5(context, body, tokenize='ascii');
  CREATE TABLE chunk_embeddings (
    chunk_id INTEGER PRIMARY KEY, model_id TEXT NOT NULL, dims INTEGER NOT NULL CHECK (dims > 0), vector_blob BLOB NOT NULL
  );
`;

function fail(code) { throw Object.assign(new Error(code), { code }); }
function normalized(value) { return value.normalize('NFKC').toLowerCase(); }
function term(characters) { return 'g' + characters.map(char => char.codePointAt(0).toString(16).padStart(6, '0')).join(''); }
function gramTerms(text) {
  const chars = Array.from(text);
  const terms = new Set();
  for (let index = 0; index < chars.length; index++) {
    terms.add(term([chars[index]]));
    if (index > 0) terms.add(term([chars[index - 1], chars[index]]));
  }
  return Array.from(terms).join(' ');
}

function maxPages(settings) {
  const value = settings.maxPages === undefined ? DEFAULT_MAX_PAGES : settings.maxPages;
  if (!Number.isSafeInteger(value) || value < MIN_MAX_PAGES || value > DEFAULT_MAX_PAGES) fail('A9_DOCUMENT_INDEX_LIMIT');
  return value;
}

function openIndex(settings) {
  const dataRoot = settings.dataRoot;
  const file = settings.file;
  if (path.dirname(file) !== dataRoot || !/^a9-document-index-[a-f0-9]{64}\.sqlite$/.test(path.basename(file)) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(dataRoot))) fail('A9_DOCUMENT_INDEX_PATH_INVALID');
  const stat = fs.lstatSync(dataRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(dataRoot) !== dataRoot) fail('A9_DOCUMENT_INDEX_PATH_INVALID');
  for (const item of [file, file + '-journal']) {
    const state = fs.lstatSync(item, { throwIfNoEntry: false });
    if (state && (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1)) fail('A9_DOCUMENT_INDEX_PATH_INVALID');
  }
  const pages = maxPages(settings);
  const Database = require(settings.sqliteModule);
  const db = new Database(file, { timeout: 500 });
  try {
    db.pragma('page_size = ' + PAGE_BYTES);
    if (db.pragma('page_size', { simple: true }) !== PAGE_BYTES ||
      db.pragma('max_page_count = ' + pages, { simple: true }) !== pages) fail('A9_DOCUMENT_INDEX_LIMIT');
    db.pragma('cache_size = -2048');
    db.pragma('journal_mode = DELETE');
    db.pragma('secure_delete = ON');
    db.pragma('trusted_schema = OFF');
    const version = db.pragma('user_version', { simple: true });
    if (version === 0 || version === 1) {
      db.transaction(() => {
        if (version === 1) db.exec('DROP TABLE fragments; DROP TABLE files; DROP TABLE text_index; DROP TABLE gram_index;');
        db.exec(SCHEMA_V2);
        db.pragma('user_version = ' + INDEX_SCHEMA_VERSION);
      })();
    } else if (version !== INDEX_SCHEMA_VERSION) fail('A9_DOCUMENT_INDEX_SCHEMA_UNSUPPORTED');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function matchesFile(current, fact) {
  return current?.sha256 === fact.sha256 && current.sizeBytes === fact.bytes && current.mtime === fact.mtime;
}

function statements(db) {
  return {
    source: db.prepare('INSERT OR IGNORE INTO sources (id, kind, root) VALUES (?, \'workspace\', \'.\')'),
    file: db.prepare('SELECT category, sha256, size_bytes AS sizeBytes, mtime, status, skip_reason AS skipReason FROM files WHERE source_id = ? AND path = ?'),
    upsert: db.prepare(`INSERT OR REPLACE INTO files (source_id, path, category, sha256, size_bytes, mtime, status, skip_reason, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    removeText: db.prepare('DELETE FROM text_index WHERE rowid IN (SELECT id FROM chunks WHERE source_id = ? AND path = ?)'),
    removeGrams: db.prepare('DELETE FROM gram_index WHERE rowid IN (SELECT id FROM chunks WHERE source_id = ? AND path = ?)'),
    removeVectors: db.prepare('DELETE FROM chunk_embeddings WHERE chunk_id IN (SELECT id FROM chunks WHERE source_id = ? AND path = ?)'),
    removeChunks: db.prepare('DELETE FROM chunks WHERE source_id = ? AND path = ?'),
    removeFile: db.prepare('DELETE FROM files WHERE source_id = ? AND path = ?'),
    addChunk: db.prepare(`INSERT INTO chunks (source_id, path, category, ordinal, location, memory_status, file_sha256, text, data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    addText: db.prepare('INSERT INTO text_index (rowid, context, body) VALUES (?, ?, ?)'),
    addGrams: db.prepare('INSERT INTO gram_index (rowid, context, body) VALUES (?, ?, ?)'),
  };
}

function clearChunks(sql, source, target) {
  sql.removeText.run(source, target);
  sql.removeGrams.run(source, target);
  sql.removeVectors.run(source, target);
  sql.removeChunks.run(source, target);
}

function insertChunk(sql, source, target, category, ordinal, fileSha256, chunk) {
  const context = normalized(chunk.context || '');
  const body = normalized(chunk.body);
  const inserted = sql.addChunk.run(source, target, category, ordinal, JSON.stringify(chunk.location), chunk.memoryStatus ?? null,
    fileSha256, chunk.text, JSON.stringify(chunk.data));
  sql.addText.run(inserted.lastInsertRowid, context, body);
  sql.addGrams.run(inserted.lastInsertRowid, gramTerms(context), gramTerms(body));
}

function validQuery(value) {
  if (typeof value !== 'string') fail('A9_DOCUMENT_QUERY_INVALID');
  const query = normalized(value.trim());
  const chars = Array.from(query);
  if (!chars.length || chars.length > MAX_QUERY_CHARS || /[\x00-\x1f\x7f]/.test(query)) fail('A9_DOCUMENT_QUERY_INVALID');
  return { query, chars };
}

/** Existing ADR-0373 contract: explicit files only, literal match, path order, result schemaVersion 1. */
function documentSearch(db, input) {
  const sql = statements(db);
  const { query, chars } = validQuery(input.query);
  const refreshed = db.transaction(() => {
    sql.source.run(SELECTED_SOURCE);
    let count = 0;
    const updates = new Map(input.documents.map(doc => [doc.path, doc]));
    const now = new Date().toISOString();
    for (const fact of input.facts) {
      if (matchesFile(sql.file.get(SELECTED_SOURCE, fact.path), fact)) continue;
      const update = updates.get(fact.path);
      if (!update || update.fileSha256 !== fact.sha256) fail('A9_DOCUMENT_INDEX_STALE');
      clearChunks(sql, SELECTED_SOURCE, fact.path);
      sql.upsert.run(SELECTED_SOURCE, fact.path, 'document', fact.sha256, fact.bytes, fact.mtime, 'indexed', null, now);
      update.fragments.forEach((fragment, ordinal) => insertChunk(sql, SELECTED_SOURCE, fact.path, 'document', ordinal, fact.sha256,
        { context: '', body: fragment.cleanText, text: fragment.cleanText, location: fragment.location, data: fragment }));
      count++;
    }
    return count;
  })();
  const table = chars.length < 3 ? 'gram_index' : 'text_index';
  const phrase = 'body : ' + (chars.length < 3 ? term(chars) : '"' + query.replace(/"/g, '""') + '"');
  const sources = input.facts.map(fact => fact.path);
  const placeholders = sources.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT c.path, c.data FROM ${table} JOIN chunks c ON c.id = ${table}.rowid
    WHERE ${table} MATCH ? AND c.source_id = ? AND c.path IN (${placeholders})
    ORDER BY c.path, c.id LIMIT 101
  `).all(phrase, SELECTED_SOURCE, ...sources);
  const data = pageData(rows.slice(0, 100).map(row => ({ path: row.path, ...JSON.parse(row.data) })), input.start, input.limit);
  return { schemaVersion: DOCUMENT_RESULT_VERSION, indexedFiles: sources.length, refreshedFiles: refreshed,
    ...data, truncated: data.truncated || rows.length > 100 };
}

// A v2 workspace cache stores an opaque stat token. Existing mtime-only rows will
// refresh once, including XLSX rows parsed before numeric literals were preserved.
function changeToken(fact) {
  return fact.mtime + ':' + fact.ctime;
}

// Before the path check moved to discovery, even unsupported/oversized names could
// contain secrets. Quarantine old skip keys until the next scan classifies them.
function redactLegacySkips(db) {
  const legacy = db.prepare("SELECT path FROM files WHERE source_id = ? AND status = 'skipped' AND instr(mtime, ':') = 0")
    .all(WORKSPACE_SOURCE);
  if (!legacy.length) return;
  const replace = db.prepare("UPDATE OR REPLACE files SET path = ?, mtime = 'legacy:' WHERE source_id = ? AND path = ?");
  db.transaction(() => {
    for (const row of legacy) replace.run(redactedPath(row.path), WORKSPACE_SOURCE, row.path);
  })();
}

function knowledgeCheck(db, input) {
  const rows = db.prepare(`SELECT path, category, size_bytes AS sizeBytes, mtime, status, skip_reason AS skipReason, indexed_at AS indexedAt
    FROM files WHERE source_id = ?`).all(WORKSPACE_SOURCE);
  const known = new Map(rows.map(row => [row.path, row]));
  const present = new Set();
  const refresh = [];
  const memories = [];
  const retries = [];
  for (const fact of input.facts) {
    present.add(fact.path);
    const row = known.get(fact.path);
    const scanReason = fact.skipReason || null;
    const retry = row?.status === 'skipped' && TRANSIENT_SKIPS.has(row.skipReason);
    const verdictChanged = row && (row.status === 'skipped'
      ? (scanReason ? scanReason !== row.skipReason : SCAN_SKIPS.has(row.skipReason))
      : scanReason !== null);
    if (!row || row.sizeBytes !== fact.bytes || row.mtime !== changeToken(fact) || row.category !== fact.category || verdictChanged) {
      (fact.category === 'memory' ? memories : refresh).push(fact.path);
    } else if (retry) retries.push(row);
  }
  // The host knows which subtrees were unreadable and filters these candidates before applying.
  const remove = rows.filter(row => !present.has(row.path)).map(row => row.path);
  const selected = db.prepare('SELECT path FROM files WHERE source_id = ? ORDER BY path').all(SELECTED_SOURCE).map(row => row.path);
  // Each attempt updates indexed_at, so bounded searches rotate through persistent failures
  // across service restarts. An unchanged skip remains uncovered, not a pending edit.
  retries.sort((a, b) => a.indexedAt < b.indexedAt ? -1 : a.indexedAt > b.indexedAt ? 1 : 0);
  const changed = memories.length + refresh.length;
  return { refresh: [...memories, ...refresh, ...retries.map(row => row.path)], remove, selected, changed };
}

function knowledgeApply(db, input) {
  const identityModule = require('./a9-package-runtime').resolveProductSibling('workspace/dist/directory-identity.js');
  if (!identityModule || !input.anchors?.length) fail('DIRECTORY_IDENTITY_CHANGED');
  const { IoGuard } = require(identityModule);
  const guard = new IoGuard(input.anchors);
  const sql = statements(db);
  const now = new Date().toISOString();
  const counts = { indexed: 0, skipped: 0, removed: 0, removedSelected: 0, chunks: 0 };
  db.transaction(() => {
    guard.assertAnchors();
    sql.source.run(WORKSPACE_SOURCE);
    for (const target of input.remove || []) {
      clearChunks(sql, WORKSPACE_SOURCE, target);
      counts.removed += sql.removeFile.run(WORKSPACE_SOURCE, target).changes;
    }
    for (const target of input.removeSelected || []) {
      clearChunks(sql, SELECTED_SOURCE, target);
      counts.removedSelected += sql.removeFile.run(SELECTED_SOURCE, target).changes;
    }
    for (const item of input.skipped || []) {
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(item.reason)) fail('A9_KNOWLEDGE_DOCUMENT_INVALID');
      clearChunks(sql, WORKSPACE_SOURCE, item.path);
      sql.upsert.run(WORKSPACE_SOURCE, item.path, item.category, item.sha256 ?? null, item.bytes, changeToken(item), 'skipped', item.reason, now);
      counts.skipped++;
    }
    for (const document of input.documents || []) {
      const chunks = buildChunks(document);
      clearChunks(sql, WORKSPACE_SOURCE, document.path);
      sql.upsert.run(WORKSPACE_SOURCE, document.path, document.category, document.sha256, document.bytes, changeToken(document), 'indexed', null, now);
      chunks.forEach((chunk, ordinal) => insertChunk(sql, WORKSPACE_SOURCE, document.path, document.category, ordinal, document.sha256, chunk));
      counts.indexed++;
      counts.chunks += chunks.length;
    }
    if (input.stamp) {
      db.prepare('UPDATE sources SET last_sync_at = ?, last_sync_json = ? WHERE id = ?')
        .run(input.stamp.at, JSON.stringify(input.stamp.stats), WORKSPACE_SOURCE);
    }
    guard.assertAnchors();
  })();
  return counts;
}

function filterClause(input) {
  const sources = input.sources === undefined || input.sources === 'all' ? ['document', 'wiki', 'memory'] : [input.sources];
  if (!sources.every(item => ['document', 'wiki', 'memory'].includes(item))) fail('A9_KNOWLEDGE_REQUEST_INVALID');
  // A partial scan or a cancelled write refresh cannot authorize stale memory chunks.
  const paths = input.freshMemories || [];
  const fresh = paths.length ? " OR c.path IN (" + paths.map(() => '?').join(', ') + ")" : '';
  return {
    sql: `c.source_id = ? AND c.category IN (${sources.map(() => '?').join(', ')})` +
      " AND (c.category <> 'memory'" + fresh + ")" +
      (input.includeSuperseded === true ? '' : ' AND (c.category <> \'memory\' OR c.memory_status = \'active\')'),
    params: [WORKSPACE_SOURCE, ...sources, ...paths],
  };
}

function knowledgeSearch(db, input) {
  const { query } = validQuery(input.query);
  const start = input.start ?? 0, limit = input.limit ?? 10;
  if (!Number.isSafeInteger(start) || start < 0 || start >= CANDIDATES || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail('A9_KNOWLEDGE_REQUEST_INVALID');
  const filter = filterClause(input);
  const terms = [...new Set(query.split(/\s+/).filter(Boolean))].slice(0, 8);
  const scores = new Map();
  const rank = (table, match, weight) => {
    const rows = db.prepare(`SELECT c.id FROM ${table} JOIN chunks c ON c.id = ${table}.rowid
      WHERE ${table} MATCH ? AND ${filter.sql} ORDER BY bm25(${table}, 0.6, 1.0), c.id LIMIT ${CANDIDATES}`).all(match, ...filter.params);
    rows.forEach((row, index) => scores.set(row.id, (scores.get(row.id) || 0) + weight / (60 + index)));
  };
  // BM25 over trigram phrases for exact multi-character recall.
  const phrases = terms.filter(item => Array.from(item).length >= 3);
  if (phrases.length) rank('text_index', phrases.map(item => '"' + item.replace(/"/g, '""') + '"').join(' OR '), 1);
  // Single and double characters cover short Chinese words and loose multi-character matches.
  const grams = new Set();
  for (const item of terms) {
    const chars = Array.from(item);
    if (chars.length <= 2) grams.add(term(chars));
    else for (let index = 1; index < chars.length; index++) grams.add(term([chars[index - 1], chars[index]]));
  }
  if (grams.size) rank('gram_index', [...grams].slice(0, 64).join(' OR '), phrases.length ? 0.5 : 1);
  const ordered = [...scores].sort((left, right) => right[1] - left[1] || left[0] - right[0]).slice(0, CANDIDATES);
  const read = db.prepare(`SELECT c.id, c.path, c.category, c.location, c.memory_status AS memoryStatus, c.file_sha256 AS fileSha256,
      c.text, c.data, f.indexed_at AS indexedAt
    FROM chunks c JOIN files f ON f.source_id = c.source_id AND f.path = c.path WHERE c.id = ?`);
  const entries = [];
  let next = null;
  for (let index = start; index < ordered.length; index++) {
    if (entries.length >= limit) { next = index; break; }
    const row = read.get(ordered[index][0]);
    const data = JSON.parse(row.data);
    const entry = {
      label: LABELS[row.category], category: row.category, path: row.path, location: JSON.parse(row.location),
      text: row.text, fileSha256: row.fileSha256, indexedAt: row.indexedAt, score: Number(ordered[index][1].toFixed(6)),
      ...(row.category === 'memory' ? { memory: data.memory } : {}),
      ...(Array.isArray(data.cells) ? { cells: data.cells } : {}),
    };
    if (Buffer.byteLength(wrapKnowledge([...entries, entry]), 'utf8') > RESULT_BYTES) {
      if (entries.length) { next = index; break; }
      // One oversized entry is shortened, never dropped; document_extract reads the full text.
      const { cells: _cells, ...rest } = entry;
      entries.push({ ...rest, text: Array.from(entry.text).slice(0, 400).join('') + '…', textTruncated: true });
      next = index + 1 < ordered.length ? index + 1 : null;
      break;
    }
    entries.push(entry);
  }
  const categories = new Set(entries.map(entry => entry.category));
  const comparison = categories.has('memory') && (categories.has('document') || categories.has('wiki'))
    ? '记忆与资料同时命中：口径不一致时须并列双侧原文、来源与日期，由操作员裁决，不得自行取舍。' : undefined;
  return { schemaVersion: 1, total: ordered.length, nextStart: next, truncated: next !== null,
    ...(comparison ? { comparison } : {}), data: wrapKnowledge(entries) };
}

function knowledgeStatus(db, input) {
  const files = db.prepare(`SELECT category, status, COUNT(*) AS count FROM files WHERE source_id = ? GROUP BY category, status`).all(WORKSPACE_SOURCE);
  const memories = db.prepare(`SELECT memory_status AS status, COUNT(DISTINCT path) AS count FROM chunks
    WHERE source_id = ? AND category = 'memory' GROUP BY memory_status`).all(WORKSPACE_SOURCE);
  const chunkCount = db.prepare('SELECT COUNT(*) AS count FROM chunks WHERE source_id = ?').get(WORKSPACE_SOURCE).count;
  const byReason = Object.fromEntries(db.prepare(`SELECT skip_reason AS reason, COUNT(*) AS count FROM files
    WHERE source_id = ? AND status = 'skipped' GROUP BY skip_reason ORDER BY skip_reason`).all(WORKSPACE_SOURCE).map(row => [row.reason, row.count]));
  const limit = Math.min(Math.max(Number(input.uncoveredLimit) || 50, 1), 200);
  const start = input.uncoveredStart ?? 0;
  if (!Number.isSafeInteger(start) || start < 0) fail('A9_KNOWLEDGE_REQUEST_INVALID');
  const rows = db.prepare(`SELECT path, category, skip_reason AS reason FROM files
    WHERE source_id = ? AND status = 'skipped' ORDER BY path LIMIT ? OFFSET ?`).all(WORKSPACE_SOURCE, limit, start);
  const uncovered = [];
  for (const row of rows) {
    // Account for nested JSON escaping, leaving room for the enclosing status and sync statistics.
    if (Buffer.byteLength(JSON.stringify(wrapKnowledge([...uncovered, row])), 'utf8') > 10000) {
      if (!uncovered.length) uncovered.push({ ...row, path: row.path.slice(0, 240), pathTruncated: true });
      break;
    }
    uncovered.push(row);
  }
  const source = db.prepare('SELECT last_sync_at AS lastSyncAt, last_sync_json AS lastSync FROM sources WHERE id = ?').get(WORKSPACE_SOURCE);
  const count = (category, status) => files.filter(row => row.category === category && row.status === status).reduce((sum, row) => sum + row.count, 0);
  const uncoveredTotal = Object.values(byReason).reduce((sum, value) => sum + value, 0);
  return {
    schemaVersion: 1,
    indexSchemaVersion: INDEX_SCHEMA_VERSION,
    indexedFiles: { document: count('document', 'indexed'), wiki: count('wiki', 'indexed'), memory: count('memory', 'indexed') },
    chunks: chunkCount,
    memories: { active: memories.find(row => row.status === 'active')?.count || 0, superseded: memories.find(row => row.status === 'superseded')?.count || 0 },
    lastSyncAt: source?.lastSyncAt || null,
    lastSync: source?.lastSync ? JSON.parse(source.lastSync) : null,
    uncovered: { total: uncoveredTotal, byReason, omitted: Math.max(0, uncoveredTotal - uncovered.length),
      nextStart: start + uncovered.length < uncoveredTotal ? start + uncovered.length : null, data: wrapKnowledge(uncovered) },
    storage: { usedBytes: db.pragma('page_count', { simple: true }) * PAGE_BYTES, limitBytes: db.pragma('max_page_count', { simple: true }) * PAGE_BYTES },
    embeddings: { enabled: false, rows: db.prepare('SELECT COUNT(*) AS count FROM chunk_embeddings').get().count },
  };
}

function processIndexRequest(input) {
  const db = openIndex(input.settings);
  try {
    if (input.action === 'knowledge_check' || input.action === 'knowledge_status') redactLegacySkips(db);
    if (input.action === 'index_check') {
      const file = statements(db).file;
      return { refresh: input.facts.filter(fact => !matchesFile(file.get(SELECTED_SOURCE, fact.path), fact)).map(fact => fact.path) };
    }
    if (input.action === 'index_search') return documentSearch(db, input);
    if (input.action === 'knowledge_check') return knowledgeCheck(db, input);
    if (input.action === 'knowledge_apply') return knowledgeApply(db, input);
    if (input.action === 'knowledge_search') return knowledgeSearch(db, input);
    if (input.action === 'knowledge_status') return knowledgeStatus(db, input);
    fail('A9_DOCUMENT_INDEX_INVALID');
  } catch (error) {
    if (error.code === 'SQLITE_FULL') fail('A9_DOCUMENT_INDEX_LIMIT');
    if (String(error.code || '').startsWith('SQLITE_')) fail('A9_DOCUMENT_INDEX_SQLITE_ERROR');
    throw error;
  } finally {
    db.close();
  }
}

module.exports = { processIndexRequest, validQuery, INDEX_SCHEMA_VERSION, SCAN_SKIPS, TRANSIENT_SKIPS };
