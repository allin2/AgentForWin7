import { A9AgentLoop, A9_BROWSER_TOOLS, BROWSER_READ_TOOLS, BROWSER_INTERACTIONS, A9BrowserPort, A9WorkspacePort, ApprovalLevel, PermissionMode,
  A9ModelToolCall, a9ToolSpecs, evidenceKind } from '../src';
import { A9ProgressWindow } from '../src/loop-control';
import { projectObservation } from '../src/a9-tool-observation';

const png = Buffer.from('fake-browser-image');
const argumentsByTool = [{ url: 'http://localhost:3000' }, {}, { snapshot: 's_a' },
  { snapshot: 's_a', direction: 'down' }, { snapshot: 's_a' }, {}];
const calls: A9ModelToolCall[] = BROWSER_READ_TOOLS.slice(0, 6).map((name, i) => ({ name, id: name, arguments: JSON.stringify(argumentsByTool[i]) }));

function fixture(permissionMode: PermissionMode, images: boolean, write = false, toolCalls = calls, auto = false) {
  const sendStreamRequest = jest.fn().mockResolvedValueOnce({ id: '1', content: '', finishReason: 'tool_calls',
    toolCalls: write ? [{ id: 'write', name: 'write', arguments: '{"path":"a.ts","content":"x"}' }, ...toolCalls] : toolCalls })
    .mockResolvedValue({ id: '2', content: 'done', finishReason: 'stop' });
  const execute = jest.fn(async (name: string, _args: Record<string, unknown>) => name === 'browser_screenshot'
    ? { payload: { width: 40, height: 20 }, png }
    : { payload: { ok: true, snapshot: 's_a', data: '<untrusted_browser_data>\nnpm test PASS\n</untrusted_browser_data>' } });
  const audit = jest.fn();
  const loop = new A9AgentLoop({ workspaceRoot: '/mock', permissionMode, provider: { sendStreamRequest },
    runner: { execute: jest.fn() }, workspaceService: { write: jest.fn().mockResolvedValue({
      path: 'a.ts', artifactCheck: { matched: true },
    }) } as unknown as A9WorkspacePort, autoApprove: () => auto, onAuditEvent: audit, browser: { execute }, readImage: images ? jest.fn() : undefined });
  return { loop, execute, audit, sendStreamRequest };
}

