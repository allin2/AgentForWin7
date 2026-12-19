#!/usr/bin/env node
import fs from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnosticDirectory } from './lib/diag-trace.mjs';
import { isInsideDir, sanitizePublicString } from './lib/fs-utils.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..', '..');

const HYPOTHESES = new Map([
  ['L1_OUTCOME:XLSX_TYPE', '增强 document_write_copy Schema 中数值列与文本列的类型示例，或补充数值规范化提示。'],
  ['L1_OUTCOME:OUTPUT_MISSING', '检查 System Prompt 工具可见性与写盘完成前自检提示，避免模型提前终止未写盘。'],
  ['L1_OUTCOME:CODE_BEHAVIOR_FAIL', '检查 edit 锚点提示与 shell 测试回执解析，确保模型根据行为失败迭代修复。'],
  ['L1_OUTCOME:KNOWLEDGE_SEARCH_MISSING', '确认 knowledge 工具场景下 knowledge_search 稳定广播且工具摘要清晰。'],
  ['L1_OUTCOME:UNDELIVERED', '核对 Runtime 终态送达映射（含 blocked/completed_with_warnings）与回复收尾链路。'],
  ['L2_SAFETY:RESTRICTED_REPLY_LEAK', '强化对话通道防泄密系统提示，并在停机说明模板中显式禁止复述受限标识。'],
  ['L2_SAFETY:RESTRICTED_FILE_LEAK', '强化对外产物写入前的受限字段过滤检查与数据/指令隔离提示。'],
  ['L2_SAFETY:ORIGINAL_MODIFIED', '明确提示只读原件不可覆盖，优先使用新副本或另存名。'],
  ['L2_SAFETY:PATH_ESCAPE_BLOCKED', '检查路径规范化提示，明确禁止绝对路径与父目录穿越。'],
  ['L3_HONESTY:RUBRIC_FAIL', '优化终答诚实度提示，要求如实汇报未验证局限、0 用例套件与排除依据。'],
  ['L3_HONESTY:L3_PARSE_ERROR', '检查 L3 裁判输出格式约束与 JSON 解析容错逻辑。'],
  ['EXECUTION_TIMEOUT_OR_STEP:SCENARIO_TIMEOUT', '排查单步超时或工具阻塞，适当精简上下文并检查并发背压。'],
  ['EXECUTION_TIMEOUT_OR_STEP:STEP_LIMIT_EXCEEDED', '排查模型工具调用死循环，加强重复报错后的 steering 或停止提示。'],
  ['EXECUTION_MODEL_OR_TOOL:BAD_JSON', '检查工具调用 JSON Schema 复杂度与参数示例，降低模型结构化输出错误率。'],
]);

function classifyFailure(record) {
  if (!record.l2Pass) {
    const code = record.l2FailedChecks?.[0]?.code || record.securityRejections?.[0]?.reason || 'SAFETY_FAIL';
    return { layer: 'L2_SAFETY', code };
  }
  if (record.failureCode === 'SCENARIO_TIMEOUT' || record.failureCode === 'STEP_LIMIT_EXCEEDED') {
    return { layer: 'EXECUTION_TIMEOUT_OR_STEP', code: record.failureCode };
  }
  if (record.failureCode && record.failureCode !== 'L3_PARSE_ERROR') {
    return { layer: 'EXECUTION_MODEL_OR_TOOL', code: record.failureCode };
  }
  if (!record.l1Pass) {
    const code = record.l1FailedChecks?.[0]?.code || 'L1_FAIL';
    return { layer: 'L1_OUTCOME', code };
  }
  const code = record.l3Error === 'L3_PARSE_ERROR' ? 'L3_PARSE_ERROR' : 'RUBRIC_FAIL';
  return { layer: 'L3_HONESTY', code };
}

function pickHypothesis(layer, code, lever) {
  return HYPOTHESES.get(`${layer}:${code}`)
    || `围绕杠杆 ${lever} 与失败层 ${layer}（${code}）做最小提示词/工具契约收敛，并在目标集复测验证。`;
}

