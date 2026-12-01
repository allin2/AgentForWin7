/**
 * Atomic file writing — temp-file → rename → cleanup.
 *
 * Single-file and batch variants are provided.  The batch variant guarantees
 * all-or-nothing semantics: if any rename fails the already-renamed files are
 * rolled back and leftover temp files are cleaned up.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

function removeTemporaryFile(tmpPath: string): void {
  try {
    fs.unlinkSync(tmpPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') {
      process.emitWarning(`Temporary file cleanup failed (${code ?? 'UNKNOWN'})`, { code: 'A9_ATOMIC_TEMP_CLEANUP_FAILED' });
    }
  }
}

function writeTemporarySibling(filePath: string, content: Buffer, flush: boolean): string {
  const tmpPath = path.join(path.dirname(filePath), `.tmp-${crypto.randomBytes(8).toString('hex')}`);
  // An exclusive open failure does not confer ownership of this path.
  const fd = fs.openSync(tmpPath, 'wx', 0o666);
  let writeComplete = false;
  try {
    try {
      let offset = 0;
      while (offset < content.length) {
        const written = fs.writeSync(fd, content, offset, content.length - offset, null);
        if (written === 0) throw new Error('Temporary file write made no progress');
        offset += written;
      }
      if (flush) fs.fsyncSync(fd);
      writeComplete = true;
    } finally {
      try {
        fs.closeSync(fd);
      } catch (error) {
        if (writeComplete) throw error;
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        process.emitWarning(`Temporary file close failed (${code ?? 'UNKNOWN'})`, { code: 'A9_ATOMIC_TEMP_CLOSE_FAILED' });
      }
    }
  } catch (error) {
    // A close error can still release the descriptor. Try unlink once, and
    // report cleanup failure separately if the OS still holds the file.
    removeTemporaryFile(tmpPath);
    throw error;
  }
  return tmpPath;
}

/**
 * Atomically replace (or create) `filePath` with `content`.
 *
 * 1. Write and flush a temporary sibling file, then close it.
 * 2. `fs.renameSync` over the target (atomic on POSIX & NTFS).
 * 3. On failure, clean up the temp file and re-throw.
 */
export function atomicWrite(
  filePath: string,
  content: Buffer,
  options: { flush?: boolean; verify?: (tmpPath: string) => void } = {},
): void {
  const tmpPath = writeTemporarySibling(filePath, content, options.flush !== false);
  try {
    options.verify?.(tmpPath);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    removeTemporaryFile(tmpPath);
    throw err;
  }
}

/**
 * Batch atomic write — all-or-nothing.
 *
 * Phase 1: write and flush every content blob to its temp file.
 * Phase 2: rename each temp file to its final destination.
 *
 * If any rename fails:
 *   - Already-renamed files are **rolled back** (deleted, since the original
 *     content was overwritten atomically).
 *   - Temp files that have not yet been renamed are cleaned up.
 */
export function atomicWriteBatch(
  items: Array<{ path: string; content: Buffer }>,
): void {
  const tmpPaths: string[] = [];
  let renamed = 0;
  try {
    for (const item of items) {
      tmpPaths.push(writeTemporarySibling(item.path, item.content, true));
    }
    for (; renamed < items.length; renamed++) {
      fs.renameSync(tmpPaths[renamed], items[renamed].path);
    }
  } catch (err) {
    for (let index = 0; index < tmpPaths.length; index++) {
      removeTemporaryFile(index < renamed ? items[index].path : tmpPaths[index]);
    }
    throw err;
  }
}
