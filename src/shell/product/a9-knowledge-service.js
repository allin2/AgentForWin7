'use strict';
// A9-81 phase 1 (ADR-0416): workspace knowledge sync and retrieval in the trusted main process.
// Reads workspace originals only; writes only the app-data SQLite cache through the index Worker.
// No fs.watch: every sync and search checks mtime, size and ctime.
const fs = require('fs');
const path = require('path');
const { redactedPath } = require('./a9-knowledge-chunks');

const TEXT_EXTENSIONS = ['.txt', '.md', '.csv', '.tsv', '.log', '.json', '.ini'];
const FORMATS = new Map([['.docx', 'docx'], ['.xlsx', 'xlsx'], ['.xls', 'xls'], ['.pdf', 'pdf'], ['.eml', 'eml'],
  ...TEXT_EXTENSIONS.map(ext => [ext, 'text'])]);
/** Document formats a person expects to be searchable but phase 1 does not read: always listed, never dropped silently. */
const UNCOVERED_FORMATS = new Map([['.doc', 'LEGACY_DOC_UNSUPPORTED'],
  ...['.docm', '.dot', '.dotx', '.xlsm', '.xlsb', '.xlt', '.xltx', '.ppt', '.pptx', '.pps', '.ppsx', '.rtf', '.wps', '.et', '.dps',
    '.odt', '.ods', '.odp'].map(ext => [ext, 'FORMAT_UNSUPPORTED'])]);
const IGNORED_DIRECTORIES = new Set(['.git', '.agent_recovery', 'node_modules']);
const LIMITS = Object.freeze({
  maxEntries: 50_000,
  maxFiles: 1000,
  maxDepth: 32,
  fileBytes: 4 * 1024 * 1024,
  pathChars: 240,
  syncFiles: 1000,
  syncMs: 120_000,
  searchFiles: 20,
  searchMs: 10_000,
  batchBytes: 2 * 1024 * 1024,
  batchDocuments: 25,
  // A9-81 phase 2: memory list for the inspector (newest files) and replacement chain hops per direction.
  memoryFiles: 500,
  memoryChain: 16,
});
const PROPAGATE = new Set(['A9_OFFICE_CANCELLED', 'A9_OFFICE_CLOSED', 'A9_OFFICE_BUSY', 'A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN',
  'A9_DOCUMENT_INDEX_LIMIT', 'A9_DOCUMENT_INDEX_SQLITE_ERROR', 'A9_DOCUMENT_INDEX_PATH_INVALID', 'A9_DOCUMENT_INDEX_SCHEMA_UNSUPPORTED',
  'A9_OFFICE_WORKER_FAILED', 'DIRECTORY_IDENTITY_CHANGED']);
const REASONS = Object.freeze({
  EBUSY: 'FILE_LOCKED', EACCES: 'ACCESS_DENIED', EPERM: 'ACCESS_DENIED', ENOENT: 'FILE_CHANGED_DURING_SYNC',
  A9_OFFICE_CHANGED: 'FILE_CHANGED_DURING_SYNC',
  A9_OFFICE_BYTE_LIMIT: 'FILE_TOO_LARGE',
  A9_OFFICE_PATH_TOO_LONG: 'PATH_TOO_LONG',
  A9_OFFICE_NOT_FILE: 'LINK_OR_SPECIAL_FILE', A9_OFFICE_TARGET_EXISTS_OR_LINK: 'LINK_OR_SPECIAL_FILE', A9_OFFICE_OUTSIDE_WORKSPACE: 'LINK_OR_SPECIAL_FILE',
  A9_OFFICE_SENSITIVE_PATH: 'SENSITIVE_DATA_BLOCKED', A9_DOCUMENT_INDEX_SENSITIVE_DATA: 'SENSITIVE_DATA_BLOCKED',
  A9_PDF_SCANNED_UNSUPPORTED: 'SCANNED_PDF_NO_TEXT',
  A9_PDF_ENCRYPTED_UNSUPPORTED: 'ENCRYPTED_OR_PROTECTED',
  A9_DOCUMENT_ENCODING_UNSUPPORTED: 'ENCODING_UNSUPPORTED',
  A9_DOCUMENT_FRAGMENT_LIMIT: 'CONTENT_LIMIT', A9_OFFICE_CONTENT_LIMIT: 'CONTENT_LIMIT', A9_OFFICE_UNIT_LIMIT: 'CONTENT_LIMIT',
  A9_EXCEL_EXTRACT_LIMIT: 'CONTENT_LIMIT', A9_PDF_INPUT_LIMIT: 'CONTENT_LIMIT', A9_OFFICE_TEXT_LIMIT_OR_INVALID: 'CONTENT_LIMIT',
  A9_OFFICE_XML_LIMIT: 'CONTENT_LIMIT', A9_EXCEL_INPUT_LIMIT: 'CONTENT_LIMIT',
  A9_DOCUMENT_XLS_UNAVAILABLE: 'RUNTIME_UNAVAILABLE', A9_DOCUMENT_PDF_UNAVAILABLE: 'RUNTIME_UNAVAILABLE', A9_OFFICE_RUNTIME_UNAVAILABLE: 'RUNTIME_UNAVAILABLE',
  A9_OFFICE_ACTIVE_CONTENT_UNSUPPORTED: 'ACTIVE_CONTENT_UNSUPPORTED',
  A9_OFFICE_EXTERNAL_RELATION_UNSUPPORTED: 'EXTERNAL_RELATION_UNSUPPORTED',
  A9_OFFICE_TIMEOUT: 'PARSE_TIMEOUT',
  KNOWLEDGE_MEMORY_FORMAT_INVALID: 'MEMORY_FORMAT_INVALID',
});
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function fail(code) { throw Object.assign(new Error(code), { code }); }

