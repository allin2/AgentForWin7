/**
 * A9-66 F-011/F-012/F-025 and A9-67 F-022/F-029 regressions on the real
 * A9WorkspaceService, real temporary filesystem and real checkpoint manifest.
 * Interleaving uses a real setImmediate ticker and cancellation uses a real
 * AbortController. F-022 injects a failure only at the canonical lookup seam.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { A9WorkspaceService } from '../../src';
import { denyReads, denyWrites, hasEveryoneDenyAce, restoreAllDenials } from './fs-denial';

const DIRS = 40;
const FILES_PER_DIR = 60;
const FILE_BYTES = 1024;
// 2,400 real files: snapshot + hash + delete/copy/move on Windows NTFS and
// macOS CI runners exceed Jest's 5 s default even after the A9-66 sync-read
// fix. File counts and assertions stay unchanged.
const LARGE_TREE_TIMEOUT_MS = 30_000;

function makeTree(root: string): void {
  for (let d = 0; d < DIRS; d += 1) {
    const dir = path.join(root, `d${String(d).padStart(2, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    for (let f = 0; f < FILES_PER_DIR; f += 1) {
      fs.writeFileSync(path.join(dir, `f${f}.txt`), crypto.createHash('sha256').update(`${d}/${f}`).digest('hex').repeat(FILE_BYTES / 64));
    }
  }
}

function countFiles(root: string): number {
  let count = 0;
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) visit(path.join(dir, entry.name));
      else count += 1;
    }
  };
  visit(root);
  return count;
}

interface FixtureContext {
  root: string;
  closing: boolean;
  stoppers: Set<() => void>;
  controllers: Set<AbortController>;
  inflight: Set<Promise<unknown>>;
}

let currentFixture: FixtureContext | undefined;

function tracked(target: A9WorkspaceService, ctx: FixtureContext): A9WorkspaceService {
  const wrapAsync = (
    method: 'delete' | 'copy' | 'move' | 'freezeTurnBaseline' | 'collectExternalChanges',
    optIndex: number,
  ) => {
    const original = (target[method] as (...args: any[]) => Promise<unknown>).bind(target);
    (target as any)[method] = (...args: any[]) => {
      if (ctx.closing) return Promise.reject(new Error('fixture is closing'));
      const opts = { ...(args[optIndex] ?? {}) };
      const controller = new AbortController();
      const callerSignal: AbortSignal | undefined = opts.signal;
      const forward = () => controller.abort();
      if (callerSignal) {
        if (callerSignal.aborted) controller.abort();
        else callerSignal.addEventListener('abort', forward, { once: true });
      }
      opts.signal = controller.signal;
      args[optIndex] = opts;
      ctx.controllers.add(controller);
      const op = original(...args);
      ctx.inflight.add(op);
      const settle = () => {
        ctx.inflight.delete(op);
        ctx.controllers.delete(controller);
        if (callerSignal) callerSignal.removeEventListener('abort', forward);
      };
      op.then(settle, settle);
      return op;
    };
  };
  wrapAsync('delete', 1);
  wrapAsync('copy', 2);
  wrapAsync('move', 2);
  wrapAsync('freezeTurnBaseline', 1);
  wrapAsync('collectExternalChanges', 2);
  return target;
}

function startTicker(onTick?: (ticks: number) => void): { stop: () => number } {
  const fixture = currentFixture;
  let ticks = 0;
  let running = true;
  const stopFn = () => { running = false; fixture?.stoppers.delete(stopFn); return ticks; };
  fixture?.stoppers.add(stopFn);
  const tick = () => {
    if (!running || fixture?.closing) return;
    ticks += 1;
    onTick?.(ticks);
    setImmediate(tick);
  };
  setImmediate(tick);
  return { stop: stopFn };
}

function manifest(service: A9WorkspaceService, turnId: string): any {
  const file = path.join(service.getCheckpointManager().getRecoveryRoot(), 'checkpoints', `${turnId}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

function partialSnapshots(service: A9WorkspaceService): string[] {
  const root = path.join(service.getCheckpointManager().getRecoveryRoot(), 'snapshots');
  const found: string[] = [];
  const visit = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.includes('.partial-')) found.push(entry.name);
      if (entry.isDirectory()) visit(path.join(dir, entry.name));
    }
  };
  visit(root);
  return found;
}

describe('A9-66/67 large directory side effects and baseline facts', () => {
  let tmp: string;
  let service: A9WorkspaceService;

  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-66-67-ws-'));
    const fixture: FixtureContext = {
      root,
      closing: false,
      stoppers: new Set(),
      controllers: new Set(),
      inflight: new Set(),
    };
    currentFixture = fixture;
    tmp = root;
    service = tracked(new A9WorkspaceService(root), fixture);
  });

  afterEach(async () => {
    const fixture = currentFixture;
    currentFixture = undefined;
    if (!fixture) return;
    fixture.closing = true;
    for (const stop of Array.from(fixture.stoppers)) stop();
    for (const controller of Array.from(fixture.controllers)) controller.abort();
    while (fixture.inflight.size > 0) {
      await Promise.allSettled(Array.from(fixture.inflight));
    }
    jest.restoreAllMocks();
    restoreAllDenials();
    const restore = (dir: string) => {
      try { fs.chmodSync(dir, 0o755); } catch { /* already removed */ }
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) restore(path.join(dir, entry.name));
        }
      } catch { /* unreadable or removed */ }
    };
    restore(fixture.root);
    fs.rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    expect(fs.existsSync(fixture.root)).toBe(false);
  });

  it('F-012/F-011: recoverable delete of a large directory yields to the event loop and undo restores every byte', async () => {
    makeTree(path.join(tmp, 'big'));
    const before = countFiles(path.join(tmp, 'big'));
    const ticker = startTicker();
    const started = Date.now();
    const result = await service.delete('big', { recursive: true, turnId: 'turn-del' });
    const ticks = ticker.stop();
    expect(result.deleted).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'big'))).toBe(false);
    // The legacy synchronous path finishes inside one macrotask (ticks <= 1).
    expect(ticks).toBeGreaterThan(20);
    const record = manifest(service, 'turn-del').changes.big;
    expect(record.originalTreeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(record.newKind).toBe('absent');
    const undo = service.getCheckpointManager().undoTurn('turn-del');
    expect(undo.errors).toEqual([]);
    expect(countFiles(path.join(tmp, 'big'))).toBe(before);
    expect(partialSnapshots(service)).toEqual([]);
    process.stdout.write(`[a9-66-evidence] delete files=${before} ticks=${ticks} ms=${Date.now() - started}\n`);
  }, LARGE_TREE_TIMEOUT_MS);

  it('F-012: cancellation during the pre-side-effect snapshot rejects with the directory and manifest untouched', async () => {
    makeTree(path.join(tmp, 'big'));
    const before = countFiles(path.join(tmp, 'big'));
    const controller = new AbortController();
    const ticker = startTicker((ticks) => { if (ticks === 5) controller.abort(); });
    await expect(service.delete('big', { recursive: true, turnId: 'turn-cancel', signal: controller.signal } as any))
      .rejects.toThrow();
    ticker.stop();
    expect(countFiles(path.join(tmp, 'big'))).toBe(before);
    const record = manifest(service, 'turn-cancel')?.changes?.big;
    expect(record).toBeUndefined();
    expect(partialSnapshots(service)).toEqual([]);
    // A later attempt builds a complete snapshot (never a reused partial one).
    await service.delete('big', { recursive: true, turnId: 'turn-cancel' });
    expect(service.getCheckpointManager().undoTurn('turn-cancel').errors).toEqual([]);
    expect(countFiles(path.join(tmp, 'big'))).toBe(before);
  }, LARGE_TREE_TIMEOUT_MS);

  it('F-011: large directory copy yields and records the exact post-state tree hash', async () => {
    makeTree(path.join(tmp, 'src'));
    const ticker = startTicker();
    await service.copy('src', 'dst', { turnId: 'turn-copy' });
    const ticks = ticker.stop();
    expect(ticks).toBeGreaterThan(20);
    expect(countFiles(path.join(tmp, 'dst'))).toBe(DIRS * FILES_PER_DIR);
    const record = manifest(service, 'turn-copy').changes.dst;
    expect(record.action).toBe('create');
    expect(record.newTreeHash).toBe((service.getCheckpointManager() as any).hashDirectoryTree(path.join(tmp, 'dst')));
    expect(service.getCheckpointManager().undoTurn('turn-copy').errors).toEqual([]);
    expect(fs.existsSync(path.join(tmp, 'dst'))).toBe(false);
  }, LARGE_TREE_TIMEOUT_MS);

  it('F-011: a failure after deletion started records the actual post-state instead of a raw error', async () => {
    makeTree(path.join(tmp, 'big'));
    const before = countFiles(path.join(tmp, 'big'));
    const locked = path.join(tmp, 'big', 'd39');
    const denial = denyWrites(locked, tmp);
    let error: any;
    try {
      await service.delete('big', { recursive: true, turnId: 'turn-partial' });
    } catch (caught) {
      error = caught;
    } finally {
      denial.restore();
    }
    expect(error?.code).toBe('OPERATION_INCOMPLETE');
    const remaining = countFiles(path.join(tmp, 'big'));
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(before);
    const record = manifest(service, 'turn-partial').changes.big;
    expect(record.newKind).toBe('directory');
    expect(record.newTreeHash).toBe((service.getCheckpointManager() as any).hashDirectoryTree(path.join(tmp, 'big')));
    expect(service.getCheckpointManager().undoTurn('turn-partial').errors).toEqual([]);
    expect(countFiles(path.join(tmp, 'big'))).toBe(before);
  }, LARGE_TREE_TIMEOUT_MS);

  it('F-011: move of a large directory snapshots cooperatively and stays undoable', async () => {
    makeTree(path.join(tmp, 'from'));
    const ticker = startTicker();
    await service.move('from', 'to', { turnId: 'turn-move' });
    const ticks = ticker.stop();
    expect(ticks).toBeGreaterThan(20);
    expect(service.getCheckpointManager().undoTurn('turn-move').errors).toEqual([]);
    expect(countFiles(path.join(tmp, 'from'))).toBe(DIRS * FILES_PER_DIR);
    expect(fs.existsSync(path.join(tmp, 'to'))).toBe(false);
  }, LARGE_TREE_TIMEOUT_MS);

  it('F-025: the first GBK write builds the reverse table cooperatively and keeps exact bytes', async () => {
    const text = '中文 GBK 写入：汉字、标点，\r\n第二行';
    const ticker = startTicker();
    await service.write('gbk.txt', text, { encoding: 'gbk', turnId: 'turn-gbk' });
    const ticks = ticker.stop();
    expect(ticks).toBeGreaterThan(20);
    const bytes = fs.readFileSync(path.join(tmp, 'gbk.txt'));
    expect(new TextDecoder('gbk', { fatal: true }).decode(bytes)).toBe(text);
    // Byte equivalence with an independently built synchronous table.
    let syncBytes: Buffer | undefined;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      syncBytes = require('../../src/encoding').encodeText(text, 'gbk');
    });
    expect(Buffer.compare(bytes, syncBytes!)).toBe(0);
  });

  it('F-022: an over-long path component reports PATH_TOO_LONG instead of a raw errno', async () => {
    const longName = 'n'.repeat(300);
    await expect(service.write(`${longName}/x.txt`, 'x', { turnId: 'turn-long' }))
      .rejects.toMatchObject({ code: 'PATH_TOO_LONG' });
    await expect(service.read(`${longName}.txt`)).rejects.toMatchObject({ code: 'PATH_TOO_LONG' });
  });

  it('F-022: an identity that cannot be resolved fails closed instead of using the lexical path', async () => {
    const relative = 'sealed/inner/a.txt';
    const file = path.join(service.getCheckpointManager().getWorkspaceRoot(), relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'a');
    await expect(service.read(relative)).resolves.toMatchObject({ content: '1: a', outsideWorkspace: false });

    // A directory enumeration denial alone does not establish that Windows
    // cannot resolve a known child. Inject the lookup error on the exact
    // existing file, with the real ACL fixtures still exercised by F-029.
    const rawFs = require('fs') as typeof fs;
    const realpath = rawFs.realpathSync;
    const lookup = jest.spyOn(rawFs, 'realpathSync').mockImplementation((candidate, options) => {
      if (candidate === file) throw Object.assign(new Error('fixture identity lookup denied'), { code: 'EACCES' });
      return realpath(candidate, options);
    });
    Object.assign(rawFs.realpathSync, { native: realpath.native });
    try {
      await expect(service.read(relative)).rejects.toMatchObject({ code: 'PATH_IDENTITY_UNKNOWN' });
      expect(lookup).toHaveBeenCalledWith(file);
    } finally {
      lookup.mockRestore();
    }
    await expect(service.read(relative)).resolves.toMatchObject({ content: '1: a', outsideWorkspace: false });
  });

  it('F-029: files under a directory unreadable at baseline time are never classified as recoverable creations', async () => {
    fs.mkdirSync(path.join(tmp, 'hidden'));
    fs.writeFileSync(path.join(tmp, 'hidden', 'pre-existing.txt'), 'existed before the Turn');
    fs.writeFileSync(path.join(tmp, 'visible.txt'), 'v');
    const denial = denyReads(path.join(tmp, 'hidden'), tmp);
    let baseline;
    try {
      baseline = await service.freezeTurnBaseline('turn-gap');
    } finally {
      denial.restore();
    }
    expect(baseline.skipped.some((item) => item.path === 'hidden')).toBe(true);
    const report = await service.collectExternalChanges('turn-gap', baseline);
    const fact = report.changes.find((change) => change.path === 'hidden/pre-existing.txt');
    expect(fact).toBeDefined();
    expect(fact!.recoverable).toBe(false);
    expect(fact!.restoredVia).toBeUndefined();
    expect(report.unrecoverable.some((item) => item.path === 'hidden/pre-existing.txt')).toBe(true);
  });

  it('F-029: a directory unreadable at collection time is UNKNOWN, not deleted-and-restorable', async () => {
    fs.mkdirSync(path.join(tmp, 'later'));
    fs.writeFileSync(path.join(tmp, 'later', 'kept.txt'), 'kept');
    const baseline = await service.freezeTurnBaseline('turn-unknown');
    const denial = denyReads(path.join(tmp, 'later'), tmp);
    let report;
    try {
      report = await service.collectExternalChanges('turn-unknown', baseline);
    } finally {
      denial.restore();
    }
    const fact = report.changes.find((change) => change.path === 'later/kept.txt');
    expect(fact?.kind).not.toBe('deleted');
    expect(fact?.recoverable).toBe(false);
    expect(report.unrecoverable.some((item) => item.path === 'later/kept.txt' && item.reason === 'collect_unreadable')).toBe(true);
  });

  it('fs-denial confines changes to caller fixture root, verifies identity on restore, and keeps failed restorations registered for retry', () => {
    const otherTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-66-67-other-'));
    try {
      const outsideDir = path.join(otherTmp, 'outside');
      fs.mkdirSync(outsideDir);
      const outsideInitialMode = fs.statSync(outsideDir).mode & 0o777;
      expect(() => denyReads(outsideDir, tmp)).toThrow(/outside fixture root/);
      expect(() => denyReads(tmp, tmp)).toThrow(/outside fixture root/);
      const linkInside = path.join(tmp, 'link-escape');
      try { fs.symlinkSync(outsideDir, linkInside, 'dir'); } catch { /* skip symlink checks if unprivileged on win32 */ }
      if (fs.existsSync(linkInside)) {
        expect(() => denyReads(linkInside, tmp)).toThrow(/plain directory|redirected/);
      }
      expect(fs.statSync(outsideDir).mode & 0o777).toBe(outsideInitialMode);

      // Reject symlinks passed as fixtureRoot itself (while allowing OS ancestor links like /var -> /private/var).
      const rootLink = path.join(otherTmp, 'root-link');
      try { fs.symlinkSync(tmp, rootLink, 'dir'); } catch { /* unprivileged win32 */ }
      if (fs.existsSync(rootLink)) {
        const underRootLink = path.join(tmp, 'under-root-link');
        fs.mkdirSync(underRootLink);
        const childMode = fs.statSync(underRootLink).mode & 0o777;
        expect(() => denyReads(path.join(rootLink, 'under-root-link'), rootLink)).toThrow(/not a symlink|plain directory/i);
        expect(fs.statSync(underRootLink).mode & 0o777).toBe(childMode);
      }

      // SDDL DACL safety predicate only detects Everyone DENY ACEs in DACL (never SACL or Write Data bit).
      expect(hasEveryoneDenyAce('D:AI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;WD;;;BA)S:AI(ML;;NW;;;WD)')).toBe(false);
      expect(hasEveryoneDenyAce('D:AI(D;OICI;RD,X;;;WD)(A;OICI;FA;;;SY)')).toBe(true);
      expect(hasEveryoneDenyAce('D:P(D;;WD;;;S-1-1-0)')).toBe(true);
      expect(hasEveryoneDenyAce('O:BAG:SY')).toBe(true);

      if (process.platform === 'win32') return;
      // Restore refuses to act when the bound directory is replaced by a symlink or another directory.
      const swapVictim = path.join(tmp, 'swap-victim');
      const swapHeld = path.join(tmp, 'swap-held');
      fs.mkdirSync(swapVictim);
      const swapDenial = denyWrites(swapVictim, tmp);
      fs.chmodSync(swapVictim, 0o755);
      fs.renameSync(swapVictim, swapHeld);
      fs.symlinkSync(outsideDir, swapVictim, 'dir');
      expect(() => swapDenial.restore()).toThrow(/plain directory/);
      expect(fs.statSync(outsideDir).mode & 0o777).toBe(outsideInitialMode);
      fs.unlinkSync(swapVictim);
      fs.mkdirSync(swapVictim);
      const rebindDenial = denyWrites(swapHeld, tmp);
      fs.chmodSync(swapHeld, 0o755);
      fs.renameSync(swapHeld, swapHeld + '-old');
      fs.mkdirSync(swapHeld);
      expect(() => rebindDenial.restore()).toThrow(/identity changed/);

      // A transient identity-check I/O error (e.g. EIO) must not call chmodSync and keeps the denial registered for retry.
      const ioVictim = path.join(tmp, 'io-victim');
      fs.mkdirSync(ioVictim);
      const canonicalIoVictim = fs.realpathSync.native(ioVictim);
      const ioInitialMode = fs.statSync(ioVictim).mode & 0o777;
      const ioDenial = denyWrites(ioVictim, tmp);
      const rawFs: any = require('fs');
      const origLstat = rawFs.lstatSync.bind(rawFs);
      let failLstat = true;
      const lstatSpy = jest.spyOn(rawFs, 'lstatSync').mockImplementation((p: any, o?: any) => {
        const s = String(p);
        if (failLstat && (path.resolve(s) === path.resolve(ioVictim) || s === canonicalIoVictim)) {
          failLstat = false;
          throw Object.assign(new Error('transient io error'), { code: 'EIO' });
        }
        return origLstat(p, o);
      });
      const ioChmodSpy = jest.spyOn(rawFs, 'chmodSync');
      expect(() => ioDenial.restore()).toThrow('transient io error');
      expect(ioChmodSpy).not.toHaveBeenCalled();
      lstatSpy.mockRestore();
      ioChmodSpy.mockRestore();
      expect(fs.statSync(ioVictim).mode & 0o777).toBe(0o555);
      restoreAllDenials();
      expect(fs.statSync(ioVictim).mode & 0o777).toBe(ioInitialMode);

      // A transient chmod failure leaves the denial registered so restoreAllDenials() retries.
      const locked = path.join(tmp, 'retry-lock');
      fs.mkdirSync(locked);
      const canonicalLocked = fs.realpathSync.native(locked);
      const initialMode = fs.statSync(locked).mode & 0o777;
      const denial = denyWrites(locked, tmp);
      expect(fs.statSync(locked).mode & 0o777).toBe(0o555);
      const origChmod = rawFs.chmodSync.bind(rawFs);
      let failNext = true;
      const spy = jest.spyOn(rawFs, 'chmodSync').mockImplementation((p: any, m: any) => {
        const targetStr = String(p);
        if (failNext && (path.resolve(targetStr) === path.resolve(locked) || targetStr === canonicalLocked)) {
          failNext = false;
          throw new Error('injected-restore-error');
        }
        return origChmod(p, m);
      });
      expect(() => denial.restore()).toThrow('injected-restore-error');
      spy.mockRestore();
      restoreAllDenials();
      expect(fs.statSync(locked).mode & 0o777).toBe(initialMode);
    } finally {
      fs.rmSync(otherTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      expect(fs.existsSync(otherTmp)).toBe(false);
    }
  });
});
