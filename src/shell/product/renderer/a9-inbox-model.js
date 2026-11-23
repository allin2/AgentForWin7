'use strict';

/**
 * A9-72 (ADR-0347): pure helpers for the inbox, the reminder menu and the notice list.
 * No DOM, no Node and no IPC here, so the same file runs in the Renderer and in unit tests.
 * Times are local wall-clock values converted to absolute ISO strings before they leave the Renderer.
 */
(function exposeInboxModel(root) {
  const MINUTE_MS = 60 * 1000;
  const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

  const ERROR_TEXT = Object.freeze({
    A9_REMINDER_TIME_PAST: '提醒时间必须晚于当前时间。',
    A9_REMINDER_TIME_INVALID: '请选择有效的提醒时间（最多未来 366 天）。',
    A9_REMINDER_STALE: '提醒已被修改、取消或唤醒，请刷新后重试。',
    A9_REMINDER_NOT_DUE: '提醒尚未到期。',
    A9_CONVERSATION_ARCHIVED: '对话已归档，请先恢复对话。',
    A9_CONVERSATION_WORKSPACE_MISMATCH: '对话与工作区不一致，请刷新后重试。',
    A9_SCOPE_STALE: '该工作区已关闭或正在关闭，请刷新后重试。',
    A9_SCOPE_INVALID: '对话与请求目标不一致，请刷新后重试。',
  });

  function pad(value) { return String(value).padStart(2, '0'); }

  /** 15 分钟、30 分钟、1 小时、明天 09:00，相对 now 计算。 */
  function presets(now) {
    const base = now instanceof Date ? now : new Date();
    const after = minutes => new Date(base.getTime() + minutes * MINUTE_MS).toISOString();
    const tomorrow = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, 9, 0, 0, 0);
    return [
      { id: '15m', label: '15 分钟后', dueAt: after(15) },
      { id: '30m', label: '30 分钟后', dueAt: after(30) },
      { id: '1h', label: '1 小时后', dueAt: after(60) },
      { id: 'tomorrow', label: '明天 09:00', dueAt: tomorrow.toISOString() },
    ];
  }

  /** `datetime-local` 值（本地时间，如 2026-11-23T09:30）转绝对时间；必须是未来且不超过 366 天。 */
  function parseCustom(value, now) {
    const base = now instanceof Date ? now : new Date();
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ''));
    if (!match) return { ok: false, code: 'A9_REMINDER_TIME_INVALID', message: ERROR_TEXT.A9_REMINDER_TIME_INVALID };
    const [year, month, day, hour, minute] = match.slice(1).map(Number);
    const date = new Date(year, month - 1, day, hour, minute, 0, 0);
    // new Date rolls 02-30 over to 03-02: reject anything that did not round-trip.
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day
      || date.getHours() !== hour || date.getMinutes() !== minute) {
      return { ok: false, code: 'A9_REMINDER_TIME_INVALID', message: ERROR_TEXT.A9_REMINDER_TIME_INVALID };
    }
    const delta = date.getTime() - base.getTime();
    if (delta <= 0) return { ok: false, code: 'A9_REMINDER_TIME_PAST', message: ERROR_TEXT.A9_REMINDER_TIME_PAST };
    if (delta > MAX_AHEAD_MS) return { ok: false, code: 'A9_REMINDER_TIME_INVALID', message: ERROR_TEXT.A9_REMINDER_TIME_INVALID };
    return { ok: true, dueAt: date.toISOString() };
  }

  /** 今天 15:30 / 明天 09:00 / 11月25日 09:00 / 2027/1/2 09:00。 */
  function formatDue(dueAt, now) {
    const date = new Date(dueAt);
    if (!dueAt || Number.isNaN(date.getTime())) return '';
    const base = now instanceof Date ? now : new Date();
    const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const dayOf = value => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    const days = Math.round((dayOf(date) - dayOf(base)) / (24 * 60 * 60 * 1000));
    if (days === 0) return `今天 ${clock}`;
    if (days === 1) return `明天 ${clock}`;
    if (date.getFullYear() === base.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${clock}`;
  }

  /** datetime-local 输入框的最小值：下一分钟的本地时间。 */
  function customMin(now) {
    const base = new Date((now instanceof Date ? now : new Date()).getTime() + MINUTE_MS);
    return `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}T${pad(base.getHours())}:${pad(base.getMinutes())}`;
  }

  function errorText(response, fallback) {
    const code = response && response.error ? response.error.code : response && response.code;
    if (code && ERROR_TEXT[code]) return ERROR_TEXT[code];
    return `${fallback}${code ? `（${String(code).slice(0, 60)}）` : ''}，请刷新后重试。`;
  }

  const BUCKET_ORDER = Object.freeze({ pinned: 0, active: 1, running: 2, snoozed: 3, settled: 4 });

  /**
   * 按工作区分组。组按“有待处理 → 有运行中 → 名称”排序；组内按分组 → 待处理 → 更新时间排序。
   * attention 是待审批/待回答/失败/中断/提醒到期的数量，组折叠后仍据此提示。
   */
  function groupByWorkspace(items, rank) {
    const byWorkspace = new Map();
    for (const item of items) {
      const id = item.workspace.workspaceId;
      if (!byWorkspace.has(id)) byWorkspace.set(id, { workspace: item.workspace, items: [], attention: 0, running: 0, snoozed: 0 });
      const group = byWorkspace.get(id);
      group.items.push(item);
      if (item.bucket === 'snoozed') group.snoozed += 1;
      if (typeof rank === 'function' ? rank(item) <= 1 : false) group.attention += 1;
      if (item.activity === 'running' || item.activity === 'cancelling') group.running += 1;
    }
    const byTime = (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    const groups = Array.from(byWorkspace.values());
    for (const group of groups) {
      group.items.sort((a, b) => (BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket])
        || ((typeof rank === 'function' ? rank(a) : 0) - (typeof rank === 'function' ? rank(b) : 0)) || byTime(a, b));
    }
    groups.sort((a, b) => (b.attention > 0) - (a.attention > 0) || (b.running > 0) - (a.running > 0)
      || String(a.workspace.displayName || '').localeCompare(String(b.workspace.displayName || '')));
    return groups;
  }

  /** 稍后提醒组折叠后仍显示最近的到期时间。 */
  function earliestDue(items) {
    let best = null;
    for (const item of items) {
      const reminder = item.reminder;
      if (!reminder || reminder.status !== 'pending') continue;
      if (best === null || Date.parse(reminder.dueAt) < Date.parse(best)) best = reminder.dueAt;
    }
    return best;
  }

  const api = Object.freeze({ presets, parseCustom, formatDue, customMin, errorText, groupByWorkspace, earliestDue,
    ERROR_TEXT, MAX_AHEAD_MS });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.win7AgentInboxModel = api;
}(typeof window === 'object' ? window : globalThis));
