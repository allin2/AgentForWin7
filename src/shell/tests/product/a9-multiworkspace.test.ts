/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as vm from 'vm';
import Database from 'better-sqlite3';
const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const { createA9WorkspaceRegistry } = require('../../product/a9-workspace-registry');
const { createA9ProductRequestHandler } = require('../../product/a9-product-ipc');
const { A9WorkspaceService } = require('../../../workspace/dist');

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('MULTIWORKSPACE_CONDITION_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/** Short canonical fixture parent. Paired-transfer recovery candidates add about
 * 150-180 characters below each workspace root (UUID Turn ids), so a long CI
 * TMPDIR must not push legitimate fixtures past the unchanged 240-character Win7
 * guard. realpathSync.native also expands Windows 8.3 components (RUNNER~1). */
function shortTempBase(): string {
  const realTmp = fs.realpathSync.native(os.tmpdir());
  if (realTmp.length <= 40) return realTmp;
  if (process.platform !== 'win32') return fs.realpathSync.native('/tmp');
  const runnerTemp = process.env.RUNNER_TEMP ? fs.realpathSync.native(process.env.RUNNER_TEMP) : '';
  return runnerTemp && runnerTemp.length < realTmp.length ? runnerTemp : realTmp;
}

async function fixture(options: { officeRoute?: (request: any) => any; holdAfterFirstToolFor?: string } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a9-52-')));
  const a = path.join(root, 'A 中文'), b = path.join(root, 'B space');
  fs.mkdirSync(a); fs.mkdirSync(b);
  for (const workspace of [a, b]) fs.writeFileSync(path.join(workspace, 'note.txt'), 'preserved', 'utf8');
  const held = new Map<string, http.ServerResponse>();
  const sockets = new Set<any>(); const databases: any[] = [];
  const requests: any[] = [];
  let probeRequests = 0;
  let persistence: any;
  const send = (res: http.ServerResponse, delta: any, reason = 'stop') => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  };
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const data = JSON.parse(body);
      if (data.tools?.[0]?.function?.name === 'probe_test_echo') {
        probeRequests += 1;
        send(res, { tool_calls: [{ index: 0, id: 'probe', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } }] }, 'tool_calls'); return;
      }
      requests.push(data);
      if (options.officeRoute) {
        const delta = options.officeRoute(data);
        send(res, delta, delta.tool_calls ? 'tool_calls' : 'stop'); return;
      }
      const prompt = data.messages.filter((m: any) => m.role === 'user').pop().content;
      const lastUser = data.messages.map((m: any) => m.role).lastIndexOf('user');
      const toolResults = data.messages.slice(lastUser + 1).filter((m: any) => m.role === 'tool');
      if (!toolResults.length || (options.holdAfterFirstToolFor === prompt && toolResults.length === 1)) held.set(prompt, res);
      else send(res, { content: 'done' });
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  let selected = a;
  const registry = createA9WorkspaceRegistry({ createRuntime: (workspaceRoot: string, hostOptions: any) => createA9AgentRuntime({
    ...hostOptions, workspaceRoot, dataRoot: path.join(root, 'data'), ownerId: `main-${process.pid}`,
    openPersistence: (values: any, open: any) => {
      const outcome = hostOptions.openPersistence(values, open);
      persistence = outcome.manager;
      return outcome;
    },
    openDatabase: (file: string, options: any) => { const db = new Database(file, options); databases.push(db); return db; },
  }) });
  const handler = createA9ProductRequestHandler({ workspaceRegistry: registry, isValidRendererSender: (e: any) => e.trusted !== false,
    getA9Runtime: () => registry.getActive()?.runtime || registry.activate(selected).runtime,
    selectWorkspace: async (workspace: string) => { selected = workspace; }, chooseWorkspace: async () => null });
  const call = (action: string, payload: any = {}, scope?: any, schemaVersion = 9) => handler({}, { schemaVersion, action, payload, ...(scope ? { scope } : {}) });
  const scope = () => { const entry = registry.getActive(); return { workspaceId: entry.workspaceId, conversationId: entry.runtime.getSnapshot({ conversationPage: true }).activeConversationId }; };
  async function close() {
    try { await registry.shutdown(); }
    finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const db of databases) if (db.open) db.close();
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  }
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const ra = registry.activate(a).runtime; ra.setMode('full_access');
    await registry.configureProvider(ra, { baseUrl: `http://127.0.0.1:${(server.address() as any).port}`, model: 'fixture', apiKey: 'MEMORY_ONLY_SENTINEL' });
  } catch (error) { await close(); throw error; }
  return { root, a, b, registry, held, requests, databases, persistence, call, scope, close,
    get probeRequests() { return probeRequests; },
    toolNames(prompt: string) {
      return requests.find(data => data.messages.filter((m: any) => m.role === 'user').pop().content === prompt)
        ?.tools.map((tool: any) => tool.function.name);
    },
    release(prompt: string, tool?: string, target = 'result.txt') {
      const res = held.get(prompt)!; held.delete(prompt);
      if (tool === 'delete') send(res, { tool_calls: [{ index: 0, id: `delete-${prompt}`, function: { name: 'delete', arguments: '{"path":"note.txt","permanent":true}' } }] }, 'tool_calls');
      else if (tool === 'write' || tool === 'read') send(res, { tool_calls: [{ index: 0, id: `${tool}-${prompt}`, function: {
        name: tool, arguments: JSON.stringify({ path: target, ...(tool === 'write' ? { content: prompt } : {}) }),
      } }] }, 'tool_calls');
      else send(res, { content: `${prompt} done` });
    },
  };
}

async function leaveQuestionForRestart(f: Awaited<ReturnType<typeof fixture>>) {
  const first = f.scope();
  const { runtime } = f.registry.getActive();
  runtime.createConversation();
  const second = f.scope();
  runtime.activateConversation(first.conversationId);
  await f.registry.close(first.workspaceId);
  const fact = { schemaVersion: 1, conversationId: second.conversationId, workspace: f.a, taskId: 'cold-task',
    turnId: 'cold-turn', questionId: 'cold-question', revision: 1, callId: 'ask', prompt: 'Which file?', options: [] };
  f.persistence.upsertTask(fact.taskId, fact.conversationId, 'interrupted');
  f.persistence.upsertTurn(fact.turnId, fact.taskId, fact.conversationId, 'interrupted');
  f.persistence.upsertRun(`run-${fact.turnId}`, fact.turnId, fact.conversationId, 'interrupted');
  f.persistence.recordQuestionPending(f.a, fact);
  return { first, second, fact };
}

