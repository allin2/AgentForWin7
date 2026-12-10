/// <reference path="./better-sqlite3.d.ts" />
/**
 * A9-83 / ADR-0410：权限三选一（只读分析、请求审批、完全访问）。
 * 完全访问设置文件 v2、按工作区或对话保存、宿主保存顺序（先收紧后放宽）、IPC 与 preload 形状；
 * 2026-12-09 审查修复：默认目录新建、改名与关联时标记跟着目录走（P1），权限文件没写成时说明实际状态（P2）。
 * 对话框把单选映射为一次 setMode 调用的用例在 a9-83-review-fixes.test.ts；
 * 完全访问下 Core 的策略与 Loop 行为见 src/core/tests/a9-83-full-auto.test.ts。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import Database from 'better-sqlite3';

const { AUTO_APPROVE_FILE, AUTO_APPROVE_SCHEMA_VERSION, MAX_AUTO_APPROVE_SCOPES, createAutoApproveStore } = require('../../product/a9-auto-approve');
const { createA9ProductRequestHandler, A9_ACTIONS, A9_IPC_SCHEMA_VERSION } = require('../../product/a9-product-ipc');
const { createA9AgentRuntime, openA9RuntimePersistence, workspaceAutoApproveScopeFor, conversationAutoApproveScopeFor } = require('../../product/a9-agent-runtime');
const { createAttachmentStore } = require('../../product/a9-attachments');
const { createA9WorkspaceRegistry } = require('../../product/a9-workspace-registry');
const { normalizeConversationTitle } = require('../../../state/dist');
const { canonicalizeWorkspacePath } = require('../../../core/dist/a9-mode-settings.js');

const SCOPE = { workspaceId: 'a'.repeat(64), conversationId: 'conv-1' };
const sha = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const scopeKey = (kind: string, n: number) => `${kind}:${n.toString(16).padStart(64, '0')}`;

const temps: string[] = [];
function tempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
afterAll(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });

function codeOf(fn: () => unknown) {
  try { fn(); } catch (error: any) { return error.code; }
  return 'NO_ERROR';
}
function errorOf(fn: () => unknown): any {
  try { fn(); } catch (error) { return error; }
  throw new Error('EXPECTED_ERROR');
}

describe('ADR-0410 full-access settings file (schemaVersion 2)', () => {
  it('is off by default and keeps each workspace and conversation separately', () => {
    const dataRoot = tempDir('a9-410-store-');
    let clock = 1000;
    const store = createAutoApproveStore({ dataRoot, now: () => clock });
    const a = scopeKey('workspace', 1);
    const b = scopeKey('workspace', 2);
    const c = scopeKey('conversation', 1);
    expect([store.enabled(a), store.enabled(b), store.enabled(c), store.enabled(undefined), store.diagnostic()]).toEqual([false, false, false, false, null]);
    expect(fs.existsSync(path.join(dataRoot, AUTO_APPROVE_FILE))).toBe(false);
    expect(store.set(a, true)).toEqual({ enabled: true });
    expect(store.set(a, true)).toEqual({ enabled: true, unchanged: true });
    expect(store.set(c, true)).toEqual({ enabled: true });
    expect([store.enabled(a), store.enabled(b), store.enabled(c)]).toEqual([true, false, true]);
    clock += 1;
    expect(store.set(a, false)).toEqual({ enabled: false });
    expect(store.set(b, false)).toEqual({ enabled: false, unchanged: true });
    const doc = JSON.parse(fs.readFileSync(path.join(dataRoot, AUTO_APPROVE_FILE), 'utf8'));
    expect(doc).toEqual({ schemaVersion: AUTO_APPROVE_SCHEMA_VERSION, scopes: { [c]: 1000 }, auditTrail: [
      { changedAt: 1000, scope: a, enabled: true }, { changedAt: 1000, scope: c, enabled: true }, { changedAt: 1001, scope: a, enabled: false }] });
    // 原子写入：临时文件改名后不留残余。
    expect(fs.readdirSync(dataRoot)).toEqual([AUTO_APPROVE_FILE]);
    const reopened = createAutoApproveStore({ dataRoot });
    expect([reopened.enabled(a), reopened.enabled(c), reopened.size(), reopened.diagnostic()]).toEqual([false, true, 1, null]);
  });

  it('keeps a bounded audit trail and drops the oldest scope beyond the limit, which only tightens', () => {
    const dataRoot = tempDir('a9-410-evict-');
    let clock = 0;
    const store = createAutoApproveStore({ dataRoot, now: () => { clock += 1; return clock; } });
    for (let i = 0; i <= MAX_AUTO_APPROVE_SCOPES; i += 1) store.set(scopeKey('workspace', i), true);
    expect(store.size()).toBe(MAX_AUTO_APPROVE_SCOPES);
    expect(store.enabled(scopeKey('workspace', 0))).toBe(false);
    expect(store.enabled(scopeKey('workspace', 1))).toBe(true);
    expect(store.enabled(scopeKey('workspace', MAX_AUTO_APPROVE_SCOPES))).toBe(true);
    const doc = JSON.parse(fs.readFileSync(path.join(dataRoot, AUTO_APPROVE_FILE), 'utf8'));
    expect(Object.keys(doc.scopes)).toHaveLength(MAX_AUTO_APPROVE_SCOPES);
    expect(doc.auditTrail).toHaveLength(50);
    expect(doc.auditTrail[49]).toEqual({ changedAt: MAX_AUTO_APPROVE_SCOPES + 1, scope: scopeKey('workspace', MAX_AUTO_APPROVE_SCOPES), enabled: true });
  });

  it('retires the ADR-0408 application-wide file: every workspace is back to request approval until chosen again', () => {
    const dataRoot = tempDir('a9-410-v1-');
    const file = path.join(dataRoot, AUTO_APPROVE_FILE);
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, enabled: true, auditTrail: [{ changedAt: 'x', enabled: true }] }));
    const store = createAutoApproveStore({ dataRoot });
    expect(store.enabled(scopeKey('workspace', 1))).toBe(false);
    expect(store.size()).toBe(0);
    expect(store.diagnostic()).toBe('A9_AUTO_APPROVE_V1_RETIRED');
    // 只读时不改写旧文件；第一次保存时整体换成 v2。
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).schemaVersion).toBe(1);
    store.set(scopeKey('workspace', 1), true);
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(doc).toMatchObject({ schemaVersion: 2, auditTrail: [{ scope: scopeKey('workspace', 1), enabled: true }] });
    expect(doc).not.toHaveProperty('enabled');
    expect(store.diagnostic()).toBeNull();
  });

  it.each([
    ['{not json', 'A9_AUTO_APPROVE_UNPARSABLE'],
    ['null', 'A9_AUTO_APPROVE_SCHEMA_MISMATCH'],
    [JSON.stringify({ schemaVersion: 3, scopes: {}, auditTrail: [] }), 'A9_AUTO_APPROVE_SCHEMA_MISMATCH'],
    [JSON.stringify({ schemaVersion: 2, scopes: [], auditTrail: [] }), 'A9_AUTO_APPROVE_SCHEMA_MISMATCH'],
    [JSON.stringify({ schemaVersion: 2, scopes: { [scopeKey('workspace', 1)]: 1 } }), 'A9_AUTO_APPROVE_SCHEMA_MISMATCH'],
  ])('treats a damaged file as request approval everywhere and reports it: %s', (content, diagnostic) => {
    const dataRoot = tempDir('a9-410-bad-');
    fs.writeFileSync(path.join(dataRoot, AUTO_APPROVE_FILE), content);
    const store = createAutoApproveStore({ dataRoot });
    expect(store.enabled(scopeKey('workspace', 1))).toBe(false);
    expect(store.size()).toBe(0);
    expect(store.diagnostic()).toBe(diagnostic);
  });

  it('drops malformed scope entries but keeps the valid ones', () => {
    const dataRoot = tempDir('a9-410-keys-');
    const good = scopeKey('conversation', 7);
    fs.writeFileSync(path.join(dataRoot, AUTO_APPROVE_FILE), JSON.stringify({ schemaVersion: 2, auditTrail: [], scopes: {
      [good]: 'when', 'workspace:abc': 1, [scopeKey('workspace', 1).toUpperCase()]: 1, [`other:${'0'.repeat(64)}`]: 1,
      [scopeKey('workspace', 2)]: true,
    } }));
    const store = createAutoApproveStore({ dataRoot });
    expect([store.enabled(good), store.enabled(scopeKey('workspace', 2)), store.size()]).toEqual([true, false, 1]);
    expect(store.diagnostic()).toBe('A9_AUTO_APPROVE_SCOPE_INVALID');
  });

  it('reports an unreadable file and fails a save loudly instead of pretending it worked', () => {
    const dataRoot = tempDir('a9-410-dir-');
    fs.mkdirSync(path.join(dataRoot, AUTO_APPROVE_FILE));
    const store = createAutoApproveStore({ dataRoot });
    expect(store.enabled(scopeKey('workspace', 1))).toBe(false);
    expect(store.diagnostic()).toBe('A9_AUTO_APPROVE_UNREADABLE');
    expect(codeOf(() => store.set(scopeKey('workspace', 1), true))).not.toBe('NO_ERROR');
    expect(store.enabled(scopeKey('workspace', 1))).toBe(false);
  });

  it('refuses malformed scopes, non-boolean values and a relative data folder', () => {
    const dataRoot = tempDir('a9-410-input-');
    const store = createAutoApproveStore({ dataRoot });
    for (const [scope, value] of [
      ['workspace:abc', true], [scopeKey('workspace', 1).toUpperCase(), true], [`other:${'0'.repeat(64)}`, true],
      [`${scopeKey('workspace', 1)}\n`, true], [scopeKey('workspace', 1), 'true'], [scopeKey('workspace', 1), 1], [null, true],
    ] as any[]) {
      expect(codeOf(() => store.set(scope, value))).toBe('A9_PAYLOAD_INVALID');
    }
    expect(fs.existsSync(path.join(dataRoot, AUTO_APPROVE_FILE))).toBe(false);
    expect(codeOf(() => createAutoApproveStore({ dataRoot: 'relative/data' }))).toBe('A9_AUTO_APPROVE_STORE_INVALID');
  });
});

describe('ADR-0410 IPC: full access travels with a9.mode.set', () => {
  function harness() {
    const calls: any[] = [];
    const runtime = {
      getSnapshot: () => ({ activeConversationId: 'conv-1' }),
      setMode(mode: string, options: any) {
        calls.push([mode, options]);
        return { ok: true, mode, autoApprove: Boolean(options && options.autoApprove) };
      },
    };
    const handler = createA9ProductRequestHandler({ getA9Runtime: () => runtime, isValidRendererSender: () => true });
    const call = (action: string, payload: any) => handler({}, { schemaVersion: A9_IPC_SCHEMA_VERSION, action, payload, scope: SCOPE });
    return { calls, call };
  }

  it('passes an explicit boolean through and leaves it out otherwise', async () => {
    const h = harness();
    expect(await h.call(A9_ACTIONS.MODE_SET, { mode: 'full_access', autoApprove: true })).toMatchObject({ ok: true, mode: 'full_access', autoApprove: true });
    expect(await h.call(A9_ACTIONS.MODE_SET, { mode: 'full_access', autoApprove: false })).toMatchObject({ ok: true, autoApprove: false });
    expect(await h.call(A9_ACTIONS.MODE_SET, { mode: 'read_only' })).toMatchObject({ ok: true, mode: 'read_only' });
    expect(h.calls).toEqual([['full_access', { autoApprove: true }], ['full_access', { autoApprove: false }], ['read_only', undefined]]);
  });

  it('rejects anything but a boolean, extra keys and the retired separate switch', async () => {
    const h = harness();
    for (const payload of [
      { mode: 'full_access', autoApprove: 'true' }, { mode: 'full_access', autoApprove: 1 }, { mode: 'full_access', autoApprove: null },
      { mode: 'full_access', autoApprove: true, scope: 'workspace' }, { autoApprove: true },
    ]) {
      expect(await h.call(A9_ACTIONS.MODE_SET, payload)).toMatchObject({ ok: false, error: { code: 'A9_PAYLOAD_INVALID' } });
    }
    expect(A9_ACTIONS.AUTO_APPROVE_SET).toBeUndefined();
    expect(await h.call('a9.autoApprove.set', { enabled: true })).toMatchObject({ ok: false });
    expect(h.calls).toEqual([]);
  });

  it('the preload sends setMode(mode, autoApprove) as one request and has no separate switch', () => {
    const preload = fs.readFileSync(path.join(__dirname, '../../product/preload.js'), 'utf8');
    expect(preload).not.toMatch(/setAutoApprove|autoApprove\.set/);
    expect(preload).toContain("setMode: (mode, autoApprove) => boundRequest('a9.mode.set', autoApprove === undefined ? { mode } : { mode, autoApprove }),");
  });
});

/** 本地假模型：一轮的第一次带工具请求回复永久删除 old.log，之后回复 done。 */
async function modelServer() {
  const sockets = new Set<any>();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const data = JSON.parse(body);
      const reply = (delta: any, reason = 'stop') => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
      };
      if (data.tools?.[0]?.function?.name === 'probe_test_echo') {
        reply({ tool_calls: [{ index: 0, id: 'probe', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } }] }, 'tool_calls');
        return;
      }
      const toolTurn = Array.isArray(data.tools) && data.tools.length > 0;
      const answered = (data.messages || []).some((message: any) => message.role === 'tool');
      if (toolTurn && !answered) {
        reply({ tool_calls: [{ index: 0, id: 'delete-old', function: { name: 'delete', arguments: '{"path":"old.log","permanent":true}' } }] }, 'tool_calls');
      } else {
        reply({ content: 'done' });
      }
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

