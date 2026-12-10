/**
 * A9-82 Batch 2 / ADR-0404：模型用量样本与本轮汇总。
 */
import {
  A9AgentLoop,
  A9ModelPort,
  A9ModelUsageSample,
  estimateDisplayTokens,
} from '../src';

type Step = {
  content?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  usageReported?: boolean;
  chunks?: string[];
};

function providerFor(steps: Step[]): A9ModelPort {
  let index = 0;
  return {
    sendStreamRequest: jest.fn().mockImplementation(async (_request, onChunk) => {
      const step = steps[index++];
      for (const chunk of step.chunks || []) onChunk({ content: chunk, index: 0 });
      return {
        id: `r${index}`,
        content: step.content || '',
        finishReason: step.toolCalls ? 'tool_calls' : 'stop',
        ...(step.toolCalls ? { toolCalls: step.toolCalls } : {}),
        ...(step.usage ? { usage: step.usage } : {}),
        ...(step.usageReported !== undefined ? { usageReported: step.usageReported } : {}),
      };
    }),
  };
}

const listCall = { id: 'c1', name: 'list', arguments: '{}' };
const workspaceService = { list: jest.fn().mockResolvedValue({ entries: [] }) } as any;

async function run(steps: Step[], extra: Record<string, unknown> = {}) {
  const samples: A9ModelUsageSample[] = [];
  const events: Array<{ type: string; data: Record<string, any> }> = [];
  const loop = new A9AgentLoop({
    workspaceRoot: '/mock',
    provider: providerFor(steps),
    workspaceService,
    onModelUsage: (sample: A9ModelUsageSample) => samples.push(sample),
    onEvent: (event: any) => events.push(event),
    ...extra,
  } as any);
  const result = await loop.runTurn('看一下目录');
  const completed = events.filter((event) => event.type === 'turn_completed');
  return { samples, events, result, completed };
}

describe('A9-82 / ADR-0404: display token estimate', () => {
  it('counts ASCII by four and each other code point once', () => {
    expect(estimateDisplayTokens('')).toBe(0);
    expect(estimateDisplayTokens('abcd')).toBe(1);
    expect(estimateDisplayTokens('abcde')).toBe(2);
    expect(estimateDisplayTokens('你好')).toBe(2);
    expect(estimateDisplayTokens('🙂')).toBe(1);
    expect(estimateDisplayTokens('read 中文.txt')).toBe(Math.ceil(9 / 4) + 2);
  });
});

