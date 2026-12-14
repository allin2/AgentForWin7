import * as http from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { ErrorCode, FinishReason, OpenAICompatibleProvider, OpenAIProviderConfig } from '../src';
import { A9AgentLoop, PermissionMode } from '../../core/src';
import { A9WorkspaceService } from '../../workspace/src';
import { TrustedShellRunner, createTrustedShellLoopAdapter } from '../../runner/src';

function sse(res: http.ServerResponse, value: unknown): void {
  res.write(`data: ${JSON.stringify(value)}\n\n`);
}

async function fixture(write: (res: http.ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    write(res);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function coreLoopFixture(write: (res: http.ServerResponse, requestCount: number) => void): Promise<{
  url: string;
  requests: number;
  close: () => Promise<void>;
  getRequests: () => number;
}> {
  let requests = 0;
  const server = http.createServer((_req, res) => {
    requests += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    write(res, requests);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    getRequests: () => requests,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function makeRealCoreLoop(
  baseUrl: string,
  workspaceRoot: string,
  options: { provider?: Partial<OpenAIProviderConfig>; onEvent?: (event: any) => void } = {},
): Promise<A9AgentLoop> {
  const provider = new OpenAICompatibleProvider({ baseUrl, model: 'm', ...options.provider });
  const runner = new TrustedShellRunner();
  const workspaceService = new A9WorkspaceService(workspaceRoot);
  if (fs.existsSync(path.join(workspaceRoot, 'note.txt'))) {
    await workspaceService.read('note.txt', { encoding: 'utf-8' });
  }
  return new A9AgentLoop({
    workspaceRoot,
    provider,
    workspaceService,
    runner: createTrustedShellLoopAdapter(runner),
    permissionMode: PermissionMode.FULL_ACCESS,
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
}

function request(url: string, tools = false) {
  return new OpenAICompatibleProvider({ baseUrl: url, model: 'm' }).sendStreamRequest(
    {
      id: 'a9-29',
      model: 'm',
      messages: [{ role: 'user', content: 'test' }],
      ...(tools ? { tools: [{ name: 'read', description: 'read', parameters: {} }] } : {}),
    },
    () => {},
  );
}

describe('A9-29 Provider response completeness', () => {
  it('accepts tool_calls with an explicit finish and DONE', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      res.write('data: [DONE]\n\n');
    });
    try {
      const response = await request(f.url, true);
      expect(response.finishReason).toBe(FinishReason.TOOL_CALLS);
      expect(response.toolCalls?.[0].id).toBe('c1');
    } finally { await f.close(); }
  });

  it('accepts tool_calls with an explicit finish and normal EOF without DONE', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
    });
    try {
      const response = await request(f.url, true);
      expect(response.finishReason).toBe(FinishReason.TOOL_CALLS);
      expect(response.toolCalls).toHaveLength(1);
    } finally { await f.close(); }
  });

  it.each([
    ['only DONE', (res: http.ServerResponse) => res.write('data: [DONE]\n\n')],
    ['no finish reason', (res: http.ServerResponse) => sse(res, { choices: [{ delta: { content: 'partial' } }] })],
    ['empty stream', (_res: http.ServerResponse) => {}],
  ])('rejects %s without a complete response contract', async (_name, write) => {
    const f = await fixture(write);
    try {
      await expect(request(f.url)).rejects.toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED });
    } finally { await f.close(); }
  });

  it('rejects stop plus non-empty tool calls instead of executing them', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{}' } }] }, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
    });
    try {
      await expect(request(f.url, true)).rejects.toThrow(/tool calls with stop/);
    } finally { await f.close(); }
  });

  it('rejects data emitted after DONE', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      sse(res, { choices: [{ delta: { content: 'late' }, finish_reason: 'stop' }] });
    });
    try {
      await expect(request(f.url)).rejects.toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED });
    } finally { await f.close(); }
  });

  it('rejects conflicting finish reasons', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { content: 'partial' }, finish_reason: 'stop' }] });
      sse(res, { choices: [{ delta: {}, finish_reason: 'length' }] });
      res.write('data: [DONE]\n\n');
    });
    try {
      await expect(request(f.url)).rejects.toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED });
    } finally { await f.close(); }
  });

  it('rejects tool deltas appended after a tool_calls finish frame', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'late', function: { name: 'edit', arguments: '{}' } }] } }] });
    });
    try {
      await expect(request(f.url, true)).rejects.toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED });
    } finally { await f.close(); }
  });

  it('does not map legacy function_call finish to executable tool_calls', async () => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'legacy-tool', function: { name: 'edit', arguments: '{}' } }] }, finish_reason: 'function_call' }] });
      res.write('data: [DONE]\n\n');
    });
    try {
      await expect(request(f.url, true)).rejects.toMatchObject({ code: ErrorCode.STREAM_INTERRUPTED });
    } finally { await f.close(); }
  });

  it.each(['length', 'content_filter'])('preserves %s and discards incomplete tool calls', async (finishReason) => {
    const f = await fixture((res) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{}' } }] }, finish_reason: finishReason }] });
      res.write('data: [DONE]\n\n');
    });
    try {
      const response = await request(f.url, true);
      expect(response.finishReason).toBe(finishReason);
      expect(response.toolCalls).toBeUndefined();
    } finally { await f.close(); }
  });
});

