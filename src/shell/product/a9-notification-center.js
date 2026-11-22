'use strict';

/**
 * A9-72 (ADR-0347): the one notification entry for due reminders, new approvals and new questions.
 *
 * - Foreground (window visible, not minimized, focused): a non-modal toast in the Renderer. It never
 *   takes focus; "打开对话" navigates by (workspaceId, conversationId).
 * - Minimized or in the background: an Electron 22 Tray balloon (Windows only). It carries a generic
 *   sentence and a count only: no title, path, prompt or file name. Clicking it opens the due list.
 * - Non-Windows hosts register no tray and raise no error; they record one structured diagnostic.
 * - Several items arriving together are merged into a single notice.
 *
 * The notice is only a pointer. Reminders, approvals and questions stay in their own records, so a
 * dismissed toast or a balloon suppressed by the system never loses anything.
 */

const COALESCE_MS = 400;
const SCAN_MS = 2000;
const SEEN_LIMIT = 2000;
const TOAST_ITEM_LIMIT = 20;
const BALLOON_LIFETIME_MS = 60 * 1000;
// The same scan error is written once per window; recovery is written once.
const SCAN_DIAGNOSTIC_WINDOW_MS = 60 * 1000;
const BALLOON_TITLE = 'A9 提醒';

// The directory reports the current conversation as needs_input and background ones as the persisted
// waiting_input (the Renderer folds both). Both spellings mean a question; anything else with an attention key is an approval.
function attentionKind(conversation) {
  return conversation.activity === 'needs_input' || conversation.activity === 'waiting_input' ? 'question' : 'approval';
}

function balloonContent(count) {
  return `有 ${count} 条对话需要你处理，点击查看。`;
}