describe('A9-82 / ADR-0404: model usage samples and turn summary', () => {
  it('reports one sample per model response and a fully reported summary', async () => {
    const { samples, completed, result } = await run([
      { toolCalls: [listCall], chunks: [''], usage: { promptTokens: 1000, completionTokens: 20, totalTokens: 1020 }, usageReported: true },
      { content: '目录为空。', chunks: ['目录', '为空。'], usage: { promptTokens: 1100, completionTokens: 30, totalTokens: 1130 }, usageReported: true },
    ]);
    expect(result.outcome).toBe('completed');
    expect(samples).toHaveLength(2);
    expect(samples[0]).toMatchObject({
      schemaVersion: 1, step: 1, reported: true, promptTokens: 1000, completionTokens: 20,
      estimatedOutputTokens: estimateDisplayTokens('list{}'),
      contextWindowTokens: 128000, contextWindowSource: 'default',
    });
    expect(samples[0].turnId).toBe((completed[0] as any).turnId);
    expect(samples[1].turnId).toBe((completed[0] as any).turnId);
    expect(samples[1]).toMatchObject({ step: 2, reported: true, promptTokens: 1100, completionTokens: 30,
      estimatedOutputTokens: estimateDisplayTokens('目录为空。') });
    for (const sample of samples) {
      expect(sample.inputChars).toBeGreaterThan(0);
      expect(sample.budgetChars).toBeGreaterThan(sample.inputChars);
      expect(sample.generationMs).toBeGreaterThanOrEqual(0);
    }
    expect(completed).toHaveLength(1);
    expect(completed[0].data.usage).toEqual({
      schemaVersion: 1,
      steps: 2,
      reportedSteps: 2,
      promptTokens: 1100,
      completionTokens: 30,
      outputTokens: 50,
      estimatedOutputTokens: samples[0].estimatedOutputTokens + samples[1].estimatedOutputTokens,
      generationMs: samples[0].generationMs + samples[1].generationMs,
      inputChars: samples[1].inputChars,
      budgetChars: samples[1].budgetChars,
      contextWindowTokens: 128000,
      contextWindowSource: 'default',
    });
  });

  it('keeps the last reported step but omits outputTokens when one step is unreported', async () => {
    const { samples, completed } = await run([
      { toolCalls: [listCall], usage: { promptTokens: 900, completionTokens: 12, totalTokens: 912 }, usageReported: true },
      { content: 'done', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, usageReported: false },
    ], { contextWindowTokens: 64000 });
    expect(samples.map((sample) => sample.reported)).toEqual([true, false]);
    expect(samples[1]).not.toHaveProperty('promptTokens');
    expect(samples[1]).not.toHaveProperty('completionTokens');
    const usage = completed[0].data.usage;
    expect(usage).toMatchObject({ steps: 2, reportedSteps: 1, promptTokens: 900, completionTokens: 12,
      contextWindowTokens: 64000, contextWindowSource: 'configured' });
    expect(usage).not.toHaveProperty('outputTokens');
  });

  it('marks placeholder or malformed usage as unreported', async () => {
    const { samples, completed } = await run([
      { content: 'a', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
    ]);
    expect(samples[0].reported).toBe(false);
    expect(completed[0].data.usage).toMatchObject({ steps: 1, reportedSteps: 0 });
    expect(completed[0].data.usage).not.toHaveProperty('promptTokens');

    const malformed = await run([
      { content: 'b', usage: { promptTokens: -1, completionTokens: 2, totalTokens: 1 }, usageReported: true },
    ]);
    expect(malformed.samples[0].reported).toBe(false);
  });

  it('ignores a throwing usage callback', async () => {
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      provider: providerFor([{ content: 'ok', usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 }, usageReported: true }]),
      workspaceService,
      onModelUsage: () => { throw new Error('renderer gone'); },
    } as any);
    const result = await loop.runTurn('hi');
    expect(result.outcome).toBe('completed');
    expect(result.eventHandlerErrors).toBeUndefined();
  });

  it('starts a fresh summary for each turn', async () => {
    const events: Array<{ type: string; data: Record<string, any> }> = [];
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      provider: providerFor([
        { toolCalls: [listCall], usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 }, usageReported: true },
        { content: 'one', usage: { promptTokens: 20, completionTokens: 2, totalTokens: 22 }, usageReported: true },
        { content: 'two', usage: { promptTokens: 30, completionTokens: 3, totalTokens: 33 }, usageReported: true },
      ]),
      workspaceService,
      onEvent: (event: any) => events.push(event),
    } as any);
    await loop.runTurn('first');
    await loop.runTurn('second');
    const summaries = events.filter((event) => event.type === 'turn_completed').map((event) => event.data.usage);
    expect(summaries.map((usage) => [usage.steps, usage.outputTokens, usage.promptTokens])).toEqual([[2, 3, 20], [1, 3, 30]]);
  });

  it('does not attach a summary when the model request itself fails', async () => {
    const events: Array<{ type: string; data: Record<string, any> }> = [];
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      provider: { sendStreamRequest: jest.fn().mockRejectedValue(new Error('offline')) },
      workspaceService,
      onEvent: (event: any) => events.push(event),
    } as any);
    await loop.runTurn('hi');
    const failed = events.filter((event) => event.type === 'turn_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].data).not.toHaveProperty('usage');
  });
});
