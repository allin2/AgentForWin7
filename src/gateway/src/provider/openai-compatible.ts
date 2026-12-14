/**
 * @module openai-compatible
 * @description 供应商中立的 OpenAI-compatible Chat Completions Provider (PRD §7 A9-GW01 / ADR-0089)
 *
 * 协议合同（A9-04）：
 * - 多轮消息保存 assistant tool_calls / tool_call_id / 工具名，多个并行
 *   tool_calls 的协议关联不因顺序执行而丢失；
 * - SSE 解析处理跨 chunk 行、末尾无换行 buffer、[DONE]，畸形完整事件
 *   结构化上报；重试退避使用 RetryConfig；401/403/参数与工具格式错误不重试；
 * - totalTimeoutMs 与无数据超时真实生效，超时取消请求并解除监听；
 * - proxyConfig 真实生效（HTTP 绝对形式 / HTTPS CONNECT 隧道）；
 * - API Key 只进入 Authorization 头，不进入错误文本、日志或模型内容；
 * - A9-82 / ADR-0404：流式请求附带 stream_options.include_usage；服务端以
 *   400/422 点名拒绝该字段时去掉它重发一次（不计入重试），本实例此后不再发送。
 * - ADR-0418：`stop` 且无非空白可见正文、无工具调用时拒绝（不交给 Core 兜底成功）；
 *   HTTP 200 错误帧、工具槽 id 冲突与 `<think>` 协议违例显式失败；单次请求一旦交付
 *   可见正文或收到工具增量，失败后不再透明重试。
 */

import * as http from 'http';
import * as https from 'https';
import * as tls from 'tls';
import * as url from 'url';
import * as fs from 'fs';
import {
  ErrorCode,
  FinishReason,
  GatewayError,
  Message,
  ModelResponse,
  ToolCall,
} from '../types';
import {
  DEFAULT_RETRY_CONFIG,
  ProxyConfig,
  RetryConfig,
  calculateRetryDelay,
  buildProxyAuthHeader,
} from '../transport';
import {
  CredentialStore,
  InMemoryCredentialStore,
  TLSConfig,
} from '../security';
import {
  SseParser,
  ToolCallAccumulator,
  LeadingThinkBlockFilter,
  GatewayStreamErrorId,
  gatewayStreamError,
  MAX_TOOL_CALL_ARG_BYTES,
  MAX_TOOL_CALL_NAME_BYTES,
  MAX_TOOL_CALL_SLOTS,
} from './sse-parser';
import type { SseParseOutcome, SseStreamEvent } from './sse-parser';
import type { TruncationInfo } from '../types';
import { imageContent, ModelImageInput } from './image-input';
import { resolveProviderTlsConfig } from './network-policy';

/** A9-21 M2 G-1：单响应内容上限（UTF-8 字节）。 */
const MAX_RESPONSE_CONTENT_BYTES = 1024 * 1024;

/** HTTP >=400: retain at most a 64 KiB diagnostic prefix during receipt. */
const MAX_HTTP_ERROR_BODY_BYTES = 64 * 1024;

/**
 * 按 UTF-8 字符边界截断到不超过 limitBytes 的最长前缀。
 * 不切开多字节序列，不产生 U+FFFD。
 */
export function truncateUtf8ToByteLimit(text: string, limitBytes: number): { text: string; bytes: number } {
  if (limitBytes <= 0) return { text: '', bytes: 0 };
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limitBytes) return { text, bytes: buf.length };
  let end = limitBytes;
  while (end > 0) {
    const byte = buf[end];
    // UTF-8 连续字节为 0b10xxxxxx；落在字符中间则回退。
    if ((byte & 0xc0) !== 0x80) break;
    end -= 1;
  }
  return { text: buf.slice(0, end).toString('utf8'), bytes: end };
}

export interface OpenAICompatibleFunctionTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Provider 接受的消息形状：标准 Message 或 Agent Loop 传递的
 * {role, content, toolCallId, toolName, toolCalls} 形状（结构兼容）。
 */
export type ProviderMessageInput =
  | Message
  | {
      role: 'system' | 'user' | 'assistant' | 'tool';
      content: string;
      images?: ModelImageInput[];
      toolCallId?: string;
      toolName?: string;
      toolCalls?: ToolCall[];
    };

export interface OpenAIModelRequest {
  id: string;
  /** 缺省时使用 Provider 配置的模型。 */
  model?: string;
  messages: ProviderMessageInput[];
  tools?: OpenAICompatibleFunctionTool[];
  toolChoice?: 'auto' | 'none' | Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  stream?: boolean;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** 内部协议选项（ADR-0418）：覆盖端点配置的字面 `<think>` 前缀处理。 */
  literalThinkPrefix?: LiteralThinkPrefixMode;
}

/**
 * 字面 `<think>` 前缀协议（ADR-0418）。缺省不剥离；只有端点或请求显式声明 `strip` 时，
 * 才丢弃正文开头的 `<think>…</think>`。不按模型名或 thinkingEnabled 推断。
 */
export type LiteralThinkPrefixMode = 'strip';

export interface OpenAIProviderConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  /** 缺省合并 system 消息以兼容只允许一条开头 system 的模板。 */
  systemMessagePolicy?: 'merge-leading' | 'passthrough';
  tlsConfig?: TLSConfig;
  allowInsecureTLS?: boolean;
  retryConfig?: RetryConfig;
  proxyConfig?: ProxyConfig;
  credentialStore?: CredentialStore;
  /** 连接/首字节超时。 */
  timeoutMs?: number;
  /** 整个请求（含所有重试累计不重置的单次上限）的硬截止。 */
  totalTimeoutMs?: number;
  /** 无数据超时：持续收不到 SSE 字节即取消请求。 */
  noDataTimeoutMs?: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** 内部协议选项（ADR-0418）：端点以正文开头的字面 `<think>` 块输出推理时设为 `strip`。 */
  literalThinkPrefix?: LiteralThinkPrefixMode;
}

