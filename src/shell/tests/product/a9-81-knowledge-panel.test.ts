/// <reference path="./better-sqlite3.d.ts" />
/**
 * A9-81 阶段 2（ADR-0400、ADR-0416）：检查器「知识库」页与消息「存入知识库」。
 * 主进程部分用真实的 Registry、Runtime、State、Workspace 与 v9 IPC 处理器；只有临时目录与 DOM 是夹具。
 * 覆盖：v9 作用域与 exactObject 白名单；只读分析下状态/同步/检索/记忆可用、不建目录、写入被主进程拒绝；
 * 写入两步（完整预览 → 按摘要确认）、超限与敏感内容 fail-closed、检查点撤销、定向刷新索引与审计。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import * as crypto from 'crypto';
import Database from 'better-sqlite3';
import { withCardRenderers } from './a9-renderer-bundle';

const { normalizeConversationTitle } = require('../../../state/dist');
const { createA9AgentRuntime, openA9RuntimePersistence } = require('../../product/a9-agent-runtime');
const { createA9WorkspaceRegistry } = require('../../product/a9-workspace-registry');
const { createA9ProductRequestHandler, A9_ACTIONS } = require('../../product/a9-product-ipc');
const { createKnowledgePanel } = require('../../product/a9-knowledge-panel');

const PREFIX = 'a9-81-panel-';
const residuals = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith(PREFIX)).sort();
let initialResiduals: string[];
beforeAll(() => { initialResiduals = residuals(); });
afterAll(() => { expect(residuals()).toEqual(initialResiduals); });

const sha = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const KNOWLEDGE_ACTIONS = Object.keys(A9_ACTIONS).filter(key => key.startsWith('KNOWLEDGE_')).map(key => A9_ACTIONS[key]);
const SECRET = 'Authorization: Bearer A981PANELSECRETTOKEN0123456789';

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function fixture(options: { defaultWorkdir?: boolean } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), PREFIX)));
  const databases: any[] = [];
  let registry: any;
  let persistence: any;
  const close = async () => {
    try { await registry?.shutdown(); }
    finally {
      try { for (const db of databases) if (db.open) db.close(); }
      finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  };
  try {
    const workspace = path.join(root, '知识 工作区');
    const documents = path.join(root, '我的 文档');
    const dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspace);
    fs.mkdirSync(documents);
    // Own Git identity: temp ancestors may hold a synthetic .git that would make fixtures overlap.
    fs.mkdirSync(path.join(workspace, '.git'));
    fs.writeFileSync(path.join(workspace, '采购规则.md'), '# 采购规则\n到货后七个工作日内完成验收。\n', 'utf8');
    const runtimeOptions = { dataRoot, openDatabase: (file: string, flags: any) => { const db = new Database(file, flags); databases.push(db); return db; } };
    registry = createA9WorkspaceRegistry({ getDocumentsPath: () => documents, now: () => new Date(2026, 11, 12, 9), normalizeConversationTitle,
      openPersistence: () => {
        const result = openA9RuntimePersistence(runtimeOptions);
        persistence = result.manager;
        return result;
      },
      createRuntime: (workspaceRoot: string, host: any) => createA9AgentRuntime({ ...runtimeOptions, ...host, workspaceRoot,
        ownerId: `a9-81-panel-${process.pid}` }) });
    const handler = createA9ProductRequestHandler({ workspaceRegistry: registry, isValidRendererSender: () => true,
      getA9Runtime: () => registry.getActive()?.runtime });
    const scope = () => {
      const entry = registry.getActive();
      return { workspaceId: entry.workspaceId, conversationId: entry.runtime.getSnapshot().activeConversationId };
    };
    const call = (action: string, payload: any = {}, target: any = scope(), schemaVersion = 9) =>
      handler({}, { schemaVersion, action, payload, ...(target ? { scope: target } : {}) });
    let workdir: any = null;
    if (options.defaultWorkdir) {
      // Without a model the first Turn is refused, but the conversation and its reserved workdir are already set up.
      const started = await call('a9.workdir.start', { prompt: '整理采购知识', mode: 'read_only' }, null);
      expect(started.workdir).toEqual(expect.objectContaining({ path: expect.any(String) }));
      workdir = started.workdir;
    } else registry.activate(workspace);
    const runtime = () => registry.getActive().runtime;
    const knowledgeDir = () => path.join(options.defaultWorkdir ? workdir.path : workspace, '.knowledge');
    return { root, workspace, documents, dataRoot, registry, handler, call, scope, runtime, workdir, knowledgeDir, close, persistence: () => persistence };
  } catch (error) {
    await close();
    throw error;
  }
}

async function withFixture(run: (f: Fixture) => Promise<void>, options: { defaultWorkdir?: boolean } = {}) {
  const f = await fixture(options);
  try { await run(f); } finally { await f.close(); }
}

function listTree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push(rel);
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
    }
  };
  walk(root, '');
  return out.sort();
}

async function saveMemory(f: Fixture, payload: any) {
  const preview = await f.call('a9.knowledge.preview', { operation: 'save', ...payload });
  expect(preview).toMatchObject({ ok: true });
  const confirmed = await f.call('a9.knowledge.confirm', { planId: preview.preview.planId, bindingSha256: preview.preview.bindingSha256, confirmed: true });
  expect(confirmed).toMatchObject({ ok: true, result: { status: 'completed' } });
  return { preview: preview.preview, confirmed };
}

describe('A9-81 phase 2 knowledge IPC: v9 scope and exact payloads', () => {
  it('requires a v9 scope for every knowledge action and maps invalid and stale scopes', async () => {
    await withFixture(async (f) => {
      expect(KNOWLEDGE_ACTIONS).toHaveLength(9);
      const valid: Record<string, any> = {
        'a9.knowledge.status': {}, 'a9.knowledge.sync': {}, 'a9.knowledge.syncCancel': {}, 'a9.knowledge.search': { query: '验收' },
        'a9.knowledge.memories': {}, 'a9.knowledge.memory': { id: 'mem-20261212-0123abcd' },
        'a9.knowledge.preview': { operation: 'save', title: '标题', content: '正文' },
        'a9.knowledge.confirm': { planId: 'a'.repeat(32), bindingSha256: 'b'.repeat(64), confirmed: true },
        'a9.knowledge.discard': { planId: 'a'.repeat(32) },
      };
      for (const action of KNOWLEDGE_ACTIONS) {
        expect((await f.call(action, valid[action], null)).error.code).toBe('A9_SCOPE_REQUIRED');
        expect((await f.call(action, valid[action], f.scope(), 7)).error.code).toBe('A9_SCOPE_REQUIRED');
        expect((await f.call(action, valid[action], { workspaceId: 'x', conversationId: 'c' })).error.code).toBe('A9_SCOPE_INVALID');
        expect((await f.call(action, valid[action], { ...f.scope(), workspaceId: [f.scope().workspaceId] })).error.code).toBe('A9_SCOPE_INVALID');
        expect((await f.call(action, valid[action], { ...f.scope(), extra: true })).error.code).toBe('A9_SCOPE_INVALID');
        expect((await f.call(action, valid[action], { ...f.scope(), conversationId: 'conversation-gone' })).error.code).toBe('A9_SCOPE_STALE');
      }
      expect(fs.existsSync(f.knowledgeDir())).toBe(false);
    });
  });

  it('rejects every payload outside the exact whitelists before the runtime runs', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('full_access');
      const invalid: Array<[string, any]> = [
        ['a9.knowledge.status', { extra: 1 }], ['a9.knowledge.status', { uncoveredLimit: 0 }], ['a9.knowledge.status', { uncoveredStart: -1 }],
        ['a9.knowledge.sync', { uncoveredLimit: 5 }], ['a9.knowledge.syncCancel', { force: true }],
        ['a9.knowledge.search', {}], ['a9.knowledge.search', { query: '   ' }], ['a9.knowledge.search', { query: 'a', sources: 'web' }],
        ['a9.knowledge.search', { query: 'a', includeSuperseded: 'yes' }], ['a9.knowledge.search', { query: 'a', limit: 51 }],
        ['a9.knowledge.search', { query: 'a', start: 200 }], ['a9.knowledge.search', { query: 'q'.repeat(257) }],
        ['a9.knowledge.memories', { status: 'deleted' }], ['a9.knowledge.memories', { limit: 51 }],
        ['a9.knowledge.memory', {}], ['a9.knowledge.memory', { id: '../.knowledge/manifest' }], ['a9.knowledge.memory', { id: 'mem-1', path: 'x' }],
        ['a9.knowledge.preview', { operation: 'wiki', path: '.knowledge/wiki/a.md', content: 'x' }],
        ['a9.knowledge.preview', { operation: 'save', title: '标题', content: '正文', path: '.knowledge/memories/x.md' }],
        ['a9.knowledge.preview', { operation: 'save', title: '两行\n标题', content: '正文' }],
        ['a9.knowledge.preview', { operation: 'save', title: 't'.repeat(121), content: '正文' }],
        ['a9.knowledge.preview', { operation: 'save', title: '标题', content: '  ' }],
        ['a9.knowledge.preview', { operation: 'save', title: '标题', content: '正文', tags: Array.from({ length: 17 }, (_, i) => `t${i}`) }],
        ['a9.knowledge.preview', { operation: 'save', title: '标题', content: '正文', supersedes: 'mem-x' }],
        ['a9.knowledge.preview', { operation: 'supersede', id: 'mem-20261212-0123abcd' }],
        ['a9.knowledge.preview', { operation: 'supersede', id: 'mem-20261212-0123abcd', reason: 'r', title: 'x' }],
        ['a9.knowledge.confirm', { planId: 'a'.repeat(32), bindingSha256: 'b'.repeat(64) }],
        ['a9.knowledge.confirm', { planId: 'a'.repeat(32), bindingSha256: 'b'.repeat(64), confirmed: false }],
        ['a9.knowledge.confirm', { planId: 'a'.repeat(32), bindingSha256: 'B'.repeat(64), confirmed: true }],
        ['a9.knowledge.discard', { planId: 'zz' }], ['a9.knowledge.discard', { planId: 'a'.repeat(32), confirmed: true }],
      ];
      for (const [action, payload] of invalid) {
        expect([action, (await f.call(action, payload)).error?.code]).toEqual([action, 'A9_PAYLOAD_INVALID']);
      }
      const huge = await f.call('a9.knowledge.preview', { operation: 'save', title: '超大', content: 'x'.repeat(65_537) });
      expect(huge.error.code).toBe('A9_KNOWLEDGE_CONTENT_TOO_LARGE');
      expect(fs.existsSync(f.knowledgeDir())).toBe(false);
      const events = f.runtime().queryEvents({ conversationId: f.scope().conversationId }).events;
      expect(events.some((event: any) => String(event.eventType).startsWith('knowledge.'))).toBe(false);
    });
  });
});

describe('A9-81 phase 2 knowledge runtime', () => {
  it('Read Only keeps status, sync, search and memory reads, creates nothing and refuses writes in the main process', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('read_only');
      const before = listTree(f.workspace);
      const status = await f.call('a9.knowledge.status', {});
      expect(status).toMatchObject({ ok: true, status: { initialized: true, lastSyncAt: null, uncovered: { total: 0, items: [] } } });
      const sync = await f.call('a9.knowledge.sync', {});
      expect(sync).toMatchObject({ ok: true, sync: { status: 'completed', processedFiles: 1, uncoveredTotal: 0 } });
      const after = await f.call('a9.knowledge.status', { uncoveredLimit: 5 });
      expect(after.status.indexedFiles).toMatchObject({ document: 1, total: 1 });
      expect(typeof after.status.lastSyncAt).toBe('string');
      const search = await f.call('a9.knowledge.search', { query: '七个工作日', sources: 'document' });
      expect(search).toMatchObject({ ok: true, search: { initialized: true, sources: 'document', includeSuperseded: false } });
      expect(search.search.items[0]).toMatchObject({ label: '[原始文档]', category: 'document', path: '采购规则.md' });
      expect(search.search.items[0].text).toContain('七个工作日');
      expect(search.search.items[0].fileSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(search.search.items[0].location).toEqual(expect.any(Object));
      expect(await f.call('a9.knowledge.memories', {})).toMatchObject({ ok: true, memories: { total: 0, items: [] } });
      expect((await f.call('a9.knowledge.memory', { id: 'mem-20261212-0123abcd' })).error.code).toBe('KNOWLEDGE_MEMORY_NOT_FOUND');
      expect(await f.call('a9.knowledge.syncCancel', {})).toMatchObject({ ok: true, cancelled: false });
      for (const [action, payload] of [
        ['a9.knowledge.preview', { operation: 'save', title: '验收规则', content: '到货后七个工作日内完成验收。' }],
        ['a9.knowledge.preview', { operation: 'supersede', id: 'mem-20261212-0123abcd', reason: '过时' }],
        ['a9.knowledge.confirm', { planId: 'a'.repeat(32), bindingSha256: 'b'.repeat(64), confirmed: true }],
      ] as Array<[string, any]>) {
        expect((await f.call(action, payload)).error.code).toBe('A9_MODE_READ_ONLY');
      }
      expect(listTree(f.workspace)).toEqual(before);
      expect(fs.existsSync(f.knowledgeDir())).toBe(false);
    });
  });

  it('Read Only in an uncreated default workdir reads as uninitialized and never creates the reserved directory', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('read_only');
      expect(fs.existsSync(f.workdir.path)).toBe(false);
      const mkdir = jest.spyOn(require('fs'), 'mkdirSync');
      try {
        expect(await f.call('a9.knowledge.status', {})).toMatchObject({ ok: true, status: { initialized: false } });
        expect(await f.call('a9.knowledge.sync', {})).toMatchObject({ ok: true, sync: { status: 'uninitialized' } });
        expect(await f.call('a9.knowledge.search', { query: '验收' })).toMatchObject({ ok: true, search: { initialized: false, items: [] } });
        expect(await f.call('a9.knowledge.memories', {})).toMatchObject({ ok: true, memories: { initialized: false, items: [] } });
        expect((await f.call('a9.knowledge.preview', { operation: 'save', title: 't', content: 'c' })).error.code).toBe('A9_MODE_READ_ONLY');
        expect(mkdir.mock.calls.some(([target]: any) => String(target).startsWith(f.workdir.path))).toBe(false);
      } finally { mkdir.mockRestore(); }
      expect(fs.existsSync(f.workdir.path)).toBe(false);
    }, { defaultWorkdir: true });
  });

  it('previews every byte, writes exactly those bytes only after a matching confirmation, then audits, refreshes and undoes', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('full_access');
      const conversationId = f.scope().conversationId;
      const content = '到货后七个工作日内完成验收。\n超过期限需书面说明原因。\n';
      const preview = await f.call('a9.knowledge.preview', { operation: 'save', title: '验收规则', content, tags: ['采购', '验收'] });
      expect(preview.ok).toBe(true);
      const { planId, bindingSha256, memory, writes, sourceConversationId } = preview.preview;
      expect(planId).toMatch(/^[a-f0-9]{32}$/);
      expect(bindingSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(sourceConversationId).toBe(conversationId);
      expect(memory).toMatchObject({ title: '验收规则', status: 'active', tags: ['采购', '验收'] });
      expect(memory.path).toMatch(/^\.knowledge\/memories\/\d{8}-[a-f0-9]{8}\.md$/);
      expect(writes.map((write: any) => [write.path, write.kind])).toEqual([[memory.path, 'create'], ['.knowledge/manifest.json', 'create']]);
      for (const write of writes) {
        expect(Buffer.byteLength(write.content, 'utf8')).toBe(write.bytes);
        expect(sha(write.content)).toBe(write.sha256);
      }
      expect(writes[0].content).toContain(content.trim().split('\n')[0]);
      expect(writes[0].content).toContain(`sourceSessionId: "${conversationId}"`);
      // Preview never touches the workspace.
      expect(fs.existsSync(f.knowledgeDir())).toBe(false);

      const wrong = await f.call('a9.knowledge.confirm', { planId, bindingSha256: '0'.repeat(64), confirmed: true });
      expect(wrong.error.code).toBe('A9_KNOWLEDGE_PREVIEW_STALE');
      expect(fs.existsSync(f.knowledgeDir())).toBe(false);

      const confirmed = await f.call('a9.knowledge.confirm', { planId, bindingSha256, confirmed: true });
      expect(confirmed).toMatchObject({ ok: true, result: { status: 'completed', code: 'KNOWLEDGE_MEMORY_OK', checkpointStatus: 'recorded' },
        index: { status: 'completed' } });
      for (const write of writes) {
        expect(fs.readFileSync(path.join(f.workspace, ...write.path.split('/')), 'utf8')).toBe(write.content);
      }
      expect((await f.call('a9.knowledge.confirm', { planId, bindingSha256, confirmed: true })).error.code).toBe('A9_KNOWLEDGE_PREVIEW_STALE');

      const list = await f.call('a9.knowledge.memories', {});
      expect(list.memories).toMatchObject({ total: 1, counts: { active: 1, superseded: 0, unavailable: 0 } });
      expect(list.memories.items[0]).toMatchObject({ id: memory.id, title: '验收规则', status: 'active', path: memory.path });
      const detail = await f.call('a9.knowledge.memory', { id: memory.id });
      expect(detail).toMatchObject({ ok: true, memory: { id: memory.id, markdown: writes[0].content, sourceSessionId: conversationId } });
      expect(detail.chain).toEqual([expect.objectContaining({ id: memory.id, current: true })]);
      // The published memory is already in the index: no manual sync needed.
      const found = await f.call('a9.knowledge.search', { query: '书面说明', sources: 'memory' });
      expect(found.search.items[0]).toMatchObject({ label: '[已确认记忆]', category: 'memory', path: memory.path,
        location: expect.objectContaining({ kind: 'memory', id: memory.id }) });
      expect((await f.call('a9.knowledge.status', {})).status.memories).toMatchObject({ active: 1 });

      const events = f.runtime().queryEvents({ conversationId }).events.filter((event: any) => String(event.eventType).startsWith('knowledge.'));
      expect(events.map((event: any) => event.eventType)).toEqual(['knowledge.memory_previewed', 'knowledge.memory_confirmed', 'knowledge.memory_written']);
      expect(events[2].payload).toMatchObject({ status: 'completed', checkpointStatus: 'recorded', index: { status: 'completed' } });
      expect(JSON.stringify(events)).not.toContain('书面说明');

      const turnId = confirmed.turnId;
      expect(f.runtime().getSnapshot().checkpoints.some((item: any) => item.turnId === turnId)).toBe(true);
      const diff = await f.call('a9.diff.get', { turnId });
      expect(diff.review.files.map((file: any) => file.path).sort()).toEqual(['.knowledge/manifest.json', memory.path].sort());
      const undo = await f.call('a9.checkpoint.undoTurn', { turnId });
      expect(undo).toMatchObject({ ok: true, outcome: { errors: [] } });
      expect(fs.existsSync(path.join(f.workspace, ...memory.path.split('/')))).toBe(false);
      expect(fs.existsSync(path.join(f.workspace, '.knowledge', 'manifest.json'))).toBe(false);
    });
  });

  it('fails closed on over-limit and sensitive drafts, and a discarded preview cannot be confirmed', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('full_access');
      for (const content of ['a'.repeat(16_385), '中'.repeat(5_462)]) {
        const result = await f.call('a9.knowledge.preview', { operation: 'save', title: '超限', content });
        expect(result.error.code).toBe('A9_KNOWLEDGE_CONTENT_TOO_LARGE');
      }
      for (const payload of [{ title: '凭据', content: SECRET }, { title: SECRET.slice(0, 60), content: '正文' }, { title: '标签', content: '正文', tags: [SECRET.slice(0, 32)] }]) {
        const result = await f.call('a9.knowledge.preview', { operation: 'save', ...payload });
        expect(result.error.code).toBe('A9_KNOWLEDGE_SENSITIVE_DATA');
      }
      const exact = await f.call('a9.knowledge.preview', { operation: 'save', title: '刚好', content: 'b'.repeat(16_384) });
      expect(exact.ok).toBe(true);
      expect(await f.call('a9.knowledge.discard', { planId: exact.preview.planId })).toMatchObject({ ok: true, discarded: true });
      const late = await f.call('a9.knowledge.confirm', { planId: exact.preview.planId, bindingSha256: exact.preview.bindingSha256, confirmed: true });
      expect(late.error.code).toBe('A9_KNOWLEDGE_PREVIEW_STALE');
      expect(fs.existsSync(f.knowledgeDir())).toBe(false);
      const events = JSON.stringify(f.runtime().queryEvents({ conversationId: f.scope().conversationId }).events);
      expect(events).not.toContain('A981PANELSECRETTOKEN');
    });
  });

  it('discards a preview only for its originating conversation', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('full_access');
      const original = f.scope();
      const input = { operation: 'save', title: '验收', content: '验收规则' };
      const { preview } = await f.call('a9.knowledge.preview', input);
      const { planId } = preview;
      expect(await f.call('a9.conversation.create')).toMatchObject({ ok: true });
      expect(f.scope()).not.toEqual(original);
      expect(await f.call('a9.knowledge.discard', { planId })).toMatchObject({ ok: true, discarded: false });
      expect(await f.call('a9.conversation.activate', { conversationId: original.conversationId })).toMatchObject({ ok: true });
      expect(await f.call('a9.knowledge.discard', { planId })).toMatchObject({ ok: true, discarded: true });
    });
  });

  it.each(['saveCheckpoint', 'recordToolEvent', 'healthy'])('reports the real write and recovery when persistence is %s', async (fault) => {
    await withFixture(async (f) => {
      f.runtime().setMode('full_access');
      const input = { operation: 'save', title: '验收', content: '验收规则' };
      const { preview } = await f.call('a9.knowledge.preview', input);
      const persistence = f.persistence();
      const original = persistence[fault];
      let injected = 0;
      if (fault !== 'healthy') {
        persistence[fault] = (...args: any[]) => {
          if (fault === 'saveCheckpoint' || args[2] === 'knowledge.memory_written') {
            injected += 1;
            throw new Error('fixture persistence failure');
          }
          return original.apply(persistence, args);
        };
      }
      let result: any;
      try {
        result = await f.call('a9.knowledge.confirm', { planId: preview.planId, bindingSha256: preview.bindingSha256, confirmed: true });
      } finally {
        if (fault !== 'healthy') persistence[fault] = original;
      }
      expect(injected).toBe(fault === 'healthy' ? 0 : 1);
      for (const write of preview.writes) {
        expect(fs.readFileSync(path.join(f.workspace, write.path), 'utf8')).toBe(write.content);
        expect(result.result.writes).toContainEqual(expect.objectContaining({ path: write.path, status: 'succeeded', sha256: write.sha256 }));
      }
      expect(result.result).toMatchObject({ status: 'completed', checkpointStatus: 'recorded', recovery: 'recorded' });
      expect(f.runtime().getSnapshot().checkpoints.some((item: any) => item.turnId === result.turnId)).toBe(fault !== 'saveCheckpoint');
      const again = await f.call('a9.knowledge.preview', input);
      if (fault === 'healthy') {
        expect(result).toMatchObject({ ok: true, result: { turnRecorded: true, auditRecorded: true } });
        expect(again.ok).toBe(true);
      } else {
        expect(result).toMatchObject({
          ok: false, error: { code: 'A9_AUDIT_PERSISTENCE_FAILED' },
          result: { turnRecorded: fault !== 'saveCheckpoint', auditRecorded: fault !== 'recordToolEvent' },
        });
        expect(again).toMatchObject({ ok: false, error: { code: 'A9_AUDIT_PERSISTENCE_FAILED' } });
      }
    });
  });

  it('redacts a path blocked by sensitive body content on the second IPC page', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('read_only');
      for (let i = 0; i < 20; i += 1) fs.writeFileSync(path.join(f.workspace, `a-${i}.doc`), 'unsupported', 'utf8');
      const filename = 'z-private-example.md';
      fs.writeFileSync(path.join(f.workspace, filename), SECRET, 'utf8');
      expect(await f.call('a9.knowledge.sync')).toMatchObject({ ok: true, sync: { status: 'completed' } });
      const first = await f.call('a9.knowledge.status', { uncoveredLimit: 20 });
      expect(first.status.uncovered).toMatchObject({ total: 21, nextStart: 20 });
      const second = await f.call('a9.knowledge.status', { uncoveredStart: first.status.uncovered.nextStart, uncoveredLimit: 20 });
      expect(second.status.uncovered.items).toEqual([
        expect.objectContaining({ reason: 'SENSITIVE_DATA_BLOCKED', redacted: true }),
      ]);
      expect(JSON.stringify(second)).not.toContain(filename);
    });
  });

  it('saves a new version that supersedes, retires with a reason, and refuses a target changed after preview', async () => {
    await withFixture(async (f) => {
      f.runtime().setMode('full_access');
      const first = await saveMemory(f, { title: '验收规则', content: '七个工作日内验收。' });
      const oldId = first.preview.memory.id;
      const next = await f.call('a9.knowledge.preview', { operation: 'save', title: '验收规则（修订）', content: '五个工作日内验收。', supersedes: oldId });
      expect(next.preview.memory).toMatchObject({ supersedes: oldId });
      const modify = next.preview.writes.find((write: any) => write.path === first.preview.memory.path);
      expect(modify).toMatchObject({ kind: 'modify', expectedSha256: sha(first.preview.writes[0].content) });
      expect(modify.content).toContain('status: "superseded"');
      expect((await f.call('a9.knowledge.confirm', { planId: next.preview.planId, bindingSha256: next.preview.bindingSha256, confirmed: true })).ok).toBe(true);
      const newId = next.preview.memory.id;
      expect((await f.call('a9.knowledge.memories', { status: 'active' })).memories.items.map((item: any) => item.id)).toEqual([newId]);
      expect((await f.call('a9.knowledge.memories', { status: 'superseded' })).memories.items.map((item: any) => item.id)).toEqual([oldId]);
      const chain = (await f.call('a9.knowledge.memory', { id: newId })).chain;
      expect(chain.map((link: any) => [link.id, link.current === true])).toEqual([[oldId, false], [newId, true]]);
      const current = (await f.call('a9.knowledge.search', { query: '七个工作日', sources: 'memory' })).search.items;
      expect(current.map((item: any) => item.memory.id)).not.toContain(oldId);
      const withOld = (await f.call('a9.knowledge.search', { query: '七个工作日', sources: 'memory', includeSuperseded: true })).search.items;
      expect(withOld).toContainEqual(expect.objectContaining({ memory: expect.objectContaining({ id: oldId, status: 'superseded' }) }));

      const retire = await f.call('a9.knowledge.preview', { operation: 'supersede', id: newId, reason: '流程已取消' });
      expect(retire.preview.writes[0].content).toContain('流程已取消');
      expect((await f.call('a9.knowledge.confirm', { planId: retire.preview.planId, bindingSha256: retire.preview.bindingSha256, confirmed: true })).ok).toBe(true);
      expect((await f.call('a9.knowledge.memory', { id: newId })).memory).toMatchObject({ status: 'superseded', supersededReason: '流程已取消' });

      const third = await saveMemory(f, { title: '付款规则', content: '验收后付款。' });
      const target = path.join(f.workspace, ...third.preview.memory.path.split('/'));
      const stale = await f.call('a9.knowledge.preview', { operation: 'supersede', id: third.preview.memory.id, reason: '过时' });
      fs.appendFileSync(target, '\n用户在预览后手工补充。\n', 'utf8');
      const edited = fs.readFileSync(target, 'utf8');
      const refused = await f.call('a9.knowledge.confirm', { planId: stale.preview.planId, bindingSha256: stale.preview.bindingSha256, confirmed: true });
      expect(refused.ok).toBe(false);
      expect(refused.error.code).toMatch(/^(A9_KNOWLEDGE_PREVIEW_STALE|KNOWLEDGE_TARGET_CHANGED)$/);
      expect(fs.readFileSync(target, 'utf8')).toBe(edited);
    });
  });
});

describe('A9-81 phase 2 knowledge panel service', () => {
  function panel(overrides: any = {}) {
    const records: any[] = [];
    const deps: any = {
      available: () => true, activeSessionId: () => 'conv', workdirReady: () => true,
      track: (operation: () => any) => Promise.resolve().then(operation),
      mutate: (_reason: string, operation: () => any) => operation(),
      assertScope: () => undefined, containsSensitiveData: (text: string) => text.includes('SECRET'), redact: (value: any) => value,
      record: (...args: any[]) => records.push(args), persistTurn: jest.fn(), notify: jest.fn(),
      identity: (conversationId: string, turnId: string) => ({ workspaceId: 'w', conversationId, turnId }),
      authority: () => ({ run: (_grant: any, operation: () => any) => operation() }),
      ...overrides,
    };
    return { panel: createKnowledgePanel(deps), deps, records };
  }

  it('runs one cancellable manual sync at a time', async () => {
    let release: () => void = () => undefined;
    const { panel: service } = panel({ office: () => ({ knowledgeSync: (_args: any, signal: AbortSignal) => new Promise((resolve, reject) => {
      release = () => resolve({ status: 'completed', processedFiles: 2, uncovered: { total: 0 } });
      signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'A9_OFFICE_CANCELLED' })));
    }) }) });
    const first = service.sync();
    await Promise.resolve(); await Promise.resolve();
    await expect(service.sync()).rejects.toMatchObject({ code: 'A9_KNOWLEDGE_SYNC_BUSY' });
    expect(service.cancelSync()).toEqual({ ok: true, cancelled: true });
    expect(await first).toMatchObject({ ok: false, cancelled: true, error: { code: 'A9_OFFICE_CANCELLED' } });
    const second = service.sync();
    await Promise.resolve(); await Promise.resolve();
    release();
    expect(await second).toMatchObject({ ok: true, sync: { status: 'completed', processedFiles: 2, uncoveredTotal: 0 } });
    expect(service.cancelSync()).toEqual({ ok: true, cancelled: false });
  });

  it('refuses a preview whose bytes are not all shown and never remembers it', async () => {
    const content = '---\nid: mem-20261212-0123abcd\n---\n正文\n';
    const binding = { planId: 'a'.repeat(32), bindingSha256: 'b'.repeat(64), purpose: 'knowledge_memory_save', memory: { id: 'mem-20261212-0123abcd' },
      preview: content, writes: [{ path: '.knowledge/memories/20261212-0123abcd.md', kind: 'create', bytes: Buffer.byteLength(content) + 1, sha256: sha(content) }] };
    const service = { planKnowledgeMemory: jest.fn(async () => ({ planId: binding.planId })), prepareKnowledgeMemory: jest.fn(async () => binding) };
    const { panel: knowledge, records } = panel({ service: () => service, office: () => ({ knowledgeSummary: async () => undefined }) });
    await expect(knowledge.preview({ operation: 'save', title: '标题', content: '正文' })).rejects.toMatchObject({ code: 'A9_KNOWLEDGE_PREVIEW_INCOMPLETE' });
    expect(records).toEqual([]);
    expect(knowledge.discard({ planId: binding.planId })).toEqual({ ok: true, discarded: false });
    await expect(knowledge.preview({ operation: 'save', title: '标题', content: 'SECRET' })).rejects.toMatchObject({ code: 'A9_KNOWLEDGE_SENSITIVE_DATA' });
    expect(service.planKnowledgeMemory).toHaveBeenCalledTimes(1);
  });
});

describe('A9-81 phase 2 preload bridge', () => {
  it('sends every knowledge request as a scoped v9 request and never as a wider API', async () => {
    jest.resetModules();
    const invoke = jest.fn(async () => ({ ok: true }));
    let exposed: any;
    jest.doMock('electron', () => ({
      contextBridge: { exposeInMainWorld: (_name: string, value: any) => { exposed = value; } },
      ipcRenderer: { invoke, on: jest.fn(), removeListener: jest.fn(), send: jest.fn() },
    }), { virtual: true });
    require('../../product/preload');
    const scope = { workspaceId: 'a'.repeat(64), conversationId: 'conv' };
    const bound = exposed.a9.forScope(scope);
    const cases: Array<[() => Promise<unknown>, string, any]> = [
      [() => bound.getKnowledgeStatus({ uncoveredStart: 20, uncoveredLimit: 20 }), 'a9.knowledge.status', { uncoveredStart: 20, uncoveredLimit: 20 }],
      [() => bound.syncKnowledge(), 'a9.knowledge.sync', {}],
      [() => bound.cancelKnowledgeSync(), 'a9.knowledge.syncCancel', {}],
      [() => bound.searchKnowledge({ query: '验收', sources: 'memory' }), 'a9.knowledge.search', { query: '验收', sources: 'memory' }],
      [() => bound.listKnowledgeMemories(), 'a9.knowledge.memories', {}],
      [() => bound.getKnowledgeMemory('mem-20261212-0123abcd'), 'a9.knowledge.memory', { id: 'mem-20261212-0123abcd' }],
      [() => bound.previewKnowledgeMemory({ operation: 'save', title: 't', content: 'c' }), 'a9.knowledge.preview', { operation: 'save', title: 't', content: 'c' }],
      [() => bound.confirmKnowledgeMemory('p'.repeat(32), 'b'.repeat(64)), 'a9.knowledge.confirm', { planId: 'p'.repeat(32), bindingSha256: 'b'.repeat(64), confirmed: true }],
      [() => bound.discardKnowledgePreview('p'.repeat(32)), 'a9.knowledge.discard', { planId: 'p'.repeat(32) }],
    ];
    for (const [run, action, payload] of cases) {
      invoke.mockClear();
      await run();
      expect(invoke).toHaveBeenCalledWith('product:a9-request', { schemaVersion: 9, action, payload, scope });
    }
    // Unbound calls carry no scope, so the main process answers A9_SCOPE_REQUIRED.
    invoke.mockClear();
    await exposed.a9.syncKnowledge();
    expect(invoke).toHaveBeenCalledWith('product:a9-request', { schemaVersion: 9, action: 'a9.knowledge.sync', payload: {} });
    jest.dontMock('electron');
  });
});

// ------------------------------------------------------------------ renderer
const rendererRoot = path.resolve(__dirname, '../../product/renderer');
const source = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
const html = fs.readFileSync(path.join(rendererRoot, 'workbench.html'), 'utf8');
const css = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.css'), 'utf8');
const questionCard = fs.readFileSync(path.join(rendererRoot, 'a9-question-card.js'), 'utf8');
const WS = 'w'.repeat(64);
const scopeA = { workspaceId: WS, conversationId: 'conv-a' };
const KNOWLEDGE_METHODS = ['getKnowledgeStatus', 'syncKnowledge', 'cancelKnowledgeSync', 'searchKnowledge', 'listKnowledgeMemories',
  'getKnowledgeMemory', 'previewKnowledgeMemory', 'confirmKnowledgeMemory', 'discardKnowledgePreview'];
/** 重构前设置抽屉里的全部 ID（ADR-0414 回归同一清单）：知识库页不得改动或重复它们。 */
const LEGACY_SETTINGS_IDS = [
  'a9-appearance-help', 'a9-appearance-status', 'a9-appearance-theme', 'a9-provider-advanced', 'a9-provider-apply',
  'a9-provider-budget', 'a9-provider-ca', 'a9-provider-composer-max', 'a9-provider-diagnostics', 'a9-provider-effort',
  'a9-provider-error', 'a9-provider-header-name', 'a9-provider-header-value', 'a9-provider-idle-timeout',
  'a9-provider-images-mode', 'a9-provider-key', 'a9-provider-key-state', 'a9-provider-model', 'a9-provider-probe',
  'a9-provider-probe-hint', 'a9-provider-probe-label', 'a9-provider-probe-state', 'a9-provider-proxy-host',
  'a9-provider-proxy-port', 'a9-provider-quick-models', 'a9-provider-remember', 'a9-provider-request-timeout',
  'a9-provider-result', 'a9-provider-scope', 'a9-provider-status', 'a9-provider-thinking', 'a9-provider-url',
  'a9-provider-vision-note', 'a9-provider-window', 'a9-settings-install-skills', 'a9-settings-skills-cancel-btn',
  'a9-settings-skills-confirm', 'a9-settings-skills-confirm-btn', 'a9-settings-skills-status', 'a9-settings-skills-targets',
  'a9-shell-apply', 'a9-shell-env', 'a9-shell-explicit', 'a9-shell-kind', 'a9-shell-path', 'a9-shell-result',
  'a9-shell-settings-error', 'a9-shell-settings-state', 'a9-shell-summary', 'a9-shell-version', 'appearance-title',
  'office-skills-settings-title', 'settings-drawer', 'settings-title',
];