/** 与 main.js 相同的接线：多个工作区 Runtime 共用 A9 数据目录和同一个完全访问设置文件。 */
function hostFixture() {
  const root = tempDir('a9-410-host-');
  const dataRoot = path.join(root, 'data');
  const store = createAutoApproveStore({ dataRoot });
  const writes: any[] = [];
  let failWrite: (enabled: boolean) => boolean = () => false;
  const databases: any[] = [];
  const runtimes: any[] = [];
  let server: any = null;
  function open(name: string) {
    const workspaceRoot = path.join(root, name);
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'old.log'), 'old', 'utf8');
    const runtime = createA9AgentRuntime({
      workspaceRoot, dataRoot,
      isAutoApproveEnabled: (scope: string) => store.enabled(scope),
      setAutoApprove: (scope: string, enabled: boolean) => {
        writes.push([scope, enabled]);
        if (failWrite(enabled)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        return store.set(scope, enabled);
      },
      openDatabase: (file: string, options: any) => { const db = new Database(file, options); databases.push(db); return db; },
    });
    runtimes.push(runtime);
    return { runtime, workspaceRoot, key: `workspace:${sha(canonicalizeWorkspacePath(workspaceRoot))}` };
  }
  return {
    root, dataRoot, store, writes, open,
    /** 让宿主写入失败：true 全部失败，或按要写入的值判断。 */
    failWrites(value: boolean | ((enabled: boolean) => boolean)) { failWrite = typeof value === 'function' ? value : () => value; },
    async connect(runtime: any) {
      server = server || await modelServer();
      await runtime.configureProvider({ baseUrl: server.baseUrl, model: 'fixture' });
      await runtime.probeProvider();
    },
    approvals() {
      const db = new Database(path.join(dataRoot, 'a9-state.db'), { readonly: true });
      try {
        return (db.prepare("SELECT payload_json FROM a9_events WHERE event_type = 'approval_required' ORDER BY id").all() as any[])
          .map(row => JSON.parse(row.payload_json).data);
      } finally { db.close(); }
    },
    async close() {
      try { for (const runtime of runtimes) await runtime.shutdown(); }
      finally {
        if (server) await server.close();
        for (const db of databases) if (db.open) db.close();
      }
    },
  };
}

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

