import { A9AgentLoop } from '../src/a9-agent-loop';
import { ApprovalLevel, PermissionMode, PolicyVerdict } from '../src/types';
import { PolicyEngine } from '../src/policy';
import { A9_TOOL_SCENARIOS } from '../src/a9-tool-scenarios';
import { OFFICE_READ_TOOLS, OFFICE_WRITE_TOOLS } from '../src/a9-office-tools';

const KNOWLEDGE_READS = ['knowledge_status', 'knowledge_sync', 'knowledge_search'];
const KNOWLEDGE_WRITES = ['knowledge_memory_save', 'knowledge_memory_supersede'];

test('knowledge assets deny generic mutations including auto-approved deletion, except confirmed wiki publication', () => {
  const policy = new PolicyEngine();
  const memory = '.KNOWLEDGE\\memories\\test.md';
  const wiki = '.knowledge/wiki/card.md';
  for (const [toolName, args] of [
    ['write', { path: 'sub/../' + memory }], ['edit', { path: '.knowledge/manifest.json' }],
    ['copy', { source: 'a', destination: memory }], ['move', { source: memory, destination: 'b' }],
    ['move', { source: 'a', destination: wiki }], ['delete', { path: '/app/.knowledge', permanent: true }],
  ] as Array<[string, Record<string, unknown>]>) {
    for (const approvalLevel of [ApprovalLevel.FULL_ACCESS, ApprovalLevel.READ_ONLY]) {
      expect(policy.evaluate({ id: 'test', toolName, args, approvalLevel }).verdict).toBe(PolicyVerdict.DENY);
    }
  }
  const call = { id: 'wiki', toolName: 'write', args: { path: wiki, content: '规则' } };
  expect(policy.evaluate({ ...call, approvalLevel: ApprovalLevel.READ_ONLY }).verdict).toBe(PolicyVerdict.DENY);
  const decision = policy.evaluate({ ...call, approvalLevel: ApprovalLevel.FULL_ACCESS });
  expect(decision.verdict).toBe(PolicyVerdict.ASK);
  expect(decision.autoApprovable).toBeUndefined();
});
const SAVE_REQUEST = JSON.stringify({ title: '付款审批规则', content: '金额 ≥ 5 万元需总经理签字。' });

function fixture(mode: PermissionMode, calls: Array<{ name: string; args: Record<string, unknown> }> = []) {
  const responses = calls.map((call, index) => ({
    id: `model-${index}`, content: '', finishReason: 'tool_calls',
    toolCalls: [{ id: `call-${index}`, name: call.name, arguments: JSON.stringify(call.args) }],
  }));
  const send = jest.fn(async () => responses.shift() ?? { id: 'done', content: 'done', finishReason: 'stop' });
  const port = {
    supportedTools: ['office_workflow_help', 'document_extract', ...KNOWLEDGE_READS, ...KNOWLEDGE_WRITES],
    read: jest.fn(async () => ({ results: [], wrapped: '<untrusted_knowledge_data>[]</untrusted_knowledge_data>' })),
    prepare: jest.fn(async () => ({
      summary: '新增记忆：付款审批规则\n写入 .knowledge/memories/20261211-a1b2c3d4.md（create）\n更新 .knowledge/manifest.json',
      bindingSha256: 'b'.repeat(64),
    })),
    execute: jest.fn(async () => ({ status: 'completed', code: 'KNOWLEDGE_MEMORY_OK' })),
  };
  const loop = new A9AgentLoop({
    workspaceRoot: '/workspace', permissionMode: mode, workspaceService: {} as any, runner: {} as any,
    officeWorkflow: port, provider: { sendStreamRequest: send },
  });
  const names = (step: number): string[] => (send.mock.calls[step] as any)[0].tools.map((tool: { name: string }) => tool.name);
  return { loop, port, send, names };
}

test('the knowledge scenario lists the five knowledge tools within the ten-tool budget', () => {
  expect(A9_TOOL_SCENARIOS.knowledge).toHaveLength(10);
  expect(A9_TOOL_SCENARIOS.knowledge).toEqual(expect.arrayContaining([...KNOWLEDGE_READS, ...KNOWLEDGE_WRITES, 'document_extract', 'ask_user']));
  for (const name of KNOWLEDGE_READS) expect(OFFICE_READ_TOOLS as readonly string[]).toContain(name);
  for (const name of KNOWLEDGE_WRITES) expect(OFFICE_WRITE_TOOLS as readonly string[]).toContain(name);
});

test.each([PermissionMode.FULL_ACCESS, PermissionMode.REVIEW, PermissionMode.READ_ONLY])(
  '%s exposes knowledge reads in the knowledge scenario and memory writes only in full access', async mode => {
    const f = fixture(mode);
    await f.loop.runTurn('查一下付款规则', { toolScenario: 'knowledge' });
    const visible = f.names(0);
    for (const name of KNOWLEDGE_READS) expect(visible).toContain(name);
    expect(visible).toContain('document_extract');
    expect(visible).not.toContain('shell');
    expect(visible).not.toContain('document_search');
    for (const name of KNOWLEDGE_WRITES) {
      if (mode === PermissionMode.FULL_ACCESS) expect(visible).toContain(name);
      else expect(visible).not.toContain(name);
    }
  });

test('policy always asks for memory writes with the knowledge reason and denies them below full access', () => {
  const policy = new PolicyEngine();
  for (const toolName of KNOWLEDGE_WRITES) {
    const ask = policy.evaluate({ id: 'call', toolName, args: { request: '{}' }, approvalLevel: ApprovalLevel.FULL_ACCESS });
    expect(ask.verdict).toBe(PolicyVerdict.ASK);
    expect(JSON.stringify(ask)).toContain('知识库记忆写入');
    expect(policy.evaluate({ id: 'call', toolName, args: { request: '{}' }, approvalLevel: ApprovalLevel.READ_ONLY }).verdict).toBe(PolicyVerdict.DENY);
  }
  for (const toolName of KNOWLEDGE_READS) {
    expect(policy.evaluate({ id: 'call', toolName, args: { request: '{}' }, approvalLevel: ApprovalLevel.READ_ONLY }).verdict).toBe(PolicyVerdict.ALLOW);
  }
});

test('knowledge reads run without approval and memory save waits for the exact host preview', async () => {
  const f = fixture(PermissionMode.FULL_ACCESS, [
    { name: 'knowledge_search', args: { request: JSON.stringify({ query: '付款' }) } },
    { name: 'knowledge_memory_save', args: { request: SAVE_REQUEST } },
  ]);
  const result = await f.loop.runTurn('记住付款规则', { toolScenario: 'knowledge' });
  expect(f.port.read).toHaveBeenCalledWith('knowledge_search', { request: JSON.stringify({ query: '付款' }) }, expect.any(String), undefined);
  expect(result.outcome).toBe('needs_approval');
  const approval = result.pendingApproval!;
  expect(approval.summary).toContain('.knowledge/memories/20261211-a1b2c3d4.md');
  expect(f.port.execute).not.toHaveBeenCalled();
  await f.loop.resumeAfterApproval({ approvalId: approval.approvalId, bindingDigest: approval.bindingDigest, decision: 'approved' });
  expect(f.port.execute).toHaveBeenCalledTimes(1);
  expect(f.port.execute).toHaveBeenCalledWith('knowledge_memory_save', { request: SAVE_REQUEST }, approval.turnId,
    { approvalId: approval.approvalId, bindingSha256: 'b'.repeat(64) }, undefined);
});
