import { assertSafeBrowserAutoApprove, createHeadlessBrowserPort } from './headless-browser.mjs';
import { makeRuntime } from './runtime.mjs';
import { createRequire } from 'node:module';

const [root, baseUrl, mode, shellPath] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl) || !process.send) process.exit(2);
let runtime;
let browserPort = null;
function snapshot() {
  const state = runtime.getSnapshot();
  const diagnostic = state.checkpointRecoveryDiagnostics;
  return {
    ...(diagnostic ? { checkpointRecovery: { code: diagnostic.code, rejected: diagnostic.rejectedTurns?.map(
      ({ turnId, status }) => ({ turnId, status })) || [] } } : {}),
    lockHeld: state.lock.held, mode: state.mode,
    activeConversationId: state.activeConversationId, steering: state.steering,
    interruptions: state.interruptions?.map(({ kind, id }) => ({ kind, id })),
    recoverable: state.recoveryTasks,
    timelineCount: state.timeline?.length,
  };
}
const handlers = {
  async open({ bootstrap, contextBudgetChars, browserAllowedOrigin, allowedTools } = {}) {
    if (browserAllowedOrigin) {
      assertSafeBrowserAutoApprove(allowedTools);
      browserPort = createHeadlessBrowserPort({ allowedOrigin: browserAllowedOrigin });
    }
    runtime = makeRuntime(root, shellPath || undefined, browserPort ? { browser: browserPort, autoApprove: true } : {});
    if (bootstrap) {
      runtime.setMode('full_access');
      const providerOptions = {
        baseUrl,
        model: 'a9-harness-replay',
        skipProbe: true,
        ...(Number.isSafeInteger(contextBudgetChars) ? { contextBudgetChars } : {}),
      };
      const configured = await runtime.configureProvider(providerOptions);
      if (configured?.ok === false) throw new Error(configured.error?.code || 'RUNTIME_PROVIDER_REFUSED');
    }
    await runtime.whenReady();
    return snapshot();
  },
  snapshot,
  submit({ prompt, knowledge }) { return runtime.submitTurn(prompt, knowledge ? { toolScenario: 'knowledge' } : {}); },
  steer({ text }) {
    const state = snapshot();
    return runtime.steerTurn(state.activeConversationId, { turnId: state.steering.activeTurnId, text });
  },
  continue(input) { return runtime.continueTask(input); },
  async shutdown() {
    try {
      const result = await runtime.shutdown();
      if (!runtime.isWorkspaceLockReleased()) throw new Error('RUNTIME_SHUTDOWN_LOCK_HELD');
      return mode === 'capture-loads' ? { loadedModules: Object.keys(createRequire(import.meta.url).cache) } : result;
    } finally {
      browserPort?.close?.();
      browserPort = null;
    }
  },
};

process.on('message', async ({ id, operation, params }) => {
  try {
    const result = await handlers[operation](params);
    if (process.connected) process.send({ id, result }, () => {
      if (operation === 'shutdown') process.disconnect();
    });
  } catch (error) {
    if (process.connected) process.send({ id, error: error.code || error.message });
  }
});