describe('ADR-0410 real runtime: full access is saved per workspace', () => {
  it('turning full access on in one workspace leaves another workspace on request approval', async () => {
    const host = hostFixture();
    try {
      const a = host.open('工作区 A');
      const b = host.open('工作区 B');
      expect(a.runtime.setMode('full_access', { autoApprove: true })).toEqual({ ok: true, mode: 'full_access', autoApprove: true });
      expect(b.runtime.setMode('full_access')).toEqual({ ok: true, mode: 'full_access', autoApprove: false });
      expect(a.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', modeScope: 'workspace', autoApprove: true });
      expect(b.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', modeScope: 'workspace', autoApprove: false });
      expect([host.store.enabled(a.key), host.store.enabled(b.key)]).toEqual([true, false]);
      // A 在权限模式保存之后才写入开启；B 选请求审批，只写入一次收紧。
      expect(host.writes).toEqual([[a.key, true], [b.key, false]]);
    } finally { await host.close(); }
  });

  it('runs a permanent delete without waiting in workspace A while workspace B, sharing the file, still asks', async () => {
    const host = hostFixture();
    try {
      const a = host.open('工作区 A');
      const b = host.open('工作区 B');
      a.runtime.setMode('full_access', { autoApprove: true });
      b.runtime.setMode('full_access');
      await host.connect(a.runtime);
      await host.connect(b.runtime);

      expect(await a.runtime.submitTurn('清理旧日志')).toMatchObject({ ok: true });
      await until(() => ['completed', 'completed_with_warnings'].includes(a.runtime.getSnapshot().agentStatus), 'A_NOT_COMPLETED');
      expect(fs.existsSync(path.join(a.workspaceRoot, 'old.log'))).toBe(false);

      await b.runtime.submitTurn('清理旧日志');
      await until(() => Boolean(b.runtime.getSnapshot().pendingApproval), 'B_NOT_WAITING');
      expect(b.runtime.getSnapshot().pendingApproval).toMatchObject({ toolName: 'delete' });
      expect(fs.existsSync(path.join(b.workspaceRoot, 'old.log'))).toBe(true);
      expect(host.approvals().map(item => [item.toolName, item.autoApproved === true])).toEqual([['delete', true], ['delete', false]]);

      // 只在请求审批与完全访问之间切换不受进行中审批限制，但不会追认已经在等的这一步。
      expect(b.runtime.setMode('full_access', { autoApprove: true })).toEqual({ ok: true, mode: 'full_access', autoApprove: true });
      expect(b.runtime.getSnapshot()).toMatchObject({ autoApprove: true, pendingApproval: { toolName: 'delete' } });
      expect(fs.existsSync(path.join(b.workspaceRoot, 'old.log'))).toBe(true);
      // 改权限模式仍被进行中的审批挡住，也不会先清掉完全访问。
      expect(codeOf(() => b.runtime.setMode('read_only'))).toBe('A9_MODE_CHANGE_BLOCKED_ACTIVE_TURN');
      expect(host.store.enabled(b.key)).toBe(true);
      expect(b.runtime.setMode('full_access', { autoApprove: false })).toEqual({ ok: true, mode: 'full_access', autoApprove: false });
      expect(host.store.enabled(b.key)).toBe(false);
      expect(host.store.enabled(a.key)).toBe(true);
    } finally { await host.close(); }
  });

  it('reopening a workspace restores its choice from the shared file', async () => {
    const host = hostFixture();
    try {
      const first = host.open('工作区 A');
      first.runtime.setMode('full_access', { autoApprove: true });
      await first.runtime.shutdown();
      const again = host.open('工作区 A');
      expect(again.key).toBe(first.key);
      expect(again.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
      const reloaded = createAutoApproveStore({ dataRoot: host.dataRoot });
      expect(reloaded.enabled(first.key)).toBe(true);
    } finally { await host.close(); }
  });
});

describe('ADR-0410 real runtime: save order tightens first and loosens last', () => {
  it('choosing read-only analysis clears full access before saving the mode', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access', { autoApprove: true });
      host.writes.length = 0;
      expect(w.runtime.setMode('read_only')).toEqual({ ok: true, mode: 'read_only', autoApprove: false });
      expect(host.writes).toEqual([[w.key, false]]);
      expect(host.store.enabled(w.key)).toBe(false);
      // 回到请求审批不会让旧的完全访问复活。
      expect(w.runtime.setMode('full_access')).toEqual({ ok: true, mode: 'full_access', autoApprove: false });
      expect(host.store.enabled(w.key)).toBe(false);
    } finally { await host.close(); }
  });

  it('a stale flag left in the file never applies to read-only analysis and is cleared by the next mode change', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('read_only');
      host.store.set(w.key, true);
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'read_only', autoApprove: false });
      expect(w.runtime.setMode('full_access')).toEqual({ ok: true, mode: 'full_access', autoApprove: false });
      expect(host.store.enabled(w.key)).toBe(false);
    } finally { await host.close(); }
  });

  it('if clearing fails, nothing changes: the mode stays and full access stays on', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access', { autoApprove: true });
      host.failWrites(true);
      const error = errorOf(() => w.runtime.setMode('read_only'));
      expect(error.code).toBe('A9_AUTO_APPROVE_SAVE_FAILED');
      expect(error.message).toBe('A9_AUTO_APPROVE_SAVE_FAILED: 完全访问没有关闭，权限未改（EACCES）');
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
      const flagOnly = errorOf(() => w.runtime.setMode('full_access', { autoApprove: false }));
      expect(flagOnly.message).toBe('A9_AUTO_APPROVE_SAVE_FAILED: 完全访问没有关闭，权限未改（EACCES）');
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
    } finally { await host.close(); }
  });

  it('if opening fails after the mode saved, the error says the workspace is now on request approval', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('read_only');
      host.writes.length = 0;
      // 只让“开启”失败：权限模式已经保存，所以报错要说明现在是请求审批。
      host.failWrites(enabled => enabled);
      const error = errorOf(() => w.runtime.setMode('full_access', { autoApprove: true }));
      expect(error.message).toBe('A9_AUTO_APPROVE_SAVE_FAILED: 权限已改为请求审批，完全访问没有开启（EACCES）');
      expect(host.writes).toEqual([[w.key, true]]);
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      const flagOnly = errorOf(() => w.runtime.setMode('full_access', { autoApprove: true }));
      expect(flagOnly.message).toBe('A9_AUTO_APPROVE_SAVE_FAILED: 完全访问没有开启，权限仍为请求审批（EACCES）');
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
    } finally { await host.close(); }
  });

  it('12-09 P2: if the mode file is not saved after full access was cleared, the error says it is now request approval', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access', { autoApprove: true });
      // 让权限文件写不进去：同名目录挡住原子改名。
      const modeFile = path.join(host.dataRoot, 'workspace-modes', `ws-${w.key.slice('workspace:'.length)}.json`);
      expect(fs.existsSync(modeFile)).toBe(true);
      fs.rmSync(modeFile);
      fs.mkdirSync(path.join(modeFile, 'block'), { recursive: true });
      const error = errorOf(() => w.runtime.setMode('read_only'));
      expect(error.code).toBe('A9_MODE_SAVE_FAILED');
      expect(error.message).toBe('A9_MODE_SAVE_FAILED: 权限没有改为只读分析；完全访问已关闭，现在是请求审批（EISDIR）');
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      expect(host.store.enabled(w.key)).toBe(false);
      // 原本就是请求审批时没有“已生效的一半”，保留原始错误。
      expect(codeOf(() => w.runtime.setMode('read_only'))).toBe('EISDIR');
    } finally { await host.close(); }
  });

  it('12-09 P2: a write-slot refusal comes before anything is cleared', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access');
      await host.connect(w.runtime);
      // 第一个对话停在等待批准，占着写槽位；新对话因此以只读并行创建（对话级权限）。
      await w.runtime.submitTurn('清理旧日志');
      await until(() => Boolean(w.runtime.getSnapshot().pendingApproval), 'FIRST_NOT_WAITING');
      const created = w.runtime.createConversation();
      expect(created).toMatchObject({ modeOverride: 'read_only', parallelReadOnly: true });
      host.writes.length = 0;
      expect(codeOf(() => w.runtime.setMode('full_access'))).toBe('A9_WRITE_SLOT_BUSY');
      expect(host.writes).toEqual([]);
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'read_only', modeScope: 'conversation' });
    } finally { await host.close(); }
  });

  it('validates the flag and never pairs full access with read-only analysis', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access');
      host.writes.length = 0;
      expect(codeOf(() => w.runtime.setMode('read_only', { autoApprove: true }))).toBe('A9_MODE_INVALID');
      expect(codeOf(() => w.runtime.setMode('full_access', { autoApprove: 'yes' }))).toBe('A9_PAYLOAD_INVALID');
      expect(host.writes).toEqual([]);
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
    } finally { await host.close(); }
  });

  it('a host without the settings file can still clear but refuses to turn full access on', async () => {
    const root = tempDir('a9-410-nostore-');
    const workspaceRoot = path.join(root, 'w');
    fs.mkdirSync(workspaceRoot);
    const databases: any[] = [];
    const runtime = createA9AgentRuntime({ workspaceRoot, dataRoot: path.join(root, 'data'),
      openDatabase: (file: string, options: any) => { const db = new Database(file, options); databases.push(db); return db; } });
    try {
      expect(runtime.setMode('full_access')).toEqual({ ok: true, mode: 'full_access', autoApprove: false });
      expect(codeOf(() => runtime.setMode('full_access', { autoApprove: true }))).toBe('A9_AUTO_APPROVE_UNAVAILABLE');
      expect(runtime.getSnapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
    } finally {
      await runtime.shutdown();
      for (const db of databases) if (db.open) db.close();
    }
  });
});

