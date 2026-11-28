'use strict';
const fs = require('fs');
const path = require('path');
const { pageData } = require('./a9-document-parser');

const INDEX_VERSION = 1;
const PAGE_BYTES = 4096;
const MAX_PAGES = 8192;
const MAX_QUERY_CHARS = 128;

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
  const Database = require(settings.sqliteModule);
  const db = new Database(file, { timeout: 500 });
  try {
    db.pragma('page_size = ' + PAGE_BYTES);
    if (db.pragma('page_size', { simple: true }) !== PAGE_BYTES ||
      db.pragma('max_page_count = ' + MAX_PAGES, { simple: true }) !== MAX_PAGES) fail('A9_DOCUMENT_INDEX_LIMIT');
    db.pragma('cache_size = -1024');
    db.pragma('journal_mode = DELETE');
    db.pragma('secure_delete = ON');
    db.pragma('trusted_schema = OFF');
    const version = db.pragma('user_version', { simple: true });
    if (version === 0) {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE files (
            path TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL, mtime TEXT NOT NULL
          );
          CREATE TABLE fragments (
            id INTEGER PRIMARY KEY, path TEXT NOT NULL, data TEXT NOT NULL
          );
          CREATE INDEX fragments_path ON fragments(path);
          CREATE VIRTUAL TABLE text_index USING fts5(body, tokenize='trigram');
          CREATE VIRTUAL TABLE gram_index USING fts5(grams, tokenize='ascii');
        `);
        db.pragma('user_version = ' + INDEX_VERSION);
      })();
    } else if (version !== INDEX_VERSION) fail('A9_DOCUMENT_INDEX_SCHEMA_UNSUPPORTED');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function matchesFile(current, fact) {
  return current?.sha256 === fact.sha256 && current.sizeBytes === fact.bytes && current.mtime === fact.mtime;
}

function processIndexRequest(input) {
  const db = openIndex(input.settings);
  try {
    const file = db.prepare('SELECT sha256, size_bytes AS sizeBytes, mtime FROM files WHERE path = ?');
    if (input.action === 'index_check') {
      return { refresh: input.facts.filter(fact => !matchesFile(file.get(fact.path), fact)).map(fact => fact.path) };
    }
    if (input.action !== 'index_search') fail('A9_DOCUMENT_INDEX_INVALID');
    const query = normalized(input.query.trim());
    const chars = Array.from(query);
    if (!chars.length || chars.length > MAX_QUERY_CHARS || /[\x00-\x1f\x7f]/.test(query)) fail('A9_DOCUMENT_QUERY_INVALID');
    const upsert = db.prepare('INSERT OR REPLACE INTO files (path, sha256, size_bytes, mtime) VALUES (?, ?, ?, ?)');
    const removeText = db.prepare('DELETE FROM text_index WHERE rowid IN (SELECT id FROM fragments WHERE path = ?)');
    const removeGrams = db.prepare('DELETE FROM gram_index WHERE rowid IN (SELECT id FROM fragments WHERE path = ?)');
    const removeFragments = db.prepare('DELETE FROM fragments WHERE path = ?');
    const addFragment = db.prepare('INSERT INTO fragments (path, data) VALUES (?, ?)');
    const addText = db.prepare('INSERT INTO text_index (rowid, body) VALUES (?, ?)');
    const addGrams = db.prepare('INSERT INTO gram_index (rowid, grams) VALUES (?, ?)');
    const refreshed = db.transaction(() => {
      let count = 0;
      const updates = new Map(input.documents.map(doc => [doc.path, doc]));
      for (const fact of input.facts) {
        if (matchesFile(file.get(fact.path), fact)) continue;
        const update = updates.get(fact.path);
        if (!update || update.fileSha256 !== fact.sha256) fail('A9_DOCUMENT_INDEX_STALE');
        removeText.run(fact.path);
        removeGrams.run(fact.path);
        removeFragments.run(fact.path);
        upsert.run(fact.path, fact.sha256, fact.bytes, fact.mtime);
        for (const fragment of update.fragments) {
          const inserted = addFragment.run(fact.path, JSON.stringify(fragment));
          const body = normalized(fragment.cleanText);
          addText.run(inserted.lastInsertRowid, body);
          addGrams.run(inserted.lastInsertRowid, gramTerms(body));
        }
        count++;
      }
      return count;
    })();
    const table = chars.length < 3 ? 'gram_index' : 'text_index';
    const phrase = chars.length < 3 ? term(chars) : '"' + query.replace(/"/g, '""') + '"';
    const sources = input.facts.map(fact => fact.path);
    const placeholders = sources.map(() => '?').join(', ');
    const rows = db.prepare(`
      SELECT f.path, f.data FROM ${table} JOIN fragments f ON f.id = ${table}.rowid
      WHERE ${table} MATCH ? AND f.path IN (${placeholders})
      ORDER BY f.path, f.id LIMIT 101
    `).all(phrase, ...sources);
    const data = pageData(rows.slice(0, 100).map(row => ({ path: row.path, ...JSON.parse(row.data) })), input.start, input.limit);
    return { schemaVersion: INDEX_VERSION, indexedFiles: sources.length, refreshedFiles: refreshed,
      ...data, truncated: data.truncated || rows.length > 100 };
  } catch (error) {
    if (error.code === 'SQLITE_FULL') fail('A9_DOCUMENT_INDEX_LIMIT');
    if (String(error.code || '').startsWith('SQLITE_')) fail('A9_DOCUMENT_INDEX_SQLITE_ERROR');
    throw error;
  } finally {
    db.close();
  }
}

module.exports = { processIndexRequest };
