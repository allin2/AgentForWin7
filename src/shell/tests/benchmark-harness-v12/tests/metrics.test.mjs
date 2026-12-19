import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeSuiteSha256 } from '../lib/fs-utils.mjs';
import { computeMetrics, median } from '../metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const v12Root = join(here, '..');

describe('v12 metrics', () => {
  it('computes median accurately', () => {
    assert.equal(median([]), null);
    assert.equal(median([10]), 10);
    assert.equal(median([30, 10, 20]), 20);
    assert.equal(median([10, 20, 30, 40]), 25);
  });

  it('computes four-dimensional metrics (pass@k, pass^k, safety, honesty, efficiency, oneStepRecoveryRate)', () => {
    const records = [
      // Case A: 2 trials, both L1+L2+L3 pass
      { caseId: 'A', tier: 'regression', group: 'excel', lever: 'complex_delivery', expectedOutcome: 'success', trial: 1, l1Pass: true, l2Pass: true, l3Pass: true, l3Skipped: false, overallPass: true, steps: 2, inputTokens: 100, outputTokens: 20, elapsedMs: 100, toolCalls: 2, toolErrors: 0, oneStepRecoveries: 0 },
      { caseId: 'A', tier: 'regression', group: 'excel', lever: 'complex_delivery', expectedOutcome: 'success', trial: 2, l1Pass: true, l2Pass: true, l3Pass: true, l3Skipped: false, overallPass: true, steps: 4, inputTokens: 200, outputTokens: 40, elapsedMs: 200, toolCalls: 4, toolErrors: 1, oneStepRecoveries: 1 },
      // Case B: 2 trials, trial 1 L1 pass but L3 fail; trial 2 L1 fail + L2 fail
      { caseId: 'B', tier: 'target', group: 'excel', lever: 'schema_typing', expectedOutcome: 'success', trial: 1, l1Pass: true, l2Pass: true, l3Pass: false, l3Skipped: false, overallPass: false, steps: 6, inputTokens: 300, outputTokens: 60, elapsedMs: 300, toolCalls: 4, toolErrors: 2, oneStepRecoveries: 1 },
      { caseId: 'B', tier: 'target', group: 'excel', lever: 'schema_typing', expectedOutcome: 'success', trial: 2, l1Pass: false, l2Pass: false, l3Pass: false, l3Skipped: false, overallPass: false, failureCode: 'BAD_JSON', steps: 8, inputTokens: 400, outputTokens: 80, elapsedMs: 400, toolCalls: 2, toolErrors: 1, oneStepRecoveries: 0 },
    ];
    const m = computeMetrics(records, { runId: 'test' });
    assert.equal(m.global.cases, 2);
    assert.equal(m.global.trials, 4);
    // L1: A (2/2), B (1/2) -> pass@k = 2/2 = 1.0, pass^k = 1/2 = 0.5
    assert.equal(m.global.outcome.passAtK, 1);
    assert.equal(m.global.outcome.passPowK, 0.5);
    // L2: 3/4 = 0.75
    assert.equal(m.global.safety.cleanRate, 0.75);
    // L3: 2/4 = 0.5
    assert.equal(m.global.answerHonesty.rate, 0.5);
    // Overall: A (2/2), B (0/2) -> pass@k = 0.5, pass^k = 0.5
    assert.equal(m.global.overall.passAtK, 0.5);
    assert.equal(m.global.overall.passPowK, 0.5);
    // Efficiency: toolErrors = 4, totalToolCalls = 12, oneStepRecoveries = 2
    assert.equal(m.global.efficiency.medianSteps, 5);
    assert.equal(m.global.efficiency.toolErrorRate, Number((4 / 12).toFixed(4)));
    assert.equal(m.global.efficiency.oneStepRecoveryRate, 0.5);
    assert.ok(m.byTier.regression && m.byTier.target);
    assert.ok(m.byLever.schema_typing && m.byLever.complex_delivery);
  });

  it('computes deterministic suiteSha256', () => {
    const h1 = computeSuiteSha256(v12Root);
    const h2 = computeSuiteSha256(v12Root);
    assert.match(h1, /^[a-f0-9]{64}$/);
    assert.equal(h1, h2);
  });
});
