import { auditSummary, projectObservation } from '../src/a9-tool-observation';
import { assembleWithinBudget } from '../src/a9-context-budget';
import type { A9LoopMessage } from '../src';

it.each(['shell', 'run_python'])('shares the escaped budget between both %s streams and borrows unused space', tool => {
  const data = { status: 'failed', exitCode: 7, timedOut: true, residueRisk: true, outputProtocolVersion: 3,
    truncated: false, stdout: 'OUT' + '😀"\\'.repeat(2000) + 'EOF', stderr: 'ERR' + '😀"\\'.repeat(2000) + 'E_UNIQUE' };
  for (const limit of [512, 513, 514, 1024, 16384]) {
    const preview = projectObservation(tool, data, {}, limit);
    expect(preview.truncated).toBe(true);
    expect(preview.content.length).toBeLessThanOrEqual(limit);
    expect(preview.content).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    const result = JSON.parse(preview.content);
    expect(result).toMatchObject({ status: 'failed', exitCode: 7, timedOut: true, residueRisk: true,
      outputProtocolVersion: 3, truncated: false, omitted: true });
    expect(result.stdout).toMatch(/^OUT.*\n.*\n.*EOF$/);
    expect(result.stderr).toMatch(/^ERR.*\n.*\n.*E_UNIQUE$/);
    expect(Math.abs(result.stderr.length - result.stdout.length)).toBeLessThan(12);
    expect(preview.content).not.toMatch(/logs?|重跑/i);
  }
  const logs = { stdout: 'out.log', stderr: 'err.log' };
  const borrowed = projectObservation(tool, { ...data, stdout: '' }, { logPaths: logs }, 1024);
  expect(JSON.parse(borrowed.content).logPaths).toEqual(logs);
  expect(borrowed.content.length).toBeGreaterThan(990);
});

it.each(['shell', 'run_python'])('R1-B3 preserves both %s tails in 160 escaped characters', tool => {
  const text = '"\\\n\u0001😀𐀀'.repeat(2000);
  const data = { exitCode: 37, stdout: text + 'OUT_END', stderr: text + 'E_ONLY' };
  const { content } = projectObservation(tool, data, {}, 160);
  expect(content.length).toBeLessThanOrEqual(160);
  const result = JSON.parse(content);
  expect(result).toMatchObject({ exitCode: 37, stdout: expect.stringMatching(/OUT_END$/), stderr: expect.stringMatching(/E_ONLY$/) });
  expect(result.stdout + result.stderr).not.toMatch(/[\uD800-\uDFFF]/u);
});

it('R1-B3 charges a control-heavy head at its escaped length before sharing space with the tail', () => {
  const text = ('\u0001'.repeat(10) + '😀\\\n"').repeat(1000);
  const data = { exitCode: 37, timedOut: false, residueRisk: false, stdout: text + 'OUT_END', stderr: text + 'E_ONLY' };
  const { content } = projectObservation('shell', data, {}, 160);
  expect(content.length).toBeLessThanOrEqual(160);
  const result = JSON.parse(content);
  expect(result).toMatchObject({ exitCode: 37, timedOut: false, residueRisk: false,
    stdout: expect.stringMatching(/OUT_END$/), stderr: expect.stringMatching(/E_ONLY$/) });
  expect(result.stdout + result.stderr).not.toMatch(/[\uD800-\uDFFF]/u);
});

it('redacts the complete stream before either boundary can split a secret', () => {
  const payload = { stdout: 'sensitive-123'.repeat(2000), stderr: 'E_UNIQUE', exitCode: 1 };
  const result = projectObservation('shell', payload, {}, 512, text => text.replace(/sensitive-123/g, '*'));
  expect(JSON.parse(result.content).stdout).toMatch(/^\*+\n.*\n\*+$/);
  expect(result.foldedFact).not.toContain('sensitive');
});

it('does not charge a clipped line or a producer byte-limit fragment as displayed', () => {
  const data = { path: '中文 a', startLine: 9, linesRead: 3, totalLines: 40, truncated: true,
    truncationReasons: ['byte_limit'], content: '9: first\n10: second\n11: ' + 'x'.repeat(2000) + '\n[preview truncated: byte limit]' };
  const result = projectObservation('read', data, {}, 350);
  expect(JSON.parse(result.content)).toMatchObject({ path: data.path, startLine: 9, linesRead: 2, endLine: 10,
    content: '9: first\n10: second', truncated: true, omitted: true });
  expect(JSON.parse(projectObservation('read', { content: 'x'.repeat(500) }, {}, 200).content))
    .toMatchObject({ linesRead: 0, hint: expect.stringContaining('缩小') });
});

