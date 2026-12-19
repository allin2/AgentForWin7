import * as crypto from 'crypto';

/**
 * The exhaustive outcomes for one user- or system-triggered Turn.
 * NEEDS_APPROVAL is a serializable suspension point rather than a terminal
 * Thread state. COMPLETED_WITH_WARNINGS 与 BLOCKED 支撑诚实完成三态
 * （A9-A05）：未验证的完成不冒充已验证完成。
 */
export enum TurnOutcome {
  COMPLETED = 'completed',
  COMPLETED_WITH_WARNINGS = 'completed_with_warnings',
  NEEDS_APPROVAL = 'needs_approval',
  NEEDS_INPUT = 'needs_input',
  BUDGET_EXCEEDED = 'budget_exceeded',
  CANCELLED = 'cancelled',
  STUCK = 'stuck',
  BLOCKED = 'blocked',
  FAILED = 'failed',
}

/** Four independent guardrails applied to one Turn. */
export interface TurnBudget {
  maxSteps: number;
  maxTokens: number;
  maxWallMs: number;
  maxToolCalls: number;
  /** Separate bounded grace period for the no-tool final summary call. */
  finalSummaryGraceMs: number;
}

export const DEFAULT_TURN_BUDGET: Readonly<TurnBudget> = Object.freeze({
  maxSteps: 40,
  maxTokens: 400_000,
  maxWallMs: 15 * 60_000,
  maxToolCalls: 100,
  finalSummaryGraceMs: 5_000,
});

export type BudgetExceededReason =
  | 'max_steps'
  | 'max_tokens'
  | 'max_wall_ms'
  | 'max_tool_calls';

export interface TurnUsage {
  steps: number;
  tokens: number;
  toolCalls: number;
  modelAttempts: number;
  elapsedMs: number;
}

export function validateTurnBudget(budget: TurnBudget): void {
  const fields: Array<keyof TurnBudget> = [
    'maxSteps',
    'maxTokens',
    'maxWallMs',
    'maxToolCalls',
    'finalSummaryGraceMs',
  ];
  for (const field of fields) {
    const value = budget[field];
    if (!Number.isFinite(value) || value < 1 || !Number.isInteger(value)) {
      throw new TypeError(`TurnBudget.${field} must be a positive integer`);
    }
  }
}

export function checkTurnBudget(
  budget: TurnBudget,
  usage: TurnUsage,
): BudgetExceededReason | undefined {
  if (usage.elapsedMs >= budget.maxWallMs) return 'max_wall_ms';
  if (usage.steps >= budget.maxSteps) return 'max_steps';
  if (usage.tokens >= budget.maxTokens) return 'max_tokens';
  if (usage.toolCalls >= budget.maxToolCalls) return 'max_tool_calls';
  return undefined;
}

/**
 * Detects a consecutive repetition of the same tool name and canonicalized
 * argument object. The implementation uses only Node 16-compatible APIs.
 */
export class LoopDetector {
  private readonly recent: string[] = [];

  constructor(private readonly threshold = 3) {
    if (!Number.isInteger(threshold) || threshold < 2) {
      throw new TypeError('LoopDetector threshold must be an integer >= 2');
    }
  }

  observe(toolName: string, args: Record<string, unknown>): boolean {
    const signature = crypto
      .createHash('sha256')
      .update(`${toolName}\n${stableSerialize(args)}`, 'utf8')
      .digest('hex');
    this.recent.push(signature);
    if (this.recent.length > this.threshold) this.recent.shift();
    return (
      this.recent.length === this.threshold &&
      this.recent.every((item) => item === signature)
    );
  }

  /**
   * 循环检测按 Turn 重置：连续重复计数不得跨用户 Turn 累积，
   * 否则上一轮的正常调用会被误判为卡死。
   */
  reset(): void {
    this.recent.length = 0;
  }
}

function stableSerialize(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const item = source[key];
      if (item !== undefined) result[key] = canonicalize(item);
    }
    return result;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return String(value);
  }
  return value;
}

interface BrowserNodeOrdinal {
  page: number;
  index: number;
}