export interface OpenAIRequestOptions {
  signal?: AbortSignal;
}

export interface OpenAIStreamChunk {
  content: string;
  index: number;
}

export interface ProviderCapabilityProbeResult {
  ok: boolean;
  hasToolCalling: boolean;
  hasStreaming: boolean;
  latencyMs: number;
  model: string;
  notes?: string;
  error?: string;
}

export const DEFAULT_TOTAL_TIMEOUT_MS = 300_000;
export const DEFAULT_NO_DATA_TIMEOUT_MS = 120_000;
/**
 * 用户可在 Provider 设置中调整总超时与空闲（无数据）超时的合理范围：
 * 下限避免把正常首包等待误判为失败，上限避免请求永久悬挂。
 * 范围只约束“用户配置入口”；构造 OpenAICompatibleProvider 时的显式毫秒值（测试、探测）不受限。
 */
export const PROVIDER_TIMEOUT_MIN_MS = 60_000;
export const PROVIDER_TIMEOUT_MAX_MS = 1_800_000;

/** 用户配置的 Provider 超时（毫秒）是否落在 60s～1800s 范围内的整数。 */
export function isValidProviderTimeoutMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
    && value >= PROVIDER_TIMEOUT_MIN_MS && value <= PROVIDER_TIMEOUT_MAX_MS;
}

/**
 * OpenAI-compatible function parameters must be an object JSON Schema. Core's
 * ToolInputSchema historically models only the object body (properties,
 * required, additionalProperties), so normalize that internal shorthand at
 * the Provider wire boundary, including string[] and its per-item maxLength.
 * Explicit vendor schemas keep their declared type and nested schema unchanged.
 */
function normalizeFunctionParameters(parameters: Record<string, unknown>): Record<string, unknown> {
  if (parameters.type !== undefined) return { ...parameters };
  const properties = parameters.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    return { ...parameters, type: 'object' };
  }
  return {
    ...parameters,
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).map(([name, property]) => {
      if (!property || typeof property !== 'object' || Array.isArray(property)) return [name, property];
      const input = property as Record<string, unknown>;
      if (input.type !== 'string[]') return [name, property];
      // ToolInputProperty.maxLength constrains every option, not the array itself.
      const { maxLength, items: _items, ...rest } = input;
      return [name, { ...rest, type: 'array', items: { type: 'string', ...(maxLength !== undefined ? { maxLength } : {}) } }];
    })),
  };
}

/** 不可重试的 HTTP 状态：认证、参数与工具格式错误。 */
const NON_RETRYABLE_STATUS = new Set([400, 401, 403, 404, 405, 422]);

/**
 * A9-82 / ADR-0404：只有参数错误（400/422）且脱敏后的错误摘要点名
 * stream_options / include_usage 时，才判定为“不支持流式 usage 字段”。
 * 其他参数与工具格式错误仍按既有合同不重试。
 */
function isStreamUsageRejection(err: any): boolean {
  const statusCode = err?.statusCode;
  if (statusCode !== 400 && statusCode !== 422) return false;
  return /stream_options|include_usage/i.test(String(err?.message || ''));
}

export class OpenAICompatibleProvider {
  private readonly config: OpenAIProviderConfig;
  private readonly store: CredentialStore;
  private tlsEnvWarningEmitted = false;
  /** ADR-0404：本实例是否仍请求流式 usage 帧；被服务端点名拒绝后关闭。 */
  private streamUsageRequested = true;

  constructor(config: OpenAIProviderConfig) {
    if (!config || !config.baseUrl || config.baseUrl.trim().length === 0) {
      throw new GatewayError(
        ErrorCode.INVALID_FRAME,
        'Base URL must be provided for OpenAICompatibleProvider',
      );
    }
    if (config.allowInsecureTLS === true) {
      throw new GatewayError(
        ErrorCode.TLS_VERIFY_FAILED,
        'TLS certificate verification cannot be disabled',
      );
    }
    const tlsConfig = resolveProviderTlsConfig(config.tlsConfig);
    this.config = {
      ...config,
      baseUrl: config.baseUrl.replace(/\/+$/, ''),
      retryConfig: config.retryConfig || DEFAULT_RETRY_CONFIG,
      tlsConfig,
    };
    this.store = config.credentialStore || new InMemoryCredentialStore();
    if (config.apiKey) {
      this.store.setApiKey(config.apiKey);
    }
  }

  getBaseUrl(): string {
    return this.config.baseUrl;
  }

  getModel(): string {
    return this.config.model;
  }

