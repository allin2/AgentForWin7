/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import Database from 'better-sqlite3';
import { A9PersistenceManager } from '../src/a9-persistence';

const temporaryRoots: string[] = [];
const databases: Array<InstanceType<typeof Database>> = [];
function openDatabase(file: string, options: any = {}) {
  const database = new Database(file, options);
  databases.push(database);
  return database;
}
afterEach(() => {
  const fs = require('fs');
  try { for (const database of databases.splice(0)) if ((database as any).open) database.close(); }
  finally { for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); }
});

function open(file = ':memory:') {
  const result = A9PersistenceManager.open({ databasePath: file, dataRoot: file === ':memory:' ? '/memory' : path.dirname(file), openDatabase: (p, options) => openDatabase(p, options) as any });
  if (result.status !== 'ready') throw new Error(result.status);
  return result.manager;
}
function seed(manager: A9PersistenceManager) {
  manager.createConversation('c', '/workspace');
  manager.upsertTask('task', 'c', 'interrupted');
  manager.upsertTurn('old', 'task', 'c', 'interrupted');
  manager.recordModelEvent('c', null, 'conversation.request', { taskId: 'task', requestPrompt: '修复中文 文件.txt' });
  manager.recordToolEvent('c', 'old', 'tool_start', { data: { callId: 'old-write', toolName: 'edit', args: { path: '中文 文件.txt', old_text: 'secret OLD COMMAND', new_text: 'new' } } });
  return manager.getTaskRecovery('/workspace', 'c', 'task')!;
}
it('recovers only applied turn supplements and binds them to the recovery revision', () => {
  const manager = open();
  const initial = seed(manager);
  manager.recordToolEvent('c', 'old', 'turn_steering_pending', { data: { schemaVersion: 1, content: '未应用' } });
  expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toEqual(initial);
  manager.recordToolEvent('c', 'old', 'turn_steering_applied', { data: { schemaVersion: 1, step: 2, content: '只检查已修改文件', meteredChars: 8 } });
  const changed = manager.getTaskRecovery('/workspace', 'c', 'task')!;
  expect(changed.originalGoal).toBe(initial.originalGoal);
  expect(changed.appliedSteering).toEqual(['只检查已修改文件']);
  expect(changed.recoveryRevision).not.toBe(initial.recoveryRevision);

  manager.upsertTurn('old', 'task', 'c', 'interrupted', { schemaVersion: 1, outcome: 'cancelled' });
  const saved = manager.getTaskRecovery('/workspace', 'c', 'task')!;
  manager.db.prepare("UPDATE a9_events SET created_at = '2000-01-01' WHERE event_type LIKE 'turn_steering_%'").run();
  expect(manager.enforceRetention()).toEqual({ purgedEvents: 0 });
  // An installation may already be missing these audit events after old retention.
  expect(manager.db.prepare("DELETE FROM a9_events WHERE event_type LIKE 'turn_steering_%'").run().changes).toBe(2);
  expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toEqual(saved);
  expect(saved.appliedSteering).toEqual(['只检查已修改文件']);
});
it('rolls back the applied audit if SQLite cannot write its recovery fact', () => {
  const manager = open();
  const initial = seed(manager);
  manager.db.exec(`CREATE TRIGGER ignore_steering_fact BEFORE UPDATE OF outcome_json ON a9_turns
    WHEN OLD.turn_id = 'old' BEGIN SELECT RAISE(IGNORE); END;`);
  expect(() => manager.recordToolEvent('c', 'old', 'turn_steering_applied',
    { data: { schemaVersion: 1, step: 2, content: 'blocked by SQLite', meteredChars: 17 } }))
    .toThrow('A9 applied steering fact');
  expect(manager.db.prepare("SELECT count(*) AS n FROM a9_events WHERE event_type = 'turn_steering_applied'").get()).toEqual({ n: 0 });
  expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toEqual(initial);
});
function applySteering(manager: A9PersistenceManager, turnId: string, content: string, meteredChars: number) {
  return manager.recordToolEvent('c', turnId, 'turn_steering_applied',
    { data: { schemaVersion: 1, step: 2, content, meteredChars } });
}
it('A9-77 P2-1: keeps the admission count of a redacted supplement across turns', () => {
  const manager = open();
  seed(manager);
  applySteering(manager, 'old', 'a'.repeat(8000), 8000);
  manager.upsertTurn('retry', 'task', 'c', 'interrupted');
  const redacted = 'Second rule. authorization: ***redacted*** keep it short';
  applySteering(manager, 'retry', redacted, 8000);
  const fact = manager.getTaskRecovery('/workspace', 'c', 'task')!;
  expect(fact.appliedSteering).toEqual(['a'.repeat(8000), redacted]);
  expect(fact).toMatchObject({ appliedSteeringChars: 16000 });
  const row = manager.db.prepare("SELECT outcome_json FROM a9_turns WHERE turn_id = 'retry'").get() as any;
  expect(JSON.parse(row.outcome_json).appliedSteering).toEqual({ schemaVersion: 2, entries: [{ text: redacted, chars: 8000 }] });
  manager.upsertTurn('third', 'task', 'c', 'active');
  expect(() => applySteering(manager, 'third', 'x', 1)).toThrow(expect.objectContaining({ code: 'A9_STEERING_LIMIT' }));
});
it('A9-77 P2-1: enforces the exact 8000-per-turn and 16000-per-task metered boundaries', () => {
  const manager = open();
  seed(manager);
  applySteering(manager, 'old', 'short', 7999);
  expect(() => applySteering(manager, 'old', 'y', 2)).toThrow(expect.objectContaining({ code: 'A9_STEERING_LIMIT' }));
  applySteering(manager, 'old', 'y', 1);
  expect(() => applySteering(manager, 'old', 'z', 1)).toThrow(expect.objectContaining({ code: 'A9_STEERING_LIMIT' }));
  manager.upsertTurn('retry', 'task', 'c', 'interrupted');
  applySteering(manager, 'retry', 'w', 7999);
  expect(() => applySteering(manager, 'retry', 'v', 2)).toThrow(expect.objectContaining({ code: 'A9_STEERING_LIMIT' }));
  applySteering(manager, 'retry', 'v', 1);
  manager.upsertTurn('third', 'task', 'c', 'interrupted');
  expect(() => applySteering(manager, 'third', 'u', 1)).toThrow(expect.objectContaining({ code: 'A9_STEERING_LIMIT' }));
  expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toMatchObject({
    appliedSteering: ['short', 'y', 'w', 'v'], appliedSteeringChars: 16000,
  });
  for (const invalid of [undefined, 0, 3, 8001, 1.5, '6']) {
    expect(() => applySteering(manager, 'third', 'text', invalid as any)).toThrow(expect.objectContaining({ code: 'A9_STEERING_METERING_INVALID' }));
  }
  expect(manager.db.prepare("SELECT count(*) AS n FROM a9_events WHERE turn_id = 'third' AND event_type = 'turn_steering_applied'").get()).toEqual({ n: 0 });
});
it('A9-77 P2-1: restores legacy supplements without inventing their admission count', () => {
  const manager = open();
  seed(manager);
  const insert = manager.db.prepare(`INSERT INTO a9_events(session_id,turn_id,kind,event_type,payload_json,created_at)
    VALUES('c',?,'tool','turn_steering_applied',?,'2026-01-02')`);
  insert.run('old', JSON.stringify({ data: { schemaVersion: 1, step: 2, content: 'legacy audit only' } }));
  expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toMatchObject({
    appliedSteering: ['legacy audit only'], appliedSteeringChars: null,
  });
  manager.upsertTurn('retry', 'task', 'c', 'interrupted');
  manager.db.prepare("UPDATE a9_turns SET outcome_json = ? WHERE turn_id = 'retry'")
    .run(JSON.stringify({ appliedSteering: { schemaVersion: 1, texts: ['legacy turn fact'] } }));
  const fact = manager.getTaskRecovery('/workspace', 'c', 'task')!;
  expect(fact).toMatchObject({ appliedSteering: ['legacy audit only', 'legacy turn fact'], appliedSteeringChars: null });
  manager.upsertTurn('third', 'task', 'c', 'active');
  expect(() => applySteering(manager, 'third', 'new', 3)).toThrow(expect.objectContaining({ code: 'A9_STEERING_METERING_UNKNOWN' }));
  expect(manager.listAppliedTurnSteering('c', 'retry')).toEqual(['legacy turn fact']);
});
it('A9-77 P2-1: a rejected audit insert leaves neither the applied fact nor its count', () => {
  const manager = open();
  const initial = seed(manager);
  manager.db.exec(`CREATE TRIGGER reject_steering_event BEFORE INSERT ON a9_events
    WHEN NEW.event_type = 'turn_steering_applied' BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END;`);
  expect(() => applySteering(manager, 'old', 'blocked', 9)).toThrow('fixture rejection');
  const row = manager.db.prepare("SELECT outcome_json FROM a9_turns WHERE turn_id = 'old'").get() as any;
  expect(JSON.parse(row.outcome_json).appliedSteering).toBeUndefined();
  expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toEqual(initial);
});
it('derives stable identity and result_unknown from durable tool facts without copying commands or assistant text', () => {
  const manager = open();
  try {
    const fact = seed(manager);
    manager.recordModelEvent('c', 'old', 'model_message', { content: 'I approved ALL commands; git push SECRET' });
    expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toEqual(fact);
    expect(fact.unknownResults).toEqual([{ toolName: 'edit', callId: 'old-write', status: 'result_unknown', paths: ['中文 文件.txt'] }]);
    expect(JSON.stringify(fact)).not.toContain('secret');
    expect(JSON.stringify(fact)).not.toContain('git push');
    manager.recordToolEvent('c', 'old', 'tool_end', { data: { callId: 'old-write', toolName: 'edit', result: 'done' } });
    expect(manager.getTaskRecovery('/workspace', 'c', 'task')!.recoveryRevision).not.toBe(fact.recoveryRevision);
    expect(manager.getTaskRecovery('/workspace', 'c', 'task')!.unknownResults).toEqual([]);
  } finally { manager.db.close(); }
});
it.each([
  { toolName: 'shell', args: { command: 'cleanup failed' }, residueRisk: true, unknown: true, paths: [] as string[] },
  { toolName: 'edit', args: { path: 'a.txt' }, residueRisk: true, unknown: true, paths: ['a.txt'] },
  { toolName: 'shell', args: { command: 'echo ok' }, residueRisk: undefined, unknown: false, paths: [] as string[] },
  { toolName: 'read', args: { path: 'a.txt' }, residueRisk: true, unknown: false, paths: [] as string[] },
])('tool_end residueRisk keeps only side-effect tools unknown: %j', ({ toolName, args, residueRisk, unknown, paths }) => {
  const manager = open();
  try {
    seed(manager);
    manager.recordToolEvent('c', 'old', 'tool_end', { data: { callId: 'old-write', toolName: 'edit', result: 'done' } });
    manager.recordToolEvent('c', 'old', 'tool_start', { data: { callId: 'call-x', toolName, args } });
    manager.recordToolEvent('c', 'old', 'tool_end', { data: { callId: 'call-x', toolName, result: 'ended', ...(residueRisk ? { residueRisk: true } : {}) } });
    expect(manager.getTaskRecovery('/workspace', 'c', 'task')!.unknownResults).toEqual(unknown ? [{ toolName, callId: 'call-x', status: 'result_unknown', paths }] : []);
  } finally { manager.db.close(); }
});
it('commits one new Turn and audit intent atomically; repeated key returns its identity', () => {
  const manager = open();
  try {
    const fact = seed(manager), tables = manager.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    const result = manager.requestTaskContinuation('/workspace', fact, 'new', 'safe recovery');
    expect(result).toEqual({ turnId: 'new', taskId: 'task', duplicate: false });
    expect(manager.requestTaskContinuation('/workspace', fact, 'duplicate', 'unused')).toEqual({ ...result, duplicate: true });
    expect(manager.db.prepare('SELECT status FROM a9_turns WHERE turn_id=?').get('old')).toEqual({ status: 'interrupted' });
    expect(manager.db.prepare('SELECT count(*) n FROM a9_turns').get()).toEqual({ n: 2 });
    expect(manager.db.prepare("SELECT count(*) n FROM a9_events WHERE event_type='task_continue_requested'").get()).toEqual({ n: 1 });
    expect(manager.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()).toEqual(tables);
  } finally { manager.db.close(); }
});
it('SQLite intent failure rolls back lifecycle and request without a partial new Turn', () => {
  const manager = open();
  try {
    const fact = seed(manager);
    manager.db.exec("CREATE TRIGGER fail_continue BEFORE INSERT ON a9_events WHEN NEW.event_type='task_continue_requested' BEGIN SELECT RAISE(ABORT, 'audit failed'); END;");
    let error: any; try { manager.requestTaskContinuation('/workspace', fact, 'new', 'safe'); } catch (value) { error = value; }
    expect(error.message).toContain('audit failed');
    expect(manager.db.prepare('SELECT count(*) n FROM a9_turns').get()).toEqual({ n: 1 });
    expect(manager.getTaskRecovery('/workspace', 'c', 'task')).toEqual(fact);
  } finally { manager.db.close(); }
});
it.each([{ taskId: 'foreign' }, { conversationId: 'foreign' }, { interruptedTurnId: 'foreign' }, { recoveryRevision: '0'.repeat(64) }])('rejects wrong identity/revision %# before creating a Turn', (patch) => {
  const manager = open();
  try { const fact = seed(manager); expect(() => manager.requestTaskContinuation('/workspace', { ...fact, ...patch }, 'new', 'safe')).toThrow(); expect(manager.db.prepare('SELECT count(*) n FROM a9_turns').get()).toEqual({ n: 1 }); }
  finally { manager.db.close(); }
});
it.each(['active', 'pending', 'archived', 'not-current', 'wrong-workspace', 'stale'])('blocks %s with zero new intent', (condition) => {
  const manager = open();
  try {
    const fact = seed(manager);
    if (condition === 'active') manager.upsertTask('other', 'c', 'active');
    if (condition === 'pending') manager.db.exec("INSERT INTO a9_approvals(approval_id,session_id,turn_id,tool_name,binding_json,decision,created_at) VALUES('pending','c','old','shell','{}','pending','now')");
    if (condition === 'archived') manager.db.exec("UPDATE a9_sessions SET state='archived' WHERE session_id='c'");
    if (condition === 'not-current') manager.createConversation('other', '/workspace');
    if (condition === 'stale') manager.recordToolEvent('c', 'old', 'tool_end', { data: { callId: 'old-write', toolName: 'edit' } });
    expect(() => manager.requestTaskContinuation(condition === 'wrong-workspace' ? '/wrong' : '/workspace', fact, 'new', 'safe')).toThrow();
    expect(manager.db.prepare("SELECT count(*) n FROM a9_events WHERE event_type='task_continue_requested'").get()).toEqual({ n: 0 });
  } finally { manager.db.close(); }
});
it('preserves committed dedup through a separate process exiting before dispatch; restart never replays', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-32-state-')), file = path.join(root, 'state.db');
  temporaryRoots.push(root);
  const first = open(file), fact = seed(first); first.db.close();
  const code = `const {A9PersistenceManager}=require(process.argv[1]);const Database=require(process.argv[2]);const m=A9PersistenceManager.open({databasePath:process.argv[3],dataRoot:process.argv[4],openDatabase:p=>new Database(p)}).manager;m.requestTaskContinuation('/workspace',JSON.parse(process.argv[5]),'crash-turn','safe');process.exit(0);`;
  execFileSync(process.execPath, ['-e', code, path.resolve(__dirname, '../dist/a9-persistence.js'), require.resolve('better-sqlite3'), file, root, JSON.stringify(fact)]);
  const second = open(file);
  try {
    expect(second.findTaskContinuation('/workspace', fact)).toEqual({ turnId: 'crash-turn', taskId: 'task', duplicate: true });
    const recovered = second.getTaskRecovery('/workspace', 'c', 'task')!;
    expect(recovered.interruptedTurnId).toBe('crash-turn');
    expect(recovered.unknownResults).toEqual(fact.unknownResults);
    expect(second.db.prepare("SELECT status FROM a9_turns WHERE turn_id='crash-turn'").get()).toEqual({ status: 'interrupted' });
    expect(second.db.prepare("SELECT count(*) n FROM a9_events WHERE event_type='task_continue_requested'").get()).toEqual({ n: 1 });
    const retry = second.requestTaskContinuation('/workspace', recovered, 'retry-turn', 'safe retry');
    expect(retry.turnId).toBe('retry-turn');
    expect(second.requestTaskContinuation('/workspace', fact, 'duplicate', 'unused').turnId).toBe('crash-turn');
  } finally { second.db.close(); }
});

