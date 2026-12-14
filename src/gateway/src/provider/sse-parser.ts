/**
 * @module sse-parser
 * @description OpenAI-compatible SSE 流解析（A9-04；A9-21 M2 输出上限）
 *
 * 合同：处理跨 chunk 拆分的行；处理末尾无换行的残余 buffer；正确识别
 * [DONE]；畸形完整事件返回结构化错误而不是静默忽略。
 *
 * A9-21 M2：
 * - G-5 待处理行缓冲超过 2 MiB 时结构化失败；换行查找只扫描新数据。
 * - G-6 畸形事件样本最多 20 条，另计总数。
 * - G-4 工具调用参数/函数名/槽位上限，超限标记 truncated 或整体溢出。
 *
 * ADR-0418（方向 A PR 2）：
 * - HTTP 200 帧中的顶层 `error`（或 `object: "error"`）先于 `choices` 识别为结构化错误，
 *   消息为固定文本，不回显服务端错误正文或任何 type/code 字段值。
 * - `delta.reasoning` / `delta.reasoning_content` 只记 UTF-8 字节数，正文不进入事件。
 * - `tool_calls` 非数组、项非对象、字段显式为 null 或类型错误、`type` 非 function、
 *   多项缺 `index` 时显式失败，不过滤成可执行子集。
 * - 同槽首个真实 `id` 固定，后续不同 `id`、跨槽复用或无歧义前提外的缺 `index` 显式失败。
 * - 显式启用时才剥离正文开头的字面 `<think>…</think>`（LeadingThinkBlockFilter）。
 */

import { StringDecoder } from 'string_decoder';
import { ErrorCode, GatewayError } from '../types';

/**
 * ADR-0418：Gateway 流式协议失败的稳定标识。只出现在 GatewayError.message 的方括号标记
 * 与 `streamErrorId` 属性中，界面层据此给出中文指引；消息不含推理正文、原始帧或参数。
 */
export const GatewayStreamErrorId = {
  PROVIDER_ERROR_FRAME: 'A9_GW_PROVIDER_ERROR_FRAME',
  EMPTY_COMPLETION: 'A9_GW_EMPTY_COMPLETION',
  REASONING_ONLY_COMPLETION: 'A9_GW_REASONING_ONLY_COMPLETION',
  TOOL_CALL_INVALID: 'A9_GW_TOOL_CALL_INVALID',
  TOOL_CALL_ID_CONFLICT: 'A9_GW_TOOL_CALL_ID_CONFLICT',
  THINK_PROTOCOL: 'A9_GW_THINK_PROTOCOL',
} as const;
export type GatewayStreamErrorId = typeof GatewayStreamErrorId[keyof typeof GatewayStreamErrorId];

/** 构造带稳定标识的流式协议错误；detail 必须是固定文本或已过滤的标记。 */
export function gatewayStreamError(id: GatewayStreamErrorId, detail: string): GatewayError {
  const error = new GatewayError(ErrorCode.STREAM_INTERRUPTED, `Gateway stream ${detail} [${id}]`);
  Object.defineProperty(error, 'streamErrorId', { value: id, enumerable: true });
  return error;
}

export interface SseToolCallDelta {
  index: number;
  /** 帧内该项缺 `index`：仅在整条流只有槽 0 时兼容（ADR-0418）。 */
  indexMissing?: true;
  id?: string;
  functionName?: string;
  argumentsDelta?: string;
}

export interface SseStreamEvent {
  content: string | null;
  toolCallDeltas?: SseToolCallDelta[];
  finishReason?: string;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  /** ADR-0418：本帧 reasoning / reasoning_content 的 UTF-8 字节数；正文从不进入事件。 */
  reasoningBytes?: number;
}

export type SseParseOutcome =
  | { kind: 'event'; event: SseStreamEvent }
  | { kind: 'error'; id: GatewayStreamErrorId; detail: string }
  | { kind: 'done' }
  | { kind: 'ignore' };