  /**
   * 发送 SSE 流式 Chat Completions 请求
   */
  async sendStreamRequest(
    request: OpenAIModelRequest,
    onChunk: (chunk: OpenAIStreamChunk) => void,
    options: OpenAIRequestOptions = {},
  ): Promise<ModelResponse> {
    const retry = this.config.retryConfig ?? DEFAULT_RETRY_CONFIG;
    const maxRetries = retry.maxRetries;
    const totalDeadline = Date.now() + (this.config.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
    let attempt = 0;
    let lastError: Error | undefined;

    while (attempt <= maxRetries) {
      if (options.signal?.aborted) {
        throw new GatewayError(ErrorCode.REQUEST_CANCELLED, 'Request cancelled by user');
      }
      if (Date.now() >= totalDeadline) {
        throw new GatewayError(
          ErrorCode.CONNECTION_TIMEOUT,
          `Total timeout of ${this.config.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS}ms exhausted before attempt ${attempt + 1}`,
        );
      }

      try {
        return await this.executeStreamWithUsageFallback(request, onChunk, options, totalDeadline);
      } catch (err: any) {
        lastError = err;
        if (options.signal?.aborted) throw err;
        if (err?.code === ErrorCode.REQUEST_CANCELLED || err?.code === ErrorCode.CONNECTION_TIMEOUT) throw err;
        // ADR-0418：已交付可见正文或收到工具增量后不透明重试，避免预览拼接与副作用重复。
        if (err?.outputCommitted === true) throw err;

        const statusCode = err?.statusCode;
        const isRetryable =
          statusCode === 429 ||
          (typeof statusCode === 'number' && statusCode >= 500 && statusCode <= 599) ||
          err?.networkCode === 'ECONNRESET' ||
          err?.networkCode === 'ETIMEDOUT' ||
          err?.networkCode === 'ECONNREFUSED' ||
          err?.networkCode === 'ENOTFOUND' ||
          err?.networkCode === 'NETWORK_ERROR';

        const nonRetryableStatus = typeof statusCode === 'number' && NON_RETRYABLE_STATUS.has(statusCode);
        if (nonRetryableStatus) {
          // 401/403/400/422：认证、参数与工具格式错误不盲目重试。
          throw err;
        }
        if (!isRetryable || attempt >= maxRetries) {
          throw err;
        }

        attempt++;
        const backoffMs = calculateRetryDelay(retry, attempt);
        const remaining = totalDeadline - Date.now();
        if (remaining <= 0) {
          throw new GatewayError(ErrorCode.CONNECTION_TIMEOUT, 'Total timeout exhausted during retry backoff');
        }
        await new Promise<void>((resolve, reject) => {
          const signal = options.signal;
          const abortBackoff = () => {
            clearTimeout(timer);
            reject(new GatewayError(ErrorCode.REQUEST_CANCELLED, 'Request cancelled by user'));
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', abortBackoff);
            resolve();
          }, Math.min(backoffMs, remaining));
          signal?.addEventListener('abort', abortBackoff, { once: true });
        });
      }
    }

    throw lastError || new GatewayError(ErrorCode.CONNECTION_TIMEOUT, 'Max retries reached');
  }

  /**
   * ADR-0404：带 include_usage 发送；服务端以 400/422 点名拒绝该字段时，
   * 去掉它立即重发一次。重发不计入重试次数，共用同一总超时与取消信号。
   * 400/422 在任何流式内容之前返回，重发不会重复投递 chunk。
   */
  private async executeStreamWithUsageFallback(
    request: OpenAIModelRequest,
    onChunk: (chunk: OpenAIStreamChunk) => void,
    options: OpenAIRequestOptions,
    totalDeadline: number,
  ): Promise<ModelResponse> {
    const includeUsage = this.streamUsageRequested;
    try {
      return await this.executeSingleStreamRequest(request, onChunk, options, totalDeadline, includeUsage);
    } catch (err: any) {
      if (!includeUsage || err?.outputCommitted === true || !isStreamUsageRejection(err)) throw err;
      if (options.signal?.aborted || Date.now() >= totalDeadline) throw err;
      this.streamUsageRequested = false;
      return await this.executeSingleStreamRequest(request, onChunk, options, totalDeadline, false);
    }
  }

  private redact(text: string): string {
    const apiKey = this.store.getApiKey();
    if (!apiKey) return text;
    return text.split(apiKey).join('***redacted-api-key***');
  }

  /**
   * 组装 OpenAI Chat Completions messages 数组。assistant 的 tool_calls 与
   * tool 消息的 tool_call_id/name 必须完整回传，否则第二次请求 400。
   */
  buildOpenAIMessages(messages: ProviderMessageInput[]): Array<Record<string, unknown>> {
    let imageCount = 0;
    const wireMessages = messages.map((raw) => {
      const m = raw as Record<string, unknown>;
      const role = m.role as string;
      if (m.images !== undefined) {
        if (role !== 'user') throw new GatewayError(ErrorCode.INVALID_FRAME, 'A9_IMAGE_ROLE_INVALID');
        if (Object.keys(m).some((key) => !['role', 'content', 'images'].includes(key))) {
          throw new GatewayError(ErrorCode.INVALID_FRAME, 'A9_IMAGE_REQUEST_INVALID');
        }
        if (typeof m.content !== 'string') {
          throw new GatewayError(ErrorCode.INVALID_FRAME, 'A9_IMAGE_REQUEST_INVALID');
        }
        const content = imageContent(m.content, m.images);
        imageCount += (m.images as unknown[]).length;
        if (imageCount > 2) throw new GatewayError(ErrorCode.INVALID_FRAME, 'A9_IMAGE_REQUEST_LIMIT');
        return { role, content };
      }
      if (role === 'assistant') {
        const toolCalls = m.toolCalls as ToolCall[] | undefined;
        return {
          role: 'assistant',
          ...(m.content ? { content: m.content } : { content: null }),
          ...(toolCalls && toolCalls.length > 0
            ? {
                tool_calls: toolCalls.map((tc) => ({
                  id: tc.id,
                  type: 'function',
                  function: { name: tc.name, arguments: tc.arguments },
                })),
              }
            : {}),
        };
      }
      if (role === 'tool') {
        const name = (m.name as string | undefined) ?? (m.toolName as string | undefined);
        return {
          role: 'tool',
          tool_call_id: m.toolCallId,
          ...(name ? { name } : {}),
          content: m.content as string,
        };
      }
      return { role, content: m.content };
    });
    if (this.config.systemMessagePolicy === 'passthrough') return wireMessages;

    // Validate every message before normalization, including images on system roles.
    // Keep history objects untouched; only the outbound wire projection is reshaped.
    const systems = wireMessages.filter((message) => message.role === 'system');
    if (systems.length === 0 || (systems.length === 1 && wireMessages[0].role === 'system'
        && systems[0].content !== '')) return wireMessages;
    const content = systems.map((message) => message.content).filter((text) => text !== '').join('\n\n');
    const remaining = wireMessages.filter((message) => message.role !== 'system');
    return content === '' ? remaining : [{ role: 'system', content }, ...remaining];
  }

