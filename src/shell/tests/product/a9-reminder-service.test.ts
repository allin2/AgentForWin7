const { createA9ReminderService, TIMER_MAX_MS, SEGMENT_MS, MARK_BACKOFF_MS } = require('../../product/a9-reminder-service');

// A9-72 (ADR-0347): one timer for the nearest pending reminder, restart catch-up and stale-id safety, on a fake clock.
describe('A9-72 reminder scheduler', () => {
  let clock: number, timers: Array<{ id: number; at: number; fn: () => void; ms: number }>, nextId: number;
  let records: any[], marked: any[], due: any[], diagnostics: any[], failList: boolean;
  const iso = (offsetMs: number) => new Date(clock + offsetMs).toISOString();
  const record = (sessionId: string, status: string, dueOffset: number, extra: any = {}) =>
    ({ sessionId, workspacePath: `/w/${sessionId}`, title: sessionId, reminder: { version: 1, id: `r-${sessionId}`, status, dueAt: iso(dueOffset), createdAt: iso(-1000), firedAt: null, notifiedAt: null, ...extra } });
  const make = () => createA9ReminderService({
    now: () => clock,
    setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.push({ id, at: clock + ms, fn, ms }); return id; },
    clearTimer: (id: number) => { timers = timers.filter(item => item.id !== id); },
    listReminders: () => { if (failList) throw Object.assign(new Error('x'), { code: 'A9_PERSISTENCE_UNAVAILABLE' }); return records; },
    markDue: (sessionId: string, reminderId: string, now: string) => {
      const found = records.find(item => item.sessionId === sessionId && item.reminder.id === reminderId && item.reminder.status === 'pending');
      if (!found || Date.parse(found.reminder.dueAt) > Date.parse(now)) return null;
      found.reminder = { ...found.reminder, status: 'due', firedAt: now };
      marked.push(sessionId);
      return found.reminder;
    },
    onDue: (batch: any[], meta: any) => due.push({ ids: batch.map(item => item.sessionId), source: meta.source }),
    record: (entry: any) => diagnostics.push(entry),
  });
  const advance = (ms: number) => {
    clock += ms;
    for (const timer of timers.filter(item => item.at <= clock).sort((a, b) => a.at - b.at)) {
      if (timers.includes(timer)) { timers = timers.filter(item => item !== timer); timer.fn(); }
    }
  };
  beforeEach(() => { clock = Date.parse('2026-11-20T08:00:00.000Z'); timers = []; nextId = 1; records = []; marked = []; due = []; diagnostics = []; failList = false; });

  it('keeps exactly one timer, armed for the nearest pending reminder (never longer than one segment)', () => {
    records = [record('a', 'pending', 30 * 60_000), record('b', 'pending', 30_000), record('c', 'due', -1000, { firedAt: iso(-500), notifiedAt: iso(-400) })];
    const service = make();
    service.start();
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(30_000);
    expect(service.status()).toMatchObject({ armed: true, nextDueAt: iso(30_000) });
    service.reschedule(); service.reschedule();
    expect(timers).toHaveLength(1);
  });

  it('fires when due, reports the batch once and re-arms for the next reminder', () => {
    records = [record('a', 'pending', 5 * 60_000), record('b', 'pending', 20 * 60_000)];
    const service = make(); service.start();
    advance(5 * 60_000);
    expect(due).toEqual([{ ids: ['a'], source: 'timer' }]);
    expect(timers).toHaveLength(1);
    expect(timers[0].at).toBe(clock + SEGMENT_MS);
    advance(15 * 60_000);
    expect(due.map(item => item.ids)).toEqual([['a'], ['b']]);
    expect(timers).toHaveLength(0);
  });

  it('merges reminders that become due together into one batch', () => {
    records = [record('a', 'pending', 5 * 60_000), record('b', 'pending', 5 * 60_000 + 1)];
    const service = make(); service.start();
    advance(5 * 60_000 + 1);
    expect(due).toEqual([{ ids: ['a', 'b'], source: 'timer' }]);
  });

  it('startup catches up reminders that expired while closed and reports due ones that were never delivered', () => {
    records = [record('a', 'pending', -3 * 60_000), record('b', 'due', -2 * 60_000, { firedAt: iso(-2 * 60_000), notifiedAt: null }),
      record('c', 'due', -2 * 60_000, { firedAt: iso(-2 * 60_000), notifiedAt: iso(-60_000) })];
    const service = make();
    expect(service.start().map((item: any) => item.sessionId)).toEqual(['a', 'b']);
    expect(due).toEqual([{ ids: ['a', 'b'], source: 'startup' }]);
    // A later resume does not re-announce the undelivered record: only startup replays it.
    due = []; service.resume();
    expect(due).toEqual([]);
  });

  it('recomputes after sleep: a timer that fired late and a clock jump both mark what is due', () => {
    records = [record('a', 'pending', 10 * 60_000)];
    const service = make(); service.start();
    clock += 2 * 60 * 60_000; // the machine slept; the timer did not run
    service.resume();
    expect(due).toEqual([{ ids: ['a'], source: 'resume' }]);
    expect(records[0].reminder.status).toBe('due');
    expect(timers).toHaveLength(0);
  });

  it('a changed or cancelled reminder never fires from the old timer (stale id)', () => {
    records = [record('a', 'pending', 5 * 60_000)];
    const service = make(); service.start();
    const oldTimer = timers[0];
    records = [{ ...records[0], reminder: { ...records[0].reminder, id: 'r-new', dueAt: iso(60 * 60_000) } }];
    clock += 5 * 60_000;
    timers = timers.filter(item => item !== oldTimer);
    oldTimer.fn(); // the old timer still runs: scan finds the new record, which is not due yet
    expect(due).toEqual([]);
    expect(marked).toEqual([]);
    records = [];
    service.reschedule();
    expect(timers).toHaveLength(0);
    advance(2 * 60 * 60_000);
    expect(due).toEqual([]);
  });

  it('markDue returning null (changed or cancelled between scan and mark) is not reported', () => {
    records = [record('a', 'pending', -1000)];
    const raced = createA9ReminderService({ now: () => clock, setTimer: () => 1, clearTimer: () => {},
      listReminders: () => records, markDue: () => null, onDue: (batch: any[]) => due.push(batch) });
    expect(raced.start()).toEqual([]);
    expect(due).toEqual([]);
  });

  it('splits long waits into segments (below the 32-bit timer limit) and keeps a 366-day reminder valid', () => {
    records = [record('a', 'pending', 366 * 24 * 60 * 60_000)];
    const service = make(); service.start();
    expect(timers[0].ms).toBe(SEGMENT_MS);
    expect(SEGMENT_MS).toBeLessThan(TIMER_MAX_MS);
    advance(SEGMENT_MS);
    expect(due).toEqual([]);
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(SEGMENT_MS);
  });

  it('a system clock moved forward fires the reminder at the next segment, not at the old delay', () => {
    records = [record('a', 'pending', 6 * 60 * 60_000)];
    const service = make(); service.start();
    clock += 6 * 60 * 60_000; // wall clock jumped; no resume event
    const first = timers.shift()!;
    expect(first.ms).toBe(SEGMENT_MS);
    first.fn();
    expect(due).toEqual([{ ids: ['a'], source: 'timer' }]);
  });

  it('a mark-due write that always fails backs off: bounded re-arms and diagnostics, other reminders still fire on time', () => {
    records = [record('bad', 'pending', -1000), record('ok', 'pending', 3 * 60_000)];
    let attempts = 0;
    const service = createA9ReminderService({ now: () => clock,
      setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.push({ id, at: clock + ms, fn, ms }); return id; },
      clearTimer: (id: number) => { timers = timers.filter(item => item.id !== id); },
      listReminders: () => records,
      markDue: (sessionId: string, reminderId: string, now: string) => {
        if (sessionId === 'bad') { attempts += 1; throw Object.assign(new Error('readonly'), { code: 'SQLITE_READONLY' }); }
        const f = records.find(item => item.sessionId === sessionId)!; f.reminder = { ...f.reminder, status: 'due', firedAt: now }; return f.reminder;
      },
      onDue: (batch: any[]) => due.push({ ids: batch.map(item => item.sessionId), source: 'x' }),
      record: (entry: any) => diagnostics.push(entry) });
    let armed = 0;
    const originalPush = timers.push.bind(timers);
    timers.push = (...items: any[]) => { armed += items.length; return originalPush(...items); };
    service.start();
    expect(attempts).toBe(1);
    expect(timers.every(item => item.ms > 0)).toBe(true);
    // Ten minutes of fake time, advanced one timer at a time.
    const end = clock + 10 * 60_000;
    let guard = 0;
    while (guard++ < 1000) {
      const next = timers.slice().sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      clock = Math.max(clock, next.at);
      timers = timers.filter(item => item !== next);
      next.fn();
    }
    expect(guard).toBeLessThan(100);
    expect(armed).toBeLessThan(40);
    expect(attempts).toBeLessThanOrEqual(Math.ceil(10 * 60_000 / MARK_BACKOFF_MS) + 1);
    const failures = diagnostics.filter(item => item.code === 'A9_REMINDER_MARK_FAILED');
    expect(failures.length).toBe(attempts);
    expect(failures[0]).toMatchObject({ detail: 'SQLITE_READONLY' });
    expect(due.filter(item => item.ids.includes('ok'))).toHaveLength(1);
  });

  it('retries after a scan failure and records a structured diagnostic instead of staying silent', () => {
    failList = true;
    const service = make(); service.start();
    expect(diagnostics[0]).toMatchObject({ code: 'A9_REMINDER_SCAN_FAILED', detail: 'A9_PERSISTENCE_UNAVAILABLE' });
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(60_000);
    failList = false; records = [record('a', 'pending', 30_000)];
    advance(60_000);
    expect(due).toEqual([{ ids: ['a'], source: 'timer' }]);
  });

  it('a throwing notifier is recorded and does not stop rescheduling; dispose clears the timer', () => {
    records = [record('a', 'pending', 1000), record('b', 'pending', 60_000)];
    const service = createA9ReminderService({ now: () => clock,
      setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.push({ id, at: clock + ms, fn, ms }); return id; },
      clearTimer: (id: number) => { timers = timers.filter(item => item.id !== id); },
      listReminders: () => records,
      markDue: (sessionId: string, id: string, now: string) => { const f = records.find(item => item.sessionId === sessionId)!; f.reminder = { ...f.reminder, status: 'due', firedAt: now }; return f.reminder; },
      onDue: () => { throw new Error('toast failed'); }, record: (entry: any) => diagnostics.push(entry) });
    service.start();
    advance(1000);
    expect(diagnostics.map(item => item.code)).toContain('A9_REMINDER_NOTIFY_FAILED');
    expect(timers).toHaveLength(1);
    service.dispose();
    expect(timers).toHaveLength(0);
    expect(service.status().armed).toBe(false);
  });
});
