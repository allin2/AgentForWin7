import { A9AgentLoop, A9ModelPort, A9_BROWSER_TOOLS, BROWSER_READ_TOOLS, PermissionMode } from '../src';
import { A9_TOOL_SCENARIOS } from '../src/a9-tool-scenarios';
import { estimateOpenAIToolSchemaTokens } from '../src/a9-context-budget';

const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, arguments: JSON.stringify(args) });
const toolBatch = (...toolCalls: ReturnType<typeof toolCall>[]) => ({ id: toolCalls[0].id, content: '', finishReason: 'tool_calls', toolCalls });
const done = { id: 'done', content: 'done', finishReason: 'stop' };

function fixture(mode: PermissionMode, responses: Array<ReturnType<typeof toolBatch> | typeof done>, python = false) {
  const inspect = jest.fn().mockResolvedValue({ sha256: 'a'.repeat(64) });
  const send = jest.fn().mockImplementation(async () => responses.shift() ?? done);
  const provider: A9ModelPort = { sendStreamRequest: send };
  const runPython = jest.fn().mockResolvedValue({ exitCode: 0, stdout: '中文', stderr: '', durationMs: 1, processTreeReaped: true });
  const loop = new A9AgentLoop({
    workspaceRoot: '/fixture',
    provider,
    workspaceService: {} as any,
    runner: {} as any,
    permissionMode: mode,
    ...(python ? { runPython } : {}),
    office: { inspect, read: jest.fn(), writeCopy: jest.fn() },
  });
  const names = (step: number) => send.mock.calls[step][0].tools.map((tool: { name: string }) => tool.name);
  return { loop, send, inspect, names, runPython };
}

it('admits an additional tool on the next request and clears the opening on a new Turn', async () => {
  const f = fixture(PermissionMode.FULL_ACCESS, [
    toolBatch(toolCall('list', 'tool_catalog_enable', {})),
    toolBatch(toolCall('illegal', 'document_inspect', { path: '资料.docx' })),
    toolBatch(toolCall('enable', 'tool_catalog_enable', { name: 'document_inspect' })),
    toolBatch(toolCall('allowed', 'document_inspect', { path: '资料.docx' })),
    done,
  ]);
  await f.loop.runTurn('Check the document', { toolScenario: 'development' });
  expect(f.names(0).length).toBeLessThanOrEqual(11);
  expect(f.names(0)).not.toContain('document_inspect');
  expect(f.names(3)).toContain('document_inspect');
  expect(f.names(3).length).toBeLessThanOrEqual(12);
  expect(f.inspect).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls[2][0].messages.find((message: any) => message.toolCallId === 'illegal').content).toContain('unavailable');
  await f.loop.runTurn('Next', { toolScenario: 'development' });
  expect(f.names(5)).not.toContain('document_inspect');
  expect(f.send.mock.calls[5][0].messages[0].content).toContain('Use only the tools defined in this request');
  await f.loop.runTurn('Legacy caller');
  expect(f.names(6)).toContain('document_inspect');
  expect(f.names(6)).not.toContain('tool_catalog_enable');
  expect(f.send.mock.calls[6][0].messages[0].content).toContain('Use only the tools defined in this request');
  expect(f.send.mock.calls[6][0].messages[0].content).not.toContain('Available tools in the current permission mode');
});

it('requires approval bound to the complete Python script and hides Python in read-only mode', async () => {
  const script = 'print("中文")\n';
  const response = toolBatch(toolCall('python', 'run_python', { script, cwd: '.' }));
  for (const mode of [PermissionMode.FULL_ACCESS, PermissionMode.READ_ONLY]) {
    const f = fixture(mode, [response, done], true);
    const turn = await f.loop.runTurn('Run the exact script');
    expect(f.runPython).not.toHaveBeenCalled();
    if (mode === PermissionMode.READ_ONLY) {
      expect(f.names(0)).not.toContain('run_python');
      expect(turn.pendingApproval).toBeUndefined();
      continue;
    }
    expect(f.names(0)).toContain('run_python');
    const approval = turn.pendingApproval!;
    expect(approval.summary).toContain(script);
    await f.loop.resumeAfterApproval({ approvalId: approval.approvalId, decision: 'approved', bindingDigest: approval.bindingDigest });
    expect(f.runPython).toHaveBeenCalledWith(script, expect.objectContaining({ cwd: '.' }));
  }
});

