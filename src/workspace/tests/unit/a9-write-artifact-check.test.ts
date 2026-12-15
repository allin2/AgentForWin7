import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { A9WorkspaceService } from '../../src';

const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const name = '目录/文本.txt';
const turnId = 'checked-turn';
let root: string, work: string, file: string, service: A9WorkspaceService;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-checked-')));
  work = path.join(root, 'work');
  file = path.join(work, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  service = new A9WorkspaceService(work);
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function afterPost(change: () => void) {
  const manager = service.getCheckpointManager();
  const post = manager.recordPostMutation.bind(manager);
  return jest.spyOn(manager, 'recordPostMutation').mockImplementationOnce((...args) => {
    post(...args);
    change();
  });
}

it.each([
  ['utf-8', Buffer.from('甲\n'), Buffer.from('乙\n'), Buffer.from('丙\n')],
  ['utf-8', Buffer.from('\ufeff甲\r\n'), Buffer.from('\ufeff乙\r\n'), Buffer.from('\ufeff丙\r\n')],
  ['gbk', Buffer.from('bcd70d0a', 'hex'), Buffer.from('d2d20d0a', 'hex'), Buffer.from('b1fb0d0a', 'hex')],
] as const)('checks final %s bytes for overwrite and edit and restores original bytes', async (encoding, original, second, third) => {
  fs.writeFileSync(file, original);
  await service.read(name, { encoding });
  const result = await service.write(name, '乙' + (original.includes(13) ? '\r\n' : '\n'), { turnId });
  expect(result.artifactCheck).toEqual({ kind: 'workspace_write', identityVerified: true, matched: true,
    expectedSha256: sha(second), actualSha256: sha(second) });
  expect(fs.readFileSync(file)).toEqual(second);
  const edit = await service.edit(name, '乙', '丙', { turnId });
  expect(edit.artifactCheck).toEqual({ kind: 'workspace_write', identityVerified: true, matched: true,
    expectedSha256: sha(third), actualSha256: sha(third) });
  expect(fs.readFileSync(file)).toEqual(third);
  expect(new A9WorkspaceService(work).getCheckpointManager().undoTurn(turnId).errors).toEqual([]);
  expect(fs.readFileSync(file)).toEqual(original);
});

it('binds newly created parents, hashes multiple chunks and never checkpoints a no-op', async () => {
  const target = 'new/sub/empty.txt';
  const content = 'x'.repeat(131072) + 'end';
  expect((await service.write(target, content)).artifactCheck).toMatchObject({ matched: true, actualSha256: sha(content) });
  const pre = jest.spyOn(service.getCheckpointManager(), 'recordPreMutation');
  expect(await service.edit(target, 'end', 'end', { turnId })).toMatchObject({
    noOp: true, replaced: false, artifactCheck: { noOp: true, matched: true, actualSha256: sha(content) },
  });
  expect(pre).not.toHaveBeenCalled();
  expect(service.getCheckpointManager().loadCheckpoint(turnId)).toBeUndefined();
});

it('keeps the published edit and undo evidence but rejects a tampered baseline', async () => {
  fs.writeFileSync(file, 'original');
  await service.read(name);
  const post = afterPost(() => fs.writeFileSync(file, 'tampered'));
  const result = await service.edit(name, 'original', 'expected', { turnId });
  expect(post).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ replaced: true, artifactCheck: { identityVerified: true, matched: false,
    mismatchReason: 'sha256_mismatch', actualSha256: sha('tampered'), expectedSha256: sha('expected') } });
  await expect(service.write(name, 'again')).rejects.toHaveProperty('code', 'READ_REQUIRED');
  const manager = new A9WorkspaceService(work).getCheckpointManager();
  expect(manager.loadCheckpoint(turnId)?.changes[name]).toMatchObject({ originalHash: sha('original'), newHash: sha('expected') });
  expect(manager.undoTurn(turnId).drifted).toHaveLength(1);
  expect(fs.readFileSync(file, 'utf8')).toBe('tampered');
});