/** G-5：每行待解析数据的上限（UTF-8 字节）。 */
export const MAX_PENDING_LINE_BYTES = 2 * 1024 * 1024;
/** G-6：畸形事件样本保留上限；总数另计。 */
export const MAX_MALFORMED_SAMPLES = 20;
/** G-4：单次调用参数 / 函数名 / 槽位上限。 */
export const MAX_TOOL_CALL_ARG_BYTES = 512 * 1024;
export const MAX_TOOL_CALL_NAME_BYTES = 4 * 1024;
export const MAX_TOOL_CALL_SLOTS = 64;

export class SseParser {
  /**
   * 未完成行的分段（A9-21 M2 R-1）：只在新到达文本上 indexOf('\\n')，
   * 找到时才 join 分段成行；避免 buffer += 大串后反复下标扫描。
   * 行切分语义与基线 split(/\\r?\\n/) 一致：\\n 与 \\r\\n 结束一行，单独 \\r 留在行内。
   */
  private lineSegs: string[] = [];
  /** 当前未完成行的 UTF-8 字节累计（每段只计一次）。 */
  private pendingBytes = 0;
  private decoder = new StringDecoder('utf8');
  private decoderHasInput = false;
  private sawDone = false;
  /** G-6：样本（≤20）+ 总数。 */
  readonly malformedEvents: string[] = [];
  malformedEventCount = 0;
  /** drain 收集 pushText 期间产生的完整行（feed/finish 统一出口）。 */
  private pendingOutcomes: SseParseOutcome[] = [];

  /** 喂入一个网络 chunk；返回 0..n 个完整解析结果。 */
  feed(chunk: Buffer | string): SseParseOutcome[] {
    if (typeof chunk === 'string') {
      // String input is already decoded (primarily tests/adapters). Close any
      // preceding byte stream explicitly before switching representations.
      if (this.decoderHasInput) {
        this.pushText(this.decoder.end());
        this.decoder = new StringDecoder('utf8');
        this.decoderHasInput = false;
      }
      this.pushText(chunk);
    } else {
      this.decoderHasInput = true;
      this.pushText(this.decoder.write(chunk));
    }
    return this.drain(false);
  }

  /** 流结束时调用：处理末尾无换行的残余 buffer。 */
  finish(): SseParseOutcome[] {
    if (this.decoderHasInput) {
      this.pushText(this.decoder.end());
      this.decoder = new StringDecoder('utf8');
      this.decoderHasInput = false;
    }
    return this.drain(true);
  }

  get sawDoneMarker(): boolean {
    return this.sawDone;
  }

  private recordMalformed(jsonText: string): void {
    this.malformedEventCount += 1;
    if (this.malformedEvents.length < MAX_MALFORMED_SAMPLES) {
      this.malformedEvents.push(jsonText.slice(0, 200));
    }
  }

