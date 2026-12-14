import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { A9WorkspaceService } from '../../workspace/dist/a9-workspace-service';
import { A9AgentLoop, A9AgentLoopConfig, A9LoopMessage, TurnOutcome } from '../src';
import { paired } from '../src/a9-history';

const call = (name: string, args: object) => ({ name, arguments: JSON.stringify(args) });
const read = (path = 'a') => call('read', { path });
const invalid = (maxLines: number) => call('read', { path: 'private', maxLines });
const poll = call('read_process_output', { handleId: 'managed' });
const push = call('shell', { command: 'git push origin main' });

function fixture(batches: ReturnType<typeof call>[][], config: Partial<A9AgentLoopConfig> = {},
  beforeReply?: (step: number) => void) {
  const requests: A9LoopMessage[][] = [];
  const events: any[] = [];
  const readFile = jest.fn().mockResolvedValue({ content: 'unchanged' });
  const execute = jest.fn().mockResolvedValue({ exitCode: 0, timedOut: false, stdout: '', stderr: '', durationMs: 1 });
  const loop = new A9AgentLoop({
    workspaceRoot: '/mock', workspaceService: { read: readFile } as any, runner: { execute },
    onAuditEvent: event => events.push(event),
    provider: { sendStreamRequest: async request => {
      const batch = batches[requests.length];
      requests.push(request.messages);
      beforeReply?.(requests.length);
      const id = String(requests.length);
      return batch ? { id, content: '', finishReason: 'tool_calls',
        toolCalls: batch.map((item, index) => ({ ...item, id: id + '-' + index })) }
        : { id, content: 'done', finishReason: 'stop' };
    } }, ...config,
  });
  const receipts = () => loop.getConversationHistory().filter(m => m.role === 'tool');
  return { loop, requests, readFile, execute, events, receipts };
}

it('keeps the only shell error and valid bounded model JSON independent of audit and runner', async () => {
  const { loop, execute, events, requests } = fixture([[call('shell', { command: 'npm test' })]], {
    redactText: value => value.replace(/SECRET-1234/g, '[safe]'),
  });
  const raw = { status: 'failed', exitCode: 7, stdout: 'x'.repeat(16300) + 'SECRET-1234' + '😀"\\'.repeat(5000) + 'END',
    stderr: 'E_UNIQUE', timedOut: false, durationMs: 42 };
  execute.mockResolvedValue(raw);
  const result = await loop.runTurn('test');
  const body = requests[1].find(m => m.role === 'tool')!.content;
  expect(body.length).toBeLessThanOrEqual(16384);
  expect(JSON.parse(body)).toMatchObject({ exitCode: 7, stderr: 'E_UNIQUE', stdout: expect.stringMatching(/END$/) });
  expect(body).not.toMatch(/SECRET|tool logs|\\ud[89ab][0-9a-f]{2}/i);
  expect(result.outputTruncated).toBeUndefined();
  const audit = events.find(event => event.type === 'tool_end').data.shell;
  expect(audit).toMatchObject({ exitCode: 7, stderr: 'E_UNIQUE', stdout: expect.stringContaining('[safe]') });
  expect(raw.stdout).toContain('SECRET-1234');
});

it.each(['ab', 'abc'])('halts %s cycles on the next start after the warning', async pattern => {
  const { loop, requests, readFile, receipts } = fixture(Array.from({ length: 30 }, (_, i) => [read(pattern[i % pattern.length])]));
  const result = await loop.runTurn('inspect');
  expect(result.outcome).toBe(TurnOutcome.STUCK);
  expect(requests).toHaveLength(pattern.length * 2 + 1);
  expect(readFile).toHaveBeenCalledTimes(pattern.length * 2);
  expect(receipts()[pattern.length * 2 - 1].content).toContain('策略');
});

