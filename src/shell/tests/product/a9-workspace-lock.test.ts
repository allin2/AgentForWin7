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
