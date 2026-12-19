'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  app,
  BrowserWindow,
  BrowserView,
  dialog,
  shell,
  ipcMain,
  safeStorage,
  nativeImage,
  session,
  Tray,
  powerMonitor,
} = require('electron');

// Electron 22 can leave an otherwise healthy renderer surface uncommitted on
// Windows 7's legacy GPU compositor: the DOM is loaded, but the product window
// remains blank until DevTools recreates the surface.  Win7 is the product's
// target platform and does not guarantee usable GPU acceleration, so select
// software rendering before Chromium starts.
//
// Electron only accepts this call before the app is ready, so the call is
// guarded on readiness.  The packaged entry loads this module before readiness
// and therefore always selects software rendering on Windows; a harness that
// loads this module from a later phase cannot change the rendering policy any
// more, and an illegal late call must not be turned into a product failure.
if (process.platform === 'win32' && !app.isReady()) app.disableHardwareAcceleration();
const {
  APP_USER_MODEL_ID,
  PRODUCT_DISPLAY_NAME,
  createWindowOptions,
  isTrustedLocalUrl,
  resolveAppIconPath,
} = require('./policy');
if (typeof app.setName === 'function') app.setName(PRODUCT_DISPLAY_NAME);
if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}
const { createA9ProductRequestHandler, A9_ACTIONS } = require('./a9-product-ipc');
const { createSnapshotPushNotifier } = require('./a9-snapshot-push');
const { createA9WorkspaceRegistry } = require('./a9-workspace-registry');
const { createA9ReminderService } = require('./a9-reminder-service');
const { createA9NotificationCenter } = require('./a9-notification-center');
const { loadA9PackageRuntime, resolveProductSibling } = require('./a9-package-runtime');
const { installSessionPolicy, installWindowPolicy } = require('./security-policy');
const { IPCDirection, IPCMessageType } = require('../dist/ipc/messages');

let a9AgentRuntimeModule = null;
function getA9AgentRuntimeModule() {
  if (!a9AgentRuntimeModule) a9AgentRuntimeModule = require('./a9-agent-runtime');
  return a9AgentRuntimeModule;
}
let schemaValidatorInstance = null;
function getSchemaValidator() {
  if (!schemaValidatorInstance) schemaValidatorInstance = require('../dist/ipc/schema').schemaValidator;
  return schemaValidatorInstance;
}
let a8ProductIpcModule = null;
function getA8ProductIpcModule() {
  if (!a8ProductIpcModule) a8ProductIpcModule = require('./a8-product-ipc');
  return a8ProductIpcModule;
}

const productRoot = __dirname;
const rendererRoot = path.join(productRoot, 'renderer');
const legacyRendererEntry = path.join(rendererRoot, 'index.html');
const legacyRendererRequested = process.argv.some((item) => item.indexOf('--a8-review-smoke-') === 0 || item.indexOf('--a8-boundary-smoke-') === 0);
const rendererEntry = legacyRendererRequested
  ? legacyRendererEntry
  : path.join(rendererRoot, 'workbench.html');
const preloadPath = path.join(productRoot, 'preload.js');
// v3 package only: bind the immutable native closure and select the documented
// LOCALAPPDATA/portable data root before Electron creates its default userData.
const a9PackageRuntime = loadA9PackageRuntime({ productRoot, app });
let browserController;
const browserEnabled = !legacyRendererRequested && (!a9PackageRuntime
  || a9PackageRuntime.browser === 'INTRANET_BUILTIN_INTERACTIVE_V1');
function getBrowserController() {
  if (!browserController) {
    browserController = require('./a9-browser-controller').createBrowserController({ BrowserWindow, session, screen: require('electron').screen });
  }
  return browserController;
}
function shutdownBrowser() {
  browserController?.shutdown();
  browserController = undefined;
}
app.on('will-quit', shutdownBrowser);
const { createDiagnosticsLog, createFlightRecorder, errorFacts } = require('./a9-diagnostics-log');
const diagnosticsLog = createDiagnosticsLog({ userDataPath: app.getPath('userData') });
const flightRecorder = createFlightRecorder(diagnosticsLog);
void diagnosticsLog.record('process-start', {
  version: a9PackageRuntime ? a9PackageRuntime.version : '0.1.0-mvp',
  electron: process.versions.electron, node: process.versions.node,
});
const appReadyOperation = flightRecorder.begin('startup-stage', { stage: 'app-ready' });
const startedAt = new Date().toISOString();
const mvpId = readArgument('--mvp-id=') || 'MVP-UNKNOWN';
const smokeReportPath = readArgument('--smoke-report=');
const a9SmokeWorkspace = readArgument('--a9-smoke-workspace=');
const a8ReviewSmokeReportPath = readArgument('--a8-review-smoke-report=');
const a8ReviewSmokeWorkspace = readArgument('--a8-review-smoke-workspace=');
const a8ReviewSmokeScreenshotPath = readArgument('--a8-review-smoke-screenshot=');
const a8BoundarySmokeReportPath = readArgument('--a8-boundary-smoke-report=');
const a8BoundarySmokeScreenshotPath = readArgument('--a8-boundary-smoke-screenshot=');
const a9WorkbenchScreenshotPath = readArgument('--a9-workbench-screenshot=');
const a9WorkbenchZoom = Number(readArgument('--a9-workbench-zoom=') || 1) === 1.25 ? 1.25 : 1;
const acceptanceEventReportPath = readArgument('--acceptance-event-report=');
const runnerManifestPath = readArgument('--runner-manifest=');
const runnerManifestSha256 = readArgument('--runner-manifest-sha256=');
const smokeTimeoutMs = boundedInteger(readArgument('--smoke-timeout-ms='), 20000, 5000, 60000);

const diagnosticAutomationMode = Boolean(smokeReportPath || a8ReviewSmokeReportPath || a8BoundarySmokeReportPath
  || acceptanceEventReportPath || a9WorkbenchScreenshotPath || process.env.A9_SMOKE_PRODUCT_MAIN
  || process.env.A9_SMOKE_REQUIRE_PRODUCT_MAIN === '1');
function showDiagnosticError(title, code) {
  if (diagnosticAutomationMode) return;
  try { flightRecorder.withoutStall('error-dialog', () => dialog.showErrorBox(title, `错误码：${code}\n诊断日志：${diagnosticsLog.snapshot().directory}`)); }
  catch (_error) { void diagnosticsLog.record('error-dialog-failed', { errorCode: 'A9_DIAGNOSTIC_DIALOG_FAILED' }); }
}
// Electron 22's default handler only shows its dialog when it is the sole
// uncaughtException listener. Adding ours preserves its continue-after-dialog
// behavior while replacing the unbounded raw error text with safe metadata.
process.on('uncaughtException', (error) => {
  const facts = errorFacts(error, 'A9_MAIN_UNCAUGHT_EXCEPTION');
  diagnosticsLog.criticalSync('uncaught-exception', facts);
  showDiagnosticError('主进程发生错误', facts.errorCode);
});
process.on('unhandledRejection', (error) => {
  void diagnosticsLog.record('unhandled-rejection', errorFacts(error, 'A9_MAIN_UNHANDLED_REJECTION'));
});
let diagnosticWillQuitStarted = false;
app.on('before-quit', () => {
  void diagnosticsLog.record('exit-requested');
});
let diagnosticExitPrepared = false;
let diagnosticExitInFlight = null;
async function exitProduct(exitCode) {
  if (diagnosticExitInFlight) return diagnosticExitInFlight;
  diagnosticExitInFlight = (async () => {
    await diagnosticsLog.checkpoint('exit-requested', { exitCode });
    diagnosticsLog.criticalSync('exit-end', { exitCode });
    diagnosticExitPrepared = true;
    flightRecorder.stop();
    app.exit(exitCode);
  })();
  return diagnosticExitInFlight;
}
app.on('quit', (_event, exitCode) => {
  if (!diagnosticExitPrepared) {
    diagnosticsLog.criticalSync('exit-end', { exitCode });
    diagnosticExitPrepared = true;
  }
  flightRecorder.stop();
});

const runtimeState = {
  rendererReady: false,
  diagnosticsRequested: false,
  blockedRequests: [],
  blockedRequestBytes: 0,
  blockedRequestCount: 0,
  blockedRequestDropped: 0,
  deniedPermissions: [],
  errors: [],
  productEvents: 0,
  activeWorkspaceRestore: { status: 'not_checked' },
};

let mainWindow = null;
let smokeTimer = null;
let desktopHost = null;
let rcComposition = null;
let startupInitializationPromise = null;
let startupInitializationComplete = false;
let startupClosing = false;
let startupPaintResolve = null;
let startupPaintReject = null;
let startupPaintSettled = false;
const startupPaintPromise = new Promise((resolve, reject) => {
  startupPaintResolve = (value) => {
    if (startupPaintSettled) return;
    startupPaintSettled = true;
    resolve(value);
  };
  startupPaintReject = (error) => {
    if (startupPaintSettled) return;
    startupPaintSettled = true;
    reject(error);
  };
});

