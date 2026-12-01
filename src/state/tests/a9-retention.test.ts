import Database from 'better-sqlite3';
import { A9PersistenceManager } from '../src';

const now = new Date('2026-12-01T00:00:00.000Z');
const expired = '2026-01-01T00:00:00.000Z';
let manager: A9PersistenceManager;

beforeEach(() => {
  const opened = A9PersistenceManager.open({
    databasePath: ':memory:', dataRoot: '/unused',
    openDatabase: (file, options) => new Database(file, options) as any,
  });
  if (opened.status !== 'ready') throw new Error(opened.status);
  manager = opened.manager;
  manager.createConversation('session', '/workspace');
  manager.createConversation('other', '/workspace');
});

afterEach(() => { manager?.db.close(); });

function event(turn: string | null, options: { session?: string; at?: string; payload?: string } = {}): number {
  return Number(manager.db.prepare(`INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at)
    VALUES (?, ?, 'model', 'conversation.request', ?, ?)`).run(
    options.session ?? 'session', turn, options.payload ?? '{}', options.at ?? expired,
  ).lastInsertRowid);
}

function remaining(): number[] {
  return (manager.db.prepare('SELECT id FROM a9_events ORDER BY id').all() as { id: number }[]).map(row => row.id);
}

it('keeps every protected aged fact, including task requests written before a Turn exists', () => {
  manager.upsertTask('active-task', 'session', 'active');
  manager.upsertTask('interrupted-task', 'session', 'interrupted');
  manager.upsertTask('done-task', 'session', 'completed');
  manager.upsertTurn('ended-in-active-task', 'active-task', 'session', 'completed');
  manager.upsertTurn('ended-in-interrupted-task', 'interrupted-task', 'session', 'cancelled');
  manager.upsertTurn('active-turn', 'done-task', 'session', 'active');
  manager.upsertTurn('interrupted-turn', 'done-task', 'session', 'interrupted');
  manager.upsertTurn('approval-turn', 'done-task', 'session', 'blocked');
  manager.upsertTurn('checkpoint-turn', 'done-task', 'session', 'completed_with_warnings');
  manager.upsertTurn('denied-turn', 'done-task', 'session', 'failed');
  manager.recordApproval({ approvalId: 'a1', sessionId: 'session', turnId: 'approval-turn',
    toolName: 'edit', binding: {}, decision: 'pending' });
  manager.recordApproval({ approvalId: 'a2', sessionId: 'session', turnId: 'denied-turn',
    toolName: 'edit', binding: {}, decision: 'denied' });
  manager.recordApproval({ approvalId: 'a3', sessionId: 'other', toolName: 'edit', binding: {}, decision: 'pending' });
  manager.saveCheckpoint({ turnId: 'checkpoint-turn', sessionId: 'session', payload: {} });
  manager.saveCheckpoint({ turnId: 'no-turn-checkpoint', sessionId: 'session', payload: {} });

  const keep = [
    event('ended-in-active-task'),
    event('ended-in-interrupted-task'),
    event(null, { payload: '{"taskId":"interrupted-task"}' }),
    event('active-turn'),
    event('interrupted-turn'),
    event('approval-turn'),
    event('checkpoint-turn'),
    event('no-turn-checkpoint'),
    event(null, { session: 'other' }),
  ];
  event('denied-turn');
  event('approval-turn', { session: 'other' });
  event('checkpoint-turn', { session: 'other' });
  event('wrong-turn', { session: 'other', payload: '{"taskId":"active-task"}' });
  event(null, { payload: '{truncated' });

  expect(manager.enforceRetention(now)).toEqual({ purgedEvents: 5 });
  expect(remaining()).toEqual(keep);
});

it('batches by ascending event ID, leaves the cutoff intact and handles clock rollback', () => {
  const first = event(null, { at: '2026-06-01T00:00:00.000Z' });
  const second = event(null);
  const third = event(null, { at: '2025-01-01T00:00:00.000Z' });
  const cutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const atCutoff = event(null, { at: cutoff });
  const newer = event(null, { at: now.toISOString() });

  expect(manager.enforceRetention(new Date('2024-01-01T00:00:00.000Z'), { maxEvents: 2 })).toEqual({ purgedEvents: 0 });
  expect(manager.enforceRetention(now, { maxEvents: 0 })).toEqual({ purgedEvents: 0 });
  expect(remaining()).toEqual([first, second, third, atCutoff, newer]);
  expect(manager.enforceRetention(now, { maxEvents: 2 })).toEqual({ purgedEvents: 2 });
  expect(remaining()).toEqual([third, atCutoff, newer]);
  expect(manager.enforceRetention(now, { maxEvents: 2 })).toEqual({ purgedEvents: 1 });
  expect(manager.enforceRetention(now, { maxEvents: 2 })).toEqual({ purgedEvents: 0 });
  expect(remaining()).toEqual([atCutoff, newer]);
});

it('rejects invalid limits and timestamps without deleting events', () => {
  const id = event(null);
  for (const maxEvents of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => manager.enforceRetention(now, { maxEvents })).toThrow(expect.objectContaining({ code: 'A9_RETENTION_LIMIT_INVALID' }));
  }
  expect(() => manager.enforceRetention(new Date(NaN))).toThrow(RangeError);
  expect(remaining()).toEqual([id]);
});
