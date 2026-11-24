/**
 * Test-only directory denial that also holds on Windows NTFS.
 *
 * fs.chmodSync(dir, 0o000 / 0o555) only toggles the read-only attribute on
 * Windows and does not stop the current user from listing, creating, writing
 * or deleting entries, so the POSIX fixtures prove nothing there. On win32 an
 * explicit Everyone (S-1-1-0) DENY ACE is added with the inbox icacls.exe
 * (Vista+, also on Windows 7); DENY overrides ALLOW, including for an
 * elevated Administrator on windows-2022 runners. The owner keeps its implicit
 * READ_CONTROL/WRITE_DAC, so restore() can always remove the ACE again.
 * POSIX keeps the original chmod modes.
 *
 * Every denial is registered; restoreAllDenials() must run in afterEach
 * before any fs.rmSync so cleanup never depends on a test reaching its own
 * finally block.
 */
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface Denial {
  restore(): void;
}

class DenialIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DenialIdentityError';
  }
}

const EVERYONE = '*S-1-1-0';
const ICACLS_TIMEOUT_MS = 10_000;
// Directories: deny list + traverse on target itself (keeps FILE_READ_ATTRIBUTES
// so restore() can still lstat + realpathSync.native verify identity), and apply
// inherited RD/RA/REA/X only to descendants via (OI)(CI)(IO).
const WIN_DENY_READ = ['(RD,X)', '(OI)(CI)(IO)(RD,RA,REA,X)'] as const;
// Create file/subdirectory (write/append data), write attributes/EAs, delete
// the entry itself and delete children (keeps FILE_READ_ATTRIBUTES on target).
const WIN_DENY_WRITE = ['(OI)(CI)(WD,AD,WEA,WA,DE,DC)'] as const;

const active = new Set<Denial>();

function icacls(args: string[]): void {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
  execFileSync(exe, args, { stdio: 'pipe', windowsHide: true, timeout: ICACLS_TIMEOUT_MS, killSignal: 'SIGKILL' });
}

/** True if the DACL in a locale-independent SDDL string contains an explicit DENY ACE for Everyone (WD / S-1-1-0), or is missing/malformed. */
export function hasEveryoneDenyAce(sddl: string): boolean {
  const dStart = sddl.search(/(?:^|[^A-Za-z])D:/);
  if (dStart < 0) return true;
  const dColon = sddl.indexOf('D:', dStart);
  let i = dColon + 2;
  while (i < sddl.length && sddl[i] !== '(' && !sddl.startsWith('S:', i)) i += 1;
  let dacl = '';
  while (i < sddl.length && sddl[i] === '(') {
    const close = sddl.indexOf(')', i);
    if (close < 0) return true;
    dacl += sddl.slice(i, close + 1);
    i = close + 1;
  }
  for (const match of dacl.matchAll(/\(([^()]+)\)/g)) {
    const fields = match[1].split(';');
    if (fields.length < 6) return true;
    const aceType = fields[0].trim().toUpperCase();
    const sid = fields[5].trim().toUpperCase();
    if ((aceType === 'D' || aceType === 'OD' || aceType === 'XD' || aceType === 'DA' || aceType === 'DC')
      && (sid === 'WD' || sid === 'S-1-1-0')) {
      return true;
    }
  }
  return false;
}

function assertCleanInitialWin32Dacl(target: string): void {
  const aclFile = path.join(os.tmpdir(), `fs-denial-acl-${crypto.randomBytes(8).toString('hex')}.txt`);
  try {
    icacls([target, '/save', aclFile]);
    const raw = fs.readFileSync(aclFile);
    const decoded = new TextDecoder('utf-16le', { fatal: true }).decode(raw).replace(/^\uFEFF/, '');
    const lines = decoded.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const sddl = lines.find((line, index) => index > 0 && /(?:^|[^A-Za-z])D:/.test(line));
    if (!sddl || hasEveryoneDenyAce(sddl)) {
      throw new Error(`fs-denial requires a clean initial DACL without pre-existing Everyone DENY ACEs: ${target}`);
    }
  } finally {
    fs.rmSync(aclFile, { force: true });
  }
}

