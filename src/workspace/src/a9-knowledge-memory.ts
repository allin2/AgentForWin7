/** A9-81 phase 1. Versioned workspace knowledge assets under `.knowledge/`.
 * Every write is previewed first, bound to an exact host approval, guarded against
 * redirected directories and links, and recorded in CheckpointManager for undo.
 * Nothing here runs without a consumed approval; Read Only hosts never reach execute.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { TextDecoder } from 'util';
import { CheckpointManager } from './checkpoint-manager';
import { IoGuard, captureAnchor, captureNearestAnchor, samePath } from './directory-identity';
import { OfficeBatchIdentity } from './a9-office-batch';
import { assertAbsent, deepFreeze, officeCanonicalJson, officeIdentityKey, officeSha256 } from './a9-office-kernel';

export const KNOWLEDGE_MANIFEST_PATH = '.knowledge/manifest.json';
export const KNOWLEDGE_MEMORY_DIR = '.knowledge/memories';
export const KNOWLEDGE_WIKI_DIR = '.knowledge/wiki';
export const KNOWLEDGE_DEFAULT_IGNORE_PATTERNS: ReadonlyArray<string> = Object.freeze(['.git', '.agent_recovery', 'node_modules', '~$*', '*.tmp']);
export const KNOWLEDGE_LIMITS = Object.freeze({
  titleChars: 120,
  contentBytes: 16384,
  tags: 16,
  tagChars: 32,
  reasonChars: 500,
  memoryFileBytes: 65536,
  manifestBytes: 65536,
  ignorePatterns: 64,
  ignorePatternChars: 128,
  externalSources: 16,
  pathChars: 240,
  maxPlans: 16,
  wikiBytes: 65536,
});

export type KnowledgeMemoryStatus = 'active' | 'superseded';
export type KnowledgeSourceType = 'conversation_memory' | 'local_file' | 'external_api';

export interface KnowledgeMemoryDocument {
  schemaVersion: 1;
  id: string;
  title: string;
  status: KnowledgeMemoryStatus;
  sourceType: KnowledgeSourceType;
  sourceSessionId?: string;
  externalId?: string;
  createdAt: string;
  updatedAt: string;
  supersedes?: string;
  supersededBy?: string;
  supersededAt?: string;
  supersededReason?: string;
  tags: string[];
  body: string;
  /** 1-based file line where the body starts. */
  bodyLine: number;
}

export interface KnowledgeManifest {
  schemaVersion: 1;
  sources: Array<{ id: string; kind: 'workspace'; root: '.' }>;
  externalReadOnlySources: Array<{ id: string; root: string }>;
  ignorePatterns: string[];
  lastSync: { at: string; indexedFiles: number; uncoveredFiles: number } | null;
  uncoveredSummary: { total: number; byReason: Record<string, number> };
  updatedAt: string;
}

export interface KnowledgeSyncSummary { at: string; indexedFiles: number; uncoveredFiles: number; byReason: Record<string, number> }

export class KnowledgeMemoryError extends Error {
  constructor(public readonly code: string) { super(code); this.name = 'KnowledgeMemoryError'; }
}
function fail(code: string): never { throw new KnowledgeMemoryError(code); }
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && code ? code : 'KNOWLEDGE_MEMORY_FAILED';
}

const MEMORY_ID = /^mem-(\d{8})-([a-f0-9]{8})$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f￾￿]/;
const FIELD_ORDER = ['schemaVersion', 'id', 'title', 'status', 'sourceType', 'sourceSessionId', 'externalId', 'createdAt', 'updatedAt',
  'supersedes', 'supersededBy', 'supersededAt', 'supersededReason', 'tags'] as const;
const OPTIONAL_STRINGS = ['sourceSessionId', 'externalId', 'supersedes', 'supersededBy', 'supersededAt', 'supersededReason'] as const;

/** `mem-YYYYMMDD-xxxxxxxx` lives at `.knowledge/memories/YYYYMMDD-xxxxxxxx.md` (ASCII, short for Win7 paths). */
export function knowledgeMemoryPath(id: string): string {
  const match = MEMORY_ID.exec(id);
  if (!match) fail('KNOWLEDGE_MEMORY_ID_INVALID');
  return `${KNOWLEDGE_MEMORY_DIR}/${match[1]}-${match[2]}.md`;
}

