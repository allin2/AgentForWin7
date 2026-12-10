/**
 * A9-82 Batch 2 / ADR-0404：流式 usage 请求与兼容回退。
 *
 * - 流式请求附带 stream_options.include_usage，并接受 finish_reason 之后的仅 usage 帧；
 * - 服务端以 400/422 点名拒绝该字段时去掉它重发一次（不计入重试），本实例此后不再发送；
 * - 其他 400/422 仍只请求 1 次；取消后不重发。
 */
import * as http from 'http';
import { OpenAICompatibleProvider, FinishReason, ErrorCode } from '../src';

interface Captured { body: any }

function sse(res: http.ServerResponse, obj: unknown): void {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

function startFixture(handler: (res: http.ServerResponse, captured: Captured, index: number) => void) {
  return new Promise<{ baseUrl: string; requests: Captured[]; close: () => Promise<void> }>((resolve) => {
    const requests: Captured[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString('utf8'); });
      req.on('end', () => {
        let parsed: any = {};
        try { parsed = JSON.parse(body); } catch (_e) { /* keep */ }
        const captured = { body: parsed };
        requests.push(captured);
        handler(res, captured, requests.length - 1);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as import('net').AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function streamOk(res: http.ServerResponse, usage?: Record<string, number>): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  sse(res, { choices: [{ delta: { content: '你好' }, finish_reason: null }], usage: null });
  sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: null });
  if (usage) sse(res, { choices: [], usage });
  res.end('data: [DONE]\n\n');
}

const NO_RETRY = { maxRetries: 0, initialDelayMs: 1, maxDelayMs: 1, backoffMultiplier: 1 };
const request = (id: string) => ({ id, model: 'm', messages: [{ role: 'user' as const, content: 'x' }] });

describe('A9-82 / ADR-0404: streaming usage request', () => {
  it('asks for usage and reads the trailing usage-only frame', async () => {
    const fixture = await startFixture((res) => streamOk(res, { prompt_tokens: 1200, completion_tokens: 48, total_tokens: 1248 }));
    try {
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm' });
      const response = await provider.sendStreamRequest(request('usage'), () => {});
      expect(fixture.requests[0].body.stream).toBe(true);
      expect(fixture.requests[0].body.stream_options).toEqual({ include_usage: true });
      expect(response.content).toBe('你好');
      expect(response.finishReason).toBe(FinishReason.STOP);
      expect(response.usageReported).toBe(true);
      expect(response.usage).toEqual({ promptTokens: 1200, completionTokens: 48, totalTokens: 1248 });
    } finally {
      await fixture.close();
    }
  });

  it('reports missing usage honestly when a service ignores the field', async () => {
    const fixture = await startFixture((res) => streamOk(res));
    try {
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm' });
      const response = await provider.sendStreamRequest(request('silent'), () => {});
      expect(response.usageReported).toBe(false);
      expect(fixture.requests).toHaveLength(1);
    } finally {
      await fixture.close();
    }
  });

  it.each([400, 422])('resends once without the field after a named HTTP %i and remembers it', async (status) => {
    const fixture = await startFixture((res, captured) => {
      if (captured.body.stream_options) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: stream_options' } }));
        return;
      }
      streamOk(res);
    });
    try {
      const chunks: string[] = [];
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm', retryConfig: NO_RETRY });
      const first = await provider.sendStreamRequest(request('first'), (chunk) => chunks.push(chunk.content));
      expect(first.content).toBe('你好');
      expect(first.usageReported).toBe(false);
      // The fallback is not a retry: maxRetries 0 still allows it, and chunks arrive once.
      expect(fixture.requests).toHaveLength(2);
      expect(fixture.requests[0].body.stream_options).toEqual({ include_usage: true });
      expect(fixture.requests[1].body).not.toHaveProperty('stream_options');
      expect(chunks.join('')).toBe('你好');

      await provider.sendStreamRequest(request('second'), () => {});
      expect(fixture.requests).toHaveLength(3);
      expect(fixture.requests[2].body).not.toHaveProperty('stream_options');

      // A new instance (reconfiguration) tries the field again.
      const fresh = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm', retryConfig: NO_RETRY });
      await fresh.sendStreamRequest(request('fresh'), () => {});
      expect(fixture.requests[3].body.stream_options).toEqual({ include_usage: true });
      expect(fixture.requests).toHaveLength(5);
    } finally {
      await fixture.close();
    }
  });

  it('surfaces the resend error when the fallback request also fails', async () => {
    const fixture = await startFixture((res, _captured, index) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: index === 0 ? 'stream_options is not supported' : 'assistant tool_calls missing' } }));
    });
    try {
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm',
        retryConfig: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 1, backoffMultiplier: 1 } });
      await expect(provider.sendStreamRequest(request('both'), () => {}))
        .rejects.toThrow(/status 400: .*assistant tool_calls missing/);
      expect(fixture.requests).toHaveLength(2);
    } finally {
      await fixture.close();
    }
  });

  it.each([400, 422])('keeps a single request for an unrelated HTTP %i', async (status) => {
    const fixture = await startFixture((res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid schema for function read' } }));
    });
    try {
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm',
        retryConfig: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 1, backoffMultiplier: 1 } });
      await expect(provider.sendStreamRequest(request('plain'), () => {})).rejects.toThrow(`status ${status}`);
      expect(fixture.requests).toHaveLength(1);
      // The flag is unchanged, so the next request still asks for usage.
      await expect(provider.sendStreamRequest(request('again'), () => {})).rejects.toThrow(`status ${status}`);
      expect(fixture.requests[1].body.stream_options).toEqual({ include_usage: true });
    } finally {
      await fixture.close();
    }
  });

  it('does not treat a named 401/403 or 5xx as an unsupported field', async () => {
    for (const status of [401, 403, 500]) {
      const fixture = await startFixture((res) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'stream_options rejected' } }));
      });
      try {
        const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm', retryConfig: NO_RETRY });
        await expect(provider.sendStreamRequest(request(`s${status}`), () => {})).rejects.toThrow(`status ${status}`);
        expect(fixture.requests).toHaveLength(1);
      } finally {
        await fixture.close();
      }
    }
  });

  it('does not resend after cancellation', async () => {
    const controller = new AbortController();
    const fixture = await startFixture((res) => {
      controller.abort();
      setTimeout(() => {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'stream_options is not supported' } }));
      }, 20);
    });
    try {
      const provider = new OpenAICompatibleProvider({ baseUrl: fixture.baseUrl, model: 'm', retryConfig: NO_RETRY });
      await expect(provider.sendStreamRequest(request('cancel'), () => {}, { signal: controller.signal }))
        .rejects.toMatchObject({ code: ErrorCode.REQUEST_CANCELLED });
      await new Promise((done) => setTimeout(done, 60));
      expect(fixture.requests).toHaveLength(1);
    } finally {
      await fixture.close();
    }
  });
});