  /** 只扫描新到达的文本查找换行；无换行则把段挂到未完成行上。 */
  private pushText(text: string): void {
    if (!text) return;
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      const segment = nl < 0 ? text.slice(start) : text.slice(start, nl);
      this.pendingBytes += Buffer.byteLength(segment, 'utf8');
      const firstUnit = segment.charCodeAt(0);
      if (firstUnit >= 0xdc00 && firstUnit <= 0xdfff) {
        const previous = this.lineSegs[this.lineSegs.length - 1];
        const lastUnit = previous?.charCodeAt(previous.length - 1);
        // String inputs may split a surrogate pair. The joined code point uses four bytes instead of six.
        if (lastUnit !== undefined && lastUnit >= 0xd800 && lastUnit <= 0xdbff) this.pendingBytes -= 2;
      }
      if (this.pendingBytes > MAX_PENDING_LINE_BYTES) {
        throw new GatewayError(
          ErrorCode.INVALID_FRAME,
          `SSE pending line exceeds ${MAX_PENDING_LINE_BYTES} bytes; stream rejected`,
        );
      }
      if (segment) this.lineSegs.push(segment);
      if (nl < 0) break;
      let line = this.lineSegs.join('');
      this.lineSegs = [];
      this.pendingBytes = 0;
      // \r\n 行结束时去掉紧邻的 \r；单独的 \r 保留在行内（与 split(/\r?\n/) 一致）。
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const outcome = this.parseLine(line);
      if (outcome) this.pendingOutcomes.push(outcome);
      start = nl + 1;
    }
  }

  private drain(final: boolean): SseParseOutcome[] {
    const outcomes = this.pendingOutcomes;
    this.pendingOutcomes = [];
    if (final) {
      // 最后一段可能是不完整行；只有 final 时才把它当作完整行处理。
      if (this.lineSegs.length > 0) {
        const line = this.lineSegs.join('');
        this.lineSegs = [];
        this.pendingBytes = 0;
        const outcome = this.parseLine(line);
        if (outcome) outcomes.push(outcome);
      }
    }
    return outcomes;
  }

  private parseLine(rawLine: string): SseParseOutcome | undefined {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return { kind: 'ignore' };
    if (line === 'data: [DONE]' || line === 'data:[DONE]') {
      this.sawDone = true;
      return { kind: 'done' };
    }
    if (!line.startsWith('data:')) {
      // SSE 规范外的字段（event:/id:/retry:）不参与数据流。
      return { kind: 'ignore' };
    }
    const jsonText = line.startsWith('data: ') ? line.slice(6) : line.slice(5);
    if (jsonText.trim().length === 0) return { kind: 'ignore' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (_err) {
      this.recordMalformed(jsonText);
      return { kind: 'ignore' };
    }
    if (parsed === null || typeof parsed !== 'object') {
      this.recordMalformed(jsonText);
      return { kind: 'ignore' };
    }
    // ADR-0418：HTTP 200 内的错误帧先于 choices 判定，不论是否同时带 choices。
    const providerError = describeProviderErrorFrame(parsed as Record<string, unknown>);
    if (providerError !== undefined) {
      return { kind: 'error', id: GatewayStreamErrorId.PROVIDER_ERROR_FRAME, detail: providerError };
    }
    const choice = (parsed as any).choices?.[0];
    if (choice === null || choice === undefined) {
      // 无 choices 的合法事件（如仅 usage）也允许。
      const usage = (parsed as any).usage;
      if (usage) {
        return {
          kind: 'event',
          event: { content: null, usage: mapUsage(usage) },
        };
      }
      return { kind: 'ignore' };
    }
    const delta = choice.delta !== null && typeof choice.delta === 'object' ? choice.delta : {};
    const tools = parseToolCallDeltas(delta.tool_calls);
    if (typeof tools === 'string') {
      return { kind: 'error', id: GatewayStreamErrorId.TOOL_CALL_INVALID, detail: tools };
    }
    let reasoningBytes = 0;
    for (const field of ['reasoning', 'reasoning_content']) {
      // 只计字节；推理正文不进入事件、历史、诊断或统计文本。
      if (typeof delta[field] === 'string') reasoningBytes += Buffer.byteLength(delta[field], 'utf8');
    }
    return {
      kind: 'event',
      event: {
        content: typeof delta.content === 'string' ? delta.content : null,
        ...(tools.length > 0 ? { toolCallDeltas: tools } : {}),
        ...(choice.finish_reason ? { finishReason: String(choice.finish_reason) } : {}),
        ...((parsed as any).usage ? { usage: mapUsage((parsed as any).usage) } : {}),
        ...(reasoningBytes > 0 ? { reasoningBytes } : {}),
      },
    };
  }
}

