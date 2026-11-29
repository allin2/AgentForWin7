/** A9-70 Office host kernel: the rules every Office tool host shares.
 *
 * Owns the conversation identity shape, canonical JSON for plan/approval hashes, deep freezing of
 * returned plans, the five-field file identity, regular-file and absent-target checks, and the
 * descriptor-verified bounded hash read. Each Office module keeps its own error class and exact
 * error codes: callers pass a rejection callback, so this module never invents a code.
 * Internal to the workspace package; not re-exported from index.ts.
 */
import * as fs from 'fs';
import * as crypto from 'crypto';
import type { IoGuard } from './directory-identity';
import type { OfficeBatchIdentity } from './a9-office-batch';

/** Rejection callback supplied by the calling Office module; it must throw that module's error. */
export type OfficeReject = () => never;

export const officeSha256 = (value: string | Buffer): string => crypto.createHash('sha256').update(value).digest('hex');

/** Sorted-key JSON. Plan ids and approval binding hashes depend on these exact bytes. */
export function officeCanonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.keys(v as Record<string, unknown>).sort().reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = (v as Record<string, unknown>)[k];
        return acc;
      }, {});
    }
    return v;
  });
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

export interface OfficeFileIdentity {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export function officeFileIdentity(stat: fs.Stats): OfficeFileIdentity {
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
}

export function sameOfficeFile(a: OfficeFileIdentity, b: OfficeFileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

/** Exactly workspaceId, conversationId and turnId, each 1-128 chars of [A-Za-z0-9_.-]. */
export function assertOfficeIdentity(value: OfficeBatchIdentity, reject: OfficeReject): void {
  if (!value || Object.keys(value).sort().join(',') !== 'conversationId,turnId,workspaceId'
    || Object.values(value).some(v => typeof v !== 'string' || !/^[\w.-]{1,128}$/.test(v))) {
    reject();
  }
}

export function officeIdentityKey(value: OfficeBatchIdentity, reject: OfficeReject): string {
  assertOfficeIdentity(value, reject);
  return JSON.stringify([value.workspaceId, value.conversationId, value.turnId]);
}

/** lstat after the guard; a link or non-file is rejected rather than followed. */
export function lstatRegularFile(file: string, guard: IoGuard, rejectNotRegular: OfficeReject): fs.Stats {
  guard.check(file);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) rejectNotRegular();
  return stat;
}

/** Default absence test: the lstat error's `code` is exactly the string 'ENOENT'. */
export const isEnoentCode = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT';

/**
 * Only an ENOENT lstat failure proves absence; any other failure propagates unchanged. `isEnoent`
 * keeps each caller's own test: archive and batch historically compare their stringified error code
 * (`String(code)`), so a boxed `new String('ENOENT')` also proves absence there.
 */
export function assertAbsent(
  file: string,
  guard: IoGuard,
  rejectExists: OfficeReject,
  isEnoent: (error: unknown) => boolean = isEnoentCode,
): void {
  guard.check(file);
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (isEnoent(error)) return;
    throw error;
  }
  rejectExists();
}

export interface OfficeHashFileHooks {
  /** The caller's regular-file check (guard + lstat + its own NOT_REGULAR_FILE code). */
  statRegular(file: string): fs.Stats;
  /** The caller's cancellation check (its own CANCELLED code). */
  cancelled(signal?: AbortSignal): void;
  rejectByteLimit: OfficeReject;
  rejectDrift: OfficeReject;
}

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/** Open/check/read/check through a verified descriptor, bounded even if a writer grows the file. */
export async function hashOfficeFile(
  file: string,
  guard: IoGuard,
  max: number,
  hooks: OfficeHashFileHooks,
  signal?: AbortSignal,
): Promise<{ sha256: string; identity: OfficeFileIdentity }> {
  hooks.cancelled(signal);
  const before = hooks.statRegular(file);
  if (before.size > max) hooks.rejectByteLimit();
  guard.check(file);
  const fd = fs.openSync(file, 'r');
  try {
    const expected = officeFileIdentity(before);
    if (!sameOfficeFile(expected, officeFileIdentity(fs.fstatSync(fd)))) hooks.rejectDrift();
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let offset = 0;
    while (offset < before.size) {
      hooks.cancelled(signal);
      guard.check(file);
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!n) hooks.rejectDrift();
      hash.update(buffer.subarray(0, n));
      offset += n;
      await tick();
    }
    hooks.cancelled(signal);
    if (!sameOfficeFile(expected, officeFileIdentity(fs.fstatSync(fd)))
      || !sameOfficeFile(expected, officeFileIdentity(hooks.statRegular(file)))) {
      hooks.rejectDrift();
    }
    return { sha256: hash.digest('hex'), identity: expected };
  } finally {
    fs.closeSync(fd);
  }
}