function plainText(value: unknown, max: number, code: string, multiline = false): string {
  if (typeof value !== 'string') fail(code);
  const text = value.replace(/\r\n?/g, '\n');
  if (!text.trim() || text.length > max || CONTROL.test(text) || (!multiline && /[\n\t]/.test(text))) fail(code);
  for (let i = 0; i < text.length; i++) {
    const n = text.charCodeAt(i);
    if (n >= 0xd800 && n <= 0xdbff) { const next = text.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) fail(code); }
    else if (n >= 0xdc00 && n <= 0xdfff) fail(code);
  }
  return multiline ? text : text.trim();
}

function validTags(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > KNOWLEDGE_LIMITS.tags) fail('KNOWLEDGE_MEMORY_TAGS_INVALID');
  const tags = value.map(tag => plainText(tag, KNOWLEDGE_LIMITS.tagChars, 'KNOWLEDGE_MEMORY_TAGS_INVALID'));
  return [...new Set(tags)];
}

/** Strict reader: the frontmatter is the exact field set written by this module (JSON scalars are valid YAML). */
export function parseKnowledgeMemory(input: string | Buffer): KnowledgeMemoryDocument {
  let text: string;
  if (Buffer.isBuffer(input)) {
    if (input.length > KNOWLEDGE_LIMITS.memoryFileBytes) fail('KNOWLEDGE_MEMORY_FORMAT_INVALID');
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(input); } catch { fail('KNOWLEDGE_MEMORY_FORMAT_INVALID'); }
  } else text = input;
  // Win7 Notepad may add a BOM or CRLF when a person edits the file; neither changes meaning.
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines[0] !== '---') fail('KNOWLEDGE_MEMORY_FORMAT_INVALID');
  const end = lines.indexOf('---', 1);
  if (end < 2 || end > 40) fail('KNOWLEDGE_MEMORY_FORMAT_INVALID');
  const fields: Record<string, unknown> = {};
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z]+): (.+)$/.exec(line);
    if (!match || !(FIELD_ORDER as readonly string[]).includes(match[1]) || match[1] in fields) fail('KNOWLEDGE_MEMORY_FORMAT_INVALID');
    try { fields[match[1]] = JSON.parse(match[2]); } catch { fail('KNOWLEDGE_MEMORY_FORMAT_INVALID'); }
  }
  const memoryId = (value: unknown) => typeof value === 'string' && MEMORY_ID.test(value);
  if (fields.schemaVersion !== 1 || !memoryId(fields.id) || !['active', 'superseded'].includes(fields.status as string) ||
      !['conversation_memory', 'local_file', 'external_api'].includes(fields.sourceType as string) ||
      ![fields.createdAt, fields.updatedAt].every(value => typeof value === 'string' && ISO_UTC.test(value)) ||
      (fields.supersedes !== undefined && !memoryId(fields.supersedes)) || (fields.supersededBy !== undefined && !memoryId(fields.supersededBy)) ||
      (fields.supersededAt !== undefined && !(typeof fields.supersededAt === 'string' && ISO_UTC.test(fields.supersededAt))) ||
      OPTIONAL_STRINGS.some(key => fields[key] !== undefined && typeof fields[key] !== 'string')) fail('KNOWLEDGE_MEMORY_FORMAT_INVALID');
  const title = plainText(fields.title, KNOWLEDGE_LIMITS.titleChars, 'KNOWLEDGE_MEMORY_FORMAT_INVALID');
  const tags = validTags(fields.tags);
  let bodyStart = end + 1;
  if (lines[bodyStart] === '') bodyStart += 1;
  const body = lines.slice(bodyStart).join('\n').replace(/\n+$/, '');
  if (Buffer.byteLength(body, 'utf8') > KNOWLEDGE_LIMITS.contentBytes || CONTROL.test(body)) fail('KNOWLEDGE_MEMORY_FORMAT_INVALID');
  const document: KnowledgeMemoryDocument = {
    schemaVersion: 1, id: fields.id as string, title, status: fields.status as KnowledgeMemoryStatus,
    sourceType: fields.sourceType as KnowledgeSourceType, createdAt: fields.createdAt as string, updatedAt: fields.updatedAt as string,
    tags, body, bodyLine: bodyStart + 1,
  };
  for (const key of OPTIONAL_STRINGS) if (fields[key] !== undefined) (document as unknown as Record<string, unknown>)[key] = fields[key];
  return document;
}

