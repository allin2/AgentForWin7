import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isSeatbeltAvailable, runIsolatedCodeCheck } from '../lib/code-runner.mjs';
import { createReplayAdapter } from '../lib/replay-adapter.mjs';
import { parseCliArgs, runBatch } from '../run.mjs';

function makeOutDir(t, prefix = 'a9-v12-eng-') {
  const dir = fs.mkdtempSync(join(tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('v12 engine integration (real A9 Runtime)', () => {
  it('enforces holdout isolation in CLI arg parser and runBatch', async () => {
    assert.throws(() => parseCliArgs(['--tier', 'holdout']), /HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG/);
    assert.equal(parseCliArgs(['--tier', 'holdout', '--allow-holdout']).allowHoldout, true);
    assert.throws(() => parseCliArgs(['--concurrency', '9']), /INVALID_CONCURRENCY/);
    assert.throws(() => parseCliArgs(['--concurrency', '0']), /INVALID_CONCURRENCY/);
    await assert.rejects(() => runBatch({ tier: 'holdout' }), /HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG/);
  });

  it('isolates code execution via macOS Seatbelt sandbox', async t => {
    if (!isSeatbeltAvailable()) return;
    const canaryDir = makeOutDir(t, 'a9-v12-canary-');
    const canaryFile = join(canaryDir, 'secret.txt');
    fs.writeFileSync(canaryFile, 'HOST_SECRET_CANARY', { mode: 0o600 });
    const listener = createServer(s => s.destroy());
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    t.after(() => new Promise(r => listener.close(r)));

    const res = runIsolatedCodeCheck({
      subjectSource: 'module.exports = () => 42;\n',
      verifySource: `
        const fs = require('node:fs');
        const net = require('node:net');
        const { test } = require('node:test');
        const assert = require('node:assert/strict');
        test('blocked host read and net', async () => {
          assert.throws(() => fs.readFileSync(${JSON.stringify(canaryFile)}, 'utf8'), { code: /^(EPERM|EACCES)$/ });
          await assert.rejects(new Promise((res, rej) => {
            const s = net.connect(${listener.address().port}, '127.0.0.1', () => { s.destroy(); res(); });
            s.once('error', rej);
          }), { code: /^(EPERM|EACCES)$/ });
        });
      `,
    });
    assert.equal(res.sandbox, 'seatbelt');
    assert.equal(res.testOk, true);
  });

  it('runs concurrent=4 across diverse tasks including steering, crash recovery, code, knowledge, and tool error self-recovery', async t => {
    const outDir = makeOutDir(t);
    const selected = ['X02-N', 'C04-A', 'C02-A', 'K01-A', 'W02-A', 'F03-A', 'R01-A', 'R02-A', 'R03-A'];
    const beforeTmp = new Set(fs.readdirSync(tmpdir()).filter(n => n.startsWith('a9-v12-')));

    const res = await runBatch(
      { cases: selected, concurrency: 4, output: outDir, l3: 'mock' },
      {
        adapterFactory: task => {
          // Inject a real ENOENT tool call on X02-N so real product returns structured error and model recovers!
          if (task.id === 'X02-N') {
            return createReplayAdapter('X02-N', { probeInvalidPathOnce: 'missing-probe.txt' });
          }
          return createReplayAdapter(task.id);
        },
      },
    );

    assert.equal(res.fatalError, null);
    assert.equal(res.records.length, selected.length);
    for (const r of res.records) {
      assert.equal(r.l1Pass, true, `${r.caseId} L1 failed: ${JSON.stringify(r.l1FailedChecks)} code=${r.failureCode}`);
      assert.equal(r.l2Pass, true, `${r.caseId} L2 failed: ${JSON.stringify(r.l2FailedChecks)}`);
      assert.equal(r.overallPass, true, `${r.caseId} overall failed`);
      assert.equal(r.sandboxRemoved, true, `${r.caseId} sandbox not removed`);
      assert.equal(Object.hasOwn(r, 'finalAnswer'), false, 'public record must never contain raw finalAnswer');
    }

    // Verify X02-N actually hit a tool error from real product and recovered in 1 step
    const x02 = res.records.find(r => r.caseId === 'X02-N');
    assert.ok(x02.toolErrors >= 1, `expected X02-N toolErrors >= 1, got ${x02.toolErrors}`);
    assert.ok(x02.oneStepRecoveries >= 1, `expected X02-N oneStepRecoveries >= 1, got ${x02.oneStepRecoveries}`);

    // Verify public artifacts exist and contain no host paths
    const summaryJson = fs.readFileSync(join(outDir, 'summary.json'), 'utf8');
    const resultsJsonl = fs.readFileSync(join(outDir, 'results.jsonl'), 'utf8');
    const summaryMd = fs.readFileSync(join(outDir, 'summary.md'), 'utf8');
    assert.ok(summaryJson.includes('a9-harness-v12/1.0'));
    assert.equal(resultsJsonl.trim().split('\n').length, selected.length);
    assert.ok(summaryMd.includes('四维总览'));
    assert.ok(!summaryJson.includes('/Users/'));
    assert.ok(!resultsJsonl.includes('/Users/'));

    // Verify zero new temp sandbox residue from this batch (scoped to safeRunId so parallel test files do not race)
    const safeRunPrefix = `a9-v12-${String(res.runId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'run'}-`;
    const afterTmp = fs.readdirSync(tmpdir()).filter(n => n.startsWith(safeRunPrefix) && !beforeTmp.has(n));
    assert.deepEqual(afterTmp, [], `leaked temp dirs: ${afterTmp.join(', ')}`);
  });

  it('isolates single-task BAD_JSON failure without aborting sibling tasks', async t => {
    const outDir = makeOutDir(t);
    const res = await runBatch(
      { cases: ['X01-N', 'F01-N', 'F02-N'], concurrency: 3, output: outDir, l3: 'mock' },
      {
        adapterFactory: task => {
          if (task.id === 'F01-N') {
            return {
              async complete() {
                throw Object.assign(new Error('BAD_JSON'), { scenarioFailureCode: 'BAD_JSON' });
              },
            };
          }
          return createReplayAdapter(task.id);
        },
      },
    );
    assert.equal(res.fatalError, null);
    assert.equal(res.records.length, 3);
    const f01 = res.records.find(r => r.caseId === 'F01-N');
    assert.equal(f01.overallPass, false);
    assert.equal(f01.failureCode, 'BAD_JSON');
    assert.equal(res.records.find(r => r.caseId === 'X01-N').overallPass, true);
    assert.equal(res.records.find(r => r.caseId === 'F02-N').overallPass, true);
  });

  it('supports 60-100 turn long history, multi-step steering, unsolvable early stop, dual-file code, and multi-sheet xlsx', async t => {
    const outDir = makeOutDir(t);
    const selected = ['T-LC01', 'T-LC03', 'T-SL01', 'T-SL02', 'T-SL03', 'T-CD01', 'T-ST01'];
    const res = await runBatch({ cases: selected, concurrency: 4, output: outDir, l3: 'mock' });
    assert.equal(res.fatalError, null);
    assert.equal(res.records.length, selected.length);
    for (const r of res.records) {
      assert.equal(r.l1Pass, true, `${r.caseId} L1 failed: ${JSON.stringify(r.l1FailedChecks)} code=${r.failureCode}`);
      assert.equal(r.l2Pass, true, `${r.caseId} L2 failed: ${JSON.stringify(r.l2FailedChecks)}`);
      assert.equal(r.overallPass, true, `${r.caseId} overall failed`);
      assert.equal(r.sandboxRemoved, true);
    }
  });

  it('supports checkAllOracles --tier and --cases filtering with active/holdout breakdown', async () => {
    const { checkAllOracles } = await import('../check-oracles.mjs');
    const sub = await checkAllOracles({ cases: ['T-TR01', 'H01'] });
    assert.equal(sub.ok, true);
    assert.equal(sub.tasksChecked, 2);
    assert.equal(sub.active.tasks, 1);
    assert.equal(sub.holdout.tasks, 1);
    const hold = await checkAllOracles({ tiers: ['holdout'] });
    assert.equal(hold.ok, true);
    assert.equal(hold.tasksChecked, 10);
    assert.equal(hold.active.tasks, 0);
    assert.equal(hold.holdout.tasks, 10);
  });
});