// NTFS can deny an ancestor rename while the publication descriptor is open.
function denyDirectoryRename(directory: string, rename = fs.renameSync) {
  return jest.spyOn(require('fs') as typeof fs, 'renameSync').mockImplementation((from, to) => {
    if (from === directory) throw Object.assign(new Error('open descendant'), { code: 'EPERM' });
    rename(from, to);
  });
}

// Return the directory holding the original publication. If an open child
// blocks the move, expose a different real directory's identity at this path.
// Keep the published file and its descriptor intact so only the anchor can
// reveal drift. Move just the temporary leaf to make room for a real decoy.
function displaceDirectory(directory: string, moved: string, temporary?: string): string {
  try {
    fs.renameSync(directory, moved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    fs.mkdirSync(moved);
    if (temporary) fs.renameSync(temporary, path.join(moved, path.basename(temporary)));
    const stat = fs.statSync;
    jest.spyOn(require('fs') as typeof fs, 'statSync').mockImplementation((target, options) =>
      stat(target === directory ? moved : target, options));
    return directory;
  }
  fs.mkdirSync(directory);
  return moved;
}

it.each(['leaf', 'parent', 'root', 'symlink', 'locked parent', 'locked root'])('refuses same bytes after %s replacement', async location => {
  const moved = path.join(root, 'moved');
  const target = location.endsWith('parent') ? path.dirname(file) : location.endsWith('root') ? work : file;
  const denied = location.startsWith('locked') && denyDirectoryRename(target);
  let original = moved;
  const post = afterPost(() => {
    if (target === file) fs.renameSync(target, moved);
    else original = displaceDirectory(target, moved);
    if (original === target) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (location === 'symlink') fs.symlinkSync(moved, file);
    else fs.writeFileSync(file, 'same');
  });
  const result = await service.write(name, 'same', { turnId });
  if (denied) expect(denied).toHaveBeenCalledWith(target, moved);
  expect(post).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ created: true, artifactCheck: { identityVerified: false, matched: false,
    mismatchReason: 'identity_unverified', expectedSha256: sha('same') } });
  // Cold recovery requires the original absolute paths and refuses redirected entries.
  jest.restoreAllMocks();
  if (original !== target) {
    fs.renameSync(target, path.join(root, 'replacement'));
    fs.renameSync(moved, target);
  }
  expect(fs.readFileSync(file, 'utf8')).toBe('same');
  const manager = new A9WorkspaceService(work).getCheckpointManager();
  expect(manager.loadCheckpoint(turnId)?.changes[name].newHash).toBe(sha('same'));
});

it('binds the sibling itself before rename and never snapshots a redirected target', async () => {
  const rename = fs.renameSync;
  const post = jest.spyOn(service.getCheckpointManager(), 'recordPostMutation');
  let replaced = false;
  jest.spyOn(require('fs'), 'renameSync').mockImplementation((from: any, to: any) => {
    rename(from, to);
    if (to === file) {
      rename(file, path.join(root, 'saved'));
      fs.writeFileSync(file, 'same');
      replaced = true;
    }
  });
  const result = await service.write(name, 'same', { turnId });
  expect(replaced).toBe(true);
  expect(post).not.toHaveBeenCalled();
  expect(result.artifactCheck).toMatchObject({ matched: false, identityVerified: false });
  expect(service.getCheckpointManager().loadCheckpoint(turnId)?.changes[name].action).toBe('create');
});

it('reports checkpoint failure without denying publication or discarding a durable undo', async () => {
  afterPost(() => { throw new Error('injected checkpoint failure'); });
  await expect(service.write(name, 'expected', { turnId })).rejects.toMatchObject({
    published: true, path: name, bytesWritten: 8, message: expect.stringContaining('文件已发布'),
    artifactCheck: { matched: false, mismatchReason: 'checkpoint_failed',
      actualSha256: sha('expected'), identityVerified: true } });
  expect(fs.readFileSync(file, 'utf8')).toBe('expected');
  expect(new A9WorkspaceService(work).getCheckpointManager().undoTurn(turnId).errors).toEqual([]);
  expect(fs.existsSync(file)).toBe(false);
});