function globPattern(pattern) {
  const source = pattern.replace(/\/+$/, '').split(/(\*\*|\*|\?)/).map(part => part === '**' ? '.*' : part === '*' ? '[^/]*'
    : part === '?' ? '[^/]' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('');
  return { full: pattern.includes('/'), regex: new RegExp(`^${source}$`, 'i') };
}

function categoryOf(relative) {
  if (/^\.knowledge\/memories\/[^/]+\.md$/i.test(relative)) return 'memory';
  if (/^\.knowledge\/wiki\//i.test(relative)) return 'wiki';
  return 'document';
}

function createKnowledgeService({ workspaceRoot, workspace, documentIndex, execute, withIndex, prepareDocument, parseXls,
  containsSensitiveData, pdfAvailable, xlsAvailable, limits = {} }) {
  const bounds = { ...LIMITS, ...limits };

  // A queued directory retains the identity it had when discovered. Bind before the
  // manifest read and retain these anchors through the last index transaction.
  function beginWalk() {
    const rootAnchor = workspace.captureAnchor(workspaceRoot);
    const root = rootAnchor.real;
    const roots = [rootAnchor];
    if (rootAnchor.path !== root) roots.push(workspace.captureAnchor(root));
    const rootGuard = new workspace.IoGuard(roots);
    const key = directory => process.platform === 'win32' ? directory.toLowerCase() : directory;
    const anchors = new Map([[key(root), roots[roots.length - 1]]]);
    const relevant = new Set(roots);
    function bind(directory, parent = rootGuard) {
      parent.checkInside(directory);
      let anchor = anchors.get(key(directory));
      if (!anchor) {
        anchor = workspace.captureAnchor(directory);
        if (!workspace.samePath(anchor.real, directory)) fail('DIRECTORY_IDENTITY_CHANGED');
        anchors.set(key(directory), anchor);
      }
      const guard = parent.with([anchor]);
      guard.assertAnchors();
      return guard;
    }
    // Missing descendants may still have bound ancestors. Never re-capture a
    // replacement when checking a removal, even for a selected-only path.
    function include(directory, set = relevant) {
      while (!workspace.samePath(directory, root)) {
        const anchor = anchors.get(key(directory));
        if (anchor) {
          if (set.has(anchor)) break;
          set.add(anchor);
        }
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    function verify() {
      new workspace.IoGuard([...relevant]).assertAnchors();
    }
    async function apply(input, signal, directories) {
      const affected = new Set(roots);
      // Manifest settings govern every batch, including a stamp-only commit.
      include(path.join(root, '.knowledge'), affected);
      for (const directory of directories) include(directory, affected);
      for (const target of [...(input.remove || []), ...(input.removeSelected || [])]) {
        include(path.dirname(path.resolve(root, target)), affected);
      }
      for (const anchor of affected) relevant.add(anchor);
      const guard = new workspace.IoGuard([...affected]);
      guard.assertAnchors();
      const safe = [...affected].filter(anchor => !containsSensitiveData?.(anchor.path) && !containsSensitiveData?.(anchor.real));
      const result = await execute({ action: 'knowledge_apply', ...input, anchors: safe }, signal);
      guard.assertAnchors();
      return result;
    }
    return { root, rootGuard, bind, verify, include, apply, bound: directory => anchors.has(key(directory)) };
  }

  async function readManifest(signal) {
    let file;
    try { file = await workspace.readOfficeFile(workspaceRoot, '.knowledge/manifest.json', signal, true); }
    catch (error) {
      if (error?.code === 'ENOENT') return { status: 'missing', ignorePatterns: [], externalReadOnlySources: 0 };
      if (PROPAGATE.has(error?.code)) throw error;
      return { status: 'invalid', code: String(error?.code || 'KNOWLEDGE_MANIFEST_INVALID').slice(0, 64), ignorePatterns: [], externalReadOnlySources: 0 };
    }
    try {
      const manifest = workspace.parseKnowledgeManifest(file.buffer);
      // Phase 1 is workspace-only; reserved external read-only sources are reported, never scanned.
      return { status: 'loaded', ignorePatterns: manifest.ignorePatterns.map(globPattern), externalReadOnlySources: manifest.externalReadOnlySources.length };
    } catch (_error) {
      return { status: 'invalid', code: 'KNOWLEDGE_MANIFEST_INVALID', ignorePatterns: [], externalReadOnlySources: 0 };
    }
  }

  /** Bounded, link-free walk. Returns every candidate with its stat facts; nothing is read here. */
  async function scan(walkState, patterns, signal) {
    const { root, bind } = walkState;
    const ignored = { directories: 0, lockFiles: 0, temporary: 0, links: 0, patterns: 0, unreadableDirectories: 0, depth: 0 };
    const facts = [];
    let visited = 0;
    const unknown = new Set();
    const stack = [{ relative: '', depth: 0, guard: bind(root) }];
    const skip = (relative, name) => patterns.some(item => item.regex.test(item.full ? relative : name));
    while (stack.length) {
      if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
      const { relative, depth, guard } = stack.pop();
      const directory = path.join(root, relative);
      let entries;
      guard.checkInside(directory);
      try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
      catch (error) {
        if (!relative) throw error;
        ignored.unreadableDirectories++;
        unknown.add(relative);
        continue;
      } finally { guard.assertAnchors(); }
      entries.sort((left, right) => (left.name < right.name ? 1 : left.name > right.name ? -1 : 0));
      const files = [];
      for (const entry of entries) {
        if (++visited > bounds.maxEntries) {
          unknown.add(relative);
          for (const queued of stack) unknown.add(queued.relative);
          stack.length = 0;
          break;
        }
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        const lower = entry.name.toLowerCase();
        if (entry.isSymbolicLink()) { ignored.links++; continue; }
        if (entry.isDirectory()) {
          if (IGNORED_DIRECTORIES.has(lower)) { ignored.directories++; continue; }
          if (/^\.knowledge(?:\/|$)/i.test(child) && !/^\.knowledge(?:\/(?:memories|wiki)(?:\/|$)|$)/i.test(child)) { ignored.directories++; continue; }
          if (/^\.knowledge\/memories\//i.test(child)) { ignored.directories++; continue; }
          if (skip(child, entry.name)) { ignored.patterns++; continue; }
          if (depth + 1 > bounds.maxDepth) { ignored.depth++; unknown.add(child); continue; }
          stack.push({ relative: child, depth: depth + 1, guard: bind(path.join(root, child), guard) });
          continue;
        }
        if (!entry.isFile()) continue;
        if (entry.name.startsWith('~$')) { ignored.lockFiles++; continue; }
        if (lower.endsWith('.tmp')) { ignored.temporary++; continue; }
        if (/^\.knowledge\/[^/]+$/i.test(child)) continue;
        if (skip(child, entry.name)) { ignored.patterns++; continue; }
        const ext = path.extname(lower);
        const category = categoryOf(child);
        if (category !== 'memory' && /^\.knowledge\/memories\//i.test(child)) continue;
        const format = category === 'memory' ? 'memory' : FORMATS.get(ext);
        const uncovered = category === 'memory' ? undefined : UNCOVERED_FORMATS.get(ext);
        if (!format && !uncovered) continue;
        files.push({ child, category, format, uncovered });
      }
      for (const { child, category, format, uncovered } of files) {
        if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
        const target = path.join(root, child);
        let stat;
        guard.check(target);
        try { stat = await fs.promises.lstat(target, { bigint: true }); }
        catch (_error) { unknown.add(child); continue; }
        finally { guard.assertAnchors(); }
        if (!stat.isFile()) continue;
        walkState.include(directory);
        const fact = { path: child, directory, category, format: format || 'unsupported', bytes: Number(stat.size),
          mtime: stat.mtimeNs.toString(), ctime: stat.ctimeNs.toString(), guard };
        if (containsSensitiveData?.(child)) {
          fact.path = redactedPath(child);
          fact.skipReason = 'SENSITIVE_DATA_BLOCKED';
        } else if (uncovered) fact.skipReason = uncovered;
        else if (stat.size > BigInt(bounds.fileBytes)) fact.skipReason = 'FILE_TOO_LARGE';
        else if (path.join(root, child).length > bounds.pathChars) fact.skipReason = 'PATH_TOO_LONG';
        facts.push(fact);
      }
    }
    facts.sort((left, right) => Number(right.category === 'memory') - Number(left.category === 'memory') ||
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    let readable = 0;
    for (const fact of facts) {
      if (fact.skipReason) continue;
      if (++readable > bounds.maxFiles) fact.skipReason = 'FILE_COUNT_LIMIT';
    }
    function confirmed(target) {
      if (!unknown.size) return true;
      if (unknown.has('') || target.startsWith('[redacted]:')) return false;
      let probe = target;
      while (probe !== '.' && probe !== '/') {
        if (unknown.has(probe)) return false;
        probe = path.posix.dirname(probe);
      }
      return true;
    }
    return { root, facts, ignored, complete: unknown.size === 0, confirmed };
  }

  function skipOf(error) {
    const code = String(error?.code || '');
    if (PROPAGATE.has(code) || error?.residueRisk) throw error;
    return REASONS[code] || 'PARSE_FAILED';
  }

  async function indexOne(fact, signal) {
    const skipped = (reason, sha256) => ({ skipped: { path: fact.path, category: fact.category, bytes: fact.bytes, mtime: fact.mtime, ctime: fact.ctime, reason,
      ...(sha256 ? { sha256 } : {}) } });
    if (fact.format === 'pdf' && !pdfAvailable) return skipped('RUNTIME_UNAVAILABLE');
    if (fact.format === 'xls' && !xlsAvailable) return skipped('RUNTIME_UNAVAILABLE');
    let snapshot;
    fact.guard.assertAnchors();
    try {
      snapshot = await workspace.readOfficeFile(workspaceRoot, fact.path, signal, true);
    } catch (error) { return skipped(skipOf(error)); }
    finally { fact.guard.assertAnchors(); }
    if (snapshot.path !== fact.path || snapshot.bytes !== fact.bytes || snapshot.mtime !== fact.mtime) return skipped('FILE_CHANGED_DURING_SYNC');
    if (containsSensitiveData?.(snapshot.path)) return skipped('SENSITIVE_DATA_BLOCKED', snapshot.sha256);
    if (['docx', 'xlsx'].includes(fact.format) && snapshot.buffer.subarray(0, 8).equals(OLE_MAGIC)) return skipped('ENCRYPTED_OR_PROTECTED', snapshot.sha256);
    const base = { path: fact.path, category: fact.category, sha256: snapshot.sha256, bytes: snapshot.bytes, mtime: snapshot.mtime, ctime: fact.ctime };
    let document;
    try {
      if (fact.category === 'memory') {
        const memory = workspace.parseKnowledgeMemory(snapshot.buffer);
        document = { ...base, format: 'memory', memory };
      } else {
        let parsed;
        if (fact.format === 'xls') parsed = await parseXls(snapshot, signal);
        else {
          const prepared = await prepareDocument(snapshot, signal);
          fact.guard.assertAnchors();
          parsed = await execute({ action: 'knowledge_parse', snapshots: [prepared] }, signal);
        }
        if (parsed.fileSha256 !== snapshot.sha256) return skipped('FILE_CHANGED_DURING_SYNC', snapshot.sha256);
        document = { ...base, format: parsed.format, fragments: parsed.fragments, ...(parsed.headingPaths ? { headingPaths: parsed.headingPaths } : {}) };
      }
    } catch (error) { return skipped(skipOf(error), snapshot.sha256); }
    finally { fact.guard.assertAnchors(); }
    const serialized = JSON.stringify(document);
    // ADR-0373: known secrets are removed before any transaction; a file carrying one is listed, not indexed.
    if (containsSensitiveData?.(serialized)) return skipped('SENSITIVE_DATA_BLOCKED', snapshot.sha256);
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > bounds.batchBytes) return skipped('CONTENT_LIMIT', snapshot.sha256);
    return { document, bytes };
  }

  async function isRegularFile(walk, relative) {
    const { root, rootGuard } = walk;
    const target = path.resolve(root, relative);
    const inside = path.relative(root, target);
    if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) return false;
    let guard = rootGuard;
    let directory = root;
    for (const segment of inside.split(path.sep).slice(0, -1)) {
      directory = path.join(directory, segment);
      if (!walk.bound(directory)) {
        // A historical path can now stop at a missing, redirected or non-directory
        // component. Inspect from the root down, without following a link to its child.
        guard.check(directory);
        try {
          const stat = fs.lstatSync(directory);
          if (stat.isSymbolicLink() || !stat.isDirectory() || !workspace.samePath(fs.realpathSync.native(directory), directory)) return false;
        } catch (error) {
          if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false;
          if (['EACCES', 'EPERM'].includes(error.code)) return true;
          throw error;
        } finally { guard.assertAnchors(); }
      }
      guard = walk.bind(directory, guard);
      walk.include(directory);
    }
    guard.check(target);
    try {
      const stat = await fs.promises.lstat(target);
      return stat.isFile() && !stat.isSymbolicLink();
    } catch (error) {
      // Access errors do not prove that an explicitly indexed source was deleted.
      return !['ENOENT', 'ENOTDIR'].includes(error.code);
    } finally { guard.check(target); }
  }

  async function inspectSources(signal) {
    const walk = beginWalk();
    const settings = documentIndex();
    const knowledgeDir = path.join(walk.root, '.knowledge');
    if (fs.lstatSync(knowledgeDir, { throwIfNoEntry: false })?.isDirectory()) {
      walk.bind(knowledgeDir);
      walk.include(knowledgeDir);
    }
    const manifest = await readManifest(signal);
    walk.verify();
    const scanned = await scan(walk, manifest.ignorePatterns, signal);
    walk.verify();
    const facts = scanned.facts.map(({ path: target, category, bytes, mtime, ctime, skipReason }) => ({ path: target, category, bytes, mtime, ctime,
      ...(skipReason ? { skipReason } : {}) }));
    const check = await execute({ action: 'knowledge_check', settings, facts }, signal);
    walk.verify();
    check.remove = check.remove.filter(scanned.confirmed);
    return { walk, settings, manifest, scanned, check };
  }

  async function syncUnlocked({ signal, maxFiles, budgetMs, reason }) {
    const started = Date.now();
    const { walk, settings, manifest, scanned, check } = await inspectSources(signal);
    const removeSelected = [];
    for (const target of check.selected) {
      if (scanned.confirmed(target) && !(await isRegularFile(walk, target))) removeSelected.push(target);
    }
    const byPath = new Map(scanned.facts.map(fact => [fact.path, fact]));
    const totals = { indexed: 0, skipped: 0, removed: 0, removedSelected: 0, chunks: 0 };
    let batch = { documents: [], skipped: [], bytes: 0 };
    const directories = new Set();
    let removals = { remove: check.remove, removeSelected };
    const flush = async (stamp) => {
      if (!batch.documents.length && !batch.skipped.length && !removals.remove.length && !removals.removeSelected.length && !stamp) return;
      if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
      const applied = await walk.apply({ settings, documents: batch.documents, skipped: batch.skipped,
        ...removals, ...(stamp ? { stamp } : {}) }, signal, directories);
      directories.clear();
      for (const key of Object.keys(totals)) totals[key] += applied[key] || 0;
      batch = { documents: [], skipped: [], bytes: 0 };
      removals = { remove: [], removeSelected: [] };
    };
    let processed = 0, indexed = 0, skipped = 0;
    for (const target of check.refresh) {
      if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
      if (processed >= maxFiles || Date.now() - started > budgetMs) break;
      processed++;
      const fact = byPath.get(target);
      directories.add(fact.directory);
      if (fact.skipReason) {
        batch.skipped.push({ path: fact.path, category: fact.category, bytes: fact.bytes, mtime: fact.mtime, ctime: fact.ctime, reason: fact.skipReason });
        skipped++;
        continue;
      }
      const outcome = await indexOne(fact, signal);
      if (outcome.skipped) { batch.skipped.push(outcome.skipped); skipped++; }
      else {
        batch.documents.push(outcome.document);
        batch.bytes += outcome.bytes;
        indexed++;
      }
      if (batch.documents.length >= bounds.batchDocuments || batch.bytes >= bounds.batchBytes) await flush();
    }
    const pending = Math.max(0, check.changed - processed);
    const status = pending === 0 && scanned.complete ? 'completed' : 'partial';
    const stats = {
      status, reason, scannedFiles: scanned.facts.length, unchangedFiles: scanned.facts.length - processed - pending, processedFiles: processed, pendingFiles: pending,
      indexedFiles: indexed, skippedFiles: skipped, removedFiles: check.remove.length,
      removedSelectedFiles: removeSelected.length, ignored: scanned.ignored, scanComplete: scanned.complete,
      durationMs: Date.now() - started,
    };
    await flush({ at: new Date().toISOString(), stats });
    stats.chunks = totals.chunks;
    stats.durationMs = Date.now() - started;
    const deferred = new Set(check.refresh.slice(processed));
    const freshMemories = scanned.facts.filter(fact => fact.category === 'memory' && !fact.skipReason && !deferred.has(fact.path))
      .map(fact => fact.path);
    return { stats, manifest, walk, freshMemories };
  }

  /** Publish only the exact successful writes, independent of the general scan budget. */
  async function refreshPublished(signal, published) {
    const walk = beginWalk();
    const documents = [];
    const skipped = [];
    for (const write of published) {
      const category = categoryOf(write.path);
      if (category === 'document' || containsSensitiveData?.(write.path)) fail('A9_KNOWLEDGE_REQUEST_INVALID');
      const target = path.join(walk.root, write.path);
      const guard = walk.bind(path.dirname(target), walk.bind(path.join(walk.root, '.knowledge')));
      guard.check(target);
      const stat = fs.lstatSync(target, { bigint: true });
      if (!stat.isFile()) fail('A9_OFFICE_CHANGED');
      const fact = { path: write.path, category, format: category === 'memory' ? 'memory' : 'text',
        bytes: Number(stat.size), mtime: stat.mtimeNs.toString(), ctime: stat.ctimeNs.toString(), guard };
      const outcome = await indexOne(fact, signal);
      if (outcome.skipped) skipped.push(outcome.skipped);
      else {
        if (outcome.document.sha256 !== write.sha256) fail('A9_OFFICE_CHANGED');
        documents.push(outcome.document);
      }
    }
    await walk.apply({ settings: documentIndex(), documents, skipped }, signal,
      published.map(write => path.dirname(path.join(walk.root, write.path))));
    return { status: skipped.length ? 'partial' : 'completed', processedFiles: published.length, pendingFiles: skipped.length };
  }

  // A9-81 phase 2: saved memories for the inspector. Reads `.knowledge/memories/` through the same
  // directory anchors and strict file reads as sync; never touches the index and never writes.
  function memoryDirectory() {
    const walk = beginWalk();
    const knowledgeDir = path.join(walk.root, '.knowledge');
    const memoryDir = path.join(knowledgeDir, 'memories');
    for (const directory of [knowledgeDir, memoryDir]) {
      walk.rootGuard.checkInside(directory);
      const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
      if (!stat) return { walk, missing: true };
      if (stat.isSymbolicLink() || !stat.isDirectory()) fail('KNOWLEDGE_PATH_REDIRECTED');
    }
    const guard = walk.bind(memoryDir, walk.bind(knowledgeDir));
    return { walk, guard, memoryDir };
  }

  /** One memory file: metadata, or a structured reason it is not shown. Sensitive files expose no text. */
  async function readMemoryFile(relative, signal) {
    let snapshot;
    try { snapshot = await workspace.readOfficeFile(workspaceRoot, relative, signal, true); }
    catch (error) {
      if (PROPAGATE.has(error?.code)) throw error;
      if (error?.code === 'ENOENT') return { missing: true };
      return { problem: REASONS[error?.code] || 'MEMORY_UNREADABLE' };
    }
    if (containsSensitiveData?.(snapshot.path) || containsSensitiveData?.(snapshot.buffer.toString('utf8'))) {
      return { problem: 'SENSITIVE_DATA_BLOCKED', sensitive: true };
    }
    let document;
    try { document = workspace.parseKnowledgeMemory(snapshot.buffer); }
    catch (_error) { return { problem: 'MEMORY_FORMAT_INVALID', snapshot }; }
    if (workspace.knowledgeMemoryPath(document.id) !== snapshot.path) return { problem: 'MEMORY_ID_MISMATCH', snapshot };
    return { snapshot, document };
  }

  function memoryMeta(document, snapshot) {
    const meta = { id: document.id, title: document.title, status: document.status, sourceType: document.sourceType,
      createdAt: document.createdAt, updatedAt: document.updatedAt, tags: document.tags, path: snapshot.path,
      sha256: snapshot.sha256, bytes: snapshot.bytes };
    for (const key of ['sourceSessionId', 'externalId', 'supersedes', 'supersededBy', 'supersededAt', 'supersededReason']) {
      if (document[key] !== undefined) meta[key] = document[key];
    }
    return meta;
  }

  async function listMemories(args, signal) {
    const status = args.status ?? 'all';
    const start = args.start ?? 0;
    const limit = args.limit ?? 20;
    if (!['all', 'active', 'superseded'].includes(status) || !Number.isSafeInteger(start) || start < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail('A9_KNOWLEDGE_REQUEST_INVALID');
    const empty = { schemaVersion: 1, status, total: 0, start, nextStart: null, truncated: false,
      counts: { active: 0, superseded: 0, unavailable: 0 }, items: [], unavailable: [] };
    const location = memoryDirectory();
    if (location.missing) return empty;
    const { guard, memoryDir } = location;
    let entries;
    guard.checkInside(memoryDir);
    try { entries = await fs.promises.readdir(memoryDir, { withFileTypes: true }); }
    finally { guard.assertAnchors(); }
    const names = entries.filter(entry => entry.isFile() && /^\d{8}-[a-f0-9]{8}\.md$/.test(entry.name)).map(entry => entry.name).sort();
    const truncated = names.length > bounds.memoryFiles;
    const memories = [];
    const unavailable = [];
    for (const name of names.slice(-bounds.memoryFiles)) {
      if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
      const relative = `.knowledge/memories/${name}`;
      const outcome = await readMemoryFile(relative, signal);
      guard.assertAnchors();
      if (outcome.missing) continue;
      if (outcome.problem) {
        unavailable.push({ path: outcome.sensitive ? redactedPath(relative) : relative, reason: outcome.problem });
        continue;
      }
      memories.push({ ...memoryMeta(outcome.document, outcome.snapshot),
        excerpt: Array.from(outcome.document.body.replace(/\s+/g, ' ').trim()).slice(0, 160).join('') });
    }
    memories.sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1
      : left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const selected = status === 'all' ? memories : memories.filter(item => item.status === status);
    const items = selected.slice(start, start + limit);
    return { schemaVersion: 1, status, total: selected.length, start, nextStart: start + items.length < selected.length ? start + items.length : null,
      truncated, counts: { active: memories.filter(item => item.status === 'active').length,
        superseded: memories.filter(item => item.status === 'superseded').length, unavailable: unavailable.length },
      items, unavailable: unavailable.slice(0, 50) };
  }

  /** Full Markdown of one memory plus its replacement chain, oldest first. */
  async function readMemory(args, signal) {
    if (typeof args.id !== 'string' || !/^mem-\d{8}-[a-f0-9]{8}$/.test(args.id)) fail('A9_KNOWLEDGE_REQUEST_INVALID');
    const location = memoryDirectory();
    if (location.missing) fail('KNOWLEDGE_MEMORY_NOT_FOUND');
    const load = async (id) => {
      const outcome = await readMemoryFile(workspace.knowledgeMemoryPath(id), signal);
      location.guard.assertAnchors();
      return outcome;
    };
    const current = await load(args.id);
    if (current.missing) fail('KNOWLEDGE_MEMORY_NOT_FOUND');
    if (current.sensitive) fail('A9_KNOWLEDGE_SENSITIVE_DATA');
    if (current.problem) fail(current.problem === 'MEMORY_FORMAT_INVALID' ? 'KNOWLEDGE_MEMORY_FORMAT_INVALID' : 'KNOWLEDGE_MEMORY_UNREADABLE');
    const link = (id, outcome) => (outcome.document ? { id, title: outcome.document.title, status: outcome.document.status,
      createdAt: outcome.document.createdAt, updatedAt: outcome.document.updatedAt, path: outcome.snapshot.path,
      ...(outcome.document.supersededReason !== undefined ? { supersededReason: outcome.document.supersededReason } : {}) }
      : { id, unavailable: outcome.missing ? 'MEMORY_NOT_FOUND' : outcome.problem });
    const seen = new Set([args.id]);
    const older = [];
    const newer = [];
    for (const [direction, list] of [['supersedes', older], ['supersededBy', newer]]) {
      let next = current.document[direction];
      while (next && list.length < bounds.memoryChain && !seen.has(next)) {
        seen.add(next);
        const outcome = /^mem-\d{8}-[a-f0-9]{8}$/.test(next) ? await load(next) : { problem: 'MEMORY_ID_INVALID' };
        list.push(link(next, outcome));
        next = outcome.document?.[direction];
      }
    }
    const markdown = current.snapshot.buffer.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    return { schemaVersion: 1, memory: { ...memoryMeta(current.document, current.snapshot), body: current.document.body,
      bodyLine: current.document.bodyLine, markdown },
    chain: [...older.reverse(), { ...link(args.id, current), current: true }, ...newer] };
  }

  function publicManifest(manifest) {
    return { status: manifest.status, ...(manifest.code ? { code: manifest.code } : {}),
      extraIgnorePatterns: manifest.ignorePatterns.length, externalReadOnlySources: manifest.externalReadOnlySources,
      ...(manifest.externalReadOnlySources ? { externalNote: '首期仅同步当前工作区；外部只读资料源为预留字段，未扫描。' } : {}) };
  }

  return {
    limits: bounds,
    async sync(args = {}, signal) {
      return withIndex(signal, async () => {
        const { stats, manifest, walk } = await syncUnlocked({ signal, maxFiles: bounds.syncFiles, budgetMs: bounds.syncMs, reason: 'manual' });
        const status = await execute({ action: 'knowledge_status', settings: documentIndex(), uncoveredLimit: args.uncoveredLimit,
          uncoveredStart: args.uncoveredStart }, signal);
        walk.verify();
        return { schemaVersion: 1, ...stats, ...(stats.status === 'partial' ? { code: 'A9_KNOWLEDGE_SYNC_PARTIAL',
          note: '本次同步未处理完全部文件；再次调用 knowledge_sync 继续。' } : {}),
        manifest: publicManifest(manifest), uncovered: status.uncovered, memories: status.memories, totalChunks: status.chunks };
      });
    },
    async search(args, signal) {
      return withIndex(signal, async () => {
        const { stats, walk, freshMemories } = await syncUnlocked({ signal, maxFiles: bounds.searchFiles, budgetMs: bounds.searchMs, reason: 'search' });
        const result = await execute({ action: 'knowledge_search', settings: documentIndex(), query: args.query, freshMemories,
          sources: args.sources ?? 'all', includeSuperseded: args.includeSuperseded === true, start: args.start, limit: args.limit }, signal);
        walk.verify();
        return { ...result, sources: args.sources ?? 'all', includeSuperseded: args.includeSuperseded === true,
          freshness: { status: stats.status, refreshedFiles: stats.processedFiles, removedFiles: stats.removedFiles, pendingFiles: stats.pendingFiles,
            ...(stats.status === 'partial' ? { note: '仍有变更文件未进入索引；需要完整结果时先调用 knowledge_sync。' } : {}) } };
      });
    },
    async status(args = {}, signal) {
      return withIndex(signal, async () => {
        const { walk, settings, manifest, scanned, check } = await inspectSources(signal);
        const status = await execute({ action: 'knowledge_status', settings, uncoveredLimit: args.uncoveredLimit, uncoveredStart: args.uncoveredStart }, signal);
        walk.verify();
        return { ...status, manifest: publicManifest(manifest),
          freshness: { changedFiles: check.changed, removedFiles: check.remove.length, scanComplete: scanned.complete, ignored: scanned.ignored },
          limits: { maxFiles: bounds.maxFiles, fileBytes: bounds.fileBytes } };
      });
    },
    async refresh(signal, published) {
      return withIndex(signal, () => refreshPublished(signal, published));
    },
    /** A9-81 phase 2: workspace memory files only; independent of the index lock. */
    memories: (args = {}, signal) => listMemories(args, signal),
    memory: (args = {}, signal) => readMemory(args, signal),
    /** Summary bound into memory-write previews so `.knowledge/manifest.json` records the last sync facts. */
    async summary(signal) {
      return withIndex(signal, async () => {
        const status = await execute({ action: 'knowledge_status', settings: documentIndex(), uncoveredLimit: 1 }, signal);
        if (!status.lastSyncAt) return undefined;
        const indexedFiles = status.indexedFiles.document + status.indexedFiles.wiki + status.indexedFiles.memory;
        return { at: status.lastSyncAt, indexedFiles, uncoveredFiles: status.uncovered.total, byReason: status.uncovered.byReason };
      });
    },
  };
}

module.exports = { createKnowledgeService, categoryOf, LIMITS: Object.freeze({ ...LIMITS }) };