/**
 * 顶层 `error` 为对象或非空字符串，或 `object === "error"` 时判为错误帧。
 * 返回固定文本：上游 `message`、`type`、`code` 等任何字段值都不进入异常消息，
 * 以免回显凭据或提示词，也避免 `status:413`、`context_length_exceeded` 之类标记被
 * 下游当作输入溢出而折半重发（ADR-0418 复审）。
 */
function describeProviderErrorFrame(frame: Record<string, unknown>): string | undefined {
  const nested = frame.error;
  const isErrorFrame = (nested !== null && typeof nested === 'object' && !Array.isArray(nested))
    || (typeof nested === 'string' && nested.length > 0)
    || frame.object === 'error';
  return isErrorFrame ? 'returned an in-band provider error frame' : undefined;
}

/**
 * 读取可选字段：缺失与显式 `null` 同义，均返回 `undefined`（ADR-0419）。
 * 未开 `exclude_none` 的服务端（如 SGLang v0.4.6、LMDeploy v0.7.3）在每个增量里都写出
 * `null` 占位，`null` 不向槽位追加任何内容。只读自有属性，不读原型链。
 */
function optionalField(record: Record<string, unknown>, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  const value = record[key];
  return value === null ? undefined : value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 严格解析 delta.tool_calls：返回增量列表，或返回固定的失败说明（ADR-0418、ADR-0419）。
 * - `delta.tool_calls` 缺失或为 `null` 表示本帧无工具增量；其他非数组值整帧失败；
 * - 不静默丢弃 `null` 或非对象项，不把非字符串参数强转为字符串；
 * - `index`、`id`、`type`、`function`、`name`、`arguments` 缺失或为 `null` 时按缺失处理；
 *   给出非 `null` 值时必须类型合法，否则整帧失败；
 * - `type` 只接受 `"function"`；缺 `index`（含 `null`）只在整条流仅有槽 0 时兼容。
 */
function parseToolCallDeltas(raw: unknown): SseToolCallDelta[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return 'returned tool_calls that is not an array';
  const items: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (!isPlainObject(item)) return 'returned a tool_calls item that is not an object';
    items.push(item);
  }
  const missingIndex = items.some((item) => optionalField(item, 'index') === undefined);
  if (missingIndex && items.length > 1) return 'returned several tool_calls items without index';
  const deltas: SseToolCallDelta[] = [];
  for (let arrayIndex = 0; arrayIndex < items.length; arrayIndex += 1) {
    const item = items[arrayIndex];
    const index = optionalField(item, 'index');
    if (index !== undefined && typeof index !== 'number') return 'returned an invalid tool_calls index';
    const id = optionalField(item, 'id');
    if (id !== undefined && typeof id !== 'string') return 'returned an invalid tool call id';
    const type = optionalField(item, 'type');
    if (type !== undefined && type !== 'function') return 'returned a tool call type other than function';
    const fnValue = optionalField(item, 'function');
    if (fnValue !== undefined && !isPlainObject(fnValue)) return 'returned an invalid tool_calls function';
    const fn = fnValue === undefined ? {} : fnValue;
    const name = optionalField(fn, 'name');
    if (name !== undefined && typeof name !== 'string') return 'returned an invalid tool call name';
    const args = optionalField(fn, 'arguments');
    if (args !== undefined && typeof args !== 'string') return 'returned invalid tool call arguments';
    // 以上校验已保证各字段为 undefined 或合法类型。
    const slot = index as number | undefined;
    const callId = id as string | undefined;
    const functionName = name as string | undefined;
    const argumentsDelta = args as string | undefined;
    deltas.push({
      index: slot ?? arrayIndex,
      ...(slot === undefined ? { indexMissing: true as const } : {}),
      ...(callId ? { id: callId } : {}),
      ...(functionName ? { functionName } : {}),
      ...(argumentsDelta !== undefined ? { argumentsDelta } : {}),
    });
  }
  return deltas;
}