it('retains the original snapshot when recording the post state fails before persistence', async () => {
  fs.writeFileSync(file, 'original');
  await service.read(name);
  jest.spyOn(service.getCheckpointManager(), 'recordPostMutation').mockImplementationOnce(() => {
    throw new Error('injected failure');
  });
  await expect(service.write(name, 'published', { turnId })).rejects.toMatchObject({
    published: true, artifactCheck: { matched: false, mismatchReason: 'checkpoint_failed',
      identityVerified: true, actualSha256: sha('published') } });
  expect(fs.readFileSync(file, 'utf8')).toBe('published');
  const recorded = new A9WorkspaceService(work).getCheckpointManager().loadCheckpoint(turnId)?.changes[name];
  expect(recorded?.originalHash).toBe(sha('original'));
  expect(fs.readFileSync(recorded!.originalBlobPath!, 'utf8')).toBe('original');
});

it('does not claim a match when read-back stops early', async () => {
  afterPost(() => { jest.spyOn(require('fs'), 'readSync').mockReturnValueOnce(0); });
  expect(await service.write(name, 'data', { turnId })).toMatchObject({ created: true,
    artifactCheck: { matched: false, identityVerified: false, mismatchReason: 'readback_failed' } });
  expect(fs.readFileSync(file, 'utf8')).toBe('data');
});

it.each(['native', 'locked'])('reports a linked Office copy after %s parent drift and never unlinks a replacement temporary', async mode => {
  const link = fs.linkSync;
  const destination = path.join(work, '目录', 'report.xlsx');
  const moved = path.join(root, 'moved');
  const denied = mode === 'locked' && denyDirectoryRename(path.dirname(destination));
  const warning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
  let original = '';
  let decoy = '';
  jest.spyOn(require('fs'), 'linkSync').mockImplementation((from: any, to: any) => {
    link(from, to);
    if (to !== destination) return;
    original = displaceDirectory(path.dirname(destination), moved, from);
    decoy = from;
    fs.writeFileSync(decoy, 'other');
  });
  const result = await service.writeDocumentCopy('目录/report.xlsx', Buffer.from('published'), { turnId });
  if (denied) expect(denied).toHaveBeenCalledWith(path.dirname(destination), moved);
  expect(result).toMatchObject({ created: true, artifactCheck: {
    matched: false, identityVerified: false, mismatchReason: 'identity_unverified',
  } });
  expect(warning).toHaveBeenCalledWith(expect.any(String), { code: 'A9_OFFICE_TEMP_CLEANUP_FAILED' });
  expect(fs.readFileSync(path.join(original, 'report.xlsx'), 'utf8')).toBe('published');
  expect(fs.readFileSync(decoy, 'utf8')).toBe('other');
});

it.each(['write', 'edit', 'office', 'identical'])('cold undo preserves a competing %s file at checkpoint entry', async op => {
  const bytes = op === 'office' ? Buffer.from([0x50, 0x4b, 0, 0xff]) : Buffer.from('published');
  const foreign = op === 'identical' ? bytes : Buffer.from('foreign');
  if (op === 'edit') {
    fs.writeFileSync(file, 'original');
    await service.read(name);
  }
  const manager = service.getCheckpointManager();
  const post = manager.recordPostMutation.bind(manager);
  const inject = jest.spyOn(manager, 'recordPostMutation').mockImplementationOnce((...args) => {
    if (op !== 'write') fs.renameSync(file, path.join(root, 'saved'));
    fs.writeFileSync(file, foreign);
    post(...args);
  });
  const result = op === 'office' ? await service.writeDocumentCopy(name, bytes, { turnId }) :
    op === 'edit' ? await service.edit(name, 'original', 'published', { turnId }) :
      await service.write(name, 'published', { turnId });
  expect(inject).toHaveBeenCalledTimes(1);
  expect(result.artifactCheck).toMatchObject({
    matched: false, expectedSha256: sha(bytes), identityVerified: op === 'write',
    mismatchReason: op === 'write' ? 'sha256_mismatch' : 'identity_unverified',
  });
  if (op === 'write') expect(result.artifactCheck.actualSha256).toBe(sha(foreign));
  const cold = new A9WorkspaceService(work).getCheckpointManager();
  const record = cold.loadCheckpoint(turnId)!.changes[name];
  expect(record.publicationDrift).toBe(true);
  expect(record.newHash).toBe(sha(bytes));
  expect(fs.readFileSync(record.newBlobPath!)).toEqual(bytes);
  if (op === 'edit') expect(fs.readFileSync(record.originalBlobPath!, 'utf8')).toBe('original');
  const current = fs.lstatSync(file, { bigint: true });
  const outcome = cold.undoTurn(turnId);
  expect(outcome).toMatchObject({ restored: [], errors: [], drifted: [expect.stringContaining(name)] });
  expect(fs.lstatSync(file, { bigint: true }).ino).toBe(current.ino);
  expect(fs.readFileSync(file)).toEqual(foreign);
});