describe('A9-52 real SQLite/runtime multiworkspace isolation', () => {
  it('supplements only the active scoped turn through IPC and discards its obsolete model reply', async () => {
    const f = await fixture();
    try {
      const scope = f.scope();
      const running = f.call('a9.turn.submit', { prompt: 'old plan' }, scope);
      await until(() => f.held.has('old plan'));
      const snapshot = () => f.registry.getActive().runtime.getSnapshot({ conversationPage: true });
      const turnId = snapshot().steering.activeTurnId;
      expect(turnId).toEqual(expect.any(String));
      const payload = { turnId, text: '只写 revised.txt' };
      expect(await f.call('a9.turn.steer', payload, undefined)).toMatchObject({ ok: false, error: { code: 'A9_SCOPE_REQUIRED' } });
      expect(await f.call('a9.turn.steer', { ...payload, turnId: 'another-turn' }, scope))
        .toMatchObject({ ok: false, error: { code: 'A9_STEERING_TURN_STALE' } });
      expect(await f.call('a9.turn.steer', payload, { ...scope, conversationId: 'another-conversation' }))
        .toMatchObject({ ok: false, error: { code: 'A9_SCOPE_STALE' } });
      expect(await f.call('a9.turn.steer', payload, scope)).toEqual({ ok: true });
      expect(snapshot().steering).toMatchObject({ activeTurnId: turnId, status: 'pending' });
      expect(await f.call('a9.turn.steer', payload, scope))
        .toMatchObject({ ok: false, error: { code: 'A9_STEERING_PENDING' } });
      f.release('old plan', 'write', 'obsolete.txt');
      const supplemented = () => [...f.held.keys()].find(prompt => prompt.includes('只写 revised.txt'));
      await until(() => Boolean(supplemented()));
      expect(snapshot().steering).toMatchObject({ activeTurnId: turnId, status: 'applied', step: 2 });
      f.release(supplemented()!, 'write', 'revised.txt');
      expect(await running).toMatchObject({ ok: true, result: { turnId, toolCallsExecuted: 1 } });
      expect(fs.existsSync(path.join(f.a, 'obsolete.txt'))).toBe(false);
      expect(fs.readFileSync(path.join(f.a, 'revised.txt'), 'utf8')).toContain('只写 revised.txt');
      expect(snapshot().timeline.filter((event: any) => event.type === 'turn_started')).toHaveLength(1);
      expect(snapshot().timeline).toContainEqual(expect.objectContaining({
        type: 'turn_steering_applied', turnId, data: { schemaVersion: 1, step: 2, content: '只写 revised.txt', meteredChars: payload.text.length },
      }));
    } finally { await f.close(); }
  });

  it.each(['stop', 'audit failure'])('does not apply a waiting supplement after %s', async mode => {
    const f = await fixture();
    try {
      const scope = f.scope();
      const running = f.call('a9.turn.submit', { prompt: 'held before supplement' }, scope);
      await until(() => f.held.has('held before supplement'));
      const snapshot = () => f.registry.getActive().runtime.getSnapshot({ conversationPage: true });
      expect(await f.call('a9.turn.steer', { turnId: snapshot().steering.activeTurnId, text: 'new direction' }, scope)).toEqual({ ok: true });
      if (mode === 'stop') {
        await f.call('a9.turn.stop', {}, scope);
      } else {
        const record = f.persistence.recordToolEvent.bind(f.persistence);
        jest.spyOn(f.persistence, 'recordToolEvent').mockImplementation((...params: any[]) => {
          if (params[2] === 'turn_steering_applied') throw new Error('injected audit failure');
          return record(...params);
        });
        f.release('held before supplement', 'write');
      }
      const result = await running;
      if (mode === 'stop') expect(result).toMatchObject({ result: { outcome: 'cancelled' } });
      else expect(result).toMatchObject({ ok: false, error: { code: 'A9_AUDIT_PERSISTENCE_FAILED' } });
      expect(f.requests).toHaveLength(1);
      expect(snapshot().steering).toMatchObject({ activeTurnId: null, status: 'not_applied' });
      expect(fs.existsSync(path.join(f.a, 'result.txt'))).toBe(false);
    } finally { await f.close(); }
  });

  it('stops the old plan when SQLite rejects the pending supplement audit', async () => {
    const f = await fixture();
    try {
      const scope = f.scope();
      const running = f.call('a9.turn.submit', { prompt: 'pending audit must commit' }, scope);
      await until(() => f.held.has('pending audit must commit'));
      const runtime = f.registry.getActive().runtime;
      const turnId = runtime.getSnapshot().steering.activeTurnId;
      f.persistence.db.exec(`CREATE TRIGGER reject_steering_pending BEFORE INSERT ON a9_events
        WHEN NEW.event_type = 'turn_steering_pending' BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END;`);
      const receipt = await f.call('a9.turn.steer', { turnId, text: 'replace the old plan' }, scope);
      if (!f.held.get('pending audit must commit')?.destroyed) f.release('pending audit must commit', 'write', 'obsolete.txt');
      const settled = await running;

      const failure = { ok: false, error: { code: 'A9_AUDIT_PERSISTENCE_FAILED', failedEvent: 'turn_steering_pending' } };
      expect({ receipt, settled, obsoleteWritten: fs.existsSync(path.join(f.a, 'obsolete.txt')) })
        .toMatchObject({ receipt: failure, settled: failure, obsoleteWritten: false });
      expect(f.requests).toHaveLength(1);
      expect(runtime.getSnapshot().agentStatus).toBe('failed');
      expect(await f.call('a9.turn.submit', { prompt: 'must stay blocked' }, scope)).toMatchObject(failure);
    } finally { await f.close(); }
  });

  it('restores applied supplements in the original user turn after reopening the workspace', async () => {
    const f = await fixture();
    try {
      const scope = f.scope();
      const running = f.call('a9.turn.submit', { prompt: 'original goal' }, scope);
      await until(() => f.held.has('original goal'));
      const turnId = f.registry.getActive().runtime.getSnapshot().steering.activeTurnId;
      const revision = '后续按修订规则处理';
      expect(await f.call('a9.turn.steer', { turnId, text: revision }, scope)).toEqual({ ok: true });
      f.release('original goal');
      const supplemented = () => [...f.held.keys()].find(prompt => prompt.includes(revision));
      await until(() => Boolean(supplemented()));
      f.release(supplemented()!);
      expect(await running).toMatchObject({ ok: true, result: { outcome: 'completed' } });
      await f.registry.close(scope.workspaceId);
      const requestsBeforeReopen = f.requests.length;
      f.registry.activate(f.a);
      expect(f.requests).toHaveLength(requestsBeforeReopen);

      const next = f.call('a9.turn.submit', { prompt: 'use the rule again' }, f.scope());
      await until(() => f.held.has('use the rule again'));
      const messages = f.requests[f.requests.length - 1].messages.filter((message: any) => message.role === 'user');
      f.release('use the rule again'); await next;
      expect(messages).toHaveLength(2);
      expect(messages[0].content).toContain('original goal');
      expect(messages[0].content).toContain(revision);
      expect(messages[1].content).toBe('use the rule again');

      const runtime = f.registry.getActive().runtime;
      const before = runtime.getSnapshot().provider;
      await f.registry.configureProvider(runtime, { baseUrl: before.baseUrl + '/replacement', model: 'replacement', apiKey: 'NEW_ENDPOINT_KEY' });
      const moved = f.call('a9.turn.submit', { prompt: 'new endpoint first request' }, f.scope());
      await until(() => f.held.has('new endpoint first request'));
      const newMessages = f.requests[f.requests.length - 1].messages.filter((message: any) => message.role === 'user');
      f.release('new endpoint first request'); await moved;
      expect(newMessages.map((message: any) => message.content)).toEqual(['new endpoint first request']);
    } finally { await f.close(); }
  });

  it('resumes steering in the same turn after the approval decision commits', async () => {
    const f = await fixture({ holdAfterFirstToolFor: 'approval before revision' });
    try {
      const scope = f.scope();
      const runtime = f.registry.getActive().runtime;
      const first = f.call('a9.turn.submit', { prompt: 'approval before revision' }, scope);
      await until(() => f.held.has('approval before revision'));
      f.release('approval before revision', 'delete');
      const { result } = await first;
      expect(result.outcome).toBe('needs_approval');
      const { conversationId, taskId, turnId, approvalId, bindingDigest } = result.pendingApproval;
      const revision = 'preserve note.txt after approval';
      expect(await f.call('a9.turn.steer', { turnId, text: revision }, scope)).toMatchObject({ ok: false });
      const reply = { conversationId, taskId, turnId, approvalId, bindingDigest, decision: 'denied' };
      const resumed = f.call('a9.turn.resumeApproval', reply, scope);
      await until(() => f.held.has('approval before revision'));
      const target = runtime.getSnapshot().steering.activeTurnId;
      const accepted = await f.call('a9.turn.steer', { turnId, text: revision }, scope);
      expect(await f.call('a9.turn.resumeApproval', reply, scope))
        .toMatchObject({ ok: false, error: { code: 'A9_APPROVAL_DECISION_IN_PROGRESS' } });
      f.release('approval before revision', 'write', 'obsolete.txt');
      if (accepted.ok) {
        const supplemented = () => [...f.held.keys()].find(prompt => prompt.includes(revision));
        await until(() => Boolean(supplemented()));
        f.release(supplemented()!, 'read', 'note.txt');
      }
      const settled = await resumed;
      expect({ target, accepted, obsoleteWritten: fs.existsSync(path.join(f.a, 'obsolete.txt')) })
        .toEqual({ target: turnId, accepted: { ok: true }, obsoleteWritten: false });
      expect(settled).toMatchObject({ ok: true, result: { turnId, outcome: 'completed' } });
      expect(fs.readFileSync(path.join(f.a, 'note.txt'), 'utf8')).toBe('preserved');
    } finally { await f.close(); }
  });

  it('keeps A active when opening B, overlaps requests and stops A without cancelling B', async () => {
    const f = await fixture();
    try {
      const ra = f.registry.getActive().runtime, scopeA = f.scope();
      const requestA = f.call('a9.turn.submit', { prompt: 'A' }, scopeA);
      await until(() => f.held.has('A'));
      ra.saveDraft('private A');
      ra.updateQueue({ conversationId: scopeA.conversationId, operation: 'add', text: 'A queued' });
      const rb = f.registry.activate(f.b).runtime; rb.setMode('full_access');
      expect(f.databases).toHaveLength(1);
      expect(f.databases[0].prepare("SELECT status FROM a9_tasks WHERE session_id=?").get(scopeA.conversationId).status).toBe('active');
      expect(rb.getSnapshot().provider.apiKey.source).toBe('memory');
      expect(JSON.stringify(rb.getSnapshot())).not.toContain('MEMORY_ONLY_SENTINEL');
      const requestB = f.call('a9.turn.submit', { prompt: 'B' }, f.scope());
      await until(() => f.held.has('B'));
      expect(f.registry.accounting().activeRequests).toBe(2);
      expect(ra.getSnapshot().queue.paused).toBe(false);
      await expect(f.registry.configureProvider(rb, {})).rejects.toMatchObject({ code: 'A9_PROVIDER_RECONFIGURE_BUSY' });
      const stale = await f.call('a9.turn.stop', {}, scopeA);
      expect(stale.error.code).toBe('A9_SCOPE_STALE');
      expect(ra.getSnapshot().agentStatus).toBe('running');
      f.registry.activate(f.a);
      expect((await f.call('a9.turn.stop', {}, scopeA)).ok).toBe(true);
      await requestA;
      expect(rb.getSnapshot().agentStatus).toBe('running');
      f.registry.activate(f.b); f.release('B', 'write');
      expect((await requestB).ok).toBe(true);
      expect(fs.readFileSync(path.join(f.b, 'result.txt'), 'utf8')).toBe('B');
      expect(fs.existsSync(path.join(f.a, 'result.txt'))).toBe(false);
      expect(ra.getSnapshot().draft.text).toBe('private A');
      expect(ra.getSnapshot().queue).toMatchObject({ paused: true, items: [{ text: 'A queued' }] });
      expect(f.registry.accounting().reportedTokens).toBeNull();
    } finally { await f.close(); }
  });

  it('keeps A approval pending while B runs, rejects wrong target, and denies without side effects', async () => {
    const f = await fixture();
    try {
      const ra = f.registry.getActive().runtime, scopeA = f.scope();
      const requestA = f.call('a9.turn.submit', { prompt: 'approval A' }, scopeA);
      await until(() => f.held.has('approval A')); f.release('approval A', 'delete');
      const response = await requestA;
      expect(response.result.outcome).toBe('needs_approval');
      const pending = response.result.pendingApproval;
      const rb = f.registry.activate(f.b).runtime; rb.setMode('read_only');
      const wrong = await f.call('a9.turn.resumeApproval', { ...pending, decision: 'approved' }, scopeA);
      expect(wrong.error.code).toBe('A9_SCOPE_STALE');
      const requestB = f.call('a9.turn.submit', { prompt: 'B' }, f.scope());
      await until(() => f.held.has('B')); f.release('B'); await requestB;
      expect(ra.getSnapshot().pendingApproval.approvalId).toBe(pending.approvalId);
      f.registry.activate(f.a);
      const denied = await f.call('a9.turn.resumeApproval', { conversationId: pending.conversationId, taskId: pending.taskId,
        turnId: pending.turnId, approvalId: pending.approvalId, bindingDigest: pending.bindingDigest, decision: 'denied' }, scopeA);
      expect(denied.ok).toBe(true);
      expect(fs.existsSync(path.join(f.a, 'note.txt'))).toBe(true);
      expect(fs.existsSync(path.join(f.b, 'note.txt'))).toBe(true);
    } finally { await f.close(); }
  });

  it('allows same-workspace switching during a task and returning to its running conversation without interruption', async () => {
    const f = await fixture();
    try {
      const aEntry = f.registry.getActive(); const first = f.scope();
      aEntry.runtime.createConversation(); const second = f.scope();
      const running = f.call('a9.turn.submit', { prompt: 'A' }, second);
      await until(() => f.held.has('A'));
      // A9-71：切回同目录的空闲会话允许（写槽位仍由 running 会话持有）。
      const back = await f.call('a9.workspace.activate', { workspaceId: first.workspaceId, conversationId: first.conversationId });
      expect(back.ok).toBe(true);
      f.registry.activate(f.b);
      // 再切回正在运行的会话，不打断 A。
      const allowed = await f.call('a9.workspace.activate', { workspaceId: second.workspaceId, conversationId: second.conversationId });
      expect(allowed.ok).toBe(true);
      f.release('A'); await running;
      expect(f.registry.getActive().runtime.getSnapshot().activeConversationId).toBe(second.conversationId);
    } finally { await f.close(); }
  });

  it('rejects a second Full Access turn in the same workspace while the write slot is held', async () => {
    const f = await fixture();
    try {
      const aEntry = f.registry.getActive(); const first = f.scope();
      // 预先创建第二个 full_access 会话（无 override，沿用工作区默认）。
      aEntry.runtime.createConversation(); const second = f.scope();
      // 切回第一个会话，让它作为写轮次持有写槽位。
      expect(aEntry.runtime.activateConversation(first.conversationId).ok).toBe(true);
      const running = f.call('a9.turn.submit', { prompt: 'A' }, first);
      await until(() => f.held.has('A'));
      // 切到第二个会话（工作区默认 full_access），发送必须被显式拒绝（FR-02 单写合同）。
      expect(aEntry.runtime.activateConversation(second.conversationId).ok).toBe(true);
      const refused = await f.call('a9.turn.submit', { prompt: 'B' }, second);
      expect(refused.ok).toBe(false);
      expect(refused.error.code).toBe('A9_WRITE_SLOT_BUSY');
      expect(f.held.has('B')).toBe(false);
      f.release('A'); await running;
    } finally { await f.close(); }
  });

  it('persists a turn to the executing conversation even while the foreground switches (FR-01 identity binding)', async () => {
    const f = await fixture();
    try {
      const aEntry = f.registry.getActive(); const first = f.scope();
      aEntry.runtime.createConversation(); const second = f.scope();
      expect(aEntry.runtime.activateConversation(first.conversationId).ok).toBe(true);
      const running = f.call('a9.turn.submit', { prompt: 'A writes' }, first);
      await until(() => f.held.has('A writes'));
      // A 挂起期间把前台切到第二个会话：A 的执行事实必须仍绑定 first。
      expect(aEntry.runtime.activateConversation(second.conversationId).ok).toBe(true);
      f.release('A writes', 'write');
      const result = await running;
      expect(result.ok).toBe(true);
      const db = f.databases[0];
      const turns = db.prepare('SELECT session_id FROM a9_turns').all();
      const tasks = db.prepare("SELECT session_id FROM a9_tasks WHERE status='active'").all();
      const checkpoints = db.prepare('SELECT session_id FROM a9_checkpoints').all();
      expect(turns.every((row: any) => row.session_id === first.conversationId)).toBe(true);
      expect(tasks.every((row: any) => row.session_id === first.conversationId)).toBe(true);
      expect(checkpoints.every((row: any) => row.session_id === first.conversationId)).toBe(true);
      expect(fs.readFileSync(path.join(f.a, 'result.txt'), 'utf8')).toBe('A writes');
      expect(aEntry.runtime.getSnapshot({ conversationPage: true }).timeline).toEqual([]);
      aEntry.runtime.activateConversation(first.conversationId);
      const timeline = aEntry.runtime.getSnapshot({ conversationPage: true }).timeline;
      expect(timeline).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'turn_completed', turnId: result.result.turnId })]));
      expect(db.prepare("SELECT DISTINCT session_id FROM a9_events WHERE event_type='model_chunk' AND turn_id=?")
        .all(result.result.turnId)).toEqual([{ session_id: first.conversationId }]);
    } finally { await f.close(); }
  });

  it('A9-71 Q2 uses the saved mode for dispatch while a read-only sibling is running', async () => {
    const f = await fixture();
    try {
      const aEntry = f.registry.getActive(); const first = f.scope();
      // S1 先跑 A，占用写槽位。
      const running = f.call('a9.turn.submit', { prompt: 'A' }, first);
      await until(() => f.held.has('A'));
      // 写槽位占用时 + 新建对话直接建为 read_only 并行（Q1）。
      const parallel = aEntry.runtime.createConversation();
      expect(parallel.ok).toBe(true);
      expect(parallel.parallelReadOnly).toBe(true);
      const ro = f.scope();
      const refused = await f.call('a9.mode.set', { mode: 'full_access' }, ro);
      f.release('A'); await running;
      aEntry.runtime.createConversation({ mode: 'read_only' }); const peer = f.scope();
      const reading = f.call('a9.turn.submit', { prompt: 'peer reading' }, peer);
      await until(() => f.held.has('peer reading'));
      aEntry.runtime.activateConversation(ro.conversationId);
      await expect(f.registry.configureProvider(aEntry.runtime, {})).rejects.toMatchObject({ code: 'A9_PROVIDER_RECONFIGURE_BUSY' });
      const restored = await f.call('a9.mode.set', { mode: 'full_access' }, ro);
      expect(restored.ok).toBe(true);
      expect(refused).toMatchObject({ ok: false, error: { code: 'A9_WRITE_SLOT_BUSY' } });
      expect(aEntry.runtime.getSnapshot({ conversationPage: true }).mode).toBe('full_access');
      const writing = f.call('a9.turn.submit', { prompt: 'B writes' }, ro);
      await until(() => f.held.has('B writes'));
      const names = f.toolNames('B writes');
      f.release('B writes', 'write'); await writing;
      f.release('peer reading'); await reading;
      expect(names).toContain('write');
      expect(fs.readFileSync(path.join(f.a, 'result.txt'), 'utf8')).toBe('B writes');
    } finally { await f.close(); }
  });

  it('A9-71 promotes an idle inherited Read Only conversation while its peer reads (Q2)', async () => {
    const f = await fixture();
    try {
      const { runtime } = f.registry.getActive();
      const target = f.scope();
      runtime.setMode('read_only');
      runtime.createConversation();
      const peer = f.scope();
      const reading = f.call('a9.turn.submit', { prompt: 'inherited reader' }, peer);
      await until(() => f.held.has('inherited reader'));
      expect(await f.call('a9.mode.set', { mode: 'full_access' }, peer))
        .toMatchObject({ ok: false, error: { code: 'A9_MODE_CHANGE_BLOCKED_ACTIVE_TURN' } });
      runtime.activateConversation(target.conversationId);
      const inherited = runtime.getSnapshot({ conversationPage: true });
      expect(inherited.writeSlot).toBeUndefined();
      expect(await f.call('a9.mode.set', { mode: 'full_access' }, target)).toMatchObject({ ok: true, mode: 'full_access' });
      expect(inherited.modeScope).toBe('conversation');
      expect(f.toolNames('inherited reader')).not.toContain('write');
      expect(runtime.getSnapshot({ conversationPage: true }).conversations).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: peer.conversationId, activity: 'running', effectiveMode: 'read_only' }),
        expect.objectContaining({ sessionId: target.conversationId, modeOverride: 'full_access', effectiveMode: 'full_access' }),
      ]));
      const writing = f.call('a9.turn.submit', { prompt: 'promoted writer' }, target);
      await until(() => f.held.has('promoted writer'));
      f.release('promoted writer', 'write');
      expect(await writing).toMatchObject({ ok: true });
      f.release('inherited reader');
      expect(await reading).toMatchObject({ ok: true });
      expect(fs.readFileSync(path.join(f.a, 'result.txt'), 'utf8')).toBe('promoted writer');
      await f.registry.close(target.workspaceId);
      const reopened = f.registry.activate(f.a).runtime;
      expect(reopened.getSnapshot({ conversationPage: true })).toMatchObject({ mode: 'full_access', activeConversationId: target.conversationId });
      reopened.activateConversation(peer.conversationId);
      expect(reopened.getSnapshot({ conversationPage: true })).toMatchObject({ mode: 'read_only' });
    } finally { await f.close(); }
  });

  it('A9-71 binds a read-only turn to its own tools across an asynchronous history restore', async () => {
    const f = await fixture();
    const restore = gate(); const entered = gate();
    const scan = f.persistence.scanConversationFactsAsync.bind(f.persistence);
    const spy = jest.spyOn(f.persistence, 'scanConversationFactsAsync');
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      const writer = f.call('a9.turn.submit', { prompt: 'A running' }, a);
      await until(() => f.held.has('A running'));
      runtime.createConversation(); const b = f.scope();
      spy.mockImplementation(async (sessionId: any, options: any) => {
        if (sessionId === b.conversationId) { entered.release(); await restore.promise; }
        return scan(sessionId, options);
      });
      const reader = f.call('a9.turn.submit', { prompt: 'B attempts write' }, b);
      await entered.promise;
      runtime.activateConversation(a.conversationId);
      restore.release();
      let settled = false;
      void reader.then(() => { settled = true; });
      await until(() => settled || f.held.has('B attempts write'));
      const names = f.toolNames('B attempts write');
      if (f.held.has('B attempts write')) f.release('B attempts write', 'write');
      const response = await reader;
      expect(f.held.has('A running')).toBe(true);
      expect(fs.existsSync(path.join(f.a, 'result.txt'))).toBe(false);
      expect(response.ok).toBe(true);
      expect(names).toContain('read');
      expect(names).not.toContain('write');
      expect(names).not.toContain('shell');
      f.release('A running'); await writer;
    } finally { restore.release(); spy.mockRestore(); await f.close(); }
  });

  it('A9-71 persists a Full Access to Read Only override before rebuilding the cached loop', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      runtime.createConversation({ mode: 'full_access' }); const b = f.scope();
      const write = f.call('a9.turn.submit', { prompt: 'initial write' }, b);
      await until(() => f.held.has('initial write')); f.release('initial write', 'write'); await write;
      expect(await f.call('a9.mode.set', { mode: 'read_only' }, b)).toMatchObject({ ok: true });
      const mode = runtime.getSnapshot({ conversationPage: true }).mode;
      const read = f.call('a9.turn.submit', { prompt: 'rejected write' }, b);
      await until(() => f.held.has('rejected write')); f.release('rejected write', 'write'); await read;
      expect(f.persistence.getConversationModeOverride(b.conversationId)).toBe('read_only');
      expect(mode).toBe('read_only');
      expect(f.toolNames('rejected write')).toContain('read');
      expect(f.toolNames('rejected write')).not.toContain('write');
      expect(fs.readFileSync(path.join(f.a, 'result.txt'), 'utf8')).toBe('initial write');
    } finally { await f.close(); }
  });

  it('A9-71 a sibling read cannot replace the writer’s file-change baseline', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      const submitTool = async (prompt: string, tool: string, scope: any) => {
        const result = f.call('a9.turn.submit', { prompt }, scope);
        await until(() => f.held.has(prompt)); f.release(prompt, tool, 'note.txt');
        return result;
      };
      await submitTool('A reads before edit', 'read', a);
      fs.writeFileSync(path.join(f.a, 'note.txt'), 'user edit', 'utf8');
      runtime.createConversation({ mode: 'read_only' });
      await submitTool('B reads user edit', 'read', f.scope());
      runtime.activateConversation(a.conversationId);
      await submitTool('A attempts stale write', 'write', a);
      expect(fs.readFileSync(path.join(f.a, 'note.txt'), 'utf8')).toBe('user edit');
      expect(JSON.stringify(f.requests.find(data => data.messages.some((message: any) =>
        message.role === 'tool' && String(message.content).includes('BASELINE_DRIFT'))))).toContain('BASELINE_DRIFT');
    } finally { await f.close(); }
  });

  it('A9-71 binds approval responses, drafts, and inbox activity to their initiating conversation', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      const request = f.call('a9.turn.submit', { prompt: 'A approval' }, a);
      await until(() => f.held.has('A approval'));
      runtime.createConversation(); const b = f.scope();
      runtime.saveDraft('B unsent');
      const bInbox = f.persistence.getConversationInbox(b.conversationId);
      f.release('A approval', 'delete');
      const response = await request;
      const approval = response.result.pendingApproval;
      const task = f.databases[0].prepare('SELECT task_id FROM a9_tasks WHERE session_id=?').get(a.conversationId);
      expect(approval).toMatchObject({ conversationId: a.conversationId, taskId: task.task_id, turnId: response.result.turnId });
      expect(runtime.getSnapshot({ conversationPage: true })).toMatchObject({ activeConversationId: b.conversationId, draft: { text: 'B unsent' }, timeline: [] });
      expect(f.persistence.getConversationInbox(b.conversationId)).toEqual(bInbox);
      runtime.activateConversation(a.conversationId);
      const { conversationId, taskId, turnId, approvalId, bindingDigest } = approval;
      expect(await f.call('a9.turn.resumeApproval', { conversationId, taskId, turnId, approvalId, bindingDigest, decision: 'denied' }, a)).toMatchObject({ ok: true });
      expect(fs.readFileSync(path.join(f.a, 'note.txt'), 'utf8')).toBe('preserved');
    } finally { await f.close(); }
  });

  it('A9-71 dispatches a background queue without changing or restoring the foreground', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      const first = f.call('a9.turn.submit', { prompt: 'A first' }, a);
      await until(() => f.held.has('A first'));
      runtime.saveDraft('A unsent');
      runtime.updateQueue({ conversationId: a.conversationId, operation: 'add', text: 'A queued' });
      runtime.createConversation(); const b = f.scope();
      runtime.saveDraft('B unsent');
      f.release('A first'); await first;
      await until(() => f.held.has('A queued'));
      const foregroundWhileQueued = f.scope();
      runtime.createConversation({ mode: 'read_only' }); const c = f.scope();
      f.release('A queued');
      await until(() => f.databases[0].prepare("SELECT COUNT(*) n FROM a9_tasks WHERE session_id=? AND status='completed'")
        .get(a.conversationId).n === 2);
      expect(foregroundWhileQueued).toEqual(b);
      expect(f.scope()).toEqual(c);
      expect(f.persistence.getActiveConversationId(f.a)).toBe(c.conversationId);
      runtime.activateConversation(b.conversationId);
      expect(runtime.getSnapshot({ conversationPage: true }).draft.text).toBe('B unsent');
      runtime.activateConversation(a.conversationId);
      expect(runtime.getSnapshot({ conversationPage: true }).draft.text).toBe('A unsent');
    } finally { await f.close(); }
  });

  it('A9-71 blocks a recovered write behind another writer and persists an admitted continuation to its owner', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      runtime.createConversation(); const b = f.scope();
      const db = f.persistence;
      db.upsertTask('interrupted-a9-71', b.conversationId, 'interrupted');
      db.upsertTurn('old-turn-a9-71', 'interrupted-a9-71', b.conversationId, 'interrupted');
      db.recordModelEvent(b.conversationId, null, 'conversation.request', { taskId: 'interrupted-a9-71', requestPrompt: 'recover B' });
      const fact = db.getTaskRecovery(f.a, b.conversationId, 'interrupted-a9-71');
      const input = { conversationId: b.conversationId, taskId: fact.taskId, interruptedTurnId: fact.interruptedTurnId,
        recoveryRevision: fact.recoveryRevision };
      runtime.activateConversation(a.conversationId);
      const writer = f.call('a9.turn.submit', { prompt: 'A holds slot' }, a);
      await until(() => f.held.has('A holds slot'));
      runtime.activateConversation(b.conversationId);
      const request = () => f.call('a9.task.continue', input, b);
      const continuationPrompt = () => [...f.held.keys()].find(prompt => prompt.startsWith('用户主动请求继续原任务'));
      let settled = false;
      const blocked = request().then((value: any) => { settled = true; return value; });
      await until(() => settled || Boolean(continuationPrompt()));
      if (continuationPrompt()) f.release(continuationPrompt()!);
      expect(await blocked).toMatchObject({ ok: false, error: { code: 'A9_WRITE_SLOT_BUSY' } });
      f.release('A holds slot'); await writer;
      const continued = request();
      await until(() => Boolean(continuationPrompt()));
      runtime.activateConversation(a.conversationId);
      f.release(continuationPrompt()!);
      const response = await continued;
      expect(response).toMatchObject({ ok: true, result: { outcome: 'completed' } });
      const id = response.result.turnId;
      expect(db.getCheckpoint(id).sessionId).toBe(b.conversationId);
      expect(db.db.prepare('SELECT session_id FROM a9_turns WHERE turn_id=?').get(id)).toEqual({ session_id: b.conversationId });
      expect(db.db.prepare('SELECT DISTINCT session_id FROM a9_events WHERE turn_id=?').all(id)).toEqual([{ session_id: b.conversationId }]);
    } finally { await f.close(); }
  });

  it.each(['undoTurn', 'undoFile'])('A9-71 %s holds the write slot across async checkpoint validation', async action => {
    const f = await fixture();
    const reconcile = gate(); const entered = gate();
    const service = A9WorkspaceService.prototype;
    const original = service.reconcilePendingExternalBaseline;
    const spy = jest.spyOn(service, 'reconcilePendingExternalBaseline');
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      runtime.createConversation(); const b = f.scope();
      runtime.activateConversation(a.conversationId);
      const turn = f.call('a9.turn.submit', { prompt: 'A creates file' }, a);
      await until(() => f.held.has('A creates file')); f.release('A creates file', 'write');
      const { result: { turnId } } = await turn;
      spy.mockImplementation(async function (this: any, ...args: any[]) {
        entered.release(); await reconcile.promise;
        return original.apply(this, args);
      });
      const undo = f.call(`a9.checkpoint.${action}`, { turnId, ...(action === 'undoFile' ? { path: 'result.txt' } : {}) }, a);
      await entered.promise;
      runtime.activateConversation(b.conversationId);
      let settled = false;
      const other = f.call('a9.turn.submit', { prompt: 'B races with undo' }, b).then((value: any) => { settled = true; return value; });
      await until(() => settled || f.held.has('B races with undo'));
      if (f.held.has('B races with undo')) f.release('B races with undo');
      const denied = await other;
      reconcile.release();
      expect(denied).toMatchObject({ ok: false, error: { code: 'A9_WRITE_SLOT_BUSY' } });
      expect(await undo).toMatchObject({ ok: true, outcome: { errors: [], restored: [expect.stringContaining('result.txt')] } });
      expect(f.scope()).toEqual(b);
      expect(fs.existsSync(path.join(f.a, 'result.txt'))).toBe(false);
    } finally { reconcile.release(); spy.mockRestore(); await f.close(); }
  });

  it('A9-71 Read Only cannot use either checkpoint undo entry point to mutate files', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      const turn = f.call('a9.turn.submit', { prompt: 'preserve this file' }, a);
      await until(() => f.held.has('preserve this file')); f.release('preserve this file', 'write');
      const { result: { turnId } } = await turn;
      runtime.setMode('read_only');
      expect(await f.call('a9.checkpoint.undoFile', { turnId, path: 'result.txt' }, a))
        .toMatchObject({ ok: false, error: { code: 'A9_MODE_READ_ONLY' } });
      expect(await f.call('a9.checkpoint.undoTurn', { turnId }, a))
        .toMatchObject({ ok: false, error: { code: 'A9_MODE_READ_ONLY' } });
      expect(fs.readFileSync(path.join(f.a, 'result.txt'), 'utf8')).toBe('preserve this file');
    } finally { await f.close(); }
  });

  it('A9-71 leaves a recovered answer retryable while a different writer holds the slot', async () => {
    const f = await fixture();
    try {
      const a = f.scope();
      f.registry.getActive().runtime.createConversation();
      const b = f.scope();
      await f.registry.close(a.workspaceId);
      const store = f.persistence;
      const fact = { schemaVersion: 1, conversationId: b.conversationId, workspace: f.a, taskId: 'recovered-question-task',
        turnId: 'recovered-question-turn', questionId: 'recovered-question', revision: 1, callId: 'ask', prompt: 'Which file?', options: [] };
      store.upsertTask(fact.taskId, b.conversationId, 'interrupted');
      store.upsertTurn('earlier-question-turn', fact.taskId, b.conversationId, 'interrupted');
      store.upsertTurn(fact.turnId, fact.taskId, b.conversationId, 'interrupted');
      store.recordModelEvent(b.conversationId, null, 'conversation.request', { taskId: fact.taskId, requestPrompt: 'recover question' });
      store.recordQuestionPending(f.a, fact);
      // A9-77 P2-1: the earlier supplement was 5000 chars at admission and is stored redacted.
      const earlier = '先前补充 authorization: ***redacted***', latest = 'z'.repeat(8000);
      store.recordToolEvent(b.conversationId, 'earlier-question-turn', 'turn_steering_applied',
        { data: { schemaVersion: 1, step: 2, content: earlier, meteredChars: 5000 } });
      store.recordToolEvent(b.conversationId, fact.turnId, 'turn_steering_applied',
        { data: { schemaVersion: 1, step: 2, content: latest, meteredChars: 8000 } });
      const runtime = f.registry.activate(f.a).runtime;
      runtime.activateConversation(a.conversationId);
      const writer = f.call('a9.turn.submit', { prompt: 'A writer' }, a);
      await until(() => f.held.has('A writer'));
      runtime.activateConversation(b.conversationId);
      const reply = { conversationId: b.conversationId, questionId: fact.questionId, revision: 1, decision: 'answered', answer: 'note.txt' };
      expect(await f.call('a9.question.reply', reply, b)).toMatchObject({ ok: false, error: { code: 'A9_WRITE_SLOT_BUSY' } });
      expect(store.getPendingQuestion(f.a, b.conversationId)).toMatchObject({ questionId: fact.questionId });
      f.release('A writer'); await writer;
      const resumed = f.call('a9.question.reply', reply, b);
      const recoveryPrompt = () => [...f.held.keys()].find(prompt => prompt.startsWith('用户已回答重启前的问询'));
      await until(() => Boolean(recoveryPrompt()));
      expect(recoveryPrompt()).toContain(earlier);
      expect(recoveryPrompt()).toContain(latest);
      const steering = runtime.getSnapshot().steering;
      expect(steering).toMatchObject({ activeTurnId: expect.any(String), remainingChars: 3000 });
      expect(await f.call('a9.turn.steer', { turnId: steering.activeTurnId, text: 'w'.repeat(3001) }, b))
        .toMatchObject({ ok: false, error: { code: 'A9_STEERING_LIMIT' } });
      const fullRemaining = 'x'.repeat(3000);
      expect(await f.call('a9.turn.steer', { turnId: steering.activeTurnId, text: fullRemaining }, b)).toEqual({ ok: true });
      f.release(recoveryPrompt()!);
      const supplemented = () => [...f.held.keys()].find(prompt => prompt.includes(fullRemaining));
      await until(() => Boolean(supplemented()));
      runtime.activateConversation(a.conversationId);
      f.release(supplemented()!);
      const response = await resumed;
      expect(response.ok).toBe(true);
      expect(store.getCheckpoint(response.result.turnId)).toMatchObject({
        sessionId: b.conversationId, payload: { appliedSteering: [earlier, latest, fullRemaining] },
      });
      expect(store.getPendingQuestion(f.a, b.conversationId)).toBeNull();
    } finally { await f.close(); }
  });

  it('A9-71 blocks Provider changes for durable unanswered questions, including unopened workspaces', async () => {
    const f = await fixture();
    try {
      const { first, second, fact } = await leaveQuestionForRestart(f);
      const reader = f.registry.activate(f.b).runtime;
      const original = reader.getSnapshot({ conversationPage: true }).provider;
      const scope = f.scope();
      const probeRequests = f.probeRequests;
      const change = (suffix: string) => f.call('a9.provider.configure', { baseUrl: original.baseUrl + suffix,
        model: 'replacement', apiKey: 'NEW_KEY' }, scope);
      const nonresident = await change('/nonresident');
      const reopened = f.registry.activate(f.a).runtime;
      expect(reopened.getSnapshot({ conversationPage: true })).toMatchObject({ activeConversationId: first.conversationId,
        conversations: expect.arrayContaining([expect.objectContaining({ sessionId: second.conversationId, activity: 'waiting_input' })]) });
      f.registry.activate(f.b);
      const resident = await change('/resident');
      const busy = { ok: false, error: { code: 'A9_PROVIDER_RECONFIGURE_BUSY' } };
      expect([nonresident, resident]).toMatchObject([busy, busy]);
      expect(f.probeRequests).toBe(probeRequests);
      expect(f.requests).toHaveLength(0);
      expect(f.persistence.getPendingQuestion(f.a, second.conversationId)).toMatchObject({ questionId: fact.questionId });
      await f.registry.close(first.workspaceId);
      expect(await change('/after-close')).toMatchObject({ ok: true });
    } finally { await f.close(); }
  });

  it('A9-71 explicit close resolves unanswered questions in conversations never selected after restart', async () => {
    const f = await fixture();
    try {
      const { first, second, fact } = await leaveQuestionForRestart(f);
      const reopened = f.registry.activate(f.a).runtime;
      expect(f.scope()).toEqual(first);
      expect(reopened.getSnapshot({ conversationPage: true }).pendingQuestion).toBeUndefined();
      expect(await f.call('a9.workspace.close', { workspaceId: first.workspaceId, confirmed: true })).toMatchObject({ ok: true });
      expect(f.persistence.getPendingQuestion(f.a, second.conversationId)).toBeNull();
      expect(f.databases[0].prepare('SELECT status FROM a9_tasks WHERE task_id = ?').get(fact.taskId)).toEqual({ status: 'cancelled' });
      expect(f.persistence.getCheckpoint(fact.turnId)).toMatchObject({ sessionId: second.conversationId, payload: { outcome: 'cancelled' } });
      expect(f.requests).toHaveLength(0);
    } finally { await f.close(); }
  });

  it('A9-71 can retry a close that failed to persist the recovered question cancellation', async () => {
    const f = await fixture();
    try {
      const { first, second, fact } = await leaveQuestionForRestart(f);
      f.registry.activate(f.a);
      const checkpoint = jest.spyOn(f.persistence, 'saveCheckpoint').mockImplementationOnce(() => {
        throw Object.assign(new Error('fixture checkpoint write failed'), { code: 'A9_TEST_CHECKPOINT_WRITE_FAILURE' });
      });
      const close = () => f.call('a9.workspace.close', { workspaceId: first.workspaceId, confirmed: true });
      try {
        expect(await close()).toMatchObject({ ok: false, error: { code: 'A9_TEST_CHECKPOINT_WRITE_FAILURE' } });
      } finally { checkpoint.mockRestore(); }
      expect(f.registry.getActive().workspaceId).toBe(first.workspaceId);
      expect(f.persistence.getPendingQuestion(f.a, second.conversationId)).toMatchObject({ questionId: fact.questionId });
      expect(f.databases[0].prepare('SELECT status FROM a9_tasks WHERE task_id = ?').get(fact.taskId)).toEqual({ status: 'interrupted' });
      expect(await close()).toMatchObject({ ok: true });
      expect(f.persistence.getPendingQuestion(f.a, second.conversationId)).toBeNull();
      expect(f.persistence.getCheckpoint(fact.turnId)).toMatchObject({ sessionId: second.conversationId, payload: { outcome: 'cancelled' } });
    } finally { await f.close(); }
  });

  it('A9-71 closing a view without the workspace lock leaves another owner’s pending question intact', async () => {
    const f = await fixture();
    try {
      const { first, second, fact } = await leaveQuestionForRestart(f);
      const owner = 'other-window';
      expect(f.persistence.acquireWorkspaceLock(f.a, owner).acquired).toBe(true);
      try {
        const runtime = f.registry.activate(f.a).runtime;
        expect(runtime.getSnapshot({ conversationPage: true }).lock).toMatchObject({ held: false, holder: owner });
        expect(await f.call('a9.workspace.close', { workspaceId: first.workspaceId, confirmed: true })).toMatchObject({ ok: true });
        expect(f.persistence.getPendingQuestion(f.a, second.conversationId)).toMatchObject({ questionId: fact.questionId });
      } finally { f.persistence.releaseWorkspaceLock(f.a, owner); }
    } finally { await f.close(); }
  });

  it('A9-71 cross-workspace inbox and picker attribute activity to the running conversation only', async () => {
    const f = await fixture();
    try {
      const { runtime } = f.registry.getActive();
      const idle = f.scope();
      runtime.createConversation({ mode: 'read_only' });
      const reader = f.scope();
      const reading = f.call('a9.turn.submit', { prompt: 'reader in background workspace' }, reader);
      await until(() => f.held.has('reader in background workspace'));
      runtime.activateConversation(idle.conversationId);
      f.registry.activate(f.b);
      const workspaces = f.registry.directory();
      const workspace = workspaces.find((item: any) => item.workspaceId === idle.workspaceId);
      expect(workspace).toMatchObject({ status: 'running', activeConversationId: idle.conversationId });
      const snapshot = { scope: f.scope(), workspaceRoot: f.b, workspaces };
      const source = fs.readFileSync(path.resolve(__dirname, '../../product/renderer/a9-workbench.js'), 'utf8');
      const fragment = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end));
      const context: any = { state: { snapshot }, pathName: path.basename };
      vm.runInNewContext([
        fragment('  const LIVE_ACTIVITY', '  /** 徽标'),
        fragment('  function inboxConversations', '  function inboxTime'),
        fragment('  function workspaceSummary', '  function pickerOption'),
        'this.inbox = inboxConversations; this.summary = workspaceSummary;',
      ].join('\n'), context);
      expect(context.inbox(snapshot)).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: idle.conversationId, activity: 'idle' }),
        expect.objectContaining({ sessionId: reader.conversationId, activity: 'running' }),
      ]));
      expect(context.summary(workspace)).toEqual({ attention: 0, running: 1 });
      f.release('reader in background workspace'); await reading;
    } finally { await f.close(); }
  });

  it('A9-71 updates the Provider boundary of cached background conversations', async () => {
    const f = await fixture();
    try {
      const runtime = f.registry.getActive().runtime;
      const a = f.scope();
      const initial = f.call('a9.turn.submit', { prompt: 'A original endpoint' }, a);
      await until(() => f.held.has('A original endpoint'));
      f.release('A original endpoint'); await initial;
      runtime.createConversation({ mode: 'read_only' });
      const before = runtime.getSnapshot({ conversationPage: true }).provider;
      await f.registry.configureProvider(runtime, { baseUrl: before.baseUrl + '/replacement', model: 'replacement', apiKey: 'NEW_ENDPOINT_KEY' });
      runtime.activateConversation(a.conversationId);
      const after = f.call('a9.turn.submit', { prompt: 'A new endpoint' }, a);
      await until(() => f.held.has('A new endpoint'));
      const requests = f.requests.filter(data => data.model === 'replacement');
      f.release('A new endpoint'); await after;
      expect(requests).toHaveLength(1);
      expect(requests[0].messages.filter((item: any) => item.role === 'user').map((item: any) => item.content)).toEqual(['A new endpoint']);
    } finally { await f.close(); }
  });

  it('persists workspace directory, cancels picker without creating, and closes only the chosen runtime', async () => {
    const f = await fixture();
    try {
      const aEntry = f.registry.getActive();
      const before = aEntry.runtime.getSnapshot().conversations.length;
      expect(await f.call('a9.workspace.activate', { chooseDirectory: true, createConversation: true })).toEqual({ ok: false, cancelled: true });
      expect(aEntry.runtime.getSnapshot().conversations).toHaveLength(before);
      const bEntry = f.registry.activate(f.b); bEntry.runtime.setMode('read_only');
      const running = f.call('a9.turn.submit', { prompt: 'B' }, f.scope());
      await until(() => f.held.has('B'));
      expect((await f.call('a9.workspace.close', { workspaceId: aEntry.workspaceId, confirmed: true })).ok).toBe(true);
      expect(bEntry.runtime.getSnapshot().agentStatus).toBe('running');
      expect(f.registry.directory().find((item: any) => item.workspaceId === aEntry.workspaceId).opened).toBe(false);
      f.release('B'); await running;
      expect((await f.call('a9.workspace.list')).workspaces).toHaveLength(2);
      expect((await f.call('a9.turn.stop', {}, undefined, 8)).error.code).toBe('A9_SCOPE_REQUIRED');
      expect((await f.call('a9.turn.stop', {}, { ...f.scope(), conversationId: 'old' })).error.code).toBe('A9_SCOPE_STALE');
    } finally { await f.close(); }
  });

  it('reuses aliases and rejects nested roots and linked worktrees sharing Git metadata', async () => {
    const f = await fixture();
    try {
      const alias = path.join(f.root, 'alias'); fs.symlinkSync(f.a, alias, 'dir');
      expect(f.registry.activate(alias).workspaceId).toBe(f.registry.activate(f.a).workspaceId);
      const nested = path.join(f.a, 'nested'); fs.mkdirSync(nested);
      expect(() => f.registry.activate(nested)).toThrow('重叠');
      fs.mkdirSync(path.join(f.a, '.git'));
      const linkedGit = path.join(f.a, '.git', 'worktrees', 'B'); fs.mkdirSync(linkedGit, { recursive: true });
      fs.writeFileSync(path.join(linkedGit, 'commondir'), '../..', 'utf8');
      fs.writeFileSync(path.join(f.b, '.git'), `gitdir: ${linkedGit}`, 'utf8');
      expect(() => f.registry.activate(f.b)).toThrow('Git');
    } finally { await f.close(); }
  });

  it('shares successful and failed global provider updates; fresh workspaces inherit current memory secrets', async () => {
    const f = await fixture();
    try {
      const ra = f.registry.getActive().runtime;
      const rb = f.registry.activate(f.b).runtime;
      const values = { baseUrl: ra.getSnapshot().provider.baseUrl, model: 'new-fixture', apiKey: 'ROTATED_MEMORY' };
      expect((await f.registry.configureProvider(rb, values)).ok).toBe(true);
      expect(ra.getSnapshot().provider.model).toBe('new-fixture');
      const c = path.join(f.root, 'C'); fs.mkdirSync(c);
      const rc = f.registry.activate(c).runtime;
      expect(rc.getSnapshot().provider.model).toBe('new-fixture');
      expect(rc.getSnapshot().provider.apiKey.source).toBe('memory');
      expect(JSON.stringify(f.registry.directory())).not.toContain('ROTATED_MEMORY');
    } finally { await f.close(); }
  });

  it('enforces the model cap globally without sending a fourth request, then recovers capacity', async () => {
    const f = await fixture();
    try {
      const ra = f.registry.getActive().runtime;
      const aRequest = ra.submitTurn('A'); await until(() => f.held.has('A'));
      const rb = f.registry.activate(f.b).runtime; rb.setMode('read_only');
      const bRequest = rb.submitTurn('B'); await until(() => f.held.has('B'));
      const c = path.join(f.root, 'C'); fs.mkdirSync(c);
      const rc = f.registry.activate(c).runtime; rc.setMode('read_only');
      const cRequest = rc.submitTurn('C'); await until(() => f.held.has('C'));
      // A9-71 Q3：全应用在途模型请求上限放宽至 3 路；第 4 路被显式拒绝。
      const d = path.join(f.root, 'D'); fs.mkdirSync(d);
      const rd = f.registry.activate(d).runtime; rd.setMode('read_only');
      const refused = await rd.submitTurn('D');
      expect(refused.result.outcome).toBe('failed');
      expect(f.held.has('D')).toBe(false);
      expect(f.registry.accounting().activeRequests).toBe(3);
      f.release('A'); await aRequest;
      const dRequest = rd.submitTurn('D retry'); await until(() => f.held.has('D retry'));
      f.release('D retry'); f.release('C'); f.release('B'); await Promise.all([bRequest, cRequest, dRequest]);
      expect(f.registry.accounting().activeRequests).toBe(0);
    } finally { await f.close(); }
  });

  it('continues the original FIFO while a different workspace is selected and active', async () => {
    const f = await fixture();
    try {
      const a = f.registry.getActive(), conversationId = a.runtime.getSnapshot().activeConversationId;
      const requestA = a.runtime.submitTurn('A'); await until(() => f.held.has('A'));
      a.runtime.updateQueue({ conversationId, operation: 'add', text: 'A second' });
      a.runtime.updateQueue({ conversationId, operation: 'add', text: 'A third' });
      const b = f.registry.activate(f.b); b.runtime.setMode('read_only');
      const requestB = b.runtime.submitTurn('B'); await until(() => f.held.has('B'));
      f.release('A'); await requestA; await until(() => f.held.has('A second'));
      expect(f.registry.getActive().workspaceId).toBe(b.workspaceId);
      f.release('A second'); await until(() => f.held.has('A third'));
      f.release('A third'); f.release('B'); await requestB;
      await until(() => !a.runtime.getSnapshot().queue.items.length && a.runtime.getSnapshot().agentStatus === 'completed');
      expect(f.requests.map((r: any) => r.messages.filter((m: any) => m.role === 'user').pop().content)).toEqual(['A', 'B', 'A second', 'A third']);
    } finally { await f.close(); }
  });

  it('explicit close revokes pending approval and releases only its own lock without replay', async () => {
    const f = await fixture();
    try {
      const a = f.registry.getActive(), original = a.runtime.getSnapshot().activeConversationId;
      const request = a.runtime.submitTurn('approval A');
      await until(() => f.held.has('approval A')); f.release('approval A', 'delete');
      expect((await request).result.outcome).toBe('needs_approval');
      f.registry.activate(f.b);
      await f.registry.close(a.workspaceId);
      expect(f.databases[0].prepare("SELECT COUNT(*) n FROM a9_tasks WHERE session_id=? AND status='active'").get(original).n).toBe(0);
      expect(f.databases[0].prepare("SELECT COUNT(*) n FROM a9_approvals WHERE session_id=? AND decision='pending'").get(original).n).toBe(0);
      const restored = f.registry.activate(f.a).runtime.getSnapshot();
      expect(restored.pendingApproval).toBeUndefined();
      expect(restored.queue.paused).toBe(true);
      expect(fs.readFileSync(path.join(f.a, 'note.txt'), 'utf8')).toBe('preserved');
    } finally { await f.close(); }
  });
});