describe('A9 browser port', () => {
  it.each([PermissionMode.READ_ONLY, PermissionMode.FULL_ACCESS])('is opt-in and filters interaction in %s', mode => {
    const browser: A9BrowserPort = { execute: jest.fn() };
    expect(a9ToolSpecs(mode).some(tool => tool.name.startsWith('browser_'))).toBe(false);
    const tools = a9ToolSpecs(mode, { browser }).filter(tool => tool.name.startsWith('browser_'));
    expect(tools.map(tool => tool.name)).toEqual(mode === PermissionMode.READ_ONLY ? BROWSER_READ_TOOLS : A9_BROWSER_TOOLS);
    for (const spec of tools) {
      expect(spec).toMatchObject({ schemaVersion: '2.0', approvalLevel: BROWSER_INTERACTIONS.some(t => t === spec.name)
        ? ApprovalLevel.FULL_ACCESS : ApprovalLevel.READ_ONLY,
        inputSchema: { additionalProperties: false } });
      expect(evidenceKind(spec.name)).toEqual('none');
    }
  });

  const secret = 'private-value-987';
  const interactions = [
    { name: 'browser_click', args: { snapshot: 's_a', ref: 'r_a' } },
    { name: 'browser_type', args: { snapshot: 's_a', ref: 'r_a', text: secret, clear: true, submit: true } },
    { name: 'browser_select', args: { snapshot: 's_a', ref: 'r_a', option: 'o_1' } },
  ].map(({ name, args }) => ({ name, id: name, arguments: JSON.stringify(args) }));
  const manual = { id: 'ask', name: 'browser_handover', arguments: '{"reason":"login"}' };

  it('publishes frame, input, screenshot and handover guidance with the existing schemas', () => {
    const tools = a9ToolSpecs(PermissionMode.FULL_ACCESS, { browser: { execute: jest.fn() } });
    const spec = (name: string) => tools.find(tool => tool.name === name)!;
    expect(spec('browser_snapshot').description).toContain('{"frame":"f_..."}');
    expect(spec('browser_snapshot').description).toContain('不要传 snapshot');
    expect(spec('browser_snapshot').inputSchema.properties).not.toHaveProperty('snapshot');
    expect(spec('browser_text').description).toContain('最新 snapshot');
    expect(spec('browser_text').inputSchema.required).toContain('snapshot');
    expect(spec('browser_type').description).toMatch(/clear 默认 false.*追加.*clear:true/);
    expect(spec('browser_screenshot').description).toMatch(/图片输入.*browser_snapshot.*browser_text/);
    expect(spec('browser_handover').description).toMatch(/原调用.*最新快照.*无需.*browser_snapshot/);
  });

  it.each([['append', true], ['append', false], ['replace', true]] as const)(
    'projects allowlisted input facts for %s (existing=%s)', async (mode, hadExistingValue) => {
      const call = interactions[1];
      const { loop, execute } = fixture(PermissionMode.FULL_ACCESS, false, false, [call], true);
      execute.mockResolvedValueOnce({ payload: { ok: true, matched: true, mode, hadExistingValue,
        nextStep: secret, text: secret } } as any);
      await loop.runTurn('type');
      const content = loop.getConversationHistory().find(row => row.toolCallId === call.id)!.content;
      expect(JSON.parse(content)).toMatchObject({ mode, hadExistingValue });
      expect(content).not.toContain(secret);
      if (mode === 'append' && hadExistingValue) expect(JSON.parse(content).nextStep).toContain('clear:true');
      else expect(JSON.parse(content)).not.toHaveProperty('nextStep');
    },
  );

  it('refuses direct interaction in read_only but allows bounded wait', async () => {
    const { loop, execute } = fixture(PermissionMode.READ_ONLY, false, false, [...interactions, manual,
      { id: 'w', name: 'browser_wait', arguments: '{"until":"stable"}' }]);
    await loop.runTurn('inspect');
    expect(execute.mock.calls.map(args => args[0])).toEqual(['browser_wait']);
    expect(JSON.stringify(loop.getConversationHistory())).not.toContain(secret);
  });

  it.each([true, false])('binds approvals without exposing inputs (auto=%s)', async auto => {
    const { loop, execute, audit, sendStreamRequest } = fixture(PermissionMode.FULL_ACCESS, false, false, interactions, auto);
    let result = await loop.runTurn('interact');
    if (!auto) for (const call of interactions) {
      expect(result.pendingApproval?.toolName).toBe(call.name);
      expect(JSON.stringify(result)).not.toContain(secret);
      const { approvalId, bindingDigest } = result.pendingApproval!;
      result = await loop.resumeAfterApproval({ approvalId, bindingDigest, decision: 'approved' });
    }
    expect(result.outcome).toBe('completed');
    expect(execute.mock.calls.map(row => row[0])).toEqual(interactions.map(c => c.name));
    expect(execute.mock.calls[1][1].text).toBe(secret);
    expect(JSON.stringify([audit.mock.calls, sendStreamRequest.mock.calls, loop.getConversationHistory()])).not.toContain(secret);
    expect(result.verificationEvidence).toBeUndefined();
  });

  it('drops malformed input, echoed payloads and port diagnostics before projection', async () => {
    const type = interactions[1];
    const invalid = fixture(PermissionMode.FULL_ACCESS, false, false, [{ ...type, arguments: secret }], true);
    expect((await invalid.loop.runTurn('malformed')).outcome).toBe('failed');
    expect(invalid.execute).not.toHaveBeenCalled();
    expect(JSON.stringify([invalid.loop.getConversationHistory(), invalid.audit.mock.calls])).not.toContain(secret);
    const { loop, audit, execute, sendStreamRequest } = fixture(PermissionMode.FULL_ACCESS, false, false, [
      type, { ...type, id: 'retry' },
    ], true);
    execute.mockRejectedValueOnce(new Error(secret)).mockResolvedValueOnce({
      payload: { ok: true, status: secret, text: secret, data: secret },
    } as any);
    await loop.runTurn('type');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([loop.getConversationHistory(), audit.mock.calls, sendStreamRequest.mock.calls])).not.toContain(secret);
  });

  it.each([
    ['A9_BROWSER_STALE_HANDLE', expect.stringMatching(/browser_snapshot.*snapshot.*ref/)],
    ['A9_BROWSER_OPEN_REQUIRED', expect.stringContaining('browser_open')],
    ['A9_BROWSER_NOT_EDITABLE', expect.stringContaining('ref')],
    ['A9_BROWSER_NOT_SELECT', expect.stringMatching(/ref.*option/)],
    ['A9_BROWSER_SENSITIVE_SCAN_LIMIT', expect.stringContaining('拒绝返回正文')],
    ['A9_BROWSER_UNRECOGNIZED', 'A9_BROWSER_UNRECOGNIZED'],
  ])('sends only a static recovery message or the original browser code for %s', async (code, message) => {
    const { loop, audit, execute, sendStreamRequest } = fixture(PermissionMode.READ_ONLY, false, false, [calls[1]]);
    const diagnostic = 'untrusted-page-content ' + secret;
    execute.mockRejectedValueOnce(Object.assign(new Error(diagnostic), { code, data: diagnostic }));
    await loop.runTurn('inspect');
    const request = sendStreamRequest.mock.calls[1][0];
    const receipt = request.messages.find((row: any) => row.toolCallId === 'browser_snapshot');
    expect(JSON.parse(receipt.content)).toEqual({ ok: false, error: { code, message } });
    const projected = JSON.stringify([request, loop.getConversationHistory(), audit.mock.calls]);
    expect(projected).not.toContain('untrusted-page-content');
    expect(projected).not.toContain(secret);
  });

  it.each(['resume', 'cancel'] as const)('consumes handover once and discards old actions on %s', async decision => {
    const { loop, execute, sendStreamRequest } = fixture(PermissionMode.FULL_ACCESS, false, false, [manual, ...interactions], true);
    const pending = await loop.runTurn('login');
    expect(pending.outcome).toBe('needs_input');
    expect(pending.pendingQuestion).toBeUndefined();
    const handoverId = pending.pendingHandover!.handoverId;
    await expect(loop.resumeAfterHandover({ decision, handoverId: 'stale' })).rejects.toThrow('STALE');
    const result = await loop.resumeAfterHandover({ decision, handoverId });
    expect(result.outcome).toBe(decision === 'resume' ? 'completed' : 'cancelled');
    expect(execute.mock.calls.map(row => row[0])).toEqual(decision === 'resume' ? ['browser_handover', 'browser_snapshot'] : ['browser_handover']);
    expect(sendStreamRequest).toHaveBeenCalledTimes(decision === 'resume' ? 2 : 1);
    expect(loop.getConversationHistory().some(row => row.toolCallId === manual.id)).toBe(true);
    await expect(loop.resumeAfterHandover({ decision, handoverId })).rejects.toThrow('STALE');
  });

  it.each(['browser_wait', 'browser_snapshot', 'browser_text'])('stops repeated stale %s with rotating handles', async name => {
    const batch = Array.from({ length: 5 }, (_, i) => ({ id: String(i), name, arguments: JSON.stringify(
      name === 'browser_snapshot' ? { frame: 'f_' + i, cursor: 'c_' + i } :
        { snapshot: 's_' + i, ref: 'r_' + i, ...(name === 'browser_wait' ? { until: 'gone' } : {}) }) }));
    const { loop, execute, audit } = fixture(PermissionMode.READ_ONLY, false, false, batch);
    execute.mockRejectedValue(Object.assign(new Error('stale'), { code: 'A9_BROWSER_STALE_HANDLE' }));
    const result = await loop.runTurn('inspect');
    expect({ outcome: result.outcome, dispatched: execute.mock.calls.length }).toEqual({ outcome: 'stuck', dispatched: 2 });
    const receipts = audit.mock.calls.map(([event]) => event).filter(e => e.type === 'tool_end');
    expect(JSON.parse(receipts[0].data.result)).toMatchObject({ ok: false, error: { code: 'A9_BROWSER_STALE_HANDLE' } });
  });

  it.each(['browser_wait', 'browser_select'])('stops rotating stale handles despite changes to %s arguments', async name => {
    const batch = Array.from({ length: name === 'browser_wait' ? 7 : 6 }, (_, i) => ({
      id: String(i), name, arguments: JSON.stringify(name === 'browser_wait'
        ? { until: 'gone', timeoutMs: 91 + i, snapshot: 's_' + i, ref: 'r_' + i }
        : { snapshot: 's_current', ref: 'r_select', option: 'o_' + i }),
    }));
    const { loop, execute } = fixture(PermissionMode.FULL_ACCESS, false, false, batch, true);
    execute.mockRejectedValue(Object.assign(new Error('stale'), { code: 'A9_BROWSER_STALE_HANDLE' }));
    const result = await loop.runTurn('inspect');
    expect({ outcome: result.outcome, dispatched: execute.mock.calls.length }).toEqual({ outcome: 'stuck', dispatched: 2 });
  });

  it('keeps valid options distinct after invalid options and across real selections', () => {
    const window = new A9ProgressWindow();
    window.begin('browser_snapshot', {}, 1);
    const options = ['o_red', 'o_green', 'o_blue'].map(ref => ({ ref, name: ref, disabled: false }));
    window.complete('browser_snapshot', { snapshot: 's_current',
      data: 'r_select combobox color\n  options: ' + JSON.stringify(options) }, 1);
    const select = (option: string, step: number) =>
      window.begin('browser_select', { snapshot: 's_current', ref: 'r_select', option }, step);
    for (const i of [2, 3]) {
      expect(select('o_bad' + i, i)).toBeUndefined();
      window.complete('browser_select', { error: { code: 'A9_BROWSER_STALE_HANDLE' } }, i);
    }
    for (const [i, { ref }] of options.entries()) {
      expect(select(ref, i + 4)).toBeUndefined();
      window.complete('browser_select', { ok: true, matched: true }, i + 4);
    }
  });

  it.each([interactions[1], interactions[2], calls[4]])('audits failed $name without input or page data', async call => {
    const { loop, execute, audit } = fixture(PermissionMode.FULL_ACCESS, true, false, [call], true);
    execute.mockResolvedValueOnce({ payload: { ok: false, status: 'cancelled', data: secret } } as any);
    await loop.runTurn('inspect');
    const event = audit.mock.calls.find(([e]) => e.type === 'tool_end')![0];
    expect(JSON.parse(event.data.result)).toEqual({ ok: false, status: 'cancelled' });
  });

  it('allows a listed node after two fake references fail', () => {
    const progress = new A9ProgressWindow();
    progress.begin('browser_snapshot', {}, 1);
    progress.complete('browser_snapshot', { snapshot: 's_page', nodes: ['r_real'] }, 1);
    for (const i of [2, 3]) {
      expect(progress.begin('browser_wait', { until: 'gone', snapshot: 's_page', ref: 'r_bad' + i }, i)).toBeUndefined();
      progress.complete('browser_wait', { error: { code: 'A9_BROWSER_STALE_HANDLE' } }, i);
    }
    expect(progress.begin('browser_wait', { until: 'gone', snapshot: 's_page', ref: 'r_real' }, 4)).toBeUndefined();
  });

  it('does not publish partial input prose or repeat it after approval and a new turn', async () => {
    const { loop, execute, audit, sendStreamRequest } = fixture(PermissionMode.FULL_ACCESS, false);
    execute.mockResolvedValueOnce({ payload: { ok: true, matched: true },
      redact: (value: string) => value.split(secret).join('…') } as any);
    let exposedBeforeArguments = false;
    sendStreamRequest.mockReset()
      .mockImplementationOnce(async (_request, chunk) => {
        chunk({ content: secret.slice(0, 8) });
        chunk({ content: secret.slice(8) });
        exposedBeforeArguments = audit.mock.calls.some(([event]) => event.type === 'model_chunk');
        return { id: '1', content: secret, finishReason: 'tool_calls', toolCalls: [interactions[1]] };
      })
      .mockResolvedValueOnce({ id: '2', content: '后续说明 ' + secret, finishReason: 'stop' })
      .mockResolvedValue({ id: '3', content: 'done', finishReason: 'stop' });
    const pending = await loop.runTurn('input');
    expect(exposedBeforeArguments).toBe(false);
    const { approvalId, bindingDigest } = pending.pendingApproval!;
    const result = await loop.resumeAfterApproval({ approvalId, bindingDigest, decision: 'approved' });
    expect(execute.mock.calls[0][1].text === secret).toBe(true);
    await loop.runTurn('more');
    const projection = [pending, result, audit.mock.calls, sendStreamRequest.mock.calls, loop.getConversationHistory()];
    expect(JSON.stringify(projection).includes(secret)).toBe(false);
  });

  it.each([false, true])('projects every sibling after checking all input targets (protected=%s)', async sensitive => {
    const values = sensitive ? ['first "escaped" \\ value', 'second-credential'] : ['a', 'b'];
    const projected = sensitive ? 'Data saved … / …' : 'Data saved';
    const explanation = sensitive ? 'Data saved ' + values.join(' / ') : projected;
    const plan = (id: string) => ({ id, name: 'update_plan',
      arguments: JSON.stringify({ plan: '- Data saved', explanation }, null, 2) });
    const types = values.map((text, index) => ({
      id: 'type' + index, name: 'browser_type', arguments: JSON.stringify({ snapshot: 's_1', ref: 'r_' + index, text }),
    }));
    const lease = new Set<string>();
    const prepareType = jest.fn(async (args: Record<string, unknown>) => {
      if (sensitive) lease.add(String(args.text));
      return sensitive;
    });
    const redact = (value: string) => {
      for (const secret of lease) value = value.split(secret).join('…');
      return value;
    };
    const execute = jest.fn(async (name: string, _args: Record<string, unknown>) => {
      if (name === 'browser_close') lease.clear();
      return { payload: { ok: true, matched: true } };
    });
    const calls = [plan('before'), ...types, { id: 'close', name: 'browser_close', arguments: '{}' }, plan('after')];
    const sendStreamRequest = jest.fn()
      .mockResolvedValueOnce({ id: '1', content: explanation, finishReason: 'tool_calls', toolCalls: calls })
      .mockResolvedValueOnce({ id: '2', content: 'Data saved', finishReason: 'stop' });
    const events: any[] = [];
    let checkedBeforeFirstTool = 0;
    const loop = new A9AgentLoop({ workspaceRoot: '/mock', permissionMode: PermissionMode.FULL_ACCESS,
      provider: { sendStreamRequest }, runner: { execute: jest.fn() }, workspaceService: {} as A9WorkspacePort,
      autoApprove: () => true, browser: { execute, prepareType, redact },
      onAuditEvent(event) {
        if (event.type === 'tool_start' && event.data.callId === 'before') checkedBeforeFirstTool = prepareType.mock.calls.length;
        events.push(event);
      },
    });
    const result = await loop.runTurn('update the plan');
    expect(result.outcome).toBe('completed');
    expect(checkedBeforeFirstTool).toBe(2);
    expect(execute.mock.calls.slice(0, 2).map(([, args]) => args.text)).toEqual(values);
    expect(events.filter(e => e.type === 'plan_updated').map(e => e.data.explanation)).toEqual([projected, projected]);
    expect(events.filter(e => e.type === 'tool_start' && e.data.toolName === 'update_plan')
      .map(e => e.data.args.explanation)).toEqual([projected, projected]);
    expect(result.plan?.explanation).toBe(projected);
    const history = sendStreamRequest.mock.calls[1][0].messages.find((m: any) => m.toolCalls?.[0].id === 'before');
    expect(history.toolCalls.filter((tc: A9ModelToolCall) => tc.name === 'update_plan').map((tc: A9ModelToolCall) => tc.arguments))
      .toEqual([0, 1].map(() => sensitive ? JSON.stringify({ plan: '- Data saved', explanation: projected }) : calls[0].arguments));
    expect(history.content).toBe(sensitive ? '' : 'Data saved');
    if (sensitive) for (const value of values) {
      expect(JSON.stringify([result, events, loop.getConversationHistory()]).includes(value)).toBe(false);
    }
  });

  it.each([false, true])('keeps turn-scoped redaction active for managed callbacks after browser_close and clears after turn (protected=%s)', async sensitive => {
    const value = sensitive ? 'managed-secret-42' : 'a';
    const note = sensitive ? 'Data saved ' + value : 'Data saved';
    const expected = sensitive ? 'Data saved …' : 'Data saved';
    const lease = new Set<string>();
    const observedDuringStart: string[] = [];
    const observedDuringNextStep: string[] = [];
    const prepareType = jest.fn(async (args: Record<string, unknown>) => {
      if (sensitive) lease.add(String(args.text));
      return sensitive;
    });
    const redact = (text: string) => {
      for (const item of lease) text = text.split(item).join('…');
      return text;
    };
    const execute = jest.fn(async (name: string) => {
      if (name === 'browser_close') lease.clear();
      return { payload: { ok: true, matched: true } };
    });
    let loop!: A9AgentLoop;
    const managedProcesses = {
      start: jest.fn(async () => {
        expect(lease.size).toBe(0);
        observedDuringStart.push(loop.redactBrowserText(note));
        return { status: 'background_started' as const, handleId: 'h1', processStatus: 'running', cleanupRequired: true,
          exitCode: null, stdout: '', stderr: '', durationMs: 1, timedOut: false };
      }),
      read: jest.fn(() => ({ output: note })),
      stop: jest.fn(async () => ({ handleId: 'h1', status: 'stopped', exitCode: 0, cleanupRequired: false })),
    };
    const sendStreamRequest = jest.fn()
      .mockResolvedValueOnce({ id: '1', content: '', finishReason: 'tool_calls', toolCalls: [
        { id: 't1', name: 'browser_type', arguments: JSON.stringify({ snapshot: 's_1', ref: 'r_1', text: value }) },
        { id: 't2', name: 'browser_close', arguments: '{}' },
        { id: 't3', name: 'start_process', arguments: JSON.stringify({ command: 'echo tick' }) },
      ] })
      .mockImplementationOnce(async () => {
        observedDuringNextStep.push(loop.redactBrowserText(note));
        return { id: '2', content: note, finishReason: 'stop' };
      });
    loop = new A9AgentLoop({ workspaceRoot: '/mock', permissionMode: PermissionMode.FULL_ACCESS,
      provider: { sendStreamRequest }, runner: { execute: jest.fn() }, workspaceService: {} as A9WorkspacePort,
      autoApprove: () => true, browser: { execute, prepareType, redact }, managedProcesses });
    const result = await loop.runTurn('type, close, and start managed');
    expect(result.outcome).toBe('completed_with_warnings');
    expect(observedDuringStart).toEqual([expected]);
    expect(observedDuringNextStep).toEqual([expected]);
    expect(result.finalMessage).toBe(expected);
    // Once the turn ends and the browser lease is closed, batchBrowserInputs is released.
    expect(loop.redactBrowserText(note)).toBe(note);
  });

  it.each(['browser_click', 'browser_wait'])('bounds ineffective %s while tracking navigation progress', tool => {
    const progress = new A9ProgressWindow();
    const args = { snapshot: 's_a', ref: 'r_a' };
    for (const step of [1, 2, 3, 4]) {
      expect(progress.begin(tool, args, step)).toBeUndefined();
      progress.complete(tool, { navEpoch: Math.min(3, step), elapsedMs: step }, step);
    }
    expect(progress.begin(tool, args, 5)).toBeDefined();
  });

  it.each([true, false])('delivers pixels only to the next vision request (vision=%s)', async images => {
    const { loop, execute, audit, sendStreamRequest } = fixture(PermissionMode.READ_ONLY, images);
    const result = await loop.runTurn('browse', { toolScenario: 'browser' });
    expect(result.toolCallsExecuted).toBe(6);
    expect(execute.mock.calls.map(args => args[0])).toEqual(BROWSER_READ_TOOLS.slice(0, 6));
    const requests = sendStreamRequest.mock.calls;
    expect(JSON.stringify(requests[1][0]).includes(png.toString('base64'))).toBe(images);
    expect(JSON.stringify(requests[1][0])).toContain(images ? 'prepared_for_next_request' : 'local_only');
    await loop.runTurn('more');
    expect(JSON.stringify([requests[2], audit.mock.calls, loop.getConversationHistory()])).not.toContain(png.toString('base64'));
    expect(JSON.stringify(audit.mock.calls)).not.toContain('npm test PASS');
  });

  it('does not verify a file change from browser text in a development batch', async () => {
    const { loop, execute } = fixture(PermissionMode.FULL_ACCESS, false, true);
    expect(await loop.runTurn('edit and inspect', { toolScenario: 'browser' })).toMatchObject({
      verification: 'unverified', toolCallsExecuted: 7,
    });
    expect(execute).toHaveBeenCalledTimes(6);
  });

  it('keeps bounded whole envelopes, including plain text with backslashes', () => {
    const data = '<untrusted_browser_data>\nC:\\docs\n</untrusted_browser_data>';
    expect(projectObservation('browser_text', { data }, {}, 8192, x => x).content).toContain(data);
    const preview = projectObservation('browser_snapshot', { data: data.replace('docs', 'x'.repeat(9000)) });
    expect(preview.truncated).toBe(true);
    expect(preview.content.length).toBeLessThanOrEqual(8192);
    expect(preview.content).not.toContain('<untrusted_');
  });

  it.each([
    { refs: ['r_1', 'r_2', 'r_3'], expected: ['r_1', 'r_2', 'r_3'], outcome: 'completed' },
    { refs: ['r_1', 'r_1', 'r_1'], expected: ['r_1', 'r_1'], outcome: 'stuck' },
  ])('dispatches browser_text for $refs until $outcome', async ({ refs, expected, outcome }) => {
    const toolCalls = refs.map((ref, index) => ({ name: 'browser_text', id: String(index),
      arguments: JSON.stringify({ snapshot: 's_a', ref }) }));
    const { loop, execute } = fixture(PermissionMode.READ_ONLY, false, false, toolCalls);
    execute.mockImplementation(async (_name, { ref }) => {
      const text = ref === 'r_3' ? 'different' : 'same';
      return { payload: { ok: true, snapshot: 's_a', data: '<untrusted_browser_data>\n' + text + '\n</untrusted_browser_data>' } };
    });
    const result = await loop.runTurn('browse', { toolScenario: 'browser' });
    const seen = execute.mock.calls.map(([, args]) => args.ref);
    expect({ outcome: result.outcome, seen }).toEqual({ outcome, seen: expected });
  });

  it.each(['frame', 'cursor'])('preserves distinct %s targets with identical results', field => {
    const window = new A9ProgressWindow();
    for (const step of [1, 2, 3]) {
      const target = { [field]: field[0] + '_' + step };
      expect(window.begin('browser_snapshot', target, step)).toBeUndefined();
      window.complete('browser_snapshot', { data: 'same' }, step);
    }
  });

  it('distinguishes scrolling from repeated attempts at the boundary', () => {
    const window = new A9ProgressWindow();
    const args = { snapshot: 's_a', direction: 'down' };
    for (const step of [1, 2, 3, 4]) {
      expect(window.begin('browser_scroll', args, step)).toBeUndefined();
      window.complete('browser_scroll', { movedPx: step <= 2 ? 600 : 0, position: Math.min(step, 2) * 600 }, step);
    }
    expect(window.begin('browser_scroll', args, 5)).toBeDefined();
  });

  it('keeps the title only in the untrusted body, including mixed port responses', () => {
    const data = '<untrusted_browser_data>\nremote title\n</untrusted_browser_data>';
    const observation = projectObservation('browser_open', { ok: true, title: 'remote title', data });
    expect(observation.content).toBe('{"ok":true}\n' + data);
    expect(observation.foldedFact).not.toContain('remote title');
  });

  it('compares semantic pages independently of host handles', () => {
    const window = new A9ProgressWindow();
    for (const step of [1, 2]) {
      window.begin('browser_snapshot', {}, step);
      window.complete('browser_snapshot', { data: 'r_' + step + ' heading', snapshot: 's_' + step,
        frame: 'f_' + step, cursor: 'c_' + step }, step);
    }
    expect(window.begin('browser_snapshot', {}, 3)).toBeDefined();
    window.reset();
    for (const step of [1, 2, 3]) {
      expect(window.begin('browser_text', { snapshot: 's_' + step }, step)).toBeUndefined();
      window.complete('browser_text', { data: 'r_' + step + ' is a real identifier in the article' }, step);
    }
    window.reset();
    for (const step of [1, 2, 3]) {
      expect(window.begin('browser_snapshot', {}, step)).toBeUndefined();
      window.complete('browser_snapshot', { snapshot: 's_' + step, offset: step }, step);
    }
  });

  it('H-02 streams model_chunk in real time without duplication when browser port has no active lease', async () => {
    let activeLease = false;
    const chunks: string[] = [];
    const seenMidStream: number[] = [];
    const sendStreamRequest = jest.fn().mockImplementation(async (_request, onChunk) => {
      onChunk({ content: 'hello ' });
      seenMidStream.push(chunks.length);
      onChunk({ content: 'world' });
      seenMidStream.push(chunks.length);
      return { id: 's1', content: 'hello world', finishReason: 'stop' };
    });
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      permissionMode: PermissionMode.FULL_ACCESS,
      provider: { sendStreamRequest },
      runner: { execute: jest.fn() },
      workspaceService: {} as A9WorkspacePort,
      browser: { execute: jest.fn(), hasActiveLease: () => activeLease },
      onAuditEvent: event => { if (event.type === 'model_chunk') chunks.push(String(event.data.content)); },
    });
    await loop.runTurn('plain coding question', { toolScenario: 'general' });
    expect(seenMidStream).toEqual([1, 2]);
    expect(chunks).toEqual(['hello ', 'world']);

    // Once a browser lease is active, chunks are buffered until assembly.
    activeLease = true;
    chunks.length = 0;
    seenMidStream.length = 0;
    await loop.runTurn('browser active question', { toolScenario: 'browser' });
    expect(seenMidStream).toEqual([0, 0]);
    expect(chunks).toEqual(['hello world']);
  });

  it('H-02 keeps buffering for the rest of a turn after sensitive browser_type and browser_close, then resumes streaming next turn', async () => {
    let activeLease = true;
    const leaseSecrets = new Set<string>();
    const chunks: string[] = [];
    let midStreamStep2 = -1;
    let midStreamNextTurn = -1;
    const secretVal = 'tok-secret-h02';
    const sendStreamRequest = jest.fn()
      .mockImplementationOnce(async () => ({
        id: '1', content: '', finishReason: 'tool_calls',
        toolCalls: [
          { id: 't1', name: 'browser_type', arguments: JSON.stringify({ snapshot: 's_1', ref: 'r_1', text: secretVal }) },
          { id: 't2', name: 'browser_close', arguments: '{}' },
        ],
      }))
      .mockImplementationOnce(async (_req, onChunk) => {
        onChunk({ content: 'done ' + secretVal });
        midStreamStep2 = chunks.length;
        return { id: '2', content: 'done ' + secretVal, finishReason: 'stop' };
      })
      .mockImplementationOnce(async (_req, onChunk) => {
        onChunk({ content: 'next-turn' });
        midStreamNextTurn = chunks.length;
        return { id: '3', content: 'next-turn', finishReason: 'stop' };
      });
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      permissionMode: PermissionMode.FULL_ACCESS,
      provider: { sendStreamRequest },
      runner: { execute: jest.fn() },
      workspaceService: {} as A9WorkspacePort,
      autoApprove: () => true,
      browser: {
        hasActiveLease: () => activeLease,
        prepareType: async args => { leaseSecrets.add(String(args.text)); return true; },
        redact: text => [...leaseSecrets].reduce((acc, s) => acc.split(s).join('…'), text),
        execute: async name => {
          if (name === 'browser_close') { activeLease = false; leaseSecrets.clear(); }
          return { payload: { ok: true, matched: true } };
        },
      },
      onAuditEvent: event => { if (event.type === 'model_chunk') chunks.push(String(event.data.content)); },
    });
    const first = await loop.runTurn('login and close');
    expect(midStreamStep2).toBe(0);
    expect(first.finalMessage).toBe('done …');
    expect(chunks.join('')).not.toContain(secretVal);

    chunks.length = 0;
    await loop.runTurn('regular chat', { toolScenario: 'general' });
    expect(midStreamNextTurn).toBe(1);
    expect(chunks).toEqual(['next-turn']);
  });

  it('H-02 fails closed to buffering when hasActiveLease throws', async () => {
    const chunks: string[] = [];
    let midStream = -1;
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      permissionMode: PermissionMode.FULL_ACCESS,
      provider: {
        sendStreamRequest: async (_req, onChunk) => {
          onChunk({ content: 'buffered', index: 0 });
          midStream = chunks.length;
          return { id: '1', content: 'buffered', finishReason: 'stop' };
        },
      },
      runner: { execute: jest.fn() },
      workspaceService: {} as A9WorkspacePort,
      browser: { execute: jest.fn(), hasActiveLease: () => { throw new Error('boom'); } },
      onAuditEvent: event => { if (event.type === 'model_chunk') chunks.push(String(event.data.content)); },
    });
    await loop.runTurn('hi', { toolScenario: 'general' });
    expect(midStream).toBe(0);
    expect(chunks).toEqual(['buffered']);
  });

  it('H-02 buffers browser scenario same-response prose before browser_open + browser_type even without a lease, and streams when browser_type is absent', async () => {
    const marker = 'SYNTHETIC_PRE_OPEN_MARKER_99';
    const runCase = async (
      permissionMode: PermissionMode,
      toolScenario: 'browser' | 'general' | 'all' | undefined,
      withCalls: boolean,
    ) => {
      const chunks: string[] = [];
      let midSse = false;
      const sendStreamRequest = jest.fn()
        .mockImplementationOnce(async (_req, onChunk) => {
          onChunk({ content: marker, index: 0 });
          midSse = chunks.length > 0;
          if (!withCalls) return { id: '1', content: marker, finishReason: 'stop' };
          return {
            id: '1',
            content: marker,
            finishReason: 'tool_calls',
            toolCalls: [
              { id: 'o1', name: 'browser_open', arguments: JSON.stringify({ url: 'http://127.0.0.1:1/' }) },
              { id: 't1', name: 'browser_type', arguments: JSON.stringify({ snapshot: 's_1', ref: 'r_1', text: marker }) },
            ],
          };
        })
        .mockResolvedValue({ id: '2', content: 'done', finishReason: 'stop' });
      const loop = new A9AgentLoop({
        workspaceRoot: '/mock',
        permissionMode,
        provider: { sendStreamRequest },
        runner: { execute: jest.fn() },
        workspaceService: {} as A9WorkspacePort,
        autoApprove: () => true,
        browser: {
          hasActiveLease: () => false,
          execute: async () => ({ payload: { ok: false, error: { code: 'A9_BROWSER_OPEN_REQUIRED' } } }),
        },
        onAuditEvent: event => { if (event.type === 'model_chunk') chunks.push(String(event.data.content)); },
      });
      await loop.runTurn('test', toolScenario ? { toolScenario } : {});
      return { midSse, chunks };
    };

    // browser scenario (FULL_ACCESS, no lease) + browser_open + browser_type: never emit marker mid-SSE or persisted.
    const browserSameResp = await runCase(PermissionMode.FULL_ACCESS, 'browser', true);
    expect(browserSameResp.midSse).toBe(false);
    expect(browserSameResp.chunks.some(c => c.includes(marker))).toBe(false);

    // Explicit 'all' and omitted scenario advertise browser_type in FULL_ACCESS -> buffered.
    expect((await runCase(PermissionMode.FULL_ACCESS, 'all', true)).midSse).toBe(false);
    expect((await runCase(PermissionMode.FULL_ACCESS, undefined, true)).midSse).toBe(false);

    // general scenario (FULL_ACCESS, no lease): real-time streaming, emitted once.
    const generalPlain = await runCase(PermissionMode.FULL_ACCESS, 'general', false);
    expect(generalPlain.midSse).toBe(true);
    expect(generalPlain.chunks).toEqual([marker]);

    // browser scenario in READ_ONLY (no lease, browser_type not registered): real-time streaming, emitted once.
    const browserReadOnly = await runCase(PermissionMode.READ_ONLY, 'browser', false);
    expect(browserReadOnly.midSse).toBe(true);
    expect(browserReadOnly.chunks).toEqual([marker]);
  });

  it('H-02 switches to buffering when tool_catalog_enable exposes browser_type in a non-browser scenario', async () => {
    const chunks: string[] = [];
    const midSseByStep: boolean[] = [];
    const sendStreamRequest = jest.fn()
      .mockImplementationOnce(async (_req, onChunk) => {
        onChunk({ content: 'step1', index: 0 });
        midSseByStep.push(chunks.length > 0);
        return {
          id: '1', content: 'step1', finishReason: 'tool_calls',
          toolCalls: [{ id: 'e1', name: 'tool_catalog_enable', arguments: JSON.stringify({ name: 'browser_type' }) }],
        };
      })
      .mockImplementationOnce(async (_req, onChunk) => {
        const before = chunks.length;
        onChunk({ content: 'step2-secret', index: 0 });
        midSseByStep.push(chunks.length > before);
        return { id: '2', content: 'step2-secret', finishReason: 'stop' };
      });
    const loop = new A9AgentLoop({
      workspaceRoot: '/mock',
      permissionMode: PermissionMode.FULL_ACCESS,
      provider: { sendStreamRequest },
      runner: { execute: jest.fn() },
      workspaceService: {} as A9WorkspacePort,
      browser: { execute: jest.fn(), hasActiveLease: () => false },
      onAuditEvent: event => { if (event.type === 'model_chunk') chunks.push(String(event.data.content)); },
    });
    await loop.runTurn('enable browser_type', { toolScenario: 'general' });
    expect(midSseByStep).toEqual([true, false]);
    expect(chunks).toEqual(['step1', 'step2-secret']);
  });
});