  private async executeSingleStreamRequest(
    request: OpenAIModelRequest,
    onChunk: (chunk: OpenAIStreamChunk) => void,
    options: OpenAIRequestOptions,
    totalDeadline: number,
    includeUsage: boolean,
  ): Promise<ModelResponse> {
    const endpoint = this.normalizeChatEndpoint(this.config.baseUrl);
    const parsedUrl = new url.URL(endpoint);

    const apiKey = this.store.getApiKey();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
      ...(this.config.customHeaders || {}),
    };

    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const payload = JSON.stringify({
      model: request.model || this.config.model,
      messages: this.buildOpenAIMessages(request.messages),
      ...(request.tools && request.tools.length > 0 ? {
        tools: request.tools.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: normalizeFunctionParameters(t.parameters),
          },
        })),
        tool_choice: request.toolChoice || 'auto',
      } : {}),
      stream: true,
      ...(includeUsage ? { stream_options: { include_usage: true } } : {}),
      ...((request.thinkingEnabled !== undefined || this.config.thinkingEnabled !== undefined) ? { thinking: { type: (request.thinkingEnabled ?? this.config.thinkingEnabled) ? 'enabled' : 'disabled' } } : {}),
      ...((request.reasoningEffort || this.config.reasoningEffort) ? { reasoning_effort: request.reasoningEffort || this.config.reasoningEffort } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    });

    headers['Content-Length'] = String(Buffer.byteLength(payload, 'utf8'));

    const isHttps = parsedUrl.protocol === 'https:';
    const requestOptions: https.RequestOptions = {
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'POST',
      headers,
      timeout: this.config.timeoutMs || 30_000,
    };

    if (isHttps) {
      requestOptions.rejectUnauthorized = true;
      requestOptions.minVersion = this.config.tlsConfig?.minTLSVersion as tls.SecureVersion;
      if (this.config.tlsConfig?.caBundle) {
        requestOptions.ca = fs.readFileSync(this.config.tlsConfig.caBundle);
      }
    }

    const noDataTimeoutMs = this.config.noDataTimeoutMs ?? DEFAULT_NO_DATA_TIMEOUT_MS;

    const literalThinkPrefix = request.literalThinkPrefix ?? this.config.literalThinkPrefix;

    return new Promise<ModelResponse>((resolve, reject) => {
      let accumulatedContent = '';
      /** G-1：增量字节计数（不得每 chunk 重算整段）。可见正文字节。 */
      let contentBytes = 0;
      /** ADR-0418：原始 content 字节（含 `<think>` 隐藏区），同样受 1 MiB 约束。 */
      let rawContentBytes = 0;
      /** ADR-0418：只记录推理字段字节数，正文不保留。 */
      let reasoningBytes = 0;
      /** ADR-0418：已交付非空可见正文或收到工具增量；之后的失败不得透明重试。 */
      let outputCommitted = false;
      const thinkFilter = literalThinkPrefix === 'strip' ? new LeadingThinkBlockFilter() : undefined;
      let droppedAtLeastBytes = 0;
      const toolAccumulator = new ToolCallAccumulator(
        MAX_TOOL_CALL_ARG_BYTES,
        MAX_TOOL_CALL_NAME_BYTES,
        MAX_TOOL_CALL_SLOTS,
      );
      const parser = new SseParser();
      let finishReason: FinishReason | undefined;
      let streamDone = false;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;
      let totalTokens: number | undefined;
      let usageReported = false;
      const modelUsage = () => ({
        usageReported,
        ...(usageReported ? { usageComplete: [promptTokens, completionTokens, totalTokens]
          .every((value) => Number.isSafeInteger(value) && value! >= 0) } : {}),
        usage: {
          promptTokens: promptTokens ?? 0,
          completionTokens: completionTokens ?? 0,
          totalTokens: totalTokens || ((promptTokens ?? 0) + (completionTokens ?? 0)),
        },
      });
      let chunkIndex = 0;
      let settled = false;
      let noDataTimer: NodeJS.Timeout | undefined;
      let totalTimer: NodeJS.Timeout | undefined;

      let activeRequest: http.ClientRequest | undefined;
      let interruptHttpError: (() => void) | undefined;

      const settle = (error: Error | undefined, response?: ModelResponse) => {
        if (settled) return;
        settled = true;
        if (error) {
          // 统一凭据脱敏兜底：任何路径构造的异常在离开 Provider 前都不得含 API Key（含堆栈首行）。
          const redacted = this.redact(error.message);
          if (redacted !== error.message) {
            error.message = redacted;
            error.stack = `${error.name}: ${redacted}`;
          }
          if (outputCommitted) (error as any).outputCommitted = true;
        }
        if (noDataTimer) clearTimeout(noDataTimer);
        if (totalTimer) clearTimeout(totalTimer);
        if (onAbort) options.signal?.removeEventListener('abort', onAbort);
        try {
          activeRequest?.destroy();
        } catch (_err) { /* already closed */ }
        if (error) reject(error);
        else resolve(response!);
      };

      /** G-3：截断后立即结算；结算幂等，先于连接销毁落定。 */
      const settleTruncated = (reason: 'response_content_limit' | 'tool_call_limit') => {
        if (settled) return;
        const truncation: TruncationInfo = {
          reason,
          retainedBytes: contentBytes,
          // R-4：两种 reason 的 limitBytes 均为内容 1 MiB 字节口径；槽位用 limitSlots。
          limitBytes: MAX_RESPONSE_CONTENT_BYTES,
          droppedAtLeastBytes: reason === 'response_content_limit'
            ? droppedAtLeastBytes
            : droppedAtLeastBytes + toolAccumulator.overflowDroppedBytes,
          ...(reason === 'tool_call_limit' ? { limitSlots: MAX_TOOL_CALL_SLOTS } : {}),
        };
        // 被截断的响应不携带任何 toolCalls（G-4）。
        settle(undefined, {
          id: request.id,
          requestId: request.id,
          content: accumulatedContent || '',
          finishReason: FinishReason.LENGTH,
          truncated: true,
          truncation,
          ...modelUsage(),
        });
      };

      const onAbort = () => {
        settle(new GatewayError(ErrorCode.REQUEST_CANCELLED, 'Request aborted by user'));
      };
      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const armNoDataTimer = () => {
        if (noDataTimer) clearTimeout(noDataTimer);
        noDataTimer = setTimeout(() => {
          settle(new GatewayError(
            ErrorCode.CONNECTION_TIMEOUT,
            `No SSE data received for ${noDataTimeoutMs}ms; request cancelled`,
          ));
        }, noDataTimeoutMs);
      };
      armNoDataTimer();
      totalTimer = setTimeout(() => {
        settle(new GatewayError(
          ErrorCode.CONNECTION_TIMEOUT,
          `Total timeout of ${this.config.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS}ms exhausted; request cancelled`,
        ));
      }, Math.max(1, totalDeadline - Date.now()));

      /** 交付一段可见正文。 */
      const emitVisible = (text: string): void => {
        accumulatedContent += text;
        contentBytes += Buffer.byteLength(text, 'utf8');
        if (text.length > 0) outputCommitted = true;
        onChunk({ content: text, index: chunkIndex++ });
      };

      /** 处理一个 SSE 事件；命中上限时截断结算。协议违例抛出，由调用方结算。 */
      const handleEvent = (event: SseStreamEvent): void => {
        // Once a finish reason has been declared, only usage/empty frames may
        // follow. Accepting further content or tool deltas would allow a
        // provider to append executable work after the terminal frame.
        if (finishReason !== undefined && (
          (event.toolCallDeltas?.length ?? 0) > 0
          || (event.content !== null && event.content.length > 0)
        )) {
          settle(new GatewayError(ErrorCode.STREAM_INTERRUPTED, 'Gateway stream emitted content after finish_reason'));
          return;
        }

        if (event.reasoningBytes) reasoningBytes += event.reasoningBytes;
        /** 本帧正文是否进入、经过或闭合了 `<think>` 隐藏区。 */
        let frameTouchedHidden = false;

        // R-5：恢复基线行为——content !== null（含空字符串）即触发 onChunk；空串计 0 字节。
        if (event.content !== null) {
          if (event.content) {
            const incomingBytes = Buffer.byteLength(event.content, 'utf8');
            if (rawContentBytes + incomingBytes > MAX_RESPONSE_CONTENT_BYTES) {
              const remaining = Math.max(0, MAX_RESPONSE_CONTENT_BYTES - rawContentBytes);
              const cut = truncateUtf8ToByteLimit(event.content, remaining);
              rawContentBytes += cut.bytes;
              const visible = thinkFilter ? thinkFilter.push(cut.text) : cut.text;
              // 截断即结算，本帧的工具增量不再处理。
              if (visible) emitVisible(visible);
              droppedAtLeastBytes += incomingBytes - cut.bytes;
              settleTruncated('response_content_limit');
              return;
            }
            rawContentBytes += incomingBytes;
            if (thinkFilter) {
              // 隐藏区内容不交付、不累积；只有离开隐藏区后的正文进入 onChunk。
              const visible = thinkFilter.push(event.content);
              frameTouchedHidden = thinkFilter.lastPushTouchedHidden;
              if (visible) emitVisible(visible);
            } else {
              emitVisible(event.content);
            }
          } else {
            onChunk({ content: '', index: chunkIndex++ });
          }
        } else if ((event.toolCallDeltas?.length ?? 0) > 0) {
          // tool_calls 增量同样证明流式通道工作（content 为空字符串）。
          onChunk({ content: '', index: chunkIndex++ });
        }

        if ((event.toolCallDeltas?.length ?? 0) > 0) {
          outputCommitted = true;
          // 隐藏区内，或与开启/闭合隐藏区的正文同帧出现的工具调用都无法确定归属，一律拒绝。
          if (thinkFilter && (thinkFilter.withinHiddenBlock || frameTouchedHidden)) {
            throw gatewayStreamError(GatewayStreamErrorId.THINK_PROTOCOL,
              'returned tool calls inside or alongside a hidden <think> block');
          }
        }
        for (const delta of event.toolCallDeltas ?? []) {
          toolAccumulator.apply(delta);
        }
        if (toolAccumulator.slotsOverflowed) {
          settleTruncated('tool_call_limit');
          return;
        }

        const reportedFinishReason = event.finishReason;
        if (reportedFinishReason) {
          if (reportedFinishReason !== FinishReason.STOP
            && reportedFinishReason !== FinishReason.TOOL_CALLS
            && reportedFinishReason !== FinishReason.LENGTH
            && reportedFinishReason !== FinishReason.CONTENT_FILTER) {
            settle(new GatewayError(ErrorCode.STREAM_INTERRUPTED, 'Gateway stream returned unsupported finish_reason'));
            return;
          }
          if (finishReason !== undefined && finishReason !== reportedFinishReason) {
            settle(new GatewayError(ErrorCode.STREAM_INTERRUPTED, 'Gateway stream returned conflicting finish_reason values'));
            return;
          }
          finishReason = reportedFinishReason;
        }
        if (event.usage) {
          usageReported = true;
          promptTokens = event.usage.promptTokens ?? promptTokens;
          completionTokens = event.usage.completionTokens ?? completionTokens;
          totalTokens = event.usage.totalTokens ?? totalTokens;
        }
      };

      /** 协议违例（GatewayError）结算为失败；其他异常脱敏后结算。 */
      const settleThrown = (err: any): void => {
        settle(err instanceof GatewayError
          ? err
          : new GatewayError(ErrorCode.INVALID_FRAME, this.redact(String(err?.message ?? err))));
      };

      const handleOutcomes = (outcomes: SseParseOutcome[]): void => {
        for (const outcome of outcomes) {
          if (settled) return;
          if (outcome.kind === 'ignore') continue;
          if (outcome.kind === 'error') {
            settle(gatewayStreamError(outcome.id, outcome.detail));
            return;
          }
          if (outcome.kind === 'done') {
            streamDone = true;
            continue;
          }
          if (streamDone) {
            settle(new GatewayError(ErrorCode.STREAM_INTERRUPTED, 'Gateway stream emitted data after DONE'));
            return;
          }
          try {
            handleEvent(outcome.event);
          } catch (err: any) {
            settleThrown(err);
            return;
          }
        }
      };

      const handleResponse = (res: http.IncomingMessage) => {
        if (settled) { res.destroy(); return; }
        const statusCode = res.statusCode || 0;
        if (statusCode >= 400) {
          const errorSocket = res.socket;
          const prefix = Buffer.alloc(MAX_HTTP_ERROR_BODY_BYTES);
          let retainedBytes = 0;
          const finishHttpError = (marker = '') => {
            if (settled) return;
            // Decode retained bytes once: network chunks may split UTF-8 characters.
            // Redact before applying the existing 500-character UI diagnostic bound.
            const diagnostic = this.redact(prefix.toString('utf8', 0, retainedBytes));
            const err = new GatewayError(
              statusCode === 401 || statusCode === 403 ? ErrorCode.AUTH_INVALID_CREDENTIALS : ErrorCode.INVALID_FRAME,
              `Server returned status ${statusCode}: ${diagnostic.slice(0, 500 - marker.length)}${marker}`,
            );
            (err as any).statusCode = statusCode;
            // Latch settlement and clear timers/abort listener before destroying the
            // response, so the resulting aborted/error events cannot replace HTTP status.
            settle(err);
            res.destroy();
            // Node may detach res.socket on end and keep the socket in its Agent pool.
            // Close the original error-response socket rather than leaving that lease idle.
            errorSocket?.destroy();
          };
          interruptHttpError = () => {
            // A dropped body can end inside a credential, before full-key redaction
            // can match it. Report only status and interruption in that case.
            if (settled) return;
            retainedBytes = 0;
            finishHttpError('[response interrupted]');
          };
          res.on('data', (chunk: Buffer) => {
            if (settled) return;
            armNoDataTimer();
            const keepBytes = Math.min(chunk.length, MAX_HTTP_ERROR_BODY_BYTES - retainedBytes);
            chunk.copy(prefix, retainedBytes, 0, keepBytes);
            retainedBytes += keepBytes;
            if (keepBytes < chunk.length) finishHttpError(' [truncated: 64 KiB limit]');
          });
          res.on('end', () => finishHttpError());
          res.on('aborted', interruptHttpError);
          res.on('error', interruptHttpError);
          return;
        }

        res.on('data', (chunkBuffer: Buffer) => {
          if (settled) return;
          armNoDataTimer();
          let outcomes: ReturnType<SseParser['feed']>;
          try {
            outcomes = parser.feed(chunkBuffer);
          } catch (err: any) {
            // G-5：行缓冲超限 → 结构化失败。
            settle(err instanceof GatewayError
              ? err
              : new GatewayError(ErrorCode.INVALID_FRAME, this.redact(err.message)));
            return;
          }
          handleOutcomes(outcomes);
        });

        res.on('end', () => {
          if (settled) return;
          // 末尾无换行的残余 buffer 也要解析。
          try {
            handleOutcomes(parser.finish());
          } catch (err: any) {
            settle(err instanceof GatewayError
              ? err
              : new GatewayError(ErrorCode.INVALID_FRAME, this.redact(err.message)));
            return;
          }

          // G-3：截断后已经 settleTruncated；此处只处理未截断路径。
          if (settled) return;

          if (parser.malformedEventCount > 0) {
            // Report the count without sending untrusted response text to diagnostics.
            settle(new GatewayError(
              ErrorCode.STREAM_INTERRUPTED,
              `Malformed SSE events received (${parser.malformedEventCount})`,
            ));
            return;
          }

          let toolCalls: ToolCall[] = toolAccumulator.toArray();
          // G-4：参数/函数名超限的调用已在 ToolCall.truncated 标记；槽位溢出走 settleTruncated。
          // 响应级截断（settleTruncated）不携带 toolCalls；单项截断调用保留在数组中供 Core 拒绝执行。
          if (thinkFilter?.unclosedHiddenBlock) {
            // 未闭合的隐藏区优先于通用的缺 finish_reason，给出准确的协议原因。
            settle(gatewayStreamError(GatewayStreamErrorId.THINK_PROTOCOL, 'ended inside an unclosed <think> block'));
            return;
          }
          if (finishReason === undefined) {
            settle(new GatewayError(
              ErrorCode.STREAM_INTERRUPTED,
              'Gateway stream ended without a finish_reason',
            ));
            return;
          }

          if (thinkFilter) {
            // 释放正文开头仍在探测的文本（如只有 `<thi`）；隐藏区未闭合则失败。
            try {
              const pending = thinkFilter.finish();
              if (pending) emitVisible(pending);
            } catch (err: any) {
              settleThrown(err);
              return;
            }
          }

          if (toolCalls.length > 0 && finishReason === FinishReason.STOP) {
            // A provider must not turn an ordinary stop (or a missing/late
            // tool finish) into executable tool calls merely because deltas
            // happened to contain tools.
            settle(new GatewayError(
              ErrorCode.STREAM_INTERRUPTED,
              'Gateway stream returned tool calls with stop finish_reason',
            ));
            return;
          }

          if (toolCalls.length > 0 && finishReason !== FinishReason.TOOL_CALLS) {
            // length/content_filter are genuine provider reasons. Preserve
            // them and discard calls so Core cannot execute incomplete output.
            settle(undefined, {
              id: request.id,
              requestId: request.id,
              content: accumulatedContent || '',
              finishReason,
              ...modelUsage(),
            });
            return;
          }

          if (finishReason === FinishReason.TOOL_CALLS && toolCalls.length === 0) {
            settle(new GatewayError(ErrorCode.STREAM_INTERRUPTED, 'Gateway stream declared tool_calls without tool calls'));
            return;
          }

          if (finishReason === FinishReason.STOP && toolCalls.length === 0 && !/\S/.test(accumulatedContent)) {
            // ADR-0418：空答（含只有推理、只有空白）不得交给 Core 兜底成“完成”。
            settle(reasoningBytes > 0 || thinkFilter?.sawHiddenBlock
              ? gatewayStreamError(GatewayStreamErrorId.REASONING_ONLY_COMPLETION,
                'finished with stop after reasoning only, without visible content or tool calls')
              : gatewayStreamError(GatewayStreamErrorId.EMPTY_COMPLETION,
                'finished with stop without visible content or tool calls'));
            return;
          }

          if (finishReason === FinishReason.TOOL_CALLS) {
            try {
              toolCalls = toolAccumulator.toFinalArray();
            } catch (err: any) {
              settleThrown(err);
              return;
            }
          }

          settle(undefined, {
            id: request.id,
            requestId: request.id,
            content: accumulatedContent,
            finishReason,
            toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
            ...modelUsage(),
          });
        });

        res.on('error', (err) => {
          // G-3：截断后连接销毁不得把结果覆盖成 STREAM_INTERRUPTED。
          if (settled) return;
          settle(new GatewayError(ErrorCode.STREAM_INTERRUPTED, this.redact(err.message)));
        });
      };

      const onReqError = (err: any) => {
        if (interruptHttpError) { interruptHttpError(); return; }
        // 证书类错误的 message 不含错误码（如 "certificate has expired"）；附上 code 便于界面层精确归类。
        const detail = this.redact(String(err.message ?? ''));
        const codeSuffix = typeof err.code === 'string' && err.code && !detail.includes(err.code) ? ` (${err.code})` : '';
        const gwErr = new GatewayError(ErrorCode.GATEWAY_UNREACHABLE, `Network request failed: ${detail}${codeSuffix}`);
        (gwErr as any).networkCode = err.code ?? 'NETWORK_ERROR';
        settle(gwErr);
      };

      try {
        activeRequest = this.dispatchRequest(
          parsedUrl,
          requestOptions,
          isHttps,
          payload,
          handleResponse,
          onReqError,
          (req) => { activeRequest = req; },
        );
      } catch (err: any) {
        settle(new GatewayError(ErrorCode.GATEWAY_UNREACHABLE, `Request creation failed: ${err.message}`));
      }
    });
  }

  /**
   * 检测到 NODE_TLS_REJECT_UNAUTHORIZED=0 时记录一次安全诊断（每个 Provider 实例一次）。
   * 代理隧道已显式开启校验，该变量对本 Provider 无效；仍提示以便排查同进程内其他 Node 网络栈。
   */
  private warnIfTlsEnvOverrideDetected(): void {
    if (this.tlsEnvWarningEmitted || process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0') return;
    this.tlsEnvWarningEmitted = true;
    process.emitWarning(
      'NODE_TLS_REJECT_UNAUTHORIZED=0 detected in the process environment; certificate verification stays explicitly enabled for all provider requests and proxy connections, but other Node network stacks in this process may skip it.',
      { type: 'SecurityWarning', code: 'A9_TLS_ENV_VERIFICATION_DISABLED' },
    );
  }

  /**
   * 创建并发出请求。proxyConfig 生效：HTTP 目标走绝对形式；HTTPS 目标先
   * CONNECT 建立隧道再发送 payload。返回最外层请求句柄供取消。
   */
  private dispatchRequest(
    parsedUrl: url.URL,
    requestOptions: https.RequestOptions,
    isHttps: boolean,
    payload: string,
    onResponse: (res: http.IncomingMessage) => void,
    onError: (err: Error) => void,
    onTunnelUpgraded: (req: http.ClientRequest) => void,
  ): http.ClientRequest {
    const proxy = this.config.proxyConfig;

    const sendPlain = (options: https.RequestOptions): http.ClientRequest => {
      const transport = options.protocol === 'https:' ? https : http;
      const req = transport.request(options, onResponse);
      req.on('error', onError);
      req.write(payload);
      req.end();
      return req;
    };

    if (!proxy) {
      return sendPlain(requestOptions);
    }

    const proxyHeaders: Record<string, string> = {};
    if (proxy.auth) {
      proxyHeaders['Proxy-Authorization'] = buildProxyAuthHeader(proxy.auth);
    }
    const proxyProtocol = proxy.protocol ?? 'http';
    if (proxyProtocol === 'socks5') {
      throw new GatewayError(ErrorCode.INVALID_FRAME, 'socks5 proxy is not supported by this provider yet');
    }
    const proxyIsHttps = proxyProtocol === 'https';
    if (proxyIsHttps) {
      this.warnIfTlsEnvOverrideDetected();
    }

    const proxyTlsOptions = proxyIsHttps ? {
      rejectUnauthorized: requestOptions.rejectUnauthorized !== false,
      minVersion: (requestOptions.minVersion ?? 'TLSv1.2') as tls.SecureVersion,
      ...(requestOptions.ca ? { ca: requestOptions.ca } : {}),
    } : {};

    if (!isHttps) {
      // HTTP 目标：向代理发送绝对形式请求。
      return sendPlain({
        ...requestOptions,
        protocol: proxyIsHttps ? 'https:' : 'http:',
        hostname: proxy.host,
        port: proxy.port,
        path: parsedUrl.toString(),
        headers: { ...requestOptions.headers, ...proxyHeaders, Host: parsedUrl.host },
        ...proxyTlsOptions,
      });
    }

    // HTTPS 目标：CONNECT 隧道建立后才能发送 POST payload。
    const connectReq = (proxyIsHttps ? https : http).request({
      protocol: proxyIsHttps ? 'https:' : 'http:',
      hostname: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${parsedUrl.hostname}:${parsedUrl.port || 443}`,
      headers: { ...proxyHeaders, Host: `${parsedUrl.hostname}:${parsedUrl.port || 443}` },
      timeout: requestOptions.timeout,
      ...proxyTlsOptions,
    });
    connectReq.on('error', onError);
    connectReq.on('connect', (res: http.IncomingMessage, socket: any) => {
      if (res.statusCode !== 200) {
        onError(new Error(`Proxy CONNECT failed with status ${res.statusCode}`));
        return;
      }
      // H-P1-02：显式传入校验开关与最低版本，使 NODE_TLS_REJECT_UNAUTHORIZED=0
      // 无法静默关闭代理隧道内的证书校验（显式选项优先于该环境变量）。
      this.warnIfTlsEnvOverrideDetected();
      const tlsSocket = tls.connect({
        socket,
        servername: parsedUrl.hostname,
        rejectUnauthorized: requestOptions.rejectUnauthorized !== false,
        minVersion: (requestOptions.minVersion ?? 'TLSv1.2') as tls.SecureVersion,
        ...(requestOptions.ca ? { ca: requestOptions.ca } : {}),
      });
      tlsSocket.on('error', onError);
      const tunneled = https.request({
        ...requestOptions,
        protocol: 'https:',
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        createConnection: (): any => tlsSocket,
      } as https.RequestOptions, onResponse);
      tunneled.on('error', onError);
      onTunnelUpgraded(tunneled);
      tunneled.write(payload);
      tunneled.end();
    });
    connectReq.end();
    return connectReq;
  }

  /**
   * 探测 Provider 真实 Tool Calling 与流式能力 (PRD §7 A9-GW01)
   */
  async probeCapability(options: { modelOverride?: string; signal?: AbortSignal } = {}): Promise<ProviderCapabilityProbeResult> {
    const startTime = Date.now();
    const model = options.modelOverride || this.config.model;

    const probeTool: OpenAICompatibleFunctionTool = {
      name: 'probe_test_echo',
      description: 'Echo test function for model capability verification',
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'The echo test message' },
        },
        required: ['message'],
      },
    };

    let streamChunksReceived = 0;

    try {
      const response = await this.sendStreamRequest(
        {
          id: `probe-${Date.now()}`,
          model,
          messages: [
            {
              role: 'user',
              content: 'Please call probe_test_echo with message="probe_ok". Do not output plain text.',
            },
          ],
          tools: [probeTool],
          toolChoice: 'auto',
          maxTokens: 1024,
          temperature: 0,
        },
        (_chunk) => {
          streamChunksReceived++;
        },
        { signal: options.signal },
      );

      const toolCalls = response.toolCalls || [];
      const hasToolCalling = toolCalls.length > 0 && toolCalls.some((t) => t.name === 'probe_test_echo');
      const hasStreaming = streamChunksReceived > 0;
      const latencyMs = Date.now() - startTime;
      let notes = 'Model responded without calling required tool';
      if (hasToolCalling) {
        notes = 'Tool calling verified successfully';
      } else if (response.finishReason === FinishReason.LENGTH && !response.truncation) {
        notes = 'Model output was truncated by max_tokens before the required tool call';
      }

      return {
        ok: true,
        hasToolCalling,
        hasStreaming,
        latencyMs,
        model,
        notes,
      };
    } catch (err: any) {
      return {
        ok: false,
        hasToolCalling: false,
        hasStreaming: false,
        latencyMs: Date.now() - startTime,
        model,
        error: err?.message || String(err),
      };
    }
  }

  private normalizeChatEndpoint(baseUrl: string): string {
    if (baseUrl.endsWith('/chat/completions')) return baseUrl;
    if (baseUrl.endsWith('/v1')) return `${baseUrl}/chat/completions`;
    return `${baseUrl}/v1/chat/completions`;
  }
}