function mapUsage(usage: any): NonNullable<SseStreamEvent['usage']> {
  return {
    ...(typeof usage.prompt_tokens === 'number' ? { promptTokens: usage.prompt_tokens } : {}),
    ...(typeof usage.completion_tokens === 'number' ? { completionTokens: usage.completion_tokens } : {}),
    ...(typeof usage.total_tokens === 'number' ? { totalTokens: usage.total_tokens } : {}),
  };
}

/**
 * 把多事件 tool_calls 增量聚合为完整调用列表（保持协议关联：id/name/args
 * 按 index 累积，顺序执行也不丢失与 assistant 消息的对应）。
 * A9-21 M2 G-4：参数/函数名/槽位均有上限。
 * ADR-0418：每槽固定首个真实 id；同槽换 id、id 跨槽改绑、缺 index 落在多槽流中均抛出
 * 带稳定标识的 GatewayError，且抛出前不修改任何状态。
 */
export class ToolCallAccumulator {
  private readonly slots = new Map<
    number,
    { id: string; realId?: string; name: string; arguments: string; nameBytes: number; argsBytes: number; truncated?: boolean }
  >();
  /** 真实 id → 槽位；用于拒绝跨槽改绑。 */
  private readonly slotById = new Map<string, number>();
  /** 是否接受过缺 index 的增量；之后只允许槽 0。 */
  private sawMissingIndex = false;
  private readonly maxArgsBytes: number;
  private readonly maxNameBytes: number;
  private readonly maxSlots: number;
  /** 槽位溢出后丢弃的调用字节下界。 */
  overflowDroppedBytes = 0;
  /** 是否发生过槽位溢出（整个响应按 tool_call_limit 截断）。 */
  slotsOverflowed = false;

  constructor(
    maxArgsBytes: number = MAX_TOOL_CALL_ARG_BYTES,
    maxNameBytes: number = MAX_TOOL_CALL_NAME_BYTES,
    maxSlots: number = MAX_TOOL_CALL_SLOTS,
  ) {
    this.maxArgsBytes = maxArgsBytes;
    this.maxNameBytes = maxNameBytes;
    this.maxSlots = maxSlots;
  }

  apply(delta: NonNullable<SseStreamEvent['toolCallDeltas']>[number]): void {
    // G-4 槽位：index 非整数或超出 [0, maxSlots) 时计入溢出，不新开槽。
    if (!Number.isInteger(delta.index) || delta.index < 0 || delta.index >= this.maxSlots) {
      this.slotsOverflowed = true;
      this.overflowDroppedBytes += Buffer.byteLength(delta.functionName || '', 'utf8')
        + Buffer.byteLength(delta.argumentsDelta || '', 'utf8')
        + Buffer.byteLength(delta.id || '', 'utf8');
      return;
    }

    const slotIndex = delta.index === 0 ? 0 : delta.index;
    if (delta.indexMissing || this.sawMissingIndex) {
      // 缺 index 的兼容只在整条流仅有槽 0 时成立；否则无法确定增量属于哪个调用。
      const otherSlot = Array.from(this.slots.keys()).some((key) => key !== 0);
      if (slotIndex !== 0 || otherSlot) {
        throw gatewayStreamError(GatewayStreamErrorId.TOOL_CALL_INVALID,
          'returned tool_calls deltas without index that cannot be attributed to a single call');
      }
    }
    const existing = this.slots.get(slotIndex) ?? {
      id: `call_${slotIndex}`,
      name: '',
      arguments: '',
      nameBytes: 0,
      argsBytes: 0,
    };

    if (delta.id) {
      if (existing.realId !== undefined && existing.realId !== delta.id) {
        throw gatewayStreamError(GatewayStreamErrorId.TOOL_CALL_ID_CONFLICT,
          'changed the id of an existing tool call slot');
      }
      const boundSlot = this.slotById.get(delta.id);
      if (boundSlot !== undefined && boundSlot !== slotIndex) {
        throw gatewayStreamError(GatewayStreamErrorId.TOOL_CALL_ID_CONFLICT,
          'reused one tool call id for several slots');
      }
      existing.realId = delta.id;
      existing.id = delta.id;
      this.slotById.set(delta.id, slotIndex);
    }
    if (delta.indexMissing) this.sawMissingIndex = true;

    if (delta.functionName) {
      const incoming = Buffer.byteLength(delta.functionName, 'utf8');
      if (existing.truncated || existing.nameBytes + incoming > this.maxNameBytes) {
        existing.truncated = true;
      } else {
        existing.name += delta.functionName;
        existing.nameBytes += incoming;
      }
    }

    if (delta.argumentsDelta) {
      const incoming = Buffer.byteLength(delta.argumentsDelta, 'utf8');
      if (existing.truncated) {
        // 已截断：不再保留，只视为丢弃。
      } else if (existing.argsBytes + incoming > this.maxArgsBytes) {
        existing.truncated = true;
      } else {
        existing.arguments += delta.argumentsDelta;
        existing.argsBytes += incoming;
      }
    }

    this.slots.set(slotIndex, existing);
  }