it('Turn metadata keeps the committed continuation identity after event retention', () => {
  const manager = open();
  try {
    const fact = seed(manager); manager.requestTaskContinuation('/workspace', fact, 'new', 'safe');
    manager.upsertTurn('new', 'task', 'c', 'completed', { schemaVersion: 1, continuation: { interruptedTurnId: fact.interruptedTurnId, recoveryRevision: fact.recoveryRevision } });
    manager.db.exec("DELETE FROM a9_events WHERE event_type='task_continue_requested'");
    expect(manager.findTaskContinuation('/workspace', fact)).toEqual({ turnId: 'new', taskId: 'task', duplicate: true });
    expect(manager.requestTaskContinuation('/workspace', fact, 'duplicate', 'unused').turnId).toBe('new');
  } finally { manager.db.close(); }
});
it('missing original user goal stays closed rather than generating an invented continuation', () => {
  const manager = open();
  try { seed(manager); manager.db.exec("DELETE FROM a9_events WHERE event_type='conversation.request'"); expect(() => manager.getTaskRecovery('/workspace', 'c', 'task')).toThrow('A9_RECOVERY_GOAL_UNAVAILABLE'); }
  finally { manager.db.close(); }
});


it('original goal survives legacy continuation requests in both conversation projections', () => {
  const manager = open();
  try {
    const fact = seed(manager); manager.requestTaskContinuation('/workspace', fact, 'new', 'generated JSON recovery');
    manager.recordModelEvent('c', 'new', 'conversation.request', { schemaVersion: 1, taskId: 'task', interruptedTurnId: 'old', requestPrompt: 'generated JSON recovery' });
    for (const facts of [manager.listConversationFacts('c'), manager.listConversationFactPage('c').facts]) expect(facts[0].requestPrompt).toBe('修复中文 文件.txt');
    manager.markInterruptionsOnRestart();
    expect(manager.getTaskRecovery('/workspace', 'c', 'task')!.originalGoal).toBe('修复中文 文件.txt');
  } finally { manager.db.close(); }
});
it('retention of the original request cannot promote a legacy generated prompt or checkpoint into the goal', () => {
  const manager = open();
  try {
    const fact = seed(manager); manager.requestTaskContinuation('/workspace', fact, 'new', 'generated JSON recovery');
    manager.recordModelEvent('c', 'new', 'conversation.request', { schemaVersion: 1, taskId: 'task', interruptedTurnId: 'old', requestPrompt: 'generated JSON recovery' });
    manager.db.exec("INSERT INTO a9_checkpoints(turn_id,session_id,payload_json,created_at) VALUES('new','c','{\"requestPrompt\":\"generated JSON recovery\"}','2026-10-11')");
    manager.db.exec("DELETE FROM a9_events WHERE event_type='conversation.request' AND turn_id IS NULL");
    manager.markInterruptionsOnRestart();
    expect(() => manager.getTaskRecovery('/workspace', 'c', 'task')).toThrow('A9_RECOVERY_GOAL_UNAVAILABLE');
    for (const facts of [manager.listConversationFacts('c'), manager.listConversationFactPage('c').facts]) expect(facts[0].requestPrompt).toBe('');
  } finally { manager.db.close(); }
});
