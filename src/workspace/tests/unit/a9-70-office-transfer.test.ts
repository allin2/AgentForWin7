import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
// Deliberately consume the freshly built production module, not ts-jest source.
import type { RegisteredTransferWorkspace, TransferApprovalBinding } from '../../src/a9-office-transfer';
const { OfficeTransferService, CheckpointManager } = require('../../dist');

/** Short canonical fixture parent. Paired-transfer recovery candidates add about
 * 150-180 characters below each workspace root, so a long CI TMPDIR (macOS
 * /var/folders, verify run directories) must not push legitimate fixtures past
 * the unchanged 240-character Win7 guard. realpathSync.native also expands
 * Windows 8.3 components (RUNNER~1) the same way the product does. */
function shortTempBase(): string {
  const realTmp = fs.realpathSync.native(os.tmpdir());
  if (realTmp.length <= 40) return realTmp;
  if (process.platform !== 'win32') return fs.realpathSync.native('/tmp');
  const runnerTemp = process.env.RUNNER_TEMP ? fs.realpathSync.native(process.env.RUNNER_TEMP) : '';
  return runnerTemp && runnerTemp.length < realTmp.length ? runnerTemp : realTmp;
}

function withWin32Platform<T>(fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', descriptor); }
}
const win83Tmp = (() => {
  if (process.platform !== 'win32') return undefined;
  for (const candidate of [os.tmpdir(), process.env.TEMP]) {
    if (!candidate) continue;
    try {
      const lexical = fs.realpathSync(candidate), native = fs.realpathSync.native(candidate);
      if (lexical.includes('~') && lexical.toLowerCase() !== native.toLowerCase()) return lexical;
    } catch { /* ignore inaccessible temp var */ }
  }
  return undefined;
})();