  toArray(): Array<{ id: string; name: string; arguments: string; truncated?: boolean }> {
    return Array.from(this.slots.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, value]) => ({
        id: value.id,
        name: value.name,
        arguments: value.arguments,
        ...(value.truncated ? { truncated: true as const } : {}),
      }));
  }

  /** 最终调用列表；含补位 `call_N` 在内的 id 跨槽重复时抛出，绝不返回可执行子集。 */
  toFinalArray(): Array<{ id: string; name: string; arguments: string; truncated?: boolean }> {
    const calls = this.toArray();
    if (new Set(calls.map((call) => call.id)).size !== calls.length) {
      throw gatewayStreamError(GatewayStreamErrorId.TOOL_CALL_ID_CONFLICT,
        'returned duplicate tool call ids across slots');
    }
    return calls;
  }
}

/** `<think>` 前缀协议的标签与前导空白探测上限（ADR-0418）。 */
export const THINK_OPEN_TAG = '<think>';
export const THINK_CLOSE_TAG = '</think>';
export const MAX_THINK_PREFIX_WHITESPACE = 64;

/**
 * 与完成判据（`/\S/`、`String.prototype.trim`）一致的空白集合：含全角空格 U+3000、
 * BOM U+FEFF、NBSP U+00A0 等 Unicode 空白，避免这些字符把 `<think>` 推成可见正文。
 */
const THINK_WHITESPACE = /^\s$/;

function isThinkWhitespace(char: string): boolean {
  return THINK_WHITESPACE.test(char);
}

/** text 结尾处可能成为 tag 开头的最长真前缀长度（不含完整 tag）。 */
function partialTagSuffix(text: string, tag: string): number {
  for (let length = Math.min(tag.length - 1, text.length); length > 0; length -= 1) {
    if (text.endsWith(tag.slice(0, length))) return length;
  }
  return 0;
}

/**
 * 显式启用时剥离正文开头的字面 `<think>…</think>`（ADR-0418）。
 *
 * - 只识别前导空白（≤ 64 个 Unicode 空白字符，与完成判据同一集合）之后的精确 `<think>`；
 *   跨帧只保留可能构成标签的前缀尾巴。
 * - 隐藏区流式丢弃，只保留至多 7 个字符的尾巴用于跨帧识别 `</think>`，不累积正文。
 * - 隐藏区内嵌套 `<think>`、闭合后紧接重复 `<think>`、流结束仍未闭合时抛出 THINK_PROTOCOL 错误。
 * - 进入正文后原样保留代码与说明中的同名标签；不从正文提取任何工具调用。
 */
export class LeadingThinkBlockFilter {
  private state: 'probe' | 'hidden' | 'after' | 'visible' = 'probe';
  private probe = '';
  private hiddenTail = '';
  /** 是否识别并丢弃过一个隐藏区。 */
  sawHiddenBlock = false;
  /** 最近一次 push 是否进入、经过或闭合了隐藏区；同帧工具调用据此判为夹带。 */
  lastPushTouchedHidden = false;

