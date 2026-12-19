'use strict';

/**
 * A9 产品 IPC（A9-06）：版本化 + Schema 校验的 a9 动作白名单。
 * Renderer 只能通过此窄接口访问 A9 能力；未知 action / 多余字段 / 类型
 * 不符一律结构化拒绝。Renderer 不获得 fs/child_process/凭据/任意网络。
 */

const path = require('path');
const { serializeError } = require('./desktop-host');
// A9-72 active-conversation rule: the registry owns it; IPC identity checks reuse it.
const { activeConversationIdOf } = require('./a9-workspace-registry');
const { validateHistoryInput } = require('./a9-history');

const A9_ACTIONS = Object.freeze({
  SNAPSHOT_GET: 'a9.snapshot.get',
  WORKSPACE_LIST: 'a9.workspace.list',
  WORKSPACE_ACTIVATE: 'a9.workspace.activate',
  WORKSPACE_CLOSE: 'a9.workspace.close',
  WORKDIR_START: 'a9.workdir.start',
  WORKDIR_GET: 'a9.workdir.get',
  WORKDIR_OPEN: 'a9.workdir.open',
  WORKDIR_RENAME: 'a9.workdir.rename',
  WORKDIR_LINK: 'a9.workdir.link',
  WORKSPACE_BROWSE: 'a9.workspace.browse',
  MODE_SET: 'a9.mode.set',
  PROVIDER_CONFIGURE: 'a9.provider.configure',
  PROVIDER_PROBE: 'a9.provider.probe',
  IMAGE_PREVIEW: 'a9.image.preview',
  SHELL_CONFIGURE: 'a9.shell.configure',
  TURN_SUBMIT: 'a9.turn.submit',
  TURN_STEER: 'a9.turn.steer',
  TASK_CONTINUE: 'a9.task.continue',
  TURN_RESUME_APPROVAL: 'a9.turn.resumeApproval',
  OFFICE_SELECT: 'a9.approval.select',
  TEMPLATE_CONFIRM_SAMPLE: 'a9.template.confirmSample',
  OFFICE_PREVIEW_HTML: 'a9.office.previewHtml',
  OFFICE_INSTALL_SKILLS: 'a9.office.installSkills',
  BROWSER_HANDOVER: 'a9.browser.handover',
  QUESTION_REPLY: 'a9.question.reply',
  TURN_STOP: 'a9.turn.stop',
  MANAGED_DISMISS_RECOVERED: 'a9.managed.dismissRecovered',
  CONVERSATION_CREATE: 'a9.conversation.create',
  CONVERSATION_ACTIVATE: 'a9.conversation.activate',
  CONVERSATION_RENAME: 'a9.conversation.rename',
  CONVERSATION_ARCHIVE: 'a9.conversation.archive',
  CONVERSATION_RESTORE: 'a9.conversation.restore',
  CONVERSATION_SETTLE: 'a9.conversation.settle',
  CONVERSATION_REOPEN: 'a9.conversation.reopen',
  CONVERSATION_VISIT: 'a9.conversation.visit',
  CONVERSATION_REMIND_SET: 'a9.conversation.remind.set',
  CONVERSATION_REMIND_CANCEL: 'a9.conversation.remind.cancel',
  CONVERSATION_REMIND_ACK: 'a9.conversation.remind.ack',
  CONVERSATION_WAKE: 'a9.conversation.wake',
  DRAFT_SAVE: 'a9.draft.save',
  QUEUE_UPDATE: 'a9.queue.update',
  CHECKPOINT_LIST: 'a9.checkpoint.list',
  CHECKPOINT_UNDO_TURN: 'a9.checkpoint.undoTurn',
  CHECKPOINT_UNDO_FILE: 'a9.checkpoint.undoFile',
  DIFF_GET: 'a9.diff.get',
  GIT_STATUS: 'a9.git.status',
  WORKSPACE_READ: 'a9.workspace.read',
  EVENTS_QUERY: 'a9.events.query',
  CONVERSATION_QUERY: 'a9.conversation.query',
  CONVERSATION_BROWSE: 'a9.conversation.browse',
  HISTORY_SEARCH: 'a9.history.search',
  HISTORY_LOCATE: 'a9.history.locate',
  DELIVERY_GET: 'a9.delivery.get',
  // A9-83：输入框附件（ADR-0407）；完全访问随 a9.mode.set 保存（ADR-0410）。
  ATTACHMENT_CHOOSE: 'a9.attachment.choose',
  ATTACHMENT_STAGE: 'a9.attachment.stage',
  ATTACHMENT_DISCARD: 'a9.attachment.discard',
  // A9-83 Batch 2（ADR-0409）：网址交系统浏览器；工作区 HTML 与图片的本地预览。
  BROWSER_CONTROL: 'a9.browserWindow.control',
  LINK_OPEN: 'a9.link.open',
  PREVIEW_OPEN: 'a9.preview.open',
  PREVIEW_LAYOUT: 'a9.preview.layout',
  PREVIEW_CLOSE: 'a9.preview.close',
  // A9-81 阶段 2（ADR-0400、ADR-0416）：检查器「知识库」与消息「存入知识库」。只接受 v9 作用域请求。
  KNOWLEDGE_STATUS: 'a9.knowledge.status',
  KNOWLEDGE_SYNC: 'a9.knowledge.sync',
  KNOWLEDGE_SYNC_CANCEL: 'a9.knowledge.syncCancel',
  KNOWLEDGE_SEARCH: 'a9.knowledge.search',
  KNOWLEDGE_MEMORIES: 'a9.knowledge.memories',
  KNOWLEDGE_MEMORY: 'a9.knowledge.memory',
  KNOWLEDGE_PREVIEW: 'a9.knowledge.preview',
  KNOWLEDGE_CONFIRM: 'a9.knowledge.confirm',
  KNOWLEDGE_DISCARD: 'a9.knowledge.discard',
});

/**
 * v7 (ADR-0123): compact snapshots and history pages; existing v6 requests remain supported.
 * v6（ADR-0114）：在 v5 有界文件读取基础上增加按会话有界查询持久化事件
 * （a9.events.query，UI 过程回看；跨会话请求由 runtime 拒绝）。
 */
const A9_IPC_SCHEMA_VERSION = 9; // ADR-0319: workspace/conversation-bound requests

function exactObject(value, keys, code, optionalKeys = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error(`${code}: request must be an object`), { code });
  }
  const allowed = keys.concat(optionalKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw Object.assign(new Error(`${code}: unknown field '${key}'`), { code });
  }
  for (const key of keys) {
    if (!(key in value)) throw Object.assign(new Error(`${code}: missing field '${key}'`), { code });
  }
}

const ATTACHMENT_ID = /^[a-f0-9]{32}$/;

