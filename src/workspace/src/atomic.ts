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
import { captureAnchor, assertAnchor, identityChanged } from './directory-identity';

interface TemporaryFile {
  tmpPath: string;
  verify(file?: string): void;
}

function removeTemporaryFile(temporary: TemporaryFile, file = temporary.tmpPath): void {
  try {
    temporary.verify(file);
    fs.unlinkSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') {
      process.emitWarning(`Temporary file cleanup failed (${code ?? 'UNKNOWN'})`, { code: 'A9_ATOMIC_TEMP_CLEANUP_FAILED' });
    }
  }
}

/** Bind ownership at exclusive creation, before writing, closing or invoking any later verifier. */
export function stageTemporaryFile(tmpPath: string, write: (fd: number) => void): TemporaryFile {
  const parent = captureAnchor(path.dirname(tmpPath));
  // An exclusive open failure does not confer ownership of this path.
  const fd = fs.openSync(tmpPath, 'wx', 0o666);
  let held: fs.BigIntStats | undefined;
  const temporary = {
    tmpPath,
    verify(file = tmpPath) {
      assertAnchor(parent);
      const entry = fs.lstatSync(file, { bigint: true });
      if (!held?.isFile() || !entry.isFile() || !held.ino || !parent.ino || held.dev !== entry.dev ||
          held.ino !== entry.ino || held.birthtimeNs !== entry.birthtimeNs) {
        throw identityChanged('temporary file');
      }
    },
  };
  let writeComplete = false;
  try {
    try {
      held = fs.fstatSync(fd, { bigint: true });
      write(fd);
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
    temporary.verify();
  } catch (error) {
    // A close error can still release the descriptor. Try unlink once, and
    // report cleanup failure separately if the OS still holds the file.
    removeTemporaryFile(temporary);
    throw error;
  }
  return temporary;
}

function writeTemporarySibling(filePath: string, content: Buffer, flush: boolean): TemporaryFile {
  const tmpPath = path.join(path.dirname(filePath), `.tmp-${crypto.randomBytes(8).toString('hex')}`);
  return stageTemporaryFile(tmpPath, fd => {
    let offset = 0;
    while (offset < content.length) {
      const written = fs.writeSync(fd, content, offset, content.length - offset, null);
      if (written === 0) throw new Error('Temporary file write made no progress');
      offset += written;
    }
    if (flush) fs.fsyncSync(fd);
  });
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
  const temporary = writeTemporarySibling(filePath, content, options.flush !== false);
  try {
    if (options.verify) {
      options.verify(temporary.tmpPath);
      temporary.verify();
    }
    fs.renameSync(temporary.tmpPath, filePath);
  } catch (err) {
    removeTemporaryFile(temporary);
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
  const staged: TemporaryFile[] = [];
  let renamed = 0;
  try {
    for (const item of items) {
      staged.push(writeTemporarySibling(item.path, item.content, true));
    }
    for (; renamed < items.length; renamed++) {
      staged[renamed].verify();
      fs.renameSync(staged[renamed].tmpPath, items[renamed].path);
    }
  } catch (err) {
    for (let index = 0; index < staged.length; index++) {
      removeTemporaryFile(staged[index], index < renamed ? items[index].path : undefined);
    }
    throw err;
  }
}
