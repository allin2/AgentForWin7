/**
 * ADR-0418（方向 A PR 2）：Gateway 推理流防假完成、工具槽 id 一致性、HTTP 200 错误帧拦截、
 * 显式 `<think>` 前缀协议与单次请求重试归属。
 *
 * 全部用真实回环 HTTP(S)，响应体逐字节写出（UTF-8 多字节字符与 SSE 行均被切开）。
 * 每个用例断言：正文只出现一次；异常帧零副作用（无工具调用、无可见正文）；
 * 隐藏推理内容不进入 onChunk、响应快照或错误消息。
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import {
  ErrorCode,
  FinishReason,
  GatewayStreamErrorId,
  ModelResponse,
  OpenAICompatibleProvider,
  OpenAIProviderConfig,
  OpenAIModelRequest,
} from '../src';

/** 只出现在推理字段、隐藏 `<think>` 区或错误帧正文里的哨兵；绝不允许出现在任何输出里。 */
const SECRET = 'PRIVATE-REASONING-卫星-😀';

type Step = (res: http.ServerResponse, req: http.IncomingMessage) => Promise<void> | void;

interface Fixture {
  url: string;
  bodies: any[];
  close: () => Promise<void>;
}

const frame = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;
const content = (text: string, finish: string | null = null): string =>
  frame({ choices: [{ delta: { content: text }, finish_reason: finish }] });
const finish = (reason: string): string => frame({ choices: [{ delta: {}, finish_reason: reason }] });
const tool = (item: Record<string, unknown>, finishReason: string | null = null): string =>
  frame({ choices: [{ delta: { tool_calls: [item] }, finish_reason: finishReason }] });
const DONE = 'data: [DONE]\n\n';

/** 逐字节写出，每 32 字节让出一次事件循环，保证客户端真的分多次收到。 */
async function writeBytewise(res: http.ServerResponse, body: string): Promise<void> {
  const bytes = Buffer.from(body, 'utf8');
  for (let i = 0; i < bytes.length; i += 1) {
    res.write(bytes.subarray(i, i + 1));
    if (i % 32 === 31) await new Promise((resolve) => setImmediate(resolve));
  }
}

function sseStep(body: string, end = true): Step {
  return async (res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    await writeBytewise(res, body);
    if (end) res.end();
  };
}

async function startFixture(steps: Step[]): Promise<Fixture> {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      const step = steps[Math.min(bodies.length, steps.length) - 1];
      Promise.resolve(step(res, req)).catch(() => res.destroy());
    });
  });
  // Node 16.17（Electron 22）没有 closeAllConnections：自行跟踪并关闭挂起的连接。
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    bodies,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}

/** TCP RST（Node ≥ 16.17 提供 resetAndDestroy；@types/node 16 尚无声明）。 */
function resetSocket(socket: net.Socket): void {
  (socket as net.Socket & { resetAndDestroy(): void }).resetAndDestroy();
}

const RETRY = { maxRetries: 2, initialDelayMs: 1, maxDelayMs: 5, backoffMultiplier: 1 };

interface RunResult {
  response?: ModelResponse;
  error?: any;
  chunks: string[];
  requests: number;
  bodies: any[];
}

async function run(
  steps: Step[],
  config: Partial<OpenAIProviderConfig> = {},
  request: Partial<OpenAIModelRequest> = {},
  signal?: AbortSignal,
): Promise<RunResult> {
  const fixture = await startFixture(steps);
  const chunks: string[] = [];
  try {
    const provider = new OpenAICompatibleProvider({
      baseUrl: fixture.url, model: 'Qwen3.6-27B', retryConfig: RETRY, totalTimeoutMs: 20_000, noDataTimeoutMs: 5_000, ...config,
    });
    try {
      const response = await provider.sendStreamRequest(
        { id: 'adr-0418', messages: [{ role: 'user', content: 'go' }], ...request },
        (chunk) => chunks.push(chunk.content),
        { signal },
      );
      return { response, chunks, requests: fixture.bodies.length, bodies: fixture.bodies };
    } catch (error) {
      return { error, chunks, requests: fixture.bodies.length, bodies: fixture.bodies };
    }
  } finally {
    await fixture.close();
  }
}

