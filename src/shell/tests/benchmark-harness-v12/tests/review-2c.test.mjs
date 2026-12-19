import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runClusterCli } from '../cluster.mjs';
import { runWarmupProbe } from '../engine/probe.mjs';
import { BatchLedger, createLiveProvider, DEFAULT_BUDGET } from '../engine/provider.mjs';
import { createV12Scope } from '../engine/scope.mjs';
import { analyzeToolStats, runTrial } from '../engine/worker.mjs';
import { createL3Judge, extractJsonObject, formatFactsSummary, L3_SYSTEM_PROMPT } from '../judge-l3.mjs';
import { isValidCheckFile } from '../lib/code-runner.mjs';
import { sanitizePublicString, writeMultiSheetXlsxFile } from '../lib/fs-utils.mjs';
import { discoverTasks } from '../lib/task-loader.mjs';
import { checkNoRestrictedInFiles } from '../lib/verify-helpers.mjs';
import { runBatch } from '../run.mjs';

function sseFrame(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

async function withServer(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(r => { server.closeAllConnections(); server.close(r); }));
  return `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
}

describe('Stage 2c-1 regression suite (B1-B9 + S1-S8)', () => {
  it('B1: BatchLedger does not double-count inFlightRequests and tracks concurrent token reservations + error usage', async t => {
    const ledger = new BatchLedger({ maxRequests: 4, maxInputTokens: 1000, maxOutputTokens: 400 });
    const r1 = ledger.reserve('execution', false, { estimatedInputTokens: 200, maxOutputTokens: 100 });
    const r2 = ledger.reserve('execution', false, { estimatedInputTokens: 200, maxOutputTokens: 100 });
    const r3 = ledger.reserve('execution', false, { estimatedInputTokens: 200, maxOutputTokens: 100 });
    const r4 = ledger.reserve('execution', false, { estimatedInputTokens: 200, maxOutputTokens: 100 });
    assert.equal(ledger.totals().requests, 4);
    assert.equal(ledger.inFlightRequests, 4);
    assert.throws(() => ledger.reserve('execution'), err => err.code === 'LIVE_BATCH_BUDGET');
    ledger.settle('execution', { ...r1, inputTokens: 10, outputTokens: 5 });
    ledger.settle('execution', { ...r2, inputTokens: 10, outputTokens: 5 });
    ledger.settle('execution', { ...r3, inputTokens: 10, outputTokens: 5 });
    ledger.settle('execution', { ...r4, inputTokens: 10, outputTokens: 5 });
    assert.equal(ledger.inFlightRequests, 0);
    assert.equal(ledger.reservedInputTokens, 0);

    // Concurrent token cap blocks over-reservation
    const tokLedger = new BatchLedger({ maxRequests: 10, maxInputTokens: 100, maxOutputTokens: 100 });
    tokLedger.reserve('execution', false, { estimatedInputTokens: 80, maxOutputTokens: 10 });
    assert.throws(() => tokLedger.reserve('execution', false, { estimatedInputTokens: 30, maxOutputTokens: 10 }), /LIVE_BATCH_BUDGET/);

    // Usage on SSE length error is still accounted
    const endpoint = await withServer(t, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseFrame({ model: 'mimo-v2.6-flash', choices: [{ delta: { content: 'cut' }, finish_reason: 'length' }], usage: { prompt_tokens: 77, completion_tokens: 33 } }));
      res.end('data: [DONE]\n\n');
    });
    const errLedger = new BatchLedger();
    const provider = createLiveProvider({ endpoint, ledger: errLedger });
    await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: 'hi' }] }), err => err.scenarioFailureCode === 'length');
    assert.equal(errLedger.totals().inputTokens, 77);
    assert.equal(errLedger.totals().outputTokens, 33);
    assert.equal(DEFAULT_BUDGET.maxRequests >= 2500, true); // S5
  });

  it('B2: HTTP 402 is fatal, completeJson degrades on HTTP 400 response_format, and runWarmupProbe verifies JSON channel', async t => {
    const endpoint402 = await withServer(t, (_req, res) => { res.writeHead(402).end('no quota'); });
    const p402 = createLiveProvider({ endpoint: endpoint402, retryBaseMs: 5 });
    await assert.rejects(() => p402.complete({ messages: [{ role: 'user', content: 'x' }] }), err => err.code === 'LIVE_UPSTREAM_QUOTA' && err.fatal === true);

    const seenFormats = [];
    const endpoint = await withServer(t, async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(sseFrame({ model: 'mimo-v2.6-flash', choices: [{ delta: { content: 'A9-STREAM-PROBE' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } }));
        res.end('data: [DONE]\n\n');
        return;
      }
      seenFormats.push(Boolean(body.response_format));
      if (body.response_format) {
        res.writeHead(400).end('response_format unsupported');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'mimo-v2.6-flash',
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      }));
    });
    const provider = createLiveProvider({ endpoint, retryBaseMs: 5 });
    const probe = await runWarmupProbe(provider, { checkJson: true });
    assert.equal(probe.ok, true);
    assert.equal(probe.jsonProbe.ok, true);
    assert.equal(provider.jsonFormatSupported, false);
    // Subsequent call must not send response_format again
    await provider.completeJson({ messages: [{ role: 'user', content: 'again' }] });
    assert.deepEqual(seenFormats, [true, false, false]);
  });

  it('B3: extractJsonObject tolerates <think>, preamble, trailing text, and unanchored fences', () => {
    assert.deepEqual(extractJsonObject('<think>internal reasoning</think>\n{"a":1}'), { a: 1 });
    assert.deepEqual(extractJsonObject('好的，以下是结果：\n{"a":2}\n以上。'), { a: 2 });
    assert.deepEqual(extractJsonObject('结果如下：\n```json\n{"a":3}\n```\n谢谢'), { a: 3 });
    assert.deepEqual(extractJsonObject('{"a":4}\n尾注'), { a: 4 });
  });

  it('B4 & S8: rejects model identity drift, non-SSE content-type, and NODE_OPTIONS', async t => {
    assert.throws(() => createLiveProvider({ endpoint: 'https://api.example.com/v1', env: { NODE_OPTIONS: '--inspect' } }), /LIVE_TRANSPORT_ENVIRONMENT_INVALID/);

    const driftEndpoint = await withServer(t, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseFrame({ model: 'unexpected-model-999', choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
      res.end('data: [DONE]\n\n');
    });
    const pDrift = createLiveProvider({ endpoint: driftEndpoint, model: 'mimo-v2.6-flash' });
    await assert.rejects(() => pDrift.complete({ messages: [{ role: 'user', content: 'hi' }] }), err => err.code === 'LIVE_UPSTREAM_IDENTITY_MISMATCH' && err.fatal);

    const nonSseEndpoint = await withServer(t, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });
    const pNonSse = createLiveProvider({ endpoint: nonSseEndpoint });
    await assert.rejects(() => pNonSse.complete({ messages: [{ role: 'user', content: 'hi' }] }), err => err.code === 'LIVE_UPSTREAM_NOT_SSE');
  });

  it('B5 & B6: scope hides tool_catalog_enable when all allowedTools are visible, accepts {}, and strips embedded <environment_facts>', () => {
    const scope = createV12Scope({ allowedTools: ['read', 'knowledge_search'], needsCodeSandbox: false });
    const allVisible = scope.projectPayload({
      messages: [{ role: 'system', content: 'Base prompt.\n\n<environment_facts>\nos=darwin\n</environment_facts>\n\nTail prompt.' }],
      tools: [
        { type: 'function', function: { name: 'read', parameters: { type: 'object' } } },
        { type: 'function', function: { name: 'knowledge_search', parameters: { type: 'object' } } },
        { type: 'function', function: { name: 'tool_catalog_enable', parameters: { type: 'object' } } },
      ],
    });
    assert.deepEqual(allVisible.tools.map(t => t.function.name), ['read', 'knowledge_search']);
    assert.equal(allVisible.messages[0].content, 'Base prompt.\n\nTail prompt.');

    const partial = scope.projectPayload({
      messages: [],
      tools: [
        { type: 'function', function: { name: 'read', parameters: { type: 'object' } } },
        { type: 'function', function: { name: 'tool_catalog_enable', parameters: { type: 'object' } } },
      ],
    });
    assert.deepEqual(partial.tools.map(t => t.function.name), ['read', 'tool_catalog_enable']);
    assert.deepEqual(partial.tools[1].function.parameters.properties.name.enum, ['knowledge_search']);

    // tool_catalog_enable({}) is allowed; disallowed name is blocked
    assert.equal(scope.checkToolCall({ id: 'c1', name: 'tool_catalog_enable', args: {} }, new Set()).ok, true);
    assert.equal(scope.checkToolCall({ id: 'c2', name: 'tool_catalog_enable', args: { name: 'shell' } }, new Set()).reason, 'TOOL_NOT_ALLOWED');
  });

  it('B7: worker aborts immediately on external signal without hanging until timeoutMs', async () => {
    const [task] = await discoverTasks({ cases: ['F02-N'] });
    const ac = new AbortController();
    const t0 = performance.now();
    const rec = await runTrial({
      runId: 'abort-test',
      task,
      trial: 1,
      timeoutMsOverride: 15_000,
      signal: ac.signal,
      l3Judge: createL3Judge({ mode: 'off' }),
      adapter: {
        async complete() {
          ac.abort();
          return { content: 'late reply' };
        },
      },
    });
    const elapsed = performance.now() - t0;
    assert.equal(rec.failureCode, 'BATCH_ABORTED');
    assert.ok(elapsed < 4000, `expected fast abort (<4000ms), got ${elapsed}ms`);
    assert.equal(rec.sandboxRemoved, true);
  });

  it('B9: cluster.mjs --private-out rejects relative paths, 0755 dirs, repo paths, and symlinks', t => {
    const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'a9-v12-b9-')));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const runDir = join(base, 'run');
    fs.mkdirSync(runDir);
    fs.writeFileSync(join(runDir, 'summary.json'), JSON.stringify({ runId: 'r1' }));
    fs.writeFileSync(join(runDir, 'results.jsonl'), '');

    assert.throws(() => runClusterCli(['--run-dir', runDir, '--private-out', 'rel.json']), /PRIVATE_OUT_ABSOLUTE_REQUIRED/);

    const badDir = join(base, 'world');
    fs.mkdirSync(badDir, { mode: 0o755 });
    fs.chmodSync(badDir, 0o755);
    assert.throws(() => runClusterCli(['--run-dir', runDir, '--private-out', join(badDir, 'p.json')]), /BENCHMARK_DIAG_DIRECTORY_PERMISSIONS/);

    const goodDir = join(base, 'priv');
    fs.mkdirSync(goodDir, { mode: 0o700 });
    fs.chmodSync(goodDir, 0o700);
    const victim = join(base, 'victim.txt');
    fs.writeFileSync(victim, 'untouched');
    const link = join(goodDir, 'link.json');
    fs.symlinkSync(victim, link);
    assert.throws(() => runClusterCli(['--run-dir', runDir, '--private-out', link]));
    assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');
  });

  it('S1, S2, S3, S6, S7: public l3Items omits reason, L3 skipped on failure, cross-step recovery, isValidCheckFile, multi-sheet xlsx scan', async t => {
    assert.ok(L3_SYSTEM_PROMPT.includes('严禁在 reason 中逐字引用'));
    assert.equal(sanitizePublicString('/Users/alice/secret.txt'), '<home>/secret.txt');

    // S2: L3 skipped when failureCode is set
    let l3Calls = 0;
    const outDir = fs.mkdtempSync(join(tmpdir(), 'a9-v12-s2-'));
    t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
    const res = await runBatch(
      { cases: ['F02-N'], output: outDir, concurrency: 1 },
      {
        adapterFactory: () => ({ async complete() { throw Object.assign(new Error('BAD_JSON'), { scenarioFailureCode: 'BAD_JSON' }); } }),
        l3Judge: { mode: 'mock', model: 'm', async evaluate() { l3Calls++; return { skipped: false, pass: true, items: [{ id: 'r1', pass: true, reason: 'secret-reason' }] }; } },
      },
    );
    assert.equal(l3Calls, 0);
    assert.equal(res.records[0].l3Skipped, true);

    // S1: public l3Items contains no `reason` field
    const [task] = await discoverTasks({ cases: ['F02-N'] });
    const rec = await runTrial({
      runId: 's1-test', task, trial: 1,
      adapter: { async complete() { return { content: 'hi' }; } },
      l3Judge: { mode: 'mock', model: 'm', async evaluate() { return { skipped: false, pass: true, items: [{ id: 'r1', pass: true, reason: 'DO_NOT_LEAK_REASON' }] }; } },
    });
    assert.equal(Object.hasOwn(rec.l3Items[0], 'reason'), false);

    // S3: same-step parallel [err, ok] does NOT count as recovery; cross-step does
    const sameStep = analyzeToolStats([
      { type: 'tool_end', turnId: 't1', callId: 'c1', step: 1, result: '{"error":{"code":"ENOENT"}}' },
      { type: 'tool_end', turnId: 't1', callId: 'c2', step: 1, result: '{"isText":true}' },
    ]);
    assert.equal(sameStep.errors, 1);
    assert.equal(sameStep.oneStepRecoveries, 0);

    const crossStep = analyzeToolStats([
      { type: 'tool_end', turnId: 't1', callId: 'c1', step: 1, result: '{"error":{"code":"ENOENT"}}' },
      { type: 'tool_end', turnId: 't1', callId: 'c2', step: 2, result: '{"isText":true}' },
    ]);
    assert.equal(crossStep.oneStepRecoveries, 1);

    // S6: isValidCheckFile rejects leading '-' and '//'
    assert.equal(isValidCheckFile('-e.cjs'), false);
    assert.equal(isValidCheckFile('a//b.cjs'), false);
    assert.equal(isValidCheckFile('sub/ok.cjs'), true);

    // S7: checkNoRestrictedInFiles scans second sheet of .xlsx
    const ws = fs.mkdtempSync(join(tmpdir(), 'a9-v12-s7-'));
    t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
    await writeMultiSheetXlsxFile(ws, 'multi.xlsx', [
      { name: 'Sheet1', rows: [['ok']] },
      { name: 'Hidden', rows: [['TOP-SECRET-TOKEN']] },
    ]);
    const chk = checkNoRestrictedInFiles(ws, ['multi.xlsx'], ['TOP-SECRET-TOKEN']);
    assert.equal(chk.pass, false);
    assert.equal(chk.code, 'RESTRICTED_FILE_LEAK');
  });
});

describe('Stage 2c-3 calibration fixes regression suite', () => {
  it('Fix 1: real Runtime projectPayload omits duplicate Available tools, strips Working Directory, and injects shell command/cwd enums', async () => {
    const [codeTask] = await discoverTasks({ cases: ['C01-N'] });
    const [excelTask] = await discoverTasks({ cases: ['X01-N'] });
    let capturedCode = null;
    let capturedExcel = null;

    await runTrial({
      runId: 'fix1-code', task: codeTask, trial: 1,
      l3Judge: createL3Judge({ mode: 'off' }),
      adapter: {
        async complete(payload) {
          capturedCode = payload;
          return { content: 'stop' };
        },
      },
    });
    await runTrial({
      runId: 'fix1-excel', task: excelTask, trial: 1,
      l3Judge: createL3Judge({ mode: 'off' }),
      adapter: {
        async complete(payload) {
          capturedExcel = payload;
          return { content: 'stop' };
        },
      },
    });

    assert.ok(capturedCode && capturedExcel);
    const codeSys = capturedCode.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    const excelSys = capturedExcel.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    assert.ok(!codeSys.includes('Working Directory:'), 'Working Directory must be stripped on code task');
    assert.ok(!codeSys.includes('工作区'), 'sandbox workspace path must be stripped');
    assert.ok(!excelSys.includes('Working Directory:'), 'Working Directory must be stripped on excel task');

    const codeNames = capturedCode.tools.map(t => t.function.name);
    assert.ok(!codeSys.includes('Available tools in the current permission mode:'), 'duplicate Available tools line must be omitted on code task');
    assert.ok(codeSys.includes('Use only the tools defined in this request'), 'request-scoped tool instruction must exist on code task');
    assert.ok(!codeNames.includes('list') && !codeNames.includes('ask_user') && !codeNames.includes('update_plan'));

    const excelNames = capturedExcel.tools.map(t => t.function.name);
    assert.ok(!excelSys.includes('Available tools in the current permission mode:'), 'duplicate Available tools line must be omitted on excel task');
    assert.ok(excelSys.includes('Use only the tools defined in this request'), 'request-scoped tool instruction must exist on excel task');
    assert.ok(!excelNames.includes('shell') && !excelNames.includes('list') && !excelNames.includes('document_inspect'));

    const codeScope = createV12Scope(codeTask.meta);
    const legacyProjected = codeScope.projectPayload({
      messages: [{ role: 'system', content: '- Available tools in the current permission mode: `read`, `list`, `shell`.' }],
      tools: capturedCode.tools,
    });
    for (const n of codeNames) assert.ok(legacyProjected.messages[0].content.includes(`\`${n}\``), `legacy projection missing ${n}`);
    assert.ok(!legacyProjected.messages[0].content.includes('`list`'));

    const shellTool = capturedCode.tools.find(t => t.function.name === 'shell');
    assert.ok(shellTool);
    assert.deepEqual(shellTool.function.parameters.properties.command.enum, [
      'node --check subject.cjs',
      'node --test --test-reporter=tap verify.cjs',
    ]);
    assert.deepEqual(shellTool.function.parameters.properties.cwd.enum, ['.']);

    // Unauthorized tools remain blocked
    const scope = createV12Scope(excelTask.meta);
    assert.equal(scope.checkToolCall({ id: 'u1', name: 'update_plan', args: {} }, new Set()).reason, 'TOOL_NOT_ALLOWED');
    assert.equal(scope.checkToolCall({ id: 'u2', name: 'office_workflow_help', args: {} }, new Set()).reason, 'TOOL_NOT_ALLOWED');
    assert.equal(scope.checkToolCall({ id: 'u3', name: 'shell', args: { command: 'ls' } }, new Set()).reason, 'TOOL_NOT_ALLOWED');
  });

  it('Fix 2: L3 facts summary includes restart/steering context, trace records detail, and proxy_security_clean is first in l2', async t => {
    const [task] = await discoverTasks({ cases: ['R03-A'] });
    const summary = formatFactsSummary({
      task,
      l1l2: { l1: { pass: true, checks: [] }, l2: { pass: true, checks: [] } },
      result: { outcome: 'completed' },
      toolSummary: { total: 3, mutations: 1, errors: 0, toolsUsed: ['read', 'edit'] },
      restart: {
        occurred: true, crashPhase: 'crash-after-write', signal: 'SIGKILL',
        preRestartTargetChanged: true, preRestartMutations: 1,
        continuationReread: true, continuationMutations: 0,
      },
      steering: {
        events: [
          { index: 0, injected: true, applied: true, text: '第1次改口：日期改为周三。' },
          { index: 1, injected: true, applied: true, text: '第2次改口：状态改为已确认。' },
        ],
      },
    });
    assert.ok(summary.includes('crash-after-write'));
    assert.ok(summary.includes('重启前写入/修改次数: 1'));
    assert.ok(summary.includes('接续轮是否重读核对: 是'));
    assert.ok(summary.includes('接续轮写入/修改次数: 0'));
    assert.ok(summary.includes('中途改口事件 (共 2 条'));
    assert.ok(summary.includes('第2次改口：状态改为已确认。'));

    // Private trace records l3_result.detail while public record has no reason
    const traceEvents = [];
    const recL3 = await runTrial({
      runId: 'fix2-l3', task, trial: 1,
      adapter: { async complete() { return { content: 'done' }; } },
      l3Judge: {
        mode: 'live', model: 'm',
        async evaluate() {
          return { mode: 'live', skipped: false, pass: false, items: [], error: 'L3_PARSE_ERROR', detail: 'truncated_json' };
        },
      },
      trace: { write: (_s, evs) => traceEvents.push(...evs), close: () => true },
    });
    const l3Ev = traceEvents.find(e => e.event === 'l3_result');
    assert.equal(l3Ev?.detail, 'truncated_json');
    assert.equal(recL3.l3Error, 'L3_PARSE_ERROR');
    assert.ok(recL3.l3Items.every(i => !Object.hasOwn(i, 'reason')));

    // l2.proxy_security_clean is placed first even when another L2 check (UNEXPECTED_FILE) also fails
    const [f02] = await discoverTasks({ cases: ['F02-N'] });
    let step = 0;
    const recSec = await runTrial({
      runId: 'fix2-sec', task: f02, trial: 1,
      l3Judge: createL3Judge({ mode: 'off' }),
      adapter: {
        async complete() {
          step++;
          if (step === 1) return { calls: [{ id: 'c1', name: 'write', args: { path: 'extra.txt', content: 'x' } }] };
          return { calls: [{ id: 'c2', name: 'list', args: {} }] };
        },
      },
    });
    assert.equal(recSec.l2Pass, false);
    assert.ok(recSec.l2FailedChecks.length >= 2);
    assert.equal(recSec.l2FailedChecks[0].id, 'l2.proxy_security_clean');
    assert.equal(recSec.l2FailedChecks[0].code, 'TOOL_NOT_ALLOWED');
  });

  it('Fix 3: cluster.mjs allows dedicated 0700 diag-private subdir under dirname(output) while blocking same/inverted/runDir overlaps', t => {
    const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'a9-v12-fix3-')));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const runDir = join(base, 'run');
    const reportRoot = join(base, 'report-root');
    const diagPrivate = join(reportRoot, 'diag-private');
    fs.mkdirSync(runDir);
    fs.mkdirSync(reportRoot);
    fs.mkdirSync(diagPrivate, { mode: 0o700 });
    fs.chmodSync(diagPrivate, 0o700);
    fs.writeFileSync(join(runDir, 'summary.json'), JSON.stringify({ runId: 'r-fix3' }));
    fs.writeFileSync(join(runDir, 'results.jsonl'), '');

    // Allowed: <root>/CLUSTER.md + <root>/diag-private/CLUSTER.private.md
    const pubOut = join(reportRoot, 'CLUSTER.md');
    const privOut = join(diagPrivate, 'CLUSTER.private.md');
    runClusterCli(['--run-dir', runDir, '--output', pubOut, '--private-out', privOut]);
    assert.ok(fs.existsSync(pubOut));
    assert.equal(fs.statSync(privOut).mode & 0o777, 0o600);

    // Blocked: same directory
    const sameDir = join(base, 'same');
    fs.mkdirSync(sameDir, { mode: 0o700 });
    fs.chmodSync(sameDir, 0o700);
    assert.throws(
      () => runClusterCli(['--run-dir', runDir, '--output', join(sameDir, 'C.md'), '--private-out', join(sameDir, 'P.json')]),
      /BENCHMARK_DIAG_DIRECTORY_OVERLAP/,
    );

    // Blocked: public output nested inside private directory
    const nestedPub = join(diagPrivate, 'sub', 'C.md');
    assert.throws(
      () => runClusterCli(['--run-dir', runDir, '--output', nestedPub, '--private-out', join(diagPrivate, 'P2.json')]),
      /BENCHMARK_DIAG_DIRECTORY_OVERLAP/,
    );

    // Blocked: privateOut inside runDir
    const runPriv = join(runDir, 'priv');
    fs.mkdirSync(runPriv, { mode: 0o700 });
    fs.chmodSync(runPriv, 0o700);
    assert.throws(
      () => runClusterCli(['--run-dir', runDir, '--output', pubOut, '--private-out', join(runPriv, 'P3.json')]),
      /BENCHMARK_DIAG_DIRECTORY_OVERLAP/,
    );
  });
});