describe('ADR-0410 real runtime: a conversation with its own mode keeps its own full access', () => {
  it('does not inherit the workspace choice, and clearing it leaves the workspace alone', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access', { autoApprove: true });
      const firstId = w.runtime.getSnapshot().activeConversationId;
      const created = w.runtime.createConversation({ mode: 'full_access' });
      const conversationKey = `conversation:${sha(created.conversationId)}`;
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', modeScope: 'conversation', autoApprove: false });

      expect(w.runtime.setMode('full_access', { autoApprove: true })).toEqual({ ok: true, mode: 'full_access', autoApprove: true });
      expect([host.store.enabled(conversationKey), host.store.enabled(w.key)]).toEqual([true, true]);

      expect(w.runtime.setMode('read_only')).toEqual({ ok: true, mode: 'read_only', autoApprove: false });
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'read_only', modeScope: 'conversation' });
      expect([host.store.enabled(conversationKey), host.store.enabled(w.key)]).toEqual([false, true]);

      w.runtime.activateConversation(firstId);
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', modeScope: 'workspace', autoApprove: true });
    } finally { await host.close(); }
  });

  it('the agent in a conversation with its own mode still asks even though its workspace has full access', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('full_access', { autoApprove: true });
      await host.connect(w.runtime);
      w.runtime.createConversation({ mode: 'full_access' });
      expect(w.runtime.getSnapshot()).toMatchObject({ mode: 'full_access', modeScope: 'conversation', autoApprove: false });
      await w.runtime.submitTurn('清理旧日志');
      await until(() => Boolean(w.runtime.getSnapshot().pendingApproval), 'CONVERSATION_NOT_WAITING');
      expect(w.runtime.getSnapshot().pendingApproval).toMatchObject({ toolName: 'delete' });
      expect(fs.existsSync(path.join(w.workspaceRoot, 'old.log'))).toBe(true);
      expect(host.approvals().map(item => item.autoApproved === true)).toEqual([false]);
    } finally { await host.close(); }
  });
});

describe('ADR-0410 host key helper', () => {
  it('computes exactly the conversation key the runtime writes', async () => {
    const host = hostFixture();
    try {
      const w = host.open('工作区');
      w.runtime.setMode('read_only');
      const created = w.runtime.createConversation({ mode: 'full_access' });
      expect(w.runtime.setMode('full_access', { autoApprove: true })).toEqual({ ok: true, mode: 'full_access', autoApprove: true });
      expect(w.runtime.getSnapshot()).toMatchObject({ modeScope: 'conversation', autoApprove: true });
      expect(host.store.enabled(conversationAutoApproveScopeFor(created.conversationId))).toBe(true);
      expect(() => conversationAutoApproveScopeFor('')).toThrow(expect.objectContaining({ code: 'A9_CONVERSATION_INVALID' }));
    } finally { await host.close(); }
  });

  it('computes exactly the key the runtime writes', async () => {
    const host = hostFixture();
    try {
      const w = host.open('中文 工作区');
      w.runtime.setMode('full_access', { autoApprove: true });
      expect(workspaceAutoApproveScopeFor(w.workspaceRoot)).toBe(w.key);
      expect(host.store.enabled(workspaceAutoApproveScopeFor(w.workspaceRoot))).toBe(true);
    } finally { await host.close(); }
  });

  it('main.js hands the registry the same settings file, key helper and diagnostic log', () => {
    const main = fs.readFileSync(path.join(__dirname, '../../product/main.js'), 'utf8');
    const registry = main.slice(main.indexOf('const a9Workspaces = createA9WorkspaceRegistry({'), main.indexOf('// F1：未选择工作区时的结构化哨兵'));
    expect(registry).toContain('scopeFor: workspaceRoot => getA9AgentRuntimeModule().workspaceAutoApproveScopeFor(workspaceRoot),');
    expect(registry).toContain('conversationScopeFor: conversationId => getA9AgentRuntimeModule().conversationAutoApproveScopeFor(conversationId),');
    expect(registry).toContain('enabled: scope => getA9AutoApproveStore().enabled(scope),');
    expect(registry).toContain('set: (scope, enabled) => getA9AutoApproveStore().set(scope, enabled),');
    expect(registry).toContain("diagnosticsLog.record('a9-auto-approve-diagnostic'");
  });
});

