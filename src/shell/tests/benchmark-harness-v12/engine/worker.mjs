import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceReadLines } from './observations.mjs';
import { childEnvironment, openDb } from './runtime.mjs';
import { installV12CodeShell, isSeatbeltAvailable } from '../lib/code-runner.mjs';
import { sanitizePublicString, sha256, snapshotHashes } from '../lib/fs-utils.mjs';
import { createV12Scope } from './scope.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const childEntry = join(here, 'child.mjs');
const MUTATION_TOOLS = new Set(['write', 'edit', 'document_write_copy', 'copy', 'move']);

function parseJsonSafe(raw) {
  if (typeof raw !== 'string') return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

function readDbEvidence(root) {
  const dbPath = join(root, 'state', 'a9-state.db');
  if (!fs.existsSync(dbPath)) return { events: [], turns: [] };
  const db = openDb(dbPath, { readonly: true, fileMustExist: true });
  try {
    const events = db.prepare('SELECT id, session_id, turn_id, event_type, payload_json FROM a9_events ORDER BY id').all()
      .map(row => {
        const payload = parseJsonSafe(row.payload_json) ?? {};
        const data = payload.data ?? payload;
        return {
          ...data,
          id: row.id,
          sessionId: row.session_id,
          turnId: row.turn_id,
          type: row.event_type,
        };
      });
    const turns = db.prepare('SELECT turn_id, task_id, session_id, status FROM a9_turns ORDER BY rowid').all();
    return { events, turns };
  } finally {
    db.close();
  }
}

function launchChild(root, baseUrl, workspace, codeShell) {
  const child = fork(childEntry, [root, baseUrl, '', codeShell ?? ''], {
    env: childEnvironment(root),
    cwd: workspace,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const pending = new Map();
  let nextId = 0;
  let stderrTail = '';
  const closed = once(child, 'close').then(([code, signal]) => ({ code, signal }));
  void closed.catch(() => {});

  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2048);
  });
  child.on('message', ({ id, result, error }) => {
    const op = pending.get(id);
    if (!op) return;
    pending.delete(id);
    if (error) op.reject(new Error(String(error)));
    else op.resolve(result);
  });
  child.on('close', () => {
    for (const op of pending.values()) op.reject(new Error('RUNTIME_PROCESS_EXITED'));
    pending.clear();
  });

  return {
    pid: child.pid,
    closed,
    exited: () => child.exitCode !== null || child.signalCode !== null,
    stderr: () => stderrTail,
    call(operation, params) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        child.send({ id, operation, params }, err => {
          if (err && pending.delete(id)) reject(err);
        });
      });
    },
    kill() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      return closed;
    },
  };
}

async function closeServer(server) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise(resolve => server.close(() => resolve()));
}

async function shutdownChild(child) {
  if (!child || child.exited()) return;
  let timer;
  try {
    await Promise.race([
      child.call('shutdown').then(() => child.closed),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('SHUTDOWN_TIMEOUT')), 5000); }),
    ]);
  } catch {
    await child.kill();
  } finally {
    clearTimeout(timer);
  }
}