describe('A9-52 scoped IPC with A9-49 restricted runtimes', () => {
  const id = 'a'.repeat(64);
  function handlerFor(status: string) {
    const calls: string[] = [];
    const runtime = { status, getSnapshot: () => ({ schemaVersion: 1, status }),
      async submitTurn() { calls.push('submit'); return { ok: false, error: { code: 'RESTRICTED_OWN_REFUSAL' } }; } };
    const registry = { getActive: () => ({ workspaceId: id, runtime }), directory: () => [], accounting: () => ({}),
      resolve: () => { throw Object.assign(new Error('A9_SCOPE_STALE'), { code: 'A9_SCOPE_STALE' }); } };
    const handler = createA9ProductRequestHandler({ workspaceRegistry: registry, isValidRendererSender: () => true, getA9Runtime: () => runtime });
    const submit = (scope: any) => handler({}, { schemaVersion: 9, action: 'a9.turn.submit', payload: { prompt: 'x' }, scope });
    return { calls, submit, snapshot: () => handler({}, { schemaVersion: 9, action: 'a9.snapshot.get', payload: {} }) };
  }

  it('routes the workspace-only snapshot scope of a restricted runtime to its own refusal', async () => {
    for (const status of ['electron_sqlite_unavailable', 'diagnostics', 'schema_refused']) {
      const env = handlerFor(status);
      const snapshot = await env.snapshot();
      expect(snapshot.snapshot.scope).toEqual({ workspaceId: id, conversationId: undefined });
      expect(await env.submit({ workspaceId: id })).toEqual({ ok: false, error: { code: 'RESTRICTED_OWN_REFUSAL' } });
      expect(env.calls).toEqual(['submit']);
    }
  });

  it('keeps rejecting workspace-only, foreign or widened scopes outside restricted runtimes', async () => {
    const ready = handlerFor('ready');
    expect((await ready.submit({ workspaceId: id })).error.code).toBe('A9_SCOPE_INVALID');
    const restricted = handlerFor('diagnostics');
    expect((await restricted.submit({ workspaceId: 'b'.repeat(64) })).error.code).toBe('A9_SCOPE_INVALID');
    expect((await restricted.submit({ workspaceId: id, extra: true })).error.code).toBe('A9_SCOPE_INVALID');
    expect([...ready.calls, ...restricted.calls]).toEqual([]);
  });
});