/** 真实 registry + Runtime + SQLite + IPC，接线与 main.js 相同（12-09 审查 P1）。 */
function registryFixture() {
  const root = fs.realpathSync(tempDir('a9-410-registry-'));
  const documents = path.join(root, '我的 文档');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(documents);
  const store = createAutoApproveStore({ dataRoot });
  const databases: any[] = [];
  const diagnostics: any[] = [];
  let failSet: (scope: string, enabled: boolean) => boolean = () => false;
  let failCommit = false;
  let chosen: string | null = null;
  const attachments = createAttachmentStore({ stagingRoot: path.join(root, 'staging') });
  const set = (scope: string, enabled: boolean) => {
    if (failSet(scope, enabled)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return store.set(scope, enabled);
  };
  const options = {
    dataRoot,
    openDatabase: (file: string, flags: any) => { const db = new Database(file, flags); databases.push(db); return db; },
    isAutoApproveEnabled: (scope: string) => store.enabled(scope),
    setAutoApprove: set,
  };
  const registry = createA9WorkspaceRegistry({
    getDocumentsPath: () => documents, now: () => new Date(2026, 11, 9, 12), normalizeConversationTitle,
    // 可注入“改名或关联提交失败”（数据库事务失败），用来验证提交前清除的完全访问会放回。
    openPersistence: () => {
      const outcome = openA9RuntimePersistence(options);
      if (!outcome || !outcome.manager) return outcome;
      const original = outcome.manager.changeWorkdir.bind(outcome.manager);
      outcome.manager.changeWorkdir = (...args: any[]) => {
        if (failCommit) throw Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' });
        return original(...args);
      };
      return outcome;
    },
    createRuntime: (workspaceRoot: string, host: any) => createA9AgentRuntime({ ...options, ...host, workspaceRoot, ownerId: `main-${process.pid}` }),
    autoApprove: {
      scopeFor: workspaceAutoApproveScopeFor, conversationScopeFor: conversationAutoApproveScopeFor,
      enabled: (scope: string) => store.enabled(scope), set, diagnostic: (entry: any) => diagnostics.push(entry),
    },
  });
  const handler = createA9ProductRequestHandler({ workspaceRegistry: registry, isValidRendererSender: () => true,
    getA9Runtime: () => registry.getActive()?.runtime, chooseWorkspace: async () => chosen, getAttachmentStore: () => attachments });
  const active = () => registry.getActive();
  const scope = () => ({ workspaceId: active().workspaceId, conversationId: active().runtime.getSnapshot().activeConversationId });
  const call = (action: string, payload: any, target: any = scope()) =>
    handler({}, { schemaVersion: 9, action: `a9.${action}`, payload, ...(target ? { scope: target } : {}) });
  return {
    root, documents, store, diagnostics, registry, call, active, scope, handler, attachments,
    get database() { return databases[0]; },
    failSet(value: (scope: string, enabled: boolean) => boolean) { failSet = value; },
    failCommit(value: boolean) { failCommit = value; },
    afterShutdown(work: () => void) {
      const runtime = active().runtime;
      const shutdown = runtime.shutdown.bind(runtime);
      runtime.shutdown = async (...args: any[]) => {
        const result = await shutdown(...args);
        runtime.shutdown = shutdown;
        work();
        return result;
      };
    },
    choose(value: string) { chosen = value; },
    /** 普通“打开目录”：系统对话框选中 dir。 */
    async openFolder(dir: string) {
      fs.mkdirSync(dir, { recursive: true });
      chosen = dir;
      return call('workspace.activate', { chooseDirectory: true }, null);
    },
    async switchTo(target: { workspaceId: string; conversationId: string }) {
      return call('workspace.activate', { workspaceId: target.workspaceId, conversationId: target.conversationId }, null);
    },
    /** 对话在 SQLite 里保存的元数据（只读连接）。 */
    metadata(conversationId: string) {
      const db = new Database(path.join(dataRoot, 'a9-state.db'), { readonly: true });
      try { return JSON.parse((db.prepare('SELECT metadata_json FROM a9_sessions WHERE session_id = ?').get(conversationId) as any).metadata_json); }
      finally { db.close(); }
    },
    /** 与渲染进程一样以请求审批（full_access）新建默认目录对话，并让目录落盘。 */
    async start(prompt: string) {
      const result = await call('workdir.start', { prompt, mode: 'full_access' }, null);
      if (result.scope) active().runtime.ensureWorkdir();
      return result;
    },
    snapshot: () => active().runtime.getSnapshot(),
    async close() {
      try { await registry.shutdown(); }
      finally { for (const db of databases) if (db.open) db.close(); }
    },
  };
}

describe('ADR-0410 / 12-09 P1: full access follows default directories, never a reused path', () => {
  it('a new default conversation on a path freed by a rename starts on request approval', async () => {
    const f = registryFixture();
    try {
      const first = await f.start('告警日志分析');
      const firstRoot = f.active().workspaceRoot;
      expect(await f.call('mode.set', { mode: 'full_access', autoApprove: true })).toMatchObject({ ok: true, autoApprove: true });
      expect((await f.call('workdir.rename', { name: '改名后' })).ok).toBe(true);

      await f.start('告警日志分析');
      expect(f.active().workspaceRoot).toBe(firstRoot);
      expect(f.snapshot().activeConversationId).not.toBe(first.scope.conversationId);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      expect(f.store.enabled(workspaceAutoApproveScopeFor(firstRoot))).toBe(false);
    } finally { await f.close(); }
  });

  it('renaming carries full access to the new path and clears the old one', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const oldRoot = f.active().workspaceRoot;
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const renamed = await f.call('workdir.rename', { name: '周报 终稿' });
      expect(renamed.ok).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', modeScope: 'workspace', autoApprove: true });
      expect(f.store.enabled(workspaceAutoApproveScopeFor(oldRoot))).toBe(false);
      expect(f.store.enabled(workspaceAutoApproveScopeFor(renamed.workdir.path))).toBe(true);
      expect(f.diagnostics).toEqual([]);
    } finally { await f.close(); }
  });

  it('renaming onto a name used before does not hand its leftover full access to the renamed directory', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const leftover = path.join(path.dirname(f.active().workspaceRoot), '旧名字');
      f.store.set(workspaceAutoApproveScopeFor(leftover), true);
      const renamed = await f.call('workdir.rename', { name: '旧名字' });
      expect(renamed.ok).toBe(true);
      expect(renamed.workdir.path).toBe(leftover);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      expect(f.store.enabled(workspaceAutoApproveScopeFor(leftover))).toBe(false);
    } finally { await f.close(); }
  });

  it('linking to an existing folder clears the old default directory and uses the folder\'s own setting', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const oldRoot = f.active().workspaceRoot;
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const target = path.join(f.root, '已有项目');
      fs.mkdirSync(target);
      f.choose(target);
      const linked = await f.call('workdir.link', {});
      expect(linked.ok).toBe(true);
      expect(f.active().workspaceRoot).toBe(target);
      expect(f.snapshot().autoApprove).toBe(false);
      expect(f.store.enabled(workspaceAutoApproveScopeFor(oldRoot))).toBe(false);
    } finally { await f.close(); }
  });

  it('refuses to create the conversation when the leftover flag cannot be cleared', async () => {
    const f = registryFixture();
    try {
      f.failSet((_scope, enabled) => enabled === false);
      const refused = await f.call('workdir.start', { prompt: '告警日志分析', mode: 'full_access' }, null);
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED' } });
      expect(refused.error.message).toContain('新对话没有创建');
      expect(f.registry.getActive()).toBeFalsy();
      expect(f.registry.directory()).toEqual([]);
      expect(fs.readdirSync(f.documents).flatMap(dir => fs.readdirSync(path.join(f.documents, dir)))).toEqual([]);
    } finally { await f.close(); }
  });

  it('refuses a rename before touching anything when the target name\'s leftover flag cannot be cleared', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const before = f.scope();
      const oldRoot = f.active().workspaceRoot;
      const target = workspaceAutoApproveScopeFor(path.join(path.dirname(oldRoot), '新名字'));
      f.failSet(scope => scope === target);
      const refused = await f.call('workdir.rename', { name: '新名字' });
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED' } });
      expect(refused.error.message).toContain('目录没有改名');
      expect(fs.existsSync(oldRoot)).toBe(true);
      expect(f.scope()).toEqual(before);
    } finally { await f.close(); }
  });

  it('if carrying fails after the rename, the directory is on request approval and a diagnostic is recorded', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const oldRoot = f.active().workspaceRoot;
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      f.failSet((_scope, enabled) => enabled === true);
      const renamed = await f.call('workdir.rename', { name: '周报 终稿' });
      expect(renamed.ok).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      expect(f.store.enabled(workspaceAutoApproveScopeFor(oldRoot))).toBe(false);
      expect(f.diagnostics).toEqual([{ code: 'A9_AUTO_APPROVE_CARRY_FAILED', detail: 'write:EACCES' }]);
    } finally { await f.close(); }
  });
});

