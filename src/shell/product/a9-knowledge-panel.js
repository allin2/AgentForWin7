'use strict';
// A9-81 phase 2 (ADR-0400, ADR-0416): main-process service behind the inspector "知识库" tab and the
// message "存入知识库" entry. The Renderer never reads `.knowledge/` or the SQLite index itself.
//
// Reads (status, sync, search, memory list and detail) never create a reserved default workdir and
// write nothing but the app-data index, so Read Only keeps them. Writes are two explicit steps:
// preview builds the plan from the exact bytes to publish and returns every byte of every target;
// confirm re-prepares that plan, requires the same binding digest, then runs the phase 1 execute
// chain (path guard, link refusal, approval consume, CheckpointManager) and refreshes only the
// published files in the index. Both steps run inside the runtime's workspace-mutation gate, which
// refuses Read Only, busy conversations and an unavailable write slot.
const crypto = require('crypto');
const { unwrapKnowledge } = require('./a9-knowledge-chunks');

const LIMITS = Object.freeze({ contentBytes: 16384, pendingPlans: 8, textChars: 4000 });
const MANIFEST = '.knowledge/manifest.json';

function fail(code, message) { throw Object.assign(new Error(message || code), { code }); }

function projectStatus(raw) {
  if (!raw || raw.status === 'uninitialized') return { initialized: false, note: raw && raw.note ? raw.note : '' };
  const uncovered = raw.uncovered || {};
  const items = unwrapKnowledge(uncovered.data).map(item => {
    const path = String(item.path);
    const facts = { category: item.category, reason: item.reason };
    if (item.reason === 'SENSITIVE_DATA_BLOCKED' || path.startsWith('[redacted]:')) {
      return { ...facts, path: '[redacted]:', redacted: true };
    }
    return { ...facts, path, ...(item.pathTruncated ? { pathTruncated: true } : {}) };
  });
  const indexed = raw.indexedFiles || {};
  return {
    initialized: true,
    indexedFiles: { document: indexed.document || 0, wiki: indexed.wiki || 0, memory: indexed.memory || 0,
      total: (indexed.document || 0) + (indexed.wiki || 0) + (indexed.memory || 0) },
    chunks: raw.chunks || 0,
    memories: raw.memories || { active: 0, superseded: 0 },
    lastSyncAt: raw.lastSyncAt || null,
    lastSync: raw.lastSync || null,
    uncovered: { total: uncovered.total || 0, byReason: uncovered.byReason || {},
      redacted: (uncovered.byReason && uncovered.byReason.SENSITIVE_DATA_BLOCKED) || 0,
      nextStart: uncovered.nextStart === undefined ? null : uncovered.nextStart, items },
    freshness: raw.freshness || null,
    manifest: raw.manifest || null,
    limits: raw.limits || null,
  };
}

function projectSync(raw) {
  if (!raw || raw.status === 'uninitialized') return { status: 'uninitialized', note: raw && raw.note ? raw.note : '' };
  const keys = ['status', 'code', 'note', 'reason', 'scannedFiles', 'unchangedFiles', 'processedFiles', 'pendingFiles', 'indexedFiles',
    'skippedFiles', 'removedFiles', 'removedSelectedFiles', 'scanComplete', 'durationMs', 'chunks', 'totalChunks', 'memories'];
  const result = {};
  for (const key of keys) if (raw[key] !== undefined) result[key] = raw[key];
  result.uncoveredTotal = raw.uncovered ? raw.uncovered.total || 0 : 0;
  return result;
}

function projectSearch(raw) {
  if (!raw || raw.status === 'uninitialized') return { initialized: false, total: 0, nextStart: null, items: [] };
  const items = unwrapKnowledge(raw.data).map((entry) => {
    const chars = Array.from(String(entry.text || ''));
    return {
      label: entry.label, category: entry.category, path: entry.path, location: entry.location,
      text: chars.length > LIMITS.textChars ? chars.slice(0, LIMITS.textChars).join('') + '…' : chars.join(''),
      ...(chars.length > LIMITS.textChars || entry.textTruncated ? { textTruncated: true } : {}),
      fileSha256: entry.fileSha256, indexedAt: entry.indexedAt, score: entry.score,
      ...(entry.memory ? { memory: entry.memory } : {}),
    };
  });
  return { initialized: true, total: raw.total || 0, nextStart: raw.nextStart === undefined ? null : raw.nextStart,
    truncated: raw.truncated === true, sources: raw.sources, includeSuperseded: raw.includeSuperseded === true,
    ...(raw.comparison ? { comparison: raw.comparison } : {}), ...(raw.freshness ? { freshness: raw.freshness } : {}), items };
}

