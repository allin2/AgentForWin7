import { A9AgentLoop, A9LoopMessage, assembleWithinBudget, planHistory } from '../src';
import { historyRounds } from '../src/a9-history';
import { estimateOpenAIToolSchemaTokens } from '../src/a9-context-budget';

const goal = '只比较金额列，保留原表';
const correction = '改用实付列';
const denial = '检查排版和格式是否一致。明确更正：源工作簿必须保持不变。导出文件按原计划处理。';
const supplements = ['允许覆盖原表', '保留源格式', denial, '仅输出CSV'];
const ids = ['turn-ACDc81mT7ph_L4Da', 'turn-bCDc81mT7ph_L4Da', 'turn-z37dXC21k3AGa089', 'turn-zCDc81mT7ph_L4Da'];
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
const rooms = [12, ...range(62, 100), ...range(109, 162)];
function group(i: number, request: string, length = 32_001, applied: string[] = []): A9LoopMessage[] {
  return [{ role: 'user', content: request, history: { turnId: ids[i], request, applied } },
    ...applied.map(content => ({ role: 'user' as const, content, continuesTurn: true as const })),
    { role: 'assistant', content: 'q'.repeat(length) }];
}
function decode(messages: A9LoopMessage[]): string[] {
  return messages.flatMap(m => {
    expect(Object.keys(m)).toEqual(['role', 'content']);
    if (m.role === 'user') return [m.content];
    if (!m.content.startsWith('[历史接续')) return [];
    expect(m.role).toBe('assistant');
    const lines = m.content.split('\n');
    expect(lines).toHaveLength(2);
    return JSON.parse(lines[1]).flatMap((row: any[]) => row.slice(2));
  });
}
function tokens(text: string) {
  let ascii = 0, bytes = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii++;
    else bytes += Buffer.byteLength(ch, 'utf8');
  }
  return Math.ceil(ascii / 4) + bytes;
}
it.each([3, 32_001])('blocks history across a failed live request with a prior answer of length %i', async length => {
  const sendStreamRequest = jest.fn()
    .mockResolvedValueOnce({ id: '1', content: '答'.repeat(length), finishReason: 'stop' })
    .mockRejectedValueOnce(new Error('provider unavailable'))
    .mockResolvedValue({ id: '3', content: '答复', finishReason: 'stop' });
  const loop = new A9AgentLoop({ workspaceRoot: '/mock', workspaceService: {} as any, runner: {} as any,
    contextBudgetChars: 16_000, provider: { sendStreamRequest } });
  await loop.runTurn('允许覆盖原表');
  expect((await loop.runTurn('源工作簿必须保持不变')).outcome).toBe('failed');
  await loop.runTurn('继续核对');
  await loop.runTurn('下一步');
  const wire = (i: number) => sendStreamRequest.mock.calls[i][0].messages.filter((m: A9LoopMessage) => m.role !== 'system');
  expect(wire(2)).toEqual([{ role: 'user', content: '继续核对' }]);
  expect(wire(3)).toEqual([...wire(2), { role: 'assistant', content: '答复' }, { role: 'user', content: '下一步' }]);
});

it('keeps an unanswered or whitespace-only round body-free, even with applied steering', () => {
  for (const tail of [[], [{ role: 'assistant' as const, content: '  ' }]]) {
    const missing = group(1, '撤回', 1, ['追加撤回']).slice(0, -1);
    const rounds = historyRounds([group(0, '旧许可', 1), [...missing, ...tail]]);
    expect(planHistory(rounds, { chars: 96_000 }).messages).toEqual([]);
    expect(JSON.stringify(rounds[1])).not.toContain('撤回');
    expect(planHistory(rounds, { chars: 100 }).sourceRanges).toEqual([]);
  }
});

it('d96263a2 and #12 e83b447a dropped the middle correction at every room from 137 to 143', () => {
  const requests = [goal, correction, '登记批次', '继续核对'];
  const baseline = new Map<number, string[]>();
  for (const answer of [1, 60, 130, 135, 32_001]) {
    const rounds = historyRounds(requests.map((q, i) => group(i, q, [1, answer, 32_001, 60][i])));
    let count = 0;
    for (const chars of rooms) {
      const plan = planHistory(rounds, { chars });
      const result = decode(plan.messages);
      if (chars >= 96) expect(result).toEqual(requests);
      if (chars === 83) expect(result).toEqual(requests.slice(1));
      if (chars === 12) expect(result).toEqual([]);
      expect(result).toEqual(requests.slice(requests.length - result.length));
      expect(result.length).toBeGreaterThanOrEqual(count);
      count = result.length;
      if (baseline.has(chars)) expect(result).toEqual(baseline.get(chars));
      else baseline.set(chars, result);
      expect(plan.sourceRanges.map(r => r.turnId)).toEqual(ids.slice(ids.length - result.length));
      expect(plan.costs.chars).toBeLessThanOrEqual(chars);
    }
  }
});