function normPath(value: string): string {
  const resolved = path.resolve(value);
  const root = path.parse(resolved).root;
  if (process.platform === 'win32') {
    const trimmed = resolved.length > root.length ? resolved.replace(/[\\/]+$/, '') : resolved;
    return trimmed.toLowerCase();
  }
  return resolved.length > root.length ? resolved.replace(/\/+$/, '') : resolved;
}

function samePath(a: string, b: string): boolean {
  return normPath(a) === normPath(b);
}

function isConfirmedAbsent(target: string): boolean {
  try {
    fs.lstatSync(target);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return false;
  }
  try {
    const entries = fs.readdirSync(path.dirname(target));
    const base = path.basename(target);
    if (process.platform === 'win32') {
      const lower = base.toLowerCase();
      return !entries.some((entry) => entry.toLowerCase() === lower);
    }
    return !entries.includes(base);
  } catch {
    return false;
  }
}

function verifyDirectoryChain(
  realRoot: string,
  rootStat: fs.BigIntStats,
  target: string,
): { status: 'ok'; stat: fs.BigIntStats } | { status: 'absent' } {
  const currentRootStat = fs.lstatSync(realRoot, { bigint: true });
  const currentRootReal = fs.realpathSync.native(realRoot);
  if (currentRootStat.isSymbolicLink() || !currentRootStat.isDirectory()
    || currentRootStat.dev !== rootStat.dev || currentRootStat.ino !== rootStat.ino
    || !samePath(currentRootReal, realRoot)) {
    throw new DenialIdentityError(`fs-denial fixture root identity changed; refusing to modify permissions: ${realRoot}`);
  }
  const resolvedTarget = path.resolve(target);
  const rel = path.relative(normPath(realRoot), normPath(resolvedTarget));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new DenialIdentityError(`fs-denial refuses to modify permissions outside fixture root: ${target}`);
  }
  const rootPrefixLen = normPath(realRoot).length;
  const suffix = normPath(realRoot) === path.parse(resolvedTarget).root ? rel : resolvedTarget.slice(rootPrefixLen);
  const parts = suffix.split(path.sep).filter(Boolean);
  if (!parts.length) {
    throw new DenialIdentityError(`fs-denial refuses empty relative target: ${target}`);
  }
  let cursor = realRoot;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor = path.join(cursor, parts[i]);
    let st: fs.BigIntStats;
    try {
      st = fs.lstatSync(cursor, { bigint: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if ((code === 'ENOENT' || code === 'ENOTDIR') && isConfirmedAbsent(cursor)) {
        return { status: 'absent' };
      }
      throw error;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new DenialIdentityError(`fs-denial ancestor is not a plain directory: ${cursor}`);
    }
    if (!samePath(fs.realpathSync.native(cursor), cursor)) {
      throw new DenialIdentityError(`fs-denial ancestor redirected outside canonical chain: ${cursor}`);
    }
  }
  cursor = path.join(cursor, parts[parts.length - 1]);
  let finalStat: fs.BigIntStats;
  try {
    finalStat = fs.lstatSync(cursor, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if ((code === 'ENOENT' || code === 'ENOTDIR') && isConfirmedAbsent(cursor)) {
      return { status: 'absent' };
    }
    throw error;
  }
  if (finalStat.isSymbolicLink() || !finalStat.isDirectory()) {
    throw new DenialIdentityError(`fs-denial target is not a plain directory: ${cursor}`);
  }
  const finalReal = fs.realpathSync.native(cursor);
  if (!samePath(finalReal, cursor)) {
    throw new DenialIdentityError(`fs-denial target redirected outside fixture chain: ${cursor}`);
  }
  return { status: 'ok', stat: finalStat };
}

function deny(dir: string, fixtureRoot: string, posixMode: number, windowsRightsList: readonly string[]): Denial {
  const resolvedRoot = path.resolve(fixtureRoot);
  const lexicalRootStat = fs.lstatSync(resolvedRoot, { bigint: true });
  if (lexicalRootStat.isSymbolicLink() || !lexicalRootStat.isDirectory()) {
    throw new DenialIdentityError(`fs-denial fixture root must be a plain directory (not a symlink): ${fixtureRoot}`);
  }
  const realRoot = fs.realpathSync.native(resolvedRoot);
  const rootStat = fs.lstatSync(realRoot, { bigint: true });
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()
    || rootStat.dev !== lexicalRootStat.dev || rootStat.ino !== lexicalRootStat.ino) {
    throw new DenialIdentityError(`fs-denial fixture root identity invalid: ${fixtureRoot}`);
  }
  const resolvedDir = path.resolve(dir);
  const relFromRoot = path.relative(normPath(resolvedRoot), normPath(resolvedDir));
  if (!relFromRoot || relFromRoot === '..' || relFromRoot.startsWith('..' + path.sep) || path.isAbsolute(relFromRoot)) {
    throw new Error(`fs-denial refuses to modify permissions outside fixture root: ${dir}`);
  }
  const suffix = normPath(resolvedRoot) === path.parse(resolvedDir).root ? relFromRoot : resolvedDir.slice(normPath(resolvedRoot).length);
  const candidate = path.join(realRoot, suffix);
  const pre = verifyDirectoryChain(realRoot, rootStat, candidate);
  if (pre.status !== 'ok') {
    throw new Error(`fs-denial target is missing or invalid: ${dir}`);
  }
  if (!samePath(fs.realpathSync.native(resolvedDir), candidate)) {
    throw new DenialIdentityError(`fs-denial refuses redirected target: ${dir}`);
  }
  const boundPath = candidate;
  const boundDev = pre.stat.dev;
  const boundIno = pre.stat.ino;
  const originalPosixMode = process.platform === 'win32' ? 0o755 : Number(pre.stat.mode & 0o777n);
  if (process.platform === 'win32') {
    assertCleanInitialWin32Dacl(boundPath);
  }
  let restored = false;
  const denial: Denial = {
    restore() {
      if (restored) return;
      let check: ReturnType<typeof verifyDirectoryChain>;
      try {
        check = verifyDirectoryChain(realRoot, rootStat, boundPath);
      } catch (error) {
        if (error instanceof DenialIdentityError) {
          restored = true;
          active.delete(denial);
        }
        throw error;
      }
      if (check.status === 'absent') {
        restored = true;
        active.delete(denial);
        return;
      }
      if (check.stat.dev !== boundDev || check.stat.ino !== boundIno) {
        restored = true;
        active.delete(denial);
        throw new DenialIdentityError(`fs-denial target identity changed; refusing to modify permissions: ${boundPath}`);
      }
      try {
        if (process.platform === 'win32') icacls([boundPath, '/remove:d', EVERYONE]);
        else fs.chmodSync(boundPath, originalPosixMode);
        restored = true;
        active.delete(denial);
      } catch (error) {
        if (isConfirmedAbsent(boundPath)) {
          restored = true;
          active.delete(denial);
          return;
        }
        throw error;
      }
    },
  };
  active.add(denial);
  try {
    if (process.platform === 'win32') {
      for (const windowsRights of windowsRightsList) {
        icacls([boundPath, '/deny', `${EVERYONE}:${windowsRights}`]);
      }
    } else {
      fs.chmodSync(boundPath, posixMode);
    }
  } catch (error) {
    try { denial.restore(); } catch { /* keep registered for restoreAllDenials retry */ }
    throw error;
  }
  return denial;
}

/** POSIX chmod 0o000 equivalent: the directory cannot be listed or traversed. */
export function denyReads(dir: string, fixtureRoot: string): Denial {
  return deny(dir, fixtureRoot, 0o000, WIN_DENY_READ);
}

/** POSIX chmod 0o555 equivalent: no entry can be created, written or deleted below `dir`. */
export function denyWrites(dir: string, fixtureRoot: string): Denial {
  return deny(dir, fixtureRoot, 0o555, WIN_DENY_WRITE);
}

/** Restores every outstanding denial; rethrows the first failure after trying all. */
export function restoreAllDenials(): void {
  let failure: unknown;
  for (const denial of Array.from(active)) {
    try { denial.restore(); } catch (error) { failure ??= error; }
  }
  if (failure !== undefined) throw failure;
}