const doneFact = { taskId: 'task-1', turnId: 'turn-1', requestPrompt: '## 总结一下采购验收规则\n请简洁一些', outcome: 'completed',
  finalMessage: '到货后七个工作日内完成验收。\n超过期限需书面说明原因。', createdAt: '2026-12-12T09:00:00Z', updatedAt: '2026-12-12T09:01:00Z' };

function snapshot(overrides: any = {}) {
  return {
    status: 'ready', workspaceRoot: 'C:\\中文 空格\\project', mode: 'full_access', agentStatus: 'idle',
    scope: scopeA, activeConversationId: 'conv-a', provider: { configured: true, model: 'fixture', probe: { classification: 'tool_calling' } },
    conversations: [{ sessionId: 'conv-a', state: 'active', title: '执行 A', activity: 'idle', updatedAt: '2026-12-12T09:00:00Z' }],
    conversationControls: { canActivate: true, canSwitch: true, reason: '', maxActive: 16 },
    controls: { canStop: false, stopKind: 'none' },
    workspaces: [{ workspaceId: WS, workspaceRoot: 'C:\\中文 空格\\project', displayName: 'project', opened: true, active: true,
      status: 'idle', activeConversationId: 'conv-a', canSwitch: true, conversations: [] }],
    conversation: [doneFact], timeline: [], managedProcesses: [], interruptions: [], checkpoints: [],
    queue: { paused: false, items: [] }, builtinOfficeSkills: [],
    ...overrides,
  };
}

