import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';
import { A9PersistenceManager } from '../src';

let root: string;
let dataRoot: string;
let databasePath: string;
let manager: A9PersistenceManager;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-storage-')));
  dataRoot = path.join(root, 'data');
  fs.mkdirSync(dataRoot);
  databasePath = path.join(dataRoot, 'a9-state.db');
  const opened = A9PersistenceManager.open({
    databasePath, dataRoot, openDatabase: (file, options) => new Database(file, options) as any,
  });
  if (opened.status !== 'ready') throw new Error(opened.status);
  manager = opened.manager;
});

afterEach(() => {
  jest.restoreAllMocks();
  manager?.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function writeFixture(relative: string, bytes: number): string {
  const absolute = path.join(root, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, Buffer.alloc(bytes, 0x61));
  return absolute;
}

it('measures database, existing recovery data, backups and logs without changing bytes or SQLite settings', () => {
  const workspaceRoot = path.join(root, '中文 工作区');
  const logDir = path.join(root, 'shell logs');
  const files = [
    writeFixture('中文 工作区/.agent_recovery/checkpoints/turn.json', 9),
    writeFixture('中文 工作区/.agent_recovery/snapshots/turn/original.bin', 13),
    writeFixture('中文 工作区/.agent_recovery/blobs/blob.bin', 17),
    writeFixture('data/backups/old.db', 19),
    writeFixture('shell logs/command.stdout.log', 23),
    databasePath, databasePath + '-wal', databasePath + '-shm',
  ];
  manager.db.exec('CREATE TABLE test_pages (content); INSERT INTO test_pages VALUES (zeroblob(65536)); DROP TABLE test_pages;');
  const pageCount = manager.db.pragma('page_count', { simple: true });
  const freelistCount = Number(manager.db.pragma('freelist_count', { simple: true }));
  const pageSize = Number(manager.db.pragma('page_size', { simple: true }));
  const synchronous = Number(manager.db.pragma('synchronous', { simple: true }));
  expect(freelistCount).toBeGreaterThan(0);
  const bytes = files.map(file => fs.readFileSync(file));
  const pragma = jest.spyOn(manager.db, 'pragma');

  const result = manager.getStorageDiagnostics({ workspaceRoot, logDir });

  expect(result.issues).toEqual([]);
  expect(result.sqlite).toEqual({
    database: { exists: true, bytes: bytes[5].length },
    wal: { exists: true, bytes: bytes[6].length },
    shm: { exists: true, bytes: bytes[7].length },
    pageCount, freelistCount, pageSize, reclaimableBytes: freelistCount * pageSize,
    synchronous: { value: synchronous, name: ['OFF', 'NORMAL', 'FULL', 'EXTRA'][synchronous] },
  });
  expect(pragma.mock.calls).toEqual(['page_count', 'freelist_count', 'page_size', 'synchronous']
    .map(name => [name, { simple: true }]));
  expect(result.recovery).toMatchObject({
    exists: true, bytes: 39, files: 3, directories: 5, skippedLinks: 0,
    manifests: { exists: true, bytes: 9, files: 1, directories: 1 },
    snapshots: { exists: true, bytes: 13, files: 1, directories: 2 },
  });
  expect(result.backups).toMatchObject({ exists: true, bytes: 19, files: 1 });
  expect(result.shellLogs).toMatchObject({ exists: true, bytes: 23, files: 1 });
  expect(files.map(file => fs.readFileSync(file))).toEqual(bytes);
  expect(manager.db.pragma('synchronous', { simple: true })).toBe(synchronous);
});

it('handles absent directories using the runner default log path and skips an unconfirmed pragma', () => {
  const workspaceRoot = path.join(root, 'missing workspace');
  jest.spyOn(require('os'), 'tmpdir').mockReturnValue(root);
  const original = manager.db.pragma.bind(manager.db);
  jest.spyOn(manager.db, 'pragma').mockImplementation((name, options) => {
    if (name === 'freelist_count') throw Object.assign(new Error('sensitive path'), { code: 'SQLITE_IOERR' });
    return original(name, options);
  });
  const absent = { exists: false, bytes: 0, files: 0, directories: 0, skippedLinks: 0 };

  const missing = manager.getStorageDiagnostics({ workspaceRoot });
  expect(missing.backups).toEqual(absent);
  expect(missing.shellLogs).toEqual(absent);
  expect(missing.recovery).toEqual({ ...absent, manifests: absent, snapshots: absent });
  expect(missing.sqlite).toMatchObject({ freelistCount: null, reclaimableBytes: null });
  expect(missing.issues).toEqual([{ area: 'sqlite', operation: 'freelist_count', code: 'SQLITE_IOERR', count: 1 }]);

  writeFixture('win7-agent-shell-logs/default.log', 7);
  expect(manager.getStorageDiagnostics({ workspaceRoot }).shellLogs).toMatchObject({ exists: true, bytes: 7, files: 1 });
});

it('does not traverse symbolic links or junctions and reports unreadable entries without paths', () => {
  const workspaceRoot = path.join(root, 'workspace');
  const snapshots = path.join(workspaceRoot, '.agent_recovery', 'snapshots');
  writeFixture('workspace/.agent_recovery/snapshots/visible.bin', 4);
  const locked = writeFixture('workspace/.agent_recovery/snapshots/sensitive-name.bin', 5);
  const outside = path.dirname(writeFixture('outside/foreign.bin', 1024));
  const junction = path.join(snapshots, 'junction');
  const workspaceLink = path.join(root, 'workspace-link');
  fs.symlinkSync(outside, junction, 'junction');
  fs.symlinkSync(workspaceRoot, workspaceLink, 'junction');
  const actualLstat = fs.lstatSync;
  const mutableFs: typeof fs = require('fs');
  const readDir = jest.spyOn(mutableFs, 'readdirSync');
  const inspect = jest.spyOn(mutableFs, 'lstatSync').mockImplementation(((
    file: fs.PathLike, options?: { bigint?: false; throwIfNoEntry?: boolean },
  ) => {
    if (file === locked) throw Object.assign(new Error(locked), { code: 'EACCES' });
    return actualLstat(file, options);
  }) as typeof fs.lstatSync);

  const options = { workspaceRoot, logDir: path.join(root, 'missing log dir') };
  const result = manager.getStorageDiagnostics(options);
  expect(result.recovery.snapshots).toEqual({ exists: true, bytes: 4, files: 1, directories: 1, skippedLinks: 1 });
  expect(result.issues).toEqual(expect.arrayContaining([
    { area: 'recovery', operation: 'lstat', code: 'EACCES', count: 1 },
    { area: 'recovery', operation: 'type', code: 'REPARSE_POINT', count: 1 },
  ]));
  expect(readDir.mock.calls.every(([file]) => file !== junction)).toBe(true);
  expect(inspect.mock.calls.every(([file]) => file !== junction)).toBe(true);
  expect(JSON.stringify(result)).not.toContain('sensitive-name.bin');

  const skipped = manager.getStorageDiagnostics({ ...options, workspaceRoot: workspaceLink });
  expect(skipped.recovery).toMatchObject({ exists: null, bytes: 0, skippedLinks: 1 });
  expect(inspect.mock.calls.every(([file]) => file !== path.join(workspaceLink, '.agent_recovery'))).toBe(true);
});