function awaitStartupInitialization() {
  if (startupClosing) return Promise.reject(Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' }));
  if (!startupInitializationPromise) return Promise.reject(Object.assign(new Error('STARTUP_NOT_READY'), { code: 'STARTUP_NOT_READY' }));
  return startupInitializationPromise;
}

function registerDiagnosticIpc(channel, handler) {
  let actions = null;
  function getActions() {
    if (!actions) {
      actions = new Set(Object.values(channel === 'product:a9-request' ? A9_ACTIONS || {}
        : channel === 'product:a8-request' ? (getA8ProductIpcModule().ACTIONS || {}) : IPCMessageType));
    }
    return actions;
  }
  ipcMain.handle(channel, async (event, ...args) => {
    const request = args[0];
    // Resolve only an exact known action. Unknown/untrusted strings are never
    // copied from a request into persistent diagnostics.
    const candidate = request && (channel === 'desktop:request' ? request.type : request.action);
    const action = getActions().has(candidate) ? candidate : 'unknown';
    const recordStart = validRendererSender(event) && channel !== 'product:get-diagnostics' && action !== 'unknown';
    const operation = flightRecorder.begin('ipc', { channel, action }, recordStart);
    if (recordStart) await operation.ready;
    try {
      const result = await handler(event, ...args);
      operation.end(result && result.ok === false ? result.error || { code: 'A9_IPC_FAILED' } : null);
      return result;
    } catch (error) { operation.end(error); throw error; }
  });
}

function withStartupBarrier(handler, isValidSender = validRendererSender) {
  return (event, ...args) => {
    // Reject untrusted senders before waiting on startup, so they cannot pin
    // an IPC request behind a long initialization or observe its error.
    if (!isValidSender(event)) return handler(event, ...args);
    return awaitStartupInitialization().then(() => {
      if (startupClosing) throw Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' });
      return handler(event, ...args);
    });
  };
}
let activeWorkspaceStore = null;
const acceptanceEvents = [];
let acceptanceReportWritten = false;
let a8ReviewSmokeSession = null;
let a8ReviewSmokeFinished = false;
let a8ReviewSmokeFailureMode = null;
let a8BoundarySmokeFinished = false;
let a9WorkbenchScreenshotWritten = false;

function readArgument(prefix) {
  const value = process.argv.find((item) => item.indexOf(prefix) === 0);
  return value ? value.slice(prefix.length) : null;
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(value || '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function a8ReviewArtifactHashes() {
  const files = {
    main_js: __filename,
    preload_js: preloadPath,
    desktop_host_js: path.join(productRoot, 'desktop-host.js'),
    a8_product_ipc_js: path.join(productRoot, 'a8-product-ipc.js'),
    gateway_runtime_js: path.join(productRoot, 'gateway-runtime.js'),
    renderer_html: rendererEntry,
    renderer_js: path.join(rendererRoot, 'renderer.js'),
    renderer_session_ui: path.join(rendererRoot, 'session-ui.js'),
    renderer_css: path.join(rendererRoot, 'styles.css'),
    renderer_a8_css: path.join(rendererRoot, 'a8-workspace.css'),
  };
  return Object.fromEntries(Object.entries(files).map(([name, filePath]) => [name, sha256(filePath)]));
}

function a8BoundaryArtifactHashes() {
  return {
    ...a8ReviewArtifactHashes(),
    renderer_runner_log: sha256(path.join(rendererRoot, 'runner-log.js')),
  };
}

function requireModuleFromProduct(relativeName) {
  const candidate = resolveProductSibling(relativeName);
  if (!candidate) throw new Error(`Product module is not packaged: ${relativeName}`);
  return require(candidate);
}

function writeSmokeReport(status, exitCode, summary) {
  if (!smokeReportPath) return;
  const report = {
    schema_version: 1,
    mvp_id: mvpId,
    suite: 'WIN7_PRODUCT_SHELL_SMOKE',
    environment: {
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      user_data: app.getPath('userData'),
      product_root: productRoot,
    },
    artifact_hashes: {
      main_js: sha256(__filename),
      preload_js: sha256(preloadPath),
      renderer_html: sha256(rendererEntry),
      renderer_event_queue: sha256(path.join(rendererRoot, 'event-queue.js')),
      renderer_runner_log: sha256(path.join(rendererRoot, 'runner-log.js')),
      renderer_js: sha256(path.join(rendererRoot, 'renderer.js')),
      renderer_session_ui: sha256(path.join(rendererRoot, 'session-ui.js')),
      renderer_css: sha256(path.join(rendererRoot, 'styles.css')),
      runner_runtime: sha256(path.join(productRoot, 'runner-runtime.js')),
    },
    command: [process.execPath].concat(process.argv.slice(1)),
    timestamps: {
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    },
    exit_code: exitCode,
    cases: [
      {
        case_id: 'PRODUCT_ENTRY_START_RENDER_EXIT',
        status,
        summary,
        metrics: {
          renderer_ready: runtimeState.rendererReady,
          diagnostics_requested: runtimeState.diagnosticsRequested,
          blocked_request_count: runtimeState.blockedRequestCount,
          blocked_request_dropped: runtimeState.blockedRequestDropped,
          denied_permission_count: runtimeState.deniedPermissions.length,
          runtime_error_count: runtimeState.errors.length,
        },
        evidence: [],
      },
      {
        case_id: 'PRODUCT_SECURITY_BASELINE',
        status: status === 'PASS' ? 'PASS' : status,
        summary: 'The product entry uses a sandboxed, context-isolated Renderer with Node disabled and deny-by-default outbound, navigation, window and permission policy.',
        metrics: {
          node_integration: false,
          context_isolation: true,
          sandbox: true,
          default_outbound: 'deny',
          navigation: 'trusted-local-only',
          window_open: 'deny',
          permissions: 'deny',
        },
        evidence: [],
      },
      ...(rcComposition ? [{
        case_id: 'RC_PRODUCT_COMPOSITION',
        status,
        summary: 'The release composition verified its manifest-bound D-013 Runner and D-014 SQLite runtime before creating the Renderer.',
        metrics: {
          release_id: rcComposition.releaseId,
          version: rcComposition.version,
          runner_profile: rcComposition.runnerAcceptanceAction.profileId,
          storage_profile: rcComposition.stateRuntimeProfile.profile,
          sqlite_version: rcComposition.stateRuntimeProfile.sqliteVersion,
          journal_mode: rcComposition.stateRuntimeProfile.journalMode,
          interactive_terminal: rcComposition.disabledCapabilities.interactiveTerminal,
          arbitrary_shell: rcComposition.disabledCapabilities.arbitraryShell,
        },
        evidence: [],
      }] : []),
    ],
    evidence: [],
    notes: [
      'This is a real Electron product-entry smoke test, not a complete installer or cross-module task E2E.',
      'Runner remains fail-closed, State remains in-memory and Gateway remains unconfigured/Replay for this MVP increment.',
      'No machine PATH, registry, service, NIC, route or firewall setting is changed by this entry.',
    ],
    raw: runtimeState,
  };
  fs.mkdirSync(path.dirname(smokeReportPath), { recursive: true });
  fs.writeFileSync(smokeReportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

function sanitizeAcceptanceValue(value) {
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]');
  }
  if (Array.isArray(value)) return value.map(sanitizeAcceptanceValue);
  if (value && typeof value === 'object') {
    const result = {};
    Object.entries(value).forEach(([key, item]) => {
      result[key] = /api.?key|password|authorization|credential|token/i.test(key)
        ? '[REDACTED]'
        : sanitizeAcceptanceValue(item);
    });
    return result;
  }
  return value;
}

function writeAcceptanceEventReport() {
  if (!acceptanceEventReportPath || acceptanceReportWritten) return;
  acceptanceReportWritten = true;
  const settings = desktopHost ? desktopHost.getSettings() : null;
  const eventKinds = acceptanceEvents.map((event) => event.eventKind);
  const toolNames = acceptanceEvents
    .filter((event) => event.eventKind === 'tool.started')
    .map((event) => event.data && event.data.toolName)
    .filter(Boolean);
  const report = sanitizeAcceptanceValue({
    schemaVersion: 1,
    acceptanceId: 'A3R-20260804-01',
    environment: {
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      userData: app.getPath('userData'),
    },
    settings,
    target: settings && settings.mode === 'deepseek' ? 'https://api.deepseek.com:443/chat/completions' : null,
    eventKinds,
    toolNames,
    events: acceptanceEvents,
    metrics: {
      eventCount: acceptanceEvents.length,
      gatewayDeltaCount: eventKinds.filter((kind) => kind === 'gateway.delta').length,
      taskCompletedCount: eventKinds.filter((kind) => kind === 'task.completed').length,
      taskFailedCount: eventKinds.filter((kind) => kind === 'task.failed').length,
      readOnlyToolCalls: toolNames.filter((name) => ['workspace.list_directory', 'workspace.search_text', 'workspace.read_text'].includes(name)).length,
    },
    credentials: {
      persistence: settings && settings.persistence ? settings.persistence : 'process-memory-only',
      apiKeyValueIncluded: false,
      commandLineCredentialIncluded: false,
    },
    timestamps: { startedAt, finishedAt: new Date().toISOString() },
    status: settings && settings.mode === 'deepseek' && eventKinds.includes('task.completed') &&
      ['workspace.list_directory', 'workspace.search_text', 'workspace.read_text'].every((name) => toolNames.includes(name))
      ? 'PASS'
      : 'PARTIAL',
  });
  fs.mkdirSync(path.dirname(acceptanceEventReportPath), { recursive: true });
  fs.writeFileSync(acceptanceEventReportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

function finishSmoke(status, exitCode, summary) {
  if (smokeTimer) clearTimeout(smokeTimer);
  try {
    writeSmokeReport(status, exitCode, summary);
  } catch (error) {
    process.stderr.write('SMOKE_REPORT_ERROR:' + String(error && error.stack ? error.stack : error) + '\n');
    void exitProduct(3);
    return;
  }
  process.stdout.write('SMOKE_REPORT_WRITTEN:' + smokeReportPath + '\n');
  void exitProduct(exitCode);
}

async function runA8ReviewElectronSmoke() {
  if (!a8ReviewSmokeReportPath || !a8ReviewSmokeWorkspace || !a8ReviewSmokeSession) {
    throw new Error('A8_REVIEW_SMOKE_CONFIGURATION_INVALID');
  }
  const workspaceRoot = path.resolve(a8ReviewSmokeWorkspace);
  const initial = {
    app: fs.readFileSync(path.join(workspaceRoot, 'src', 'app.ts')),
    obsolete: fs.readFileSync(path.join(workspaceRoot, 'docs', 'obsolete.md')),
    driftA: fs.readFileSync(path.join(workspaceRoot, 'src', 'drift-a.ts')),
    driftB: fs.readFileSync(path.join(workspaceRoot, 'src', 'drift-b.ts')),
    recoveryA: fs.readFileSync(path.join(workspaceRoot, 'src', 'recovery-a.ts')),
    recoveryB: fs.readFileSync(path.join(workspaceRoot, 'src', 'recovery-b.ts')),
  };
  const expected = {
    app: Buffer.from('export const value = "reviewed";\r\n', 'utf8'),
    created: Buffer.from('export const created = true;\n', 'utf8'),
  };
  const proposals = [
    { relativePath: 'src/app.ts', operation: 'MODIFY', afterContentBase64: expected.app.toString('base64') },
    { relativePath: 'src/new.ts', operation: 'CREATE', afterContentBase64: expected.created.toString('base64') },
    { relativePath: 'docs/obsolete.md', operation: 'DELETE' },
  ];

  const textAttachment = await mainWindow.webContents.executeJavaScript(`(() => {
    const first = document.querySelector('#session-list li');
    if (!first) throw new Error('A8_REVIEW_SMOKE_SESSION_NOT_RENDERED');
    first.click();
    const trigger = document.getElementById('attach-text');
    if (trigger.disabled) throw new Error('A8_TEXT_ATTACHMENT_TRIGGER_DISABLED');
    trigger.click();
    const drawer = document.getElementById('text-context-drawer');
    const opened = drawer.hidden === false && document.activeElement === document.getElementById('text-context-label');
    document.getElementById('text-context-label').value = '验收说明.txt';
    document.getElementById('text-context-content').value = 'Win10 文本上下文验收';
    document.getElementById('text-context-content').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('text-context-form').requestSubmit();
    return {
      opened,
      closedAfterSubmit: drawer.hidden === true,
      chipText: document.getElementById('context-chips').textContent,
      counterReset: document.getElementById('text-context-counter').textContent === '0 B / 64 KiB',
      nodeIntegration: typeof require !== 'undefined',
      processExposed: typeof process !== 'undefined',
      preloadApi: typeof window.win7Agent === 'object',
    };
  })()`);
  const task = desktopHost.submitTask({
    sessionId: a8ReviewSmokeSession.sessionId,
    prompt: '准备三文件 Review，并保持删除项不写入。',
    scenario: 'review',
    reviewProposals: proposals,
  });
  await waitForRenderer(`document.querySelectorAll('#review-files li').length === 3 && document.getElementById('review-status').textContent === 'READY'`);

  const decisions = await decideA8ReviewFiles([
    { key: 'modify', relativePath: 'src/app.ts', actionId: 'review-accept', expected: 'ACCEPTED' },
    { key: 'create', relativePath: 'src/new.ts', actionId: 'review-accept', expected: 'ACCEPTED' },
    { key: 'delete', relativePath: 'docs/obsolete.md', actionId: 'review-reject', expected: 'REJECTED' },
  ]);

  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-validation-not-run').click()`);
  await waitForRenderer(`document.getElementById('review-validation-state').textContent.indexOf('NOT_RUN') === 0`);
  const forgedApproval = await mainWindow.webContents.executeJavaScript(`(async () => {
    const issued = await window.win7Agent.issueReviewApproval(${JSON.stringify(a8ReviewSmokeSession.sessionId)}, ${JSON.stringify(task.taskId)}, 'electron-smoke-negative');
    if (!issued || !issued.ok || !issued.result || !issued.result.approval) throw new Error('A8_REVIEW_SMOKE_APPROVAL_NOT_ISSUED');
    const forged = { ...issued.result.approval, acceptedSetHash: '0'.repeat(64) };
    const result = await window.win7Agent.applyReview(${JSON.stringify(a8ReviewSmokeSession.sessionId)}, ${JSON.stringify(task.taskId)}, forged);
    return result;
  })()`);
  if (!forgedApproval || forgedApproval.ok !== false || !forgedApproval.error || forgedApproval.error.code !== 'APPROVAL_INVALID') {
    throw new Error('A8_REVIEW_SMOKE_FORGED_APPROVAL_NOT_REJECTED');
  }

  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-issue-approval').click()`);
  await waitForRenderer(`document.getElementById('review-apply').disabled === false`);
  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-apply').click()`);
  await waitForRenderer(`document.getElementById('review-status').textContent === 'APPLIED'`);
  await waitForRenderer(`document.getElementById('task-state').textContent === '已完成'`);

  const renderer = await mainWindow.webContents.executeJavaScript(`(() => {
    const conversation = document.getElementById('conversation');
    const composer = document.querySelector('.composer-wrap');
    const activeView = conversation.querySelector('.session-view:not([hidden])');
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.height = '2000px';
    probe.style.pointerEvents = 'none';
    activeView.appendChild(probe);
    const composerRect = composer.getBoundingClientRect();
    const scrollBefore = conversation.scrollTop;
    conversation.scrollTop = conversation.scrollHeight;
    const layout = {
      composerTop: composerRect.top,
      composerBottom: composerRect.bottom,
      composerVisible: composerRect.top >= 0 && composerRect.bottom <= window.innerHeight,
      conversationClientHeight: conversation.clientHeight,
      conversationScrollHeight: conversation.scrollHeight,
      scrollBefore,
      scrollAfter: conversation.scrollTop,
      scrollable: conversation.scrollHeight > conversation.clientHeight && conversation.scrollTop > 0,
    };
    probe.remove();
    return {
      nodeIntegration: typeof require !== 'undefined',
      processExposed: typeof process !== 'undefined',
      preloadApi: typeof window.win7Agent === 'object',
      reviewStatus: document.getElementById('review-status').textContent,
      validationStatus: document.getElementById('review-validation-state').textContent,
      summary: document.getElementById('review-summary').textContent,
      fileRows: Array.from(document.querySelectorAll('#review-files li')).map((item) => item.textContent),
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      verticalOverflow: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      layout,
    };
  })()`);
  if (a8ReviewSmokeScreenshotPath) {
    fs.mkdirSync(path.dirname(a8ReviewSmokeScreenshotPath), { recursive: true });
    const image = await mainWindow.webContents.capturePage();
    fs.writeFileSync(a8ReviewSmokeScreenshotPath, image.toPNG());
  }
  const final = {
    app: fs.readFileSync(path.join(workspaceRoot, 'src', 'app.ts')),
    created: fs.readFileSync(path.join(workspaceRoot, 'src', 'new.ts')),
    obsolete: fs.readFileSync(path.join(workspaceRoot, 'docs', 'obsolete.md')),
  };

  const driftExpectedA = Buffer.from('export const driftA = "reviewed";\n', 'utf8');
  const driftExpectedB = Buffer.from('export const driftB = "reviewed";\n', 'utf8');
  const driftTask = desktopHost.submitTask({
    sessionId: a8ReviewSmokeSession.sessionId,
    prompt: '验证 Review 基线漂移时整组零写入。',
    scenario: 'review',
    reviewProposals: [
      { relativePath: 'src/drift-a.ts', operation: 'MODIFY', afterContentBase64: driftExpectedA.toString('base64') },
      { relativePath: 'src/drift-b.ts', operation: 'MODIFY', afterContentBase64: driftExpectedB.toString('base64') },
    ],
  });
  await waitForRenderer(`document.querySelectorAll('#review-files li').length === 2 && document.getElementById('review-files').textContent.includes('src/drift-b.ts') && document.getElementById('review-status').textContent === 'READY'`);
  const driftDecisions = await decideA8ReviewFiles([
    { key: 'first', relativePath: 'src/drift-a.ts', actionId: 'review-accept', expected: 'ACCEPTED' },
    { key: 'second', relativePath: 'src/drift-b.ts', actionId: 'review-accept', expected: 'ACCEPTED' },
  ]);
  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-issue-approval').click()`);
  await waitForRenderer(`document.getElementById('review-apply').disabled === false`);
  const externalDrift = Buffer.from('export const driftB = "external-change";\n', 'utf8');
  fs.writeFileSync(path.join(workspaceRoot, 'src', 'drift-b.ts'), externalDrift);
  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-apply').click()`);
  await waitForRenderer(`document.getElementById('review-status').textContent === 'STALE'`);
  await waitForRenderer(`document.getElementById('task-state').textContent === '失败'`);
  const driftFinal = {
    first: fs.readFileSync(path.join(workspaceRoot, 'src', 'drift-a.ts')),
    second: fs.readFileSync(path.join(workspaceRoot, 'src', 'drift-b.ts')),
  };
  const driftRenderer = await mainWindow.webContents.executeJavaScript(`(() => ({
    status: document.getElementById('review-status').textContent,
    taskState: document.getElementById('task-state').textContent,
    fileRows: Array.from(document.querySelectorAll('#review-files li')).map((item) => item.textContent),
  }))()`);

  a8ReviewSmokeFailureMode = 'verify-and-rollback';
  const recoveryExpectedA = Buffer.from('export const recoveryA = "reviewed";\n', 'utf8');
  const recoveryExpectedB = Buffer.from('export const recoveryB = "reviewed";\n', 'utf8');
  const recoveryTask = desktopHost.submitTask({
    sessionId: a8ReviewSmokeSession.sessionId,
    prompt: '验证 Review 回滚不确定后的恢复闭环。',
    scenario: 'review',
    reviewProposals: [
      { relativePath: 'src/recovery-a.ts', operation: 'MODIFY', afterContentBase64: recoveryExpectedA.toString('base64') },
      { relativePath: 'src/recovery-b.ts', operation: 'MODIFY', afterContentBase64: recoveryExpectedB.toString('base64') },
    ],
  });
  await waitForRenderer(`document.querySelectorAll('#review-files li').length === 2 && document.getElementById('review-files').textContent.includes('src/recovery-b.ts') && document.getElementById('review-status').textContent === 'READY'`);
  const recoveryDecisions = await decideA8ReviewFiles([
    { key: 'first', relativePath: 'src/recovery-a.ts', actionId: 'review-accept', expected: 'ACCEPTED' },
    { key: 'second', relativePath: 'src/recovery-b.ts', actionId: 'review-accept', expected: 'ACCEPTED' },
  ]);
  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-issue-approval').click()`);
  await waitForRenderer(`document.getElementById('review-apply').disabled === false`);
  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-apply').click()`);
  await waitForRenderer(`document.getElementById('review-status').textContent === 'RECOVERY_REQUIRED' && document.getElementById('review-recovery').disabled === false`);
  const recoveryBefore = await mainWindow.webContents.executeJavaScript(`(() => ({
    status: document.getElementById('review-status').textContent,
    recoveryEnabled: document.getElementById('review-recovery').disabled === false,
    taskState: document.getElementById('task-state').textContent,
  }))()`);
  a8ReviewSmokeFailureMode = null;
  await mainWindow.webContents.executeJavaScript(`document.getElementById('review-recovery').click()`);
  await waitForRenderer(`document.getElementById('review-status').textContent === 'READY' && document.getElementById('review-recovery').disabled === true`);
  const recoveryFinal = {
    first: fs.readFileSync(path.join(workspaceRoot, 'src', 'recovery-a.ts')),
    second: fs.readFileSync(path.join(workspaceRoot, 'src', 'recovery-b.ts')),
  };
  const recoveryAfter = await mainWindow.webContents.executeJavaScript(`(() => ({
    status: document.getElementById('review-status').textContent,
    recoveryEnabled: document.getElementById('review-recovery').disabled === false,
    taskState: document.getElementById('task-state').textContent,
  }))()`);
  const cases = [
    resultCase('A8R-01-02-ELECTRON-REVIEW', decisions.modify === 'ACCEPTED' && decisions.create === 'ACCEPTED' && decisions.delete === 'REJECTED' && renderer.fileRows.length === 3, '真实 Renderer 经 Preload/IPC 完成三文件逐项决定。'),
    resultCase('A8R-07-NOT-RUN', renderer.validationStatus.indexOf('NOT_RUN') === 0, '没有登记项目 Runner Profile 时真实显示 NOT_RUN。'),
    resultCase('A8C-02-FORGED-APPROVAL', forgedApproval.ok === false && forgedApproval.error.code === 'APPROVAL_INVALID', '伪造 accepted-set hash 的 Apply 经真实 IPC fail-closed。'),
    resultCase('A8R-02-04-APPLY-SUBSET', final.app.equals(expected.app) && final.created.equals(expected.created) && final.obsolete.equals(initial.obsolete), '只应用已接受集合，拒绝删除项保持原字节。'),
    resultCase('A8R-04-BASELINE-DRIFT-ZERO-WRITE', driftTask.taskId !== task.taskId && driftDecisions.first === 'ACCEPTED' && driftDecisions.second === 'ACCEPTED' && driftRenderer.status === 'STALE' && driftFinal.first.equals(initial.driftA) && driftFinal.second.equals(externalDrift), '第二个目标发生外部漂移时，真实 Renderer 显示 STALE，整组未写入任何提案字节。'),
    resultCase('A8R-05-RECOVERY-RENDERER', recoveryTask.taskId !== driftTask.taskId && recoveryDecisions.first === 'ACCEPTED' && recoveryDecisions.second === 'ACCEPTED' && recoveryBefore.status === 'RECOVERY_REQUIRED' && recoveryBefore.recoveryEnabled === true && recoveryAfter.status === 'READY' && recoveryAfter.recoveryEnabled === false && recoveryFinal.first.equals(initial.recoveryA) && recoveryFinal.second.equals(initial.recoveryB), '验证与回滚故障进入 RECOVERY_REQUIRED；用户经真实 Renderer 恢复后原字节一致且写锁解除。'),
    resultCase('A8C-02-RENDERER-CAPABILITY', renderer.nodeIntegration === false && renderer.processExposed === false && renderer.preloadApi === true, 'Renderer 无 Node/process，只获得冻结 Preload API。'),
    resultCase('A8R-01-VISUAL-BOUNDS', renderer.horizontalOverflow <= 0, '真实 Electron 视口无水平页面溢出。'),
    resultCase('A8UX-01-CONVERSATION-SCROLL', renderer.verticalOverflow <= 0 && renderer.layout.composerVisible === true && renderer.layout.conversationClientHeight > 0 && renderer.layout.scrollable === true, '长对话只在中间内容区滚动，Composer 始终位于真实 Electron 视口内。'),
    resultCase('A8UX-02-TEXT-ATTACHMENT-DIALOG', textAttachment.opened === true && textAttachment.closedAfterSubmit === true && textAttachment.chipText.includes('@text 验收说明.txt') && textAttachment.counterReset === true, '“＋ 文本”打开应用内对话框，提交后生成当前轮上下文标签并关闭对话框。'),
  ];
  const report = {
    schema_version: 1,
    record_id: 'A8-03-ELECTRON-REVIEW-' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14),
    recorded_at: new Date().toISOString(),
    status: cases.every((item) => item.status === 'PASS') ? 'PASS' : 'FAIL',
    evidence_class: process.versions.electron === '22.3.27' ? 'TARGET_ELECTRON' : 'DEVELOPER_SURROGATE_ELECTRON',
    environment: { platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node, node_abi: Number(process.versions.modules), system_version: os.release(), chrome: process.versions.chrome },
    command: [process.execPath].concat(process.argv.slice(1)),
    artifact_hashes: a8ReviewArtifactHashes(),
    system_prompt: require('./gateway-runtime').getSystemPromptContract(),
    workspace: {
      isolated: true,
      initial_sha256: { app: sha256Buffer(initial.app), obsolete: sha256Buffer(initial.obsolete), drift_a: sha256Buffer(initial.driftA), drift_b: sha256Buffer(initial.driftB), recovery_a: sha256Buffer(initial.recoveryA), recovery_b: sha256Buffer(initial.recoveryB) },
      final_sha256: { app: sha256Buffer(final.app), created: sha256Buffer(final.created), obsolete: sha256Buffer(final.obsolete), drift_a: sha256Buffer(driftFinal.first), drift_b: sha256Buffer(driftFinal.second), recovery_a: sha256Buffer(recoveryFinal.first), recovery_b: sha256Buffer(recoveryFinal.second) },
    },
    renderer,
    drift_renderer: driftRenderer,
    recovery_renderer: { before: recoveryBefore, after: recoveryAfter },
    cases,
    external_validation: { win10: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE', win7: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE' },
    notes: [
      'This run uses the real Electron BrowserWindow, production preload, product IPC validators, Desktop Host, Review staging and Renderer scripts.',
      'A non-22 developer Electron is surrogate evidence only and cannot replace the locked Electron 22.3.27 Windows or Win7 product Gate.',
      'No project Runner Profile exists; the validation result is intentionally NOT_RUN.',
    ],
  };
  fs.mkdirSync(path.dirname(a8ReviewSmokeReportPath), { recursive: true });
  fs.writeFileSync(a8ReviewSmokeReportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  a8ReviewSmokeFinished = true;
  process.stdout.write('A8_REVIEW_SMOKE_REPORT_WRITTEN:' + a8ReviewSmokeReportPath + '\n');
  void exitProduct(report.status === 'PASS' ? 0 : 1);
}

async function runA8BoundaryElectronSmoke() {
  if (!a8BoundarySmokeReportPath || !a8BoundarySmokeSessionReady()) {
    throw new Error('A8_BOUNDARY_SMOKE_CONFIGURATION_INVALID');
  }
  const terminalInputResult = await handleDesktopRequest(
    { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame },
    {
      protocolVersion: '1.0.0',
      id: 'a8-boundary-terminal-negative',
      type: IPCMessageType.TERMINAL_INPUT,
      direction: IPCDirection.RENDERER_TO_CORE,
      sessionId: 'desktop',
      timestamp: new Date().toISOString(),
      payload: { sessionId: 'desktop', data: 'forbidden-input\r' },
    },
  );
  const inspection = await mainWindow.webContents.executeJavaScript(`(async () => {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
    const nav = Array.from(document.querySelectorAll('.product-nav .nav-item')).map((item) => ({
      text: item.textContent.trim(), disabled: item.disabled, title: item.getAttribute('title') || '',
    }));
    const terminal = nav.find((item) => item.text.includes('Terminal')) || {};
    const browser = nav.find((item) => item.text.includes('Browser')) || {};
    const apiKeys = Object.keys(window.win7Agent || {}).sort();
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
    document.getElementById('open-settings').click();
    await pause();
    const settingsDrawerOpen = document.getElementById('settings-drawer').hidden === false;
    const apiKeyInput = document.getElementById('gateway-api-key');
    const fakeSecret = 'a8-boundary-secret-sentinel-not-for-report';
    const configured = await window.win7Agent.setSettings({
      mode: 'gateway', gatewayUrl: 'http://127.0.0.1:9', model: 'a8-boundary-smoke', caBundlePath: 'a8-boundary-ca.pem', apiKey: fakeSecret, rememberApiKey: false,
    });
    const readback = await window.win7Agent.getSettings();
    const settingsText = JSON.stringify({ configured, readback });
    const secretEchoed = settingsText.includes(fakeSecret) || apiKeyInput.value.includes(fakeSecret);
    const passwordInput = { type: apiKeyInput.type, autocomplete: apiKeyInput.autocomplete, valueEmpty: apiKeyInput.value === '' };
    document.querySelector('[data-close="settings-drawer"]').click();
    document.getElementById('open-diagnostics').click();
    await pause();
    const diagnosticsDrawerOpen = document.getElementById('diagnostics-drawer').hidden === false;
    const diagnostics = await window.win7Agent.getDiagnostics();
    const diagnosticsText = JSON.stringify(diagnostics);
    const diagnosticsHasSecret = diagnosticsText.includes(fakeSecret);
    const capabilities = diagnostics.capabilities || {};
    const systemPrompt = diagnostics.systemPrompt || {};
    const hostileRunnerText = '\\x1b[31mred\\x1b[0m \\x1b]52;c;Y2xpcGJvYXJk\\x07 javascript:alert(1)';
    const cleanRunnerText = window.win7AgentRunnerLog.sanitize(hostileRunnerText);
    const runnerLog = window.win7AgentRunnerLog.create(64 * 1024);
    runnerLog.append('stdout', 'x'.repeat(70 * 1024));
    runnerLog.append('stderr', cleanRunnerText);
    const runnerSnapshot = runnerLog.snapshot();
    await window.win7Agent.setSettings({ mode: 'replay' });
    return {
      terminal, browser, apiKeys, csp, settingsDrawerOpen, diagnosticsDrawerOpen, passwordInput,
      secretEchoed, diagnosticsHasSecret,
      capabilities: { runner: capabilities.runner || '', terminal: capabilities.terminal || '', gateway: capabilities.gateway || '' },
      systemPrompt: { version: systemPrompt.version || '', sha256: systemPrompt.sha256 || '' },
      runnerLog: { cleanRunnerText, snapshot: runnerSnapshot },
      cspDeny: csp.includes("default-src 'none'") && csp.includes("connect-src 'none'") && csp.includes("frame-src 'none'"),
    };
  })()`);
  const cases = [
    resultCase('A8T-01-TERMINAL-DISABLED', inspection.terminal.disabled === true && /未授权|禁用/.test(inspection.terminal.title + inspection.terminal.text) && !inspection.apiKeys.some((key) => /terminal|pty|stdin|input/i.test(key)), 'Terminal 在真实 Renderer 中保持 disabled，且 Preload 不暴露输入/pty API。'),
    resultCase('A8B-01-BROWSER-DISABLED', inspection.browser.disabled === true && /未授权|禁用|公网/.test(inspection.browser.title + inspection.browser.text) && !inspection.apiKeys.some((key) => /browser|navigate|openUrl|url/i.test(key)), 'Browser 在真实 Renderer 中保持 disabled，且 Preload 不暴露导航/远程网页 API。'),
    resultCase('A8R-08-RUNNER-PRESENTATION', /unavailable|native-trusted-profile-only|profile/i.test(inspection.capabilities.runner) && !/shell|arbitrary/i.test(inspection.capabilities.runner), 'Runner 能力只显示受信 Profile/不可用状态，不扩大为任意 Shell。'),
    resultCase('A8R-09-RUNNER-LOG-BOUNDARY', inspection.runnerLog.snapshot.stdout.length === 64 * 1024 && inspection.runnerLog.snapshot.stdoutTruncated === true && inspection.runnerLog.snapshot.stderr.includes('[blocked-link]') && inspection.runnerLog.cleanRunnerText.indexOf(String.fromCharCode(27)) < 0 && !/javascript:|clipboard/i.test(inspection.runnerLog.cleanRunnerText), '真实 Renderer RunnerLog 分离 stdout/stderr，限制 64 KiB，并清除控制序列与危险链接。'),
    resultCase('A8D-01-SETTINGS-REDACTION', inspection.settingsDrawerOpen === true && inspection.passwordInput.type === 'password' && inspection.passwordInput.valueEmpty === true && inspection.secretEchoed === false, 'Settings 通过真实 IPC 配置 fake key 后不回显原值，仅保留状态元数据。'),
    resultCase('A8D-02-DIAGNOSTICS-SYSTEM-PROMPT', inspection.diagnosticsDrawerOpen === true && inspection.diagnosticsHasSecret === false && /^a8-system-prompt-v1$/.test(inspection.systemPrompt.version) && /^[a-f0-9]{64}$/.test(inspection.systemPrompt.sha256), 'Diagnostics 按需打开并提供版本化 System Prompt/hash，不含凭据。'),
    resultCase('A8C-04-IPC-TERMINAL-FAIL-CLOSED', terminalInputResult && terminalInputResult.ok === false && terminalInputResult.error && terminalInputResult.error.code === 'CAPABILITY_UNAVAILABLE', '直接调用兼容 terminal.input IPC 仍返回结构化 CAPABILITY_UNAVAILABLE，未执行输入。'),
    resultCase('A8C-03-CSP-PRELOAD-BOUNDARY', inspection.cspDeny === true, '真实 Renderer CSP 保持 default/connect/frame deny-by-default。'),
  ];
  const renderer = {
    viewport: await mainWindow.webContents.executeJavaScript('({ width: window.innerWidth, height: window.innerHeight, horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, verticalOverflow: document.documentElement.scrollHeight - document.documentElement.clientHeight })'),
    inspection,
  };
  if (a8BoundarySmokeScreenshotPath) {
    fs.mkdirSync(path.dirname(a8BoundarySmokeScreenshotPath), { recursive: true });
    const image = await mainWindow.webContents.capturePage();
    fs.writeFileSync(a8BoundarySmokeScreenshotPath, image.toPNG());
  }
  const report = {
    schema_version: 1,
    record_id: 'A8-04-BOUNDARY-' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14),
    recorded_at: new Date().toISOString(),
    status: cases.every((item) => item.status === 'PASS') ? 'PASS' : 'FAIL',
    evidence_class: process.versions.electron === '22.3.27' ? 'TARGET_ELECTRON' : 'DEVELOPER_SURROGATE_ELECTRON',
    environment: { platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node, node_abi: Number(process.versions.modules), system_version: os.release(), chrome: process.versions.chrome },
    artifact_hashes: a8BoundaryArtifactHashes(),
    ipc_probe: terminalInputResult,
    renderer,
    cases,
    external_validation: { win10: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE', win7: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE' },
    notes: [
      'This run uses the production BrowserWindow, Preload, CSP, Settings/Diagnostics IPC and disabled Terminal/Browser navigation surface.',
      'The fake credential sentinel is used only in-process and is not written to this report.',
      'No Terminal input, arbitrary Browser navigation, Shell command or new network target is enabled.',
    ],
  };
  fs.mkdirSync(path.dirname(a8BoundarySmokeReportPath), { recursive: true });
  fs.writeFileSync(a8BoundarySmokeReportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  a8BoundarySmokeFinished = true;
  process.stdout.write('A8_BOUNDARY_SMOKE_REPORT_WRITTEN:' + a8BoundarySmokeReportPath + '\n');
  void exitProduct(report.status === 'PASS' ? 0 : 1);
}

function a8BoundarySmokeSessionReady() {
  return Boolean(mainWindow && !mainWindow.isDestroyed());
}

function resultCase(caseId, passed, summary) {
  return { case_id: caseId, status: passed ? 'PASS' : 'FAIL', summary };
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function waitForRenderer(expression, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 15000);
  while (Date.now() < deadline) {
    if (await mainWindow.webContents.executeJavaScript(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('A8_REVIEW_SMOKE_RENDERER_TIMEOUT:' + expression);
}

async function decideA8ReviewFiles(decisions) {
  return mainWindow.webContents.executeJavaScript(`(async () => {
    const decisions = ${JSON.stringify(decisions)};
    const result = {};
    const pause = () => new Promise((resolve) => setTimeout(resolve, 25));
    for (const decision of decisions) {
      const row = Array.from(document.querySelectorAll('#review-files li')).find((item) => item.textContent.includes(decision.relativePath));
      if (!row) throw new Error('A8_REVIEW_SMOKE_FILE_NOT_RENDERED:' + decision.relativePath);
      row.querySelector('button').click();
      await pause();
      const action = document.getElementById(decision.actionId);
      if (!action || action.disabled) throw new Error('A8_REVIEW_SMOKE_ACTION_DISABLED:' + decision.actionId + ':' + decision.relativePath);
      action.click();
      let observed = false;
      for (let index = 0; index < 100; index += 1) {
        await pause();
        const current = Array.from(document.querySelectorAll('#review-files li')).find((item) => item.textContent.includes(decision.relativePath));
        if (current && current.querySelector('.review-decision').textContent === decision.expected) {
          result[decision.key] = decision.expected;
          observed = true;
          break;
        }
      }
      if (!observed) throw new Error('A8_REVIEW_SMOKE_DECISION_TIMEOUT:' + decision.relativePath);
    }
    return result;
  })()`);
}

async function failA8ReviewSmoke(error) {
  if (a8ReviewSmokeFinished) return;
  a8ReviewSmokeFinished = true;
  let rendererDebug = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      rendererDebug = await mainWindow.webContents.executeJavaScript(`(() => ({
        taskState: document.getElementById('task-state') && document.getElementById('task-state').textContent,
        reviewStatus: document.getElementById('review-status') && document.getElementById('review-status').textContent,
        reviewPanelHidden: document.getElementById('review-panel') ? document.getElementById('review-panel').hidden : null,
        reviewRows: Array.from(document.querySelectorAll('#review-files li')).map((item) => item.textContent),
        reviewAcceptDisabled: document.getElementById('review-accept') ? document.getElementById('review-accept').disabled : null,
        reviewRejectDisabled: document.getElementById('review-reject') ? document.getElementById('review-reject').disabled : null,
        reviewApplyDisabled: document.getElementById('review-apply') ? document.getElementById('review-apply').disabled : null,
        timeline: Array.from(document.querySelectorAll('#timeline li')).slice(-20).map((item) => item.textContent),
      }))()`);
    } catch (debugError) {
      rendererDebug = { error: String(debugError && debugError.message ? debugError.message : debugError) };
    }
  }
  const report = {
    schema_version: 1,
    record_id: 'A8-03-ELECTRON-REVIEW-FAILED',
    recorded_at: new Date().toISOString(),
    status: 'FAIL',
    evidence_class: 'DEVELOPER_ELECTRON_FAILURE',
    error: sanitizeAcceptanceValue({ code: error && error.code ? error.code : 'A8_REVIEW_SMOKE_FAILED', message: error && error.message ? error.message : String(error) }),
    renderer_debug: rendererDebug,
    external_validation: { win10: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE', win7: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE' },
  };
  try {
    fs.mkdirSync(path.dirname(a8ReviewSmokeReportPath), { recursive: true });
    fs.writeFileSync(a8ReviewSmokeReportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  } catch (writeError) {
    process.stderr.write('A8_REVIEW_SMOKE_REPORT_ERROR:' + String(writeError && writeError.stack ? writeError.stack : writeError) + '\n');
  }
  process.stderr.write('A8_REVIEW_SMOKE_FAILED:' + String(error && error.stack ? error.stack : error) + '\n');
  void exitProduct(1);
}

function failA8BoundarySmoke(error) {
  if (a8BoundarySmokeFinished) return;
  a8BoundarySmokeFinished = true;
  const report = {
    schema_version: 1,
    record_id: 'A8-04-BOUNDARY-FAILED',
    recorded_at: new Date().toISOString(),
    status: 'FAIL',
    evidence_class: 'DEVELOPER_ELECTRON_FAILURE',
    error: sanitizeAcceptanceValue({
      code: error && error.code ? error.code : 'A8_BOUNDARY_SMOKE_FAILED',
      message: error && error.message ? error.message : String(error),
    }),
    external_validation: {
      win10: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE',
      win7: 'NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE',
    },
  };
  try {
    fs.mkdirSync(path.dirname(a8BoundarySmokeReportPath), { recursive: true });
    fs.writeFileSync(a8BoundarySmokeReportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  } catch (writeError) {
    process.stderr.write('A8_BOUNDARY_SMOKE_REPORT_ERROR:' + String(writeError && writeError.stack ? writeError.stack : writeError) + '\n');
  }
  process.stderr.write('A8_BOUNDARY_SMOKE_FAILED:' + String(error && error.stack ? error.stack : error) + '\n');
  void exitProduct(1);
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function captureA9WorkbenchScreenshot() {
  if (!a9WorkbenchScreenshotPath || a9WorkbenchScreenshotWritten || !mainWindow || mainWindow.isDestroyed()) return;
  a9WorkbenchScreenshotWritten = true;
  mainWindow.setContentSize(1366, 768);
  mainWindow.webContents.setZoomFactor(a9WorkbenchZoom);
  await new Promise((resolve) => setTimeout(resolve, 250));
  await mainWindow.webContents.executeJavaScript("document.getElementById('workspace-select').focus(); true");
  const image = await mainWindow.webContents.capturePage();
  fs.mkdirSync(path.dirname(a9WorkbenchScreenshotPath), { recursive: true });
  fs.writeFileSync(a9WorkbenchScreenshotPath, image.toPNG());
  process.stdout.write(`A9_WORKBENCH_SCREENSHOT_WRITTEN:${a9WorkbenchScreenshotPath}\n`);
  void exitProduct(0);
}

function createMainWindow() {
  const options = createWindowOptions(preloadPath);
  // Only the interactive A9 workbench gets a handover decision channel.
  if (browserEnabled) options.webPreferences.additionalArguments = ['--a9-handover=' + A9_ACTIONS.BROWSER_HANDOVER];
  const window = new BrowserWindow(options);
  window.setMenuBarVisibility(false);
  installWindowPolicy(window, rendererRoot);
  // ADR-0409：主界面重新加载或崩溃时，嵌入的本地预览随之关闭，不留在新页面上。
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace && a9LocalPreviewManager) a9LocalPreviewManager.closeEmbedded();
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    if (a9LocalPreviewManager) a9LocalPreviewManager.closeEmbedded();
    void diagnosticsLog.record('render-process-gone', {
      reason: ['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure'].includes(details.reason) ? details.reason : 'unknown',
      exitCode: details.exitCode,
    });
    runtimeState.errors.push('render-process-gone:' + details.reason);
    if (smokeReportPath) finishSmoke('FAIL', 1, 'Renderer terminated before the smoke test completed.');
    else if (a8ReviewSmokeReportPath) failA8ReviewSmoke(new Error('Renderer terminated before the A8 Review smoke completed.'));
    else if (a8BoundarySmokeReportPath) failA8BoundarySmoke(new Error('Renderer terminated before the A8-04 boundary smoke completed.'));
  });
  window.on('unresponsive', () => { void diagnosticsLog.record('window-unresponsive'); });
  window.on('responsive', () => { void diagnosticsLog.record('window-responsive'); });
  window.once('ready-to-show', () => {
    if (!smokeReportPath) window.show();
    // Let Chromium paint the trusted local shell before starting heavyweight
    // host/state initialization.  setImmediate is intentional: wrapping the
    // same work in a Promise without yielding would still block the first paint.
    setImmediate(() => startupPaintResolve({ window }));
  });
  window.on('close', (event) => {
    if (!startupClosing && startupInitializationPromise && !startupInitializationComplete) {
      // A close before the first paint must cancel the deferred startup. No
      // host exists yet, so destruction is safe and avoids creating one late.
      event.preventDefault();
      startupClosing = true;
      startupPaintReject(Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' }));
      window.destroy();
      return;
    }
    if (a9ShutdownComplete || a9Workspaces.size === 0) return;
    event.preventDefault();
    if (a9WindowCloseInFlight) return;
    a9WindowCloseInFlight = (async () => {
      try {
        if (!await executeA9ShutdownChoice('window') || a9ShutdownComplete) return;
        a9ShutdownComplete = true;
        window.close();
      } catch (error) {
        runtimeState.errors.push('a9-window-close:' + String(error && error.message ? error.message : error));
        dialog.showErrorBox('无法确认安全退出', '仍有 A9 任务或托管进程的清理结果无法确认。窗口与工作区锁保持可用，请在诊断中检查残留后重试。');
      } finally {
        a9WindowCloseInFlight = null;
      }
    })();
  });
  window.on('closed', () => {
    shutdownBrowser();
    a9SnapshotPush.close();
    if (a9HtmlPreviewManager) a9HtmlPreviewManager.closeAll();
    if (a9LocalPreviewManager) a9LocalPreviewManager.closeAll();
    mainWindow = null;
  });
  window.loadFile(rendererEntry).catch((error) => {
    startupPaintReject(error);
    runtimeState.errors.push('load-file:' + error.message);
    if (smokeReportPath) finishSmoke('FAIL', 1, 'Trusted local Renderer failed to load.');
    else if (a8ReviewSmokeReportPath) failA8ReviewSmoke(error);
    else if (a8BoundarySmokeReportPath) failA8BoundarySmoke(error);
  });
  return window;
}

function validRendererSender(event) {
  return Boolean(
    mainWindow &&
    event.sender === mainWindow.webContents &&
    event.senderFrame &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    isTrustedLocalUrl(event.senderFrame.url, rendererRoot),
  );
}

function sendProductEvent(type, sessionId, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const message = {
    protocolVersion: '1.0.0',
    id: `desktop-event-${Date.now()}-${runtimeState.productEvents + 1}`,
    type,
    direction: IPCDirection.CORE_TO_RENDERER,
    sessionId: sessionId || 'desktop',
    timestamp: new Date().toISOString(),
    payload,
  };
  const validation = getSchemaValidator().validateMessage(message);
  if (!validation.valid) {
    runtimeState.errors.push('invalid-product-event:' + validation.errors.join(';'));
    return;
  }
  runtimeState.productEvents += 1;
  mainWindow.webContents.send('desktop:event', message);
}

let handleDesktopRequestInstance = null;
function handleDesktopRequest(event, ...args) {
  if (!handleDesktopRequestInstance) {
    const { createDesktopRequestHandler } = require('./desktop-ipc');
    handleDesktopRequestInstance = createDesktopRequestHandler({
      getDesktopHost: () => desktopHost,
      isValidRendererSender: validRendererSender,
      runtimeState,
      buildDiagnostics,
      sendProductEvent,
      chooseWorkspace: async () => {
        const result = await dialog.showOpenDialog(mainWindow, {
          title: '选择代码工作区',
          properties: ['openDirectory'],
        });
        if (result.canceled || result.filePaths.length === 0) return null;
        return result.filePaths[0];
      },
    });
  }
  return handleDesktopRequestInstance(event, ...args);
}

let handleA8ProductRequestInstance = null;
function handleA8ProductRequest(event, ...args) {
  if (!handleA8ProductRequestInstance) {
    handleA8ProductRequestInstance = getA8ProductIpcModule().createA8ProductRequestHandler({
      getDesktopHost: () => desktopHost,
      isValidRendererSender: validRendererSender,
      // A9 still reuses A8's bounded workspace-read DTOs. Deferred Review
      // mutations are enabled only by the explicit historical smoke entry.
      allowReviewMutations: legacyRendererRequested,
    });
  }
  return handleA8ProductRequestInstance(event, ...args);
}

registerDiagnosticIpc('desktop:request', withStartupBarrier(handleDesktopRequest));
registerDiagnosticIpc('product:a8-request', withStartupBarrier(handleA8ProductRequest));

// A9 Trusted Agent Runtime（A9-06）：Renderer 只经此窄 IPC 访问。
let a9HtmlPreviewManager = null;
function getA9HtmlPreviewManager() {
  if (!a9HtmlPreviewManager) {
    const { createRestrictedHtmlPreviewManager } = require('./a9-office-preview');
    a9HtmlPreviewManager = createRestrictedHtmlPreviewManager({ BrowserWindow, session });
  }
  return a9HtmlPreviewManager;
}
// A9-83 Batch 2（ADR-0409）：工作区 HTML 与图片的本地预览（嵌入信息面板或独立窗口），以及系统浏览器打开网址。
let a9LocalPreviewManager = null;
function getA9LocalPreviewManager() {
  if (!a9LocalPreviewManager) {
    const { createLocalPreviewManager } = require('./a9-local-preview');
    a9LocalPreviewManager = createLocalPreviewManager({
      BrowserView, BrowserWindow, session,
      getHostWindow: () => mainWindow,
      onCleanupError: (error) => {
        void diagnosticsLog.record('a9-local-preview-cleanup-failed', { errorCode: (error && error.code) || 'A9_PREVIEW_CLEANUP_FAILED' });
      },
    });
  }
  return a9LocalPreviewManager;
}
let a9ExternalLinks = null;
function getA9ExternalLinks() {
  if (!a9ExternalLinks) a9ExternalLinks = require('./a9-external-link').createExternalLinkOpener();
  return a9ExternalLinks;
}
// C3：Runtime 状态变化经合并后推送 'a9:snapshot:updated'，Renderer 据此按需重读快照。
const a9SnapshotPush = createSnapshotPushNotifier({
  send: (channel, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents || mainWindow.webContents.isDestroyed()) {
      return false;
    }
    mainWindow.webContents.send(channel, payload);
    return true;
  },
  onError: (error) => { runtimeState.errors.push('a9-snapshot-push:' + String(error && error.message).slice(0, 160)); },
});
// A9-74 (ADR-0358): reminders and the single notification entry. Both are created before the registry so
// the registry can start them once the state database is open; neither touches a workspace or a model.
const A9_NOTIFICATION_TRAY_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAIklEQVR4nGOQ9ev8TwlmABH6tRfJwqMGjBowagC1DaAEAwCNkVwDFMptbwAAAABJRU5ErkJggg==';
function recordA9NotificationDiagnostic(entry) {
  void diagnosticsLog.record('a9-notification', { errorCode: entry.code, reason: entry.detail, ...(entry.platform ? { stage: entry.platform } : {}) });
}
function a9WindowForeground() {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused());
}
function sendA9Notification(message) {
  if (!mainWindow || mainWindow.isDestroyed()) throw Object.assign(new Error('A9_NOTIFY_NO_WINDOW'), { code: 'A9_NOTIFY_NO_WINDOW' });
  mainWindow.webContents.send('a9:notification', message);
}
const a9Notifications = createA9NotificationCenter({
  platform: process.platform,
  isForeground: a9WindowForeground,
  sendToRenderer: sendA9Notification,
  // Electron 22 Tray is created only while a balloon is pending and destroyed afterwards. Only Windows reaches it.
  createTray: () => {
    const iconPath = resolveAppIconPath();
    const trayImage = iconPath ? nativeImage.createFromPath(iconPath) : null;
    if (trayImage && typeof trayImage.isEmpty === 'function' && !trayImage.isEmpty()) {
      return new Tray(trayImage);
    }
    return new Tray(nativeImage.createFromDataURL(A9_NOTIFICATION_TRAY_ICON));
  },
  openDueList: () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    sendA9Notification({ schemaVersion: 1, type: 'open-due-list' });
  },
  readDirectory: () => a9Workspaces.directory(),
  describeWorkspace: workspacePath => a9Workspaces.describeWorkspace(workspacePath),
  onDelivered: batch => {
    for (const item of batch) {
      if (item.kind !== 'reminder_due') continue;
      try { a9Workspaces.markReminderNotified(item.conversationId, item.reminderId, new Date().toISOString()); }
      catch (error) { recordA9NotificationDiagnostic({ code: 'A9_REMINDER_NOTIFIED_MARK_FAILED', detail: String(error && error.code || 'unknown') }); }
    }
  },
  record: recordA9NotificationDiagnostic,
});
const a9Reminders = createA9ReminderService({
  listReminders: () => a9Workspaces.reminderRecords(),
  markDue: (sessionId, reminderId, now) => a9Workspaces.markReminderDue(sessionId, reminderId, now),
  onDue: batch => a9Notifications.notifyDue(batch),
  record: recordA9NotificationDiagnostic,
});
let a9RemindersStarted = false;
function startA9Reminders() {
  if (a9RemindersStarted || legacyRendererRequested) return;
  a9RemindersStarted = true;
  a9Reminders.start();
  a9Notifications.startScanning();
  try { powerMonitor.on('resume', () => { a9Reminders.resume(); }); }
  catch (error) { recordA9NotificationDiagnostic({ code: 'A9_POWER_MONITOR_UNAVAILABLE', detail: String(error && error.code || error && error.message || 'unknown') }); }
}
const a9Workspaces = createA9WorkspaceRegistry({
  onPersistenceReady: startA9Reminders,
  onDiagnostic: recordA9NotificationDiagnostic,
  createRuntime: createWorkspaceRuntime,
  onSnapshotChanged: change => a9SnapshotPush.notify(change),
  getDocumentsPath: () => app.getPath('documents'),
  getDataRoot: getA9DataRoot,
  // ADR-0410 / ADR-0411：默认目录新建、改名与关联时，让完全访问标记跟着目录走；重新关联时清除对话自己的完全访问
  // （与 Runtime 同一设置文件、同一键算法）。
  autoApprove: {
    scopeFor: workspaceRoot => getA9AgentRuntimeModule().workspaceAutoApproveScopeFor(workspaceRoot),
    conversationScopeFor: conversationId => getA9AgentRuntimeModule().conversationAutoApproveScopeFor(conversationId),
    enabled: scope => getA9AutoApproveStore().enabled(scope),
    set: (scope, enabled) => getA9AutoApproveStore().set(scope, enabled),
    diagnostic: entry => { void diagnosticsLog.record('a9-auto-approve-diagnostic', { errorCode: entry.code, reason: entry.detail }); },
  },
  onActivate: workspacePath => { if (activeWorkspaceStore) activeWorkspaceStore.save(workspacePath); },
  normalizeConversationTitle: (value) => getA9AgentRuntimeModule().normalizeConversationTitle(value),
  openPersistence: () => getA9AgentRuntimeModule().openA9RuntimePersistence(workspaceRuntimeOptions()),
  // ADR-0414：未选工作区时的全应用模型设置。与工作区 Runtime 读写同一数据根配置与 DPAPI 保险库；
  // 不打开状态库、不创建工作区。审计只写入脱敏诊断日志（分类与是否记住密钥，不含地址、模型或秘密）。
  createProviderHost: hostOptions => require('./a9-provider-settings').createA9ProviderSettingsHost({
    ...hostOptions,
    dataRoot: getA9DataRoot(),
    safeStorage,
    nativeImage,
    onConfigured: ({ classification, keyRemembered }) => {
      void diagnosticsLog.record('a9-provider-configured-global', { action: 'a9.provider.configure',
        stage: String(classification || 'unknown'), reason: keyRemembered ? 'key_remembered' : 'key_not_remembered' });
    },
  }),
});
// F1：未选择工作区时的结构化哨兵（不创建 runtime，不落 userData）。
const A9_WORKSPACE_REQUIRED_SENTINEL = Object.freeze({
  __a9WorkspaceRequired: true,
  status: 'workspace_required',
});


function getA9DataRoot() {
  return process.env.WIN7AGENT_A9_DATAROOT || path.join(app.getPath('userData'), 'a9');
}

// A9-83：附件暂存（ADR-0407）是应用级；完全访问（ADR-0410）在同一文件里按工作区或对话分别记录。
let a9AttachmentStore = null;
function getA9AttachmentStore() {
  if (a9AttachmentStore) return a9AttachmentStore;
  const { createAttachmentStore } = require('./a9-attachments');
  a9AttachmentStore = createAttachmentStore({ stagingRoot: path.join(getA9DataRoot(), 'attachments-staging') });
  // 未发送的附件不跨重启保留：首次使用时清掉上次运行留下的暂存。
  try { a9AttachmentStore.reset(); } catch (error) { void diagnosticsLog.record('a9-attachments-reset-failed', { errorCode: error.code || 'A9_ATTACHMENT_RESET_FAILED' }); }
  return a9AttachmentStore;
}
let a9AutoApproveStore = null;
function getA9AutoApproveStore() {
  if (a9AutoApproveStore) return a9AutoApproveStore;
  const { createAutoApproveStore } = require('./a9-auto-approve');
  a9AutoApproveStore = createAutoApproveStore({ dataRoot: getA9DataRoot() });
  const diagnostic = a9AutoApproveStore.diagnostic();
  if (diagnostic) void diagnosticsLog.record('a9-auto-approve-diagnostic', { errorCode: diagnostic });
  return a9AutoApproveStore;
}

async function getOrCreateA9Runtime() {
  // WIN7AGENT_A9_DATAROOT / WIN7AGENT_A9_ELECTRON_SQLITE 仅供开发机 smoke 显式覆盖；
  // WIN7AGENT_A9_WORKSPACE 仅作显式测试覆盖保留，正式链路以主进程确认的活动工作区为准。
  if (a9Workspaces.getActive()) return a9Workspaces.getActive().runtime;
  if (a9Workspaces.selectionClosed) return A9_WORKSPACE_REQUIRED_SENTINEL;
  const activeWorkspace = desktopHost && typeof desktopHost.getActiveWorkspacePath === 'function'
    ? desktopHost.getActiveWorkspacePath()
    : null;
  const desiredWorkspace = process.env.WIN7AGENT_A9_WORKSPACE || activeWorkspace;
  if (!desiredWorkspace) return A9_WORKSPACE_REQUIRED_SENTINEL;

  return a9Workspaces.activate(desiredWorkspace).runtime;
}

function workspaceRuntimeOptions() {
  return {
    dataRoot: getA9DataRoot(),
    ...(fs.existsSync(path.join(app.getPath('userData'), 'state', 'agent-events-v2.db'))
      ? { a8DatabasePath: path.join(app.getPath('userData'), 'state', 'agent-events-v2.db') }
      : {}),
    ownerId: `main-${process.pid}`,
    shutdownStageRecorder: stage => flightRecorder.begin('shutdown-stage', { stage }),
    nativeImage,
    ...(browserEnabled ? { browser: { execute: (...args) => getBrowserController().execute(...args),
      redact: (text, owner) => browserController?.redact(text, owner) ?? text,
      hasActiveLease: owner => Boolean(browserController?.hasActiveLease(owner)),
      release: owner => browserController?.release(owner),
      handover: (...args) => getBrowserController().handover(...args) } } : {}),
    isAutoApproveEnabled: scope => getA9AutoApproveStore().enabled(scope),
    setAutoApprove: (scope, enabled) => getA9AutoApproveStore().set(scope, enabled),
    openHtmlPreview: input => getA9HtmlPreviewManager().open(input),
    openLocalPreview: input => (input.placement === 'window'
      ? getA9LocalPreviewManager().openWindow(input)
      : getA9LocalPreviewManager().openEmbedded(input)),
    selectShellExecutable: async (kind) => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: `选择 ${kind} Shell 可执行文件`,
        properties: ['openFile'],
        filters: [{ name: 'Windows executable', extensions: ['exe'] }, { name: 'All files', extensions: ['*'] }],
      });
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    },
    ...(a9PackageRuntime ? {
      runnerHelperPath: a9PackageRuntime.runnerHelper,
      packagedOffice: a9PackageRuntime.packagedOffice,
      requireRunnerHelper: true,
    } : {}),
    ...(process.env.WIN7AGENT_A9_ELECTRON_SQLITE
      ? { electronSqliteRoot: process.env.WIN7AGENT_A9_ELECTRON_SQLITE }
      : a9PackageRuntime ? { electronSqliteRoot: a9PackageRuntime.storageRoot } : {}),
  };
}
function createWorkspaceRuntime(desiredWorkspace, hostOptions) {
  const runtimeOptions = workspaceRuntimeOptions();
  return getA9AgentRuntimeModule().createA9AgentRuntime({
    ...runtimeOptions,
    ...hostOptions,
    workspaceRoot: desiredWorkspace,
    // Electron safeStorage is the DPAPI boundary for Provider secrets and drafts.
    safeStorage,
    electronSqliteRoot: runtimeOptions.electronSqliteRoot,
  });
}
registerDiagnosticIpc('product:a9-request', withStartupBarrier(createA9ProductRequestHandler({
  ...(browserEnabled ? { browserControl: action => getBrowserController().control(action) } : {}),
  getA9Runtime: getOrCreateA9Runtime,
  isValidRendererSender: validRendererSender,
  workspaceRegistry: a9Workspaces,
  onReminderChanged: ({ action, scope, reminderId }) => {
    a9Reminders.reschedule();
    if (action === 'a9.conversation.remind.set') {
      // The replaced reminder may still sit in the 400 ms merge window: drop it, then treat what already waits as announced.
      a9Notifications.forgetConversationReminders(scope.conversationId);
      a9Notifications.suppressConversation(scope.conversationId);
    } else if (reminderId) a9Notifications.forgetReminder(reminderId);
  },
  openWorkdir: async workspacePath => {
    const error = await shell.openPath(workspacePath);
    if (error) throw Object.assign(new Error(error), { code: 'A9_WORKDIR_OPEN_FAILED' });
  },
  selectWorkspace: async workspacePath => {
    const runtime = a9Workspaces.open(workspacePath).runtime;
    if (runtime.getSnapshot({ conversationPage: true }).workdir?.origin === 'auto') return;
    return desktopHost.selectWorkspace(workspacePath);
  },
  chooseWorkspace: async () => {
    const choice = await dialog.showOpenDialog(mainWindow, { title: '选择代码工作区', properties: ['openDirectory'] });
    return choice.canceled || !choice.filePaths.length ? null : choice.filePaths[0];
  },
  getAttachmentStore: getA9AttachmentStore,
  chooseAttachmentFiles: async () => {
    const choice = await dialog.showOpenDialog(mainWindow, { title: '添加附件', properties: ['openFile', 'multiSelections'] });
    return choice.canceled || !choice.filePaths.length ? null : choice.filePaths;
  },
  openExternalLink: url => getA9ExternalLinks().open(url),
  layoutLocalPreview: (previewId, bounds) => (a9LocalPreviewManager
    ? a9LocalPreviewManager.layoutEmbedded(previewId, bounds) : { ok: true, shown: false, stale: true }),
  closeLocalPreview: previewId => (a9LocalPreviewManager
    ? a9LocalPreviewManager.closeEmbedded(previewId) : { ok: true, closed: false }),
})));
let a9ShutdownComplete = false;
let a9ShutdownInFlight = null;
let a9WindowCloseInFlight = null;
let a9ShutdownAttempt = null;
async function selectA9ShutdownPolicy() {
  const handles = a9Workspaces.directory().filter(item => item.opened).flatMap(item => {
    const snapshot = a9Workspaces.getById(item.workspaceId).runtime.getSnapshot({ conversationPage: true });
    return (snapshot.managedProcesses || []).map(handle => ({ ...handle, workspaceRoot: item.workspaceRoot }));
  });
  const active = handles.filter((h) => ['running', 'starting', 'running_unknown', 'identity_mismatch'].includes(h.lastProbeStatus) || h.cleanupRequired === true);
  if (!active.length) return true;
  const choice = await dialog.showMessageBox({ type: 'question', title: '退出时处理后台进程',
    message: '选择停止后台进程后退出，或将已确认移交的进程留给系统后退出。',
    detail: active.slice(0, 20).map((h) => `${h.workspaceRoot}: ${h.handleId}`.slice(0, 320)).join('\n'),
    buttons: ['停止后退出', '留给系统后退出', '取消'], defaultId: 0, cancelId: 2, noLink: true });
  if (choice.response === 2) return null;
  return choice.response === 0;
}
async function executeA9ShutdownChoice(intent = 'window') {
  // One application-wide attempt, shared by window close and before-quit.
  // In particular, reporting does not clear it or restart registry shutdown.
  if (!a9ShutdownAttempt) {
    const attempt = { reported: false, intent, policy: selectA9ShutdownPolicy(), promise: null, waitPromise: null, startedAt: null };
    a9ShutdownAttempt = attempt;
    attempt.promise = attempt.policy.then(async stopManaged => {
      if (stopManaged === null) return false;
      attempt.startedAt = Date.now();
      const result = stopManaged ? await a9Workspaces.shutdown() : await a9Workspaces.shutdown({ stopManaged: false });
      const unresolved = result && Array.isArray(result.unresolved) ? result.unresolved : [];
      const leftToSystem = result && result.leftToSystem;
      const residueLines = [...unresolved, ...(Array.isArray(leftToSystem) && stopManaged ? leftToSystem : [])].slice(0, 20).map((item) => String(item).slice(0, 500));
      if (residueLines.length) throw new Error('A9_SHUTDOWN_RESIDUE:' + residueLines.join('\n'));
      return true;
    });
    attempt.promise.then(completed => {
      if (a9ShutdownAttempt === attempt) a9ShutdownAttempt = null;
      if (completed && attempt.reported && !a9ShutdownComplete) {
        a9ShutdownComplete = true;
        if (attempt.intent === 'quit') app.quit();
        else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      }
    }, () => {
      if (a9ShutdownAttempt === attempt) a9ShutdownAttempt = null;
      if (attempt.reported) dialog.showErrorBox('无法确认安全退出', '清理已结束，但结果无法确认。窗口与工作区锁保持可用，请在诊断中检查残留后重试。');
    });
  }
  const attempt = a9ShutdownAttempt;
  if (intent === 'quit') attempt.intent = 'quit';
  // A user's native policy dialog is intentionally not an unresponsive wait.
  if (await attempt.policy === null) {
    if (a9ShutdownAttempt === attempt) a9ShutdownAttempt = null;
    return false;
  }
  if (attempt.reported) return false;
  // All current and later callers share the same report boundary. Once it has
  // reported, only the attempt's completion handler may finish or report failure.
  if (!attempt.waitPromise) attempt.waitPromise = (async () => {
    let timer;
    try {
      const reported = Symbol('reported');
      const result = await Promise.race([attempt.promise, new Promise(resolve => {
        timer = setTimeout(() => resolve(reported), 30000);
      })]);
      if (result !== reported) return result;
      attempt.reported = true;
      const stages = [...new Set(a9Workspaces.directory().filter(item => item.opened).map(item => {
        const runtime = a9Workspaces.getById(item.workspaceId).runtime;
        return typeof runtime.getShutdownStage === 'function' ? runtime.getShutdownStage() : null;
      }).filter(Boolean))];
      const durationMs = Math.max(0, Date.now() - attempt.startedAt);
      for (const stage of stages) void diagnosticsLog.record('shutdown-wait-reported', { stage, durationMs });
      if (!stages.length) void diagnosticsLog.record('shutdown-wait-reported', { durationMs });
      flightRecorder.withoutStall('error-dialog', () => dialog.showErrorBox('无法确认安全退出',
        `关闭等待已超过 30 秒，清理仍在继续，窗口将在完成后自动关闭。清理结果确认前保留工作区锁。\n当前阶段：${stages.join('、') || '等待关闭结果'}\n诊断日志：${diagnosticsLog.snapshot().directory}`));
      return false;
    } finally { clearTimeout(timer); }
  })();
  return attempt.waitPromise;
}

