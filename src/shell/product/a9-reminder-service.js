'use strict';

/**
 * A9-72 (ADR-0347): main-process reminder scheduler.
 *
 * Reminder records live in the shared state database (a9_sessions.metadata_json.reminder, version 1).
 * This service keeps exactly one timer for the nearest pending due time. It recomputes on start, on
 * resume from sleep, and whenever a reminder is set, changed, cancelled or woken, so an old timer can
 * never notify for a record that no longer exists: every notification is gated by an atomic
 * "mark due" on the exact reminder id. Nothing here starts a model request, a write or a queue.
 */

// Browser/Node timers cannot exceed a signed 32-bit millisecond delay; longer waits are re-armed.
const TIMER_MAX_MS = 2147483647;
// Persistence may be unavailable for a moment (startup, restricted runtime): retry instead of giving up.
const RETRY_MS = 60 * 1000;
// One timer never waits longer than this. At each expiry the remaining time is recomputed from the wall clock,
// so a system clock that was moved forward cannot make a reminder late by more than one segment.
const SEGMENT_MS = 60 * 1000;
// A reminder whose "mark due" write failed is left alone for this long; other reminders keep their normal schedule.
const MARK_BACKOFF_MS = 60 * 1000;

function createA9ReminderService(options) {
  const config = options || {};
  const now = typeof config.now === 'function' ? config.now : () => Date.now();
  const setTimer = config.setTimer || ((fn, ms) => { const timer = setTimeout(fn, ms); if (timer && typeof timer.unref === 'function') timer.unref(); return timer; });
  const clearTimer = config.clearTimer || (timer => clearTimeout(timer));
  let timer = null;
  let disposed = false;
  let nextDueAt = null;
  let lastDiagnostic = null;
  // reminder id -> { until }: failed "mark due" attempts and their backoff deadline. Bounded by the number of pending reminders.
  const markFailures = new Map();

  function diagnostic(code, error) {
    lastDiagnostic = { code, detail: String(error && (error.code || error.message) || 'unknown').slice(0, 120), at: new Date(now()).toISOString() };
    if (typeof config.record === 'function') {
      try { config.record(lastDiagnostic); } catch (_ignored) { /* the diagnostic sink must never break scheduling */ }
    }
  }

  function arm(delay) {
    timer = setTimer(() => { timer = null; fireDue('timer'); }, Math.min(Math.max(0, delay), SEGMENT_MS, TIMER_MAX_MS));
  }

  function listRecords() {
    try { return config.listReminders(); }
    catch (error) {
      diagnostic('A9_REMINDER_SCAN_FAILED', error);
      return null;
    }
  }

  /** Recomputes the single timer from the persisted records. */
  function reschedule() {
    if (timer !== null) { clearTimer(timer); timer = null; }
    nextDueAt = null;
    if (disposed) return null;
    const records = listRecords();
    if (records === null) { arm(RETRY_MS); return null; }
    const pendingIds = new Set();
    for (const record of records) {
      if (record.reminder.status !== 'pending') continue;
      pendingIds.add(record.reminder.id);
      let due = Date.parse(record.reminder.dueAt);
      const failure = markFailures.get(record.reminder.id);
      // A failed reminder is retried after its backoff, never at 0 ms; the others are unaffected.
      if (failure && failure.until > due) due = failure.until;
      if (nextDueAt === null || due < nextDueAt) nextDueAt = due;
    }
    for (const id of Array.from(markFailures.keys())) if (!pendingIds.has(id)) markFailures.delete(id);
    if (nextDueAt !== null) arm(nextDueAt - now());
    return nextDueAt;
  }

  /**
   * Marks every reminder that is due and reports the batch once. At startup the batch also contains
   * due records that were persisted but never delivered (the process ended between the two steps).
   */
  function fireDue(source) {
    if (disposed) return [];
    const records = listRecords();
    if (records === null) { if (timer === null) arm(RETRY_MS); return []; }
    const nowMs = now();
    const batch = [];
    for (const record of records) {
      const reminder = record.reminder;
      if (reminder.status === 'pending' && Date.parse(reminder.dueAt) <= nowMs) {
        const failure = markFailures.get(reminder.id);
        if (failure && failure.until > nowMs) continue;
        let due = null;
        try { due = config.markDue(record.sessionId, reminder.id, new Date(nowMs).toISOString()); }
        catch (error) {
          // One diagnostic per reminder id per backoff window; the id is retried only after the window.
          markFailures.set(reminder.id, { until: nowMs + MARK_BACKOFF_MS });
          diagnostic('A9_REMINDER_MARK_FAILED', error);
          continue;
        }
        markFailures.delete(reminder.id);
        // null: the reminder was changed, cancelled or woken since the scan, so it is not reported.
        if (due) batch.push({ ...record, reminder: due });
      } else if (source === 'startup' && reminder.status === 'due' && !reminder.notifiedAt) {
        batch.push(record);
      }
    }
    if (batch.length && typeof config.onDue === 'function') {
      try { config.onDue(batch, { source }); }
      catch (error) { diagnostic('A9_REMINDER_NOTIFY_FAILED', error); }
    }
    reschedule();
    return batch;
  }

  return {
    /** Startup catch-up: reminders that expired while the app was closed are reported together. */
    start() { disposed = false; return fireDue('startup'); },
    /** After sleep or a clock jump timers are not trusted: re-evaluate everything. */
    resume() { return fireDue('resume'); },
    reschedule,
    dispose() { disposed = true; if (timer !== null) { clearTimer(timer); timer = null; } nextDueAt = null; },
    status: () => ({ nextDueAt: nextDueAt === null ? null : new Date(nextDueAt).toISOString(), armed: timer !== null, lastDiagnostic }),
  };
}

module.exports = { createA9ReminderService, TIMER_MAX_MS, SEGMENT_MS, MARK_BACKOFF_MS };
