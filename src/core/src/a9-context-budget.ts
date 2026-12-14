import { HistoryRound, historyRounds, paired, providerMessage } from './a9-history';
import type { A9LoopMessage } from './a9-agent-loop';
import { estimateConservativeTokens } from './token-estimator';

export interface ContextBudgetStats {
  budgetChars: number;
  estimatedChars: number;
  /** Token 预算（模型上下文窗口 × 可用比例，已扣除工具定义）；未启用 Token 预算时为 undefined。 */
  budgetTokens?: number;
  /** 本次请求消息的保守 Token 估算（不含工具定义）。 */
  estimatedTokens?: number;
  /** 工具定义（schema）的保守 Token 估算，已从 Token 预算中预留。 */
  toolSchemaTokens?: number;
  includedRounds: number;
  omittedRounds: number;
  elidedToolResults: number;
}

/** 单条消息在 Provider 协议里的固定结构开销（role、分隔符、tool_call 外壳）的保守估算。 */
const MESSAGE_OVERHEAD_TOKENS = 4;
const TOOL_CALL_OVERHEAD_TOKENS = 8;

const estimateMessage = (message: A9LoopMessage): number => message.content.length
  + (message.toolCalls || []).reduce((sum, call) => sum + call.arguments.length, 0);

/** 消息的保守 Token 估算：内容 + tool call 名称与参数 + 固定结构开销。 */
export function estimateMessageTokens(message: A9LoopMessage): number {
  let tokens = MESSAGE_OVERHEAD_TOKENS + estimateConservativeTokens(message.content);
  for (const call of message.toolCalls || []) {
    tokens += TOOL_CALL_OVERHEAD_TOKENS + estimateConservativeTokens(call.name || '')
      + estimateConservativeTokens(call.arguments);
  }
  return tokens;
}

/** 工具定义随每次请求发送给模型，必须计入 Token 预算。 */
export function estimateToolSchemaTokens(tools: ReadonlyArray<unknown>): number {
  return tools.length === 0 ? 0 : estimateConservativeTokens(JSON.stringify(tools));
}

// Match the OpenAI-compatible wire format without changing the model port's
// shorthand schemas. The Shell loopback test compares against the HTTP body.
function wireParameters(parameters: Record<string, unknown>): Record<string, unknown> {
  if (parameters.type !== undefined) return parameters;
  const { properties } = parameters;
  const schema = { ...parameters, type: 'object' };
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return schema;
  return { ...schema, properties: Object.fromEntries(Object.entries(properties).map(([name, property]) => {
    if (!property || typeof property !== 'object' || Array.isArray(property) || property.type !== 'string[]') {
      return [name, property];
    }
    const { maxLength, items: _items, ...rest } = property;
    return [name, { ...rest, type: 'array', items: { type: 'string', ...(maxLength !== undefined ? { maxLength } : {}) } }];
  })) };
}

export function estimateOpenAIToolSchemaTokens(tools: ReadonlyArray<{
  name: string; description: string; parameters: Record<string, unknown>;
}>): number {
  return estimateToolSchemaTokens(tools.map(({ name, description, parameters }) => ({
    type: 'function', function: { name, description, parameters: wireParameters(parameters) },
  })));
}

interface HistoryLimits {
  chars: number;
  tokens?: number;
  restoredChars?: number;
  redactText?: (value: string) => string;
}

function measure(messages: A9LoopMessage[]) {
  let chars = 0, tokens = 0;
  for (const message of messages) {
    chars += estimateMessage(message);
    tokens += estimateMessageTokens(message);
  }
  return { chars, tokens };
}

// Within a single JSON message ASCII rounds up once. Keep quarters until the
// final comparison, including commas, decimal indices and the shared header.
function quarters(text: string): number {
  const ascii = text.replace(/[^\x00-\x7f]/g, '').length;
  return 4 * estimateConservativeTokens(text) - (4 - ascii % 4) % 4;
}