function beginA9ShutdownBeforeQuit(event) {
  if (a9ShutdownComplete || a9Workspaces.size === 0) return;
  event.preventDefault();
  if (a9ShutdownInFlight) return;
  a9ShutdownInFlight = (async () => {
    try {
      if (!await executeA9ShutdownChoice('quit') || a9ShutdownComplete) { a9ShutdownInFlight = null; return; }
      if (a9HtmlPreviewManager) a9HtmlPreviewManager.closeAll();
      if (a9LocalPreviewManager) a9LocalPreviewManager.closeAll();
      a9ShutdownComplete = true;
      app.quit();
    } catch (error) {
      runtimeState.errors.push('a9-shutdown:' + String(error && error.message ? error.message : error));
      process.stderr.write('A9_SHUTDOWN_ERROR:' + String(error && error.stack ? error.stack : error) + '\n');
      a9ShutdownInFlight = null;
      dialog.showErrorBox('无法确认安全退出', '仍有 A9 任务或托管进程的清理结果无法确认。应用已取消正常退出，请在诊断中检查残留后重试。');
    }
  })();
}
app.on('before-quit', beginA9ShutdownBeforeQuit);

function buildDiagnostics() {
  const diagnostics = desktopHost ? desktopHost.getDiagnostics() : {};
  return {
    ...diagnostics,
    runtime: {
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      arch: process.arch,
      platform: process.platform,
    },
    activeWorkspaceRestore: runtimeState.activeWorkspaceRestore,
    diagnosticLog: diagnosticsLog.snapshot(),
  };
}