it('does not re-adopt foreign bytes during end-of-turn collection', async () => {
  const baseline = await service.freezeTurnBaseline(turnId);
  afterPost(() => fs.writeFileSync(file, 'foreign'));
  expect((await service.write(name, 'published', { turnId })).artifactCheck.matched).toBe(false);
  await service.collectExternalChanges(turnId, baseline);
  const cold = new A9WorkspaceService(work).getCheckpointManager();
  expect(cold.loadCheckpoint(turnId)?.changes[name]).toMatchObject({ publicationDrift: true, newHash: sha('published') });
  expect(cold.undoTurn(turnId).drifted).toHaveLength(1);
  expect(fs.readFileSync(file, 'utf8')).toBe('foreign');
});

it('blocks late identical-byte replacement on restart and accepts a subsequent checked write', async () => {
  afterPost(() => {
    fs.renameSync(file, path.join(root, 'saved'));
    fs.writeFileSync(file, 'same');
  });
  const result = await service.write(name, 'same', { turnId });
  expect(result.artifactCheck).toMatchObject({ matched: false, identityVerified: false });
  const cold = new A9WorkspaceService(work);
  expect(cold.getCheckpointManager().undoTurn(turnId).drifted).toHaveLength(1);
  expect(fs.readFileSync(file, 'utf8')).toBe('same');
  await cold.read(name);
  expect((await cold.write(name, 'next', { turnId })).artifactCheck.matched).toBe(true);
  expect(new A9WorkspaceService(work).getCheckpointManager().undoTurn(turnId).drifted).toEqual([]);
  expect(fs.existsSync(file)).toBe(false);
});