describe('A9-29 Gateway to real Core execution boundary', () => {
  it.each(['tool_calls', 'missing', 'length', 'content_filter', 'stop', 'after_finish', 'after_done'])
    ('real workspace applies only the complete tool_calls response (%s)', async (scenario) => {
      const f = await coreLoopFixture((res, requestCount) => {
        if (requestCount > 1) {
          sse(res, { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] });
          res.write('data: [DONE]\n\n');
          return;
        }
        const edit = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'edit-1', function: { name: 'edit',
          arguments: '{"path":"note.txt","old_text":"original","new_text":"changed"}' } }] },
          ...(scenario === 'missing' ? {} : { finish_reason: ['length', 'content_filter', 'stop'].includes(scenario) ? scenario : 'tool_calls' }) }] };
        if (scenario === 'after_finish') sse(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
        if (scenario === 'after_done') res.write('data: [DONE]\n\n');
        sse(res, edit);
      });
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-edit-'));
      const target = path.join(workspace, 'note.txt');
      fs.writeFileSync(target, 'original', 'utf8');
      try {
        const loop = await makeRealCoreLoop(f.url, workspace);
        const result = await loop.runTurn('edit note');
        const complete = scenario === 'tool_calls';
        expect(result.outcome).toBe(complete ? 'completed_with_warnings' : 'failed');
        expect(fs.readFileSync(target, 'utf8')).toBe(complete ? 'changed' : 'original');
        expect(result.toolCallsExecuted).toBe(complete ? 1 : 0);
        expect(f.getRequests()).toBe(complete ? 2 : 1);
      } finally {
        await f.close();
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    });

  it('completes a no-tool control with one provider request', async () => {
    const f = await coreLoopFixture((res) => {
      sse(res, { choices: [{ delta: { content: 'control complete' }, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
    });
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-control-'));
    try {
      const result = await (await makeRealCoreLoop(f.url, workspace)).runTurn('answer without tools');
      expect(result.finalMessage).toContain('control complete');
      expect(f.getRequests()).toBe(1);
    } finally {
      await f.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each([
    ['reasoning-only stop', 'A9_GW_REASONING_ONLY_COMPLETION', (res: http.ServerResponse) => {
      sse(res, { choices: [{ delta: { reasoning_content: 'private plan: edit note.txt' } }] });
      sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
    }],
    ['whitespace-only stop', 'A9_GW_EMPTY_COMPLETION', (res: http.ServerResponse) => {
      sse(res, { choices: [{ delta: { content: '\n \n' }, finish_reason: 'stop' }] });
    }],
    ['HTTP 200 error frame then stop', 'A9_GW_PROVIDER_ERROR_FRAME', (res: http.ServerResponse) => {
      sse(res, { error: { message: 'private upstream detail', type: 'server_error' } });
      sse(res, { choices: [{ delta: { content: 'looks fine' }, finish_reason: 'stop' }] });
    }],
    ['same-slot tool id change', 'A9_GW_TOOL_CALL_ID_CONFLICT', (res: http.ServerResponse) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'edit',
        arguments: '{"path":"note.txt","old_text":"original","new_text":"changed"}' } }] } }] });
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'b' }] }, finish_reason: 'tool_calls' }] });
    }],
  ])('ADR-0418: real Core fails the turn for %s instead of reporting a completed task', async (_name, id, write) => {
    const f = await coreLoopFixture((res) => {
      write(res);
      res.write('data: [DONE]\n\n');
    });
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-adr-0418-'));
    const target = path.join(workspace, 'note.txt');
    fs.writeFileSync(target, 'original', 'utf8');
    try {
      const result = await (await makeRealCoreLoop(f.url, workspace)).runTurn('edit note');
      expect(result.outcome).toBe('failed');
      expect(result.finalMessage).toContain(`[${id}]`);
      expect(result.finalMessage).not.toContain('Task complete.');
      expect(result.finalMessage).not.toMatch(/private/);
      expect(result.toolCallsExecuted).toBe(0);
      expect(fs.readFileSync(target, 'utf8')).toBe('original');
      expect(f.getRequests()).toBe(1);
    } finally {
      await f.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  describe('ADR-0418 review round 1: real Core rejects ambiguous streams without side effects', () => {
    const KEY = 'sk-SENTINEL-0418-core-abcdefghijklmnop';
    const EDIT_ARGS = '{"path":"note.txt","old_text":"original","new_text":"changed"}';
    const edit = (extra: Record<string, unknown> = {}) =>
      ({ index: 0, id: 'a', type: 'function', function: { name: 'edit', arguments: EDIT_ARGS }, ...extra });
    const toolFrame = (res: http.ServerResponse, items: unknown[], finish: string | null = null) =>
      sse(res, { choices: [{ delta: { tool_calls: items }, finish_reason: finish }] });
    const textFrame = (res: http.ServerResponse, text: string, finish: string | null = null) =>
      sse(res, { choices: [{ delta: { content: text }, finish_reason: finish }] });
    const endFrame = (res: http.ServerResponse, reason: string) => sse(res, { choices: [{ delta: {}, finish_reason: reason }] });
    const strip = { literalThinkPrefix: 'strip' as const };

    type Scenario = [string, string, (res: http.ServerResponse) => void, Partial<OpenAIProviderConfig>?];
    const scenarios: Scenario[] = [
      ['a second frame with tool_calls: {}', 'A9_GW_TOOL_CALL_INVALID', (res) => {
        toolFrame(res, [edit()]); sse(res, { choices: [{ delta: { tool_calls: {} }, finish_reason: 'tool_calls' }] });
      }],
      ['a null tool_calls item', 'A9_GW_TOOL_CALL_INVALID', (res) => {
        toolFrame(res, [edit()]); toolFrame(res, [null]); endFrame(res, 'tool_calls');
      }],
      ['index: null after a second slot exists', 'A9_GW_TOOL_CALL_INVALID', (res) => {
        toolFrame(res, [edit()]); toolFrame(res, [edit({ index: 1, id: 'b' })]);
        toolFrame(res, [{ index: null, function: { arguments: '' } }]); endFrame(res, 'tool_calls');
      }],
      ['several items with index: null in one frame', 'A9_GW_TOOL_CALL_INVALID', (res) => {
        toolFrame(res, [edit({ index: null }), edit({ index: null, id: 'b' })]); endFrame(res, 'tool_calls');
      }],
      ['a numeric tool call id', 'A9_GW_TOOL_CALL_INVALID', (res) => { toolFrame(res, [edit({ id: 5 })]); endFrame(res, 'tool_calls'); }],
      ['type: custom', 'A9_GW_TOOL_CALL_INVALID', (res) => { toolFrame(res, [edit({ type: 'custom' })]); endFrame(res, 'tool_calls'); }],
      ['error code status:413 after visible content', 'A9_GW_PROVIDER_ERROR_FRAME', (res) => {
        textFrame(res, 'once '); sse(res, { error: { code: 'status:413' } });
      }],
      ['error code status:413 after a tool delta', 'A9_GW_PROVIDER_ERROR_FRAME', (res) => {
        toolFrame(res, [edit()]); sse(res, { error: { code: 'status:413' } });
      }],
      ['context_length_exceeded / status:400 after visible content', 'A9_GW_PROVIDER_ERROR_FRAME', (res) => {
        textFrame(res, 'once '); sse(res, { error: { type: 'context_length_exceeded', code: 'status:400' } });
      }],
      ['the API key in error.code', 'A9_GW_PROVIDER_ERROR_FRAME', (res) => { sse(res, { error: { code: KEY } }); }, { apiKey: KEY }],
      ['the API key in error.type', 'A9_GW_PROVIDER_ERROR_FRAME', (res) => { sse(res, { error: { type: KEY } }); }, { apiKey: KEY }],
      ['the API key in error.message', 'A9_GW_PROVIDER_ERROR_FRAME', (res) => {
        sse(res, { error: { message: `rejected ${KEY}`, code: KEY, type: KEY } });
      }, { apiKey: KEY }],
      ['U+3000 before a hidden-only answer', 'A9_GW_REASONING_ONLY_COMPLETION', (res) => {
        textFrame(res, '\u3000<think>mock</think>', 'stop');
      }, strip],
      ['U+FEFF before a hidden-only answer', 'A9_GW_REASONING_ONLY_COMPLETION', (res) => {
        for (const char of Array.from('\uFEFF<think>mock</think>')) textFrame(res, char);
        endFrame(res, 'stop');
      }, strip],
      ['NBSP between two hidden blocks', 'A9_GW_THINK_PROTOCOL', (res) => {
        textFrame(res, '<think>a</think>\u00A0<think>mock</think>', 'stop');
      }, strip],
      ['a tool call in the frame that closes the hidden block', 'A9_GW_THINK_PROTOCOL', (res) => {
        textFrame(res, '<think>plan');
        sse(res, { choices: [{ delta: { content: 'mock</think>', tool_calls: [edit()] }, finish_reason: null }] });
        endFrame(res, 'tool_calls');
      }, strip],
      ['an unclosed hidden block before DONE', 'A9_GW_THINK_PROTOCOL', (res) => { textFrame(res, '<think>mock'); }, strip],
    ];

    it.each(scenarios)('%s', async (_name, id, write, providerConfig = {}) => {
      const f = await coreLoopFixture((res, requestCount) => {
        if (requestCount > 1) {
          sse(res, { choices: [{ delta: { content: 'again' }, finish_reason: 'stop' }] });
        } else {
          write(res);
        }
        res.write('data: [DONE]\n\n');
      });
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-adr-0418-r1-'));
      const target = path.join(workspace, 'note.txt');
      fs.writeFileSync(target, 'original', 'utf8');
      const chunks: string[] = [];
      const failures: unknown[] = [];
      try {
        const loop = await makeRealCoreLoop(f.url, workspace, {
          provider: providerConfig,
          onEvent: (event) => {
            if (event.type === 'model_chunk') chunks.push(event.data.content);
            if (event.type === 'turn_failed') failures.push(event.data);
          },
        });
        const result = await loop.runTurn('edit note');
        expect(result.outcome).toBe('failed');
        expect(result.finalMessage).toContain(`[${id}]`);
        expect(result.toolCallsExecuted).toBe(0);
        expect(fs.readFileSync(target, 'utf8')).toBe('original');
        expect(f.getRequests()).toBe(1);
        expect(chunks.join('')).not.toContain('again');
        expect(failures).toHaveLength(1);
        const surfaced = [result.finalMessage, JSON.stringify(failures), chunks.join('')].join('\n');
        expect(surfaced).not.toContain(KEY);
        expect(surfaced).not.toContain('mock');
        expect(surfaced).not.toMatch(/status[\s:=]*\d{3}|context[_ -]?length/i);
      } finally {
        await f.close();
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    });

    it('still executes a tool call sent in the frame after the hidden block closes', async () => {
      const f = await coreLoopFixture((res, requestCount) => {
        if (requestCount > 1) {
          sse(res, { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] });
        } else {
          textFrame(res, '<think>plan</think>');
          toolFrame(res, [edit()]);
          endFrame(res, 'tool_calls');
        }
        res.write('data: [DONE]\n\n');
      });
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-adr-0418-r1-ok-'));
      const target = path.join(workspace, 'note.txt');
      fs.writeFileSync(target, 'original', 'utf8');
      try {
        const result = await (await makeRealCoreLoop(f.url, workspace, { provider: strip })).runTurn('edit note');
        expect(result.toolCallsExecuted).toBe(1);
        expect(fs.readFileSync(target, 'utf8')).toBe('changed');
        expect(f.getRequests()).toBe(2);
      } finally {
        await f.close();
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    });

    describe('ADR-0419: explicit null placeholders run the streamed call exactly once', () => {
      const HEAD_ARGS = EDIT_ARGS.slice(0, 20);
      const TAIL_ARGS = EDIT_ARGS.slice(20);
      // SGLang v0.4.6、LMDeploy v0.7.3 未开 exclude_none 时的真实帧形状。
      const sglang = (res: http.ServerResponse, delta: Record<string, unknown>, finish: string | null = null) => sse(res, {
        id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', usage: null,
        choices: [{ index: 0, delta: { role: null, content: null, reasoning_content: null, tool_calls: null, ...delta },
          logprobs: null, finish_reason: finish, matched_stop: null }],
      });
      const lmdeploy = (res: http.ServerResponse, delta: Record<string, unknown>, finish: string | null = null) => sse(res, {
        id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', usage: null,
        choices: [{ index: 0, delta: { role: 'assistant', content: null, reasoning_content: null, tool_calls: [], ...delta },
          logprobs: null, finish_reason: finish }],
      });
      const controls: Array<[string, (res: http.ServerResponse) => void]> = [
        ['a second frame with tool_calls: null', (res) => {
          toolFrame(res, [edit()]); sse(res, { choices: [{ delta: { tool_calls: null }, finish_reason: 'tool_calls' }] });
        }],
        ['a second frame that omits tool_calls', (res) => {
          toolFrame(res, [edit()]); sse(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
        }],
        ['arguments: null in a later frame', (res) => {
          toolFrame(res, [edit()]); toolFrame(res, [{ index: 0, function: { arguments: null } }]); endFrame(res, 'tool_calls');
        }],
        ['arguments: null in the same frame', (res) => {
          toolFrame(res, [edit(), { index: 0, function: { arguments: null } }]); endFrame(res, 'tool_calls');
        }],
        ['function: null', (res) => {
          toolFrame(res, [edit()]); toolFrame(res, [{ index: 0, function: null }]); endFrame(res, 'tool_calls');
        }],
        ['index: null while only slot 0 exists', (res) => {
          toolFrame(res, [edit()]); toolFrame(res, [{ index: null, function: { arguments: '' } }]); endFrame(res, 'tool_calls');
        }],
        ['id: null', (res) => {
          toolFrame(res, [edit()]); toolFrame(res, [{ index: 0, id: null }]); endFrame(res, 'tool_calls');
        }],
        ['name: null', (res) => {
          toolFrame(res, [edit()]); toolFrame(res, [{ index: 0, function: { name: null } }]); endFrame(res, 'tool_calls');
        }],
        ['type: null', (res) => { toolFrame(res, [edit({ type: null })]); endFrame(res, 'tool_calls'); }],
        ['an SGLang 0.4.x tool stream', (res) => {
          sglang(res, { role: 'assistant', content: '' });
          sglang(res, { tool_calls: [{ id: '0', type: 'function', function: { name: 'edit', arguments: '' } }] });
          sglang(res, { tool_calls: [{ id: '0', type: 'function', function: { name: null, arguments: HEAD_ARGS } }] });
          sglang(res, { tool_calls: [{ id: '0', type: 'function', function: { name: null, arguments: TAIL_ARGS } }] });
          sglang(res, {}, 'tool_calls');
        }],
        ['an LMDeploy 0.7.x tool stream', (res) => {
          lmdeploy(res, { content: '' });
          lmdeploy(res, { tool_calls: [{ id: 'chatcmpl-tool-k', type: 'function', index: 0, function: { name: 'edit', arguments: null } }] });
          lmdeploy(res, { tool_calls: [{ id: 'chatcmpl-tool-k', type: 'function', index: 0, function: { name: null, arguments: HEAD_ARGS } }] });
          lmdeploy(res, { tool_calls: [{ id: 'chatcmpl-tool-k', type: 'function', index: 0, function: { name: null, arguments: TAIL_ARGS } }] });
          lmdeploy(res, {}, 'tool_calls');
        }],
      ];

      it.each(controls)('%s', async (_name, write) => {
        const f = await coreLoopFixture((res, requestCount) => {
          if (requestCount > 1) {
            sse(res, { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] });
          } else {
            write(res);
          }
          res.write('data: [DONE]\n\n');
        });
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-adr-0419-'));
        const target = path.join(workspace, 'note.txt');
        fs.writeFileSync(target, 'original', 'utf8');
        const failures: unknown[] = [];
        try {
          const loop = await makeRealCoreLoop(f.url, workspace, {
            onEvent: (event) => { if (event.type === 'turn_failed') failures.push(event.data); },
          });
          const result = await loop.runTurn('edit note');
          expect(result.outcome).not.toBe('failed');
          expect(result.toolCallsExecuted).toBe(1);
          expect(fs.readFileSync(target, 'utf8')).toBe('changed');
          expect(f.getRequests()).toBe(2);
          expect(failures).toHaveLength(0);
        } finally {
          await f.close();
          fs.rmSync(workspace, { recursive: true, force: true });
        }
      });
    });
  });

  it('does not execute an edit when tool arguments are invalid JSON and does not retry', async () => {
    const f = await coreLoopFixture((res) => {
      sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'bad-edit', function: { name: 'edit', arguments: '{"path":' } }] }, finish_reason: 'tool_calls' }] });
      res.write('data: [DONE]\n\n');
    });
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-29-core-invalid-'));
    const target = path.join(workspace, 'note.txt');
    fs.writeFileSync(target, 'original', 'utf8');
    try {
      await (await makeRealCoreLoop(f.url, workspace)).runTurn('edit note');
      expect(fs.readFileSync(target, 'utf8')).toBe('original');
      expect(f.getRequests()).toBe(1);
    } finally {
      await f.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