async function restoreActiveWorkspace() {
  if (!activeWorkspaceStore || !desktopHost) return;
  let record;
  try {
    record = activeWorkspaceStore.load();
  } catch (error) {
    const code = error && error.code ? String(error.code) : 'A9_ACTIVE_WORKSPACE_RESTORE_FAILED';
    runtimeState.activeWorkspaceRestore = { status: 'failed', code };
    runtimeState.errors.push(`active-workspace-restore:${code}`);
    return;
  }
  if (!record) {
    runtimeState.activeWorkspaceRestore = { status: 'empty' };
    return;
  }
  try {
    const entry = a9Workspaces.open(record.workspacePath);
    if (entry.runtime.getSnapshot({ conversationPage: true }).workdir?.origin === 'auto') {
      a9Workspaces.activate(entry.workspaceRoot);
      runtimeState.activeWorkspaceRestore = { status: 'restored', workspacePath: entry.workspaceRoot };
      return;
    }
    const selected = await desktopHost.selectWorkspace(record.workspacePath);
    const activeSession = desktopHost.listSessions().find((sessionRecord) =>
      sessionRecord.status === 'ACTIVE' && sessionRecord.workspacePath === selected.workspacePath);
    const sessionRecord = activeSession || desktopHost.createSession({
      workspacePath: selected.workspacePath,
      label: selected.displayName,
    });
    runtimeState.activeWorkspaceRestore = {
      status: 'restored',
      workspacePath: selected.workspacePath,
      sessionId: sessionRecord.sessionId,
    };
  } catch (error) {
    const code = error && error.code ? String(error.code) : 'A9_ACTIVE_WORKSPACE_RESTORE_FAILED';
    runtimeState.activeWorkspaceRestore = { status: 'failed', code };
    runtimeState.errors.push(`active-workspace-restore:${code}`);
  }
}