interface BrowserPage {
  index: number;
  // Preserve the first page's target when a continuation supplies only its cursor.
  ref?: BrowserNodeOrdinal;
  frame?: number;
}

function maskBrowserHandles(value: Record<string, unknown>) {
  const stable: Record<string, unknown> = { ...value };
  for (const field of ['snapshot', 'frame', 'ref', 'cursor', 'nextCursor', 'option']) {
    const id = stable[field];
    if (typeof id === 'string' && /^[sfrco]_/.test(id)) stable[field] = id.slice(0, 2);
  }
  return stable;
}

function browserListing(entries: unknown[], field: 'ref' | 'frame', remember: (id: string) => void) {
  const prefix = field === 'ref' ? 'r_' : 'f_';
  return entries.map(entry => {
    if (typeof entry === 'string' && entry.startsWith(prefix)) {
      remember(entry);
      return prefix;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const row = entry as Record<string, unknown>;
    const id = row[field] ?? row.id;
    if (typeof id === 'string' && id.startsWith(prefix)) remember(id);
    const stable = maskBrowserHandles(row);
    if (typeof row.id === 'string' && row.id.startsWith(prefix)) stable.id = prefix;
    return stable;
  });
}

/** Tracks the active capture for progress comparisons. The browser port still receives its original handles. */
class BrowserCapture {
  private snapshot?: string;
  private readonly refs = new Map<string, BrowserNodeOrdinal>();
  private readonly frames = new Map<string, number>();
  private readonly cursors = new Map<string, BrowserPage>();
  // First-use ordinals also exist for fabricated handles. Only a capture can issue one.
  private readonly issued = new Set<string>();

  staleArgs(args: Record<string, unknown>) {
    const masked = maskBrowserHandles(args);
    let unknown = false;
    for (const [field, id] of Object.entries(args)) {
      if (masked[field] === id || typeof id !== 'string') continue;
      if (this.issued.has(id)) masked[field] = id;
      else unknown = true;
    }
    return unknown ? masked : undefined;
  }

  private refOrdinal(ref: string): BrowserNodeOrdinal {
    // Ports without a node listing get first-use order.
    const ordinal = this.refs.get(ref) ?? { page: -1, index: this.refs.size };
    this.refs.set(ref, ordinal);
    return ordinal;
  }

  private frameOrdinal(frame: string): number {
    const ordinal = this.frames.get(frame) ?? this.frames.size;
    this.frames.set(frame, ordinal);
    return ordinal;
  }

  progressArgs(args: Record<string, unknown>) {
    const { snapshot, ref, frame, cursor, option, ...target } = args;
    const node = typeof ref === 'string' ? this.refOrdinal(ref) : undefined;
    const frameIndex = typeof frame === 'string' ? this.frameOrdinal(frame) : undefined;
    let page: BrowserPage | undefined;
    if (typeof cursor === 'string') {
      page = this.cursors.get(cursor) ?? { index: this.cursors.size + 1, ref: node, frame: frameIndex };
      this.cursors.set(cursor, page);
    }
    // Each capture has one current snapshot. Keep known-stale snapshot arguments distinct.
    const stale = this.snapshot !== undefined && snapshot !== this.snapshot;
    return { ...target, snapshot: snapshot === undefined ? undefined : Number(stale),
      ref: node, frame: frameIndex, cursor: page, option: typeof option === 'string' ? this.refOrdinal(option) : undefined };
  }

  recordBrowserCapture(tool: string, value: Record<string, unknown>, page: BrowserPage) {
    const listsFrames = tool === 'browser_snapshot' && ((Array.isArray(value.frames) && value.frames.length > 0) ||
      (typeof value.data === 'string' && /^f_[a-zA-Z0-9_-]+(?= )/m.test(value.data)));
    if (tool === 'browser_snapshot' || tool === 'browser_text') {
      if (typeof value.snapshot === 'string' && value.snapshot !== this.snapshot) {
        if (tool === 'browser_snapshot' && page.index === 0) {
          this.issued.clear();
          this.refs.clear();
          this.cursors.clear();
          if (page.frame === undefined || listsFrames) this.frames.clear();
        }
        this.snapshot = value.snapshot;
      }
      for (const id of [value.snapshot, value.frame, value.cursor, value.nextCursor]) {
        if (typeof id === 'string') this.issued.add(id);
      }
      // A frame-scoped read can renew the selected handle without listing the frame tree.
      if (!listsFrames && page.frame !== undefined && typeof value.frame === 'string' && !this.frames.has(value.frame)) {
        this.frames.set(value.frame, page.frame);
      }
      const nextPage = { ...page, index: page.index + 1 };
      for (const cursor of [value.cursor, value.nextCursor]) {
        if (typeof cursor === 'string' && !this.cursors.has(cursor)) this.cursors.set(cursor, nextPage);
      }
    }

    // Match page content and offsets while ignoring the issued tokens.
    const stable = maskBrowserHandles(value);
    if (!['browser_click', 'browser_wait'].includes(tool)) delete stable.navEpoch;
    if (tool !== 'browser_snapshot') return stable;

    let index = 0;
    const rememberRef = (id: string) => {
      this.issued.add(id);
      if (!this.refs.has(id)) this.refs.set(id, { page: page.index, index });
      index++;
    };
    const rememberFrame = (id: string) => { this.issued.add(id); this.frameOrdinal(id); };
    if (Array.isArray(stable.nodes)) stable.nodes = browserListing(stable.nodes, 'ref', rememberRef);
    if (Array.isArray(stable.frames)) stable.frames = browserListing(stable.frames, 'frame', rememberFrame);
    if (typeof stable.data === 'string') {
      stable.data = stable.data.replace(/^([fr])_[a-zA-Z0-9_-]+(?= )/gm, (id, prefix) => {
        if (prefix === 'r') rememberRef(id);
        else rememberFrame(id);
        return prefix + '_*';
      }).replace(/"ref":"(o_[a-zA-Z0-9_-]+)"/g, (_, id) => {
        rememberRef(id);
        return '"ref":"o_*"';
      });
    }
    return stable;
  }
}

interface A9Attempt {
  key: string;
  digest?: string;
  browserPage?: BrowserPage;
  staleKey?: string;
  emptyPoll?: boolean;
  // undefined for opaque results, null when a workspace identity could not be verified.
  fileVersion?: string | null;
}

const hash = (value: unknown) => crypto.createHash('sha256').update(stableSerialize(value)).digest('hex');

/** Per-turn only. An approval resumes the existing attempt, never starts another. */
export class A9ProgressWindow {
  private readonly recent: A9Attempt[] = [];
  private capture?: BrowserCapture;
  private relativeScroll = 0;
  private warning?: { next: A9Attempt; step: number; receipt?: { callId: string; digest: string }; delivered?: boolean };

  bindWarning(callId: string, content: string): void {
    if (this.warning) this.warning.receipt = { callId, digest: hash(content) };
  }

  // Only the final assembled request counts, including after an overflow retry.
  sent(messages: ReadonlyArray<{ role: string; toolCallId?: string; content: string }>): void {
    const warning = this.warning;
    if (!warning?.receipt) return;
    // A provider may reuse an ID from a previous batch. Only its latest reply counts.
    warning.delivered = false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role !== 'tool' || message.toolCallId !== warning.receipt.callId) continue;
      warning.delivered = hash(message.content) === warning.receipt.digest;
      break;
    }
  }

  static pollDigest(payload: any): string {
    const { handleId, nextCursor, oldestCursor, truncated, status, entries, exitCode,
      ownershipState, cleanupRequired, recoveryStatus } = payload;
    const output = Array.isArray(entries) ? entries.map(({ seq, stream, text }) => [seq, stream, text]) : [];
    return hash([handleId, nextCursor, oldestCursor, truncated, status, output, exitCode,
      ownershipState, cleanupRequired, recoveryStatus]);
  }

  reset(): void {
    this.recent.length = 0;
    this.capture = undefined;
    this.relativeScroll = 0;
    this.warning = undefined;
  }

  begin(tool: string, args: Record<string, unknown>, step: number, invalid = false): { message: string; previous: A9Attempt } | undefined {
    // A different wait budget does not change the condition or its target.
    if (tool === 'browser_wait' && !invalid) {
      args = { ...args };
      delete args.timeoutMs;
    }
    const target = !invalid && tool.startsWith('browser_') ? (this.capture ??= new BrowserCapture()).progressArgs(args) : undefined;
    const key = (invalid ? 'invalid:' : 'call:') + hash([tool, target ?? args]);
    const stale = target && this.capture?.staleArgs(args);
    const staleKey = stale ? 'stale:' + hash([tool, stale]) : undefined;
    const [a, b] = this.recent.slice(-2);
    const repeatedStale = staleKey && a?.key === staleKey && b?.key === staleKey;
    if (!invalid && (repeatedStale || (a?.key === key && b?.key === key && a.digest === b.digest))) {
      return { previous: b, message: b.emptyPoll ? '后台进程暂无新数据，已暂停轮询，未停止后台任务。'
        : `Agent loop detected: tool ${tool} repeated 3 times with identical arguments without making progress.` };
    }
    if (this.warning?.delivered && this.warning.step < step && this.warning.next.key === key) {
      return { previous: this.warning.next, message: '连续请求未取得新进展，已暂停。请调整参数或查询策略。' };
    }
    this.warning = undefined;
    const browserPage = target && (target.cursor ?? { index: 0, ref: target.ref, frame: target.frame });
    this.recent.push({ key, browserPage, staleKey });
    if (this.recent.length > 6) this.recent.shift();
    return undefined;
  }

  /** Compare the full producer result, never a model preview or volatile event metadata. */
  complete(tool: string, payload: any, step: number, invalid = false, fileVersion?: string | null): boolean {
    const current = this.recent[this.recent.length - 1];
    current.fileVersion = fileVersion;
    // Normalize rotating tokens only after the browser confirmed a stale target.
    if (current.staleKey && (payload?.error?.code ?? payload?.code) === 'A9_BROWSER_STALE_HANDLE') {
      current.key = current.staleKey;
    }
    const previous = this.recent.slice(0, -1).reverse().find(item => item.key === current.key);
    if (invalid) {
      current.digest = 'schema';
    } else if (payload?.error) {
      current.digest = hash([payload.error.code, payload.error.oldestCursor]);
    } else if (tool === 'read_process_output' && payload) {
      const { status, entries } = payload;
      current.emptyPoll = Array.isArray(entries) && !entries.some(item => item.text) && (status === 'running' || status === 'starting');
      current.digest = A9ProgressWindow.pollDigest(payload);
    } else if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      current.digest = hash([payload]);
    } else {
      const { callId, toolCallId, timestamp, durationMs, elapsedMs, updatedAt, ...stable } = payload;
      // Delta-only ports can advance by equal amounts or return to the same spot.
      if (tool === 'browser_scroll' && !Number.isFinite(stable.position) && Number.isFinite(stable.movedPx)) {
        this.relativeScroll += stable.movedPx;
        stable.position = this.relativeScroll;
      }
      const result = current.browserPage && this.capture ? this.capture.recordBrowserCapture(tool, stable, current.browserPage) : stable;
      if (tool === 'browser_open' || tool === 'browser_close') this.capture = undefined;
      current.digest = hash(result);
    }
    if (previous && (previous.digest !== current.digest || previous.fileVersion !== fileVersion)) {
      this.recent.splice(0, this.recent.length - 1);
    }
    const items = this.recent;
    for (const period of invalid ? [1, 2, 3] : [2, 3]) {
      if (items.length < period * 2) continue;
      const tail = items.slice(-period * 2);
      if (tail.slice(0, period).every((item, i) => item.digest !== undefined &&
          item.key === tail[i + period].key && item.digest === tail[i + period].digest)) {
        this.warning = { next: tail[period], step };
        return true;
      }
    }
    return false;
  }
}