it('counts alias and explicit defaults after normalization', async () => {
  const { loop, readFile } = fixture([[read()], [call('read', { start_line: 1, path: 'a' })],
    [call('read', { maxLines: 200, path: 'a', startLine: 1 })]]);
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.STUCK);
  expect(readFile).toHaveBeenCalledTimes(2);
});

it('pairs all skipped IDs without tool events or approvals and accepts a new turn', async () => {
  const { loop, events, requests, receipts, execute } = fixture([[read()], [read()], [read(), push]]);
  expect((await loop.runTurn('inspect')).toolCallsExecuted).toBe(2);
  expect(receipts().map(m => m.toolCallId)).toEqual(['1-0', '2-0', '3-0', '3-1']);
  for (const item of receipts().slice(2)) expect(item.content).toContain('未执行');
  expect(events.filter(e => e.type === 'tool_end').map(e => e.data.callId)).toEqual(['1-0', '2-0']);
  expect(events.some(e => e.type === 'approval_required')).toBe(false);
  expect(execute).not.toHaveBeenCalled();
  expect((await loop.runTurn('continue')).outcome).toBe(TurnOutcome.COMPLETED);
  expect(paired(requests[3].filter(m => m.role !== 'system'))).toBe(true);
});

it('warns on the second invalid range independent of value then stops before a third', async () => {
  const { loop, requests, readFile } = fixture([0, -1, -2].map(v => [invalid(v)]));
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.STUCK);
  expect(requests).toHaveLength(3);
  const error = requests[2].filter(m => m.role === 'tool')[1].content;
  expect(error).toContain('maxLines');
  expect(error).toContain('2000');
  expect(error).not.toContain('private');
  expect(readFile).not.toHaveBeenCalled();
});

it('allows same args when only the omitted read body changes', async () => {
  const { loop, readFile } = fixture([[read()], [read()], [read()]]);
  readFile.mockImplementation(async () => ({ content: 'a'.repeat(20000) + readFile.mock.calls.length }));
  expect((await loop.runTurn('inspect')).toolCallsExecuted).toBe(3);
});

it('allows advancing process cursors', async () => {
  let cursor = 0;
  const managedProcesses = { start: jest.fn(), read: jest.fn(() => ({ status: 'running', nextCursor: String(++cursor),
    entries: [{ text: 'tick' }] })), stop: jest.fn() };
  const { loop } = fixture([[poll], [poll], [poll]], { managedProcesses });
  expect((await loop.runTurn('inspect')).toolCallsExecuted).toBe(3);
  expect(managedProcesses.stop).not.toHaveBeenCalled();
});

it('does not spend the correction opportunity on an unseen same-batch warning', async () => {
  const { loop, readFile, requests, receipts } = fixture([[invalid(0), invalid(-1), invalid(-2)], [read()]]);
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.COMPLETED);
  expect(requests).toHaveLength(3);
  expect(readFile).toHaveBeenCalledTimes(1);
  const error = receipts()[1].content;
  expect(error.length).toBeLessThanOrEqual(256);
  expect(JSON.parse(error).expected[0]).toEqual({ field: 'maxLines', type: 'number', minimum: 1, maximum: 2000 });
});

it('allows an unseen cycle warning in a batch, then stops the next repeated step', async () => {
  const { loop, readFile, requests } = fixture([Array.from('ababa', p => read(p)), [read('b')]]);
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.STUCK);
  expect(requests).toHaveLength(2);
  expect(readFile).toHaveBeenCalledTimes(5);
});

it('does not echo unknown field names or values and does not bypass policy after correction', async () => {
  const bad = call('shell', { command: 'git push origin main', privateKey: 'secret-value' });
  const { loop, receipts, execute } = fixture([[bad], [bad], [push]]);
  const result = await loop.runTurn('inspect');
  expect(result.outcome).toBe(TurnOutcome.NEEDS_APPROVAL);
  expect(receipts()[1].content).not.toMatch(/privateKey|secret-value|git push/);
  expect(JSON.parse(receipts()[1].content).expected).toHaveLength(2);
  expect(execute).not.toHaveBeenCalled();
});

