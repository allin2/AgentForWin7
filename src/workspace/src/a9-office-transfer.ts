/** ADR-0335. Host-only, one file per plan (batch callers submit <=100 plans).
 * Runtime: existing Electron22/Node16 fs/crypto profile; no new dependencies.
 * Trusted workspace checks are not atomic against another process. fsync is
 * not a cross-volume/power-loss transaction. Restart only observes facts.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { CheckpointManager } from './checkpoint-manager';
import { captureAnchor, assertAnchor, DirectoryAnchor, IoGuard, samePath } from './directory-identity';

export interface TransferIdentity { conversationId: string; turnId: string }
export interface TransferEndpoint { workspaceId: string; relativePath: string; turnId: string }
export interface RegisteredTransferWorkspace {
  workspaceId: string;
  workspaceRoot: string;
  checkpoint: CheckpointManager;
}
/** Only the trusted host implements this port. Revalidation must check current
 * registration, including revocation/replacement, not just return a cached root. */
export interface RegisteredWorkspacePort {
  resolve(workspaceId: string): RegisteredTransferWorkspace | undefined;
  revalidate(workspace: RegisteredTransferWorkspace): void;
}
export interface TransferApprovalBinding {
  schemaVersion: 1; purpose: 'move' | 'undo'; planId: string;
  identity: TransferIdentity; source: TransferEndpoint; target: TransferEndpoint;
  sourceRoot: DirectoryAnchor; targetRoot: DirectoryAnchor;
  sourceSha256: string; digest: string;
}
export interface TransferApprovalPort {
  /** Atomically consume an exact, fresh one-use host approval. */
  consume(approvalId: string, binding: TransferApprovalBinding): boolean | Promise<boolean>;
}
export type TransferPhase = 'prepared' | 'target_published' | 'moved' | 'source_restored' | 'closed';
export interface TransferReceipt {
  schemaVersion: 1; transferId: string; source: TransferEndpoint; target: TransferEndpoint;
  conversationId: string; sourceSha256: string; sizeBytes: number;
  sourceRootDigest: string; targetRootDigest: string;
  phase: TransferPhase; createdAt: string; updatedAt: string;
}
/** ADR-0383: devId/inoId/mtimeNs/ctimeNs are exact decimal BigInt values; the
 * numeric fields are kept for existing readers and may be truncated above 2^53. */
interface FileFact {
  exists: boolean; sha256?: string; sizeBytes?: number; dev?: number; ino?: number; mtimeMs?: number; ctimeMs?: number;
  devId?: string; inoId?: string; mtimeNs?: string; ctimeNs?: string;
}
interface Pair {
  source: RegisteredTransferWorkspace; target: RegisteredTransferWorkspace;
  sourceRoot: DirectoryAnchor; targetRoot: DirectoryAnchor;
  sourceParent: DirectoryAnchor; targetParent: DirectoryAnchor;
  sourcePath: string; targetPath: string;
  sourceCanonicalPath: string; targetCanonicalPath: string;
  sourceRelative: string; targetRelative: string;
  sourceTurnId: string; targetTurnId: string;
  guard: IoGuard;
}
interface StoredPlan {
  planId: string; purpose: 'move' | 'undo'; identity: TransferIdentity;
  source: TransferEndpoint; target: TransferEndpoint; pair: Pair;
  sourceFact: FileFact; targetFact: FileFact; sourceSha256: string; sizeBytes: number;
  receipt?: TransferReceipt; used: boolean;
}
export interface TransferPlan { schemaVersion: 1; planId: string; purpose: 'move' | 'undo'; sourceSha256: string; sizeBytes: number }
export interface TransferResult { code: string; transferId: string; phase?: TransferPhase; targetPublished: boolean; sourceDeleted: boolean }
export interface TransferReconciliation {
  code: 'A9_TRANSFER_RECONCILED' | 'A9_TRANSFER_RECEIPTS_DISAGREE';
  transferId: string; phase?: TransferPhase;
  source: FileFact; target: FileFact; conflict: boolean;
  sourceReceipt?: TransferReceipt; targetReceipt?: TransferReceipt;
}
export class OfficeTransferError extends Error {
  constructor(public readonly code: string) { super(code); this.name = 'OfficeTransferError'; }
}
function fail(code: string): never { throw new OfficeTransferError(code); }
const hash = (bytes: Buffer | string): string => crypto.createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown): string => JSON.stringify(value);
const MAX = 16 * 1024 * 1024;
function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(value) || value === '.' || value === '..') fail('A9_TRANSFER_ID_INVALID');
}
function identity(value: TransferIdentity): void {
  exact(value, ['conversationId', 'turnId']); identifier(value.conversationId); identifier(value.turnId);
}
function exact(value: unknown, keys: string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== keys.sort().join(',')) fail('A9_TRANSFER_INPUT_INVALID');
}
const PROTECTED_SEGMENT = /^(\.agent_recovery|\.git)$/i;
function relative(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 240 || path.isAbsolute(value) || path.win32.isAbsolute(value)
    || value.includes('\\') || value.split('/').some(part => !part || part === '.' || part === '..'
      || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part)
      || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(part)
      || PROTECTED_SEGMENT.test(part))) fail('A9_TRANSFER_PATH_INVALID');
}
function endpoint(value: TransferEndpoint): void {
  exact(value, ['workspaceId', 'relativePath', 'turnId']);
  identifier(value.workspaceId); identifier(value.turnId); relative(value.relativePath);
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
/** Win32 8.3 short-name shape (e.g. RUNNER~1, PROGRA~2.TXT). The shape alone
 * never grants anything; see shortNameAlias (used only for host roots). */
const SHORT_NAME = /^[^\\/:*?"<>|\s.]{1,8}(?:\.[^\\/:*?"<>|\s.]{1,3})?$/;
/** A Windows host may pass a registered workspace/recovery root through an 8.3
 * alias of a plain directory; realpathSync.native expands it to the long name.
 * Accept only when the canonical entry sits in the same already-verified
 * canonical parent, has a distinct name, both 64-bit BigInt lstats confirm the
 * same non-link directory object, and the short name is absent as an independent
 * entry in readdirSync(realParent). Never applied to model-supplied relativePath. */
