/**
 * A9-82 Batch 2 / ADR-0404：模型用量与生成速度经真实运行时进入快照与事件。
 *
 * 真实 OpenAICompatibleProvider / A9AgentLoop / A9Persistence（dist + better-sqlite3）对接本地 SSE 夹具：
 * - 流式期间快照 liveGeneration 只含数字，结束后清空；
 * - 服务商上报 usage 时 modelUsage.reported 为真，turn_completed.data.usage 带实测字段并随事件落库；
 * - 未上报时只给估算字段；点名拒绝 stream_options 的服务回退后仍正常完成。
 */
/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';

const { createA9AgentRuntime } = require('../../product/a9-agent-runtime') as any;

type Step = {
  tool?: { id: string; name: string; args: unknown };
  chunks?: string[];
  delayMs?: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};

function sse(res: http.ServerResponse, obj: unknown): void {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startModel(script: Step[], options: { rejectStreamOptions?: boolean } = {}) {
  let round = 0;
  const bodies: any[] = [];
  return new Promise<{ baseUrl: string; bodies: any[]; close: () => Promise<void> }>((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString('utf8'); });
      req.on('end', async () => {
        const parsed = JSON.parse(body);
        bodies.push(parsed);
        if (options.rejectStreamOptions && parsed.stream_options) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: stream_options' } }));
          return;
        }
        const step = script[Math.min(round, script.length - 1)];
        round += 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunks = step.chunks || [];
        for (let index = 0; index < chunks.length; index += 1) {
          if (index > 0) await sleep(step.delayMs ?? 0);
          const last = index === chunks.length - 1 && !step.tool;
          sse(res, { choices: [{ delta: { content: chunks[index] }, finish_reason: last ? 'stop' : null }] });
        }
        if (step.tool) {
          sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: step.tool.id, function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] }, finish_reason: 'tool_calls' }] });
        }
        if (step.usage && parsed.stream_options) sse(res, { choices: [], usage: step.usage });
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        bodies,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function openReal(databasePath: string, opts?: { readonly?: boolean }): any {
  return new Database(databasePath, opts?.readonly ? { readonly: true } : {});
}

async function sampleWhile<T>(work: Promise<T>, sample: () => void, everyMs = 25): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  while (!done) {
    sample();
    await sleep(everyMs);
  }
  return result;
}