it('counts each approved operation once and blocks the third before approval in a resumed batch', async () => {
  const { loop, execute, events, receipts, requests } = fixture([[push, push, push, read()]]);
  let result = await loop.runTurn('inspect');
  for (let i = 0; i < 2; i++) {
    expect(result.outcome).toBe(TurnOutcome.NEEDS_APPROVAL);
    const { approvalId, bindingDigest } = result.pendingApproval!;
    result = await loop.resumeAfterApproval({ approvalId, bindingDigest, decision: 'approved' });
  }
  expect(result).toMatchObject({ outcome: TurnOutcome.STUCK, totalSteps: 1, toolCallsExecuted: 2 });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(requests).toHaveLength(1);
  expect(events.filter(e => e.type === 'approval_required').map(e => e.data.callId)).toEqual(['1-0', '1-1']);
  expect(receipts().map(m => m.toolCallId)).toEqual(['1-0', '1-1', '1-2', '1-3']);
});

it('resets on an applied supplement but retains total spend', async () => {
  let pending: string | undefined;
  let ends = 0;
  const { loop, requests } = fixture([[read()], [read()], [read()]], {
    pendingSteering: () => pending,
    onAuditEvent: event => {
      if (event.type === 'tool_end' && ++ends === 2) pending = 'read again';
      if (event.type === 'turn_steering_applied') pending = undefined;
    },
  });
  expect(await loop.runTurn('inspect')).toMatchObject({ totalSteps: 4, toolCallsExecuted: 3 });
  expect(requests[2].some(m => m.role === 'user' && m.content.includes('read again'))).toBe(true);
});

it.each([1, 3])('does not claim completion for %i empty polls or stop the managed process', async count => {
  const managedProcesses = { start: jest.fn(), read: jest.fn(() => ({ status: 'running', nextCursor: 'same', entries: [] })),
    stop: jest.fn() };
  const { loop, receipts, events } = fixture(Array.from({ length: count }, () => [poll]), { managedProcesses });
  const result = await loop.runTurn('inspect');
  expect(result.outcome).toBe(count === 1 ? TurnOutcome.BLOCKED : TurnOutcome.STUCK);
  expect(result.toolCallsExecuted).toBe(Math.min(count, 2));
  expect(events.filter(e => e.type === 'tool_end')).toHaveLength(Math.min(count, 2));
  expect(receipts()[0].content).toContain('暂无新数据');
  if (count === 3) expect(result.finalMessage).toContain('未停止后台任务');
  expect(managedProcesses.stop).not.toHaveBeenCalled();
});

it('ignores varying event metadata while comparing full observations', async () => {
  const { loop, readFile } = fixture([[read()], [read()], [read()]]);
  readFile.mockImplementation(async () => ({ content: 'same', durationMs: readFile.mock.calls.length,
    callId: String(readFile.mock.calls.length), timestamp: String(readFile.mock.calls.length) }));
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.STUCK);
  expect(readFile).toHaveBeenCalledTimes(2);
});

it('ends immediately on a failed audit before any further dispatch', async () => {
  const { loop, readFile, execute, requests } = fixture([[read(), read(), read(), push]], {
    onAuditEvent: event => { if (event.type === 'tool_end') throw new Error('disk'); },
  });
  expect((await loop.runTurn('inspect')).auditIncomplete?.failedEvent).toBe('tool_end');
  expect(readFile).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
  expect(requests).toHaveLength(1);
});

it('folds earlier results only, preserving the latest bytes and all call IDs on the wire', async () => {
  const { loop, readFile, requests, receipts } = fixture([[read('first'), read('last')]], { contextBudgetChars: 16_000 });
  readFile.mockImplementation(async (path: string) => ({ path, content: path.repeat(2100) }));
  await loop.runTurn('inspect');
  const messages = requests[1].filter(m => m.role === 'tool');
  expect(messages.map(m => m.toolCallId)).toEqual(['1-0', '1-1']);
  expect(JSON.parse(messages[0].content)).toMatchObject({ omitted: true, path: 'first' });
  expect(messages[1].content).toBe(receipts()[1].content);
  expect(messages[0]).not.toHaveProperty('foldedFact');
});