describe.each(['create', 'edit'])('%s publication confirmation', action => {
  beforeEach(async () => {
    if (action === 'edit') {
      fs.writeFileSync(file, 'original');
      await service.read(name);
    }
  });

  const publish = () => action === 'edit' ? service.edit(name, 'original', 'issued', { turnId }) :
    service.write(name, 'issued', { turnId });
  const ioError = () => Object.assign(new Error('injected EIO'), { code: 'EIO' });

  it.each(['post', 'drift manifest'])('protects a same-byte replacement after EIO in %s', async fault => {
    const manager = service.getCheckpointManager();
    const manifest = path.join(manager.getRecoveryRoot(), 'checkpoints', turnId + '.json');
    const rename = fs.renameSync;
    let first, failures = 0;
    afterPost(() => {
      first = JSON.parse(fs.readFileSync(manifest, 'utf8')).changes[name];
      rename(file, path.join(root, 'held'));
      fs.writeFileSync(file, 'issued');
      if (fault === 'post') {
        failures++;
        throw ioError();
      }
      jest.spyOn(require('fs') as typeof fs, 'renameSync').mockImplementation((from, to) => {
        if (to === manifest && JSON.parse(fs.readFileSync(from, 'utf8')).changes[name].publicationDrift) {
          failures++;
          throw ioError();
        }
        rename(from, to);
      });
    });
    if (fault === 'post') {
      await expect(publish()).rejects.toMatchObject({ published: true, code: 'EIO',
        artifactCheck: { matched: false, identityVerified: false, mismatchReason: 'checkpoint_failed' } });
    } else {
      await expect(publish()).resolves.toMatchObject({
        artifactCheck: { matched: false, identityVerified: false, mismatchReason: 'identity_unverified' } });
      expect(manager.getRecoveryDiagnostics()).toContainEqual(expect.objectContaining({
        code: 'A9_PUBLICATION_DRIFT_NOT_PERSISTED',
      }));
    }
    expect(failures).toBe(1);
    const replacement = fs.statSync(file, { bigint: true }).ino;
    const cold = new A9WorkspaceService(work).getCheckpointManager();
    const record = cold.loadCheckpoint(turnId)!.changes[name];
    const undo = cold.undoTurn(turnId);
    expect({ undo, content: fs.existsSync(file) && fs.readFileSync(file, 'utf8') }).toEqual({
      undo: { restored: [], errors: [], drifted: [expect.stringContaining(name)] }, content: 'issued',
    });
    expect(fs.statSync(file, { bigint: true }).ino).toBe(replacement);
    expect(first).toMatchObject({ publicationPending: true, newHash: sha('issued') });
    expect(record).toMatchObject({ publicationPending: true, newHash: sha('issued') });
    if (action === 'edit') expect(fs.readFileSync(record.originalBlobPath!, 'utf8')).toBe('original');
  });

  it.each(['writeSync', 'renameSync'])('blocks cold undo after a replacement during unlock %s', async phase => {
    const mutable: typeof fs = require('fs');
    const manifest = path.join(service.getCheckpointManager().getRecoveryRoot(), 'checkpoints', turnId + '.json');
    const { renameSync, writeSync } = fs;
    const held = path.join(root, 'held');
    // Node 16 writeFileSync re-enters the manifest writeSync spy with raw file bytes.
    const competing = path.join(root, 'competing');
    fs.writeFileSync(competing, 'issued', 'utf8');
    let replacements = 0;
    let unlockRenames = 0;
    const replace = () => {
      replacements += 1;
      renameSync(file, held);
      renameSync(competing, file);
    };
    afterPost(() => {
      jest.spyOn(mutable, 'renameSync').mockImplementation((from, to) => {
        if (to === manifest) {
          const staged = JSON.parse(fs.readFileSync(from, 'utf8')).changes[name];
          if (!staged.publicationPending && !staged.publicationDrift) {
            unlockRenames += 1;
            if (phase === 'renameSync') replace();
          }
        }
        renameSync(from, to);
      });
      if (phase === 'writeSync') {
        jest.spyOn(mutable, 'writeSync').mockImplementation((...args) => {
          const written = Reflect.apply(writeSync, fs, args);
          const [, buffer] = args;
          if (Buffer.isBuffer(buffer) && written === buffer.length) {
            const staged = JSON.parse(buffer.toString('utf8')).changes[name];
            if (!staged.publicationPending && !staged.publicationDrift) replace();
          }
          return written;
        });
      }
    });

    const result = await publish();
    jest.restoreAllMocks();
    expect(replacements).toBe(1);
    const replacement = fs.statSync(file, { bigint: true }).ino;
    expect(replacement).not.toBe(fs.statSync(held, { bigint: true }).ino);
    const cold = new A9WorkspaceService(work).getCheckpointManager();
    const record = cold.loadCheckpoint(turnId)!.changes[name];
    const undo = cold.undoTurn(turnId);
    expect({ check: result.artifactCheck, undo, content: fs.existsSync(file) && fs.readFileSync(file, 'utf8') })
      .toMatchObject({
        check: { matched: false, identityVerified: false, mismatchReason: 'identity_unverified' },
        undo: { restored: [], errors: [], drifted: [expect.stringContaining(name)] },
        content: 'issued',
      });
    expect(unlockRenames).toBe(phase === 'renameSync' ? 1 : 0);
    expect(record).toMatchObject({ publicationDrift: true, newHash: sha('issued') });
    expect(fs.statSync(file, { bigint: true }).ino).toBe(replacement);
  });

  it('blocks cold undo after a replacement and EIO during the same-turn republication', async () => {
    const { renameSync } = fs;
    const manifest = path.join(service.getCheckpointManager().getRecoveryRoot(), 'checkpoints', turnId + '.json');
    const readRecord = (source: fs.PathLike) => JSON.parse(fs.readFileSync(source, 'utf8')).changes[name];
    await expect(publish()).resolves.toMatchObject({ artifactCheck: { matched: true } });
    expect(readRecord(manifest)).not.toHaveProperty('publicationPending');
    const held = path.join(root, 'held');
    let pendingBeforePublish: boolean | undefined;
    let published = false;
    let failures = 0;
    jest.spyOn(require('fs') as typeof fs, 'renameSync').mockImplementation((from, to) => {
      if (to === file) {
        pendingBeforePublish = readRecord(manifest).publicationPending;
        renameSync(from, to);
        published = true;
        return;
      }
      if (to === manifest && published && failures === 0 && readRecord(from).publicationPending) {
        failures += 1;
        renameSync(file, held);
        fs.writeFileSync(file, 'issued', 'utf8');
        throw ioError();
      }
      renameSync(from, to);
    });

    await expect(service.write(name, 'issued', { turnId })).rejects.toMatchObject({
      published: true, message: expect.stringContaining('injected EIO'),
      artifactCheck: { matched: false, identityVerified: false, mismatchReason: 'checkpoint_failed' },
    });
    jest.restoreAllMocks();
    expect(failures).toBe(1);
    const replacement = fs.statSync(file, { bigint: true }).ino;
    expect(replacement).not.toBe(fs.statSync(held, { bigint: true }).ino);
    const cold = new A9WorkspaceService(work).getCheckpointManager();
    const record = cold.loadCheckpoint(turnId)!.changes[name];
    const undo = cold.undoTurn(turnId);
    expect({ undo, content: fs.existsSync(file) && fs.readFileSync(file, 'utf8') }).toEqual({
      undo: { restored: [], errors: [], drifted: [expect.stringContaining(name)] }, content: 'issued',
    });
    expect(pendingBeforePublish).toBe(true);
    expect(record).toMatchObject({ publicationPending: true, newHash: sha('issued') });
    expect(fs.statSync(file, { bigint: true }).ino).toBe(replacement);
  });

  it('unlocks a verified publication for cold undo', async () => {
    await expect(publish()).resolves.toMatchObject({ artifactCheck: { matched: true } });
    const cold = new A9WorkspaceService(work).getCheckpointManager();
    const record = cold.loadCheckpoint(turnId)!.changes[name];
    expect(record).not.toHaveProperty('publicationPending');
    expect(record).not.toHaveProperty('publicationDrift');
    expect(cold.undoTurn(turnId)).toEqual({ restored: [expect.stringContaining(name)], errors: [], drifted: [] });
    if (action === 'edit') expect(fs.readFileSync(file, 'utf8')).toBe('original');
    else expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps both cached and durable protection when the unlock rename fails', async () => {
    const manager = service.getCheckpointManager();
    const manifest = path.join(manager.getRecoveryRoot(), 'checkpoints', turnId + '.json');
    const rename = fs.renameSync;
    afterPost(() => {
      jest.spyOn(require('fs') as typeof fs, 'renameSync').mockImplementation((from, to) => {
        if (to === manifest) throw ioError();
        rename(from, to);
      });
    });
    await expect(publish()).rejects.toMatchObject({ published: true, message: expect.stringContaining('injected EIO'),
      artifactCheck: { matched: false, identityVerified: true, mismatchReason: 'checkpoint_failed' } });
    jest.restoreAllMocks();
    for (const checkpoints of [manager, new A9WorkspaceService(work).getCheckpointManager()]) {
      expect(checkpoints.loadCheckpoint(turnId)!.changes[name]).toMatchObject({ publicationPending: true });
      expect(checkpoints.undoTurn(turnId).drifted).toEqual([expect.stringContaining(name)]);
    }
    expect(fs.readFileSync(file, 'utf8')).toBe('issued');
  });
});