function quote(text: string): string {
  return JSON.stringify(text).replace(/[<>&\[\]\u007f-\u009f\u2028\u2029]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

const header = (n: number) => '[历史接续：' + n + '轮未完整。轮序/起点/用户原话，后者优先，授权看本轮]\n';

interface Row {
  round: HistoryRound;
  start: number;
  atoms: string[];
  chars: number;
  units: number;
}

/** One plan for live requests, restored facts and the snapshot estimate. */
export function planHistory(rounds: HistoryRound[], limits: HistoryLimits) {
  const tokenLimit = limits.tokens ?? Infinity;
  const restoredLimit = limits.restoredChars ?? 32_000;
  const total = rounds[rounds.length - 1]?.ordinal ?? 0;
  let chars = 0, tokens = 0, restored = 0;
  let wholeStart = rounds.length;
  const rows: Row[] = []; // newest first
  let rowChars = 0, rowUnits = 0, restoredRows = 0;
  const range = (round: HistoryRound, start: number) => ({
    turnId: round.turnId, ordinal: round.ordinal, start, end: round.applied.length,
  });
  function finish() {
    const whole = rounds.slice(wholeStart);
    const omittedRounds = total - whole.length;
    const messages: A9LoopMessage[] = [];
    const sourceRanges = [];
    if (rows.length) {
      const lines = rows.reverse().map(({ round, start, atoms }) => {
        sourceRanges.push(range(round, start));
        return '[' + round.ordinal + ',' + start + ',' + atoms.reverse().join(',') + ']';
      });
      messages.push({ role: 'assistant', content: header(omittedRounds) + '[' + lines.join(',') + ']' });
    }
    for (const round of whole) {
      sourceRanges.push(range(round, 0));
      for (const message of round.whole!) messages.push(providerMessage(message));
    }
    const costs = measure(messages);
    return { messages, sourceRanges, includedRounds: whole.length, omittedRounds, costs };
  }

  // A gap marks the oldest usable row, never a license to jump across it.
  let lower = rounds.length;
  while (lower > 0) {
    const r = rounds[--lower];
    // An unanswered turn excludes itself as well as everything before it.
    if (!r.answer?.trim()) { lower++; break; }
    if (r.gapBefore || (lower && rounds[lower - 1].ordinal !== r.ordinal - 1)) break;
  }
  function representable(text: string) {
    return Boolean(text.trim()) && !text.includes('***redacted***')
      && (!limits.redactText || limits.redactText(text) === text);
  }
  function eligible(r: HistoryRound) {
    return r.whole?.length && paired(r.whole) && representable(r.request) && r.applied.every(representable);
  }
  for (let i = rounds.length - 1; i >= lower; i--) {
    const r = rounds[i];
    if (!eligible(r)) break;
    const cost = measure(r.whole!);
    chars += cost.chars;
    tokens += cost.tokens;
    if (r.restored) restored += cost.chars;
    if (chars > limits.chars || tokens > tokenLimit || restored > restoredLimit) break;
    wholeStart = i;
  }
  if (wholeStart === lower) return finish();

  wholeStart = rounds.length;
  chars = tokens = restored = 0;
  function fits(count: number) {
    if (!rowChars) return chars <= limits.chars && tokens <= tokenLimit && restored <= restoredLimit;
    const label = header(total - count);
    // Each row includes one comma. Replace the last comma with two brackets.
    const shared = label.length + 1;
    return chars + rowChars + shared <= limits.chars
      && tokens + MESSAGE_OVERHEAD_TOKENS + Math.ceil((rowUnits + quarters(label) + 1) / 4) <= tokenLimit
      && restored + (restoredRows ? restoredRows + shared : 0) <= restoredLimit;
  }

  // Atoms are indivisible. Only the oldest selected row may start inside
  // steering. No answer length or similarity score participates in this pass.
  suffix: for (let i = rounds.length - 1; i >= lower; i--) {
    const round = rounds[i];
    const row: Row = { round, start: 0, atoms: [], chars: 0, units: 0 };
    rows.push(row);
    for (let start = round.applied.length; start >= 0; start--) {
      const text = start ? round.applied[start - 1] : round.request;
      if (text.length > limits.chars || !representable(text)) {
        if (!row.atoms.length) rows.pop();
        break suffix;
      }
      const atom = quote(text);
      const extra = row.atoms.length ? 1 + String(start).length - String(row.start).length
        : String(round.ordinal).length + String(start).length + 5;
      const dc = atom.length + extra, du = quarters(atom) + extra;
      rowChars += dc;
      rowUnits += du;
      if (round.restored) restoredRows += dc;
      if (!fits(0)) {
        rowChars -= dc;
        rowUnits -= du;
        if (round.restored) restoredRows -= dc;
        if (!row.atoms.length) rows.pop();
        break suffix;
      }
      row.chars += dc;
      row.units += du;
      row.atoms.push(atom);
      row.start = start;
    }
  }

  // Replace a consecutive tail only. The set of cited user atoms is fixed.
  let upgraded = 0;
  for (const row of rows) {
    const r = row.round;
    if (row.start || !eligible(r)) break;
    const cost = measure(r.whole!);
    chars += cost.chars;
    tokens += cost.tokens;
    rowChars -= row.chars;
    rowUnits -= row.units;
    if (r.restored) {
      restored += cost.chars;
      restoredRows -= row.chars;
    }
    if (!fits(upgraded + 1)) break;
    upgraded++;
    wholeStart--;
  }
  rows.splice(0, upgraded);
  return finish();
}

function groupRounds(messages: A9LoopMessage[]): A9LoopMessage[][] {
  const rounds: A9LoopMessage[][] = [];
  for (const message of messages) {
    if ((message.role === 'user' && !message.continuesTurn) || rounds.length === 0) rounds.push([message]);
    else rounds[rounds.length - 1].push(message);
  }
  return rounds;
}

export function assembleWithinBudget(
  messages: A9LoopMessage[],
  options: {
    budgetChars: number;
    fixedPrefixCount: number;
    foldedFacts?: WeakMap<A9LoopMessage, string>;
    /** 消息可用的 Token 预算；缺省时只按字符预算裁剪（兼容旧调用）。 */
    budgetTokens?: number;
    /** 随请求发送、但不属于 messages 的工具定义 Token 数，从 budgetTokens 中预留。 */
    toolSchemaTokens?: number;
    mergeSystemPrefixForBudget?: boolean;
    redactText?: (text: string) => string;
  },
): { messages: A9LoopMessage[]; stats: ContextBudgetStats; budgetExceeded: boolean } {
  const tokenBudgetEnabled = options.budgetTokens !== undefined;
  const toolSchemaTokens = tokenBudgetEnabled ? Math.max(0, options.toolSchemaTokens ?? 0) : 0;
  const messageTokenBudget = tokenBudgetEnabled ? options.budgetTokens! - toolSchemaTokens : Infinity;

  const prefix = messages.slice(0, options.fixedPrefixCount);
  const rounds = groupRounds(messages.slice(options.fixedPrefixCount));
  const current = rounds.pop() || [];
  const merged = prefix.map(m => m.content).filter(Boolean).join('\n\n');
  const projected: A9LoopMessage[] = options.mergeSystemPrefixForBudget
    ? merged ? [{ role: 'system', content: merged }] : [] : prefix;
  let { chars: estimatedChars, tokens: estimatedTokens } = measure([...projected, ...current]);
  const overBudget = () => estimatedChars > options.budgetChars || estimatedTokens > messageTokenBudget;
  let lastTool = current.length - 1;
  while (lastTool >= 0 && current[lastTool].role !== 'tool') lastTool--;
  const elided = new Set<number>();
  for (const minimal of [false, true]) {
    for (let i = 0; i < lastTool && overBudget(); i++) {
      const original = current[i];
      if (original.role !== 'tool') continue;
      const content = minimal ? '...' : options.foldedFacts?.get(original);
      if (!content) continue;
      const replacement = { ...original, content };
      const dc = original.content.length - replacement.content.length;
      const dt = estimateMessageTokens(original) - estimateMessageTokens(replacement);
      if (dc < 0 || dt < 0 || !((dc && estimatedChars > options.budgetChars) || (dt && estimatedTokens > messageTokenBudget))) continue;
      current[i] = replacement;
      estimatedChars -= dc;
      estimatedTokens -= dt;
      elided.add(i);
    }
  }
  const elidedToolResults = elided.size;
  const plan = planHistory(historyRounds(rounds), {
    chars: options.budgetChars - estimatedChars, tokens: messageTokenBudget - estimatedTokens,
    redactText: options.redactText,
  });
  // Independently charge the actual final projection before dispatch.
  const final = measure([...projected, ...plan.messages, ...current]);
  estimatedChars = final.chars;
  estimatedTokens = final.tokens;
  return {
    messages: [...prefix.map(providerMessage), ...plan.messages, ...current.map(providerMessage)],
    budgetExceeded: overBudget(),
    stats: {
      budgetChars: options.budgetChars,
      estimatedChars,
      ...(tokenBudgetEnabled ? {
        budgetTokens: options.budgetTokens!, estimatedTokens, toolSchemaTokens,
      } : {}),
      includedRounds: plan.includedRounds + (current.length ? 1 : 0),
      omittedRounds: plan.omittedRounds,
      elidedToolResults,
    },
  };
}

// ---------------------------------------------------------------------------
// 上下文溢出识别
// ---------------------------------------------------------------------------

/**
 * 各厂商“上下文/输入过长”常见表述。只在 HTTP 400/422 等通用请求错误上与状态码联合使用；
 * 413 本身即表示请求体过大，不依赖文本。
 *
 * 覆盖：OpenAI / Azure（context_length_exceeded、maximum context length）、DeepSeek（maximum context length
 * … you requested）、Qwen / DashScope（Range of input length should be、input length … exceeds）、
 * 智谱 GLM（Prompt exceeds max length，错误码 1261）、vLLM / 自托管（maximum model length、prompt tokens exceeded），
 * 以及这些服务在国内网关上的中文提示。
 */
const OVERFLOW_TEXT_PATTERNS: ReadonlyArray<RegExp> = [
  /context[_ -]?length[_ -]?exceeded/i,
  /maximum context length/i,
  /maximum model length/i,
  /(?:exceeds?|exceeded|exceeding|over)\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+|max\s+)?(?:context|input)\s+(?:length|window|limit|size)/i,
  /(?:context|input|prompt)\s+(?:length|window|size)\s+(?:is\s+)?(?:too\s+(?:long|large)|exceeds?|exceeded|over)/i,
  /too many (?:input )?tokens/i,
  /prompt is too long/i,
  /input is too long/i,
  /prompt exceeds max(?:imum)? length/i,
  /prompt[_ ]tokens?\s+(?:limit\s+)?(?:exceeded|exceeds|over)/i,
  /(?:input|prompt|request)[\w ]{0,20}tokens?\s+(?:count\s+)?(?:exceeds?|exceeded|is greater than|over)/i,
  /range of input length should be/i,
  /reduce the length of the (?:messages|prompt|input)/i,
  /requested token count exceeds/i,
  /上下文.{0,8}(?:超出|超过|超限|过长|溢出|已满)/,
  /(?:超出|超过|超限).{0,8}上下文/,
  /(?:超出|超过|超限).{0,6}模型.{0,6}(?:最大|最长)?.{0,4}(?:长度|窗口|上限|限制)/,
  /(?:输入|提示词?|请求内容?|消息内容?|prompt)\s*(?:文本|字符|长度|token|令牌|内容)?\s*(?:过长|太长|超长|超出上下文|超过上下文|超出模型上限|超过模型上限)/i,
  /(?:输入|请求|prompt)?\s*(?:的\s*)?(?:token|令牌)\s*数?.{0,8}(?:超出|超过|超限|过多|上限)/i,
  /(?:超出|超过|超限).{0,8}(?:输入|请求|prompt)?\s*(?:的\s*)?(?:token|令牌)/i,
];

/** 明确排除输出 Token、参数范围、图片等与输入上下文超限无关的错误。 */
const EXCLUSION_PATTERNS = /\b(?:max_tokens|max_output_tokens|output_tokens?)\b|输出\s*(?:token|令牌)|(?:image|图片)/i;

function statusCodeOf(error: any): number | undefined {
  for (const candidate of [error?.statusCode, error?.status, error?.response?.status]) {
    if (Number.isInteger(candidate)) return candidate as number;
  }
  const match = /\bstatus(?:\s+code)?\s*[:=]?\s*(\d{3})\b/i.exec(String(error?.message || ''));
  return match ? Number(match[1]) : undefined;
}

/** Provider 返回“输入超过模型上下文上限”的可恢复错误；命中后进入折半预算重试链路。 */
export function isContextOverflowError(error: any): boolean {
  const status = statusCodeOf(error);
  const text = [error?.message, error?.code, error?.type, error?.error?.message, error?.error?.code]
    .filter((part) => typeof part === 'string').join(' ');
  if (typeof error?.code === 'string' && /^context_length_exceeded$/i.test(error.code)) return true;
  if (status === 413) return true;
  if (status === 400 || status === 422) {
    if (EXCLUSION_PATTERNS.test(text)) return false;
    return OVERFLOW_TEXT_PATTERNS.some((pattern) => pattern.test(text));
  }
  return false;
}