it('counts new answers as progress while keeping the model step total', async () => {
  const ask = call('ask_user', { prompt: 'Next file?' });
  const { loop, requests, execute } = fixture([[ask], [ask], [ask]], {
    questionIdentity: { workspace: '/mock', conversationId: 'conversation', taskId: 'task' },
  });
  let result = await loop.runTurn('inspect');
  for (const answer of ['a', 'b', 'c']) {
    expect(result.outcome).toBe(TurnOutcome.NEEDS_INPUT);
    const { conversationId, questionId, revision } = result.pendingQuestion!;
    result = await loop.resumeAfterQuestion({ conversationId, questionId, revision, decision: 'answered', answer });
  }
  expect(result).toMatchObject({ outcome: TurnOutcome.COMPLETED, totalSteps: 4 });
  expect(requests).toHaveLength(4);
  expect(execute).not.toHaveBeenCalled();
});

it('does not treat a cancelled third call as a stuck execution', async () => {
  const controller = new AbortController();
  let ends = 0;
  const { loop, readFile, execute } = fixture([[read(), read(), read(), push]], {
    onAuditEvent: event => { if (event.type === 'tool_end' && ++ends === 2) controller.abort(); },
  });
  const result = await loop.runTurn('inspect', { signal: controller.signal });
  expect(result).toMatchObject({ outcome: TurnOutcome.CANCELLED, toolCallsExecuted: 2 });
  expect(readFile).toHaveBeenCalledTimes(2);
  expect(execute).not.toHaveBeenCalled();
});

