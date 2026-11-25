'use strict';
// Workspace single-writer lock lifecycle (multi-window) for one A9 runtime.
// It replaces the former lockHeld/workspaceLockReleased flag pair, so every
// caller asks one question ("is the lock usable?") the same way.
//
//   unlocked ──retry() acquires──▶ acquired
//   acquired ──renew() lost──▶ unlocked
//   unlocked|acquired ──release()──▶ released   (terminal; release is idempotent)
//
// unlocked: another live process holds the SQLite row; retry() may take it later.
// acquired: this runtime may write the workspace.
// released: shutdown gave the lock back; nothing re-acquires it in this runtime.
const LOCK_STATE = Object.freeze({ UNLOCKED: 'unlocked', ACQUIRED: 'acquired', RELEASED: 'released' });
const RENEW_REPORT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * @param {{ acquire: () => { acquired?: boolean, holder?: string },
 *   renew?: () => boolean,
 *   onRenewError?: (error: unknown) => void,
 *   onStaleAliveHolder?: (info: { holder?: string, heartbeatAgeMs: number | null }) => void,
 *   release: (options?: object) => void | { released: boolean, blockers?: string[], reason?: string } }} port
 *   acquire runs persistence.acquireWorkspaceLock; release runs the persistence release.
 *   A release result with released=false means the row was kept: the lock stays acquired.
 */
function createWorkspaceLock(port) {
  let state = LOCK_STATE.UNLOCKED;
  let lastAttempt = { acquired: false };
  // The legacy retry returned the last acquisition result even after release.
  // Kept so ensureRuntime keeps its historic answer during shutdown.
  let heldAtRelease = false;
  let heartbeatTimer = null;
  // A repeated renewal failure is reported once per code per interval (structured and bounded).
  const renewReportTimes = new Map();
  /**
   * Renewal runs on a timer and must never crash the main process, but it must not hide either:
   * the failure is handed to onRenewError (redacted, persisted diagnostic) at most once per
   * code per RENEW_REPORT_INTERVAL_MS. The lock stays held and the next tick retries; a lost
   * row (renew() === false) is a different, handled outcome and never reaches here.
   */
  function reportRenewFailure(error) {
    const code = String(error && error.code ? error.code : 'A9_WORKSPACE_LOCK_RENEW_FAILED');
    const now = Date.now();
    const lastReportAt = renewReportTimes.get(code);
    if (lastReportAt !== undefined && now - lastReportAt < RENEW_REPORT_INTERVAL_MS) return;
    for (const [reportedCode, at] of renewReportTimes) {
      if (now - at >= RENEW_REPORT_INTERVAL_MS) renewReportTimes.delete(reportedCode);
    }
    renewReportTimes.set(code, now);
    if (typeof port.onRenewError !== 'function') {
      process.emitWarning(`${code}: workspace lock renewal failed`, { type: 'A9RuntimeWarning', code: 'A9_WORKSPACE_LOCK_RENEW_FAILED' });
      return;
    }
    try { port.onRenewError(error); }
    catch (reportError) {
      process.emitWarning(`${code}: renewal diagnostic failed (${String(reportError && reportError.message).slice(0, 80)})`,
        { type: 'A9RuntimeWarning', code: 'A9_WORKSPACE_LOCK_RENEW_FAILED' });
    }
  }
  function startHeartbeat() {
    if (heartbeatTimer || typeof port.renew !== 'function') return;
    heartbeatTimer = setInterval(() => {
      if (state === LOCK_STATE.ACQUIRED) {
        try {
          const ok = port.renew();
          if (ok === false) {
            stopHeartbeat();
            attempt();
          }
        } catch (error) {
          // A renewal failure (e.g. disk IO error or database busy) must never crash the main process.
          // The lock stays held in memory and the next tick retries; the failure is reported, not hidden.
          reportRenewFailure(error);
        }
      } else {
        stopHeartbeat();
      }
    }, 120000);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  }
  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }
  // A holder whose PID is alive but whose heartbeat expired is never displaced (ADR-0362: a reused PID
  // cannot be told apart from a stalled holder without a start-time source). The refusal is reported
  // once per interval so it is not an unexplained, permanent "locked".
  let lastStaleReportAt = 0;
  function reportStaleAliveHolder(result) {
    const now = Date.now();
    if (now - lastStaleReportAt < RENEW_REPORT_INTERVAL_MS) return;
    lastStaleReportAt = now;
    if (typeof port.onStaleAliveHolder !== 'function') return;
    try { port.onStaleAliveHolder({ holder: result.holder, heartbeatAgeMs: result.staleAliveHolder.heartbeatAgeMs }); }
    catch (reportError) {
      process.emitWarning(`stale holder diagnostic failed (${String(reportError && reportError.message).slice(0, 80)})`,
        { type: 'A9RuntimeWarning', code: 'A9_WORKSPACE_LOCK_HOLDER_UNVERIFIED' });
    }
  }
  function attempt() {
    lastAttempt = port.acquire() || { acquired: false };
    state = lastAttempt.acquired === true ? LOCK_STATE.ACQUIRED : LOCK_STATE.UNLOCKED;
    if (state === LOCK_STATE.ACQUIRED) startHeartbeat();
    else {
      stopHeartbeat();
      if (lastAttempt.staleAliveHolder) reportStaleAliveHolder(lastAttempt);
    }
  }
  attempt();
  return Object.freeze({
    get state() { return state; },
    /** Holder reported by the latest acquisition attempt (this owner when acquired). */
    get holder() { return lastAttempt.holder; },
    /** The lock is ours and has not been released: writes are allowed. */
    isHeld() { return state === LOCK_STATE.ACQUIRED; },
    isReleased() { return state === LOCK_STATE.RELEASED; },
    /** Retries only from unlocked. Contractually never writes or touches persistence when already acquired. */
    retry() {
      if (state === LOCK_STATE.UNLOCKED) attempt();
      return state === LOCK_STATE.ACQUIRED || (state === LOCK_STATE.RELEASED && heldAtRelease);
    },
    /** Explicitly renews heartbeat while held. */
    renew() {
      if (state !== LOCK_STATE.ACQUIRED) return false;
      if (typeof port.renew === 'function') {
        let ok;
        try { ok = port.renew(); }
        catch (error) {
          // Indeterminate (for example database busy): nothing was renewed, and the lock is not
          // known to be lost, so it stays held. Reported once per interval; the caller sees false.
          reportRenewFailure(error);
          return false;
        }
        if (ok === false) {
          stopHeartbeat();
          attempt();
          return false;
        }
        return true;
      }
      return true;
    },
    /** Gives the persisted lock back once; later calls are no-ops. A refused release keeps it held. */
    release(options) {
      if (state === LOCK_STATE.RELEASED) return { released: true };
      const held = state === LOCK_STATE.ACQUIRED;
      if (held) {
        const outcome = port.release(options);
        if (outcome && outcome.released === false) {
          return { released: false, blockers: Array.isArray(outcome.blockers) ? [...outcome.blockers] : [],
            ...(typeof outcome.reason === 'string' ? { reason: outcome.reason } : {}) };
        }
      }
      stopHeartbeat();
      heldAtRelease = held;
      state = LOCK_STATE.RELEASED;
      return { released: true };
    },
  });
}

module.exports = { LOCK_STATE, createWorkspaceLock };