it('rejects permission escalation and rejects expansion in a parallel tool batch', async () => {
  const f = fixture(PermissionMode.READ_ONLY, [
    toolBatch(toolCall('shell', 'tool_catalog_enable', { name: 'shell' })),
    toolBatch(toolCall('enable', 'tool_catalog_enable', { name: 'document_inspect' }),
      toolCall('batched', 'document_inspect', { path: '资料.docx' })),
    done,
  ]);
  await f.loop.runTurn('Read-only', { toolScenario: 'development' });
  for (let step = 0; step < 3; step++) {
    expect(f.names(step)).not.toContain('shell');
    expect(f.names(step)).not.toContain('document_inspect');
  }
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.send.mock.calls[2][0].messages.find((message: any) => message.toolCallId === 'enable').content).toContain('A9_TOOL_CATALOG_REQUIRES_SOLO_CALL');
});

it('H-02 isolates browser tools from non-browser scenarios, aligns general/office tools, and slims schemas', async () => {
  expect(A9_TOOL_SCENARIOS.general).toContain('write');
  expect(A9_TOOL_SCENARIOS.office).toEqual(expect.arrayContaining(['document_read', 'document_write_copy', 'write']));
  expect(A9_TOOL_SCENARIOS.browser).toEqual(expect.arrayContaining([...A9_BROWSER_TOOLS, 'read', 'write', 'edit', 'shell']));

  const runWith = async (mode: PermissionMode, withBrowser: boolean, toolScenario?: 'general' | 'development' | 'office' | 'knowledge' | 'browser' | 'all') => {
    const send = jest.fn().mockResolvedValue(done);
    const loop = new A9AgentLoop({
      workspaceRoot: '/fixture',
      provider: { sendStreamRequest: send },
      workspaceService: {} as any,
      runner: {} as any,
      permissionMode: mode,
      office: { inspect: jest.fn(), read: jest.fn(), writeCopy: jest.fn() },
      ...(withBrowser ? { browser: { execute: jest.fn() } } : {}),
    });
    await loop.runTurn('hi', toolScenario ? { toolScenario } : {});
    const tools = send.mock.calls[0][0].tools as Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
    return { names: tools.map(t => t.name), tokens: estimateOpenAIToolSchemaTokens(tools) };
  };

  for (const scenario of ['general', 'development', 'office', 'knowledge'] as const) {
    const withB = await runWith(PermissionMode.FULL_ACCESS, true, scenario);
    const withoutB = await runWith(PermissionMode.FULL_ACCESS, false, scenario);
    expect(withB.names.some(n => n.startsWith('browser_'))).toBe(false);
    expect(withB.names).toEqual(withoutB.names);
    expect(withB.tokens).toBe(withoutB.tokens);
  }

  const browserFull = await runWith(PermissionMode.FULL_ACCESS, true, 'browser');
  expect(browserFull.names).toEqual(expect.arrayContaining([...A9_BROWSER_TOOLS, 'read', 'write', 'edit', 'shell']));
  expect(browserFull.names).toContain('tool_catalog_enable');

  const browserRo = await runWith(PermissionMode.READ_ONLY, true, 'browser');
  expect(browserRo.names).toEqual(expect.arrayContaining([...BROWSER_READ_TOOLS, 'read']));
  expect(browserRo.names).not.toContain('browser_type');
  expect(browserRo.names).not.toContain('write');

  const allFull = await runWith(PermissionMode.FULL_ACCESS, true, 'all');
  const defaultFull = await runWith(PermissionMode.FULL_ACCESS, true);
  expect(allFull.names).toEqual(defaultFull.names);
  expect(allFull.names).toEqual(expect.arrayContaining([...A9_BROWSER_TOOLS]));
  expect(allFull.names).not.toContain('tool_catalog_enable');

  const generalFull = await runWith(PermissionMode.FULL_ACCESS, true, 'general');
  expect(generalFull.names).toContain('write');
  expect(generalFull.tokens).toBeLessThan(allFull.tokens * 0.65);

  const officeFull = await runWith(PermissionMode.FULL_ACCESS, true, 'office');
  expect(officeFull.names).toEqual(expect.arrayContaining(['document_read', 'document_write_copy', 'write']));
  expect(officeFull.tokens).toBeLessThan(allFull.tokens * 0.65);
});
