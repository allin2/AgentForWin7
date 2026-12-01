import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { atomicWrite, atomicWriteBatch } from '../../src/atomic';

const mutableFs: typeof fs = require('fs');

describe('atomic', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-atomic-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // -----------------------------------------------------------------------
  // atomicWrite
  // -----------------------------------------------------------------------
  describe('atomicWrite', () => {
    it('writes content to a new file', () => {
      const target = path.join(tmpRoot, 'new.txt');
      atomicWrite(target, Buffer.from('hello'));
      expect(fs.readFileSync(target).toString()).toBe('hello');
    });

    it('overwrites an existing file', () => {
      const target = path.join(tmpRoot, 'existing.txt');
      fs.writeFileSync(target, 'old');
      atomicWrite(target, Buffer.from('new'));
      expect(fs.readFileSync(target).toString()).toBe('new');
    });

    it('leaves no temp files behind on success', () => {
      const target = path.join(tmpRoot, 'clean.txt');
      atomicWrite(target, Buffer.from('data'));
      const files = fs.readdirSync(tmpRoot);
      expect(files).toEqual(['clean.txt']);
    });

    it('cleans up temp file when rename fails', () => {
      // Use a directory as target to force rename to fail.
      const dir = path.join(tmpRoot, 'block');
      fs.mkdirSync(dir);
      expect(() => atomicWrite(dir, Buffer.from('x'))).toThrow();
      // No leftover .tmp-* files.
      const files = fs.readdirSync(tmpRoot);
      expect(files.every((f) => !f.startsWith('.tmp-'))).toBe(true);
    });

    it('writes every byte after partial writes and closes the flushed file before rename', () => {
      const target = path.join(tmpRoot, 'partial.txt');
      const content = Buffer.from('中文 data', 'utf8');
      const writeSync = fs.writeSync;
      const write = jest.spyOn(mutableFs, 'writeSync').mockImplementation((
        (fd: number, bytes: Buffer, offset: number, length: number, position: number | null) =>
          writeSync(fd, bytes, offset, Math.min(3, length), position)
      ) as typeof fs.writeSync);
      const flush = jest.spyOn(mutableFs, 'fsyncSync');
      const close = jest.spyOn(mutableFs, 'closeSync');
      const rename = jest.spyOn(mutableFs, 'renameSync');

      atomicWrite(target, content);

      expect(write).toHaveBeenCalledTimes(Math.ceil(content.length / 3));
      expect(flush).toHaveBeenCalledTimes(1);
      expect(write.mock.invocationCallOrder[write.mock.calls.length - 1]).toBeLessThan(flush.mock.invocationCallOrder[0]);
      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
      expect(close.mock.invocationCallOrder[0]).toBeLessThan(rename.mock.invocationCallOrder[0]);
      expect(fs.readFileSync(target)).toEqual(content);
    });

    it('removes the temporary sibling when closing the file reports EIO', () => {
      const target = path.join(tmpRoot, 'target.txt');
      fs.writeFileSync(target, 'before', 'utf8');
      const failure = Object.assign(new Error('fixture close failure'), { code: 'EIO' });
      const closeSync = fs.closeSync;
      jest.spyOn(mutableFs, 'closeSync').mockImplementationOnce(fd => {
        closeSync(fd);
        throw failure;
      });
      const rename = jest.spyOn(mutableFs, 'renameSync');

      expect(() => atomicWrite(target, Buffer.from('after'))).toThrow(failure);
      expect(rename).not.toHaveBeenCalled();
      expect(fs.readdirSync(tmpRoot)).toEqual(['target.txt']);
      expect(fs.readFileSync(target, 'utf8')).toBe('before');
    });
  });

  // -----------------------------------------------------------------------
  // atomicWriteBatch
  // -----------------------------------------------------------------------
  describe('atomicWriteBatch', () => {
    it('writes multiple files atomically', () => {
      const items = [
        { path: path.join(tmpRoot, 'a.txt'), content: Buffer.from('A') },
        { path: path.join(tmpRoot, 'b.txt'), content: Buffer.from('B') },
        { path: path.join(tmpRoot, 'c.txt'), content: Buffer.from('C') },
      ];
      atomicWriteBatch(items);
      expect(fs.readFileSync(items[0].path).toString()).toBe('A');
      expect(fs.readFileSync(items[1].path).toString()).toBe('B');
      expect(fs.readFileSync(items[2].path).toString()).toBe('C');
    });

    it('leaves no temp files after successful batch', () => {
      const items = [
        { path: path.join(tmpRoot, 'x.txt'), content: Buffer.from('X') },
        { path: path.join(tmpRoot, 'y.txt'), content: Buffer.from('Y') },
      ];
      atomicWriteBatch(items);
      const files = fs.readdirSync(tmpRoot).filter((f) => !f.startsWith('.'));
      expect(files.sort()).toEqual(['x.txt', 'y.txt']);
    });

    it('rolls back on partial failure', () => {
      // First item succeeds, second fails (target is a directory).
      const okPath = path.join(tmpRoot, 'ok.txt');
      const failPath = path.join(tmpRoot, 'block');
      fs.mkdirSync(failPath);

      const items = [
        { path: okPath, content: Buffer.from('ok') },
        { path: failPath, content: Buffer.from('fail') },
      ];

      expect(() => atomicWriteBatch(items)).toThrow();

      // The first file should have been rolled back (deleted).
      expect(fs.existsSync(okPath)).toBe(false);
    });

    it('closes the failed descriptor and removes the entire staged batch on a flush error', () => {
      const first = path.join(tmpRoot, 'first.txt');
      const second = path.join(tmpRoot, 'second.txt');
      fs.writeFileSync(first, 'old first', 'utf8');
      fs.writeFileSync(second, 'old second', 'utf8');
      const failure = new Error('fixture fsync failure');
      const fsyncSync = fs.fsyncSync;
      const flush = jest.spyOn(mutableFs, 'fsyncSync')
        .mockImplementationOnce(fsyncSync)
        .mockImplementationOnce(() => { throw failure; });
      const close = jest.spyOn(mutableFs, 'closeSync');
      const unlink = jest.spyOn(mutableFs, 'unlinkSync');
      const rename = jest.spyOn(mutableFs, 'renameSync');

      expect(() => atomicWriteBatch([{ path: first, content: Buffer.from('A') },
        { path: second, content: Buffer.from('B') }])).toThrow(failure);

      expect(flush).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenNthCalledWith(2, flush.mock.calls[1][0]);
      expect(flush.mock.invocationCallOrder[1]).toBeLessThan(close.mock.invocationCallOrder[1]);
      expect(close.mock.invocationCallOrder[1]).toBeLessThan(unlink.mock.invocationCallOrder[0]);
      expect(unlink).toHaveBeenCalledTimes(2);
      expect(rename).not.toHaveBeenCalled();
      expect(fs.readFileSync(first, 'utf8')).toBe('old first');
      expect(fs.readFileSync(second, 'utf8')).toBe('old second');
      expect(fs.readdirSync(tmpRoot).sort()).toEqual(['first.txt', 'second.txt']);
    });

    it('keeps the batch flush error when close and cleanup also fail', () => {
      const first = path.join(tmpRoot, 'first.txt');
      const second = path.join(tmpRoot, 'second.txt');
      const flushFailure = Object.assign(new Error('fixture fsync failure'), { code: 'ENOSPC' });
      const fsyncSync = fs.fsyncSync;
      const closeSync = fs.closeSync;
      jest.spyOn(mutableFs, 'fsyncSync').mockImplementationOnce(fsyncSync)
        .mockImplementationOnce(() => { throw flushFailure; });
      jest.spyOn(mutableFs, 'closeSync').mockImplementationOnce(closeSync).mockImplementationOnce(fd => {
        closeSync(fd);
        throw Object.assign(new Error('fixture close failure'), { code: 'EIO' });
      });
      const unlink = jest.spyOn(mutableFs, 'unlinkSync').mockImplementationOnce(() => {
        throw Object.assign(new Error('fixture access denial'), { code: 'EPERM' });
      });
      const warning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
      const rename = jest.spyOn(mutableFs, 'renameSync');

      expect(() => atomicWriteBatch([{ path: first, content: Buffer.from('A') },
        { path: second, content: Buffer.from('B') }])).toThrow(flushFailure);
      expect(rename).not.toHaveBeenCalled();
      expect(unlink).toHaveBeenCalledTimes(2);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('EIO'),
        expect.objectContaining({ code: 'A9_ATOMIC_TEMP_CLOSE_FAILED' }));
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('EPERM'),
        expect.objectContaining({ code: 'A9_ATOMIC_TEMP_CLEANUP_FAILED' }));
      expect(fs.readdirSync(tmpRoot)).toEqual([path.basename(String(unlink.mock.calls[0][0]))]);
    });
  });
});