describe('A9-70 paired transfer current dist', () => {
  let root: string, source: string, target: string;
  let registered: Map<string, RegisteredTransferWorkspace>;
  let approvals: Map<string, string>, serial: number;
  let service: InstanceType<typeof OfficeTransferService>;
  const who = { conversationId: 'conversation', turnId: 'move-turn' };
  const undoWho = { conversationId: 'conversation', turnId: 'new-undo-turn' };
  const input = () => ({ source: { workspaceId: 'a', relativePath: '中文 空格%#.bin', turnId: 'source-turn' }, target: { workspaceId: 'b', relativePath: '交接.bin', turnId: 'target-turn' } });
  const bytes = Buffer.from([0, 255, 13, 10, 0x81, 0x40]);
  const a = () => registered.get('a')!.checkpoint;
  const b = () => registered.get('b')!.checkpoint;
  const restart = () => {
    registered = new Map([['a', { workspaceId: 'a', workspaceRoot: source, checkpoint: new CheckpointManager(source) }], ['b', { workspaceId: 'b', workspaceRoot: target, checkpoint: new CheckpointManager(target) }]]);
    service = new OfficeTransferService({ resolve: (id: string) => registered.get(id), revalidate: (w: RegisteredTransferWorkspace) => { if (registered.get(w.workspaceId) !== w) throw new Error('revoked'); } }, {
      consume: (id: string, binding: TransferApprovalBinding) => { const saved = approvals.get(id); approvals.delete(id); return saved === JSON.stringify(binding); },
    });
  };
  const approve = (plan: { planId: string }, identity = who) => {
    const id = 'approval-' + ++serial;
    approvals.set(id, JSON.stringify(service.getApprovalBinding(plan.planId, identity))); return id;
  };
  const move = async () => { const p = service.plan(input(), who); return service.execute(p.planId, who, approve(p)); };
  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a970-')));
    source = path.join(root, '源 工作区'); target = path.join(root, '目标 工作区'); fs.mkdirSync(source); fs.mkdirSync(target);
    fs.writeFileSync(path.join(source, input().source.relativePath), bytes); approvals = new Map(); serial = 0; restart();
  });
  afterEach(() => { jest.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); expect(fs.existsSync(root)).toBe(false); });

  it('real two roots move, recreate service, reconcile read-only, fresh undo restores exact bytes', async () => {
    const result = await move(); expect(result.code).toBe('A9_TRANSFER_MOVED');
    expect(fs.existsSync(path.join(source, input().source.relativePath))).toBe(false);
    expect(fs.readFileSync(path.join(target, input().target.relativePath))).toEqual(bytes);
    restart();
    const before = fs.readFileSync(path.join(source, '.agent_recovery/transfers', result.transferId + '.json'));
    const facts = service.reconcile(result.transferId, 'a', 'b');
    expect(facts).toMatchObject({ code: 'A9_TRANSFER_RECONCILED', phase: 'moved', source: { exists: false }, target: { exists: true }, conflict: false });
    expect(fs.readFileSync(path.join(source, '.agent_recovery/transfers', result.transferId + '.json'))).toEqual(before);
    const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
    const done = await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho));
    expect(done.code).toBe('A9_TRANSFER_UNDONE');
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
    expect(fs.existsSync(path.join(target, input().target.relativePath))).toBe(false);
    restart(); expect(service.reconcile(result.transferId, 'a', 'b').phase).toBe('closed');
    expect(b().undoTurn('target-turn').errors).toEqual([]);
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
  });
  it('uses binding v2 only for paired manifests and rejects mismatched or downgraded markers', async () => {
    const ordinary = new CheckpointManager(source);
    ordinary.recordPreMutation('ordinary-turn', input().source.relativePath);
    const ordinaryFile = path.join(source, '.agent_recovery/checkpoints/ordinary-turn.json');
    expect(JSON.parse(fs.readFileSync(ordinaryFile, 'utf8')).artifactBindingVersion).toBe(1);
    expect(new CheckpointManager(source).loadCheckpoint('ordinary-turn')).toBeDefined();
    await move();
    const manifest = path.join(target, '.agent_recovery/checkpoints/target-turn.json');
    const paired = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    expect(paired.artifactBindingVersion).toBe(2);
    expect(new CheckpointManager(target).undoTurn('target-turn').errors).toEqual(['A9_TRANSFER_PAIRED_UNDO_REQUIRED']);
    paired.artifactBindingVersion = 1; fs.writeFileSync(manifest, JSON.stringify(paired));
    expect(() => new CheckpointManager(target).loadCheckpoint('target-turn')).toThrow('A9_TRANSFER_METADATA_VERSION_INVALID');
    paired.artifactBindingVersion = 2; delete paired.pairedTransfers; fs.writeFileSync(manifest, JSON.stringify(paired));
    expect(() => new CheckpointManager(target).loadCheckpoint('target-turn')).toThrow('A9_TRANSFER_METADATA_VERSION_INVALID');
  });
  it('plan is read-only and binding returned to host cannot mutate stored plan', () => {
    const p = service.plan(input(), who), binding = service.getApprovalBinding(p.planId, who);
    expect(fs.readdirSync(source)).toEqual([input().source.relativePath]); expect(fs.readdirSync(target)).toEqual([]);
    binding.source.relativePath = 'tampered';
    expect(service.getApprovalBinding(p.planId, who).source.relativePath).toBe(input().source.relativePath);
  });
  it('old approval and repeat plan execution cannot authorize another move', async () => {
    const p = service.plan(input(), who), old = approve(p); service.discardPlan(p.planId);
    const fresh = service.plan(input(), who); const result = await service.execute(fresh.planId, who, old);
    expect(result.code).toBe('A9_TRANSFER_APPROVAL_REJECTED');
    await expect(service.execute(fresh.planId, who, old)).rejects.toHaveProperty('code', 'A9_TRANSFER_PLAN_STALE');
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
  });
  it.each([{ ...who, conversationId: 'other' }, { ...who, turnId: 'other' }])('rejects conversation/Turn identity drift %j', async identity => {
    const p = service.plan(input(), who); await expect(service.execute(p.planId, identity, approve(p))).rejects.toHaveProperty('code', 'A9_TRANSFER_PLAN_STALE');
  });
  it('rejects source drift after approval with no target published', async () => {
    const p = service.plan(input(), who), approval = approve(p); fs.writeFileSync(path.join(source, input().source.relativePath), 'changed');
    await expect(service.execute(p.planId, who, approval)).rejects.toHaveProperty('code', 'A9_TRANSFER_DRIFT');
    expect(fs.readdirSync(target)).toEqual([]);
  });
  it.each(['../outside', '/absolute', 'C:\\outside', 'a\\b', '.agent_recovery/x', 'CON.txt', 'a/../b', 'trailing.', 'bad:ads', 'x'.repeat(241)])('rejects untrusted relative path %s', name => {
    const request = input(); request.target.relativePath = name; expect(() => service.plan(request, who)).toThrow(/A9_TRANSFER_/);
  });
  it('keeps the 240-character guard for full and recovery candidate paths of an accepted relative path', () => {
    // Full target path exceeds 240 although the relative path itself passes relative().
    const longRelative = 'd'.repeat(120) + '/' + 'e'.repeat(115);
    expect(longRelative.length).toBeLessThanOrEqual(240);
    expect(path.join(target, longRelative).length).toBeGreaterThan(240);
    const full = input(); full.target.relativePath = longRelative;
    expect(() => service.plan(full, who)).toThrow('A9_TRANSFER_PATH_TOO_LONG');
    // Full target path is exactly 240, but its '.a9-transfer-<32 hex>' publication temp is longer.
    const dirLength = 240 - target.length - 1 - '/x.bin'.length;
    expect(dirLength).toBeGreaterThan(0); expect(dirLength).toBeLessThanOrEqual(255);
    const candidate = input(); candidate.target.relativePath = 'c'.repeat(dirLength) + '/x.bin';
    expect(candidate.target.relativePath.length).toBeLessThanOrEqual(240);
    expect(path.join(target, candidate.target.relativePath).length).toBe(240);
    expect(() => service.plan(candidate, who)).toThrow('A9_TRANSFER_PATH_TOO_LONG');
    // Recovery snapshot candidate exceeds 240 even while endpoint paths fit well under 240.
    const prefixLen = path.join(target, '.agent_recovery', 'snapshots', 'X', '0'.repeat(64), 'original.bin.tmp-9999999999-9999999999999').length - 1;
    const longTurnId = 't'.repeat(Math.max(1, 241 - prefixLen));
    expect(longTurnId.length).toBeLessThanOrEqual(128);
    const recoveryOver = input(); recoveryOver.target.relativePath = 'x.bin'; recoveryOver.target.turnId = longTurnId;
    expect(path.join(target, recoveryOver.target.relativePath).length).toBeLessThanOrEqual(240);
    expect(() => service.plan(recoveryOver, who)).toThrow('A9_TRANSFER_PATH_TOO_LONG');
    // Neither rejection created any directory or recovery state.
    expect(fs.readdirSync(target)).toEqual([]);
  });
  it('rejects a non-link component that canonicalizes to another entry, alias-like or not', () => {
    const sibling = path.join(root, 'other'); fs.mkdirSync(sibling);
    const alias = path.join(root, 'TARGET~1'); fs.mkdirSync(alias);
    const native = fs.realpathSync.native;
    jest.spyOn(fs.realpathSync, 'native').mockImplementation(((p: fs.PathLike, o?: any) => {
      const value = String(p);
      if (value === target || value.startsWith(target + path.sep)) return sibling + value.slice(target.length);
      if (value === alias || value.startsWith(alias + path.sep)) return sibling + value.slice(alias.length);
      return native(p, o);
    }) as typeof fs.realpathSync.native);
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_REPARSE');
    // A short-name-shaped component is only an alias when it is the same entry in the same parent.
    registered.set('b', { workspaceId: 'b', workspaceRoot: alias, checkpoint: new CheckpointManager(alias) });
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_REPARSE');
    expect(fs.readdirSync(target)).toEqual([]); expect(fs.readdirSync(alias)).toEqual([]);
  });
  (win83Tmp ? it : it.skip)('accepts a real Windows 8.3 short-name workspace root end-to-end (move + reconcile + undo)', async () => {
    // GitHub windows-2022 runners expose a RUNNER~1 short name in TEMP; skipped where no 8.3 alias exists.
    const shortRoot = fs.mkdtempSync(path.join(win83Tmp!, 'a970-'));
    try {
      const shortSource = path.join(shortRoot, 's'), shortTarget = path.join(shortRoot, 't');
      fs.mkdirSync(shortSource); fs.mkdirSync(shortTarget);
      fs.writeFileSync(path.join(shortSource, input().source.relativePath), bytes);
      expect(shortSource).toContain('~');
      registered.set('a', { workspaceId: 'a', workspaceRoot: shortSource, checkpoint: new CheckpointManager(shortSource) });
      registered.set('b', { workspaceId: 'b', workspaceRoot: shortTarget, checkpoint: new CheckpointManager(shortTarget) });
      const result = await move();
      expect(result.code).toBe('A9_TRANSFER_MOVED');
      expect(fs.readFileSync(path.join(shortTarget, input().target.relativePath))).toEqual(bytes);
      expect(service.reconcile(result.transferId, 'a', 'b').phase).toBe('moved');
      const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
      const undone = await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho));
      expect(undone.code).toBe('A9_TRANSFER_UNDONE');
      expect(fs.readFileSync(path.join(shortSource, input().source.relativePath))).toEqual(bytes);
    } finally {
      fs.rmSync(shortRoot, { recursive: true, force: true }); expect(fs.existsSync(shortRoot)).toBe(false);
    }
  });
  it('classifies a real directory redirect as reparse for either a target segment or a registered root', () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    const segJunction = path.join(target, 'junc'); fs.symlinkSync(source, segJunction, linkType);
    const reqSeg = input(); reqSeg.target.relativePath = 'junc/new.bin';
    expect(() => service.plan(reqSeg, who)).toThrow('A9_TRANSFER_REPARSE');
    const rootJunction = path.join(root, 'root-junc'); fs.symlinkSync(target, rootJunction, linkType);
    registered.set('b', { workspaceId: 'b', workspaceRoot: rootJunction, checkpoint: new CheckpointManager(rootJunction) });
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_REPARSE');
  });

  it('still rejects a plain registered root bound to a different checkpoint root', () => {
    registered.set('b', { workspaceId: 'b', workspaceRoot: target, checkpoint: new CheckpointManager(source) });
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_REGISTRATION_INVALID');
  });
  it('never expands 8.3 short-name aliases inside model relativePath (protects .git/.agent_recovery)', () => {
    const dotGit = path.join(target, '.git'); const longSub = path.join(target, 'longsubdir');
    fs.mkdirSync(dotGit); fs.mkdirSync(longSub);
    const rawFs: any = require('fs');
    const native = rawFs.realpathSync.native, lstat = rawFs.lstatSync;
    const aliasToGit = path.join(target, 'GIT~1'), aliasToSub = path.join(target, 'LONGSU~1');
    jest.spyOn(rawFs.realpathSync, 'native').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === aliasToGit || value.startsWith(aliasToGit + path.sep)) return dotGit + value.slice(aliasToGit.length);
      if (value === aliasToSub || value.startsWith(aliasToSub + path.sep)) return longSub + value.slice(aliasToSub.length);
      return native(p, o);
    });
    jest.spyOn(rawFs, 'lstatSync').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === aliasToGit) return lstat(dotGit, o);
      if (value === aliasToSub) return lstat(longSub, o);
      return lstat(p, o);
    });
    withWin32Platform(() => {
      const reqGit = input(); reqGit.target.relativePath = 'GIT~1/config';
      expect(() => service.plan(reqGit, who)).toThrow('A9_TRANSFER_REPARSE');
      const reqSub = input(); reqSub.target.relativePath = 'LONGSU~1/new.bin';
      expect(() => service.plan(reqSub, who)).toThrow('A9_TRANSFER_REPARSE');
    });
  });
  it('applies the 240-character guard to expanded canonical paths of an 8.3 workspace root', () => {
    const longDir = path.join(root, 'e'.repeat(95)); fs.mkdirSync(longDir);
    const longWs = path.join(longDir, 'ws'); fs.mkdirSync(longWs);
    const shortDir = path.join(root, 'SHORT~1'); const shortWs = path.join(shortDir, 'ws');
    const rawFs: any = require('fs');
    const native = rawFs.realpathSync.native, lstat = rawFs.lstatSync, stat = rawFs.statSync;
    jest.spyOn(rawFs.realpathSync, 'native').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === shortDir || value.startsWith(shortDir + path.sep)) return longDir + value.slice(shortDir.length);
      return native(p, o);
    });
    jest.spyOn(rawFs, 'lstatSync').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === shortDir) return lstat(longDir, o);
      if (value === shortWs) return lstat(longWs, o);
      return lstat(p, o);
    });
    jest.spyOn(rawFs, 'statSync').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === shortDir) return stat(longDir, o);
      if (value === shortWs) return stat(longWs, o);
      return stat(p, o);
    });
    withWin32Platform(() => {
      // Case 1: only canonical endpoint (and publish temp) exceed 240; custom recovery root stays well under 240.
      const shortRec = path.join(root, 'rec');
      registered.set('b', { workspaceId: 'b', workspaceRoot: shortWs, checkpoint: new CheckpointManager(shortWs, shortRec) });
      const longestShortRecCandidate = path.join(shortRec, 'snapshots', 'target-turn', '0'.repeat(64), 'original.bin.tmp-9999999999-9999999999999');
      expect(longestShortRecCandidate.length).toBeLessThanOrEqual(240);
      const pad = 245 - longWs.length - 1 - '.bin'.length;
      const reqFile = input(); reqFile.target.relativePath = 'f'.repeat(pad) + '.bin';
      expect(path.join(shortWs, reqFile.target.relativePath).length).toBeLessThanOrEqual(240);
      expect(path.join(shortWs, '.a9-transfer-' + '0'.repeat(32)).length).toBeLessThanOrEqual(240);
      expect(path.join(longWs, reqFile.target.relativePath).length).toBeGreaterThan(240);
      expect(() => service.plan(reqFile, who)).toThrow('A9_TRANSFER_PATH_TOO_LONG');
      // Case 2: canonical endpoint and canonical publish temp both <= 240, lexical recovery <= 240, canonical recovery > 240.
      registered.set('b', { workspaceId: 'b', workspaceRoot: shortWs, checkpoint: new CheckpointManager(shortWs) });
      const recPrefixLen = path.join(longWs, '.agent_recovery', 'snapshots', 'X', '0'.repeat(64), 'original.bin.tmp-9999999999-9999999999999').length - 1;
      const reqRec = input(); reqRec.target.relativePath = 'ok.bin'; reqRec.target.turnId = 't'.repeat(Math.max(1, 241 - recPrefixLen));
      const lexRec = path.join(shortWs, '.agent_recovery', 'snapshots', reqRec.target.turnId, '0'.repeat(64), 'original.bin.tmp-9999999999-9999999999999');
      const canonRec = path.join(longWs, '.agent_recovery', 'snapshots', reqRec.target.turnId, '0'.repeat(64), 'original.bin.tmp-9999999999-9999999999999');
      expect(path.join(longWs, reqRec.target.relativePath).length).toBeLessThanOrEqual(240);
      expect(path.join(longWs, '.a9-transfer-' + '0'.repeat(32)).length).toBeLessThanOrEqual(240);
      expect(lexRec.length).toBeLessThanOrEqual(240);
      expect(canonRec.length).toBeGreaterThan(240);
      expect(() => service.plan(reqRec, who)).toThrow('A9_TRANSFER_PATH_TOO_LONG');
    });
  });
  (process.platform !== 'win32' ? it : it.skip)('accepts a POSIX workspace root ending in a literal backslash', () => {
    const bsSource = path.join(root, 'src\\');
    fs.mkdirSync(bsSource);
    fs.writeFileSync(path.join(bsSource, input().source.relativePath), bytes);
    registered.set('a', { workspaceId: 'a', workspaceRoot: bsSource, checkpoint: new CheckpointManager(bsSource) });
    expect(service.plan(input(), who).sizeBytes).toBe(bytes.length);
  });
  it('rejects 8.3 root alias with 64-bit BigInt inode mismatch or when short name exists as an entry', () => {
    const longDir = path.join(root, 'expanded-root'); fs.mkdirSync(longDir);
    const presentShort = path.join(root, 'EXIST~1'); fs.mkdirSync(presentShort);
    const absentShort = path.join(root, 'ROOT~1');
    const rawFs: any = require('fs');
    const native = rawFs.realpathSync.native, lstat = rawFs.lstatSync, stat = rawFs.statSync;
    const realBig = lstat(longDir, { bigint: true });
    const cloneBig = (ino: bigint) => Object.assign(Object.create(Object.getPrototypeOf(realBig)), realBig, { dev: 1n, ino });
    jest.spyOn(rawFs.realpathSync, 'native').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === absentShort || value.startsWith(absentShort + path.sep)) return longDir + value.slice(absentShort.length);
      if (value === presentShort || value.startsWith(presentShort + path.sep)) return longDir + value.slice(presentShort.length);
      return native(p, o);
    });
    jest.spyOn(rawFs, 'statSync').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (value === absentShort) return stat(longDir, o);
      return stat(p, o);
    });
    jest.spyOn(rawFs, 'lstatSync').mockImplementation((p: any, o?: any) => {
      const value = String(p);
      if (o?.bigint) {
        if (value === longDir) return cloneBig(9007199254740992n);
        if (value === absentShort) return cloneBig(9007199254740993n); // collides in Number, differs in BigInt
        if (value === presentShort) return cloneBig(9007199254740992n); // identical BigInt dev/ino, but present in readdirSync
      }
      return lstat(p, o);
    });
    withWin32Platform(() => {
      registered.set('b', { workspaceId: 'b', workspaceRoot: absentShort, checkpoint: new CheckpointManager(absentShort) });
      expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_REPARSE');
      registered.set('b', { workspaceId: 'b', workspaceRoot: presentShort, checkpoint: new CheckpointManager(presentShort) });
      expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_REPARSE');
    });
  });
  it('rejects extra confirmed flag and model-supplied roots', () => {
    expect(() => service.plan({ ...input(), confirmed: true }, who)).toThrow('A9_TRANSFER_INPUT_INVALID');
    expect(() => service.plan({ ...input(), workspaceRoot: root }, who)).toThrow('A9_TRANSFER_INPUT_INVALID');
  });
  it('rejects unknown and nested registered roots', () => {
    const request = input(); request.target.workspaceId = 'unknown'; expect(() => service.plan(request, who)).toThrow('A9_TRANSFER_UNREGISTERED');
    const nested = path.join(source, 'nested'); fs.mkdirSync(nested);
    registered.set('b', { workspaceId: 'b', workspaceRoot: nested, checkpoint: new CheckpointManager(nested) });
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_ROOT_OVERLAP');
  });
  it('rejects target overwrite and symlink/reparse paths', () => {
    fs.writeFileSync(path.join(target, input().target.relativePath), 'manual'); expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_TARGET_EXISTS');
    fs.symlinkSync(source, path.join(target, 'link'));
    const request = input(); request.target.relativePath = 'link/new'; expect(() => service.plan(request, who)).toThrow('A9_TRANSFER_REPARSE');
  });
  it('rejects >16MiB source and bounded live plans', () => {
    for (let n = 0; n < 100; n++) service.plan(input(), who);
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_PLAN_LIMIT');
    service = new OfficeTransferService({ resolve: (id: string) => registered.get(id), revalidate: () => {} }, { consume: () => false });
    fs.truncateSync(path.join(source, input().source.relativePath), 16 * 1024 * 1024 + 1);
    expect(() => service.plan(input(), who)).toThrow('A9_TRANSFER_FILE_INVALID');
  });
  it('pre-cancel has zero effects', async () => {
    const p = service.plan(input(), who), signal = new AbortController(); signal.abort();
    await expect(service.execute(p.planId, who, approve(p), signal.signal)).rejects.toHaveProperty('code', 'A9_TRANSFER_CANCELLED');
    expect(fs.readdirSync(source)).toEqual([input().source.relativePath]); expect(fs.readdirSync(target)).toEqual([]);
  });
  it('cancel during copying preserves source and cleans own temp', async () => {
    const signal = new AbortController(), p = service.plan(input(), who), approval = approve(p);
    setImmediate(() => signal.abort());
    const result = await service.execute(p.planId, who, approval, signal.signal);
    expect(result.code).toBe('A9_TRANSFER_CANCELLED'); expect(result.sourceDeleted).toBe(false);
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
    expect(fs.readdirSync(target).filter(n => n.startsWith('.a9-transfer-'))).toEqual([]);
  });
  it('post-publication receipt failure preserves both copies, never reports complete', async () => {
    const original = b().writeTransferReceipt.bind(b());
    jest.spyOn(b(), 'writeTransferReceipt').mockImplementation((id: string, raw: string) => { if (JSON.parse(raw).phase === 'target_published') throw new Error('injected'); original(id, raw); });
    const result = await move(); expect(result).toMatchObject({ code: 'A9_TRANSFER_IO_FAILED', targetPublished: true, sourceDeleted: false });
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
    expect(fs.readFileSync(path.join(target, input().target.relativePath))).toEqual(bytes);
    restart(); expect(service.reconcile(result.transferId, 'a', 'b').code).toBe('A9_TRANSFER_RECEIPTS_DISAGREE');
    expect(() => service.planUndo(result.transferId, 'a', 'b', undoWho)).toThrow('A9_TRANSFER_RECEIPTS_DISAGREE');
  });
  it('ordinary checkpoint undo is blocked after full recreation on both sides', async () => {
    await move(); restart();
    for (const cp of [a(), b()]) {
      const turn = cp === a() ? 'source-turn' : 'target-turn';
      expect(cp.undoTurn(turn).errors).toEqual(['A9_TRANSFER_PAIRED_UNDO_REQUIRED']);
      expect(cp.undoFile(turn, cp === a() ? input().source.relativePath : input().target.relativePath).errors).toEqual(['A9_TRANSFER_PAIRED_UNDO_REQUIRED']);
    }
    expect(fs.readFileSync(path.join(target, input().target.relativePath))).toEqual(bytes);
  });
  it.each(['source', 'target'])('refuses undo over manual %s changes', async side => {
    const result = await move();
    fs.writeFileSync(side === 'source' ? path.join(source, input().source.relativePath) : path.join(target, input().target.relativePath), 'human'); restart();
    expect(service.reconcile(result.transferId, 'a', 'b').conflict).toBe(true);
    expect(() => service.planUndo(result.transferId, 'a', 'b', undoWho)).toThrow('A9_TRANSFER_UNDO_CONFLICT');
  });
  it('reconcile never replays even if both files are present', async () => {
    const original = b().recordPostMutation.bind(b());
    jest.spyOn(b(), 'recordPostMutation').mockImplementation(() => { throw new Error('after-publish'); });
    const result = await move(); expect(result.sourceDeleted).toBe(false); restart();
    const facts = service.reconcile(result.transferId, 'a', 'b'); expect(facts).toMatchObject({ phase: 'prepared', source: { exists: true }, target: { exists: true } });
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
    const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
    expect((await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho))).code).toBe('A9_TRANSFER_UNDONE');
    void original;
  });
  it('rejects tampered receipt paths and malformed durable pairing metadata', async () => {
    const result = await move(), receiptPath = path.join(source, '.agent_recovery/transfers', result.transferId + '.json');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')); receipt.source.relativePath = '../outside'; fs.writeFileSync(receiptPath, JSON.stringify(receipt)); restart();
    expect(() => service.reconcile(result.transferId, 'a', 'b')).toThrow(/A9_TRANSFER_/);
    const manifest = path.join(target, '.agent_recovery/checkpoints/target-turn.json');
    const data = JSON.parse(fs.readFileSync(manifest, 'utf8')); data.pairedTransfers[result.transferId].closed = 'true'; fs.writeFileSync(manifest, JSON.stringify(data)); restart();
    expect(() => b().undoTurn('target-turn')).toThrow('A9_TRANSFER_METADATA_INVALID');
  });
  it('revoked registration and directory replacements invalidate approved plans', async () => {
    const p = service.plan(input(), who), approval = approve(p);
    const old = registered.get('b')!;
    registered.set('b', { ...old, checkpoint: new CheckpointManager(target) });
    await expect(service.execute(p.planId, who, approval)).rejects.toThrow('revoked');
    registered.set('b', old);
    fs.renameSync(target, target + '-old'); fs.mkdirSync(target);
    await expect(service.execute(p.planId, who, approval)).rejects.toHaveProperty('code', 'DIRECTORY_IDENTITY_CHANGED');
    expect(fs.readdirSync(target)).toEqual([]);
  });
  it('rejects drift introduced while consuming approval', async () => {
    const host = { resolve: (id: string) => registered.get(id), revalidate: () => {} };
    service = new OfficeTransferService(host, { consume: async () => { await Promise.resolve(); fs.writeFileSync(path.join(target, input().target.relativePath), 'human'); return true; } });
    const p = service.plan(input(), who), result = await service.execute(p.planId, who, 'trusted-host-token');
    expect(result.code).toBe('A9_TRANSFER_DRIFT'); expect(result.sourceDeleted).toBe(false);
    expect(fs.readFileSync(path.join(target, input().target.relativePath), 'utf8')).toBe('human');
  });
  it('exclusive publication race never overwrites the other writer', async () => {
    const original = fs.linkSync, dest = path.join(target, input().target.relativePath);
    jest.spyOn(require('fs'), 'linkSync').mockImplementation((from: any, to: any) => {
      if (to === dest) fs.writeFileSync(dest, 'human', { flag: 'wx' });
      return original(from, to);
    });
    const result = await move(); expect(result.code).toBe('A9_TRANSFER_IO_FAILED'); expect(result.sourceDeleted).toBe(false);
    expect(fs.readFileSync(dest, 'utf8')).toBe('human');
    expect(fs.readdirSync(target).filter(n => n.startsWith('.a9-transfer-'))).toEqual([]);
  });
  it('both missing are honestly reconciled and source recovers only from its local checkpoint', async () => {
    const result = await move(); fs.unlinkSync(path.join(target, input().target.relativePath)); restart();
    expect(service.reconcile(result.transferId, 'a', 'b')).toMatchObject({ source: { exists: false }, target: { exists: false } });
    const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
    expect((await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho))).code).toBe('A9_TRANSFER_UNDONE');
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
  });
  it('source disappearance during undo receipt write stops target deletion', async () => {
    const result = await move(), original = b().writeTransferReceipt.bind(b());
    jest.spyOn(b(), 'writeTransferReceipt').mockImplementation((id: string, raw: string) => {
      original(id, raw); if (JSON.parse(raw).phase === 'source_restored') fs.unlinkSync(path.join(source, input().source.relativePath));
    });
    const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
    const failed = await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho));
    expect(failed.code).toBe('A9_TRANSFER_UNDO_CONFLICT');
    expect(fs.readFileSync(path.join(target, input().target.relativePath))).toEqual(bytes);
  });
  it('failure closing local marker is recoverable with another fresh approval', async () => {
    const result = await move(), original = b().setPairedTransfer.bind(b());
    const spy = jest.spyOn(b(), 'setPairedTransfer').mockImplementation((turn: string, id: string, file: string, closed: boolean) => {
      if (closed) throw new Error('marker-write'); return original(turn, id, file, closed);
    });
    const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
    expect((await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho))).code).toBe('A9_TRANSFER_IO_FAILED');
    spy.mockRestore(); restart(); expect(b().undoTurn('target-turn').errors).toEqual(['A9_TRANSFER_PAIRED_UNDO_REQUIRED']);
    const retry = service.planUndo(result.transferId, 'a', 'b', { ...undoWho, turnId: 'retry' });
    expect((await service.executeUndo(retry.planId, { ...undoWho, turnId: 'retry' }, approve(retry, { ...undoWho, turnId: 'retry' }))).code).toBe('A9_TRANSFER_UNDONE');
    expect(b().undoTurn('target-turn').errors).toEqual([]);
  });
  it('recovery namespace replacement stops before deleting source', async () => {
    const original = b().recordPostMutation.bind(b());
    jest.spyOn(b(), 'recordPostMutation').mockImplementation((...args: any[]) => {
      original(args[0], args[1], args[2]);
      const dir = path.join(target, '.agent_recovery/transfers'); fs.renameSync(dir, dir + '-old'); fs.mkdirSync(dir);
    });
    const result = await move(); expect(result.code).toBe('A9_TRANSFER_IO_FAILED'); expect(result.sourceDeleted).toBe(false);
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
  });

  it('cancellation after target publication preserves both copies', async () => {
    const controller = new AbortController(), original = b().recordPostMutation.bind(b());
    jest.spyOn(b(), 'recordPostMutation').mockImplementation((...args: any[]) => {
      original(args[0], args[1], args[2]); controller.abort();
    });
    const p = service.plan(input(), who);
    const result = await service.execute(p.planId, who, approve(p), controller.signal);
    expect(result).toMatchObject({ code: 'A9_TRANSFER_CANCELLED', targetPublished: true, sourceDeleted: false });
    expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
    expect(fs.readFileSync(path.join(target, input().target.relativePath))).toEqual(bytes);
  });

  describe('ADR-0383 exact 64-bit identity and publication leaf checks', () => {
    const tempNames = (dir: string) => fs.readdirSync(dir).filter(n => n.startsWith('.a9-transfer-'));
    const codeOf = (fn: () => unknown): unknown => { try { fn(); } catch (error) { return (error as { code?: unknown }).code; } return undefined; };
    /** Overrides only BigInt stat results for chosen paths, keeping every other field real. */
    const fakeStat = (pick: (p: string) => { dev?: bigint; ino?: bigint } | undefined) => {
      const rawFs: any = require('fs'), stat = rawFs.statSync;
      jest.spyOn(rawFs, 'statSync').mockImplementation((p: any, o?: any) => {
        const real = stat(p, o), override = o?.bigint ? pick(String(p)) : undefined;
        if (!override) return real;
        return Object.assign(Object.create(Object.getPrototypeOf(real)), real, {
          ...(override.dev !== undefined ? { dev: override.dev } : {}),
          ...(override.ino !== undefined ? { ino: override.ino } : {}),
        });
      });
    };
    /** Emulates Windows GetFinalPathNameByHandleW: while the publication temp hard
     * link exists (nlink 2) the leaf may resolve to the temp name. With
     * afterUnlink the single-linked leaf also resolves elsewhere. */
    const redirectLeaf = (leaf: string, afterUnlink: boolean) => {
      const rawFs: any = require('fs'), native = rawFs.realpathSync.native, lstat = rawFs.lstatSync;
      jest.spyOn(rawFs.realpathSync, 'native').mockImplementation((p: any, o?: any) => {
        if (String(p) === leaf) {
          let links: number;
          try { links = lstat(leaf).nlink; } catch { return native(p, o); }
          const temp = tempNames(path.dirname(leaf))[0];
          if (links === 2 && temp) return path.join(path.dirname(leaf), temp);
          if (links === 1 && afterUnlink) return path.join(path.dirname(leaf), 'redirected.bin');
        }
        return native(p, o);
      });
    };

    it('detects a replaced directory whose BigInt ino collides in Number precision', async () => {
      const oldIno = 9007199254740992n, newIno = 9007199254740993n;
      expect(Number(oldIno)).toBe(Number(newIno));
      const { captureAnchor, assertAnchor } = require('../../dist/directory-identity');
      const dir = path.join(target, 'sub'); fs.mkdirSync(dir);
      let current = oldIno;
      fakeStat(p => (p === dir ? { ino: current } : undefined));
      const anchor = captureAnchor(dir);
      expect(anchor).toMatchObject({ ino: Number(oldIno), inoId: oldIno.toString(10) });
      expect(codeOf(() => assertAnchor(anchor))).toBeUndefined();
      const request = input(); request.target.relativePath = 'sub/交接.bin';
      const p = service.plan(request, who), approval = approve(p);
      fs.renameSync(dir, dir + '-old'); fs.mkdirSync(dir); current = newIno;
      expect(codeOf(() => assertAnchor(anchor))).toBe('DIRECTORY_IDENTITY_CHANGED');
      // A numeric-only (pre-ADR-0383) anchor cannot see this collision.
      const numericOnly = { ...anchor }; delete numericOnly.devId; delete numericOnly.inoId;
      expect(codeOf(() => assertAnchor(numericOnly))).toBeUndefined();
      await expect(service.execute(p.planId, who, approval)).rejects.toHaveProperty('code', 'DIRECTORY_IDENTITY_CHANGED');
      expect(fs.readdirSync(dir)).toEqual([]);
      expect(fs.readFileSync(path.join(source, request.source.relativePath))).toEqual(bytes);
    });

    it('move and undo succeed when the leaf resolves to the temp hard link only while nlink is 2', async () => {
      const dest = path.join(target, input().target.relativePath), src = path.join(source, input().source.relativePath);
      redirectLeaf(dest, false);
      const result = await move();
      expect(result).toMatchObject({ code: 'A9_TRANSFER_MOVED', phase: 'moved', targetPublished: true, sourceDeleted: true });
      expect(fs.readFileSync(dest)).toEqual(bytes); expect(fs.lstatSync(dest).nlink).toBe(1); expect(tempNames(target)).toEqual([]);
      jest.restoreAllMocks(); redirectLeaf(src, false);
      const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
      expect(await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho))).toMatchObject({ code: 'A9_TRANSFER_UNDONE', phase: 'closed' });
      expect(fs.readFileSync(src)).toEqual(bytes); expect(fs.lstatSync(src).nlink).toBe(1);
      expect(fs.existsSync(dest)).toBe(false); expect(tempNames(source)).toEqual([]);
    });

    it.each(['move', 'undo'])('%s rejects a leaf that still resolves elsewhere after the temp link is removed', async purpose => {
      const dest = path.join(target, input().target.relativePath), src = path.join(source, input().source.relativePath);
      if (purpose === 'move') {
        redirectLeaf(dest, true);
        const result = await move();
        expect(result).toMatchObject({ code: 'A9_TRANSFER_REPARSE', targetPublished: true, sourceDeleted: false });
        expect(fs.readFileSync(src)).toEqual(bytes); expect(tempNames(target)).toEqual([]);
        return;
      }
      const moved = await move(); expect(moved.code).toBe('A9_TRANSFER_MOVED');
      redirectLeaf(src, true);
      const undo = service.planUndo(moved.transferId, 'a', 'b', undoWho);
      const result = await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho));
      expect(result).toMatchObject({ code: 'A9_TRANSFER_REPARSE', sourceDeleted: false });
      expect(fs.readFileSync(dest)).toEqual(bytes); expect(tempNames(source)).toEqual([]);
    });

    it('assertAnchor fails closed on partial, empty, or malformed exact IDs while keeping paired numeric fallback', () => {
      const { captureAnchor, assertAnchor } = require('../../dist/directory-identity');
      const anchor = captureAnchor(target);
      expect(codeOf(() => assertAnchor(anchor))).toBeUndefined();

      for (const bad of [
        { ...anchor, inoId: undefined },
        { ...anchor, devId: undefined },
        { ...anchor, devId: '' },
        { ...anchor, inoId: '' },
        { ...anchor, inoId: '0' + anchor.inoId },
        { ...anchor, inoId: `${anchor.inoId} ` },
        { ...anchor, inoId: 'invalid' },
        { ...anchor, devId: 'invalid' },
        { ...anchor, inoId: 123 as any },
      ]) {
        expect(codeOf(() => assertAnchor(bad))).toBe('DIRECTORY_IDENTITY_CHANGED');
      }

      const numericOnly = { ...anchor };
      delete numericOnly.devId;
      delete numericOnly.inoId;
      expect(codeOf(() => assertAnchor(numericOnly))).toBeUndefined();
      // Host File IDs on NTFS/ReFS can exceed Number.MAX_SAFE_INTEGER, where `ino + 1 === ino`.
      const differentIno = anchor.ino === 1 ? 2 : 1;
      const differentDev = anchor.dev === 1 ? 2 : 1;
      expect(codeOf(() => assertAnchor({ ...numericOnly, ino: differentIno }))).toBe('DIRECTORY_IDENTITY_CHANGED');
      expect(codeOf(() => assertAnchor({ ...numericOnly, dev: differentDev }))).toBe('DIRECTORY_IDENTITY_CHANGED');
    });

    it.each([
      [4242n, 'A9_TRANSFER_RECONCILED'],
      [9007199254740993n, 'A9_TRANSFER_RECEIPT_BINDING_INVALID'],
    ])('reconcile of a legacy root digest with target ino %s gives %s', async (ino, expected) => {
      const result = await move(); expect(result.code).toBe('A9_TRANSFER_MOVED');
      fakeStat(p => (p === source ? { dev: 1n, ino: 4241n } : p === target ? { dev: 1n, ino } : undefined));
      // Pre-ADR-0383 writers hashed { path, real, dev, ino } with Number identity.
      const legacyDigest = (dir: string) => {
        const st = fs.statSync(dir, { bigint: true });
        const legacy = { path: dir, real: fs.realpathSync.native(dir), dev: Number(st.dev), ino: Number(st.ino) };
        return crypto.createHash('sha256').update(JSON.stringify(legacy)).digest('hex');
      };
      for (const dir of [source, target]) {
        const file = path.join(dir, '.agent_recovery/transfers', result.transferId + '.json');
        const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
        receipt.sourceRootDigest = legacyDigest(source); receipt.targetRootDigest = legacyDigest(target);
        fs.writeFileSync(file, JSON.stringify(receipt));
      }
      restart();
      if (expected !== 'A9_TRANSFER_RECONCILED') {
        expect(() => service.reconcile(result.transferId, 'a', 'b')).toThrow(expected);
        expect(fs.readFileSync(path.join(target, input().target.relativePath))).toEqual(bytes);
        return;
      }
      expect(service.reconcile(result.transferId, 'a', 'b')).toMatchObject({ code: expected, phase: 'moved', conflict: false });
      const undo = service.planUndo(result.transferId, 'a', 'b', undoWho);
      expect((await service.executeUndo(undo.planId, undoWho, approve(undo, undoWho))).code).toBe('A9_TRANSFER_UNDONE');
      expect(fs.readFileSync(path.join(source, input().source.relativePath))).toEqual(bytes);
    });
  });
});