  /** 隐藏区已开启但尚未闭合。 */
  get unclosedHiddenBlock(): boolean {
    return this.state === 'hidden';
  }

  /** 隐藏区内（或正文开头已缓存 `<think>` 的部分前缀）时为 true；此时不得出现工具调用。 */
  get withinHiddenBlock(): boolean {
    return this.state === 'hidden' || ((this.state === 'probe' || this.state === 'after') && this.probe.trim().length > 0);
  }

  /** 输入一段原始正文，返回可见增量。 */
  push(text: string): string {
    let input = text;
    let visible = '';
    this.lastPushTouchedHidden = this.state === 'hidden';
    while (input.length > 0) {
      if (this.state === 'visible') {
        visible += input;
        break;
      }
      if (this.state === 'after') {
        // 隐藏区后的空白丢弃；紧接着再出现 `<think>` 视为重复隐藏区。
        const combined = this.probe + input;
        input = '';
        let start = 0;
        while (start < combined.length && isThinkWhitespace(combined[start])) start += 1;
        const rest = combined.slice(start);
        if (rest.startsWith(THINK_OPEN_TAG)) {
          throw gatewayStreamError(GatewayStreamErrorId.THINK_PROTOCOL, 'returned a repeated <think> block');
        }
        if (THINK_OPEN_TAG.startsWith(rest)) {
          this.probe = rest;
        } else {
          this.probe = '';
          this.state = 'visible';
          visible += rest;
        }
        continue;
      }
      if (this.state === 'probe') {
        const combined = this.probe + input;
        input = '';
        let start = 0;
        while (start < combined.length && start <= MAX_THINK_PREFIX_WHITESPACE && isThinkWhitespace(combined[start])) {
          start += 1;
        }
        const rest = combined.slice(start);
        if (start > MAX_THINK_PREFIX_WHITESPACE) {
          this.probe = '';
          this.state = 'visible';
          visible += combined;
        } else if (rest.startsWith(THINK_OPEN_TAG)) {
          this.probe = '';
          this.state = 'hidden';
          this.sawHiddenBlock = true;
          this.lastPushTouchedHidden = true;
          input = rest.slice(THINK_OPEN_TAG.length);
        } else if (THINK_OPEN_TAG.startsWith(rest)) {
          // 仍只有空白或 `<think>` 的部分前缀：继续有界缓存。
          this.probe = combined;
        } else {
          this.probe = '';
          this.state = 'visible';
          visible += combined;
        }
        continue;
      }
      // hidden
      const combined = this.hiddenTail + input;
      input = '';
      const close = combined.indexOf(THINK_CLOSE_TAG);
      const nested = combined.indexOf(THINK_OPEN_TAG);
      if (nested >= 0 && (close < 0 || nested < close)) {
        throw gatewayStreamError(GatewayStreamErrorId.THINK_PROTOCOL, 'returned a nested <think> block');
      }
      if (close >= 0) {
        this.hiddenTail = '';
        this.state = 'after';
        input = combined.slice(close + THINK_CLOSE_TAG.length);
        continue;
      }
      const keep = Math.max(partialTagSuffix(combined, THINK_CLOSE_TAG), partialTagSuffix(combined, THINK_OPEN_TAG));
      this.hiddenTail = combined.slice(combined.length - keep);
    }
    return visible;
  }

  /** 流结束：释放仍在探测的文本；隐藏区未闭合时抛出。 */
  finish(): string {
    if (this.state === 'hidden') {
      throw gatewayStreamError(GatewayStreamErrorId.THINK_PROTOCOL, 'ended inside an unclosed <think> block');
    }
    const pending = this.probe;
    this.probe = '';
    this.state = 'visible';
    return pending;
  }
}