function payloadInvalid(detail) {
  return Object.assign(new Error(detail ? `A9_PAYLOAD_INVALID: ${detail}` : 'A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
}

function validateAttachmentIds(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 10 || new Set(ids).size !== ids.length
      || ids.some(id => typeof id !== 'string' || !ATTACHMENT_ID.test(id))) {
    throw payloadInvalid('invalid attachments');
  }
}

function attachmentStoreOf(config) {
  const store = typeof config.getAttachmentStore === 'function' ? config.getAttachmentStore() : null;
  if (!store) throw Object.assign(new Error('A9_ATTACHMENT_UNAVAILABLE'), { code: 'A9_ATTACHMENT_UNAVAILABLE' });
  return store;
}

/** 系统对话框选中的文件逐个暂存；单个失败只列入 rejected，不影响其他文件。 */
function stageChosenFiles(store, files, workspaceId) {
  const attachments = [];
  const rejected = [];
  for (const file of files) {
    try { attachments.push(store.stagePath(file, workspaceId)); }
    catch (error) {
      // 只转交本模块自己的中文说明；系统错误（含本机路径）只给出代码。
      const own = typeof error.code === 'string' && /^A9_[A-Z0-9_]{1,60}$/.test(error.code);
      rejected.push({ name: path.basename(String(file)).slice(0, 255), code: own ? error.code : 'A9_ATTACHMENT_UNREADABLE',
        ...(own && error.message !== error.code ? { message: error.message } : {}) });
    }
  }
  return { ok: true, attachments, rejected };
}

/**
 * A9-81 阶段 2：知识库面板请求的字段白名单与边界。读取类不写工作区；写入只生成预览或按预览摘要确认，
 * 主进程（a9-knowledge-panel.js）再查权限模式、正文字节上限、敏感内容与目标状态。
 */
const KNOWLEDGE_METHODS = Object.freeze({
  [A9_ACTIONS.KNOWLEDGE_STATUS]: 'knowledgeStatus',
  [A9_ACTIONS.KNOWLEDGE_SYNC]: 'knowledgeSync',
  [A9_ACTIONS.KNOWLEDGE_SYNC_CANCEL]: 'knowledgeCancelSync',
  [A9_ACTIONS.KNOWLEDGE_SEARCH]: 'knowledgeSearch',
  [A9_ACTIONS.KNOWLEDGE_MEMORIES]: 'knowledgeMemories',
  [A9_ACTIONS.KNOWLEDGE_MEMORY]: 'knowledgeMemory',
  [A9_ACTIONS.KNOWLEDGE_PREVIEW]: 'knowledgePreview',
  [A9_ACTIONS.KNOWLEDGE_CONFIRM]: 'knowledgeConfirm',
  [A9_ACTIONS.KNOWLEDGE_DISCARD]: 'knowledgeDiscard',
});
const KNOWLEDGE_ACTIONS = Object.freeze(Object.keys(KNOWLEDGE_METHODS));
const KNOWLEDGE_MEMORY_ID = /^mem-\d{8}-[a-f0-9]{8}$/;
const KNOWLEDGE_PLAN_ID = /^[a-f0-9]{32}$/;

function optionalInteger(value, min, max) {
  return value === undefined || (Number.isSafeInteger(value) && value >= min && value <= max);
}
function boundedText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
function validateKnowledgePayload(action, payload) {
  const code = 'A9_PAYLOAD_INVALID';
  if (action === A9_ACTIONS.KNOWLEDGE_STATUS) {
    exactObject(payload, [], code, ['uncoveredStart', 'uncoveredLimit']);
    if (!optionalInteger(payload.uncoveredStart, 0, 1_000_000) || !optionalInteger(payload.uncoveredLimit, 1, 200)) throw payloadInvalid('knowledge status page');
  } else if (action === A9_ACTIONS.KNOWLEDGE_SYNC || action === A9_ACTIONS.KNOWLEDGE_SYNC_CANCEL) {
    exactObject(payload, [], code);
  } else if (action === A9_ACTIONS.KNOWLEDGE_SEARCH) {
    exactObject(payload, ['query'], code, ['sources', 'includeSuperseded', 'start', 'limit']);
    if (!boundedText(payload.query, 256) || (payload.sources !== undefined && !['all', 'memory', 'wiki', 'document'].includes(payload.sources))
        || (payload.includeSuperseded !== undefined && typeof payload.includeSuperseded !== 'boolean')
        || !optionalInteger(payload.start, 0, 199) || !optionalInteger(payload.limit, 1, 50)) throw payloadInvalid('knowledge search');
  } else if (action === A9_ACTIONS.KNOWLEDGE_MEMORIES) {
    exactObject(payload, [], code, ['status', 'start', 'limit']);
    if ((payload.status !== undefined && !['all', 'active', 'superseded'].includes(payload.status))
        || !optionalInteger(payload.start, 0, 10_000) || !optionalInteger(payload.limit, 1, 50)) throw payloadInvalid('knowledge memory page');
  } else if (action === A9_ACTIONS.KNOWLEDGE_MEMORY) {
    exactObject(payload, ['id'], code);
    if (typeof payload.id !== 'string' || !KNOWLEDGE_MEMORY_ID.test(payload.id)) throw payloadInvalid('knowledge memory id');
  } else if (action === A9_ACTIONS.KNOWLEDGE_PREVIEW) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw payloadInvalid('knowledge preview');
    if (payload.operation === 'save') {
      exactObject(payload, ['operation', 'title', 'content'], code, ['tags', 'supersedes']);
      if (!boundedText(payload.title, 120) || /[\r\n]/.test(payload.title) || typeof payload.content !== 'string' || !payload.content.trim()
          || (payload.tags !== undefined && (!Array.isArray(payload.tags) || payload.tags.length > 16 || payload.tags.some(tag => !boundedText(tag, 32))))
          || (payload.supersedes !== undefined && (typeof payload.supersedes !== 'string' || !KNOWLEDGE_MEMORY_ID.test(payload.supersedes)))) {
        throw payloadInvalid('knowledge memory draft');
      }
      // 超出单条记忆上限的正文不进入主进程计划（fail-closed）；精确字节上限由主进程再查。
      if (payload.content.length > 65_536) {
        throw Object.assign(new Error('A9_KNOWLEDGE_CONTENT_TOO_LARGE: 正文超过单条记忆上限，已拒绝；请删减后重新预览。'), { code: 'A9_KNOWLEDGE_CONTENT_TOO_LARGE' });
      }
    } else if (payload.operation === 'supersede') {
      exactObject(payload, ['operation', 'id', 'reason'], code);
      if (typeof payload.id !== 'string' || !KNOWLEDGE_MEMORY_ID.test(payload.id) || !boundedText(payload.reason, 500)) throw payloadInvalid('knowledge supersede');
    } else throw payloadInvalid('knowledge operation');
  } else if (action === A9_ACTIONS.KNOWLEDGE_CONFIRM) {
    exactObject(payload, ['planId', 'bindingSha256', 'confirmed'], code);
    if (typeof payload.planId !== 'string' || !KNOWLEDGE_PLAN_ID.test(payload.planId) || typeof payload.bindingSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(payload.bindingSha256) || payload.confirmed !== true) throw payloadInvalid('knowledge confirmation');
  } else {
    exactObject(payload, ['planId'], code);
    if (typeof payload.planId !== 'string' || !KNOWLEDGE_PLAN_ID.test(payload.planId)) throw payloadInvalid('knowledge plan id');
  }
}

const PREVIEW_ID = /^p[1-9][0-9]{0,8}$/;
const MAX_PREVIEW_COORDINATE = 20000;

/** 预览区矩形（主界面 CSS 像素）；null 表示移走预览视图。 */
function validatePreviewBounds(bounds) {
  if (bounds === null) return;
  exactObject(bounds, ['x', 'y', 'width', 'height'], 'A9_PAYLOAD_INVALID');
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || x > MAX_PREVIEW_COORDINATE || y > MAX_PREVIEW_COORDINATE
      || width <= 0 || height <= 0 || width > MAX_PREVIEW_COORDINATE || height > MAX_PREVIEW_COORDINATE) {
    throw payloadInvalid('preview bounds');
  }
}

function hostCapability(config, name, code) {
  if (typeof config[name] !== 'function') throw Object.assign(new Error(code), { code });
  return config[name];
}

/**
 * ADR-0409：打开网址、摆放与关闭嵌入预览只由宿主完成，不读写工作区，也不等 Runtime 就绪。
 * 这些请求不带作用域；带作用域视为格式错误。
 */