function shortNameAlias(part: string, real: string, realParent: string, st: fs.BigIntStats): boolean {
  if (process.platform !== 'win32' || !part.includes('~') || !SHORT_NAME.test(part)) return false;
  const canonicalName = path.basename(real);
  if (!samePath(path.dirname(real), realParent) || samePath(canonicalName, part)) return false;
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  let canonical: fs.BigIntStats;
  try { canonical = fs.lstatSync(real, { bigint: true }); } catch (_error) { return false; }
  if (canonical.isSymbolicLink() || !canonical.isDirectory()) return false;
  if (canonical.dev !== st.dev || canonical.ino !== st.ino) return false;
  let entries: string[];
  try { entries = fs.readdirSync(realParent); } catch (_error) { return false; }
  const lowerPart = part.toLowerCase();
  const lowerCanonical = canonicalName.toLowerCase();
  return entries.some(name => name.toLowerCase() === lowerCanonical)
    && !entries.some(name => name.toLowerCase() === lowerPart);
}
function verifyNoLinks(absolute: string, allowShortNames: boolean): string {
  const resolved = path.resolve(absolute);
  const parsed = path.parse(resolved);
  let cursor = parsed.root;
  // Canonical form of the components verified so far; equals cursor unless an
  // earlier host-root component was an accepted 8.3 alias.
  let realCursor = parsed.root;
  const parts = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    cursor = path.join(cursor, part);
    let st: fs.BigIntStats;
    try { st = fs.lstatSync(cursor, { bigint: true }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path.join(realCursor, ...parts.slice(i));
      fail('A9_TRANSFER_PATH_UNKNOWN');
    }
    if (st.isSymbolicLink()) fail('A9_TRANSFER_REPARSE');
    const real = fs.realpathSync.native(cursor);
    if (!samePath(real, path.join(realCursor, part)) && !(allowShortNames && shortNameAlias(part, real, realCursor, st))) {
      fail('A9_TRANSFER_REPARSE');
    }
    realCursor = real;
  }
  return realCursor;
}
/** skipFinalLeaf: while a publication temp hard link still exists the leaf has
 * nlink 2, and Windows GetFinalPathNameByHandleW may report the temp name. The
 * leaf is then taken lexically below its verified parent; the caller must run a
 * full check once the temp link is gone (ADR-0383). */