/** 隐藏内容不得进入 onChunk、响应快照或错误文本。 */
function expectNoSecret(result: RunResult): void {
  expect(result.chunks.join('')).not.toContain(SECRET);
  expect(JSON.stringify(result.response ?? {})).not.toContain(SECRET);
  expect(String(result.error?.message ?? '')).not.toContain(SECRET);
  expect(JSON.stringify(result.error ?? {})).not.toContain(SECRET);
}

function expectStreamError(result: RunResult, id: string): void {
  expect(result.response).toBeUndefined();
  expect(result.error).toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED, streamErrorId: id });
  expect(result.error.message).toContain(`[${id}]`);
  expectNoSecret(result);
}

const TOOLS = { tools: [{ name: 'read', description: 'read', parameters: {} }] };

describe('ADR-0418 visible-content and reasoning isolation (loopback, byte-split)', () => {
  it('keeps UTF-8 multi-byte content intact and delivers it exactly once', async () => {
    const text = '中文输出😀，第二段🚀 ok';
    const result = await run([sseStep(content(text.slice(0, 5)) + content(text.slice(5), 'stop') + DONE)]);
    expect(result.response).toMatchObject({ content: text, finishReason: FinishReason.STOP });
    expect(result.chunks.join('')).toBe(text);
    expect(result.requests).toBe(1);
    // A9 普通调用不擅自附带全局 max_tokens。
    expect(result.bodies[0].max_tokens).toBeUndefined();
  });

  it.each(['reasoning', 'reasoning_content'])('rejects stop after %s-only output instead of completing', async (field) => {
    const result = await run([sseStep(
      frame({ choices: [{ delta: { [field]: SECRET } }] })
      + frame({ choices: [{ delta: { [field]: SECRET }, finish_reason: 'stop' }] })
      + DONE,
    )]);
    expectStreamError(result, GatewayStreamErrorId.REASONING_ONLY_COMPLETION);
    expect(result.chunks).toEqual([]);
    expect(result.requests).toBe(1);
  });

  it.each([
    ['empty stop', finish('stop')],
    ['whitespace-only content', content(' \n\t　') + finish('stop')],
    ['empty-string content', content('') + content('', 'stop')],
  ])('rejects %s as an empty completion', async (_name, body) => {
    const result = await run([sseStep(body + DONE)]);
    expectStreamError(result, GatewayStreamErrorId.EMPTY_COMPLETION);
    expect(result.requests).toBe(1);
  });

  it('keeps content that shares a frame with reasoning and drops only the reasoning text', async () => {
    const result = await run([sseStep(
      frame({ choices: [{ delta: { reasoning_content: SECRET, content: '答案' } }] })
      + frame({ choices: [{ delta: { reasoning: SECRET, content: '：42' }, finish_reason: 'stop' }] })
      + DONE,
    )]);
    expect(result.response).toMatchObject({ content: '答案：42', finishReason: FinishReason.STOP });
    expect(result.chunks.join('')).toBe('答案：42');
    expectNoSecret(result);
  });

  it('accepts tool-only output with empty content', async () => {
    const result = await run([sseStep(
      tool({ index: 0, id: 'call_r', type: 'function', function: { name: 'read', arguments: '{"path":"中文.txt"}' } })
      + finish('tool_calls') + DONE,
    )], {}, TOOLS);
    expect(result.response?.finishReason).toBe(FinishReason.TOOL_CALLS);
    expect(result.response?.toolCalls).toEqual([{ id: 'call_r', name: 'read', arguments: '{"path":"中文.txt"}' }]);
  });

  it.each(['length', 'content_filter'])('keeps the existing %s contract for empty visible content', async (reason) => {
    const result = await run([sseStep(frame({ choices: [{ delta: { reasoning: SECRET } }] }) + finish(reason) + DONE)]);
    expect(result.response).toMatchObject({ content: '', finishReason: reason });
    expectNoSecret(result);
  });

  it('refreshes the idle timer on reasoning-only data frames', async () => {
    const result = await run([async (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (let i = 0; i < 6; i += 1) {
        res.write(frame({ choices: [{ delta: { reasoning_content: SECRET } }] }));
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
      res.end(content('done', 'stop') + DONE);
    }], { noDataTimeoutMs: 400 });
    expect(result.response?.content).toBe('done');
    expectNoSecret(result);
  });
});

describe('ADR-0418 literal <think> prefix protocol (explicit opt-in only)', () => {
  const split = content('<thi') + content(`nk>${SECRET}</th`) + content('ink>\n\nok', 'stop') + DONE;

  it('does not strip literal <think> by default, even for Qwen model names with thinking enabled', async () => {
    const result = await run([sseStep(split)], {}, { thinkingEnabled: true });
    expect(result.response?.content).toBe(`<think>${SECRET}</think>\n\nok`);
    expect(result.chunks.join('')).toBe(result.response?.content);
  });

  it.each([
    ['endpoint config', { literalThinkPrefix: 'strip' as const }, {}],
    ['request option', {}, { literalThinkPrefix: 'strip' as const }],
  ])('strips a cross-frame leading <think> block when enabled by %s', async (_name, config, request) => {
    const result = await run([sseStep(split)], config, request);
    expect(result.response).toMatchObject({ content: 'ok', finishReason: FinishReason.STOP });
    expect(result.chunks.join('')).toBe('ok');
    expectNoSecret(result);
  });

  it('keeps same-name tags inside the visible answer and code samples', async () => {
    const answer = 'Use `<think>` like:\n```xml\n<think>demo</think>\n```';
    const result = await run([sseStep(content(`  \n<think>${SECRET}</think>`) + content(answer, 'stop') + DONE)],
      { literalThinkPrefix: 'strip' });
    expect(result.response?.content).toBe(answer);
    expect(result.chunks.join('')).toBe(answer);
    expectNoSecret(result);
  });

  it('treats text that only starts like <think> as visible content', async () => {
    const result = await run([sseStep(content('<thi') + content('s is fine', 'stop') + DONE)], { literalThinkPrefix: 'strip' });
    expect(result.response?.content).toBe('<this is fine');
    expect(result.chunks.join('')).toBe('<this is fine');
  });

  it.each([' ', '\u3000'])('does not probe past 64 leading whitespace characters (%j)', async (space) => {
    const text = `${space.repeat(65)}<think>x</think>ok`;
    const result = await run([sseStep(content(text, 'stop') + DONE)], { literalThinkPrefix: 'strip' });
    expect(result.response?.content).toBe(text);
  });

  /** 每个码点单独成帧（全角空格、BOM、NBSP 均为单码元）。 */
  const perCodePoint = (text: string): string => Array.from(text).map((char) => content(char)).join('');

  it.each([
    ['U+3000 ideographic space', '\u3000'],
    ['U+FEFF byte order mark', '\uFEFF'],
    ['U+00A0 no-break space', '\u00A0'],
    ['mixed Unicode whitespace', ' \u3000\uFEFF\u00A0\n'],
  ])('treats %s like ASCII whitespace before and after the hidden block', async (_name, space) => {
    const result = await run([sseStep(perCodePoint(`${space}<think>${SECRET}</think>${space}answer`) + finish('stop') + DONE)],
      { literalThinkPrefix: 'strip' });
    expect(result.response).toMatchObject({ content: 'answer', finishReason: FinishReason.STOP });
    expect(result.chunks.join('')).toBe('answer');
    expectNoSecret(result);
  });

  it.each(['\u3000', '\uFEFF', '\u00A0'])('rejects a hidden-only answer led by %j as reasoning-only', async (space) => {
    const result = await run([sseStep(perCodePoint(`${space}<think>${SECRET}</think>${space}`) + finish('stop') + DONE)],
      { literalThinkPrefix: 'strip' });
    expectStreamError(result, GatewayStreamErrorId.REASONING_ONLY_COMPLETION);
    expect(result.chunks.join('')).toBe('');
  });

  it('rejects a hidden-only answer as reasoning-only', async () => {
    const result = await run([sseStep(content(`<think>${SECRET}</think>\n`, 'stop') + DONE)], { literalThinkPrefix: 'strip' });
    expectStreamError(result, GatewayStreamErrorId.REASONING_ONLY_COMPLETION);
    expect(result.chunks.join('')).toBe('');
  });

  it.each([
    ['unclosed', content(`<think>${SECRET}`, 'stop')],
    ['unclosed at length', content(`<think>${SECRET}`, 'length')],
    ['nested', content(`<think>${SECRET}<think>x</think></think>ok`, 'stop')],
    ['repeated', content(`<think>${SECRET}</think>\n<think>again</think>ok`, 'stop')],
    ['repeated after NBSP', content(`<think>x</think>\u00A0<think>${SECRET}</think>ok`, 'stop')],
    ['unclosed before DONE without finish_reason', content(`<think>${SECRET}`)],
  ])('fails closed for a %s hidden block', async (_name, body) => {
    const result = await run([sseStep(body + DONE)], { literalThinkPrefix: 'strip' });
    expectStreamError(result, GatewayStreamErrorId.THINK_PROTOCOL);
    expect(result.chunks.join('')).toBe('');
  });

  const readCall = { index: 0, id: 'w', function: { name: 'read', arguments: '{}' } };
  const contentWithTool = (text: string): string =>
    frame({ choices: [{ delta: { content: text, tool_calls: [readCall] }, finish_reason: null }] });

  it.each([
    ['inside the hidden block', content(`<think>${SECRET}`) + tool(readCall) + content('</think>')],
    ['in the same frame that closes the block', content(`<think>${SECRET}`) + contentWithTool('mock</think>')],
    ['in the same frame as a complete block', contentWithTool(`<think>${SECRET}</think>`)],
  ])('fails closed when tool calls arrive %s', async (_name, body) => {
    const result = await run([sseStep(body + finish('tool_calls') + DONE)], { literalThinkPrefix: 'strip' }, TOOLS);
    expectStreamError(result, GatewayStreamErrorId.THINK_PROTOCOL);
  });

  it('accepts a tool call in the frame after the hidden block closes', async () => {
    const result = await run([sseStep(content(`<think>${SECRET}</think>`) + tool(readCall) + finish('tool_calls') + DONE)],
      { literalThinkPrefix: 'strip' }, TOOLS);
    expect(result.response).toMatchObject({ finishReason: FinishReason.TOOL_CALLS, content: '' });
    expect(result.response?.toolCalls).toEqual([{ id: 'w', name: 'read', arguments: '{}' }]);
    expectNoSecret(result);
  });

  // 约 1.2 MiB 逐字节写出；Electron 22 / Node 16 全量并行时可能超过 Jest 默认 5 秒。
  it('counts hidden bytes against the 1 MiB raw content limit without retaining them', async () => {
    const hidden = 'h'.repeat(600 * 1024);
    const result = await run([sseStep(content(`<think>${hidden}`) + content(hidden) + content('</think>ok', 'stop') + DONE)],
      { literalThinkPrefix: 'strip' });
    expect(result.response).toMatchObject({ content: '', finishReason: FinishReason.LENGTH, truncated: true });
    expect(result.response?.truncation).toMatchObject({ reason: 'response_content_limit', retainedBytes: 0 });
    expect(result.chunks.join('')).toBe('');
  }, 20_000);
});

describe('ADR-0418 tool call slot identity', () => {
  const validRead = { index: 0, id: 'a', type: 'function', function: { name: 'read', arguments: '{"path":"a.txt"}' } };

  it('rejects a same-slot id change instead of rebinding the earlier name and arguments', async () => {
    const result = await run([sseStep(
      tool({ index: 0, id: 'a', function: { name: 'read', arguments: '{}' } })
      + tool({ index: 0, id: 'b' }, 'tool_calls') + DONE,
    )], {}, TOOLS);
    expectStreamError(result, GatewayStreamErrorId.TOOL_CALL_ID_CONFLICT);
    expect(result.requests).toBe(1);
  });

  it.each([
    ['the same id in two slots', [
      tool({ index: 0, id: 'dup', function: { name: 'read', arguments: '{}' } }),
      tool({ index: 1, id: 'dup', function: { name: 'read', arguments: '{}' } }),
    ]],
    ['a real id colliding with a synthesized slot id', [
      tool({ index: 0, function: { name: 'read', arguments: '{}' } }),
      tool({ index: 1, id: 'call_0', function: { name: 'read', arguments: '{}' } }),
    ]],
  ])('rejects %s', async (_name, frames) => {
    const result = await run([sseStep(frames.join('') + finish('tool_calls') + DONE)], {}, TOOLS);
    expectStreamError(result, GatewayStreamErrorId.TOOL_CALL_ID_CONFLICT);
  });

  it('accepts a provider that repeats the same id on every delta of one slot', async () => {
    const result = await run([sseStep(
      tool({ index: 0, id: 'same', function: { name: 'read', arguments: '{"path":' } })
      + tool({ index: 0, id: 'same', function: { arguments: '"a.txt"}' } }, 'tool_calls') + DONE,
    )], {}, TOOLS);
    expect(result.response?.toolCalls).toEqual([{ id: 'same', name: 'read', arguments: '{"path":"a.txt"}' }]);
  });

  it('keeps the unambiguous single-slot compatibility for deltas without index', async () => {
    const result = await run([sseStep(
      tool({ id: 'solo', function: { name: 'read', arguments: '{"path":' } })
      + tool({ function: { arguments: '"a.txt"}' } }, 'tool_calls') + DONE,
    )], {}, TOOLS);
    expect(result.response?.toolCalls).toEqual([{ id: 'solo', name: 'read', arguments: '{"path":"a.txt"}' }]);
  });

  it.each([
    ['several items without index in one frame', frame({ choices: [{ delta: { tool_calls: [
      { id: 'x', function: { name: 'read', arguments: '{}' } },
      { id: 'y', function: { name: 'read', arguments: '{}' } },
    ] } }] })],
    ['a missing index after a second slot exists',
      tool({ index: 1, id: 'x', function: { name: 'read', arguments: '{}' } })
      + tool({ function: { arguments: '{}' } })],
    ['a non-object item next to a valid one', frame({ choices: [{ delta: { tool_calls: [
      { index: 0, id: 'ok', function: { name: 'read', arguments: '{}' } }, 'oops',
    ] } }] })],
    ['non-string arguments', tool({ index: 0, id: 'obj', function: { name: 'read', arguments: { path: 'a' } } })],
    ['tool_calls that is not an array', frame({ choices: [{ delta: { tool_calls: { index: 0 } } }] })],
    ['tool_calls: {} after a valid delta', tool(validRead) + frame({ choices: [{ delta: { tool_calls: {} } }] })],
    ['tool_calls: 5 after a valid delta', tool(validRead) + frame({ choices: [{ delta: { tool_calls: 5 } }] })],
    ['tool_calls: "x" after a valid delta', tool(validRead) + frame({ choices: [{ delta: { tool_calls: 'x' } }] })],
    ['a null item', tool(validRead) + frame({ choices: [{ delta: { tool_calls: [null] } }] })],
    ['a null item next to a valid one', frame({ choices: [{ delta: { tool_calls: [validRead, null] } }] })],
    ['index: null after a second slot exists', tool(validRead)
      + tool({ ...validRead, index: 1, id: 'b' }) + tool({ index: null, function: { arguments: '' } })],
    ['several items with index: null in one frame', frame({ choices: [{ delta: { tool_calls: [
      { ...validRead, index: null }, { ...validRead, index: null, id: 'b' },
    ] } }] })],
    ['a numeric id', tool({ ...validRead, id: 5 })],
    ['a numeric name', tool({ ...validRead, function: { name: 5, arguments: '{}' } })],
    ['a string index', tool({ ...validRead, index: '0' })],
    ['a string function', tool({ ...validRead, function: 'read' })],
    ['type other than function', tool({ ...validRead, type: 'custom' })],
  ])('rejects %s instead of filtering to an executable subset', async (_name, body) => {
    const result = await run([sseStep(body + finish('tool_calls') + DONE)], {}, TOOLS);
    expectStreamError(result, GatewayStreamErrorId.TOOL_CALL_INVALID);
    expect(result.requests).toBe(1);
  });
});

describe('ADR-0419 explicit null placeholders count as absent fields', () => {
  const validRead = { index: 0, id: 'a', type: 'function', function: { name: 'read', arguments: '{"path":"a.txt"}' } };
  const readCall = [{ id: 'a', name: 'read', arguments: '{"path":"a.txt"}' }];

  it.each([
    ['delta.tool_calls: null in the finishing frame', tool(validRead)
      + frame({ choices: [{ delta: { tool_calls: null }, finish_reason: 'tool_calls' }] })],
    ['delta.tool_calls omitted in the finishing frame', tool(validRead) + finish('tool_calls')],
    ['arguments: null in a later frame', tool(validRead) + tool({ index: 0, function: { arguments: null } }) + finish('tool_calls')],
    ['arguments: null in the same frame', frame({ choices: [{ delta: { tool_calls: [
      validRead, { index: 0, function: { arguments: null } },
    ] } }] }) + finish('tool_calls')],
    ['name and arguments both null in a later frame', tool(validRead)
      + tool({ index: 0, id: 'a', function: { name: null, arguments: null } }) + finish('tool_calls')],
    ['function: null', tool(validRead) + tool({ index: 0, function: null }) + finish('tool_calls')],
    ['index: null while only slot 0 exists', tool(validRead) + tool({ index: null, function: { arguments: '' } }) + finish('tool_calls')],
    ['id: null', tool(validRead) + tool({ index: 0, id: null }) + finish('tool_calls')],
    ['name: null', tool(validRead) + tool({ index: 0, function: { name: null } }) + finish('tool_calls')],
    ['type: null', tool({ ...validRead, type: null }) + finish('tool_calls')],
  ])('accepts %s and keeps the call exactly as streamed', async (_name, body) => {
    const result = await run([sseStep(body + DONE)], {}, TOOLS);
    expect(result.error).toBeUndefined();
    expect(result.response?.finishReason).toBe(FinishReason.TOOL_CALLS);
    expect(result.response?.toolCalls).toEqual(readCall);
    expect(result.requests).toBe(1);
  });

  // SGLang v0.4.6 adapter.py：model_dump_json() 未开 exclude_none，ToolCall 无 index，续块 name 为 null。
  const sglang = (delta: Record<string, unknown>, finishReason: string | null = null): string => frame({
    id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', usage: null,
    choices: [{ index: 0, delta: { role: null, content: null, reasoning_content: null, tool_calls: null, ...delta },
      logprobs: null, finish_reason: finishReason, matched_stop: null }],
  });
  // LMDeploy v0.7.3：model_dump_json() 未开 exclude_none，tool_calls 缺省为 []，name/arguments 可为 null。
  const lmdeploy = (delta: Record<string, unknown>, finishReason: string | null = null): string => frame({
    id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', usage: null,
    choices: [{ index: 0, delta: { role: 'assistant', content: null, reasoning_content: null, tool_calls: [], ...delta },
      logprobs: null, finish_reason: finishReason }],
  });

  it('accepts an SGLang 0.4.x text stream that carries tool_calls: null on every delta', async () => {
    const result = await run([sseStep(sglang({ role: 'assistant', content: '' }) + sglang({ content: 'hello ' })
      + sglang({ content: 'world' }) + sglang({}, 'stop') + DONE)]);
    expect(result.error).toBeUndefined();
    expect(result.response).toMatchObject({ content: 'hello world', finishReason: FinishReason.STOP });
    expect(result.chunks.join('')).toBe('hello world');
  });

  it.each([
    ['SGLang 0.4.x', sglang({ role: 'assistant', content: '' })
      + sglang({ tool_calls: [{ id: '0', type: 'function', function: { name: 'read', arguments: '' } }] })
      + sglang({ tool_calls: [{ id: '0', type: 'function', function: { name: null, arguments: '{"path":' } }] })
      + sglang({ tool_calls: [{ id: '0', type: 'function', function: { name: null, arguments: '"a.txt"}' } }] })
      + sglang({}, 'tool_calls'), '0'],
    ['LMDeploy 0.7.x', lmdeploy({ content: '' })
      + lmdeploy({ tool_calls: [{ id: 'chatcmpl-tool-k', type: 'function', index: 0, function: { name: 'read', arguments: null } }] })
      + lmdeploy({ tool_calls: [{ id: 'chatcmpl-tool-k', type: 'function', index: 0, function: { name: null, arguments: '{"path":' } }] })
      + lmdeploy({ tool_calls: [{ id: 'chatcmpl-tool-k', type: 'function', index: 0, function: { name: null, arguments: '"a.txt"}' } }] })
      + lmdeploy({}, 'tool_calls'), 'chatcmpl-tool-k'],
  ])('accepts a %s tool stream with null placeholders', async (_name, body, id) => {
    const result = await run([sseStep(body + DONE)], {}, TOOLS);
    expect(result.error).toBeUndefined();
    expect(result.response?.toolCalls).toEqual([{ id, name: 'read', arguments: '{"path":"a.txt"}' }]);
    expect(result.requests).toBe(1);
  });
});

describe('ADR-0418 HTTP 200 error frames and terminal framing', () => {
  it.each([
    ['without choices', frame({ error: { message: SECRET, type: 'server_error', code: 'internal_error' } })],
    ['next to choices', frame({ error: { message: SECRET, code: 503 }, choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] })],
    ['as object=error', frame({ object: 'error', message: SECRET, type: 'BadRequestError', code: 400 })],
    ['after partial content followed by stop', content('partial ') + frame({ error: { message: SECRET } }) + finish('stop')],
    ['with an unsafe code token', frame({ error: { message: 'x', code: `${SECRET} <b>` } })],
  ])('rejects an error frame %s without echoing its body or retrying', async (_name, body) => {
    const result = await run([sseStep(body + DONE), sseStep(content('retried', 'stop') + DONE)]);
    expectStreamError(result, GatewayStreamErrorId.PROVIDER_ERROR_FRAME);
    expect(result.requests).toBe(1);
    expect(result.error.message).not.toMatch(/status\s*[:=]?\s*\d{3}/i);
  });

  const API_KEY = 'sk-SENTINEL-0418-gateway-abcdefghijklmnop';
  it.each([
    ['status:413 code after visible content', content('once ') + frame({ error: { code: 'status:413' } })],
    ['status:413 code after a tool delta', tool({ index: 0, id: 'w', function: { name: 'read', arguments: '{' } }) + frame({ error: { code: 'status:413' } })],
    ['context_length_exceeded with status:400', content('once ') + frame({ error: { type: 'context_length_exceeded', code: 'status:400' } })],
    ['the API key as code', frame({ error: { code: API_KEY } })],
    ['the API key as type', frame({ error: { type: API_KEY } })],
    ['the API key in the message', frame({ error: { message: `rejected ${API_KEY}`, type: 'invalid_request_error' } })],
  ])('reports one fixed message for an error frame with %s', async (_name, body) => {
    const result = await run([sseStep(body + DONE), sseStep(content('again', 'stop') + DONE)], { apiKey: API_KEY }, TOOLS);
    expectStreamError(result, GatewayStreamErrorId.PROVIDER_ERROR_FRAME);
    expect(result.error.message).toBe('Gateway stream returned an in-band provider error frame [A9_GW_PROVIDER_ERROR_FRAME]');
    for (const text of [result.error.message, String(result.error.stack), JSON.stringify(result.error)]) {
      expect(text).not.toContain(API_KEY);
      // 不含会被 Core 当作输入溢出、触发折半重发的标记。
      expect(text).not.toMatch(/status[\s:=]*\d{3}|context[_ -]?length|maximum context|too many tokens/i);
    }
    expect(result.requests).toBe(1);
    expect(result.chunks.join('')).not.toContain('again');
  });

  it('rejects frames after [DONE]', async () => {
    const result = await run([sseStep(content('ok', 'stop') + DONE + content('late'))]);
    expect(result.error).toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED, message: 'Gateway stream emitted data after DONE' });
  });
});

