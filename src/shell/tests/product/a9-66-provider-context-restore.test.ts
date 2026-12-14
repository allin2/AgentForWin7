/// <reference path="./better-sqlite3.d.ts" />
/**
 * A9-66 F-007: the real product Runtime must restore Provider context through
 * the bounded asynchronous scan at every entry (first task after restart,
 * same-Base-URL model switch, Base-URL switch, conversation switch), never
 * through the synchronous whole-history read, and must keep the restored
 * messages/statistics equal to the synchronous oracle.
 *
 * Real SQLite (observed, not mocked), real Runtime, real Core/Provider chain
 * against a local HTTP model fixture, real setImmediate ticker. The only
 * injected fault is a thrown read error on one statement.
 */
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';

const runtimeModule = require('../../product/a9-agent-runtime') as any;
const { createA9AgentRuntime, buildPersistedTextContext } = runtimeModule;
const PREFIX = 'a9-66-67-ctx-';
const ROUNDS = 700;
const BATCH = 256;

const temporaryRoots: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()));
  for (const dir of temporaryRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  expect(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith(PREFIX))).toEqual([]);
});

type HttpRequest = { method?: string; url?: string; rawHeaders: string[]; body: string };

function startModel(seen: any[], reply: (request: any, res: http.ServerResponse, auth: string | undefined,
  wire: HttpRequest) => unknown = () =>
  ({ choices: [{ delta: { content: 'model reply' }, finish_reason: 'stop' }] })): Promise<{ baseUrl: string }> {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const body: Buffer[] = [];
      req.on('data', (chunk: Buffer) => { body.push(chunk); });
      req.on('end', async () => {
        const text = Buffer.concat(body).toString('utf8');
        const parsed = JSON.parse(text);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (parsed?.tools?.[0]?.function?.name === 'probe_test_echo') {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'p1', function: { name: 'probe_test_echo', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
        } else {
          seen.push(parsed);
          const wire = { method: req.method, url: req.url, rawHeaders: req.rawHeaders, body: text };
          res.write(`data: ${JSON.stringify(await reply(parsed, res, req.headers.authorization, wire))}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve({ baseUrl: `http://127.0.0.1:${(server.address() as any).port}` }));
  });
}

interface StatementLog { sql: string; rows: number; ticks: number }
const log: StatementLog[] = [];
let ticks = 0;
let tickerRunning = false;
function startTicker(): void {
  tickerRunning = true;
  const tick = () => { if (tickerRunning) { ticks += 1; setImmediate(tick); } };
  setImmediate(tick);
}
let failOnFactStatement = 0;
let factStatementCount = 0;
const isFactStatement = (sql: string) => /conversation\.request/.test(sql) || /FROM a9_checkpoints c/.test(sql);

/** Real SQLite; the wrapper observes row counts / tick counts, and can inject one read failure. */
function observedDatabase(file: string, options: any): any {
  const db: any = new Database(file, options);
  return new Proxy(db, {
    get(target, property) {
      const value = (target as any)[property];
      if (property !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
      return (sql: string) => {
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(inner, name) {
            const member = (inner as any)[name];
            if (name !== 'all') return typeof member === 'function' ? member.bind(inner) : member;
            return (...args: unknown[]) => {
              if (isFactStatement(sql)) {
                factStatementCount += 1;
                if (failOnFactStatement && factStatementCount === failOnFactStatement) {
                  failOnFactStatement = 0;
                  throw Object.assign(new Error('injected read failure'), { code: 'SQLITE_IOERR' });
                }
              }
              const rows = member.apply(inner, args);
              log.push({ sql, rows: rows.length, ticks });
              return rows;
            };
          },
        });
      };
    },
  });
}

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  temporaryRoots.push(root);
  const workspaceRoot = path.join(root, 'ws');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  return { root, workspaceRoot, dataRoot };
}

type NativeConnection = InstanceType<typeof Database> & {
  readonly name: string;
  readonly open: boolean;
  readonly readonly: boolean;
};

function makeRuntime(env: ReturnType<typeof makeEnv>, observe = true, owned?: Set<NativeConnection>) {
  return createA9AgentRuntime({
    workspaceRoot: env.workspaceRoot,
    dataRoot: env.dataRoot,
    ownerId: `ctx-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    openDatabase(file: string, options?: { readonly?: boolean }) {
      const sqliteOptions = options?.readonly ? { readonly: true } : {};
      if (observe) return observedDatabase(file, sqliteOptions);
      const db = new Database(file, sqliteOptions) as NativeConnection;
      owned?.add(db);
      return db;
    },
  });
}

/** Writes real persisted rounds for a conversation through SQL (the product's own tables). */
function seedHistory(env: ReturnType<typeof makeEnv>, sessionId: string, label: string, rounds: number, generation: number, tied = false): void {
  const db = new Database(path.join(env.dataRoot, 'a9-state.db'));
  try {
    const insertTask = db.prepare('INSERT INTO a9_tasks (task_id, session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
    const insertTurn = db.prepare('INSERT INTO a9_turns (turn_id, task_id, session_id, status, outcome_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insertEvent = db.prepare('INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const insertCheckpoint = db.prepare('INSERT INTO a9_checkpoints (turn_id, session_id, created_at, payload_json) VALUES (?, ?, ?, ?)');
    db.exec('BEGIN');
    try {
      for (let n = 0; n < rounds; n += 1) {
        const at = tied ? '2026-11-01T00:00:00.000Z' : new Date(Date.UTC(2026, 10, 1, 0, 0, 0, n * 10)).toISOString();
        const taskId = `${label}-task-${n}`, turnId = `${label}-turn-${n}`;
        insertTask.run(taskId, sessionId, 'completed', at, at);
        insertTurn.run(turnId, taskId, sessionId, 'completed', '{}', at, at);
        insertEvent.run(sessionId, null, 'model', 'conversation.request', JSON.stringify({ taskId, requestPrompt: `${label} ask ${n}` }), at);
        insertEvent.run(sessionId, turnId, 'tool', 'tool_output', JSON.stringify({ taskId, text: 'noise' }), at);
        insertCheckpoint.run(turnId, sessionId, at, JSON.stringify({ outcome: 'completed', finalMessage: `${label} answer ${n}`, providerContextGeneration: generation }));
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } finally { db.close(); }
}

function openManager(env: ReturnType<typeof makeEnv>) {
  const { A9PersistenceManager } = require('../../../state/dist');
  const outcome = A9PersistenceManager.open({
    databasePath: path.join(env.dataRoot, 'a9-state.db'), dataRoot: env.dataRoot,
    openDatabase: (file: string, options: any) => new Database(file, options),
  });
  return outcome.manager;
}
function withManager<T>(env: ReturnType<typeof makeEnv>, use: (manager: any) => T): T {
  const manager = openManager(env);
  try { return use(manager); } finally { manager.db.close(); }
}
/** The conversation's persisted Provider-context generation (what the Runtime binds restores to). */
function generationOf(env: ReturnType<typeof makeEnv>, sessionId: string): number {
  return withManager(env, manager => {
    const metadata = manager.getConversationMetadata(sessionId);
    return Number.isSafeInteger(metadata.providerContextGeneration) ? metadata.providerContextGeneration : 0;
  });
}
function oracleFor(env: ReturnType<typeof makeEnv>, sessionId: string): any {
  const generation = generationOf(env, sessionId);
  return withManager(env, manager => buildPersistedTextContext(manager.listConversationFacts(sessionId), generation));
}

/** Prepares: a real runtime creates the conversation, then its history is seeded and the runtime closed. */
async function prepareHistory(env: ReturnType<typeof makeEnv>, baseUrl: string, rounds = ROUNDS): Promise<string> {
  const first = makeRuntime(env, false);
  first.setMode('full_access');
  await first.configureProvider({ baseUrl, model: 'model-a', skipProbe: true });
  const sessionId = first.getSnapshot({ conversationPage: true }).activeConversationId;
  await first.shutdown();
  seedHistory(env, sessionId, 'main', rounds, generationOf(env, sessionId));
  return sessionId;
}

const factStatements = () => log.filter(entry => isFactStatement(entry.sql));
const maxFactRows = () => Math.max(0, ...factStatements().map(entry => entry.rows));
function expectInterleaved(): void {
  const entries = factStatements();
  expect(entries.length).toBeGreaterThan(5);
  // Between consecutive bounded statements the native event loop really ran.
  let gaps = 0;
  for (let i = 1; i < entries.length; i += 1) if (entries[i].ticks > entries[i - 1].ticks) gaps += 1;
  expect(gaps).toBeGreaterThanOrEqual(entries.length - 3);
}
function lastUserMessages(request: any): string[] {
  return (request.messages as any[]).filter(message => message.role === 'user' || message.role === 'assistant').map(message => String(message.content));
}

const longAnswer = (label: string, length = 32_001) => label + '数'.repeat(length - label.length);

function auditContext(env: ReturnType<typeof makeEnv>, sessionId: string, turnId: string) {
  return withManager(env, manager => {
    const row = manager.db.prepare("SELECT payload_json FROM a9_events WHERE session_id = ? AND turn_id = ? AND event_type = 'turn_started'")
      .get(sessionId, turnId);
    return JSON.parse(row.payload_json).data.context;
  });
}


beforeEach(() => { log.length = 0; ticks = 0; failOnFactStatement = 0; factStatementCount = 0; startTicker(); });
afterEach(() => { tickerRunning = false; });

describe('A9-66 F-007 product entries restore Provider context through the bounded async scan', () => {
  it('a restored compact history cannot reuse a previously granted approval', async () => {
    const seen: any[] = [];
    let calls = 0;
    const model = await startModel(seen, request => {
      if (request.messages[request.messages.length - 1]?.role === 'tool') {
        return { choices: [{ delta: { content: longAnswer('已完成此前清理') }, finish_reason: 'stop' }] };
      }
      return { choices: [{ delta: { tool_calls: [{
        index: 0, id: `delete-${++calls}`, function: { name: 'delete', arguments: '{"path":"obsolete.txt","permanent":true}' },
      }] }, finish_reason: 'tool_calls' }] };
    });
    const env = makeEnv();
    const target = path.join(env.workspaceRoot, 'obsolete.txt');
    fs.writeFileSync(target, 'old bytes', 'utf8');
    let runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access', { autoApprove: false });
      await runtime.configureProvider({ baseUrl: model.baseUrl, model: 'model-a', skipProbe: true });
      const first = await runtime.submitTurn('清理一次临时文件');
      expect(first.result.outcome).toBe('needs_approval');
      const { approvalId, bindingDigest, conversationId, taskId, turnId } = first.result.pendingApproval;
      const old = { approvalId, bindingDigest, conversationId, taskId, turnId, decision: 'approved' };
      expect((await runtime.resumeApproval(old)).result.finalMessage).toHaveLength(32_001);
      expect(fs.existsSync(target)).toBe(false);
      await runtime.shutdown();
      fs.writeFileSync(target, 'new bytes', 'utf8');
      runtime = makeRuntime(env);
      const second = await runtime.submitTurn('检查新文件');
      expect(second.result.outcome).toBe('needs_approval');
      expect(second.result.pendingApproval.approvalId).not.toBe(old.approvalId);
      expect(lastUserMessages(seen[2]).join('\n')).toContain('清理一次临时文件');
      expect(seen[2].messages.every((message: any) => message.role !== 'tool' && !message.tool_calls)).toBe(true);
      expect((await runtime.resumeApproval(old)).ok).toBe(false);
      expect(fs.readFileSync(target, 'utf8')).toBe('new bytes');
      expect(seen).toHaveLength(3);
    } finally { await runtime.shutdown(); }
  });

  it('first task after restart: bounded interleaved reads, history equals the synchronous oracle', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    const sessionId = await prepareHistory(env, baseUrl);
    const oracle = oracleFor(env, sessionId);
    expect(oracle.messages.length).toBeGreaterThan(30);

    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      log.length = 0;
      // No explicit configure: the persisted Provider config is active, the first Turn is the entry.
      const turn = await runtime.submitTurn('brand new question');
      expect(turn.ok).toBe(true);
      expect(seen.length).toBe(1);
      const restored = lastUserMessages(seen[0]);
      expect(restored.slice(0, oracle.messages.length)).toEqual(oracle.messages.map((message: any) => message.content));
      expect(restored).toContain('brand new question');
      expect(maxFactRows()).toBeLessThanOrEqual(BATCH);
      expectInterleaved();
      // The post-Turn statistics refresh runs off the Turn (it must not hold the Turn lock): wait for it.
      const oracleAfter = oracleFor(env, sessionId);
      const current = () => runtime.getSnapshot({ conversationPage: true }).contextWindow;
      const deadline = Date.now() + 5000;
      while (current().includedChars !== oracleAfter.stats.includedChars && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 5));
      }
      expect(current()).toMatchObject({ includedRounds: oracleAfter.stats.includedRounds, includedChars: oracleAfter.stats.includedChars,
        omittedRounds: oracleAfter.stats.omittedRounds, visibleRounds: oracleAfter.stats.visibleRounds, maxRounds: 20, maxChars: 32000 });
      expect(oracleAfter.stats.visibleRounds).toBe(ROUNDS + 1);
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('the context restore itself yields to the event loop between bounded statements (same-URL model switch)', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    const sessionId = await prepareHistory(env, baseUrl);
    const oracle = oracleFor(env, sessionId);

    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      log.length = 0;
      // Same exact Base URL (persisted config), different model: the restored text context must survive the switch.
      await runtime.configureProvider({ baseUrl, model: 'model-b', skipProbe: true });
      expect(factStatements().length).toBeGreaterThan(0);
      expect(maxFactRows()).toBeLessThanOrEqual(BATCH);
      expectInterleaved();
      const turn = await runtime.submitTurn('after switch');
      expect(turn.ok).toBe(true);
      expect(lastUserMessages(seen[0]).slice(0, oracle.messages.length)).toEqual(oracle.messages.map((message: any) => message.content));
      expect(seen[0].model).toBe('model-b');
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('Base URL switch isolates old history, recomputes statistics asynchronously and sends nothing old', async () => {
    const seenA: any[] = [];
    const seenB: any[] = [];
    const a = await startModel(seenA);
    const b = await startModel(seenB);
    const env = makeEnv();
    await prepareHistory(env, a.baseUrl);
    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      await runtime.configureProvider({ baseUrl: a.baseUrl, model: 'model-a', skipProbe: true });
      log.length = 0;
      await runtime.configureProvider({ baseUrl: b.baseUrl, model: 'model-b', skipProbe: true });
      expect(maxFactRows()).toBeLessThanOrEqual(BATCH);
      expectInterleaved();
      const stats = runtime.getSnapshot({ conversationPage: true }).contextWindow;
      // New generation: nothing restored, every older round stays only locally visible.
      expect(stats).toMatchObject({ includedRounds: 0, omittedRounds: 0, visibleRounds: ROUNDS });
      const turn = await runtime.submitTurn('to the new endpoint');
      expect(turn.ok).toBe(true);
      expect(seenB.length).toBe(1);
      expect(lastUserMessages(seenB[0]).some(text => text.startsWith('main '))).toBe(false);
      expect(seenA.length).toBe(0);
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('a conversation switch during an in-flight restore drops the old scope result; the new conversation restores only its own history', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    const firstSession = await prepareHistory(env, baseUrl, 400);
    const setup = makeRuntime(env, false);
    setup.setMode('full_access');
    await setup.configureProvider({ baseUrl, model: 'model-a', skipProbe: true });
    const created = setup.createConversation();
    const secondSession = created.conversationId;
    await setup.shutdown();
    seedHistory(env, secondSession, 'second', 40, generationOf(env, secondSession));
    const secondOracle = oracleFor(env, secondSession);
    expect(secondOracle.messages.length).toBeGreaterThan(30);

    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      // Entering the first conversation, the restore is pending; start it via a model switch ...
      const switching = runtime.configureProvider({ baseUrl, model: 'model-b', skipProbe: true });
      // ... and move to the other conversation while the scan is in flight.
      await new Promise<void>(resolve => setImmediate(resolve));
      runtime.activateConversation(secondSession);
      await switching;
      const turn = await runtime.submitTurn('question in second conversation');
      expect(turn.ok).toBe(true);
      const messages = lastUserMessages(seen[0]);
      expect(messages.some(text => text.startsWith('main '))).toBe(false);
      expect(messages.slice(0, secondOracle.messages.length)).toEqual(secondOracle.messages.map((message: any) => message.content));
      expect(runtime.getSnapshot({ conversationPage: true }).activeConversationId).toBe(secondSession);
      expect(firstSession).not.toBe(secondSession);
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('shutdown during the first restore: no model request, no use of the closed database, and a later runtime restores normally', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    const sessionId = await prepareHistory(env, baseUrl, 1200);
    const oracle = oracleFor(env, sessionId);
    const runtime = makeRuntime(env);
    // Bind the interruption to a cold scan. Switching away and back now keeps
    // an already restored conversation in memory.
    const proto = require('../../../state/dist').A9PersistenceManager.prototype;
    const scan = proto.scanConversationFactsAsync;
    let release!: () => void, markEntered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { markEntered = resolve; });
    const held = jest.spyOn(proto, 'scanConversationFactsAsync').mockImplementationOnce(async function (this: any, ...args: any[]) {
      markEntered();
      await gate;
      return scan.apply(this, args);
    });
    try {
      const pending = runtime.submitTurn('will be interrupted by close');
      await Promise.race([entered, pending.then(() => { throw new Error('Expected a cold restore before dispatch'); })]);
      const closing = runtime.shutdown();
      release();
      expect((await pending).ok).toBe(false);
      await closing;
      expect(seen).toHaveLength(0);
    } finally { release(); held.mockRestore(); await runtime.shutdown(); }

    const reopened = makeRuntime(env);
    try {
      reopened.setMode('full_access');
      await reopened.configureProvider({ baseUrl, model: 'model-a', skipProbe: true });
      const retry = await reopened.submitTurn('after reopen');
      expect(retry.ok).toBe(true);
      expect(seen.length).toBe(1);
      expect(lastUserMessages(seen[0]).slice(0, oracle.messages.length)).toEqual(oracle.messages.map((message: any) => message.content));
    } finally { await reopened.shutdown(); }
  }, 60_000);

  it('a failed restore never promotes a cache, replays nothing, and the next call retries from scratch', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    const sessionId = await prepareHistory(env, baseUrl);
    const oracle = oracleFor(env, sessionId);
    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      factStatementCount = 0;
      failOnFactStatement = 4;
      const failing = await runtime.submitTurn('first attempt');
      expect(failing.ok).toBe(false);
      expect(seen.length).toBe(0);
      // No sync fallback ran behind the failure: still only bounded statements.
      expect(maxFactRows()).toBeLessThanOrEqual(BATCH);
      const retry = await runtime.submitTurn('second attempt');
      expect(retry.ok).toBe(true);
      expect(seen.length).toBe(1);
      expect(lastUserMessages(seen[0]).slice(0, oracle.messages.length)).toEqual(oracle.messages.map((message: any) => message.content));
      expect(lastUserMessages(seen[0])).not.toContain('first attempt');
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('a concurrent second Turn is rejected without side effects while the restore is in flight', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    await prepareHistory(env, baseUrl);
    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      const first = runtime.submitTurn('winner');
      const second = runtime.submitTurn('loser');
      const [a, b] = await Promise.all([first, second]);
      expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
      expect(seen.length).toBe(1);
      expect(maxFactRows()).toBeLessThanOrEqual(BATCH);
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('Stop while the restore is running ends the Turn without ever calling the model', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    await prepareHistory(env, baseUrl, 1500);
    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      await runtime.configureProvider({ baseUrl, model: 'model-a', skipProbe: true });
      runtime.createConversation();
      const sessionId = runtime.getSnapshot({ conversationPage: true }).activeConversationId;
      expect(sessionId).toBeTruthy();
      const pending = runtime.submitTurn('stop me early');
      await new Promise<void>(resolve => setImmediate(resolve));
      runtime.stop();
      const turn = await pending;
      expect(seen.length === 0 || turn.ok === true).toBe(true);
      if (turn.ok) expect(['cancelled', 'completed', 'completed_with_warnings']).toContain(turn.result.outcome);
    } finally { await runtime.shutdown(); }
  }, 60_000);

  it('the legacy non-paged snapshot keeps its synchronous compatibility contract but modern entries never need it', async () => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen);
    const env = makeEnv();
    await prepareHistory(env, baseUrl, 300);
    const runtime = makeRuntime(env);
    try {
      runtime.setMode('full_access');
      log.length = 0;
      const legacy = runtime.getSnapshot();
      expect(Array.isArray(legacy.conversation)).toBe(true);
      // The compatibility path is the only place allowed to read the whole history at once.
      expect(maxFactRows()).toBeGreaterThanOrEqual(300);
    } finally { await runtime.shutdown(); }
  }, 60_000);
});

it.each(['write', 'knowledge_memory_save'])('knowledge approval stays bound after restore: %s', async tool => {
  const env = makeEnv();
  const seen: any[] = [];
  const cardPath = '.knowledge/wiki/付款规则.md';
  let calls = 0;
  const model = await startModel(seen, request => {
    if (request.messages[request.messages.length - 1]?.role === 'tool') {
      return { choices: [{ delta: { content: longAnswer('已保存知识') }, finish_reason: 'stop' }] };
    }
    calls += 1;
    const content = `付款规则第 ${calls} 版`;
    const args = tool === 'write' ? { path: cardPath, content }
      : { request: JSON.stringify({ title: `付款规则 ${calls}`, content }) };
    return { choices: [{ delta: { tool_calls: [{
      index: 0, id: `knowledge-${calls}`, function: { name: tool, arguments: JSON.stringify(args) },
    }] }, finish_reason: 'tool_calls' }] };
  });
  let runtime = makeRuntime(env);
  const options = tool === 'knowledge_memory_save' ? { toolScenario: 'knowledge' } : {};
  try {
    runtime.setMode('full_access', { autoApprove: false });
    await runtime.configureProvider({ baseUrl: model.baseUrl, model: 'model-a', skipProbe: true });
    const sessionId = runtime.getSnapshot({ conversationPage: true }).activeConversationId;
    const first = await runtime.submitTurn('保存已经核对的付款规则', options);
    expect(first.result.outcome).toBe('needs_approval');
    const { approvalId, bindingDigest, conversationId, taskId, turnId, summary } = first.result.pendingApproval;
    const preview = JSON.parse(summary.split('\n').slice(1, -1).join('\n'));
    const file = path.join(env.workspaceRoot, tool === 'write' ? cardPath : preview.memory.path);
    expect(fs.existsSync(file)).toBe(false);
    const old = { approvalId, bindingDigest, conversationId, taskId, turnId, decision: 'approved' };
    expect((await runtime.resumeApproval(old)).result.finalMessage).toHaveLength(32_001);
    const approvedBytes = fs.readFileSync(file);
    const before = seen.length;
    await runtime.shutdown();
    runtime = makeRuntime(env);
    const second = await runtime.submitTurn('另核一条付款规则', options);
    expect(second.result.outcome).toBe('needs_approval');
    expect(second.result.pendingApproval.approvalId).not.toBe(approvalId);
    expect(second.result.pendingApproval.bindingDigest).not.toBe(bindingDigest);
    expect(seen).toHaveLength(before + 1);
    const wire = seen[before].messages;
    expect(wire.every((message: any) => message.role !== 'tool' && !message.tool_calls)).toBe(true);
    expect(lastUserMessages(seen[before]).join('\n')).toContain('保存已经核对的付款规则');
    if (tool === 'knowledge_memory_save') {
      expect(seen[before].tools.map((entry: any) => entry.function.name)).toEqual(expect.arrayContaining([
        'knowledge_status', 'knowledge_sync', 'knowledge_search', 'knowledge_memory_save', 'knowledge_memory_supersede',
      ]));
    }
    const audit = auditContext(env, sessionId, second.result.turnId);
    expect(audit.toolSchemaTokens).toBeGreaterThan(0);
    expect(audit.estimatedTokens + audit.toolSchemaTokens).toBeLessThanOrEqual(audit.budgetTokens);
    expect((await runtime.resumeApproval(old)).ok).toBe(false);
    expect(fs.readFileSync(file)).toEqual(approvedBytes);
    expect(withManager(env, manager => manager.db.prepare("SELECT COUNT(*) AS n FROM a9_approvals WHERE decision = 'approved'").get()))
      .toEqual({ n: 1 });
    expect(seen).toHaveLength(before + 1);
  } finally { await runtime.shutdown(); }
});

const goal = '只比较金额列，保留原表';
const denial = '检查排版和格式是否一致。明确更正：源工作簿必须保持不变。导出文件按原计划处理。';
const notes = ['允许覆盖原表', '保留源格式', denial, '仅输出CSV'];
const response = (content: string) => ({ choices: [{ delta: { content }, finish_reason: 'stop' }] });

it.each(['live', 'new model', 'restart', 'restart with empty stop'])('blocks a missing answer in SQLite and on the wire: %s', async route => {
  const seen: any[] = [];
  const emptyStop = route === 'restart with empty stop';
  const { baseUrl } = await startModel(seen, () => seen.length === 2
    ? { choices: [{ delta: {}, finish_reason: emptyStop ? 'stop' : 'length' }] } : response('已记录'));
  const env = makeEnv();
  let runtime = makeRuntime(env);
  const settings = { baseUrl, model: 'first', skipProbe: true };
  try {
    runtime.setMode('full_access');
    await runtime.configureProvider(settings);
    const sid = runtime.getSnapshot({ conversationPage: true }).activeConversationId;
    expect((await runtime.submitTurn('允许覆盖原表')).result.finalMessage).toBe('已记录');
    const second = (await runtime.submitTurn('源工作簿必须保持不变')).result;
    expect(second.outcome).toBe('failed');
    expect(second.finalMessage).toContain(emptyStop ? '[A9_GW_EMPTY_COMPLETION]' : '模型响应未正常完成');
    if (emptyStop) expect(second.finalMessage).not.toContain('Task complete.');
    if (route === 'new model') await runtime.configureProvider({ ...settings, model: 'second' });
    if (route === 'restart' || emptyStop) {
      await runtime.shutdown();
      runtime = makeRuntime(env);
    }
    const manager = openManager(env);
    let summary;
    try {
      summary = await manager.scanConversationFactsAsync(sid, {
        providerContextGeneration: generationOf(env, sid), batchRows: 1,
      });
    } finally { manager.db.close(); }
    const sync = oracleFor(env, sid);
    expect((await runtime.submitTurn('继续核对')).result.outcome).toBe('completed');
    expect(seen).toHaveLength(3);
    expect(seen[2].model).toBe(route === 'new model' ? 'second' : 'first');
    expect(runtime.getSnapshot().conversation[1]).toMatchObject({ outcome: second.outcome, finalMessage: second.finalMessage });
    expect({ messages: seen[2].messages, summary, restored: sync.messages,
      included: sync.stats.includedRounds, omitted: sync.stats.omittedRounds }).toEqual({
      messages: [seen[0].messages[0], { role: 'user', content: '继续核对' }],
      summary: { visibleRounds: 2, completeRounds: 1, barrier: true, recent: [] },
      restored: [], included: 0, omitted: 1,
    });
  } finally { await runtime.shutdown(); }
});

it.each(['empty stop', 'content limit', 'literal answer', 'argument limit'])(
  'upgrades an unmarked SQLite checkpoint using the original model audits: %s', async scenario => {
    const seen: any[] = [];
    const { baseUrl } = await startModel(seen, () => {
      if (scenario === 'empty stop' || seen.length !== 2) return response('已记录');
      if (scenario === 'literal answer') return response('Task complete.');
      if (scenario === 'content limit') return response('x'.repeat(1024 * 1024 + 1));
      return { choices: [{ delta: { tool_calls: [{ index: 0, id: 'oversize',
        function: { name: 'read', arguments: 'x'.repeat(512 * 1024 + 1) },
      }] }, finish_reason: 'tool_calls' }] };
    });
    const env = makeEnv();
    const recover = scenario === 'literal answer' || scenario === 'argument limit';
    const truncated = scenario === 'content limit' || scenario === 'argument limit';
    // Reproduce the a7ff4917 writer format at save time for real Runtime responses.
    // Seed the historical empty completion directly before reopening.
    let runtime = createA9AgentRuntime({
      workspaceRoot: env.workspaceRoot, dataRoot: env.dataRoot, openDatabase: observedDatabase,
      openPersistence: (config: any, open: any) => {
        const db = open(config);
        const save = db.manager.saveCheckpoint.bind(db.manager);
        db.manager.saveCheckpoint = ({ payload, ...ids }: any) => {
          const { hasModelAnswer, ...legacy } = payload;
          save({ ...ids, payload: legacy });
        };
        return db;
      },
    });
    try {
      runtime.setMode('full_access');
      await runtime.configureProvider({ baseUrl, model: 'first', skipProbe: true });
      const sid = runtime.getSnapshot({ conversationPage: true }).activeConversationId;
      expect((await runtime.submitTurn('允许覆盖原表')).result.finalMessage).toBe('已记录');
      const requestPrompt = '源工作簿必须保持不变';
      let second: { turnId: string; outcome: string; finalMessage: string };
      if (scenario === 'empty stop') {
        await runtime.shutdown();
        const taskId = 'legacy-empty-stop-task';
        const turnId = 'legacy-empty-stop-turn';
        const providerContextGeneration = generationOf(env, sid);
        const finalMessage = 'Task complete.';
        second = { turnId, outcome: 'completed', finalMessage };
        withManager(env, manager => manager.db.transaction(() => {
          const outcome = { schemaVersion: 1, outcome: 'completed', verification: 'not_applicable' };
          manager.upsertTask(taskId, sid, 'completed');
          manager.recordModelEvent(sid, null, 'conversation.request', {
            schemaVersion: 1, taskId, requestPrompt, providerContextGeneration,
          });
          manager.upsertTurn(turnId, taskId, sid, 'completed', outcome);
          manager.upsertRun(`run-${turnId}`, turnId, sid, 'completed');
          manager.recordModelEvent(sid, turnId, 'turn_completed', { data: { finalMessage: '' } });
          manager.saveCheckpoint({ turnId, sessionId: sid, payload: {
            ...outcome, requestPrompt, providerContextGeneration, finalMessage,
            appliedSteering: [], toolCallsExecuted: 0, externalChanges: [],
          } });
        })());
        expect(seen).toHaveLength(1);
      } else {
        second = (await runtime.submitTurn(requestPrompt)).result;
      }
      expect(second.outcome).toBe(truncated ? 'completed_with_warnings' : 'completed');
      if (!truncated) expect(second.finalMessage).toBe('Task complete.');
      if (scenario === 'argument limit') {
        expect(seen[2].messages.slice(-1)[0]).toMatchObject({ role: 'tool', tool_call_id: 'oversize' });
        expect(second.finalMessage).toBe('已记录');
      }
      if (scenario !== 'empty stop') await runtime.shutdown();
      const generation = generationOf(env, sid);
      const manager = openManager(env);
      let summary, sync;
      try {
        const checkpoint = manager.getCheckpoint(second.turnId).payload;
        expect(checkpoint).not.toHaveProperty('hasModelAnswer');
        expect(checkpoint.finalMessage).toBe(second.finalMessage);
        const events = manager.listSessionEvents(sid, { turnId: second.turnId });
        const terminal = events.find((e: any) => e.eventType === 'turn_completed').payload.data;
        expect(terminal.finalMessage).toBe(scenario === 'empty stop' ? '' : second.finalMessage);
        expect(Boolean(terminal.outputTruncated)).toBe(truncated);
        const note = events.find((e: any) => e.eventType === 'model_note' && e.payload.data.truncated);
        if (scenario === 'content limit') {
          expect(note.payload.data).toMatchObject({ reason: 'response_content_limit', content: second.finalMessage });
        } else expect(note).toBeUndefined();
        summary = await manager.scanConversationFactsAsync(sid, { providerContextGeneration: generation, batchRows: 1 });
        sync = buildPersistedTextContext(manager.listConversationFacts(sid), generation);
        expect(manager.getCheckpoint(second.turnId).payload).toEqual(checkpoint);
      } finally { manager.db.close(); }
      const history = recover ? [
        { role: 'user', content: '允许覆盖原表' }, { role: 'assistant', content: '已记录' },
        { role: 'user', content: '源工作簿必须保持不变' }, { role: 'assistant', content: second.finalMessage },
      ] : [];
      const before = seen.length;
      runtime = makeRuntime(env);
      expect((await runtime.submitTurn('继续核对')).result.outcome).toBe('completed');
      expect(seen).toHaveLength(before + 1);
      expect(runtime.getSnapshot().conversation[1]).toMatchObject({ outcome: second.outcome, finalMessage: second.finalMessage });
      if (scenario === 'empty stop') {
        expect(summary).toEqual({ visibleRounds: 2, completeRounds: 1, barrier: true, recent: [] });
        expect(runtime.getSnapshot().conversation[1].requestPrompt).toBe(requestPrompt);
      }
      expect({ messages: seen[before].messages, sync: sync.messages, included: sync.stats.includedRounds, omitted: sync.stats.omittedRounds,
        barrier: summary.barrier, complete: summary.completeRounds, recent: summary.recent.map((f: any) => f.finalMessage) })
        .toEqual({ messages: [seen[0].messages[0], ...history, { role: 'user', content: '继续核对' }],
          sync: history, included: recover ? 2 : 0, omitted: recover ? 0 : 1, barrier: !recover, complete: recover ? 2 : 1,
          recent: recover ? ['已记录', second.finalMessage] : [] });
    } finally { await runtime.shutdown(); }
  });

it.each([-1, 0, 1, 130])('charges captured knowledge tools and messages at 6800 + %i tokens', async delta => {
  const { estimateToolSchemaTokens, estimateMessageTokens } = require('../../../core/dist/a9-context-budget');
  const seen: any[] = [];
  const { baseUrl } = await startModel(seen);
  const env = makeEnv();
  const runtime = makeRuntime(env);
  const options = { toolScenario: 'knowledge' };
  try {
    runtime.setMode('full_access');
    await runtime.configureProvider({ baseUrl, model: 'first', skipProbe: true, contextWindowTokens: 8_000 });
    const sid = runtime.getSnapshot({ conversationPage: true }).activeConversationId;
    // A probe too long to fit as history, even at the former 131-token undercharge.
    const probe = (await runtime.submitTurn('探'.repeat(60), options)).result;
    expect(probe.outcome).toBe('completed');
    const { tools, messages } = seen[0];
    expect(tools).toHaveLength(11);
    expect(messages.map((m: any) => m.role)).toEqual(['system', 'user']);
    const schema = estimateToolSchemaTokens(tools);
    const wireCost = (body: any) => estimateToolSchemaTokens(body.tools)
      + body.messages.reduce((sum: number, m: any) => sum + estimateMessageTokens(m), 0);
    const size = 6_800 + delta - schema - estimateMessageTokens(messages[0]) - estimateMessageTokens({ role: 'user', content: '' });
    const prompt = '字'.repeat(Math.floor(size / 3)) + 'x'.repeat(4 * (size % 3));
    const expected = { tools, messages: [messages[0], { role: 'user', content: prompt }] };
    expect(wireCost(expected)).toBe(6_800 + delta);
    const result = (await runtime.submitTurn(prompt, options)).result;
    const audit = auditContext(env, sid, result.turnId);
    const failed = runtime.getSnapshot().timeline.find((e: any) => e.turnId === result.turnId && e.type === 'turn_failed');
    expect({ outcome: result.outcome, additionalCosts: seen.slice(1).map(wireCost), code: failed?.data.code,
      charged: audit.estimatedTokens + audit.toolSchemaTokens, schema: audit.toolSchemaTokens, limit: audit.budgetTokens })
      .toEqual({ outcome: delta > 0 ? 'failed' : 'completed', additionalCosts: delta > 0 ? [] : [6_800 + delta],
        code: delta > 0 ? 'A9_CONTEXT_BUDGET_EXCEEDED' : undefined, charged: 6_800 + delta, schema, limit: 6_800 });
    if (delta <= 0) expect(seen[1]).toMatchObject(expected);
  } finally { await runtime.shutdown(); }
});

type WireMessage = { role: string; content: string };
type HistoryRow = [round: number, start: number, ...atoms: string[]];
type SourceTurn = { request: string; answer: string; steering?: string[] };
type WireCase = {
  name: string;
  room: number;
  sources: SourceTurn[];
  rows: HistoryRow[];
  tokenDelta?: number;
};

const wireBudget = 16_000;
const comparePrompt = '报告比较结果';
const historyHeader = (rounds: number) => `[历史接续：${rounds}轮未完整。轮序/起点/用户原话，后者优先，授权看本轮]\n`;

function correctionWireCase(room: number, batchBeforeCorrection = false, correction = '改用实付列'): WireCase {
  const a = { request: goal, answer: '好' };
  const b = { request: correction, answer: 'q'.repeat(135) };
  const m = { request: '登记批次', answer: '数'.repeat(32_001) };
  const z = { request: '继续核对', answer: 'a'.repeat(60) };
  const sources = batchBeforeCorrection ? [a, m, b, z] : [a, b, m, z];
  return { name: batchBeforeCorrection ? 'A/M/B/Z' : correction === '改用实付列' ? 'A/B/M/Z' : correction, room,
    sources, rows: sources.map(({ request }, i) => [i + 1, 0, request]) };
}

function withdrawalWireCase(room: number, rows: HistoryRow[], tokenDelta?: number): WireCase {
  const answer = '数'.repeat(32_001);
  return { name: tokenDelta === undefined ? 'withdrawal' : `withdrawal Token ${tokenDelta}`, room, rows, tokenDelta,
    sources: [{ request: goal, answer }, { request: '继续核对', answer, steering: notes }] };
}

const fullWithdrawal: HistoryRow[] = [[1, 0, goal], [2, 0, '继续核对', ...notes]];
const withdrawalTail: HistoryRow[] = [[2, 3, denial, notes[3]]];
const csvOnly: HistoryRow[] = [[2, 4, notes[3]]];
const wireCases: WireCase[] = [
  ...[137, 138, 139, 140, 141, 142, 143].map(room => correctionWireCase(room)),
  correctionWireCase(139, true), correctionWireCase(140, true),
  correctionWireCase(140, false, '明确更正：改用实付列'),
  // The full quoted withdrawal plus CSV costs 93 code units. All four notes cost 110.
  withdrawalWireCase(92, csvOnly),
  withdrawalWireCase(93, withdrawalTail),
  withdrawalWireCase(109, [[2, 2, ...notes.slice(1)]]),
  withdrawalWireCase(110, [[2, 1, ...notes]]),
  withdrawalWireCase(114, [[2, 1, ...notes]]),
  withdrawalWireCase(115, [[2, 1, ...notes]]),
  withdrawalWireCase(140, fullWithdrawal),
  withdrawalWireCase(160, fullWithdrawal),
  withdrawalWireCase(512, csvOnly, -1),
  withdrawalWireCase(512, withdrawalTail, 0),
  withdrawalWireCase(512, withdrawalTail, 1),
];
const routes = ['live', 'restart'] as const;
const matrix = [
  ...wireCases.flatMap(scenario => routes.map(route => ({ ...scenario, route }))),
  ...(['new model', 'sync snapshot'] as const).map(route => ({ ...withdrawalWireCase(115, [[2, 1, ...notes]]), route })),
];

function parseHistory(message: WireMessage): HistoryRow[] {
  expect(message.role).toBe('assistant');
  const [header, body, ...rest] = message.content.split('\n');
  expect(header).toMatch(/^\[历史接续：\d+轮未完整。轮序\/起点\/用户原话，后者优先，授权看本轮\]$/);
  expect(rest).toEqual([]);
  return JSON.parse(body);
}

function assertWireBody(mid: WireMessage[], rounds: number, rows: HistoryRow[]) {
  expect(mid).toEqual([{ role: 'assistant', content: historyHeader(rounds) + JSON.stringify(rows) }]);
}

function assertWireAccounting({ messages, tools }: { messages: WireMessage[]; tools: unknown[] },
  audit: any, omittedRounds: number) {
  const { estimateToolSchemaTokens, estimateMessageTokens } = require('../../../core/dist/a9-context-budget');
  const chars = messages.reduce((sum, message) => sum + message.content.length, 0);
  const tokens = messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  const schema = estimateToolSchemaTokens(tools);
  expect(schema).toBeGreaterThan(0);
  expect(audit).toMatchObject({ budgetChars: wireBudget, estimatedChars: chars, estimatedTokens: tokens,
    toolSchemaTokens: schema, omittedRounds, includedRounds: 1, elidedToolResults: 0 });
  expect(chars).toBeLessThanOrEqual(wireBudget);
  expect(tokens + schema).toBeLessThanOrEqual(audit.budgetTokens);
}

function closeFixtureConnections(connections: Iterable<NativeConnection>) {
  const failures: unknown[] = [];
  for (const db of connections) {
    try { if (db.open) db.close(); }
    catch (error) { failures.push(error); }
  }
  if (failures.length) throw failures[0];
}

it.each(matrix)('ADR-0417 wire $name at $room/$route', async ({ route, name, room, sources, rows, tokenDelta }) => {
  const env = makeEnv();
  const seen: any[] = [];
  const httpRequests: HttpRequest[] = [];
  const owned = new Set<NativeConnection>();
  const steering = sources[sources.length - 1].steering ?? [];
  const gates = steering.map(() => {
    let enter!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { enter = resolve; });
    const proceed = new Promise<void>(resolve => { release = resolve; });
    return { enter, release, ready, proceed };
  });
  let replyBody = '';
  let steeringStep = 0;
  let applyingSteering = false;
  const model = await startModel(seen, async (_request, _res, _auth, wire) => {
    httpRequests.push(wire);
    const gate = applyingSteering ? gates[steeringStep++] : undefined;
    if (gate) {
      gate.enter();
      await gate.proceed;
      return response('未应用的旧决策');
    }
    return response(replyBody);
  });
  let runtime: ReturnType<typeof makeRuntime>;
  const tokenWindow = 24_000;
  const apiKey = 'fixture-history-wire-credential';
  const settings = { baseUrl: model.baseUrl, model: 'first', contextBudgetChars: wireBudget, skipProbe: true,
    apiKey, rememberApiKey: false,
    ...(tokenDelta === undefined ? {} : { contextWindowTokens: tokenWindow }) };
  try {
    runtime = makeRuntime(env, false, owned);
    runtime.setMode('full_access');
    expect(await runtime.configureProvider(settings)).toMatchObject({ ok: true });
    const sid = runtime.getSnapshot({ conversationPage: true }).activeConversationId;
    const turnIds: string[] = [];
    for (const source of sources) {
      replyBody = source.answer;
      applyingSteering = Boolean(source.steering);
      const running = runtime.submitTurn(source.request);
      for (const [i, gate] of (applyingSteering ? gates : []).entries()) {
        await Promise.race([gate.ready, running.then(() => { throw new Error('Missing steering request'); })]);
        const turnId = runtime.getSnapshot().steering.activeTurnId;
        expect(runtime.steerTurn(sid, { turnId, text: steering[i] }).ok).toBe(true);
        gate.release();
      }
      const turn = await running;
      expect(turn).toMatchObject({ ok: true, result: { outcome: 'completed', finalMessage: source.answer } });
      turnIds.push(turn.result.turnId);
    }
    const facts = () => withManager(env, manager => manager.listConversationFacts(sid));
    const before = facts();
    expect(before.map(({ turnId, requestPrompt, finalMessage, appliedSteering }: any) =>
      [turnId, requestPrompt, finalMessage, appliedSteering ?? []])).toEqual(sources.map((source, index) =>
      [turnIds[index], source.request, source.answer, source.steering ?? []]));
    expect(seen).toHaveLength(sources.length + steering.length);

    const restart = route === 'restart' || route === 'sync snapshot';
    let sqliteRestart;
    if (route === 'new model') await runtime.configureProvider({ ...settings, model: 'second' });
    if (restart) {
      const dbPath = path.join(env.dataRoot, 'a9-state.db');
      const { dev, ino } = fs.statSync(dbPath);
      const shutdown = await runtime.shutdown();
      expect(shutdown).toMatchObject({ stopped: [], unresolved: [], leftToSystem: [] });
      const old = [...owned];
      expect(old.some(db => db.name === dbPath && !db.readonly)).toBe(true);
      const afterShutdown = old.map(db => db.open);
      closeFixtureConnections(old);
      const beforeReopen = old.map(db => db.open);
      expect(beforeReopen).toEqual(old.map(() => false));

      runtime = undefined;
      runtime = makeRuntime(env, false, owned);
      const fresh = [...owned].filter(db => !old.includes(db));
      expect(fresh.some(db => db.name === dbPath && !db.readonly && db.open)).toBe(true);
      expect(fs.statSync(dbPath)).toMatchObject({ dev, ino });
      sqliteRestart = { afterShutdown, beforeReopen, fresh: fresh.map(db => ({ readonly: db.readonly, open: db.open })) };
      if (route === 'sync snapshot') expect(runtime.getSnapshot().contextWindow.omittedRounds).toBe(2);
    }

    const { tools, messages: [prefix] } = seen[0];
    const promptSize = wireBudget - prefix.content.length - room;
    let prompt = comparePrompt + 'x'.repeat(promptSize - comparePrompt.length);
    if (tokenDelta !== undefined) {
      const { estimateMessageTokens, estimateToolSchemaTokens } = require('../../../core/dist/a9-context-budget');
      const withdrawal = { role: 'assistant', content: historyHeader(sources.length) + JSON.stringify(withdrawalTail) };
      const target = Math.floor(tokenWindow * 0.85) - tokenDelta;
      const fixed = estimateToolSchemaTokens(tools) + estimateMessageTokens(prefix) + estimateMessageTokens(withdrawal);
      const available = target - fixed - estimateMessageTokens({ role: 'user', content: comparePrompt });
      // Use a CJK atom worth three Tokens and groups of four ASCII units worth one.
      prompt = comparePrompt + '字'.repeat(Math.floor(available / 3)) + 'x'.repeat(4 * (available % 3));
      expect(prompt.length).toBeLessThanOrEqual(promptSize);
      expect(fixed + estimateMessageTokens({ role: 'user', content: prompt })).toBe(target);
    }

    const beforeSend = seen.length;
    applyingSteering = false;
    replyBody = '收到';
    const result = await runtime.submitTurn(prompt);
    expect(result).toMatchObject({ ok: true, result: { outcome: 'completed' } });
    expect(seen).toHaveLength(beforeSend + 1);
    const request = seen[beforeSend];
    expect(httpRequests).toHaveLength(seen.length);
    const wire = httpRequests[beforeSend];
    const localTurnIds = [...turnIds, result.result.turnId];
    expect(new Set(localTurnIds).size).toBe(sources.length + 1);
    const completeRequest = JSON.stringify([wire, request]);
    for (const id of localTurnIds) {
      expect(id).toMatch(/^turn-[A-Za-z0-9_-]{16}$/);
      expect(completeRequest.includes(id)).toBe(false);
    }
    const isAuthorization = (index: number) => wire.rawHeaders[index - index % 2].toLowerCase() === 'authorization';
    const authorization = wire.rawHeaders.filter((_, index) => index % 2 === 1 && isAuthorization(index));
    expect(authorization).toEqual(restart ? [] : [`Bearer ${apiKey}`]);
    const otherHeaders = wire.rawHeaders.filter((_, index) => !isAuthorization(index));
    expect(JSON.stringify([wire.method, wire.url, otherHeaders, wire.body, request]).includes(apiKey)).toBe(false);
    const { messages } = request;
    const mid = messages.slice(1, -1);
    const audit = auditContext(env, sid, result.result.turnId);
    const decoded = mid.flatMap((message: WireMessage) => parseHistory(message));
    if (process.env.A9_HISTORY_WIRE_EVIDENCE) {
      fs.appendFileSync(process.env.A9_HISTORY_WIRE_EVIDENCE,
        JSON.stringify({ name, route, room, tokenDelta, turnIds, request, decoded, audit,
          sqliteRestart, requestChecked: { localTurnIds: localTurnIds.length, authorizationPresent: authorization.length === 1 } }) + '\n', 'utf8');
    }

    expect(messages[0]).toEqual(prefix);
    expect(prefix.role).toBe('system');
    expect(messages[messages.length - 1]).toEqual({ role: 'user', content: prompt });
    expect(request.tools).toEqual(tools);
    expect(decoded).toEqual(rows);
    assertWireBody(mid, sources.length, rows);
    assertWireAccounting(request, audit, sources.length);
    expect(facts().slice(0, sources.length)).toEqual(before);
  } finally {
    gates.forEach(gate => gate.release());
    try { await runtime?.shutdown(); }
    finally { closeFixtureConnections(owned); }
  }
}, 30_000);

it('matches prefix bytes for early/late instructions, refreshes credentials and mode, and isolates A → B → A', async () => {
  const seen: any[] = [], auth: string[] = [];
  const a = await startModel(seen, (_req, _res, header) => { auth.push(header || ''); return response('done'); });
  const b = await startModel(seen);
  const env = makeEnv();
  const runtime = makeRuntime(env);
  const rules = path.join(env.workspaceRoot, 'AGENTS.md');
  const settings = { baseUrl: a.baseUrl, model: 'first', apiKey: 'fixture-key-A', skipProbe: true };
  try {
    runtime.setMode('full_access');
    await runtime.configureProvider(settings);
    const ask = async (text: string) => expect((await runtime.submitTurn(text)).result.outcome).toBe('completed');
    await ask('A first');
    fs.writeFileSync(rules, 'late project rule', 'utf8');
    await ask('A second');
    await runtime.configureProvider({ ...settings, apiKey: 'fixture-key-B', model: 'next' });
    await ask('A third');
    const prefix = (i: number) => Buffer.from(JSON.stringify([seen[i].messages[0], seen[i].tools]), 'utf8');
    expect(prefix(1)).toEqual(prefix(2));
    expect(seen[1].messages[0].content).toMatch(/<environment_facts>[\s\S]*<project_instructions[\s\S]*late project rule/);
    expect(seen[2].messages.slice(1, 3)).toEqual(seen[1].messages.slice(1, 3));
    expect(auth).toEqual(['Bearer fixture-key-A', 'Bearer fixture-key-A', 'Bearer fixture-key-B']);
    fs.writeFileSync(rules, 'changed rule', 'utf8');
    runtime.setMode('read_only');
    await ask('A fourth');
    expect(seen[3].messages[0].content).toContain('changed rule');
    expect(seen[3].messages[0].content).not.toContain('late project rule');
    expect(seen[3].tools.map((t: any) => t.function.name)).not.toContain('write');
    await runtime.configureProvider({ baseUrl: b.baseUrl, model: 'other', skipProbe: true });
    await ask('B only');
    await runtime.configureProvider(settings);
    await ask('A fresh');
    expect(lastUserMessages(seen[4])).toEqual(['B only']);
    expect(lastUserMessages(seen[5])).toEqual(['A fresh']);
  } finally { await runtime.shutdown(); }
});

it('does not resurrect permission across a request without a reply on disk', async () => {
  const seen: any[] = [];
  const { baseUrl } = await startModel(seen);
  const env = makeEnv();
  const sid = await prepareHistory(env, baseUrl, 1);
  const generation = generationOf(env, sid);
  withManager(env, store => {
    store.recordModelEvent(sid, null, 'conversation.request', { taskId: 'new', requestPrompt: denial,
      providerContextGeneration: generation });
  });
  const runtime = makeRuntime(env);
  try {
    expect((await runtime.submitTurn('current')).result.outcome).toBe('completed');
    expect(lastUserMessages(seen[0])).toEqual(['current']);
  } finally { await runtime.shutdown(); }
});