const workbenchSource = fs.readFileSync(path.join(__dirname, '../../product/renderer/a9-workbench.js'), 'utf8');
function workbenchSlice(start: string, end: string) {
  const from = workbenchSource.indexOf(start);
  const to = workbenchSource.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`workbench slice not found: ${start}`);
  return workbenchSource.slice(from, to);
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const errorCode = (response: any) => response && response.error && response.error.code;

describe('A9-83 round 2 / item 1: the old path is cleared before a rename or link takes effect', () => {
  it('a rename whose old-path clear fails is refused and nothing changes', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const before = f.scope();
      const oldRoot = f.active().workspaceRoot;
      const oldKey = workspaceAutoApproveScopeFor(oldRoot);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      f.failSet((scope, enabled) => scope === oldKey && enabled === false);
      const refused = await f.call('workdir.rename', { name: '周报 终稿' });
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED' } });
      expect(refused.error.message).toContain('目录没有改名');
      expect(fs.existsSync(oldRoot)).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(oldRoot), '周报 终稿'))).toBe(false);
      expect(f.scope()).toEqual(before);
      expect(f.store.enabled(oldKey)).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
    } finally { await f.close(); }
  });

  it('a link whose default-directory clear fails is refused and nothing changes', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const before = f.scope();
      const oldKey = workspaceAutoApproveScopeFor(f.active().workspaceRoot);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const target = path.join(f.root, '已有项目');
      fs.mkdirSync(target);
      f.choose(target);
      f.failSet((scope, enabled) => scope === oldKey && enabled === false);
      const refused = await f.call('workdir.link', {});
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED' } });
      expect(refused.error.message).toContain('没有关联到新目录');
      expect(f.scope()).toEqual(before);
      expect(f.store.enabled(oldKey)).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
    } finally { await f.close(); }
  });

  it('if the conversation\'s own flag cannot be cleared, the link is refused and the directory\'s full access is put back', async () => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const oldKey = workspaceAutoApproveScopeFor(f.active().workspaceRoot);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const target = path.join(f.root, '已有项目');
      fs.mkdirSync(target);
      f.choose(target);
      const conversationKey = conversationAutoApproveScopeFor(started.scope.conversationId);
      f.failSet((scope) => scope === conversationKey);
      const refused = await f.call('workdir.link', {});
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED' } });
      expect(f.store.enabled(oldKey)).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
    } finally { await f.close(); }
  });

  it('if the rename then fails, the cleared full access is put back; if that fails too, it stays on request approval with a diagnostic', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const before = f.scope();
      const oldRoot = f.active().workspaceRoot;
      const oldKey = workspaceAutoApproveScopeFor(oldRoot);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      f.failCommit(true);
      const refused = await f.call('workdir.rename', { name: '周报 终稿' });
      expect(errorCode(refused)).toBe('SQLITE_BUSY');
      expect(fs.existsSync(oldRoot)).toBe(true);
      expect(f.scope()).toEqual(before);
      expect(f.store.enabled(oldKey)).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
      expect(f.diagnostics).toEqual([]);

      f.failSet((scope, enabled) => scope === oldKey && enabled === true);
      expect(errorCode(await f.call('workdir.rename', { name: '周报 终稿' }))).toBe('SQLITE_BUSY');
      expect(f.store.enabled(oldKey)).toBe(false);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      expect(f.diagnostics).toEqual([{ code: 'A9_AUTO_APPROVE_RESTORE_FAILED', detail: 'restore:EACCES' }]);
    } finally { await f.close(); }
  });

  it('after a rename, the old path opened again with “打开目录” starts on request approval', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const oldRoot = f.active().workspaceRoot;
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      expect((await f.call('workdir.rename', { name: '周报 终稿' })).ok).toBe(true);
      expect((await f.openFolder(oldRoot)).ok).toBe(true);
      expect(f.active().workspaceRoot).toBe(oldRoot);
      expect(f.snapshot().autoApprove).toBe(false);
      expect(f.store.enabled(workspaceAutoApproveScopeFor(oldRoot))).toBe(false);
    } finally { await f.close(); }
  });

  it('after a link, the old default directory opened again with “打开目录” starts on request approval', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const oldRoot = f.active().workspaceRoot;
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const target = path.join(f.root, '已有项目');
      fs.mkdirSync(target);
      f.choose(target);
      expect((await f.call('workdir.link', {})).ok).toBe(true);
      expect((await f.openFolder(oldRoot)).ok).toBe(true);
      expect(f.active().workspaceRoot).toBe(oldRoot);
      expect(f.snapshot().autoApprove).toBe(false);
    } finally { await f.close(); }
  });
});

/** 默认目录对话 C 先关联到只读的普通目录 X（X 有自己的对话），在 X 里为 C 单独选完全访问（对话级）。 */
async function conversationWithOwnFullAccess(f: ReturnType<typeof registryFixture>) {
  const started = await f.start('整理周报');
  const conversationId = started.scope.conversationId;
  const home = { workspaceId: started.scope.workspaceId, conversationId };
  const x = path.join(f.root, '共享项目 X');
  expect((await f.openFolder(x)).ok).toBe(true);
  expect((await f.call('mode.set', { mode: 'read_only' })).ok).toBe(true);
  const xOwn = f.scope();
  expect((await f.switchTo(home)).ok).toBe(true);
  f.choose(x);
  expect((await f.call('workdir.link', {})).ok).toBe(true);
  expect(f.scope().conversationId).toBe(conversationId);
  expect((await f.call('mode.set', { mode: 'full_access', autoApprove: true })).ok).toBe(true);
  expect(f.snapshot()).toMatchObject({ mode: 'full_access', modeScope: 'conversation', autoApprove: true });
  expect(f.metadata(conversationId).modeOverride).toEqual({ version: 1, mode: 'full_access' });
  return { conversationId, x, xOwn, conversationKey: conversationAutoApproveScopeFor(conversationId) };
}