it.each(['aaa', 'ababa', 'abcabca'])('B1 checks the actual file again at the %s stop boundary', async sequence => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-progress-'));
  try {
    for (const name of new Set(sequence)) fs.writeFileSync(path.join(root, name), 'before version', 'utf8');
    const workspace = new A9WorkspaceService(root);
    const reads = jest.spyOn(workspace, 'read');
    for (const changed of [false, true]) {
      reads.mockClear();
      const { loop, receipts, events } = fixture(Array.from(sequence, name => [read(name)]), {
        workspaceRoot: root, workspaceService: workspace,
      }, step => {
        if (changed && step === sequence.length) fs.writeFileSync(path.join(root, 'a'), 'after version', 'utf8');
      });
      const result = await loop.runTurn('inspect');
      const expected = sequence.length - Number(!changed);
      expect(result.outcome).toBe(changed ? TurnOutcome.COMPLETED : TurnOutcome.STUCK);
      expect(result.toolCallsExecuted).toBe(expected);
      expect(reads).toHaveBeenCalledTimes(expected);
      expect(events.filter(e => e.type === 'tool_end')).toHaveLength(expected);
      expect(receipts()[sequence.length - 1].content).toContain(changed ? 'after version' : '未执行');
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it.each([false, true])('R1-B1 rechecks a missing file at the third read (created=%s)', async created => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-progress-'));
  try {
    const workspace = new A9WorkspaceService(root);
    const reads = jest.spyOn(workspace, 'read');
    const { loop, receipts } = fixture([[read()], [read()], [read()]], {
      workspaceRoot: root, workspaceService: workspace,
    }, step => {
      if (created && step === 3) fs.writeFileSync(path.join(root, 'a'), 'NOW HERE', 'utf8');
    });
    const result = await loop.runTurn('inspect');
    expect(receipts().slice(0, 2).map(m => JSON.parse(m.content).error.code)).toEqual(['ENOENT', 'ENOENT']);
    expect(reads).toHaveBeenCalledTimes(created ? 3 : 2);
    expect(receipts()[2].content).toContain(created ? 'NOW HERE' : '未执行');
    expect(result.outcome).toBe(created ? TurnOutcome.COMPLETED : TurnOutcome.STUCK);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('R1-B1 leaves an unknown symlink identity to the guarded reader after the link is repaired', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-progress-'));
  try {
    const alias = path.join(root, 'a');
    fs.symlinkSync(alias, alias);
    const workspace = new A9WorkspaceService(root);
    const reads = jest.spyOn(workspace, 'read');
    const { loop, receipts } = fixture([[read()], [read()], [read()]], {
      workspaceRoot: root, workspaceService: workspace,
    }, step => {
      if (step !== 3) return;
      fs.unlinkSync(alias);
      fs.writeFileSync(alias, 'resolved', 'utf8');
    });
    await loop.runTurn('inspect');
    expect(receipts().slice(0, 2).map(m => JSON.parse(m.content).error.code))
      .toEqual(['PATH_IDENTITY_UNKNOWN', 'PATH_IDENTITY_UNKNOWN']);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(receipts()[2].content).toContain('resolved');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('R1-B1 rechecks the workspace boundary when a symlink switches to an outside hard link', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-progress-'));
  try {
    const root = path.join(sandbox, 'workspace');
    fs.mkdirSync(root);
    const inside = path.join(root, 'inside');
    const outside = path.join(sandbox, 'outside');
    const alias = path.join(root, 'alias');
    fs.writeFileSync(inside, 'same file', 'utf8');
    fs.linkSync(inside, outside);
    fs.symlinkSync(inside, alias);
    const metadata = () => {
      const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(alias, { bigint: true });
      return [dev, ino, size, mtimeNs, ctimeNs];
    };
    const before = metadata();
    const workspace = new A9WorkspaceService(root);
    const reads = jest.spyOn(workspace, 'read');
    const { loop, receipts } = fixture([[read('alias')], [read('alias')], [read('alias')]], {
      workspaceRoot: root, workspaceService: workspace,
    }, step => {
      if (step !== 3) return;
      fs.unlinkSync(alias);
      fs.symlinkSync(outside, alias);
    });
    await loop.runTurn('inspect');
    expect(metadata()).toEqual(before);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(receipts().map(m => JSON.parse(m.content).outsideWorkspace)).toEqual([false, false, true]);
  } finally { fs.rmSync(sandbox, { recursive: true, force: true }); }
});

it.each([
  { cleanupRequired: true, ownershipState: 'release_unknown' },
  { cleanupRequired: true },
  { ownershipState: 'release_unknown' },
  { recoveryStatus: 'identity_mismatch' },
  { oldestCursor: 'later' },
  { truncated: true },
])('R1-B2 delivers changed managed state %j without new bytes or a new nextCursor', async change => {
  const initial = { handleId: 'managed', status: 'running', nextCursor: 'same', oldestCursor: 'first',
    entries: [], exitCode: null, cleanupRequired: false, ownershipState: 'owned', truncated: false };
  let current = initial;
  const managedProcesses = { start: jest.fn(), stop: jest.fn(), read: jest.fn(() => current) };
  const { loop, requests, events } = fixture([[poll], [poll], [poll]], { managedProcesses },
    step => { if (step === 3) current = { ...initial, ...change }; });
  const result = await loop.runTurn('monitor');
  expect(managedProcesses.read).toHaveBeenCalledTimes(3);
  expect(managedProcesses.stop).not.toHaveBeenCalled();
  expect(result.toolCallsExecuted).toBe(3);
  expect(events.filter(e => e.type === 'tool_end')).toHaveLength(3);
  const receipt = requests[3].find(m => m.toolCallId === '3-0')!;
  expect(JSON.parse(receipt.content)).toMatchObject({ ...initial, ...change });
});

it('B1 delivers late managed output once after two empty pages', async () => {
  let ready = false;
  const managedProcesses = { start: jest.fn(), stop: jest.fn(), read: jest.fn(() => ({
    handleId: 'managed', status: 'running', nextCursor: ready ? 'new' : 'old',
    entries: ready ? [{ seq: 1, stream: 'stderr', text: 'LATE_ERROR' }] : [],
  })) };
  const { loop, receipts, events } = fixture([[poll], [poll], [poll]], { managedProcesses },
    step => { if (step === 3) ready = true; });
  expect((await loop.runTurn('monitor')).toolCallsExecuted).toBe(3);
  expect(receipts()[2].content).toContain('LATE_ERROR');
  expect(JSON.parse(receipts()[2].content).nextCursor).toBe('new');
  expect(managedProcesses.read).toHaveBeenCalledTimes(3);
  expect(managedProcesses.stop).not.toHaveBeenCalled();
  expect(events.filter(e => e.type === 'tool_end')).toHaveLength(3);
});

it('B4 sends a field-specific correction before stopping with a 128-character budget', async () => {
  const { loop, requests, readFile } = fixture([-1, -2, -3].map(n => [invalid(n)]), { maxToolResultChars: 128 });
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.STUCK);
  const delivered = requests[2].filter(m => m.role === 'tool')[1].content;
  expect(delivered.length).toBeLessThanOrEqual(128);
  expect(delivered).toMatch(/maxLines.*number.*1.*2000/);
  expect(delivered).toContain('修正');
  expect(readFile).not.toHaveBeenCalled();
});

it('B4 allows correction after a hint too large to send, without executing invalid calls', async () => {
  const { loop, requests, readFile } = fixture([[invalid(-1)], [invalid(-2)], [invalid(-3)], [read()]],
    { maxToolResultChars: 16 });
  expect((await loop.runTurn('inspect')).outcome).toBe(TurnOutcome.COMPLETED);
  expect(requests).toHaveLength(5);
  expect(readFile).toHaveBeenCalledTimes(1);
  expect(requests[2].filter(m => m.role === 'tool')[1].content).not.toContain('修正');
});

it('keeps both 32 KiB audit previews free of orphan high surrogates', async () => {
  const { loop, execute, events } = fixture([[call('shell', { command: 'npm test' })]]);
  const text = 'x'.repeat(32767) + '😀';
  execute.mockResolvedValue({ exitCode: 0, timedOut: false, durationMs: 1, stdout: text, stderr: text });
  await loop.runTurn('inspect');
  const audit = events.find(e => e.type === 'tool_end').data.shell;
  expect([audit.stdout.length, audit.stderr.length, audit.truncated]).toEqual([32767, 32767, true]);
});

it('B4 does not spend a warning folded out of the successful retry request', async () => {
  const sent: A9LoopMessage[][] = [];
  const control = fixture([], {
    contextBudgetChars: 32_000, maxStepsPerTurn: 3,
    provider: { sendStreamRequest: async request => {
      sent.push(request.messages);
      const step = sent.length;
      if (step === 3) throw Object.assign(new Error('context_length_exceeded'), { statusCode: 400 });
      const toolCalls = [{ id: 'bad-' + step, ...invalid(-step) },
        ...(step === 2 ? [{ id: 'cut', ...read(), truncated: true }] : [])];
      const prefix = request.messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
      return { id: String(step), finishReason: 'tool_calls', toolCalls,
        content: step === 2 ? 'x'.repeat(15800 - prefix.length) : '' };
    } },
  });
  const result = await control.loop.runTurn('inspect');
  expect(sent[2].find(m => m.toolCallId === 'bad-2')?.content).toContain('修正');
  expect(sent[3].find(m => m.toolCallId === 'bad-2')?.content).toBe('...');
  expect(result.outcome).toBe(TurnOutcome.BUDGET_EXCEEDED);
  expect(control.readFile).not.toHaveBeenCalled();
});
