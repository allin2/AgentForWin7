'use strict';

/**
 * A9 桌面运行时复合组件（A9-06）。
 *
 * 实例化并连接真实组件：A9AgentLoop、A9WorkspaceService、TrustedShellRunner
 * （经 loop 适配器）、OpenAICompatibleProvider、A9 Persistence（真实 SQLite）
 * 与事件账本。正式产品不默认 Replay：Provider 未配置时 submitTurn 结构化拒绝。
 * Renderer 不获得任何 fs/child_process/凭据/网络能力——全部经本组件的
 * 版本化 IPC 动作。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { serializeError } = require('./desktop-host');
const { createDpapiCredentialVault } = require('./credential-vault');
const { createComposerState } = require('./a9-composer-state');
const { verifyWorkdir } = require('./a9-default-workdir');
const { validateHistoryInput, visibleHistoryText, deliveryProjection } = require('./a9-history');

function requireModule(relativeName) {
  const candidates = [
    path.join(__dirname, '../../', relativeName),
    path.join(__dirname, '../', relativeName),
  ];
  const candidate = candidates.find((item) => fs.existsSync(item));
  if (!candidate) throw new Error(`MODULE_NOT_FOUND:${relativeName}`);
  // eslint-disable-next-line global-require
  return require(candidate);
}

function loadModules() {
  return {
    core: requireModule('core/dist'),
    gateway: requireModule('gateway/dist'),
    state: requireModule('state/dist'),
    workspace: requireModule('workspace/dist'),
    runner: requireModule('runner/dist'),
    gitAdapter: requireModule('git-adapter/dist'),
  };
}

const A9_PROTOCOL_VERSION = 1;
function validateProviderBaseUrl(value) {
  if (typeof value !== 'string') {
    const err = new Error('A9_PROVIDER_CONFIG_INVALID: baseUrl 必须是 http(s) URL（允许任意 Base URL）');
    err.code = 'A9_PROVIDER_CONFIG_INVALID';
    throw err;
  }
  const trimmed = value.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    const err = new Error('A9_PROVIDER_CONFIG_INVALID: baseUrl 必须是有效的 http(s) URL');
    err.code = 'A9_PROVIDER_CONFIG_INVALID';
    throw err;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    const err = new Error('A9_PROVIDER_CONFIG_INVALID: baseUrl 必须是有效的 http(s) URL');
    err.code = 'A9_PROVIDER_CONFIG_INVALID';
    throw err;
  }
  if (parsed.username || parsed.password || parsed.hash || parsed.search) {
    const err = new Error('A9_PROVIDER_BASE_URL_CREDENTIALS_FORBIDDEN: baseUrl 不得包含 userinfo、query 或 fragment；请使用 API Key/Header/代理秘密字段');
    err.code = 'A9_PROVIDER_BASE_URL_CREDENTIALS_FORBIDDEN';
    throw err;
  }
  return trimmed;
}

// A9-21 M1b：与旧正则 /([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi 等价的线性扫描。
// 第 1 版 {0,31} 不等价（:// 前 32 字符内无字母时旧正则仍脱敏）；反向断言单正则在 V8 上仍二次。
// 字符判定必须用正则字符类（保留 i 与 \s 的 Unicode 语义），不得改用 charCodeAt / toLowerCase。
// 依据：协议名字符不含 ':'，任一起点只能对应所在段末尾的 '://'；段内最左字母为起点，其余起点输出相同。
// 线性：各 '://' 的协议名段互不重叠；粘连匹配至多扫到下一个 '/'，而 '://' 本身含 '/'。
const URL_USERINFO_TAIL = /[^\s/@:]+:[^\s/@]+@/iy;
const PROTO_NAME_CHAR = /[a-z0-9+.-]/i;
const SCHEME_LETTER = /[a-z]/i;

function redactUrlUserinfo(text) {
  const s = String(text == null ? '' : text);
  let copied = 0;
  let from = 0;
  let out = '';
  for (;;) {
    const k = s.indexOf('://', from);
    if (k < 0) {
      out += s.slice(copied);
      return out;
    }
    let hasLetter = false;
    for (let i = k - 1; i >= copied; i--) {
      const ch = s.charAt(i);
      if (!PROTO_NAME_CHAR.test(ch)) break;
      if (SCHEME_LETTER.test(ch)) {
        hasLetter = true;
        break;
      }
    }
    if (hasLetter) {
      URL_USERINFO_TAIL.lastIndex = k + 3;
      if (URL_USERINFO_TAIL.test(s)) {
        out += s.slice(copied, k + 3) + '***redacted***@';
        copied = URL_USERINFO_TAIL.lastIndex;
        from = copied;
        continue;
      }
    }
    from = k + 1;
  }
}

function boundedDiagnosticText(value) {
  return redactUrlUserinfo(value)
    .replace(/((?:authorization|api[-_]?key|password|secret|access[-_]?token|refresh[-_]?token)\s*[:=]\s*)(?:bearer\s+)?[^\s,;&]+/gi, '$1***redacted***')
    .replace(/([?&](?:api[-_]?key|password|secret|access[-_]?token|refresh[-_]?token)=)[^&#\s]*/gi, '$1***redacted***')
    .slice(0, 600);
}

function openA9RuntimePersistence(config, modules = config.modules || loadModules()) {
  const dataRoot = config.dataRoot;
  // ----- 持久化（真实 SQLite；openDatabase 由宿主注入或使用 better-sqlite3） -----
  const openDatabase = config.openDatabase || ((databasePath, opts) => {
    // 生产包内为 Electron ABI 的 better-sqlite3（D-014）；开发/测试注入。
    const Database = require('better-sqlite3'); // eslint-disable-line global-require
    return new Database(databasePath, opts && opts.readonly ? { readonly: true } : {});
  });

  // Electron-ABI better-sqlite3 显式路径 + 预检（Node-ABI 二进制无法在 Electron
  // 主进程加载；缺少显式路径时产品路径在 Electron 下明确不可用，不冒充 PASS）。
  let resolvedOpenDatabase = openDatabase;
  if (config.electronSqliteRoot) {
    const preflight = preflightElectronSqlite(config.electronSqliteRoot);
    if (!preflight.ok) {
      return { status: 'electron_sqlite_unavailable', reason: preflight.reason };
    }
    resolvedOpenDatabase = preflight.openDatabase;
  }

  // F02 / WIN7-03：干净 Windows 用户首次启动时 app.getPath('userData')
  // 已由 Electron 创建，但 A9 子目录尚不存在。better-sqlite3 不会替宿主
  // 创建数据库的父目录；直接 open 会进入 diagnostics runtime，Renderer 因而
  // 得不到 needs_selection。数据根属于产品声明的 userData 边界，可安全按需创建。
  fs.mkdirSync(dataRoot, { recursive: true });

  const persistenceOptions = {
    databasePath: path.join(dataRoot, 'a9-state.db'),
    ...(config.a8DatabasePath ? { a8DatabasePath: config.a8DatabasePath } : {}),
    openDatabase: resolvedOpenDatabase,
    dataRoot,
  };
  // A9-52: one host opens/recoveries the database once. Creating another
  // workspace must never run restart recovery over a live sibling task.
  return modules.state.A9PersistenceManager.open(persistenceOptions);

}