describe('A9-83 round 2 / item 2 (ADR-0411): a relinked conversation follows the target workspace', () => {
  it('its own full access does not reach a read-only target', async () => {
    const f = registryFixture();
    try {
      const c = await conversationWithOwnFullAccess(f);
      const y = path.join(f.root, '只读项目 Y');
      expect((await f.openFolder(y)).ok).toBe(true);
      expect((await f.call('mode.set', { mode: 'read_only' })).ok).toBe(true);
      expect((await f.switchTo({ workspaceId: c.xOwn.workspaceId, conversationId: c.conversationId })).ok).toBe(true);
      f.choose(y);
      expect((await f.call('workdir.link', {})).ok).toBe(true);
      expect(f.active().workspaceRoot).toBe(y);
      expect(f.scope().conversationId).toBe(c.conversationId);
      expect(f.snapshot()).toMatchObject({ mode: 'read_only', autoApprove: false });
      expect(f.metadata(c.conversationId)).not.toHaveProperty('modeOverride');
      expect(f.store.enabled(c.conversationKey)).toBe(false);
    } finally { await f.close(); }
  });

  it('in a target with full access it follows that workspace\'s choice', async () => {
    const f = registryFixture();
    try {
      const c = await conversationWithOwnFullAccess(f);
      const y = path.join(f.root, '完全访问项目 Y');
      expect((await f.openFolder(y)).ok).toBe(true);
      expect((await f.call('mode.set', { mode: 'full_access', autoApprove: true })).ok).toBe(true);
      expect((await f.switchTo({ workspaceId: c.xOwn.workspaceId, conversationId: c.conversationId })).ok).toBe(true);
      f.choose(y);
      expect((await f.call('workdir.link', {})).ok).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', modeScope: 'workspace', autoApprove: true });
      expect(f.metadata(c.conversationId)).not.toHaveProperty('modeOverride');
      expect(f.store.enabled(c.conversationKey)).toBe(false);
    } finally { await f.close(); }
  });

  it('if its own flag cannot be cleared, the relink is refused and the conversation keeps its setting', async () => {
    const f = registryFixture();
    try {
      const c = await conversationWithOwnFullAccess(f);
      const y = path.join(f.root, '只读项目 Y');
      fs.mkdirSync(y);
      f.choose(y);
      f.failSet((scope) => scope === c.conversationKey);
      const refused = await f.call('workdir.link', {});
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED' } });
      expect(f.active().workspaceRoot).toBe(c.x);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', modeScope: 'conversation', autoApprove: true });
      expect(f.metadata(c.conversationId).modeOverride).toEqual({ version: 1, mode: 'full_access' });
    } finally { await f.close(); }
  });
});

describe('A9-83 round 2 / item 3: relinking out of an ordinary workspace leaves its other conversations alone', () => {
  it('the ordinary workspace keeps full access for its own conversation', async () => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const home = { workspaceId: started.scope.workspaceId, conversationId: started.scope.conversationId };
      const x = path.join(f.root, '普通项目 X');
      expect((await f.openFolder(x)).ok).toBe(true);
      expect((await f.call('mode.set', { mode: 'full_access', autoApprove: true })).ok).toBe(true);
      const xOwn = f.scope();
      const xKey = workspaceAutoApproveScopeFor(x);
      expect((await f.switchTo(home)).ok).toBe(true);
      f.choose(x);
      expect((await f.call('workdir.link', {})).ok).toBe(true);
      const y = path.join(f.root, '项目 Y');
      fs.mkdirSync(y);
      f.choose(y);
      expect((await f.call('workdir.link', {})).ok).toBe(true);
      expect(f.store.enabled(xKey)).toBe(true);
      expect((await f.switchTo(xOwn)).ok).toBe(true);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: true });
    } finally { await f.close(); }
  });
});

describe('A9-83 L2 workdir authorization rollback', () => {
  it.each(['junction', 'directory'])('does not reauthorize a replacement %s after the original is moved during shutdown', async (replacement) => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const old = started.workdir.path;
      const oldKey = workspaceAutoApproveScopeFor(old);
      const original = path.join(path.dirname(old), '原目录另存');
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      f.afterShutdown(() => {
        expect(f.store.enabled(oldKey)).toBe(false);
        fs.renameSync(old, original);
        if (replacement === 'directory') fs.mkdirSync(old);
        else fs.symlinkSync(original, old, process.platform === 'win32' ? 'junction' : 'dir');
      });

      const refused = await f.call('workdir.rename', { name: '周报终稿' });
      expect(errorCode(refused)).toBe('A9_WORKDIR_IDENTITY_CHANGED');
      expect(f.store.enabled(oldKey)).toBe(false);
      expect(f.diagnostics).toEqual([{ code: 'A9_AUTO_APPROVE_RESTORE_FAILED', detail: 'restore:A9_WORKDIR_IDENTITY_CHANGED' }]);
      expect(fs.existsSync(original)).toBe(true);
      if (replacement === 'junction') {
        fs.unlinkSync(old);
        fs.mkdirSync(old);
      }
      expect((await f.openFolder(old)).scope).toEqual(started.scope);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
    } finally { await f.close(); }
  });

  it('does not restore the old grant when link reports an identity change even with an unchanged source folder', async () => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const oldKey = workspaceAutoApproveScopeFor(started.workdir.path);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const target = path.join(f.root, '目标');
      const moved = path.join(f.root, '另存目标');
      fs.mkdirSync(target);
      f.choose(target);
      f.afterShutdown(() => {
        fs.renameSync(target, moved);
        fs.symlinkSync(moved, target, process.platform === 'win32' ? 'junction' : 'dir');
      });

      expect(errorCode(await f.call('workdir.link', {}))).toBe('A9_WORKDIR_IDENTITY_CHANGED');
      expect(f.scope()).toEqual(started.scope);
      expect(f.store.enabled(oldKey)).toBe(false);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
      expect(f.diagnostics).toEqual([{ code: 'A9_AUTO_APPROVE_RESTORE_FAILED', detail: 'restore:A9_WORKDIR_IDENTITY_CHANGED' }]);
    } finally { await f.close(); }
  });

  it('does not restore a grant after the original SQLite active binding disappears', async () => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const old = started.workdir.path;
      const oldKey = workspaceAutoApproveScopeFor(old);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      const target = path.join(f.root, '目标');
      fs.mkdirSync(target);
      f.choose(target);
      f.afterShutdown(() => {
        const result = f.database.prepare('DELETE FROM a9_workspace_conversation_state WHERE active_session_id = ?')
          .run(started.scope.conversationId);
        expect(result.changes).toBe(1);
      });
      f.database.exec(`CREATE TEMP TRIGGER l2_link_abort BEFORE UPDATE OF workspace_path ON a9_sessions
        BEGIN SELECT RAISE(ABORT, 'fixture link aborted'); END`);

      expect(errorCode(await f.call('workdir.link', {}))).toBe('SQLITE_CONSTRAINT_TRIGGER');
      expect(f.store.enabled(oldKey)).toBe(false);
      expect(f.diagnostics).toEqual([{ code: 'A9_AUTO_APPROVE_RESTORE_FAILED', detail: 'restore:A9_WORKDIR_IDENTITY_CHANGED' }]);
      expect(f.snapshot()).toMatchObject({ mode: 'full_access', autoApprove: false });
    } finally { await f.close(); }
  });

  it.each(['source-clear', 'sqlite', 'target-restore'])('accounts for the target marker at the %s failure', async (stage) => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const old = started.workdir.path;
      const name = '周报终稿';
      const target = path.join(path.dirname(old), name);
      const oldKey = workspaceAutoApproveScopeFor(old);
      const targetKey = workspaceAutoApproveScopeFor(target);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      f.store.set(targetKey, true);
      const readBinding = () => f.database.prepare('SELECT workspace_path FROM a9_sessions WHERE session_id = ?').get(started.scope.conversationId);
      const bindingBefore = readBinding();
      if (stage === 'source-clear') {
        f.failSet((key, enabled) => key === oldKey && !enabled);
      } else {
        f.database.exec(`CREATE TEMP TRIGGER l2_rename_abort BEFORE UPDATE OF workspace_path ON a9_sessions
          BEGIN SELECT RAISE(ABORT, 'fixture rename aborted'); END`);
        if (stage === 'target-restore') f.failSet((key, enabled) => key === targetKey && enabled);
      }

      const result = await f.call('workdir.rename', { name });
      expect(errorCode(result)).toBe(stage === 'source-clear' ? 'A9_AUTO_APPROVE_SAVE_FAILED' : 'SQLITE_CONSTRAINT_TRIGGER');
      expect(readBinding()).toEqual(bindingBefore);
      expect(fs.existsSync(old)).toBe(true);
      expect(fs.existsSync(target)).toBe(false);
      expect(f.store.enabled(oldKey)).toBe(true);
      expect(f.store.enabled(targetKey)).toBe(stage !== 'target-restore');
      expect(f.diagnostics).toEqual(stage === 'target-restore'
        ? [{ code: 'A9_AUTO_APPROVE_RESTORE_FAILED', detail: 'restore:EACCES' }] : []);
    } finally { await f.close(); }
  });

  it('restores the original grant but leaves a now-occupied target name on request approval', async () => {
    const f = registryFixture();
    try {
      const started = await f.start('整理周报');
      const old = started.workdir.path;
      const name = '周报终稿';
      const target = path.join(path.dirname(old), name);
      const oldKey = workspaceAutoApproveScopeFor(old);
      const targetKey = workspaceAutoApproveScopeFor(target);
      await f.call('mode.set', { mode: 'full_access', autoApprove: true });
      f.store.set(targetKey, true);
      f.afterShutdown(() => fs.mkdirSync(target));

      expect(errorCode(await f.call('workdir.rename', { name }))).toBe('A9_WORKDIR_NAME_CONFLICT');
      expect(f.store.enabled(oldKey)).toBe(true);
      expect(f.store.enabled(targetKey)).toBe(false);
      expect(f.diagnostics).toEqual([{ code: 'A9_AUTO_APPROVE_RESTORE_FAILED', detail: 'restore:A9_WORKDIR_IDENTITY_CHANGED' }]);
    } finally { await f.close(); }
  });
});