describe('ADR-0418 single-request retry ownership', () => {
  /** 发出 body 后用 TCP RST 断开：客户端收到 ECONNRESET（历史上会被当作可重试网络错误）。 */
  const resetAfter = (body: string): Step => async (res, req) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    await writeBytewise(res, body);
    await new Promise((resolve) => setTimeout(resolve, 30));
    resetSocket(req.socket);
  };
  const success = sseStep(content('again', 'stop') + DONE);

  it.each([
    ['visible content', content('once ')],
    ['a tool delta', tool({ index: 0, id: 'w1', function: { name: 'write', arguments: '{"a"' } })],
  ])('does not transparently retry after %s was delivered', async (_name, body) => {
    const result = await run([resetAfter(body), success], {}, TOOLS);
    expect(result.response).toBeUndefined();
    expect(result.error).toMatchObject({ outputCommitted: true });
    expect(result.requests).toBe(1);
    expect(result.chunks.join('')).not.toContain('again');
  });

  it('still retries when only hidden reasoning was received', async () => {
    const result = await run([resetAfter(frame({ choices: [{ delta: { reasoning_content: SECRET } }] })), success]);
    expect(result.response?.content).toBe('again');
    expect(result.chunks.join('')).toBe('again');
    expect(result.requests).toBe(2);
    expectNoSecret(result);
  });

  it('still retries a reset before any output', async () => {
    const result = await run([(_res, req) => { resetSocket(req.socket); }, success]);
    expect(result.response?.content).toBe('again');
    expect(result.requests).toBe(2);
  });

  it('fails a mid-stream close after content without duplicating the delivered text', async () => {
    const result = await run([async (res, req) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      await writeBytewise(res, content('半截'));
      await new Promise((resolve) => setTimeout(resolve, 30));
      req.socket.destroy();
    }, success]);
    expect(result.response).toBeUndefined();
    expect(result.error.code).toBe(ErrorCode.STREAM_INTERRUPTED);
    expect(result.chunks.join('')).toBe('半截');
    expect(result.requests).toBe(1);
  });

  it('drops include_usage once when the server rejects it with 400, sharing the same call', async () => {
    const result = await run([
      (res) => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"unknown field stream_options"}}'); },
      sseStep(content('usage-free', 'stop') + DONE),
    ]);
    expect(result.response?.content).toBe('usage-free');
    expect(result.chunks.join('')).toBe('usage-free');
    expect(result.requests).toBe(2);
    expect(result.bodies[0].stream_options).toEqual({ include_usage: true });
    expect(result.bodies[1].stream_options).toBeUndefined();
  });

  it('retries 429 before any output and delivers the answer once', async () => {
    const result = await run([
      (res) => { res.writeHead(429); res.end('rate limit'); },
      sseStep(content('after 429', 'stop') + DONE),
    ]);
    expect(result.response?.content).toBe('after 429');
    expect(result.chunks.join('')).toBe('after 429');
    expect(result.requests).toBe(2);
  });

  it('never retries authentication failures', async () => {
    const result = await run([(res) => { res.writeHead(401); res.end('{"error":"bad key"}'); }, success]);
    expect(result.error).toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
    expect(result.requests).toBe(1);
  });

  it('stops on cancellation after visible content without retrying', async () => {
    const controller = new AbortController();
    const result = await run([async (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      await writeBytewise(res, content('partial'));
      setTimeout(() => controller.abort(), 20);
    }, success], {}, {}, controller.signal);
    expect(result.error).toMatchObject({ code: ErrorCode.REQUEST_CANCELLED });
    expect(result.requests).toBe(1);
  });

  it('never retries a TLS certificate failure', async () => {
    let dir: string | undefined;
    let server: https.Server | undefined;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-0418-tls-'));
      const keyPath = path.join(dir, 'key.pem');
      const certPath = path.join(dir, 'cert.pem');
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', keyPath,
        '-out', certPath, '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
      let handshakes = 0;
      server = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, (_req, res) => res.end());
      server.on('tlsClientError', () => { handshakes += 1; });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const provider = new OpenAICompatibleProvider({
        baseUrl: `https://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1`, model: 'm', retryConfig: RETRY,
      });
      await expect(provider.sendStreamRequest({ id: 'tls', messages: [{ role: 'user', content: 'x' }] }, () => undefined))
        .rejects.toMatchObject({ message: expect.stringMatching(/DEPTH_ZERO_SELF_SIGNED_CERT/) });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(handshakes).toBe(1);
    } finally {
      if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the 1,024-token probe budget and sends no max_tokens on ordinary calls', async () => {
    const fixture = await startFixture([
      sseStep(tool({ index: 0, id: 'p', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } }, 'tool_calls') + DONE),
      sseStep(content('plain', 'stop') + DONE),
    ]);
    try {
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.url, model: 'm' });
      await expect(provider.probeCapability()).resolves.toMatchObject({ ok: true, hasToolCalling: true });
      await provider.sendStreamRequest({ id: 'plain', messages: [{ role: 'user', content: 'x' }] }, () => undefined);
      expect(fixture.bodies[0].max_tokens).toBe(1024);
      expect(fixture.bodies[1].max_tokens).toBeUndefined();
    } finally {
      await fixture.close();
    }
  });
});