const HOST_ONLY_ACTIONS = Object.freeze([A9_ACTIONS.BROWSER_CONTROL, A9_ACTIONS.LINK_OPEN, A9_ACTIONS.PREVIEW_LAYOUT, A9_ACTIONS.PREVIEW_CLOSE]);
async function handleHostOnlyAction(config, request) {
  if (request.scope !== undefined) throw Object.assign(new Error('A9_SCOPE_INVALID'), { code: 'A9_SCOPE_INVALID' });
  const payload = request.payload;
  if (request.action === A9_ACTIONS.BROWSER_CONTROL) {
    if (request.schemaVersion !== 9) throw payloadInvalid('browser schema');
    exactObject(payload, ['command'], 'A9_PAYLOAD_INVALID');
    if (!['status', 'show', 'hide', 'clear', 'close'].includes(payload.command)) throw payloadInvalid('browser command');
    return await hostCapability(config, 'browserControl', 'A9_BROWSER_UNAVAILABLE')(payload.command);
  }
  if (request.action === A9_ACTIONS.LINK_OPEN) {
    exactObject(payload, ['url'], 'A9_PAYLOAD_INVALID');
    if (typeof payload.url !== 'string' || !payload.url || payload.url.length > 2048) throw payloadInvalid('url');
    return await hostCapability(config, 'openExternalLink', 'A9_LINK_UNAVAILABLE')(payload.url);
  }
  if (request.action === A9_ACTIONS.PREVIEW_LAYOUT) {
    exactObject(payload, ['previewId', 'bounds'], 'A9_PAYLOAD_INVALID');
    if (typeof payload.previewId !== 'string' || !PREVIEW_ID.test(payload.previewId)) throw payloadInvalid('preview id');
    validatePreviewBounds(payload.bounds);
    return hostCapability(config, 'layoutLocalPreview', 'A9_PREVIEW_UNAVAILABLE')(payload.previewId,
      payload.bounds && { x: payload.bounds.x, y: payload.bounds.y, width: payload.bounds.width, height: payload.bounds.height });
  }
  exactObject(payload, ['previewId'], 'A9_PAYLOAD_INVALID');
  if (typeof payload.previewId !== 'string' || !PREVIEW_ID.test(payload.previewId)) throw payloadInvalid('preview id');
  return hostCapability(config, 'closeLocalPreview', 'A9_PREVIEW_UNAVAILABLE')(payload.previewId);
}

const PROVIDER_CONFIGURE_FIELDS = Object.freeze(['baseUrl', 'model', 'apiKey', 'rememberApiKey', 'customHeaders', 'caBundle', 'proxy', 'imageInputEnabled', 'contextBudgetChars', 'composerMaxChars', 'contextWindowTokens', 'requestTimeoutMs', 'idleTimeoutMs', 'thinkingEnabled', 'reasoningEffort', 'quickModels', 'quickSwitch']);
function validateProviderConfigurePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw payloadInvalid('provider settings');
  if (Object.prototype.hasOwnProperty.call(payload, 'quickSwitch')) {
    exactObject(payload, ['quickSwitch', 'baseUrl', 'model'], 'A9_PAYLOAD_INVALID');
    if (payload.quickSwitch !== true) throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid quick switch'), { code: 'A9_PAYLOAD_INVALID' });
  }
  for (const key of Object.keys(payload)) {
    if (!PROVIDER_CONFIGURE_FIELDS.includes(key)) throw Object.assign(new Error(`A9_PAYLOAD_INVALID: unknown '${key}'`), { code: 'A9_PAYLOAD_INVALID' });
  }
}

/**
 * ADR-0414：模型设置是全应用设置。没有活动工作区时，不带作用域的 v9 配置与测试连接由注册表的
 * 全局设置宿主执行（不建工作区、不开状态库）；有活动工作区时注册表拒绝并要求带作用域。
 * 带作用域的请求仍走下方原路径并严格校验作用域。其他动作的作用域要求不变。
 */
