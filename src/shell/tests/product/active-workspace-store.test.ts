import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { createActiveWorkspaceStore, FILE_NAME } = require('../../product/active-workspace-store') as any;
const { createDesktopHost } = require('../../product/desktop-host') as any;

describe('A9 active workspace restart store', () => {
  let root: string;

  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-active-workspace-')); });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('atomically persists and reloads a Chinese and space path without task state', () => {
    const workspaceRoot = path.join(root, '中文 空格项目');
    const dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    const store = createActiveWorkspaceStore({ dataRoot });

    expect(store.load()).toBeNull();
    expect(store.save(fs.realpathSync(workspaceRoot))).toEqual({
      schemaVersion: 1,
      workspacePath: fs.realpathSync(workspaceRoot),
    });
    expect(createActiveWorkspaceStore({ dataRoot }).load()).toEqual({
      schemaVersion: 1,
      workspacePath: fs.realpathSync(workspaceRoot),
    });
    expect(fs.readdirSync(dataRoot)).toEqual([FILE_NAME]);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dataRoot, FILE_NAME), 'utf8'))).sort()).toEqual([
      'schemaVersion',
      'workspacePath',
    ]);
  });

  it('fails closed on a corrupt pointer and preserves its original bytes', () => {
    const dataRoot = path.join(root, 'data');
    fs.mkdirSync(dataRoot, { recursive: true });
    const filePath = path.join(dataRoot, FILE_NAME);
    fs.writeFileSync(filePath, '{broken', 'utf8');
    const before = fs.readFileSync(filePath);
    const store = createActiveWorkspaceStore({ dataRoot });

    expect(() => store.load()).toThrow(expect.objectContaining({ code: 'A9_ACTIVE_WORKSPACE_STORE_CORRUPT' }));
    expect(fs.readFileSync(filePath)).toEqual(before);
  });

  it('flushes an exclusive 0600 pointer and cleans it after a failed flush', () => {
    const dataRoot = path.join(root, 'data');
    const store = createActiveWorkspaceStore({ dataRoot });
    const first = path.join(root, 'first');
    store.save(first);
    const mutableFs: typeof fs = require('fs');
    const open = jest.spyOn(mutableFs, 'openSync');
    const flush = jest.spyOn(mutableFs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('fixture fsync failure'); });
    const close = jest.spyOn(mutableFs, 'closeSync');
    const unlink = jest.spyOn(mutableFs, 'unlinkSync');

    expect(() => store.save(path.join(root, 'second')))
      .toThrow(expect.objectContaining({ code: 'A9_ACTIVE_WORKSPACE_STORE_WRITE_FAILED' }));
    const [temporary] = open.mock.calls.find(([, flags]) => flags === 'wx')!;
    expect(open).toHaveBeenCalledWith(temporary, 'wx', 0o600);
    expect(unlink).toHaveBeenCalledWith(temporary);
    const closeIndex = close.mock.invocationCallOrder.find(order => order > flush.mock.invocationCallOrder[0])!;
    expect(closeIndex).toBeLessThan(unlink.mock.invocationCallOrder[0]);
    expect(store.load().workspacePath).toBe(first);
    expect(fs.readdirSync(dataRoot)).toEqual([FILE_NAME]);
  });

  it('reports cleanup denial after a failed close and preserves the active workspace', () => {
    const dataRoot = path.join(root, 'data');
    const store = createActiveWorkspaceStore({ dataRoot });
    const first = path.join(root, 'first');
    store.save(first);
    const mutableFs: typeof fs = require('fs');
    const closeSync = fs.closeSync;
    const flush = jest.spyOn(mutableFs, 'fsyncSync');
    const failure = Object.assign(new Error('fixture close failure'), { code: 'EIO' });
    const close = jest.spyOn(mutableFs, 'closeSync').mockImplementation(fd => {
      closeSync(fd);
      if (fd === flush.mock.calls[0]?.[0]) throw failure;
    });
    const unlink = jest.spyOn(mutableFs, 'unlinkSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('fixture held file'), { code: 'EPERM' });
    });
    const warning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});

    expect(() => store.save(path.join(root, 'second'))).toThrow(expect.objectContaining({
      code: 'A9_ACTIVE_WORKSPACE_STORE_WRITE_FAILED',
      cleanupFailure: {
        code: 'A9_ACTIVE_WORKSPACE_TEMP_CLEANUP_FAILED',
        operation: 'active_workspace.remove_temporary_file',
        errno: 'EPERM',
      },
    }));
    close.mockRestore();
    expect(unlink).toHaveBeenCalledWith(expect.stringMatching(/\.tmp$/));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('EPERM'),
      expect.objectContaining({ code: 'A9_ACTIVE_WORKSPACE_TEMP_CLEANUP_FAILED' }));
    expect(store.load().workspacePath).toBe(first);
  });

  it('does not bind the host when durable selection cannot be written', async () => {
    const workspaceRoot = path.join(root, 'workspace');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    const host = createDesktopHost({
      onWorkspaceSelected: () => {
        const error = new Error('write failed') as Error & { code?: string };
        error.code = 'A9_ACTIVE_WORKSPACE_STORE_WRITE_FAILED';
        throw error;
      },
    });
    try {
      await expect(host.selectWorkspace(workspaceRoot)).rejects.toMatchObject({
        code: 'A9_ACTIVE_WORKSPACE_STORE_WRITE_FAILED',
      });
      expect(host.getActiveWorkspacePath()).toBeNull();
      expect(host.listSessions()).toEqual([]);
    } finally {
      host.dispose();
    }
  });
});