function statusFixture(overrides: any = {}) {
  return { ok: true, status: { initialized: true, indexedFiles: { document: 3, wiki: 1, memory: 2, total: 6 }, chunks: 42,
    memories: { active: 2, superseded: 1 }, lastSyncAt: '2026-12-12T08:00:00Z', lastSync: null,
    uncovered: { total: 0, byReason: {}, redacted: 0, nextStart: null, items: [] },
    freshness: { changedFiles: 0, removedFiles: 0, scanComplete: true, ignored: 0 }, manifest: null, limits: null, ...overrides } };
}
const memoryItem = { id: 'mem-20261212-0123abcd', title: '验收规则', status: 'active', updatedAt: '2026-12-12T08:00:00Z', tags: ['采购'],
  path: '.knowledge/memories/20261212-0123abcd.md', excerpt: '到货后七个工作日内完成验收。' };
function previewFor(payload: any) {
  const memoryText = `---\nid: "mem-20261212-feedbeef"\ntitle: ${JSON.stringify(payload.title || '验收规则')}\n---\n\n${payload.content || ''}\n`;
  const manifest = '{\n  "schemaVersion": 1\n}\n';
  const write = (pathValue: string, content: string, kind = 'create') => ({ path: pathValue, kind, bytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha(content), content });
  return { ok: true, preview: { planId: 'f'.repeat(32), bindingSha256: 'e'.repeat(64), purpose: 'knowledge_memory_save', sourceConversationId: 'conv-a',
    memory: { id: 'mem-20261212-feedbeef', title: payload.title, status: 'active', path: '.knowledge/memories/20261212-feedbeef.md', tags: payload.tags || [],
      ...(payload.supersedes ? { supersedes: payload.supersedes } : {}) },
    writes: [write('.knowledge/memories/20261212-feedbeef.md', memoryText), write('.knowledge/manifest.json', manifest)] } };
}