describe('A9-82 model usage through the runtime (ADR-0404)', () => {
  let root: string;
  let workspaceRoot: string;
  let dataRoot: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-82-usage-'));
    workspaceRoot = path.join(root, 'ws');
    dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'calc.ts'), 'export const add = (a: number, b: number) => a + b;\n');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('streams numeric live generation stats and records reported usage on the turn', async () => {
    const answer = '实现正确，加法返回两数之和，无需修改。'.repeat(4);
    const fixture = await startModel([
      { tool: { id: 'r1', name: 'read', args: { path: 'calc.ts' } },
        usage: { prompt_tokens: 3000, completion_tokens: 18, total_tokens: 3018 } },
      { chunks: [answer.slice(0, 20), answer.slice(20, 50), answer.slice(50)], delayMs: 150,
        usage: { prompt_tokens: 3200, completion_tokens: 60, total_tokens: 3260 } },
    ]);
    let runtime: any;
    try {
      const atToolStart: any[] = [];
      runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, openDatabase: openReal,
        onSnapshotChanged: ({ reason }: { reason: string }) => {
          if (reason === 'event:tool_start') atToolStart.push(runtime.getSnapshot().liveGeneration);
        } });
      runtime.setMode('full_access');
      await runtime.configureProvider({ baseUrl: fixture.baseUrl, model: 'usage-model', apiKey: 'unused-key-000000',
        contextWindowTokens: 64000, skipProbe: true });
      const live: any[] = [];
      const turn: any = await sampleWhile(runtime.submitTurn('check calc'), () => {
        const snapshot = runtime.getSnapshot();
        if (snapshot.liveGeneration) live.push(snapshot.liveGeneration);
      });
      expect(turn.ok).toBe(true);
      expect(fixture.bodies.every((body) => body.stream_options && body.stream_options.include_usage === true)).toBe(true);

      const streaming = live.filter((item) => item.firstChunkAt !== null && item.estimatedTokens > 0);
      expect(streaming.length).toBeGreaterThan(0);
      for (const item of live) {
        expect(Object.keys(item).sort()).toEqual(['estimatedTokens', 'firstChunkAt', 'step', 'turnId', 'updatedAt']);
        if (item.firstChunkAt !== null) expect(item.updatedAt).toBeGreaterThanOrEqual(item.firstChunkAt);
      }
      expect(streaming.some((item) => item.step === 2)).toBe(true);
      // Once the model step has returned (here: a tool starts), the snapshot no longer reports generation.
      expect(atToolStart).toEqual([null]);

      const after = runtime.getSnapshot();
      expect(after.liveGeneration).toBeNull();
      expect(after.modelUsage).toMatchObject({ schemaVersion: 1, step: 2, reported: true, promptTokens: 3200,
        completionTokens: 60, contextWindowTokens: 64000, contextWindowSource: 'configured' });
      expect(typeof after.modelUsage.at).toBe('number');

      const completed = after.timeline.filter((event: any) => event.type === 'turn_completed');
      expect(completed).toHaveLength(1);
      expect(completed[0].data.usage).toMatchObject({ schemaVersion: 1, steps: 2, reportedSteps: 2,
        promptTokens: 3200, completionTokens: 60, outputTokens: 78, contextWindowTokens: 64000 });
      expect(completed[0].data.usage.generationMs).toBeGreaterThan(0);
      const usageText = JSON.stringify(completed[0].data.usage);
      expect(usageText).not.toContain('实现');
      expect(usageText).not.toContain('calc');

      // The summary is persisted with the event: a fresh runtime reads it back.
      await runtime.shutdown();
      runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, openDatabase: openReal });
      const restored = runtime.getSnapshot();
      expect(restored.modelUsage).toBeNull();
      const persisted = runtime.queryEvents({ conversationId: restored.activeConversationId, limit: 200 });
      const restoredCompleted = persisted.events.filter((event: any) => event.eventType === 'turn_completed');
      expect(restoredCompleted).toHaveLength(1);
      expect((restoredCompleted[0].payload as any).data.usage).toEqual(completed[0].data.usage);
    } finally {
      if (runtime) await runtime.shutdown();
      await fixture.close();
    }
  }, 30_000);

  it.each([undefined, { completion_tokens: 7 }, { prompt_tokens: 0, completion_tokens: 7 }])(
    'keeps estimates only for missing or incomplete provider usage (%j)', async (usageFrame) => {
    const fixture = await startModel([{ chunks: ['只给', '正文，', '不给完整用量。'], usage: usageFrame, delayMs: 40 }]);
    let runtime: any;
    try {
      runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, openDatabase: openReal });
      runtime.setMode('full_access');
      await runtime.configureProvider({ baseUrl: fixture.baseUrl, model: 'silent-model', apiKey: 'unused-key-000000', skipProbe: true });
      const turn: any = await runtime.submitTurn('hello');
      expect(turn.ok).toBe(true);
      const snapshot = runtime.getSnapshot();
      expect(snapshot.modelUsage).toMatchObject({ reported: false, contextWindowTokens: 128000, contextWindowSource: 'default' });
      expect(snapshot.modelUsage).not.toHaveProperty('promptTokens');
      const usage = snapshot.timeline.find((event: any) => event.type === 'turn_completed').data.usage;
      expect(usage).toMatchObject({ steps: 1, reportedSteps: 0 });
      expect(usage).not.toHaveProperty('promptTokens');
      expect(usage).not.toHaveProperty('outputTokens');
      expect(usage.estimatedOutputTokens).toBeGreaterThan(0);
    } finally {
      if (runtime) await runtime.shutdown();
      await fixture.close();
    }
  }, 30_000);

  it('counts the same live tokens as the completed estimate across short ASCII and split surrogate chunks', async () => {
    // The final chunk keeps earlier chunks observable while the model is still streaming.
    const fixture = await startModel([{ chunks: ['a', 'b', 'c', 'd', '\ud83d', '\ude42', ''], delayMs: 70 }]);
    let runtime: any;
    try {
      runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, openDatabase: openReal });
      runtime.setMode('read_only');
      await runtime.configureProvider({ baseUrl: fixture.baseUrl, model: 'chunk-size-model', apiKey: 'unused-key-000000', skipProbe: true });
      const observed: number[] = [];
      const result = await sampleWhile<{ ok: boolean }>(runtime.submitTurn('hello'), () => {
        const live = runtime.getSnapshot().liveGeneration;
        if (live) observed.push(live.estimatedTokens);
      });
      expect(result.ok).toBe(true);
      expect(Math.max(...observed)).toBe(2);
      expect(runtime.getSnapshot().modelUsage.estimatedOutputTokens).toBe(2);
    } finally {
      if (runtime) await runtime.shutdown();
      await fixture.close();
    }
  }, 30_000);

  it('completes the turn after a service rejects stream_options by name', async () => {
    const fixture = await startModel([{ chunks: ['好的。'] }], { rejectStreamOptions: true });
    let runtime: any;
    try {
      runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, openDatabase: openReal });
      runtime.setMode('full_access');
      await runtime.configureProvider({ baseUrl: fixture.baseUrl, model: 'legacy-model', apiKey: 'unused-key-000000', skipProbe: true });
      const first: any = await runtime.submitTurn('one');
      expect(first.ok).toBe(true);
      const second: any = await runtime.submitTurn('two');
      expect(second.ok).toBe(true);
      expect(fixture.bodies.map((body) => Boolean(body.stream_options))).toEqual([true, false, false]);
      expect(runtime.getSnapshot().modelUsage.reported).toBe(false);
    } finally {
      if (runtime) await runtime.shutdown();
      await fixture.close();
    }
  }, 30_000);
});
