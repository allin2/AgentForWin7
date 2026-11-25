import * as fs from 'fs';
import * as path from 'path';

const { LOCK_STATE, createWorkspaceLock } = require('../../product/a9-workspace-lock');

function port(results: Array<{ acquired?: boolean; holder?: string }>) {
  const acquire = jest.fn(() => results.shift() || { acquired: false, holder: 'other' });
  const release = jest.fn();
  return { acquire, release };
}

describe('A9 workspace lock lifecycle', () => {
  test('acquires on creation and stays acquired without re-reading persistence', () => {
    const p = port([{ acquired: true, holder: 'me' }]);
    const lock = createWorkspaceLock(p);
    expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
    expect(lock.isHeld()).toBe(true);
    expect(lock.holder).toBe('me');
    expect(lock.retry()).toBe(true);
    expect(p.acquire).toHaveBeenCalledTimes(1);
  });

  test('acquired lock provides renew(); returns false transitions to unlocked with new holder', () => {
    const renew = jest.fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    const p = {
      acquire: jest.fn()
        .mockReturnValueOnce({ acquired: true, holder: 'me' })
        .mockReturnValueOnce({ acquired: false, holder: 'other' }),
      renew,
      release: jest.fn(),
    };
    const lock = createWorkspaceLock(p);
    expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
    expect(p.acquire).toHaveBeenCalledTimes(1);

    // retry contractually does no writes or acquisitions when acquired
    expect(lock.retry()).toBe(true);
    expect(renew).not.toHaveBeenCalled();
    expect(p.acquire).toHaveBeenCalledTimes(1);
    expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
    expect(lock.holder).toBe('me');

    // First renew returns true -> stays acquired, acquire not called
    expect(lock.renew()).toBe(true);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(p.acquire).toHaveBeenCalledTimes(1);
    expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
    expect(lock.holder).toBe('me');

    // Second renew returns false -> attempt runs acquire, holder updated to 'other'
    expect(lock.renew()).toBe(false);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(p.acquire).toHaveBeenCalledTimes(2);
    expect(lock.state).toBe(LOCK_STATE.UNLOCKED);
    expect(lock.holder).toBe('other');

    lock.release();
  });

  describe('renewal failures are reported, bounded and never downgrade the lock', () => {
    const busy = () => Object.assign(new Error('A9_WORKSPACE_LOCK_RENEW_BUSY: busy'), { code: 'A9_WORKSPACE_LOCK_RENEW_BUSY' });
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test('a repeating heartbeat failure keeps the lock held and reports once per interval', () => {
      const onRenewError = jest.fn();
      const renew = jest.fn(() => { throw busy(); });
      const lock = createWorkspaceLock({ acquire: () => ({ acquired: true, holder: 'me' }), renew, release: jest.fn(), onRenewError });

      jest.advanceTimersByTime(120_000 * 3); // three failed ticks inside one report interval
      expect(renew).toHaveBeenCalledTimes(3);
      expect(onRenewError).toHaveBeenCalledTimes(1);
      expect(onRenewError.mock.calls[0][0]).toMatchObject({ code: 'A9_WORKSPACE_LOCK_RENEW_BUSY' });
      expect(lock.isHeld()).toBe(true);
      expect(lock.state).toBe(LOCK_STATE.ACQUIRED);

      jest.advanceTimersByTime(10 * 60_000); // next interval: reported again
      expect(onRenewError.mock.calls.length).toBeGreaterThanOrEqual(2);
      lock.release();
    });

    test('alternating failure codes are reported once each and a successful tick resumes renewal', () => {
      const onRenewError = jest.fn();
      const renew = jest.fn()
        .mockImplementationOnce(() => { throw busy(); })
        .mockImplementationOnce(() => { throw Object.assign(new Error('io'), { code: 'SQLITE_IOERR' }); })
        .mockImplementationOnce(() => { throw busy(); })
        .mockReturnValue(true);
      const lock = createWorkspaceLock({ acquire: () => ({ acquired: true, holder: 'me' }), renew, release: jest.fn(), onRenewError });
      jest.advanceTimersByTime(120_000 * 4);
      expect(renew).toHaveBeenCalledTimes(4);
      expect(onRenewError.mock.calls.map(call => call[0].code)).toEqual(['A9_WORKSPACE_LOCK_RENEW_BUSY', 'SQLITE_IOERR']);
      expect(lock.isHeld()).toBe(true);
      lock.release();
    });

    test('explicit renew() on an indeterminate failure returns false without losing the lock and without throwing', () => {
      const onRenewError = jest.fn();
      const lock = createWorkspaceLock({ acquire: () => ({ acquired: true, holder: 'me' }),
        renew: () => { throw busy(); }, release: jest.fn(), onRenewError });
      expect(lock.renew()).toBe(false);
      expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
      expect(onRenewError).toHaveBeenCalledTimes(1);
      lock.release();
    });

    test('a throwing diagnostic sink cannot break the heartbeat', () => {
      const warn = jest.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
      try {
        const lock = createWorkspaceLock({ acquire: () => ({ acquired: true, holder: 'me' }),
          renew: () => { throw busy(); }, release: jest.fn(), onRenewError: () => { throw new Error('sink down'); } });
        expect(() => jest.advanceTimersByTime(120_000)).not.toThrow();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('renewal diagnostic failed'), expect.objectContaining({ code: 'A9_WORKSPACE_LOCK_RENEW_FAILED' }));
        expect(lock.isHeld()).toBe(true);
        lock.release();
      } finally { warn.mockRestore(); }
    });
  });

  test('a refusal caused by a live-PID holder with an expired heartbeat is reported once per interval and never takes the lock', () => {
    jest.useFakeTimers();
    try {
      const onStaleAliveHolder = jest.fn();
      const acquire = jest.fn(() => ({ acquired: false, holder: 'main-7', staleAliveHolder: { heartbeatAgeMs: 3_600_000 } }));
      const lock = createWorkspaceLock({ acquire, release: jest.fn(), onStaleAliveHolder });
      expect(lock.retry()).toBe(false);
      expect(lock.retry()).toBe(false);
      expect(acquire).toHaveBeenCalledTimes(3);
      expect(onStaleAliveHolder).toHaveBeenCalledTimes(1);
      expect(onStaleAliveHolder).toHaveBeenCalledWith({ holder: 'main-7', heartbeatAgeMs: 3_600_000 });
      expect(lock.isHeld()).toBe(false);
      jest.advanceTimersByTime(11 * 60_000);
      lock.retry();
      expect(onStaleAliveHolder).toHaveBeenCalledTimes(2);
      // An ordinary refusal (holder alive and fresh) is not reported.
      const quiet = jest.fn();
      createWorkspaceLock({ acquire: () => ({ acquired: false, holder: 'main-8' }), release: jest.fn(), onStaleAliveHolder: quiet });
      expect(quiet).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  test('unlocked retries until another holder lets go, then holds', () => {
    const p = port([{ acquired: false, holder: 'other' }, { acquired: false, holder: 'other' }, { acquired: true, holder: 'me' }]);
    const lock = createWorkspaceLock(p);
    expect(lock.state).toBe(LOCK_STATE.UNLOCKED);
    expect(lock.isHeld()).toBe(false);
    expect(lock.holder).toBe('other');
    expect(lock.retry()).toBe(false);
    expect(lock.retry()).toBe(true);
    expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
    expect(lock.holder).toBe('me');
    expect(p.acquire).toHaveBeenCalledTimes(3);
  });

  test('a missing acquisition result reads as unlocked', () => {
    const lock = createWorkspaceLock({ acquire: () => undefined, release: jest.fn() });
    expect(lock.state).toBe(LOCK_STATE.UNLOCKED);
    expect(lock.holder).toBeUndefined();
  });

  test('release gives a held lock back exactly once and is terminal', () => {
    const p = port([{ acquired: true, holder: 'me' }]);
    const lock = createWorkspaceLock(p);
    lock.release(); lock.release();
    expect(p.release).toHaveBeenCalledTimes(1);
    expect(lock.state).toBe(LOCK_STATE.RELEASED);
    expect(lock.isHeld()).toBe(false);
    expect(lock.isReleased()).toBe(true);
    // Historic retry answer after release: the last acquisition result, without re-acquiring.
    expect(lock.retry()).toBe(true);
    expect(p.acquire).toHaveBeenCalledTimes(1);
  });

  test('a refused persistent release keeps the lock held and retryable', () => {
    const p = port([{ acquired: true, holder: 'me' }]);
    p.release.mockReturnValueOnce({ released: false, blockers: ['h'] } as any);
    const lock = createWorkspaceLock(p);
    expect(lock.release()).toEqual({ released: false, blockers: ['h'] });
    expect(lock.state).toBe(LOCK_STATE.ACQUIRED);
    expect(lock.isHeld()).toBe(true);
    expect(lock.release()).toEqual({ released: true });
    expect(lock.isReleased()).toBe(true);
    expect(p.release).toHaveBeenCalledTimes(2);
  });

  test('releasing a lock that was never held does not touch persistence or re-acquire', () => {
    const p = port([{ acquired: false, holder: 'other' }]);
    const lock = createWorkspaceLock(p);
    lock.release();
    expect(p.release).not.toHaveBeenCalled();
    expect(lock.isReleased()).toBe(true);
    expect(lock.retry()).toBe(false);
    expect(p.acquire).toHaveBeenCalledTimes(1);
  });

  test('a failed persistence release keeps the lock held so shutdown can retry', () => {
    let fail = true;
    const release = jest.fn(() => { if (fail) throw new Error('disk'); });
    const lock = createWorkspaceLock({ acquire: () => ({ acquired: true }), release });
    expect(() => lock.release()).toThrow('disk');
    expect(lock.isHeld()).toBe(true);
    expect(lock.isReleased()).toBe(false);
    fail = false;
    lock.release();
    expect(lock.isReleased()).toBe(true);
    expect(release).toHaveBeenCalledTimes(2);
  });

  test('the runtime keeps no loose lock flags', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../product/a9-agent-runtime.js'), 'utf8');
    expect(source).not.toMatch(/\blockHeld\b|\bworkspaceLockReleased\b|\bretryWorkspaceLock\b/);
    expect(source.match(/persistence\.(acquire|release)WorkspaceLock\(/g)).toEqual([
      'persistence.acquireWorkspaceLock(', 'persistence.releaseWorkspaceLock(',
    ]);
  });
});