function workbench(initial: any = snapshot()) {
  const registry = new Map<string, Array<(event?: any) => any>>();
  const register = (key: string, listener: (event?: any) => any) => {
    const list = registry.get(key) || []; list.push(listener); registry.set(key, list);
  };
  let document: any;
  class Node {
    children: Node[] = [];
    parentNode: Node | null = null;
    dataset: any = {};
    style: any = {};
    attributes = new Map<string, string>();
    listeners = new Map<string, Array<(event?: any) => any>>();
    className = '';
    hidden = false;
    disabled = false;
    open = false;
    value = '';
    placeholder = '';
    type = '';
    title = '';
    tabIndex = 0;
    readOnly = false;
    checked = false;
    scrollTop = 0;
    scrollHeight = 1000;
    clientHeight = 300;
    private ownText = '';
    constructor(readonly tagName = 'div', readonly id = '') {}
    classList = {
      contains: (name: string) => this.className.split(/\s+/).includes(name),
      add: (name: string) => { if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); },
      remove: (name: string) => { this.className = this.className.split(/\s+/).filter((item) => item !== name).join(' '); },
      toggle: (name: string, force?: boolean) => {
        const on = force === undefined ? !this.classList.contains(name) : force;
        if (on) this.classList.add(name); else this.classList.remove(name);
        return on;
      },
    };
    get textContent(): string { return this.ownText + this.children.map((child) => child.textContent).join(''); }
    set textContent(value: string) {
      this.ownText = String(value == null ? '' : value);
      this.children.forEach((child) => { child.parentNode = null; }); this.children = [];
    }
    set innerHTML(value: string) { this.textContent = value; }
    get firstChild() { return this.children[0] || null; }
    get isConnected() { return true; }
    appendChild(child: Node) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    append(...children: Node[]) { children.forEach((child) => this.appendChild(child)); }
    insertBefore(child: Node, before: Node | null) {
      child.remove(); child.parentNode = this;
      const index = before ? this.children.indexOf(before) : -1;
      if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
      return child;
    }
    replaceChildren(...children: Node[]) { this.textContent = ''; children.forEach((child) => this.appendChild(child)); }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
      this.parentNode = null;
    }
    setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
    getAttribute(name: string) { return this.attributes.has(name) ? this.attributes.get(name)! : null; }
    removeAttribute(name: string) { this.attributes.delete(name); }
    addEventListener(type: string, listener: (event?: any) => any) {
      const list = this.listeners.get(type) || []; list.push(listener); this.listeners.set(type, list);
    }
    fire(type: string, event: any = {}) {
      return Promise.all((this.listeners.get(type) || []).map((listener) => listener({ preventDefault() {}, stopPropagation() {}, target: this, ...event })));
    }
    querySelectorAll(selector: string): Node[] {
      const nodes: Node[] = [];
      for (const child of this.children) {
        if ((selector === 'details' && child.tagName === 'details') || (selector === 'textarea' && child.tagName === 'textarea')) nodes.push(child);
        nodes.push(...child.querySelectorAll(selector));
      }
      return nodes;
    }
    querySelector(selector: string) { return this.querySelectorAll(selector)[0] || null; }
    /** Test helper: every descendant whose class list contains name. */
    find(name: string): Node[] {
      const out: Node[] = [];
      for (const child of this.children) {
        if (child.classList.contains(name)) out.push(child);
        out.push(...child.find(name));
      }
      return out;
    }
    focus() { document.activeElement = this; }
    blur() { if (document.activeElement === this) document.activeElement = null; }
    select() {}
    setSelectionRange() {}
    contains(node: Node | null): boolean { return node === this || this.children.some((child) => child.contains(node)); }
    getClientRects() { return [{}]; }
    getBoundingClientRect() { return { left: 0, top: 0, bottom: 20, right: 100 }; }
    close() { this.open = false; }
    showModal() { this.open = true; }
  }
  const nodes = new Map<string, Node>();
  for (const match of html.matchAll(/id="([^"]+)"/g)) nodes.set(match[1], new Node('div', match[1]));
  // Mirror the markup's initial hidden state for the knowledge nodes the tests inspect.
  for (const match of html.matchAll(/<[a-z0-9]+ id="(knowledge-[^"]+|inspector-panel-[^"]+)"[^>]*?\shidden[\s>]/g)) nodes.get(match[1])!.hidden = true;
  const main = new Node('main');
  document = {
    activeElement: null,
    body: new Node('body'),
    getElementById: (id: string) => nodes.get(id) || null,
    createElement: (tag: string) => new Node(tag),
    createTextNode: (value: string) => { const node = new Node('#text'); node.textContent = value; return node; },
    querySelectorAll: () => [], querySelector: (selector: string) => selector === '.workbench' ? main : null,
    addEventListener: (type: string, listener: (event?: any) => any) => register(`document:${type}`, listener),
  };
  let current = initial;
  const calls: Array<{ method: string; scope: any; args: any[] }> = [];
  const handlers: Record<string, (...args: any[]) => any> = {
    snapshot: async () => ({ ok: true, snapshot: current }),
    queryEvents: async () => ({ ok: true, events: [], hasMore: false }),
    saveDraft: async () => ({ ok: true, persistence: 'dpapi' }),
    listWorkspaces: async () => ({ ok: true, workspaces: current.workspaces }),
    getDiff: async () => ({ ok: true, review: { files: [], unrecoverable: [] }, diff: [] }),
    getKnowledgeStatus: async () => statusFixture(),
    listKnowledgeMemories: async () => ({ ok: true, memories: { total: 1, start: 0, nextStart: null, items: [memoryItem],
      counts: { active: 1, superseded: 0, unavailable: 0 }, unavailable: [] } }),
    previewKnowledgeMemory: async (payload: any) => previewFor(payload),
    confirmKnowledgeMemory: async () => ({ ok: true, turnId: 'ui-knowledge-1', result: { status: 'completed', code: 'KNOWLEDGE_MEMORY_OK',
      memory: { id: 'mem-20261212-feedbeef', title: '验收规则' }, writes: [], checkpointStatus: 'recorded', recovery: 'recorded', turnRecorded: true, auditRecorded: true },
      index: { status: 'completed', refreshedFiles: 1, pendingFiles: 0 } }),
    discardKnowledgePreview: async () => ({ ok: true, discarded: true }),
  };
  const invoke = (method: string, scope: any) => (...args: any[]) => {
    calls.push({ method, scope, args });
    return (handlers[method] || (async () => ({ ok: true })))(...args);
  };
  const scoped = (scope: any) => new Proxy({}, { get: (_target, key) => key === 'then' ? undefined : invoke(String(key), scope) });
  const a9 = new Proxy({}, {
    get: (_target, key) => key === 'then' ? undefined : key === 'forScope' ? (scope: any) => scoped(scope) : invoke(String(key), null),
  });
  const api: any = { a9, signalReady: jest.fn(), getDiagnostics: jest.fn(async () => ({})),
    selectWorkspace: jest.fn(async () => ({ selected: null })), createSession: jest.fn(async () => ({ session: { sessionId: 'explorer' } })),
    listSessions: jest.fn(async () => ({ sessions: [] })), listWorkspace: jest.fn(async () => ({ result: { entries: [] } })) };
  const storage = new Map<string, string>();
  const window: any = { win7Agent: api, innerWidth: 1366, innerHeight: 900, setInterval, clearInterval, setTimeout, clearTimeout, console,
    localStorage: { getItem: (key: string) => storage.get(key) || null, setItem: (key: string, value: string) => { storage.set(key, value); } },
    getSelection: () => ({ anchorNode: null, removeAllRanges() {}, addRange() {} }),
    addEventListener: (type: string, listener: (event?: any) => any) => register(`window:${type}`, listener) };
  window.win7AgentStatus = require('../../product/renderer/a9-agent-status');
  window.win7AgentComposerController = require('../../product/renderer/a9-composer-controller');
  window.win7AgentInboxModel = require('../../product/renderer/a9-inbox-model');
  vm.runInNewContext(questionCard, { window, document }, { filename: 'a9-question-card.js' });
  vm.runInNewContext(withCardRenderers(source), { window, document, console }, { filename: 'a9-workbench.js' });
  const fire = (key: string, event: any = {}) => Promise.all((registry.get(key) || []).map((listener) => listener({ preventDefault() {}, stopPropagation() {}, ...event })));
  const node = (id: string) => nodes.get(id)!;
  const settle = async () => { for (let i = 0; i < 8; i += 1) await jest.advanceTimersByTimeAsync(0); };
  const knowledgeCalls = (method?: string) => calls.filter(call => KNOWLEDGE_METHODS.includes(call.method) && (!method || call.method === method));
  return {
    calls, handlers, node, fire, settle, knowledgeCalls, ui: window.win7AgentA9Workbench,
    get current() { return current; }, set current(value) { current = value; },
    toasts: () => node('a9-notice-toasts').children,
    captureButton: () => node('a9-task-stream').find('outcome-knowledge')[0],
    async ready() { await fire('document:DOMContentLoaded'); await settle(); },
    async openKnowledgeTab() { await node('inspector-tab-knowledge').fire('click'); await settle(); },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('A9-81 phase 2 knowledge tab markup', () => {
  it('adds a fifth ARIA tab and panel, a preview dialog, and keeps every ID unique including the legacy settings IDs', () => {
    const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), match => match[1]);
    expect(ids.length).toBe(new Set(ids).size);
    for (const id of LEGACY_SETTINGS_IDS) expect(ids.filter(item => item === id)).toHaveLength(1);
    const tablist = html.slice(html.indexOf('class="inspector-tabs" role="tablist"'), html.indexOf('</div>', html.indexOf('class="inspector-tabs" role="tablist"')));
    expect(tablist.match(/role="tab"/g)).toHaveLength(5);
    expect(tablist).toContain('<button id="inspector-tab-knowledge" type="button" role="tab" aria-selected="false" aria-controls="inspector-panel-knowledge" tabindex="-1">知识库</button>');
    expect(html).toContain('<div id="inspector-panel-knowledge" class="inspector-panel knowledge-panel" role="tabpanel" aria-labelledby="inspector-tab-knowledge" hidden>');
    for (const option of ['<option value="all">全部</option>', '<option value="memory">已确认记忆</option>', '<option value="wiki">知识卡</option>',
      '<option value="document">原始文档</option>', '<input id="knowledge-search-superseded" type="checkbox">包含已废止']) expect(html).toContain(option);
    expect(html).toContain('<dialog id="knowledge-write-dialog" hidden aria-modal="true" aria-labelledby="knowledge-write-title" aria-describedby="knowledge-write-intro">');
    expect(html).not.toMatch(/\sstyle="/);
    // Every knowledge element the renderer addresses by ID exists in the markup.
    for (const [, id] of source.matchAll(/el\('((?:knowledge|inspector)-[a-z-]+)'\)/g)) expect(ids).toContain(id);
    for (const [, id] of source.matchAll(/(?:text|setHidden|setFieldError)\('(knowledge-[a-z-]+)'/g)) expect(ids).toContain(id);
    expect(source).toContain("const TAB_IDS = ['files', 'changes', 'activity', 'environment'];");
  });

  it('styles the tab with theme variables and Chromium 108 features only', () => {
    const rules = css.slice(css.indexOf('/* ------------------------------------------------- A9-81 phase 2: inspector knowledge tab'));
    expect(rules.length).toBeGreaterThan(2000);
    expect(rules).not.toMatch(/backdrop-filter|url\(|@import|:has\(|@container|@layer|color-mix\(|subgrid|text-wrap|#[0-9a-f]{3,8}\b/i);
    for (const [, size] of rules.matchAll(/font(?:-size)?:[^;]*?\b(\d+)px/g)) expect(Number(size)).toBeGreaterThanOrEqual(11);
    expect(css).toContain('.inspector-tabs { flex: 0 0 auto; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr));');
    for (const tone of ['success', 'warn', 'error']) expect(rules).toContain(`.knowledge-result[data-tone="${tone}"]`);
  });
});

describe('A9-81 phase 2 knowledge tab behaviour', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  it('switches tabs by click and arrow keys and loads status and memories through the scoped bridge', async () => {
    const view = workbench();
    await view.ready();
    expect(view.knowledgeCalls()).toEqual([]);
    await view.node('inspector-tab-environment').fire('keydown', { key: 'ArrowRight' });
    await view.settle();
    const selected = () => ['files', 'changes', 'activity', 'environment', 'knowledge']
      .filter(name => view.node(`inspector-tab-${name}`).getAttribute('aria-selected') === 'true');
    expect(selected()).toEqual(['knowledge']);
    expect(view.node('inspector-panel-knowledge').hidden).toBe(false);
    expect(view.node('inspector-panel-environment').hidden).toBe(true);
    expect(view.node('inspector-tab-knowledge').tabIndex).toBe(0);
    expect(view.knowledgeCalls().map(call => [call.method, call.scope])).toEqual([
      ['getKnowledgeStatus', scopeA], ['listKnowledgeMemories', scopeA]]);
    expect(view.knowledgeCalls('getKnowledgeStatus')[0].args[0]).toEqual({ uncoveredStart: 0, uncoveredLimit: 20 });
    expect(view.node('knowledge-empty').hidden).toBe(true);
    expect(view.node('knowledge-body').hidden).toBe(false);
    expect(view.node('knowledge-stat-files').textContent).toBe('6');
    expect(view.node('knowledge-stat-files-detail').textContent).toBe('文档 3 · 知识卡 1 · 记忆 2');
    expect(view.node('knowledge-stat-chunks').textContent).toBe('42');
    expect(view.node('knowledge-stat-memories').textContent).toBe('2');
    expect(view.node('knowledge-sync-state').textContent).toBe('已同步');
    expect(view.node('knowledge-memory-list').children).toHaveLength(1);
    expect(view.node('knowledge-memory-list').textContent).toContain('验收规则');
    await view.node('inspector-tab-knowledge').fire('keydown', { key: 'ArrowRight' });
    expect(selected()).toEqual(['files']);
    await view.node('inspector-tab-files').fire('keydown', { key: 'End' });
    expect(selected()).toEqual(['knowledge']);
  });

  it('shows Chinese empty guidance without a workspace and never surfaces a scope code', async () => {
    const view = workbench(snapshot());
    view.handlers.snapshot = async () => ({ ok: false, error: { code: 'A9_WORKSPACE_REQUIRED', message: '尚未选择工作区' } });
    view.handlers.listWorkspaces = async () => ({ ok: true, workspaces: [] });
    await view.ready();
    await view.openKnowledgeTab();
    expect(view.node('knowledge-empty').hidden).toBe(false);
    expect(view.node('knowledge-empty').textContent).toContain('还没有打开工作区');
    expect(view.node('knowledge-body').hidden).toBe(true);
    expect(view.knowledgeCalls()).toEqual([]);
    expect(view.node('inspector-panel-knowledge').textContent).not.toMatch(/A9_[A-Z_]+/);
  });

  it('keeps status, sync and search in Read Only but disables every write with a Chinese reason', async () => {
    const view = workbench(snapshot({ mode: 'read_only' }));
    view.handlers.searchKnowledge = async () => ({ ok: true, search: { initialized: true, total: 2, nextStart: 1, truncated: false, sources: 'wiki',
      includeSuperseded: true, items: [
        { label: '[知识卡]', category: 'wiki', path: '.knowledge/wiki/验收.md', location: { kind: 'line', line: 3, headingPath: ['采购', '验收'] },
          text: '到货后七个工作日内完成验收。', fileSha256: 'a'.repeat(64), indexedAt: '2026-12-12T08:00:00Z', score: 1 },
        { label: '[已确认记忆]', category: 'memory', path: memoryItem.path, location: { kind: 'memory', id: memoryItem.id, line: 12 },
          text: '旧规则', fileSha256: 'b'.repeat(64), indexedAt: '2026-12-12T08:00:00Z', score: 0.5, memory: { id: memoryItem.id, status: 'superseded' } },
      ] } });
    await view.ready();
    await view.openKnowledgeTab();
    expect(view.node('knowledge-readonly-note').hidden).toBe(false);
    expect(view.node('knowledge-readonly-note').textContent).toContain('只读分析');
    expect(view.node('knowledge-memory-new').disabled).toBe(true);
    expect(view.node('knowledge-sync').disabled).toBe(false);
    await view.node('knowledge-memory-new').fire('click');
    expect(view.node('knowledge-write-dialog').open).toBe(false);

    view.node('knowledge-search-input').value = '  验收  ';
    view.node('knowledge-search-source').value = 'wiki';
    view.node('knowledge-search-superseded').checked = true;
    await view.node('knowledge-search-form').fire('submit');
    await view.settle();
    expect(view.knowledgeCalls('searchKnowledge').map(call => call.args[0])).toEqual([
      { query: '验收', sources: 'wiki', includeSuperseded: true, limit: 10 }]);
    const results = view.node('knowledge-search-results');
    expect(results.children).toHaveLength(2);
    expect(results.children[0].textContent).toContain('知识卡');
    expect(results.children[0].textContent).toContain('位置：第 3 行 · 采购 › 验收');
    expect(results.children[0].textContent).toContain('.knowledge/wiki/验收.md');
    expect(results.children[1].textContent).toContain('已废止');
    expect(view.node('knowledge-search-state').textContent).toContain('在「知识卡（含已废止）」中找到 2 条结果');
    expect(view.node('knowledge-search-more').hidden).toBe(false);
    await view.node('knowledge-search-more').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('searchKnowledge')[1].args[0]).toEqual({ query: '验收', sources: 'wiki', includeSuperseded: true, limit: 10, start: 1 });

    // Memory detail opens read-only: edit and retire stay disabled with the reason.
    view.handlers.getKnowledgeMemory = async () => ({ ok: true, memory: { ...memoryItem, createdAt: '2026-12-12T08:00:00Z', body: '正文', bodyLine: 12,
      markdown: '---\nid: "mem-20261212-0123abcd"\n---\n\n正文\n' }, chain: [{ ...memoryItem, current: true }] });
    await view.node('knowledge-memory-list').find('knowledge-memory-open')[0].fire('click');
    await view.settle();
    expect(view.node('knowledge-memory-detail').hidden).toBe(false);
    expect(view.node('knowledge-detail-body').textContent).toBe('---\nid: "mem-20261212-0123abcd"\n---\n\n正文\n');
    expect(view.node('knowledge-detail-edit').disabled).toBe(true);
    expect(view.node('knowledge-detail-retire').disabled).toBe(true);
    expect(view.node('knowledge-detail-edit').title).toContain('只读分析');
    expect(view.knowledgeCalls('previewKnowledgeMemory')).toEqual([]);
  });

  it('shows sync progress, cancels, and reports structured results', async () => {
    const view = workbench();
    const first = deferred<any>();
    view.handlers.syncKnowledge = () => first.promise;
    view.handlers.cancelKnowledgeSync = async () => ({ ok: true, cancelled: true });
    await view.ready();
    await view.openKnowledgeTab();
    await view.node('knowledge-sync').fire('click');
    await view.settle();
    expect(view.node('knowledge-sync').disabled).toBe(true);
    expect(view.node('knowledge-sync').textContent).toBe('同步中…');
    expect(view.node('knowledge-sync-state').textContent).toBe('同步中…');
    expect(view.node('knowledge-sync-cancel').hidden).toBe(false);
    expect(view.node('knowledge-sync-result').textContent).toContain('不改动工作区文件');
    await view.node('knowledge-sync-cancel').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('cancelKnowledgeSync')).toHaveLength(1);
    expect(view.node('knowledge-sync-state').textContent).toBe('正在取消…');
    first.resolve({ ok: false, cancelled: true, error: { code: 'A9_OFFICE_CANCELLED', message: '已取消同步；已完成的批次保留在索引缓存中，可再次同步继续。' } });
    await view.settle();
    expect(view.node('knowledge-sync-cancel').hidden).toBe(true);
    expect(view.node('knowledge-sync-result').textContent).toContain('已取消同步');
    expect(view.node('knowledge-sync-result').dataset.tone).toBe('warn');

    view.handlers.syncKnowledge = async () => ({ ok: true, sync: { status: 'partial', scannedFiles: 120, processedFiles: 50, unchangedFiles: 60,
      pendingFiles: 10, totalChunks: 300, uncoveredTotal: 4, durationMs: 2500 } });
    await view.node('knowledge-sync').fire('click');
    await view.settle();
    const partial = view.node('knowledge-sync-result').textContent;
    expect(partial).toContain('本次同步未处理完全部文件（还剩 10 个）');
    expect(partial).toContain('检查 120 个文件，新处理 50 个，未变化 60 个，切片共 300 个，未覆盖 4 个，用时 2.5 秒');
    expect(view.node('knowledge-sync-result').dataset.tone).toBe('warn');
    view.handlers.syncKnowledge = async () => ({ ok: false, error: { code: 'A9_OFFICE_BUSY', message: 'A9_OFFICE_BUSY' } });
    await view.node('knowledge-sync').fire('click');
    await view.settle();
    expect(view.node('knowledge-sync-result').textContent).toBe('同步失败：知识库索引正被其他任务使用，请稍后再试。');
  });

  it('pages the uncovered list with Chinese reasons and redacted counts', async () => {
    const view = workbench();
    const page = (start: number) => statusFixture({ uncovered: { total: 45, byReason: { FORMAT_UNSUPPORTED: 40, SENSITIVE_DATA_BLOCKED: 2, FILE_TOO_LARGE: 3 },
      redacted: 2, nextStart: start + 20 < 45 ? start + 20 : null, items: Array.from({ length: Math.min(20, 45 - start) }, (_, index) => index === 0 && start === 0
        ? { path: '[redacted]:' + 'c'.repeat(64), category: 'document', reason: 'SENSITIVE_DATA_BLOCKED', redacted: true }
        : { path: `资料/文件-${start + index}.xyz`, category: 'document', reason: 'FORMAT_UNSUPPORTED' }) } });
    view.handlers.getKnowledgeStatus = async (args: any) => page(args.uncoveredStart);
    await view.ready();
    await view.openKnowledgeTab();
    const list = view.node('knowledge-uncovered-list');
    expect(view.node('knowledge-uncovered-count').textContent).toBe('45');
    expect(list.children).toHaveLength(20);
    expect(list.children[0].textContent).toBe('已隐藏的路径（疑似含敏感信息）疑似含敏感信息');
    expect(list.children[0].textContent).not.toContain('[redacted]');
    expect(list.children[1].textContent).toBe('资料/文件-1.xyz格式暂不支持');
    expect(view.node('knowledge-uncovered-summary').textContent).toBe('共 45 个文件没有进入索引。原因：格式暂不支持 40 · 疑似含敏感信息 2 · 文件过大 3。其中 2 个文件疑似含敏感信息，路径已隐藏。');
    expect(view.node('knowledge-uncovered-page').textContent).toBe('显示 1–20 / 45');
    expect(view.node('knowledge-uncovered-pager').hidden).toBe(false);
    expect(view.node('knowledge-uncovered-prev').disabled).toBe(true);
    await view.node('knowledge-uncovered-next').fire('click');
    await view.settle();
    await view.node('knowledge-uncovered-next').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('getKnowledgeStatus').map(call => call.args[0].uncoveredStart)).toEqual([0, 20, 40]);
    expect(view.node('knowledge-uncovered-page').textContent).toBe('显示 41–45 / 45');
    expect(list.children).toHaveLength(5);
    expect(view.node('knowledge-uncovered-next').disabled).toBe(true);
    await view.node('knowledge-uncovered-prev').fire('click');
    await view.settle();
    expect(view.node('knowledge-uncovered-page').textContent).toBe('显示 21–40 / 45');
  });

  it('pages forward and back over real long-path IPC pages limited by the byte budget', async () => {
    const pages = new Map<number, any>();
    jest.useRealTimers();
    try {
      await withFixture(async (f) => {
        const directory = path.join(f.workspace, '目录'.repeat(31), '附件'.repeat(31), '文档'.repeat(31));
        fs.mkdirSync(directory, { recursive: true });
        for (let i = 0; i < 18; i += 1) fs.writeFileSync(path.join(directory, i + '.doc'), 'unsupported', 'utf8');
        expect(await f.call('a9.knowledge.sync')).toMatchObject({ ok: true, sync: { status: 'completed' } });
        const first = await f.call('a9.knowledge.status', { uncoveredLimit: 20 });
        const next = first.status.uncovered.nextStart;
        expect(first.status.uncovered.total).toBe(18);
        expect(next).toBeGreaterThan(0);
        expect(next).toBeLessThan(18);
        pages.set(0, first);
        pages.set(next, await f.call('a9.knowledge.status', { uncoveredStart: next, uncoveredLimit: 20 }));
        expect(pages.get(next).status.uncovered).toMatchObject({ nextStart: null });
      });
    } finally { jest.useFakeTimers(); }
    const view = workbench();
    const next = pages.get(0).status.uncovered.nextStart;
    view.handlers.getKnowledgeStatus = async ({ uncoveredStart }: any) => pages.get(uncoveredStart);
    await view.ready();
    await view.openKnowledgeTab();
    expect(view.node('knowledge-uncovered-pager').hidden).toBe(false);
    expect(view.node('knowledge-uncovered-page').textContent).toBe(`显示 1–${next} / 18`);
    await view.node('knowledge-uncovered-next').fire('click');
    await view.settle();
    expect(view.node('knowledge-uncovered-page').textContent).toBe(`显示 ${next + 1}–18 / 18`);
    await view.node('knowledge-uncovered-prev').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('getKnowledgeStatus').map(call => call.args[0].uncoveredStart)).toEqual([0, next, 0]);
  });

  it('hides sensitive reason and redaction-marker paths in both text and title on page two', async () => {
    const view = workbench();
    view.handlers.getKnowledgeStatus = async ({ uncoveredStart }: any) => statusFixture({
      uncovered: { total: 4, nextStart: uncoveredStart === 0 ? 1 : null, items: uncoveredStart === 0
        ? [{ path: 'normal.doc', reason: 'FORMAT_UNSUPPORTED' }]
        : [{ path: 'z-private-example.md', reason: 'SENSITIVE_DATA_BLOCKED' },
          { path: '[redacted]:private', reason: 'UNEXPECTED' }, { path: 'z-ordinary.doc', reason: 'FORMAT_UNSUPPORTED' }] },
    });
    await view.ready();
    await view.openKnowledgeTab();
    await view.node('knowledge-uncovered-next').fire('click');
    await view.settle();
    const paths = view.node('knowledge-uncovered-list').find('knowledge-uncovered-path');
    expect(paths.map(node => node.textContent)).toEqual([
      '已隐藏的路径（疑似含敏感信息）', '已隐藏的路径（疑似含敏感信息）', 'z-ordinary.doc',
    ]);
    expect(paths.map(node => node.title || '')).toEqual(['', '', 'z-ordinary.doc']);
  });

  it.each(['unbound', 'B'])('clears A’s knowledge and preview when moving to %s', async (target) => {
    const view = workbench();
    const obsolete = deferred<any>();
    view.handlers.searchKnowledge = () => obsolete.promise;
    view.handlers.getKnowledgeMemory = async () => ({ ok: true, memory: { ...memoryItem, markdown: 'A 的记忆正文' }, chain: [] });
    await view.ready();
    await view.openKnowledgeTab();
    await view.node('knowledge-memory-list').find('knowledge-memory-open')[0].fire('click');
    await view.settle();
    expect(view.node('knowledge-detail-body').textContent).toBe('A 的记忆正文');
    view.node('knowledge-search-input').value = 'A 的检索词';
    await view.node('knowledge-search-form').fire('submit');
    await view.node('knowledge-detail-edit').fire('click');
    view.node('knowledge-write-content').value = '仅 A 可见的拟写入正文';
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    expect(view.node('knowledge-write-files').textContent).toContain('仅 A 可见的拟写入正文');
    if (target === 'unbound') {
      await view.node('conversation-new').fire('click');
      await view.node('conversation-workspace-list').find('project-picker-item')[0].fire('click');
    } else {
      view.current = snapshot({ workspaceRoot: 'B', scope: { ...scopeA, workspaceId: 'b'.repeat(64) } });
      await view.ui.refreshSnapshot();
    }
    await view.settle();
    obsolete.resolve({ ok: true, search: { initialized: true, items: [{ text: '旧请求结果' }] } });
    await view.settle();
    expect(view.node('knowledge-empty').hidden).toBe(target === 'B');
    expect(view.node('knowledge-body').hidden).toBe(target === 'unbound');
    expect(view.node('knowledge-memory-new').disabled).toBe(target === 'unbound');
    expect(view.node('knowledge-search-input').value).toBe('');
    expect(view.node('knowledge-search-results').children).toHaveLength(0);
    expect(view.node('knowledge-detail-body').textContent).toBe('');
    expect(view.node('knowledge-write-dialog').open).toBe(false);
    expect(view.node('knowledge-write-files').textContent).toBe('');
  });

  it.each([false, true])('ignores a previous sync cancellation after a new sync (switch workspace: %s)', async (switchWorkspace) => {
    const view = workbench();
    const oldSync = deferred<any>();
    const newSync = deferred<any>();
    const cancellation = deferred<any>();
    view.handlers.syncKnowledge = () => oldSync.promise;
    view.handlers.cancelKnowledgeSync = () => cancellation.promise;
    await view.ready();
    await view.openKnowledgeTab();
    await view.node('knowledge-sync').fire('click');
    await view.node('knowledge-sync-cancel').fire('click');
    if (switchWorkspace) {
      view.current = snapshot({ workspaceRoot: 'B', scope: { ...scopeA, workspaceId: 'b'.repeat(64) } });
      await view.ui.refreshSnapshot();
    } else {
      oldSync.resolve({ ok: true, sync: { status: 'completed' } });
      await view.settle();
    }
    view.handlers.syncKnowledge = () => newSync.promise;
    await view.node('knowledge-sync').fire('click');
    if (switchWorkspace) oldSync.resolve({ ok: true, sync: { status: 'completed' } });
    cancellation.resolve({ ok: true, cancelled: false });
    await view.settle();
    expect(view.node('knowledge-sync').disabled).toBe(true);
    expect(view.node('knowledge-sync-result').textContent).toContain('正在同步知识库索引');
    newSync.resolve({ ok: true, sync: { status: 'completed' } });
    await view.settle();
    expect(view.node('knowledge-sync').disabled).toBe(false);
  });

  it.each(['supersede', 'retire', 'partial', 'sync'])('clears search cards and invalidates late results after %s', async (mutation) => {
    const view = workbench();
    const late = deferred<any>();
    const oldResult = { ok: true, search: { initialized: true, total: 2, nextStart: 1,
      items: [{ text: '旧版验收规则', category: 'memory', memory: { id: memoryItem.id, status: 'active' } }] } };
    view.handlers.searchKnowledge = ({ start }: any) => start === undefined ? Promise.resolve(oldResult) : late.promise;
    view.handlers.getKnowledgeMemory = async () => ({ ok: true, memory: { ...memoryItem, body: '旧版验收规则' }, chain: [] });
    await view.ready();
    await view.openKnowledgeTab();
    view.node('knowledge-search-input').value = '验收';
    await view.node('knowledge-search-form').fire('submit');
    await view.settle();
    expect(view.node('knowledge-search-results').textContent).toContain('旧版验收规则');
    await view.node('knowledge-search-more').fire('click');
    if (mutation === 'sync') {
      view.handlers.syncKnowledge = async () => ({ ok: true, sync: { status: 'completed', processedFiles: 1 } });
      await view.node('knowledge-sync').fire('click');
    } else {
      await view.node('knowledge-memory-list').find('knowledge-memory-open')[0].fire('click');
      await view.settle();
      await view.node(mutation === 'retire' ? 'knowledge-detail-retire' : 'knowledge-detail-edit').fire('click');
      view.node('knowledge-write-reason').value = '已更新';
      const healthy = view.handlers.confirmKnowledgeMemory;
      if (mutation === 'partial') view.handlers.confirmKnowledgeMemory = async () => ({ ok: false, result: {
        ...(await healthy()).result, status: 'partial', writes: [{ path: memoryItem.path, status: 'succeeded' }],
      } });
      await view.node('knowledge-write-preview-button').fire('click');
      await view.settle();
      await view.node('knowledge-write-confirm').fire('click');
    }
    await view.settle();
    expect(view.node('knowledge-search-results').children).toHaveLength(0);
    late.resolve(oldResult);
    await view.settle();
    expect(view.node('knowledge-search-results').children).toHaveLength(0);
    expect(view.node('knowledge-search-more').hidden).toBe(true);
  });

  it.each([false, true])('reports persistence failure without promising undo (checkpoint listed: %s)', async (turnRecorded) => {
    const view = workbench();
    const healthy = view.handlers.confirmKnowledgeMemory;
    view.handlers.confirmKnowledgeMemory = async () => ({
      ok: false, error: { code: 'A9_AUDIT_PERSISTENCE_FAILED' },
      result: { ...(await healthy()).result, turnRecorded, auditRecorded: !turnRecorded,
        writes: [{ path: memoryItem.path, status: 'succeeded' }] },
    });
    await view.ready();
    await view.captureButton().fire('click');
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    await view.node('knowledge-write-confirm').fire('click');
    await view.settle();
    const message = view.toasts().at(-1)?.textContent;
    expect(message).toContain('已写入 1 个文件');
    expect(message).toContain('后续写入已暂停');
    expect(message).not.toContain('可在「改动」中撤销');
  });

  it('treats a failed confirm transport as an unknown write outcome', async () => {
    const view = workbench();
    view.handlers.confirmKnowledgeMemory = async () => { throw new Error('transport disconnected'); };
    await view.ready();
    await view.captureButton().fire('click');
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    await view.node('knowledge-write-confirm').fire('click');
    await view.settle();
    expect(view.node('knowledge-write-error').textContent).toContain('核对');
    expect(view.node('knowledge-write-error').textContent).not.toContain('没有写入任何文件');
  });

  it('explains the bounded filename selection when the memory list is truncated', async () => {
    const view = workbench();
    const original = view.handlers.listKnowledgeMemories;
    view.handlers.listKnowledgeMemories = async () => {
      const result = await original();
      return { ...result, memories: { ...result.memories, truncated: true } };
    };
    await view.ready();
    await view.openKnowledgeTab();
    expect(view.node('knowledge-memory-note').textContent).toContain('按文件名');
    expect(view.node('knowledge-memory-note').textContent).toContain('500');
  });

  it('stores a reply only after the full preview is shown and explicitly confirmed', async () => {
    const view = workbench();
    await view.ready();
    const button = view.captureButton();
    expect(button.textContent).toBe('存入知识库');
    expect(button.getAttribute('aria-disabled')).toBe('false');
    await button.fire('click');
    await view.settle();
    const dialog = view.node('knowledge-write-dialog');
    expect(dialog.open).toBe(true);
    expect(view.node('knowledge-write-name').value).toBe('总结一下采购验收规则');
    expect(view.node('knowledge-write-content').value).toBe(doneFact.finalMessage);
    expect(view.node('knowledge-write-source').textContent).toContain('对话 conv-a');
    expect(view.node('knowledge-write-bytes').textContent).toBe(`正文 ${Buffer.byteLength(doneFact.finalMessage)} / 16384 字节`);
    expect(view.node('knowledge-write-confirm').hidden).toBe(true);
    // Opening the form writes nothing and asks for nothing.
    expect(view.knowledgeCalls()).toEqual([]);

    view.node('knowledge-write-name').value = '采购验收规则';
    view.node('knowledge-write-tags').value = '采购，验收, 采购';
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('previewKnowledgeMemory').map(call => [call.args[0], call.scope])).toEqual([[
      { operation: 'save', title: '采购验收规则', content: doneFact.finalMessage, tags: ['采购', '验收'] }, scopeA]]);
    expect(view.knowledgeCalls('confirmKnowledgeMemory')).toEqual([]);
    expect(view.node('knowledge-write-preview').hidden).toBe(false);
    expect(view.node('knowledge-write-edit').hidden).toBe(true);
    const files = view.node('knowledge-write-files');
    expect(files.children).toHaveLength(2);
    const expected = previewFor({ title: '采购验收规则', content: doneFact.finalMessage, tags: ['采购', '验收'] }).preview;
    for (const [index, write] of expected.writes.entries()) {
      expect(files.children[index].find('knowledge-preview-content')[0].textContent).toBe(write.content);
      expect(files.children[index].textContent).toContain(`新建 ${write.path}`);
      expect(files.children[index].textContent).toContain(`${write.bytes} 字节`);
    }
    const summary = view.node('knowledge-write-summary').textContent;
    expect(summary).toContain('新增记忆');
    expect(summary).toContain('mem-20261212-feedbeef');
    expect(summary).toContain('来源对话conv-a');
    expect(summary).toContain('2 个文件');
    expect(view.node('knowledge-write-confirm').hidden).toBe(false);
    expect(view.node('knowledge-write-confirm').disabled).toBe(false);

    view.handlers.listKnowledgeMemories = async () => ({ ok: true, memories: { total: 0, start: 0, nextStart: null, items: [], counts: { active: 0, superseded: 0, unavailable: 0 }, unavailable: [] } });
    await view.node('knowledge-write-confirm').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('confirmKnowledgeMemory').map(call => call.args)).toEqual([['f'.repeat(32), 'e'.repeat(64)]]);
    expect(dialog.open).toBe(false);
    expect(view.knowledgeCalls('discardKnowledgePreview')).toEqual([]);
    const toast = view.toasts()[view.toasts().length - 1];
    expect(toast.textContent).toContain('已存入知识库');
    expect(toast.textContent).toContain('可在「改动」中撤销本次写入');
    expect(toast.textContent).toContain('索引已更新');
  });

  it('discards a late preview after the user closes its dialog in the same workspace', async () => {
    const view = workbench();
    const late = deferred<any>();
    view.handlers.previewKnowledgeMemory = () => late.promise;
    await view.ready();
    await view.captureButton().fire('click');
    await view.node('knowledge-write-preview-button').fire('click');
    await view.node('knowledge-write-cancel').fire('click');
    late.resolve(previewFor({ title: '验收', content: '验收规则' }));
    await view.settle();
    expect(view.knowledgeCalls('discardKnowledgePreview').map(call => call.args)).toEqual([['f'.repeat(32)]]);
    expect(view.node('knowledge-write-dialog').open).toBe(false);
    expect(view.node('knowledge-write-files').textContent).toBe('');
  });

  it('discards an unconfirmed preview, refuses an incomplete one and blocks over-limit drafts before any request', async () => {
    const view = workbench();
    await view.ready();
    await view.captureButton().fire('click');
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    await view.node('knowledge-write-cancel').fire('click');
    await view.settle();
    expect(view.node('knowledge-write-dialog').open).toBe(false);
    expect(view.knowledgeCalls('discardKnowledgePreview').map(call => call.args)).toEqual([['f'.repeat(32)]]);

    await view.captureButton().fire('click');
    view.handlers.previewKnowledgeMemory = async (payload: any) => {
      const result = previewFor(payload);
      result.preview.writes[1] = { ...result.preview.writes[1], bytes: result.preview.writes[1].bytes + 1 };
      return result;
    };
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    expect(view.node('knowledge-write-error').textContent).toContain('预览没有包含全部拟写入内容，已拒绝');
    expect(view.node('knowledge-write-confirm').hidden).toBe(true);
    expect(view.knowledgeCalls('discardKnowledgePreview')).toHaveLength(2);

    view.node('knowledge-write-content').value = '中'.repeat(5462);
    await view.node('knowledge-write-content').fire('input');
    expect(view.node('knowledge-write-bytes').textContent).toContain('16386 / 16384 字节：超过单条记忆上限');
    expect(view.node('knowledge-write-preview-button').disabled).toBe(true);
    const before = view.knowledgeCalls('previewKnowledgeMemory').length;
    await view.node('knowledge-write-form').fire('submit');
    await view.settle();
    expect(view.knowledgeCalls('previewKnowledgeMemory')).toHaveLength(before);
    expect(view.node('knowledge-write-error').textContent).toContain('超过 16384 字节上限，已拒绝');

    view.node('knowledge-write-content').value = '正文';
    view.handlers.previewKnowledgeMemory = async (payload: any) => previewFor(payload);
    view.handlers.confirmKnowledgeMemory = async () => ({ ok: false, error: { code: 'A9_KNOWLEDGE_PREVIEW_STALE', message: '预览后目标已变化；请重新生成预览。' } });
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    await view.node('knowledge-write-confirm').fire('click');
    await view.settle();
    expect(view.node('knowledge-write-dialog').open).toBe(true);
    expect(view.node('knowledge-write-edit').hidden).toBe(false);
    expect(view.node('knowledge-write-error').textContent).toBe('预览后目标已变化；请重新生成预览。没有写入任何文件。');
  });

  it('disables reply capture in Read Only and offers the permission switch instead of opening the form', async () => {
    const view = workbench(snapshot({ mode: 'read_only' }));
    await view.ready();
    const button = view.captureButton();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.title).toContain('只读分析下不能写入知识库');
    await button.fire('click');
    await view.settle();
    expect(view.node('knowledge-write-dialog').open).toBe(false);
    const toast = view.toasts()[view.toasts().length - 1];
    expect(toast.textContent).toContain('当前为只读分析');
    expect(toast.textContent).toContain('切换权限');
    expect(view.knowledgeCalls()).toEqual([]);
    // Switching to a writable mode re-enables the same button.
    view.current = snapshot({ mode: 'full_access' });
    await view.ui.refreshSnapshot();
    await view.settle();
    expect(button.getAttribute('aria-disabled')).toBe('false');
    // Losing write permission while the form is open disables preview and confirm with the reason; regaining it restores them.
    await button.fire('click');
    expect(view.node('knowledge-write-dialog').open).toBe(true);
    expect(view.node('knowledge-write-preview-button').disabled).toBe(false);
    view.current = snapshot({ mode: 'read_only' });
    await view.ui.refreshSnapshot();
    await view.settle();
    expect(view.node('knowledge-write-preview-button').disabled).toBe(true);
    expect(view.node('knowledge-write-error').textContent).toContain('只读分析');
    await view.node('knowledge-write-form').fire('submit');
    await view.settle();
    expect(view.knowledgeCalls('previewKnowledgeMemory')).toEqual([]);
    view.current = snapshot({ mode: 'full_access' });
    await view.ui.refreshSnapshot();
    await view.settle();
    expect(view.node('knowledge-write-preview-button').disabled).toBe(false);
    expect(view.node('knowledge-write-error').hidden).toBe(true);
  });

  it('edits a memory as a superseding version and retires it only through preview and confirmation', async () => {
    const view = workbench();
    view.handlers.getKnowledgeMemory = async () => ({ ok: true, memory: { ...memoryItem, createdAt: '2026-12-12T08:00:00Z', body: '到货后七个工作日内完成验收。\n',
      bodyLine: 12, markdown: '---\n---\n到货后七个工作日内完成验收。\n' }, chain: [{ id: 'mem-20261201-00000000', title: '旧规则', status: 'superseded' }, { ...memoryItem, current: true }] });
    await view.ready();
    await view.openKnowledgeTab();
    await view.node('knowledge-memory-list').find('knowledge-memory-open')[0].fire('click');
    await view.settle();
    expect(view.node('knowledge-detail-chain').hidden).toBe(false);
    expect(view.node('knowledge-detail-chain').textContent).toContain('旧规则（已废止）');
    expect(view.node('knowledge-detail-edit').disabled).toBe(false);
    await view.node('knowledge-detail-edit').fire('click');
    expect(view.node('knowledge-write-title').textContent).toBe('编辑为新版本');
    expect(view.node('knowledge-write-name').value).toBe('验收规则');
    expect(view.node('knowledge-write-content').value).toBe('到货后七个工作日内完成验收。\n');
    expect(view.node('knowledge-write-tags').value).toBe('采购');
    view.node('knowledge-write-content').value = '到货后五个工作日内完成验收。\n';
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('previewKnowledgeMemory')[0].args[0]).toEqual({ operation: 'save', title: '验收规则',
      content: '到货后五个工作日内完成验收。\n', tags: ['采购'], supersedes: memoryItem.id });
    expect(view.node('knowledge-write-summary').textContent).toContain(`新版本 mem-20261212-feedbeef 替代 ${memoryItem.id}`);
    await view.node('knowledge-write-back').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('discardKnowledgePreview')).toHaveLength(1);
    await view.node('knowledge-write-cancel').fire('click');

    await view.node('knowledge-detail-retire').fire('click');
    expect(view.node('knowledge-write-title').textContent).toBe('废弃这条记忆');
    expect(view.node('knowledge-write-fields').hidden).toBe(true);
    expect(view.node('knowledge-write-reason-field').hidden).toBe(false);
    await view.node('knowledge-write-preview-button').fire('click');
    expect(view.node('knowledge-write-error').textContent).toBe('请填写废弃原因。');
    view.node('knowledge-write-reason').value = '流程已取消';
    view.handlers.previewKnowledgeMemory = async () => ({ ...previewFor({ title: '验收规则', content: 'x' }),
      preview: { ...previewFor({ title: '验收规则', content: 'x' }).preview, purpose: 'knowledge_memory_supersede', memory: { ...memoryItem, status: 'superseded' } } });
    await view.node('knowledge-write-preview-button').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('previewKnowledgeMemory')[1].args[0]).toEqual({ operation: 'supersede', id: memoryItem.id, reason: '流程已取消' });
    expect(view.node('knowledge-write-confirm').textContent).toBe('确认废弃');
    expect(view.knowledgeCalls('confirmKnowledgeMemory')).toEqual([]);
    await view.node('knowledge-write-confirm').fire('click');
    await view.settle();
    expect(view.knowledgeCalls('confirmKnowledgeMemory')).toHaveLength(1);
    expect(view.toasts()[view.toasts().length - 1].textContent).toContain('已废弃这条记忆');
  });
});