function verifyRelative(rootReal: string, relPath: string, skipFinalLeaf = false): string {
  relative(relPath);
  const parts = relPath.split('/');
  let cursor = rootReal;
  let realCursor = rootReal;
  let canonical: string | undefined;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (skipFinalLeaf && i === parts.length - 1) {
      canonical = path.join(realCursor, part);
      break;
    }
    cursor = path.join(cursor, part);
    let st: fs.BigIntStats;
    try { st = fs.lstatSync(cursor, { bigint: true }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        canonical = path.join(realCursor, ...parts.slice(i));
        break;
      }
      fail('A9_TRANSFER_PATH_UNKNOWN');
    }
    if (st.isSymbolicLink()) fail('A9_TRANSFER_REPARSE');
    const real = fs.realpathSync.native(cursor);
    if (!samePath(real, path.join(realCursor, part))) fail('A9_TRANSFER_REPARSE');
    if (PROTECTED_SEGMENT.test(path.basename(real))) fail('A9_TRANSFER_PATH_INVALID');
    realCursor = real;
  }
  canonical ??= realCursor;
  if (!within(rootReal, canonical)) fail('A9_TRANSFER_REPARSE');
  const canonicalRel = path.relative(normPath(rootReal), normPath(canonical));
  if (!canonicalRel || path.isAbsolute(canonicalRel)
    || canonicalRel.split(process.platform === 'win32' ? /[\\/]/ : '/').some(part => !part || part === '.' || part === '..' || PROTECTED_SEGMENT.test(part))) {
    fail('A9_TRANSFER_PATH_INVALID');
  }
  return canonical;
}
function within(root: string, candidate: string): boolean {
  const rel = path.relative(normPath(root), normPath(candidate));
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}
/** ADR-0383: receipts written before devId/inoId hashed { path, real, dev, ino }.
 * That legacy digest is accepted only when the numeric identity is exact. */
function rootDigestMatches(digest: string, anchor: DirectoryAnchor): boolean {
  if (digest === hash(json(anchor))) return true;
  if (anchor.devId !== String(anchor.dev) || anchor.inoId !== String(anchor.ino)
    || !Number.isSafeInteger(anchor.dev) || !Number.isSafeInteger(anchor.ino)) return false;
  return digest === hash(json({ path: anchor.path, real: anchor.real, dev: anchor.dev, ino: anchor.ino }));
}
function cancelled(signal?: AbortSignal): void { if (signal?.aborted) fail('A9_TRANSFER_CANCELLED'); }
function frozen<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }

export class OfficeTransferService {
  private readonly plans = new Map<string, StoredPlan>();
  private busy = false;
  constructor(private readonly workspaces: RegisteredWorkspacePort, private readonly approvals: TransferApprovalPort) {}