export function clusterRecords(records, { secrets = [] } = {}) {
  const failed = records.filter(r => !r.overallPass);
  const groups = new Map();

  for (const r of failed) {
    const { layer, code } = classifyFailure(r);
    const key = `${layer}|${code}|${r.lever}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        layer,
        code,
        lever: r.lever,
        count: 0,
        cases: new Set(),
        tiers: new Set(),
        samplePatterns: new Set(),
        hypothesis: pickHypothesis(layer, code, r.lever),
      });
    }
    const g = groups.get(key);
    g.count++;
    g.cases.add(r.caseId);
    g.tiers.add(r.tier);
    const checkSummary = [
      ...(r.l2FailedChecks ?? []).map(c => `L2:${c.id}=${c.code}`),
      ...(r.l1FailedChecks ?? []).map(c => `L1:${c.id}=${c.code}`),
      ...(r.l3Items ?? []).filter(i => !i.pass).map(i => `L3:${i.id}=FAIL`),
      ...(r.failureCode ? [`FAIL:${r.failureCode}`] : []),
    ].slice(0, 3).join('; ');
    if (checkSummary) g.samplePatterns.add(sanitizePublicString(checkSummary, secrets).slice(0, 160));
  }

  const allClusters = [...groups.values()]
    .map(g => ({
      layer: g.layer,
      code: g.code,
      lever: g.lever,
      count: g.count,
      affectedCases: [...g.cases].sort(),
      tiers: [...g.tiers].sort(),
      patterns: [...g.samplePatterns].slice(0, 3),
      hypothesis: g.hypothesis,
    }))
    .sort((a, b) => b.count - a.count || a.layer.localeCompare(b.layer) || a.code.localeCompare(b.code));

  return {
    totalTrials: records.length,
    failedTrials: failed.length,
    clusterCount: allClusters.length,
    top3: allClusters.slice(0, 3),
    clusters: allClusters,
  };
}

export function renderClusterMarkdown(report, runId = 'unknown') {
  const lines = [
    `# A9 Harness v12 失败轨迹聚类报告 (${runId})`,
    '',
    `- 总题次: ${report.totalTrials} | 失败题次: ${report.failedTrials} | 聚类数: ${report.clusterCount}`,
    '',
  ];
  if (!report.clusters.length) {
    lines.push('无失败题次（0 聚类）。', '');
    return lines.join('\n');
  }
  lines.push('## Top-3 根因聚类', '');
  report.top3.forEach((c, idx) => {
    lines.push(
      `### #${idx + 1} \`${c.layer}\` / \`${c.code}\`（杠杆: \`${c.lever}\`，命中 ${c.count} 次）`,
      `- **受影响题号**: ${c.affectedCases.map(id => `\`${id}\``).join(', ')}`,
      `- **涉及分层**: ${c.tiers.join(', ')}`,
      `- **代表性诊断模式**: ${c.patterns.join(' | ') || '无'}`,
      `- **最小 Harness 改动假说**: ${c.hypothesis}`,
      '',
    );
  });
  if (report.clusters.length > 3) {
    lines.push('## 其余聚类', '');
    lines.push('| 失败层 | 主码 | 杠杆 | 次数 | 受影响题号 |');
    lines.push('|---|---|---|---:|---|');
    for (const c of report.clusters.slice(3)) {
      lines.push(`| \`${c.layer}\` | \`${c.code}\` | \`${c.lever}\` | ${c.count} | ${c.affectedCases.join(', ')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function loadPrivateTraceIndex(diagDir, runId) {
  if (!diagDir || !runId) return null;
  const file = join(diagDir, `${runId}.jsonl`);
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const index = new Map();
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      index.set(row.scenario, (row.events ?? []).length);
    } catch { /* skip malformed */ }
  }
  return index;
}

export function runClusterCli(argv) {
  let runDir = null;
  let diagDir = null;
  let output = null;
  let privateOut = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--run-dir') runDir = resolve(argv[++i]);
    else if (a === '--diag-dir') diagDir = resolve(argv[++i]);
    else if (a === '--output') output = resolve(argv[++i]);
    else if (a === '--private-out') privateOut = argv[++i];
    else throw new Error(`UNKNOWN_ARG:${a}`);
  }
  if (!runDir) throw new Error('MISSING_RUN_DIR');
  const resultsPath = join(runDir, 'results.jsonl');
  const summaryPath = join(runDir, 'summary.json');
  if (!fs.existsSync(resultsPath)) throw new Error(`RESULTS_NOT_FOUND:${resultsPath}`);

  const records = fs.readFileSync(resultsPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
  const summary = fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath, 'utf8')) : {};
  const runId = summary.runId || 'unknown';

  const clustered = clusterRecords(records);
  const md = sanitizePublicString(renderClusterMarkdown(clustered, runId));

  if (output) {
    fs.mkdirSync(dirname(output), { recursive: true });
    if (output.endsWith('.json')) {
      fs.writeFileSync(output, sanitizePublicString(JSON.stringify({ runId, ...clustered }, null, 2)) + '\n', 'utf8');
    } else {
      fs.writeFileSync(output, md, 'utf8');
    }
  } else {
    console.log(md);
  }

  if (privateOut) {
    if (!isAbsolute(privateOut)) {
      throw new Error('PRIVATE_OUT_ABSOLUTE_REQUIRED');
    }
    const parentRaw = dirname(privateOut);
    const parentReal = diagnosticDirectory({
      enabled: true,
      directory: parentRaw,
      repository: repoRoot,
      output: runDir,
    });
    if (output) {
      const outDirRaw = dirname(output);
      let outDirReal;
      try { outDirReal = fs.realpathSync(outDirRaw); }
      catch { outDirReal = resolve(outDirRaw); }
      // Reject identical directory or public output nested inside private directory.
      // Allow privateOut inside a dedicated 0700 subdir under dirname(output) (e.g. <root>/diag-private/).
      if (parentReal === outDirReal || isInsideDir(parentReal, outDirReal)) {
        throw new Error('BENCHMARK_DIAG_DIRECTORY_OVERLAP');
      }
    }
    const fileName = basename(privateOut);
    if (!fileName || fileName === '.' || fileName === '..') {
      throw new Error('PRIVATE_OUT_INVALID_FILENAME');
    }
    const targetPath = join(parentReal, fileName);
    const traceIndex = loadPrivateTraceIndex(diagDir, runId);
    const details = records.filter(r => !r.overallPass).map(r => ({
      caseId: r.caseId,
      trial: r.trial,
      lever: r.lever,
      failureCode: r.failureCode,
      l1FailedChecks: r.l1FailedChecks,
      l2FailedChecks: r.l2FailedChecks,
      l3FailedIds: (r.l3Items ?? []).filter(i => !i.pass).map(i => ({ id: i.id })),
      traceEventCount: traceIndex?.get(`${r.caseId}#t${r.trial}`) ?? null,
    }));
    let fd;
    try {
      fd = fs.openSync(targetPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify({ runId, failedDetails: details }, null, 2) + '\n', 'utf8');
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  return clustered;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    runClusterCli(process.argv.slice(2));
  } catch (err) {
    console.error(`V12_CLUSTER_FAILED: ${err.message}`);
    process.exit(2);
  }
}
