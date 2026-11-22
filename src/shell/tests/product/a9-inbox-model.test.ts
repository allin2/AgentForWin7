const model = require('../../product/renderer/a9-inbox-model');

// A9-72 (ADR-0347): pure reminder presets, custom-time validation, formatting and workspace grouping.
describe('A9-72 inbox model', () => {
  const now = new Date(2026, 10, 20, 14, 30, 0, 0); // local 2026-11-20 14:30
  const local = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString();

  it('offers 15 min, 30 min, 1 h and tomorrow 09:00 relative to now', () => {
    const presets = model.presets(now);
    expect(presets.map((item: any) => [item.id, item.label])).toEqual([['15m', '15 分钟后'], ['30m', '30 分钟后'], ['1h', '1 小时后'], ['tomorrow', '明天 09:00']]);
    expect(presets[0].dueAt).toBe(new Date(now.getTime() + 15 * 60_000).toISOString());
    expect(presets[1].dueAt).toBe(new Date(now.getTime() + 30 * 60_000).toISOString());
    expect(presets[2].dueAt).toBe(new Date(now.getTime() + 60 * 60_000).toISOString());
    expect(presets[3].dueAt).toBe(local(2026, 11, 21, 9, 0));
  });

  it('tomorrow 09:00 is correct across month and year ends', () => {
    expect(model.presets(new Date(2026, 11, 31, 23, 50))[3].dueAt).toBe(local(2027, 1, 1, 9, 0));
    expect(model.presets(new Date(2026, 1, 28, 8, 0))[3].dueAt).toBe(local(2026, 3, 1, 9, 0));
  });

  it('parses a custom local time only when it is a real, future, at most 366-day value', () => {
    expect(model.parseCustom('2026-11-21T09:30', now)).toEqual({ ok: true, dueAt: local(2026, 11, 21, 9, 30) });
    expect(model.parseCustom('2026-11-20T14:30', now)).toMatchObject({ ok: false, code: 'A9_REMINDER_TIME_PAST' });
    expect(model.parseCustom('2026-11-19T09:30', now)).toMatchObject({ ok: false, code: 'A9_REMINDER_TIME_PAST' });
    expect(model.parseCustom('2026-02-30T09:30', now)).toMatchObject({ ok: false, code: 'A9_REMINDER_TIME_INVALID' });
    expect(model.parseCustom('', now)).toMatchObject({ ok: false, code: 'A9_REMINDER_TIME_INVALID' });
    expect(model.parseCustom('2026-11-21 09:30', now)).toMatchObject({ ok: false, code: 'A9_REMINDER_TIME_INVALID' });
    expect(model.parseCustom('2028-01-01T09:30', now)).toMatchObject({ ok: false, code: 'A9_REMINDER_TIME_INVALID' });
    expect(model.parseCustom('2026-11-21T09:30', now).ok).toBe(true);
    expect(model.parseCustom('x', now).message).toEqual(expect.stringContaining('有效'));
  });

  it('formats today, tomorrow, this year and other years in local time', () => {
    expect(model.formatDue(local(2026, 11, 20, 15, 5), now)).toBe('今天 15:05');
    expect(model.formatDue(local(2026, 11, 21, 9, 0), now)).toBe('明天 09:00');
    expect(model.formatDue(local(2026, 12, 3, 9, 0), now)).toBe('12月3日 09:00');
    expect(model.formatDue(local(2027, 1, 2, 9, 0), now)).toBe('2027/1/2 09:00');
    expect(model.formatDue('garbage', now)).toBe('');
    expect(model.formatDue(null, now)).toBe('');
  });

  it('gives the date input the next local minute as its minimum', () => {
    expect(model.customMin(now)).toBe('2026-11-20T14:31');
    expect(model.customMin(new Date(2026, 11, 31, 23, 59))).toBe('2027-01-01T00:00');
  });

  it('maps known error codes to Chinese text and unknown codes to a bounded fallback', () => {
    expect(model.errorText({ error: { code: 'A9_REMINDER_STALE' } }, '设置失败')).toBe(model.ERROR_TEXT.A9_REMINDER_STALE);
    expect(model.errorText({ error: { code: 'A9_CONVERSATION_ARCHIVED' } }, '设置失败')).toContain('归档');
    expect(model.errorText({ error: { code: 'A9_WEIRD' } }, '设置失败')).toBe('设置失败（A9_WEIRD），请刷新后重试。');
    expect(model.errorText(null, '设置失败')).toBe('设置失败，请刷新后重试。');
  });

  it('groups by workspace: attention first, then running, then name; items ordered by bucket, rank, recency', () => {
    const w = (id: string, name: string) => ({ workspaceId: id, displayName: name });
    const item = (key: string, ws: any, bucket: string, activity = 'idle', updatedAt = '2026-11-20T00:00:00.000Z') => ({ key, workspace: ws, bucket, activity, updatedAt });
    const A = w('a', 'Alpha'), B = w('b', 'Beta'), C = w('c', 'Gamma');
    const rank = (x: any) => (x.activity === 'needs_approval' ? 0 : x.activity === 'running' ? 2 : 3);
    const groups = model.groupByWorkspace([
      item('a1', A, 'active'), item('b1', B, 'running', 'running'), item('b2', B, 'active', 'needs_approval'),
      item('c1', C, 'snoozed'), item('c2', C, 'pinned', 'idle', '2026-11-21T00:00:00.000Z'), item('c3', C, 'settled'), item('a2', A, 'running', 'running')], rank);
    expect(groups.map((group: any) => group.workspace.workspaceId)).toEqual(['b', 'a', 'c']);
    expect(groups.map((group: any) => [group.attention, group.running, group.snoozed])).toEqual([[1, 1, 0], [0, 1, 0], [0, 0, 1]]);
    expect(groups[0].items.map((x: any) => x.key)).toEqual(['b2', 'b1']);
    expect(groups[2].items.map((x: any) => x.key)).toEqual(['c2', 'c1', 'c3']);
  });

  it('earliestDue returns the nearest pending time and ignores due or missing reminders', () => {
    expect(model.earliestDue([])).toBeNull();
    expect(model.earliestDue([{ reminder: { status: 'pending', dueAt: '2026-11-22T00:00:00.000Z' } }, { reminder: { status: 'pending', dueAt: '2026-11-21T00:00:00.000Z' } },
      { reminder: { status: 'due', dueAt: '2026-11-01T00:00:00.000Z' } }, {}])).toBe('2026-11-21T00:00:00.000Z');
  });

  it('is frozen and exposes the 366-day limit shared with State', () => {
    expect(Object.isFrozen(model)).toBe(true);
    expect(model.MAX_AHEAD_MS).toBe(366 * 24 * 60 * 60 * 1000);
  });
});