export function serializeKnowledgeMemory(document: Omit<KnowledgeMemoryDocument, 'bodyLine'>): string {
  const lines = ['---'];
  for (const key of FIELD_ORDER) {
    const value = (document as unknown as Record<string, unknown>)[key];
    if (value !== undefined) lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---', '', document.body.replace(/\n+$/, ''), '');
  return lines.join('\n');
}

function validPattern(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= KNOWLEDGE_LIMITS.ignorePatternChars &&
    !/[\x00-\x1f\\:]/.test(value) && !value.split('/').some(part => part === '..');
}

export function parseKnowledgeManifest(input: string | Buffer): KnowledgeManifest {
  let value: any;
  try {
    const text = Buffer.isBuffer(input) ? new TextDecoder('utf-8', { fatal: true }).decode(input) : input;
    if (Buffer.byteLength(text, 'utf8') > KNOWLEDGE_LIMITS.manifestBytes) fail('KNOWLEDGE_MANIFEST_INVALID');
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch (error) {
    if (error instanceof KnowledgeMemoryError) throw error;
    fail('KNOWLEDGE_MANIFEST_INVALID');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1) fail('KNOWLEDGE_MANIFEST_INVALID');
  const external = value.externalReadOnlySources ?? [];
  const patterns = value.ignorePatterns ?? [...KNOWLEDGE_DEFAULT_IGNORE_PATTERNS];
  if (!Array.isArray(external) || external.length > KNOWLEDGE_LIMITS.externalSources ||
      external.some((item: any) => !item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.root !== 'string' ||
        item.id.length > 64 || item.root.length > KNOWLEDGE_LIMITS.pathChars) ||
      !Array.isArray(patterns) || patterns.length > KNOWLEDGE_LIMITS.ignorePatterns || !patterns.every(validPattern)) fail('KNOWLEDGE_MANIFEST_INVALID');
  const lastSync = value.lastSync && typeof value.lastSync === 'object' && typeof value.lastSync.at === 'string'
    ? { at: value.lastSync.at, indexedFiles: Number(value.lastSync.indexedFiles) || 0, uncoveredFiles: Number(value.lastSync.uncoveredFiles) || 0 }
    : null;
  const byReason: Record<string, number> = {};
  for (const [reason, count] of Object.entries(value.uncoveredSummary?.byReason ?? {})) {
    if (/^[A-Z][A-Z0-9_]{0,63}$/.test(reason) && Number.isSafeInteger(count)) byReason[reason] = count as number;
  }
  return {
    schemaVersion: 1,
    sources: [{ id: 'workspace', kind: 'workspace', root: '.' }],
    externalReadOnlySources: external.map((item: any) => ({ id: item.id, root: item.root })),
    ignorePatterns: [...patterns],
    lastSync,
    uncoveredSummary: { total: Number(value.uncoveredSummary?.total) || 0, byReason },
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  };
}

function serializeManifest(manifest: KnowledgeManifest): string {
  return JSON.stringify(manifest, null, 2) + '\n';
}

function validSummary(value: unknown): KnowledgeSyncSummary | undefined {
  const summary = value as KnowledgeSyncSummary | undefined;
  if (!summary || typeof summary !== 'object' || typeof summary.at !== 'string' || !ISO_UTC.test(summary.at) ||
      !Number.isSafeInteger(summary.indexedFiles) || !Number.isSafeInteger(summary.uncoveredFiles) ||
      !summary.byReason || typeof summary.byReason !== 'object') return undefined;
  const byReason: Record<string, number> = {};
  for (const [reason, count] of Object.entries(summary.byReason)) {
    if (/^[A-Z][A-Z0-9_]{0,63}$/.test(reason) && Number.isSafeInteger(count) && count >= 0) byReason[reason] = count;
  }
  return { at: summary.at, indexedFiles: summary.indexedFiles, uncoveredFiles: summary.uncoveredFiles, byReason };
}

export interface KnowledgeMemorySaveInput {
  action: 'save';
  title: string;
  content: string;
  tags?: string[];
  supersedes?: string;
  sourceSessionId?: string;
}
export interface KnowledgeMemorySupersedeInput {
  action: 'supersede';
  id: string;
  reason: string;
}
export type KnowledgeMemoryInput = KnowledgeMemorySaveInput | KnowledgeMemorySupersedeInput |
  { action: 'wiki'; path: string; content: string };

export interface KnowledgeMemoryWrite {
  path: string;
  kind: 'create' | 'modify';
  bytes: number;
  sha256: string;
  expectedSha256?: string;
  /** The primary write uses plan.preview. All companion writes carry their own full preview. */
  preview?: string;
}

export interface KnowledgeMemoryPlan {
  schemaVersion: 1;
  planId: string;
  purpose: 'knowledge_memory_save' | 'knowledge_memory_supersede' | 'knowledge_wiki_write';
  identity: OfficeBatchIdentity;
  memory?: { id: string; title: string; status: KnowledgeMemoryStatus; path: string; tags: string[]; supersedes?: string; supersededBy?: string };
  writes: ReadonlyArray<KnowledgeMemoryWrite>;
  preview: string;
  approvalRequired: true;
}

export interface KnowledgeMemoryApprovalBinding {
  schemaVersion: 1;
  purpose: KnowledgeMemoryPlan['purpose'];
  planId: string;
  identity: OfficeBatchIdentity;
  workspaceRoot: string;
  memory: KnowledgeMemoryPlan['memory'];
  writes: ReadonlyArray<KnowledgeMemoryWrite>;
  preview: string;
  bindingSha256: string;
}

export interface KnowledgeMemoryResult {
  schemaVersion: 1;
  planId: string;
  status: 'completed' | 'partial' | 'cancelled' | 'failed';
  code: string;
  memory: KnowledgeMemoryPlan['memory'];
  writes: Array<{ path: string; kind: 'create' | 'modify'; status: 'succeeded' | 'failed' | 'cancelled' | 'not_started'; sha256?: string }>;
  recovery: 'recorded' | 'unknown' | 'not_needed';
  checkpointStatus: 'recorded' | 'persistence_failed' | 'not_needed';
}

export interface KnowledgeMemoryApprovalPort {
  consume(approvalId: string, binding: KnowledgeMemoryApprovalBinding): Promise<{ status: 'approved'; bindingSha256: string }>;
}

interface StoredWrite extends KnowledgeMemoryWrite { abs: string; content: Buffer }
interface StoredPlan {
  plan: KnowledgeMemoryPlan;
  key: string;
  used: boolean;
  guard: IoGuard;
  writes: StoredWrite[];
}

type Resolver = (value: string) => { absPath: string; relPath: string; isOutside: boolean };

export interface KnowledgeMemoryPlanContext {
  now?: Date;
  syncSummary?: KnowledgeSyncSummary;
}

export class KnowledgeMemoryService {
  private readonly plans = new Map<string, StoredPlan>();
  private active = false;

  constructor(
    private readonly root: string,
    private readonly checkpoint: CheckpointManager,
    private readonly resolve: Resolver,
    private readonly approval?: KnowledgeMemoryApprovalPort,
    private readonly containsSensitiveData: (value: string) => boolean = () => false,
  ) {}

  /** Lexical target inside the workspace, no link on any existing segment, Win7 path budget. */
  private target(relative: string): string {
    const abs = path.resolve(this.root, relative);
    const temp = path.join(path.dirname(abs), `.a9-kn-${'0'.repeat(16)}.tmp`);
    if (abs.length > KNOWLEDGE_LIMITS.pathChars || temp.length > KNOWLEDGE_LIMITS.pathChars) fail('KNOWLEDGE_PATH_TOO_LONG');
    const resolved = this.resolve(relative);
    if (resolved.isOutside || !samePath(abs, resolved.absPath)) fail('KNOWLEDGE_PATH_REDIRECTED');
    let probe = this.root;
    for (const segment of relative.split('/')) {
      probe = path.join(probe, segment);
      try {
        if (fs.lstatSync(probe).isSymbolicLink()) fail('KNOWLEDGE_PATH_REDIRECTED');
      } catch (error) {
        if (error instanceof KnowledgeMemoryError) throw error;
        if (errorCode(error) !== 'ENOENT') throw error;
      }
    }
    return abs;
  }

  /** Regular file read through the guard; returns undefined only for a missing file. */
  private readExisting(abs: string, guard: IoGuard, limit: number): Buffer | undefined {
    guard.check(abs);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(abs); } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) fail('KNOWLEDGE_NOT_REGULAR_FILE');
    if (stat.size > limit) fail('KNOWLEDGE_FILE_TOO_LARGE');
    const buffer = fs.readFileSync(abs);
    const after = fs.lstatSync(abs);
    if (after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) fail('KNOWLEDGE_TARGET_CHANGED');
    return buffer;
  }

  private sensitive(...values: string[]): void {
    if (values.some(value => this.containsSensitiveData(value))) fail('KNOWLEDGE_MEMORY_SENSITIVE_DATA');
  }

  private manifestWrite(guard: IoGuard, now: string, summary?: KnowledgeSyncSummary): { content: Buffer; expectedSha256?: string } {
    const abs = this.target(KNOWLEDGE_MANIFEST_PATH);
    const existing = this.readExisting(abs, guard, KNOWLEDGE_LIMITS.manifestBytes);
    const base: KnowledgeManifest = existing ? parseKnowledgeManifest(existing) : {
      schemaVersion: 1,
      sources: [{ id: 'workspace', kind: 'workspace', root: '.' }],
      externalReadOnlySources: [],
      ignorePatterns: [...KNOWLEDGE_DEFAULT_IGNORE_PATTERNS],
      lastSync: null,
      uncoveredSummary: { total: 0, byReason: {} },
      updatedAt: now,
    };
    const next: KnowledgeManifest = {
      ...base,
      ...(summary ? {
        lastSync: { at: summary.at, indexedFiles: summary.indexedFiles, uncoveredFiles: summary.uncoveredFiles },
        uncoveredSummary: { total: summary.uncoveredFiles, byReason: summary.byReason },
      } : {}),
      updatedAt: now,
    };
    return { content: Buffer.from(serializeManifest(next), 'utf8'), ...(existing ? { expectedSha256: officeSha256(existing) } : {}) };
  }

  private readMemory(id: string, guard: IoGuard): { rel: string; abs: string; buffer: Buffer; document: KnowledgeMemoryDocument } {
    const rel = knowledgeMemoryPath(id);
    const abs = this.target(rel);
    const buffer = this.readExisting(abs, guard, KNOWLEDGE_LIMITS.memoryFileBytes);
    if (!buffer) fail('KNOWLEDGE_MEMORY_NOT_FOUND');
    const document = parseKnowledgeMemory(buffer);
    if (document.id !== id) fail('KNOWLEDGE_MEMORY_NOT_FOUND');
    return { rel, abs, buffer, document };
  }

  async plan(identity: OfficeBatchIdentity, input: KnowledgeMemoryInput, context: KnowledgeMemoryPlanContext = {}, signal?: AbortSignal): Promise<KnowledgeMemoryPlan> {
    if (signal?.aborted) fail('KNOWLEDGE_CANCELLED');
    const key = officeIdentityKey(identity, () => fail('KNOWLEDGE_IDENTITY_INVALID'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('KNOWLEDGE_INPUT_INVALID');
    if (this.plans.size >= KNOWLEDGE_LIMITS.maxPlans) {
      const used = [...this.plans].find(([, stored]) => stored.used) ?? [...this.plans][0];
      if (used) this.plans.delete(used[0]);
    }
    const date = context.now ?? new Date();
    const now = date.toISOString();
    const summary = validSummary(context.syncSummary);
    const rootAnchor = captureAnchor(this.root);
    const directory = input.action === 'wiki' ? KNOWLEDGE_WIKI_DIR : KNOWLEDGE_MEMORY_DIR;
    const guard = new IoGuard([rootAnchor, captureNearestAnchor(path.join(this.root, directory))]);
    const writes: StoredWrite[] = [];
    const push = (rel: string, kind: 'create' | 'modify', content: Buffer, expectedSha256?: string) => {
      writes.push({ path: rel, abs: this.target(rel), kind, content, bytes: content.length, sha256: officeSha256(content),
        ...(expectedSha256 ? { expectedSha256 } : {}) });
    };
    let memory: KnowledgeMemoryPlan['memory'];
    let purpose: KnowledgeMemoryPlan['purpose'];
    if (input.action === 'wiki') {
      if (Object.keys(input).some(name => !['action', 'path', 'content'].includes(name)) ||
          typeof input.path !== 'string' || !/^\.knowledge\/wiki\/[^\\/:\x00-\x1f*?"<>|]+\.md$/i.test(input.path) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(path.basename(input.path)) ||
          typeof input.content !== 'string' || input.content.startsWith('\ufeff')) fail('KNOWLEDGE_INPUT_INVALID');
      const content = Buffer.from(plainText(input.content, KNOWLEDGE_LIMITS.wikiBytes, 'KNOWLEDGE_INPUT_INVALID', true), 'utf8');
      if (content.length > KNOWLEDGE_LIMITS.wikiBytes) fail('KNOWLEDGE_FILE_TOO_LARGE');
      const previous = this.readExisting(this.target(input.path), guard, KNOWLEDGE_LIMITS.wikiBytes);
      push(input.path, previous ? 'modify' : 'create', content, previous && officeSha256(previous));
      purpose = 'knowledge_wiki_write';
    } else if (input.action === 'save') {
      const allowed = ['action', 'title', 'content', 'tags', 'supersedes', 'sourceSessionId'];
      if (Object.keys(input).some(name => !allowed.includes(name))) fail('KNOWLEDGE_INPUT_INVALID');
      const title = plainText(input.title, KNOWLEDGE_LIMITS.titleChars, 'KNOWLEDGE_MEMORY_TITLE_INVALID');
      const body = plainText(input.content, KNOWLEDGE_LIMITS.contentBytes, 'KNOWLEDGE_MEMORY_CONTENT_INVALID', true).replace(/\n+$/, '');
      if (Buffer.byteLength(body, 'utf8') > KNOWLEDGE_LIMITS.contentBytes) fail('KNOWLEDGE_MEMORY_CONTENT_INVALID');
      const tags = validTags(input.tags);
      const sourceSessionId = input.sourceSessionId === undefined ? undefined
        : plainText(input.sourceSessionId, 128, 'KNOWLEDGE_INPUT_INVALID');
      this.sensitive(title, body, ...tags);
      let previous: ReturnType<KnowledgeMemoryService['readMemory']> | undefined;
      if (input.supersedes !== undefined) {
        if (typeof input.supersedes !== 'string') fail('KNOWLEDGE_MEMORY_ID_INVALID');
        previous = this.readMemory(input.supersedes, guard);
        if (previous.document.status !== 'active') fail('KNOWLEDGE_MEMORY_NOT_ACTIVE');
      }
      const stamp = now.slice(0, 10).replace(/-/g, '');
      let id = '';
      for (let attempt = 0; attempt < 4 && !id; attempt++) {
        const candidate = `mem-${stamp}-${crypto.randomBytes(4).toString('hex')}`;
        const abs = this.target(knowledgeMemoryPath(candidate));
        try { assertAbsent(abs, guard, () => fail('KNOWLEDGE_TARGET_EXISTS')); id = candidate; }
        catch (error) { if (errorCode(error) !== 'KNOWLEDGE_TARGET_EXISTS') throw error; }
      }
      if (!id) fail('KNOWLEDGE_TARGET_EXISTS');
      const document = {
        schemaVersion: 1 as const, id, title, status: 'active' as const, sourceType: 'conversation_memory' as const,
        ...(sourceSessionId ? { sourceSessionId } : {}), createdAt: now, updatedAt: now,
        ...(previous ? { supersedes: previous.document.id } : {}), tags, body,
      };
      const text = serializeKnowledgeMemory(document);
      if (Buffer.byteLength(text, 'utf8') > KNOWLEDGE_LIMITS.memoryFileBytes) fail('KNOWLEDGE_MEMORY_CONTENT_INVALID');
      push(knowledgeMemoryPath(id), 'create', Buffer.from(text, 'utf8'));
      if (previous) {
        const { bodyLine: _line, ...old } = previous.document;
        const replaced = serializeKnowledgeMemory({ ...old, status: 'superseded', updatedAt: now, supersededBy: id, supersededAt: now,
          supersededReason: `由 ${id} 替代` });
        push(previous.rel, 'modify', Buffer.from(replaced, 'utf8'), officeSha256(previous.buffer));
      }
      purpose = 'knowledge_memory_save';
      memory = { id, title, status: 'active', path: knowledgeMemoryPath(id), tags, ...(previous ? { supersedes: previous.document.id } : {}) };
    } else if (input.action === 'supersede') {
      if (Object.keys(input).some(name => !['action', 'id', 'reason'].includes(name))) fail('KNOWLEDGE_INPUT_INVALID');
      if (typeof input.id !== 'string') fail('KNOWLEDGE_MEMORY_ID_INVALID');
      const reason = plainText(input.reason, KNOWLEDGE_LIMITS.reasonChars, 'KNOWLEDGE_SUPERSEDE_REASON_INVALID');
      this.sensitive(reason);
      const current = this.readMemory(input.id, guard);
      if (current.document.status !== 'active') fail('KNOWLEDGE_MEMORY_NOT_ACTIVE');
      const { bodyLine: _line, ...old } = current.document;
      const text = serializeKnowledgeMemory({ ...old, status: 'superseded', updatedAt: now, supersededAt: now, supersededReason: reason });
      push(current.rel, 'modify', Buffer.from(text, 'utf8'), officeSha256(current.buffer));
      purpose = 'knowledge_memory_supersede';
      memory = { id: current.document.id, title: current.document.title, status: 'superseded', path: current.rel, tags: current.document.tags };
    } else fail('KNOWLEDGE_INPUT_INVALID');
    if (input.action !== 'wiki') {
      const manifest = this.manifestWrite(guard, now, summary);
      push(KNOWLEDGE_MANIFEST_PATH, manifest.expectedSha256 ? 'modify' : 'create', manifest.content, manifest.expectedSha256);
    }
    // Derive every preview from the exact buffer used for publication, including replacements.
    for (const write of writes) this.sensitive(write.path, write.content.toString('utf8'));
    const plan = deepFreeze<KnowledgeMemoryPlan>({
      schemaVersion: 1,
      planId: crypto.randomBytes(16).toString('hex'),
      purpose,
      identity: { ...identity },
      memory,
      writes: writes.map(({ abs: _abs, content, ...write }, index) =>
        index === 0 ? write : { ...write, preview: content.toString('utf8') }),
      preview: writes[0].content.toString('utf8'),
      approvalRequired: true,
    });
    this.plans.set(plan.planId, { plan, key, used: false, guard, writes });
    return plan;
  }

  private binding(stored: StoredPlan): KnowledgeMemoryApprovalBinding {
    const base = {
      schemaVersion: 1 as const,
      purpose: stored.plan.purpose,
      planId: stored.plan.planId,
      identity: stored.plan.identity,
      workspaceRoot: this.root,
      memory: stored.plan.memory,
      writes: stored.plan.writes,
      preview: stored.plan.preview,
    };
    return deepFreeze({ ...base, bindingSha256: officeSha256(officeCanonicalJson(base)) });
  }

  /** Every target still has the exact state the preview was built from. */
  private verify(stored: StoredPlan, guard: IoGuard): void {
    guard.assertAnchors();
    for (const write of stored.writes) {
      this.target(write.path);
      if (write.kind === 'create') {
        assertAbsent(write.abs, guard, () => fail('KNOWLEDGE_TARGET_EXISTS'));
      } else {
        const current = this.readExisting(write.abs, guard, Math.max(KNOWLEDGE_LIMITS.memoryFileBytes, KNOWLEDGE_LIMITS.manifestBytes));
        if (!current || officeSha256(current) !== write.expectedSha256) fail('KNOWLEDGE_TARGET_CHANGED');
      }
    }
  }

  private stored(planId: string, identity: OfficeBatchIdentity): StoredPlan {
    const stored = this.plans.get(planId);
    if (!stored) fail('KNOWLEDGE_PLAN_UNKNOWN');
    if (stored.used) fail('KNOWLEDGE_PLAN_CONSUMED');
    if (officeIdentityKey(identity, () => fail('KNOWLEDGE_IDENTITY_INVALID')) !== stored.key) fail('KNOWLEDGE_IDENTITY_MISMATCH');
    return stored;
  }

  async prepare(planId: string, identity: OfficeBatchIdentity, signal?: AbortSignal): Promise<KnowledgeMemoryApprovalBinding> {
    const stored = this.stored(planId, identity);
    if (signal?.aborted) fail('KNOWLEDGE_CANCELLED');
    this.verify(stored, stored.guard);
    return this.binding(stored);
  }

  async execute(options: { planId: string; identity: OfficeBatchIdentity; approvalId: string; signal?: AbortSignal }): Promise<KnowledgeMemoryResult> {
    if (this.active) fail('KNOWLEDGE_BUSY');
    const stored = this.stored(options.planId, options.identity);
    if (!this.approval || typeof options.approvalId !== 'string' || !options.approvalId) fail('KNOWLEDGE_APPROVAL_REQUIRED');
    const signal = options.signal;
    if (signal?.aborted) fail('KNOWLEDGE_CANCELLED');
    const authorization = this.binding(stored);
    this.active = true;
    stored.used = true;
    const turnId = stored.plan.identity.turnId;
    const writes: KnowledgeMemoryResult['writes'] = stored.writes.map(write => ({ path: write.path, kind: write.kind, status: 'not_started' }));
    let status: KnowledgeMemoryResult['status'] = 'failed';
    let code = 'KNOWLEDGE_MEMORY_FAILED';
    let recovery: KnowledgeMemoryResult['recovery'] = 'not_needed';
    let checkpointStatus: KnowledgeMemoryResult['checkpointStatus'] = 'not_needed';
    const temps: string[] = [];
    let guard = stored.guard;
    try {
      const approved = await this.approval.consume(options.approvalId, authorization);
      if (!approved || approved.status !== 'approved' || approved.bindingSha256 !== authorization.bindingSha256) fail('KNOWLEDGE_APPROVAL_REJECTED');
      if (signal?.aborted) fail('KNOWLEDGE_CANCELLED');
      this.verify(stored, stored.guard);
      guard = this.checkpoint.createIoGuard(stored.writes.map(write => write.abs))
        .with([() => { stored.guard.assertAnchors(); return undefined; }]);
      for (let index = 0; index < stored.writes.length; index++) {
        const write = stored.writes[index];
        if (signal?.aborted) {
          code = 'KNOWLEDGE_CANCELLED';
          for (let rest = index; rest < writes.length; rest++) writes[rest].status = 'cancelled';
          break;
        }
        const directory = path.dirname(write.abs);
        guard.ensureDirectory(directory);
        guard = guard.with([captureAnchor(directory)]);
        const temp = path.join(directory, `.a9-kn-${crypto.randomBytes(8).toString('hex')}.tmp`);
        guard.check(temp);
        const fd = fs.openSync(temp, 'wx');
        temps.push(temp);
        try {
          fs.writeFileSync(fd, write.content);
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        // Re-check the exact pre-state immediately before the checkpoint and the publication.
        if (write.kind === 'create') assertAbsent(write.abs, guard, () => fail('KNOWLEDGE_TARGET_EXISTS'));
        else {
          const current = this.readExisting(write.abs, guard, Math.max(KNOWLEDGE_LIMITS.memoryFileBytes, KNOWLEDGE_LIMITS.manifestBytes));
          if (!current || officeSha256(current) !== write.expectedSha256) fail('KNOWLEDGE_TARGET_CHANGED');
        }
        await this.checkpoint.recordPreMutationAsync(turnId, write.path, { guard, signal });
        guard.check(temp);
        guard.check(write.abs);
        if (write.kind === 'create') fs.linkSync(temp, write.abs);
        else fs.renameSync(temp, write.abs);
        writes[index].status = 'succeeded';
        writes[index].sha256 = write.sha256;
        recovery = 'unknown';
        checkpointStatus = 'persistence_failed';
        await this.checkpoint.recordPostMutationAsync(turnId, write.path, write.kind, { guard, fileHash: write.sha256 });
        recovery = 'recorded';
        checkpointStatus = 'recorded';
      }
      const done = writes.filter(write => write.status === 'succeeded').length;
      if (done === writes.length) {
        status = 'completed';
        code = stored.plan.purpose === 'knowledge_wiki_write' ? 'KNOWLEDGE_WIKI_OK' : 'KNOWLEDGE_MEMORY_OK';
      }
      else status = done ? 'partial' : 'cancelled';
    } catch (error) {
      code = errorCode(error);
      if (code === 'KNOWLEDGE_CANCELLED' || signal?.aborted) code = 'KNOWLEDGE_CANCELLED';
      const done = writes.some(write => write.status === 'succeeded');
      status = done ? 'partial' : code === 'KNOWLEDGE_CANCELLED' ? 'cancelled' : 'failed';
      for (const write of writes) if (write.status === 'not_started') write.status = code === 'KNOWLEDGE_CANCELLED' ? 'cancelled' : 'failed';
    } finally {
      for (const temp of temps) {
        try { guard.check(temp); fs.unlinkSync(temp); }
        catch (error) { if (errorCode(error) !== 'ENOENT') recovery = 'unknown'; }
      }
      this.active = false;
    }
    return { schemaVersion: 1, planId: stored.plan.planId, status, code, memory: stored.plan.memory, writes, recovery, checkpointStatus };
  }
}