const GLOBAL_PROVIDER_ACTIONS = Object.freeze([A9_ACTIONS.PROVIDER_CONFIGURE, A9_ACTIONS.PROVIDER_PROBE]);
function isGlobalProviderRequest(registry, request) {
  return Boolean(registry) && request.schemaVersion === 9 && request.scope === undefined
    && GLOBAL_PROVIDER_ACTIONS.includes(request.action) && typeof registry.configureProviderUnscoped === 'function'
    && !registry.getActive();
}
async function handleGlobalProviderAction(registry, request) {
  if (request.action === A9_ACTIONS.PROVIDER_CONFIGURE) {
    validateProviderConfigurePayload(request.payload);
    return await registry.configureProviderUnscoped(request.payload);
  }
  exactObject(request.payload, [], 'A9_PAYLOAD_INVALID');
  return { ok: true, probe: await registry.probeProviderUnscoped() };
}
/** 未选工作区时随 A9_WORKSPACE_REQUIRED 一起返回已保存的全局模型设置；读取失败只给出诊断码。 */
function globalProviderSnapshot(registry) {
  if (!registry || typeof registry.providerSnapshot !== 'function') return null;
  try { return registry.providerSnapshot(); }
  catch (error) {
    const code = error && typeof error.code === 'string' && /^A9_[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : 'A9_PROVIDER_SETTINGS_UNAVAILABLE';
    return { configured: false, diagnostics: { code, detail: '暂时无法读取全局模型设置。' } };
  }
}

function validateToolScenario(scenario) {
  if (scenario !== undefined && !['general', 'development', 'office', 'knowledge', 'browser', 'all'].includes(scenario)) {
    throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid tool scenario'), { code: 'A9_PAYLOAD_INVALID' });
  }
}

// A9-49 restricted runtimes hold no conversation; their snapshot scope carries only the workspace.
const A9_RESTRICTED_STATUSES = Object.freeze(['electron_sqlite_unavailable', 'diagnostics', 'schema_refused']);

function restrictedScopeRuntime(registry, request) {
  const scope = request.scope;
  if (!registry || request.schemaVersion !== 9 || !scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
  const keys = Object.keys(scope);
  if (keys.length !== 1 || keys[0] !== 'workspaceId') return null;
  const active = registry.getActive();
  if (!active || active.workspaceId !== scope.workspaceId || !active.runtime) return null;
  return A9_RESTRICTED_STATUSES.includes(active.runtime.status) ? active.runtime : null;
}

/** A9-61: restricted/diagnostic runtimes have no startup reconciliation. */
function awaitRuntimeReady(runtime) {
  return runtime && typeof runtime.whenReady === 'function' ? runtime.whenReady() : undefined;
}

function createA9ProductRequestHandler(options) {
  const config = options || {};
  let selectionInFlight = false;
  return async function handleA9ProductRequest(event, request) {
    const browserAction = request?.action === A9_ACTIONS.BROWSER_CONTROL || request?.action === A9_ACTIONS.BROWSER_HANDOVER;
    if (!config.isValidRendererSender || !config.isValidRendererSender(event) ||
        (browserAction && (!event?.senderFrame || event.senderFrame !== event.sender?.mainFrame))) {
      return { ok: false, error: { code: 'RENDERER_CAPABILITY_DENIED' } };
    }
    try {
      exactObject(request, ['schemaVersion', 'action', 'payload'], 'A9_REQUEST_SCHEMA_INVALID', ['scope']);
      if (![6, 7, 8, A9_IPC_SCHEMA_VERSION].includes(request.schemaVersion)) {
        throw Object.assign(new Error(`A9_SCHEMA_VERSION_UNSUPPORTED:${request.schemaVersion}`), { code: 'A9_SCHEMA_VERSION_UNSUPPORTED' });
      }
      if (!Object.values(A9_ACTIONS).includes(request.action)) {
        throw Object.assign(new Error(`A9_ACTION_UNAVAILABLE:${request.action}`), { code: 'A9_ACTION_UNAVAILABLE' });
      }
      if (HOST_ONLY_ACTIONS.includes(request.action)) return await handleHostOnlyAction(config, request);
      const registry = config.workspaceRegistry;
      if (([A9_ACTIONS.CONVERSATION_BROWSE, A9_ACTIONS.HISTORY_SEARCH, A9_ACTIONS.HISTORY_LOCATE, A9_ACTIONS.DELIVERY_GET, A9_ACTIONS.TURN_STEER, A9_ACTIONS.BROWSER_HANDOVER].includes(request.action)
          || KNOWLEDGE_ACTIONS.includes(request.action)) && (request.schemaVersion !== 9 || !request.scope || !registry)) {
        throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
      }
      // ADR-0358: reminders only change a timestamped record, so like ADR-0322 they may target any resident workspace.
      const reminderMethods = Object.freeze({
        [A9_ACTIONS.CONVERSATION_REMIND_SET]: 'setConversationReminder',
        [A9_ACTIONS.CONVERSATION_REMIND_CANCEL]: 'cancelConversationReminder',
        [A9_ACTIONS.CONVERSATION_REMIND_ACK]: 'acknowledgeConversationReminder',
        [A9_ACTIONS.CONVERSATION_WAKE]: 'wakeConversation',
      });
      const reminderAction = Object.prototype.hasOwnProperty.call(reminderMethods, request.action);
      const inboxAction = reminderAction
        || [A9_ACTIONS.CONVERSATION_SETTLE, A9_ACTIONS.CONVERSATION_REOPEN, A9_ACTIONS.CONVERSATION_VISIT].includes(request.action);
      if (inboxAction && (request.schemaVersion !== 9 || !request.scope)) {
        throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
      }
      const workspaceActions = [A9_ACTIONS.WORKSPACE_LIST, A9_ACTIONS.WORKSPACE_ACTIVATE, A9_ACTIONS.WORKSPACE_CLOSE];
      const restrictedRuntime = inboxAction ? null : restrictedScopeRuntime(registry, request);
      if (request.scope !== undefined && !restrictedRuntime) {
        exactObject(request.scope, ['workspaceId', 'conversationId'], 'A9_SCOPE_INVALID');
        if (request.schemaVersion !== 9 || typeof request.scope.workspaceId !== 'string' || !/^[a-f0-9]{64}$/.test(request.scope.workspaceId)
          || typeof request.scope.conversationId !== 'string' || !request.scope.conversationId || request.scope.conversationId.length > 256) {
          throw Object.assign(new Error('A9_SCOPE_INVALID'), { code: 'A9_SCOPE_INVALID' });
        }
      }
      if (request.action === A9_ACTIONS.WORKDIR_START) {
        if (!registry || request.schemaVersion !== 9 || request.scope) throw Object.assign(new Error('A9_SCOPE_INVALID'), { code: 'A9_SCOPE_INVALID' });
        exactObject(request.payload, ['prompt'], 'A9_PAYLOAD_INVALID', ['mode', 'toolScenario']);
        validateToolScenario(request.payload.toolScenario);
        if (request.payload.mode !== undefined && !['full_access', 'read_only'].includes(request.payload.mode)) throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
        if (typeof request.payload.prompt !== 'string' || !request.payload.prompt.trim() || request.payload.prompt.length > 1_000_000) {
          throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
        }
        const maxPromptChars = typeof registry.getComposerMaxChars === 'function' ? registry.getComposerMaxChars() : 128_000;
        if (request.payload.prompt.length > maxPromptChars) {
          return {
            ok: false,
            error: {
              code: 'A9_PROMPT_TOO_LONG',
              message: `输入长度超过当前上限（${maxPromptChars} 字符），请精简或调高设置后重试。`,
            },
          };
        }
        if (selectionInFlight) throw Object.assign(new Error('A9_WORKSPACE_SELECTION_BUSY'), { code: 'A9_WORKSPACE_SELECTION_BUSY' });
        selectionInFlight = true;
        let prepared;
        try { prepared = registry.startDefaultConversation(request.payload.prompt, request.payload.mode); }
        finally { selectionInFlight = false; }
        const { runtime, scope, workdir } = prepared;
        try {
          const toolScenario = request.payload.toolScenario;
          const result = await runtime.submitTurn(request.payload.prompt, {
            acceptOnly: true, ...(toolScenario !== undefined ? { toolScenario } : {}),
          });
          return { ...result, scope, workdir };
        } catch (error) {
          return { ok: false, error: serializeError(error), scope, workdir };
        }
      }
      if (workspaceActions.includes(request.action)) {
        if (!registry || request.schemaVersion !== 9) throw Object.assign(new Error('A9_ACTION_UNAVAILABLE'), { code: 'A9_ACTION_UNAVAILABLE' });
        const values = request.payload;
        if (request.action === A9_ACTIONS.WORKSPACE_LIST) {
          exactObject(values, [], 'A9_PAYLOAD_INVALID');
          return { ok: true, workspaces: registry.directory(), accounting: registry.accounting(),
            ...(registry.dueReminders ? { dueReminders: registry.dueReminders() } : {}) };
        }
        if (selectionInFlight) throw Object.assign(new Error('A9_WORKSPACE_SELECTION_BUSY'), { code: 'A9_WORKSPACE_SELECTION_BUSY' });
        selectionInFlight = true;
        try {
          if (request.action === A9_ACTIONS.WORKSPACE_CLOSE) {
            exactObject(values, ['workspaceId', 'confirmed'], 'A9_PAYLOAD_INVALID');
            if (values.confirmed !== true || typeof values.workspaceId !== 'string') throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
            const result = await registry.close(values.workspaceId);
            const next = registry.getActive();
            if (next && config.selectWorkspace) await config.selectWorkspace(next.workspaceRoot);
            return result;
          }
          exactObject(values, [], 'A9_PAYLOAD_INVALID', ['workspaceId', 'conversationId', 'createConversation', 'chooseDirectory']);
          for (const key of ['createConversation', 'chooseDirectory']) if (values[key] !== undefined && typeof values[key] !== 'boolean') throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
          if ((values.workspaceId !== undefined && (typeof values.workspaceId !== 'string' || !/^[a-f0-9]{64}$/.test(values.workspaceId)))
            || (values.conversationId !== undefined && (typeof values.conversationId !== 'string' || !values.conversationId || values.conversationId.length > 256))
            || (values.chooseDirectory && values.workspaceId) || (values.createConversation && values.conversationId)) throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
          let workspace;
          if (values.chooseDirectory) {
            workspace = config.chooseWorkspace && await config.chooseWorkspace();
            if (!workspace) return { ok: false, cancelled: true };
          } else {
            const known = registry.directory().find(item => item.workspaceId === values.workspaceId);
            if (!known) throw Object.assign(new Error('A9_WORKSPACE_UNKNOWN'), { code: 'A9_WORKSPACE_UNKNOWN' });
            workspace = known.workspaceRoot;
          }
          const knownBefore = new Set(registry.directory().map(item => item.workspaceId));
          const entry = registry.open(workspace);
          if (registry.assertRuntimeAvailable) registry.assertRuntimeAvailable(entry.runtime);
          if (entry.runtime.assertAvailable) entry.runtime.assertAvailable();
          if (values.conversationId && values.conversationId !== activeConversationIdOf(entry.runtime)) {
            const response = await entry.runtime.activateConversation(values.conversationId);
            if (!response || !response.ok) return response;
          } else if (values.createConversation) {
            // A newly opened, empty workspace already has its initial conversation.
            if (knownBefore.has(entry.workspaceId)) {
              const response = await entry.runtime.createConversation();
              if (!response || !response.ok) return response;
            }
          }
          if (config.selectWorkspace) await config.selectWorkspace(entry.workspaceRoot);
          registry.activate(entry.workspaceRoot);
          return { ok: true, scope: { workspaceId: entry.workspaceId, conversationId: activeConversationIdOf(entry.runtime) } };
        } finally { selectionInFlight = false; }
      }
      if (isGlobalProviderRequest(registry, request)) return await handleGlobalProviderAction(registry, request);
      if (registry && request.schemaVersion < 9 && request.action !== A9_ACTIONS.SNAPSHOT_GET) {
        throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
      }
      if (registry && request.schemaVersion === 9 && request.action !== A9_ACTIONS.SNAPSHOT_GET && !request.scope) {
        throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
      }
      const resolveRuntime = () => restrictedRuntime ? restrictedScopeRuntime(registry, request) : (registry && request.scope
        ? (inboxAction ? registry.resolveInboxScope(request.scope)
          : request.action === A9_ACTIONS.WORKDIR_LINK ? registry.resolveWorkdirLinkScope(request.scope)
            // ADR-0406: only this read-only action may name a resident, non-active workspace.
            : request.action === A9_ACTIONS.CONVERSATION_BROWSE && typeof registry.resolveBrowseScope === 'function'
              ? registry.resolveBrowseScope(request.scope) : registry.resolve(request.scope))
        : registry ? (registry.getActive() || {}).runtime : null);
      const runtime = restrictedRuntime || (registry && request.scope ? resolveRuntime()
        : config.getA9Runtime ? await config.getA9Runtime() : registry ? resolveRuntime() : null);
      if (runtime && runtime.__a9WorkspaceRequired === true) {
        const provider = request.action === A9_ACTIONS.SNAPSHOT_GET ? globalProviderSnapshot(registry) : null;
        return {
          ok: false,
          error: {
            code: 'A9_WORKSPACE_REQUIRED',
            message: '尚未选择工作区：A9 runtime 只能绑定主进程确认的活动工作区。',
            recommendedAction: '在产品中选择一个本地工作区后重试。',
          },
          // ADR-0414：设置抽屉在未选工作区时也显示已保存的模型设置、密钥保存方式与最近一次测试结果。
          ...(provider ? { provider } : {}),
        };
      }
      if (!runtime) throw Object.assign(new Error('A9_RUNTIME_UNAVAILABLE'), { code: 'A9_RUNTIME_UNAVAILABLE' });
      // A9-61: serve state-mutating actions only after cooperative startup
      // checkpoint reconciliation settled. Stop and read-only snapshot reads
      // never block UI opening behind reconciliation (A9-68).
      if (request.action !== A9_ACTIONS.TURN_STOP && request.action !== A9_ACTIONS.SNAPSHOT_GET) {
        await awaitRuntimeReady(runtime);
      }
      if (request.action !== A9_ACTIONS.TURN_STOP) {
        // Readiness yields to workspace/conversation selection and shutdown.
        // Re-run the original resolver, including inbox/link/restricted scopes,
        // and never dispatch on a replacement Runtime with the same scope IDs.
        if (registry) {
          // Unscoped status polling stays readable while Provider configuration is in flight.
          // Scoped mutations still pass the original execution gate above.
          if (request.action !== A9_ACTIONS.SNAPSHOT_GET && registry.assertRuntimeAvailable) registry.assertRuntimeAvailable(runtime);
          if (resolveRuntime() !== runtime) throw Object.assign(new Error('A9_SCOPE_STALE'), { code: 'A9_SCOPE_STALE' });
        }
        if (runtime.assertAvailable) runtime.assertAvailable();
      }

      const payload = request.payload || {};
      switch (request.action) {
        case A9_ACTIONS.WORKDIR_GET:
        case A9_ACTIONS.WORKDIR_OPEN:
        case A9_ACTIONS.WORKDIR_RENAME:
        case A9_ACTIONS.WORKDIR_LINK: {
          if (!registry || request.schemaVersion !== 9 || !request.scope) throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
          exactObject(payload, request.action === A9_ACTIONS.WORKDIR_RENAME ? ['name'] : [], 'A9_PAYLOAD_INVALID');
          if (request.action === A9_ACTIONS.WORKDIR_GET) return { ok: true, workdir: runtime.getWorkdirInfo() };
          if (request.action === A9_ACTIONS.WORKDIR_OPEN) {
            const info = runtime.getWorkdirInfo();
            if (!info.created) throw Object.assign(new Error('目录尚未创建。'), { code: 'A9_WORKDIR_NOT_CREATED' });
            if (!config.openWorkdir) throw Object.assign(new Error('A9_WORKDIR_OPEN_UNAVAILABLE'), { code: 'A9_WORKDIR_OPEN_UNAVAILABLE' });
            await config.openWorkdir(info.path);
            return { ok: true };
          }
          if (selectionInFlight) throw Object.assign(new Error('A9_WORKSPACE_SELECTION_BUSY'), { code: 'A9_WORKSPACE_SELECTION_BUSY' });
          selectionInFlight = true;
          try {
            return await registry.changeWorkdir(request.scope, request.action === A9_ACTIONS.WORKDIR_RENAME ? 'rename' : 'link',
              request.action === A9_ACTIONS.WORKDIR_RENAME ? payload.name : async () => {
                if (!config.chooseWorkspace) throw Object.assign(new Error('A9_WORKDIR_PICKER_UNAVAILABLE'), { code: 'A9_WORKDIR_PICKER_UNAVAILABLE' });
                return config.chooseWorkspace();
              });
          } finally { selectionInFlight = false; }
        }
        case A9_ACTIONS.WORKSPACE_BROWSE:
          if (!registry || request.schemaVersion !== 9 || !request.scope) throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
          exactObject(payload, ['path'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.path !== 'string' || payload.path.length > 1024) throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
          return await runtime.listWorkspaceDirectory(payload.path || '.');
        case A9_ACTIONS.SNAPSHOT_GET:
          exactObject(payload, [], 'A9_PAYLOAD_INVALID', ['conversationPage']);
          if (payload.conversationPage !== undefined && (request.schemaVersion < 7 || typeof payload.conversationPage !== 'boolean')) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: conversationPage requires v7 boolean'), { code: 'A9_PAYLOAD_INVALID' });
          }
          {
            const snapshot = runtime.getSnapshot(payload);
            const active = registry && registry.getActive();
            return { ok: true, snapshot: { ...snapshot, ...(active ? {
              scope: { workspaceId: active.workspaceId, conversationId: snapshot.activeConversationId },
              workspaces: registry.directory(), accounting: registry.accounting(),
              ...(registry.dueReminders ? { dueReminders: registry.dueReminders() } : {}),
            } : {}) } };
          }
        case A9_ACTIONS.HISTORY_SEARCH:
          validateHistoryInput('search', request.payload);
          return await runtime.searchHistory(request.payload);
        case A9_ACTIONS.HISTORY_LOCATE:
          validateHistoryInput('locate', request.payload);
          return await runtime.locateHistory(request.payload);
        case A9_ACTIONS.DELIVERY_GET:
          validateHistoryInput('delivery', request.payload);
          return await runtime.getDelivery(request.payload);
        case A9_ACTIONS.CONVERSATION_BROWSE: {
          const values = request.payload;
          exactObject(values, ['conversationId', 'kind'], 'A9_PAYLOAD_INVALID',
            values && values.kind === 'facts' ? ['before', 'limit'] : ['beforeEventId', 'limit']);
          if (typeof values.conversationId !== 'string' || !values.conversationId.trim() || values.conversationId.length > 256 ||
              !['facts', 'events'].includes(values.kind) ||
              ('limit' in values && (!Number.isSafeInteger(values.limit) || values.limit < 1 || values.limit > (values.kind === 'facts' ? 100 : 300)))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid browse page'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if ('before' in values) {
            exactObject(values.before, ['createdAt', 'taskId'], 'A9_PAYLOAD_INVALID');
            if (typeof values.before.createdAt !== 'string' || values.before.createdAt.length > 64 ||
                typeof values.before.taskId !== 'string' || !values.before.taskId || values.before.taskId.length > 256) {
              throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid cursor'), { code: 'A9_PAYLOAD_INVALID' });
            }
          }
          if ('beforeEventId' in values && (!Number.isSafeInteger(values.beforeEventId) || values.beforeEventId < 1)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid event cursor'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.browseConversation(values);
        }
        case A9_ACTIONS.CONVERSATION_QUERY:
          exactObject(payload, ['conversationId'], 'A9_PAYLOAD_INVALID', ['before', 'limit']);
          if (request.schemaVersion < 7 || typeof payload.conversationId !== 'string' || !payload.conversationId ||
              (payload.limit !== undefined && (!Number.isSafeInteger(payload.limit) || payload.limit < 1 || payload.limit > 100))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid conversation page'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.before !== undefined) {
            exactObject(payload.before, ['createdAt', 'taskId'], 'A9_PAYLOAD_INVALID');
            if (typeof payload.before.createdAt !== 'string' || payload.before.createdAt.length > 64 ||
                typeof payload.before.taskId !== 'string' || !payload.before.taskId || payload.before.taskId.length > 256) {
              throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid cursor'), { code: 'A9_PAYLOAD_INVALID' });
            }
          }
          return await runtime.queryConversation(payload);
        case A9_ACTIONS.MODE_SET: {
          // ADR-0410：完全访问与权限模式同一次保存；保存顺序由 Runtime 保证。
          exactObject(payload, ['mode'], 'A9_PAYLOAD_INVALID', ['autoApprove']);
          if (payload.autoApprove !== undefined && typeof payload.autoApprove !== 'boolean') throw payloadInvalid('autoApprove');
          return await runtime.setMode(payload.mode, payload.autoApprove === undefined ? undefined : { autoApprove: payload.autoApprove });
        }
        case A9_ACTIONS.PROVIDER_CONFIGURE: {
          validateProviderConfigurePayload(payload);
          return registry ? await registry.configureProvider(runtime, payload) : await runtime.configureProvider(payload);
        }
        case A9_ACTIONS.PROVIDER_PROBE:
          return { ok: true, probe: registry && typeof registry.probeProvider === 'function'
            ? await registry.probeProvider(runtime) : await runtime.probeProvider() };
        case A9_ACTIONS.IMAGE_PREVIEW:
          exactObject(payload, ['conversationId', 'reference'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.conversationId !== 'string' || !payload.conversationId || payload.conversationId.length > 256 ||
              typeof payload.reference !== 'string' || !/^[a-f0-9]{40}$/.test(payload.reference)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: image identity'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.previewImage(payload);
        case A9_ACTIONS.SHELL_CONFIGURE: {
          // The Renderer cannot name an executable. For an explicit kind the
          // main process opens a native file picker and supplies the path.
          exactObject(payload, ['kind', 'envOverlay'], 'A9_PAYLOAD_INVALID');
          return await runtime.configureShell(payload);
        }
        case A9_ACTIONS.TASK_CONTINUE:
          exactObject(payload, ['conversationId', 'taskId', 'interruptedTurnId', 'recoveryRevision'], 'A9_PAYLOAD_INVALID');
          if (!['conversationId', 'taskId', 'interruptedTurnId'].every((key) => typeof payload[key] === 'string' && payload[key].length > 0 && payload[key].length <= 256) ||
              typeof payload.recoveryRevision !== 'string' || !/^[a-f0-9]{64}$/.test(payload.recoveryRevision)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid continuation identity'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.continueTask(payload);
        case A9_ACTIONS.TURN_SUBMIT: {
          exactObject(payload, ['prompt'], 'A9_PAYLOAD_INVALID', ['toolScenario', 'attachments']);
          validateToolScenario(payload.toolScenario);
          if (payload.attachments !== undefined) {
            validateAttachmentIds(payload.attachments);
            if (typeof payload.prompt !== 'string') throw payloadInvalid('prompt');
            if (!request.scope) throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
            const store = attachmentStoreOf(config);
            const ids = payload.attachments;
            const entries = store.take(ids, request.scope.workspaceId);
            // 暂存只在文件已写入工作区后删除；写入前被拒时保留并告诉界面，用户可以直接重发。
            let saved = false;
            const response = await runtime.submitTurn(payload.prompt, {
              ...(payload.toolScenario !== undefined ? { toolScenario: payload.toolScenario } : {}),
              attachments: entries, onAttachmentsSaved: () => { saved = true; store.release(ids); },
            });
            return saved || !response || response.ok === true ? response : { ...response, attachmentsKept: true };
          }
          return payload.toolScenario === undefined ? await runtime.submitTurn(payload.prompt)
            : await runtime.submitTurn(payload.prompt, { toolScenario: payload.toolScenario });
        }
        case A9_ACTIONS.ATTACHMENT_CHOOSE:
        case A9_ACTIONS.ATTACHMENT_STAGE:
        case A9_ACTIONS.ATTACHMENT_DISCARD: {
          if (!request.scope) throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
          const store = attachmentStoreOf(config);
          const workspaceId = request.scope.workspaceId;
          if (request.action === A9_ACTIONS.ATTACHMENT_DISCARD) {
            exactObject(payload, ['id'], 'A9_PAYLOAD_INVALID');
            if (typeof payload.id !== 'string' || !ATTACHMENT_ID.test(payload.id)) throw payloadInvalid('attachment id');
            return { ok: true, removed: store.discard(payload.id) };
          }
          if (request.action === A9_ACTIONS.ATTACHMENT_STAGE) {
            exactObject(payload, ['name', 'data'], 'A9_PAYLOAD_INVALID');
            if (typeof payload.name !== 'string' || !payload.name || payload.name.length > 255
                || !(payload.data instanceof Uint8Array)) throw payloadInvalid('attachment content');
            return { ok: true, attachment: store.stageBytes(payload.name, payload.data, workspaceId) };
          }
          exactObject(payload, [], 'A9_PAYLOAD_INVALID');
          if (typeof config.chooseAttachmentFiles !== 'function') {
            throw Object.assign(new Error('A9_ATTACHMENT_PICKER_UNAVAILABLE'), { code: 'A9_ATTACHMENT_PICKER_UNAVAILABLE' });
          }
          const files = await config.chooseAttachmentFiles();
          if (!Array.isArray(files) || !files.length) return { ok: false, cancelled: true };
          return stageChosenFiles(store, files, workspaceId);
        }
        case A9_ACTIONS.TURN_STEER: {
          exactObject(payload, ['turnId', 'text'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.turnId !== 'string' || !payload.turnId || payload.turnId.length > 256
              || typeof payload.text !== 'string' || !payload.text.trim() || payload.text.length > 8000) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid turn supplement'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return runtime.steerTurn(request.scope.conversationId, payload);
        }
        case A9_ACTIONS.OFFICE_SELECT: {
          exactObject(payload, ['approvalId', 'bindingDigest', 'conversationId', 'taskId', 'turnId', 'selectedActionIds'], 'A9_PAYLOAD_INVALID');
          if (!['approvalId', 'bindingDigest', 'conversationId', 'taskId', 'turnId'].every(k => typeof payload[k] === 'string' && payload[k].length > 0 && payload[k].length <= 256) ||
              !Array.isArray(payload.selectedActionIds) || payload.selectedActionIds.length < 1 || payload.selectedActionIds.length > 100 ||
              new Set(payload.selectedActionIds).size !== payload.selectedActionIds.length ||
              payload.selectedActionIds.some(id => typeof id !== 'string' || !/^a[0-9]{3}$/.test(id))) {
            throw Object.assign(new Error('A9_OFFICE_SELECTION_INVALID'), { code: 'A9_OFFICE_SELECTION_INVALID' });
          }
          return await runtime.selectOfficeActions(payload);
        }
        case A9_ACTIONS.TEMPLATE_CONFIRM_SAMPLE: {
          exactObject(payload, ['sampleId', 'viewerEnvironment', 'normalSampleSha256', 'boundarySampleSha256'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.sampleId !== 'string' || !payload.sampleId || payload.sampleId.length > 128
            || typeof payload.viewerEnvironment !== 'string' || !payload.viewerEnvironment.trim() || payload.viewerEnvironment.length > 128
            || !/^[a-f0-9]{64}$/.test(String(payload.normalSampleSha256 || ''))
            || !/^[a-f0-9]{64}$/.test(String(payload.boundarySampleSha256 || ''))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid template sample confirmation'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.confirmTemplateSample(payload);
        }
        case A9_ACTIONS.OFFICE_PREVIEW_HTML: {
          exactObject(payload, ['path'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.path !== 'string' || !payload.path || payload.path.length > 4096) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid html preview path'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.previewHtmlReport(payload);
        }
        case A9_ACTIONS.PREVIEW_OPEN: {
          exactObject(payload, ['path', 'placement'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.path !== 'string' || !payload.path || payload.path.length > 4096
              || !['panel', 'window'].includes(payload.placement)) throw payloadInvalid('local preview');
          if (!request.scope) throw Object.assign(new Error('A9_SCOPE_REQUIRED'), { code: 'A9_SCOPE_REQUIRED' });
          if (typeof runtime.openLocalPreview !== 'function') throw Object.assign(new Error('A9_ACTION_UNAVAILABLE'), { code: 'A9_ACTION_UNAVAILABLE' });
          return await runtime.openLocalPreview({ path: payload.path, placement: payload.placement });
        }
        case A9_ACTIONS.OFFICE_INSTALL_SKILLS: {
          exactObject(payload, ['confirmed'], 'A9_PAYLOAD_INVALID', ['skillNames']);
          if (payload.confirmed !== true) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: confirmed must be true'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.skillNames !== undefined && (!Array.isArray(payload.skillNames) || payload.skillNames.some(s => typeof s !== 'string' || !s))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid skillNames'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.installOfficeSkills(payload);
        }
        case A9_ACTIONS.TURN_RESUME_APPROVAL: {
          exactObject(payload, ['approvalId', 'decision', 'bindingDigest', 'conversationId', 'taskId', 'turnId'], 'A9_PAYLOAD_INVALID');
          if (payload.decision !== 'approved' && payload.decision !== 'denied') {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: decision must be approved|denied'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.resumeApproval(payload);
        }
        case A9_ACTIONS.BROWSER_HANDOVER: {
          exactObject(payload, ['action', 'handoverId'], 'A9_PAYLOAD_INVALID');
          if (!['open', 'resume', 'cancel'].includes(payload.action) ||
              typeof payload.handoverId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.handoverId)) {
            throw payloadInvalid('browser handover');
          }
          if (request.scope.conversationId !== activeConversationIdOf(runtime)) throw payloadInvalid('browser owner');
          return await runtime.browserHandover(payload.action, payload.handoverId);
        }
        case A9_ACTIONS.QUESTION_REPLY: {
          exactObject(payload, ['conversationId', 'questionId', 'revision', 'decision'], 'A9_PAYLOAD_INVALID', ['answer']);
          if (typeof payload.conversationId !== 'string' || !payload.conversationId || payload.conversationId.length > 256
            || typeof payload.questionId !== 'string' || !payload.questionId || payload.questionId.length > 256
            || !Number.isSafeInteger(payload.revision) || payload.revision < 1
            || (payload.decision !== 'answered' && payload.decision !== 'cancelled')) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid question identity or decision'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.decision === 'answered') {
            if (typeof payload.answer !== 'string' || !payload.answer.trim() || payload.answer.length > 2048) {
              throw Object.assign(new Error('A9_PAYLOAD_INVALID: answer must be non-empty and at most 2048 characters'), { code: 'A9_PAYLOAD_INVALID' });
            }
          } else if (payload.answer !== undefined) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: cancelled replies must not contain an answer'), { code: 'A9_PAYLOAD_INVALID' });
          }
          // A9-66 F-007: identity check only; never project the full history here.
          if (payload.conversationId !== activeConversationIdOf(runtime)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: conversation mismatch'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.answerQuestion(payload);
        }
        case A9_ACTIONS.MANAGED_DISMISS_RECOVERED:
          exactObject(request.payload, ['conversationId', 'handleId', 'recoveryRevision'], 'A9_PAYLOAD_INVALID');
          if (!['conversationId', 'handleId'].every((key) => typeof payload[key] === 'string' && payload[key].trim() && payload[key].length <= 256)
              || typeof payload.recoveryRevision !== 'string' || !/^[a-f0-9]{64}$/.test(payload.recoveryRevision)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid recovered process identity'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.dismissRecovered(payload);
        case A9_ACTIONS.TURN_STOP:
          return await runtime.stop(request.scope ? request.scope.conversationId : undefined);
        case A9_ACTIONS.CONVERSATION_CREATE:
          exactObject(payload, [], 'A9_PAYLOAD_INVALID');
          return await runtime.createConversation();
        case A9_ACTIONS.CONVERSATION_ACTIVATE:
          exactObject(payload, ['conversationId'], 'A9_PAYLOAD_INVALID');
          return await runtime.activateConversation(payload.conversationId);
        case A9_ACTIONS.CONVERSATION_RENAME:
          exactObject(payload, ['conversationId', 'title'], 'A9_PAYLOAD_INVALID');
          return await runtime.renameConversation(payload.conversationId, payload.title);
        case A9_ACTIONS.CONVERSATION_ARCHIVE:
          exactObject(payload, ['conversationId'], 'A9_PAYLOAD_INVALID');
          return await runtime.archiveConversation(payload.conversationId);
        case A9_ACTIONS.CONVERSATION_RESTORE:
          exactObject(payload, ['conversationId'], 'A9_PAYLOAD_INVALID');
          return await runtime.restoreConversation(payload.conversationId);
        case A9_ACTIONS.CONVERSATION_SETTLE:
        case A9_ACTIONS.CONVERSATION_REOPEN:
        case A9_ACTIONS.CONVERSATION_VISIT: {
          exactObject(request.payload, ['conversationId'], 'A9_PAYLOAD_INVALID');
          if (typeof payload.conversationId !== 'string' || !payload.conversationId.trim() || payload.conversationId.length > 256) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (request.scope.conversationId !== payload.conversationId) {
            throw Object.assign(new Error('A9_SCOPE_INVALID'), { code: 'A9_SCOPE_INVALID' });
          }
          const method = { [A9_ACTIONS.CONVERSATION_SETTLE]: 'settleConversation',
            [A9_ACTIONS.CONVERSATION_REOPEN]: 'reopenConversation', [A9_ACTIONS.CONVERSATION_VISIT]: 'visitConversation' }[request.action];
          if (typeof runtime[method] !== 'function') {
            throw Object.assign(new Error('A9_RUNTIME_UNAVAILABLE'), { code: 'A9_RUNTIME_UNAVAILABLE' });
          }
          return await runtime[method](payload.conversationId);
        }
        case A9_ACTIONS.CONVERSATION_REMIND_SET:
        case A9_ACTIONS.CONVERSATION_REMIND_CANCEL:
        case A9_ACTIONS.CONVERSATION_REMIND_ACK:
        case A9_ACTIONS.CONVERSATION_WAKE: {
          const setting = request.action === A9_ACTIONS.CONVERSATION_REMIND_SET;
          exactObject(request.payload, setting ? ['conversationId', 'dueAt'] : ['conversationId', 'reminderId'], 'A9_PAYLOAD_INVALID');
          const valid = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
          if (!valid(payload.conversationId, 256) || (setting ? !valid(payload.dueAt, 40) : !valid(payload.reminderId, 80))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (request.scope.conversationId !== payload.conversationId) {
            throw Object.assign(new Error('A9_SCOPE_INVALID'), { code: 'A9_SCOPE_INVALID' });
          }
          const method = reminderMethods[request.action];
          if (typeof runtime[method] !== 'function') {
            throw Object.assign(new Error('A9_RUNTIME_UNAVAILABLE'), { code: 'A9_RUNTIME_UNAVAILABLE' });
          }
          const result = await runtime[method](payload.conversationId, setting ? payload.dueAt : payload.reminderId);
          // The change is already persisted. A scheduler failure is reported, never hidden, and the
          // next scan (start, resume, any reminder change) recomputes the nearest due time.
          if (config.onReminderChanged) {
            try { config.onReminderChanged({ action: request.action, scope: request.scope, reminderId: result.reminder ? result.reminder.id : result.reminderId }); }
            catch (error) { return { ...result, warning: { code: 'A9_REMINDER_RESCHEDULE_FAILED', message: String(error && error.code || 'unknown').slice(0, 80) } }; }
          }
          return result;
        }
        case A9_ACTIONS.QUEUE_UPDATE: {
          exactObject(payload, ['conversationId', 'operation'], 'A9_PAYLOAD_INVALID', ['text', 'itemId']);
          const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
          if (request.schemaVersion < 8 || !validId(payload.conversationId)
            || !['add', 'remove', 'pause', 'resume'].includes(payload.operation)
            || (payload.operation === 'add' ? typeof payload.text !== 'string' || !payload.text.trim() || payload.text.length > 1_000_000 : payload.text !== undefined)
            || (payload.operation === 'remove' ? !validId(payload.itemId) : payload.itemId !== undefined)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid queue operation'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.updateQueue(payload);
        }
        case A9_ACTIONS.DRAFT_SAVE:
          exactObject(payload, ['text'], 'A9_PAYLOAD_INVALID');
          return await runtime.saveDraft(payload.text);
        case A9_ACTIONS.CHECKPOINT_LIST:
          exactObject(request.payload, [], 'A9_PAYLOAD_INVALID', ['conversationId', 'before', 'limit']);
          if (payload.conversationId !== undefined &&
              (typeof payload.conversationId !== 'string' || payload.conversationId.length === 0)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid conversationId'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.before !== undefined) {
            exactObject(payload.before, ['createdAt', 'turnId'], 'A9_PAYLOAD_INVALID');
            if (typeof payload.before.createdAt !== 'string' || payload.before.createdAt.length === 0 ||
                typeof payload.before.turnId !== 'string' || payload.before.turnId.length === 0) {
              throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid checkpoint cursor'), { code: 'A9_PAYLOAD_INVALID' });
            }
          }
          if (payload.limit !== undefined && (!Number.isSafeInteger(payload.limit) || payload.limit < 1 || payload.limit > 100)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: invalid checkpoint limit'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.listCheckpoints(payload);
        case A9_ACTIONS.CHECKPOINT_UNDO_TURN: {
          exactObject(payload, ['turnId'], 'A9_PAYLOAD_INVALID', ['confirmationId']);
          if (typeof payload.turnId !== 'string' || payload.turnId.length === 0 ||
              (payload.confirmationId !== undefined && (typeof payload.confirmationId !== 'string' || payload.confirmationId.length === 0))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: turnId is required and confirmationId must be a non-empty string when supplied'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.undoTurn(payload.turnId, payload.confirmationId);
        }
        case A9_ACTIONS.CHECKPOINT_UNDO_FILE: {
          exactObject(payload, ['turnId', 'path'], 'A9_PAYLOAD_INVALID', ['confirmationId']);
          if (typeof payload.turnId !== 'string' || payload.turnId.length === 0 ||
              typeof payload.path !== 'string' || payload.path.length === 0 ||
              (payload.confirmationId !== undefined && (typeof payload.confirmationId !== 'string' || payload.confirmationId.length === 0))) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: turnId/path are required and confirmationId must be a non-empty string when supplied'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.undoFile(payload.turnId, payload.path, payload.confirmationId);
        }
        case A9_ACTIONS.DIFF_GET: {
          exactObject(payload, ['turnId'], 'A9_PAYLOAD_INVALID');
          return await runtime.getDiff(payload.turnId);
        }
        case A9_ACTIONS.GIT_STATUS:
          return await runtime.gitStatus();
        case A9_ACTIONS.WORKSPACE_READ: {
          const allowed = ['path', 'startLine', 'maxLines', 'encoding'];
          for (const key of Object.keys(payload)) {
            if (!allowed.includes(key)) throw Object.assign(new Error(`A9_PAYLOAD_INVALID: unknown '${key}'`), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (typeof payload.path !== 'string' || !Number.isSafeInteger(payload.startLine) || payload.startLine < 1 ||
              !Number.isSafeInteger(payload.maxLines) || payload.maxLines < 1 || payload.maxLines > 2000) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: path/startLine/maxLines are required'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.encoding !== undefined && !['utf-8', 'gbk', 'utf-16le'].includes(payload.encoding)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: unsupported encoding'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.readWorkspaceFile(payload);
        }
        case A9_ACTIONS.EVENTS_QUERY: {
          // ADR-0114：有界事件查询。conversationId 必填（runtime 绑定当前会话并
          // 拒绝跨会话）；turnId/beforeEventId/limit 可选且严格类型化。
          exactObject(payload, ['conversationId'], 'A9_PAYLOAD_INVALID', ['turnId', 'beforeEventId', 'limit']);
          if (typeof payload.conversationId !== 'string' || payload.conversationId.length === 0) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: conversationId must be a non-empty string'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.turnId !== undefined && (typeof payload.turnId !== 'string' || payload.turnId.length === 0)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: turnId must be a non-empty string when supplied'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.beforeEventId !== undefined && !Number.isSafeInteger(payload.beforeEventId)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: beforeEventId must be a safe integer when supplied'), { code: 'A9_PAYLOAD_INVALID' });
          }
          if (payload.limit !== undefined &&
              (!Number.isSafeInteger(payload.limit) || payload.limit < 1 || payload.limit > 1000)) {
            throw Object.assign(new Error('A9_PAYLOAD_INVALID: limit must be an integer between 1 and 1000 when supplied'), { code: 'A9_PAYLOAD_INVALID' });
          }
          return await runtime.queryEvents(payload);
        }
        case A9_ACTIONS.KNOWLEDGE_STATUS:
        case A9_ACTIONS.KNOWLEDGE_SYNC:
        case A9_ACTIONS.KNOWLEDGE_SYNC_CANCEL:
        case A9_ACTIONS.KNOWLEDGE_SEARCH:
        case A9_ACTIONS.KNOWLEDGE_MEMORIES:
        case A9_ACTIONS.KNOWLEDGE_MEMORY:
        case A9_ACTIONS.KNOWLEDGE_PREVIEW:
        case A9_ACTIONS.KNOWLEDGE_CONFIRM:
        case A9_ACTIONS.KNOWLEDGE_DISCARD: {
          validateKnowledgePayload(request.action, request.payload);
          const method = KNOWLEDGE_METHODS[request.action];
          if (typeof runtime[method] !== 'function') throw Object.assign(new Error('A9_ACTION_UNAVAILABLE'), { code: 'A9_ACTION_UNAVAILABLE' });
          return await runtime[method](request.payload);
        }
        default:
          throw Object.assign(new Error('A9_ACTION_UNAVAILABLE'), { code: 'A9_ACTION_UNAVAILABLE' });
      }
    } catch (error) {
      return { ok: false, error: serializeError(error) };
    }
  };
}

module.exports = { createA9ProductRequestHandler, A9_ACTIONS, A9_IPC_SCHEMA_VERSION };