  private checkPathLengths(lexicalRec: string, canonicalRec: string, turnId: string, lexicalFile: string, canonicalFile: string): void {
    if (lexicalFile.length > 240 || canonicalFile.length > 240) fail('A9_TRANSFER_PATH_TOO_LONG');
    for (const rec of [lexicalRec, canonicalRec]) {
      const candidates = [
        path.join(rec, 'snapshots', turnId, '0'.repeat(64), 'original.bin.tmp-9999999999-9999999999999'),
        path.join(rec, 'checkpoints', turnId + '.json.tmp-9999999999-9999999999999'),
        path.join(rec, 'transfers', 'transfer-' + '0'.repeat(32) + '.json.tmp-' + '0'.repeat(16)),
      ];
      if (candidates.some(p => p.length > 240)) fail('A9_TRANSFER_PATH_TOO_LONG');
    }
    for (const file of [lexicalFile, canonicalFile]) {
      if (path.join(path.dirname(file), '.a9-transfer-' + '0'.repeat(32)).length > 240) fail('A9_TRANSFER_PATH_TOO_LONG');
    }
  }
  private verifyPairRootsAndPaths(
    a: RegisteredTransferWorkspace, b: RegisteredTransferWorkspace,
    source: TransferEndpoint, target: TransferEndpoint,
    lexicalAp: string, lexicalBp: string,
    skipLeaf?: 'source' | 'target',
  ): { arReal: string; brReal: string; canonicalAp: string; canonicalBp: string } {
    if (!path.isAbsolute(a.workspaceRoot) || !path.isAbsolute(b.workspaceRoot)) fail('A9_TRANSFER_REGISTRATION_INVALID');
    const arReal = verifyNoLinks(a.workspaceRoot, true);
    const brReal = verifyNoLinks(b.workspaceRoot, true);
    for (const w of [a, b]) {
      if (!samePath(w.workspaceRoot, w.checkpoint.getWorkspaceRoot())) fail('A9_TRANSFER_REGISTRATION_INVALID');
    }
    const recAReal = verifyNoLinks(a.checkpoint.getRecoveryRoot(), true);
    const recBReal = verifyNoLinks(b.checkpoint.getRecoveryRoot(), true);
    a.checkpoint.validateRecoveryIdentity();
    b.checkpoint.validateRecoveryIdentity();
    if (a.workspaceId === b.workspaceId || within(arReal, brReal) || within(brReal, arReal)) fail('A9_TRANSFER_ROOT_OVERLAP');
    const canonicalAp = verifyRelative(arReal, source.relativePath, skipLeaf === 'source');
    const canonicalBp = verifyRelative(brReal, target.relativePath, skipLeaf === 'target');
    // Recovery namespaces may be customized outside their workspace; neither
    // user path (canonical or lexical) may overlap either namespace.
    for (const rr of [recAReal, recBReal, a.checkpoint.getRecoveryRoot(), b.checkpoint.getRecoveryRoot()]) {
      for (const p of [canonicalAp, canonicalBp, lexicalAp, lexicalBp]) {
        if (within(rr, p) || within(p, rr)) fail('A9_TRANSFER_RECOVERY_OVERLAP');
      }
    }
    this.checkPathLengths(a.checkpoint.getRecoveryRoot(), recAReal, source.turnId, lexicalAp, canonicalAp);
    this.checkPathLengths(b.checkpoint.getRecoveryRoot(), recBReal, target.turnId, lexicalBp, canonicalBp);
    return { arReal, brReal, canonicalAp, canonicalBp };
  }
  private resolve(source: TransferEndpoint, target: TransferEndpoint): Pair {
    endpoint(source); endpoint(target);
    const a = this.workspaces.resolve(source.workspaceId), b = this.workspaces.resolve(target.workspaceId);
    if (!a || !b || a.workspaceId !== source.workspaceId || b.workspaceId !== target.workspaceId) fail('A9_TRANSFER_UNREGISTERED');
    this.workspaces.revalidate(a); this.workspaces.revalidate(b);
    const ap = path.resolve(a.workspaceRoot, source.relativePath), bp = path.resolve(b.workspaceRoot, target.relativePath);
    const verified = this.verifyPairRootsAndPaths(a, b, source, target, ap, bp);
    const ar = captureAnchor(a.workspaceRoot), br = captureAnchor(b.workspaceRoot);
    if (!samePath(verified.arReal, ar.real) || !samePath(verified.brReal, br.real)) fail('A9_TRANSFER_REPARSE');
    const pa = captureAnchor(path.dirname(ap)), pb = captureAnchor(path.dirname(bp));
    const guard = new IoGuard([ar, br, pa, pb]);
    return {
      source: a, target: b, sourceRoot: ar, targetRoot: br, sourceParent: pa, targetParent: pb,
      sourcePath: ap, targetPath: bp, sourceCanonicalPath: verified.canonicalAp, targetCanonicalPath: verified.canonicalBp,
      sourceRelative: source.relativePath, targetRelative: target.relativePath, sourceTurnId: source.turnId, targetTurnId: target.turnId,
      guard,
    };
  }
  /** skipLeaf is only for the window in which publish() holds a temp hard link to that endpoint. */
  private check(pair: Pair, skipLeaf?: 'source' | 'target'): void {
    this.workspaces.revalidate(pair.source); this.workspaces.revalidate(pair.target);
    const a = this.workspaces.resolve(pair.source.workspaceId), b = this.workspaces.resolve(pair.target.workspaceId);
    if (!a || !b || a.checkpoint !== pair.source.checkpoint || b.checkpoint !== pair.target.checkpoint
      || a.workspaceRoot !== pair.source.workspaceRoot || b.workspaceRoot !== pair.target.workspaceRoot) fail('A9_TRANSFER_REGISTRATION_CHANGED');
    pair.guard.assertAnchors();
    const verified = this.verifyPairRootsAndPaths(
      pair.source, pair.target,
      { workspaceId: pair.source.workspaceId, relativePath: pair.sourceRelative, turnId: pair.sourceTurnId },
      { workspaceId: pair.target.workspaceId, relativePath: pair.targetRelative, turnId: pair.targetTurnId },
      pair.sourcePath, pair.targetPath, skipLeaf,
    );
    if (!samePath(verified.arReal, pair.sourceRoot.real) || !samePath(verified.brReal, pair.targetRoot.real)
      || !samePath(verified.canonicalAp, pair.sourceCanonicalPath) || !samePath(verified.canonicalBp, pair.targetCanonicalPath)) {
      fail('A9_TRANSFER_REPARSE');
    }
  }
  private fact(pair: Pair, target: string): FileFact {
    this.check(pair); pair.guard.check(target);
    let st: fs.BigIntStats;
    try { st = fs.lstatSync(target, { bigint: true }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false };
      fail('A9_TRANSFER_FILE_UNKNOWN');
    }
    if (!st.isFile() || st.nlink !== 1n || st.size > BigInt(MAX)) fail('A9_TRANSFER_FILE_INVALID');
    pair.guard.check(target); const fd = fs.openSync(target, 'r');
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      if (before.ino !== st.ino || before.dev !== st.dev) fail('A9_TRANSFER_FILE_CHANGED');
      const digest = crypto.createHash('sha256'), buf = Buffer.alloc(64 * 1024);
      let count = 0;
      // Reads use the already identity-bound descriptor, never a new path lookup.
      // Rewalking both directory trees per 64 KiB caused seconds of main-thread
      // stalls. Revalidate the namespaces and leaf before returning any fact.
      for (;;) { const n = fs.readSync(fd, buf, 0, buf.length, null); if (!n) break; count += n; if (count > MAX) fail('A9_TRANSFER_FILE_INVALID'); digest.update(buf.subarray(0, n)); }
      const after = fs.fstatSync(fd, { bigint: true }); this.check(pair); pair.guard.check(target); const leaf = fs.lstatSync(target, { bigint: true });
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
        || leaf.ino !== before.ino || leaf.dev !== before.dev || BigInt(count) !== before.size) fail('A9_TRANSFER_FILE_CHANGED');
      return {
        exists: true, sha256: digest.digest('hex'), sizeBytes: count,
        dev: Number(leaf.dev), ino: Number(leaf.ino), mtimeMs: Number(leaf.mtimeMs), ctimeMs: Number(leaf.ctimeMs),
        devId: leaf.dev.toString(10), inoId: leaf.ino.toString(10), mtimeNs: leaf.mtimeNs.toString(10), ctimeNs: leaf.ctimeNs.toString(10),
      };
    } finally { fs.closeSync(fd); }
  }
  private store(p: Omit<StoredPlan, 'planId' | 'used'>): TransferPlan {
    if (this.plans.size >= 100) fail('A9_TRANSFER_PLAN_LIMIT');
    const planId = 'plan-' + crypto.randomBytes(16).toString('hex');
    this.plans.set(planId, { ...p, planId, used: false });
    return Object.freeze({ schemaVersion: 1, planId, purpose: p.purpose, sourceSha256: p.sourceSha256, sizeBytes: p.sizeBytes });
  }
  /** Read-only; single exact move. Max100 live plans; discardPlan releases one. */
  plan(input: { source: TransferEndpoint; target: TransferEndpoint }, who: TransferIdentity): TransferPlan {
    exact(input, ['source', 'target']); identity(who);
    const source = frozen(input.source), target = frozen(input.target), pair = this.resolve(source, target);
    const sourceFact = this.fact(pair, pair.sourcePath), targetFact = this.fact(pair, pair.targetPath);
    if (!sourceFact.exists) fail('A9_TRANSFER_SOURCE_MISSING');
    if (targetFact.exists) fail('A9_TRANSFER_TARGET_EXISTS');
    return this.store({ purpose: 'move', identity: frozen(who), source, target, pair, sourceFact, targetFact, sourceSha256: sourceFact.sha256!, sizeBytes: sourceFact.sizeBytes! });
  }
  discardPlan(planId: string): void { this.plans.delete(planId); }
  private get(planId: string, who: TransferIdentity): StoredPlan {
    identity(who);
    const p = this.plans.get(planId);
    if (!p || p.used || (who.conversationId !== p.identity.conversationId || who.turnId !== p.identity.turnId)) fail('A9_TRANSFER_PLAN_STALE');
    this.check(p.pair);
    if (json(this.fact(p.pair, p.pair.sourcePath)) !== json(p.sourceFact)
      || json(this.fact(p.pair, p.pair.targetPath)) !== json(p.targetFact)) fail('A9_TRANSFER_DRIFT');
    if (p.receipt) {
      const r = this.readPair(p.pair, p.receipt.transferId);
      if (!r.agree || json(r.a) !== json(p.receipt)) fail('A9_TRANSFER_RECEIPTS_DISAGREE');
    }
    return p;
  }
  getApprovalBinding(planId: string, who: TransferIdentity): TransferApprovalBinding {
    const p = this.get(planId, who);
    const data = { schemaVersion: 1 as const, purpose: p.purpose, planId, identity: p.identity, source: p.source, target: p.target,
      sourceRoot: p.pair.sourceRoot, targetRoot: p.pair.targetRoot, sourceSha256: p.sourceSha256 };
    return frozen({ ...data, digest: hash(json({ ...data, sourceFact: p.sourceFact, targetFact: p.targetFact, receipt: p.receipt })) });
  }
  private parse(raw: string | undefined, id: string): TransferReceipt | undefined {
    if (raw === undefined) return undefined;
    if (Buffer.byteLength(raw, 'utf8') > 16384) fail('A9_TRANSFER_RECEIPT_INVALID');
    let r: TransferReceipt;
    try { r = JSON.parse(raw); } catch { return fail('A9_TRANSFER_RECEIPT_INVALID'); }
    exact(r, ['schemaVersion', 'transferId', 'source', 'target', 'conversationId', 'sourceSha256', 'sizeBytes', 'sourceRootDigest', 'targetRootDigest', 'phase', 'createdAt', 'updatedAt']);
    endpoint(r.source); endpoint(r.target); identifier(r.conversationId);
    if (r.schemaVersion !== 1 || r.transferId !== id || !/^transfer-[a-f0-9]{32}$/.test(id)
      || ![r.sourceSha256, r.sourceRootDigest, r.targetRootDigest].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))
      || !Number.isSafeInteger(r.sizeBytes) || r.sizeBytes < 0 || r.sizeBytes > MAX
      || !['prepared', 'target_published', 'moved', 'source_restored', 'closed'].includes(r.phase)
      || ![r.createdAt, r.updatedAt].every(x => typeof x === 'string' && x.length <= 32 && Number.isFinite(Date.parse(x)))) fail('A9_TRANSFER_RECEIPT_INVALID');
    return r;
  }
  private readPair(pair: Pair, id: string): { a?: TransferReceipt; b?: TransferReceipt; agree: boolean } {
    this.check(pair);
    const a = this.parse(pair.source.checkpoint.readTransferReceipt(id), id), b = this.parse(pair.target.checkpoint.readTransferReceipt(id), id);
    for (const r of [a, b]) if (r && (r.source.workspaceId !== pair.source.workspaceId || r.target.workspaceId !== pair.target.workspaceId
      || !rootDigestMatches(r.sourceRootDigest, pair.sourceRoot) || !rootDigestMatches(r.targetRootDigest, pair.targetRoot)
      || path.resolve(pair.source.workspaceRoot, r.source.relativePath) !== pair.sourcePath
      || path.resolve(pair.target.workspaceRoot, r.target.relativePath) !== pair.targetPath)) fail('A9_TRANSFER_RECEIPT_BINDING_INVALID');
    return { a, b, agree: !!a && !!b && json(a) === json(b) };
  }
  private persist(pair: Pair, receipt: TransferReceipt, phase: TransferPhase): TransferReceipt {
    const next = { ...receipt, phase, updatedAt: new Date().toISOString() };
    for (const w of [pair.source, pair.target]) {
      this.check(pair); w.checkpoint.writeTransferReceipt(receipt.transferId, json(next));
      if (json(this.parse(w.checkpoint.readTransferReceipt(receipt.transferId), receipt.transferId)) !== json(next)) fail('A9_TRANSFER_RECEIPT_READBACK_FAILED');
    }
    return next;
  }
  /** Lookup requires both host-selected IDs. Receipt roots never authorize paths. */
  reconcile(transferId: string, sourceWorkspaceId: string, targetWorkspaceId: string): TransferReconciliation {
    identifier(sourceWorkspaceId); identifier(targetWorkspaceId);
    const w = this.workspaces.resolve(sourceWorkspaceId);
    if (!w) fail('A9_TRANSFER_UNREGISTERED');
    this.workspaces.revalidate(w); verifyNoLinks(w.workspaceRoot, true); verifyNoLinks(w.checkpoint.getRecoveryRoot(), true); w.checkpoint.validateRecoveryIdentity();
    const seed = this.parse(w.checkpoint.readTransferReceipt(transferId), transferId);
    if (!seed || seed.source.workspaceId !== sourceWorkspaceId || seed.target.workspaceId !== targetWorkspaceId) fail('A9_TRANSFER_RECEIPT_BINDING_INVALID');
    const pair = this.resolve(seed.source, seed.target), records = this.readPair(pair, transferId);
    const source = this.fact(pair, pair.sourcePath), target = this.fact(pair, pair.targetPath);
    return { code: records.agree ? 'A9_TRANSFER_RECONCILED' : 'A9_TRANSFER_RECEIPTS_DISAGREE', transferId,
      ...(records.agree ? { phase: seed.phase } : {}), source, target,
      conflict: [source, target].some(f => f.exists && f.sha256 !== seed.sourceSha256), sourceReceipt: records.a, targetReceipt: records.b };
  }
  planUndo(transferId: string, sourceWorkspaceId: string, targetWorkspaceId: string, who: TransferIdentity): TransferPlan {
    identity(who);
    const facts = this.reconcile(transferId, sourceWorkspaceId, targetWorkspaceId), r = facts.sourceReceipt!;
    if (facts.code !== 'A9_TRANSFER_RECONCILED') fail('A9_TRANSFER_RECEIPTS_DISAGREE');
    if (r.conversationId !== who.conversationId) fail('A9_TRANSFER_PLAN_STALE');
    if (facts.conflict) fail('A9_TRANSFER_UNDO_CONFLICT');
    const pair = this.resolve(r.source, r.target);
    // Both missing is recoverable only from the source root's own checkpoint.
    const baseline = pair.source.checkpoint.readPairedOriginal(r.source.turnId, r.transferId, r.source.relativePath, r.sourceSha256);
    if (baseline.length !== r.sizeBytes) fail('A9_TRANSFER_RECEIPT_INVALID');
    return this.store({ purpose: 'undo', identity: frozen(who), source: r.source, target: r.target, pair,
      sourceFact: facts.source, targetFact: facts.target, sourceSha256: r.sourceSha256, sizeBytes: r.sizeBytes, receipt: r });
  }
  private async publish(
    pair: Pair, endpointRole: 'source' | 'target', target: string, canonicalTarget: string,
    bytes: Buffer, expected: string, signal?: AbortSignal, published: () => void = () => {},
  ): Promise<void> {
    const tmpName = '.a9-transfer-' + crypto.randomBytes(16).toString('hex');
    const tmp = path.join(path.dirname(target), tmpName);
    if (tmp.length > 240 || path.join(path.dirname(canonicalTarget), tmpName).length > 240) fail('A9_TRANSFER_PATH_TOO_LONG');
    this.check(pair); pair.guard.check(tmp); let fd: number | undefined = fs.openSync(tmp, 'wx');
    const owned = fs.fstatSync(fd, { bigint: true });
    try {
      const digest = crypto.createHash('sha256');
      for (let i = 0; i < bytes.length; i += 65536) {
        cancelled(signal); this.check(pair); pair.guard.check(tmp);
        const chunk = bytes.subarray(i, Math.min(bytes.length, i + 65536));
        let offset = 0;
        while (offset < chunk.length) { const n = fs.writeSync(fd, chunk, offset, chunk.length - offset); if (!n) fail('A9_TRANSFER_COPY_FAILED'); offset += n; }
        digest.update(chunk); await new Promise<void>(resolve => setImmediate(resolve));
      }
      cancelled(signal); this.check(pair); pair.guard.check(tmp); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      if (digest.digest('hex') !== expected || this.fact(pair, tmp).sha256 !== expected) fail('A9_TRANSFER_HASH_MISMATCH');
      this.check(pair); pair.guard.check(target); fs.linkSync(tmp, target); published(); // exclusive, same directory; no overwrite fallback
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      // The published leaf may still share this temp hard link (nlink 2); skip
      // only its leaf realpath here. Roots, recovery namespaces, anchors and
      // every parent segment are still verified (ADR-0383).
      this.check(pair, endpointRole); pair.guard.check(tmp);
      const st = fs.lstatSync(tmp, { bigint: true });
      if (st.ino !== owned.ino || st.dev !== owned.dev || !st.isFile()) fail('A9_TRANSFER_TEMP_CHANGED');
      pair.guard.check(tmp); fs.unlinkSync(tmp);
    }
    // Temp link removed: the leaf is single-linked again, so verify it in full.
    this.check(pair);
  }
  execute(planId: string, who: TransferIdentity, approvalId: string, signal?: AbortSignal): Promise<TransferResult> {
    return this.run('move', planId, who, approvalId, signal);
  }
  executeUndo(planId: string, who: TransferIdentity, approvalId: string, signal?: AbortSignal): Promise<TransferResult> {
    return this.run('undo', planId, who, approvalId, signal);
  }
  private async run(purpose: 'move' | 'undo', planId: string, who: TransferIdentity, approvalId: string, signal?: AbortSignal): Promise<TransferResult> {
    cancelled(signal); if (this.busy) fail('A9_TRANSFER_BUSY');
    const p = this.get(planId, who); if (p.purpose !== purpose) fail('A9_TRANSFER_PLAN_STALE');
    const binding = this.getApprovalBinding(planId, who);
    this.busy = true; let targetPublished = p.targetFact.exists, sourceDeleted = !p.sourceFact.exists;
    let r = p.receipt; const transferId = r?.transferId ?? 'transfer-' + crypto.randomBytes(16).toString('hex');
    try {
      p.used = true;
      if (!await this.approvals.consume(approvalId, binding)) fail('A9_TRANSFER_APPROVAL_REJECTED');
      cancelled(signal);
      // Fresh full validation after approval's asynchronous boundary.
      p.used = false;
      try { this.get(planId, who); } finally { p.used = true; }
      const pair = p.pair, a = pair.source.checkpoint, b = pair.target.checkpoint;
      const guards = [a.createIoGuard([pair.sourcePath]), b.createIoGuard([pair.targetPath])];
      const check = () => { cancelled(signal); this.check(pair); guards.forEach(g => g.assertAnchors()); };
      if (purpose === 'move') {
        check(); const original = a.recordPreMutation(p.source.turnId, p.source.relativePath);
        if (original.originalHash !== p.sourceSha256 || original.originalKind !== 'file') fail('A9_TRANSFER_BASELINE_INVALID');
        check(); const dest = b.recordPreMutation(p.target.turnId, p.target.relativePath);
        if (dest.originalKind !== 'absent') fail('A9_TRANSFER_BASELINE_INVALID');
        check(); a.setPairedTransfer(p.source.turnId, transferId, p.source.relativePath, false);
        check(); b.setPairedTransfer(p.target.turnId, transferId, p.target.relativePath, false);
        const now = new Date().toISOString();
        r = { schemaVersion: 1, transferId, source: p.source, target: p.target, conversationId: who.conversationId,
          sourceSha256: p.sourceSha256, sizeBytes: p.sizeBytes, sourceRootDigest: hash(json(pair.sourceRoot)), targetRootDigest: hash(json(pair.targetRoot)), phase: 'prepared', createdAt: now, updatedAt: now };
        check(); r = this.persist(pair, r, 'prepared');
        check(); const bytes = a.readPairedOriginal(p.source.turnId, transferId, p.source.relativePath, p.sourceSha256);
        await this.publish(pair, 'target', pair.targetPath, pair.targetCanonicalPath, bytes, p.sourceSha256, signal, () => { targetPublished = true; });
        check(); b.recordPostMutation(p.target.turnId, p.target.relativePath, 'create');
        check(); r = this.persist(pair, r, 'target_published');
        check(); if (json(this.fact(pair, pair.sourcePath)) !== json(p.sourceFact) || this.fact(pair, pair.targetPath).sha256 !== p.sourceSha256) fail('A9_TRANSFER_DRIFT');
        check(); pair.guard.check(pair.sourcePath); fs.unlinkSync(pair.sourcePath); sourceDeleted = true;
        check(); a.recordPostMutation(p.source.turnId, p.source.relativePath, 'delete');
        check(); r = this.persist(pair, r, 'moved');
      } else {
        check();
        if (!this.fact(pair, pair.sourcePath).exists) {
          const bytes = a.readPairedOriginal(p.source.turnId, transferId, p.source.relativePath, p.sourceSha256);
          await this.publish(pair, 'source', pair.sourcePath, pair.sourceCanonicalPath, bytes, p.sourceSha256, signal, () => { sourceDeleted = false; });
        }
        check(); if (this.fact(pair, pair.sourcePath).sha256 !== p.sourceSha256) fail('A9_TRANSFER_UNDO_CONFLICT');
        sourceDeleted = false; r = this.persist(pair, r!, 'source_restored');
        check(); const target = this.fact(pair, pair.targetPath);
        if (target.exists) {
          if (target.sha256 !== p.sourceSha256 || json(target) !== json(p.targetFact)) fail('A9_TRANSFER_UNDO_CONFLICT');
          check(); if (this.fact(pair, pair.sourcePath).sha256 !== p.sourceSha256) fail('A9_TRANSFER_UNDO_CONFLICT');
          check(); pair.guard.check(pair.targetPath); fs.unlinkSync(pair.targetPath);
        }
        targetPublished = false;
        check(); r = this.persist(pair, r!, 'closed');
        check(); a.setPairedTransfer(p.source.turnId, transferId, p.source.relativePath, true);
        check(); b.setPairedTransfer(p.target.turnId, transferId, p.target.relativePath, true);
      }
      return { code: purpose === 'move' ? 'A9_TRANSFER_MOVED' : 'A9_TRANSFER_UNDONE', transferId, phase: r!.phase, targetPublished, sourceDeleted };
    } catch (error) {
      const code = error instanceof OfficeTransferError ? error.code : 'A9_TRANSFER_IO_FAILED';
      return { code, transferId, phase: r?.phase, targetPublished, sourceDeleted };
    } finally { this.plans.delete(planId); this.busy = false; }
  }
}