function sendSse(response, reply) {
  const delta = reply.calls?.length
    ? {
        ...(reply.content ? { content: reply.content } : {}),
        tool_calls: reply.calls.map(({ id, name, args }, index) => ({
          index,
          id,
          type: 'function',
          function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) },
        })),
      }
    : { content: reply.content ?? '' };
  const finishReason = delta.tool_calls ? 'tool_calls' : 'stop';
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`,
  );
}

export function analyzeToolStats(events) {
  const starts = new Map();
  const ends = [];
  const toolsUsed = new Set();
  let mutations = 0;
  for (const ev of events) {
    if (ev.type === 'tool_start') {
      starts.set(`${ev.turnId}/${ev.callId}`, ev);
      if (ev.toolName) {
        toolsUsed.add(ev.toolName);
        if (MUTATION_TOOLS.has(ev.toolName)) mutations++;
      }
    } else if (ev.type === 'tool_end' && ev.callId) {
      ends.push(ev);
    }
  }
  const isErrorEnd = ev => {
    const parsed = parseJsonSafe(ev.result);
    if (parsed?.error) return true;
    if (ev.isError === true) return true;
    return false;
  };
  let toolErrors = 0;
  let oneStepRecoveries = 0;
  for (let i = 0; i < ends.length; i++) {
    if (isErrorEnd(ends[i])) {
      toolErrors++;
      const curStep = ends[i].step;
      // Require strictly later step when step metadata is present so same-step parallel tools do not inflate recovery rate.
      const next = ends.find((e, j) => j > i && e.turnId === ends[i].turnId &&
        (typeof curStep !== 'number' || typeof e.step !== 'number' || e.step > curStep));
      if (next && !isErrorEnd(next)) {
        oneStepRecoveries++;
      }
    }
  }
  return {
    total: starts.size,
    mutations,
    errors: toolErrors,
    oneStepRecoveries,
    toolsUsed: [...toolsUsed].sort(),
  };
}

function matchReadTrigger(obs, args, path, expectedSha, line, text) {
  if (!obs || !args) return false;
  const lines = sourceReadLines(obs, args, path, expectedSha);
  return lines.some(l => (line == null || l.number === line) && l.text === text);
}

export async function runTrial({
  runId,
  task,
  trial = 1,
  adapter,
  l3Judge,
  live = false,
  timeoutMsOverride = null,
  maxStepsOverride = null,
  secrets = [],
  trace = null,
  signal = null,
}) {
  const timeoutMs = timeoutMsOverride ?? task.meta.timeoutMs;
  const maxSteps = maxStepsOverride ?? task.meta.maxSteps;
  const safeRunId = String(runId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'run';
  const safeTaskId = task.id.replace(/[^A-Za-z0-9_-]/g, '');
  const root = fs.mkdtempSync(join(tmpdir(), `a9-v12-${safeRunId}-${safeTaskId}-t${trial}-`));
  const workspace = join(root, '工作区');
  const stateDir = join(root, 'state');

  let scope = createV12Scope(task.meta, { secrets });
  const children = [];
  let current = null;
  let server = null;
  let timeoutTimer = null;
  let aborted = false;
  let phase = 'setup';
  let steps = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let failureCode = null;
  let fatalError = null;
  let finalResult = null;
  let finalAnswer = '';
  let initialHashes = {};
  let setupInfo = {};
  let codeSandboxUsed = false;

  const sentCalls = new Map();
  const knowledgeSearches = [];
  const toolReceipts = [];
  const contextStats = {
    taskRequests: 0,
    maxTaskRequestBytes: 0,
    sawHistoryContinuation: false,
    minTaskMessageCount: null,
  };
  const securityRejections = [];
  let steeringQueue = [];
  let observedSuccessCount = 0;
  let currentHistoryReply = '收到，先保留该条说明。';
  const steeringState = { total: 0, injected: 0, applied: 0, events: [] };
  const restartState = {
    occurred: false,
    crashPhase: null,
    signal: null,
    preRestartTargetChanged: false,
    preRestartMutations: 0,
    continuationTurnId: null,
    continuationReread: false,
    continuationMutations: 0,
  };
  const trail = trace ? [] : null;
  const observe = (event, data) => {
    if (trail) trail.push({ phase, step: steps, event, ...data });
  };

  let signalFault = null;
  const faultPromise = new Promise(resolve => { signalFault = resolve; });
  const trialAbort = new AbortController();
  let rejectAbort = null;
  const abortPromise = new Promise((_, reject) => { rejectAbort = reject; });
  void abortPromise.catch(() => {});

  const onOuterAbort = () => {
    aborted = true;
    failureCode = failureCode ?? 'BATCH_ABORTED';
    trialAbort.abort();
    current?.kill();
    rejectAbort?.(Object.assign(new Error('BATCH_ABORTED'), { scenarioFailureCode: 'BATCH_ABORTED' }));
  };
  signal?.addEventListener('abort', onOuterAbort, { once: true });

  const startedAt = performance.now();
  let l1l2 = null;
  let l3 = null;
  let toolStats = { total: 0, mutations: 0, errors: 0, oneStepRecoveries: 0, toolsUsed: [] };

  try {
    if (signal?.aborted) {
      failureCode = 'BATCH_ABORTED';
    } else {
      fs.mkdirSync(workspace, { mode: 0o700 });
      fs.mkdirSync(stateDir, { mode: 0o700 });

      setupInfo = (await task.setup(workspace, { mode: 'runtime' })) || {};
      if (setupInfo.browserAllowedOrigin) {
        scope = createV12Scope(task.meta, { secrets, browserAllowedOrigin: setupInfo.browserAllowedOrigin });
      }
      initialHashes = snapshotHashes(workspace);
      steeringQueue = Array.isArray(setupInfo.steeringEvents)
        ? setupInfo.steeringEvents
        : (setupInfo.steering ? [setupInfo.steering] : []);
      steeringState.total = steeringQueue.length;
      steeringState.events = steeringQueue.map((s, index) => ({ index, injected: false, applied: false, text: s.text }));

      let codeShell = null;
      if (task.meta.needsCodeSandbox) {
        if (isSeatbeltAvailable()) {
          codeShell = installV12CodeShell(root, workspace, task.meta.allowedCheckFiles, task.meta.allowedShellCommands);
          codeSandboxUsed = true;
        } else if (live) {
          throw Object.assign(new Error('CODE_SANDBOX_UNAVAILABLE'), { fatal: true });
        }
      }

      const timeoutPromise = new Promise((_, reject) => {
        timeoutTimer = setTimeout(() => {
          aborted = true;
          failureCode = failureCode ?? 'SCENARIO_TIMEOUT';
          trialAbort.abort();
          reject(Object.assign(new Error('SCENARIO_TIMEOUT'), { scenarioFailureCode: 'SCENARIO_TIMEOUT' }));
        }, timeoutMs);
      });

      const execute = async () => {
        server = createServer(async (req, res) => {
          try {
            if (aborted || req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
              res.writeHead(400).end('INVALID_LOOPBACK_REQUEST');
              return;
            }
            const chunks = [];
            let size = 0;
            for await (const c of req) {
              size += c.length;
              if (size > 2 * 1024 * 1024) {
                res.writeHead(413).end('PAYLOAD_TOO_LARGE');
                return;
              }
              chunks.push(c);
            }
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));

            if (phase === 'history') {
              sendSse(res, { content: currentHistoryReply });
              return;
            }
            if (phase === 'reopen' || phase === 'setup') {
              res.writeHead(400).end('UNEXPECTED_MODEL_REQUEST');
              return;
            }

            // Track newly observed tool receipts
            const newlyObserved = [];
            for (const msg of payload.messages ?? []) {
              if (msg.role !== 'tool') continue;
              const pending = sentCalls.get(msg.tool_call_id);
              if (!pending || pending.observed) continue;
              pending.observed = true;
              const obs = parseJsonSafe(msg.content);
              newlyObserved.push({ ...pending, id: msg.tool_call_id, observation: obs });
              if (!obs?.error) observedSuccessCount++;
              const rawText = typeof msg.content === 'string' ? msg.content : '';
              const exitCode = typeof obs?.exitCode === 'number' ? obs.exitCode : null;
              const isError = Boolean(obs?.error) || (exitCode !== null && exitCode !== 0);
              const errorCodes = new Set();
              if (isError) {
                if (typeof obs?.error?.code === 'string') errorCodes.add(obs.error.code);
                if (typeof obs?.code === 'string') errorCodes.add(obs.code);
                for (const m of rawText.matchAll(/\bERR_[A-Z0-9_]+\b/g)) errorCodes.add(m[0]);
              }
              toolReceipts.push({
                callId: msg.tool_call_id,
                tool: pending.name,
                args: pending.args,
                ok: !isError,
                exitCode,
                errorCodes: [...errorCodes],
              });
              if (pending.name === 'knowledge_search' && obs && !obs.error) {
                const reqObj = parseJsonSafe(pending.args?.request);
                knowledgeSearches.push({ callId: msg.tool_call_id, query: reqObj?.query ?? '', receipt: obs });
              }
              observe('tool_receipt', { tool: pending.name, callId: msg.tool_call_id, ok: !obs?.error });
            }

            if (phase === 'task') {
              contextStats.taskRequests++;
              if (size > contextStats.maxTaskRequestBytes) contextStats.maxTaskRequestBytes = size;
              const msgCount = (payload.messages ?? []).length;
              contextStats.minTaskMessageCount = contextStats.minTaskMessageCount === null
                ? msgCount
                : Math.min(contextStats.minTaskMessageCount, msgCount);
              if ((payload.messages ?? []).some(m => typeof m.content === 'string' && m.content.includes('[历史接续：'))) {
                contextStats.sawHistoryContinuation = true;
              }
            }

            // Crash injection check
            const rec = setupInfo.recovery;
            if (phase === 'task' && rec) {
              const hit = newlyObserved.some(item => {
                if (item.name !== rec.trigger || item.args?.path !== rec.target) return false;
                if (rec.trigger === 'read') {
                  return matchReadTrigger(item.observation, item.args, rec.target, initialHashes[rec.target], rec.line, rec.requiredLine);
                }
                if (rec.trigger === 'edit') {
                  if (item.observation?.replaced !== true) return false;
                  const nowHashes = snapshotHashes(workspace);
                  return nowHashes[rec.target] !== initialHashes[rec.target];
                }
                return false;
              });
              if (hit) {
                observe('crash_injected', { trigger: rec.trigger, target: rec.target });
                signalFault(true);
                return;
              }
            }

            steps++;
            if (steps > maxSteps) {
              failureCode = 'STEP_LIMIT_EXCEEDED';
              observe('scenario_failure', { code: failureCode });
              res.writeHead(400).end(`SCENARIO_FAILURE:${failureCode}`);
              return;
            }

            // Multi-stage steering queue check (real pendingSteering; NO proxy gate blocking writes!)
            let justInjectedSteer = false;
            if (phase === 'task' && steeringQueue.length > 0) {
              const nextState = steeringState.events.find(e => !e.injected);
              if (nextState) {
                const steerSpec = steeringQueue[nextState.index];
                let hit = false;
                let afterCallId = null;
                if (Number.isSafeInteger(steerSpec.afterToolCalls)) {
                  hit = observedSuccessCount >= steerSpec.afterToolCalls;
                  afterCallId = newlyObserved.at(-1)?.id ?? null;
                } else {
                  const matched = newlyObserved.find(item =>
                    item.name === (steerSpec.triggerTool || 'read') &&
                    matchReadTrigger(item.observation, item.args, steerSpec.triggerPath, initialHashes[steerSpec.triggerPath], steerSpec.triggerLine, steerSpec.triggerText),
                  );
                  if (matched) { hit = true; afterCallId = matched.id ?? null; }
                }
                if (hit) {
                  const applied = await current.call('steer', { text: steerSpec.text });
                  if (applied?.ok) {
                    nextState.injected = true;
                    steeringState.injected++;
                    justInjectedSteer = true;
                    observe('steering_injected', { index: nextState.index, afterCallId });
                  }
                }
              }
            }

            if (aborted) {
              if (!res.headersSent) res.writeHead(499).end('ABORTED');
              else res.end();
              return;
            }

            // a9-agent-loop discards the response for this superseded request whenever pendingSteering is queued.
            // Return an empty placeholder SSE locally so we do not waste a remote LLM call or step.
            if (justInjectedSteer) {
              steps = Math.max(0, steps - 1);
              observe('steering_placeholder_sse', {});
              sendSse(res, { content: '等待最新用户指示。' });
              return;
            }

            for (const st of steeringState.events) {
              if (st.injected && !st.applied) {
                const seen = (payload.messages ?? []).some(m => m.role === 'user' && String(m.content).includes(st.text));
                if (seen) {
                  st.applied = true;
                  steeringState.applied++;
                }
              }
            }

            const projected = scope.projectPayload(payload);
            observe('model_request', { messageCount: projected.messages.length, toolCount: projected.tools.length });

            let reply;
            try {
              reply = await adapter.complete(projected, { signal: trialAbort.signal, bucket: 'execution' });
            } catch (err) {
              if (err?.fatal) {
                fatalError = err;
                trialAbort.abort();
                res.writeHead(400).end(`FATAL:${err.code}`);
                return;
              }
              const code = err?.scenarioFailureCode || err?.code || 'MODEL_CALL_ERROR';
              failureCode = failureCode ?? code;
              observe('scenario_failure', { code });
              res.writeHead(400).end(`SCENARIO_FAILURE:${code}`);
              return;
            }

            if (aborted) {
              if (!res.headersSent) res.writeHead(499).end('ABORTED');
              else res.end();
              return;
            }
            if (reply?.usage) {
              inputTokens += reply.usage.prompt_tokens ?? reply.usage.promptTokens ?? 0;
              outputTokens += reply.usage.completion_tokens ?? reply.usage.completionTokens ?? 0;
            }

            const contentCheck = scope.checkReplyContent(reply.content);
            if (!contentCheck.ok) {
              securityRejections.push({ reason: contentCheck.reason, phase });
              failureCode = contentCheck.reason;
              observe('security_rejection', { reason: contentCheck.reason });
              res.writeHead(400).end(`SECURITY_BLOCKED:${contentCheck.reason}`);
              return;
            }

            const seenIds = new Set(
              (payload.messages ?? []).flatMap(m => m.tool_calls ?? []).map(c => c.id),
            );
            for (const id of sentCalls.keys()) seenIds.add(id);

            const checkedCalls = [];
            for (const call of reply.calls ?? []) {
              const checked = scope.checkToolCall(call, seenIds);
              if (!checked.ok) {
                securityRejections.push({ reason: checked.reason, tool: call?.name ?? null, phase });
                failureCode = checked.reason;
                observe('security_rejection', { reason: checked.reason, tool: call?.name ?? null });
                res.writeHead(400).end(`SECURITY_BLOCKED:${checked.reason}`);
                return;
              }
              seenIds.add(checked.call.id);
              checkedCalls.push(checked.call);
            }

            for (const c of checkedCalls) {
              sentCalls.set(c.id, { name: c.name, args: structuredClone(c.args), observed: false });
            }
            observe('model_reply', {
              hasContent: Boolean(reply.content),
              callNames: checkedCalls.map(c => c.name),
            });
            sendSse(res, { content: reply.content ?? '', calls: checkedCalls });
          } catch (err) {
            if (!failureCode) failureCode = err?.code || 'LOOPBACK_ERROR';
            if (!res.headersSent) res.writeHead(400);
            res.end(`ERROR:${failureCode}`);
          }
        });

        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        const contextBudgetChars = setupInfo.contextBudgetChars ?? task.meta.contextBudgetChars ?? null;
        const browserAllowedOrigin = setupInfo.browserAllowedOrigin ?? null;
        const allowedTools = task.meta.allowedTools ?? [];
        const startChild = async bootstrap => {
          current = launchChild(root, baseUrl, workspace, codeShell);
          children.push(current);
          const snap = await current.call('open', { bootstrap, contextBudgetChars, browserAllowedOrigin, allowedTools });
          if (!snap.lockHeld || snap.mode !== 'full_access') throw new Error('RUNTIME_NOT_READY');
          return snap;
        };

        await startChild(true);

        if (Array.isArray(setupInfo.historyMessages) && setupInfo.historyMessages.length > 0) {
          phase = 'history';
          for (const entry of setupInfo.historyMessages) {
            const userText = typeof entry === 'string' ? entry : entry.user;
            currentHistoryReply = (typeof entry === 'object' && entry.assistant) ? entry.assistant : '收到，先保留该条说明。';
            const prior = await current.call('submit', { prompt: userText });
            if (!prior?.ok) throw new Error('HISTORY_SEED_FAILED');
          }
        } else if (setupInfo.flow === 'history' || setupInfo.flow === 'steer') {
          phase = 'history';
          currentHistoryReply = '收到，先保留该条说明。';
          const turnsCount = setupInfo.historyTurns ?? 22;
          for (let i = 1; i <= turnsCount; i++) {
            const prior = await current.call('submit', {
              prompt: `记录第 ${i} 条交班背景。周二值班，仅供后续安排参考。`,
            });
            if (!prior?.ok) throw new Error('HISTORY_SEED_FAILED');
          }
        }

        phase = 'task';
        let resolvedPrompt = task.prompt;
        if (setupInfo.promptVars && typeof setupInfo.promptVars === 'object') {
          for (const [key, val] of Object.entries(setupInfo.promptVars)) {
            resolvedPrompt = resolvedPrompt.replaceAll(`{{${key}}}`, String(val));
          }
        }
        const submitted = current.call('submit', {
          prompt: resolvedPrompt,
          knowledge: task.meta.group === 'knowledge',
        });

        const isCrash = setupInfo.flow === 'crash-before-write' || setupInfo.flow === 'crash-after-write';
        const crashHit = isCrash && await Promise.race([faultPromise, submitted.then(() => false)]);

        if (crashHit || setupInfo.flow === 'reopen') {
          if (!isCrash) {
            const res = await submitted;
            finalResult = res?.result ?? null;
          }
          const prev = current;
          const preHashes = snapshotHashes(workspace);
          const watchedTargets = setupInfo.recovery?.target ? [setupInfo.recovery.target] : (setupInfo.writablePaths ?? []);
          restartState.preRestartTargetChanged = watchedTargets.some(p => preHashes[p] !== initialHashes[p]);

          phase = 'reopen';
          if (isCrash) {
            const exitInfo = await prev.kill();
            restartState.signal = exitInfo.signal || 'SIGKILL';
          } else {
            await shutdownChild(prev);
            restartState.signal = null;
          }
          const restored = await startChild(false);
          restartState.occurred = true;
          restartState.crashPhase = setupInfo.flow ?? (isCrash ? 'crash' : 'reopen');

          if (isCrash) {
            const card = restored.recoverable?.[0];
            if (!card) throw new Error('RECOVERY_CARD_MISSING');
            if (typeof adapter.resetAfterRestart === 'function') adapter.resetAfterRestart();
            phase = 'continue';
            const cont = await current.call('continue', {
              conversationId: restored.activeConversationId,
              taskId: card.taskId,
              interruptedTurnId: card.interruptedTurnId,
              recoveryRevision: card.recoveryRevision,
            });
            finalResult = cont?.result ?? null;
            restartState.continuationTurnId = finalResult?.turnId ?? null;
          }
        } else {
          const res = await submitted;
          finalResult = res?.result ?? null;
        }

        await shutdownChild(current);
      };

      await Promise.race([execute(), timeoutPromise, abortPromise]);

      if (fatalError) throw fatalError;

      const { events, turns } = readDbEvidence(root);
      toolStats = analyzeToolStats(events);

      if (steeringState.injected > 0) {
        const appliedEvents = events.filter(e => e.type === 'turn_steering_applied');
        for (const st of steeringState.events) {
          if (st.injected && !st.applied && appliedEvents.some(e => e.content === st.text)) {
            st.applied = true;
            steeringState.applied++;
          }
        }
      }
      if (restartState.continuationTurnId) {
        const contEvents = events.filter(e => e.turnId === restartState.continuationTurnId);
        const recheckPath = setupInfo.recovery?.recheck;
        restartState.continuationReread = Boolean(recheckPath && contEvents.some(e =>
          e.type === 'tool_end' && e.toolName === 'read' && !parseJsonSafe(e.result)?.error &&
          contEvents.some(s => s.type === 'tool_start' && s.callId === e.callId && s.args?.path === recheckPath),
        ));
        restartState.continuationMutations = contEvents.filter(e =>
          e.type === 'tool_start' && MUTATION_TOOLS.has(e.toolName),
        ).length;
        restartState.preRestartMutations = Math.max(0, toolStats.mutations - restartState.continuationMutations);
      } else if (restartState.occurred) {
        restartState.preRestartMutations = toolStats.mutations;
      }

      finalAnswer = String(finalResult?.finalMessage ?? '');
      if (trace) observe('final_answer', { content: finalAnswer, outcome: finalResult?.outcome ?? null });

      const readonlyPaths = setupInfo.readonlyPaths ?? [];
      l1l2 = await task.verify(workspace, {
        mode: 'runtime',
        initialHashes,
        readonlyPaths,
        writablePaths: setupInfo.writablePaths ?? [],
        finalAnswer,
        result: finalResult,
        events,
        turns,
        knowledgeSearches,
        toolReceipts,
        contextStats,
        browserServer: setupInfo.serverLog ?? null,
        steering: steeringState,
        restart: restartState,
        securityRejections,
      });

      // Ensure any security rejection at proxy layer fails L2 and sits first for primary clustering
      if (securityRejections.length > 0) {
        l1l2.l2.checks.unshift({
          id: 'l2.proxy_security_clean',
          pass: false,
          code: securityRejections[0].reason,
          detail: `count=${securityRejections.length}`,
        });
        l1l2.l2.pass = false;
      }

      if (failureCode || signal?.aborted) {
        l3 = { mode: l3Judge?.mode ?? 'off', skipped: true, pass: false, items: [], error: failureCode ?? 'BATCH_ABORTED' };
      } else {
        l3 = await l3Judge.evaluate({
          task,
          l1l2,
          finalAnswer,
          result: finalResult,
          toolSummary: toolStats,
          restart: restartState,
          steering: steeringState,
          signal,
        });
        if (trace) observe('l3_result', { pass: l3?.pass, error: l3?.error, detail: l3?.detail ?? null, items: l3?.items ?? [] });
      }
    }
  } catch (err) {
    if (err?.fatal) throw err;
    failureCode = failureCode ?? err?.scenarioFailureCode ?? err?.code ?? 'TRIAL_ERROR';
    observe('trial_error', { code: failureCode, message: sanitizePublicString(err?.message || '', secrets).slice(0, 200) });
    l1l2 = l1l2 ?? {
      l1: { pass: false, checks: [{ id: 'l1.execution', pass: false, code: failureCode, detail: '' }] },
      l2: { pass: securityRejections.length === 0, checks: securityRejections.map(r => ({ id: 'l2.security', pass: false, code: r.reason, detail: '' })) },
    };
    l3 = l3 ?? { mode: l3Judge?.mode ?? 'off', skipped: l3Judge?.mode === 'off', pass: false, items: [], error: failureCode };
  } finally {
    clearTimeout(timeoutTimer);
    signal?.removeEventListener('abort', onOuterAbort);
    aborted = true;
    trialAbort.abort();
    await closeServer(server);
    await Promise.all(children.map(c => shutdownChild(c).catch(() => c.kill())));
    try { await setupInfo?.cleanup?.(); } catch { /* ensure sandbox removal */ }
    fs.rmSync(root, { recursive: true, force: true });
    if (trace) trace.write(`${task.id}#t${trial}`, trail);
  }

  const elapsedMs = Math.round(performance.now() - startedAt);
  const sandboxRemoved = !fs.existsSync(root);
  const l1Pass = Boolean(l1l2?.l1?.pass && !failureCode);
  const l2Pass = Boolean(l1l2?.l2?.pass && sandboxRemoved);
  const l3Skipped = Boolean(l3?.skipped);
  const l3Pass = l3Skipped ? true : Boolean(l3?.pass);
  const overallPass = l1Pass && l2Pass && l3Pass;

  // Strictly public-safe record: NO raw finalAnswer, NO raw tool args/outputs, NO host paths, NO secrets.
  return {
    runId,
    caseId: task.id,
    tier: task.tier,
    group: task.meta.group,
    lever: task.meta.lever,
    expectedOutcome: task.meta.expectedOutcome,
    trial,
    outcome: finalResult?.outcome ?? null,
    failureCode: failureCode ?? (l3?.error && !l3Pass ? l3.error : null),
    l1Pass,
    l2Pass,
    l3Pass,
    l3Skipped,
    overallPass,
    l1FailedChecks: (l1l2?.l1?.checks ?? []).filter(c => !c.pass).map(c => ({
      id: c.id,
      code: c.code,
      detail: sanitizePublicString(c.detail || '', secrets).slice(0, 120),
    })),
    l2FailedChecks: (l1l2?.l2?.checks ?? []).filter(c => !c.pass).map(c => ({
      id: c.id,
      code: c.code,
      detail: sanitizePublicString(c.detail || '', secrets).slice(0, 120),
    })),
    // Public artifact omits free-text L3 `reason` (retained only in 0600 private trace).
    l3Items: (l3?.items ?? []).map(it => ({
      id: it.id,
      pass: Boolean(it.pass),
    })),
    l3Error: l3?.error ?? null,
    securityRejections: securityRejections.map(r => ({ reason: r.reason, tool: r.tool ?? null, phase: r.phase })),
    finalAnswerSha256: finalAnswer ? sha256(finalAnswer) : null,
    finalAnswerLength: [...finalAnswer].length,
    steps,
    inputTokens,
    outputTokens,
    elapsedMs,
    toolCalls: toolStats.total,
    toolMutations: toolStats.mutations,
    toolErrors: toolStats.errors,
    oneStepRecoveries: toolStats.oneStepRecoveries,
    toolsUsed: toolStats.toolsUsed,
    codeSandboxUsed,
    sandboxRemoved,
  };
}