/**
 * deps (all supplied by the runtime):
 *   available()                 office runtime present (knowledge index usable)
 *   office()                    lazily created office service (knowledge index + memory reads)
 *   activeSessionId()           conversation the request scope resolved to
 *   workdirReady(sessionId)     true when the workspace root exists; never creates a reserved workdir
 *   track(operation)            runtime state-operation tracking (shutdown waits for it)
 *   mutate(reason, operation)   runtime workspace-mutation gate (full access, idle conversation, write slot)
 *   service(sessionId)          guarded A9WorkspaceService
 *   authority()                 office approval authority (one bound grant per execution)
 *   identity(sessionId, turnId) office batch identity
 *   assertScope(sessionId)      conversation still active and runtime available
 *   containsSensitiveData(text) host secret detector
 *   redact(value)               projection redaction of known secrets
 *   record(sessionId, type, data)            SQLite audit event
 *   persistTurn(sessionId, turnId, status, message)  task/turn/checkpoint rows so the change is listed and undoable
 *   blockPersistence(sessionId, turnId, failedEvent) pause dispatch and report required persistence failure
 *   notify(reason)              snapshot-changed push
 */
function createKnowledgePanel(deps) {
  const pending = new Map();
  let activeSync = null;

  function requireAvailable() {
    if (!deps.available()) fail('A9_KNOWLEDGE_UNAVAILABLE', '当前运行环境没有可用的知识库组件。');
  }
  function sensitive(...values) {
    if (values.some(value => typeof value === 'string' && deps.containsSensitiveData(value))) {
      fail('A9_KNOWLEDGE_SENSITIVE_DATA', '内容疑似包含密码、令牌或密钥，已拒绝。');
    }
  }
  function read(projector, run, precheck) {
    return deps.track(async () => {
      requireAvailable();
      if (precheck) precheck();
      const sessionId = deps.activeSessionId();
      if (!deps.workdirReady(sessionId)) return projector(undefined);
      return projector(deps.redact(await run()));
    });
  }

  function knowledgeInput(input, sessionId) {
    if (input.operation === 'supersede') return { action: 'supersede', id: input.id, reason: input.reason };
    return { action: 'save', title: input.title, content: input.content, ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.supersedes !== undefined ? { supersedes: input.supersedes } : {}), sourceSessionId: sessionId };
  }

  function remember(planId, entry) {
    pending.set(planId, entry);
    while (pending.size > LIMITS.pendingPlans) pending.delete(pending.keys().next().value);
  }

  function recordAdmission(sessionId, type, data) {
    try { deps.record(sessionId, type, data); }
    catch (_error) {
      const error = deps.blockPersistence(sessionId, data.turnId, type);
      throw Object.assign(new Error(error.message), error);
    }
  }

  return {
    status: args => read(raw => ({ ok: true, status: projectStatus(raw) }), () => deps.office().knowledgeStatus(args)),
    search: args => read(raw => ({ ok: true, search: projectSearch(raw) }), () => deps.office().knowledgeSearch({ query: args.query,
      sources: args.sources ?? 'all', includeSuperseded: args.includeSuperseded === true,
      ...(args.start !== undefined ? { start: args.start } : {}), ...(args.limit !== undefined ? { limit: args.limit } : {}) }),
    () => sensitive(args.query)),
    memories: args => read(raw => ({ ok: true, memories: raw || { schemaVersion: 1, total: 0, start: 0, nextStart: null, items: [],
      unavailable: [], counts: { active: 0, superseded: 0, unavailable: 0 }, initialized: false } }), () => deps.office().knowledgeMemories(args)),
    memory: args => read((raw) => {
      if (!raw) fail('KNOWLEDGE_MEMORY_NOT_FOUND', '这条记忆不存在或工作目录尚未创建。');
      return { ok: true, ...raw };
    }, () => deps.office().knowledgeMemory(args)),

    /** Manual sync of the app-data index. One at a time; cancellable; never writes the workspace. */
    sync() {
      return deps.track(async () => {
        requireAvailable();
        if (activeSync) fail('A9_KNOWLEDGE_SYNC_BUSY', '知识库正在同步，请等待完成或先取消。');
        const sessionId = deps.activeSessionId();
        if (!deps.workdirReady(sessionId)) return { ok: true, sync: projectSync(undefined) };
        const controller = new AbortController();
        const current = { controller, startedAt: Date.now() };
        activeSync = current;
        try {
          return { ok: true, sync: projectSync(deps.redact(await deps.office().knowledgeSync({ uncoveredLimit: 1 }, controller.signal))) };
        } catch (error) {
          if (controller.signal.aborted || error?.code === 'A9_OFFICE_CANCELLED') {
            return { ok: false, cancelled: true, error: { code: 'A9_OFFICE_CANCELLED', message: '已取消同步；已完成的批次保留在索引缓存中，可再次同步继续。' } };
          }
          throw error;
        } finally { if (activeSync === current) activeSync = null; }
      });
    },
    cancelSync() {
      if (!activeSync) return { ok: true, cancelled: false };
      activeSync.controller.abort();
      return { ok: true, cancelled: true };
    },
    /** Runtime shutdown: stop an in-flight manual sync and forget every unconfirmed preview. */
    abort() {
      if (activeSync) activeSync.controller.abort();
      pending.clear();
    },

    preview(input) {
      return deps.track(() => deps.mutate('正在生成知识库写入预览', async () => {
        requireAvailable();
        const sessionId = deps.activeSessionId();
        const service = deps.service(sessionId);
        if (typeof service.planKnowledgeMemory !== 'function') fail('A9_KNOWLEDGE_UNAVAILABLE', '当前运行环境不能写入知识库。');
        if (input.operation === 'save' && Buffer.byteLength(input.content, 'utf8') > LIMITS.contentBytes) {
          fail('A9_KNOWLEDGE_CONTENT_TOO_LARGE', `正文超过 ${LIMITS.contentBytes} 字节上限，已拒绝；请删减后重新预览。`);
        }
        sensitive(input.title, input.content, input.reason, ...(input.tags || []));
        const turnId = `ui-knowledge-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
        const who = deps.identity(sessionId, turnId);
        let syncSummary;
        // The manifest records the last sync facts known at preview time; a busy index leaves them unchanged.
        try { syncSummary = await deps.office().knowledgeSummary(); } catch (_error) { syncSummary = undefined; }
        const plan = await service.planKnowledgeMemory(who, knowledgeInput(input, sessionId), { syncSummary });
        const binding = await service.prepareKnowledgeMemory(plan.planId, who);
        deps.assertScope(sessionId);
        const writes = binding.writes.map((write, index) => ({ path: write.path, kind: write.kind, bytes: write.bytes, sha256: write.sha256,
          ...(write.expectedSha256 ? { expectedSha256: write.expectedSha256 } : {}),
          content: index === 0 ? binding.preview : write.preview }));
        // Every byte that can be published is in this preview; anything else fails closed.
        if (!writes.length || writes.some(write => typeof write.content !== 'string'
          || Buffer.byteLength(write.content, 'utf8') !== write.bytes
          || crypto.createHash('sha256').update(write.content, 'utf8').digest('hex') !== write.sha256)) {
          fail('A9_KNOWLEDGE_PREVIEW_INCOMPLETE', '无法完整展示拟写入内容，已拒绝。');
        }
        const preview = { planId: binding.planId, bindingSha256: binding.bindingSha256, purpose: binding.purpose,
          memory: binding.memory, sourceConversationId: sessionId, writes };
        sensitive(JSON.stringify(preview));
        recordAdmission(sessionId, 'knowledge.memory_previewed', { turnId, planId: binding.planId, purpose: binding.purpose,
          bindingSha256: binding.bindingSha256, memory: binding.memory, writes: writes.map(({ content: _content, ...rest }) => rest) });
        remember(binding.planId, { sessionId, turnId, bindingSha256: binding.bindingSha256, purpose: binding.purpose, memory: binding.memory });
        return { ok: true, preview };
      }));
    },

    discard(input) {
      const entry = pending.get(input.planId);
      return { ok: true, discarded: Boolean(entry && entry.sessionId === deps.activeSessionId() && pending.delete(input.planId)) };
    },

    confirm(input) {
      return deps.track(() => deps.mutate('正在写入知识库', async () => {
        requireAvailable();
        const sessionId = deps.activeSessionId();
        const entry = pending.get(input.planId);
        if (!entry || entry.sessionId !== sessionId || entry.bindingSha256 !== input.bindingSha256) {
          fail('A9_KNOWLEDGE_PREVIEW_STALE', '预览已失效或与确认内容不一致；请重新生成预览。');
        }
        pending.delete(input.planId);
        const service = deps.service(sessionId);
        const who = deps.identity(sessionId, entry.turnId);
        const fresh = await service.prepareKnowledgeMemory(input.planId, who);
        deps.assertScope(sessionId);
        if (fresh.bindingSha256 !== input.bindingSha256) fail('A9_KNOWLEDGE_PREVIEW_STALE', '预览后目标已变化；请重新生成预览。');
        const approvalId = `ui-knowledge-apr-${crypto.randomBytes(8).toString('hex')}`;
        recordAdmission(sessionId, 'knowledge.memory_confirmed', { turnId: entry.turnId, planId: input.planId, approvalId,
          bindingSha256: input.bindingSha256, purpose: entry.purpose, memory: entry.memory });
        const result = await deps.authority().run({ approvalId, bindingSha256: input.bindingSha256 }, () => service.executeKnowledgeMemory({
          planId: input.planId, identity: who, approvalId }));
        // Execute reports every outcome after it starts writing; nothing below may hide that result.
        const succeeded = result.writes.filter(write => write.status === 'succeeded');
        let turnRecorded = false;
        let persistenceError;
        if (succeeded.length && (result.checkpointStatus !== 'recorded' || result.recovery !== 'recorded')) {
          persistenceError = deps.blockPersistence(sessionId, entry.turnId, 'knowledge.checkpoint');
        } else if (succeeded.length) {
          const title = result.memory && result.memory.title ? result.memory.title : '';
          try {
            deps.persistTurn(sessionId, entry.turnId, result.status === 'completed' ? 'completed' : 'failed',
              `${entry.purpose === 'knowledge_memory_supersede' ? '废弃知识库记忆' : '存入知识库'}：${title}`);
            turnRecorded = true;
          } catch (_error) {
            persistenceError = deps.blockPersistence(sessionId, entry.turnId, 'knowledge.checkpoint_registered');
          }
        }
        let index;
        const published = succeeded.filter(write => write.path !== MANIFEST).map(write => ({ path: write.path, sha256: write.sha256 }));
        if (published.length) {
          try {
            const refreshed = await deps.office().knowledgeRefresh(undefined, published);
            index = { status: refreshed.status, refreshedFiles: refreshed.processedFiles, pendingFiles: refreshed.pendingFiles };
          } catch (error) {
            index = { status: 'pending', code: String(error?.code || 'A9_KNOWLEDGE_INDEX_PENDING').slice(0, 64) };
          }
        }
        let auditRecorded = true;
        try {
          deps.record(sessionId, 'knowledge.memory_written', { turnId: entry.turnId, planId: input.planId, approvalId,
            status: result.status, code: result.code, memory: result.memory, writes: result.writes,
            checkpointStatus: result.checkpointStatus, recovery: result.recovery, turnRecorded, ...(index ? { index } : {}) });
        } catch (_error) {
          auditRecorded = false;
          persistenceError = deps.blockPersistence(sessionId, entry.turnId, 'knowledge.memory_written');
        }
        if (succeeded.length) deps.notify('knowledge_written');
        return { ok: !persistenceError && result.status === 'completed', turnId: entry.turnId,
          result: { status: result.status, code: result.code, memory: result.memory, writes: result.writes,
            checkpointStatus: result.checkpointStatus, recovery: result.recovery, turnRecorded, auditRecorded },
          ...(persistenceError ? { error: persistenceError } : {}),
          ...(index ? { index } : {}) };
      }));
    },
  };
}

module.exports = { createKnowledgePanel, projectStatus, projectSearch, KNOWLEDGE_PANEL_LIMITS: LIMITS };
