/**
 * Zero-dependency property-based & bounded state-machine model-checking tests
 * for CheckpointManager and A9WorkspaceService (consumes compiled `../../dist`).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  SeededRng,
  exploreModelAsync,
  forAll,
  forAllAsync,
  shrinkSequence,
} from './pbt-harness';

const { A9WorkspaceService, CheckpointManager } = require('../../dist');

type DiskState =
  | { kind: 'absent' }
  | { kind: 'file'; content: string }
  | { kind: 'dir'; files: Record<string, string> };

function sha256(text: string): string {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function writeDiskState(absPath: string, state: DiskState): void {
  fs.rmSync(absPath, { recursive: true, force: true });
  if (state.kind === 'absent') return;
  if (state.kind === 'file') {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, state.content, 'utf8');
    return;
  }
  fs.mkdirSync(absPath, { recursive: true });
  for (const [name, content] of Object.entries(state.files)) {
    const child = path.join(absPath, name);
    fs.mkdirSync(path.dirname(child), { recursive: true });
    fs.writeFileSync(child, content, 'utf8');
  }
}

function readDiskState(absPath: string): DiskState {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(absPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { kind: 'absent' };
    throw err;
  }
  if (st.isFile()) return { kind: 'file', content: fs.readFileSync(absPath, 'utf8') };
  if (st.isDirectory()) {
    const files: Record<string, string> = {};
    const walk = (dir: string, prefix: string): void => {
      for (const name of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        const entry = fs.lstatSync(full);
        if (entry.isDirectory()) walk(full, rel);
        else if (entry.isFile()) files[rel] = fs.readFileSync(full, 'utf8');
      }
    };
    walk(absPath, '');
    return { kind: 'dir', files };
  }
  throw new Error(`unexpected non-file/non-dir entry at ${absPath}`);
}

async function assertColdReloadParity(root: string, turnId: string): Promise<void> {
  const syncMgr = new CheckpointManager(root);
  const asyncMgr = new CheckpointManager(root);
  const syncLoaded = syncMgr.loadCheckpoint(turnId);
  const asyncLoaded = await asyncMgr.loadCheckpointAsync(turnId);
  expect(syncLoaded).toBeDefined();
  expect(asyncLoaded).toBeDefined();
  expect(asyncLoaded.changes).toEqual(syncLoaded.changes);
  expect(asyncLoaded.unrecoverable).toEqual(syncLoaded.unrecoverable);

  const diffSync = new CheckpointManager(root).getTurnDiff(turnId);
  const reviewSync = new CheckpointManager(root).getTurnReview(turnId);
  const combinedAsync = await new CheckpointManager(root).getTurnDiffAndReviewAsync(turnId);
  expect(combinedAsync.diff).toEqual(diffSync);
  expect(combinedAsync.review).toEqual(reviewSync);
}

function makeTempRoot(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

describe('CheckpointManager & A9WorkspaceService property and bounded model invariants (dist)', () => {
  it('CP-I1: assertSafeTurnId confines every accepted turnId inside recovery namespaces (rejects . and ..)', () => {
    const adversarial = [
      '.', '..', '../escape', 'a/b', 'a\\b', '', ' ', 'turn 1', 't\0id',
      'turn-ok-1', 'T_2.0', 'abc123',
    ];
    forAll<string>({
      name: 'CP-I1 turnId namespace containment',
      seed: 0xc0010001,
      iterations: 60,
      generate: (rng, trial) => (trial < adversarial.length
        ? adversarial[trial]
        : rng.string(['a', 'b', '0', '.', '_', '-', '/', '\\'], 1, 10)),
      predicate: (turnId) => {
        const root = makeTempRoot('a9-pbt-turnid-');
        try {
          fs.writeFileSync(path.join(root, 'note.txt'), 'hello', 'utf8');
          const mgr = new CheckpointManager(root);
          const snapshotsRoot = path.join(mgr.getRecoveryRoot(), 'snapshots');
          const manifestsRoot = path.join(mgr.getRecoveryRoot(), 'checkpoints');
          let accepted = false;
          try {
            const rec = mgr.recordPreMutation(turnId, 'note.txt');
            accepted = true;
            // Any accepted turnId must keep snapshot strictly inside snapshots/<turnId>/...
            const relToSnaps = path.relative(snapshotsRoot, rec.originalBlobPath);
            expect(relToSnaps.startsWith('..')).toBe(false);
            expect(path.isAbsolute(relToSnaps)).toBe(false);
            expect(relToSnaps.split(path.sep).length).toBeGreaterThanOrEqual(3);
            expect(path.basename(path.dirname(path.dirname(rec.originalBlobPath)))).toBe(turnId);

            // Manifest must stay inside manifestsRoot and pass cold reload
            const manifest = path.join(manifestsRoot, `${turnId}.json`);
            expect(fs.existsSync(manifest)).toBe(true);
            expect(new CheckpointManager(root).loadCheckpoint(turnId)).toBeDefined();
          } catch (err: any) {
            if (accepted) throw err;
            expect(err.message).toMatch(/unsafe turn id/i);
            // Rejected turnId must not create any snapshot outside snapshotsRoot
            expect(fs.existsSync(path.join(mgr.getRecoveryRoot(), sha256('note.txt')))).toBe(false);
          }
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
        }
      },
    });
  });

  it('CP-I2 & CP-I3a: bounded BFS model over direct file/dir/delete/pre-crash/absent-post transitions preserves Schema 4 and Turn-entry undo', async () => {
    type DirectAction =
      | 'write_v1'
      | 'write_v2'
      | 'mkdir_d1'
      | 'delete'
      | 'pre_flip_to_dir'
      | 'pre_flip_to_file'
      | 'post_modify_on_absent';

    interface ModelState {
      initial: DiskState;
      history: DirectAction[];
      diskKind: DiskState['kind'];
      completePost: boolean;
    }

    const replay = async (root: string, initial: DiskState, history: DirectAction[]): Promise<{
      turnId: string;
      target: string;
      completePost: boolean;
    }> => {
      const turnId = 'turn-bfs';
      const relPath = 'target';
      const target = path.join(root, relPath);
      writeDiskState(target, initial);
      const mgr = new CheckpointManager(root);
      let completePost = true;

      for (const action of history) {
        if (action === 'write_v1' || action === 'write_v2') {
          const existed = fs.existsSync(target);
          mgr.recordPreMutation(turnId, relPath);
          writeDiskState(target, { kind: 'file', content: action === 'write_v1' ? 'V1' : 'V2' });
          mgr.recordPostMutation(turnId, relPath, existed ? 'modify' : 'create');
          completePost = true;
        } else if (action === 'mkdir_d1') {
          const existed = fs.existsSync(target);
          mgr.recordPreMutation(turnId, relPath);
          writeDiskState(target, { kind: 'dir', files: { 'in.txt': 'D1' } });
          mgr.recordPostMutation(turnId, relPath, existed ? 'modify' : 'create');
          completePost = true;
        } else if (action === 'delete') {
          mgr.recordPreMutation(turnId, relPath);
          writeDiskState(target, { kind: 'absent' });
          mgr.recordPostMutation(turnId, relPath, 'delete');
          completePost = true;
        } else if (action === 'pre_flip_to_dir') {
          // Disk flipped to dir before next direct tool recordPreMutation (crash before post)
          writeDiskState(target, { kind: 'dir', files: { 'flip.txt': 'FD' } });
          mgr.recordPreMutation(turnId, relPath);
          completePost = false;
        } else if (action === 'pre_flip_to_file') {
          writeDiskState(target, { kind: 'file', content: 'FF' });
          mgr.recordPreMutation(turnId, relPath);
          completePost = false;
        } else if (action === 'post_modify_on_absent') {
          // Path vanished on disk before recordPostMutation(..., 'modify') ran
          writeDiskState(target, { kind: 'absent' });
          mgr.recordPostMutation(turnId, relPath, 'modify');
          completePost = true;
        }
      }
      return { turnId, target, completePost };
    };

    const initialStates: ModelState[] = [
      { initial: { kind: 'absent' }, history: [], diskKind: 'absent', completePost: true },
      { initial: { kind: 'file', content: 'INIT_FILE' }, history: [], diskKind: 'file', completePost: true },
      { initial: { kind: 'dir', files: { 'orig.txt': 'INIT_DIR' } }, history: [], diskKind: 'dir', completePost: true },
    ];

    const result = await exploreModelAsync<ModelState, DirectAction>({
      name: 'CP-I2/I3a CheckpointManager direct transitions',
      initialStates,
      stateKey: (s) => `${s.initial.kind}|${s.history.join('>')}`,
      actions: (s) => {
        if (s.history.length === 0) return ['write_v1', 'mkdir_d1', 'delete'];
        return ['write_v2', 'mkdir_d1', 'delete', 'pre_flip_to_dir', 'pre_flip_to_file', 'post_modify_on_absent'];
      },
      step: async (state, action) => {
        const nextHistory = [...state.history, action];
        const nextDiskKind: DiskState['kind'] =
          action === 'write_v1' || action === 'write_v2' || action === 'pre_flip_to_file' ? 'file'
          : action === 'mkdir_d1' || action === 'pre_flip_to_dir' ? 'dir'
          : 'absent';
        return {
          initial: state.initial,
          history: nextHistory,
          diskKind: nextDiskKind,
          completePost: action !== 'pre_flip_to_dir' && action !== 'pre_flip_to_file',
        };
      },
      checkInvariant: async (state, trace) => {
        if (trace.length === 0) return;
        const root = makeTempRoot('a9-pbt-bfs-');
        try {
          const { turnId, target, completePost } = await replay(root, state.initial, trace);
          // Invariant 1: Every persisted manifest must pass cold sync + async load & diff/review parity
          await assertColdReloadParity(root, turnId);

          // Invariant 2: When post-state was recorded completely, cold undo restores exact Turn-entry state
          if (completePost) {
            const cold = new CheckpointManager(root);
            const firstUndo = cold.undoTurn(turnId);
            expect(firstUndo.errors).toEqual([]);
            expect(firstUndo.drifted).toEqual([]);
            expect(readDiskState(target)).toEqual(state.initial);

            // Invariant 3: Undo is idempotent after cold reload
            const secondUndo = new CheckpointManager(root).undoTurn(turnId);
            expect(secondUndo.errors).toEqual([]);
            expect(secondUndo.drifted).toEqual([]);
            expect(readDiskState(target)).toEqual(state.initial);
          }
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
          expect(fs.existsSync(root)).toBe(false);
        }
      },
      maxDepth: 2,
      maxStates: 80,
    });

    expect(result.truncated).toBe(false);
    expect(result.exploredTransitions).toBe(63);
    expect(result.maxDepthReached).toBe(2);
  }, 30_000);

  it('CP-I3b: exhaustive matrix of direct-tool + Shell (start-turn or mid-turn baseline) preserves Turn-entry ground truth', async () => {
    const initialVariants: Array<[string, DiskState]> = [
      ['absent', { kind: 'absent' }],
      ['file', { kind: 'file', content: 'ORIG_FILE_BYTES' }],
      ['dir', { kind: 'dir', files: { 'keep.txt': 'ORIG_DIR_BYTES' } }],
    ];
    type DirectOp = 'none' | 'delete' | 'write_file' | 'replace_with_dir';
    type BaselineTiming = 'before_direct' | 'after_direct';
    type ShellOp = 'noop' | 'write_file' | 'delete' | 'create_dir';

    const directOps: DirectOp[] = ['none', 'delete', 'write_file', 'replace_with_dir'];
    const timings: BaselineTiming[] = ['before_direct', 'after_direct'];
    const shellOps: ShellOp[] = ['noop', 'write_file', 'delete', 'create_dir'];

    let executedCases = 0;
    for (const [initLabel, initState] of initialVariants) {
      for (const directOp of directOps) {
        if (directOp === 'none' && timings[1] === 'after_direct') {
          // 'before_direct' covers no-op direct phase; avoid duplicate
        }
        for (const timing of timings) {
          if (directOp === 'none' && timing === 'after_direct') continue;
          for (const shellOp of shellOps) {
            const caseLabel = `${initLabel}|direct=${directOp}|freeze=${timing}|shell=${shellOp}`;
            const root = makeTempRoot('a9-pbt-mixed-');
            const relPath = 'item';
            const absPath = path.join(root, relPath);
            const turnId = 'turn-mixed';
            try {
              writeDiskState(absPath, initState);
              const service = new A9WorkspaceService(root);
              const cp = service.getCheckpointManager();
              let baseline: any;

              if (timing === 'before_direct') {
                baseline = await service.freezeTurnBaseline(turnId);
              }

              // Phase 1: direct tool mutation via CheckpointManager / A9WorkspaceService
              if (directOp === 'delete' && initState.kind !== 'absent') {
                await service.delete(relPath, { turnId, recursive: true });
              } else if (directOp === 'write_file') {
                if (initState.kind === 'dir') {
                  await service.delete(relPath, { turnId, recursive: true });
                } else if (initState.kind === 'file') {
                  await service.read(relPath, { encoding: 'utf-8' });
                }
                await service.write(relPath, 'DIRECT_V1', { turnId, encoding: 'utf-8' });
              } else if (directOp === 'replace_with_dir') {
                if (initState.kind !== 'absent') {
                  await service.delete(relPath, { turnId, recursive: true });
                }
                cp.recordPreMutation(turnId, relPath);
                writeDiskState(absPath, { kind: 'dir', files: { 'direct.txt': 'DIRECT_D1' } });
                cp.recordPostMutation(turnId, relPath, 'create');
              }

              if (timing === 'after_direct') {
                baseline = await service.freezeTurnBaseline(turnId);
              }

              // Phase 2: Shell mutation on disk
              if (shellOp === 'write_file') {
                writeDiskState(absPath, { kind: 'file', content: 'SHELL_V2' });
              } else if (shellOp === 'delete') {
                writeDiskState(absPath, { kind: 'absent' });
              } else if (shellOp === 'create_dir') {
                writeDiskState(absPath, { kind: 'dir', files: { 'shell.txt': 'SHELL_D2' } });
              }

              await service.collectExternalChanges(turnId, baseline);

              // Invariant 1: Cold sync + async manifest load & diff/review parity
              try {
                await assertColdReloadParity(root, turnId);
              } catch (err: any) {
                throw new Error(`[${caseLabel}] cold reload failed: ${err.message}`);
              }

              // Invariant 2: Cold undo restores exact Turn-entry state initState
              const outcome = new CheckpointManager(root).undoTurn(turnId);
              if (outcome.errors.length > 0 || outcome.drifted.length > 0) {
                throw new Error(`[${caseLabel}] undo failed: errors=${JSON.stringify(outcome.errors)}, drifted=${JSON.stringify(outcome.drifted)}`);
              }
              const restored = readDiskState(absPath);
              if (JSON.stringify(restored) !== JSON.stringify(initState)) {
                throw new Error(`[${caseLabel}] Turn-entry state not restored: expected ${JSON.stringify(initState)}, got ${JSON.stringify(restored)}`);
              }

              // Invariant 3: Second undo is idempotent
              const second = new CheckpointManager(root).undoTurn(turnId);
              expect(second.errors).toEqual([]);
              expect(second.drifted).toEqual([]);
              expect(readDiskState(absPath)).toEqual(initState);

              executedCases += 1;
            } finally {
              fs.rmSync(root, { recursive: true, force: true });
              expect(fs.existsSync(root)).toBe(false);
            }
          }
        }
      }
    }
    expect(executedCases).toBeGreaterThanOrEqual(80);
  }, 30_000);

  it('CP-I4: post-Turn external drift never gets overwritten or deleted by undoTurn', async () => {
    type Step = 'write_a' | 'write_b' | 'mkdir' | 'delete';
    interface DriftCase {
      initial: DiskState;
      steps: Step[];
      external: DiskState;
    }

    const genState = (rng: SeededRng, tag: string): DiskState => {
      const k = rng.pick(['absent', 'file', 'dir'] as const);
      if (k === 'absent') return { kind: 'absent' };
      if (k === 'file') return { kind: 'file', content: `file-${tag}-${rng.int(1, 5)}` };
      return { kind: 'dir', files: { 'f.txt': `dir-${tag}-${rng.int(1, 5)}` } };
    };

    await forAllAsync<DriftCase>({
      name: 'CP-I4 post-Turn drift safety',
      seed: 0xc0010004,
      iterations: 60,
      generate: (rng) => ({
        initial: genState(rng, 'init'),
        steps: Array.from({ length: rng.int(1, 3) }, () => rng.pick(['write_a', 'write_b', 'mkdir', 'delete'] as const)),
        external: genState(rng, 'ext'),
      }),
      shrink: (c) => shrinkSequence(c.steps)
        .filter((s) => s.length > 0)
        .map((steps) => ({ ...c, steps })),
      predicate: async ({ initial, steps, external }) => {
        const root = makeTempRoot('a9-pbt-drift-');
        const relPath = 'item';
        const absPath = path.join(root, relPath);
        const turnId = 'turn-drift';
        try {
          writeDiskState(absPath, initial);
          const mgr = new CheckpointManager(root);
          for (const step of steps) {
            const existed = fs.existsSync(absPath);
            mgr.recordPreMutation(turnId, relPath);
            if (step === 'write_a') {
              writeDiskState(absPath, { kind: 'file', content: 'turn-A' });
              mgr.recordPostMutation(turnId, relPath, existed ? 'modify' : 'create');
            } else if (step === 'write_b') {
              writeDiskState(absPath, { kind: 'file', content: 'turn-B' });
              mgr.recordPostMutation(turnId, relPath, existed ? 'modify' : 'create');
            } else if (step === 'mkdir') {
              writeDiskState(absPath, { kind: 'dir', files: { 't.txt': 'turn-D' } });
              mgr.recordPostMutation(turnId, relPath, existed ? 'modify' : 'create');
            } else {
              writeDiskState(absPath, { kind: 'absent' });
              mgr.recordPostMutation(turnId, relPath, 'delete');
            }
          }
          const postTurn = readDiskState(absPath);
          // Only test genuine drift (external differs from both post-Turn state and Turn-entry state)
          if (JSON.stringify(external) === JSON.stringify(postTurn)
            || JSON.stringify(external) === JSON.stringify(initial)) {
            return;
          }
          writeDiskState(absPath, external);
          const outcome = new CheckpointManager(root).undoTurn(turnId);
          expect(outcome.drifted.length).toBeGreaterThanOrEqual(1);
          expect(readDiskState(absPath)).toEqual(external);
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
          expect(fs.existsSync(root)).toBe(false);
        }
      },
    });
  });

  it('CP-I5: secret material never lands in recovery storage and escaping external fact paths are rejected before corrupting manifests', () => {
    const SECRET = 'sk-secret-token-999999';
    const root = makeTempRoot('a9-pbt-secret-');
    try {
      const mgr = new CheckpointManager(
        root,
        undefined,
        (value: string | Buffer) => (Buffer.isBuffer(value) ? value.toString('utf8') : value).includes(SECRET),
      );
      // 1. Pre-mutation secret content blocked cleanly
      fs.writeFileSync(path.join(root, 'sec.txt'), `key=${SECRET}`, 'utf8');
      expect(() => mgr.recordPreMutation('turn-sec-1', 'sec.txt')).toThrow(/A9_CHECKPOINT_SECRET_BLOCKED/);

      // 2. Post-mutation secret content keeps hash for safe undo, writes ZERO secret bytes into recovery
      fs.writeFileSync(path.join(root, 'clean.txt'), 'before', 'utf8');
      mgr.recordPreMutation('turn-sec-2', 'clean.txt');
      fs.writeFileSync(path.join(root, 'clean.txt'), `leaked=${SECRET}`, 'utf8');
      mgr.recordPostMutation('turn-sec-2', 'clean.txt', 'modify');
      const walkCheck = (dir: string): void => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walkCheck(full);
          else if (entry.isFile()) expect(fs.readFileSync(full, 'utf8')).not.toContain(SECRET);
        }
      };
      walkCheck(mgr.getRecoveryRoot());

      // 3. Adversarial paths passed to recordExternalFact / recordExternalDirectoryFact never poison a manifest
      const badPaths = ['../outside.txt', '/etc/passwd', 'C:\\Windows\\win.ini', '.agent_recovery/x.txt', 'bad\0name'];
      for (const badPath of badPaths) {
        expect(() => mgr.recordExternalFact('turn-ext-unstarted', badPath, 'created', { newHash: sha256('x') })).toThrow();
        expect(() => mgr.recordExternalDirectoryFact('turn-ext-unstarted', badPath, 'created', {})).toThrow();
      }
      // Rejected calls must not create a manifest for an unstarted turn
      expect(new CheckpointManager(root).loadCheckpoint('turn-ext-unstarted')).toBeUndefined();

      // An existing started turn stays clean and loadable after rejected calls
      mgr.startTurn('turn-ext-safe');
      for (const badPath of badPaths) {
        expect(() => mgr.recordExternalFact('turn-ext-safe', badPath, 'created', { newHash: sha256('x') })).toThrow();
        expect(() => mgr.recordExternalDirectoryFact('turn-ext-safe', badPath, 'created', {})).toThrow();
      }
      expect(new CheckpointManager(root).loadCheckpoint('turn-ext-safe')).toBeDefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6a (P1-1): start-turn freeze + direct delete/copy empty dir + Shell keeps full direct originalSnapshotPath (incl. ignored files)', async () => {
    const root = makeTempRoot('a9-pbt-p1-1-');
    try {
      fs.writeFileSync(path.join(root, '.gitignore'), '*.ignored\n', 'utf8');
      fs.mkdirSync(path.join(root, 'pkg'));
      fs.writeFileSync(path.join(root, 'pkg', 'keep.ignored'), 'IGNORED_BYTES', 'utf8');
      fs.writeFileSync(path.join(root, 'pkg', 'tracked.txt'), 'TRACKED_BYTES', 'utf8');
      fs.mkdirSync(path.join(root, 'empty-src'));

      const service = new A9WorkspaceService(root);
      const turnId = 'turn-p1-1';
      const baseline = await service.freezeTurnBaseline(turnId);
      await service.delete('pkg', { recursive: true, turnId });
      await service.copy('empty-src', 'pkg', { overwrite: true, turnId });
      await service.collectExternalChanges(turnId, baseline);

      const cold = new CheckpointManager(root);
      const undo = cold.undoTurn(turnId);
      expect(undo.errors).toEqual([]);
      expect(undo.drifted).toEqual([]);
      expect(fs.readFileSync(path.join(root, 'pkg', 'keep.ignored'), 'utf8')).toBe('IGNORED_BYTES');
      expect(fs.readFileSync(path.join(root, 'pkg', 'tracked.txt'), 'utf8')).toBe('TRACKED_BYTES');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6b (P1-2): mid-batch persist failure when Shell replaces empty dir with file still restores empty dir after cold reconcile', async () => {
    const root = makeTempRoot('a9-pbt-p1-2-');
    try {
      fs.mkdirSync(path.join(root, '000-slot'));
      const service = new A9WorkspaceService(root);
      const turnId = 'turn-p1-2';
      const baseline = await service.freezeTurnBaseline(turnId);

      // Shell replaces empty dir `000-slot` with a file and creates 260 extra files sorted
      // after it so batch 0 persists the file fact for `000-slot` (originalKind=absent) while
      // batch 1 carries the trailing directory `replaced_by_file` fact and fails.
      fs.rmdirSync(path.join(root, '000-slot'));
      fs.writeFileSync(path.join(root, '000-slot'), 'REPLACED_BY_FILE', 'utf8');
      for (let i = 0; i < 260; i += 1) {
        fs.writeFileSync(path.join(root, `z-extra-${String(i).padStart(3, '0')}.txt`), `v-${i}`, 'utf8');
      }

      const cpMgr: any = service.getCheckpointManager();
      const origPersist = cpMgr.persist.bind(cpMgr);
      let persistCalls = 0;
      jest.spyOn(cpMgr, 'persist').mockImplementation((...args: any[]) => {
        persistCalls += 1;
        if (persistCalls === 2) throw new Error('injected-mid-batch-crash');
        return origPersist(...args);
      });
      await expect(service.collectExternalChanges(turnId, baseline)).rejects.toThrow(/injected-mid-batch-crash/);
      jest.restoreAllMocks();

      // Confirm batch 0 really persisted the partial `000-slot` file fact before the crash
      const partial = new CheckpointManager(root).loadCheckpoint(turnId);
      expect(partial?.changes['000-slot']?.originalKind).toBe('absent');

      // Cold restart: reconcile pending baseline, confirm external undo, and undo turn.
      const coldService = new A9WorkspaceService(root);
      const reconciled = await coldService.reconcilePendingExternalBaseline(turnId);
      expect(reconciled).toBeDefined();
      const coldCp = coldService.getCheckpointManager();
      expect(coldCp.confirmExternalUndo(turnId, reconciled!.confirmationId)).toBe(true);
      const undo = coldCp.undoTurn(turnId);
      expect(undo.errors).toEqual([]);
      expect(undo.drifted).toEqual([]);
      expect(fs.existsSync(path.join(root, '000-slot'))).toBe(true);
      expect(fs.lstatSync(path.join(root, '000-slot')).isDirectory()).toBe(true);
      expect(fs.readdirSync(path.join(root, '000-slot'))).toEqual([]);
    } finally {
      jest.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6c (P1-3): direct edit of existing child + direct directory copy + freeze + Shell child edit preserves Schema 4 and original file origin', async () => {
    const root = makeTempRoot('a9-pbt-p1-3-');
    try {
      fs.mkdirSync(path.join(root, 'dir'));
      fs.writeFileSync(path.join(root, 'dir', 'a.txt'), 'ORIG_A', 'utf8');
      fs.mkdirSync(path.join(root, 'template'));
      fs.writeFileSync(path.join(root, 'template', 'a.txt'), 'COPY_A', 'utf8');

      const service = new A9WorkspaceService(root);
      const turnId = 'turn-p1-3';
      await service.read('dir/a.txt');
      await service.write('dir/a.txt', 'DIRECT_A', { turnId });
      await service.copy('template', 'dir', { overwrite: true, turnId });
      const baseline = await service.freezeTurnBaseline(turnId);
      fs.writeFileSync(path.join(root, 'dir', 'a.txt'), 'SHELL_A', 'utf8');
      await service.collectExternalChanges(turnId, baseline);

      const cold = new CheckpointManager(root);
      const loaded = cold.loadCheckpoint(turnId);
      expect(loaded).toBeDefined();
      expect(loaded!.changes['dir/a.txt'].originalKind).toBe('file');
      expect(loaded!.changes['dir/a.txt'].originalBlobPath).toBeDefined();
      expect(loaded!.changes['dir/a.txt'].newHash).toBe(sha256('SHELL_A'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6d (P1-4): direct copy of nested directory + mid-turn freeze + Shell child edit undoes cleanly without leftover subdirs or drift', async () => {
    const root = makeTempRoot('a9-pbt-p1-4-');
    try {
      fs.mkdirSync(path.join(root, 'src-tmpl', 'sub', 'deep'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src-tmpl', 'sub', 'deep', 'f.txt'), 'INIT', 'utf8');

      const service = new A9WorkspaceService(root);
      const turnId = 'turn-p1-4';
      await service.copy('src-tmpl', 'copied', { turnId });
      const baseline = await service.freezeTurnBaseline(turnId);
      fs.writeFileSync(path.join(root, 'copied', 'sub', 'deep', 'f.txt'), 'SHELL_EDIT', 'utf8');
      await service.collectExternalChanges(turnId, baseline);

      const undo = new CheckpointManager(root).undoTurn(turnId);
      expect(undo.errors).toEqual([]);
      expect(undo.drifted).toEqual([]);
      expect(fs.existsSync(path.join(root, 'copied'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6e (P1-5): direct write A->B + freeze + Shell1 B->C + Shell2 C->B updates post-hash so cold undo restores A without false drift', async () => {
    const root = makeTempRoot('a9-pbt-p1-5-');
    try {
      const target = path.join(root, 'file.txt');
      fs.writeFileSync(target, 'A', 'utf8');

      const service = new A9WorkspaceService(root);
      const turnId = 'turn-p1-5';
      await service.read('file.txt');
      await service.write('file.txt', 'B', { turnId });
      const baseline = await service.freezeTurnBaseline(turnId);

      // Shell #1 modifies B -> C
      fs.writeFileSync(target, 'C', 'utf8');
      await service.collectExternalChanges(turnId, baseline);

      // Shell #2 restores C -> B (matches frozen baseline hash, differs from manifest newHash=C)
      fs.writeFileSync(target, 'B', 'utf8');
      await service.collectExternalChanges(turnId, baseline);

      const undo = new CheckpointManager(root).undoTurn(turnId);
      expect(undo.errors).toEqual([]);
      expect(undo.drifted).toEqual([]);
      expect(fs.readFileSync(target, 'utf8')).toBe('A');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6f (P2-2a): assertSafeTurnId rejects Win32 reserved device names and trailing dots', () => {
    const root = makeTempRoot('a9-pbt-p2-2a-');
    try {
      fs.writeFileSync(path.join(root, 'ok.txt'), 'v', 'utf8');
      const mgr = new CheckpointManager(root);
      for (const badTurnId of ['CON', 'con', 'NUL', 'COM1', 'LPT9', 'CON.log', 'turn.']) {
        expect(() => mgr.recordPreMutation(badTurnId, 'ok.txt')).toThrow(/unsafe turn id/i);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });

  it('CP-I6g (P2-3): recordExternalFactsBatched validates all ops before calling startTurn/persisting an empty manifest', async () => {
    const root = makeTempRoot('a9-pbt-p2-3-');
    try {
      const mgr = new CheckpointManager(root);
      await expect(
        mgr.recordExternalFactsBatched('turn-bad-batch', [
          { kind: 'file', path: '../escape.txt', action: 'created', options: { newHash: sha256('x') } },
        ]),
      ).rejects.toThrow();
      expect(new CheckpointManager(root).loadCheckpoint('turn-bad-batch')).toBeUndefined();
      expect(fs.existsSync(path.join(mgr.getRecoveryRoot(), 'checkpoints', 'turn-bad-batch.json'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      expect(fs.existsSync(root)).toBe(false);
    }
  });
});
