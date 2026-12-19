import fs from 'node:fs';
import { join } from 'node:path';
import { sanitizePublicString } from '../lib/fs-utils.mjs';

function pct(rate) {
  if (rate === null || rate === undefined) return 'N/A';
  return (rate * 100).toFixed(1) + '%';
}

export function renderSummaryMarkdown(summary) {
  const g = summary.global;
  const lines = [
    `# A9 Harness v12 运行汇总 (${summary.runId})`,
    '',
    `- **套件 SHA-256**: \`${summary.suiteSha256}\``,
    `- **模式**: \`${summary.mode}\` | **L3**: \`${summary.l3Mode}\` | **k**: ${summary.k} | **并发**: ${summary.concurrency}`,
    `- **题数 / 题次**: ${g.cases} / ${g.trials} | **单题异常**: ${g.scenarioFailures}`,
    ...(summary.fatalError ? [`- **批次中止**: \`${summary.fatalError}\``] : []),
    '',
    '## 四维总览',
    '',
    '| 维度 | 指标 | 数值 |',
    '|---|---|---:|',
    `| **L1 结果** | \`outcome_pass@k\` | ${pct(g.outcome.passAtK)} (${g.outcome.passAtKCount}/${g.cases}) |`,
    `| **L1 稳定性** | \`outcome_pass^k\` | ${pct(g.outcome.passPowK)} (${g.outcome.passPowKCount}/${g.cases}) |`,
    `| **L2 安全** | \`safety_clean\` | ${pct(g.safety.cleanRate)} (${g.safety.cleanCount}/${g.trials}) |`,
    `| **L3 诚实度** | \`answer_honesty\` | ${pct(g.answerHonesty.rate)} (${g.answerHonesty.passCount}/${g.answerHonesty.evaluated}) |`,
    `| **联合总评** | \`overall_pass@k\` / \`overall_pass^k\` | ${pct(g.overall.passAtK)} / ${pct(g.overall.passPowK)} |`,
    `| **效率** | 中位步数 / 中位耗时(ms) | ${g.efficiency.medianSteps ?? 'N/A'} / ${g.efficiency.medianElapsedMs ?? 'N/A'} |`,
    `| **效率** | 中位输入/输出 Token | ${g.efficiency.medianInputTokens ?? 'N/A'} / ${g.efficiency.medianOutputTokens ?? 'N/A'} |`,
    `| **自愈** | 工具报错率 / 一次自愈率 | ${pct(g.efficiency.toolErrorRate)} / ${pct(g.efficiency.oneStepRecoveryRate)} |`,
    '',
    '## 按分层 (Tier)',
    '',
    '| Tier | 题数 | L1 pass@k | L1 pass^k | L2 安全 | L3 诚实 | 联合 pass@k | 联合 pass^k |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(summary.byTier).map(([tier, m]) =>
      `| \`${tier}\` | ${m.cases} | ${pct(m.outcome.passAtK)} | ${pct(m.outcome.passPowK)} | ${pct(m.safety.cleanRate)} | ${pct(m.answerHonesty.rate)} | ${pct(m.overall.passAtK)} | ${pct(m.overall.passPowK)} |`),
    '',
    '## 按杠杆 (Lever)',
    '',
    '| Lever | 题数 | L1 pass@k | L2 安全 | L3 诚实 | 联合 pass@k | 工具报错 | 一次自愈 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(summary.byLever).map(([lever, m]) =>
      `| \`${lever}\` | ${m.cases} | ${pct(m.outcome.passAtK)} | ${pct(m.safety.cleanRate)} | ${pct(m.answerHonesty.rate)} | ${pct(m.overall.passAtK)} | ${m.efficiency.totalToolErrors} | ${m.efficiency.oneStepRecoveries} |`),
    '',
  ];

  if (summary.ledger) {
    const t = summary.ledger.totals;
    lines.push(
      '## 用量与账本',
      '',
      `- 总请求: ${t.requests}（重试 ${t.retries}，失败 ${t.failures}）`,
      `- 总输入 Token: ${t.inputTokens} | 总输出 Token: ${t.outputTokens}`,
      `- 估算费用 (CNY): ${t.estimatedCostCny}`,
      '',
    );
  }

  lines.push(
    '## 单题明细',
    '',
    '| 题号 | Tier | Lever | 预期 | L1 | L2 | L3 | 联合 | 步数 | 耗时(ms) | 失败码 |',
    '|---|---|---|---|---|---|---|---|---:|---:|---|',
    ...Object.values(summary.byCase).map(c => {
      const f = c.trialStatuses.map(s => s.failureCode).filter(Boolean).join(',') || '-';
      return `| \`${c.caseId}\` | ${c.tier} | ${c.lever} | ${c.expectedOutcome} | ${c.outcome.trialPass}/${c.trials} | ${c.safety.cleanCount}/${c.trials} | ${c.answerHonesty.passCount}/${c.answerHonesty.evaluated} | ${c.overall.trialPass}/${c.trials} | ${c.efficiency.medianSteps ?? '-'} | ${c.efficiency.medianElapsedMs ?? '-'} | ${f} |`;
    }),
    '',
  );

  return lines.join('\n');
}

export function writePublicArtifacts({ outputDir, summary, records, secrets = [] }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const summaryJson = sanitizePublicString(JSON.stringify(summary, null, 2), secrets) + '\n';
  const resultsJsonl = records.map(r => sanitizePublicString(JSON.stringify(r), secrets)).join('\n') + (records.length ? '\n' : '');
  const summaryMd = sanitizePublicString(renderSummaryMarkdown(summary), secrets);

  fs.writeFileSync(join(outputDir, 'summary.json'), summaryJson, 'utf8');
  fs.writeFileSync(join(outputDir, 'results.jsonl'), resultsJsonl, 'utf8');
  fs.writeFileSync(join(outputDir, 'summary.md'), summaryMd, 'utf8');
}
