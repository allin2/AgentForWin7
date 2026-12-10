/**
 * Zero-dependency property-based & bounded fault-injection model tests for
 * directory-identity (captureAnchor, assertAnchor, IoGuard) and OfficeTransferService.
 * Consumes freshly compiled `../../dist`.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { forAll } from './pbt-harness';
import type { RegisteredTransferWorkspace, TransferApprovalBinding } from '../../src/a9-office-transfer';

const {
  OfficeTransferService,
  CheckpointManager,
} = require('../../dist');
const {
  captureAnchor,
  assertAnchor,
  IoGuard,
} = require('../../dist/directory-identity');

function shortTempBase(): string {
  const realTmp = fs.realpathSync.native(os.tmpdir());
  if (realTmp.length <= 40) return realTmp;
  if (process.platform !== 'win32') return fs.realpathSync.native('/tmp');
  const runnerTemp = process.env.RUNNER_TEMP ? fs.realpathSync.native(process.env.RUNNER_TEMP) : '';
  return runnerTemp && runnerTemp.length < realTmp.length ? runnerTemp : realTmp;
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('directory-identity & OfficeTransferService property and fault-injection invariants (dist)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('DI-I1: assertAnchor preserves exact 64-bit BigInt identity across Number-colliding pairs', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a9-pbt-di1-')));
    try {
      const rawFs: any = require('fs');
      const realStat = rawFs.statSync;
      const sampleBig = realStat(root, { bigint: true });
      let currentDev = 1n;
      let currentIno = 1n;

      jest.spyOn(rawFs, 'statSync').mockImplementation((p: any, o?: any) => {
        const st = realStat(p, o);
        if (!o?.bigint || String(p) !== root) return st;
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
          dev: currentDev,
          ino: currentIno,
        });
      });

      const boundaryInos = [
        0n, 1n,
        9007199254740991n, // 2^53 - 1
        9007199254740992n, // 2^53
        9007199254740993n, // 2^53 + 1 (collides with 2^53 in float64)
        (1n << 63n) - 1n,
        (1n << 64n) - 2n,
      ];

      forAll<{ dev: bigint; ino: bigint; mutateDev: boolean; delta: bigint }>({
        name: 'DI-I1 64-bit BigInt identity',
        seed: 0xd1010001,
        iterations: 150,
        generate: (rng, trial) => {
          const ino = trial < boundaryInos.length ? boundaryInos[trial] : rng.uint64() & ((1n << 64n) - 2n);
          const dev = rng.bool(0.3) ? (1n << 53n) + BigInt(rng.int(0, 8)) : rng.uint64() & ((1n << 64n) - 2n);
          return { dev, ino, mutateDev: rng.bool(), delta: 1n };
        },
        predicate: ({ dev, ino, mutateDev, delta }) => {
          currentDev = dev;
          currentIno = ino;
          const anchor = captureAnchor(root);
          expect(anchor.devId).toBe(dev.toString(10));
          expect(anchor.inoId).toBe(ino.toString(10));
          expect(() => assertAnchor(anchor)).not.toThrow();

          // Mutating either dev or ino by 1n must fail closed even when Number() collides
          if (mutateDev) currentDev = dev + delta;
          else currentIno = ino + delta;
          expect(() => assertAnchor(anchor)).toThrow(/目录身份已变化/);
        },
      });
    } finally {
      jest.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('DI-I2: IoGuard.check selects the semantically deepest anchor regardless of lexical padding', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a9-pbt-di2-')));
    try {
      const subReal = path.join(root, 'sub-real');
      const subMount = path.join(root, 'sub');
      fs.mkdirSync(subReal);
      fs.symlinkSync(subReal, subMount, process.platform === 'win32' ? 'junction' : 'dir');

      // Pad the shallower root anchor path so its raw string length exceeds subMount's path length
      const paddedRootPath = path.join(root, '.', '.', '.', '.', '.', '.', '.', '.');
      // On POSIX path.join normalizes '.', so construct raw padded string explicitly
      const rawPaddedRoot = `${root}${path.sep}.${path.sep}.${path.sep}.${path.sep}.${path.sep}.`;
      expect(rawPaddedRoot.length).toBeGreaterThan(subMount.length);
      void paddedRootPath;

      const rootAnchor = captureAnchor(rawPaddedRoot);
      const subAnchor = captureAnchor(subMount);
      const guard = new IoGuard([rootAnchor, subAnchor]);

      // Target lives inside subMount (which is legitimately anchored via subAnchor).
      // Deepest-anchor selection must choose subAnchor, not rawPaddedRoot.
      expect(() => guard.check(path.join(subMount, 'file.txt'))).not.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('DI-I3: IoGuard.ensureDirectory fails closed if EEXIST race yields a regular file instead of a directory', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a9-pbt-di3-')));
    try {
      const anchor = captureAnchor(root);
      const guard = new IoGuard([anchor]);
      const targetDir = path.join(root, 'raced-dir');
      const rawFs: any = require('fs');
      const realMkdir = rawFs.mkdirSync;
      jest.spyOn(rawFs, 'mkdirSync').mockImplementation((p: any, opts?: any) => {
        if (String(p) === targetDir) {
          // Concurrent actor creates a regular file before mkdir completes
          fs.writeFileSync(targetDir, 'not-a-directory', 'utf8');
          const err: NodeJS.ErrnoException = new Error('EEXIST');
          err.code = 'EEXIST';
          throw err;
        }
        return realMkdir(p, opts);
      });

      expect(() => guard.ensureDirectory(targetDir)).toThrow(/NOT_DIRECTORY|目录身份已变化/);
    } finally {
      jest.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('OT-I1: OfficeTransferService rejects every generated invalid relative path with zero side effects', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a9-pbt-ot1-')));
    try {
      const src = path.join(root, 'a');
      const dst = path.join(root, 'b');
      fs.mkdirSync(src);
      fs.mkdirSync(dst);
      fs.writeFileSync(path.join(src, 'ok.bin'), Buffer.from('payload'));

      const registered = new Map<string, RegisteredTransferWorkspace>([
        ['a', { workspaceId: 'a', workspaceRoot: src, checkpoint: new CheckpointManager(src) }],
        ['b', { workspaceId: 'b', workspaceRoot: dst, checkpoint: new CheckpointManager(dst) }],
      ]);
      const service = new OfficeTransferService(
        { resolve: (id: string) => registered.get(id), revalidate: () => {} },
        { consume: () => false },
      );

      const reserved = ['CON', 'prn', 'AUX', 'nul', 'COM1', 'com9', 'COM¹', 'LPT1', 'lpt³'];
      const badChars = ['<', '>', ':', '"', '|', '?', '*', '\0', '\x01', '\x1f', '\\'];
      const protectedDirs = ['.git', '.GIT', '.agent_recovery', '.Agent_Recovery'];

      forAll<string>({
        name: 'OT-I1 invalid relative path rejection',
        seed: 0x07010001,
        iterations: 150,
        generate: (rng) => {
          const mode = rng.int(0, 7);
          if (mode === 0) return rng.pick(reserved) + rng.pick(['', '.txt', ' .bin']);
          if (mode === 1) return `sub/${rng.pick(reserved)}${rng.pick(['', '.doc'])}`;
          if (mode === 2) return `a${rng.pick(badChars)}b.bin`;
          if (mode === 3) return `${rng.pick(protectedDirs)}/file.bin`;
          if (mode === 4) return rng.pick(['.', '..', '../x', 'a/../b', 'a/./b', '/abs/x', 'C:/abs', '', 'a//b']);
          if (mode === 5) return `name${rng.pick(['.', ' '])}`;
          if (mode === 6) return 'x'.repeat(rng.int(241, 260));
          return `nested/${rng.pick(['.', '..', 'end ', 'end.'])}/x.bin`;
        },
        predicate: (badRel) => {
          expect(() => service.plan(
            {
              source: { workspaceId: 'a', relativePath: 'ok.bin', turnId: 't-src' },
              target: { workspaceId: 'b', relativePath: badRel, turnId: 't-dst' },
            },
            { conversationId: 'conv', turnId: 'turn' },
          )).toThrow(/A9_TRANSFER_/);
          expect(fs.readdirSync(dst)).toEqual([]);
        },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('OT-I2: exhaustive single-point fault injection across move & undo preserves bytes, zero temp residue, and clean convergence', async () => {
    const payload = Buffer.from([0, 1, 2, 0xfe, 0xff, ...Buffer.from('A9配对传输守恒验证-128KB-'), ...Buffer.alloc(70 * 1024, 0x42)]);
    const expectedSha = sha256(payload);

    type FaultPoint =
      | { stage: 'move'; hook: 'write_cancel' | 'link_fail' | 'target_post_fail' | 'receipt_target_published_src' | 'receipt_target_published_dst' | 'unlink_src_fail' | 'src_post_fail' | 'receipt_moved_src' | 'receipt_moved_dst' }
      | { stage: 'undo'; hook: 'source_publish_fail' | 'receipt_source_restored_src' | 'receipt_source_restored_dst' | 'unlink_dst_fail' | 'receipt_closed_src' | 'receipt_closed_dst' | 'close_marker_src' | 'close_marker_dst' };

    const faultPoints: FaultPoint[] = [
      { stage: 'move', hook: 'write_cancel' },
      { stage: 'move', hook: 'link_fail' },
      { stage: 'move', hook: 'target_post_fail' },
      { stage: 'move', hook: 'receipt_target_published_src' },
      { stage: 'move', hook: 'receipt_target_published_dst' },
      { stage: 'move', hook: 'unlink_src_fail' },
      { stage: 'move', hook: 'src_post_fail' },
      { stage: 'move', hook: 'receipt_moved_src' },
      { stage: 'move', hook: 'receipt_moved_dst' },
      { stage: 'undo', hook: 'source_publish_fail' },
      { stage: 'undo', hook: 'receipt_source_restored_src' },
      { stage: 'undo', hook: 'receipt_source_restored_dst' },
      { stage: 'undo', hook: 'unlink_dst_fail' },
      { stage: 'undo', hook: 'receipt_closed_src' },
      { stage: 'undo', hook: 'receipt_closed_dst' },
      { stage: 'undo', hook: 'close_marker_src' },
      { stage: 'undo', hook: 'close_marker_dst' },
    ];

    for (const fault of faultPoints) {
      const root = fs.realpathSync.native(fs.mkdtempSync(path.join(shortTempBase(), 'a9-pbt-ot2-')));
      const srcDir = path.join(root, 's');
      const dstDir = path.join(root, 't');
      const srcRel = 'doc.bin';
      const dstRel = 'out.bin';
      const srcFile = path.join(srcDir, srcRel);
      const dstFile = path.join(dstDir, dstRel);
      const who = { conversationId: 'conv-fi', turnId: 'turn-move' };
      const undoWho = { conversationId: 'conv-fi', turnId: 'turn-undo' };
      const req = {
        source: { workspaceId: 'a', relativePath: srcRel, turnId: 'src-turn' },
        target: { workspaceId: 'b', relativePath: dstRel, turnId: 'dst-turn' },
      };

      try {
        fs.mkdirSync(srcDir);
        fs.mkdirSync(dstDir);
        fs.writeFileSync(srcFile, payload);

        let registered = new Map<string, RegisteredTransferWorkspace>();
        const approvals = new Map<string, string>();
        let serial = 0;
        let service: InstanceType<typeof OfficeTransferService>;

        const restart = () => {
          registered = new Map([
            ['a', { workspaceId: 'a', workspaceRoot: srcDir, checkpoint: new CheckpointManager(srcDir) }],
            ['b', { workspaceId: 'b', workspaceRoot: dstDir, checkpoint: new CheckpointManager(dstDir) }],
          ]);
          service = new OfficeTransferService(
            {
              resolve: (id: string) => registered.get(id),
              revalidate: (w: RegisteredTransferWorkspace) => {
                if (registered.get(w.workspaceId) !== w) throw new Error('revoked');
              },
            },
            {
              consume: (id: string, binding: TransferApprovalBinding) => {
                const saved = approvals.get(id);
                approvals.delete(id);
                return saved === JSON.stringify(binding);
              },
            },
          );
        };
        const approve = (plan: { planId: string }, idWho = who) => {
          const id = `app-${++serial}`;
          approvals.set(id, JSON.stringify(service.getApprovalBinding(plan.planId, idWho)));
          return id;
        };

        restart();
        const cpA = () => registered.get('a')!.checkpoint;
        const cpB = () => registered.get('b')!.checkpoint;

        let transferId: string;
        let faultFired = 0;
        if (fault.stage === 'move') {
          const plan = service.plan(req, who);
          const approvalId = approve(plan, who);
          const controller = new AbortController();
          const rawFs: any = require('fs');

          if (fault.hook === 'write_cancel') {
            setImmediate(() => {
              faultFired += 1;
              controller.abort();
            });
          } else if (fault.hook === 'link_fail') {
            jest.spyOn(rawFs, 'linkSync').mockImplementationOnce(() => {
              faultFired += 1;
              throw new Error('injected-link');
            });
          } else if (fault.hook === 'target_post_fail') {
            jest.spyOn(cpB(), 'recordPostMutation').mockImplementationOnce(() => {
              faultFired += 1;
              throw new Error('injected-b-post');
            });
          } else if (fault.hook === 'receipt_target_published_src' || fault.hook === 'receipt_target_published_dst') {
            const targetCp = fault.hook.endsWith('_src') ? cpA() : cpB();
            const orig = targetCp.writeTransferReceipt.bind(targetCp);
            jest.spyOn(targetCp, 'writeTransferReceipt').mockImplementation((id: string, raw: string) => {
              if (JSON.parse(raw).phase === 'target_published') {
                faultFired += 1;
                throw new Error('injected-receipt');
              }
              orig(id, raw);
            });
          } else if (fault.hook === 'unlink_src_fail') {
            const origUnlink = rawFs.unlinkSync;
            jest.spyOn(rawFs, 'unlinkSync').mockImplementation((p: any) => {
              if (String(p) === srcFile) {
                faultFired += 1;
                throw new Error('injected-unlink-src');
              }
              return origUnlink(p);
            });
          } else if (fault.hook === 'src_post_fail') {
            jest.spyOn(cpA(), 'recordPostMutation').mockImplementationOnce(() => {
              faultFired += 1;
              throw new Error('injected-a-post');
            });
          } else if (fault.hook === 'receipt_moved_src' || fault.hook === 'receipt_moved_dst') {
            const targetCp = fault.hook.endsWith('_src') ? cpA() : cpB();
            const orig = targetCp.writeTransferReceipt.bind(targetCp);
            jest.spyOn(targetCp, 'writeTransferReceipt').mockImplementation((id: string, raw: string) => {
              if (JSON.parse(raw).phase === 'moved') {
                faultFired += 1;
                throw new Error('injected-receipt-moved');
              }
              orig(id, raw);
            });
          }

          const res = await service.execute(plan.planId, who, approvalId, controller.signal);
          transferId = res.transferId;
          expect(faultFired).toBeGreaterThanOrEqual(1);
          expect(res.code).not.toBe('A9_TRANSFER_MOVED');
          if (!res.targetPublished) {
            expect(res.sourceDeleted).toBe(false);
            expect(fs.existsSync(dstFile)).toBe(false);
            expect(sha256(fs.readFileSync(srcFile))).toBe(expectedSha);
          }
        } else {
          // Complete move cleanly first, then inject fault during undo
          const movePlan = service.plan(req, who);
          const moved = await service.execute(movePlan.planId, who, approve(movePlan, who));
          expect(moved.code).toBe('A9_TRANSFER_MOVED');
          transferId = moved.transferId;

          const undoPlan = service.planUndo(transferId, 'a', 'b', undoWho);
          const approvalId = approve(undoPlan, undoWho);
          const rawFs: any = require('fs');

          if (fault.hook === 'source_publish_fail') {
            jest.spyOn(rawFs, 'linkSync').mockImplementationOnce(() => {
              faultFired += 1;
              throw new Error('injected-undo-link');
            });
          } else if (fault.hook === 'receipt_source_restored_src' || fault.hook === 'receipt_source_restored_dst') {
            const targetCp = fault.hook.endsWith('_src') ? cpA() : cpB();
            const orig = targetCp.writeTransferReceipt.bind(targetCp);
            jest.spyOn(targetCp, 'writeTransferReceipt').mockImplementation((id: string, raw: string) => {
              if (JSON.parse(raw).phase === 'source_restored') {
                faultFired += 1;
                throw new Error('injected-undo-receipt');
              }
              orig(id, raw);
            });
          } else if (fault.hook === 'unlink_dst_fail') {
            const origUnlink = rawFs.unlinkSync;
            jest.spyOn(rawFs, 'unlinkSync').mockImplementation((p: any) => {
              if (String(p) === dstFile) {
                faultFired += 1;
                throw new Error('injected-unlink-dst');
              }
              return origUnlink(p);
            });
          } else if (fault.hook === 'receipt_closed_src' || fault.hook === 'receipt_closed_dst') {
            const targetCp = fault.hook.endsWith('_src') ? cpA() : cpB();
            const orig = targetCp.writeTransferReceipt.bind(targetCp);
            jest.spyOn(targetCp, 'writeTransferReceipt').mockImplementation((id: string, raw: string) => {
              if (JSON.parse(raw).phase === 'closed') {
                faultFired += 1;
                throw new Error('injected-closed-receipt');
              }
              orig(id, raw);
            });
          } else if (fault.hook === 'close_marker_src' || fault.hook === 'close_marker_dst') {
            const targetCp = fault.hook.endsWith('_src') ? cpA() : cpB();
            const orig = targetCp.setPairedTransfer.bind(targetCp);
            jest.spyOn(targetCp, 'setPairedTransfer').mockImplementation((t: string, id: string, f: string, closed: boolean) => {
              if (closed) {
                faultFired += 1;
                throw new Error('injected-close-marker');
              }
              orig(t, id, f, closed);
            });
          }

          const undoRes = await service.executeUndo(undoPlan.planId, undoWho, approvalId);
          expect(faultFired).toBeGreaterThanOrEqual(1);
          expect(undoRes.code).not.toBe('A9_TRANSFER_UNDONE');
        }

        jest.restoreAllMocks();
        restart();

        // Invariant A: Zero leftover publication temp files in either workspace
        expect(fs.readdirSync(srcDir).filter((n) => n.startsWith('.a9-transfer-'))).toEqual([]);
        expect(fs.readdirSync(dstDir).filter((n) => n.startsWith('.a9-transfer-'))).toEqual([]);

        // Invariant B: Byte conservation — exact original bytes MUST survive in source, target, or source checkpoint
        const srcAlive = fs.existsSync(srcFile) && sha256(fs.readFileSync(srcFile)) === expectedSha;
        const dstAlive = fs.existsSync(dstFile) && sha256(fs.readFileSync(dstFile)) === expectedSha;
        let cpAlive = false;
        try {
          cpAlive = sha256(cpA().readPairedOriginal('src-turn', transferId, srcRel, expectedSha)) === expectedSha;
        } catch {
          cpAlive = false;
        }
        expect(srcAlive || dstAlive || cpAlive).toBe(true);

        // Invariant C: reconcile() is strictly read-only
        const srcReceiptFile = path.join(srcDir, '.agent_recovery', 'transfers', `${transferId}.json`);
        const dstReceiptFile = path.join(dstDir, '.agent_recovery', 'transfers', `${transferId}.json`);
        const beforeSrcReceipt = fs.existsSync(srcReceiptFile) ? fs.readFileSync(srcReceiptFile) : null;
        const beforeDstReceipt = fs.existsSync(dstReceiptFile) ? fs.readFileSync(dstReceiptFile) : null;
        const reconciled = service.reconcile(transferId, 'a', 'b');
        expect(fs.existsSync(srcReceiptFile) ? fs.readFileSync(srcReceiptFile) : null).toEqual(beforeSrcReceipt);
        expect(fs.existsSync(dstReceiptFile) ? fs.readFileSync(dstReceiptFile) : null).toEqual(beforeDstReceipt);
        expect(reconciled.conflict).toBe(false);

        // Invariant D: Whenever receipts agree, paired undo converges cleanly to closed state with exact source bytes
        if (reconciled.code === 'A9_TRANSFER_RECONCILED') {
          const retryWho = { conversationId: 'conv-fi', turnId: `retry-${fault.hook}` };
          const retryPlan = service.planUndo(transferId, 'a', 'b', retryWho);
          const done = await service.executeUndo(retryPlan.planId, retryWho, approve(retryPlan, retryWho));
          expect(done).toMatchObject({ code: 'A9_TRANSFER_UNDONE', phase: 'closed', targetPublished: false, sourceDeleted: false });
          expect(sha256(fs.readFileSync(srcFile))).toBe(expectedSha);
          expect(fs.existsSync(dstFile)).toBe(false);
          restart();
          expect(service.reconcile(transferId, 'a', 'b').phase).toBe('closed');
          expect(cpA().undoTurn('src-turn').errors).toEqual([]);
          expect(cpB().undoTurn('dst-turn').errors).toEqual([]);
        } else {
          // Receipt disagreement must fail closed on planUndo
          expect(reconciled.code).toBe('A9_TRANSFER_RECEIPTS_DISAGREE');
          expect(() => service.planUndo(transferId, 'a', 'b', undoWho)).toThrow('A9_TRANSFER_RECEIPTS_DISAGREE');
        }
      } finally {
        jest.restoreAllMocks();
        fs.rmSync(root, { recursive: true, force: true });
        expect(fs.existsSync(root)).toBe(false);
      }
    }
  }, 30_000);
});
