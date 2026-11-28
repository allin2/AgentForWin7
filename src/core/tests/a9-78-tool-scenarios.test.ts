import { A9AgentLoop, A9ModelPort, PermissionMode } from '../src';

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
  expect(f.send.mock.calls[6][0].messages[0].content).toContain('Available tools in the current permission mode');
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