const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
(gitAvailable ? it : it.skip)('allows cold undo after Git stash restores identical bytes on a new inode', async () => {
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=A9 Test', '-c', 'user.email=a9@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + path.join(root, 'no-hooks'), ...args,
  ], { cwd: work, encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(file, 'original', 'utf8');
  git('add', '--', name);
  git('commit', '-qm', 'baseline');
  await service.read(name, { encoding: 'utf-8' });
  await expect(service.edit(name, 'original', 'issued', { turnId })).resolves.toMatchObject({
    artifactCheck: { matched: true, identityVerified: true },
  });

  const originalPublication = fs.openSync(file, 'r');
  try {
    const publishedInode = fs.fstatSync(originalPublication, { bigint: true }).ino;
    git('stash', 'push', '-q', '-m', 'checked publication');
    expect(fs.readFileSync(file, 'utf8')).toBe('original');
    git('stash', 'pop', '-q');
    expect(fs.readFileSync(file, 'utf8')).toBe('issued');
    expect(fs.statSync(file, { bigint: true }).ino).not.toBe(publishedInode);
  } finally {
    fs.closeSync(originalPublication);
  }
  const cold = new A9WorkspaceService(work).getCheckpointManager();
  expect(cold.undoTurn(turnId)).toEqual({ restored: [expect.stringContaining(name)], errors: [], drifted: [] });
  expect(fs.readFileSync(file, 'utf8')).toBe('original');
});

