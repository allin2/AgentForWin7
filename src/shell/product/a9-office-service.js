'use strict';
const path = require('path');
const { createHash } = require('crypto');
const fs = require('fs');
const { Worker } = require('worker_threads');
function fail(code, message = code) { throw Object.assign(new Error(message), { code }); }
function officeAvailable() {
  return ['docx', 'exceljs', '@xmldom/xmldom', 'jszip'].every(name => {
    try { return fs.statSync(path.join(__dirname, '../office-lite/node_modules', name, 'package.json')).isFile(); }
    catch (_) { return false; }
  });
}
/** Only the Lite write and reconciliation hosts supply these verified inputs. */
async function publishOfficeCopy(service, target, bytes, turnId, { kind, expected, units, complete, limitation }) {
  function project(proof) {
    const sha256Matched = proof?.identityVerified === true && typeof expected === 'string' && proof.actualSha256 === expected;
    return {
      kind, matched: complete && sha256Matched && proof.matched === true, sha256Matched,
      ...(units !== undefined ? { units } : {}),
      limitation: limitation + (proof?.mismatchReason ? '发布核验异常：' + proof.mismatchReason : ''),
    };
  }
  try {
    const written = await service.writeDocumentCopy(target, bytes, { turnId });
    return { ...written, artifactCheck: project(written.artifactCheck) };
  } catch (error) {
    if (error?.published && error.artifactCheck) error.artifactCheck = project(error.artifactCheck);
    throw error;
  }
}
function createOfficeService({ workspaceRoot, workspace, workspaceService, containsSensitiveData, documentIndex,
  executePython, executePdf, timeoutMs = 15000, workerPath, knowledgeLimits }) {
  const { documentFormat, pageData, wrapData } = require('./a9-document-parser'); // eslint-disable-line global-require
  let active = null;
  let nativeJob = null;
  let nativeCleanupUnknown = false;
  let indexActive = false;
  let closed = false;
  async function execute(input, signal) {
    if (closed) fail('A9_OFFICE_CLOSED');
    if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
    if (active || nativeJob) fail('A9_OFFICE_BUSY');
    const worker = new Worker(workerPath || path.join(__dirname, 'office-lite-worker.js'), {
      workerData: input, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 }, env: {},
    });
    active = worker;
    try {
      return await new Promise((resolve, reject) => {
        let message; let failure; let timedOut = false;
        const abort = () => { failure = Object.assign(new Error('A9_OFFICE_CANCELLED'), { code: 'A9_OFFICE_CANCELLED' }); void worker.terminate(); };
        const timer = setTimeout(() => { timedOut = true; void worker.terminate(); }, timeoutMs);
        signal?.addEventListener('abort', abort, { once: true });
        worker.on('message', value => { message = value; });
        worker.on('error', () => { failure = Object.assign(new Error('A9_OFFICE_WORKER_FAILED'), { code: 'A9_OFFICE_WORKER_FAILED' }); });
        worker.on('exit', code => {
          clearTimeout(timer); signal?.removeEventListener('abort', abort);
          if (signal?.aborted) failure = Object.assign(new Error('A9_OFFICE_CANCELLED'), { code: 'A9_OFFICE_CANCELLED' });
          if (closed) failure = Object.assign(new Error('A9_OFFICE_CLOSED'), { code: 'A9_OFFICE_CLOSED' });
          if (timedOut) failure = Object.assign(new Error('A9_OFFICE_TIMEOUT'), { code: 'A9_OFFICE_TIMEOUT' });
          if (failure) return reject(failure);
          if (code !== 0 || !message) return reject(Object.assign(new Error('A9_OFFICE_WORKER_FAILED'), { code: 'A9_OFFICE_WORKER_FAILED' }));
          if (!message.ok) return reject(Object.assign(new Error(message.error.code), { code: message.error.code }));
          resolve(message.result);
        });
      });
    } finally { if (active === worker) active = null; }
  }
  function format(target) {
    if (typeof target !== 'string') fail('A9_OFFICE_PATH_INVALID', 'A9_OFFICE_PATH_INVALID：path 必须是字符串。');
    const ext = path.extname(target).toLowerCase().slice(1);
    if (!['docx', 'xlsx'].includes(ext)) fail('A9_OFFICE_FORMAT_UNSUPPORTED', 'A9_OFFICE_FORMAT_UNSUPPORTED：仅支持 .docx 或 .xlsx 文件路径。');
    return ext;
  }
  async function read(action, args, signal) {
    const kind = format(args.path);
    const file = await workspace.readOfficeFile(workspaceRoot, args.path, signal);
    if (containsSensitiveData?.(file.path)) fail('A9_OFFICE_SENSITIVE_PATH');
    const result = await execute({ action, format: kind, buffer: file.buffer, start: args.start, limit: args.limit }, signal);
    return { ...result, path: file.path, sha256: file.sha256, bytes: file.bytes };
  }
  function assertReferencePath(target) {
    if (typeof target !== 'string') fail('A9_OFFICE_PATH_INVALID', 'A9_OFFICE_PATH_INVALID：path 必须是工作区内的相对路径字符串。');
    if (path.isAbsolute(target) || path.win32.isAbsolute(target) || /[:\x00-\x1f]/.test(target)) {
      fail('A9_OFFICE_PATH_INVALID', 'A9_OFFICE_PATH_INVALID：只允许工作区内的相对路径，禁止绝对路径、盘符冒号或控制字符。');
    }
    const normalized = target.replace(/^(?:\.[\\/])+/, '');
    const segments = normalized.split(/[\\/]/);
    if (!normalized || segments.some(segment => !segment || ['.', '..', '.git', '.agent_recovery'].includes(segment.toLowerCase()))) {
      fail('A9_OFFICE_PATH_INVALID', 'A9_OFFICE_PATH_INVALID：路径不得为空、包含空段、..、非前导 .、.git 或 .agent_recovery。');
    }
    return normalized;
  }
  async function readDocumentSnapshot(target, expectedSha256, signal) {
    const safeTarget = assertReferencePath(target);
    const kind = documentFormat(safeTarget);
    if (kind === 'xls' && !executePython) fail('A9_DOCUMENT_XLS_UNAVAILABLE');
    if (kind === 'pdf' && !executePdf) fail('A9_DOCUMENT_PDF_UNAVAILABLE');
    const file = await workspace.readOfficeFile(workspaceRoot, safeTarget, signal, true);
    if (documentFormat(file.path) !== kind) fail('A9_DOCUMENT_FORMAT_MISMATCH');
    if (containsSensitiveData?.(file.path)) fail('A9_OFFICE_SENSITIVE_PATH');
    if (expectedSha256 !== undefined && file.sha256 !== expectedSha256) fail('A9_OFFICE_CHANGED');
    return file;
  }
  /** One index user at a time: document_search and every knowledge operation share this lock. */
  async function withIndex(signal, operation) {
    if (!documentIndex) fail('A9_DOCUMENT_INDEX_UNAVAILABLE');
    if (closed) fail('A9_OFFICE_CLOSED');
    if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
    if (indexActive || nativeJob) fail('A9_OFFICE_BUSY');
    indexActive = true;
    try { return await operation(); } finally { indexActive = false; }
  }
  let knowledge = null;
  function getKnowledge() {
    if (!knowledge) {
      knowledge = require('./a9-knowledge-service').createKnowledgeService({ // eslint-disable-line global-require
        workspaceRoot, workspace, documentIndex, execute, withIndex, containsSensitiveData,
        prepareDocument: (snapshot, signal) => prepareDocument(snapshot, signal, true),
        parseXls: (snapshot, signal) => parseXls(snapshot, signal, true),
        pdfAvailable: Boolean(executePdf), xlsAvailable: Boolean(executePython),
        ...(knowledgeLimits ? { limits: knowledgeLimits } : {}),
      });
    }
    return knowledge;
  }
  async function searchDocuments(args, signal) {
    if (!documentIndex) fail('A9_DOCUMENT_INDEX_UNAVAILABLE');
    if (indexActive || nativeJob) fail('A9_OFFICE_BUSY');
    indexActive = true;
    try {
      const settings = documentIndex();
      const facts = [];
      let bytes = 0;
      const seen = new Set();
      for (const target of args.paths) {
        const snapshot = await readDocumentSnapshot(target, undefined, signal);
        bytes += snapshot.bytes;
        if (bytes > 24 * 1024 * 1024) fail('A9_DOCUMENT_INDEX_INPUT_LIMIT');
        const key = process.platform === 'win32' ? snapshot.path.toLowerCase() : snapshot.path;
        if (seen.has(key)) fail('A9_DOCUMENT_INDEX_DUPLICATE_PATH');
        seen.add(key);
        facts.push({ path: snapshot.path, sha256: snapshot.sha256, mtime: snapshot.mtime, bytes: snapshot.bytes });
      }
      const check = await execute({ action: 'index_check', settings, facts }, signal);
      const documents = [];
      let payloadBytes = 0;
      for (const target of check.refresh) {
        const fact = facts.find(item => item.path === target);
        const snapshot = await readDocumentSnapshot(target, fact.sha256, signal);
        if (snapshot.mtime !== fact.mtime || snapshot.bytes !== fact.bytes) fail('A9_DOCUMENT_INDEX_STALE');
        const parsed = documentFormat(snapshot.path) === 'xls' ? await parseXls(snapshot, signal, true)
          : await execute({ action: 'parse_index', snapshots: [await prepareDocument(snapshot, signal, true)] }, signal);
        const serialized = JSON.stringify(parsed);
        if (containsSensitiveData?.(serialized)) fail('A9_DOCUMENT_INDEX_SENSITIVE_DATA');
        payloadBytes += Buffer.byteLength(serialized, 'utf8');
        if (payloadBytes > 2 * 1024 * 1024) fail('A9_DOCUMENT_INDEX_INPUT_LIMIT');
        documents.push(parsed);
      }
      return await execute({ action: 'index_search', settings, facts, documents, query: args.query,
        start: args.start, limit: args.limit }, signal);
    } finally {
      indexActive = false;
    }
  }
  async function readWorkbooks(sources, signal, retainCheck) {
    let bytes = 0;
    const files = [];
    for (const { path: target, role, sheets, keyColumn, amountColumn, filters } of sources) {
      const safeTarget = assertReferencePath(target);
      const format = path.extname(safeTarget).toLowerCase().slice(1);
      if (!['xls', 'xlsx'].includes(format) || containsSensitiveData?.(safeTarget)) fail('A9_EXCEL_SOURCE_INVALID');
      const snapshot = await workspace.readOfficeFile(workspaceRoot, safeTarget, signal, true, retainCheck);
      bytes += snapshot.bytes;
      if (bytes > 24 * 1024 * 1024 || snapshot.bytes > 4 * 1024 * 1024) fail('A9_EXCEL_INPUT_LIMIT');
      files.push({ snapshot, spec: { format, role, label: snapshot.path, sheets, keyColumn, amountColumn, filters } });
    }
    return files;
  }
  async function runExclusive(signal, operation, ownsIndex = false) {
    if (closed) fail('A9_OFFICE_RUNTIME_UNAVAILABLE');
    if (nativeCleanupUnknown) fail('A9_OFFICE_RUNTIME_CLEANUP_UNKNOWN');
    if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
    if (nativeJob || active || (indexActive && !ownsIndex)) fail('A9_OFFICE_BUSY');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const completion = Promise.resolve().then(() => operation(controller.signal));
    nativeJob = { controller, completion };
    try { return await completion; }
    catch (error) {
      if (error?.residueRisk) nativeCleanupUnknown = true;
      throw error;
    } finally { nativeJob = null; signal?.removeEventListener('abort', abort); }
  }
  function prepareDocument(snapshot, signal, ownsIndex = false) {
    if (documentFormat(snapshot.path) !== 'pdf') return snapshot;
    return runExclusive(signal, jobSignal => require('./a9-office-pdf').extractPdfSnapshot(snapshot, executePdf, jobSignal), ownsIndex);
  }
  function parseXls(snapshot, signal, ownsIndex = false) {
    return runExclusive(signal, jobSignal => require('./a9-office-python').runExcelJob({ action: 'extract_xls',
      files: [{ snapshot, spec: {} }], signal: jobSignal, execute: executePython }), ownsIndex);
  }
  async function reconcileExcel(args, signal, publish) {
    if (!executePython) fail('A9_OFFICE_RUNTIME_UNAVAILABLE');
    return runExclusive(signal, async jobSignal => {
      const files = await readWorkbooks(args.sources, jobSignal);
      const { runExcelJob } = require('./a9-office-python');
      const result = await runExcelJob({ action: publish ? 'render' : 'preview', files, scale: args.scale,
        planSha256: args.planSha256, signal: jobSignal, execute: executePython });
      if (!publish) {
        return { schemaVersion: 1, planSha256: result.planSha256, rows: result.rows, counts: result.counts,
          sources: result.sources.map(({ label, sha256 }) => ({ path: label, sha256 })), data: wrapData(result.sample) };
      }
      const checks = [];
      const fresh = await readWorkbooks(args.sources, jobSignal, check => checks.push(check));
      if (fresh.some(({ snapshot }, index) => snapshot.sha256 !== files[index].snapshot.sha256)) fail('A9_EXCEL_PREVIEW_CHANGED');
      if (jobSignal.aborted) fail('A9_OFFICE_CANCELLED');
      // Revalidate all snapshots synchronously after the approval await.
      return publish({ ...result, checkSources() {
        if (checks.length !== files.length) fail('A9_EXCEL_PREVIEW_CHANGED');
        try { checks.forEach(check => check()); }
        catch { fail('A9_EXCEL_PREVIEW_CHANGED'); }
      } });
    });
  }
  return {
    inspect: (args, signal) => read('inspect', args, signal),
    read: (args, signal) => read('read', args, signal),
    searchDocuments,
    knowledgeStatus: (args, signal) => getKnowledge().status(args, signal),
    knowledgeSync: (args, signal) => getKnowledge().sync(args, signal),
    knowledgeSearch: (args, signal) => getKnowledge().search(args, signal),
    knowledgeSummary: signal => getKnowledge().summary(signal),
    knowledgeRefresh: (signal, published) => getKnowledge().refresh(signal, published),
    // A9-81 phase 2: saved memories for the inspector tab (workspace files only, no index lock).
    knowledgeMemories: (args, signal) => getKnowledge().memories(args, signal),
    knowledgeMemory: (args, signal) => getKnowledge().memory(args, signal),
    reconcileExcel,
    async runPython(script, signal, execute) {
      if (!executePython) fail('A9_OFFICE_RUNTIME_UNAVAILABLE');
      const { withPythonScript } = require('./a9-office-python');
      return runExclusive(signal, jobSignal => withPythonScript(script, jobSignal, filename => execute(filename, jobSignal)));
    },
    async extractDocument(args, signal) {
      const snapshot = await readDocumentSnapshot(args.path, args.fileSha256, signal);
      if (documentFormat(snapshot.path) === 'xls') {
        const { fragments, ...source } = await parseXls(snapshot, signal);
        return { ...source, ...pageData(fragments, args.start, args.limit) };
      }
      return execute({ action: 'extract', snapshots: [await prepareDocument(snapshot, signal)], start: args.start, limit: args.limit }, signal);
    },
    async diffDocuments(args, signal) {
      const left = await readDocumentSnapshot(args.left, args.leftSha256, signal);
      const right = await readDocumentSnapshot(args.right, args.rightSha256, signal);
      if (![left, right].every(snapshot => ['docx', 'text', 'pdf'].includes(documentFormat(snapshot.path)))) {
        fail('A9_DOCUMENT_DIFF_FORMAT_UNSUPPORTED');
      }
      const snapshots = [await prepareDocument(left, signal), await prepareDocument(right, signal)];
      return execute({ action: 'diff', snapshots, start: args.start, limit: args.limit }, signal);
    },
    async writeCopy(args, turnId, signal) {
      if (closed) fail('A9_OFFICE_CLOSED');
      if (signal?.aborted) fail('A9_OFFICE_CANCELLED');
      if (typeof args.content !== 'string' || Buffer.byteLength(args.content, 'utf8') > 256 * 1024) {
        fail('A9_OFFICE_CONTENT_LIMIT', 'A9_OFFICE_CONTENT_LIMIT：content 必须是最多 256 KiB 的 JSON 字符串。');
      }
      const kind = format(args.path);
      const contentExample = kind === 'docx'
        ? '{"schemaVersion":1,"format":"docx","blocks":[{"type":"paragraph","text":"示例"}]}'
        : '{"schemaVersion":1,"format":"xlsx","sheets":[{"name":"Sheet1","rows":[["列1",1]]}]}';
      workspace.officePath(workspaceRoot, args.path, true);
      if (containsSensitiveData?.(args.path)) fail('A9_OFFICE_SENSITIVE_PATH');
      let content;
      try { content = JSON.parse(args.content); }
      catch (_) { fail('A9_OFFICE_CONTENT_INVALID', `A9_OFFICE_CONTENT_INVALID：content 不是合法 JSON 字符串。最小合法 content 示例：${contentExample}`); }
      const destination = workspaceService.officeOutputIdentity(args.path);
      let source;
      if (args.sourcePath !== undefined) {
        if (!/^[a-f0-9]{64}$/.test(String(args.sourceSha256 || ''))) {
          fail('A9_OFFICE_SOURCE_INVALID', 'A9_OFFICE_SOURCE_INVALID：sourceSha256 必须是与 sourcePath 配套的 64 位小写十六进制 SHA-256（来自 document_read/document_inspect）。');
        }
        if (format(args.sourcePath) !== kind) {
          fail('A9_OFFICE_SOURCE_INVALID', `A9_OFFICE_SOURCE_INVALID：sourcePath 扩展名必须与目标 path 一致（.${kind}）。`);
        }
        source = await workspace.readOfficeFile(workspaceRoot, args.sourcePath, signal);
        if (containsSensitiveData?.(source.path)) fail('A9_OFFICE_SENSITIVE_PATH');
        if (source.sha256 !== args.sourceSha256) fail('A9_OFFICE_CHANGED');
        const inspected = await execute({ action: 'inspect', format: kind, buffer: source.buffer }, signal);
        if (inspected.canModify !== true) fail('A9_OFFICE_MODIFY_UNSUPPORTED');
      } else if (args.sourceSha256 !== undefined) {
        fail('A9_OFFICE_SOURCE_INVALID', 'A9_OFFICE_SOURCE_INVALID：提供 sourceSha256 时必须同时提供 sourcePath。');
      }
      if (!workerPath) require('./office-lite-engine').validateContent(content, kind); // eslint-disable-line global-require
      let generated;
      try { generated = await execute({ action: 'write', format: kind, content }, signal); }
      catch (error) {
        if (error?.code === 'A9_OFFICE_READBACK_MISMATCH') {
          error.published = false;
          error.artifactCheck = { kind: 'document_write_copy', matched: false,
            limitation: '生成内容与声明单元不一致，已拒绝发布，未核对版式。' };
        }
        throw error;
      }
      if (closed || signal?.aborted) fail('A9_OFFICE_CANCELLED');
      if (source) {
        const fresh = await workspace.readOfficeFile(workspaceRoot, args.sourcePath, signal);
        if (fresh.sha256 !== source.sha256) fail('A9_OFFICE_CHANGED');
      }
      if (workspaceService.officeOutputIdentity(args.path) !== destination) fail('A9_OFFICE_CHANGED');
      // The write worker returns only after semantic read-back. Bind that
      // complete response to the bytes actually observed after publication.
      const bytes = Buffer.from(generated.buffer);
      const expected = createHash('sha256').update(bytes).digest('hex');
      const complete = generated.schemaVersion === 1 && generated.format === kind && generated.fidelity === 'content_only' &&
        Number.isSafeInteger(generated.unitCount) && generated.unitCount >= 0 && !generated.partial && !generated.truncated;
      const written = await publishOfficeCopy(workspaceService, args.path, bytes, turnId, {
        kind: 'document_write_copy', expected, units: generated.unitCount, complete,
        limitation: '仅核对声明的内容单元与发布字节，不证明原稿版式、分页、复杂对象或公式重算。' +
          (complete ? '' : '内容单元核验不完整。'),
      });
      return { ...written, schemaVersion: 1, format: kind, unitCount: generated.unitCount,
        fidelity: 'content_only', warnings: generated.warnings || [], ...(source ? { sourcePath: source.path, sourceSha256: source.sha256 } : {}) };
    },
    async close() {
      closed = true;
      if (nativeJob) { nativeJob.controller.abort(); await Promise.allSettled([nativeJob.completion]); }
      if (active) await active.terminate();
    },
  };
}
module.exports = { createOfficeService, officeAvailable, publishOfficeCopy };