it.each(['entries', 'matches'])('retains only complete %s and never invents a cursor', key => {
  const data = { [key]: [{ name: 'first' }, { name: 'x'.repeat(2000) }], truncated: true };
  const result = JSON.parse(projectObservation(key === 'entries' ? 'list' : 'search', data, { path: 'src' }, 256).content);
  expect(result).toMatchObject({ path: 'src', [key]: [{ name: 'first' }], shown: 1, hint: expect.stringContaining('缩小') });
  expect(result).not.toHaveProperty('nextCursor');
});

it('retains document units without mutating the source and uses the first omitted index', () => {
  const units = [{ index: 7, text: 'first' }, { index: 8, text: 'x'.repeat(2000) }];
  const data = { units, nextStart: 9, sha256: 'digest' };
  const result = projectObservation('document_read', data, {}, 256);
  expect(JSON.parse(result.content)).toMatchObject({ units: [units[0]], nextStart: 8, sha256: 'digest' });
  expect(data.units).toHaveLength(2);
  expect(data.nextStart).toBe(9);
});

it('keeps partial writes, rollback and verification facts ahead of large details', () => {
  const summary = { status: 'partial', noOp: false, rollbackAvailable: true, changedCount: 2, failedCount: 1,
    planId: 'plan', verification: { status: 'failed' } };
  const result = projectObservation('batch_organize', { details: 'x'.repeat(2000), ...summary }, {}, 300);
  expect(JSON.parse(result.content)).toMatchObject(summary);
  expect(result.content).not.toMatch(/rerun|重跑/i);
});

it('keeps a bounded error when the fixed fields overflow and never splits JSON', () => {
  const data = { status: 'x'.repeat(2048), error: { code: 'A9_FAILED', message: 'long' } };
  for (const limit of [2, 3, 16, 48, 256]) {
    const result = projectObservation('write', data, {}, limit);
    expect(result.content.length).toBeLessThanOrEqual(limit);
    expect(() => JSON.parse(result.content)).not.toThrow();
    if (limit >= 48) expect(JSON.parse(result.content)).toEqual({ code: 'A9_FAILED', omitted: true });
  }
});

it('falls back from a folded fact to a minimal earlier receipt only, counting it once', () => {
  const messages: A9LoopMessage[] = [{ role: 'user', content: 'x' },
    { role: 'tool', content: 'x'.repeat(500), toolCallId: 'a' }, { role: 'tool', content: 'last', toolCallId: 'b' }];
  const foldedFacts = new WeakMap([[messages[1], 'fact'.repeat(30)]]);
  const reduced = assembleWithinBudget(messages, { fixedPrefixCount: 0, budgetChars: 15, foldedFacts });
  expect(reduced.messages.slice(1)).toEqual([{ role: 'tool', content: '...', toolCallId: 'a' }, messages[2]]);
  expect(reduced.stats.elidedToolResults).toBe(1);
  expect(reduced.budgetExceeded).toBe(false);
});

it('keeps a late failed batch operation, unknown recovery and residual risk visible', () => {
  const data = { status: 'stopped', planId: 'approved-plan', operations: [
    { status: 'succeeded', destination: 'x'.repeat(3000), recovery: 'recorded' },
    { status: 'failed', recovery: 'unknown', residualTemporary: 'tmp' },
  ] };
  const result = projectObservation('batch_organize', data, {}, 300);
  for (const message of [result.content, result.foldedFact]) {
    expect(JSON.parse(message)).toMatchObject({ status: 'stopped', planId: 'approved-plan', recovery: 'unknown',
      residueRisk: true, operationCounts: { succeeded: 1, failed: 1 } });
    expect(message).not.toMatch(/重跑|缩小查询/);
  }
});

it.each([512, 16384])('B2 resumes exactly at the first unshown managed entry at %i chars', limit => {
  const nonce = 'b'.repeat(32);
  const entries = [{ seq: 1, stream: 'stdout', text: 'head' }, { seq: 2, stream: 'stderr', text: '"'.repeat(8188) }];
  const data = { status: 'running', entries, nextCursor: nonce + '.3.0', oldestCursor: nonce + '.1.0' };
  const r = projectObservation('read_process_output', data, {}, limit);
  expect(JSON.parse(r.content)).toMatchObject({ shown: 1, entries: [entries[0]], nextCursor: nonce + '.2.0' });
  expect(JSON.parse(r.foldedFact)).not.toHaveProperty('nextCursor');
  const none = projectObservation('read_process_output', { ...data, entries: entries.slice(1) }, {}, limit);
  expect(JSON.parse(none.content)).not.toHaveProperty('nextCursor');
  const unknown = projectObservation('read_process_output', { ...data, nextCursor: 'opaque' }, {}, limit);
  expect(JSON.parse(unknown.content)).not.toHaveProperty('nextCursor');
  expect(JSON.parse(projectObservation('read_process_output', data, {}, 40000).content)).toEqual(data);
});

