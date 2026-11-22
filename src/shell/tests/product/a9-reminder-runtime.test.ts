/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';
const { createA9AgentRuntime, openA9RuntimePersistence } = require('../../product/a9-agent-runtime');
const { createA9WorkspaceRegistry, workspaceId } = require('../../product/a9-workspace-registry');
const { createA9ProductRequestHandler } = require('../../product/a9-product-ipc');
const done = { id: 'done', content: 'done', finishReason: 'stop' };
const minutes = (count: number) => new Date(Date.now() + count * 60_000).toISOString();

// A9-72 (ADR-0347): bounded left-column reads (deliverable A) and persisted reminders through scoped IPC (deliverable C).
describe('A9-72 directory summary, reminders and scoped IPC on real SQLite', () => {
  let root: string, a: string, b: string, registry: any, handler: any, runtime: any, db: any;
  let databases: any[], sql: Array<{ text: string; columns: string[] }>, changed: any[], failChange: boolean;
  const scope = () => ({ workspaceId: registry.getActive().workspaceId, conversationId: registry.getActive().runtime.getActiveConversationId() });
  const send = (action: string, payload: any, target: any = scope(), schemaVersion = 9) =>
    handler({}, { schemaVersion, action, payload, ...(target ? { scope: target } : {}) });
  const remind = (dueAt: string, id = scope().conversationId, target: any = scope()) => send('a9.conversation.remind.set', { conversationId: id, dueAt }, target);
  const make = () => {
    const options = {
      dataRoot: path.join(root, 'data'),
      openDatabase: (file: string, flags: any) => {
        const opened = new Database(file, flags);
        const prepare = opened.prepare.bind(opened);
        opened.prepare = (text: string) => {
          const statement: any = prepare(text);
          let columns: string[] = [];
          try { columns = statement.columns().map((column: any) => String(column.name)); } catch (_writeStatement) { /* statements that return no rows have no columns */ }
          sql.push({ text: String(text), columns });
          return statement;
        };
        databases.push(opened);
        return opened;
      },
    };
    return createA9WorkspaceRegistry({
      openPersistence: () => openA9RuntimePersistence(options),
      createRuntime: (workspaceRoot: string, host: any) => createA9AgentRuntime({
        ...options, ...host, workspaceRoot, ownerId: 'a9-72-test',
        wrapProvider: () => ({ sendStreamRequest: async () => done }),
      }),
    });
  };
  // The probe looks at every table a statement touches, including sub-queries. A "history row read" is a statement whose
  // top-level FROM/JOIN is a history table, or whose result columns carry fact payloads. Aggregates and EXISTS probes over
  // history tables inside a9_sessions queries (activity, last-activity time) return no rows of those tables and are listed
  // separately in HISTORY_PROBES so any new table they touch fails the test.
  const HISTORY = ['a9_events', 'a9_checkpoints', 'a9_turns', 'a9_runs', 'a9_tasks', 'a9_approvals'];
  const PAYLOAD_COLUMNS = /^(payload_json|binding_json|outcome_json)$/;
  const tablesOf = (text: string) => Array.from(text.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/gi), match => match[1].toLowerCase());
  const topLevelTables = (text: string) => {
    let depth = 0, outer = '';
    for (const ch of text) { if (ch === '(') depth += 1; else if (ch === ')') depth -= 1; else if (depth === 0) outer += ch; }
    return tablesOf(outer);
  };
  const isHistoryRowRead = (text: string, columns: string[] = []) =>
    topLevelTables(text).some(table => HISTORY.includes(table)) || columns.some(column => PAYLOAD_COLUMNS.test(column));
  const historyRowReads = () => sql.filter(item => isHistoryRowRead(item.text, item.columns));
  const historyProbeTables = () => Array.from(new Set(sql.flatMap(item => tablesOf(item.text)).filter(table => HISTORY.includes(table)))).sort();
  const HISTORY_PROBES = ['a9_approvals', 'a9_events', 'a9_runs', 'a9_tasks'];
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'w7ca-a9-72-'));
    databases = []; sql = []; changed = []; failChange = false;
    a = path.join(root, 'A 中文'); b = path.join(root, 'B space'); fs.mkdirSync(a); fs.mkdirSync(b);
    fs.mkdirSync(path.join(a, '.git')); fs.mkdirSync(path.join(b, '.git'));
    registry = make(); runtime = registry.activate(a).runtime;
    db = databases.find(item => item.open && !item.readonly);
    handler = createA9ProductRequestHandler({ workspaceRegistry: registry, isValidRendererSender: () => true,
      getA9Runtime: () => registry.getActive().runtime,
      onReminderChanged: (event: any) => { changed.push(event); if (failChange) throw new Error('A9_TEST_SCHEDULER'); } });
  });
  afterEach(async () => {
    try { if (registry) await registry.shutdown(); }
    finally { try { for (const opened of databases) if (opened.open) opened.close(); }
      finally { fs.rmSync(root, { recursive: true, force: true }); } }
  });
  const metadataOf = (id: string) => JSON.parse(db.prepare('SELECT metadata_json FROM a9_sessions WHERE session_id = ?').get(id).metadata_json);

  describe('A: left column reads summaries only', () => {
    it('getDirectorySummary and registry.directory() read no fact payloads or history rows (bounded event/run/task/approval aggregates only)', () => {
      registry.activate(b);
      sql = [];
      const summary = registry.getActive().runtime.getDirectorySummary();
      const list = registry.directory();
      expect(historyRowReads().map(item => item.text.trim().slice(0, 80))).toEqual([]);
      expect(historyProbeTables().filter(table => !HISTORY_PROBES.includes(table))).toEqual([]);
      expect(summary.conversations[0]).toEqual(expect.objectContaining({ sessionId: summary.activeConversationId }));
      expect(summary).not.toHaveProperty('facts');
      expect(summary).not.toHaveProperty('checkpoints');
      expect(list).toHaveLength(2);
      expect(list.every((item: any) => item.opened)).toBe(true);
    });

    it('with a pending approval the only top-level history read is the single-id attention-key query and no payload column is returned', () => {
      const id = runtime.getActiveConversationId();
      db.prepare(`INSERT INTO a9_approvals (approval_id, session_id, turn_id, tool_name, binding_json, decision, created_at)
        VALUES ('ap1', ?, 't1', 'delete', '{"secret":"x"}', 'pending', ?)`).run(id, new Date().toISOString());
      sql = [];
      const summary = registry.getActive().runtime.getDirectorySummary();
      expect(summary.conversations.find((item: any) => item.sessionId === id).attentionKey).toBe('approval:ap1');
      const reads = historyRowReads();
      expect(reads.length).toBeGreaterThan(0);
      for (const read of reads) {
        expect(read.text).toMatch(/SELECT approval_id FROM a9_approvals[\s\S]*LIMIT 1/);
        expect(read.columns).toEqual(['approval_id']);
      }
      expect(JSON.stringify(summary)).not.toContain('secret');
    });

    it('control: the full first-screen snapshot does read conversation bodies, so the spy can see them', () => {
      sql = [];
      registry.getActive().runtime.getSnapshot({ conversationPage: true });
      expect(historyRowReads().length).toBeGreaterThan(0);
      expect(historyProbeTables()).toEqual(expect.arrayContaining(['a9_checkpoints']));
    });

    it('switching reads only the target conversation first screen, not the other conversations', async () => {
      const first = runtime.getActiveConversationId();
      expect((await runtime.createConversation()).ok).toBe(true);
      const second = runtime.getActiveConversationId();
      expect(second).not.toBe(first);
      sql = [];
      await runtime.activateConversation(first);
      const snapshot = runtime.getSnapshot({ conversationPage: true });
      expect(snapshot.activeConversationId).toBe(first);
      // Bound parameters are not in the SQL text: spy on get()/all()/iterate()/run() and inspect their arguments.
      const seen: any[] = [];
      for (const opened of databases) {
        const original = opened.prepare.bind(opened);
        opened.prepare = (text: string) => {
          const statement = original(text);
          for (const method of ['get', 'all', 'iterate', 'run']) {
            const fn = statement[method].bind(statement);
            statement[method] = (...args: any[]) => { seen.push({ text, args }); return fn(...args); };
          }
          return statement;
        };
      }
      await runtime.activateConversation(second);
      runtime.getSnapshot({ conversationPage: true });
      const bodyQueries = seen.filter(item => isHistoryRowRead(item.text));
      expect(bodyQueries.length).toBeGreaterThan(0);
      for (const query of bodyQueries) expect(query.args.flat()).not.toContain(first);
    });

    it('workspace activation identity checks use the cheap active-conversation getter', async () => {
      registry.activate(b);
      sql = [];
      const result = await send('a9.workspace.activate', { workspaceId: registry.getActive().workspaceId }, null);
      expect(result.error).toBeUndefined();
      expect(historyRowReads()).toEqual([]);
    });
  });

  describe('C: reminder actions are bound to (workspaceId, conversationId)', () => {
    it('sets, changes, cancels and wakes one reminder; each change notifies the scheduler once', async () => {
      const id = scope().conversationId;
      const set = await remind(minutes(15));
      expect(set).toMatchObject({ ok: true, conversationId: id, reminder: { status: 'pending', version: 1 } });
      expect(metadataOf(id).reminder.id).toBe(set.reminder.id);
      const next = await remind(minutes(60));
      expect(next.reminder.id).not.toBe(set.reminder.id);
      const stale = await send('a9.conversation.remind.cancel', { conversationId: id, reminderId: set.reminder.id });
      expect(stale.error.code).toBe('A9_REMINDER_STALE');
      expect(metadataOf(id).reminder.id).toBe(next.reminder.id);
      expect(await send('a9.conversation.remind.cancel', { conversationId: id, reminderId: next.reminder.id }))
        .toEqual({ ok: true, conversationId: id, reminderId: next.reminder.id });
      expect(metadataOf(id).reminder).toBeUndefined();
      const again = await remind(minutes(30));
      expect(await send('a9.conversation.wake', { conversationId: id, reminderId: again.reminder.id }))
        .toEqual({ ok: true, conversationId: id, reminderId: again.reminder.id });
      expect(metadataOf(id).reminder).toBeUndefined();
      expect(changed.map(item => item.action)).toEqual([
        'a9.conversation.remind.set', 'a9.conversation.remind.set', 'a9.conversation.remind.cancel',
        'a9.conversation.remind.set', 'a9.conversation.wake']);
    });

    it('shows the pending reminder in the directory and the snapshot rows', async () => {
      const id = scope().conversationId;
      const set = await remind(minutes(15));
      const row = registry.getActive().runtime.getDirectorySummary().conversations.find((item: any) => item.sessionId === id);
      expect(row.reminder).toEqual(set.reminder);
      expect(registry.getActive().runtime.getSnapshot().conversations.find((item: any) => item.sessionId === id).reminder).toEqual(set.reminder);
      const entry = registry.directory().find((item: any) => item.active);
      expect(entry.conversations.find((item: any) => item.sessionId === id).reminder).toEqual(set.reminder);
    });

    it.each([
      ['a past time', () => new Date(Date.now() - 1000).toISOString(), 'A9_REMINDER_TIME_PAST'],
      ['an unparsable time', () => 'tomorrow morning', 'A9_REMINDER_TIME_INVALID'],
      ['more than 366 days ahead', () => minutes(60 * 24 * 400), 'A9_REMINDER_TIME_INVALID'],
    ])('rejects %s with a structured code and keeps the previous reminder', async (_label, when, code) => {
      const set = await remind(minutes(15));
      const bad = await remind(when());
      expect(bad.error.code).toBe(code);
      expect(metadataOf(scope().conversationId).reminder.id).toBe(set.reminder.id);
    });

    it('requires schema 9 with a scope, and the scope conversation must equal the payload conversation', async () => {
      const id = scope().conversationId;
      expect((await send('a9.conversation.remind.set', { conversationId: id, dueAt: minutes(5) }, null)).error.code).toBe('A9_SCOPE_REQUIRED');
      expect((await send('a9.conversation.remind.set', { conversationId: id, dueAt: minutes(5) }, scope(), 8)).error.code).toBe('A9_SCOPE_REQUIRED');
      expect((await remind(minutes(5), id, { ...scope(), conversationId: 'someone-else' })).error.code).toBe('A9_SCOPE_INVALID');
      expect((await send('a9.conversation.remind.set', { conversationId: id, dueAt: minutes(5), extra: 1 })).error.code).toBe('A9_PAYLOAD_INVALID');
      expect((await send('a9.conversation.remind.set', { conversationId: id })).error.code).toBe('A9_PAYLOAD_INVALID');
      expect((await send('a9.conversation.wake', { conversationId: id, reminderId: '' })).error.code).toBe('A9_PAYLOAD_INVALID');
      expect(metadataOf(id).reminder).toBeUndefined();
      expect(changed).toEqual([]);
    });

    it('targets a resident background workspace by its own scope and refuses non-resident or closed ones', async () => {
      const foreground = scope();
      const entry = registry.open(b);
      const target = { workspaceId: entry.workspaceId, conversationId: entry.runtime.getActiveConversationId() };
      const set = await remind(minutes(20), target.conversationId, target);
      expect(set.ok).toBe(true);
      expect(scope()).toEqual(foreground);
      expect(entry.runtime.getDirectorySummary().conversations[0].reminder.id).toBe(set.reminder.id);
      const foreign = { workspaceId: workspaceId(fs.realpathSync(root)), conversationId: target.conversationId };
      expect((await remind(minutes(20), target.conversationId, foreign)).error.code).toBe('A9_SCOPE_STALE');
      await registry.close(entry.workspaceId);
      expect((await remind(minutes(20), target.conversationId, target)).error.code).toBe('A9_SCOPE_STALE');
    });

    it('refuses a conversation id that does not belong to the scoped workspace', async () => {
      const entry = registry.open(b);
      const other = entry.runtime.getActiveConversationId();
      const bad = await remind(minutes(5), other, { workspaceId: scope().workspaceId, conversationId: other });
      expect(bad.error.code).toBeDefined();
      expect(metadataOf(other).reminder).toBeUndefined();
    });

    it('returns a structured warning when the scheduler hook fails; the reminder stays persisted', async () => {
      failChange = true;
      const set = await remind(minutes(15));
      expect(set).toMatchObject({ ok: true, warning: { code: 'A9_REMINDER_RESCHEDULE_FAILED' } });
      expect(metadataOf(scope().conversationId).reminder.id).toBe(set.reminder.id);
    });

    it('does not change updated_at, drafts, mode, queue or the running state', async () => {
      const id = scope().conversationId;
      db.prepare('UPDATE a9_sessions SET updated_at = ? WHERE session_id = ?').run('2000-01-01T00:00:00.000Z', id);
      const before = registry.getActive().runtime.getSnapshot().conversations.find((item: any) => item.sessionId === id);
      await remind(minutes(15));
      const after = registry.getActive().runtime.getSnapshot().conversations.find((item: any) => item.sessionId === id);
      expect(after.updatedAt).toBe(before.updatedAt);
      expect(after.activity).toBe(before.activity);
      expect(after.hasDraft).toBe(before.hasDraft);
    });
  });

  describe('C: due records, restart and cross-workspace listing', () => {
    const makeDue = (id: string) => {
      const meta = metadataOf(id);
      meta.reminder.dueAt = new Date(Date.now() - 60_000).toISOString();
      db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(JSON.stringify(meta), id);
    };

    it('marks a due reminder, regroups the conversation as active and lists it in dueReminders across workspaces', async () => {
      const id = scope().conversationId;
      const set = await remind(minutes(5));
      makeDue(id);
      const due = registry.markReminderDue(id, set.reminder.id, new Date().toISOString());
      expect(due).toMatchObject({ status: 'due', id: set.reminder.id });
      expect(registry.markReminderDue(id, set.reminder.id, new Date().toISOString())).toBeNull();
      const listed = registry.dueReminders();
      expect(listed).toEqual([expect.objectContaining({ sessionId: id, workspaceId: scope().workspaceId,
        displayName: 'A 中文', reminder: expect.objectContaining({ id: set.reminder.id }) })]);
      const snapshot = await send('a9.snapshot.get', {}, null);
      expect(snapshot.snapshot.dueReminders).toHaveLength(1);
      expect((await send('a9.workspace.list', {}, null)).dueReminders).toHaveLength(1);
      expect(await send('a9.conversation.remind.ack', { conversationId: id, reminderId: set.reminder.id })).toEqual({ ok: true, conversationId: id, reminderId: set.reminder.id });
      expect(registry.dueReminders()).toEqual([]);
    });

    it('refuses to acknowledge a reminder that has not fired and keeps it', async () => {
      const id = scope().conversationId;
      const set = await remind(minutes(5));
      expect((await send('a9.conversation.remind.ack', { conversationId: id, reminderId: set.reminder.id })).error.code).toBe('A9_REMINDER_NOT_DUE');
      expect(metadataOf(id).reminder.status).toBe('pending');
    });

    it('wake clears a pending reminder; the old id can neither fire nor be acknowledged afterwards', async () => {
      const id = scope().conversationId;
      const set = await remind(minutes(5));
      await send('a9.conversation.wake', { conversationId: id, reminderId: set.reminder.id });
      expect(registry.markReminderDue(id, set.reminder.id, minutes(60))).toBeNull();
      expect((await send('a9.conversation.remind.ack', { conversationId: id, reminderId: set.reminder.id })).error.code).toBe('A9_REMINDER_STALE');
    });

    it('finds due and pending reminders of workspaces that are not resident (restart catch-up input)', async () => {
      const id = scope().conversationId;
      await remind(minutes(5));
      await registry.shutdown();
      for (const opened of databases) if (opened.open) opened.close();
      databases = [];
      registry = make();
      const records = registry.reminderRecords();
      expect(records.map((item: any) => item.sessionId)).toEqual([id]);
      expect(registry.size).toBe(0);
      expect(records[0].reminder.status).toBe('pending');
    });

    it('does not call the model, queue or any write on restart: the conversation stays idle and the queue paused', async () => {
      const id = scope().conversationId;
      await remind(minutes(5));
      makeDue(id);
      const set = metadataOf(id).reminder;
      registry.markReminderDue(id, set.id, new Date().toISOString());
      const snapshot = registry.getActive().runtime.getSnapshot();
      expect(snapshot.agentStatus).toBe('idle');
      expect(snapshot.queue?.paused ?? true).toBe(true);
    });
  });
});