function createA9NotificationCenter(options) {
  const config = options || {};
  const platform = config.platform || process.platform;
  const setTimer = config.setTimer || ((fn, ms) => { const timer = setTimeout(fn, ms); if (timer && typeof timer.unref === 'function') timer.unref(); return timer; });
  const clearTimer = config.clearTimer || (timer => clearTimeout(timer));
  const now = typeof config.now === 'function' ? config.now : () => Date.now();
  const coalesceMs = Number.isFinite(config.coalesceMs) ? config.coalesceMs : COALESCE_MS;

  const seen = new Set();
  const observed = new Map(); // workspaceId -> Map(conversationId -> attention key)
  let buffer = [];
  let flushTimer = null;
  let scanTimer = null;
  let tray = null;
  let trayTimer = null;
  let trayCount = 0;
  let unsupportedRecorded = false;
  let scanFailure = null; // { code, recordedAt }
  const diagnostics = [];
  const stats = { toasts: 0, balloons: 0, merged: 0, suppressed: 0 };

  function record(code, error, extra) {
    const entry = { code, detail: String(error && (error.code || error.message) || error || '').slice(0, 120),
      at: new Date(now()).toISOString(), ...(extra || {}) };
    diagnostics.push(entry);
    if (diagnostics.length > 20) diagnostics.shift();
    if (typeof config.record === 'function') {
      try { config.record(entry); } catch (_ignored) { /* never let diagnostics break delivery */ }
    }
  }

  function remember(key) {
    seen.add(key);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
  }

  function itemKey(item) {
    if (item.kind === 'reminder_due') return `reminder:${item.reminderId}`;
    return `${item.kind}:${item.conversationId}:${item.attentionKey}`;
  }

  function toastItem(item) {
    return { kind: item.kind, workspaceId: item.workspaceId, conversationId: item.conversationId,
      ...(item.reminderId ? { reminderId: item.reminderId } : {}),
      title: String(item.title || '新对话').slice(0, 120), workspaceName: String(item.workspaceName || '').slice(0, 120),
      ...(item.dueAt ? { dueAt: item.dueAt } : {}) };
  }

  function foreground() {
    try { return Boolean(config.isForeground && config.isForeground()); }
    catch (error) { record('A9_NOTIFY_FOREGROUND_UNKNOWN', error); return false; }
  }

  function destroyTray() {
    if (trayTimer !== null) { clearTimer(trayTimer); trayTimer = null; }
    const current = tray;
    tray = null;
    trayCount = 0;
    if (!current) return;
    try { current.destroy(); } catch (error) { record('A9_NOTIFY_TRAY_DESTROY_FAILED', error); }
  }

  function openFromBalloon() {
    destroyTray();
    try { if (config.openDueList) config.openDueList(); }
    catch (error) { record('A9_NOTIFY_OPEN_FAILED', error); }
  }

  /** Tray balloon for a minimized or background window. Windows only; every failure is recorded and soft. */
  function showBalloon(count) {
    if (platform !== 'win32' || typeof config.createTray !== 'function') {
      if (!unsupportedRecorded) {
        unsupportedRecorded = true;
        record('A9_NOTIFY_BALLOON_UNSUPPORTED', 'tray balloon requires Windows', { platform });
      }
      return false;
    }
    try {
      trayCount += count;
      if (!tray) {
        tray = config.createTray();
        if (tray && typeof tray.setToolTip === 'function') tray.setToolTip('Win7 Coding Agent');
        tray.on('balloon-click', openFromBalloon);
        tray.on('balloon-closed', () => { if (trayTimer !== null) clearTimer(trayTimer); trayTimer = setTimer(destroyTray, 1000); });
      }
      tray.displayBalloon({ title: BALLOON_TITLE, content: balloonContent(trayCount), iconType: 'info' });
      if (trayTimer !== null) clearTimer(trayTimer);
      trayTimer = setTimer(destroyTray, BALLOON_LIFETIME_MS);
      stats.balloons += 1;
      return true;
    } catch (error) {
      record('A9_NOTIFY_BALLOON_FAILED', error);
      destroyTray();
      return false;
    }
  }

  function toast(batch) {
    try {
      config.sendToRenderer({ schemaVersion: 1, type: 'toast', total: batch.length, items: batch.slice(0, TOAST_ITEM_LIMIT).map(toastItem) });
      stats.toasts += 1;
      return true;
    } catch (error) {
      record('A9_NOTIFY_TOAST_FAILED', error);
      return false;
    }
  }

  function deliver(batch) {
    if (batch.length > 1) stats.merged += 1;
    let delivered;
    if (foreground()) delivered = toast(batch);
    else {
      // The balloon is the alert. The toast is also queued for the window so the user finds it on return;
      // on hosts without balloons (non-Windows) the queued toast is the only channel and still counts.
      const balloon = showBalloon(batch.length);
      const queued = toast(batch);
      delivered = balloon || queued;
    }
    if (delivered && typeof config.onDelivered === 'function') {
      try { config.onDelivered(batch); } catch (error) { record('A9_NOTIFY_DELIVERED_HOOK_FAILED', error); }
    }
    return delivered;
  }

  function flush() {
    flushTimer = null;
    const batch = buffer;
    buffer = [];
    if (batch.length) deliver(batch);
  }

  /** Adds items; items already announced are dropped. Everything that arrives inside the window is merged. */
  function notify(items) {
    let added = 0;
    for (const item of items || []) {
      const key = itemKey(item);
      if (seen.has(key)) { stats.suppressed += 1; continue; }
      remember(key);
      buffer.push(item);
      added += 1;
    }
    if (added && flushTimer === null) flushTimer = setTimer(flush, coalesceMs);
    return added;
  }

  /**
   * Compares the bounded directory with the previous scan. A workspace seen for the first time, or the
   * first scan after start, only sets the baseline: items that were already waiting are not "new".
   */
  function scanDirectory(workspaces) {
    const added = [];
    const next = new Map();
    for (const workspace of workspaces || []) {
      if (!workspace || !workspace.opened) continue;
      const keys = new Map();
      for (const conversation of workspace.conversations || []) {
        if (!conversation.attentionKey) continue;
        keys.set(conversation.sessionId, conversation.attentionKey);
        const kind = attentionKind(conversation);
        const item = { kind, workspaceId: workspace.workspaceId, conversationId: conversation.sessionId,
          title: conversation.title, workspaceName: workspace.displayName, attentionKey: conversation.attentionKey };
        if (observed.has(workspace.workspaceId)) {
          if (!(observed.get(workspace.workspaceId).get(conversation.sessionId) === conversation.attentionKey)) added.push(item);
        } else remember(itemKey(item));
      }
      next.set(workspace.workspaceId, keys);
    }
    observed.clear();
    for (const [id, keys] of next) observed.set(id, keys);
    return notify(added);
  }

  function noteScanFailure(error) {
    const code = String(error && (error.code || error.message) || error || 'unknown').slice(0, 120);
    const at = now();
    if (scanFailure && scanFailure.code === code && at - scanFailure.recordedAt < SCAN_DIAGNOSTIC_WINDOW_MS) return;
    scanFailure = { code, recordedAt: at };
    record('A9_NOTIFY_SCAN_FAILED', error);
  }
  function noteScanRecovered() {
    if (!scanFailure) return;
    const previous = scanFailure.code;
    scanFailure = null;
    record('A9_NOTIFY_SCAN_RECOVERED', previous);
  }

  function scan() {
    let workspaces;
    try { workspaces = config.readDirectory(); }
    catch (error) { noteScanFailure(error); return 0; }
    noteScanRecovered();
    return scanDirectory(workspaces);
  }

  /**
   * Snoozing defers the notice for what is already waiting in that conversation: its current
   * approval or question counts as announced. A new one gets a new key and still notifies at once.
   */
  function suppressConversation(conversationId) {
    let workspaces;
    try { workspaces = config.readDirectory(); }
    catch (error) { noteScanFailure(error); return 0; }
    let count = 0;
    for (const workspace of workspaces || []) {
      for (const conversation of workspace.conversations || []) {
        if (conversation.sessionId !== conversationId || !conversation.attentionKey) continue;
        remember(itemKey({ kind: attentionKind(conversation),
          conversationId, attentionKey: conversation.attentionKey }));
        count += 1;
      }
    }
    // Drop anything already queued for that conversation inside the coalescing window.
    buffer = buffer.filter(item => item.kind === 'reminder_due' || item.conversationId !== conversationId);
    return count;
  }

  return {
    notify, scan, scanDirectory, suppressConversation,
    /** Reminder batches from the scheduler. Merged with anything else that arrives in the same window. */
    notifyDue(batch) {
      return notify(batch.map(entry => {
        const workspace = typeof config.describeWorkspace === 'function' ? config.describeWorkspace(entry.workspacePath) : {};
        return { kind: 'reminder_due', workspaceId: workspace.workspaceId, conversationId: entry.sessionId,
          reminderId: entry.reminder.id, title: entry.title, workspaceName: workspace.displayName, dueAt: entry.reminder.dueAt };
      }));
    },
    /** Drops a reminder from the pending buffer after it was cancelled or woken inside the window. */
    forgetReminder(reminderId) { buffer = buffer.filter(item => item.reminderId !== reminderId); },
    /** A replaced reminder: whatever reminder of that conversation is still waiting in the window is stale. */
    forgetConversationReminders(conversationId) {
      buffer = buffer.filter(item => !(item.kind === 'reminder_due' && item.conversationId === conversationId));
    },
    startScanning() {
      if (scanTimer !== null) return;
      const tick = () => { scan(); scanTimer = setTimer(tick, config.scanMs || SCAN_MS); };
      scanTimer = setTimer(tick, config.scanMs || SCAN_MS);
    },
    dispose() {
      if (scanTimer !== null) { clearTimer(scanTimer); scanTimer = null; }
      if (flushTimer !== null) { clearTimer(flushTimer); flushTimer = null; }
      buffer = [];
      destroyTray();
    },
    flushNow: flush,
    status: () => ({ ...stats, diagnostics: diagnostics.slice(), trayActive: tray !== null, buffered: buffer.length }),
  };
}

module.exports = { createA9NotificationCenter, attentionKind, balloonContent, BALLOON_TITLE, COALESCE_MS, SCAN_MS };