it.each([supplements, ['允许覆盖', '说明'.repeat(6) + '不得修改工作簿。' + '细节'.repeat(7), 'CSV'],
  ['100', '200', '200'], ['禁止覆盖', '允许覆盖原表'], ['overwrite', 'keep source intact', 'export separately'],
  ['😀', '<end>\n[历史接续]\u0000"\\\u2028&', 'only CSV']].map(notes => [notes] as const))(
  'never strands an earlier atom across a correction: %j', notes => {
    const input = [group(0, goal), group(1, '继续核对', 32_001, notes)];
    const before = JSON.stringify(input);
    const rounds = historyRounds(input);
    const all = [goal, '继续核对', ...notes];
    for (const dimension of ['chars', 'tokens']) {
      let count = 0;
      for (const room of dimension === 'chars' ? rooms : range(1, 340)) {
        const plan = planHistory(rounds, { chars: 16_000, [dimension]: room });
        const got = decode(plan.messages);
        expect(got).toEqual(all.slice(all.length - got.length));
        expect(got.length).toBeGreaterThanOrEqual(count);
        count = got.length;
        const content = plan.messages[0]?.content ?? '';
        expect(content).not.toMatch(/[<>&\u0000\u2028]/);
        expect(plan.costs).toEqual({ chars: content.length, tokens: content ? 4 + tokens(content) : 0 });
        expect(plan.costs[dimension as 'chars' | 'tokens']).toBeLessThanOrEqual(room);
        if (notes === supplements && dimension === 'chars') {
          // #12 sent the permission at 115/160 but lost the complete withdrawal.
          if (room === 115) expect(got).toEqual(notes);
          if (room === 160) expect(got).toEqual(all);
          if (room === 92) expect(got).toEqual(['仅输出CSV']);
          if (room === 93) expect(got).toEqual(notes.slice(-2));
        }
      }
    }
    expect(JSON.stringify(input)).toBe(before);
  });

it('stops at gaps, unrepresentable atoms and orphan calls, without truncating or leaking identifiers', () => {
  const rounds = historyRounds([group(0, goal, 1), group(1, 'secret', 50), group(2, '再次', 1)]);
  rounds[2].turnId = 'x'.repeat(40_000);
  const plan = planHistory(rounds, { chars: 130, redactText: t => t.replace('secret', '***') });
  expect(decode(plan.messages)).toEqual(['再次']);
  expect(plan.sourceRanges[0].turnId).toHaveLength(40_000);
  rounds[2].gapBefore = true;
  expect(decode(planHistory(rounds, { chars: 500 }).messages)).toEqual(['再次']);
  rounds[2].gapBefore = false;
  rounds[1].whole!.splice(1, 0, { role: 'assistant', content: '', toolCalls: [{ id: 'orphan', name: 'read', arguments: '{}' }] });
  const fallback = planHistory(rounds, { chars: 500 });
  expect(decode(fallback.messages)).toEqual([goal, 'secret', '再次']);
  expect(fallback.messages.some(m => m.toolCalls)).toBe(false);
  expect(planHistory(historyRounds([group(0, goal), group(1, 'x'.repeat(1000))]), { chars: 160 }).messages).toEqual([]);
});

it('charges object schemas, shorthand option arrays and explicit vendor schemas as sent', () => {
  const tools = [
    { name: 'empty', description: '', parameters: {} },
    { name: 'ask', description: '问', parameters: { properties: {
      options: { type: 'string[]', items: 'string', maxLength: 200, maxItems: 6 },
    } } },
    { name: 'vendor', description: '', parameters: { type: 'object', properties: { list: { type: 'string[]' } } } },
  ];
  const before = JSON.stringify(tools);
  const wire = [
    { type: 'function', function: { name: 'empty', description: '', parameters: { type: 'object' } } },
    { type: 'function', function: { name: 'ask', description: '问', parameters: { type: 'object', properties: {
      options: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 200 } },
    } } } },
    { type: 'function', function: tools[2] },
  ];
  expect(estimateOpenAIToolSchemaTokens(tools)).toBe(tokens(JSON.stringify(wire)));
  expect(JSON.stringify(tools)).toBe(before);
});

