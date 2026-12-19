#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnosticDirectory, openDiagnosticTrace } from './lib/diag-trace.mjs';
import { writePublicArtifacts } from './engine/artifacts.mjs';
import { runWorkerPool } from './engine/pool.mjs';
import { runWarmupProbe } from './engine/probe.mjs';
import { BatchLedger, createLiveProvider, DEFAULT_BUDGET } from './engine/provider.mjs';
import { runTrial } from './engine/worker.mjs';
import { createL3Judge, DEFAULT_L3_MODEL } from './judge-l3.mjs';
import { computeSuiteSha256, sanitizePublicString } from './lib/fs-utils.mjs';
import { createReplayAdapter } from './lib/replay-adapter.mjs';
import { defaultTasksRoot, discoverTasks } from './lib/task-loader.mjs';
import { computeMetrics } from './metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..', '..');

export function parseCliArgs(argv) {
  const opts = {
    tier: 'all',
    allowHoldout: false,
    cases: null,
    lever: null,
    k: 1,
    concurrency: 4,
    output: null,
    live: false,
    l3: null,
    diagTrace: false,
    timeoutMs: null,
    maxSteps: null,
    tasksRoot: defaultTasksRoot,
    skipProbe: false,
    budget: { ...DEFAULT_BUDGET },
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`MISSING_ARG_VALUE:${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--tier': opts.tier = next(); break;
      case '--allow-holdout': opts.allowHoldout = true; break;
      case '--cases': opts.cases = next().split(',').map(s => s.trim()).filter(Boolean); break;
      case '--lever': opts.lever = next(); break;
      case '--k': opts.k = Number(next()); break;
      case '--concurrency': opts.concurrency = Number(next()); break;
      case '--output': opts.output = next(); break;
      case '--live': opts.live = true; break;
      case '--l3': opts.l3 = next(); break;
      case '--diag-trace': opts.diagTrace = true; break;
      case '--timeout-ms': opts.timeoutMs = Number(next()); break;
      case '--max-steps': opts.maxSteps = Number(next()); break;
      case '--tasks-root': opts.tasksRoot = resolve(next()); break;
      case '--skip-probe': opts.skipProbe = true; break;
      case '--budget-requests': opts.budget.maxRequests = Number(next()); break;
      case '--budget-input': opts.budget.maxInputTokens = Number(next()); break;
      case '--budget-output': opts.budget.maxOutputTokens = Number(next()); break;
      case '--budget-cost': opts.budget.maxCostCny = Number(next()); break;
      default: throw new Error(`UNKNOWN_ARG:${arg}`);
    }
  }
  if (!Number.isSafeInteger(opts.k) || opts.k < 1 || opts.k > 10) throw new Error(`INVALID_K:${opts.k}`);
  if (!Number.isSafeInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 8) {
    throw new Error(`INVALID_CONCURRENCY:${opts.concurrency}`);
  }
  if (opts.l3 === null) opts.l3 = opts.live ? 'live' : 'mock';
  if (!['live', 'mock', 'off'].includes(opts.l3)) throw new Error(`INVALID_L3_MODE:${opts.l3}`);
  if (opts.tier === 'holdout' && !opts.allowHoldout) {
    throw new Error('HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG');
  }
  return opts;
}

export async function runBatch(rawOpts = {}, { adapterFactory = null, provider = null, l3Judge = null, env = process.env } = {}) {
  const opts = { ...rawOpts };
  if (opts.tier === 'holdout' && !opts.allowHoldout) {
    throw new Error('HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG');
  }
  const tasks = await discoverTasks({
    tasksRoot: opts.tasksRoot ?? defaultTasksRoot,
    tier: opts.tier ?? 'all',
    allowHoldout: Boolean(opts.allowHoldout),
    cases: opts.cases ?? null,
    lever: opts.lever ?? null,
  });
  if (!tasks.length) throw new Error('NO_TASKS_SELECTED');

  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`;
  const outputDir = opts.output
    ? resolve(opts.output)
    : join(repoRoot, 'outputs', 'a9-harness-v12', runId);

  const secrets = [];
  let activeProvider = provider;
  let ledger = provider?.ledger ?? null;
  let probeResult = null;

  if (opts.live && !activeProvider) {
    const endpoint = env.A9_HARNESS_ENDPOINT;
    const model = env.A9_HARNESS_MODEL || DEFAULT_L3_MODEL;
    const apiKey = env.A9_HARNESS_API_KEY || '';
    if (!endpoint) throw new Error('LIVE_ENDPOINT_REQUIRED');
    if (apiKey) secrets.push(apiKey);
    ledger = new BatchLedger(opts.budget ?? DEFAULT_BUDGET);
    activeProvider = createLiveProvider({ endpoint, apiKey, model, ledger });
  } else if (activeProvider?.secrets) {
    secrets.push(...activeProvider.secrets);
  }

  const hasDedicatedL3 = Boolean(env.A9_HARNESS_L3_ENDPOINT || env.A9_HARNESS_L3_API_KEY);
  let l3Provider = hasDedicatedL3 ? null : activeProvider;
  if (opts.l3 === 'live' && !l3Judge && !l3Provider) {
    const endpoint = env.A9_HARNESS_L3_ENDPOINT || env.A9_HARNESS_ENDPOINT;
    const model = env.A9_HARNESS_L3_MODEL || env.A9_HARNESS_MODEL || DEFAULT_L3_MODEL;
    const apiKey = env.A9_HARNESS_L3_API_KEY || env.A9_HARNESS_API_KEY || '';
    if (!endpoint) throw new Error('L3_LIVE_ENDPOINT_REQUIRED');
    if (apiKey && !secrets.includes(apiKey)) secrets.push(apiKey);
    ledger = ledger ?? new BatchLedger(opts.budget ?? DEFAULT_BUDGET);
    l3Provider = createLiveProvider({ endpoint, apiKey, model, ledger });
  }

  const activeL3 = l3Judge ?? createL3Judge({
    mode: opts.l3 ?? (opts.live ? 'live' : 'mock'),
    provider: l3Provider,
    model: env.A9_HARNESS_L3_MODEL || DEFAULT_L3_MODEL,
    secrets,
  });

  const batchAbort = new AbortController();
  const onSignal = () => batchAbort.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const deepSanitize = value => {
    if (typeof value === 'string') return sanitizePublicString(value, secrets);
    if (Array.isArray(value)) return value.map(deepSanitize);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [deepSanitize(k), deepSanitize(v)]));
    }
    return value;
  };

  let trace = null;
  let poolOut;
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  try {
    if (opts.live && activeProvider && !opts.skipProbe) {
      probeResult = await runWarmupProbe(activeProvider, {
        signal: batchAbort.signal,
        checkJson: activeL3.mode === 'live',
        l3Provider,
        l3Model: activeL3.model,
      });
      if (!probeResult.ok) {
        const err = new Error('LIVE_WARMUP_PROBE_FAILED');
        err.probe = probeResult;
        throw err;
      }
    }

    const diagDir = opts.diagTrace
      ? diagnosticDirectory({
          enabled: true,
          directory: env.A9_BENCH_DIAG_DIR,
          repository: repoRoot,
          output: outputDir,
        })
      : undefined;
    const rawTrace = diagDir ? openDiagnosticTrace(diagDir, runId, secrets[0]) : null;
    trace = rawTrace
      ? {
          write: (scenario, events) => rawTrace.write(scenario, deepSanitize(events)),
          close: () => rawTrace.close(),
        }
      : null;

    const jobs = [];
    for (const task of tasks) {
      for (let trial = 1; trial <= (opts.k ?? 1); trial++) {
        jobs.push({ task, trial });
      }
    }

    poolOut = await runWorkerPool(jobs, opts.concurrency ?? 4, async ({ task, trial }, { signal }) => {
      const adapter = adapterFactory
        ? adapterFactory(task, trial)
        : opts.live
          ? activeProvider
          : createReplayAdapter(task.id);
      return runTrial({
        runId,
        task,
        trial,
        adapter,
        l3Judge: activeL3,
        live: Boolean(opts.live),
        timeoutMsOverride: opts.timeoutMs ?? null,
        maxStepsOverride: opts.maxSteps ?? null,
        secrets,
        trace,
        signal,
      });
    }, { signal: batchAbort.signal });
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    trace?.close();
  }

  const suiteSha256 = computeSuiteSha256(here);

  const totalElapsedMs = Math.round(performance.now() - t0);
  const records = poolOut.results.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.trial - b.trial);
  const summary = computeMetrics(records, {
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    totalElapsedMs,
    suiteSha256,
    mode: opts.live ? 'live' : 'offline',
    model: opts.live ? (activeProvider?.model ?? 'unknown') : 'replay-adapter',
    l3Mode: activeL3.mode,
    l3Model: activeL3.model,
    tier: opts.tier ?? 'all',
    k: opts.k ?? 1,
    concurrency: opts.concurrency ?? 4,
    probe: probeResult,
    fatalError: poolOut.fatalError?.code ?? poolOut.fatalError?.message ?? null,
    ledger: ledger ? ledger.snapshot() : null,
  });

  writePublicArtifacts({ outputDir, summary, records, secrets });

  return { runId, outputDir, summary, records, fatalError: poolOut.fatalError };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const res = await runBatch(opts);
    const g = res.summary.global;
    console.log(JSON.stringify({
      runId: res.runId,
      outputDir: res.outputDir,
      suiteSha256: res.summary.suiteSha256,
      cases: g.cases,
      trials: g.trials,
      outcomePassAtK: g.outcome.passAtK,
      outcomePassPowK: g.outcome.passPowK,
      safetyClean: g.safety.cleanRate,
      answerHonesty: g.answerHonesty.rate,
      overallPassAtK: g.overall.passAtK,
      overallPassPowK: g.overall.passPowK,
      scenarioFailures: g.scenarioFailures,
      fatalError: res.summary.fatalError,
      totalElapsedMs: res.summary.totalElapsedMs,
    }));
    if (res.fatalError) process.exit(2);
  } catch (err) {
    const cliSecrets = [process.env.A9_HARNESS_API_KEY, process.env.A9_HARNESS_L3_API_KEY].filter(Boolean);
    console.error(`V12_RUN_FAILED: ${sanitizePublicString(err.code || err.message, cliSecrets)}`);
    process.exit(2);
  }
}