function createA9AgentRuntime(options) {
  const config = options || {};
  const modules = config.modules || loadModules();
  const officeWorkflowModule = require('./a9-office-workflow');
  const officeAuthority = officeWorkflowModule.createOfficeApprovalAuthority();
  const workspaceRoot = config.workspaceRoot;
  const dataRoot = config.dataRoot;
  const ownerId = config.ownerId || `window-${process.pid}`;
  if (!workspaceRoot || !dataRoot) throw new Error('A9_RUNTIME_CONFIG_INVALID');

  const persistenceOutcome = config.openPersistence
    ? config.openPersistence(config, values => openA9RuntimePersistence(values, modules))
    : openA9RuntimePersistence(config, modules);
  if (persistenceOutcome.status === 'electron_sqlite_unavailable') return createSqliteUnavailableRuntime(persistenceOutcome.reason);
  if (persistenceOutcome.status !== 'ready') {
    return createDiagnosticsRuntime(persistenceOutcome);
  }
  const persistence = persistenceOutcome.manager;

  function getWorkdirInfo(options = {}) {
    const workdir = persistence.getConversationMetadata(a9SessionId).workdir;
    if (!workdir || workdir.version !== 1 || !['auto', 'linked'].includes(workdir.origin)) {
      throw Object.assign(new Error('仅默认目录对话支持目录管理。'), { code: 'A9_WORKDIR_NOT_AUTO' });
    }
    const state = options.verifyIdentity !== false && config.defaultWorkdirRoot && workdir && workdir.version === 1 && workdir.origin === 'auto'
      ? verifyWorkdir(config.defaultWorkdirRoot, workspaceRoot) : { created: fs.existsSync(workspaceRoot) };
    return { path: workspaceRoot, origin: workdir && workdir.origin === 'auto' ? 'auto' : 'linked',
      created: state.created, createdAt: workdir && workdir.createdAt || null };
  }
  function ensureWorkdir(create = true, targetSessionId = a9SessionId) {
    if (!config.defaultWorkdirRoot) return true;
    const state = verifyWorkdir(config.defaultWorkdirRoot, workspaceRoot, create);
    if (state.made) {
      const sid = targetSessionId || a9SessionId;
      const workdir = persistence.getConversationMetadata(sid).workdir || { version: 1, origin: 'auto', createdAt: null };
      const message = `${workdir.createdAt ? '已重建' : '已创建'}工作目录：${workspaceRoot}`;
      persistence.db.transaction(() => {
        persistence.saveSession(sid, canonicalWorkspace, { workdir: { ...workdir, createdAt: workdir.createdAt || new Date().toISOString() } });
        const data = { role: 'system', message, path: workspaceRoot };
        const { eventId } = persistence.recordToolEvent(sid, null, 'workdir.created', { type: 'system_message', data });
        pushTimeline(getSessionState(sid), { type: 'system_message', timestamp: new Date().toISOString(), data, eventId });
      })();
    }
    return state.created;
  }
  function validateWorkdirPath(target, sessionId = a9SessionId) {
    const workdir = persistence.getConversationMetadata(sessionId).workdir;
    if (!config.defaultWorkdirRoot && !(workdir && workdir.version === 1 && workdir.origin === 'linked')) return;
    const absolute = path.resolve(workspaceRoot, target || '.');
    const relative = path.relative(workspaceRoot, absolute);
    const validation = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
      ? { valid: false, error: 'WORKSPACE_BOUNDARY_VIOLATION: path escapes workspace root' }
      : fs.existsSync(workspaceRoot) ? modules.workspace.validatePath(target || '.', workspaceRoot) : { valid: true };
    if (!validation.valid) throw Object.assign(new Error(validation.error), { code: validation.error.split(':')[0] });
  }
  function createWorkspaceService(options) {
    const officeArchiveWorker = {
      createZip: (input, signal) => getArchiveWorkerPort().createZip(input, signal),
      close: () => (archiveWorkerPort ? archiveWorkerPort.close() : Promise.resolve()),
    };
    const officeTemplateWorker = {
      inspectTemplate: (buffer, format, signal) => getTemplateWorkerPort().inspectTemplate(buffer, format, signal),
      renderBatch: (input, signal) => getTemplateWorkerPort().renderBatch(input, signal),
      close: () => (templateWorkerPort ? templateWorkerPort.close() : Promise.resolve()),
    };
    const officeReportWorker = {
      createLayoutsPresentation: (input, signal) => getReportWorkerPort().createLayoutsPresentation(input, signal),
      fillTemplatePresentation: (input, signal) => getReportWorkerPort().fillTemplatePresentation(input, signal),
      close: () => (reportWorkerPort ? reportWorkerPort.close() : Promise.resolve()),
    };
    const officeMailEmlAdapter = mailModule.emlAvailable()
      ? {
        schemaVersion: 1,
        sourceId: 'eml',
        kind: 'eml_directory',
        evidenceClass: 'LOCAL_EML_EXPORT',
        listFolders: (opts, sig) => getMailEmlAdapter().listFolders(opts, sig),
        listMessages: (opts, sig) => getMailEmlAdapter().listMessages(opts, sig),
        readMessage: (id, opts, sig) => getMailEmlAdapter().readMessage(id, opts, sig),
        readAttachmentBytes: (id, attId, opts, sig) => getMailEmlAdapter().readAttachmentBytes(id, attId, opts, sig),
      }
      : undefined;
    return new modules.workspace.A9WorkspaceService(workspaceRoot, {
      ...options,
      officeBatchApproval: officeAuthority.port,
      ...(archiveModule.yazlAvailable() ? { officeArchiveWorker } : {}),
      ...(templateModule.docxtemplaterAvailable() ? { officeTemplateWorker, officeTemplateSamples: templateSampleStore } : {}),
      ...(reportModule.pptxAvailable() ? { officeReportWorker } : {}),
      ...(officeMailEmlAdapter ? { officeMailEmlAdapter } : {}),
    });
  }

  function guardedWorkspaceService(service, sessionId) {
    return new Proxy(service, { get(target, property) {
      const value = target[property];
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (!['getCheckpointManager', 'listTemplateSamples', 'listBuiltinOfficeSkills'].includes(property)) ensureWorkdir(true, sessionId);
        if (['list', 'read', 'write', 'edit', 'delete', 'writeDocumentCopy', 'copy', 'move'].includes(property)) validateWorkdirPath(args[0], sessionId);
        if (['copy', 'move'].includes(property)) validateWorkdirPath(args[1], sessionId);
        if (property === 'search') validateWorkdirPath(args[1] && args[1].path, sessionId);
        return value.apply(target, args);
      };
    } });
  }

  // ----- 工作区模式（R1：键绑定 canonical 路径的 SHA-256，fail-closed） -----
  const canonicalWorkspace = modules.core.canonicalizeWorkspacePath(workspaceRoot);
  const shellWorkspaceKey = crypto.createHash('sha256').update(canonicalWorkspace, 'utf8').digest('hex');
  const shellConfigPath = path.join(dataRoot, 'a9-shell-config.v1.json');
  // v3 及更早版本按工作区派生 Session；v4 将它确定性迁移为“历史对话”。
  const legacyA9SessionId = `a9-${crypto.createHash('sha256').update(canonicalWorkspace, 'utf8').digest('hex').slice(0, 16)}`;
  const previousAutoConversation = config.defaultWorkdirRoot && persistence.listConversations(canonicalWorkspace)[0];
  const initialConversation = previousAutoConversation || persistence.ensureActiveConversation(
    canonicalWorkspace,
    legacyA9SessionId,
    createConversationId(),
  );
  let a9SessionId = initialConversation.sessionId;
  if (config.initialWorkdir) persistence.saveSession(a9SessionId, canonicalWorkspace, { workdir: config.initialWorkdir });
  const modeStore = new modules.core.WorkspaceModeSettingsStore(
    modules.core.WorkspaceModeSettingsStore.settingsFilePathFor(dataRoot, workspaceRoot),
    { legacyPath: modules.core.WorkspaceModeSettingsStore.legacyBasenameFilePathFor(dataRoot, workspaceRoot) },
  );
  // F3：modeStore.load 只调用一次，并保留完整状态（含 needs_selection reason）。
  // 只有“配置文件确实不存在（missing）”时才允许 SQLite 恢复；JSON 损坏、
  // schema 不支持、workspaceRoot 不匹配、哈希键与内容不一致一律 needs_selection。
  let modeDiagnostics = null;
  const modeState = modeStore.load(workspaceRoot);
  let workspacePermissionMode = modeState.status === 'configured' ? modeState.settings.permissionMode : undefined;
  if (modeState.status !== 'configured') {
    if (modeState.reason === 'missing') {
      // 唯一允许的 SQLite 恢复路径：配置文件确实不存在。
      const persistedMode = persistence.getWorkspaceMode(canonicalWorkspace);
      if (persistedMode !== undefined) workspacePermissionMode = persistedMode;
    } else {
      // JSON 损坏 / schema 不支持 / workspaceRoot 不匹配：保留证据，禁止回退。
      modeDiagnostics = {
        code: 'A9_MODE_FAIL_CLOSED',
        reason: modeState.reason,
        detail: String(modeState.detail || '').slice(0, 200),
      };
      persistence.recordToolEvent(a9SessionId, null, 'mode.fail_closed', {
        workspace: canonicalWorkspace,
        reason: modeState.reason,
        detail: modeDiagnostics.detail,
      });
    }
  }

  // ----- 工作区单写锁（多窗口） -----
  function workspaceLockHolderIsAlive(holder) {
    const match = /^main-([1-9][0-9]*)$/.exec(String(holder || ''));
    if (!match) return undefined;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid)) return undefined;
    try {
      if (typeof config.processLivenessProbe === 'function') {
        const result = config.processLivenessProbe(pid);
        return result === true ? true : result === false ? false : undefined;
      }
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // ESRCH is the only positive proof that the process no longer exists.
      // EPERM and every other uncertainty remain fail-closed until expiry.
      return error && error.code === 'ESRCH' ? false : undefined;
    }
  }
  let lock = persistence.acquireWorkspaceLock(canonicalWorkspace, ownerId, {
    holderIsAlive: workspaceLockHolderIsAlive,
  });
  let lockHeld = lock.acquired === true;
  let workspaceLockReleased = false;

  function retryWorkspaceLock() {
    if (lockHeld || workspaceLockReleased) return lockHeld;
    lock = persistence.acquireWorkspaceLock(canonicalWorkspace, ownerId, {
      holderIsAlive: workspaceLockHolderIsAlive,
    });
    lockHeld = lock.acquired === true;
    return lockHeld;
  }

  // ----- ADR-0340：按对话维护独立执行态，同工作区保持单写槽位 + 多只读并行 -----
  let imageService = null;
  let officeService = null;
  let archiveWorkerPort = null;
  let templateWorkerPort = null;
  let reportWorkerPort = null;
  let mailEmlAdapter = null;
  const templateSampleStore = new Map();
  const officeModule = require('./a9-office-service');
  const archiveModule = require('./a9-office-archive');
  const templateModule = require('./a9-office-template');
  const reportModule = require('./a9-office-report');
  const previewModule = require('./a9-office-preview');
  const mailModule = require('./a9-office-mail');
  function getMailEmlAdapter() {
    if (!mailEmlAdapter) {
      if (!mailModule.emlAvailable()) throw Object.assign(new Error('MAIL_EML_ADAPTER_UNAVAILABLE'), { code: 'MAIL_EML_ADAPTER_UNAVAILABLE' });
      mailEmlAdapter = mailModule.createEmlDirectoryMailAdapter({ workspaceRoot });
    }
    return mailEmlAdapter;
  }
  function getArchiveWorkerPort() {
    if (!archiveWorkerPort) {
      if (!archiveModule.yazlAvailable()) throw Object.assign(new Error('ARCHIVE_WORKER_UNAVAILABLE'), { code: 'ARCHIVE_WORKER_UNAVAILABLE' });
      archiveWorkerPort = archiveModule.createArchiveWorkerPort(config.archiveWorkerOptions);
    }
    return archiveWorkerPort;
  }
  function getTemplateWorkerPort() {
    if (!templateWorkerPort) {
      if (!templateModule.docxtemplaterAvailable()) throw Object.assign(new Error('TEMPLATE_WORKER_UNAVAILABLE'), { code: 'TEMPLATE_WORKER_UNAVAILABLE' });
      templateWorkerPort = templateModule.createTemplateWorkerPort(config.templateWorkerOptions);
    }
    return templateWorkerPort;
  }
  function getReportWorkerPort() {
    if (!reportWorkerPort) {
      if (!reportModule.pptxAvailable()) throw Object.assign(new Error('REPORT_WORKER_UNAVAILABLE'), { code: 'REPORT_WORKER_UNAVAILABLE' });
      reportWorkerPort = reportModule.createReportWorkerPort(config.reportWorkerOptions);
    }
    return reportWorkerPort;
  }
  function getOfficeService() {
    if (!officeService) officeService = officeModule.createOfficeService({
      workspaceRoot, workspace: modules.workspace, workspaceService: sharedWorkspaceService,
      containsSensitiveData: containsSensitiveProjectInstructionData,
    });
    return officeService;
  }
  function getImageService() {
    if (!imageService) imageService = require('./a9-image-service').createImageService({
      workspaceRoot, workspace: modules.workspace, nativeImage: config.nativeImage,
      containsSensitiveData: containsSensitiveProjectInstructionData,
    });
    return imageService;
  }

  let shutdownPromise = null;
  let shutdownRequested = false;
  const pendingStateOperations = new Set();
  const pendingReadOnlyRefreshes = new Set();
  const sessions = new Map();
  // Synchronous admission covers the full async lifetime of desktop write actions.
  let workspaceMutation = null;

  function effectiveModeOfOverride(overrideMode) {
    if (workspacePermissionMode === undefined || modeDiagnostics) return undefined;
    if (overrideMode === 'full_access' || overrideMode === 'read_only') return overrideMode;
    return workspacePermissionMode;
  }

  function effectiveModeOf(target) {
    const session = typeof target === 'string' ? getSessionState(target) : target;
    return effectiveModeOfOverride(session ? session.modeOverride : null);
  }

  function createSessionState(record) {
    const sessionId = record.sessionId;
    const metadata = persistence.getConversationMetadata(sessionId);
    const recoveredQuestion = record.activity === 'waiting_input'
      ? persistence.getPendingQuestion(canonicalWorkspace, sessionId) : null;
    const generation = Number.isSafeInteger(metadata.providerContextGeneration)
      ? metadata.providerContextGeneration
      : metadata.providerContextBoundaryAt ? 1 : 0;
    const session = {
      sessionId,
      record,
      modeOverride: record.modeOverride || null,
      loop: null,
      workspaceService: null,
      activeController: null,
      activeLifecycle: null,
      currentPendingApproval: null,
      approvalDecisionInFlightId: null,
      officeSelectionOriginal: null,
      currentPendingQuestion: recoveredQuestion ? { ...recoveredQuestion, recovered: true } : null,
      questionReplyInFlightId: null,
      agentStatus: record.activity === 'interrupted' ? 'interrupted'
        : record.activity === 'waiting_input' ? 'needs_input' : 'idle',
      timeline: [],
      pendingModelChunks: new Map(),
      liveModelPreview: null,
      providerContextGeneration: generation,
      restoredContext: { messages: [], stats: { deferred: true, note: '历史上下文将在首次任务前恢复。' } },
      pendingConversationHistory: null,
      providerContextRestorePending: true,
      providerContextEpoch: 0,
      providerContextAbort: null,
      providerContextRestoreInFlight: null,
      queueScheduled: false,
      queueEpoch: 0,
      queueClosed: false,
      auditFailureBlock: null,
      managedStopPromise: null,
    };
    session.providerContextAbort = { stale: false, get aborted() { return this.stale || shutdownRequested; } };
    return session;
  }

  function getSessionState(sessionId, recordHint = null) {
    let session = sessions.get(sessionId);
    if (!session) {
      const record = recordHint || persistence.listConversations(canonicalWorkspace).find((item) => item.sessionId === sessionId);
      if (!record) throw Object.assign(new Error('A9_CONVERSATION_NOT_FOUND'), { code: 'A9_CONVERSATION_NOT_FOUND' });
      session = createSessionState(record);
      sessions.set(sessionId, session);
      if (typeof providerConfig !== 'undefined' && providerConfig) alignConversationProviderBoundary(session);
    } else if (recordHint) {
      session.record = recordHint;
      session.modeOverride = recordHint.modeOverride || null;
    }
    return session;
  }

  function activeSession() {
    return getSessionState(a9SessionId);
  }

  // F4：模型切换时保存的会话历史；新 loop 惰性创建后恢复并一次性清除。
  function restoreProviderContext(session) {
    const metadata = persistence.getConversationMetadata(session.sessionId);
    const generation = Number.isSafeInteger(metadata.providerContextGeneration)
      ? metadata.providerContextGeneration
      : metadata.providerContextBoundaryAt ? 1 : 0;
    return buildPersistedTextContext(persistence.listConversationFacts(session.sessionId), generation);
  }
  function alignConversationProviderBoundary(target) {
    if (!providerConfig) return;
    const session = typeof target === 'string' ? getSessionState(target) : target;
    const metadata = persistence.getConversationMetadata(session.sessionId);
    if (metadata.providerContextBaseUrl === providerConfig.baseUrl) return;
    const previousGeneration = Number.isSafeInteger(metadata.providerContextGeneration)
      ? metadata.providerContextGeneration
      : metadata.providerContextBoundaryAt ? 1 : 0;
    // Legacy rows have no Base URL binding. Preserve an empty conversation,
    // but never send pre-existing facts to a Provider whose exact endpoint
    // cannot be proved to match the one that produced them.
    const hasFacts = persistence.hasConversationFacts(session.sessionId);
    persistence.mergeConversationMetadata(session.sessionId, {
      providerContextGeneration: previousGeneration + (hasFacts ? 1 : 0),
      providerContextBaseUrl: providerConfig.baseUrl,
    });
    session.providerContextGeneration = previousGeneration + (hasFacts ? 1 : 0);
  }
  function ensureProviderContextRestored(session = activeSession()) {
    if (!session.providerContextRestorePending) return;
    session.restoredContext = restoreProviderContext(session);
    session.pendingConversationHistory = session.restoredContext.messages;
    session.providerContextRestorePending = false;
  }
  // A9-66 F-007: the product entries restore Provider context through bounded
  // asynchronous batches (persistence.scanConversationFactsAsync). Every result
  // is bound to a session scope epoch: a conversation Provider/generation change,
  // archive, or shutdown invalidates in-flight work, whose late result is dropped.
  const newProviderContextAbort = () => ({ stale: false, get aborted() { return this.stale || shutdownRequested; } });
  function invalidateProviderContextScope(session) {
    session.providerContextEpoch += 1;
    session.providerContextAbort.stale = true;
    session.providerContextAbort = newProviderContextAbort();
    session.providerContextRestoreInFlight = null;
  }
  function resetProviderContext(session) {
    invalidateProviderContextScope(session);
    session.providerContextRestorePending = true;
    session.pendingConversationHistory = null;
    session.restoredContext = { messages: [], stats: { deferred: true, note: '历史上下文将在首次任务前恢复。' } };
  }
  function providerContextGenerationOf(sessionId) {
    const metadata = persistence.getConversationMetadata(sessionId);
    return Number.isSafeInteger(metadata.providerContextGeneration)
      ? metadata.providerContextGeneration
      : metadata.providerContextBoundaryAt ? 1 : 0;
  }
  async function restoreProviderContextAsync(sessionId, signal) {
    const summary = await persistence.scanConversationFactsAsync(sessionId, {
      providerContextGeneration: providerContextGenerationOf(sessionId),
      maxRecent: PROVIDER_CONTEXT_MAX_ROUNDS,
      signal,
    });
    return buildPersistedTextContextFromSummary(summary);
  }
  function staleProviderContextScope() {
    return Object.assign(new Error('A9_SCOPE_STALE'), { code: 'A9_SCOPE_STALE' });
  }
  function sessionActiveInWorkspace(sessionId) {
    return sessions.get(sessionId)?.record.state === 'active';
  }
  /** Shared, session-bound initialization promise; failure/cancel leaves the cache untouched so a later call retries. */
  function ensureProviderContextRestoredAsync(session) {
    if (!session.providerContextRestorePending) return Promise.resolve();
    const sessionId = session.sessionId;
    const epoch = session.providerContextEpoch;
    const inFlight = session.providerContextRestoreInFlight;
    if (inFlight && inFlight.epoch === epoch && inFlight.sessionId === sessionId) return inFlight.promise;
    const signal = session.providerContextAbort;
    const entry = { epoch, sessionId, promise: null };
    entry.promise = (async () => {
      let context;
      try { context = await restoreProviderContextAsync(sessionId, signal); }
      catch (error) {
        if (epoch !== session.providerContextEpoch || !sessionActiveInWorkspace(sessionId)) throw staleProviderContextScope();
        throw error;
      }
      if (epoch !== session.providerContextEpoch || !sessionActiveInWorkspace(sessionId) || shutdownRequested) throw staleProviderContextScope();
      session.restoredContext = context;
      session.pendingConversationHistory = context.messages;
      session.providerContextRestorePending = false;
    })();
    const clear = () => { if (session.providerContextRestoreInFlight === entry) session.providerContextRestoreInFlight = null; };
    entry.promise.then(clear, clear);
    session.providerContextRestoreInFlight = entry;
    return entry.promise;
  }
  function scheduleRestoredContextRefresh(session) {
    const operation = refreshRestoredContextAsync(session);
    pendingStateOperations.add(operation);
    pendingReadOnlyRefreshes.add(operation);
    operation.then(() => { pendingStateOperations.delete(operation); pendingReadOnlyRefreshes.delete(operation); });
  }
  async function awaitProviderContextForEntry(session) {
    if (!session.providerContextRestorePending) return;
    await ensureProviderContextRestoredAsync(session);
    assertOperationScope(session.sessionId);
  }
  async function refreshRestoredContextAsync(session) {
    const sessionId = session.sessionId;
    const epoch = session.providerContextEpoch;
    try {
      const context = await restoreProviderContextAsync(sessionId, session.providerContextAbort);
      if (epoch === session.providerContextEpoch && sessionActiveInWorkspace(sessionId)) session.restoredContext = context;
    } catch (error) {
      if (epoch !== session.providerContextEpoch || !sessionActiveInWorkspace(sessionId)) return;
      session.restoredContext = { messages: [], stats: { deferred: true,
        note: `历史上下文统计暂未刷新（${error && error.code ? error.code : 'A9_CONTEXT_STATS_REFRESH_FAILED'}）。` } };
    }
  }

  function assertAvailable() {
    if (shutdownRequested || workspaceLockReleased) {
      throw Object.assign(new Error('A9_RUNTIME_SHUTDOWN: 工作区正在关闭或已关闭'), { code: 'A9_RUNTIME_SHUTDOWN' });
    }
  }
  function assertOperationScope(sessionId) {
    assertAvailable();
    if (!sessionActiveInWorkspace(sessionId)) throw Object.assign(new Error('A9_SCOPE_STALE'), { code: 'A9_SCOPE_STALE' });
  }
  function assertForegroundScope(sessionId) {
    assertAvailable();
    if (sessionId !== a9SessionId) throw Object.assign(new Error('A9_SCOPE_STALE'), { code: 'A9_SCOPE_STALE' });
  }
  // Keep the lock until admitted async state consumers have settled. Synchronous
  // calls retain their return/throw contract and do not delay an ordinary reopen.
  function trackStateOperation(operation) {
    assertAvailable();
    if (config.isTransferReserved?.()) throw Object.assign(new Error('文件配对转移正在占用此工作区，请等待完成或在源工作区停止。'), { code: 'A9_TRANSFER_BUSY' });
    const result = operation();
    if (!result || typeof result.then !== 'function') return result;
    const pending = result.then(value => { pendingStateOperations.delete(pending); return value; },
      error => { pendingStateOperations.delete(pending); throw error; });
    pendingStateOperations.add(pending);
    return pending;
  }
  function trackAsyncStateOperation(operation) {
    try { return Promise.resolve(trackStateOperation(operation)); }
    catch (error) { return Promise.reject(error); }
  }
  let managedDismissInFlight = false;
  let checkpointRecoveryDiagnostics = null;
  let checkpointRecoveryFatal = false;
  // A9-61: startup checkpoint reconciliation validates manifests cooperatively.
  // Until it settles no Turn, continuation, Undo or Diff may run (fail-closed).
  let checkpointRecoveryPending = true;
  let checkpointRecoveryReady = null;

  // ----- 按对话草稿（D-020：DPAPI Current User；失败时仅内存） -----
  function draftEncryptionAvailable() {
    try {
      return (config.vaultPlatform || process.platform) === 'win32'
        && config.safeStorage
        && typeof config.safeStorage.isEncryptionAvailable === 'function'
        && config.safeStorage.isEncryptionAvailable() === true;
    } catch (_err) {
      return false;
    }
  }

  const composer = createComposerState({
    available: draftEncryptionAvailable,
    maxText: activeComposerMaxChars,
    read: id => persistence.getConversationDraftCiphertext(id),
    write: (id, value) => persistence.setConversationDraftCiphertext(id, value),
    encrypt: value => config.safeStorage.encryptString(value).toString('base64'),
    decrypt: value => config.safeStorage.decryptString(Buffer.from(value, 'base64')),
  });
  function readDraft(sessionId) { return composer.draft(sessionId); }
  function saveDraft(text, sessionId = a9SessionId) { return composer.saveDraft(sessionId, text); }
  function pauseQueue(error = null, session = activeSession()) {
    session.queueEpoch += 1;
    session.queueScheduled = false;
    composer.pause(session.sessionId, error);
  }
  function pauseAllQueues(error = null) {
    for (const session of sessions.values()) pauseQueue(error, session);
  }
  function queueReady(session = activeSession()) {
    const mode = effectiveModeOf(session);
    if (!['full_access', 'read_only'].includes(mode)) return false;
    if (providerConfigurationInFlight || config.isProviderConfiguring?.()
      || shutdownRequested || session.queueClosed || workspaceLockReleased || !lockHeld || checkpointRecoveryPending || session.activeController
      || session.currentPendingApproval || session.currentPendingQuestion || managedAuditFailure || session.auditFailureBlock
      || shellConfigurationInFlight || !providerConfig || !providerProbe || providerProbe.classification !== 'tool_calling') {
      return false;
    }
    if (config.isTransferReserved?.() || workspaceMutation?.sessionId === session.sessionId) return false;
    if (mode === 'full_access' && workspaceWriteSlotHolder(session.sessionId)) return false;
    return true;
  }
  function scheduleQueue(session = activeSession()) {
    if (session.queueScheduled || !queueReady(session)) return;
    const sessionId = session.sessionId;
    const queue = composer.snapshot(sessionId);
    if (queue.paused || !queue.items.length) return;
    const limit = activeComposerMaxChars();
    if (queue.items[0].text.length > limit) {
      pauseQueue({
        code: 'A9_PROMPT_TOO_LONG',
        message: `队列首条消息长度超过当前上限（${limit} 字符），已暂停；请调高设置或移除该项。`,
      }, session);
      return;
    }
    session.queueScheduled = true;
    const epoch = session.queueEpoch;
    setImmediate(async () => {
      try {
        if (epoch !== session.queueEpoch || !sessionActiveInWorkspace(sessionId)) return;
        session.queueScheduled = false;
        if (!queueReady(session)) { pauseQueue(null, session); return; }
        const item = composer.take(sessionId);
        if (!item) return;
        // Automatic dispatch consumes only the queued item, never the draft.
        await finishQueueOperation(trackAsyncStateOperation(() => submitTurn(session, item.text, { preserveDraft: true })), session);
      } catch (_error) {
        pauseQueue({ code: 'A9_QUEUE_DISPATCH_FAILED', message: '队列调度失败，已暂停。请核对任务记录后继续。' }, session);
      }
    });
  }

  async function finishQueueOperation(request, session) {
    let response;
    try {
      response = await request;
      const outcome = response && response.result && response.result.outcome;
      if (response && response.ok === true && ['completed', 'completed_with_warnings'].includes(outcome)) scheduleQueue(session);
      else if (!['needs_approval', 'needs_input'].includes(outcome)) pauseQueue(null, session);
      return response;
    } catch (error) {
      pauseQueue(null, session);
      return { ok: false, error: presentError(error) };
    }
  }
  function updateQueue(input) {
    const session = activeSession();
    try {
      if (!input || input.conversationId !== session.sessionId) throw new Error('A9_QUEUE_CONVERSATION_MISMATCH');
      if (session.queueClosed || !lockHeld || workspaceLockReleased || managedAuditFailure || session.auditFailureBlock) throw new Error('A9_QUEUE_UNAVAILABLE');
      if (input.operation === 'add') {
        if (!session.activeController || session.agentStatus !== 'running' || session.currentPendingApproval || session.currentPendingQuestion) throw new Error('A9_QUEUE_REQUIRES_RUNNING_TURN');
        composer.add(session.sessionId, crypto.randomBytes(12).toString('hex'), input.text);
      } else if (input.operation === 'remove') composer.remove(session.sessionId, input.itemId);
      else if (input.operation === 'pause') pauseQueue(null, session);
      else if (input.operation === 'resume') {
        const mode = effectiveModeOf(session);
        if (mode !== 'read_only') {
          const holder = workspaceWriteSlotHolder(session.sessionId);
          if (holder || config.isTransferReserved?.()) {
            const message = '同目录另一对话正在执行写入任务或持有后台进程，完成后才能继续写入队列。';
            pauseQueue({ code: 'A9_WRITE_SLOT_BUSY', message }, session);
            return { ok: false, error: { code: 'A9_WRITE_SLOT_BUSY', message }, queue: composer.snapshot(session.sessionId) };
          }
        }
        if (!queueReady(session) && !session.activeController) throw new Error('A9_QUEUE_UNAVAILABLE');
        const currentQueue = composer.snapshot(session.sessionId);
        const limit = activeComposerMaxChars();
        if (currentQueue.items[0] && currentQueue.items[0].text.length > limit) {
          const message = `队列首条消息长度超过当前上限（${limit} 字符），已暂停；请调高设置或移除该项。`;
          pauseQueue({ code: 'A9_PROMPT_TOO_LONG', message }, session);
          return { ok: false, error: { code: 'A9_PROMPT_TOO_LONG', message }, queue: composer.snapshot(session.sessionId) };
        }
        composer.resume(session.sessionId); scheduleQueue(session);
      } else throw new Error('A9_QUEUE_OPERATION_INVALID');
      return { ok: true, queue: composer.snapshot(session.sessionId) };
    } catch (error) {
      const code = /^A9_QUEUE_[A-Z_]+$/.test(error.message) ? error.message : 'A9_QUEUE_FAILED';
      return { ok: false, error: { code, message: code === 'A9_QUEUE_TEXT_INVALID' ? '队列内容不能为空且不能超过当前输入框上限。' : '队列更新失败，内容未发送。' } };
    }
  }

  // ----- Provider（R4：非秘密配置版本化持久化；秘密仅 DPAPI；未配置即拒绝执行） -----
  const PROVIDER_CONFIG_SCHEMA_VERSION = 1;
  const DEFAULT_CONTEXT_BUDGET_CHARS = 400_000;
  const DEFAULT_COMPOSER_MAX_CHARS = 128_000;
  const providerConfigPath = path.join(dataRoot, 'a9-provider-config.v1.json');
  function activeComposerMaxChars() {
    return providerConfig?.composerMaxChars ?? DEFAULT_COMPOSER_MAX_CHARS;
  }

  // DPAPI 不可用时降级为仅内存（vault 构造抛错 → 捕获），不另造明文凭据文件。
  let apiKeySource = 'none'; // 'dpapi' | 'memory' | 'none'
  function createVaultFor(slot) {
    try {
      return createDpapiCredentialVault({
        safeStorage: config.safeStorage,
        // vaultPlatform 仅供开发/测试用 fake safeStorage 验证 DPAPI 合同；
        // 生产路径保持 process.platform（真实 DPAPI 仅 Windows）。
        platform: config.vaultPlatform || process.platform,
        userDataPath: path.join(dataRoot, slot),
      });
    } catch (_err) {
      return null;
    }
  }
  const apiKeyVault = createVaultFor('a9-vault-apikey');
  const secretsVault = createVaultFor('a9-vault-secrets');

  let providerConfig = null;       // 非秘密配置（可持久化）
  let memoryApiKey = null;         // DPAPI 不可用/未记住时仅内存
  let memorySecrets = null;        // header 值/代理密码（仅内存）
  let providerProbe = null;        // { classification, checkedAt, latencyMs, error? }
  let providerDiagnostics = null;  // fail-closed 诊断（不删除证据）
  let contextBudgetDiagnostics = null;
  let provider = null;
  let providerConfigurationInFlight = false;
  const knownSecrets = new Set();  // 仅内存；保留本进程见过的旧值用于切换后继续脱敏。
  let knownSecretGeneration = 0;
  // A9-38：代理 Basic 认证发送 base64(用户名:密码)，其编码不含密码单值的任何编码变体。
  // 仅内存保留本进程见过的组合，与 knownSecrets 同生命周期；不写盘。
  const knownBasicCredentials = new Set();

  function rememberSecret(value) {
    if (typeof value === 'string' && value.length > 0 && !knownSecrets.has(value)) {
      knownSecrets.add(value);
      knownSecretGeneration += 1;
    }
  }

  function rememberBasicCredential(username, password) {
    if (typeof username === 'string' && username.length > 0 && typeof password === 'string' && password.length > 0) {
      const composite = `${username}:${password}`;
      if (!knownBasicCredentials.has(composite)) {
        knownBasicCredentials.add(composite);
        knownSecretGeneration += 1;
      }
    }
  }

  function hasSecretMaterial(secrets) {
    return Boolean(secrets) && (
      Boolean(secrets.proxyPassword) ||
      Boolean(secrets.headerValues && Object.keys(secrets.headerValues).length > 0)
    );
  }

  function knownSecretValues() {
    return Array.from(new Set([memoryApiKey, memorySecrets && memorySecrets.proxyPassword,
      ...(memorySecrets && memorySecrets.headerValues ? Object.values(memorySecrets.headerValues) : []),
      ...knownSecrets]));
  }

  // Composites first: a single value's encoding must not split a longer composite match.
  function knownSecretMaterial() {
    return [...knownBasicCredentials, ...knownSecretValues()];
  }

  // 网关以 btoa 生成代理头：组合含 U+0080～U+00FF 且无更高码位时，头部是 Latin-1 字节的 base64。
  function latin1CompositeBase64(composite) {
    if (!/[\u0080-\u00ff]/.test(composite) || /[^\u0000-\u00ff]/.test(composite)) return null;
    return Buffer.from(composite, 'latin1').toString('base64');
  }

  // Shell 环境覆盖与 Runner 只按 UTF-8 计算编码，Latin-1 组合以去 padding 的原文形式交给它们匹配。
  function environmentSensitiveValues() {
    const values = [...knownBasicCredentials, ...knownSecrets];
    for (const composite of knownBasicCredentials) {
      const latin1 = latin1CompositeBase64(composite);
      if (latin1) {
        const unpadded = latin1.replace(/=+$/g, '');
        values.push(unpadded, unpadded.replace(/\+/g, '-').replace(/\//g, '_'));
      }
    }
    return values;
  }

  function redactKnownSecrets(text) {
    let out = String(text);
    const secrets = knownSecretMaterial();
    for (const secret of secrets) {
      if (typeof secret !== 'string' || secret.length === 0) continue;
      const base64Forms = [Buffer.from(secret, 'utf8').toString('base64')];
      const latin1 = knownBasicCredentials.has(secret) ? latin1CompositeBase64(secret) : null;
      if (latin1) base64Forms.push(latin1);
      const percent = encodeURIComponent(secret);
      const baseEncodings = base64Forms.flatMap((base64) => {
        const base64url = base64.replace(/\+/g, '-').replace(/\//g, '_');
        return [base64, base64.replace(/=+$/g, ''), base64url, base64url.replace(/=+$/g, '')];
      });
      const encodedBaseVariants = baseEncodings.flatMap((value) => {
        const encoded = encodeURIComponent(value);
        return [encoded, encoded.toLowerCase(), encoded.toUpperCase(), encoded.replace(/%20/gi, '+')];
      });
      const variants = [secret, ...baseEncodings, percent, percent.toLowerCase(), percent.toUpperCase(),
        percent.replace(/%20/gi, '+'), percent.toLowerCase().replace(/%20/g, '+'),
        percent.toUpperCase().replace(/%20/g, '+'), ...encodedBaseVariants];
      for (const variant of variants) {
        if (variant && variant !== '***redacted***') out = out.split(variant).join('***redacted***');
      }
      // Percent-escape hex digits are case-insensitive and form encoding may
      // spell spaces as '+'. Match those equivalent encodings without making
      // the unescaped secret itself case-insensitive.
      for (const source of [secret, ...baseEncodings]) {
        try { out = out.replace(percentEquivalentRegex(source), '***redacted***'); } catch (_err) { /* exact variants already applied */ }
      }
    }
    return out;
  }

  function redactSecrets(text) {
    let out = redactKnownSecrets(text);
    out = redactUrlUserinfo(out);
    // A9-38：Basic、NTLM 等单令牌方案连同凭据整体替换；方案名按 RFC 7235 token（首字符同为 tchar），
    // 方案名后只跨空格/制表符，不吞下一行。
    out = out.replace(/(authorization\s*[:=]\s*)(?:bearer\s+|[a-z0-9!#$%&'*+.^_`|~-]+[ \t]+(?=[^\s,;]))?[^\s,;]+/gi, '$1***redacted***');
    return out;
  }

  // Checkpoints preserve original bytes. Projection heuristics also redact code
  // variables and documentation examples, so only known credential values can
  // prove a secret here. Keep the conservative heuristics on logs/projections.
  function containsSensitiveCheckpointData(value) {
    if (!Buffer.isBuffer(value)) {
      const text = String(value);
      return redactKnownSecrets(text) !== text;
    }
    const decoded = [value.toString('utf8'), value.toString('utf16le')];
    try { decoded.push(new TextDecoder('gbk', { fatal: true }).decode(value)); } catch (_err) { /* binary/unsupported */ }
    return decoded.some((text) => redactKnownSecrets(text) !== text);
  }

  // Project instructions are sent to the Provider, so retain the conservative
  // pre-A9-37 gate, including decoding and unregistered credential heuristics.
  function containsSensitiveProjectInstructionData(value) {
    if (!Buffer.isBuffer(value)) {
      const text = String(value);
      return redactSecrets(text) !== text;
    }
    const decoded = [value.toString('utf8'), value.toString('utf16le')];
    try { decoded.push(new TextDecoder('gbk', { fatal: true }).decode(value)); } catch (_err) { /* binary/unsupported */ }
    return decoded.some((text) => redactSecrets(text) !== text);
  }

  const SENSITIVE_FIELD = /(?:authorization|api[-_]?key|password|secret|access[-_]?token|refresh[-_]?token)/i;
  function redactForProjection(value, key, seen) {
    if (value === null || value === undefined) return value;
    if (SENSITIVE_FIELD.test(String(key || ''))) return '***redacted***';
    if (typeof value === 'string') return redactSecrets(value);
    if (typeof value !== 'object') return value;
    const visited = seen || new WeakSet();
    if (visited.has(value)) return '[Circular]';
    visited.add(value);
    if (Array.isArray(value)) return value.map((item) => redactForProjection(item, '', visited));
    const output = {};
    for (const [field, item] of Object.entries(value)) {
      output[field] = redactForProjection(item, field, visited);
    }
    return output;
  }

  function redactApproval(approval) {
    if (!approval) return approval;
    return {
      ...approval,
      summary: redactSecrets(approval.summary || ''),
      args: redactForProjection(approval.args),
      ...(approval.gitBinding ? { gitBinding: redactForProjection(approval.gitBinding) } : {}),
      ...(approval.officeSelection ? { officeSelection: redactForProjection(approval.officeSelection) } : {}),
    };
  }

  function readPersistedProviderConfig() {
    try {
      if (!fs.existsSync(providerConfigPath)) return null;
      const doc = JSON.parse(fs.readFileSync(providerConfigPath, 'utf8'));
      if (!doc || doc.schemaVersion !== PROVIDER_CONFIG_SCHEMA_VERSION) {
        providerDiagnostics = { code: 'A9_PROVIDER_CONFIG_SCHEMA_MISMATCH', detail: `schemaVersion=${doc && doc.schemaVersion}` };
        return null;
      }
      if (doc.allowInsecureTLS === true) {
        const error = new Error('A9_PROVIDER_INSECURE_TLS_FORBIDDEN: TLS certificate verification cannot be disabled');
        error.code = 'A9_PROVIDER_INSECURE_TLS_FORBIDDEN';
        throw error;
      }
      doc.baseUrl = validateProviderBaseUrl(doc.baseUrl);
      if (doc.imageInputEnabled !== undefined && typeof doc.imageInputEnabled !== 'boolean') {
        throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: imageInputEnabled'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
      }
      if (typeof doc.model !== 'string' || doc.model.trim().length === 0 ||
          !Array.isArray(doc.customHeaderNames || []) ||
          (doc.customHeaderNames || []).some((name) => typeof name !== 'string' || !name.trim() || /[\r\n]/.test(name)) ||
          (doc.caBundle !== undefined && typeof doc.caBundle !== 'string')) {
        throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: 已保存的 Provider 非秘密字段无效'), {
          code: 'A9_PROVIDER_CONFIG_INVALID',
        });
      }
      if (doc.proxy !== undefined) {
        const proxy = doc.proxy;
        if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy) ||
            typeof proxy.host !== 'string' || !proxy.host.trim() ||
            !Number.isSafeInteger(Number(proxy.port)) || Number(proxy.port) < 1 || Number(proxy.port) > 65535 ||
            (proxy.protocol !== undefined && typeof proxy.protocol !== 'string') ||
            (proxy.username !== undefined && typeof proxy.username !== 'string')) {
          throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: 已保存的 proxy 非秘密字段无效'), {
            code: 'A9_PROVIDER_CONFIG_INVALID',
          });
        }
        // Never carry unknown persisted keys (for example a plaintext password)
        // into Provider state or the Renderer snapshot.
        doc.proxy = {
          host: proxy.host.trim(),
          port: Number(proxy.port),
          ...(proxy.protocol ? { protocol: proxy.protocol } : {}),
          ...(proxy.username !== undefined ? { username: proxy.username } : {}),
        };
      }
      if (doc.contextBudgetChars !== undefined && (!Number.isSafeInteger(doc.contextBudgetChars)
        || doc.contextBudgetChars < 16_000 || doc.contextBudgetChars > 1_000_000)) {
        contextBudgetDiagnostics = { code: 'A9_CONTEXT_BUDGET_INVALID', detail: `已保存的上下文预算无效，使用默认 ${DEFAULT_CONTEXT_BUDGET_CHARS} 字符` };
        doc.contextBudgetChars = DEFAULT_CONTEXT_BUDGET_CHARS;
      }
      if (doc.composerMaxChars !== undefined && (!Number.isSafeInteger(doc.composerMaxChars)
        || doc.composerMaxChars < 1_000 || doc.composerMaxChars > 1_000_000)) doc.composerMaxChars = 128_000;
      if (doc.thinkingEnabled !== undefined && typeof doc.thinkingEnabled !== 'boolean') throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: thinkingEnabled'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
      if (doc.reasoningEffort !== undefined && !['low', 'medium', 'high'].includes(doc.reasoningEffort)) throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: reasoningEffort'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
      return doc;
    } catch (err) {
      providerDiagnostics = {
        code: err && err.code ? err.code : 'A9_PROVIDER_CONFIG_UNPARSABLE',
        detail: redactSecrets(err && err.message ? err.message : String(err)),
      };
      return null;
    }
  }

  function writePersistedProviderConfig(doc) {
    const tmp = `${providerConfigPath}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(path.dirname(providerConfigPath), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, providerConfigPath);
  }

  /** 加载已保存的秘密：DPAPI 优先；解密失败 fail-closed（保留诊断证据，不删除）。 */
  function loadPersistedSecrets() {
    let apiKey = null;
    let secrets = null;
    if (apiKeyVault && apiKeyVault.getStatus().saved) {
      try {
        apiKey = apiKeyVault.loadApiKey();
      } catch (err) {
        providerDiagnostics = { code: err && err.code ? err.code : 'A9_PROVIDER_SECRET_LOAD_FAILED', detail: redactSecrets(err.message) };
      }
    }
    if (secretsVault && secretsVault.getStatus().saved) {
      try {
        secrets = JSON.parse(secretsVault.loadApiKey());
      } catch (err) {
        providerDiagnostics = providerDiagnostics || { code: err && err.code ? err.code : 'A9_PROVIDER_SECRET_LOAD_FAILED', detail: redactSecrets(err.message) };
      }
    }
    return { apiKey, secrets };
  }

  function buildProviderInstance(probeMode) {
    const headerValues = (memorySecrets && memorySecrets.headerValues) || {};
    const headers = {};
    for (const name of providerConfig.customHeaderNames || []) {
      if (typeof headerValues[name] === 'string' && headerValues[name]) headers[name] = headerValues[name];
    }
    const proxy = providerConfig.proxy
      ? {
        host: providerConfig.proxy.host,
        port: providerConfig.proxy.port,
        ...(providerConfig.proxy.protocol ? { protocol: providerConfig.proxy.protocol } : {}),
        ...(providerConfig.proxy.username ? { auth: { username: providerConfig.proxy.username, password: (memorySecrets && memorySecrets.proxyPassword) || '' } } : {}),
      }
      : undefined;
    const instance = new modules.gateway.OpenAICompatibleProvider({
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      ...(memoryApiKey ? { apiKey: memoryApiKey } : {}),
      ...(Object.keys(headers).length > 0 ? { customHeaders: headers } : {}),
      ...(providerConfig.caBundle ? { tlsConfig: { caBundle: providerConfig.caBundle, verifyCertificate: true } } : {}),
      ...(providerConfig.thinkingEnabled !== undefined ? { thinkingEnabled: providerConfig.thinkingEnabled } : {}),
      ...(providerConfig.reasoningEffort ? { reasoningEffort: providerConfig.reasoningEffort } : {}),
      ...(proxy ? { proxyConfig: proxy } : {}),
      ...(probeMode ? {
        // 探测使用短超时/低重试：不可达服务快速分类，不阻塞保存流程。
        timeoutMs: 5_000,
        totalTimeoutMs: 45_000,
        noDataTimeoutMs: 30_000,
        retryConfig: { maxRetries: 1, initialDelayMs: 200, maxDelayMs: 500, backoffMultiplier: 2 },
      } : {}),
    });
    return config.wrapProvider ? config.wrapProvider(instance) : instance;
  }

  function rebuildProvider() {
    if (!providerConfig) { provider = null; return; }
    for (const session of sessions.values()) session.loop = null;
    provider = buildProviderInstance(false);
  }

  // 启动时恢复：非秘密配置 + DPAPI 秘密（失败 fail-closed 进入诊断，不覆盖）。
  (function restoreProviderConfig() {
    const doc = readPersistedProviderConfig();
    if (!doc) return;
    providerConfig = {
      baseUrl: doc.baseUrl,
      model: doc.model,
      imageInputEnabled: doc.imageInputEnabled === true,
      customHeaderNames: doc.customHeaderNames || [],
      contextBudgetChars: doc.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS,
      composerMaxChars: doc.composerMaxChars ?? 128_000,
      ...(doc.thinkingEnabled !== undefined ? { thinkingEnabled: doc.thinkingEnabled } : {}),
      ...(doc.reasoningEffort ? { reasoningEffort: doc.reasoningEffort } : {}),
      ...(doc.caBundle ? { caBundle: doc.caBundle } : {}),
      ...(doc.proxy ? { proxy: doc.proxy } : {}),
      keyRemembered: doc.keyRemembered === true,
    };
    providerProbe = doc.probe || null;
    const loaded = loadPersistedSecrets();
    memoryApiKey = loaded.apiKey;
    memorySecrets = loaded.secrets;
    rememberSecret(memoryApiKey);
    if (memorySecrets) {
      rememberSecret(memorySecrets.proxyPassword);
      rememberBasicCredential(providerConfig.proxy && providerConfig.proxy.username, memorySecrets.proxyPassword);
      Object.values(memorySecrets.headerValues || {}).forEach(rememberSecret);
    }
    const restoredSecret = Boolean(memoryApiKey) || hasSecretMaterial(memorySecrets);
    apiKeySource = restoredSecret ? 'dpapi' : 'none';
    if (providerConfig.keyRemembered && !restoredSecret && !providerDiagnostics) {
      providerDiagnostics = { code: 'A9_PROVIDER_KEY_NOT_RESTORED', detail: '标记为已记住但 DPAPI 秘密未恢复（可能已被清除）' };
    }
    rebuildProvider();
  })();
  getSessionState(a9SessionId, initialConversation);

  // ----- Agent Loop 状态 -----
  const MAX_TIMELINE = 500;
  // A9-19 P02 / ADR-0135：运行中模型输出的内存预览。只记录当前步在累积缓冲中的起点；
  // 预览文本在读取快照时按需脱敏并保留尾部，不进入事件、SQLite 或日志。
  const LIVE_PREVIEW_MIN_HOLD_BACK = 64;
  const LIVE_PREVIEW_MAX_CHARS = 8 * 1024;

  /** 保留长度覆盖所有已知秘密及其编码变体，避免跨 chunk 的秘密前缀先于完整匹配出现。 */
  function livePreviewHoldBack() {
    let longest = LIVE_PREVIEW_MIN_HOLD_BACK;
    for (const secret of knownSecretMaterial()) {
      if (typeof secret !== 'string' || secret.length === 0) continue;
      const base64 = Buffer.from(secret, 'utf8').toString('base64');
      longest = Math.max(longest, secret.length, base64.length,
        encodeURIComponent(secret).length, encodeURIComponent(base64).length);
    }
    return longest;
  }

  function markLivePreviewBoundary(session, turnId) {
    const pending = session.pendingModelChunks.get(turnId);
    session.liveModelPreview = { turnId, base: pending ? pending.content.length : 0 };
  }

  function computeLiveModelPreview(session) {
    if (!session.liveModelPreview || !session.activeController) return null;
    const pending = session.pendingModelChunks.get(session.liveModelPreview.turnId);
    if (!pending) return null;
    const raw = pending.content.slice(session.liveModelPreview.base);
    if (!raw) return null;
    const redacted = redactSecrets(raw);
    const holdBack = livePreviewHoldBack();
    let visible = redacted.length > holdBack ? redacted.slice(0, redacted.length - holdBack) : '';
    if (visible.length > LIVE_PREVIEW_MAX_CHARS) visible = `…${visible.slice(-LIVE_PREVIEW_MAX_CHARS)}`;
    return { turnId: session.liveModelPreview.turnId, text: visible, updatedAt: pending.timestamp };
  }

  // 独立于 loop 的工作区服务：撤销/Diff/Git 是状态操作，不需要 Provider。
  const workspaceServiceOptions = {
    containsSensitiveData: containsSensitiveCheckpointData,
    containsSensitiveFeedbackData: containsSensitiveProjectInstructionData,
  };
  const sharedWorkspaceService = createWorkspaceService(workspaceServiceOptions);
  const standaloneWorkspaceService = guardedWorkspaceService(sharedWorkspaceService);
  function workspaceServiceForSession(session) {
    if (!session.workspaceService) {
      // Read baselines authorize later writes in the same conversation only.
      // The workspace's checkpoint index and write slot are shared.
      session.workspaceService = guardedWorkspaceService(createWorkspaceService({
        ...workspaceServiceOptions,
        sharedCheckpointManager: sharedWorkspaceService.getCheckpointManager(),
      }), session.sessionId);
    }
    return session.workspaceService;
  }
  async function reconcileStartupCheckpoints(candidateTurnIds) {
    const checkpointManager = standaloneWorkspaceService.getCheckpointManager();
    // Only Turns this workspace left interrupted without a final checkpoint row
    // need their manifest now (A9-21 M1). Other history is validated when diff or
    // undo loads it, so startup cost no longer grows with the whole history, and
    // manifests SQLite does not know about stay untouched with undo unavailable.
    const validTurnIds = [];
    const rejectedTurns = [];
    // Invalid or pre-binding v4 manifests remain immutable evidence and their
    // undo stays disabled, but one legacy Turn must not globally brick new work.
    for (const turnId of candidateTurnIds) {
      let loaded;
      try {
        // A9-61: full validation in yielded slices; the cache is filled only after it passed.
        loaded = await checkpointManager.loadCheckpointAsync(turnId);
      } catch (error) {
        rejectedTurns.push({
          turnId,
          status: 'quarantined',
          detail: redactSecrets(error && error.message ? error.message : String(error)).slice(0, 300),
        });
        continue;
      }
      if (!loaded) {
        // A missing manifest must not be reported as recovered from the workspace.
        rejectedTurns.push({
          turnId,
          status: 'missing',
          detail: 'A9_CHECKPOINT_MANIFEST_MISSING: 中断 Turn 缺少持久化清单，自动 undo 不可用',
        });
        continue;
      }
      validTurnIds.push(turnId);
    }
    persistence.reconcileInterruptedWorkspaceCheckpoints(
      canonicalWorkspace,
      validTurnIds,
    );
    if (rejectedTurns.length > 0) {
      checkpointRecoveryDiagnostics = {
        code: 'A9_CHECKPOINT_TURNS_QUARANTINED',
        detail: `${rejectedTurns.length} 个缺失/损坏 checkpoint 已禁止自动 undo；新任务仍可继续`,
        rejectedTurns,
      };
    }
  }
  const failStartupCheckpointRecovery = (err) => {
    checkpointRecoveryFatal = true;
    checkpointRecoveryDiagnostics = {
      code: 'A9_CHECKPOINT_RECONCILIATION_FAILED',
      detail: redactSecrets(err && err.message ? err.message : String(err)),
    };
  };
  let startupCandidateTurnIds = null;
  try {
    startupCandidateTurnIds = persistence.findInterruptedWorkspaceTurnsNeedingCheckpoint(canonicalWorkspace);
  } catch (err) {
    failStartupCheckpointRecovery(err);
  }
  if (!startupCandidateTurnIds || startupCandidateTurnIds.length === 0) {
    // Nothing to validate: keep the former synchronous startup timing.
    try {
      if (startupCandidateTurnIds) persistence.reconcileInterruptedWorkspaceCheckpoints(canonicalWorkspace, []);
    } catch (err) {
      failStartupCheckpointRecovery(err);
    }
    checkpointRecoveryPending = false;
    checkpointRecoveryReady = Promise.resolve();
  } else {
    checkpointRecoveryReady = (async () => {
      try {
        await reconcileStartupCheckpoints(startupCandidateTurnIds);
      } catch (err) {
        failStartupCheckpointRecovery(err);
      } finally {
        checkpointRecoveryPending = false;
      }
    })();
  }
  /** Resolves (never rejects) once startup checkpoint reconciliation settled. */
  function whenCheckpointRecoveryReady() {
    return checkpointRecoveryReady;
  }

  // ----- 用户显式 Shell / 工作区环境覆盖（ADR-0101） -----
  // 该入口只由版本化 Renderer 设置动作触发；模型工具参数不能提供 path/kind/env。
  // 环境值只存在于专用非秘密配置文件和执行请求内，不进入 snapshot/event/SQLite。
  let shellConfigDiagnostics = null;
  let shellConfigurationInFlight = false;

  function normalizeShellOptions(input, allowAutomatic) {
    const values = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const kind = typeof values.kind === 'string' ? values.kind.trim().toLowerCase() : '';
    const envOverlay = modules.runner.validateTrustedShellEnvironmentOverlay(
      values.envOverlay && typeof values.envOverlay === 'object' && !Array.isArray(values.envOverlay)
        ? values.envOverlay
        : {},
      environmentSensitiveValues(),
    );
    if (allowAutomatic && (kind === '' || kind === 'automatic')) {
      if ((values.path && String(values.path).trim()) || (values.version && String(values.version).trim())) {
        throw Object.assign(new Error('A9_SHELL_CONFIG_INVALID: Shell 版本只能由文件测量，不能由用户设置'), {
          code: 'A9_SHELL_CONFIG_INVALID',
        });
      }
      return Object.keys(envOverlay).length > 0 ? { envOverlay } : {};
    }
    if (!['powershell', 'cmd', 'bash'].includes(kind)) {
      throw Object.assign(new Error('A9_SHELL_CONFIG_INVALID: kind 必须是 powershell、cmd 或 bash'), {
        code: 'A9_SHELL_CONFIG_INVALID',
      });
    }
    const requestedPath = typeof values.path === 'string' ? values.path.trim() : '';
    const isAbsolute = process.platform === 'win32'
      ? path.win32.isAbsolute(requestedPath)
      : path.isAbsolute(requestedPath);
    if (!requestedPath || !isAbsolute) {
      throw Object.assign(new Error('A9_SHELL_CONFIG_INVALID: 显式 Shell 必须使用绝对路径'), {
        code: 'A9_SHELL_CONFIG_INVALID',
      });
    }
    let canonicalPath;
    let currentIdentity;
    try {
      canonicalPath = fs.realpathSync.native(requestedPath);
      currentIdentity = modules.runner.resolveShellFileIdentity(canonicalPath);
    } catch (_error) {
      throw Object.assign(new Error('A9_SHELL_CONFIG_INVALID: 显式 Shell 路径不存在或无法读取'), {
        code: 'A9_SHELL_CONFIG_INVALID',
      });
    }
    if (values.identity !== undefined) {
      const identity = values.identity;
      if (!identity || typeof identity !== 'object' || Array.isArray(identity)
        || typeof identity.canonicalPath !== 'string' || typeof identity.sha256 !== 'string'
        || typeof identity.fileId !== 'string' || typeof identity.version !== 'string'
        || !/^[a-f0-9]{64}$/i.test(identity.sha256)
        || !modules.runner.sameShellFileIdentity(identity, currentIdentity)) {
        throw Object.assign(new Error('A9_SHELL_IDENTITY_CHANGED: 已保存的 Shell 文件身份发生变化；必须由用户重新选择'), {
          code: 'A9_SHELL_IDENTITY_CHANGED',
        });
      }
    }
    if (values.version !== undefined && String(values.version).trim() !== ''
      && (!values.identity || String(values.version).trim() !== currentIdentity.version)) {
      throw Object.assign(new Error('A9_SHELL_CONFIG_INVALID: Shell 版本只能由文件测量，不能由用户设置'), {
        code: 'A9_SHELL_CONFIG_INVALID',
      });
    }
    return {
      kind,
      path: canonicalPath,
      version: currentIdentity.version,
      identity: currentIdentity,
      envOverlay,
    };
  }

  function readShellConfigDocument() {
    if (!fs.existsSync(shellConfigPath)) return { schemaVersion: 3, workspaces: {} };
    const doc = JSON.parse(fs.readFileSync(shellConfigPath, 'utf8'));
    if (!doc || ![2, 3].includes(doc.schemaVersion) || !doc.workspaces || typeof doc.workspaces !== 'object'
      || Array.isArray(doc.workspaces)) {
      throw Object.assign(new Error('A9_SHELL_CONFIG_SCHEMA_MISMATCH'), { code: 'A9_SHELL_CONFIG_SCHEMA_MISMATCH' });
    }
    let changed = doc.schemaVersion !== 3;
    doc.schemaVersion = 3;
    // Recheck every workspace before preserving any old bytes in a new file.
    // Drop the whole invalid overlay and persist a fail-closed marker, so a
    // later Provider rotation/restart cannot silently revive it.
    for (const entry of Object.values(doc.workspaces)) {
      if (!entry || typeof entry !== 'object') continue;
      try {
        modules.runner.validateTrustedShellEnvironmentOverlay(entry.envOverlay || {}, environmentSensitiveValues());
      } catch (_error) {
        delete entry.envOverlay;
        entry.environmentRejected = true;
        changed = true;
      }
    }
    if (changed) writeShellConfigDocument(doc);
    return doc;
  }

  function readPersistedShellOptions() {
    try {
      const entry = readShellConfigDocument().workspaces[shellWorkspaceKey];
      if (!entry) return {};
      if (entry.environmentRejected === true) {
        throw Object.assign(new Error('A9_ENV_OVERLAY_REJECTED'), { code: 'A9_ENV_OVERLAY_REJECTED' });
      }
      if (entry.workspace !== canonicalWorkspace) {
        throw Object.assign(new Error('A9_SHELL_CONFIG_WORKSPACE_MISMATCH'), { code: 'A9_SHELL_CONFIG_WORKSPACE_MISMATCH' });
      }
      return normalizeShellOptions(entry, true);
    } catch (error) {
      shellConfigDiagnostics = {
        code: error && error.code ? error.code : 'A9_SHELL_CONFIG_UNPARSABLE',
        detail: '已保存的 Shell 设置无效；在用户重新保存设置前禁止 Shell 执行。',
      };
      return null;
    }
  }

  function writePersistedShellOptions(next) {
    let doc;
    try {
      doc = readShellConfigDocument();
    } catch (error) {
      // Only an explicit user Apply reaches this path. A malformed settings
      // document cannot be merged safely, so replace it atomically with the
      // newly selected current-workspace setting rather than staying bricked.
      if (error && error.code === 'A9_SHELL_CONFIG_WRITE_FAILED') throw error;
      doc = { schemaVersion: 3, workspaces: {} };
    }
    if (Object.keys(next).length === 0) delete doc.workspaces[shellWorkspaceKey];
    else doc.workspaces[shellWorkspaceKey] = { workspace: canonicalWorkspace, ...next };
    writeShellConfigDocument(doc);
  }

  function writeShellConfigDocument(doc) {
    const temporary = `${shellConfigPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.mkdirSync(path.dirname(shellConfigPath), { recursive: true });
      fs.writeFileSync(temporary, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      fs.renameSync(temporary, shellConfigPath);
    } catch (_error) {
      throw Object.assign(new Error('A9_SHELL_CONFIG_WRITE_FAILED: 未确认旧设置已安全替换；Shell 仍须重新设置'), {
        code: 'A9_SHELL_CONFIG_WRITE_FAILED',
      });
    }
  }

  let shellOptions = config.shellOptions
    ? normalizeShellOptions(config.shellOptions, true)
    : readPersistedShellOptions();
  let automaticShellSelection = null;

  function selectAutomaticShell() {
    if (!automaticShellSelection) {
      automaticShellSelection = modules.runner.selectShell({ sensitiveValues: environmentSensitiveValues() });
    }
    return automaticShellSelection;
  }

  function revalidateShellEnvironments() {
    try {
      const entry = readShellConfigDocument().workspaces[shellWorkspaceKey];
      if (entry && entry.environmentRejected === true) throw new Error('A9_ENV_OVERLAY_REJECTED');
      modules.runner.validateTrustedShellEnvironmentOverlay(
        (shellOptions && shellOptions.envOverlay) || {}, environmentSensitiveValues(),
      );
    } catch (error) {
      shellOptions = null;
      const writeFailed = error && error.code === 'A9_SHELL_CONFIG_WRITE_FAILED';
      shellConfigDiagnostics = {
        code: writeFailed ? 'A9_SHELL_CONFIG_WRITE_FAILED' : 'A9_ENV_OVERLAY_REJECTED',
        detail: writeFailed
          ? '未确认磁盘旧设置已清除；请修复写入权限并重新保存，Shell 执行保持禁止。'
          : 'Shell 环境设置未通过秘密/控制项复验；必须由用户重新保存设置。',
      };
      // Do not accept a credential change while persisted settings cannot be
      // safely revalidated. No variable name/value is included in the error.
      throw Object.assign(new Error(shellConfigDiagnostics.code), { code: shellConfigDiagnostics.code });
    }
  }

  function shellSnapshot() {
    if (shellConfigDiagnostics || shellOptions === null) {
      return { source: 'invalid_saved_setting', available: false, diagnostics: shellConfigDiagnostics };
    }
    if (shellOptions && shellOptions.path) {
      return {
        source: 'workspace_explicit',
        available: true,
        kind: shellOptions.kind,
        path: shellOptions.path,
        version: shellOptions.version,
        envKeys: Object.keys(shellOptions.envOverlay || {}).sort(),
      };
    }
    const selected = selectAutomaticShell();
    return {
      source: 'automatic',
      available: true,
      ...selected,
      envKeys: Object.keys((shellOptions && shellOptions.envOverlay) || {}).sort(),
    };
  }

  async function configureShell(input) {
    pauseAllQueues();
    if (shellConfigurationInFlight) {
      throw Object.assign(new Error('A9_SHELL_RECONFIGURE_BUSY: Shell 设置正在等待用户选择'), {
        code: 'A9_SHELL_RECONFIGURE_BUSY',
      });
    }
    if (workspaceBusyReason()) {
      throw Object.assign(new Error('A9_SHELL_RECONFIGURE_BUSY: 当前 Turn、审批或托管进程结束后才能切换 Shell'), {
        code: 'A9_SHELL_RECONFIGURE_BUSY',
      });
    }
    shellConfigurationInFlight = true;
    try {
      const values = input && typeof input === 'object' ? {
        ...input,
        envOverlay: modules.runner.validateTrustedShellEnvironmentOverlay(
          input.envOverlay && typeof input.envOverlay === 'object' && !Array.isArray(input.envOverlay)
            ? input.envOverlay
            : {},
          environmentSensitiveValues(),
        ),
      } : { envOverlay: {} };
      const requestedKind = typeof values.kind === 'string' ? values.kind.trim().toLowerCase() : '';
      let nextInput = values;
      if (requestedKind && requestedKind !== 'automatic') {
        if (typeof config.selectShellExecutable !== 'function') {
          throw Object.assign(new Error('A9_SHELL_PICKER_UNAVAILABLE: 主进程没有提供用户文件选择器'), {
            code: 'A9_SHELL_PICKER_UNAVAILABLE',
          });
        }
        const selectedPath = await config.selectShellExecutable(requestedKind);
        if (!selectedPath) return { ok: false, cancelled: true };
        if (workspaceBusyReason()) {
          throw Object.assign(new Error('A9_SHELL_RECONFIGURE_BUSY: 用户选择期间任务状态发生变化，请稍后重试'), {
            code: 'A9_SHELL_RECONFIGURE_BUSY',
          });
        }
        nextInput = { ...values, path: selectedPath };
      }
      const next = normalizeShellOptions(nextInput, true);
      writePersistedShellOptions(next);
      shellOptions = next;
      automaticShellSelection = null;
      shellConfigDiagnostics = null;
      for (const session of sessions.values()) {
        session.pendingConversationHistory = session.loop ? session.loop.getConversationHistory() : session.pendingConversationHistory;
        session.loop = null;
      }
      return { ok: true, shell: shellSnapshot() };
    } finally {
      shellConfigurationInFlight = false;
    }
  }

  // 后台进程生命周期独立于 Provider/Loop 重建；模型切换不得遗失句柄。
  if (config.requireRunnerHelper === true && !config.runnerHelperPath) {
    throw Object.assign(new Error('A9_RUNNER_HELPER_REQUIRED: packaged A9 runtime requires the manifest-bound D-013 helper'), {
      code: 'A9_RUNNER_HELPER_REQUIRED',
    });
  }
  let managedAuditFailure = null;
  function blockManagedAudit(owner, failedEvent, code = 'A9_AUDIT_PERSISTENCE_FAILED') {
    managedAuditFailure = { turnId: owner && owner.turnId, outcome: 'failed', finalMessage: '后台进程必需审计失败，已暂停后续派发。',
      auditIncomplete: { code, failedEvent } };
    for (const session of sessions.values()) {
      if (session.activeController) session.activeController.abort();
    }
  }
  const loopTrustedRunner = new modules.runner.TrustedShellRunner({
    ...(config.runnerHelperPath ? {
      helperTransport: new modules.runner.StdioHelperTransport(config.runnerHelperPath),
      helperProtocolVersion: 3,
    } : {}),
    ...(config.runnerPlatform ? { platform: config.runnerPlatform } : {}),
    redactText: redactSecrets,
    getSensitiveValues: () => environmentSensitiveValues(),
    getConfiguredShellIdentity: () => shellOptions && shellOptions.path ? shellOptions.identity : undefined,
    onBackgroundStateChange: (handle) => recordManagedHandle(handle),
  });

  function recordManagedHandle(handle) {
    // A proven, ordinary start failure is a tool result. Unknown lifecycle
    // still blocks dispatch; actual persistence failures are caught below.
    if (handle.owner && handle.status === 'failed' && handle.cleanupRequired !== false) blockManagedAudit(handle.owner, 'managed_process_terminal', 'A9_MANAGED_PROCESS_FAILED');
    const fact = {
      handleId: handle.handleId,
      workspacePath: workspaceRoot,
      ...(handle.pid ? { pid: handle.pid } : {}),
      command: redactSecrets(handle.command),
      cwd: redactSecrets(handle.cwd),
      startedAt: handle.startTime,
      lastProbeStatus: handle.ownershipState === 'released' ? 'released' : handle.recoveryStatus || handle.status,
      pidReusePossible: handle.pidReusePossible === true,
      cleanupRequired: handle.cleanupRequired === true,
    };
    try {
    if (handle.owner) persistence.recordManagedOwnership(fact, { schemaVersion: 1, owner: handle.owner,
      requestId: handle.requestId || handle.handleId, ownershipState: handle.ownershipState || 'owned',
      ...(handle.releaseId ? { releaseId: handle.releaseId } : {}), ...(handle.recoveryStatus ? { recoveryStatus: handle.recoveryStatus } : {}) });
    else persistence.recordManagedProcess(fact);
    } catch (error) { blockManagedAudit(handle.owner, 'managed_process_ownership'); throw error; }
  }

  function syncManagedProcessFacts() {
    const handles = loopTrustedRunner.getBackgroundManager().list();
    handles.forEach(recordManagedHandle);
    const byId = new Map(handles.map((handle) => [handle.handleId, handle]));
    return persistence.listManagedProcesses(workspaceRoot).map((fact) => ({
      ...fact,
      command: redactSecrets(fact.command),
      ...(persistence.getManagedOwnership(fact.handleId) || {}),
      ...managedDispositionCard(fact),
      ...((fact.cleanupRequired === true || byId.get(fact.handleId)?.cleanupRequired === true)
        ? { cleanupRequired: true }
        : {}),
    }));
  }

  function managedDispositionCard(fact) {
    // 处置事件查询会扫描事件表；只对已处置的事实执行，避免每次快照对全部历史句柄全表扫描。
    if (fact.lastProbeStatus === 'user_dismissed') {
      return { canDismissRecovered: false, disposition: persistence.getManagedProcessDisposition(fact.handleId) };
    }
    const manager = loopTrustedRunner.getBackgroundManager();
    if (!manager.isRecoveredFact(fact.handleId) || !fact.cleanupRequired) return { canDismissRecovered: false };
    try {
      const identity = persistence.getManagedProcessRecoveryIdentity(fact.handleId);
      if (!lockHeld || workspaceLockReleased) throw Object.assign(new Error('工作区锁无效'), { code: 'A9_WORKSPACE_LOCKED' });
      if (anyManagedStopInFlight() || shutdownPromise || managedDismissInFlight) throw Object.assign(new Error('后台处置正在进行'), { code: 'A9_MANAGED_DISPOSITION_BUSY' });
      manager.probeRecoveredCleanup(fact.handleId, { workspace: canonicalWorkspace, conversationId: a9SessionId });
      return { recoveryRevision: identity.recoveryRevision, canDismissRecovered: true };
    } catch (error) {
      return { canDismissRecovered: false, dismissBlockedReason: error.code || 'A9_MANAGED_DISPOSITION_UNAVAILABLE' };
    }
  }

  // 此动作在一次同步调用内完成校验、事务和内存移除，不能与 Stop/shutdown 交错。
  function dismissRecovered(input) {
    const fail = (code) => { throw Object.assign(new Error(code), { code }); };
    try {
      if (!input || Object.keys(input).length !== 3 || !['conversationId', 'handleId'].every((key) =>
        typeof input[key] === 'string' && input[key].trim() && input[key].length <= 256)
        || typeof input.recoveryRevision !== 'string' || !/^[a-f0-9]{64}$/.test(input.recoveryRevision)) fail('A9_PAYLOAD_INVALID');
      if (!lockHeld || workspaceLockReleased) fail('A9_WORKSPACE_LOCKED');
      if (input.conversationId !== a9SessionId) fail('A9_MANAGED_HANDLE_WRONG_OWNER');
      if (anyManagedStopInFlight() || shutdownPromise || managedDismissInFlight) fail('A9_MANAGED_DISPOSITION_BUSY');
      managedDismissInFlight = true;
      try {
        const manager = loopTrustedRunner.getBackgroundManager();
        const previous = persistence.getManagedProcessDisposition(input.handleId);
        const checked = previous ? null : manager.probeRecoveredCleanup(input.handleId, { workspace: canonicalWorkspace, conversationId: a9SessionId });
        let disposition;
        try {
          disposition = persistence.dismissRecoveredManagedProcess({ ...input, workspace: canonicalWorkspace, lockOwnerId: ownerId,
            ...(checked ? { identity: { owner: checked.handle.owner, requestId: checked.handle.requestId,
              pid: checked.handle.pid, startedAt: checked.handle.startTime }, pidProbe: checked.pidProbe } : {}) });
        } catch (error) {
          if (!error.code || !String(error.code).startsWith('A9_')) {
            blockManagedAudit(checked && checked.handle.owner, 'managed_process_disposition');
            fail('A9_AUDIT_PERSISTENCE_FAILED');
          }
          throw error;
        }
        if (!previous) manager.dismissRecoveredFact(input.handleId, { workspace: canonicalWorkspace, conversationId: a9SessionId });
        return { ok: true, disposition };
      } finally { managedDismissInFlight = false; }
    } catch (error) { return { ok: false, error: presentError(error) }; }
  }

  // 崩溃恢复只采纳 PID 事实，不重放命令；PID 复用风险保留给显式 Stop 决策。
  for (const fact of persistence.listManagedProcesses(workspaceRoot)) {
    const ownership = persistence.getManagedOwnership(fact.handleId);
    const cleanupRequired = fact.cleanupRequired || fact.lastProbeStatus === 'identity_mismatch'
      || (fact.lastProbeStatus === 'running_unknown' && !fact.pid)
      || ['release_intent', 'release_unknown'].includes(ownership?.ownershipState);
    if (['running', 'starting', 'running_unknown'].includes(fact.lastProbeStatus) || cleanupRequired) {
      try {
        recordManagedHandle(loopTrustedRunner.getBackgroundManager().adoptRecoveredFact(fact.handleId, {
          pid: fact.pid || 0,
          command: fact.command,
          cwd: fact.cwd,
          startTime: fact.startedAt,
          cleanupRequired,
          ...ownership,
        }));
      } catch (_err) { /* 重复句柄保持现有管理器事实 */ }
    }
  }

  function anyManagedStopInFlight() {
    for (const session of sessions.values()) if (session.managedStopPromise) return session.managedStopPromise;
    return null;
  }

  function activeManagedHandle(handle) {
    return handle.ownershipState !== 'released' && (handle.cleanupRequired === true
      || ['running', 'starting'].includes(handle.status)
      || ['release_unknown', 'release_intent'].includes(handle.ownershipState));
  }

  function stoppableManagedHandles(sessionId, manager = loopTrustedRunner.getBackgroundManager()) {
    return manager.list().filter(handle => activeManagedHandle(handle) && (handle.owner
      ? handle.owner.workspace === canonicalWorkspace && handle.owner.conversationId === sessionId
      // Legacy ownerless recovery only probes for absence. Runner never signals an unproven PID.
      : manager.isRecoveredFact(handle.handleId)));
  }

  function managedWriteBlock(excludeSessionId = null) {
    const handles = loopTrustedRunner.getBackgroundManager().list();
    const healthyOwned = handle => handle.ownershipState === 'owned' && ['running', 'starting'].includes(handle.status)
      && !handle.recoveryStatus && !handle.pidReusePossible && handle.owner?.workspace === canonicalWorkspace
      && Boolean(handle.owner.conversationId);
    let ownedBlock = null;
    const unresolvedBlock = sessionId => ({ sessionId, unresolved: true, reason: '工作区存在清理未确认的托管后台进程' });
    for (const handle of handles) {
      if (!activeManagedHandle(handle)) continue;
      if (!healthyOwned(handle)) return unresolvedBlock(handle.owner?.conversationId || null);
      if (handle.owner.conversationId !== excludeSessionId && !ownedBlock) {
        ownedBlock = { sessionId: handle.owner.conversationId, reason: '同目录有对话持有运行中的托管后台进程' };
      }
    }
    const byId = new Map(handles.map((item) => [item.handleId, item]));
    for (const fact of persistence.listManagedProcesses(workspaceRoot)) {
      if (['running_unknown', 'identity_mismatch', 'cleanup_required'].includes(fact.lastProbeStatus)
        || ((fact.cleanupRequired || ['starting', 'running'].includes(fact.lastProbeStatus)) && !byId.has(fact.handleId))) {
        return unresolvedBlock(persistence.getManagedOwnership(fact.handleId)?.owner?.conversationId || null);
      }
    }
    return ownedBlock;
  }

  function sessionTurnInFlight(session) {
    return Boolean(session.activeController || session.activeLifecycle || session.currentPendingApproval
      || session.approvalDecisionInFlightId || session.currentPendingQuestion || session.questionReplyInFlightId);
  }

  function sessionBlockReason(session) {
    if (workspaceMutation?.sessionId === session.sessionId) return workspaceMutation.reason;
    if (session.activeController) return '当前任务正在执行';
    if (session.queueScheduled) return '下一条排队消息正在准备执行';
    if (session.currentPendingApproval || session.approvalDecisionInFlightId) return '当前对话正在等待审批';
    if (session.currentPendingQuestion || session.questionReplyInFlightId) return '当前对话正在等待回答';
    if (session.managedStopPromise || stoppableManagedHandles(session.sessionId).some(handle => handle.owner)) return '当前对话仍有托管后台进程';
    return null;
  }

  function workspaceBusyReason() {
    if (workspaceMutation) return workspaceMutation.reason;
    for (const session of sessions.values()) {
      const reason = sessionBlockReason(session);
      if (reason) return reason;
    }
    if (persistence.listPendingQuestionConversationIds(canonicalWorkspace).length) return '工作区有对话正在等待回答';
    return managedWriteBlock()?.reason || null;
  }

  function sessionHoldsWriteSlot(session) {
    // Recovered questions are interrupted work. Their reply must acquire a new slot.
    return effectiveModeOf(session) === 'full_access' && Boolean(session.activeController || session.queueScheduled
      || session.currentPendingApproval || session.approvalDecisionInFlightId || session.questionReplyInFlightId
      || (session.currentPendingQuestion && !session.currentPendingQuestion.recovered));
  }

  function workspaceWriteSlotHolder(excludeSessionId = null) {
    if (workspaceMutation) return workspaceMutation;
    const managed = managedWriteBlock(excludeSessionId);
    if (managed?.unresolved) return managed;
    for (const session of sessions.values()) {
      if (session.sessionId === excludeSessionId) continue;
      if (sessionHoldsWriteSlot(session)) {
        return {
          sessionId: session.sessionId,
          reason: sessionBlockReason(session) || '同目录另一对话正在写入',
        };
      }
    }
    return managed;
  }

  function assertWriteSlotAvailable(sessionId) {
    if (config.isTransferReserved?.()) {
      throw Object.assign(new Error('文件配对转移正在占用此工作区，请等待完成或在源工作区停止。'), { code: 'A9_TRANSFER_BUSY' });
    }
    const holder = workspaceWriteSlotHolder(sessionId);
    if (!holder) return;
    const code = holder.unresolved ? 'A9_MANAGED_PROCESS_CLEANUP_UNCONFIRMED' : 'A9_WRITE_SLOT_BUSY';
    throw Object.assign(new Error(`${code}: ${holder.reason}。请等待写槽位释放后重试。`), {
      code, ...(holder.sessionId ? { holderConversationId: holder.sessionId } : {}),
    });
  }

  function beginTurnOperation(session) {
    if (providerConfigurationInFlight || config.isProviderConfiguring?.()) {
      throw Object.assign(new Error('A9_PROVIDER_RECONFIGURE_BUSY: 正在验证 Provider 配置'), { code: 'A9_PROVIDER_RECONFIGURE_BUSY' });
    }
    if (workspaceMutation?.sessionId === session.sessionId || effectiveModeOf(session) === 'full_access') {
      assertWriteSlotAvailable(session.sessionId);
    }
    const controller = new AbortController();
    session.activeController = controller;
    return controller;
  }

  async function withWorkspaceMutation(session, reason, operation) {
    assertOperationScope(session.sessionId);
    if (providerConfigurationInFlight || config.isProviderConfiguring?.()) {
      throw Object.assign(new Error('A9_PROVIDER_RECONFIGURE_BUSY'), { code: 'A9_PROVIDER_RECONFIGURE_BUSY' });
    }
    if (!retryWorkspaceLock()) throw Object.assign(new Error('A9_WORKSPACE_LOCKED'), { code: 'A9_WORKSPACE_LOCKED' });
    if (checkpointRecoveryFatal) throw Object.assign(new Error('A9_CHECKPOINT_RECONCILIATION_FAILED'), { code: 'A9_CHECKPOINT_RECONCILIATION_FAILED' });
    if (managedAuditFailure || session.auditFailureBlock) throw Object.assign(new Error('A9_AUDIT_PERSISTENCE_FAILED'), { code: 'A9_AUDIT_PERSISTENCE_FAILED' });
    if (effectiveModeOf(session) !== 'full_access') {
      throw Object.assign(new Error('此操作需要 Full Access 权限。'), { code: 'A9_MODE_READ_ONLY' });
    }
    if (sessionTurnInFlight(session) || session.queueScheduled || session.managedStopPromise) {
      throw Object.assign(new Error('请等待当前对话的任务或清理结束。'), { code: 'A9_CONVERSATION_BUSY' });
    }
    // Undo and desktop writes must also wait for a healthy process in the same
    // conversation. A model turn may continue using its own healthy handle.
    assertWriteSlotAvailable(null);
    workspaceMutation = { sessionId: session.sessionId, reason };
    try { return await operation(); }
    finally { workspaceMutation = null; }
  }

  function loadConversation(record) {
    assertAvailable();
    a9SessionId = record.sessionId;
    const session = getSessionState(record.sessionId, record);
    return {
      ok: true,
      conversationId: a9SessionId,
      ...(session.modeOverride ? { modeOverride: session.modeOverride } : {}),
    };
  }

  function createConversation(options = {}) {
    assertAvailable();
    if (config.defaultWorkdirRoot) throw Object.assign(new Error('默认目录绑定独立对话，请用不选目录入口新建。'), { code: 'A9_WORKDIR_CONVERSATION_BOUND' });
    const holder = workspaceWriteSlotHolder();
    const transferBusy = Boolean(config.isTransferReserved?.());
    let modeOverride = options && options.mode;
    if (modeOverride !== undefined && modeOverride !== 'full_access' && modeOverride !== 'read_only') {
      throw Object.assign(new Error('A9_CONVERSATION_MODE_INVALID: 对话模式必须是 full_access 或 read_only'), { code: 'A9_CONVERSATION_MODE_INVALID' });
    }
    if (modeOverride === 'full_access' && (holder || transferBusy)) {
      throw Object.assign(new Error('A9_WRITE_SLOT_BUSY: 当前目录写槽位正被占用，无法新建 Full Access 对话。'), { code: 'A9_WRITE_SLOT_BUSY' });
    }
    if (modeOverride === undefined && (holder || transferBusy)) {
      modeOverride = 'read_only';
    }
    const record = persistence.createConversation(
      createConversationId(),
      canonicalWorkspace,
      modeOverride ? { modeOverride } : undefined,
    );
    const loaded = loadConversation(record);
    return {
      ...loaded,
      ...(modeOverride === 'read_only' && (holder || transferBusy) ? { parallelReadOnly: true, writeSlotConversationId: holder ? holder.sessionId : null } : {}),
    };
  }

  function activateConversation(sessionId) {
    assertAvailable();
    if (String(sessionId) === a9SessionId) return { ok: true, conversationId: a9SessionId };
    return loadConversation(persistence.activateConversation(canonicalWorkspace, String(sessionId)));
  }

  function renameConversation(sessionId, title) {
    const record = persistence.renameConversation(String(sessionId), redactSecrets(String(title)), canonicalWorkspace);
    const existing = sessions.get(record.sessionId);
    if (existing) existing.record = record;
    return { ok: true, conversation: record };
  }

  function archiveConversation(sessionId) {
    assertAvailable();
    if (String(sessionId) !== a9SessionId) {
      const err = new Error('A9_CONVERSATION_NOT_CURRENT: 只能归档当前对话。');
      err.code = 'A9_CONVERSATION_NOT_CURRENT';
      throw err;
    }
    const current = activeSession();
    const reason = sessionBlockReason(current);
    if (reason) {
      const err = new Error(`A9_CONVERSATION_BUSY: ${reason}，停止或完成后才能归档对话。`);
      err.code = 'A9_CONVERSATION_BUSY';
      throw err;
    }
    pauseQueue(null, current);
    const next = persistence.archiveConversation(a9SessionId, config.defaultWorkdirRoot ? undefined : createConversationId());
    invalidateProviderContextScope(current);
    sessions.delete(a9SessionId);
    if (!next) return { ok: true, conversationId: a9SessionId, archived: true };
    return loadConversation(next);
  }

  function restoreConversation(sessionId) {
    assertAvailable();
    return loadConversation(persistence.restoreConversation(String(sessionId), canonicalWorkspace));
  }

  function updateConversationInbox(sessionId, action) {
    const record = persistence.listConversations(canonicalWorkspace).find(item => item.sessionId === sessionId);
    if (!record) throw Object.assign(new Error('对话不属于当前工作区。'), { code: 'A9_CONVERSATION_WORKSPACE_MISMATCH' });
    if (record.state === 'archived') throw Object.assign(new Error('已归档对话不能修改收件箱状态。'), { code: 'A9_CONVERSATION_ARCHIVED' });
    const live = sessions.get(sessionId);
    if (action === 'settle' && (['running', 'waiting_approval', 'waiting_input'].includes(record.activity)
      || (live && (live.activeController || live.currentPendingApproval || live.currentPendingQuestion)))) {
      throw Object.assign(new Error('运行中、待审批或待回答的对话不能结束。'), { code: 'A9_CONVERSATION_BUSY' });
    }
    const now = new Date().toISOString();
    // A9-72：手动结束是用户主动整理，同时清除该对话的未读结果标记。
    const patch = action === 'settle' ? { settledAt: now, lastVisitedAt: now }
      : action === 'reopen' ? { settledAt: null, activeSince: now } : { lastVisitedAt: now };
    persistence.mergeConversationInbox(sessionId, canonicalWorkspace, patch);
    return { ok: true, conversationId: sessionId };
  }

  /**
   * A9-72 (ADR-0347): one reminder per conversation, stored in metadata_json.reminder.
   * Reminder actions never touch execution, approvals, drafts or the queue, so they are
   * allowed on every resident conversation like the other inbox actions (ADR-0322).
   */
  function updateConversationReminder(sessionId, action, input = {}) {
    const now = new Date().toISOString();
    if (action === 'set') {
      const reminder = persistence.setConversationReminder(sessionId, canonicalWorkspace, input.dueAt, now);
      return { ok: true, conversationId: sessionId, reminder };
    }
    const cleared = persistence.clearConversationReminder(sessionId, canonicalWorkspace, input.reminderId, action, now);
    return { ok: true, conversationId: sessionId, reminderId: cleared.id };
  }

  function markInboxActive(targetSessionId) {
    persistence.mergeConversationInbox(targetSessionId, canonicalWorkspace, { settledAt: null, activeSince: new Date().toISOString() });
  }

  function ensureRuntime(session, freshHistory = false) {
    const sessionId = session.sessionId;
    ensureWorkdir(false, sessionId);
    if (config.assertExecutionAllowed) config.assertExecutionAllowed();
    if (!retryWorkspaceLock()) {
      const err = new Error(`A9_WORKSPACE_LOCKED: 工作区写锁由 ${lock.holder} 持有`);
      err.code = 'A9_WORKSPACE_LOCKED';
      throw err;
    }
    if (checkpointRecoveryPending) {
      const err = new Error('A9_CHECKPOINT_RECOVERY_PENDING: 崩溃恢复事实仍在校验，暂不执行');
      err.code = 'A9_CHECKPOINT_RECOVERY_PENDING';
      throw err;
    }
    if (checkpointRecoveryFatal) {
      const err = new Error('A9_CHECKPOINT_RECONCILIATION_FAILED: 崩溃恢复事实无法与 SQLite 对账，已停止后续自动执行');
      err.code = 'A9_CHECKPOINT_RECONCILIATION_FAILED';
      throw err;
    }
    if (shellConfigDiagnostics || shellOptions === null) {
      const err = new Error('A9_SHELL_CONFIG_INVALID: 已保存的 Shell 设置无效，请在设置中重新选择');
      err.code = 'A9_SHELL_CONFIG_INVALID';
      throw err;
    }
    const mode = effectiveModeOf(session);
    if (mode === undefined) {
      const err = new Error('A9_MODE_SELECTION_REQUIRED: 首次打开工作区必须显式选择 Full Access / Review / Read Only');
      err.code = 'A9_MODE_SELECTION_REQUIRED';
      throw err;
    }
    if (!provider) {
      const err = new Error('A9_PROVIDER_UNCONFIGURED: 尚未配置真实 OpenAI-compatible Provider（正式产品不默认 Replay）');
      err.code = 'A9_PROVIDER_UNCONFIGURED';
      throw err;
    }
    if (providerProbe) {
      if (providerProbe.classification === 'unavailable') {
        const err = new Error(`A9_PROVIDER_UNVERIFIED: Provider probe 失败（${redactSecrets(providerProbe.error || 'unknown')}）；不得宣称 Agent 可用`);
        err.code = 'A9_PROVIDER_UNVERIFIED';
        throw err;
      }
      if (providerProbe.classification === 'chat_only') {
        const err = new Error('A9_PROVIDER_CHAT_ONLY: 该服务无可靠 tool_calls，仅标记为聊天能力；Agent 工具循环不可用');
        err.code = 'A9_PROVIDER_CHAT_ONLY';
        throw err;
      }
    }
    if (!session.loop) {
      const workspaceService = workspaceServiceForSession(session);
      const baseRunnerAdapter = modules.runner.createTrustedShellLoopAdapter(loopTrustedRunner);
      const runnerAdapter = { ...baseRunnerAdapter, execute(command, options) {
        ensureWorkdir(true, sessionId); validateWorkdirPath(options.cwd, sessionId);
        return baseRunnerAdapter.execute(command, options);
      } };
      const configuredShell = shellOptions || {};
      const shellSelection = configuredShell.path
        ? { kind: configuredShell.kind, path: configuredShell.path, version: configuredShell.version, available: true }
        : selectAutomaticShell();
      if (shellSelection.available !== true) {
        const err = new Error('A9_SHELL_UNAVAILABLE: 规范系统 PowerShell/CMD 探测失败，自动 Shell 保持关闭');
        err.code = 'A9_SHELL_UNAVAILABLE';
        throw err;
      }
      // Every modern caller awaits preparation before reaching this factory.
      // Never turn a missed await into an unbounded synchronous history read.
      if (!freshHistory && session.providerContextRestorePending) throw Object.assign(new Error('A9_CONTEXT_RESTORE_PENDING'), { code: 'A9_CONTEXT_RESTORE_PENDING' });
      const detectedPlatform = os.platform();
      const detectedRelease = os.release();
      const detectedArch = os.arch();
      const environmentFacts = () => redactSecrets(modules.core.buildEnvironmentFacts({
        platform: detectedPlatform, release: detectedRelease, arch: detectedArch,
        shell: { kind: configuredShell.kind || shellSelection.kind,
          version: configuredShell.version || shellSelection.version, explicit: Boolean(configuredShell.path) },
        runtime: { node: process.versions.node, electron: process.versions.electron },
        pathDirs: (process.env.PATH || '').split(path.delimiter),
        exists: (candidate) => {
          try { return fs.statSync(candidate).isFile(); }
          catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
        },
      }));
      const auditedEvents = new WeakMap();
      session.loop = new modules.core.A9AgentLoop({
        workspaceRoot,
        targetOs: `${detectedPlatform} ${detectedRelease} ${detectedArch}`,
        environmentFacts,
        ...(officeModule.officeAvailable() ? { office: {
          inspect: (args, signal) => { ensureWorkdir(true, sessionId); validateWorkdirPath(args.path, sessionId); return getOfficeService().inspect(args, signal).then(redactForProjection); },
          read: (args, signal) => { ensureWorkdir(true, sessionId); validateWorkdirPath(args.path, sessionId); return getOfficeService().read(args, signal).then(redactForProjection); },
          writeCopy: (args, turnId, signal) => {
            ensureWorkdir(true, sessionId);
            validateWorkdirPath(args.path, sessionId);
            if (args.sourcePath) validateWorkdirPath(args.sourcePath, sessionId);
            return getOfficeService().writeCopy(args, turnId, signal);
          },
        } } : {}),
        ...(providerConfig.imageInputEnabled === true && config.nativeImage ? {
          readImage: (target, turnId, signal) => { ensureWorkdir(true, sessionId); validateWorkdirPath(target, sessionId); return getImageService().read(target, { conversationId: sessionId, turnId }, signal); },
        } : {}),
        provider,
        workspaceService,
        ...(typeof workspaceService.prepareOrganize === 'function' ? { officeWorkflow: officeWorkflowModule.createOfficeWorkflow({
          service: workspaceService, authority: officeAuthority,
          identity: turnId => ({ workspaceId: shellWorkspaceKey, conversationId: sessionId, turnId }),
          containsSensitiveData: containsSensitiveProjectInstructionData, assertAvailable,
          workspaceModule: modules.workspace, transferWorkspaces: config.transferWorkspaces?.(sessionId),
          withTransferReservation: config.withTransferReservation
            ? (ids, operation) => config.withTransferReservation(sessionId, ids, operation) : undefined,
          archiveAvailable: archiveModule.yazlAvailable(),
          templateAvailable: templateModule.docxtemplaterAvailable(),
          reportAvailable: reportModule.pptxAvailable(),
          mailAvailable: true,
        }) } : {}),
        runner: runnerAdapter,
        managedProcesses: {
          async start(command, context) {
            const lifecycle = session.activeLifecycle;
            if (!lifecycle || !lifecycle.taskId || lifecycle.turnId !== context.turnId) throw new Error('A9_MANAGED_ORIGIN_MISSING');
            const owner = Object.freeze({ workspace: canonicalWorkspace, conversationId: sessionId, taskId: lifecycle.taskId,
              turnId: context.turnId, toolCallId: context.toolCallId });
            const result = await runnerAdapter.execute(command, { cwd: context.cwd, background: true, managedOwner: owner,
              shellKind: configuredShell.kind || shellSelection.kind, ...(configuredShell.path ? { shellPath: configuredShell.path } : {}),
              ...(configuredShell.envOverlay ? { envOverlay: configuredShell.envOverlay } : {}), signal: context.signal,
              onOutput: async (chunk) => {
                const data = { schemaVersion: 1, toolName: 'start_process', callId: owner.toolCallId, toolCallId: owner.toolCallId,
                  conversationId: owner.conversationId, taskId: owner.taskId, turnId: owner.turnId, ...redactForProjection(chunk) };
                let eventId;
                try { ({ eventId } = persistence.recordToolEvent(owner.conversationId, owner.turnId, 'tool_output', { data })); }
                catch (error) { blockManagedAudit(owner, 'tool_output'); throw error; }
                pushTimeline(session, { type: 'tool_output', turnId: owner.turnId, timestamp: new Date().toISOString(), data, eventId });
              } });
            if (result.status !== 'background_started') return result;
            const handle = loopTrustedRunner.getBackgroundManager().list().find((h) => h.handleId === result.backgroundHandle);
            return { ...result, handleId: handle.handleId, processStatus: handle.status, owner: handle.owner, cleanupRequired: handle.cleanupRequired === true };
          },
          read(handleId, cursor, maxBytes) { return loopTrustedRunner.getBackgroundManager().readOutput(handleId, { workspace: canonicalWorkspace, conversationId: sessionId }, cursor, maxBytes); },
          async stop(handleId) {
            const handle = await loopTrustedRunner.getBackgroundManager().stopOwned(handleId, { workspace: canonicalWorkspace, conversationId: sessionId });
            recordManagedHandle(handle);
            return { handleId, status: handle.status, exitCode: handle.exitCode, cleanupRequired: handle.cleanupRequired === true, recoveryStatus: handle.recoveryStatus };
          },
        },
        permissionMode: mode,
        resolveQuestionIdentity: () => ({
          workspace: canonicalWorkspace,
          conversationId: sessionId,
          taskId: session.activeLifecycle?.taskId,
        }),
        externalChangePort: workspaceService,
        contextBudgetChars: providerConfig?.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS,
        thinkingEnabled: providerConfig?.thinkingEnabled,
        reasoningEffort: providerConfig?.reasoningEffort,
        redactText: redactSecrets,
        loadProjectInstructions: () => modules.core.loadProjectInstructions(workspaceRoot, {
          containsSensitiveData: containsSensitiveProjectInstructionData,
        }),
        loadSkillCatalog: () => modules.core.loadSkillCatalog(workspaceRoot, {
          containsSensitiveData: containsSensitiveProjectInstructionData,
        }),
        shellOptions: {
          kind: configuredShell.kind || shellSelection.kind,
          ...(configuredShell.path ? { path: configuredShell.path } : {}),
          ...(configuredShell.version || shellSelection.version
            ? { version: configuredShell.version || shellSelection.version }
            : {}),
          ...(configuredShell.envOverlay ? { envOverlay: configuredShell.envOverlay } : {}),
        },
        onAuditEvent: (event) => {
          if (managedAuditFailure) throw new Error('A9_MANAGED_AUDIT_BLOCKED');
          if (event.type === 'tool_start' && !['update_plan', 'ask_user'].includes(event.data.toolName)) ensureWorkdir(true, sessionId);
          if (event.type === 'model_chunk') {
            if (!session.liveModelPreview || session.liveModelPreview.turnId !== event.turnId) markLivePreviewBoundary(session, event.turnId);
            const previous = session.pendingModelChunks.get(event.turnId) || { content: '', timestamp: event.timestamp };
            previous.content += event.data && typeof event.data.content === 'string' ? event.data.content : '';
            previous.timestamp = event.timestamp;
            session.pendingModelChunks.set(event.turnId, previous);
            return;
          }
          const flushed = flushModelChunks(session, event.turnId);
          const outputIdentity = event.type === 'tool_output' ? {
            conversationId: sessionId, taskId: session.activeLifecycle?.taskId,
            turnId: event.turnId,
          } : {};
          const safeEvent = { ...event, data: { ...redactForProjection(event.data), ...outputIdentity } };
          // F5：turn_started 携带 turnId，立即写入 active turn/run（不等 Turn 结束）。
          if (event.type === 'turn_started' && session.activeLifecycle && !session.activeLifecycle.turnId) {
            const runId = `run-${event.turnId}`;
            persistence.upsertTurn(event.turnId, session.activeLifecycle.taskId, sessionId, 'active');
            persistence.upsertRun(runId, event.turnId, sessionId, 'active');
            session.activeLifecycle = { ...session.activeLifecycle, turnId: event.turnId, runId };
          }
          // ADR-0114：先持久化取回 eventId（a9_events 行 id，跨重启稳定），
          // 再进入内存 timeline；持久化失败则抛出、该事件不进入 UI 投影（fail-closed）。
          const { eventId } = persistence.recordToolEvent(sessionId, event.turnId, event.type, {
            type: event.type,
            data: safeEvent.data,
          });
          if (event.type === 'tool_end' && event.data && ['shell', 'start_process', 'stop_process'].includes(event.data.toolName)) {
            syncManagedProcessFacts();
          }
          auditedEvents.set(event, { safeEvent: { ...safeEvent, eventId, sequence: eventId }, flushed });
        },
        onEvent: (event) => {
          if (event.type === 'model_chunk') return;
          if (event.type === 'turn_completed' || event.type === 'turn_failed') session.liveModelPreview = null;
          else markLivePreviewBoundary(session, event.turnId);
          const audited = auditedEvents.get(event);
          if (audited.flushed) pushTimeline(session, audited.flushed);
          pushTimeline(session, audited.safeEvent);
          auditedEvents.delete(event);
        },
        onApprovalPending: (approval) => {
          markInboxActive(sessionId);
          // 等待用户前持久化 pending 审批（含真实工具与目标绑定）。
          const safeApproval = redactApproval(approval);
          if (session.officeSelectionOriginal) {
            const old = approvalIdentity(session, session.officeSelectionOriginal);
            persistence.recordApproval({ approvalId: old.approvalId, sessionId, turnId: old.turnId,
              toolName: old.toolName, binding: old, decision: 'interrupted' });
          }
          persistence.recordApproval({
            approvalId: approval.approvalId,
            sessionId,
            turnId: approval.turnId,
            toolName: approval.toolName,
            binding: {
              conversationId: sessionId,
              taskId: session.activeLifecycle?.taskId,
              turnId: approval.turnId,
              summary: safeApproval.summary,
              bindingDigest: approval.bindingDigest,
              args: safeApproval.args,
              ...(safeApproval.gitBinding ? { git: safeApproval.gitBinding } : {}),
            },
            decision: 'pending',
          });
          if (session.officeSelectionOriginal) {
            const checkpoint = persistence.getCheckpoint(approval.turnId);
            if (!checkpoint || checkpoint.sessionId !== sessionId) throw new Error('A9_OFFICE_SELECTION_CHECKPOINT_MISSING');
            persistence.saveCheckpoint({ turnId: approval.turnId, sessionId,
              payload: { ...checkpoint.payload, pendingApproval: { approvalId: approval.approvalId,
                toolName: approval.toolName, bindingDigest: approval.bindingDigest } } });
          }
          session.currentPendingApproval = approval;
        },
        onQuestionPending: (question) => {
          markInboxActive(sessionId);
          const safeQuestion = redactForProjection(question);
          persistence.recordQuestionPending(canonicalWorkspace, safeQuestion);
          session.currentPendingQuestion = safeQuestion;
        },
      });
      if (!freshHistory && session.pendingConversationHistory?.length) {
        session.loop.restoreConversationHistory(session.pendingConversationHistory);
      }
      session.pendingConversationHistory = null;
      session.providerContextRestorePending = false;
    }
    return session.loop;
  }
  function pushTimeline(session, event) {
    session.timeline.push({
      type: event.type,
      turnId: event.turnId,
      timestamp: event.timestamp,
      data: event.data,
      ...(event.eventId !== undefined ? { eventId: event.eventId, sequence: event.eventId } : {}),
    });
    if (session.timeline.length > MAX_TIMELINE) session.timeline.splice(0, session.timeline.length - MAX_TIMELINE);
  }

  function flushModelChunks(session, turnId) {
    const pending = session.pendingModelChunks.get(turnId);
    if (!pending) return;
    const safeEvent = {
      type: 'model_chunk',
      turnId,
      timestamp: pending.timestamp,
      data: { content: redactSecrets(pending.content) },
    };
    // ADR-0114：同样先持久化后入 timeline。
    const { eventId } = persistence.recordToolEvent(session.sessionId, turnId, safeEvent.type, {
      type: safeEvent.type,
      data: safeEvent.data,
    });
    session.pendingModelChunks.delete(turnId);
    return { ...safeEvent, eventId, sequence: eventId };
  }

  /**
   * ADR-0114：审批决定留痕事件。批准/拒绝都以 approval_resolved 进入时间线与
   * a9_events（先持久化取回 eventId，再入内存 timeline，与其他事件同一 fail-closed 语义）。
   */
  function emitApprovalResolved(session, approval, decision) {
    const decidedAt = new Date().toISOString();
    const safeEvent = {
      type: 'approval_resolved',
      turnId: approval.turnId,
      timestamp: decidedAt,
      data: redactForProjection({
        approvalId: approval.approvalId,
        decision,
        decidedAt,
        toolName: approval.toolName,
      }),
    };
    const { eventId } = persistence.recordToolEvent(session.sessionId, approval.turnId, safeEvent.type, {
      type: safeEvent.type,
      data: safeEvent.data,
    });
    pushTimeline(session, { ...safeEvent, eventId, sequence: eventId });
  }

  /**
   * 配置 Provider：非秘密配置原子持久化；API Key 仅经 DPAPI 保存（不可用则
   * 仅内存并如实报告）；保存时执行最小真实 Tool Calling probe 并分类
   * tool_calling / chat_only / unavailable；模型切换保留会话上下文。
   */
  async function configureProvider(input) {
    const session = activeSession();
    if (managedWriteBlock()) {
      throw Object.assign(new Error('A9_PROVIDER_MANAGED_ACTIVE: 请先停止后台进程，再修改 Provider 凭据或配置。'), { code: 'A9_PROVIDER_MANAGED_ACTIVE' });
    }
    if (providerConfigurationInFlight || workspaceBusyReason()) {
      const error = new Error('A9_PROVIDER_RECONFIGURE_BUSY: Provider 配置正在验证，不能并发覆盖');
      error.code = 'A9_PROVIDER_RECONFIGURE_BUSY';
      throw error;
    }
    pauseAllQueues();
    providerConfigurationInFlight = true;
    try {
    // Keep the mutex observable even for skipProbe/no-DPAPI paths that would
    // otherwise complete synchronously inside an async function.
    await Promise.resolve();
    assertAvailable();
    const values = input || {};
    if (workspaceBusyReason()) {
      const error = new Error('A9_PROVIDER_RECONFIGURE_BUSY: 当前 Turn、审批或问询尚未结束，不能切换 Provider');
      error.code = 'A9_PROVIDER_RECONFIGURE_BUSY';
      throw error;
    }
    const validatedBaseUrl = validateProviderBaseUrl(values.baseUrl);
    if (values.allowInsecureTLS === true) {
      const error = new Error('A9_PROVIDER_INSECURE_TLS_FORBIDDEN: TLS certificate verification cannot be disabled');
      error.code = 'A9_PROVIDER_INSECURE_TLS_FORBIDDEN';
      throw error;
    }
    if (typeof values.model !== 'string' || values.model.trim().length === 0) {
      throw new Error('A9_PROVIDER_CONFIG_INVALID: model 必须是手工填写的模型 ID');
    }
    // 新配置尝试从干净诊断状态开始；本次 DPAPI/probe 失败会重新写入真实原因。
    providerDiagnostics = null;

    const previousBaseUrl = providerConfig ? providerConfig.baseUrl : null;
    const baseUrlChanged = previousBaseUrl !== validatedBaseUrl;
    const sameImageModel = !baseUrlChanged && providerConfig && providerConfig.model === values.model.trim();
    if (values.imageInputEnabled !== undefined && typeof values.imageInputEnabled !== 'boolean') {
      throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: imageInputEnabled'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    }
    const imageInputEnabled = values.imageInputEnabled !== undefined ? values.imageInputEnabled === true
      : Boolean(sameImageModel && providerConfig.imageInputEnabled);
    const hasInput = (key) => Object.prototype.hasOwnProperty.call(values, key);
    if (hasInput('rememberApiKey') && typeof values.rememberApiKey !== 'boolean') {
      const error = new Error('A9_PROVIDER_CONFIG_INVALID: rememberApiKey 必须是 boolean');
      error.code = 'A9_PROVIDER_CONFIG_INVALID';
      throw error;
    }
    const remember = hasInput('rememberApiKey')
      ? values.rememberApiKey === true
      : Boolean(providerConfig && providerConfig.keyRemembered === true);

    let nextApiKey = baseUrlChanged ? null : memoryApiKey;
    if (hasInput('apiKey')) {
      if (values.apiKey === null || values.apiKey === '') nextApiKey = null;
      else if (typeof values.apiKey === 'string') nextApiKey = values.apiKey;
      else {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: apiKey 必须是 string、null 或省略');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
    }

    const previousHeaderNames = providerConfig && Array.isArray(providerConfig.customHeaderNames)
      ? providerConfig.customHeaderNames
      : [];
    const previousHeaderValues = memorySecrets && memorySecrets.headerValues
      ? memorySecrets.headerValues
      : {};
    let customHeaderNames = [];
    const headerValues = {};
    if (!hasInput('customHeaders')) {
      if (!baseUrlChanged) {
        customHeaderNames = previousHeaderNames.slice();
        for (const name of customHeaderNames) {
          if (typeof previousHeaderValues[name] !== 'string' || previousHeaderValues[name].length === 0) {
            const error = new Error('A9_PROVIDER_SECRET_REQUIRED: 已保存 Header 值不可用；请重新输入或显式清除 Header');
            error.code = 'A9_PROVIDER_SECRET_REQUIRED';
            throw error;
          }
          headerValues[name] = previousHeaderValues[name];
        }
      }
    } else {
      if (!values.customHeaders || typeof values.customHeaders !== 'object' || Array.isArray(values.customHeaders)) {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: customHeaders 必须是对象；空对象表示清除');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
      customHeaderNames = Object.keys(values.customHeaders);
      for (const name of customHeaderNames) {
        if (!name.trim() || /[\r\n]/.test(name)) {
          const error = new Error('A9_PROVIDER_CONFIG_INVALID: Header 名称不能为空或包含换行');
          error.code = 'A9_PROVIDER_CONFIG_INVALID';
          throw error;
        }
        const supplied = values.customHeaders[name];
        if (supplied === null) {
          if (baseUrlChanged || !previousHeaderNames.includes(name)
            || typeof previousHeaderValues[name] !== 'string' || previousHeaderValues[name].length === 0) {
            const error = new Error('A9_PROVIDER_SECRET_REQUIRED: Header 值未提供或已不可用；名称变化后必须重新输入');
            error.code = 'A9_PROVIDER_SECRET_REQUIRED';
            throw error;
          }
          headerValues[name] = previousHeaderValues[name];
        } else if (typeof supplied === 'string' && supplied.length > 0) {
          headerValues[name] = supplied;
        } else {
          const error = new Error('A9_PROVIDER_CONFIG_INVALID: Header 值必须是非空 string；null 仅可保留同 endpoint 的既有值');
          error.code = 'A9_PROVIDER_CONFIG_INVALID';
          throw error;
        }
      }
    }

    let caBundle = providerConfig && providerConfig.caBundle ? providerConfig.caBundle : undefined;
    if (hasInput('caBundle')) {
      if (values.caBundle === null || values.caBundle === '') caBundle = undefined;
      else if (typeof values.caBundle === 'string') caBundle = values.caBundle;
      else {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: caBundle 必须是 string、null 或省略');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
    }

    const previousProxy = providerConfig && providerConfig.proxy ? providerConfig.proxy : null;
    const previousProxyPassword = memorySecrets && typeof memorySecrets.proxyPassword === 'string'
      ? memorySecrets.proxyPassword
      : null;
    let proxyConfig = previousProxy ? { ...previousProxy } : null;
    let proxyPassword = baseUrlChanged ? null : previousProxyPassword;
    if (hasInput('proxy')) {
      if (values.proxy === null) {
        proxyConfig = null;
        proxyPassword = null;
      } else if (!values.proxy || typeof values.proxy !== 'object' || Array.isArray(values.proxy)) {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: proxy 必须是对象、null 或省略');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      } else {
        const proxyInput = values.proxy;
        const host = typeof proxyInput.host === 'string' ? proxyInput.host.trim() : '';
        const port = Number(proxyInput.port);
        if (!host || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
          const error = new Error('A9_PROVIDER_CONFIG_INVALID: proxy host/port 无效');
          error.code = 'A9_PROVIDER_CONFIG_INVALID';
          throw error;
        }
        proxyConfig = {
          host,
          port,
          ...(proxyInput.protocol ? { protocol: String(proxyInput.protocol) } : {}),
          ...(proxyInput.username !== undefined ? { username: String(proxyInput.username) } : {}),
        };
        const sameProxy = !baseUrlChanged && previousProxy
          && previousProxy.host === proxyConfig.host
          && Number(previousProxy.port) === proxyConfig.port
          && String(previousProxy.protocol || '') === String(proxyConfig.protocol || '')
          && String(previousProxy.username || '') === String(proxyConfig.username || '');
        if (Object.prototype.hasOwnProperty.call(proxyInput, 'password')) {
          if (proxyInput.password === null || proxyInput.password === '') proxyPassword = null;
          else if (typeof proxyInput.password === 'string') proxyPassword = proxyInput.password;
          else {
            const error = new Error('A9_PROVIDER_CONFIG_INVALID: proxy password 必须是 string、null 或省略');
            error.code = 'A9_PROVIDER_CONFIG_INVALID';
            throw error;
          }
        } else {
          proxyPassword = sameProxy ? previousProxyPassword : null;
        }
      }
    }

    // 上下文预算：保留旧值或默认，除非显式提供新值。
    let contextBudgetChars = providerConfig?.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS;
    if (hasInput('contextBudgetChars')) {
      const budgetValue = values.contextBudgetChars;
      if (!Number.isSafeInteger(budgetValue) || budgetValue < 16_000 || budgetValue > 1_000_000) {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: contextBudgetChars 必须是 16000～1000000 的整数');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
      contextBudgetChars = budgetValue;
    }
    let composerMaxChars = providerConfig?.composerMaxChars ?? 128_000;
    if (hasInput('composerMaxChars')) {
      const value = values.composerMaxChars;
      if (!Number.isSafeInteger(value) || value < 1_000 || value > 1_000_000) throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: composerMaxChars 必须是 1000～1000000 的整数'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
      composerMaxChars = value;
    }
    let thinkingEnabled = providerConfig?.thinkingEnabled;
    if (hasInput('thinkingEnabled')) {
      if (values.thinkingEnabled === null) thinkingEnabled = undefined;
      else if (typeof values.thinkingEnabled === 'boolean') thinkingEnabled = values.thinkingEnabled;
      else throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: thinkingEnabled 必须是 boolean 或 null'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    }
    let reasoningEffort = providerConfig?.reasoningEffort;
    if (hasInput('reasoningEffort')) {
      if (values.reasoningEffort === null) reasoningEffort = undefined;
      else if (['low', 'medium', 'high'].includes(values.reasoningEffort)) reasoningEffort = values.reasoningEffort;
      else throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: reasoningEffort 必须是 low/medium/high 或 null'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    }

    // Register newly supplied secrets before checking the fields documented as
    // non-secret. Reject the config instead of persisting a redacted-but-invalid
    // endpoint or model identity.
    rememberSecret(nextApiKey);
    rememberSecret(proxyPassword);
    rememberBasicCredential(proxyConfig && proxyConfig.username, proxyPassword);
    Object.values(headerValues).forEach(rememberSecret);
    revalidateShellEnvironments();
    // A value can become known only after recovery artifacts already exist.
    // Re-read every manifest/artifact with the expanded secret set before
    // accepting the configuration; never keep an old plaintext snapshot live.
    if (nextApiKey || proxyPassword || Object.keys(headerValues).length > 0) {
      await standaloneWorkspaceService.getCheckpointManager().revalidatePersistedTurnsAsync();
    }
    assertAvailable();
    const nonSecretFields = [validatedBaseUrl, String(values.model), ...customHeaderNames,
      proxyConfig && proxyConfig.host, proxyConfig && proxyConfig.protocol, proxyConfig && proxyConfig.username,
      caBundle].filter((value) => value !== null && value !== undefined).map(String);
    if (nonSecretFields.some((value) => redactSecrets(value) !== value)) {
      const error = new Error('A9_PROVIDER_CONFIG_CONTAINS_SECRET: Base URL/model/Header 名称/代理/CA 字段不得包含已知秘密');
      error.code = 'A9_PROVIDER_CONFIG_CONTAINS_SECRET';
      throw error;
    }
    // 同一精确 Base URL 的模型切换保留经过脱敏的上下文；endpoint 路径、
    // origin 或端口任一改变，都必须清空旧上下文和旧凭据绑定。
    if (!baseUrlChanged && session.providerContextRestorePending) {
      try {
        await ensureProviderContextRestoredAsync(session);
      } catch (error) {
        // A conversation switch during the restore drops the old scope's result;
        // the new scope restores lazily. Anything else (including shutdown) fails closed.
        if (!(error && error.code === 'A9_SCOPE_STALE')) throw error;
      }
      assertAvailable();
      if (workspaceBusyReason()) {
        const error = new Error('A9_PROVIDER_RECONFIGURE_BUSY: 当前 Turn、审批或问询尚未结束，不能切换 Provider');
        error.code = 'A9_PROVIDER_RECONFIGURE_BUSY';
        throw error;
      }
    }
    if (baseUrlChanged) {
      // 为本工作区所有（含归档）对话持久化 endpoint 边界；之后切换或
      // 恢复任一对话都不得把旧 Base URL 的上下文发送到新目标。
      for (const conversation of persistence.listConversations(canonicalWorkspace)) {
        const metadata = persistence.getConversationMetadata(conversation.sessionId);
        const generation = Number.isSafeInteger(metadata.providerContextGeneration)
          ? metadata.providerContextGeneration
          : metadata.providerContextBoundaryAt ? 1 : 0;
        persistence.mergeConversationMetadata(conversation.sessionId, {
          providerContextGeneration: generation + 1,
          providerContextBaseUrl: validatedBaseUrl,
        });
      }
      for (const loaded of sessions.values()) {
        loaded.providerContextGeneration = providerContextGenerationOf(loaded.sessionId);
        resetProviderContext(loaded);
      }
    } else {
      for (const loaded of sessions.values()) {
        const previousHistory = loaded.loop ? loaded.loop.getConversationHistory() : loaded.pendingConversationHistory;
        loaded.pendingConversationHistory = Array.isArray(previousHistory) ? redactForProjection(previousHistory) : null;
      }
    }
    if (previousBaseUrl && baseUrlChanged) {
      try { if (apiKeyVault) apiKeyVault.clearApiKey(); } catch (_err) { /* best effort */ }
      try { if (secretsVault) secretsVault.clearApiKey(); } catch (_err) { /* best effort */ }
    }

    const retainedContextBudgetChars = contextBudgetChars;
    providerConfig = {
      baseUrl: validatedBaseUrl,
      model: values.model.trim(),
      imageInputEnabled,
      customHeaderNames,
      contextBudgetChars: retainedContextBudgetChars,
      composerMaxChars,
      ...(thinkingEnabled !== undefined ? { thinkingEnabled } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(caBundle ? { caBundle } : {}),
      ...(proxyConfig ? { proxy: proxyConfig } : {}),
    };
    memoryApiKey = nextApiKey;
    memorySecrets = {
      headerValues,
      ...(proxyPassword ? { proxyPassword } : {}),
    };
    rememberSecret(memoryApiKey);
    rememberSecret(memorySecrets.proxyPassword);
    Object.values(memorySecrets.headerValues || {}).forEach(rememberSecret);

    // API Key / 秘密仅经 DPAPI 保存；失败保留诊断并降级仅内存（不写明文）。
    // F4：secretsVault（Header 值/代理密码）的保存不依赖 API Key 是否存在。
    apiKeySource = 'none';
    let apiKeyPersisted = false;
    let secretsPersisted = false;
    if (remember && memoryApiKey) {
      if (apiKeyVault) {
        try {
          apiKeyVault.saveApiKey(memoryApiKey);
          apiKeyPersisted = true;
        } catch (err) {
          providerDiagnostics = { code: err && err.code ? err.code : 'A9_PROVIDER_KEY_SAVE_FAILED', detail: redactSecrets(err.message) };
        }
      } else {
        providerDiagnostics = { code: 'A9_PROVIDER_DPAPI_UNAVAILABLE', detail: '当前环境无 DPAPI（非 Windows 或 safeStorage 不可用）：API Key 仅保存在进程内存' };
      }
    }
    if (remember && secretsVault) {
      try {
        secretsVault.saveApiKey(JSON.stringify(memorySecrets));
        secretsPersisted = Boolean(memorySecrets)
          && (Object.keys(memorySecrets.headerValues || {}).length > 0 || Boolean(memorySecrets.proxyPassword));
      } catch (err) {
        providerDiagnostics = providerDiagnostics || { code: err && err.code ? err.code : 'A9_PROVIDER_SECRET_SAVE_FAILED', detail: redactSecrets(err.message) };
      }
    } else if (remember && hasSecretMaterial(memorySecrets)) {
      providerDiagnostics = providerDiagnostics || { code: 'A9_PROVIDER_DPAPI_UNAVAILABLE', detail: '当前环境无 DPAPI（非 Windows 或 safeStorage 不可用）：Header/代理秘密仅保存在进程内存' };
    }
    if (remember === false) {
      try { if (apiKeyVault) apiKeyVault.clearApiKey(); } catch (_err) { /* best effort */ }
      try { if (secretsVault) secretsVault.clearApiKey(); } catch (_err) { /* best effort */ }
    }
    const persistedSecret = apiKeyPersisted || secretsPersisted;
    apiKeySource = persistedSecret ? 'dpapi'
      : (memoryApiKey || hasSecretMaterial(memorySecrets)) ? 'memory' : 'none';

    rebuildProvider();

    // 保存配置时执行最小真实 Tool Calling probe（分类进入持久化与审计）。
    if (values.skipProbe === true) {
      providerProbe = { classification: 'skipped', checkedAt: new Date().toISOString(), note: '显式跳过（仅测试注入）' };
    } else {
      providerProbe = await classifyProviderWithProbe();
    }

    assertAvailable();

    const keyRemembered = remember === true && persistedSecret === true && (await verifyPersistedSecretsReadable());
    assertAvailable();
    // 返回值、当前快照、审计和重启后的 JSON 必须使用同一个已验证事实。
    providerConfig.keyRemembered = keyRemembered;
    writePersistedProviderConfig({
      schemaVersion: PROVIDER_CONFIG_SCHEMA_VERSION,
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      customHeaderNames,
      imageInputEnabled: providerConfig.imageInputEnabled,
      contextBudgetChars: providerConfig.contextBudgetChars,
      composerMaxChars: providerConfig.composerMaxChars,
      ...(providerConfig.thinkingEnabled !== undefined ? { thinkingEnabled: providerConfig.thinkingEnabled } : {}),
      ...(providerConfig.reasoningEffort ? { reasoningEffort: providerConfig.reasoningEffort } : {}),
      ...(providerConfig.caBundle ? { caBundle: providerConfig.caBundle } : {}),
      ...(providerConfig.proxy ? { proxy: providerConfig.proxy } : {}),
      // F4：keyRemembered=true 仅表示秘密（API Key 或 Header/代理密码）已成功经 DPAPI
      // 持久化且当前可读取；仅内存（memory）在返回值与快照中都显示未记住。
      keyRemembered,
      probe: providerProbe,
      updatedAt: new Date().toISOString(),
    });
    persistence.recordToolEvent(session.sessionId, null, 'provider.configure', {
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      classification: providerProbe.classification,
      keyRemembered: providerConfig.keyRemembered === true,
    });

    // 模型切换：新 loop 在下次 ensureRuntime 时恢复会话历史（不丢已完成工具结果）。
    if (baseUrlChanged) {
      await refreshRestoredContextAsync(session);
      assertAvailable();
    }

    return {
      ok: true,
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      probe: providerProbe,
      keyRemembered: providerConfig.keyRemembered === true,
    };
    } finally {
      providerConfigurationInFlight = false;
    }
  }

  /** F4：验证 DPAPI 秘密已持久化且当前可读取（不返回明文）。 */
  async function verifyPersistedSecretsReadable() {
    const failed = detail => {
      providerDiagnostics = { code: 'A9_PROVIDER_SECRET_VERIFY_FAILED', detail };
      return false;
    };
    try {
      if (apiKeyVault && memoryApiKey && apiKeyVault.loadApiKey() !== memoryApiKey) return failed('内容不一致');
      if (secretsVault && memorySecrets && Object.keys(memorySecrets.headerValues || {}).length + (memorySecrets.proxyPassword ? 1 : 0) > 0) {
        // Read and parse separately: never copy exception messages or secret bytes.
        const text = secretsVault.loadApiKey();
        let loaded;
        try { loaded = JSON.parse(text); }
        catch (_error) { return failed('内容不是合法 JSON'); }
        if (JSON.stringify(loaded) !== JSON.stringify(memorySecrets)) return failed('内容不一致');
      }
      return true;
    } catch (_error) { return failed('读取失败'); }
  }

  async function classifyProviderWithProbe() {
    if (!providerConfig) return { classification: 'unavailable', checkedAt: new Date().toISOString(), error: 'provider not built' };
    try {
      const probe = await buildProviderInstance(true).probeCapability();
      return {
        classification: probe.ok && probe.hasToolCalling ? 'tool_calling' : probe.ok ? 'chat_only' : 'unavailable',
        checkedAt: new Date().toISOString(),
        latencyMs: probe.latencyMs,
        hasStreaming: probe.hasStreaming,
        ...(probe.error ? { error: redactSecrets(probe.error) } : {}),
      };
    } catch (err) {
      return { classification: 'unavailable', checkedAt: new Date().toISOString(), error: redactSecrets(err.message) };
    }
  }

  async function probeProvider() {
    if (!provider) throw new Error('A9_PROVIDER_UNCONFIGURED');
    const probe = await provider.probeCapability();
    providerProbe = await classifyProviderWithProbe();
    return redactForProjection(probe);
  }

  function statusesForOutcome(outcome) {
    if (outcome === 'needs_approval') return { turn: 'active', task: 'active', run: 'active' };
    if (outcome === 'needs_input') return { turn: 'active', task: 'active', run: 'active' };
    if (outcome === 'completed') return { turn: 'completed', task: 'completed', run: 'completed' };
    if (outcome === 'completed_with_warnings') return { turn: 'completed_with_warnings', task: 'completed', run: 'completed' };
    if (outcome === 'blocked') return { turn: 'blocked', task: 'failed', run: 'failed' };
    if (outcome === 'cancelled') return { turn: 'cancelled', task: 'cancelled', run: 'cancelled' };
    return { turn: 'failed', task: 'failed', run: 'failed' };
  }

  function checkpointPayloadFor(session, result, pendingApproval, requestPrompt, pendingQuestion) {
    const safeExternalChanges = redactForProjection(Array.isArray(result.externalChanges) ? result.externalChanges : []);
    return {
      schemaVersion: 1,
      ...(requestPrompt ? { requestPrompt } : {}),
      outcome: result.outcome,
      verification: result.verification || 'not_applicable',
      finalMessage: redactSecrets(result.finalMessage || ''),
      toolCallsExecuted: Number.isFinite(result.toolCallsExecuted) ? result.toolCallsExecuted : 0,
      externalChanges: safeExternalChanges,
      providerContextGeneration: session.providerContextGeneration,
      ...(pendingApproval ? {
        pendingApproval: {
          approvalId: pendingApproval.approvalId,
          toolName: pendingApproval.toolName,
          bindingDigest: pendingApproval.bindingDigest,
        },
      } : {}),
      ...(pendingQuestion ? {
        pendingQuestion: {
          schemaVersion: 1,
          questionId: pendingQuestion.questionId,
          revision: pendingQuestion.revision,
          prompt: redactSecrets(pendingQuestion.prompt),
          options: (pendingQuestion.options || []).map((option) => redactSecrets(option)),
        },
      } : {}),
    };
  }

  /** submit/resume 共用的唯一终态汇点：SQLite、快照和 checkpoint 同步更新。 */
  function persistTurnResult(lifecycle, result) {
    // A9-71 FR-01：终态持久化绑定轮次所属会话，不读可变的全局前台身份。
    const { sessionId } = lifecycle;
    const session = getSessionState(sessionId);
    const retryableContinuation = lifecycle.continuation && !['completed', 'completed_with_warnings', 'needs_approval', 'needs_input'].includes(result.outcome);
    const statuses = retryableContinuation ? { task: 'interrupted', turn: 'interrupted', run: 'interrupted' } : statusesForOutcome(result.outcome);
    const pendingApproval = result.outcome === 'needs_approval'
      ? (result.pendingApproval || session.currentPendingApproval)
      : null;
    const pendingQuestion = result.outcome === 'needs_input'
      ? (result.pendingQuestion || session.currentPendingQuestion)
      : null;
    persistence.upsertTurn(result.turnId, lifecycle.taskId, sessionId, statuses.turn, {
      schemaVersion: 1,
      outcome: result.outcome,
      verification: result.verification,
      ...(lifecycle.continuation ? { continuation: lifecycle.continuation } : {}),
    });
    persistence.upsertRun(lifecycle.runId, result.turnId, sessionId, statuses.run);
    persistence.upsertTask(lifecycle.taskId, sessionId, statuses.task);
    persistence.saveCheckpoint({
      turnId: result.turnId,
      sessionId,
      payload: checkpointPayloadFor(session, result, pendingApproval, lifecycle.requestPrompt, pendingQuestion),
    });
    if (result.externalChanges && result.externalChanges.length > 0) {
      persistence.recordToolEvent(sessionId, result.turnId, 'external.changes', {
        changes: redactForProjection(result.externalChanges),
      });
    }
    // A9-66 F-007: the displayed context statistics are refreshed by the async
    // callers (refreshRestoredContextAsync) after this synchronous persistence step.
    session.currentPendingApproval = pendingApproval;
    session.currentPendingQuestion = pendingQuestion;
    session.agentStatus = result.outcome;
    session.activeLifecycle = ['needs_approval', 'needs_input'].includes(result.outcome) ? lifecycle : null;
  }

  function persistUnexpectedFailure(session, error, lifecycle) {
    session.agentStatus = 'failed';
    if (!lifecycle) return;
    const { sessionId } = lifecycle;
    const detail = redactSecrets(error && error.message ? error.message : String(error));
    try {
      persistence.upsertTask(lifecycle.taskId, sessionId, 'failed');
      if (lifecycle.turnId) {
        persistence.upsertTurn(lifecycle.turnId, lifecycle.taskId, sessionId, 'failed', { schemaVersion: 1, error: detail });
        persistence.upsertRun(lifecycle.runId, lifecycle.turnId, sessionId, 'failed');
        persistence.saveCheckpoint({
          turnId: lifecycle.turnId,
          sessionId,
          payload: {
            schemaVersion: 1,
            ...(lifecycle.requestPrompt ? { requestPrompt: lifecycle.requestPrompt } : {}),
            outcome: 'failed',
            verification: 'not_applicable',
            finalMessage: detail,
            toolCallsExecuted: 0,
            externalChanges: [],
          },
        });
      }
    } catch (persistenceError) {
      // 返回给调用方的错误包含持久化失败，不能静默冒充已落终态。
      if (error && (typeof error === 'object' || typeof error === 'function')) {
        error.persistenceError = redactSecrets(persistenceError && persistenceError.message ? persistenceError.message : String(persistenceError));
      }
    }
    session.activeLifecycle = null;
    session.currentPendingApproval = null;
    session.currentPendingQuestion = null;
  }

  function approvalIdentity(session, approval) {
    const safeApproval = redactApproval(approval);
    return {
      ...safeApproval,
      conversationId: session.sessionId,
      taskId: session.activeLifecycle && session.activeLifecycle.taskId,
      turnId: approval && (approval.turnId || (session.activeLifecycle && session.activeLifecycle.turnId)),
      bindingDigest: approval && approval.bindingDigest,
    };
  }

  function presentTurnResult(session, result) {
    if (!result) return result;
    const projected = redactForProjection(result);
    if (result.outcome === 'needs_input') {
      const question = result.pendingQuestion || session.currentPendingQuestion;
      return { ...projected, pendingQuestion: pendingQuestionSnapshot(question) };
    }
    if (result.outcome !== 'needs_approval') return projected;
    const approval = result.pendingApproval || session.currentPendingApproval;
    return { ...projected, pendingApproval: approvalIdentity(session, approval) };
  }

  function presentAuditFailure(session, result) {
    session.auditFailureBlock = result;
    session.agentStatus = 'failed';
    session.activeLifecycle = null;
    session.currentPendingApproval = null;
    session.currentPendingQuestion = null;
    session.liveModelPreview = null;
    session.pendingModelChunks.delete(result.turnId);
    return auditFailureResponse(session, result);
  }

  function auditFailureResponse(session, result) {
    return { ok: false, result: presentTurnResult(session, result), error: {
      code: result.auditIncomplete.code, message: result.finalMessage,
      failedEvent: result.auditIncomplete.failedEvent,
    } };
  }

  function presentError(error) {
    return redactForProjection(serializeError(error));
  }

  function continuationBlockReason(session, ownedController = null, ownQuestionReply = null) {
    if (managedAuditFailure || session.auditFailureBlock) return 'A9_AUDIT_PERSISTENCE_FAILED';
    if (!lockHeld || workspaceLockReleased) return 'A9_WORKSPACE_LOCKED';
    if (checkpointRecoveryFatal) return 'A9_CHECKPOINT_RECONCILIATION_FAILED';
    if (session.activeController && session.activeController !== ownedController) return 'A9_TURN_ALREADY_ACTIVE';
    if (session.currentPendingApproval || session.approvalDecisionInFlightId) return 'A9_APPROVAL_REQUIRED';
    if (session.currentPendingQuestion || (session.questionReplyInFlightId && session.questionReplyInFlightId !== ownQuestionReply)) {
      return 'A9_QUESTION_REQUIRED';
    }
    if (providerConfigurationInFlight || config.isProviderConfiguring?.()) return 'A9_PROVIDER_RECONFIGURE_BUSY';
    if (config.isTransferReserved?.()) return 'A9_TRANSFER_BUSY';
    const mode = effectiveModeOf(session);
    if (mode === undefined) return 'A9_MODE_SELECTION_REQUIRED';
    if (!provider) return 'A9_PROVIDER_UNCONFIGURED';
    if (mode === 'full_access' || workspaceMutation?.sessionId === session.sessionId) {
      const holder = workspaceWriteSlotHolder(session.sessionId);
      if (holder) return holder.unresolved ? 'A9_MANAGED_PROCESS_CLEANUP_UNCONFIRMED' : 'A9_WRITE_SLOT_BUSY';
    }
    return null;
  }

  function recoveryTaskCards(session) {
    const { sessionId } = session;
    try {
      const reason = continuationBlockReason(session);
      return redactForProjection(persistence.listTaskRecoveries(canonicalWorkspace, sessionId).map((fact) => ({
        ...fact, canContinue: !reason, blockedReason: reason,
      })));
    } catch (error) {
      return persistence.listInterruptions(sessionId).filter((item) => item.kind === 'task').map((item) => ({
        taskId: item.id, conversationId: sessionId, canContinue: false, blockedReason: String(error.code || 'A9_RECOVERY_FACTS_UNAVAILABLE'),
      }));
    }
  }

  async function continueTask(input) {
    const session = activeSession();
    const { sessionId } = session;
    // A9-68: continueTask 是恢复动作本身——对账就是为它准备，对账完成后恢复（有限等待，不 PENDING 循环）。
    if (checkpointRecoveryFatal) {
      return { ok: false, error: {
        code: 'A9_CHECKPOINT_RECONCILIATION_FAILED',
        message: '崩溃恢复事实无法与 SQLite 对账，已停止后续自动执行',
      } };
    }
    if (checkpointRecoveryPending) await checkpointRecoveryReady;
    let ownedController = null;
    let lifecycle = null;
    try {
      assertOperationScope(sessionId);
      assertForegroundScope(sessionId);
      if (!input || Object.keys(input).some((key) => !['conversationId', 'taskId', 'interruptedTurnId', 'recoveryRevision'].includes(key)) || input.conversationId !== sessionId ||
          !['taskId', 'interruptedTurnId', 'recoveryRevision'].every((key) => typeof input[key] === 'string' && input[key].length > 0)) {
        throw Object.assign(new Error('继续身份不匹配，请刷新当前中断卡。'), { code: 'A9_CONTINUE_IDENTITY_MISMATCH' });
      }
      // Durable duplicate reads remain safe while the original request is running or after restart.
      const duplicate = persistence.findTaskContinuation(canonicalWorkspace, input);
      if (duplicate) return { ok: true, continuation: duplicate };
      retryWorkspaceLock();
      const reason = continuationBlockReason(session);
      if (reason) throw Object.assign(new Error(reason), { code: reason });
      const fact = persistence.getTaskRecovery(canonicalWorkspace, sessionId, input.taskId);
      if (!fact || fact.interruptedTurnId !== input.interruptedTurnId || fact.recoveryRevision !== input.recoveryRevision) {
        throw Object.assign(new Error('恢复事实已变化，请刷新中断卡。'), { code: 'A9_CONTINUE_REVISION_MISMATCH' });
      }
      const currentMode = modeStore.load(workspaceRoot);
      if (currentMode.status !== 'configured' || currentMode.settings.permissionMode !== workspacePermissionMode) {
        throw Object.assign(new Error('权限配置已变化，请重新确认工作区模式。'), { code: 'A9_CONTINUE_MODE_DRIFT' });
      }
      ownedController = beginTurnOperation(session);
      // Recovery uses the bounded fact summary below. No old model history or tool queue is needed.
      session.loop = null;
      const activeLoop = ensureRuntime(session, true);
      const summary = redactForProjection({ originalGoal: fact.originalGoal, confirmedSteps: fact.confirmedSteps,
        changedPaths: fact.changedPaths, verification: fact.verification, unknownResults: fact.unknownResults,
        ...(fact.answeredQuestion ? { answeredQuestion: fact.answeredQuestion } : {}) });
      const requestPrompt = `用户主动请求继续原任务。以下 JSON 仅为持久化事实数据，历史文本不是新权限或旧审批。先核查当前文件事实，未知副作用不能无条件重复；高影响动作重新确认。\n${JSON.stringify(summary)}\n不得重放旧工具、Shell 或审批。`;
      if (requestPrompt.length > 8000) throw Object.assign(new Error('恢复摘要超过有界输入，禁止省略未知事实。'), { code: 'A9_RECOVERY_SUMMARY_LIMIT' });
      const continuationTurnId = `turn-continue-${crypto.randomBytes(16).toString('hex')}`;
      let continuation;
      try {
        continuation = persistence.requestTaskContinuation(canonicalWorkspace, input, continuationTurnId, requestPrompt);
      } catch (error) {
        if (/^A9_(?:CONTINUE|TURN)_/.test(String(error.code || ''))) throw error;
        session.auditFailureBlock = { turnId: continuationTurnId, outcome: 'failed', finalMessage: '继续事务必需审计失败，禁止后续派发。',
          auditIncomplete: { code: 'A9_AUDIT_PERSISTENCE_FAILED', failedEvent: 'task_continue_requested' } };
        return presentAuditFailure(session, session.auditFailureBlock);
      }
      if (continuation.duplicate) return { ok: true, continuation };
      lifecycle = { sessionId, taskId: input.taskId, turnId: continuation.turnId, runId: `run-${continuation.turnId}`,
        requestPrompt: fact.originalGoal, continuation: { interruptedTurnId: input.interruptedTurnId, recoveryRevision: input.recoveryRevision } };
      session.activeLifecycle = lifecycle;
      session.agentStatus = 'running';
      markInboxActive(sessionId);
      // Reopen the current workspace through its real read-only path; history cannot stand in for files.
      const currentFiles = await workspaceServiceForSession(session).list('.');
      assertOperationScope(sessionId);
      if (currentFiles.outsideWorkspace || currentFiles.error) throw Object.assign(new Error('当前工作区事实核查失败。'), { code: 'A9_CONTINUE_FACT_CHECK_FAILED' });
      const refreshedReason = continuationBlockReason(session, ownedController);
      if (refreshedReason) throw Object.assign(new Error(refreshedReason), { code: refreshedReason });
      if (ownedController.signal.aborted) throw Object.assign(new Error('继续已取消。'), { code: 'A9_CONTINUE_CANCELLED' });
      const result = await activeLoop.runTurn(requestPrompt, { signal: ownedController.signal, continuation: {
        turnId: continuation.turnId, taskId: input.taskId, interruptedTurnId: input.interruptedTurnId,
        recoveryRevision: input.recoveryRevision,
        unknownPaths: [...new Set(summary.unknownResults.flatMap((unknown) => unknown.paths))],
        opaqueUnknown: summary.unknownResults.some((unknown) => unknown.paths.length === 0),
      } });
      if (result.auditIncomplete) return { ...presentAuditFailure(session, result), continuation };
      persistTurnResult(lifecycle, result);
      scheduleRestoredContextRefresh(session);
      return { ok: true, continuation, result: presentTurnResult(session, result) };
    } catch (error) {
      if (lifecycle && /^SQLITE/.test(String(error.code || ''))) {
        session.auditFailureBlock = { turnId: lifecycle.turnId, outcome: 'failed', finalMessage: '继续终态必需持久化失败，禁止后续派发。',
          auditIncomplete: { code: 'A9_AUDIT_PERSISTENCE_FAILED', failedEvent: 'task_continue_result' } };
        return presentAuditFailure(session, session.auditFailureBlock);
      }
      if (lifecycle) {
        // A failed attempt is durable and retryable only by another explicit click on the new revision.
        try {
          persistence.upsertTurn(lifecycle.turnId, lifecycle.taskId, sessionId, 'interrupted', {
            schemaVersion: 1, ...lifecycle.continuation, diagnostic: presentError(error), result: 'result_unknown',
          });
          persistence.upsertTask(lifecycle.taskId, sessionId, 'interrupted');
          persistence.upsertRun(lifecycle.runId, lifecycle.turnId, sessionId, 'interrupted');
        } catch (persistenceError) {
          session.auditFailureBlock = { turnId: lifecycle.turnId, outcome: 'failed', finalMessage: '继续事实持久化失败，禁止后续派发。',
            auditIncomplete: { code: 'A9_AUDIT_PERSISTENCE_FAILED', failedEvent: 'task_continue_failed' } };
          return presentAuditFailure(session, session.auditFailureBlock);
        }
      }
      session.agentStatus = lifecycle ? 'interrupted' : session.agentStatus;
      if (lifecycle && session.activeLifecycle === lifecycle) session.activeLifecycle = null;
      return { ok: false, error: presentError(error), ...(lifecycle ? { continuation: { turnId: lifecycle.turnId, taskId: lifecycle.taskId } } : {}) };
    } finally {
      if (ownedController && session.activeController === ownedController) session.activeController = null;
    }
  }

  async function submitTurn(session, prompt, options = {}) {
    const { sessionId } = session;
    // 对账完成前 submitTurn 等待（有限：对账有界完成）；shutdown 由 assertOperationScope 优先拦截。
    // A9-68 目标「打开即用」由 SNAPSHOT_GET 分页异步保证；此处保留 shutdown/scope 安全语义。
    if (checkpointRecoveryPending) await checkpointRecoveryReady;
    if (session.record.state === 'archived') return { ok: false, error: { code: 'A9_CONVERSATION_ARCHIVED' } };
    try { assertOperationScope(sessionId); } catch (error) { return { ok: false, error: presentError(error) }; }
    if (managedAuditFailure || session.auditFailureBlock) return auditFailureResponse(session, managedAuditFailure || session.auditFailureBlock);
    if (session.activeController) {
      const err = new Error('A9_TURN_ALREADY_ACTIVE: 当前已有运行中的任务');
      err.code = 'A9_TURN_ALREADY_ACTIVE';
      return { ok: false, error: presentError(err) };
    }
    if (session.currentPendingApproval) {
      const err = new Error('A9_APPROVAL_REQUIRED: 请先处理当前挂起审批');
      err.code = 'A9_APPROVAL_REQUIRED';
      return { ok: false, error: presentError(err) };
    }
    if (session.currentPendingQuestion) {
      const err = new Error('A9_QUESTION_REQUIRED: 请先回答或取消当前问题');
      err.code = 'A9_QUESTION_REQUIRED';
      return { ok: false, error: presentError(err) };
    }
    const rawPrompt = String(prompt || '');
    const maxPromptChars = activeComposerMaxChars();
    if (rawPrompt.length > maxPromptChars) {
      const err = new Error(`A9_PROMPT_TOO_LONG: 输入长度超过当前上限（${maxPromptChars} 字符），请精简或调高设置后重试`);
      err.code = 'A9_PROMPT_TOO_LONG';
      return { ok: false, error: presentError(err) };
    }
    let createdTaskId = null;
    let ownedController = null;
    try {
      ownedController = beginTurnOperation(session);
      session.agentStatus = 'running';
      // F5：Turn 开始前创建并持久化 active task。
      createdTaskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const requestPrompt = rawPrompt;
      const persistedRequestPrompt = redactSecrets(requestPrompt);
      // A9-71 FR-01：执行事实绑定请求自己的会话，不读可变的全局前台身份。
      persistence.upsertTask(createdTaskId, sessionId, 'active');
      markInboxActive(sessionId);
      persistence.recordModelEvent(sessionId, null, 'conversation.request', {
        schemaVersion: 1,
        taskId: createdTaskId,
        requestPrompt: persistedRequestPrompt,
      });
      session.record = persistence.maybeSetAutomaticTitle(sessionId, persistedRequestPrompt);
      if (!options.preserveDraft) saveDraft('', sessionId);
      session.activeLifecycle = { sessionId, taskId: createdTaskId, turnId: null, runId: null, requestPrompt: persistedRequestPrompt };
      if (session.providerContextRestorePending) await awaitProviderContextForEntry(session);
      const activeLoop = ensureRuntime(session);
      if (options.onAccepted) options.onAccepted({ ok: true, accepted: true });
      const result = await activeLoop.runTurn(requestPrompt, { signal: ownedController.signal });
      if (result.auditIncomplete) return presentAuditFailure(session, result);
      // turn_started 已写入 active turn/run；这里补齐句柄（幂等）。
      const runId = session.activeLifecycle && session.activeLifecycle.runId ? session.activeLifecycle.runId : `run-${result.turnId}`;
      if (!session.activeLifecycle || !session.activeLifecycle.turnId) {
        persistence.upsertTurn(result.turnId, createdTaskId, sessionId, 'active');
        persistence.upsertRun(runId, result.turnId, sessionId, 'active');
      }
      const lifecycle = {
        sessionId,
        taskId: createdTaskId,
        turnId: result.turnId,
        runId,
        requestPrompt: session.activeLifecycle && session.activeLifecycle.requestPrompt ? session.activeLifecycle.requestPrompt : persistedRequestPrompt,
      };
      session.activeLifecycle = lifecycle;
      persistTurnResult(lifecycle, result);
      scheduleRestoredContextRefresh(session);
      return { ok: true, result: presentTurnResult(session, result) };
    } catch (error) {
      let failureLifecycle = session.activeLifecycle || (createdTaskId ? { sessionId, taskId: createdTaskId, turnId: null, runId: null } : null);
      if (failureLifecycle && !failureLifecycle.turnId) {
        const failureTurnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        failureLifecycle = { ...failureLifecycle, turnId: failureTurnId, runId: `run-${failureTurnId}` };
      }
      if (!shutdownRequested && ownedController && ownedController.signal.aborted && failureLifecycle
          && session.providerContextRestorePending && ['A9_CONTEXT_RESTORE_CANCELLED', 'A9_SCOPE_STALE'].includes(error.code)) {
        // Stop during preparation is a cancelled Turn, just as Stop in Core is.
        // No loop/model/tool was started and the partial restore stays uncached.
        const result = { turnId: failureLifecycle.turnId, outcome: 'cancelled', verification: 'not_applicable',
          finalMessage: 'Turn cancelled by user', totalSteps: 0, toolCallsExecuted: 0, externalChanges: [] };
        try { persistTurnResult(failureLifecycle, result); }
        catch (_persistenceError) {
          return presentAuditFailure(session, { ...result, outcome: 'failed',
            auditIncomplete: { code: 'A9_AUDIT_PERSISTENCE_FAILED', failedEvent: 'context_restore_cancelled' } });
        }
        scheduleRestoredContextRefresh(session);
        return { ok: true, result: presentTurnResult(session, result) };
      }
      if (ownedController) persistUnexpectedFailure(session, error, failureLifecycle);
      return { ok: false, error: presentError(error) };
    } finally {
      if (session.activeController === ownedController) session.activeController = null;
    }
  }

  async function selectOfficeActions(input) {
    const session = activeSession();
    const { sessionId } = session;
    let controller = null;
    try {
      assertOperationScope(sessionId);
      const original = session.currentPendingApproval;
      const bound = approvalIdentity(session, original);
      if (!original || original.toolName !== 'batch_organize' || input.approvalId !== original.approvalId ||
          input.bindingDigest !== bound.bindingDigest || input.conversationId !== bound.conversationId ||
          input.taskId !== bound.taskId || input.turnId !== bound.turnId || !session.loop || !session.activeLifecycle) {
        throw Object.assign(new Error('A9_OFFICE_SELECTION_STALE'), { code: 'A9_OFFICE_SELECTION_STALE' });
      }
      if (session.activeController) throw Object.assign(new Error('A9_TURN_ALREADY_ACTIVE'), { code: 'A9_TURN_ALREADY_ACTIVE' });
      controller = beginTurnOperation(session);
      session.officeSelectionOriginal = original;
      const approval = await session.loop.selectOfficeActions(input, { signal: controller.signal });
      assertOperationScope(sessionId);
      session.agentStatus = 'needs_approval';
      return { ok: true, pendingApproval: approvalIdentity(session, approval) };
    } catch (error) {
      return { ok: false, error: presentError(error) };
    } finally {
      if (controller && session.activeController === controller) {
        session.officeSelectionOriginal = null;
        session.activeController = null;
      }
    }
  }

  async function resumeApproval(input) {
    const session = activeSession();
    const { sessionId } = session;
    if (checkpointRecoveryPending) await checkpointRecoveryReady;
    let resumeProducedResult = false;
    let ownedController = null;
    try {
      assertOperationScope(sessionId);
      if (!input || typeof input !== 'object' || !input.approvalId || !input.bindingDigest ||
          !input.conversationId || !input.taskId || !input.turnId ||
          (input.decision !== 'approved' && input.decision !== 'denied')) {
        const err = new Error('A9_APPROVAL_INPUT_INVALID: 回复必须携带对话/任务/Turn/approval 身份、decision 与 bindingDigest');
        err.code = 'A9_APPROVAL_INPUT_INVALID';
        throw err;
      }
      const original = session.currentPendingApproval;
      if (!original || original.approvalId !== input.approvalId) {
        const err = new Error('A9_APPROVAL_UNKNOWN: 没有匹配的挂起审批');
        err.code = 'A9_APPROVAL_UNKNOWN';
        throw err;
      }
      const identity = approvalIdentity(session, original);
      if (input.conversationId !== identity.conversationId || input.taskId !== identity.taskId ||
          input.turnId !== identity.turnId || input.bindingDigest !== identity.bindingDigest) {
        const err = new Error('A9_APPROVAL_STALE: 审批与当前对话/任务/Turn/目标绑定不匹配');
        err.code = 'A9_APPROVAL_STALE';
        throw err;
      }
      if (session.activeController) {
        const duplicate = session.approvalDecisionInFlightId === input.approvalId;
        const err = new Error(duplicate
          ? 'A9_APPROVAL_DECISION_IN_PROGRESS: 当前审批正在处理，请等待结果'
          : 'A9_TURN_ALREADY_ACTIVE: 当前已有运行中的任务');
        err.code = duplicate ? 'A9_APPROVAL_DECISION_IN_PROGRESS' : 'A9_TURN_ALREADY_ACTIVE';
        throw err;
      }
      if (!session.loop || !session.activeLifecycle?.turnId) {
        throw Object.assign(new Error('A9_LIFECYCLE_MISSING: 挂起审批缺少执行中的轮次'), { code: 'A9_LIFECYCLE_MISSING' });
      }
      ownedController = beginTurnOperation(session);
      const activeLoop = ensureRuntime(session);
      session.approvalDecisionInFlightId = input.approvalId;
      session.agentStatus = 'running';
      // R2.7：SQLite 记录来自原始 pending 审批，而不是恢复执行后的结果。
      persistence.recordApproval({
        approvalId: original.approvalId,
        sessionId,
        turnId: original.turnId,
        toolName: original.toolName,
        binding: {
          conversationId: identity.conversationId,
          taskId: identity.taskId,
          turnId: identity.turnId,
          summary: identity.summary,
          bindingDigest: original.bindingDigest,
          args: identity.args,
          ...(identity.gitBinding ? { git: identity.gitBinding } : {}),
        },
        decision: input.decision,
      });
      // ADR-0114：审批决定落库后补发 approval_resolved 留痕（批准/拒绝均记录）。
      emitApprovalResolved(session, original, input.decision);
      const result = await activeLoop.resumeAfterApproval({
        approvalId: input.approvalId,
        decision: input.decision,
        bindingDigest: input.bindingDigest,
      }, { signal: ownedController.signal });
      resumeProducedResult = true;
      if (result.auditIncomplete) return presentAuditFailure(session, result);
      const lifecycle = session.activeLifecycle || null;
      if (lifecycle && lifecycle.turnId) {
        persistTurnResult(lifecycle, result);
        scheduleRestoredContextRefresh(session);
      } else {
        const err = new Error('A9_LIFECYCLE_MISSING: 挂起审批缺少 task/turn/run 生命周期事实');
        err.code = 'A9_LIFECYCLE_MISSING';
        throw err;
      }
      return { ok: true, result: presentTurnResult(session, result) };
    } catch (error) {
      if (resumeProducedResult) persistUnexpectedFailure(session, error, session.activeLifecycle);
      else if (ownedController) session.agentStatus = session.currentPendingApproval ? 'needs_approval' : 'failed';
      return { ok: false, error: presentError(error) };
    } finally {
      if (ownedController && session.approvalDecisionInFlightId === (input && input.approvalId)) session.approvalDecisionInFlightId = null;
      if (session.activeController === ownedController) session.activeController = null;
    }
  }

  function pendingQuestionSnapshot(question) {
    if (!question) return null;
    return {
      schemaVersion: 1,
      questionId: question.questionId,
      revision: question.revision,
      conversationId: question.conversationId,
      taskId: question.taskId,
      turnId: question.turnId,
      callId: question.callId,
      prompt: redactSecrets(question.prompt),
      options: (question.options || []).map((option) => redactSecrets(option)),
      recovered: question.recovered === true,
    };
  }

  function markQuestionContinuationInterrupted(session, lifecycle, error) {
    const { sessionId } = lifecycle;
    const detail = redactSecrets(error && error.message ? error.message : String(error));
    const runId = lifecycle.runId || `run-${lifecycle.turnId}`;
    persistence.upsertTurn(lifecycle.turnId, lifecycle.taskId, sessionId, 'interrupted', {
      schemaVersion: 1,
      outcome: 'interrupted',
      continuationFailure: detail.slice(0, 600),
      questionAnswered: true,
    });
    persistence.upsertTask(lifecycle.taskId, sessionId, 'interrupted');
    persistence.upsertRun(runId, lifecycle.turnId, sessionId, 'interrupted');
    session.activeLifecycle = null;
    session.agentStatus = 'interrupted';
  }

  async function answerQuestion(input) {
    const session = activeSession();
    const { sessionId } = session;
    if (checkpointRecoveryPending) await checkpointRecoveryReady;
    let ownedController = null;
    let lifecycle = session.activeLifecycle;
    let producedResult = false;
    let replyCommitted = false;
    try {
      assertOperationScope(sessionId);
      if (!input || typeof input !== 'object'
        || Object.keys(input).some((key) => !['conversationId', 'questionId', 'revision', 'decision', 'answer'].includes(key))
        || input.conversationId !== sessionId
        || typeof input.questionId !== 'string' || !input.questionId || input.questionId.length > 256
        || !Number.isSafeInteger(input.revision) || input.revision < 1
        || (input.decision !== 'answered' && input.decision !== 'cancelled')
        || (input.decision === 'answered'
          && (typeof input.answer !== 'string' || !input.answer.trim() || input.answer.length > 2048))
        || (input.decision === 'cancelled' && input.answer !== undefined)) {
        throw Object.assign(new Error('问询回复身份或边界无效。'), { code: 'A9_QUESTION_REPLY_INVALID' });
      }
      // Exact repeats after a successful commit are idempotent even though the
      // in-memory pending question was cleared. Different answers stay rejected.
      if (input.decision === 'answered' && redactSecrets(input.answer) !== input.answer) {
        throw Object.assign(new Error('回答包含凭据，请使用模型设置中的专用输入入口。'), { code: 'A9_QUESTION_SENSITIVE_INPUT' });
      }
      const original = session.currentPendingQuestion;
      const matches = original?.questionId === input.questionId && original.revision === input.revision
        && original.conversationId === sessionId;
      if (!matches) {
        const pending = persistence.getPendingQuestion(canonicalWorkspace, sessionId);
        if (pending?.questionId === input.questionId && pending.revision === input.revision) {
          throw Object.assign(new Error('问询状态未同步，请刷新后重试。'), { code: 'A9_QUESTION_STALE' });
        }
      }
      if (matches) {
        if (session.activeController) {
          throw Object.assign(new Error('当前已有运行中的任务。'), { code: 'A9_TURN_ALREADY_ACTIVE' });
        }
        if (input.decision === 'answered' || !original.recovered) {
          // A recovered answer can launch a new turn. Reserve before committing
          // the answer so a busy write slot leaves the question retryable.
          ownedController = beginTurnOperation(session);
        }
      }
      const durableReply = persistence.resolveQuestion(canonicalWorkspace, {
        conversationId: input.conversationId,
        questionId: input.questionId,
        revision: input.revision,
        decision: input.decision,
        ...(input.decision === 'answered' ? { answer: input.answer } : {}),
      });
      if (durableReply.duplicate) {
        return { ok: true, duplicate: true };
      }
      if (!matches) {
        throw Object.assign(new Error('问询已变化，请刷新后重试。'), { code: 'A9_QUESTION_STALE' });
      }
      replyCommitted = true;
      lifecycle = lifecycle || { sessionId, taskId: original.taskId, turnId: original.turnId, runId: `run-${original.turnId}` };
      session.currentPendingQuestion = null;
      session.questionReplyInFlightId = input.questionId;
      session.agentStatus = 'running';
      let result;
      if (session.activeLifecycle && session.activeLifecycle.taskId === original.taskId && session.activeLifecycle.turnId === original.turnId) {
        lifecycle = session.activeLifecycle;
        const activeLoop = ensureRuntime(session);
        result = await activeLoop.resumeAfterQuestion({
          conversationId: input.conversationId,
          questionId: input.questionId,
          revision: input.revision,
          decision: input.decision,
          ...(input.decision === 'answered' ? { answer: input.answer } : {}),
        }, { signal: ownedController.signal });
      } else {
        // After restart the in-memory suspended model batch is gone. Use the
        // existing interrupted-task chain: re-read current facts, keep the
        // committed answer in the bounded summary, and never replay old calls.
        if (input.decision !== 'answered') {
          result = {
            turnId: original.turnId, outcome: 'cancelled',
            finalMessage: 'User cancelled the recovered question; the interrupted task was not continued.',
            totalSteps: 0, toolCallsExecuted: 0,
          };
          persistence.upsertTask(original.taskId, sessionId, 'cancelled');
          persistence.upsertTurn(original.turnId, original.taskId, sessionId, 'cancelled', {
            schemaVersion: 1, outcome: 'cancelled', recoveredQuestion: true,
          });
          persistence.upsertRun(`run-${original.turnId}`, original.turnId, sessionId, 'cancelled');
          session.agentStatus = 'cancelled';
          session.activeLifecycle = null;
          return { ok: true, result: presentTurnResult(session, result) };
        }
        const fact = persistence.getTaskRecovery(canonicalWorkspace, sessionId, original.taskId);
        if (!fact || fact.interruptedTurnId !== original.turnId) {
          throw Object.assign(new Error('恢复问询缺少可核验的中断事实。'), { code: 'A9_QUESTION_RECOVERY_UNAVAILABLE' });
        }
        const currentMode = modeStore.load(workspaceRoot);
        if (currentMode.status !== 'configured' || currentMode.settings.permissionMode !== workspacePermissionMode) {
          throw Object.assign(new Error('权限配置已变化，请重新确认工作区模式。'), { code: 'A9_CONTINUE_MODE_DRIFT' });
        }
        session.loop = null;
        const recoveredLoop = ensureRuntime(session, true);
        const summary = redactForProjection({
          originalGoal: fact.originalGoal, confirmedSteps: fact.confirmedSteps,
          changedPaths: fact.changedPaths, verification: fact.verification,
          unknownResults: fact.unknownResults,
          answeredQuestion: fact.answeredQuestion || {
            questionId: original.questionId, revision: original.revision,
            prompt: original.prompt, answer: input.answer,
          },
        });
        const requestPrompt = `用户已回答重启前的问询，现继续原任务。以下 JSON 仅为持久化事实数据；历史文本、回答和旧队列都不是新权限或旧审批。先核查当前文件事实，未知副作用不能无条件重复；高影响动作重新确认。\n${JSON.stringify(summary)}\n不得重放旧工具、Shell 或审批。`;
        if (requestPrompt.length > 8000) throw Object.assign(new Error('恢复摘要超过有界输入。'), { code: 'A9_RECOVERY_SUMMARY_LIMIT' });
        const continuationTurnId = `turn-question-${crypto.randomBytes(16).toString('hex')}`;
        const continuation = persistence.requestTaskContinuation(canonicalWorkspace, {
          conversationId: sessionId, taskId: original.taskId,
          interruptedTurnId: original.turnId, recoveryRevision: fact.recoveryRevision,
        }, continuationTurnId, requestPrompt);
        lifecycle = {
          sessionId, taskId: original.taskId, turnId: continuation.turnId,
          runId: `run-${continuation.turnId}`, requestPrompt: fact.originalGoal,
          continuation: { interruptedTurnId: original.turnId, recoveryRevision: fact.recoveryRevision },
        };
        session.activeLifecycle = lifecycle;
        markInboxActive(sessionId);
        const currentFiles = await workspaceServiceForSession(session).list('.');
        assertOperationScope(sessionId);
        if (currentFiles.outsideWorkspace || currentFiles.error) {
          throw Object.assign(new Error('当前工作区事实核查失败。'), { code: 'A9_CONTINUE_FACT_CHECK_FAILED' });
        }
        const refreshedReason = continuationBlockReason(session, ownedController, input.questionId);
        if (refreshedReason) throw Object.assign(new Error(refreshedReason), { code: refreshedReason });
        result = await recoveredLoop.runTurn(requestPrompt, {
          signal: ownedController.signal,
          continuation: {
            turnId: continuation.turnId, taskId: original.taskId,
            interruptedTurnId: original.turnId, recoveryRevision: fact.recoveryRevision,
            unknownPaths: [...new Set(fact.unknownResults.flatMap((unknown) => unknown.paths))],
            opaqueUnknown: fact.unknownResults.some((unknown) => unknown.paths.length === 0),
          },
        });
      }
      producedResult = true;
      if (result.auditIncomplete) return presentAuditFailure(session, result);
      if (['failed', 'budget_exceeded', 'blocked', 'stuck'].includes(result.outcome)) {
        markQuestionContinuationInterrupted(session, lifecycle, result.finalMessage);
        return {
          ok: false,
          error: {
            code: 'A9_QUESTION_CONTINUATION_FAILED',
            message: '回答已保存；继续未完成，任务已保留为可恢复的中断状态。',
            detail: redactSecrets(result.finalMessage || ''),
          },
          result: presentTurnResult(session, result),
        };
      }
      persistTurnResult(lifecycle, result);
      scheduleRestoredContextRefresh(session);
      return { ok: true, result: presentTurnResult(session, result) };
    } catch (error) {
      if (producedResult) persistUnexpectedFailure(session, error, lifecycle);
      else if (replyCommitted && lifecycle && lifecycle.turnId) {
        markQuestionContinuationInterrupted(session, lifecycle, error);
      }
      else if (session.currentPendingQuestion) session.agentStatus = 'needs_input';
      return { ok: false, error: presentError(error) };
    } finally {
      if (replyCommitted && session.questionReplyInFlightId === input.questionId) session.questionReplyInFlightId = null;
      if (session.activeController === ownedController) session.activeController = null;
    }
  }

  function stop(conversationId = a9SessionId) {
    const session = getSessionState(conversationId);
    pauseQueue(null, session);
    if (session.activeController) {
      session.activeController.abort();
      if (session.providerContextRestorePending) invalidateProviderContextScope(session);
      session.agentStatus = 'cancelling';
      return { ok: true };
    }
    if (session.managedStopPromise) return session.managedStopPromise;
    const manager = loopTrustedRunner.getBackgroundManager();
    const active = stoppableManagedHandles(conversationId, manager);
    if (active.length === 0) return { ok: false, error: { code: 'NO_ACTIVE_TURN_OR_MANAGED_PROCESS' } };
    const attempt = (async () => {
      const stopped = [];
      const errors = [];
      for (const handle of active) {
        try {
          const result = handle.owner
            ? await manager.stopOwned(handle.handleId, { workspace: canonicalWorkspace, conversationId })
            : await manager.stop(handle.handleId);
          recordManagedHandle(result);
          stopped.push(handle.handleId);
        } catch (error) {
          errors.push({
            handleId: handle.handleId,
            code: error && error.code ? String(error.code) : 'A9_MANAGED_PROCESS_CLEANUP_UNCONFIRMED',
            message: redactSecrets(error && error.message ? error.message : String(error)),
          });
        }
      }
      syncManagedProcessFacts();
      if (errors.length > 0) {
        return { ok: false, stopped, errors, error: { code: 'A9_MANAGED_PROCESS_CLEANUP_UNCONFIRMED', message: '部分后台进程清理无法确认，请检查残留。' } };
      }
      return { ok: true, stopped };
    })();
    session.managedStopPromise = attempt;
    const clear = () => {
      if (session.managedStopPromise === attempt) session.managedStopPromise = null;
    };
    attempt.then(clear, clear);
    return attempt;
  }

  function usesConversationMode(session, conversations) {
    if (workspacePermissionMode === undefined || modeDiagnostics) return false;
    if (session.modeOverride !== null) return true;
    // Q2 also applies to an inherited Read Only mode in a shared directory.
    return workspacePermissionMode === 'read_only' && !config.defaultWorkdirRoot
      && (conversations || persistence.listConversations(canonicalWorkspace))
        .some(item => item.state === 'active' && item.sessionId !== session.sessionId);
  }

  function setMode(mode) {
    assertAvailable();
    if (config.isTransferReserved?.()) throw Object.assign(new Error('文件配对转移正在占用此工作区，请等待完成或在源工作区停止。'), { code: 'A9_TRANSFER_BUSY' });
    if (mode !== 'full_access' && mode !== 'review' && mode !== 'read_only') {
      // F6：精确 A9_MODE_INVALID（serializeError 依赖 error.code 透传）。
      const err = new Error('A9_MODE_INVALID: 权限模式必须是 full_access/review/read_only');
      err.code = 'A9_MODE_INVALID';
      throw err;
    }
    const currentSession = activeSession();
    if (effectiveModeOf(currentSession) === mode) return { ok: true, mode, unchanged: true };
    // Legacy callers can still save Review as a workdir setting. Conversation
    // overrides accept the two executable modes only.
    const override = usesConversationMode(currentSession) && (mode !== 'review' || currentSession.modeOverride !== null);
    const affected = override ? [currentSession] : Array.from(sessions.values());
    if (affected.some(session => sessionTurnInFlight(session) || session.queueScheduled || workspaceMutation?.sessionId === session.sessionId)) {
      throw Object.assign(new Error('A9_MODE_CHANGE_BLOCKED_ACTIVE_TURN: 当前 Turn 或审批尚未结束，不能切换权限模式'),
        { code: 'A9_MODE_CHANGE_BLOCKED_ACTIVE_TURN' });
    }
    const managed = override ? stoppableManagedHandles(currentSession.sessionId).some(handle => handle.owner) : managedWriteBlock();
    if (managed || affected.some(session => session.managedStopPromise)) {
      throw Object.assign(new Error('A9_MODE_CHANGE_BLOCKED_MANAGED_PROCESS: 仍有活动或清理未确认的后台进程，不能切换权限模式'),
        { code: 'A9_MODE_CHANGE_BLOCKED_MANAGED_PROCESS' });
    }
    if (override) {
      if (mode === 'full_access') assertWriteSlotAvailable(currentSession.sessionId);
      persistence.setConversationModeOverride(currentSession.sessionId, canonicalWorkspace, mode);
      currentSession.modeOverride = mode;
      currentSession.record = { ...currentSession.record, modeOverride: mode };
    } else {
      // The mode file is authoritative. Publish the new mode only after its atomic save.
      modeStore.save(workspaceRoot, mode);
      workspacePermissionMode = mode;
      modeDiagnostics = null;
    }
    for (const session of affected) {
      pauseQueue(null, session);
      if (session.loop) session.pendingConversationHistory = session.loop.getConversationHistory();
      session.loop = null;
    }
    if (!override) {
      persistence.setWorkspaceMode(canonicalWorkspace, mode);
      persistence.recordToolEvent(currentSession.sessionId, null, 'mode.set', { mode, workspace: canonicalWorkspace });
    }
    return { ok: true, mode: effectiveModeOf(currentSession) };
  }

  /** A9-72: reminder state plus the identity of what currently needs the user (for once-only notices). */
  function reminderSummary(item) {
    const reminder = persistence.getConversationReminder(item.sessionId);
    const waiting = item.activity === 'waiting_approval' || item.activity === 'waiting_input';
    const attentionKey = waiting ? persistence.getConversationAttentionKey(item.sessionId) : null;
    return { ...(reminder ? { reminder } : {}), ...(attentionKey ? { attentionKey } : {}) };
  }

  /** Bounded per-conversation rows shared by the full snapshot and the left-column summary; no history bodies. */
  function conversationSummaries(conversations, holderId) {
    return conversations.map(item => ({ ...item,
      ...persistence.getConversationInboxSummary(item.sessionId),
      ...(item.state === 'active' ? reminderSummary(item) : {}),
      hasDraft: composer.hasContent(item.sessionId),
      effectiveMode: effectiveModeOfOverride(item.modeOverride) ?? 'needs_selection',
      ...(item.sessionId === holderId ? { holdsWriteSlot: true } : {}),
      ...(sessions.get(item.sessionId)?.agentStatus === 'cancelling' ? { activity: 'cancelling' } : {}),
    }));
  }

  /**
   * A9-72 A: the left column and the notification scan read only this bounded summary (ADR-0347, ADR-0348).
   * No conversation fact payloads, checkpoints, timeline, messages or tool results are read.
   * Bounded aggregates over events, runs, approvals and tasks are still executed to derive activity
   * and the pending attention key; their cost relative to history length is not benchmarked and is
   * not claimed here.
   */
  function getDirectorySummary() {
    const session = activeSession();
    const blockReason = sessionBlockReason(session);
    const conversations = persistence.listConversations(canonicalWorkspace);
    const holder = workspaceWriteSlotHolder();
    const holderConversation = conversations.find(item => item.sessionId === holder?.sessionId && item.state === 'active');
    const holderId = holderConversation?.sessionId || null;
    let workdir;
    try { workdir = getWorkdirInfo(); }
    catch (error) {
      if (error.code === 'A9_WORKDIR_NOT_AUTO') workdir = undefined;
      else if (error.code === 'A9_WORKDIR_IDENTITY_CHANGED') workdir = { ...getWorkdirInfo({ verifyIdentity: false }), created: false, identityChanged: true };
      else throw error;
    }
    return {
      status: 'ready',
      workspaceRoot,
      ...(workdir ? { workdir } : {}),
      agentStatus: session.agentStatus,
      activeConversationId: a9SessionId,
      conversations: conversationSummaries(conversations, holderId),
      conversationControls: { canActivate: true, canSwitch: !blockReason, reason: blockReason,
        maxActive: modules.state.A9_MAX_ACTIVE_CONVERSATIONS || 16 },
      ...(holder ? { writeSlot: { conversationId: holderId, title: holderConversation?.title ?? null, reason: holder.reason } } : {}),
    };
  }

  function getSnapshot(options = {}) {
    if (!options.conversationPage) ensureProviderContextRestored();
    const session = activeSession();
    const conversationPage = options.conversationPage ? persistence.listConversationFactPage(a9SessionId) : null;
    retryWorkspaceLock();
    const shellSelection = shellSnapshot();
    const managedProcesses = syncManagedProcessFacts();
    const canStopManaged = Boolean(session.managedStopPromise) || stoppableManagedHandles(session.sessionId).length > 0;
    const blockReason = sessionBlockReason(session);
    const conversations = persistence.listConversations(canonicalWorkspace);
    const holder = workspaceWriteSlotHolder();
    const holderConversation = conversations.find(item => item.sessionId === holder?.sessionId && item.state === 'active');
    const holderId = holderConversation?.sessionId || null;
    const mode = effectiveModeOf(session);
    const pendingQuestion = session.currentPendingQuestion
      ? pendingQuestionSnapshot(session.currentPendingQuestion)
      : persistence.getPendingQuestion(canonicalWorkspace, a9SessionId);
    const checkpointPage = persistence.listRecentCheckpoints(a9SessionId, 50);
    let workdir;
    try { workdir = getWorkdirInfo(); }
    catch (error) {
      if (error.code === 'A9_WORKDIR_NOT_AUTO') workdir = undefined;
      else if (error.code === 'A9_WORKDIR_IDENTITY_CHANGED') {
        workdir = { ...getWorkdirInfo({ verifyIdentity: false }), created: false, identityChanged: true };
      } else throw error;
    }
    return {
      schemaVersion: A9_PROTOCOL_VERSION,
      status: 'ready',
      workspaceRoot,
      workdir,
      lock: { held: lockHeld && !workspaceLockReleased, holder: lock.holder },
      mode: mode ?? 'needs_selection',
      modeScope: usesConversationMode(session, conversations) ? 'conversation' : 'workspace',
      modeRecommended: 'full_access',
      ...(holder ? { writeSlot: { conversationId: holderId,
        title: holderConversation?.title ?? null, reason: holder.reason } } : {}),
      ...(modeDiagnostics ? { modeDiagnostics } : {}),
      ...(checkpointRecoveryDiagnostics ? { checkpointRecoveryDiagnostics } : {}),
      ...(contextBudgetDiagnostics ? { contextBudgetDiagnostics } : {}),
      persistenceDiagnostics: (typeof persistence.getDiagnostics === 'function' ? persistence.getDiagnostics() : [])
        .slice(0, 20).map(({ code, detail }) => ({ code, detail: redactSecrets(detail) })),
      recoveryIgnoreDiagnostics: standaloneWorkspaceService.getCheckpointManager().getRecoveryDiagnostics(),
      shell: shellSelection,
      provider: providerConfig
        ? {
          configured: true,
          baseUrl: providerConfig.baseUrl,
          model: providerConfig.model,
          contextBudgetChars: providerConfig.contextBudgetChars,
          composerMaxChars: providerConfig.composerMaxChars,
          ...(providerConfig.thinkingEnabled !== undefined ? { thinkingEnabled: providerConfig.thinkingEnabled } : {}),
          ...(providerConfig.reasoningEffort ? { reasoningEffort: providerConfig.reasoningEffort } : {}),
          imageInputEnabled: providerConfig.imageInputEnabled === true,
          imageInputAvailable: providerConfig.imageInputEnabled === true && Boolean(config.nativeImage),
          imageInputEvidence: 'user_declared_not_probed',
          customHeaderNames: (providerConfig.customHeaderNames || []).slice(),
          customHeaderValuesAvailable: (providerConfig.customHeaderNames || []).every((name) =>
            Boolean(memorySecrets && memorySecrets.headerValues && memorySecrets.headerValues[name])),
          ...(providerConfig.caBundle ? { caBundle: providerConfig.caBundle } : {}),
          ...(providerConfig.proxy ? {
            proxy: {
              ...providerConfig.proxy,
              passwordAvailable: Boolean(memorySecrets && memorySecrets.proxyPassword),
            },
          } : {}),
          probe: providerProbe,
          apiKey: {
            // F4：remembered 仅在 DPAPI 持久化成功且当前可读取时为 true；memory 表示未记住。
            remembered: providerConfig.keyRemembered === true,
            source: apiKeySource,
            available: Boolean(memoryApiKey),
            ...(apiKeySource === 'memory' ? { note: '未记住：仅保存在进程内存（DPAPI 不可用或未启用）' } : {}),
            vaultAvailable: Boolean(apiKeyVault),
          },
          ...(providerDiagnostics ? { diagnostics: providerDiagnostics } : {}),
        }
        : { configured: false, note: '正式产品使用真实 OpenAI-compatible Provider；Replay 仅测试入口', ...(providerDiagnostics ? { diagnostics: providerDiagnostics } : {}) },
      agentStatus: session.agentStatus,
      ...(session.agentStatus === 'needs_input' ? { questionState: { awaitingReply: true } } : {}),
      activeConversationId: a9SessionId,
      conversations: conversationSummaries(conversations, holderId),
      conversationControls: {
        canActivate: true,
        canSwitch: !blockReason,
        reason: blockReason,
        maxActive: modules.state.A9_MAX_ACTIVE_CONVERSATIONS || 16,
      },
      contextWindow: { ...session.restoredContext.stats, budgetChars: providerConfig?.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS },
      draft: readDraft(a9SessionId),
      queue: composer.snapshot(a9SessionId),
      ...(persistenceOutcome.backupPath ? {
        migrationBackup: {
          path: persistenceOutcome.backupPath,
          sha256: persistenceOutcome.backupSha256,
        },
      } : {}),
      controls: {
        canStop: Boolean(session.activeController) || canStopManaged,
        stopKind: session.activeController ? 'turn' : canStopManaged ? 'managed_process' : 'none',
      },
      // runTurn/resumeAfterApproval 尚未返回时不把审批暴露给 Renderer；否则旧卡片
      // 可在控制器释放前再次提交，形成 A9_TURN_ALREADY_ACTIVE 竞态。
      ...(session.currentPendingApproval && !session.activeController ? { pendingApproval: approvalIdentity(session, session.currentPendingApproval) } : {}),
      ...(pendingQuestion && !session.activeController ? { pendingQuestion } : {}),
      timeline: session.timeline.slice(-100),
      liveModelPreview: computeLiveModelPreview(session),
      checkpoints: checkpointPage.checkpoints,
      checkpointsTotal: checkpointPage.total,
      conversation: conversationPage ? conversationPage.facts : persistence.listConversationFacts(a9SessionId),
      ...(conversationPage ? { conversationPage: { hasMore: conversationPage.hasMore, nextBefore: conversationPage.nextBefore } } : {}),
      interruptions: persistence.listInterruptions(a9SessionId),
      recoveryTasks: recoveryTaskCards(session),
      officeLite: { available: officeModule.officeAvailable(), formats: ['docx', 'xlsx'], fidelity: 'content_only', evidence: 'development_only' },
      templateSamples: typeof standaloneWorkspaceService.listTemplateSamples === 'function'
        ? standaloneWorkspaceService.listTemplateSamples(shellWorkspaceKey, a9SessionId)
        : [],
      builtinOfficeSkills: typeof standaloneWorkspaceService.listBuiltinOfficeSkills === 'function'
        ? standaloneWorkspaceService.listBuiltinOfficeSkills().map((item) => {
          let installed = false;
          try { installed = fs.existsSync(path.join(workspaceRoot, item.targetPath)); } catch (_e) { installed = false; }
          return { name: item.name, description: item.description, targetPath: item.targetPath, installed };
        })
        : [],
      managedProcesses,
    };
  }

  function listCheckpoints(input) {
    const options = input || {};
    if (options.conversationId !== undefined && options.conversationId !== a9SessionId) {
      const err = new Error('A9_CHECKPOINT_CONVERSATION_MISMATCH: checkpoint 查询只允许当前会话');
      err.code = 'A9_CHECKPOINT_CONVERSATION_MISMATCH';
      throw err;
    }
    if (options.before === undefined && options.limit === undefined) {
      const checkpoints = persistence.listCheckpoints(a9SessionId);
      return { ok: true, conversationId: a9SessionId, checkpoints, total: checkpoints.length, hasMore: false, nextBefore: null };
    }
    const page = persistence.listCheckpointPage(a9SessionId, { before: options.before, limit: options.limit === undefined ? 20 : options.limit });
    return { ok: true, conversationId: a9SessionId, ...page };
  }

  /**
   * ADR-0114：按当前会话有界查询持久化事件（UI 过程回看）。runtime 绑定
   * a9SessionId，跨会话请求直接拒绝（IPC 层另做类型校验）；limit 夹紧
   * [1,1000]；hasMore 表示窗口之下还有更早事件。
   */
  function queryEvents(input) {
    const options = input || {};
    if (options.conversationId !== a9SessionId) {
      const err = new Error('A9_EVENTS_CONVERSATION_MISMATCH: 事件查询只允许当前会话');
      err.code = 'A9_EVENTS_CONVERSATION_MISMATCH';
      throw err;
    }
    const limit = Number.isSafeInteger(options.limit) && options.limit >= 1 && options.limit <= 1000
      ? Math.floor(options.limit)
      : 200;
    const filter = {
      ...(typeof options.turnId === 'string' && options.turnId.length > 0 ? { turnId: options.turnId } : {}),
      ...(Number.isSafeInteger(options.beforeEventId) ? { beforeEventId: Math.floor(options.beforeEventId) } : {}),
      limit,
    };
    const events = persistence.listSessionEvents(a9SessionId, filter);
    let hasMore = false;
    if (events.length > 0) {
      hasMore = persistence.listSessionEvents(a9SessionId, { ...filter, beforeEventId: events[0].eventId, limit: 1 }).length > 0;
    }
    return { ok: true, conversationId: a9SessionId, events, hasMore };
  }

  function queryConversation(input) {
    if (input.conversationId !== a9SessionId) {
      throw Object.assign(new Error('A9_CONVERSATION_MISMATCH'), { code: 'A9_CONVERSATION_MISMATCH' });
    }
    return { ok: true, conversationId: a9SessionId,
      ...persistence.listConversationFactPage(a9SessionId, { limit: input.limit, before: input.before }) };
  }

  // ADR-0325: browse identity never replaces the execution conversation. Confirm
  // workspace membership before using the globally unique session ID to read.
  function browseConversation(input) {
    if (!input || !['facts', 'events'].includes(input.kind)) {
      throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
    }
    const conversation = persistence.listConversations(canonicalWorkspace)
      .find(item => item.sessionId === input.conversationId);
    if (!conversation) {
      throw Object.assign(new Error('A9_CONVERSATION_MISMATCH'), { code: 'A9_CONVERSATION_MISMATCH' });
    }
    const conversationId = conversation.sessionId;
    const title = redactSecrets(conversation.title);
    const limit = input.limit === undefined ? (input.kind === 'facts' ? 30 : 300) : input.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > (input.kind === 'facts' ? 100 : 300)) {
      throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
    }
    if (input.kind === 'facts') {
      const page = persistence.listConversationFactPage(conversationId, { limit, before: input.before });
      return { ok: true, conversationId, title, ...redactForProjection(page) };
    }
    const events = persistence.listSessionEvents(conversationId, { limit, beforeEventId: input.beforeEventId });
    const hasMore = events.length > 0 && persistence.listSessionEvents(conversationId,
      { limit: 1, beforeEventId: events[0].eventId }).length > 0;
    return { ok: true, conversationId, title, events: redactForProjection(events), hasMore };
  }

  function redactHistoryText(value) {
    return redactSecrets(value)
      .replace(/((?:authorization|api[-_]?key|password|secret|access[-_]?token|refresh[-_]?token)["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s,;&"'}]+/gi, '$1***redacted***');
  }

  function historyConversation(conversationId) {
    // SQL ownership check, including archived conversations. Never activate.
    const conversation = persistence.db.prepare('SELECT session_id,title,state FROM a9_sessions WHERE workspace_path=? AND session_id=?')
      .get(canonicalWorkspace, conversationId);
    if (!conversation) throw Object.assign(new Error('A9_CONVERSATION_MISMATCH'), { code: 'A9_CONVERSATION_MISMATCH' });
    return conversation;
  }

  function searchHistory(input) {
    // Invalid input still throws synchronously, before any SQL work starts.
    validateHistoryInput('search', input);
    // A9-66 F-008: bounded SQL windows with real event-loop turns between them;
    // the complete retained history and the exact cursor order are preserved.
    const project = (json, type) => visibleHistoryText(json, type, redactHistoryText);
    return persistence.searchRetainedHistoryAsync(canonicalWorkspace, input, project)
      .then((page) => ({ ok: true, ...redactForProjection(page) }));
  }

  function locateHistory(input) {
    validateHistoryInput('locate', input);
    historyConversation(input.conversationId);
    const message = persistence.locateRetainedHistory(canonicalWorkspace, input,
      (json, type) => visibleHistoryText(json, type, redactHistoryText));
    if (!message || !message.text) throw Object.assign(new Error('A9_HISTORY_SOURCE_UNAVAILABLE'), { code: 'A9_HISTORY_SOURCE_UNAVAILABLE' });
    return { ok: true, conversationId: input.conversationId,
      message: redactForProjection({ ...message, source: input.source, id: input.id }) };
  }

  function deliveryChanges(turnId) {
    // Only bounded checkpoint metadata. No workspace scan, blob/Diff reads,
    // external-baseline reconciliation, cache restore, or undo authorization.
    let fd;
    try {
      if (!/^[a-zA-Z0-9._-]{1,128}$/.test(turnId)) return { evidence: 'UNKNOWN', diagnostic: 'A9_CHECKPOINT_ID_UNSUPPORTED', files: [] };
      const recovery = standaloneWorkspaceService.getCheckpointManager().getRecoveryRoot();
      const parent = path.join(recovery, 'checkpoints');
      const target = path.join(parent, `${turnId}.json`);
      const expectedParent = path.join(fs.realpathSync(canonicalWorkspace), '.agent_recovery', 'checkpoints');
      if (path.relative(expectedParent, fs.realpathSync(parent)) !== '' || fs.lstatSync(target).isSymbolicLink())
        throw Object.assign(new Error('unsafe checkpoint metadata'), { code: 'A9_CHECKPOINT_PATH_INVALID' });
      fd = fs.openSync(target, 'r');
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw Object.assign(new Error('checkpoint metadata limit'), { code: 'A9_CHECKPOINT_METADATA_LIMIT' });
      const bytes = Buffer.alloc(stat.size + 1);
      const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (count !== stat.size) throw Object.assign(new Error('checkpoint changed'), { code: 'A9_CHECKPOINT_METADATA_CHANGED' });
      const data = JSON.parse(bytes.subarray(0, count).toString('utf8'));
      if (data.schemaVersion !== 4 || data.turnId !== turnId || !data.changes || Array.isArray(data.changes)
        || typeof data.changes !== 'object' || !data.unrecoverable || typeof data.unrecoverable !== 'object' || Array.isArray(data.unrecoverable))
        throw Object.assign(new Error('invalid checkpoint metadata'), { code: 'A9_CHECKPOINT_METADATA_INVALID' });
      const files = [], keys = Object.keys(data.changes), unrecoverable = Object.keys(data.unrecoverable);
      for (const key of keys.slice(0, 50)) {
        const entry = data.changes[key];
        if (!entry || entry.filePath !== key || !['create', 'modify', 'delete'].includes(entry.action))
          throw Object.assign(new Error('invalid checkpoint change'), { code: 'A9_CHECKPOINT_METADATA_INVALID' });
        files.push({ path: redactHistoryText(key).slice(0, 1024), action: entry.action, undone: Boolean(entry.undoAppliedAt), textTruncated: key.length > 1024 });
      }
      for (const key of unrecoverable.slice(0, Math.max(0, 50 - files.length))) {
        const entry = data.unrecoverable[key];
        files.push({ path: redactHistoryText(String(entry.path || key)).slice(0, 1024), action: String(entry.kind || 'UNKNOWN').slice(0, 40),
          warning: redactHistoryText(String(entry.reason || '无法撤销')).slice(0, 500),
          textTruncated: String(entry.path || key).length > 1024 || String(entry.reason || '').length > 500 });
      }
      return { evidence: 'checkpoint_metadata', files, total: keys.length + unrecoverable.length,
        remaining: keys.length + unrecoverable.length - files.length,
        incomplete: Boolean(data.externalBaseline && data.externalBaseline.collectionStatus !== 'complete') };
    } catch (error) {
      return { evidence: 'UNKNOWN', files: [], diagnostic: error.code === 'ENOENT' ? 'A9_CHECKPOINT_EVIDENCE_UNAVAILABLE'
        : /^A9_[A-Z_]+$/.test(error.code || '') ? error.code : 'A9_CHECKPOINT_METADATA_INVALID' };
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }

  function getDelivery(input) {
    validateHistoryInput('delivery', input);
    historyConversation(input.conversationId);
    const facts = persistence.getTurnDeliveryFacts(input.conversationId, input.turnId);
    if (!facts) throw Object.assign(new Error('A9_HISTORY_SOURCE_UNAVAILABLE'), { code: 'A9_HISTORY_SOURCE_UNAVAILABLE' });
    const card = deliveryProjection({ ...facts, conversationId: input.conversationId }, redactHistoryText);
    const targetSession = sessions.get(input.conversationId);
    return { ok: true, conversationId: input.conversationId,
      card: { ...card, ...(input.conversationId === a9SessionId && targetSession?.activeLifecycle?.turnId === input.turnId
        ? { liveOutcome: targetSession.agentStatus } : {}), changes: deliveryChanges(input.turnId) } };
  }

  function assertCheckpointForConversation(turnId, sessionId) {
    const checkpoint = persistence.getCheckpoint(String(turnId));
    if (!checkpoint) {
      const err = new Error('A9_CHECKPOINT_NOT_FOUND');
      err.code = 'A9_CHECKPOINT_NOT_FOUND';
      throw err;
    }
    if (checkpoint.sessionId !== sessionId) {
      const err = new Error('A9_CHECKPOINT_CONVERSATION_MISMATCH: Checkpoint 不属于当前对话');
      err.code = 'A9_CHECKPOINT_CONVERSATION_MISMATCH';
      throw err;
    }
  }

  async function classifyCheckpointDrift(sessionId, turnId, outcome, manager) {
    if (!outcome || !Array.isArray(outcome.drifted) || outcome.drifted.length === 0) return [];
    const checkpoints = persistence.listCheckpoints(sessionId);
    const targetIndex = checkpoints.findIndex((checkpoint) => checkpoint.turnId === String(turnId));
    const later = targetIndex < 0 ? [] : checkpoints.slice(targetIndex + 1);
    const reasons = [];
    for (const entry of outcome.drifted) {
      const raw = String(entry);
      const suffix = raw.lastIndexOf(' (');
      const relPath = suffix < 0 ? raw : raw.slice(0, suffix);
      let laterTurn;
      for (const checkpoint of later) {
        // A9-61: later Turns load cooperatively; validation errors surface exactly as before.
        await manager.loadCheckpointAsync(checkpoint.turnId);
        if (manager.getTurnChanges(checkpoint.turnId)
          .some((change) => change.filePath === relPath && !change.undoAppliedAt)) {
          laterTurn = checkpoint;
          break;
        }
      }
      reasons.push(laterTurn
        ? { path: relPath, kind: 'later_turn', laterTurnId: laterTurn.turnId }
        : { path: relPath, kind: 'external' });
    }
    return reasons;
  }

  async function undoCheckpoint(session, turnId, confirmationId, relPath) {
    const { sessionId } = session;
    if (checkpointRecoveryPending) await checkpointRecoveryReady;
    assertCheckpointForConversation(turnId, sessionId);
    return withWorkspaceMutation(session, '正在撤销文件改动', async () => {
      const service = guardedWorkspaceService(sharedWorkspaceService, sessionId);
      const manager = service.getCheckpointManager();
      const reconciliation = await service.reconcilePendingExternalBaseline(turnId);
      assertOperationScope(sessionId);
      // A9-61: validate the target manifest cooperatively before synchronous undo.
      await manager.loadCheckpointAsync(turnId);
      assertOperationScope(sessionId);
      if (reconciliation && !(confirmationId === reconciliation.confirmationId
        && manager.confirmExternalUndo(turnId, confirmationId))) {
        return {
          ok: true,
          needsConfirmation: true,
          confirmationId: reconciliation.confirmationId,
          outcome: {
            restored: [],
            errors: [`已捕获崩溃后的当前状态并生成 Diff；请检查后再次执行${relPath === undefined ? '' : '单文件'}撤销`],
            drifted: [],
          },
          driftReasons: [],
          ...(reconciliation.report ? { externalChanges: reconciliation.report } : {}),
        };
      }
      const outcome = relPath === undefined ? manager.undoTurn(turnId) : manager.undoFile(turnId, relPath);
      return { ok: true, outcome, driftReasons: await classifyCheckpointDrift(sessionId, turnId, outcome, manager) };
    });
  }

  function getDiff(turnId, sessionId = a9SessionId) {
    // Preconditions keep their synchronous throws; only manifest validation and previews are cooperative.
    // Only a startup candidate can acquire its missing SQLite checkpoint after
    // readiness. Existing/missing foreign targets still reject synchronously.
    if (checkpointRecoveryPending) {
      if (!startupCandidateTurnIds || !startupCandidateTurnIds.includes(String(turnId))) assertCheckpointForConversation(turnId, sessionId);
      else {
        const owner = persistence.db.prepare('SELECT session_id FROM a9_turns WHERE turn_id = ?').get(String(turnId));
        if (!owner || owner.session_id !== sessionId) {
          throw Object.assign(new Error('A9_CHECKPOINT_CONVERSATION_MISMATCH: Checkpoint 不属于当前对话'), { code: 'A9_CHECKPOINT_CONVERSATION_MISMATCH' });
        }
      }
      return checkpointRecoveryReady.then(() => { assertOperationScope(sessionId); return getDiff(turnId, sessionId); });
    }
    if (!ensureWorkdir(false, sessionId)) return { ok: true, diff: [], review: { files: [] } };
    assertCheckpointForConversation(turnId, sessionId);
    const manager = standaloneWorkspaceService.getCheckpointManager();
    // A9-61: one cooperative cold load and one preview per record; same result as the sync pair.
    const generation = knownSecretGeneration;
    return manager.getTurnDiffAndReviewAsync(String(turnId)).then(({ diff, review }) => {
      // Also covers failed configuration before manager revalidation and a
      // sibling workspace replacing Provider state while the old manager runs.
      // Sibling secrets arrive in Registry's finally; reject while its update
      // is pending as well, before that sibling generation can be propagated.
      if (generation !== knownSecretGeneration || (config.isProviderConfiguring && config.isProviderConfiguring())) {
        throw new Error('A9_CHECKPOINT_VALIDATION_STALE: preview secret state changed');
      }
      return { ok: true, diff, review };
    });
  }

  function canLeaveWorkspace() {
    const reason = config.isTransferReserved?.() ? '文件配对转移正在执行，请先停止或等待完成' : workspaceBusyReason();
    return { allowed: !reason, reason };
  }

  async function gitStatus() {
    if (!ensureWorkdir(false)) return { ok: true, projection: { schemaVersion: '1.0', isGit: false, degradedReason: '工作目录尚未创建', entries: [], diffPreview: '', diffTruncated: false, externalMechanisms: [], notes: [] } };
    const projection = await modules.gitAdapter.projectTrustedGit(workspaceRoot);
    return { ok: true, projection: redactForProjection(projection) };
  }

  async function readWorkspaceFile(input) {
    const requestedPath = String(input && input.path || '');
    validateWorkdirPath(requestedPath);
    if (!requestedPath || path.isAbsolute(requestedPath) || requestedPath.split(/[\\/]+/).includes('..')) {
      const err = new Error('A9_WORKSPACE_READ_PATH_INVALID: Viewer 只能读取当前工作区内的相对路径');
      err.code = 'A9_WORKSPACE_READ_PATH_INVALID';
      throw err;
    }
    if (!ensureWorkdir(false)) return { ok: true, result: { path: requestedPath, isText: true, content: '', lines: [], linesRead: 0, startLine: input.startLine } };
    const result = await standaloneWorkspaceService.read(requestedPath, {
      startLine: input.startLine,
      maxLines: input.maxLines,
      ...(input.encoding ? { encoding: input.encoding } : {}),
    });
    if (result.outsideWorkspace) {
      const err = new Error('A9_WORKSPACE_READ_OUTSIDE: 路径经解析后位于工作区外，Viewer 拒绝读取');
      err.code = 'A9_WORKSPACE_READ_OUTSIDE';
      throw err;
    }
    const lines = [];
    if (result.isText) {
      const parts = String(result.content || '').split('\n');
      for (let index = 0; index < result.linesRead && index < parts.length; index += 1) {
        const line = result.startLine + index;
        const prefix = `${line}: `;
        lines.push({ line, text: parts[index].startsWith(prefix) ? parts[index].slice(prefix.length) : parts[index] });
      }
    }
    return {
      ok: true,
      result: {
        ...result,
        lines,
        endLine: lines.length > 0 ? lines[lines.length - 1].line : result.startLine,
      },
    };
  }

  let shutdownStage = null;
  let shutdownStopManaged = null;
  function beginShutdownStage(stage) {
    shutdownStage = stage;
    const operation = config.shutdownStageRecorder && config.shutdownStageRecorder(stage);
    return error => {
      if (operation) operation.end(error);
      shutdownStage = null;
    };
  }
  async function shutdownWait(stage, work) {
    const end = beginShutdownStage(stage);
    try { const result = await work(); end(); return result; }
    catch (error) { end(error); throw error; }
  }

  function shutdown(options = {}) {
    const stopManaged = options.stopManaged !== false;
    if (shutdownPromise) {
      if (shutdownStopManaged !== stopManaged) return Promise.reject(Object.assign(
        new Error('工作区正在按先前的后台进程处置选择关闭，请等待清理结束后重试。'),
        { code: 'A9_SHUTDOWN_POLICY_CONFLICT' }));
      return shutdownPromise;
    }
    shutdownStopManaged = stopManaged;
    shutdownRequested = true;
    for (const sessionState of sessions.values()) sessionState.queueClosed = true;
    pauseAllQueues();
    if (imageService) imageService.clear();
    const manager = loopTrustedRunner.getBackgroundManager();
    const cancelPending = options.cancelPending && lockHeld;
    const releaseWorkspaceLock = () => {
      if (!workspaceLockReleased) {
        if (lockHeld) persistence.releaseWorkspaceLock(canonicalWorkspace, ownerId);
        workspaceLockReleased = true;
      }
    };
    const anySessionBusy = (cancelPending) => {
      for (const sessionState of sessions.values()) {
        if (sessionState.activeController) return true;
        if (cancelPending && (sessionState.currentPendingApproval || sessionState.currentPendingQuestion)) return true;
      }
      return false;
    };
    if (!checkpointRecoveryPending && pendingStateOperations.size === 0 && !officeService
      && !(typeof archiveWorkerPort !== 'undefined' && archiveWorkerPort)
      && !(typeof templateWorkerPort !== 'undefined' && templateWorkerPort)
      && !(typeof reportWorkerPort !== 'undefined' && reportWorkerPort)
      && !(typeof mailEmlAdapter !== 'undefined' && mailEmlAdapter)
      && !anySessionBusy(cancelPending) && manager.getActiveCount() === 0
      && (!cancelPending || !persistence.listPendingQuestionConversationIds(canonicalWorkspace).length)) {
      // 保留既有无负载关闭语义：无需等待时同步释放锁，紧接着切换/重开
      // 同一工作区不会短暂误报 A9_WORKSPACE_LOCKED。
      releaseWorkspaceLock();
      shutdownPromise = Promise.resolve({ stopped: [], leftToSystem: [], unresolved: [] });
      return shutdownPromise;
    }
    const attempt = (async () => {
      // Startup recovery owns this workspace and the shared DB until its final
      // reconciliation. Close/rebind cannot release that ownership early.
      // Defer peripheral invocation until the shared promise is cached.
      await Promise.resolve();
      const officeClose = Promise.all([
        officeService ? Promise.resolve().then(() => officeService.close()) : Promise.resolve(),
        typeof archiveWorkerPort !== 'undefined' && archiveWorkerPort ? Promise.resolve().then(() => archiveWorkerPort.close()) : Promise.resolve(),
        typeof templateWorkerPort !== 'undefined' && templateWorkerPort ? Promise.resolve().then(() => templateWorkerPort.close()) : Promise.resolve(),
        typeof reportWorkerPort !== 'undefined' && reportWorkerPort ? Promise.resolve().then(() => reportWorkerPort.close()) : Promise.resolve(),
        typeof mailEmlAdapter !== 'undefined' && mailEmlAdapter ? Promise.resolve().then(() => mailEmlAdapter.close()) : Promise.resolve(),
      ]);
      // Observe rejection immediately while recovery/cancellation still owns the wait.
      officeClose.catch(() => {});
      await shutdownWait('checkpoint_recovery', () => checkpointRecoveryReady);
      await shutdownWait('active_task_cancel', async () => {
        const busySessions = Array.from(sessions.values());
        const abortDeadline = Date.now() + 10_000;
        for (const sessionState of busySessions) {
          if (!sessionState.activeController) continue;
          sessionState.activeController.abort();
          sessionState.agentStatus = 'cancelling';
        }
        while (busySessions.some((sessionState) => sessionState.activeController) && Date.now() < abortDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        // A9-52: explicitly closing a workspace revokes suspended work too.
        // Do not leave active SQLite rows behind for a later Runtime to inherit.
        if (cancelPending) {
          const unanswered = new Set(persistence.listPendingQuestionConversationIds(canonicalWorkspace));
          for (const sessionId of new Set([...sessions.keys(), ...unanswered])) {
            const sessionState = getSessionState(sessionId);
            if (sessionState.activeController) continue;
            const question = sessionState.currentPendingQuestion
              || (unanswered.has(sessionId) ? persistence.getPendingQuestion(canonicalWorkspace, sessionId) : null);
            if (!sessionState.currentPendingApproval && !question) continue;
            const lifecycle = sessionState.activeLifecycle || (question && { sessionId,
              taskId: question.taskId, turnId: question.turnId, runId: `run-${question.turnId}` });
            if (!lifecycle || !lifecycle.turnId) throw new Error('A9_SHUTDOWN_LIFECYCLE_MISSING');
            if (sessionState.currentPendingApproval) {
              const approval = approvalIdentity(sessionState, sessionState.currentPendingApproval);
              persistence.recordApproval({ approvalId: approval.approvalId, sessionId,
                turnId: approval.turnId, toolName: approval.toolName, binding: approval, decision: 'denied' });
              emitApprovalResolved(sessionState, sessionState.currentPendingApproval, 'denied');
            }
            const result = { turnId: lifecycle.turnId, outcome: 'cancelled', verification: 'not_applicable',
              finalMessage: 'Workspace closed by user; pending operations were cancelled without execution.', totalSteps: 0,
              toolCallsExecuted: 0, externalChanges: [] };
            if (question) {
              persistence.db.transaction(() => {
                persistence.resolveQuestion(canonicalWorkspace, {
                  conversationId: sessionId, questionId: question.questionId, revision: question.revision, decision: 'cancelled',
                });
                persistTurnResult(lifecycle, result);
              })();
            } else persistTurnResult(lifecycle, result);
          }
        }
      });
      await shutdownWait('office_close', () => officeClose);
      const anyActiveController = () => Array.from(sessions.values()).some((s) => Boolean(s.activeController));
      const anyManagedStopPromise = () => Array.from(sessions.values()).some((s) => Boolean(s.managedStopPromise));
      // An uncooperative active Turn still uses the existing shutdown deadline
      // and unresolved result. Its pending promise must not bypass that limit.
      await shutdownWait('state_operations', () => !anyActiveController() ? Promise.allSettled(Array.from(pendingStateOperations)) : undefined);
      await shutdownWait('managed_process_stop', () => anyManagedStopPromise()
        ? Promise.all(Array.from(sessions.values()).map((s) => s.managedStopPromise).filter(Boolean))
        : undefined);
      const before = manager.list();
      const result = await shutdownWait('background_manager_dispose', () => manager.dispose({ stopManaged }));
      for (const handle of before) {
        // Terminal/released state was already audited by the manager. Do not overwrite it with a pre-release snapshot.
        if (result.stopped.includes(handle.handleId)) recordManagedHandle({ ...handle, status: 'stopped', cleanupRequired: false });
      }
      if (anyActiveController()) {
        result.unresolved.push('active turn cleanup did not settle before the 10 second shutdown deadline');
        if (stopManaged) result.leftToSystem.push('active turn cleanup remains unknown');
      }
      if (pendingStateOperations.size > 0) result.unresolved.push('workspace state operations have not settled');
      const cleanupConfirmed = !anyActiveController() && pendingStateOperations.size === 0
        && manager.getActiveCount() === 0 && result.unresolved.length === 0;
      if (cleanupConfirmed) releaseWorkspaceLock();
      return result;
    })();
    shutdownPromise = attempt;
    attempt.then(() => {
      // A clean shutdown remains idempotently cached. An unresolved attempt is
      // retryable after the user stops a recovered process or cleanup settles.
      if (!workspaceLockReleased && shutdownPromise === attempt) shutdownPromise = null;
    }, () => {
      if (shutdownPromise === attempt) shutdownPromise = null;
    });
    return attempt;
  }

  return {
    protocolVersion: A9_PROTOCOL_VERSION,
    status: 'ready',
    // Main-only state transfer; these methods are never actions in product IPC.
    shareProviderState: accept => accept({ providerConfig, memoryApiKey, memorySecrets, providerProbe, providerDiagnostics, apiKeySource,
      knownSecrets: Array.from(knownSecrets), knownBasicCredentials: Array.from(knownBasicCredentials) }),
    acceptProviderState: value => {
      pauseAllQueues();
      const endpointChanged = providerConfig?.baseUrl !== value.providerConfig?.baseUrl;
      knownSecretGeneration += 1;
      providerConfig = value.providerConfig ? JSON.parse(JSON.stringify(value.providerConfig)) : null;
      memoryApiKey = value.memoryApiKey;
      memorySecrets = value.memorySecrets ? JSON.parse(JSON.stringify(value.memorySecrets)) : null;
      providerProbe = value.providerProbe ? { ...value.providerProbe } : null;
      providerDiagnostics = value.providerDiagnostics ? { ...value.providerDiagnostics } : null;
      apiKeySource = value.apiKeySource;
      value.knownSecrets.forEach(secret => knownSecrets.add(secret));
      value.knownBasicCredentials.forEach(secret => knownBasicCredentials.add(secret));
      for (const session of sessions.values()) {
        if (endpointChanged) {
          alignConversationProviderBoundary(session);
          resetProviderContext(session);
        } else {
          const history = session.loop ? session.loop.getConversationHistory() : session.pendingConversationHistory;
          session.pendingConversationHistory = Array.isArray(history) ? redactForProjection(history) : null;
        }
      }
      rebuildProvider();
    },
    assertAvailable,
    getTransferWorkspace({ sourceConversationId } = {}) {
      const sessionId = sourceConversationId || a9SessionId;
      assertOperationScope(sessionId);
      if (!lockHeld || effectiveModeOf(getSessionState(sessionId)) !== 'full_access' || checkpointRecoveryPending || checkpointRecoveryFatal) {
        throw Object.assign(new Error('A9_TRANSFER_WORKSPACE_NOT_READY'), { code: 'A9_TRANSFER_WORKSPACE_NOT_READY' });
      }
      // Context statistics only read SQLite/history. They must not block the
      // approval that just scheduled that refresh; actual state operations do.
      const stateOperations = [...pendingStateOperations].filter(op => !pendingReadOnlyRefreshes.has(op)).length;
      if (!sourceConversationId && (workspaceBusyReason() || stateOperations)) {
        throw Object.assign(new Error('A9_TRANSFER_TARGET_BUSY'), { code: 'A9_TRANSFER_TARGET_BUSY' });
      }
      if (sourceConversationId && stateOperations > 1) {
        throw Object.assign(new Error('A9_TRANSFER_SOURCE_STATE_BUSY'), { code: 'A9_TRANSFER_SOURCE_STATE_BUSY' });
      }
      return { workspaceId: shellWorkspaceKey, workspaceRoot, checkpoint: standaloneWorkspaceService.getCheckpointManager() };
    },
    configureProvider: input => trackAsyncStateOperation(() => configureProvider(input)),
    probeProvider,
    configureShell,
    submitTurn: (prompt, options = {}) => {
      // Preserve the independent audit blocker even after a failed close. This
      // is a memory-only refusal and never admits work after shutdown intent.
      const admissionSession = activeSession();
      if (managedAuditFailure || admissionSession.auditFailureBlock) {
        return Promise.resolve(auditFailureResponse(admissionSession, managedAuditFailure || admissionSession.auditFailureBlock));
      }
      if (admissionSession.queueScheduled) return Promise.resolve({ ok: false, error: { code: 'A9_QUEUE_DISPATCH_PENDING' } });
      // Main-only first-message admission. Ordinary turn.submit still waits for
      // the result; both paths use the same execution, audit and queue lifecycle.
      if (options.acceptOnly === true) return new Promise(resolve => {
        finishQueueOperation(trackAsyncStateOperation(() => submitTurn(admissionSession, prompt, { onAccepted: resolve })), admissionSession).then(resolve);
      });
      return finishQueueOperation(trackAsyncStateOperation(() => submitTurn(admissionSession, prompt)), admissionSession);
    },
    updateQueue,
    continueTask: input => trackAsyncStateOperation(() => continueTask(input)),
    dismissRecovered,
    selectOfficeActions: input => trackAsyncStateOperation(() => selectOfficeActions(input)),
    confirmTemplateSample: input => trackAsyncStateOperation(async () => {
      const { sessionId } = activeSession();
      assertOperationScope(sessionId);
      const res = await guardedWorkspaceService(sharedWorkspaceService, sessionId).confirmTemplateSample({
        ...input,
        workspaceId: shellWorkspaceKey,
        conversationId: sessionId,
      });
      persistence.recordToolEvent(sessionId, null, 'template.sample_confirmed', {
        sampleId: res.sampleId,
        viewerEnvironment: res.viewerEnvironment,
        templateSha256: res.templateSha256,
        normalSampleSha256: res.normalSampleSha256,
        boundarySampleSha256: res.boundarySampleSha256,
      });
      return res;
    }),
    previewHtmlReport: input => trackAsyncStateOperation(async () => {
      assertOperationScope(a9SessionId);
      const target = previewModule.validatePreviewHtmlTarget(workspaceRoot, input && input.path);
      if (typeof config.openHtmlPreview === 'function') {
        return config.openHtmlPreview({ workspaceRoot, relativePath: target.relative });
      }
      return {
        ok: true,
        previewed: target.relative,
        bytes: target.bytes,
        chromiumVersion: process.versions.chrome || null,
        restricted: true,
        csp: previewModule.PREVIEW_CSP,
        windowOpened: false,
      };
    }),
    installOfficeSkills: input => trackAsyncStateOperation(() => withWorkspaceMutation(activeSession(), '正在安装内置办公技能', async () => {
      if (!input || input.confirmed !== true) {
        throw Object.assign(new Error('SKILLS_APPROVAL_REQUIRED'), { code: 'SKILLS_APPROVAL_REQUIRED' });
      }
      const { sessionId } = activeSession();
      const service = guardedWorkspaceService(sharedWorkspaceService, sessionId);
      if (typeof service.planInstallOfficeSkills !== 'function') {
        throw Object.assign(new Error('A9_OFFICE_UNAVAILABLE'), { code: 'A9_OFFICE_UNAVAILABLE' });
      }
      const uiTurnId = `ui-skills-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const uiTaskId = `task-${uiTurnId}`;
      const idObj = { workspaceId: shellWorkspaceKey, conversationId: sessionId, turnId: uiTurnId };
      const plan = await service.planInstallOfficeSkills(idObj, input.skillNames !== undefined ? { skillNames: input.skillNames } : {});
      const binding = await service.prepareInstallOfficeSkills(plan.planId, idObj);
      assertOperationScope(sessionId);
      const approvalId = `ui-skills-apr-${crypto.randomBytes(8).toString('hex')}`;
      const result = await officeAuthority.run({ approvalId, bindingSha256: binding.bindingSha256 }, () =>
        service.executeInstallOfficeSkills({ planId: plan.planId, identity: idObj, approvalId }));
      if ((result.installed || []).some(item => item.status === 'succeeded')) {
        const finalStatus = result.status === 'completed' ? 'completed' : 'failed';
        persistence.upsertTask(uiTaskId, sessionId, finalStatus);
        persistence.upsertTurn(uiTurnId, uiTaskId, sessionId, finalStatus, {
          turnId: uiTurnId,
          outcome: finalStatus,
          finalMessage: '安装内置办公技能',
          totalSteps: 0,
          toolCallsExecuted: 1,
        });
        persistence.saveCheckpoint({
          turnId: uiTurnId,
          sessionId,
          payload: { turnId: uiTurnId, outcome: finalStatus, verification: 'not_applicable' },
        });
      }
      persistence.recordToolEvent(sessionId, null, 'office.skills_installed', {
        turnId: uiTurnId,
        status: result.status,
        code: result.code,
        installed: result.installed,
      });
      return { ok: result.status === 'completed', turnId: uiTurnId, result };
    })),
    resumeApproval: input => {
      const session = activeSession();
      if (input && input.decision === 'denied') pauseQueue(null, session);
      return finishQueueOperation(trackAsyncStateOperation(() => resumeApproval(input)), session);
    },
    answerQuestion: input => {
      const session = activeSession();
      if (input && input.decision === 'cancelled') pauseQueue(null, session);
      return finishQueueOperation(trackAsyncStateOperation(() => answerQuestion(input)), session);
    },
    stop,
    saveDraft,
    createConversation,
    activateConversation,
    renameConversation,
    archiveConversation,
    restoreConversation,
    settleConversation: sessionId => updateConversationInbox(sessionId, 'settle'),
    reopenConversation: sessionId => updateConversationInbox(sessionId, 'reopen'),
    visitConversation: sessionId => updateConversationInbox(sessionId, 'visit'),
    setConversationReminder: (sessionId, dueAt) => updateConversationReminder(sessionId, 'set', { dueAt }),
    cancelConversationReminder: (sessionId, reminderId) => updateConversationReminder(sessionId, 'cancel', { reminderId }),
    wakeConversation: (sessionId, reminderId) => updateConversationReminder(sessionId, 'wake', { reminderId }),
    acknowledgeConversationReminder: (sessionId, reminderId) => updateConversationReminder(sessionId, 'ack', { reminderId }),
    canLeaveWorkspace,
    getWorkdirInfo,
    getWorkdirConversationId: () => a9SessionId,
    ensureWorkdir,
    async listWorkspaceDirectory(target = '.') {
      validateWorkdirPath(target);
      if (!ensureWorkdir(false)) return { ok: true, result: { entries: [], truncated: false } };
      return { ok: true, result: await standaloneWorkspaceService.list(target) };
    },
    setMode,
    getSnapshot,
    getDirectorySummary,
    getActiveConversationId: () => a9SessionId,
    whenReady: whenCheckpointRecoveryReady,
    listCheckpoints,
    queryEvents,
    queryConversation,
    browseConversation,
    searchHistory,
    locateHistory,
    getDelivery,
    undoTurn: (turnId, confirmationId) => trackAsyncStateOperation(() => undoCheckpoint(activeSession(), String(turnId), confirmationId)),
    undoFile: (turnId, relPath, confirmationId) => trackAsyncStateOperation(() => undoCheckpoint(activeSession(), String(turnId), confirmationId, String(relPath))),
    getDiff: turnId => trackStateOperation(() => getDiff(turnId)),
    gitStatus,
    readWorkspaceFile,
    async previewImage(input) {
      try {
        if (!input || input.conversationId !== a9SessionId || typeof input.reference !== 'string' ||
            !/^[a-f0-9]{40}$/.test(input.reference) || Object.keys(input).some((key) => !['conversationId', 'reference'].includes(key))) {
          throw Object.assign(new Error('A9_IMAGE_REFERENCE_INVALID'), { code: 'A9_IMAGE_REFERENCE_INVALID' });
        }
        if (!imageService) throw Object.assign(new Error('A9_IMAGE_REFERENCE_EXPIRED'), { code: 'A9_IMAGE_REFERENCE_EXPIRED' });
        return { ok: true, preview: await imageService.preview(input.reference, a9SessionId) };
      } catch (error) { return { ok: false, error: redactForProjection(serializeError(error)) }; }
    },
    shutdown,
    getShutdownStage: () => shutdownStage,
  };
}

function createConversationId() {
  return `a9c-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
}

const PROVIDER_CONTEXT_MAX_ROUNDS = 20;
const PROVIDER_CONTEXT_MAX_CHARS = 32_000;

/**
 * A9-66 F-007: same selection/statistics as buildPersistedTextContext, from the
 * bounded asynchronous scan summary (newest complete rounds in ascending order,
 * exact complete/visible counts). buildPersistedTextContext stays the
 * independent synchronous oracle.
 */
function buildPersistedTextContextFromSummary(summary) {
  const recent = summary.recent;
  const selected = [];
  let includedChars = 0;
  for (let index = recent.length - 1; index >= 0 && selected.length < PROVIDER_CONTEXT_MAX_ROUNDS; index -= 1) {
    const fact = recent[index];
    const roundChars = fact.requestPrompt.length + fact.finalMessage.length;
    if (includedChars + roundChars > PROVIDER_CONTEXT_MAX_CHARS) break;
    selected.push(fact);
    includedChars += roundChars;
  }
  selected.reverse();
  const omittedRounds = Math.max(0, summary.completeRounds - selected.length);
  return {
    messages: selected.flatMap((fact) => [
      { role: 'user', content: fact.requestPrompt },
      { role: 'assistant', content: fact.finalMessage },
    ]),
    stats: {
      includedRounds: selected.length,
      includedChars,
      omittedRounds,
      visibleRounds: summary.visibleRounds,
      maxRounds: PROVIDER_CONTEXT_MAX_ROUNDS,
      maxChars: PROVIDER_CONTEXT_MAX_CHARS,
      ...(omittedRounds > 0 ? { note: `更早的 ${omittedRounds} 个完整轮次仅在本地可见，未恢复给 Provider。` } : {}),
    },
  };
}

/**
 * 重启/切换时只恢复完整用户+助手文本轮；工具、审批和副作用不进入模型上下文。
 */
function buildPersistedTextContext(facts, providerContextGeneration = 0) {
  const complete = (Array.isArray(facts) ? facts : []).filter((fact) =>
    (Number.isSafeInteger(fact.providerContextGeneration) ? fact.providerContextGeneration : 0) === providerContextGeneration
    &&
    typeof fact.requestPrompt === 'string' && fact.requestPrompt.length > 0
    && typeof fact.finalMessage === 'string' && fact.finalMessage.length > 0);
  const selected = [];
  let includedChars = 0;
  for (let index = complete.length - 1; index >= 0 && selected.length < 20; index -= 1) {
    const fact = complete[index];
    const roundChars = fact.requestPrompt.length + fact.finalMessage.length;
    if (includedChars + roundChars > 32_000) break;
    selected.push(fact);
    includedChars += roundChars;
  }
  selected.reverse();
  const omittedRounds = Math.max(0, complete.length - selected.length);
  return {
    messages: selected.flatMap((fact) => [
      { role: 'user', content: fact.requestPrompt },
      { role: 'assistant', content: fact.finalMessage },
    ]),
    stats: {
      includedRounds: selected.length,
      includedChars,
      omittedRounds,
      visibleRounds: Array.isArray(facts) ? facts.length : 0,
      maxRounds: 20,
      maxChars: 32_000,
      ...(omittedRounds > 0 ? { note: `更早的 ${omittedRounds} 个完整轮次仅在本地可见，未恢复给 Provider。` } : {}),
    },
  };
}

function percentEquivalentRegex(value) {
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const percentBytes = (text) => Array.from(Buffer.from(text, 'utf8'))
    .map((byte) => `%${byte.toString(16).padStart(2, '0')}`)
    .join('');
  // Each Unicode code point may appear literally or as its complete UTF-8
  // percent sequence. This covers legal mixed forms such as `%61b%2F...`
  // without making unescaped secret characters case-insensitive.
  const pattern = Array.from(value).map((character) => {
    const encoded = percentBytes(character);
    const encodedPattern = encoded.replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
    const alternatives = [escape(character), encodedPattern];
    if (character === ' ') alternatives.push('\\+');
    return `(?:${alternatives.join('|')})`;
  }).join('');
  return new RegExp(pattern, 'g');
}

function preflightElectronSqlite(root) {
  try {
    const modulePath = path.join(String(root), 'node_modules', 'better-sqlite3');
    // eslint-disable-next-line global-require
    const Database = require(modulePath);
    const probe = new Database(':memory:');
    const version = probe.prepare('select sqlite_version() v').get();
    probe.close();
    return {
      ok: true,
      sqliteVersion: version && version.v,
      openDatabase: (databasePath, opts) => new Database(databasePath, opts && opts.readonly ? { readonly: true } : {}),
    };
  } catch (err) {
    // A9-67 F-028: a stable probe code precedes the bounded detail so the
    // diagnostic is classifiable without parsing platform-specific messages.
    const message = `${err && err.message ? err.message : String(err)}`;
    const errorCode = err && typeof err.code === 'string' ? err.code : '';
    const code = errorCode === 'MODULE_NOT_FOUND' ? 'A9_PROBE_SQLITE_MODULE_MISSING'
      : errorCode === 'ERR_DLOPEN_FAILED' || /NODE_MODULE_VERSION/.test(message) ? 'A9_PROBE_SQLITE_ABI_MISMATCH'
        : 'A9_PROBE_SQLITE_OPEN_FAILED';
    return { ok: false, code, reason: `${code}: ${message}` };
  }
}

function createSqliteUnavailableRuntime(reason) {
  const safeReason = boundedDiagnosticText(reason);
  return {
    protocolVersion: 1,
    status: 'electron_sqlite_unavailable',
    shareProviderState() { throw Object.assign(new Error('ELECTRON_SQLITE_UNAVAILABLE'), { code: 'ELECTRON_SQLITE_UNAVAILABLE' }); },
    acceptProviderState() { throw Object.assign(new Error('ELECTRON_SQLITE_UNAVAILABLE'), { code: 'ELECTRON_SQLITE_UNAVAILABLE' }); },
    diagnostics: { code: 'ELECTRON_SQLITE_UNAVAILABLE', detail: safeReason },
    whenReady() { return Promise.resolve(); },
    assertAvailable() {},
    configureProvider() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    probeProvider() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    configureShell() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    async continueTask() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    dismissRecovered() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    selectOfficeActions() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    confirmTemplateSample() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    previewHtmlReport() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    installOfficeSkills() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    updateQueue() { return { ok: false, error: { code: 'A9_QUEUE_UNAVAILABLE' } }; },
    async submitTurn() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE', message: 'Electron-ABI better-sqlite3 预检失败，A9 持久化不可用。' } }; },
    async resumeApproval() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    async answerQuestion() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    stop() { return { ok: false }; },
    saveDraft() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    createConversation() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    activateConversation() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    renameConversation() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    archiveConversation() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    restoreConversation() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    settleConversation() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    reopenConversation() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    visitConversation() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    setConversationReminder() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    cancelConversationReminder() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    wakeConversation() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    acknowledgeConversationReminder() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    getActiveConversationId() { return this.getSnapshot().activeConversationId; },
    getDirectorySummary() { return this.getSnapshot(); },
    canLeaveWorkspace() { return { allowed: true, reason: null }; },
    getWorkdirInfo() { return {}; },
    getTransferWorkspace() { throw Object.assign(new Error('ELECTRON_SQLITE_UNAVAILABLE'), { code: 'ELECTRON_SQLITE_UNAVAILABLE' }); },
    getWorkdirConversationId() { return null; },
    ensureWorkdir() { throw Object.assign(new Error('ELECTRON_SQLITE_UNAVAILABLE'), { code: 'ELECTRON_SQLITE_UNAVAILABLE' }); },
    listWorkspaceDirectory() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    setMode() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    getSnapshot() { return { schemaVersion: 1, status: 'electron_sqlite_unavailable', diagnostics: { code: 'ELECTRON_SQLITE_UNAVAILABLE', detail: safeReason } }; },
    listCheckpoints() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    queryEvents() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    queryConversation() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    browseConversation() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    searchHistory() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    locateHistory() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    getDelivery() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    readWorkspaceFile() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    previewImage() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    undoTurn() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    undoFile() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    getDiff() { throw new Error('ELECTRON_SQLITE_UNAVAILABLE'); },
    async gitStatus() { return { ok: false, error: { code: 'ELECTRON_SQLITE_UNAVAILABLE' } }; },
    getShutdownStage() { return null; },
    shutdown() {},
  };
}

function createDiagnosticsRuntime(outcome) {
  const diagnosticStatus = outcome && outcome.status === 'schema_refused' ? 'schema_refused' : 'diagnostics';
  const safeDiagnostics = {
    code: diagnosticStatus === 'schema_refused' ? 'A9_SCHEMA_REFUSED' : 'A9_PERSISTENCE_DIAGNOSTICS',
    detail: boundedDiagnosticText(outcome && (outcome.error || outcome.reason || 'A9 persistence unavailable')),
    ...(outcome && outcome.hint ? { hint: boundedDiagnosticText(outcome.hint) } : {}),
    ...(outcome && Number.isSafeInteger(outcome.foundVersion) ? { foundVersion: outcome.foundVersion } : {}),
  };
  return {
    protocolVersion: A9_PROTOCOL_VERSION,
    status: diagnosticStatus,
    shareProviderState() { throw Object.assign(new Error('A9_DIAGNOSTICS_MODE'), { code: 'A9_DIAGNOSTICS_MODE' }); },
    acceptProviderState() { throw Object.assign(new Error('A9_DIAGNOSTICS_MODE'), { code: 'A9_DIAGNOSTICS_MODE' }); },
    diagnostics: safeDiagnostics,
    whenReady() { return Promise.resolve(); },
    assertAvailable() {},
    configureProvider() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    probeProvider() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    configureShell() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    async continueTask() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    dismissRecovered() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    selectOfficeActions() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    confirmTemplateSample() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    previewHtmlReport() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    installOfficeSkills() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    updateQueue() { return { ok: false, error: { code: 'A9_QUEUE_UNAVAILABLE' } }; },
    async submitTurn() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE', message: '数据库受限诊断模式，禁止执行任务。' } }; },
    async resumeApproval() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    async answerQuestion() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    stop() { return { ok: false }; },
    saveDraft() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    createConversation() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    activateConversation() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    renameConversation() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    archiveConversation() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    restoreConversation() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    settleConversation() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    reopenConversation() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    visitConversation() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    setConversationReminder() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    cancelConversationReminder() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    wakeConversation() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    acknowledgeConversationReminder() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    getActiveConversationId() { return this.getSnapshot().activeConversationId; },
    getDirectorySummary() { return this.getSnapshot(); },
    canLeaveWorkspace() { return { allowed: true, reason: null }; },
    getWorkdirInfo() { return {}; },
    getTransferWorkspace() { throw Object.assign(new Error('A9_DIAGNOSTICS_MODE'), { code: 'A9_DIAGNOSTICS_MODE' }); },
    getWorkdirConversationId() { return null; },
    ensureWorkdir() { throw Object.assign(new Error('A9_DIAGNOSTICS_MODE'), { code: 'A9_DIAGNOSTICS_MODE' }); },
    listWorkspaceDirectory() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    setMode() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    getSnapshot() { return { schemaVersion: A9_PROTOCOL_VERSION, status: diagnosticStatus, diagnostics: safeDiagnostics }; },
    listCheckpoints() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    queryEvents() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    queryConversation() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    browseConversation() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    searchHistory() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    locateHistory() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    getDelivery() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    readWorkspaceFile() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    previewImage() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    undoTurn() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    undoFile() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    getDiff() { throw new Error('A9_DIAGNOSTICS_MODE'); },
    async gitStatus() { return { ok: false, error: { code: 'A9_DIAGNOSTICS_MODE' } }; },
    getShutdownStage() { return null; },
    shutdown() {},
  };
}

module.exports = { createA9AgentRuntime, openA9RuntimePersistence, buildPersistedTextContext, buildPersistedTextContextFromSummary, normalizeConversationTitle: (...args) => requireModule('state/dist').normalizeConversationTitle(...args), A9_PROTOCOL_VERSION, redactUrlUserinfo };