it.each([[375, 214], [16384, 16223]])('B3 reserves diagnostics before V3 optional details at %i chars', (limit, size) => {
  const data = { status: 'failed', exitCode: 7, timedOut: false, residueRisk: true, outputProtocolVersion: 3,
    truncated: false, stdout: 'x'.repeat(30000), stderr: 'E_ONLY', outputSummary: { details: 'x'.repeat(size) } };
  const r = projectObservation('shell', data, {}, limit);
  expect(r.content.length).toBeLessThanOrEqual(limit);
  expect(JSON.parse(r.content)).toMatchObject({ exitCode: 7, timedOut: false, residueRisk: true, stderr: 'E_ONLY',
    stdout: expect.stringMatching(/^x/), outputProtocolVersion: 3 });
});

it('B3 rejects an oversized status independently of exit code and stderr', () => {
  const r = projectObservation('shell', { status: 'x'.repeat(40000), exitCode: 37, stdout: 'x'.repeat(20000),
    timedOut: false, residueRisk: true, stderr: 'E_ONLY' });
  expect(r.content.length).toBeLessThanOrEqual(16384);
  expect(JSON.parse(r.content)).toMatchObject({ exitCode: 37, timedOut: false, residueRisk: true, stderr: 'E_ONLY' });
  expect(JSON.parse(r.foldedFact)).toMatchObject({ exitCode: 37, residueRisk: true });
});

it('B5 matches bcf2b349 character and token costs at the exact 16000 boundary', () => {
  const messages: A9LoopMessage[] = [{ role: 'user', content: 'x'.repeat(15989) },
    { role: 'assistant', content: '', toolCalls: ['a', 'b'].map(id => ({ id, name: 'read', arguments: '{}' })) },
    { role: 'tool', toolCallId: 'a', content: 'OLD EARLIER OBSERVATION' }, { role: 'tool', toolCallId: 'b', content: 'last' }];
  const actual = assembleWithinBudget(messages, { fixedPrefixCount: 0, budgetChars: 16000, budgetTokens: 4036 });
  expect(actual.stats).toMatchObject({ estimatedChars: 16000, estimatedTokens: 4036, elidedToolResults: 1 });
  expect(actual.budgetExceeded).toBe(false);
  expect(actual.messages).toEqual([messages[0], messages[1], { ...messages[2], content: '...' }, messages[3]]);
});

it('B2 uses the next entry boundary even when the last producer entry ends at a partial offset', () => {
  const nonce = 'a'.repeat(32);
  const page = { entries: [{ seq: 8, stream: 'stdout', text: 'end of entry eight' },
    { seq: 9, stream: 'stderr', text: 'x'.repeat(800) }], nextCursor: nonce + '.9.800' };
  const projected = projectObservation('read_process_output', page, {}, 256);
  expect(JSON.parse(projected.content)).toMatchObject({ shown: 1, nextCursor: nonce + '.9.0' });
  const mismatched = projectObservation('read_process_output', { ...page, oldestCursor: 'b'.repeat(32) + '.7.0' }, {}, 256);
  expect(JSON.parse(mismatched.content)).not.toHaveProperty('nextCursor');
});

it('keeps publication, identity and failure facts when folding a large edit', () => {
  const artifactCheck = { kind: 'workspace_write', identityVerified: false, matched: false,
    mismatchReason: 'identity_unverified', expectedSha256: 'a'.repeat(64) };
  const payload = { published: true, artifactCheck, error: { code: 'A9_ARTIFACT_CHECK_FAILED', message: '文件已发布，但核验失败。' },
    feedback: { unifiedDiff: 'x'.repeat(20_000) } };
  const result = projectObservation('edit', payload, {}, 1024);
  for (const text of [result.content, result.foldedFact]) {
    expect(JSON.parse(text)).toMatchObject({ published: true, artifactCheck, error: payload.error });
  }
});

it('H-02 serializes non-error tool observations as compact JSON while keeping envelopes and auditSummary intact', () => {
  const payload = { ok: true, entries: [{ name: 'a.ts', size: 12 }, { name: 'b.ts', size: 34 }], total: 2 };
  const obs = projectObservation('list', payload, {}, 16_384);
  expect(obs.truncated).toBe(false);
  expect(obs.content).toBe(JSON.stringify(payload));
  expect(obs.content).not.toContain('\n  ');
  expect(obs.content.length).toBeLessThan(JSON.stringify(payload, null, 2).length);
  const envelope = '<untrusted_browser_data>\nhello\n</untrusted_browser_data>';
  expect(projectObservation('browser_text', { ok: true, data: envelope }, {}, 8192).content)
    .toBe(JSON.stringify({ ok: true }) + '\n' + envelope);
  expect(auditSummary(payload, false)).toBe(JSON.stringify(payload, null, 2));
});