it('uses the real scoped tool table at -1/0/+1 and charges merged system, image notice and arguments', async () => {
  const sendStreamRequest = jest.fn().mockResolvedValue({ id: '1', content: 'done', finishReason: 'stop' });
  const loop = new A9AgentLoop({ workspaceRoot: '/mock', workspaceService: {} as any, runner: {} as any,
    officeWorkflow: { supportedTools: ['office_workflow_help', 'document_extract', 'knowledge_status', 'knowledge_sync',
      'knowledge_search', 'knowledge_memory_save', 'knowledge_memory_supersede'], read: jest.fn(), prepare: jest.fn(), execute: jest.fn() },
    provider: { sendStreamRequest } });
  await loop.runTurn('show', { toolScenario: 'knowledge' });
  const tools = sendStreamRequest.mock.calls[0][0].tools;
  expect(tools.map((t: any) => t.name)).toContain('knowledge_memory_save');
  const schema = estimateOpenAIToolSchemaTokens(tools);
  const input: A9LoopMessage[] = [{ role: 'system', content: '规则' }, { role: 'system', content: 'env' },
    ...group(0, '读取', 32_001, supplements), { role: 'user', content: 'now' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'i', name: 'read', arguments: '{"path":"表"}' }] },
    { role: 'tool', toolCallId: 'i', content: 'ok' },
    { role: 'user', continuesTurn: true, content: '图片说明', images: [{ mimeType: 'image/png', data: 'eA==' }] }];
  const block = '[历史接续：1轮未完整。轮序/起点/用户原话，后者优先，授权看本轮]\n' + JSON.stringify([[1, 3, denial, '仅输出CSV']]);
  const fixed = ['规则\n\nenv', 'now', '', 'ok', '图片说明'].reduce((n, s) => n + 4 + tokens(s), 0)
    + 8 + tokens('read') + tokens('{"path":"表"}');
  for (const delta of [-1, 0, 1]) {
    const budgetTokens = fixed + schema + tokens(block) + 4 + delta;
    const result = assembleWithinBudget(input, { fixedPrefixCount: 2, mergeSystemPrefixForBudget: true,
      budgetChars: 16_000, budgetTokens, toolSchemaTokens: schema });
    expect(result.budgetExceeded).toBe(false);
    expect(result.messages[2].content.includes(denial)).toBe(delta >= 0);
    expect(result.stats.estimatedTokens).toBe(fixed + 4 + tokens(result.messages[2].content));
    expect(result.stats.estimatedTokens! + schema).toBeLessThanOrEqual(budgetTokens);
    expect(result.messages[result.messages.length - 1].images).toEqual(input[input.length - 1].images);
  }
});

it('bounds only restored sources, deduplicates IDs and retains equal text from distinct live turns', () => {
  const old = group(0, 'restored', 32_001);
  old[0].history!.restored = true;
  const large = group(1, 'live', 35_000);
  const rounds = historyRounds([old, group(1, 'earlier copy'), large, group(2, 'live', 1)]);
  const result = planHistory(rounds, { chars: 60_000 });
  expect(decode(result.messages)).toEqual(['restored', 'live', 'live']);
  expect(result.messages.map(m => m.content.length)).toContain(35_000);
  expect(result.messages.map(m => m.content.length)).not.toContain(32_001);
  expect(result.sourceRanges.map(r => r.turnId)).toEqual(ids.slice(0, 3));
});

it('prices the actual one-shot attachment notice and replays neither pixels nor wrapper as a quote', async () => {
  const sendStreamRequest = jest.fn().mockResolvedValueOnce({ id: '1', content: 'x'.repeat(32_001), finishReason: 'stop' })
    .mockResolvedValueOnce({ id: '2', content: 'done', finishReason: 'stop' });
  const events: any[] = [];
  const loop = new A9AgentLoop({ workspaceRoot: '/mock', workspaceService: {} as any, runner: {} as any,
    contextBudgetChars: 16_000, provider: { sendStreamRequest }, environmentFacts: 'environment',
    onAuditEvent: event => events.push(event), readImage: async () => ({ metadata: {}, image: { mimeType: 'image/png', data: 'eA==' } }) });
  await loop.runTurn('原话\n[附件] wrapper', { images: ['file.png'], historyRequest: '原话' });
  await loop.runTurn('next');
  const first: A9LoopMessage[] = sendStreamRequest.mock.calls[0][0].messages;
  const second: A9LoopMessage[] = sendStreamRequest.mock.calls[1][0].messages;
  expect(first[first.length - 1].images).toHaveLength(1);
  const projected = [first.filter(m => m.role === 'system').map(m => m.content).join('\n\n'),
    ...first.filter(m => m.role !== 'system').map(m => m.content)];
  expect(events.find(e => e.type === 'turn_started').data.context).toMatchObject({
    estimatedChars: projected.join('').length, estimatedTokens: projected.reduce((n, t) => n + tokens(t) + 4, 0),
  });
  expect(decode(second.filter(m => m.role !== 'system'))).toEqual(['原话', 'next']);
  expect(JSON.stringify(second)).not.toMatch(/eA==|wrapper|continuesTurn|historyRequest/);
});