describe('A9-53 Windows workspace casing on reopen', () => {
  const { displayCasing } = require('../../product/a9-workspace-registry');
  it('restores on-disk casing for a lowercased persisted Windows path only', () => {
    const disk = 'C:\\A9-DEV\\run\\x\\B space';
    expect(displayCasing(disk.toLowerCase(), 'win32', () => disk)).toBe(disk);
    // A native path that differs beyond casing (subst drive, short name) keeps the existing identity.
    expect(displayCasing('s:\\b space', 'win32', () => 'D:\\Real\\B space')).toBe('s:\\b space');
    expect(displayCasing('c:\\b space', 'win32', () => { throw new Error('EPERM'); })).toBe('c:\\b space');
    expect(displayCasing('/tmp/b space', 'darwin', () => '/private/tmp/b space')).toBe('/tmp/b space');
  });
});


describe('A9-70 registered paired transfer product chain', () => {
  it('requires fresh approvals, protects the idle target, restarts and undoes exact bytes in two registered roots', async () => {
    let targetId = '', sourceId = '', transferId = '';
    const f = await fixture({ officeRoute(data) {
      const lastUser = data.messages.map((m: any) => m.role).lastIndexOf('user');
      const prompt = data.messages[lastUser].content;
      const tools = data.messages.slice(lastUser + 1).filter((m: any) => m.role === 'tool');
      const call = (name: string, request: any) => ({ tool_calls: [{ index: 0, id: 'office-' + tools.length,
        function: { name, arguments: JSON.stringify({ request: JSON.stringify(request) }) } }] });
      if (!tools.length) return prompt === 'paired move'
        ? call('transfer_plan', { source: 'note.txt', destination: '来自 A.txt', targetWorkspaceId: targetId })
        : call('transfer_undo_plan', { transferId, sourceWorkspaceId: sourceId, targetWorkspaceId: targetId });
      let result: any; try { result = JSON.parse(tools[tools.length - 1].content); } catch (_) { return { content: 'tool failed' }; }
      if (result.planId) return call(prompt === 'paired move' ? 'transfer_execute' : 'transfer_undo', { planId: result.planId });
      if (result.transferId) transferId = result.transferId;
      return { content: 'done' };
    } });
    try {
      const a = f.registry.getActive(), b = f.registry.open(f.b); sourceId = a.workspaceId; targetId = b.workspaceId;
      b.runtime.setMode('full_access'); await Promise.all([a.runtime.whenReady(), b.runtime.whenReady()]);
      const bytes = Buffer.alloc(64 * 1024, 0x7a); fs.writeFileSync(path.join(f.a, 'note.txt'), bytes);
      const preview = await a.runtime.submitTurn('paired move');
      expect(preview.result.outcome).toBe('needs_approval'); expect(fs.readFileSync(path.join(f.a, 'note.txt'))).toEqual(bytes);
      expect(fs.existsSync(path.join(f.b, '来自 A.txt'))).toBe(false);
      let earlyResult: any;
      const approved = a.runtime.resumeApproval({ ...preview.result.pendingApproval, decision: 'approved' }).then((value: any) => { earlyResult = value; return value; });
      let reserved = false;
      // Observe the actual publish yield, without relying on a slow large-file fixture.
      for (let i = 0; i < 100 && !reserved && !earlyResult; i++) {
        await new Promise<void>(resolve => setImmediate(resolve));
        reserved = String(b.runtime.canLeaveWorkspace().reason).includes('配对转移');
      }
      if (!reserved) throw new Error('TRANSFER_NOT_RESERVED: ' + JSON.stringify(earlyResult));
      expect(await b.runtime.submitTurn('must not start')).toMatchObject({ ok: false, error: { code: 'A9_TRANSFER_BUSY' } });
      await expect(f.registry.close(targetId)).rejects.toMatchObject({ code: 'A9_WORKSPACE_UNAVAILABLE' });
      expect((await approved).ok).toBe(true);
      expect(transferId).toMatch(/^transfer-/);
      expect(fs.existsSync(path.join(f.a, 'note.txt'))).toBe(false); expect(fs.readFileSync(path.join(f.b, '来自 A.txt'))).toEqual(bytes);
      expect((await a.runtime.undoTurn(preview.result.turnId)).outcome.errors).toEqual(['A9_TRANSFER_PAIRED_UNDO_REQUIRED']);
      await f.registry.close(sourceId); await f.registry.close(targetId);
      const reopened = f.registry.activate(f.a), reopenedB = f.registry.open(f.b);
      await Promise.all([reopened.runtime.whenReady(), reopenedB.runtime.whenReady()]);
      const undo = await reopened.runtime.submitTurn('paired undo'); expect(undo.result.outcome).toBe('needs_approval');
      expect(fs.existsSync(path.join(f.a, 'note.txt'))).toBe(false);
      const response = await reopened.runtime.resumeApproval({ ...undo.result.pendingApproval, decision: 'approved' });
      expect(response.ok).toBe(true); expect(fs.readFileSync(path.join(f.a, 'note.txt'))).toEqual(bytes);
      expect(fs.existsSync(path.join(f.b, '来自 A.txt'))).toBe(false);
    } finally { await f.close(); }
  });
});

test('A9-70 source Full Access cannot transfer into a registered Read Only workspace', async () => {
  let targetId = '';
  const f = await fixture({ officeRoute(data) {
    const tools = data.messages.filter((m: any) => m.role === 'tool');
    if (tools.length) return { content: 'refused' };
    return { tool_calls: [{ index: 0, id: 'read-only-target', function: { name: 'transfer_plan', arguments: JSON.stringify({
      request: JSON.stringify({ source: 'note.txt', destination: '拒绝.txt', targetWorkspaceId: targetId }),
    }) } }] };
  } });
  try {
    const source = f.registry.getActive(), target = f.registry.open(f.b); targetId = target.workspaceId;
    target.runtime.setMode('read_only'); await Promise.all([source.runtime.whenReady(), target.runtime.whenReady()]);
    const response = await source.runtime.submitTurn('目标只读');
    expect(response.result.outcome).toBe('blocked');
    expect(JSON.stringify(f.requests)).toContain('A9_TRANSFER_WORKSPACE_NOT_READY');
    expect(fs.readFileSync(path.join(f.a, 'note.txt'), 'utf8')).toBe('preserved');
    expect(fs.existsSync(path.join(f.b, '拒绝.txt'))).toBe(false);
  } finally { await f.close(); }
});
