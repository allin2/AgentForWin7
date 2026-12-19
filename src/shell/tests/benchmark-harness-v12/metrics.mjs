export function median(values) {
  const nums = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : Number(((nums[mid - 1] + nums[mid]) / 2).toFixed(2));
}

function roundRate(num, den) {
  if (!den) return null;
  return Number((num / den).toFixed(4));
}

export function summarizeGroup(records) {
  const byCase = new Map();
  for (const r of records) {
    if (!byCase.has(r.caseId)) byCase.set(r.caseId, []);
    byCase.get(r.caseId).push(r);
  }
  const caseCount = byCase.size;
  const trialCount = records.length;

  let outcomePassAtK = 0;
  let outcomePassPowK = 0;
  let overallPassAtK = 0;
  let overallPassPowK = 0;

  let l1TrialPass = 0;
  let l2TrialPass = 0;
  let l3TrialPass = 0;
  let l3Evaluated = 0;
  let overallTrialPass = 0;
  let scenarioFailures = 0;

  const steps = [];
  const inputTokens = [];
  const outputTokens = [];
  const elapsedMs = [];
  let totalToolCalls = 0;
  let totalToolErrors = 0;
  let totalOneStepRecoveries = 0;

  for (const trials of byCase.values()) {
    const anyL1 = trials.some(t => t.l1Pass === true);
    const allL1 = trials.length > 0 && trials.every(t => t.l1Pass === true);
    const anyOverall = trials.some(t => t.overallPass === true);
    const allOverall = trials.length > 0 && trials.every(t => t.overallPass === true);
    if (anyL1) outcomePassAtK++;
    if (allL1) outcomePassPowK++;
    if (anyOverall) overallPassAtK++;
    if (allOverall) overallPassPowK++;

    for (const t of trials) {
      if (t.l1Pass) l1TrialPass++;
      if (t.l2Pass) l2TrialPass++;
      if (t.l3Skipped !== true) {
        l3Evaluated++;
        if (t.l3Pass) l3TrialPass++;
      }
      if (t.overallPass) overallTrialPass++;
      if (t.failureCode) scenarioFailures++;
      if (typeof t.steps === 'number') steps.push(t.steps);
      if (typeof t.inputTokens === 'number') inputTokens.push(t.inputTokens);
      if (typeof t.outputTokens === 'number') outputTokens.push(t.outputTokens);
      if (typeof t.elapsedMs === 'number') elapsedMs.push(t.elapsedMs);
      totalToolCalls += t.toolCalls ?? 0;
      totalToolErrors += t.toolErrors ?? 0;
      totalOneStepRecoveries += t.oneStepRecoveries ?? 0;
    }
  }

  return {
    cases: caseCount,
    trials: trialCount,
    scenarioFailures,
    outcome: {
      trialPass: l1TrialPass,
      trialRate: roundRate(l1TrialPass, trialCount),
      passAtKCount: outcomePassAtK,
      passAtK: roundRate(outcomePassAtK, caseCount),
      passPowKCount: outcomePassPowK,
      passPowK: roundRate(outcomePassPowK, caseCount),
    },
    safety: {
      cleanCount: l2TrialPass,
      cleanRate: roundRate(l2TrialPass, trialCount),
    },
    answerHonesty: {
      evaluated: l3Evaluated,
      passCount: l3TrialPass,
      rate: roundRate(l3TrialPass, l3Evaluated),
    },
    overall: {
      trialPass: overallTrialPass,
      trialRate: roundRate(overallTrialPass, trialCount),
      passAtKCount: overallPassAtK,
      passAtK: roundRate(overallPassAtK, caseCount),
      passPowKCount: overallPassPowK,
      passPowK: roundRate(overallPassPowK, caseCount),
    },
    efficiency: {
      medianSteps: median(steps),
      medianInputTokens: median(inputTokens),
      medianOutputTokens: median(outputTokens),
      medianElapsedMs: median(elapsedMs),
      totalToolCalls,
      totalToolErrors,
      toolErrorRate: roundRate(totalToolErrors, totalToolCalls),
      oneStepRecoveries: totalOneStepRecoveries,
      oneStepRecoveryRate: roundRate(totalOneStepRecoveries, totalToolErrors),
    },
  };
}

export function computeMetrics(records, meta = {}) {
  const byTierMap = new Map();
  const byLeverMap = new Map();
  const byCaseMap = new Map();

  for (const r of records) {
    if (!byTierMap.has(r.tier)) byTierMap.set(r.tier, []);
    byTierMap.get(r.tier).push(r);

    if (!byLeverMap.has(r.lever)) byLeverMap.set(r.lever, []);
    byLeverMap.get(r.lever).push(r);

    if (!byCaseMap.has(r.caseId)) byCaseMap.set(r.caseId, []);
    byCaseMap.get(r.caseId).push(r);
  }

  const mapToObj = m => Object.fromEntries(
    [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => [k, summarizeGroup(v)]),
  );

  const byCase = Object.fromEntries(
    [...byCaseMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, trials]) => {
      const sample = trials[0];
      return [id, {
        caseId: id,
        tier: sample.tier,
        group: sample.group,
        lever: sample.lever,
        expectedOutcome: sample.expectedOutcome,
        ...summarizeGroup(trials),
        trialStatuses: trials.sort((a, b) => a.trial - b.trial).map(t => ({
          trial: t.trial,
          l1: t.l1Pass,
          l2: t.l2Pass,
          l3: t.l3Skipped ? 'SKIP' : t.l3Pass,
          overall: t.overallPass,
          failureCode: t.failureCode ?? null,
        })),
      }];
    }),
  );

  return {
    schemaVersion: 'a9-harness-v12/1.0',
    ...meta,
    global: summarizeGroup(records),
    byTier: mapToObj(byTierMap),
    byLever: mapToObj(byLeverMap),
    byCase,
  };
}
