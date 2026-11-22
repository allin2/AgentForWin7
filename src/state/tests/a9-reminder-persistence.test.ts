/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';
import { A9PersistenceManager, A9_REMINDER_LIST_LIMIT, A9_SCHEMA_VERSION, SqliteDatabase } from '../src';

const now = '2026-11-20T00:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString();

describe('A9-72 persisted reminders (ADR-0347)', () => {
  let root: string, manager: A9PersistenceManager;
  const open = () => {
    const outcome = A9PersistenceManager.open({ dataRoot: root, databasePath: path.join(root, 'state.db'),
      openDatabase: (file, options) => new Database(file, options) as unknown as SqliteDatabase });
    if (outcome.status !== 'ready') throw new Error(outcome.status);
    return outcome.manager;
  };
  const metadata = (id = 's') => JSON.parse((manager.db.prepare('SELECT metadata_json FROM a9_sessions WHERE session_id = ?').get(id) as any).metadata_json);
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'w7ca-a9-72-'));
    manager = open(); manager.createConversation('s', root);
  });
  afterEach(() => { try { manager?.db.close(); } finally { fs.rmSync(root, { recursive: true, force: true }); } });

  it('stores one versioned reminder next to unrelated metadata without changing the schema version or updated_at', () => {
    manager.mergeConversationMetadata('s', { keep: 'yes' });
    manager.db.prepare('UPDATE a9_sessions SET updated_at = ? WHERE session_id = ?').run(at(-60), 's');
    const reminder = manager.setConversationReminder('s', root, at(15), now);
    expect(reminder).toMatchObject({ version: 1, status: 'pending', dueAt: at(15), createdAt: now, firedAt: null, notifiedAt: null });
    expect(reminder.id).toEqual(expect.any(String));
    expect(metadata()).toEqual({ keep: 'yes', reminder });
    expect(manager.listConversations(root)[0].updatedAt).toBe(at(-60));
    expect((manager.db.prepare('SELECT schema_version FROM a9_meta WHERE id = 1').get() as any).schema_version).toBe(A9_SCHEMA_VERSION);
  });

  it('keeps one reminder per conversation: changing the time replaces it and the old id becomes stale', () => {
    const first = manager.setConversationReminder('s', root, at(15), now);
    const second = manager.setConversationReminder('s', root, at(60), now);
    expect(second.id).not.toBe(first.id);
    expect(manager.getConversationReminder('s')).toEqual(second);
    expect(() => manager.clearConversationReminder('s', root, first.id, 'cancel', now)).toThrow('A9_REMINDER_STALE');
    expect(manager.markConversationReminderDue('s', first.id, at(120))).toBeNull();
    expect(manager.getConversationReminder('s')).toEqual(second);
  });

  it.each([
    ['not a timestamp', 'A9_REMINDER_TIME_INVALID'],
    ['2026-11-20T00:00:00', 'A9_REMINDER_TIME_INVALID'],
    [now, 'A9_REMINDER_TIME_PAST'],
    [at(-1), 'A9_REMINDER_TIME_PAST'],
    [at(60 * 24 * 367), 'A9_REMINDER_TIME_INVALID'],
  ])('rejects %s with a structured code and leaves metadata untouched', (dueAt, code) => {
    const before = metadata();
    expect(() => manager.setConversationReminder('s', root, dueAt, now)).toThrow(code);
    expect(metadata()).toEqual(before);
  });

  it('rejects foreign workspaces and archived conversations', () => {
    expect(() => manager.setConversationReminder('s', path.join(root, 'other'), at(5), now)).toThrow('A9_CONVERSATION_WORKSPACE_MISMATCH');
    manager.archiveConversation('s', 'fallback');
    expect(() => manager.setConversationReminder('s', root, at(5), now)).toThrow('A9_CONVERSATION_ARCHIVED');
  });

  it('cancel drops the record; wake also returns a settled conversation to the active group', () => {
    manager.mergeConversationInbox('s', root, { settledAt: at(-5) });
    const reminder = manager.setConversationReminder('s', root, at(5), now);
    manager.clearConversationReminder('s', root, reminder.id, 'cancel', now);
    expect(manager.getConversationReminder('s')).toBeNull();
    expect(manager.getConversationInbox('s').settledAt).toBe(at(-5));
    const next = manager.setConversationReminder('s', root, at(5), now);
    manager.clearConversationReminder('s', root, next.id, 'wake', at(1));
    expect(manager.getConversationReminder('s')).toBeNull();
    expect(manager.getConversationInbox('s')).toMatchObject({ settledAt: null, activeSince: at(1) });
    expect('reminder' in metadata()).toBe(false);
  });

  it('marks due only after the due time, persists it, and a second mark or ack-before-due is refused', () => {
    const reminder = manager.setConversationReminder('s', root, at(5), now);
    expect(manager.markConversationReminderDue('s', reminder.id, at(4))).toBeNull();
    expect(() => manager.clearConversationReminder('s', root, reminder.id, 'ack', at(4))).toThrow('A9_REMINDER_NOT_DUE');
    const due = manager.markConversationReminderDue('s', reminder.id, at(6));
    expect(due).toMatchObject({ status: 'due', firedAt: at(6), notifiedAt: null });
    expect(manager.markConversationReminderDue('s', reminder.id, at(7))).toBeNull();
    expect(manager.getConversationInbox('s')).toMatchObject({ settledAt: null, activeSince: at(6) });
    expect(manager.markConversationReminderNotified('s', reminder.id, at(6))).toBe(true);
    expect(manager.markConversationReminderNotified('s', reminder.id, at(7))).toBe(false);
    expect(manager.getConversationReminder('s')).toMatchObject({ status: 'due', notifiedAt: at(6) });
    manager.clearConversationReminder('s', root, reminder.id, 'ack', at(8));
    expect(manager.getConversationReminder('s')).toBeNull();
  });

  it('keeps the due record after reopening the database (restart catch-up input)', () => {
    const reminder = manager.setConversationReminder('s', root, at(5), now);
    manager.db.close();
    manager = open();
    expect(manager.listConversationReminders()).toEqual([
      expect.objectContaining({ sessionId: 's', workspacePath: root, reminder }),
    ]);
  });

  it('lists reminders across workspaces, skips archived and corrupt rows, and reports the corrupt one', () => {
    manager.createConversation('t', path.join(root, 'other'));
    manager.createConversation('u', path.join(root, 'third'));
    manager.createConversation('v', path.join(root, 'fourth'));
    manager.setConversationReminder('s', root, at(5), now);
    manager.setConversationReminder('t', path.join(root, 'other'), at(10), now);
    manager.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run('{bad json', 'u');
    manager.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?')
      .run(JSON.stringify({ reminder: { version: 1, id: 'x', dueAt: 'bad', createdAt: now, status: 'pending' } }), 'v');
    expect(manager.listConversationReminders().map(item => item.sessionId).sort()).toEqual(['s', 't']);
    expect(manager.getDiagnostics().some(item => item.code === 'A9_REMINDER_INVALID' || item.code === 'A9_PERSISTED_JSON_INVALID')).toBe(true);
    manager.db.prepare("UPDATE a9_sessions SET state = 'archived' WHERE session_id = 't'").run();
    expect(manager.listConversationReminders().map(item => item.sessionId)).toEqual(['s']);
  });

  it.each([
    [{ version: 2, id: 'a', dueAt: at(1), createdAt: now, status: 'pending' }],
    [{ version: 1, id: '', dueAt: at(1), createdAt: now, status: 'pending' }],
    [{ version: 1, id: 'a', dueAt: at(1), createdAt: now, status: 'weird' }],
    [{ version: 1, id: 'a', dueAt: at(1), createdAt: now, status: 'pending', firedAt: at(0) }],
    [[]],
  ])('reads an invalid reminder as absent without rewriting it (%j)', reminder => {
    const json = JSON.stringify({ keep: 1, reminder });
    manager.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(json, 's');
    expect(manager.getConversationReminder('s')).toBeNull();
    expect((manager.db.prepare('SELECT metadata_json FROM a9_sessions WHERE session_id = ?').get('s') as any).metadata_json).toBe(json);
  });

  it('archiving drops the reminder so a restored conversation never fires an old time', () => {
    manager.setConversationReminder('s', root, at(5), now);
    manager.archiveConversation('s', 'fallback');
    expect('reminder' in metadata()).toBe(false);
    manager.restoreConversation('s', root);
    expect(manager.getConversationReminder('s')).toBeNull();
  });

  it('identifies the pending approval or question so a notice fires once per new item', () => {
    expect(manager.getConversationAttentionKey('s')).toBeNull();
    manager.db.prepare(`INSERT INTO a9_approvals (approval_id, session_id, turn_id, tool_name, binding_json, decision, created_at)
      VALUES ('ap1', 's', 't1', 'delete', '{}', 'pending', ?)`).run(now);
    expect(manager.getConversationAttentionKey('s')).toBe('approval:ap1');
    manager.db.prepare("UPDATE a9_approvals SET decision = 'approved'").run();
    expect(manager.getConversationAttentionKey('s')).toBeNull();
  });

  it('lists the earliest-due reminders first and reports truncation once instead of silently dropping the rest', () => {
    const total = A9_REMINDER_LIST_LIMIT + 3;
    // Created in reverse due order so that ordering by session id would keep the wrong ones.
    for (let i = 0; i < total; i += 1) {
      const id = `m-${String(total - i).padStart(4, '0')}`;
      manager.createConversation(id, path.join(root, `w${i % 40}`));
      manager.setConversationReminder(id, path.join(root, `w${i % 40}`), at(10 + (total - i)), now);
    }
    const first = manager.listConversationReminders();
    expect(first).toHaveLength(A9_REMINDER_LIST_LIMIT);
    const dues = first.map(item => Date.parse(item.reminder.dueAt));
    expect(dues).toEqual([...dues].sort((a, b) => a - b));
    expect(first[0].reminder.dueAt).toBe(at(11));
    expect(first.some(item => item.sessionId === `m-${String(total).padStart(4, '0')}`)).toBe(false);
    manager.listConversationReminders();
    const reported = manager.getDiagnostics().filter(item => item.code === 'A9_REMINDER_LIST_TRUNCATED');
    expect(reported).toHaveLength(1);
    expect(reported[0].detail).toContain(String(A9_REMINDER_LIST_LIMIT));
  });
});