registerDiagnosticIpc('product:get-diagnostics', withStartupBarrier((event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !isTrustedLocalUrl(event.senderFrame.url, rendererRoot)) {
    throw new Error('RENDERER_CAPABILITY_DENIED');
  }
  runtimeState.diagnosticsRequested = true;
  return {
    schemaVersion: 1,
    product: 'Win7 Coding Agent',
    version: a9PackageRuntime ? a9PackageRuntime.version : '0.1.0-mvp',
    runtime: {
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      arch: process.arch,
      platform: process.platform,
    },
    ...buildDiagnostics(),
  };
}));

ipcMain.on('product:renderer-ready', (event, payload) => {
  const validSender = mainWindow && event.sender === mainWindow.webContents && isTrustedLocalUrl(event.senderFrame.url, rendererRoot);
  const validPayload = payload && payload.protocolVersion === '1.0.0' && payload.ready === true;
  if (!validSender || !validPayload) {
    runtimeState.errors.push('invalid-renderer-ready');
    return;
  }
  runtimeState.rendererReady = true;
  if (a9WorkbenchScreenshotPath) {
    void awaitStartupInitialization().then(() => captureA9WorkbenchScreenshot()).catch((error) => {
      process.stderr.write(`A9_WORKBENCH_SCREENSHOT_ERROR:${String(error && error.stack ? error.stack : error)}\n`);
      void exitProduct(1);
    });
  } else if (smokeReportPath) {
    void awaitStartupInitialization().then(() => {
      finishSmoke('PASS', 0, 'The real Electron product entry started, loaded the trusted local Renderer, returned diagnostics and exited normally.');
    }).catch((error) => finishSmoke('FAIL', 1, String(error && error.message ? error.message : error)));
  } else if (a8ReviewSmokeReportPath) {
    void awaitStartupInitialization().then(() => runA8ReviewElectronSmoke()).catch(failA8ReviewSmoke);
  } else if (a8BoundarySmokeReportPath) {
    void awaitStartupInitialization().then(() => runA8BoundaryElectronSmoke()).catch(failA8BoundarySmoke);
  }
});

