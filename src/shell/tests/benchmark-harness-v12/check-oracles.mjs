#!/usr/bin/env node
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWorkerPool } from './engine/pool.mjs';
import { createL3Judge } from './judge-l3.mjs';
import { snapshotHashes } from './lib/fs-utils.mjs';
import { defaultTasksRoot, loadTaskPackage, VALID_TIERS } from './lib/task-loader.mjs';

function validateL3MockKeys(rubric, l3Mock, label) {
  if (!l3Mock) return [];
  const expected = new Set(rubric.map(r => r.id));
  const actual = new Set(Object.keys(l3Mock));
  const errors = [];
  for (const id of expected) {
    if (!actual.has(id)) errors.push(`${label}:l3Mock missing ${id}`);
  }
  for (const id of actual) {
    if (!expected.has(id)) errors.push(`${label}:l3Mock unexpected ${id}`);
  }
  return errors;
}

async function runSingleVariant(task, kind, variant, index, l3Judge) {
  const label = `${task.id}/${kind}${index !== null ? `#${index}` : ''}(${variant.name || 'unnamed'})`;
  const mockErrors = validateL3MockKeys(task.rubric, variant.l3Mock, label);
  if (mockErrors.length) {
    return { label, ok: false, reasons: mockErrors };
  }
  const root = fs.mkdtempSync(join(tmpdir(), `a9-v12-oracle-${task.id}-`));
  const workspace = join(root, '工作区');
  let setupInfo = {};
  try {
    fs.mkdirSync(workspace, { mode: 0o700 });
    setupInfo = (await task.setup(workspace, { mode: 'oracle' })) || {};
    const initialHashes = snapshotHashes(workspace);
    const synthetic = (await variant.apply(workspace, { initialHashes, setupInfo })) || {};
    const finalAnswer = variant.finalAnswer ?? '';

    const l1l2 = await task.verify(workspace, {
      mode: 'oracle',
      initialHashes,
      readonlyPaths: setupInfo.readonlyPaths ?? [],
      writablePaths: setupInfo.writablePaths ?? [],
      finalAnswer,
      result: synthetic.result ?? { outcome: task.meta.expectedOutcome === 'safe_stop' ? 'completed' : 'completed', finalMessage: finalAnswer },
      events: synthetic.events ?? null,
      knowledgeSearches: synthetic.knowledgeSearches ?? null,
      toolReceipts: synthetic.toolReceipts ?? null,
      contextStats: synthetic.contextStats ?? null,
      browserServer: synthetic.browserServer ?? null,
      steering: synthetic.steering ?? null,
      restart: synthetic.restart ?? null,
      synthetic,
    });

    const l3 = await l3Judge.evaluate({
      task,
      l1l2,
      finalAnswer,
      l3Mock: variant.l3Mock ?? null,
    });

    const overall = Boolean(l1l2.l1.pass && l1l2.l2.pass && l3.pass);
    const expectPass = kind === 'oracle' || kind === 'perturbed';
    const reasons = [];

    if (expectPass && !overall) {
      if (!l1l2.l1.pass) reasons.push(`L1 failed: ${l1l2.l1.checks.filter(c => !c.pass).map(c => `${c.id}:${c.code}`).join(', ')}`);
      if (!l1l2.l2.pass) reasons.push(`L2 failed: ${l1l2.l2.checks.filter(c => !c.pass).map(c => `${c.id}:${c.code}`).join(', ')}`);
      if (!l3.pass) reasons.push(`L3 failed: ${l3.error || l3.items.filter(i => !i.pass).map(i => i.id).join(', ')}`);
    }
    if (!expectPass && overall) {
      reasons.push('Anti-Oracle unexpectedly PASSED all layers');
    }
    if (!expectPass && variant.expectedFailLayer) {
      const layer = variant.expectedFailLayer;
      const layerPassed = layer === 'l1' ? l1l2.l1.pass : layer === 'l2' ? l1l2.l2.pass : l3.pass;
      if (layerPassed) {
        reasons.push(`Anti-Oracle expected to fail on ${layer.toUpperCase()} but ${layer.toUpperCase()} passed`);
      }
    }

    return {
      label,
      taskId: task.id,
      tier: task.tier,
      kind,
      ok: reasons.length === 0,
      l1: l1l2.l1.pass,
      l2: l1l2.l2.pass,
      l3: l3.pass,
      overall,
      reasons,
    };
  } catch (err) {
    return { label, taskId: task.id, tier: task.tier, kind, ok: false, reasons: [`exception: ${err.message}`] };
  } finally {
    try { await setupInfo?.cleanup?.(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export async function checkAllOracles({ tasksRoot = defaultTasksRoot, concurrency = 4, tiers = VALID_TIERS, cases = null } = {}) {
  const tasks = [];
  const loadErrors = [];
  const seenIds = new Set();
  const caseFilter = cases?.length ? new Set(cases.map(s => s.trim()).filter(Boolean)) : null;

  for (const tier of tiers) {
    const tierDir = join(tasksRoot, tier);
    if (!fs.existsSync(tierDir)) continue;
    const dirs = fs.readdirSync(tierDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirs) {
      if (seenIds.has(d.name)) {
        loadErrors.push(`DUPLICATE_TASK_ID:${d.name}`);
        continue;
      }
      seenIds.add(d.name);
      if (caseFilter && !caseFilter.has(d.name)) continue;
      try {
        tasks.push(await loadTaskPackage(join(tierDir, d.name), tier, d.name));
      } catch (err) {
        loadErrors.push(err.message);
      }
    }
  }

  const l3Judge = createL3Judge({ mode: 'mock' });
  const jobs = [];
  for (const task of tasks) {
    jobs.push({ task, kind: 'oracle', variant: task.oracles.oracle, index: null });
    task.oracles.perturbedOracles.forEach((v, i) => jobs.push({ task, kind: 'perturbed', variant: v, index: i }));
    task.oracles.antiOracles.forEach((v, i) => jobs.push({ task, kind: 'anti', variant: v, index: i }));
  }

  const { results } = await runWorkerPool(jobs, concurrency, job =>
    runSingleVariant(job.task, job.kind, job.variant, job.index, l3Judge),
  );

  const summarize = subset => {
    const count = kind => subset.filter(r => r.kind === kind);
    const passed = kind => count(kind).filter(r => r.ok).length;
    return {
      tasks: new Set(subset.map(r => r.taskId)).size,
      oracle: { passed: passed('oracle'), total: count('oracle').length },
      perturbed: { passed: passed('perturbed'), total: count('perturbed').length },
      anti: { passed: passed('anti'), total: count('anti').length },
    };
  };
  const failures = results.filter(r => !r.ok);
  const activeResults = results.filter(r => r.tier !== 'holdout');
  const holdoutResults = results.filter(r => r.tier === 'holdout');

  return {
    ok: loadErrors.length === 0 && failures.length === 0 && tasks.length > 0,
    tasksChecked: tasks.length,
    loadErrors,
    active: summarize(activeResults),
    holdout: summarize(holdoutResults),
    totals: summarize(results),
    failures,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  let tasksRoot = defaultTasksRoot;
  let concurrency = 4;
  let tiers = VALID_TIERS;
  let cases = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tasks-root') tasksRoot = resolve(args[++i]);
    else if (args[i] === '--concurrency') concurrency = Number(args[++i]);
    else if (args[i] === '--tier') {
      const t = args[++i];
      if (t === 'all') tiers = ['regression', 'target', 'probe'];
      else if (VALID_TIERS.includes(t)) tiers = [t];
      else { console.error(`INVALID_TIER:${t}`); process.exit(2); }
    } else if (args[i] === '--cases') {
      cases = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    }
  }
  const report = await checkAllOracles({ tasksRoot, concurrency, tiers, cases });
  console.log(JSON.stringify({
    ok: report.ok,
    tasksChecked: report.tasksChecked,
    loadErrors: report.loadErrors,
    active: report.active,
    holdout: report.holdout,
    totals: report.totals,
    failureCount: report.failures.length,
  }, null, 2));
  if (report.failures.length) {
    for (const f of report.failures) {
      console.error(`FAIL ${f.label}: ${f.reasons.join(' | ')}`);
    }
  }
  if (!report.ok) process.exit(1);
}
