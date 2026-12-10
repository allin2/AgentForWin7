import {
  A9AgentLoop,
  A9ModelPort,
  A9WorkspacePort,
  A9RunnerPort,
  ApprovalLevel,
  PermissionMode,
  PolicyEngine,
  PolicyVerdict,
  TurnOutcome,
} from '../src';

const policy = new PolicyEngine();
const decide = (toolName: string, args: Record<string, unknown>) =>
  policy.evaluate({ id: 'call', toolName, args, approvalLevel: ApprovalLevel.FULL_ACCESS });
const shell = (command: string) => decide('shell', { command });

describe('A9-83 / ADR-0408 auto-approvable confirmations', () => {
  it.each([
    ['run_python', () => decide('run_python', { script: 'print(1)' })],
    ['permanent delete tool', () => decide('delete', { path: 'build/out.txt', permanent: true })],
    ['shell delete', () => shell('rm -rf build')],
    ['cmd delete', () => shell('del /s /q dist\\*.tmp')],
    ['git commit', () => shell('git commit -m "fix"')],
    ['git reset --hard', () => shell('git reset --hard HEAD~1')],
    ['git clean', () => shell('git clean -fd')],
    ['local branch delete', () => shell('git branch -D topic')],
    ['tag delete', () => shell('git tag -d v1')],
  ])('marks %s as auto-approvable, still ASK by default', (_label, run) => {
    const decision = run();
    expect(decision.verdict).toBe(PolicyVerdict.ASK);
    expect(decision.ruleId).toBe('POLICY_ALWAYS_CONFIRM_REQUIRED');
    expect(decision.autoApprovable).toBe(true);
  });

  it.each([
    ['git push', 'git push origin main'],
    ['force push', 'git push --force origin main'],
    ['remote config', 'git remote add upstream https://example.invalid/r.git'],
    ['unknown git subcommand', 'git frobnicate --all'],
    ['publish', 'npm publish'],
    ['registry', 'reg add HKCU\\Software\\X /v Y /d 1 /f'],
    ['global install', 'npm install -g typescript'],
    ['delete then publish', 'rm -rf build && npm publish'],
    ['delete then push', 'rm -rf build && git push origin main'],
    ['delete then registry', 'del /q out.txt & reg add HKCU\\Software\\X /f'],
    ['delete hidden in a host payload with publish', 'cmd /c "del /q out.txt && npm publish"'],
    ['oversized', `echo ${'x'.repeat(257 * 1024)} && git commit -m x`],
  ])('never marks %s as auto-approvable', (_label, command) => {
    const decision = shell(command);
    expect(decision.verdict).toBe(PolicyVerdict.ASK);
    expect(decision.autoApprovable).toBeUndefined();
  });

  it('never marks office batch writes as auto-approvable', () => {
    const decision = decide('batch_organize', { manifestPath: 'plan.json' });
    expect(decision.verdict).not.toBe(PolicyVerdict.ALLOW);
    expect(decision.autoApprovable).toBeUndefined();
  });
});

function providerWith(sequence: Array<{ calls?: any[]; content?: string }>): A9ModelPort {
  let index = 0;
  return {
    sendStreamRequest: jest.fn(async () => {
      const step = sequence[index++];
      if (!step) throw new Error('unexpected model request');
      return { id: `response-${index}`, content: step.content || '', finishReason: step.calls ? 'tool_calls' : 'stop',
        ...(step.calls ? { toolCalls: step.calls } : {}) };
    }),
  };
}

function makeLoop(provider: A9ModelPort, autoApprove?: () => boolean, readImage?: (path: string, turn: string) => Promise<any>) {
  const workspaceService: A9WorkspacePort = {
    list: jest.fn().mockResolvedValue({ entries: [] }), read: jest.fn().mockResolvedValue({ content: '' }),
    search: jest.fn().mockResolvedValue({ matches: [] }),
    write: jest.fn().mockResolvedValue({ written: true }), edit: jest.fn().mockResolvedValue({ replaced: true }),
    copy: jest.fn().mockResolvedValue({ copied: true }), move: jest.fn().mockResolvedValue({ moved: true }),
    delete: jest.fn().mockResolvedValue({ deleted: true }),
  };
  const runner: A9RunnerPort = {
    execute: jest.fn().mockResolvedValue({ exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1, timedOut: false }),
  };
  const events: any[] = [];
  const loop = new A9AgentLoop({
    workspaceRoot: '/workspace',
    questionIdentity: { workspace: '/workspace', conversationId: 'conversation-1', taskId: 'task-1' },
    provider, workspaceService, runner, readImage,
    permissionMode: PermissionMode.FULL_ACCESS,
    ...(autoApprove ? { autoApprove } : {}),
    onEvent: (event: any) => events.push(event),
  });
  return { loop, workspaceService, runner, events };
}

const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, arguments: JSON.stringify(args) });