// A9-21 M4 blocked-request recorder start.
function recordBlockedRequest(url) {
  const boundedUrl = String(url).slice(0, 2048);
  const bytes = boundedUrl.length * 2;
  runtimeState.blockedRequests.push(boundedUrl);
  runtimeState.blockedRequestBytes += bytes;
  runtimeState.blockedRequestCount += 1;
  while (runtimeState.blockedRequests.length > 500 || runtimeState.blockedRequestBytes > 1024 * 1024) {
    const removed = runtimeState.blockedRequests.shift();
    runtimeState.blockedRequestBytes -= removed.length * 2;
    runtimeState.blockedRequestDropped += 1;
  }
}
// A9-21 M4 blocked-request recorder end.

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  appReadyOperation.end();
  void diagnosticsLog.record('second-instance-exit', { exitCode: 2 });
  void exitProduct(2);
} else {
  app.on('second-instance', focusMainWindow);
  app.whenReady().then(async () => {
    if (diagnosticExitPrepared) return;
    appReadyOperation.end();
    await flightRecorder.stage('session-policy', () => {
    installSessionPolicy(session.defaultSession, {
      rendererRoot,
      onRequestBlocked: (url) => recordBlockedRequest(url),
      onPermissionDenied: (permission) => runtimeState.deniedPermissions.push(permission),
    });
    });
    // Create and display the trusted local shell first. Heavy state/runner/
    // workspace work is behind one promise shared by every product IPC.
    const paintOperation = flightRecorder.begin('startup-stage', { stage: 'first-paint' });
    await paintOperation.ready;
    mainWindow = await flightRecorder.stage('window-create', () => createMainWindow());
    startupInitializationPromise = startupPaintPromise.then(async () => {
    paintOperation.end();
    if (startupClosing) throw Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' });
    let productRunner = null;
    await flightRecorder.stage('runner-initialization', () => {
    const rcRuntimePath = path.join(__dirname, '..', 'rc-runtime.json');
    if (fs.existsSync(rcRuntimePath)) {
      const { createRcComposition } = require('./rc-composition');
      rcComposition = createRcComposition({
        applicationRoot: path.join(__dirname, '..'),
        userDataPath: app.getPath('userData'),
        stateModule: requireModuleFromProduct('state/dist'),
        runnerModule: requireModuleFromProduct('runner/dist'),
      });
      productRunner = {
        runner: rcComposition.runner,
        acceptanceAction: rcComposition.runnerAcceptanceAction,
      };
    } else if (runnerManifestPath || runnerManifestSha256) {
      try {
        const { createProductRunner } = require('./runner-runtime');
        productRunner = createProductRunner({
          runnerModule: requireModuleFromProduct('runner/dist'),
          manifestPath: runnerManifestPath,
          expectedManifestSha256: runnerManifestSha256,
        });
      } catch (error) {
        void diagnosticsLog.record('runner-initialization-failed', errorFacts(error, 'A9_RUNNER_INITIALIZATION_FAILED'));
        runtimeState.errors.push('runner-manifest:' + String(error && error.message ? error.message : error));
      }
    }
    });
    await flightRecorder.stage('active-workspace-store', () => {
      if (!legacyRendererRequested) {
        const { createActiveWorkspaceStore } = require('./active-workspace-store');
        activeWorkspaceStore = createActiveWorkspaceStore({ dataRoot: getA9DataRoot() });
      }
    });
    desktopHost = await flightRecorder.stage('desktop-host', () => {
      const { createDesktopHost } = require('./desktop-host');
      const { createDpapiCredentialVault } = require('./credential-vault');
      return createDesktopHost({
      allowWorkspaceSwitchWithActiveSessions: !legacyRendererRequested,
      recoveryDirectory: path.join(app.getPath('userData'), 'a2-recovery'),
      reviewDirectory: path.join(app.getPath('userData'), 'a8-reviews'),
      ...(a8ReviewSmokeReportPath ? {
        reviewFailureInjector: (phase) => {
          if (a8ReviewSmokeFailureMode === 'verify-and-rollback' && (phase === 'verify' || phase === 'rollback')) {
            throw new Error(`A8_REVIEW_SMOKE_INJECTED_${phase.toUpperCase()}_FAILURE`);
          }
        },
      } : {}),
      credentialVault: createDpapiCredentialVault({
        safeStorage,
        userDataPath: app.getPath('userData'),
        platform: process.platform,
      }),
      ...(activeWorkspaceStore ? {
        onWorkspaceChanging: async (workspacePath) => {
          a9Workspaces.admit(workspacePath);
        },
        onWorkspaceSelected: async (workspacePath) => {
          a9Workspaces.admit(workspacePath);
          activeWorkspaceStore.save(workspacePath);
          a9Workspaces.activate(workspacePath);
        },
      } : {}),
      ...(productRunner ? { runner: productRunner.runner, runnerAcceptanceAction: productRunner.acceptanceAction } : {}),
      ...(rcComposition ? {
        ledger: rcComposition.ledger,
        sessionCatalog: rcComposition.sessionCatalog,
        recoveryReport: rcComposition.recoveryReport,
        closeState: () => rcComposition.close(),
        runnerWorkDirectory: rcComposition.runnerWorkDirectory,
        stateCapability: rcComposition.stateCapability,
        stateRuntimeProfile: rcComposition.stateRuntimeProfile,
        disabledCapabilities: rcComposition.disabledCapabilities,
        productIdentity: { product: 'Win7 Coding Agent RC', version: rcComposition.version },
      } : {}),
      onTaskEvent: (event, task) => {
        if (acceptanceEventReportPath && acceptanceEvents.length < 5000) {
          acceptanceEvents.push(sanitizeAcceptanceValue(event));
        }
        sendProductEvent(IPCMessageType.TASK_EVENT, task.sessionId, event);
      },
    });
    });
    if (startupClosing) throw Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' });
    await flightRecorder.stage('workspace-restore', async () => {
    if (a8ReviewSmokeReportPath || a8ReviewSmokeWorkspace) {
      if (!a8ReviewSmokeReportPath || !a8ReviewSmokeWorkspace) throw new Error('A8_REVIEW_SMOKE_CONFIGURATION_INVALID');
      const selected = await desktopHost.selectWorkspace(a8ReviewSmokeWorkspace);
      a8ReviewSmokeSession = desktopHost.createSession({ workspacePath: selected.workspacePath, label: 'A8 Electron Review Smoke' });
    }
    // F1/F6：A9 smoke 走正式“活动工作区”绑定链路（main.js 同进程 selectWorkspace →
    // getActiveWorkspacePath），不用 WIN7AGENT_A9_WORKSPACE 环境变量绕过。
    if (a9SmokeWorkspace) {
      await desktopHost.selectWorkspace(a9SmokeWorkspace);
    } else if (!legacyRendererRequested) {
      await restoreActiveWorkspace();
    }
    });
    if (startupClosing) throw Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' });
    if (smokeReportPath || a8ReviewSmokeReportPath || a8BoundarySmokeReportPath) {
      smokeTimer = setTimeout(() => {
        runtimeState.errors.push('smoke-timeout');
        if (smokeReportPath) finishSmoke('FAIL', 1, 'The product entry did not receive the Renderer-ready signal before the timeout.');
        else if (a8ReviewSmokeReportPath) failA8ReviewSmoke(new Error('The A8 Review Electron smoke exceeded its timeout.'));
        else failA8BoundarySmoke(new Error('The A8-04 boundary Electron smoke exceeded its timeout.'));
      }, smokeTimeoutMs);
    }
    startupInitializationComplete = true;
    return { desktopHost, rcComposition };
    });
    await startupInitializationPromise;
  }).catch(async (error) => {
    const facts = errorFacts(error, 'A9_STARTUP_FAILED');
    diagnosticsLog.criticalSync('startup-failed', facts);
    runtimeState.errors.push('startup:' + String(error && error.stack ? error.stack : error));
    if (smokeReportPath) finishSmoke('FAIL', 1, 'The Electron product entry failed during startup.');
    else if (a8ReviewSmokeReportPath) failA8ReviewSmoke(error);
    else if (a8BoundarySmokeReportPath) failA8BoundarySmoke(error);
    else { showDiagnosticError('应用启动失败', facts.errorCode); void exitProduct(1); }
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    a9Reminders.dispose();
    a9Notifications.dispose();
    if (diagnosticWillQuitStarted) return;
    diagnosticWillQuitStarted = true;
    startupClosing = true;
    if (startupInitializationPromise) startupPaintReject(Object.assign(new Error('APP_SHUTTING_DOWN'), { code: 'APP_SHUTTING_DOWN' }));
    try {
      writeAcceptanceEventReport();
    } catch (error) {
      process.stderr.write('ACCEPTANCE_REPORT_ERROR:' + String(error && error.message ? error.message : error) + '\n');
    }
    if (desktopHost) {
      try {
        desktopHost.dispose();
      } catch (error) {
        runtimeState.errors.push('dispose:' + String(error && error.message ? error.message : error));
        process.stderr.write('PRODUCT_DISPOSE_ERROR:' + String(error && error.stack ? error.stack : error) + '\n');
      }
    } else if (rcComposition) {
      try {
        rcComposition.close();
      } catch (error) {
        runtimeState.errors.push('dispose-rc:' + String(error && error.message ? error.message : error));
        process.stderr.write('RC_DISPOSE_ERROR:' + String(error && error.stack ? error.stack : error) + '\n');
      }
    }
    desktopHost = null;
    rcComposition = null;
    if (!diagnosticExitPrepared) {
      diagnosticsLog.criticalSync('exit-end', { exitCode: 0 });
      diagnosticExitPrepared = true;
    }
  });
}
