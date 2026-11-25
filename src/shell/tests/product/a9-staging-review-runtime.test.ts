/// <reference path="./better-sqlite3.d.ts" />
/**
 * Staging independent-review P2: damaged metadata of the active conversation must not make the
 * Runtime unstartable. The Runtime is real, SQLite is real, the model is a local HTTP fixture that
 * counts requests. Fails on c6ce8d68 (runtime creation throws on every start) and passes with the fix.
 */
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';

const { createA9AgentRuntime } = require('../../product/a9-agent-runtime') as any;
const PREFIX = 'a9-staging-review-';
const DAMAGED = '{"modeOverride":{"version":1';

const roots: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()));
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  expect(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith(PREFIX))).toEqual([]);
});

function startModel(requests: string[]): Promise<{ baseUrl: string }> {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => { requests.push(String(req.url)); res.writeHead(500); res.end(); });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve({ baseUrl: `http://127.0.0.1:${(server.address() as any).port}` }));
  });
}

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  roots.push(root);
  const workspaceRoot = path.join(root, 'ws');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(workspaceRoot);
  fs.mkdirSync(dataRoot);
  return { workspaceRoot, dataRoot, dbPath: path.join(dataRoot, 'a9-state.db') };
}

const makeRuntime = (env: ReturnType<typeof makeEnv>, ownerId: string) => createA9AgentRuntime({
  workspaceRoot: env.workspaceRoot, dataRoot: env.dataRoot, ownerId,
  openDatabase: (file: string, options?: { readonly?: boolean }) => new Database(file, options?.readonly ? { readonly: true } : {}),
});

function rawMetadata(env: ReturnType<typeof makeEnv>, sessionId: string): string {
  const db = new Database(env.dbPath);
  try { return (db.prepare('SELECT metadata_json FROM a9_sessions WHERE session_id = ?').get(sessionId) as any).metadata_json; }
  finally { db.close(); }
}

function turnRecords(env: ReturnType<typeof makeEnv>, sessionId: string) {
  const db = new Database(env.dbPath);
  try {
    return ['a9_tasks', 'a9_turns', 'a9_checkpoints'].map(table =>
      db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE session_id = ?`).get(sessionId));
  } finally { db.close(); }
}

describe('damaged active-conversation metadata with a persisted Provider', () => {
  it('starts, snapshots and switches repeatedly, keeps the damaged row byte-identical and blocks only that conversation\'s history', async () => {
    const env = makeEnv();
    const requests: string[] = [];
    const { baseUrl } = await startModel(requests);

    const first = makeRuntime(env, 'first');
    first.setMode('full_access');
    expect((await first.configureProvider({ baseUrl, model: 'm', apiKey: 'unit-key', skipProbe: true, remember: true })).ok).toBe(true);
    const damagedId: string = first.getSnapshot().activeConversationId;
    await first.shutdown();
    const db = new Database(env.dbPath);
    db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(DAMAGED, damagedId);
    db.close();

    // Two consecutive starts used to throw A9_CONVERSATION_METADATA_CORRUPT from createA9AgentRuntime.
    for (const owner of ['second', 'third']) {
      const runtime = makeRuntime(env, owner);
      expect(runtime.status).toBe('ready');
      const first = runtime.getSnapshot();
      const again = runtime.getSnapshot();
      expect(first.status).toBe('ready');
      expect(again.activeConversationId).toBe(damagedId);
      // Structured diagnostic, reported once per conversation despite repeated snapshots.
      const reports = again.persistenceDiagnostics.filter((item: any) => item.code === 'A9_CONVERSATION_METADATA_CORRUPT');
      expect(reports).toHaveLength(1);
      expect(rawMetadata(env, damagedId)).toBe(DAMAGED);
      await runtime.shutdown();
    }

    const runtime = makeRuntime(env, 'fourth');
    runtime.setMode('full_access');
    const recordsBefore = turnRecords(env, damagedId);
    const refused = await runtime.submitTurn('hello');
    expect(refused).toMatchObject({ ok: false, error: {
      code: 'A9_CONVERSATION_METADATA_CORRUPT', message: expect.stringContaining('无法确认 Provider 端点边界'),
    } });
    expect(requests).toEqual([]);
    expect(turnRecords(env, damagedId)).toEqual(recordsBefore);

    // Provider reconfiguration and other conversations stay available; the damaged row stays untouched.
    expect((await runtime.configureProvider({ baseUrl, model: 'm2', skipProbe: true })).ok).toBe(true);
    const healthy = runtime.createConversation();
    expect(healthy.ok).toBe(true);
    expect(runtime.getSnapshot().activeConversationId).toBe(healthy.conversationId);
    expect(runtime.activateConversation(damagedId)).toMatchObject({ ok: true });
    expect(runtime.getSnapshot().activeConversationId).toBe(damagedId);
    expect(await runtime.submitTurn('again')).toMatchObject({ ok: false, error: { code: 'A9_CONVERSATION_METADATA_CORRUPT' } });
    expect(requests).toEqual([]);
    expect(turnRecords(env, damagedId)).toEqual(recordsBefore);
    expect(rawMetadata(env, damagedId)).toBe(DAMAGED);
    await runtime.shutdown();
  });
});