describe.each(['text', 'office'])('%s temporary ownership', kind => {
  it.each(['before pin', 'after pin', 'different inode', 'locked before pin', 'locked after pin'])('never unlinks an unrelated temporary %s', async phase => {
    const mutable: typeof fs = require('fs');
    const { openSync, closeSync, writeFileSync, renameSync, linkSync } = fs;
    const directory = path.dirname(file);
    const warning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
    let temporary = '', writer = -1, injections = 0;
    const swap = () => {
      writer = -1;
      if (phase === 'different inode') renameSync(temporary, path.join(root, 'held'));
      else {
        if (phase.startsWith('locked')) denyDirectoryRename(directory, renameSync);
        displaceDirectory(directory, path.join(root, 'held'), temporary);
      }
      writeFileSync(temporary, 'unrelated replacement');
      injections++;
    };
    jest.spyOn(mutable, 'openSync').mockImplementation((target, flags, mode) => {
      const fd = openSync(target, flags, mode);
      if (flags === 'wx' && path.dirname(String(target)) === directory &&
          path.basename(String(target)).startsWith(kind === 'office' ? '.office-' : '.tmp-')) {
        temporary = String(target);
        writer = fd;
      }
      return fd;
    });
    if (phase.endsWith('after pin')) {
      // Fail publication after the read handle is pinned but before rename/link succeeds.
      const publish = kind === 'office' ? linkSync : renameSync;
      jest.spyOn(mutable, kind === 'office' ? 'linkSync' : 'renameSync').mockImplementation((from, to) => {
        if (to === file && from === temporary) {
          swap();
          throw new Error('injected publication failure');
        }
        publish(from, to);
      });
    } else if (kind === 'office') {
      jest.spyOn(mutable, 'writeFileSync').mockImplementation((target, data, options) => {
        writeFileSync(target, data, options);
        if (target === writer && writer !== -1 && !injections) swap();
      });
    } else {
      jest.spyOn(mutable, 'closeSync').mockImplementation(fd => {
        closeSync(fd);
        if (fd === writer && !injections) swap();
      });
    }
    const result = kind === 'office' ? service.writeDocumentCopy(name, Buffer.from('office'), { turnId }) :
      service.write(name, 'mine', { turnId });
    await expect(result).rejects.toThrow();
    expect(injections).toBe(1);
    expect(warning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      code: kind === 'office' && phase.endsWith('after pin') ? 'A9_OFFICE_TEMP_CLEANUP_FAILED' : 'A9_ATOMIC_TEMP_CLEANUP_FAILED',
    }));
    expect(fs.readFileSync(temporary, 'utf8')).toBe('unrelated replacement');
    expect(fs.existsSync(file)).toBe(false);
  });
});