describe('A9-83 / ADR-0408 full auto in the agent loop', () => {
  it('executes a local confirmation without suspending and records it as auto-approved', async () => {
    const provider = providerWith([
      { calls: [call('d1', 'delete', { path: 'build/out.txt', permanent: true })] },
      { calls: [call('c1', 'shell', { command: 'git commit -m "fix"' })] },
      { content: 'done' },
    ]);
    const { loop, workspaceService, runner, events } = makeLoop(provider, () => true);
    const result = await loop.runTurn('clean up and commit');
    expect(result.outcome).not.toBe(TurnOutcome.NEEDS_APPROVAL);
    expect(result.pendingApproval).toBeUndefined();
    expect(workspaceService.delete).toHaveBeenCalledTimes(1);
    expect(runner.execute).toHaveBeenCalledTimes(1);
    const approvals = events.filter((event) => event.type === 'approval_required');
    expect(approvals.map((event) => [event.data.toolName, event.data.autoApproved])).toEqual([['delete', true], ['shell', true]]);
    expect(approvals.every((event) => /^[a-f0-9]{64}$/.test(event.data.bindingDigest) && event.data.summary)).toBe(true);
  });

  it('still suspends when full auto is off, and re-reads the switch at every confirmation', async () => {
    let enabled = false;
    const provider = providerWith([{ calls: [call('d1', 'delete', { path: 'a.txt', permanent: true })] }]);
    const { loop, workspaceService, events } = makeLoop(provider, () => enabled);
    const result = await loop.runTurn('delete');
    expect(result.outcome).toBe(TurnOutcome.NEEDS_APPROVAL);
    expect(workspaceService.delete).not.toHaveBeenCalled();
    expect(events.find((event) => event.type === 'approval_required').data.autoApproved).toBeUndefined();
    enabled = true;
    const second = makeLoop(providerWith([{ calls: [call('d2', 'delete', { path: 'b.txt', permanent: true })] }, { content: 'ok' }]), () => enabled);
    expect((await second.loop.runTurn('delete')).pendingApproval).toBeUndefined();
  });

  it.each([
    ['git push', 'git push origin main'],
    ['delete then publish', 'rm -rf build && npm publish'],
  ])('keeps asking for %s even with full auto on', async (_label, command) => {
    const provider = providerWith([{ calls: [call('s1', 'shell', { command })] }]);
    const { loop, runner } = makeLoop(provider, () => true);
    const result = await loop.runTurn('ship it');
    expect(result.outcome).toBe(TurnOutcome.NEEDS_APPROVAL);
    expect(runner.execute).not.toHaveBeenCalled();
  });
});

describe('A9-83 / ADR-0407 attachment images', () => {
  const image = { mimeType: 'image/png', data: 'eA==' };
  it('reads at most two attached images through readImage before the first model request', async () => {
    const provider = providerWith([{ content: 'seen' }]);
    const readImage = jest.fn(async (path: string) => ({ metadata: { path }, image }));
    const { loop, events } = makeLoop(provider, undefined, readImage);
    await loop.runTurn('look', { images: ['附件/2026-12-08/a.png', '附件/2026-12-08/b.png', '附件/2026-12-08/c.png'] });
    expect(readImage.mock.calls.map((args) => args[0])).toEqual(['附件/2026-12-08/a.png', '附件/2026-12-08/b.png']);
    const first = (provider.sendStreamRequest as jest.Mock).mock.calls[0][0];
    expect(first.messages.reduce((n: number, m: any) => n + (m.images || []).length, 0)).toBe(2);
    expect(JSON.stringify(loop.getConversationHistory())).not.toContain('eA==');
    expect(events.find((event) => event.type === 'turn_started').data.attachmentImages).toEqual({ requested: 2, loaded: 2, failed: [] });
  });

  it('keeps going as plain files when an image cannot be read or image input is off', async () => {
    const readImage = jest.fn(async (path: string) => {
      if (path.endsWith('bad.png')) throw Object.assign(new Error('A9_IMAGE_DECODE_FAILED'), { code: 'A9_IMAGE_DECODE_FAILED' });
      return { metadata: { path }, image };
    });
    const on = makeLoop(providerWith([{ content: 'ok' }]), undefined, readImage);
    await on.loop.runTurn('look', { images: ['bad.png', 'good.png'] });
    expect(on.events.find((event) => event.type === 'turn_started').data.attachmentImages)
      .toEqual({ requested: 2, loaded: 1, failed: [{ path: 'bad.png', code: 'A9_IMAGE_DECODE_FAILED' }] });
    const off = makeLoop(providerWith([{ content: 'ok' }]));
    await off.loop.runTurn('look', { images: ['good.png'] });
    expect(off.events.find((event) => event.type === 'turn_started').data.attachmentImages)
      .toEqual({ requested: 1, loaded: 0, failed: [{ path: 'good.png', code: 'A9_IMAGE_INPUT_DISABLED' }] });
    const none = makeLoop(providerWith([{ content: 'ok' }]), undefined, readImage);
    await none.loop.runTurn('plain');
    expect(none.events.find((event) => event.type === 'turn_started').data).not.toHaveProperty('attachmentImages');
  });
});
