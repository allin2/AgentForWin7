import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { A9WorkspaceService } from '../../src';
import { CheckpointManager } from '../../src/checkpoint-manager';

describe('A9-08 checkpoint identity, drift and restart hardening', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-checkpoint-hardening-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('flushes the original snapshot, recovery manifest and target in order', async () => {
    const target = path.join(root, '中文 文件.txt');
    fs.writeFileSync(target, 'before', 'utf8');
    const service = new A9WorkspaceService(root);
    const checkpoints = service.getCheckpointManager();
    const turnId = 'turn-flush';
    checkpoints.startTurn(turnId);
    await service.read('中文 文件.txt', { encoding: 'utf-8' });
    const mutableFs: typeof fs = require('fs');
    const open = fs.openSync;
    const flush = fs.fsyncSync;
    const rename = fs.renameSync;
    const temporaryFiles = new Map<number, string>();
    const operations: string[] = [];
    jest.spyOn(mutableFs, 'openSync').mockImplementation((file, flags, mode) => {
      const fd = open(file, flags, mode);
      if (flags === 'wx') temporaryFiles.set(fd, String(file));
      return fd;
    });
    jest.spyOn(mutableFs, 'fsyncSync').mockImplementation(fd => {
      const container = path.dirname(temporaryFiles.get(fd)!);
      const kind = container === fs.realpathSync(root) ? 'target'
        : path.basename(container) === 'checkpoints' ? 'manifest' : 'snapshot';
      operations.push(`fsync:${kind}`);
      flush(fd);
    });
    jest.spyOn(mutableFs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === path.basename(target)) operations.push('rename:target');
      if (path.basename(String(to)) === turnId + '.json') {
        const record = JSON.parse(fs.readFileSync(from, 'utf8')).changes[path.basename(target)];
        if (record.newHash) operations.push(record.publicationPending ? 'rename:pending' : 'rename:confirmed');
      }
      rename(from, to);
    });

    await service.write('中文 文件.txt', 'after', { turnId });

    expect(operations).toEqual([
      'fsync:snapshot', 'fsync:manifest', 'fsync:target', 'rename:target',
      'fsync:snapshot', 'fsync:manifest', 'rename:pending', 'fsync:manifest', 'rename:confirmed',
    ]);
    expect(fs.readFileSync(target, 'utf8')).toBe('after');
  });

  it('keeps the durable manifest and target when the replacement manifest cannot be flushed', async () => {
    const file = 'note.txt';
    const target = path.join(root, file);
    fs.writeFileSync(target, 'before', 'utf8');
    const service = new A9WorkspaceService(root);
    const checkpoints = service.getCheckpointManager();
    const turnId = 'turn-failed-flush';
    checkpoints.startTurn(turnId);
    const manifests = path.join(checkpoints.getRecoveryRoot(), 'checkpoints');
    const manifest = path.join(manifests, `${turnId}.json`);
    const before = fs.readFileSync(manifest);
    const mutableFs: typeof fs = require('fs');
    const fsyncSync = fs.fsyncSync;
    jest.spyOn(mutableFs, 'fsyncSync').mockImplementationOnce(fsyncSync)
      .mockImplementationOnce(() => { throw new Error('fixture fsync failure'); });
    await service.read(file, { encoding: 'utf-8' });

    await expect(service.write(file, 'after', { turnId }))
      .rejects.toThrow(/Checkpoint 清单写入失败.*fixture fsync failure/);
    expect(fs.readdirSync(manifests)).toEqual([`${turnId}.json`]);
    expect(fs.readFileSync(manifest)).toEqual(before);
    expect(checkpoints.loadCheckpoint(turnId)!.changes).toEqual({});
    expect(fs.readFileSync(target, 'utf8')).toBe('before');
    await service.write(file, 'after', { turnId });
    expect(fs.readFileSync(target, 'utf8')).toBe('after');
  });

  it.each([
    ['first', false],
    ['second', true],
  ])('can write, undo the whole Turn and reload after the %s a.txt write loses its post-mutation manifest', async (_write, repeat) => {
    const names = ['a.txt', 'b.txt', 'c.txt'];
    for (const name of names) fs.writeFileSync(path.join(root, name), `before ${name}`, 'utf8');
    const service = new A9WorkspaceService(root);
    const checkpoints = service.getCheckpointManager();
    const turnId = 'turn-post-rename-failure';
    const manifest = path.join(checkpoints.getRecoveryRoot(), 'checkpoints', `${turnId}.json`);
    const write = async (name: string, content: string) => {
      await service.read(name, { encoding: 'utf-8' });
      return service.write(name, content, { turnId, encoding: 'utf-8' });
    };
    await write('b.txt', 'after b');
    if (repeat) await write('a.txt', 'first a');

    const mutableFs: typeof fs = require('fs');
    const renameSync = fs.renameSync;
    let newBlobPublished = false;
    let failed = false;
    const rename = jest.spyOn(mutableFs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === manifest && newBlobPublished && !failed) {
        failed = true;
        throw Object.assign(new Error('fixture post-mutation manifest EPERM'), { code: 'EPERM' });
      }
      renameSync(from, to);
      if (/^new-[a-f0-9]{32}\.bin$/.test(path.basename(String(to)))) newBlobPublished = true;
    });
    try {
      await expect(write('a.txt', 'after a')).rejects.toThrow(/Checkpoint 清单写入失败.*fixture post-mutation manifest EPERM/);
    } finally {
      rename.mockRestore();
    }
    expect(failed).toBe(true);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('after a');
    await expect(write('c.txt', 'after c')).resolves.toMatchObject({ path: 'c.txt' });
    expect(fs.readFileSync(path.join(root, 'c.txt'), 'utf8')).toBe('after c');

    const outcome = checkpoints.undoTurn(turnId);
    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    expect(outcome.restored.map(result => result.split(' ')[0]).sort()).toEqual(names);
    const reloaded = new CheckpointManager(root).loadCheckpoint(turnId);
    expect(reloaded).toBeDefined();
    for (const name of names) {
      expect(fs.readFileSync(path.join(root, name), 'utf8')).toBe(`before ${name}`);
      expect(reloaded!.changes[name].undoAppliedAt).toEqual(expect.any(String));
    }
  });

  it('checks baseline snapshot bytes before rename without flushing each baseline file', () => {
    const manager = new CheckpointManager(root);
    const mutableFs: typeof fs = require('fs');
    const flush = jest.spyOn(mutableFs, 'fsyncSync');
    const read = fs.readFileSync;
    const readback = jest.spyOn(mutableFs, 'readFileSync').mockImplementation(((
      file: fs.PathOrFileDescriptor, options?: Parameters<typeof fs.readFileSync>[1],
    ) => String(file).includes(`${path.sep}snapshots${path.sep}`) && path.basename(String(file)).startsWith('.tmp-')
      ? Buffer.from('corrupt') : read(file, options)) as typeof fs.readFileSync);

    expect(() => manager.saveToRecovery('baseline-turn', 'note.txt', Buffer.from('baseline')))
      .toThrow('文件快照完整性校验失败');
    readback.mockRestore();
    const saved = manager.saveToRecovery('baseline-turn', 'note.txt', Buffer.from('baseline'));
    expect(flush).not.toHaveBeenCalled();
    expect(fs.readdirSync(path.dirname(saved))).toEqual(['baseline.bin']);
    expect(fs.readFileSync(saved, 'utf8')).toBe('baseline');
  });

  it('uses collision-free snapshot identities for paths that share the old flattened name', () => {
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.mkdirSync(path.join(root, 'a__b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', 'b', 'one.txt'), 'one');
    fs.writeFileSync(path.join(root, 'a__b', 'two.txt'), 'two');
    const manager = new CheckpointManager(root);

    const nested = manager.recordPreMutation('turn-collision', 'a/b');
    const flattened = manager.recordPreMutation('turn-collision', 'a__b');

    expect(nested.originalSnapshotPath).not.toBe(flattened.originalSnapshotPath);
    expect(nested.originalTreeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(flattened.originalTreeHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('refuses to delete a created directory after post-turn user data appears', () => {
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-created-dir', 'generated');
    fs.mkdirSync(path.join(root, 'generated'));
    fs.writeFileSync(path.join(root, 'generated', 'agent.txt'), 'agent');
    manager.recordPostMutation('turn-created-dir', 'generated', 'create');
    fs.writeFileSync(path.join(root, 'generated', 'user.txt'), 'user-after-turn');

    const outcome = manager.undoTurn('turn-created-dir');

    expect(outcome.drifted).toHaveLength(1);
    expect(fs.readFileSync(path.join(root, 'generated', 'user.txt'), 'utf8')).toBe('user-after-turn');
  });

  it('refuses to overwrite a modified directory when an external actor replaces it with a file', () => {
    fs.mkdirSync(path.join(root, 'target'));
    fs.writeFileSync(path.join(root, 'target', 'before.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-type-drift', 'target');
    fs.writeFileSync(path.join(root, 'target', 'after.txt'), 'after');
    manager.recordPostMutation('turn-type-drift', 'target', 'modify');
    fs.rmSync(path.join(root, 'target'), { recursive: true, force: true });
    fs.writeFileSync(path.join(root, 'target'), 'external replacement');

    const outcome = manager.undoTurn('turn-type-drift');

    expect(outcome.drifted).toEqual([expect.stringContaining('路径类型')]);
    expect(fs.readFileSync(path.join(root, 'target'), 'utf8')).toBe('external replacement');
  });

  it('keeps create semantics when a directory is created and deleted in the same turn', () => {
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-create-delete-dir', 'generated');
    fs.mkdirSync(path.join(root, 'generated'));
    fs.writeFileSync(path.join(root, 'generated', 'temporary.txt'), 'temporary');
    manager.recordPostMutation('turn-create-delete-dir', 'generated', 'create');
    manager.recordPreMutation('turn-create-delete-dir', 'generated');
    fs.rmSync(path.join(root, 'generated'), { recursive: true, force: true });
    manager.recordPostMutation('turn-create-delete-dir', 'generated', 'delete');

    const outcome = new CheckpointManager(root).undoTurn('turn-create-delete-dir');

    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    expect(fs.existsSync(path.join(root, 'generated'))).toBe(false);
  });

  it('does not delete a user file recreated after a same-turn create and delete', () => {
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-create-delete-file', 'new.txt');
    fs.writeFileSync(path.join(root, 'new.txt'), 'agent');
    manager.recordPostMutation('turn-create-delete-file', 'new.txt', 'create');
    manager.recordPreMutation('turn-create-delete-file', 'new.txt');
    fs.unlinkSync(path.join(root, 'new.txt'));
    manager.recordPostMutation('turn-create-delete-file', 'new.txt', 'delete');
    fs.writeFileSync(path.join(root, 'new.txt'), 'user-after-turn');

    const outcome = manager.undoTurn('turn-create-delete-file');

    expect(outcome.drifted).toEqual([expect.stringContaining('同路径已被重建')]);
    expect(fs.readFileSync(path.join(root, 'new.txt'), 'utf8')).toBe('user-after-turn');
  });

  it.each(['constructor', 'toString', '__proto__'])('round-trips prototype-like Windows file name %s', (name) => {
    fs.writeFileSync(path.join(root, name), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation(`turn-prototype-${name.replace(/_/g, 'x')}`, name);
    fs.writeFileSync(path.join(root, name), 'after');
    manager.recordPostMutation(`turn-prototype-${name.replace(/_/g, 'x')}`, name, 'modify');

    const outcome = new CheckpointManager(root).undoTurn(`turn-prototype-${name.replace(/_/g, 'x')}`);

    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    expect(fs.readFileSync(path.join(root, name), 'utf8')).toBe('before');
  });

  it('fails closed when post-mutation state was never durably recorded before a crash', () => {
    fs.writeFileSync(path.join(root, 'crash-window.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-pre-post-crash', 'crash-window.txt');
    fs.writeFileSync(path.join(root, 'crash-window.txt'), 'agent-write');
    fs.writeFileSync(path.join(root, 'crash-window.txt'), 'user-after-crash');

    const outcome = new CheckpointManager(root).undoTurn('turn-pre-post-crash');

    expect(outcome.drifted).toEqual([expect.stringContaining('状态不确定')]);
    expect(fs.readFileSync(path.join(root, 'crash-window.txt'), 'utf8')).toBe('user-after-crash');
  });

  it('preserves the current directory when staging copy fails and succeeds on retry', () => {
    fs.mkdirSync(path.join(root, 'atomic-dir'));
    fs.writeFileSync(path.join(root, 'atomic-dir', 'before.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-atomic-dir', 'atomic-dir');
    fs.writeFileSync(path.join(root, 'atomic-dir', 'after.txt'), 'after');
    manager.recordPostMutation('turn-atomic-dir', 'atomic-dir', 'modify');
    const mutableFs = require('fs') as typeof fs;
    const cp = jest.spyOn(mutableFs, 'cpSync').mockImplementationOnce((_source, destination) => {
      fs.mkdirSync(destination as fs.PathLike, { recursive: true });
      fs.writeFileSync(path.join(destination as string, 'partial.txt'), 'partial');
      throw new Error('simulated copy interruption');
    });

    const first = manager.undoTurn('turn-atomic-dir');
    cp.mockRestore();

    expect(first.errors).toEqual([expect.stringContaining('simulated copy interruption')]);
    expect(fs.readFileSync(path.join(root, 'atomic-dir', 'after.txt'), 'utf8')).toBe('after');
    expect(manager.undoTurn('turn-atomic-dir').errors).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'atomic-dir', 'before.txt'), 'utf8')).toBe('before');
  });

  it('preserves the current file when staging copy fails and succeeds on retry', () => {
    fs.writeFileSync(path.join(root, 'atomic-file.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-atomic-file', 'atomic-file.txt');
    fs.writeFileSync(path.join(root, 'atomic-file.txt'), 'after');
    manager.recordPostMutation('turn-atomic-file', 'atomic-file.txt', 'modify');
    const mutableFs = require('fs') as typeof fs;
    const copy = jest.spyOn(mutableFs, 'copyFileSync').mockImplementationOnce(() => {
      throw new Error('simulated file copy interruption');
    });

    const first = manager.undoTurn('turn-atomic-file');
    copy.mockRestore();

    expect(first.errors).toEqual([expect.stringContaining('simulated file copy interruption')]);
    expect(fs.readFileSync(path.join(root, 'atomic-file.txt'), 'utf8')).toBe('after');
    expect(manager.undoTurn('turn-atomic-file').errors).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'atomic-file.txt'), 'utf8')).toBe('before');
  });

  it('preserves the current file when the first swap rename fails', () => {
    fs.writeFileSync(path.join(root, 'rename-failure.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-rename-failure', 'rename-failure.txt');
    fs.writeFileSync(path.join(root, 'rename-failure.txt'), 'after');
    manager.recordPostMutation('turn-rename-failure', 'rename-failure.txt', 'modify');
    const mutableFs = require('fs') as typeof fs;
    const rename = jest.spyOn(mutableFs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated first rename failure');
    });

    const outcome = manager.undoTurn('turn-rename-failure');
    rename.mockRestore();

    expect(outcome.errors).toEqual([expect.stringContaining('simulated first rename failure')]);
    expect(fs.readFileSync(path.join(root, 'rename-failure.txt'), 'utf8')).toBe('after');
  });

  it('detects target drift that occurs while a directory restore is being staged', () => {
    fs.mkdirSync(path.join(root, 'staging-drift'));
    fs.writeFileSync(path.join(root, 'staging-drift', 'before.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-staging-drift', 'staging-drift');
    fs.writeFileSync(path.join(root, 'staging-drift', 'agent.txt'), 'agent');
    manager.recordPostMutation('turn-staging-drift', 'staging-drift', 'modify');
    const mutableFs = require('fs') as typeof fs;
    const realCp = mutableFs.cpSync.bind(mutableFs);
    const cp = jest.spyOn(mutableFs, 'cpSync').mockImplementationOnce((source, destination, options) => {
      realCp(source, destination, options);
      fs.writeFileSync(path.join(root, 'staging-drift', 'user.txt'), 'user-during-staging');
    });

    const outcome = manager.undoTurn('turn-staging-drift');
    cp.mockRestore();

    expect(outcome.drifted).toEqual([expect.stringContaining('staging 期间发生变化')]);
    expect(fs.readFileSync(path.join(root, 'staging-drift', 'user.txt'), 'utf8')).toBe('user-during-staging');
  });

  it('does not restore the source when a directory created in the turn is renamed', () => {
    fs.mkdirSync(path.join(root, 'generated'));
    const manager = new CheckpointManager(root);
    // Simulate the workspace-service sequence for a path that was created earlier in the Turn.
    fs.rmSync(path.join(root, 'generated'), { recursive: true, force: true });
    manager.recordPreMutation('turn-create-rename-dir', 'generated');
    fs.mkdirSync(path.join(root, 'generated'));
    manager.recordPostMutation('turn-create-rename-dir', 'generated', 'create');
    manager.recordPreMutation('turn-create-rename-dir', 'generated');
    manager.recordPreMutation('turn-create-rename-dir', 'renamed');
    fs.renameSync(path.join(root, 'generated'), path.join(root, 'renamed'));
    manager.recordPostMutation('turn-create-rename-dir', 'generated', 'delete');
    manager.recordPostMutation('turn-create-rename-dir', 'renamed', 'create');

    const outcome = new CheckpointManager(root).undoTurn('turn-create-rename-dir');

    expect(outcome.errors).toEqual([]);
    expect(fs.existsSync(path.join(root, 'generated'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'renamed'))).toBe(false);
  });

  it('persists successful undo and does not replay it after restart', () => {
    fs.writeFileSync(path.join(root, 'note.txt'), 'before');
    const first = new CheckpointManager(root);
    first.recordPreMutation('turn-once', 'note.txt');
    fs.writeFileSync(path.join(root, 'note.txt'), 'after');
    first.recordPostMutation('turn-once', 'note.txt', 'modify');
    expect(first.undoTurn('turn-once').errors).toEqual([]);
    fs.writeFileSync(path.join(root, 'note.txt'), 'user-after-undo');

    const second = new CheckpointManager(root);
    const repeated = second.undoTurn('turn-once');

    expect(repeated.restored).toEqual([expect.stringContaining('此前已撤销')]);
    expect(fs.readFileSync(path.join(root, 'note.txt'), 'utf8')).toBe('user-after-undo');
  });

  it('fails closed when a directory snapshot is changed on disk', () => {
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'assets', 'original.txt'), 'original');
    const manager = new CheckpointManager(root);
    const record = manager.recordPreMutation('turn-tamper', 'assets');
    fs.rmSync(path.join(root, 'assets'), { recursive: true, force: true });
    manager.recordPostMutation('turn-tamper', 'assets', 'delete');
    fs.writeFileSync(path.join(record.originalSnapshotPath!, 'injected.txt'), 'tampered');

    expect(() => new CheckpointManager(root).loadCheckpoint('turn-tamper'))
      .toThrow(/tree SHA-256 mismatch/);
  });

  it('rejects a v4 manifest whose directory snapshots are swapped between paths', () => {
    fs.mkdirSync(path.join(root, 'first'));
    fs.mkdirSync(path.join(root, 'second'));
    fs.writeFileSync(path.join(root, 'first', 'value.txt'), 'first');
    fs.writeFileSync(path.join(root, 'second', 'value.txt'), 'second');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-swapped-snapshots', 'first');
    manager.recordPreMutation('turn-swapped-snapshots', 'second');
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', 'turn-swapped-snapshots.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const first = manifest.changes.first;
    const second = manifest.changes.second;
    [first.originalSnapshotPath, second.originalSnapshotPath] = [second.originalSnapshotPath, first.originalSnapshotPath];
    [first.originalTreeHash, second.originalTreeHash] = [second.originalTreeHash, first.originalTreeHash];
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    expect(() => new CheckpointManager(root).loadCheckpoint('turn-swapped-snapshots'))
      .toThrow(/not bound to its turn and file path/);
  });

  it('rejects directory snapshot paths that are relative or reach the bound location through a link and parent segment', () => {
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'assets', 'value.txt'), 'original');
    const turnId = 'turn-dir-unnormalized';
    const manager = new CheckpointManager(root);
    const genuine = manager.recordPreMutation(turnId, 'assets').originalSnapshotPath!;
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', `${turnId}.json`);
    const pristine = fs.readFileSync(manifestPath);
    // The outside tree has the genuine bytes, so only the path check can refuse it.
    const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-dir-unnormalized-'));
    fs.mkdirSync(path.join(outsideRoot, 'inner'));
    fs.mkdirSync(path.join(outsideRoot, path.basename(genuine)));
    for (const entry of fs.readdirSync(genuine)) {
      fs.copyFileSync(path.join(genuine, entry), path.join(outsideRoot, path.basename(genuine), entry));
    }
    const evilLink = path.join(path.dirname(genuine), 'evilLink');
    let linked = false;
    try {
      fs.symlinkSync(path.join(outsideRoot, 'inner'), evilLink, 'junction');
      linked = true;
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    }
    const relative = path.relative(process.cwd(), genuine);
    const candidates: string[] = [];
    if (linked) candidates.push(`${evilLink}${path.sep}..${path.sep}${path.basename(genuine)}`);
    if (!path.isAbsolute(relative)) candidates.push(relative);
    expect(candidates.length).toBeGreaterThanOrEqual(process.platform === 'win32' ? 0 : 2);
    try {
      for (const candidate of candidates) {
        // Lexically the candidate names the genuine snapshot; the kernel may not.
        expect(path.resolve(candidate)).toBe(genuine);
        const manifest = JSON.parse(pristine.toString('utf8'));
        manifest.changes.assets.originalSnapshotPath = candidate;
        fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        expect(() => new CheckpointManager(root).loadCheckpoint(turnId))
          .toThrow(/assets\.originalSnapshotPath is not bound to its turn and file path/);
      }
    } finally {
      if (linked) fs.unlinkSync(evilLink);
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
    fs.writeFileSync(manifestPath, pristine);
    expect(new CheckpointManager(root).loadCheckpoint(turnId)!.changes.assets.originalSnapshotPath).toBe(genuine);
  });

  it('rejects a manifest whose file snapshots and hashes are swapped between paths', () => {
    fs.writeFileSync(path.join(root, 'first.txt'), 'first');
    fs.writeFileSync(path.join(root, 'second.txt'), 'second');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-swapped-files', 'first.txt');
    manager.recordPreMutation('turn-swapped-files', 'second.txt');
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', 'turn-swapped-files.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const first = manifest.changes['first.txt'];
    const second = manifest.changes['second.txt'];
    [first.originalBlobPath, second.originalBlobPath] = [second.originalBlobPath, first.originalBlobPath];
    [first.originalHash, second.originalHash] = [second.originalHash, first.originalHash];
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    expect(() => new CheckpointManager(root).loadCheckpoint('turn-swapped-files'))
      .toThrow(/not bound to its turn, file path and role/);
  });

  it.each(['file', 'directory'] as const)('finishes an interrupted %s restore swap after restart', (kind) => {
    const name = kind === 'file' ? 'interrupted.txt' : 'interrupted-dir';
    const target = path.join(root, name);
    if (kind === 'file') fs.writeFileSync(target, 'before');
    else {
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'before.txt'), 'before');
    }
    const turnId = `turn-interrupted-${kind}`;
    const manager = new CheckpointManager(root);
    manager.recordPreMutation(turnId, name);
    if (kind === 'file') fs.writeFileSync(target, 'after');
    else fs.writeFileSync(path.join(target, 'after.txt'), 'after');
    manager.recordPostMutation(turnId, name, 'modify');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.agent_recovery', 'checkpoints', `${turnId}.json`), 'utf8'));
    const record = manifest.changes[name];
    const identity = require('crypto').createHash('sha256').update(name, 'utf8').digest('hex');
    const swapRoot = path.join(root, '.agent_recovery', 'undo-staging', turnId);
    const stage = path.join(swapRoot, `${identity}.stage`);
    const backup = path.join(swapRoot, `${identity}.backup`);
    fs.mkdirSync(swapRoot, { recursive: true });
    if (kind === 'file') fs.copyFileSync(record.originalBlobPath, stage);
    else fs.cpSync(record.originalSnapshotPath, stage, { recursive: true });
    fs.renameSync(target, backup);

    const outcome = new CheckpointManager(root).undoTurn(turnId);

    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    if (kind === 'file') expect(fs.readFileSync(target, 'utf8')).toBe('before');
    else expect(fs.readFileSync(path.join(target, 'before.txt'), 'utf8')).toBe('before');
    expect(fs.existsSync(backup)).toBe(false);
  });

  it('preserves a tampered pending backup instead of deleting it during restart recovery', () => {
    const name = 'interrupted-tampered.txt';
    const target = path.join(root, name);
    fs.writeFileSync(target, 'before');
    const turnId = 'turn-interrupted-tampered';
    const manager = new CheckpointManager(root);
    manager.recordPreMutation(turnId, name);
    fs.writeFileSync(target, 'agent-after');
    manager.recordPostMutation(turnId, name, 'modify');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.agent_recovery', 'checkpoints', `${turnId}.json`), 'utf8'));
    const record = manifest.changes[name];
    const identity = require('crypto').createHash('sha256').update(name, 'utf8').digest('hex');
    const swapRoot = path.join(root, '.agent_recovery', 'undo-staging', turnId);
    const stage = path.join(swapRoot, `${identity}.stage`);
    const backup = path.join(swapRoot, `${identity}.backup`);
    fs.mkdirSync(swapRoot, { recursive: true });
    fs.copyFileSync(record.originalBlobPath, stage);
    fs.renameSync(target, backup);
    fs.writeFileSync(backup, 'user-after-crash');

    const outcome = new CheckpointManager(root).undoTurn(turnId);

    expect(outcome.drifted).toEqual([expect.stringContaining('未决备份与轮后目标身份不一致')]);
    expect(fs.readFileSync(target, 'utf8')).toBe('user-after-crash');
  });

  it('fails closed after a crash before Shell collection instead of treating unknown post-state as undoable', async () => {
    fs.mkdirSync(path.join(root, 'non-empty'));
    fs.writeFileSync(path.join(root, 'non-empty', 'child.txt'), 'turn-entry');
    const service = new A9WorkspaceService(root);
    await service.freezeTurnBaseline('turn-directory-crash');
    const durableBaseline = JSON.parse(fs.readFileSync(
      path.join(root, '.agent_recovery', 'checkpoints', 'turn-directory-crash.json'), 'utf8',
    )).externalBaseline;
    expect(durableBaseline).toEqual(expect.objectContaining({
      schemaVersion: 1,
      collectionStatus: 'pending',
      files: expect.objectContaining({
        'non-empty/child.txt': expect.objectContaining({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }),
      }),
      directories: expect.objectContaining({
        'non-empty': expect.objectContaining({ treeHash: expect.stringMatching(/^[a-f0-9]{64}$/) }),
      }),
    }));
    await service.delete('non-empty', { recursive: true, permanent: false, turnId: 'turn-directory-crash' });

    const outcome = new CheckpointManager(root).undoTurn('turn-directory-crash');

    expect(outcome.errors).toEqual([expect.stringContaining('轮后状态尚未完成收集')]);
    expect(outcome.drifted).toEqual([]);
    expect(fs.existsSync(path.join(root, 'non-empty'))).toBe(false);
  });

  it.each([
    ['file-to-directory', 'file', 'directory'],
    ['directory-to-file', 'directory', 'file'],
  ] as const)('restores the original type after a same-turn %s replacement and restart', async (_label, beforeKind, afterKind) => {
    const target = path.join(root, 'replace-target');
    const source = path.join(root, afterKind === 'directory' ? 'source-dir' : 'source.txt');
    if (beforeKind === 'file') fs.writeFileSync(target, 'original-file');
    else {
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'original.txt'), 'original-directory');
    }
    if (afterKind === 'file') fs.writeFileSync(source, 'replacement-file');
    else {
      fs.mkdirSync(source);
      fs.writeFileSync(path.join(source, 'replacement.txt'), 'replacement-directory');
    }
    const turnId = `turn-${beforeKind}-${afterKind}`;
    const service = new A9WorkspaceService(root);
    await service.delete('replace-target', { recursive: true, permanent: false, turnId });
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', `${turnId}.json`);
    const afterDelete = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).changes['replace-target'];
    const deleteArtifact = beforeKind === 'file' ? afterDelete.originalBlobPath : afterDelete.originalSnapshotPath;
    expect(fs.existsSync(deleteArtifact)).toBe(true);
    await service.copy(path.basename(source), 'replace-target', { turnId });
    expect(fs.existsSync(deleteArtifact)).toBe(true);

    const outcome = new CheckpointManager(root).undoTurn(turnId);

    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    expect(fs.statSync(target).isDirectory()).toBe(beforeKind === 'directory');
    if (beforeKind === 'file') expect(fs.readFileSync(target, 'utf8')).toBe('original-file');
    else expect(fs.readFileSync(path.join(target, 'original.txt'), 'utf8')).toBe('original-directory');
  });

  it('keeps outside-workspace changes as explicit non-executable facts across restart', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-checkpoint-outside-'));
    try {
      const first = new A9WorkspaceService(root);
      await first.write(path.join(outside, 'note.txt'), 'outside', { turnId: 'turn-outside' });

      const checkpoint = new A9WorkspaceService(root).getCheckpointManager().loadCheckpoint('turn-outside');
      expect(checkpoint?.changes).toEqual({});
      expect(Object.values(checkpoint?.unrecoverable ?? {})).toEqual([
        expect.objectContaining({ kind: 'outside' }),
      ]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects a v4 manifest when artifact binding is removed', () => {
    fs.writeFileSync(path.join(root, 'bound.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-binding-required', 'bound.txt');
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', 'turn-binding-required.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    delete manifest.artifactBindingVersion;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    expect(() => new CheckpointManager(root).loadCheckpoint('turn-binding-required'))
      .toThrow(/artifact binding is missing/);
  });

  it.each([2, 3])('refuses legacy v%s manifests instead of restoring unbound artifacts', (schemaVersion) => {
    fs.writeFileSync(path.join(root, 'legacy-bound.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation(`turn-legacy-v${schemaVersion}`, 'legacy-bound.txt');
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', `turn-legacy-v${schemaVersion}.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.schemaVersion = schemaVersion;
    delete manifest.artifactBindingVersion;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    expect(() => new CheckpointManager(root).loadCheckpoint(`turn-legacy-v${schemaVersion}`))
      .toThrow(/schema mismatch/);
  });

  it('keeps the frozen Turn-entry file baseline immutable across later tool mutations', async () => {
    const target = path.join(root, 'mixed.txt');
    fs.writeFileSync(target, 'turn-entry-A');
    const service = new A9WorkspaceService(root);
    const baseline = await service.freezeTurnBaseline('turn-mixed-baseline');
    fs.writeFileSync(target, 'shell-intermediate-B');
    const manager = service.getCheckpointManager();
    manager.recordPreMutation('turn-mixed-baseline', 'mixed.txt');
    fs.writeFileSync(target, 'tool-final-C');
    manager.recordPostMutation('turn-mixed-baseline', 'mixed.txt', 'modify');
    await service.collectExternalChanges('turn-mixed-baseline', baseline);

    const outcome = new CheckpointManager(root).undoTurn('turn-mixed-baseline');

    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    expect(fs.readFileSync(target, 'utf8')).toBe('turn-entry-A');
  });

  it('rejects an absent original kind that still carries a restore artifact', () => {
    fs.writeFileSync(path.join(root, 'victim.txt'), 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-kind-confusion', 'victim.txt');
    fs.writeFileSync(path.join(root, 'victim.txt'), 'after');
    manager.recordPostMutation('turn-kind-confusion', 'victim.txt', 'modify');
    const manifestPath = path.join(root, '.agent_recovery', 'checkpoints', 'turn-kind-confusion.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.changes['victim.txt'].originalKind = 'absent';
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    expect(() => new CheckpointManager(root).loadCheckpoint('turn-kind-confusion'))
      .toThrow(/mixes original/);
    expect(fs.readFileSync(path.join(root, 'victim.txt'), 'utf8')).toBe('after');
  });

  it('does not delete a created file replaced after its drift hash check', () => {
    const target = path.join(root, 'created.txt');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-created-toctou', 'created.txt');
    fs.writeFileSync(target, 'agent');
    manager.recordPostMutation('turn-created-toctou', 'created.txt', 'create');
    const canonicalTarget = fs.realpathSync(target);
    const originalHashFile = (manager as any).hashFile.bind(manager);
    let changed = false;
    jest.spyOn(manager as any, 'hashFile').mockImplementation((...args: unknown[]) => {
      const candidate = String(args[0]);
      const hash = originalHashFile(candidate);
      if (fs.realpathSync(candidate) === canonicalTarget && !changed) {
        changed = true;
        fs.writeFileSync(target, 'user-after-check');
      }
      return hash;
    });

    const outcome = manager.undoTurn('turn-created-toctou');

    expect(outcome.drifted).toEqual([expect.stringContaining('发生变化')]);
    expect(fs.readFileSync(target, 'utf8')).toBe('user-after-check');
  });

  it('restores a modified file only when the atomically moved post-state still matches', () => {
    const target = path.join(root, 'modified.txt');
    fs.writeFileSync(target, 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-restore-toctou', 'modified.txt');
    fs.writeFileSync(target, 'agent-after');
    manager.recordPostMutation('turn-restore-toctou', 'modified.txt', 'modify');
    const canonicalTarget = fs.realpathSync(target);
    const originalHashFile = (manager as any).hashFile.bind(manager);
    let targetReads = 0;
    jest.spyOn(manager as any, 'hashFile').mockImplementation((...args: unknown[]) => {
      const candidate = String(args[0]);
      const hash = originalHashFile(candidate);
      if (fs.realpathSync(candidate) === canonicalTarget && ++targetReads === 2) fs.writeFileSync(target, 'user-after-check');
      return hash;
    });

    const outcome = manager.undoTurn('turn-restore-toctou');

    expect(outcome.drifted).toEqual([expect.stringContaining('发生变化')]);
    expect(fs.readFileSync(target, 'utf8')).toBe('user-after-check');
  });

  it('does not delete a user object that replaces the staged restore after installation', () => {
    const target = path.join(root, 'post-install-race.txt');
    fs.writeFileSync(target, 'before');
    const manager = new CheckpointManager(root);
    manager.recordPreMutation('turn-post-install-race', 'post-install-race.txt');
    fs.writeFileSync(target, 'agent-after');
    manager.recordPostMutation('turn-post-install-race', 'post-install-race.txt', 'modify');
    const checkpoint = manager.loadCheckpoint('turn-post-install-race')!;
    const record = checkpoint.changes['post-install-race.txt'];
    const originalMatches = (manager as any).artifactMatches.bind(manager);
    let replaced = false;
    let calls = 0;
    const artifact = jest.spyOn(manager as any, 'artifactMatches').mockImplementation((...args: unknown[]) => {
      const [candidate, isDirectory, expectedHash] = args as [string, boolean, string];
      const matches = originalMatches(candidate, isDirectory, expectedHash);
      calls += 1;
      if (!replaced && calls === 5) {
        replaced = true;
        fs.writeFileSync(target, 'user-after-install');
        throw new Error('simulated post-install validation failure');
      }
      return matches;
    });

    expect(() => (manager as any).restoreArtifactAtomically(
      checkpoint,
      'post-install-race.txt',
      record.originalBlobPath,
      false,
      record.originalHash,
      { kind: 'file', hash: record.newHash },
    )).toThrow(/simulated post-install validation failure/);
    artifact.mockRestore();

    expect(replaced).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('user-after-install');
  });
});

describe('ADR-0382 content-addressed post-mutation snapshots', () => {
  const sha = (value: string) => crypto.createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');
  const newName = (content: string) => `new-${sha(content).slice(0, 32)}.bin`;
  const names = ['a.txt', 'b.txt', 'c.txt'];
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-checkpoint-new-blob-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const fixture = (turnId: string) => {
    for (const name of names) fs.writeFileSync(path.join(root, name), `before ${name}`, 'utf8');
    const service = new A9WorkspaceService(root);
    const checkpoints = service.getCheckpointManager();
    const recoveryRoot = checkpoints.getRecoveryRoot();
    const manifest = path.join(recoveryRoot, 'checkpoints', `${turnId}.json`);
    const snapshotDir = (relPath: string, turn = turnId) => path.join(recoveryRoot, 'snapshots', turn, sha(relPath));
    const write = async (name: string, content: string, turn = turnId) => {
      await service.read(name, { encoding: 'utf-8' });
      return service.write(name, content, { turnId: turn, encoding: 'utf-8' });
    };
    const isNewSnapshot = (to: unknown, relPath: string) => path.dirname(String(to)) === snapshotDir(relPath)
      && path.basename(String(to)).startsWith('new');
    return { service, checkpoints, recoveryRoot, manifest, snapshotDir, write, isNewSnapshot };
  };

  const readManifest = (manifest: string) => JSON.parse(fs.readFileSync(manifest, 'utf8'));

  it.each(['fsyncSync', 'renameSync'] as const)(
    'keeps the published a.txt facts when the second new snapshot fails in %s',
    async (failing) => {
      const turnId = `turn-new-blob-${failing.replace('Sync', '')}`;
      const { checkpoints, snapshotDir, write } = fixture(turnId);
      await write('b.txt', 'after b');
      await write('a.txt', 'A1');
      const aDir = snapshotDir('a.txt');
      const mutableFs: typeof fs = require('fs');
      let failed = false;
      if (failing === 'fsyncSync') {
        const open = fs.openSync;
        const fsync = fs.fsyncSync;
        const temporary = new Map<number, string>();
        jest.spyOn(mutableFs, 'openSync').mockImplementation((file, flags, mode) => {
          const fd = open(file, flags, mode);
          if (flags === 'wx') temporary.set(fd, String(file));
          return fd;
        });
        jest.spyOn(mutableFs, 'fsyncSync').mockImplementation((fd) => {
          if (!failed && path.dirname(temporary.get(fd) ?? '') === aDir) {
            failed = true;
            throw Object.assign(new Error('fixture new snapshot fsync EIO'), { code: 'EIO' });
          }
          fsync(fd);
        });
      } else {
        const rename = fs.renameSync;
        jest.spyOn(mutableFs, 'renameSync').mockImplementation((from, to) => {
          if (!failed && path.dirname(String(to)) === aDir && path.basename(String(to)).startsWith('new')) {
            failed = true;
            throw Object.assign(new Error('fixture new snapshot rename EPERM'), { code: 'EPERM' });
          }
          rename(from, to);
        });
      }
      try {
        await expect(write('a.txt', 'A2')).rejects.toThrow(/fixture new snapshot/);
      } finally {
        jest.restoreAllMocks();
      }
      expect(failed).toBe(true);
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('A2');
      const memory = checkpoints.loadCheckpoint(turnId)!.changes['a.txt'];
      expect(memory.newHash).toBe(sha('A1'));
      expect(fs.readFileSync(memory.newBlobPath!, 'utf8')).toBe('A1');
      expect(fs.readdirSync(aDir).sort()).toEqual([newName('A1'), 'original.bin']);

      await write('c.txt', 'after c');
      const reloaded = new CheckpointManager(root);
      const checkpoint = reloaded.loadCheckpoint(turnId);
      expect(checkpoint!.changes['a.txt'].newHash).toBe(sha('A1'));
      expect(path.basename(checkpoint!.changes['a.txt'].newBlobPath!)).toBe(newName('A1'));

      const outcome = reloaded.undoTurn(turnId);
      expect(outcome.errors).toEqual([]);
      expect(outcome.drifted).toEqual([expect.stringContaining('a.txt')]);
      expect(outcome.restored.map(result => result.split(' ')[0]).sort()).toEqual(['b.txt', 'c.txt']);
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('A2');
      expect(fs.readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('before b.txt');
      expect(fs.readFileSync(path.join(root, 'c.txt'), 'utf8')).toBe('before c.txt');
      expect(new CheckpointManager(root).loadCheckpoint(turnId)).toBeDefined();
    },
  );

  it.each(['cold-sync', 'cold-async', 'revalidate', 'revalidate-async'] as const)(
    'loads the old manifest and A1 snapshot after the second a.txt manifest write fails (%s)',
    async (mode) => {
      const turnId = `turn-new-blob-crash-${mode}`;
      const { checkpoints, manifest, write, isNewSnapshot } = fixture(turnId);
      await write('b.txt', 'after b');
      await write('a.txt', 'A1');
      const mutableFs: typeof fs = require('fs');
      const rename = fs.renameSync;
      let published = false;
      let failed = false;
      jest.spyOn(mutableFs, 'renameSync').mockImplementation((from, to) => {
        if (String(to) === manifest && published && !failed) {
          failed = true;
          throw Object.assign(new Error('fixture post-mutation manifest EPERM'), { code: 'EPERM' });
        }
        rename(from, to);
        if (isNewSnapshot(to, 'a.txt')) published = true;
      });
      try {
        await expect(write('a.txt', 'A2')).rejects.toThrow(/Checkpoint 清单写入失败.*fixture post-mutation manifest EPERM/);
      } finally {
        jest.restoreAllMocks();
      }
      expect(failed).toBe(true);
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('A2');

      let manager: CheckpointManager;
      let checkpoint;
      if (mode === 'cold-sync') {
        manager = new CheckpointManager(root);
        checkpoint = manager.loadCheckpoint(turnId);
      } else if (mode === 'cold-async') {
        manager = new CheckpointManager(root);
        checkpoint = await manager.loadCheckpointAsync(turnId);
      } else if (mode === 'revalidate') {
        manager = checkpoints;
        manager.revalidatePersistedTurns();
        checkpoint = manager.loadCheckpoint(turnId);
      } else {
        manager = checkpoints;
        await manager.revalidatePersistedTurnsAsync();
        checkpoint = await manager.loadCheckpointAsync(turnId);
      }
      expect(checkpoint).toBeDefined();
      const record = checkpoint!.changes['a.txt'];
      expect(record.newHash).toBe(sha('A1'));
      expect(path.basename(record.newBlobPath!)).toBe(newName('A1'));
      expect(fs.readFileSync(record.newBlobPath!, 'utf8')).toBe('A1');

      const outcome = manager.undoTurn(turnId);
      expect(outcome.errors).toEqual([]);
      expect(outcome.drifted).toEqual([expect.stringContaining('a.txt')]);
      expect(outcome.restored.map(result => result.split(' ')[0])).toEqual(['b.txt']);
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('A2');
      expect(fs.readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('before b.txt');
      expect(fs.readFileSync(path.join(root, 'c.txt'), 'utf8')).toBe('before c.txt');
    },
  );

  it('keeps legacy new.bin manifests loadable, reviewable and undoable', async () => {
    const turnId = 'turn-legacy-new-bin';
    const { manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    const parsed = readManifest(manifest);
    const legacy = path.join(snapshotDir('a.txt'), 'new.bin');
    fs.renameSync(parsed.changes['a.txt'].newBlobPath, legacy);
    parsed.changes['a.txt'].newBlobPath = legacy;
    fs.writeFileSync(manifest, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');

    const cold = new CheckpointManager(root);
    expect(cold.loadCheckpoint(turnId)!.changes['a.txt'].newBlobPath).toBe(legacy);
    expect(cold.getTurnDiff(turnId)).toEqual([expect.objectContaining({ path: 'a.txt', diffText: expect.stringContaining('+A1') })]);
    expect(cold.getTurnReview(turnId)!.files).toEqual([expect.objectContaining({ path: 'a.txt', additions: 1, deletions: 1 })]);
    const asyncPreview = await new CheckpointManager(root).getTurnDiffAndReviewAsync(turnId);
    expect(asyncPreview.diff).toEqual(cold.getTurnDiff(turnId));
    expect(asyncPreview.review).toEqual(cold.getTurnReview(turnId));

    // A restarted writer continues the legacy Turn with an immutable snapshot.
    const restarted = new A9WorkspaceService(root);
    await restarted.read('a.txt', { encoding: 'utf-8' });
    await restarted.write('a.txt', 'A2', { turnId, encoding: 'utf-8' });
    expect(fs.readFileSync(legacy, 'utf8')).toBe('A1');
    expect(fs.readdirSync(snapshotDir('a.txt')).sort()).toEqual([newName('A2'), 'new.bin', 'original.bin']);
    expect(path.basename(readManifest(manifest).changes['a.txt'].newBlobPath)).toBe(newName('A2'));

    const outcome = new CheckpointManager(root).undoTurn(turnId);
    expect(outcome).toEqual({ restored: [expect.stringMatching(/^a\.txt/)], errors: [], drifted: [] });
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
  });

  it('keeps the legacy new.bin undo path intact without a later write', async () => {
    const turnId = 'turn-legacy-new-bin-undo';
    const { manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    const parsed = readManifest(manifest);
    const legacy = path.join(snapshotDir('a.txt'), 'new.bin');
    fs.renameSync(parsed.changes['a.txt'].newBlobPath, legacy);
    parsed.changes['a.txt'].newBlobPath = legacy;
    fs.writeFileSync(manifest, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');

    expect(await new CheckpointManager(root).loadCheckpointAsync(turnId)).toBeDefined();
    const outcome = new CheckpointManager(root).undoTurn(turnId);
    expect(outcome).toEqual({ restored: [expect.stringMatching(/^a\.txt/)], errors: [], drifted: [] });
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
  });

  it('rejects forged, rebound, escaped and linked new snapshot paths in sync and async loads', async () => {
    const turnId = 'turn-new-blob-tamper';
    const otherTurn = 'turn-new-blob-other';
    const { manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    await write('b.txt', 'B1');
    await write('a.txt', 'A1', otherTurn);
    const pristine = fs.readFileSync(manifest);
    const real = readManifest(manifest).changes['a.txt'].newBlobPath as string;
    const aDir = snapshotDir('a.txt');
    expect(path.basename(real)).toBe(newName('A1'));
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-new-blob-outside-')), newName('A1'));
    fs.copyFileSync(real, outside);
    const copyTo = (target: string) => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(real, target);
      return target;
    };
    const trySymlink = (target: string, link: string): boolean => {
      try {
        fs.symlinkSync(target, link, 'file');
        return true;
      } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
        throw error;
      }
    };
    const cases: Array<[string, () => string | undefined]> = [
      ['name hash differs from newHash', () => copyTo(path.join(aDir, newName('other')))],
      ['full-length hash name', () => copyTo(path.join(aDir, `new-${sha('A1')}.bin`))],
      ['uppercase hash name', () => copyTo(path.join(aDir, `new-${sha('A1').slice(0, 32).toUpperCase()}.bin`))],
      ['forged name new-evil.bin', () => copyTo(path.join(aDir, 'new-evil.bin'))],
      ['forged name new-.bin', () => copyTo(path.join(aDir, 'new-.bin'))],
      ['other role file name', () => copyTo(path.join(aDir, 'current.bin'))],
      ['other Turn binding', () => path.join(snapshotDir('a.txt', otherTurn), newName('A1'))],
      ['other file binding', () => copyTo(path.join(snapshotDir('b.txt'), newName('A1')))],
      ['nested directory', () => copyTo(path.join(aDir, 'nested', newName('A1')))],
      ['traversal into other Turn', () => path.join(aDir, '..', '..', otherTurn, sha('a.txt'), newName('A1'))],
      ['outside recovery root', () => outside],
      ['symlink to outside file', () => {
        const link = path.join(aDir, newName('linked'));
        return trySymlink(outside, link) ? link : undefined;
      }],
      ['symlink replacing the bound name', () => {
        const legacy = copyTo(path.join(aDir, 'new.bin'));
        fs.renameSync(real, `${real}.held`);
        return trySymlink(legacy, real) ? real : undefined;
      }],
    ];
    let executed = 0;
    for (const [, tamper] of cases) {
      fs.writeFileSync(manifest, pristine);
      const candidate = tamper();
      if (candidate === undefined) continue;
      executed += 1;
      const parsed = readManifest(manifest);
      parsed.changes['a.txt'].newBlobPath = candidate;
      fs.writeFileSync(manifest, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
      expect(() => new CheckpointManager(root).loadCheckpoint(turnId)).toThrow(/newBlobPath/);
      await expect(new CheckpointManager(root).loadCheckpointAsync(turnId)).rejects.toThrow(/newBlobPath/);
      if (fs.existsSync(`${real}.held`)) {
        fs.rmSync(real, { force: true });
        fs.renameSync(`${real}.held`, real);
      }
    }
    expect(executed).toBeGreaterThanOrEqual(process.platform === 'win32' ? 11 : cases.length);
    fs.writeFileSync(manifest, pristine);
    expect(new CheckpointManager(root).loadCheckpoint(turnId)!.changes['a.txt'].newBlobPath).toBe(real);
    fs.rmSync(path.dirname(outside), { recursive: true, force: true });
  });

  it('rejects a corrupt residue at the immutable name instead of trusting or overwriting it', async () => {
    const turnId = 'turn-new-blob-residue';
    const { checkpoints, manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    const residue = path.join(snapshotDir('a.txt'), newName('A2'));
    fs.writeFileSync(residue, 'corrupt residue', 'utf8');

    await expect(write('a.txt', 'A2')).rejects.toThrow(/拒绝覆盖/);
    expect(fs.readFileSync(residue, 'utf8')).toBe('corrupt residue');
    expect(checkpoints.loadCheckpoint(turnId)!.changes['a.txt'].newHash).toBe(sha('A1'));
    expect(path.basename(readManifest(manifest).changes['a.txt'].newBlobPath)).toBe(newName('A1'));
    expect(new CheckpointManager(root).loadCheckpoint(turnId)!.changes['a.txt'].newHash).toBe(sha('A1'));
  });

  it('writes, validates, previews and undoes A1 -> A2 -> A1 with one immutable file per content', async () => {
    const turnId = 'turn-new-blob-repeat';
    const { manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    const first = path.join(snapshotDir('a.txt'), newName('A1'));
    const firstIdentity = fs.statSync(first);
    await write('a.txt', 'A2');
    await write('a.txt', 'A1');

    expect(fs.readdirSync(snapshotDir('a.txt')).sort()).toEqual([newName('A1'), newName('A2'), 'original.bin'].sort());
    expect(fs.statSync(first).ino).toBe(firstIdentity.ino);
    expect(fs.statSync(first).mtimeMs).toBe(firstIdentity.mtimeMs);
    expect(fs.readFileSync(path.join(snapshotDir('a.txt'), newName('A2')), 'utf8')).toBe('A2');
    const record = readManifest(manifest).changes['a.txt'];
    expect(record).toMatchObject({ newHash: sha('A1'), newBlobPath: first });

    const cold = new CheckpointManager(root);
    expect(cold.getTurnDiff(turnId)).toEqual([expect.objectContaining({ path: 'a.txt', diffText: expect.stringContaining('+A1') })]);
    expect((await new CheckpointManager(root).getTurnDiffAndReviewAsync(turnId)).review!.files)
      .toEqual([expect.objectContaining({ path: 'a.txt', additions: 1, deletions: 1 })]);
    const outcome = cold.undoTurn(turnId);
    expect(outcome).toEqual({ restored: [expect.stringMatching(/^a\.txt/)], errors: [], drifted: [] });
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
  });

  const tryLink = (target: string, link: string, type: 'file' | 'junction'): boolean => {
    try {
      fs.symlinkSync(target, link, type);
      return true;
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
      throw error;
    }
  };

  const expectColdLoadRejects = async (turnId: string, pattern: RegExp) => {
    expect(() => new CheckpointManager(root).loadCheckpoint(turnId)).toThrow(pattern);
    await expect(new CheckpointManager(root).loadCheckpointAsync(turnId)).rejects.toThrow(pattern);
  };

  it.each(['dangling symlink', 'directory'] as const)(
    'refuses a %s already occupying the immutable new snapshot name without replacing it',
    async (occupant) => {
      const turnId = `turn-new-blob-occupied-${occupant === 'directory' ? 'dir' : 'link'}`;
      const { checkpoints, manifest, snapshotDir, write } = fixture(turnId);
      await write('a.txt', 'A1');
      const occupied = path.join(snapshotDir('a.txt'), newName('A2'));
      const dangling = path.join(root, 'missing-target.bin');
      if (occupant === 'directory') fs.mkdirSync(occupied);
      else if (!tryLink(dangling, occupied, 'file')) return;
      expect(fs.existsSync(occupied)).toBe(occupant === 'directory');

      await expect(write('a.txt', 'A2')).rejects.toThrow(/拒绝覆盖/);

      const stat = fs.lstatSync(occupied);
      if (occupant === 'directory') {
        expect(stat.isDirectory()).toBe(true);
        expect(fs.readdirSync(occupied)).toEqual([]);
      } else {
        expect(stat.isSymbolicLink()).toBe(true);
        expect(fs.readlinkSync(occupied)).toBe(dangling);
        expect(fs.existsSync(dangling)).toBe(false);
      }
      expect(checkpoints.loadCheckpoint(turnId)!.changes['a.txt'].newHash).toBe(sha('A1'));
      expect(path.basename(readManifest(manifest).changes['a.txt'].newBlobPath)).toBe(newName('A1'));
      expect(new CheckpointManager(root).loadCheckpoint(turnId)!.changes['a.txt'].newHash).toBe(sha('A1'));
    },
  );

  it('rejects bound snapshot paths reached through linked parent directories in sync and async loads', async () => {
    const turnId = 'turn-new-blob-parent-link';
    const { recoveryRoot, manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    await write('b.txt', 'B1');
    const pristine = fs.readFileSync(manifest);
    const snapshotsRoot = path.join(recoveryRoot, 'snapshots');
    const turnDir = path.join(snapshotsRoot, turnId);
    const aDir = snapshotDir('a.txt');
    const bound = readManifest(manifest).changes['a.txt'];
    expect(path.basename(bound.newBlobPath)).toBe(newName('A1'));
    expect(path.basename(bound.originalBlobPath)).toBe('original.bin');
    const created: string[] = [];
    const link = (target: string, at: string): boolean => {
      if (!tryLink(target, at, 'junction')) return false;
      created.push(at);
      return true;
    };
    const rewrite = (field: 'newBlobPath' | 'originalBlobPath', candidate: string) => {
      const parsed = readManifest(manifest);
      parsed.changes['a.txt'][field] = candidate;
      fs.writeFileSync(manifest, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    };
    const cases: Array<[string, 'newBlobPath' | 'originalBlobPath', () => string | undefined]> = [
      ['other Turn path directory linked to the bound directory', 'newBlobPath', () => {
        const otherTurnDir = path.join(snapshotsRoot, 'turn-new-blob-parent-other');
        fs.mkdirSync(otherTurnDir, { recursive: true });
        const linked = path.join(otherTurnDir, sha('a.txt'));
        return link(aDir, linked) ? path.join(linked, newName('A1')) : undefined;
      }],
      ['other Turn directory linked to the bound Turn', 'newBlobPath', () => {
        const linked = path.join(snapshotsRoot, 'turn-new-blob-parent-alias');
        return link(turnDir, linked) ? path.join(linked, sha('a.txt'), newName('A1')) : undefined;
      }],
      ['other file path directory linked to the bound directory', 'newBlobPath', () => {
        const linked = path.join(turnDir, sha('not-a.txt'));
        return link(aDir, linked) ? path.join(linked, newName('A1')) : undefined;
      }],
      ['other Turn directory linked to the bound Turn (original role)', 'originalBlobPath', () => {
        const linked = path.join(snapshotsRoot, 'turn-new-blob-parent-alias-original');
        return link(turnDir, linked) ? path.join(linked, sha('a.txt'), 'original.bin') : undefined;
      }],
    ];
    let executed = 0;
    for (const [, field, tamper] of cases) {
      fs.writeFileSync(manifest, pristine);
      const candidate = tamper();
      if (candidate === undefined) continue;
      executed += 1;
      // The redirected path resolves to the genuine bound bytes.
      expect(fs.realpathSync(candidate)).toBe(fs.realpathSync(field === 'newBlobPath' ? bound.newBlobPath : bound.originalBlobPath));
      rewrite(field, candidate);
      await expectColdLoadRejects(turnId, new RegExp(`a\\.txt\\.${field} is not bound`));
      while (created.length > 0) fs.unlinkSync(created.pop()!);
    }
    expect(executed).toBe(cases.length);

    // The manifest keeps its genuine paths while the bound directories become links.
    fs.writeFileSync(manifest, pristine);
    const movedPathDir = path.join(snapshotsRoot, 'moved-path-dir');
    fs.renameSync(aDir, movedPathDir);
    expect(link(movedPathDir, aDir)).toBe(true);
    await expectColdLoadRejects(turnId, /a\.txt\.(original|new)BlobPath (is a link|is not bound)/);
    fs.unlinkSync(created.pop()!);
    fs.renameSync(movedPathDir, aDir);

    const movedTurnDir = path.join(snapshotsRoot, 'moved-turn-dir');
    fs.renameSync(turnDir, movedTurnDir);
    expect(link(movedTurnDir, turnDir)).toBe(true);
    await expectColdLoadRejects(turnId, /BlobPath (is a link|is not bound)/);
    fs.unlinkSync(created.pop()!);
    fs.renameSync(movedTurnDir, turnDir);

    const restored = new CheckpointManager(root).loadCheckpoint(turnId)!.changes['a.txt'];
    expect(restored.newBlobPath).toBe(bound.newBlobPath);
    expect(await new CheckpointManager(root).loadCheckpointAsync(turnId)).not.toBeNull();
  });

  it('rejects relative and link-traversing bound snapshot paths in sync and async loads without reading outside bytes', async () => {
    const turnId = 'turn-new-blob-unnormalized';
    const { manifest, snapshotDir, write } = fixture(turnId);
    await write('a.txt', 'A1');
    const pristine = fs.readFileSync(manifest);
    const aDir = snapshotDir('a.txt');
    const bound = readManifest(manifest).changes['a.txt'];
    expect(path.basename(bound.newBlobPath)).toBe(newName('A1'));
    expect(path.basename(bound.originalBlobPath)).toBe('original.bin');
    const outsideMarker = 'outside recovery bytes';
    const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-new-blob-unnormalized-'));
    fs.mkdirSync(path.join(outsideRoot, 'inner'));
    fs.writeFileSync(path.join(outsideRoot, newName('A1')), outsideMarker, 'utf8');
    fs.writeFileSync(path.join(outsideRoot, 'original.bin'), outsideMarker, 'utf8');
    const evilLink = path.join(aDir, 'evilLink');
    const linked = tryLink(path.join(outsideRoot, 'inner'), evilLink, 'junction');
    const traverse = (field: 'newBlobPath' | 'originalBlobPath') => (linked
      ? `${evilLink}${path.sep}..${path.sep}${path.basename(bound[field])}` : undefined);
    const relative = (field: 'newBlobPath' | 'originalBlobPath') => {
      const candidate = path.relative(process.cwd(), bound[field]);
      return path.isAbsolute(candidate) ? undefined : candidate;
    };
    const cases: Array<[string, 'newBlobPath' | 'originalBlobPath', string | undefined]> = [
      ['link then parent segment', 'newBlobPath', traverse('newBlobPath')],
      ['link then parent segment (original role)', 'originalBlobPath', traverse('originalBlobPath')],
      ['current directory segment', 'newBlobPath', `${aDir}${path.sep}.${path.sep}${newName('A1')}`],
      ['relative path', 'newBlobPath', relative('newBlobPath')],
      ['relative path (original role)', 'originalBlobPath', relative('originalBlobPath')],
    ];
    let executed = 0;
    try {
      for (const [label, field, candidate] of cases) {
        if (candidate === undefined) continue;
        executed += 1;
        // Lexically the candidate names the genuine bound file.
        expect(path.resolve(candidate)).toBe(bound[field]);
        // POSIX kernels follow the link before `..`, reaching the outside bytes.
        // Win32 folds `..` lexically before traversing the junction; the manager
        // still rejects the unnormalized path on every platform below.
        if (process.platform !== 'win32' && label.startsWith('link')) expect(fs.readFileSync(candidate, 'utf8')).toBe(outsideMarker);
        fs.writeFileSync(manifest, pristine);
        const parsed = readManifest(manifest);
        parsed.changes['a.txt'][field] = candidate;
        fs.writeFileSync(manifest, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
        const pattern = new RegExp(`a\\.txt\\.${field} is not bound to its turn, file path and role`);
        await expectColdLoadRejects(turnId, pattern);
        expect(() => new CheckpointManager(root).getTurnDiff(turnId)).toThrow(pattern);
        await expect(new CheckpointManager(root).getTurnDiffAndReviewAsync(turnId)).rejects.toThrow(pattern);
      }
    } finally {
      if (linked) fs.unlinkSync(evilLink);
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
    expect(executed).toBeGreaterThanOrEqual(process.platform === 'win32' ? 1 : cases.length);
    fs.writeFileSync(manifest, pristine);
    const restored = new CheckpointManager(root).loadCheckpoint(turnId)!.changes['a.txt'];
    expect(restored.newBlobPath).toBe(bound.newBlobPath);
    expect(await new CheckpointManager(root).loadCheckpointAsync(turnId)).not.toBeNull();
    const diff = new CheckpointManager(root).getTurnDiff(turnId);
    expect(diff).toEqual([expect.objectContaining({ path: 'a.txt', diffText: expect.stringContaining('+A1') })]);
    expect(diff[0].diffText).not.toContain(outsideMarker);
  });

  describe('same-Turn direct write followed by Shell facts', () => {
    const coldChecks = async (turnId: string) => {
      const sync = new CheckpointManager(root).loadCheckpoint(turnId)!;
      const asyncLoaded = (await new CheckpointManager(root).loadCheckpointAsync(turnId))!;
      expect(asyncLoaded.changes).toEqual(sync.changes);
      const cold = new CheckpointManager(root);
      const diff = cold.getTurnDiff(turnId);
      const review = cold.getTurnReview(turnId);
      const combined = await new CheckpointManager(root).getTurnDiffAndReviewAsync(turnId);
      expect(combined.diff).toEqual(diff);
      expect(combined.review).toEqual(review);
      return { record: sync.changes, diff, review };
    };

    // As in the agent loop, the Shell baseline is frozen at Turn entry,
    // before the first side-effect tool, and collected after the Shell call.
    const directAndShell = async (turnId: string, shell: () => void) => {
      const env = fixture(turnId);
      const baseline = await env.service.freezeTurnBaseline(turnId);
      await env.write('a.txt', 'A1');
      expect(path.basename(readManifest(env.manifest).changes['a.txt'].newBlobPath)).toBe(newName('A1'));
      shell();
      await env.service.collectExternalChanges(turnId, baseline);
      return env;
    };

    it('drops the A1 snapshot when Shell rewrites a.txt to A2 and undoes to the Turn-entry bytes', async () => {
      const turnId = 'turn-mixed-modify';
      const { manifest } = await directAndShell(turnId, () => fs.writeFileSync(path.join(root, 'a.txt'), 'A2', 'utf8'));
      const persisted = readManifest(manifest).changes['a.txt'];
      expect(persisted).toMatchObject({
        action: 'modify', originalKind: 'file', newKind: 'file', newHash: sha('A2'), isDirectory: false, originalArtifactRole: 'baseline',
      });
      expect(persisted.newBlobPath).toBeUndefined();
      expect(persisted.newTreeHash).toBeUndefined();
      const { diff, review } = await coldChecks(turnId);
      expect(diff).toEqual([expect.objectContaining({ path: 'a.txt', action: 'modify' })]);
      expect(review!.files).toEqual([expect.objectContaining({ path: 'a.txt' })]);
      const outcome = new CheckpointManager(root).undoTurn(turnId);
      expect(outcome).toEqual({ restored: [expect.stringMatching(/^a\.txt/)], errors: [], drifted: [] });
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
    });

    it('clears every post-mutation file fact when Shell deletes a.txt and restores it on undo', async () => {
      const turnId = 'turn-mixed-delete';
      const { manifest } = await directAndShell(turnId, () => fs.rmSync(path.join(root, 'a.txt')));
      const persisted = readManifest(manifest).changes['a.txt'];
      expect(persisted).toMatchObject({ action: 'delete', originalKind: 'file', newKind: 'absent', isDirectory: false });
      expect(persisted.newHash).toBeUndefined();
      expect(persisted.newBlobPath).toBeUndefined();
      expect(persisted.newTreeHash).toBeUndefined();
      const { diff } = await coldChecks(turnId);
      expect(diff).toEqual([expect.objectContaining({ path: 'a.txt', action: 'delete' })]);
      const outcome = new CheckpointManager(root).undoTurn(turnId);
      expect(outcome).toEqual({ restored: [expect.stringMatching(/^a\.txt/)], errors: [], drifted: [] });
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
    });

    it('keeps the A1 snapshot when Shell leaves or re-reports the same A1 bytes', async () => {
      const turnId = 'turn-mixed-same';
      const { checkpoints, manifest, snapshotDir } = await directAndShell(
        turnId,
        () => fs.writeFileSync(path.join(root, 'a.txt'), 'A1', 'utf8'),
      );
      const bound = path.join(snapshotDir('a.txt'), newName('A1'));
      expect(readManifest(manifest).changes['a.txt']).toMatchObject({ newHash: sha('A1'), newBlobPath: bound });
      // An explicit same-hash fact without a blob path keeps the bound snapshot.
      await checkpoints.recordExternalFactsBatched(turnId, [
        { kind: 'file', path: 'a.txt', action: 'modified', options: { newHash: sha('A1') } },
      ]);
      expect(readManifest(manifest).changes['a.txt']).toMatchObject({ newHash: sha('A1'), newBlobPath: bound, newKind: 'file' });
      const { diff } = await coldChecks(turnId);
      expect(diff).toEqual([expect.objectContaining({ path: 'a.txt', diffText: expect.stringContaining('+A1') })]);
      const outcome = new CheckpointManager(root).undoTurn(turnId);
      expect(outcome).toEqual({ restored: [expect.stringMatching(/^a\.txt/)], errors: [], drifted: [] });
      expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
    });

    it('drops the A1 snapshot and hash when a later fact marks the post-state unrecoverable without a hash', async () => {
      const turnId = 'turn-mixed-unrecoverable';
      const { checkpoints, manifest, write } = fixture(turnId);
      await write('a.txt', 'A1');
      await checkpoints.recordExternalFactsBatched(turnId, [
        { kind: 'file', path: 'a.txt', action: 'modified', options: { unrecoverable: true } },
      ]);
      const persisted = readManifest(manifest).changes['a.txt'];
      expect(persisted).toMatchObject({ newKind: 'file', unrecoverable: true, isDirectory: false });
      expect(persisted.newHash).toBeUndefined();
      expect(persisted.newBlobPath).toBeUndefined();
      await coldChecks(turnId);
    });

    it.each([
      ['an existing file', 'a.txt', 'delete', 'file'],
      ['a file created in the Turn', 'fresh.txt', 'create', 'absent'],
    ] as const)('leaves no file artifacts when Shell replaces %s written in the Turn by a directory', async (_label, relPath, action, originalKind) => {
      const turnId = `turn-mixed-dir-${relPath.replace('.', '-')}`;
      const env = fixture(turnId);
      const baseline = await env.service.freezeTurnBaseline(turnId);
      if (relPath === 'a.txt') await env.write('a.txt', 'A1');
      else await env.service.write(relPath, 'F1', { turnId, encoding: 'utf-8' });
      expect(readManifest(env.manifest).changes[relPath].newBlobPath).toEqual(expect.any(String));
      fs.rmSync(path.join(root, relPath));
      fs.mkdirSync(path.join(root, relPath));
      await env.service.collectExternalChanges(turnId, baseline);
      const persisted = readManifest(env.manifest).changes[relPath];
      expect(persisted).toMatchObject({ action, originalKind, newKind: 'directory', isDirectory: true });
      expect(persisted.newHash).toBeUndefined();
      expect(persisted.newBlobPath).toBeUndefined();
      expect(persisted.newTreeHash).toBe(env.checkpoints.emptyDirectoryTreeHash());
      await coldChecks(turnId);
      const outcome = new CheckpointManager(root).undoTurn(turnId);
      expect(outcome.errors).toEqual([]);
      expect(outcome.drifted).toEqual([]);
      if (relPath === 'a.txt') expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('before a.txt');
      else expect(fs.existsSync(path.join(root, relPath))).toBe(false);
    });

    it.each([
      ['recordExternalFact', 'modified', 'no options'],
      ['recordExternalFact', 'created', 'no options'],
      ['recordExternalFact', 'modified', 'only newBlobPath'],
      ['recordExternalFact', 'created', 'only newBlobPath'],
      ['recordExternalFactsBatched', 'modified', 'no options'],
      ['recordExternalFactsBatched', 'created', 'no options'],
      ['recordExternalFactsBatched', 'modified', 'only newBlobPath'],
      ['recordExternalFactsBatched', 'created', 'only newBlobPath'],
    ] as const)('%s with a %s fact carrying %s and no newHash drops the earlier hash and snapshot and undo fails closed', async (
      method, action, shape,
    ) => {
      const turnId = `turn-mixed-unknown-${method.length}-${action}-${shape.replace(' ', '-')}`;
      const env = fixture(turnId);
      const relPath = action === 'modified' ? 'a.txt' : 'fresh.txt';
      const content = action === 'modified' ? 'A1' : 'F1';
      if (action === 'modified') await env.write('a.txt', content);
      else await env.service.write(relPath, content, { turnId, encoding: 'utf-8' });
      const before = readManifest(env.manifest).changes[relPath];
      expect(before).toMatchObject({ newHash: sha(content), newBlobPath: path.join(env.snapshotDir(relPath), newName(content)) });
      // The workspace still holds the earlier bytes, so a stale hash would authorise undo.
      const options = shape === 'only newBlobPath' ? { newBlobPath: before.newBlobPath as string } : {};
      if (method === 'recordExternalFact') env.checkpoints.recordExternalFact(turnId, relPath, action, options);
      else await env.checkpoints.recordExternalFactsBatched(turnId, [{ kind: 'file', path: relPath, action, options }]);
      for (const record of [readManifest(env.manifest).changes[relPath], env.checkpoints.loadCheckpoint(turnId)!.changes[relPath]]) {
        expect(record).toMatchObject({
          action: action === 'modified' ? 'modify' : 'create',
          originalKind: action === 'modified' ? 'file' : 'absent',
          newKind: 'file',
          isDirectory: false,
        });
        expect(record.newHash).toBeUndefined();
        expect(record.newBlobPath).toBeUndefined();
        expect(record.newTreeHash).toBeUndefined();
        expect(record.unrecoverable).toBeUndefined();
      }
      const { diff } = await coldChecks(turnId);
      expect(diff).toEqual([expect.objectContaining({ path: relPath })]);
      expect(diff[0].diffText).not.toContain(`+${content}`);
      const outcome = new CheckpointManager(root).undoTurn(turnId);
      expect(outcome).toEqual({
        restored: [], errors: [], drifted: [expect.stringMatching(new RegExp(`^${relPath.replace('.', '\\.')} \\(文件缺少轮后 SHA-256`))],
      });
      expect(fs.readFileSync(path.join(root, relPath), 'utf8')).toBe(content);
    });
  });
});

describe('R4 directory snapshot binding', () => {
  const sha = (value: string) => crypto.createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-checkpoint-dir-binding-')));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const tryLink = (target: string, link: string): boolean => {
    try {
      fs.symlinkSync(target, link, 'junction');
      return true;
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
      throw error;
    }
  };

  const expectColdLoadRejects = async (turnId: string, pattern: RegExp) => {
    expect(() => new CheckpointManager(root).loadCheckpoint(turnId)).toThrow(pattern);
    await expect(new CheckpointManager(root).loadCheckpointAsync(turnId)).rejects.toThrow(pattern);
  };

  const recoveryRoot = () => path.join(root, '.agent_recovery');
  const snapshotsRoot = () => path.join(recoveryRoot(), 'snapshots');
  const manifestPath = (turnId: string) => path.join(recoveryRoot(), 'checkpoints', `${turnId}.json`);
  const readManifest = (turnId: string) => JSON.parse(fs.readFileSync(manifestPath(turnId), 'utf8'));
  const writeManifest = (turnId: string, manifest: unknown) => {
    fs.writeFileSync(manifestPath(turnId), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  };
  const bindingDir = (turnId: string, relPath: string) => path.join(snapshotsRoot(), turnId, sha(relPath));

  it('rejects unnormalized external baseline directory paths in sync, async and reconciliation loads', async () => {
    const turnId = 'turn-baseline-dir-unnormalized';
    fs.mkdirSync(path.join(root, 'base'));
    fs.writeFileSync(path.join(root, 'base', 'child.txt'), 'turn-entry', 'utf8');
    await new A9WorkspaceService(root).freezeTurnBaseline(turnId);
    const genuine = readManifest(turnId).externalBaseline.directories.base.snapshotPath as string;
    expect(genuine).toBe(path.join(bindingDir(turnId, 'base'), 'baseline.dir'));
    const pristine = fs.readFileSync(manifestPath(turnId));
    // Validation hashes the lexically resolved path; undo would use the manifest string verbatim.
    const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-baseline-dir-outside-'));
    fs.mkdirSync(path.join(outsideRoot, 'inner'));
    fs.mkdirSync(path.join(outsideRoot, 'baseline.dir'));
    fs.writeFileSync(path.join(outsideRoot, 'baseline.dir', 'outside-marker.txt'), 'outside', 'utf8');
    const evilLink = path.join(bindingDir(turnId, 'base'), 'evilLink');
    const linked = tryLink(path.join(outsideRoot, 'inner'), evilLink);
    const relative = path.relative(process.cwd(), genuine);
    const cases: Array<[string, string | undefined]> = [
      ['link then parent segment', linked ? `${evilLink}${path.sep}..${path.sep}baseline.dir` : undefined],
      ['current directory segment', `${bindingDir(turnId, 'base')}${path.sep}.${path.sep}baseline.dir`],
      ['relative path', path.isAbsolute(relative) ? undefined : relative],
    ];
    const pattern = /checkpoint external baseline directory binding is invalid: base/;
    fs.rmSync(path.join(root, 'base'), { recursive: true, force: true });
    let executed = 0;
    try {
      for (const [label, candidate] of cases) {
        if (candidate === undefined) continue;
        executed += 1;
        // Lexically the candidate names the genuine snapshot; the kernel may not.
        expect(path.resolve(candidate)).toBe(genuine);
        // POSIX kernels follow the link before `..`, reaching the outside tree.
        // Win32 folds `..` lexically before traversing the junction; the manager
        // still rejects the unnormalized path on every platform below.
        if (process.platform !== 'win32' && label.startsWith('link')) expect(fs.readdirSync(candidate)).toEqual(['outside-marker.txt']);
        const manifest = JSON.parse(pristine.toString('utf8'));
        manifest.externalBaseline.directories.base.snapshotPath = candidate;
        writeManifest(turnId, manifest);
        const tampered = fs.readFileSync(manifestPath(turnId));
        await expectColdLoadRejects(turnId, pattern);
        // Reconciliation must not copy the path into a change record or persist anything.
        const service = new A9WorkspaceService(root);
        await expect(service.reconcilePendingExternalBaseline(turnId)).rejects.toThrow(pattern);
        expect(() => service.getCheckpointManager().undoTurn(turnId)).toThrow(pattern);
        expect(fs.readFileSync(manifestPath(turnId))).toEqual(tampered);
        expect(fs.existsSync(path.join(root, 'base'))).toBe(false);
        expect(fs.readdirSync(genuine)).toEqual([]);
      }
    } finally {
      if (linked) fs.unlinkSync(evilLink);
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
    expect(executed).toBeGreaterThanOrEqual(process.platform === 'win32' ? 1 : cases.length);

    fs.writeFileSync(manifestPath(turnId), pristine);
    const service = new A9WorkspaceService(root);
    const reconciled = await service.reconcilePendingExternalBaseline(turnId);
    const persisted = readManifest(turnId);
    expect(persisted.changes.base.originalSnapshotPath).toBe(genuine);
    expect(service.getCheckpointManager().confirmExternalUndo(turnId, reconciled!.confirmationId)).toBe(true);
    const outcome = service.getCheckpointManager().undoTurn(turnId);
    expect(outcome.errors).toEqual([]);
    expect(outcome.drifted).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'base', 'child.txt'), 'utf8')).toBe('turn-entry');
    expect(fs.existsSync(path.join(root, 'base', 'outside-marker.txt'))).toBe(false);
  });

  type Target = 'originalSnapshotPath' | 'currentStateSnapshotPath' | 'externalBaseline';
  const targets: Array<[Target, string, string]> = [
    ['originalSnapshotPath', 'assets', 'original.dir'],
    ['currentStateSnapshotPath', 'node', 'current.dir'],
    ['externalBaseline', 'base', 'baseline.dir'],
  ];
  const patternFor = (target: Target, relPath: string) => (target === 'externalBaseline'
    ? new RegExp(`checkpoint external baseline directory (${relPath} is a link|binding is invalid: ${relPath})`)
    : new RegExp(`${relPath}\\.${target} (is a link|is not bound to its turn and file path)`));

  /** Builds every directory snapshot kind for one Turn from identical workspace contents. */
  const buildTurn = async (turnId: string) => {
    for (const name of ['assets', 'node', 'base']) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'assets', 'value.txt'), 'assets', 'utf8');
    fs.writeFileSync(path.join(root, 'node'), 'node file', 'utf8');
    fs.mkdirSync(path.join(root, 'base'));
    const service = new A9WorkspaceService(root);
    await service.freezeTurnBaseline(turnId);
    const manager = service.getCheckpointManager();
    manager.recordPreMutation(turnId, 'assets');
    manager.recordPreMutation(turnId, 'node');
    fs.rmSync(path.join(root, 'node'));
    fs.mkdirSync(path.join(root, 'node'));
    fs.writeFileSync(path.join(root, 'node', 'value.txt'), 'node dir', 'utf8');
    manager.recordPreMutation(turnId, 'node');
    const manifest = readManifest(turnId);
    expect(path.basename(manifest.changes.assets.originalSnapshotPath)).toBe('original.dir');
    expect(path.basename(manifest.changes.node.currentStateSnapshotPath)).toBe('current.dir');
    expect(path.basename(manifest.externalBaseline.directories.base.snapshotPath)).toBe('baseline.dir');
  };

  /** Keeps only the directory snapshot under test, so no other artifact can refuse first. */
  const isolate = (turnId: string, target: Target) => {
    const manifest = readManifest(turnId);
    if (target === 'externalBaseline') {
      manifest.changes = {};
      manifest.externalBaseline.files = {};
      manifest.externalBaseline.directories = { base: manifest.externalBaseline.directories.base };
    } else {
      const relPath = target === 'originalSnapshotPath' ? 'assets' : 'node';
      const record = manifest.changes[relPath];
      delete record.originalBlobPath;
      delete record.originalHash;
      manifest.changes = { [relPath]: record };
      delete manifest.externalBaseline;
    }
    writeManifest(turnId, manifest);
    return fs.readFileSync(manifestPath(turnId));
  };
  const setField = (turnId: string, target: Target, relPath: string, value: string) => {
    const manifest = readManifest(turnId);
    if (target === 'externalBaseline') manifest.externalBaseline.directories[relPath].snapshotPath = value;
    else manifest.changes[relPath][target] = value;
    writeManifest(turnId, manifest);
  };
  const getField = (turnId: string, target: Target, relPath: string): string => {
    const manifest = readManifest(turnId);
    return target === 'externalBaseline'
      ? manifest.externalBaseline.directories[relPath].snapshotPath
      : manifest.changes[relPath][target];
  };

  it.each(targets)('rejects %s reached through a linked alias of its binding directory', async (target, relPath, name) => {
    const turnId = `turn-dir-alias-${relPath}`;
    await buildTurn(turnId);
    const pristine = isolate(turnId, target);
    const genuine = getField(turnId, target, relPath);
    expect(new CheckpointManager(root).loadCheckpoint(turnId)).not.toBeNull();
    const alias = path.join(snapshotsRoot(), 'other-alias');
    if (!tryLink(bindingDir(turnId, relPath), alias)) return;
    try {
      const candidate = path.join(alias, name);
      // The alias resolves to the genuine bound bytes.
      expect(fs.realpathSync(candidate)).toBe(fs.realpathSync(genuine));
      setField(turnId, target, relPath, candidate);
      await expectColdLoadRejects(turnId, patternFor(target, relPath));
    } finally {
      fs.unlinkSync(alias);
    }
    fs.writeFileSync(manifestPath(turnId), pristine);
    expect(getField(turnId, target, relPath)).toBe(genuine);
    expect(new CheckpointManager(root).loadCheckpoint(turnId)).not.toBeNull();
    expect(await new CheckpointManager(root).loadCheckpointAsync(turnId)).not.toBeNull();
  });

  it.each(targets)('rejects %s when turn-2 binding or Turn directories link to turn-1', async (target, relPath, name) => {
    const first = `turn-1-${relPath}`;
    const second = `turn-2-${relPath}`;
    await buildTurn(first);
    await buildTurn(second);
    isolate(second, target);
    expect(getField(second, target, relPath)).toBe(path.join(bindingDir(second, relPath), name));
    expect(new CheckpointManager(root).loadCheckpoint(second)).not.toBeNull();
    const redirect = async (genuineDir: string, otherDir: string) => {
      const moved = `${genuineDir}-moved`;
      fs.renameSync(genuineDir, moved);
      if (!tryLink(otherDir, genuineDir)) {
        fs.renameSync(moved, genuineDir);
        return;
      }
      try {
        // The genuine manifest path now resolves to turn-1 bytes with an identical tree hash.
        expect(fs.realpathSync(getField(second, target, relPath)))
          .toBe(fs.realpathSync(path.join(bindingDir(first, relPath), name)));
        await expectColdLoadRejects(second, patternFor(target, relPath));
      } finally {
        fs.unlinkSync(genuineDir);
        fs.renameSync(moved, genuineDir);
      }
    };
    await redirect(bindingDir(second, relPath), bindingDir(first, relPath));
    await redirect(path.join(snapshotsRoot(), second), path.join(snapshotsRoot(), first));
    expect(new CheckpointManager(root).loadCheckpoint(second)).not.toBeNull();
    expect(await new CheckpointManager(root).loadCheckpointAsync(second)).not.toBeNull();
  });
});