describe('A9-83 round 2 / item 4: extra staging is released with the conversation it was added in', () => {
  // 渲染进程的真实释放代码，preload 换成直接调用真实 IPC 处理器（与 forScope 同样带上作用域）。
  const releaseCode = `${workbenchSlice('  // 宿主没有确认释放的暂存：', '  function pendingAttachments(')};${workbenchSlice('  /** 当前视图的工作区与对话', '  function removeComposerAttachment(')}`;
  function renderer(f: ReturnType<typeof registryFixture>, deliver = (reply: any) => reply) {
    const warnings: any[] = [];
    const context: any = {
      state: { snapshot: null }, Map, Promise,
      console: { warn: (...args: any[]) => warnings.push(args) },
      api: { a9: { forScope: (scope: any) => ({
        discardAttachment: async (id: string) => deliver(await f.handler({}, { schemaVersion: 9, action: 'a9.attachment.discard', payload: { id }, scope })),
      }) } },
    };
    require('vm').runInNewContext(`${releaseCode};this.discard = discardStagedAttachment; this.retry = retryUnreleasedAttachments;
      this.pending = () => [...unreleasedAttachments.keys()];`, context);
    return { context, warnings };
  }

  it('is released even after the view moved to a conversation with no workspace, which an unscoped request cannot do', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const sent = f.scope();
      const staged = await f.call('attachment.stage', { name: '第11个.txt', data: new Uint8Array([1, 2, 3]) });
      expect(staged.ok).toBe(true);
      expect(f.attachments.size()).toBe(1);
      // 修复前：按屏幕上的（空）作用域发出，宿主拒绝，暂存留下。
      expect(errorCode(await f.call('attachment.discard', { id: staged.attachment.id }, null))).toBe('A9_SCOPE_REQUIRED');
      expect(f.attachments.size()).toBe(1);
      // “不选目录，直接开始”只清空渲染进程的视图，宿主的活动对话不变：按发送时的作用域释放成功。
      const r = renderer(f);
      r.context.discard(staged.attachment.id, sent);
      await until(() => f.attachments.size() === 0, 'NOT_RELEASED');
      expect(r.context.pending()).toEqual([]);
    } finally { await f.close(); }
  });

  it('a release refused because another conversation is active is retried once that conversation is back', async () => {
    const f = registryFixture();
    try {
      await f.start('整理周报');
      const sent = f.scope();
      const staged = await f.call('attachment.stage', { name: '第11个.txt', data: new Uint8Array([1]) });
      expect((await f.openFolder(path.join(f.root, '另一个项目'))).ok).toBe(true);
      const r = renderer(f);
      r.context.discard(staged.attachment.id, sent);
      await until(() => r.context.pending().length === 1, 'NOT_RECORDED');
      expect(r.warnings).toEqual([['A9_ATTACHMENT_DISCARD_FAILED', 'A9_SCOPE_STALE']]);
      expect(f.attachments.size()).toBe(1);
      r.context.retry(f.scope());
      await settle();
      expect(f.attachments.size()).toBe(1);
      expect((await f.switchTo(sent)).ok).toBe(true);
      r.context.retry(sent);
      await until(() => f.attachments.size() === 0, 'NOT_RELEASED');
      expect(r.context.pending()).toEqual([]);
    } finally { await f.close(); }
  });

  it('A9-83 L2 a temporary EBUSY leaves the staged file tracked and the next release removes it', async () => {
    const f = registryFixture();
    const disk = require('fs') as typeof fs;
    const remove = disk.rmSync;
    const spy = jest.spyOn(disk, 'rmSync');
    try {
      await f.start('整理周报');
      const sent = f.scope();
      const staged = await f.call('attachment.stage', { name: '报告.txt', data: new Uint8Array([1]) });
      const folder = path.join(f.root, 'staging', staged.attachment.id);
      const file = path.join(folder, '报告.txt');
      let blocked = true;
      spy.mockImplementation((p, options) => {
        if (p === folder && blocked) {
          blocked = false;
          throw Object.assign(new Error('fixture file busy'), { code: 'EBUSY' });
        }
        return remove(p, options);
      });
      const r = renderer(f);
      r.context.discard(staged.attachment.id, sent);
      await until(() => r.context.pending().length === 1, 'NOT_RECORDED');
      expect(r.warnings).toEqual([['A9_ATTACHMENT_DISCARD_FAILED', 'EBUSY']]);
      expect(f.attachments.size()).toBe(1);
      expect(fs.existsSync(file)).toBe(true);

      r.context.retry(sent);
      await settle();
      expect(f.attachments.size()).toBe(0);
      expect(fs.existsSync(file)).toBe(false);
      expect(r.context.pending()).toEqual([]);
    } finally { spy.mockRestore(); await f.close(); }
  });

  it('A9-83 L2 retries a stale release when the original snapshot arrived before its reply', async () => {
    const f = registryFixture();
    let resumeReply!: () => void;
    const holdReply = new Promise<void>(resolve => { resumeReply = resolve; });
    try {
      await f.start('整理周报');
      const sent = f.scope();
      const staged = await f.call('attachment.stage', { name: '报告.txt', data: new Uint8Array([1]) });
      expect((await f.openFolder(path.join(f.root, '另一个项目'))).ok).toBe(true);
      const replies: any[] = [];
      const r = renderer(f, async (reply) => {
        replies.push(reply);
        if (replies.length === 1) await holdReply;
        return reply;
      });
      r.context.state.snapshot = { scope: f.scope() };
      r.context.discard(staged.attachment.id, sent);
      await until(() => replies.length === 1, 'HOST_DID_NOT_REPLY');
      expect(errorCode(replies[0])).toBe('A9_SCOPE_STALE');
      expect((await f.switchTo(sent)).ok).toBe(true);
      r.context.state.snapshot = { scope: sent };
      r.context.retry(sent);
      expect(r.context.pending()).toEqual([]);

      resumeReply();
      await settle();
      expect(replies[1]).toEqual({ ok: true, removed: true });
      expect(f.attachments.size()).toBe(0);
      expect(r.context.pending()).toEqual([]);
    } finally { resumeReply(); await f.close(); }
  });
});
