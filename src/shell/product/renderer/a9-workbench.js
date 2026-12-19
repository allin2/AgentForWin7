'use strict';

/**
 * A9 Alpha 1 unified workbench.
 *
 * Renderer capabilities stay limited to the frozen preload API. This file does
 * not access Node, the filesystem, child processes, credentials, or networking.
 *
 * ADR-0114：对话流按事件渲染过程（model_note / plan_updated / 工具活动组 /
 * approval 留痕），事件以 eventId 去重增量并入；历史过程经 a9.events.query
 * 有界回看。所有不可信文本一律 textContent，单条说明 16 KB、单条工具输出
 * 8 KB 截断并明示。
 */
(function startA9Workbench(root) {
  const api = root.win7Agent;
  // Capture the view identity when a method is read. Each IPC stays bound to
  // that workspace even if the user switches before the response arrives.
  const a9 = api && api.a9 && new Proxy({}, {
    get(_target, key) {
      const target = api.a9;
      const scoped = state.snapshot && state.snapshot.scope && typeof target.forScope === 'function'
        ? target.forScope(state.snapshot.scope) : target;
      return scoped[key];
    },
  });
  if (api && typeof api.onRequestWait === 'function') {
    api.onRequestWait(status => {
      const node = document.getElementById('main-response-wait');
      if (!node) return;
      node.hidden = !status;
      node.textContent = status
        ? `主进程已有 ${status.elapsedSeconds} 秒没有响应。诊断日志：${status.directory || '尚未取得诊断日志目录'}` : '';
    });
    // Cache the existing diagnostic directory before the first long request.
    void api.getDiagnostics().catch(() => { console.warn('A9_DIAGNOSTIC_DIRECTORY_UNAVAILABLE'); });
  }
  const SUPPORTED_MODES = new Set(['full_access', 'read_only']);
  // ADR-0410：权限对话框的第三个选项“完全访问”= full_access 加该作用范围的自动批准；只在界面里使用这个值。
  const FULL_ACCESS_AUTO_CHOICE = 'full_access_auto';
  // 面向用户的权限名称：内部值 full_access / read_only 不变，界面统一用中文说法（ADR-0410）。
  const MODE_LABELS = Object.freeze({
    full_access: '请求审批',
    read_only: '只读分析',
    review: '审阅（暂不可用）',
    needs_selection: '待选择',
  });
  // UX6：窄于此宽度的桌面布局启动时先收起右侧信息面板。
  const INSPECTOR_START_OPEN_MIN_WIDTH = 1440;
  // 每个模式一句后果说明（顶部权限按钮提示与权限对话框共用）。请求审批与完全访问都不是隔离或沙箱（ADR-0362、ADR-0410）。
  const MODE_CONSEQUENCES = Object.freeze({
    full_access: '请求审批：可读写文件、运行命令与 Git，权限与你本人使用这台电脑相同；网页交互、删除、推送等操作会先请你批准。',
    read_only: '只读分析：只阅读和分析，不修改文件、不运行命令。',
    auto: '完全访问：在请求审批的基础上，运行 Python（含脚本里的联网、推送）、删除文件、Git 提交、本地 Git 整理与网页交互直接执行并逐条留痕；直接发出的推送、发布、系统级改动和无法完整分析的命令仍会请你批准。',
  });
  // 面向用户的运行状态：不把 idle / running 等内部状态值直接显示出来。
  const AGENT_STATUS_LABELS = Object.freeze({
    idle: '准备就绪', running: '运行中', cancelling: '正在停止', needs_approval: '等待批准', needs_input: '等待回答',
    completed: '已完成', completed_with_warnings: '已完成（有提醒）', cancelled: '已停止', failed: '失败', blocked: '已阻止',
    interrupted: '已中断', stuck: '无响应', budget_exceeded: '超出上下文预算',
  });
  // A9-34：后台进程状态只说明应用观察到的事实，不宣称“已停止 / 已清理”。
  const MANAGED_STATUS_LABELS = Object.freeze({
    running: '运行中', starting: '正在启动', running_unknown: '可能仍在运行', identity_mismatch: '无法确认进程身份',
  });
  // 按模型 ID 判断是否支持图片输入（视觉）。只作默认值；高级设置里可以强制开启或关闭。
  const VISION_MODEL_PATTERN = /(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|gpt-5|(?:^|[^a-z0-9])o[134](?:-|$)|claude|gemini|vision|[-_.]vl(?:[-_.]|$)|qwen-?vl|qwen-?omni|glm-4v|glm-4\.[15]v|internvl|minicpm-v|llava|pixtral|step-1v|moondream)/i;
  function modelSupportsVision(model) { return VISION_MODEL_PATTERN.test(String(model || '')); }
  const TAB_IDS = ['files', 'changes', 'activity', 'environment'];
  // A9-81 阶段 2（ADR-0400、ADR-0416）：检查器第五页「知识库」。TAB_IDS 保持原四页，选页与方向键切换使用完整列表。
  const INSPECTOR_TAB_IDS = TAB_IDS.concat(['knowledge']);
  const KNOWLEDGE_PAGE = 20;
  const KNOWLEDGE_CONTENT_BYTES = 16384;
  const KNOWLEDGE_SOURCES = ['all', 'memory', 'wiki', 'document'];
  const KNOWLEDGE_MEMORY_FILTERS = ['active', 'superseded', 'all'];
  const KNOWLEDGE_SOURCE_LABELS = Object.freeze({ memory: '已确认记忆', wiki: '知识卡', document: '原始文档' });
  const KNOWLEDGE_SOURCE_FILTER_LABELS = Object.freeze({ all: '全部', memory: '已确认记忆', wiki: '知识卡', document: '原始文档' });
  const KNOWLEDGE_REASON_LABELS = Object.freeze({
    FORMAT_UNSUPPORTED: '格式暂不支持', LEGACY_DOC_UNSUPPORTED: '旧版 .doc 暂不支持', FILE_TOO_LARGE: '文件过大',
    CONTENT_LIMIT: '内容超出索引上限', SENSITIVE_DATA_BLOCKED: '疑似含敏感信息', ENCRYPTED_OR_PROTECTED: '已加密或受保护',
    SCANNED_PDF_NO_TEXT: '扫描版 PDF 没有文字', PARSE_FAILED: '解析失败', PARSE_TIMEOUT: '解析超时', FILE_LOCKED: '文件被占用',
    ACCESS_DENIED: '无权读取', LINK_OR_SPECIAL_FILE: '链接或特殊文件', PATH_TOO_LONG: '路径过长', FILE_COUNT_LIMIT: '超出文件数上限',
    FILE_CHANGED_DURING_SYNC: '同步时文件发生变化', RUNTIME_UNAVAILABLE: '解析组件不可用', ENCODING_UNSUPPORTED: '编码无法识别',
    ACTIVE_CONTENT_UNSUPPORTED: '含宏等活动内容', EXTERNAL_RELATION_UNSUPPORTED: '含外部链接关系', MEMORY_FORMAT_INVALID: '记忆格式无效',
    MEMORY_ID_MISMATCH: '记忆 ID 与文件名不符', MEMORY_UNREADABLE: '记忆无法读取', DIRECTORY_IDENTITY_CHANGED: '目录在同步时发生变化',
  });
  const KNOWLEDGE_ACCESS_TEXT = Object.freeze({
    no_workspace: '还没有打开工作区。打开一个本地工作区后，这里显示知识库的索引状态、检索和已存记忆。',
    unavailable: '运行环境暂时不可用，知识库暂不能读取；可打开诊断查看原因。',
    browse: '只读查看历史期间不能修改知识库；返回执行对话后可继续。',
    read_only: '当前为只读分析：可以查看状态、同步索引和检索；新增、编辑与废弃记忆需要先点顶部「权限」切换为可写模式。',
  });
  // ADR-0414：设置抽屉三页。模型连接是全应用设置，始终可用；工作区相关项在没有工作区时禁用并说明原因。
  const SETTINGS_TAB_IDS = ['model', 'workspace', 'environment'];
  const SKILLS_WORKSPACE_REQUIRED = '请先打开一个本地工作区后再安装内置办公技能。';
  const SHELL_WORKSPACE_REQUIRED = '命令行环境按工作区保存，请先打开一个本地工作区后再修改。';
  const PROVIDER_SCOPE_CHANGED = '工作区状态刚刚变化，请关闭设置后重新打开，再保存或测试模型连接。';
  const NOTE_LIMIT = 16 * 1024;
  // B3：运行时把中文“原因 + 下一步”放在前面，原始（英文）错误跟在该标记之后，这里折叠为“详情”。
  const DETAIL_MARKER = '\n\n原始错误：';
  const TOOL_OUTPUT_LIMIT = 8 * 1024;
  const EVENT_GLOBAL_LIMIT = 2000;
  const EVENT_BYTE_LIMIT = 4 * 1024 * 1024;
  const EVENT_TURN_LIMIT = 500;
  const EVENT_TRIM_RATIO = 0.9;
  // A9-75：stuck / budget_exceeded 同为 Core 终态（a9-agent-status 归入失败阶段），否则改动摘要与交付卡入口不出现。
  const TERMINAL_OUTCOMES = new Set([
    'completed', 'completed_with_warnings', 'blocked', 'failed', 'cancelled', 'interrupted', 'stuck', 'budget_exceeded',
  ]);
  // C1：OUTCOME_LABELS / clampText 与时间线卡片构造器已拆分到 a9-card-renderers.js（workbench.html 先于本脚本加载）。
  const cardRenderers = root.win7AgentCardRenderers || {};
  const { OUTCOME_LABELS, clampText, toolHeadline, toolDetailText, toolSummaryText, toolEndStatus, timelineEntryLabel,
    buildPlanCard, buildApprovalRecord, outcomeTone, outcomeMessageText, buildAttachmentChip, renderRequestBody,
    splitAttachmentNote, previewKindOf, appendLinkedText } = cardRenderers;
  // C3：快照刷新节奏。推送可用时轮询只做保活；无推送能力时保持历史 500 ms。
  const SNAPSHOT_POLL_LEGACY_MS = 500;
  const SNAPSHOT_POLL_MANAGED_MS = 5000;
  const SNAPSHOT_KEEPALIVE_ACTIVE_MS = 30000;
  const SNAPSHOT_KEEPALIVE_IDLE_MS = 60000;

  const state = {
    snapshot: null,
    // ADR-0414：未打开工作区时的全局模型设置（随 A9_WORKSPACE_REQUIRED 返回）；打开工作区后以快照为准。
    globalProvider: null,
    settingsTab: 'model',
    // A9-82（ADR-0405）分屏：只在本窗口内存中。richSide 为焦点栏所在侧；other 为另一栏的只读快照（null 时显示选择器）。
    split: { open: false, richSide: 'left', ratio: 50, maximized: false, rich: null, other: null, move: null, capture: null, layoutKey: 'closed',
      restoreRail: false, pickerQuery: '', pickerSignature: '', dragging: false, flashTimer: null, live: null, liveBusy: null },
    conversationFacts: new Map(),
    conversationPage: null,
    historyLoading: false,
    historyError: '',
    historyNote: null,
    historyExpanded: false,
    explorerSessionId: null,
    explorerPath: '',
    eventsLoaded: false,
    gitWorkspace: null,
    findMatches: [],
    findIndex: -1,
    findObserver: null,
    findTimer: null,
    inboxSettleTimer: null,
    // A9-72：收件箱排列与折叠状态；null 表示尚未从本机偏好读取。
    inboxView: null,
    inboxOpen: null,
    reminderBusy: null,
    locateTarget: null,
    toasts: [],
    gitRequest: 0,
    explorerRequest: 0,
    viewer: null,
    running: false,
    outputGapRequests: new Set(),
    approvalDecisions: new Map(),
    officeSelectionUpdates: new Set(),
    sampleConfirmBusy: null,
    officeSampleSignature: null,
    officeSkillsBusy: false,
    questionReplies: new Map(),
    lastFocused: null,
    providerHydratedSignature: null,
    savedProviderFields: null,
    providerRevision: 0,
    conversationSignature: null,
    continuingTasks: new Map(),
    managedRenderSignature: null,
    managedConfirmation: null,
    managedDismissBusy: false,
    // 用户手动收起后台进程记录后，轮询不再把它重新展开。
    managedUserCollapsed: false,
    renderedConversationId: null,
    activeConversationId: null,
    checkpointScope: '',
    checkpointGeneration: 0,
    checkpointKnown: new Map(),
    checkpointVisible: 10,
    checkpointLoading: false,
    checkpointError: '',
    reviewCache: new Map(),
    reviewEpoch: 0,
    reviewOpenTurn: null,
    reviewOpenFile: null,
    // ADR-0401：“撤销本轮全部”先在该轮行内确认范围，确认后才进入 5 秒可撤回的延迟撤销。
    turnUndoConfirm: null,
    turnUndoConfirmFocus: false,
    reviewConfirmation: null,
    reviewMessages: new Map(),
    pendingUndo: null,
    undoInFlight: null,
    summaryQueue: [],
    summaryActive: 0,
    summaryQueued: new Set(),
    draftHydratedConversationId: null,
    draftTimer: null,
    queueUpdates: new Set(),
    steeringUpdates: new Set(),
    // A9-77 P2-2: the draft version each supplement was sent from, keyed by workspace and conversation.
    steeringDrafts: new Map(),
    undoConfirmations: Object.create(null),
    // ADR-0114：事件数据层与过程渲染状态。
    inspectorEvents: new Map(),
    eventBytes: 0,
    releasedEventCount: 0,
    lowestLoadedEventId: null,
    evictedThroughId: 0,
    turnEvents: new Map(),
    turnIdToFactTask: new Map(),
    activeTurnId: null,
    eventMaxId: 0,
    eventsTruncated: false,
    eventsBeforeId: null,
    eventsError: '',
    eventsLoading: false,
    eventsStatusNote: null,
    workspaceSelectionGeneration: 0,
    workspaceOperation: false,
    defaultConversationPending: false,
    workdirBusy: false,
    workspaceDirectory: [],
    snapshotGeneration: 0,
    snapshotRequest: null,
    snapshotPollingRequests: 0,
    snapshotPollingPauses: 0,
    snapshotPollingClosed: false,
    stopSnapshotPolling: null,
    snapshotPollingMs: 0,
    snapshotPushActive: false,
    snapshotPushDirty: false,
    stopSnapshotPush: null,
    streamDom: new Map(),
    truncatedNote: null,
    localRequest: null,
    // A9-83（ADR-0407）：按对话保存的待发送附件（只有宿主暂存 id 与展示信息）。
    attachments: new Map(),
    attachmentBusy: 0,
    attachmentRenderKey: '',
    // A9-83 Batch 2（ADR-0409）：信息面板中的本地预览（宿主 BrowserView）；previewId 为空表示正在打开。
    localPreview: null,
    localPreviewRequest: 0,
    searchQuery: '',
    streamFollow: true,
    liveTimer: null,
    turnStartAt: 0,
    lastEventAt: 0,
    pendingToolLabel: null,
    // A9-19：运行中工具项的开始时刻（P05 已运行时长）与内存预览（P02，ADR-0135）。
    pendingToolAt: 0,
    runningItems: new Set(),
    liveModelPreview: null,
    // A9-57（ADR-0325）：只读浏览身份。与执行快照、activeConversationId、事件缓存、草稿和队列分离。
    browse: null,
    browseGeneration: 0,
    browseReturn: null,
    browseSaved: null,
    // 体验重构：首次打开工作区时自动启用推荐权限（每个工作区每次启动只尝试一次）。
    defaultModeAttempts: new Set(),
    defaultModePending: new Set(),
    defaultModeFailed: new Set(),
    // 检查器各页自动读取：记录已为哪个工作区/对话读取过，切换页签或轮次结束时自动补读。
    inspectorLoadedFor: Object.create(null),
  };

  function el(id) { return document.getElementById(id); }
  function text(id, value) { const node = el(id); if (node) node.textContent = String(value == null ? '' : value); }
  function setHidden(id, hidden) { const node = el(id); if (node) node.hidden = Boolean(hidden); }
  function modeLabel(mode) { return MODE_LABELS[mode] || String(mode || '-'); }
  function permissionPresentation(snapshot) {
    const { mode, modeScope, autoApprove } = snapshot;
    if (mode === 'read_only') {
      return { label: modeScope === 'conversation' ? '只读并行' : modeLabel(mode),
        consequence: MODE_CONSEQUENCES.read_only, changeHint: '点击可更改。', auto: false };
    }
    if (mode === 'full_access' && autoApprove === true) {
      return { label: '完全访问', consequence: MODE_CONSEQUENCES.auto,
        changeHint: '点击可改为请求审批或只读分析。', auto: true };
    }
    if (mode === 'full_access') {
      return { label: modeLabel(mode), consequence: MODE_CONSEQUENCES.full_access,
        changeHint: '点击可改为只读分析或完全访问。', auto: false };
    }
    return { label: modeLabel(mode), consequence: '', changeHint: '点击选择权限', auto: false };
  }
  function pathName(value) {
    const parts = String(value || '').split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || '已连接工作区';
  }
  function errorMessage(response, fallback) {
    const error = response && response.error ? response.error : response;
    return error && (error.message || error.detail || error.reason)
      ? String(error.message || error.detail || error.reason)
      : fallback;
  }
  /** ADR-0414：设置抽屉不向用户显示作用域错误码；工作区相关失败改为中文的下一步。 */
  function settingsErrorMessage(response, fallback, workspaceText) {
    const error = response && response.error ? response.error : response;
    const code = error && typeof error.code === 'string' ? error.code : '';
    if (code === 'A9_SCOPE_REQUIRED' || code === 'A9_WORKSPACE_REQUIRED') return workspaceText;
    if (code === 'A9_SCOPE_STALE' || code === 'A9_SCOPE_INVALID') return '工作区或对话刚刚发生变化，请关闭设置后重新打开再试。';
    return errorMessage(response, fallback);
  }
  /** ADR-0114 显示上限：截断必须明示，不静默吞内容。 */
  /** 渲染含“原始错误：”标记的失败说明：主文案直接显示，原始错误折叠在可展开的详情里。 */
  function setOutcomeText(container, text) {
    container.textContent = '';
    const markerIndex = text.indexOf(DETAIL_MARKER);
    // ADR-0409：回复正文中的网址可点击，交系统浏览器打开；原始错误详情保持纯文字。
    if (markerIndex < 0) {
      linkedText(container, text);
      return;
    }
    // 说明部分单独成段，其中的网址同样可点；原始错误只在折叠详情里，保持纯文字。
    container.appendChild(linkedText(document.createElement('span'), text.slice(0, markerIndex)));
    const details = document.createElement('details');
    details.className = 'error-detail';
    const summary = document.createElement('summary');
    summary.textContent = '详情（原始错误）';
    const raw = document.createElement('pre');
    raw.className = 'error-detail-raw';
    raw.textContent = text.slice(markerIndex + DETAIL_MARKER.length);
    details.appendChild(summary);
    details.appendChild(raw);
    container.appendChild(details);
  }

  function linkedText(node, value) {
    if (typeof appendLinkedText === 'function') return appendLinkedText(node, value, openExternalLink);
    node.textContent = `${node.textContent || ''}${value}`;
    return node;
  }
  /** ADR-0409：网址只交宿主用系统浏览器打开；应用内不加载网页。 */
  async function openExternalLink(url) {
    if (!a9 || typeof a9.openExternalLink !== 'function') return;
    let response;
    try { response = await a9.openExternalLink(url); } catch (error) { response = { ok: false, error }; }
    if (!response || response.ok === false) showToast('链接没有打开', `${errorMessage(response, '系统浏览器没有响应')}。`, null, 'error');
  }

  /** A9-75：全界面同一时长写法（与“将在 5 秒后撤销”“空闲超时 120 秒”一致），轮次耗时与工具耗时共用。 */
  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
  }
  function runtimeDiagnostic(snapshot) {
    const diagnostic = snapshot && snapshot.diagnostics ? snapshot.diagnostics : {};
    const code = String(diagnostic.code || (snapshot && snapshot.status) || 'A9_RUNTIME_RESTRICTED').slice(0, 100);
    const rawDetail = String(diagnostic.detail || diagnostic.hint || diagnostic.error || '').slice(0, 500);
    const detail = redactDiagnostic(rawDetail);
    return detail ? `${code}: ${detail}` : code;
  }
  function redactDiagnostic(detail) {
    return detail
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1***redacted***@')
      .replace(/((?:authorization|api[-_]?key|password|secret|access[-_]?token)\s*[:=]\s*)(?:bearer\s+)?[^\s,;&]+/gi, '$1***redacted***');
  }
  /**
   * A9-75：设置抽屉用一句中文解释探测结果。#a9-provider-probe-state 继续保留机器可读的原分类值
   * （Win7 验收驱动按 textContent === 'tool_calling' 判定），解释只写在旁边的提示里。
   */
  function providerProbeHint(provider) {
    const value = provider || {};
    if (!value.configured) return '填写服务地址、模型和密钥后点击「保存并连接」。';
    const classification = value.probe && value.probe.classification;
    if (classification === 'tool_calling') return '连接正常：模型支持工具调用，可以发送任务。';
    if (classification === 'chat_only') return '已连通，但这个模型不支持工具调用，无法读写文件或运行命令；请换用支持工具调用的模型。';
    if (classification === 'unavailable') return '连接失败：无法连接模型服务；请检查服务地址、密钥、代理与证书设置。';
    if (classification === 'skipped') return '已跳过连接测试（仅测试入口）。';
    return '还没有测试连接；点「测试连接」确认模型可以使用。';
  }
  /**
   * UX2：已打开工作区但模型未就绪时，欢迎区换成三步引导（填写模型信息 → 测试连接 → 描述第一个任务），
   * 就绪后恢复任务示例。引导说明当前对话的实际权限和更改入口；未打开工作区时隐藏引导。
   */
  function setupStep(id, stepState) {
    const step = el(id);
    if (!step) return;
    step.dataset.state = stepState;
    if (stepState === 'current' || stepState === 'failed') step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  }
  function renderSetupGuide(snapshot, permission) {
    const guide = el('a9-setup-guide');
    const welcome = el('a9-empty-state');
    if (!guide || !welcome) return;
    const provider = snapshot && snapshot.status === 'ready' ? snapshot.provider || {} : null;
    const classification = provider && provider.probe ? provider.probe.classification : '';
    const needed = Boolean(provider) && !(provider.configured === true && classification === 'tool_calling');
    guide.hidden = !needed;
    welcome.dataset.setup = needed ? 'model' : '';
    if (!needed) return;
    const configured = provider.configured === true;
    const settingsProblem = Boolean(provider.diagnostics);
    const failed = configured && (classification === 'chat_only' || classification === 'unavailable');
    setupStep('a9-setup-step-model', settingsProblem ? 'failed' : configured ? 'done' : 'current');
    setupStep('a9-setup-step-probe', !configured || settingsProblem ? 'pending' : failed ? 'failed' : 'current');
    setupStep('a9-setup-step-start', 'pending');
    text('a9-setup-model-detail', settingsProblem
      ? `模型设置需要检查：${provider.diagnostics.detail || '请核对服务地址、模型名称和密钥后重新保存。'}`
      : configured ? `已填写：${provider.model || '模型'}` : '服务地址、模型名称和密钥，可在模型服务商的控制台找到。');
    setHidden('a9-setup-open-settings', configured && !settingsProblem);
    const guidance = provider.probe && provider.probe.guidance;
    text('a9-setup-probe-detail', !configured ? '保存时会自动测试。模型需要支持工具调用，才能读写文件和运行命令。'
      : classification === 'chat_only' ? '已连通，但这个模型不支持工具调用，无法读写文件或运行命令。请换用支持工具调用的模型。'
        : classification === 'unavailable'
          ? (guidance && typeof guidance.title === 'string' && typeof guidance.advice === 'string'
            ? `连接失败：${guidance.title}。${guidance.advice}`
            : '连接失败：无法连接模型服务。请检查服务地址、密钥和网络；企业网络可在设置中填写代理或证书。')
          : '还没有测试连接。点「测试连接」确认模型可以使用。');
    setHidden('a9-setup-probe-actions', !configured || settingsProblem);
    text('a9-setup-probe', failed ? '重新测试' : '测试连接');
    const probeButton = el('a9-setup-probe');
    const editButton = el('a9-setup-edit');
    if (probeButton && editButton) {
      // 换模型才能解决“不支持工具调用”，此时“修改设置”是主操作。
      probeButton.className = classification === 'chat_only' ? 'secondary' : 'primary';
      editButton.className = classification === 'chat_only' ? 'primary' : 'secondary';
    }
    const draft = el('task-prompt') && el('task-prompt').value.trim();
    const permissions = permission.consequence ? `${permission.consequence}可在顶部「权限」更改。`
      : '请先在顶部「权限」选择当前对话的权限。';
    text('a9-setup-start-detail', `${draft ? '你的消息已保留在下方输入框，连接成功后点「发送」即可。' : '连接成功后，在下方输入框描述任务即可。'}${permissions}`);
  }
  function openModelSettings() {
    openDrawer('settings-drawer');
    const url = el('a9-provider-url');
    if (url && typeof url.focus === 'function') {
      url.focus();
      if (typeof url.scrollIntoView === 'function') url.scrollIntoView({ block: 'center' });
    }
  }
  async function probeFromSetupGuide() {
    const button = el('a9-setup-probe');
    const label = button ? button.textContent : '测试连接';
    setFieldError('a9-setup-note', '');
    setButtonBusy(button, true, '正在测试…', label);
    try {
      const response = await probeProvider();
      if (response?.error?.code === 'A9_PROVIDER_PROBE_STALE') return;
      if (!response || response.ok !== true) setFieldError('a9-setup-note', errorMessage(response, '连接测试没有完成，请稍后重试。'));
    } finally {
      setButtonBusy(button, false);
    }
  }
  function setFieldError(id, message) {
    const node = el(id);
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }
  /**
   * 异步按钮统一反馈：点击后立即进入加载与禁用态，完成后恢复原文字。
   * label 为空时只禁用并标记 aria-busy（适用于图标按钮）。
   */
  function setButtonBusy(button, busy, label, idleLabel) {
    if (!button) return;
    if (busy) {
      if (button.dataset && button.dataset.idleLabel === undefined && label) {
        button.dataset.idleLabel = button.textContent || idleLabel || '';
      }
      button.disabled = true;
      if (typeof button.setAttribute === 'function') button.setAttribute('aria-busy', 'true');
      if (button.classList) button.classList.add('is-busy');
      if (label) button.textContent = label;
      return;
    }
    button.disabled = false;
    if (typeof button.removeAttribute === 'function') button.removeAttribute('aria-busy');
    if (button.classList) button.classList.remove('is-busy');
    if (button.dataset && button.dataset.idleLabel !== undefined) {
      button.textContent = button.dataset.idleLabel || idleLabel || '';
      delete button.dataset.idleLabel;
    }
  }
  /** 设置页的行内结果提示（成功 / 需要注意），不弹窗、不抢焦点。 */
  function setSettingsResult(id, message, tone) {
    const node = el(id);
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
    if (node.dataset) node.dataset.tone = tone || 'info';
  }
  /**
   * 轻量通知：替代阻断式弹窗报错。只插入 DOM，不调用 focus()，不打断正在输入的内容；
   * 可选一个操作按钮，自动消失。
   */
  function showToast(title, detail, action, tone) {
    const host = el('a9-notice-toasts');
    if (!host || typeof document.createElement !== 'function') return null;
    const toast = document.createElement('div');
    toast.className = `a9-toast a9-toast-${tone || 'info'}`;
    toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    const body = document.createElement('div');
    const heading = document.createElement('strong');
    heading.textContent = title;
    body.appendChild(heading);
    if (detail) {
      const small = document.createElement('small');
      small.textContent = detail;
      body.appendChild(small);
    }
    toast.appendChild(body);
    if (action && action.label && typeof action.run === 'function') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'a9-toast-open';
      button.textContent = action.label;
      button.addEventListener('click', () => { dismissToast(toast); action.run(); });
      toast.appendChild(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'a9-toast-close';
    close.appendChild(Object.assign(document.createElement('i'), { className: 'ui-icon i-close' }));
    close.setAttribute('aria-label', '关闭通知');
    close.addEventListener('click', () => dismissToast(toast));
    toast.appendChild(close);
    host.appendChild(toast);
    state.toasts = [...(state.toasts || []), toast];
    while (state.toasts.length > 3) dismissToast(state.toasts[0]);
    root.setTimeout(() => dismissToast(toast), tone === 'error' ? 12000 : 8000);
    return toast;
  }
  const PROBE_LABELS = Object.freeze({
    tool_calling: '正常', chat_only: '不支持工具调用', unavailable: '连接失败', auth_failed: '密钥无效',
    unauthorized: '密钥无效', timeout: '连接超时', tls_failed: '证书校验失败', network: '网络不可用',
  });
  function probeLabel(classification) { return PROBE_LABELS[classification] || String(classification || '未知'); }
  function shellDisplayName(kind) {
    return { powershell: 'PowerShell', cmd: 'CMD', bash: 'Bash', busybox: 'BusyBox ash' }[String(kind || '').toLowerCase()] || (kind ? String(kind) : '-');
  }
  /** 图片输入：默认按模型 ID 自动判断，高级设置里可强制开启或关闭。 */
  function resolveImageInput(model) {
    const select = el('a9-provider-images-mode');
    const mode = select ? select.value : 'auto';
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return modelSupportsVision(model);
  }
  function syncVisionNote() {
    const modelInput = el('a9-provider-model');
    const model = modelInput ? String(modelInput.value || '').trim() : '';
    const select = el('a9-provider-images-mode');
    const mode = select ? select.value : 'auto';
    text('a9-provider-vision-note', !model ? ''
      : mode === 'on' ? '图片输入：已手动开启。'
        : mode === 'off' ? '图片输入：已手动关闭。'
          : modelSupportsVision(model) ? '图片输入：已按模型自动开启。' : '图片输入：这个模型按名称判断不支持图片，已自动关闭。');
  }
  /** 命令行默认自动识别；只有用户选了具体程序时才显示程序位置与版本。 */
  function syncShellExplicitFields() {
    const kind = el('a9-shell-kind');
    setHidden('a9-shell-explicit', !kind || kind.value === 'automatic' || !kind.value);
  }
  function inspectorVisible() {
    const inspector = el('inspector');
    if (!inspector) return false;
    if (inspectorIsDrawer()) return Boolean(inspector.classList && inspector.classList.contains('open'));
    const wb = workbenchRoot();
    return !(wb && wb.classList && wb.classList.contains('inspector-closed'));
  }

  /**
   * “系统能判断的，不留给用户”：首次打开、从未保存过权限的工作区，直接启用推荐的请求审批模式（full_access），
   * 不再弹出阻断式选择框；顶部「权限」按钮随时可改为只读分析或完全访问。以下情况仍由用户明确选择（打开对话框）：
   * 已保存的审阅（Review，fail-closed，不得提升）、权限文件损坏（modeDiagnostics）、对话级权限、
   * 需要先处置的后台进程，以及自动启用失败。
   */
  function defaultModeKey(snapshot) {
    return String((snapshot && snapshot.scope && snapshot.scope.workspaceId) || (snapshot && snapshot.workspaceRoot) || '');
  }
  function canApplyDefaultMode(snapshot) {
    return Boolean(snapshot && snapshot.status === 'ready' && snapshot.mode === 'needs_selection'
      && !snapshot.modeDiagnostics && snapshot.modeScope !== 'conversation' && snapshot.workspaceRoot
      && snapshot.modeRecommended === 'full_access' && !state.browse
      && !activeManagedProcesses(snapshot).some((item) => item.cleanupRequired)
      && a9 && typeof a9.setMode === 'function' && !state.defaultModeFailed.has(defaultModeKey(snapshot))
      // 已尝试过却仍是 needs_selection（写入成功但快照未翻转）时，不再静默拦截，交还权限对话框。
      && (state.defaultModePending.has(defaultModeKey(snapshot)) || !state.defaultModeAttempts.has(defaultModeKey(snapshot))));
  }
  async function applyDefaultMode(snapshot) {
    const key = defaultModeKey(snapshot);
    if (!key || state.defaultModeAttempts.has(key)) return false;
    state.defaultModeAttempts.add(key);
    state.defaultModePending.add(key);
    try {
      const response = await a9.setMode('full_access');
      if (!response || response.ok !== true) throw response;
      if (!state.snapshot || defaultModeKey(state.snapshot) !== key) return true;
      const refreshed = await refreshSnapshot();
      const current = state.snapshot;
      if (!refreshed || refreshed.mode !== 'full_access' || defaultModeKey(refreshed) !== key
        || !current || defaultModeKey(current) !== key
        || current.status !== 'ready' || current.mode !== 'full_access' || current.modeDiagnostics
        || current.modeScope === 'conversation' || state.browse) return false;
      showToast('已启用请求审批模式', '可读写文件、运行命令与 Git，高影响操作会先请你批准。只需阅读时，可点顶部「权限」改为只读分析。',
        { label: '更改权限', run: () => {
          if (state.snapshot && defaultModeKey(state.snapshot) === key) configureModeDialog(state.snapshot, true);
        } });
      return true;
    } catch (error) {
      // 自动启用失败时回到原流程：打开权限对话框让用户选择，并说明原因。
      state.defaultModeFailed.add(key);
      if (state.snapshot && defaultModeKey(state.snapshot) === key) {
        configureModeDialog(state.snapshot, true);
        setFieldError('a9-mode-error', `没能自动启用请求审批模式：${errorMessage(error, '请手动选择后重试。')}`);
      }
      return false;
    } finally {
      state.defaultModePending.delete(key);
      const current = state.snapshot;
      if (current && defaultModeKey(current) === key && current.mode === 'needs_selection') {
        if (!state.defaultModeFailed.has(key)) configureModeDialog(current, false);
        syncComposer();
      }
    }
  }
  function showGlobalError(message, recoveryLabel, recovery) {
    const banner = el('error-banner');
    if (!banner) return;
    banner.textContent = '';
    const copy = document.createElement('span');
    copy.textContent = message;
    banner.appendChild(copy);
    if (recoveryLabel && typeof recovery === 'function') {
      const action = document.createElement('button');
      action.type = 'button';
      action.textContent = recoveryLabel;
      action.addEventListener('click', recovery, { once: true });
      banner.appendChild(action);
    }
    banner.hidden = false;
  }
  function clearGlobalError() {
    const banner = el('error-banner');
    if (!banner) return;
    banner.textContent = '';
    banner.hidden = true;
  }

  // A9-75：左栏任务说明按状态给出下一步，替代此前通用的“任务事实会记录在中央时间线”。
  const RAIL_TASK_DETAIL = Object.freeze({
    idle: '可以直接在下方输入下一个任务。',
    running: '过程与结果实时显示在对话中，可随时停止。',
    failed: '失败原因写在对话的最后一轮，调整要求后可重新发送。',
  });
  function setTaskState(label, kind, detail) {
    text('task-state', label);
    el('task-state').className = `task-pill ${kind || 'idle'}`;
    text('rail-task-value', label);
    const railState = el('rail-task-state');
    if (railState && railState.dataset) railState.dataset.state = kind || 'idle';
    text('rail-task-detail', detail || RAIL_TASK_DETAIL[kind || 'idle'] || '任务过程会显示在中间的对话里。');
  }

  function canSubmit() {
    if (state.workdirBusy || state.quickModelSwitch || state.attachmentBusy) return false;
    if (state.defaultConversationPending) return !state.workspaceOperation && Boolean(el('task-prompt').value.trim());
    return root.win7AgentComposerController.controls(state.snapshot, state.running, el('task-prompt').value, pendingAttachments().length).canSend;
  }

  /*
   * A9-83 / ADR-0407 输入框附件：➕ 由主进程弹系统对话框；粘贴与拖入只把文件名和内容交给宿主暂存。
   * 发送时宿主把文件写进 <工作区>/附件/<日期>/，并在请求正文后附上清单。
   * 默认目录新对话的首条消息、只读分析模式下不能添加；有待发送附件时不能补充本轮或加入队列。
   */
  const ATTACHMENT_LIMIT = 10;
  const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
  const ATTACHMENT_REJECT_LABELS = Object.freeze({
    A9_ATTACHMENT_TYPE_BLOCKED: '可执行程序、安装包和快捷方式不能作为附件',
    A9_ATTACHMENT_TOO_LARGE: '超过 20 MB',
    A9_ATTACHMENT_EMPTY: '文件是空的',
    A9_ATTACHMENT_NOT_FILE: '只能添加文件',
    A9_ATTACHMENT_NAME_INVALID: '文件名无效',
    A9_ATTACHMENT_STAGING_FULL: '待发送的附件太多',
    A9_ATTACHMENT_UNREADABLE: '无法读取',
    A9_ATTACHMENT_LIMIT: '每条消息最多 10 个附件',
  });
  // 宿主没有确认释放的暂存：附件 id → { scope, attempt }，见 discardStagedAttachment。
  const unreleasedAttachments = new Map();
  const ATTACHMENT_DISCARD_ATTEMPTS = 5;

  function pendingAttachments(conversationId = state.activeConversationId) {
    return (conversationId && state.attachments.get(conversationId)) || [];
  }

  /** 不能添加附件的原因；可以添加时返回空串。 */
  function attachmentBlockReason() {
    if (!a9 || typeof a9.chooseAttachments !== 'function') return '当前版本不支持附件。';
    if (state.browse) return '浏览历史时不能添加附件。';
    if (state.defaultConversationPending) return '先发送第一条消息创建对话，再添加附件。';
    const snapshot = state.snapshot;
    if (!snapshot || snapshot.status !== 'ready' || !snapshot.scope) return '选择工作区后才能添加附件。';
    if (snapshot.mode !== 'full_access') return '只读分析模式不能添加附件：附件要保存到工作区。';
    if (pendingAttachments().length >= ATTACHMENT_LIMIT) return '每条消息最多 10 个附件。';
    return '';
  }

  function setAttachmentNote(message) {
    const node = el('composer-attachment-note');
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }

  function renderComposerAttachments() {
    const strip = el('composer-attachments');
    if (!strip) return;
    const conversationId = state.activeConversationId || '';
    const items = state.defaultConversationPending ? [] : pendingAttachments();
    const key = `${conversationId}|${items.map((item) => item.id).join(',')}`;
    if (key === state.attachmentRenderKey) return;
    state.attachmentRenderKey = key;
    strip.textContent = '';
    items.forEach((item) => {
      const chip = buildAttachmentChip(item, () => removeComposerAttachment(conversationId, item.id));
      chip.setAttribute('role', 'listitem');
      strip.appendChild(chip);
    });
    strip.hidden = items.length === 0;
  }

  function syncAttachmentControls() {
    renderComposerAttachments();
    const button = el('composer-attach');
    if (!button) return;
    const reason = attachmentBlockReason();
    button.disabled = Boolean(reason) || state.attachmentBusy > 0 || state.workdirBusy;
    button.title = state.attachmentBusy ? '正在添加附件…' : reason || '添加附件（也可以粘贴或拖入文件）';
    button.setAttribute('aria-busy', state.attachmentBusy ? 'true' : 'false');
  }

  function rejectedText(rejected) {
    return rejected.map((item) => `${item.name}（${ATTACHMENT_REJECT_LABELS[item.code] || item.message || '无法添加'}）`).join('；');
  }

  /** “未添加”提示。切换对话时宿主还没接受暂存、因而被拒收的文件单独成句，说明原因。 */
  function rejectedNote(rejected) {
    const switched = rejected.filter((item) => item.code === 'A9_ATTACHMENT_SWITCHED');
    const other = rejected.filter((item) => item.code !== 'A9_ATTACHMENT_SWITCHED');
    return [
      switched.length ? `切换对话时还在添加的文件未添加：${switched.map((item) => item.name).join('、')}` : '',
      other.length ? `未添加：${rejectedText(other)}` : '',
    ].filter(Boolean).join('；');
  }

  /** 新暂存的附件并入该对话；超过 10 个的部分立即按该对话的范围释放暂存并说明。 */
  function addStagedAttachments(conversationId, staged, rejected, scope) {
    const current = pendingAttachments(conversationId).slice();
    const overflow = [];
    staged.forEach((item) => {
      if (current.length < ATTACHMENT_LIMIT) current.push({ id: item.id, name: item.name, bytes: item.bytes, kind: item.kind });
      else overflow.push(item);
    });
    overflow.forEach((item) => {
      discardStagedAttachment(item.id, scope);
      rejected.push({ name: item.name, code: 'A9_ATTACHMENT_LIMIT' });
    });
    if (current.length) state.attachments.set(conversationId, current);
    setAttachmentNote(rejectedNote(rejected));
    syncComposer();
  }

  /**
   * 宿主在附件写入工作区之前拒绝发送：原附件放回在前，等待期间新加的排在后面；
   * 超出 10 个的新附件按发送时的工作区与对话释放暂存（界面可能已切走），并在提示里列为“未添加”。
   */
  function restoreKeptAttachments(conversationId, original, showNote, scope) {
    const originalIds = new Set(original.map((item) => item.id));
    const added = pendingAttachments(conversationId).filter((item) => !originalIds.has(item.id));
    const room = Math.max(0, ATTACHMENT_LIMIT - original.length);
    const dropped = added.slice(room);
    dropped.forEach((item) => discardStagedAttachment(item.id, scope));
    state.attachments.set(conversationId, original.concat(added.slice(0, room)));
    if (showNote && dropped.length) {
      setAttachmentNote(rejectedNote(dropped.map((item) => ({ name: item.name, code: 'A9_ATTACHMENT_LIMIT' }))));
    }
  }

  /** 当前视图的工作区与对话；未绑定工作区的新对话没有范围。 */
  function currentAttachmentScope() {
    const scope = state.snapshot && state.snapshot.scope;
    return scope && scope.workspaceId && scope.conversationId
      ? { workspaceId: scope.workspaceId, conversationId: scope.conversationId } : null;
  }

  /**
   * 释放暂存一律按附件所属的工作区与对话发出：界面可能已切到别的对话，或切到还没绑定工作区的新对话。
   * 宿主没有确认释放（拒绝、范围已过期、返回失败）时记下来，之后渲染到那个对话的快照时再试，每项最多 5 次；
   * 剩下的暂存在下次启动时由宿主清空。
   */
  function discardStagedAttachment(id, scope, attempt = 1) {
    const snapshotAtRequest = state.snapshot;
    const target = scope && api && api.a9 && typeof api.a9.forScope === 'function' ? api.a9.forScope(scope) : null;
    const failed = (code) => {
      console.warn('A9_ATTACHMENT_DISCARD_FAILED', code || 'unknown');
      if (!scope || attempt >= ATTACHMENT_DISCARD_ATTEMPTS) return;
      unreleasedAttachments.set(id, { scope, attempt });
      // 原对话的快照可能已先于过期回包到达。同一份快照只立即补试一次。
      if (code === 'A9_SCOPE_STALE' && state.snapshot !== snapshotAtRequest) {
        retryUnreleasedAttachments(currentAttachmentScope());
      }
    };
    if (!target || typeof target.discardAttachment !== 'function') { failed('A9_SCOPE_REQUIRED'); return; }
    Promise.resolve()
      .then(() => target.discardAttachment(id))
      .then((response) => { if (!response || response.ok !== true) failed(response && response.error && response.error.code); },
        (error) => failed(error && error.code));
  }

  /** 渲染到某个对话的快照时，再释放之前没能释放、属于这个对话的暂存。 */
  function retryUnreleasedAttachments(scope) {
    if (!scope || !unreleasedAttachments.size) return;
    for (const [id, entry] of [...unreleasedAttachments]) {
      if (entry.scope.workspaceId !== scope.workspaceId || entry.scope.conversationId !== scope.conversationId) continue;
      unreleasedAttachments.delete(id);
      discardStagedAttachment(id, entry.scope, entry.attempt + 1);
    }
  }

  function removeComposerAttachment(conversationId, id) {
    const remaining = pendingAttachments(conversationId).filter((item) => item.id !== id);
    if (remaining.length) state.attachments.set(conversationId, remaining);
    else state.attachments.delete(conversationId);
    discardStagedAttachment(id, currentAttachmentScope());
    setAttachmentNote('');
    syncComposer();
    const prompt = el('task-prompt');
    if (prompt && !prompt.disabled) prompt.focus();
  }

  async function withAttachmentBusy(work) {
    state.attachmentBusy += 1;
    syncComposer();
    try { return await work(); }
    finally { state.attachmentBusy -= 1; syncComposer(); }
  }

  async function chooseComposerAttachments() {
    const reason = attachmentBlockReason();
    if (reason) { setAttachmentNote(reason); return; }
    if (state.attachmentBusy) return;
    const conversationId = state.activeConversationId;
    const scope = currentAttachmentScope();
    await withAttachmentBusy(async () => {
      try {
        const response = await a9.chooseAttachments();
        if (!response || response.cancelled) return;
        if (response.ok !== true) { setAttachmentNote(errorMessage(response, '添加附件失败。')); return; }
        addStagedAttachments(conversationId, response.attachments || [], (response.rejected || []).slice(), scope);
      } catch (error) {
        setAttachmentNote(errorMessage(error, '添加附件失败。'));
      }
    });
  }

  function pad2(value) { return String(value).padStart(2, '0'); }

  /** 剪贴板截图通常叫 image.png：改成带时间的名字，免得同名。 */
  function pastedFileName(file, index) {
    const name = String(file.name || '');
    if (name && !/^image\.(png|jpe?g|gif|bmp)$/i.test(name)) return name;
    const now = new Date();
    const ext = (/\.([a-z0-9]+)$/i.exec(name) || [null, (file.type || '').split('/')[1] || 'png'])[1].toLowerCase().replace('jpeg', 'jpg');
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    return `截图-${stamp}${index ? `-${index + 1}` : ''}.${ext}`;
  }

  /** 粘贴或拖入的文件：逐个读成内容交宿主暂存（不交本机路径）。 */
  async function stageComposerFiles(files, renameScreenshots) {
    const reason = attachmentBlockReason();
    if (reason) { setAttachmentNote(reason); return; }
    const conversationId = state.activeConversationId;
    // 先取出绑定当前工作区与对话的暂存调用。分界是宿主接受暂存：切换对话时还没被宿主接受的文件
    // （无论是否已读完）仍按原对话发出、被拒收，绝不暂存到新对话；已被接受的留在原对话。
    const stageAttachment = a9.stageAttachment;
    const scope = currentAttachmentScope();
    await withAttachmentBusy(async () => {
      const staged = [];
      const rejected = [];
      const room = ATTACHMENT_LIMIT - pendingAttachments(conversationId).length;
      for (const [index, file] of files.entries()) {
        const name = renameScreenshots ? pastedFileName(file, files.length > 1 ? index : 0) : String(file.name || '未命名');
        if (staged.length >= room) { rejected.push({ name, code: 'A9_ATTACHMENT_LIMIT' }); continue; }
        if (file.size > ATTACHMENT_MAX_BYTES) { rejected.push({ name, code: 'A9_ATTACHMENT_TOO_LARGE' }); continue; }
        if (file.size === 0) { rejected.push({ name, code: file.type ? 'A9_ATTACHMENT_EMPTY' : 'A9_ATTACHMENT_NOT_FILE' }); continue; }
        try {
          const data = new Uint8Array(await file.arrayBuffer());
          const response = await stageAttachment(name, data);
          const code = response && response.error && response.error.code;
          if (response && response.ok === true && response.attachment) staged.push(response.attachment);
          // 宿主只接受活动工作区与对话：宿主处理这次暂存之前切走，请求按原对话发出并被拒收（A9_SCOPE_STALE），不会落到新对话。
          else if (code === 'A9_SCOPE_STALE' && state.activeConversationId !== conversationId) rejected.push({ name, code: 'A9_ATTACHMENT_SWITCHED' });
          else rejected.push({ name, code, message: errorMessage(response, '无法添加') });
        } catch (error) {
          // 拖入的文件夹读不出内容：按“只能添加文件”说明。
          rejected.push({ name, code: error && error.code ? error.code : 'A9_ATTACHMENT_NOT_FILE', message: error && error.code ? errorMessage(error, '') : '' });
        }
      }
      addStagedAttachments(conversationId, staged, rejected, scope);
    });
  }

  function onComposerPaste(event) {
    const data = event.clipboardData;
    const files = data && data.files ? Array.from(data.files) : [];
    // 同时带文字时按文字粘贴（例如从 Word 复制的段落也会附带一张图片）。
    if (!files.length || (typeof data.getData === 'function' && data.getData('text/plain'))) return;
    event.preventDefault();
    void stageComposerFiles(files, true);
  }

  function draggingFiles(event) {
    const types = event.dataTransfer && event.dataTransfer.types;
    return Boolean(types && Array.from(types).includes('Files'));
  }

  function activeManagedProcesses(snapshot) {
    return (snapshot?.managedProcesses || []).filter(item =>
      (!item.owner || item.owner.conversationId === snapshot.activeConversationId) &&
      (['running', 'starting', 'running_unknown', 'identity_mismatch'].includes(item.lastProbeStatus) || item.cleanupRequired === true));
  }

  function canStopConversation(snapshot) {
    return state.running || (snapshot?.controls ? snapshot.controls.canStop === true : activeManagedProcesses(snapshot).length > 0);
  }

  /**
   * A9-72（FR-12）：输入区始终标明当前对话是「可写」还是「只读并行」；写槽位被其他对话占用时，
   * 标记可点击，跳到占用者。工作区级只读（没有其他会话占用写槽位）显示「只读」。
   */
  function composerModeView(snapshot) {
    if (!snapshot || snapshot.status !== 'ready') return null;
    const holder = snapshot.writeSlot && snapshot.writeSlot.conversationId && snapshot.writeSlot.conversationId !== snapshot.activeConversationId
      ? snapshot.writeSlot : null;
    if (snapshot.mode === 'full_access') return { text: '可写', tone: 'write', holder: null };
    if (snapshot.mode === 'read_only') {
      const parallel = snapshot.modeScope === 'conversation' || Boolean(holder);
      return { text: parallel ? '只读并行' : '只读', tone: 'read', holder };
    }
    return { text: '未选择权限', tone: 'unset', holder: null };
  }

  function renderComposerMode(snapshot) {
    const badge = el('composer-mode');
    if (!badge) return;
    const view = composerModeView(snapshot);
    badge.hidden = !view;
    if (!view) return;
    badge.textContent = view.holder ? `${view.text} · 写入：${view.holder.title || '新对话'}` : view.text;
    badge.dataset.tone = view.tone;
    badge.dataset.holderConversationId = view.holder ? view.holder.conversationId : '';
    badge.disabled = !view.holder;
    badge.title = view.holder ? `当前对话为${view.text}；点击查看正在写入的对话` : view.tone === 'write' ? '当前对话可以写入工作区' : view.tone === 'read' ? '当前对话只能阅读和提问' : '请先选择权限';
    badge.setAttribute('aria-label', badge.title);
  }

  function renderWriteSlot(snapshot) {
    renderComposerMode(snapshot);
    const button = el('write-slot-owner');
    if (!button) return;
    const holder = snapshot?.writeSlot;
    const elsewhere = holder?.conversationId && holder.conversationId !== snapshot.activeConversationId;
    button.hidden = Boolean(state.browse || state.defaultConversationPending || !elsewhere);
    if (elsewhere) button.textContent = `查看正在写入的对话：${holder.title || '新对话'}`;
  }

  function renderManagedProcesses(snapshot) {
    const container = el('a9-managed-processes');
    if (!container) return;
    const records = (snapshot.managedProcesses || []).filter((item) => !item.owner || item.owner.conversationId === snapshot.activeConversationId);
    const signature = JSON.stringify([snapshot.workspaceRoot, snapshot.activeConversationId, records]);
    const wasHidden = container.hidden;
    container.hidden = records.length === 0;
    syncManagedProcessesDisclosure(records, wasHidden);
    if (state.managedRenderSignature === signature) return;
    state.managedRenderSignature = signature;
    const cards = el('a9-managed-cards'); cards.textContent = '';
    for (const item of records) {
      const card = document.createElement('article'); card.className = 'managed-process-card';
      card.dataset.handleId = item.handleId;
      card.dataset.conversationId = snapshot.activeConversationId;
      card.dataset.recoveryRevision = item.recoveryRevision || '';
      const title = document.createElement('strong'); title.textContent = item.handleId;
      const identity = document.createElement('p'); identity.className = 'quiet';
      identity.textContent = `PID ${item.pid || '未知'} · 启动时间 ${item.startedAt || '未知'}`;
      const command = document.createElement('pre'); command.className = 'managed-process-command';
      // command 已由 Runtime 的现有 redactSecrets 脱敏；仅以文本显示。
      command.textContent = item.command || '';
      const status = document.createElement('p'); status.className = 'managed-process-status';
      status.textContent = item.lastProbeStatus === 'user_dismissed'
        ? '用户确认处置，应用未证实清理'
        : item.cleanupRequired ? '清理未确认' : MANAGED_STATUS_LABELS[item.lastProbeStatus] || item.lastProbeStatus || '状态未知';
      card.append(title, identity, command, status);
      if (item.canDismissRecovered) {
        const button = document.createElement('button'); button.type = 'button';
        button.dataset.action = 'dismiss-recovered'; button.textContent = '我已检查残留，解除此记录';
        button.disabled = state.managedDismissBusy;
        button.addEventListener('click', () => {
          if (state.managedDismissBusy || state.managedConfirmation) return;
          // 捕获本卡片身份，轮询刷新不能替换确认目标。
          state.managedConfirmation = { conversationId: card.dataset.conversationId, handleId: item.handleId,
            recoveryRevision: item.recoveryRevision, trigger: button };
          const dialog = el('a9-managed-dismiss-dialog');
          Object.assign(dialog.dataset, { conversationId: card.dataset.conversationId, handleId: item.handleId, recoveryRevision: item.recoveryRevision });
          text('a9-managed-dismiss-identity', `${item.handleId} · PID ${item.pid} · ${item.startedAt}`);
          setFieldError('a9-managed-dismiss-error', '');
          openDialog(dialog); el('a9-managed-dismiss-cancel').focus();
        });
        card.appendChild(button);
      } else if (item.dismissBlockedReason) {
        const reason = document.createElement('p'); reason.className = 'quiet';
        reason.textContent = `暂不能解除记录：${item.dismissBlockedReason}`; card.appendChild(reason);
      }
      cards.appendChild(card);
    }
  }

  /**
   * 后台进程记录默认收起，只在“从无到有”时自动展开一次；用户手动收起后
   * 保持收起，不被后续轮询重新弹开。摘要行始终给出数量与运行中状态，
   * 收起时也能判断是否还有东西在跑。
   */
  function syncManagedProcessesDisclosure(records, wasHidden) {
    const details = el('a9-managed-details');
    if (!details) return;
    text('a9-managed-count', String(records.length));
    const activeCount = records.filter((item) => ['running', 'starting', 'running_unknown', 'identity_mismatch'].includes(item.lastProbeStatus)).length;
    const cleanupCount = records.filter((item) => item.cleanupRequired === true).length;
    text('a9-managed-summary-state', activeCount > 0
      ? `运行中 ${activeCount}`
      : cleanupCount > 0 ? `待处置 ${cleanupCount}` : '已结束');
    const container = el('a9-managed-processes');
    if (container) container.dataset.active = activeCount > 0 ? 'true' : 'false';
    if (wasHidden && records.length > 0 && !state.managedUserCollapsed) {
      details.open = true;
    }
  }

  function closeManagedDismiss() {
    if (state.managedDismissBusy) return;
    const confirmation = state.managedConfirmation;
    state.managedConfirmation = null;
    closeDialog(el('a9-managed-dismiss-dialog'));
    const trigger = confirmation && confirmation.trigger;
    const fallback = el('a9-managed-processes');
    const focus = trigger && trigger.isConnected ? trigger : fallback && !fallback.hidden ? fallback : el('task-prompt');
    if (focus) focus.focus();
  }

  async function confirmManagedDismiss() {
    if (state.browse && browseBlocked('解除后台进程记录')) return;
    const confirmation = state.managedConfirmation;
    if (!confirmation || state.managedDismissBusy) return;
    state.managedDismissBusy = true;
    const dialog = el('a9-managed-dismiss-dialog'); dialog.setAttribute('aria-busy', 'true');
    const buttons = [el('a9-managed-dismiss-confirm'), el('a9-managed-dismiss-cancel')];
    buttons.forEach((button) => { button.disabled = true; });
    setFieldError('a9-managed-dismiss-error', '');
    let succeeded = false;
    try {
      const result = await a9.dismissRecovered(confirmation.conversationId, confirmation.handleId, confirmation.recoveryRevision);
      if (!result || result.ok !== true) { setFieldError('a9-managed-dismiss-error', errorMessage(result, '解除记录失败，请刷新后重试。')); return; }
      succeeded = true;
      text('a9-managed-result', '用户确认处置，应用未证实清理');
      await refreshSnapshot();
    } catch (error) { setFieldError('a9-managed-dismiss-error', errorMessage(error, '解除记录失败，请刷新后重试。')); }
    finally {
      state.managedDismissBusy = false; dialog.removeAttribute('aria-busy');
      buttons.forEach((button) => { button.disabled = false; });
      if (succeeded) closeManagedDismiss();
      else el('a9-managed-dismiss-cancel').focus();
    }
  }

  function syncComposer() {
    syncAttachmentControls();
    const toolScenario = el('a9-tool-scenario');
    if (toolScenario) toolScenario.disabled = state.running || state.workspaceOperation || state.workdirBusy;
    syncScenarioPicker();
    syncThinkingPicker();
    const modelPicker = el('a9-quick-model');
    if (modelPicker) modelPicker.disabled = state.running || state.quickModelSwitch || state.workspaceOperation || state.workdirBusy ||
      Boolean(state.snapshot?.pendingApproval || state.snapshot?.pendingQuestion);
    if (state.defaultConversationPending) {
      renderWriteSlot(null);
      el('task-prompt').disabled = state.workspaceOperation;
      el('run-task').hidden = false;
      el('run-task').disabled = !canSubmit();
      el('cancel-task').hidden = true;
      el('rail-stop').hidden = true;
      el('queue-task').hidden = true;
      if (el('steer-task')) el('steer-task').hidden = true;
      if (el('steering-status')) el('steering-status').hidden = true;
      el('composer-queue').hidden = true;
      text('session-status', '发送首条消息后以请求审批模式创建对话；需要读写文件或运行命令时才会创建默认目录。');
      return;
    }
    const snapshot = state.snapshot;
    const runtimeUnavailable = Boolean(snapshot && snapshot.status !== 'ready');
    const blockedMode = !snapshot || runtimeUnavailable || !SUPPORTED_MODES.has(snapshot.mode);
    const blockedApproval = Boolean(snapshot && (snapshot.pendingApproval || snapshot.agentStatus === 'needs_approval'));
    const blockedQuestion = Boolean(snapshot && (snapshot.pendingQuestion || snapshot.agentStatus === 'needs_input'));
    const prompt = el('task-prompt');
    const send = el('run-task');
    const stop = el('cancel-task');
    const railStop = el('rail-stop');
    const hasManaged = activeManagedProcesses(snapshot).length > 0;
    const canStop = canStopConversation(snapshot);
    const stopKind = state.running
      ? 'turn'
      : snapshot && snapshot.controls ? snapshot.controls.stopKind : hasManaged ? 'managed_process' : 'none';
    prompt.disabled = Boolean(state.workdirBusy) || !root.win7AgentComposerController.controls(snapshot, state.running, prompt.value).canDraft;
    const draftingWhileRunning = state.running && !prompt.disabled;
    const steering = snapshot?.steering;
    const steerButton = el('steer-task');
    const steeringStatus = el('steering-status');
    const submittingSteering = state.steeringUpdates.has(state.activeConversationId);
    const steerVisible = Boolean(draftingWhileRunning && steering?.activeTurnId && typeof a9.steerTurn === 'function');
    prompt.placeholder = draftingWhileRunning
      ? (steerVisible ? '补充本轮要求，或起草下一条消息…' : '起草下一条消息，当前任务结束后手动发送…')
      : '描述要完成的任务，或询问当前代码…';
    prompt.setAttribute('aria-label', steerVisible ? '本轮补充或下一条消息' : draftingWhileRunning ? '下一条消息草稿' : '任务描述');
    el('composer-send-guidance').hidden = draftingWhileRunning;
    el('composer-draft-guidance').hidden = !draftingWhileRunning;
    el('composer-guidance').classList.toggle('drafting', draftingWhileRunning);
    send.hidden = state.running;
    const queueButton = el('queue-task');
    if (queueButton) {
      queueButton.hidden = !state.running;
      queueButton.disabled = state.workdirBusy || submittingSteering || state.queueUpdates.has(state.activeConversationId)
        || !root.win7AgentComposerController.controls(snapshot, state.running, prompt.value, pendingAttachments().length).canQueue;
      queueButton.title = pendingAttachments().length ? '带附件的消息不能加入队列，请在当前任务结束后发送。' : '';
    }
    if (steerButton) {
      steerButton.hidden = !steerVisible;
      steerButton.disabled = !steerVisible || submittingSteering || state.queueUpdates.has(state.activeConversationId)
        || steering.status === 'pending' || !prompt.value.trim() || prompt.value.trim().length > steering.remainingChars
        || pendingAttachments().length > 0;
      steerButton.title = pendingAttachments().length ? '附件不能作为本轮补充发送，请在当前任务结束后发送。' : '';
    }
    if (steeringStatus) {
      const message = steering?.status === 'pending' ? '补充待生效'
        : steering?.status === 'applied' ? `补充已在第 ${steering.step} 步生效`
        : steering?.status === 'not_applied' ? '本轮已结束或暂停，补充未生效。' : '';
      steeringStatus.textContent = message;
      steeringStatus.hidden = !message;
    }
    renderQueue(snapshot);
    stop.hidden = !canStop;
    // ADR-0314：运行中可编辑下一条草稿，执行动作仍只有停止；不自动发送。
    railStop.hidden = true;
    send.disabled = !canSubmit();
    stop.disabled = !canStop;
    railStop.disabled = !canStop;
    const stopLabel = stopKind === 'turn' ? '停止任务' : stopKind === 'managed_process' ? '停止后台进程' : '停止';
    text('cancel-task-label', stopLabel);
    text('rail-stop-label', stopLabel);
    if (runtimeUnavailable) text('session-status', '运行环境暂时不可用。请点左下角「诊断」查看原因，或重新启动应用后再试。');
    else if (!snapshot) text('session-status', '选择一个本地工作区后再开始任务。');
    else if (blockedMode) {
      text('session-status', state.defaultModePending.has(defaultModeKey(snapshot))
        ? '正在为此工作区启用请求审批模式…' : '请点顶部「权限」为当前工作区选择权限。');
    }
    else if (blockedApproval) text('session-status', '请先处理当前对话的审批。');
    else if (snapshot?.pendingHandover) text('session-status', '请完成浏览器操作后继续，或取消本轮任务。');
    else if (blockedQuestion) text('session-status', '请先回答或取消上方的问题；等待期间不会继续执行，也不会自动同意任何操作。');
    else if (!snapshot.provider || !snapshot.provider.configured) {
      text('session-status', setupGuideVisible() ? '还没有连接模型。按上方步骤填写服务地址、模型和密钥后即可发送。'
        : '还没有连接模型。点顶部「模型未配置」填写服务地址、模型和密钥后即可发送。');
    } else if (!snapshot.provider.probe || snapshot.provider.probe.classification !== 'tool_calling') {
      text('session-status', setupGuideVisible() ? '模型连接还没有通过测试。按上方步骤完成测试后即可发送。'
        : '模型连接还没有通过测试。打开设置点「测试连接」，通过后即可发送。');
    }
    else if (state.running) text('session-status', steerVisible ? '任务正在执行，可以补充本轮要求。' : '任务正在执行；可以先起草下一条消息，结束后再发送。');
    else if (hasManaged) {
      const recovered = activeManagedProcesses(snapshot).filter((item) => item.pidReusePossible === true);
      text('session-status', recovered.length > 0
        ? `有 ${recovered.length} 个后台进程来自上次运行，无法确认是否仍是同一进程，应用不会自动结束它。请在任务管理器中确认并结束后，再点「停止后台进程」。`
        : '后台进程仍在运行；可以继续工作，或点「停止后台进程」结束它们。');
    } else if (snapshot.writeSlot && snapshot.writeSlot.conversationId !== snapshot.activeConversationId) {
      text('session-status', snapshot.mode === 'read_only' ? '当前为只读并行，可继续阅读和提问。' : snapshot.writeSlot.reason);
    }
    // A9-56（ADR-0324）：就绪时不再常驻说明；空文本由 .status-line:empty 收起，阻断与异常仍写入同一 live region。
    else text('session-status', '');
    // A9-19 L03：阻断原因始终可见；例行说明在较矮窗口中收起（文本保留在 DOM 中）。
    const routine = Boolean(snapshot) && !runtimeUnavailable && !blockedMode && !blockedApproval && !blockedQuestion
      && Boolean(snapshot.provider && snapshot.provider.configured && snapshot.provider.probe
        && snapshot.provider.probe.classification === 'tool_calling') && !hasManaged;
    el('session-status').dataset.tone = routine ? 'info' : 'block';
    renderWriteSlot(snapshot);
  }

  function setupGuideVisible() {
    const guide = el('a9-setup-guide');
    const welcome = el('a9-empty-state');
    return Boolean(guide && welcome && !guide.hidden && !welcome.hidden);
  }

  function resizeComposer() {
    const prompt = el('task-prompt');
    prompt.style.height = 'auto';
    prompt.style.height = `${Math.min(prompt.scrollHeight, 170)}px`;
    syncComposer();
  }

  // 原生 DOM Range 只索引当前已加载正文，不请求更多历史或改写正文节点。
  function refreshConversationFind(navigate = false) {
    if (el('conversation-find').hidden) return;
    const query = el('conversation-find-input').value;
    const matches = [];
    if (query) {
      const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      const walker = document.createTreeWalker(el('a9-task-stream'), root.NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          return node.parentElement.closest('button, [hidden], [aria-hidden="true"]')
            ? root.NodeFilter.FILTER_REJECT : root.NodeFilter.FILTER_ACCEPT;
        },
      });
      let node;
      while ((node = walker.nextNode())) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(node.data))) {
          matches.push({ node, start: match.index, end: match.index + match[0].length });
        }
      }
    }
    state.findMatches = matches;
    state.findIndex = matches.length ? Math.max(0, Math.min(state.findIndex, matches.length - 1)) : -1;
    selectConversationMatch(navigate);
  }

  function selectConversationMatch(navigate) {
    const total = state.findMatches.length;
    const hasQuery = Boolean(el('conversation-find-input').value);
    text('conversation-find-count', hasQuery ? `${total ? state.findIndex + 1 : 0} / ${total} 处匹配` : '输入查找内容');
    el('conversation-find-prev').disabled = total === 0;
    el('conversation-find-next').disabled = total === 0;
    const selection = root.getSelection();
    if (selection.anchorNode && el('a9-task-stream').contains(selection.anchorNode)) selection.removeAllRanges();
    if (!total) return;
    const match = state.findMatches[state.findIndex];
    const range = document.createRange();
    range.setStart(match.node, match.start);
    range.setEnd(match.node, match.end);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!navigate) return;
    let parent = range.startContainer.parentElement;
    while (parent && parent !== el('conversation')) {
      if (parent.tagName === 'DETAILS') parent.open = true;
      parent = parent.parentElement;
    }
    state.streamFollow = false;
    const scroller = el('conversation');
    const rect = range.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    scroller.scrollTop += rect.top - viewport.top - scroller.clientHeight / 2;
  }

  function openConversationFind() {
    if (state.browse && browseBlocked('使用正文查找（查找只覆盖执行对话正文）；可直接选择并复制只读正文')) return;
    if (navigationIsDrawer() && el('navigation-rail').classList.contains('open')) closeNavigation();
    if (inspectorIsDrawer() && el('inspector').classList.contains('open')) closeInspector();
    el('conversation-find').hidden = false;
    el('conversation-find-open').setAttribute('aria-expanded', 'true');
    refreshConversationFind();
    el('conversation-find-input').focus();
    el('conversation-find-input').select();
  }

  function closeConversationFind() {
    el('conversation-find').hidden = true;
    el('conversation-find-open').setAttribute('aria-expanded', 'false');
    state.findMatches = [];
    state.findIndex = -1;
    const selection = root.getSelection();
    if (selection.anchorNode && el('conversation').contains(selection.anchorNode)) selection.removeAllRanges();
    el('task-prompt').focus();
  }

  function moveConversationMatch(direction) {
    refreshConversationFind();
    if (!state.findMatches.length) return;
    state.findIndex = (state.findIndex + direction + state.findMatches.length) % state.findMatches.length;
    selectConversationMatch(true);
  }

  // ------------------------------------------------------------------
  // ADR-0114 事件数据层：归一化、去重并入、按轮次组织。
  // ------------------------------------------------------------------

  function normalizeTimelineEvent(raw) {
    if (!raw || typeof raw.type !== 'string') return null;
    const eventId = Number(raw.eventId);
    if (!Number.isSafeInteger(eventId) || eventId <= 0) return null;
    return {
      eventId,
      type: raw.type,
      turnId: raw.turnId || null,
      timestamp: raw.timestamp || '',
      data: raw.data && typeof raw.data === 'object' ? raw.data : {},
    };
  }

  function normalizeQueriedEvent(raw) {
    if (!raw) return null;
    const eventId = Number(raw.eventId);
    if (!Number.isSafeInteger(eventId) || eventId <= 0) return null;
    const payload = raw.payload && typeof raw.payload === 'object' ? raw.payload : null;
    const type = payload && typeof payload.type === 'string'
      ? payload.type
      : (typeof raw.eventType === 'string' ? raw.eventType : '');
    if (!type) return null;
    const data = payload && payload.data && typeof payload.data === 'object'
      ? payload.data
      : (payload || {});
    return {
      eventId,
      type,
      turnId: raw.turnId || null,
      timestamp: raw.createdAt || '',
      data,
    };
  }

  function estimatedEventBytes(event) {
    return JSON.stringify(event.data || {}).length * 2 + 128;
  }

  function discardEvent(event) {
    state.inspectorEvents.delete(event.eventId);
    state.eventBytes -= event.estimatedBytes;
    state.releasedEventCount += 1;
    state.evictedThroughId = Math.max(state.evictedThroughId, event.eventId);
    if (event.turnId) {
      const bucket = state.turnEvents.get(event.turnId);
      if (bucket) {
        bucket.ids.delete(event.eventId);
        bucket.events = bucket.events.filter((item) => item.eventId !== event.eventId);
        bucket.released = (bucket.released || 0) + 1;
      }
      // A tool end can mutate its start node. Rebuild affected blocks so no
      // removed event, group item or pending-tool reference remains in the DOM.
      state.streamDom.forEach((block) => {
        if (block.root.dataset.turnId !== event.turnId || !block.renderedIds.includes(event.eventId)) return;
        block.pendingItems.forEach(settleItem);
        block.progressEl.textContent = '';
        block.renderedEvents = 0;
        block.renderedIds = [];
        block.groupEl = null;
        block.groupItemsEl = null;
        block.groupCount = 0;
        block.pendingItems = new Map();
        block.legacyEl = null;
        block.releasedEl = null;
        if (block.previewEl) { block.previewEl = null; block.previewBodyEl = null; }
      });
    }
  }

  function enforceEventCaps() {
    const countTarget = Math.floor(EVENT_GLOBAL_LIMIT * EVENT_TRIM_RATIO);
    const byteTarget = Math.floor(EVENT_BYTE_LIMIT * EVENT_TRIM_RATIO);
    let discarded = false;
    if (state.inspectorEvents.size > EVENT_GLOBAL_LIMIT || state.eventBytes > EVENT_BYTE_LIMIT) {
      const oldest = eventsForInspector();
      for (const event of oldest) {
        if (state.inspectorEvents.size <= countTarget && state.eventBytes <= byteTarget) break;
        discardEvent(event);
        discarded = true;
      }
    }
    state.turnEvents.forEach((bucket) => {
      if (bucket.events.length <= EVENT_TURN_LIMIT) return;
      const target = Math.floor(EVENT_TURN_LIMIT * EVENT_TRIM_RATIO);
      for (const event of bucket.events.slice()) {
        if (bucket.events.length <= target) break;
        discardEvent(event);
        discarded = true;
      }
    });
    if (discarded) {
      const oldestRetained = eventsForInspector()[0];
      state.eventsBeforeId = oldestRetained ? oldestRetained.eventId : null;
      state.eventsTruncated = true;
    }
  }

  function ingestEvents(events, explicitOlder = false) {
    let changed = false;
    const lowestBeforeBatch = state.lowestLoadedEventId;
    let lowestInBatch = null;
    for (const event of events) {
      if (!event) continue;
      if (state.inspectorEvents.has(event.eventId)) continue;
      if (!explicitOlder && event.eventId <= state.evictedThroughId) continue;
      const bytes = estimatedEventBytes(event);
      const bucket = event.turnId ? state.turnEvents.get(event.turnId) : null;
      if (explicitOlder && (state.inspectorEvents.size >= EVENT_GLOBAL_LIMIT
        || state.eventBytes + bytes > EVENT_BYTE_LIMIT
        || (bucket && bucket.events.length >= EVENT_TURN_LIMIT))) continue;
      event.estimatedBytes = bytes;
      state.inspectorEvents.set(event.eventId, event);
      state.eventBytes += bytes;
      if (explicitOlder && lowestBeforeBatch !== null
        && event.eventId >= lowestBeforeBatch) {
        state.releasedEventCount = Math.max(0, state.releasedEventCount - 1);
        if (bucket) bucket.released = Math.max(0, (bucket.released || 0) - 1);
      }
      if (lowestInBatch === null || event.eventId < lowestInBatch) lowestInBatch = event.eventId;
      changed = true;
      if (event.eventId > state.eventMaxId) state.eventMaxId = event.eventId;
      if (event.type === 'turn_started' && event.turnId) {
        // 多个轮次同窗时以时间线顺序的最后一个 turn_started 为当前轮。
        state.activeTurnId = event.turnId;
      }
      if (!event.turnId) continue;
      const turnBucket = state.turnEvents.get(event.turnId);
      if (turnBucket) {
        if (turnBucket.ids.has(event.eventId)) continue;
        turnBucket.ids.add(event.eventId);
        turnBucket.events.push(event);
        turnBucket.events.sort((a, b) => a.eventId - b.eventId);
      } else {
        state.turnEvents.set(event.turnId, { ids: new Set([event.eventId]), events: [event], released: 0 });
      }
      if (event.type === 'tool_start') {
        state.pendingToolLabel = toolHeadline(event.data);
        state.pendingToolAt = Date.parse(event.timestamp || '') || Date.now();
      }
      if (event.type === 'tool_end') { state.pendingToolLabel = null; state.pendingToolAt = 0; }
      state.lastEventAt = Date.now();
      changed = true;
    }
    if (lowestInBatch !== null) {
      state.lowestLoadedEventId = lowestBeforeBatch === null
        ? lowestInBatch : Math.min(lowestBeforeBatch, lowestInBatch);
    }
    if (!explicitOlder) enforceEventCaps();
    return changed;
  }

  function ingestTimelineEvents(timeline) {
    return ingestEvents((timeline || []).map(normalizeTimelineEvent).filter(Boolean));
  }

  function eventsForInspector() {
    return Array.from(state.inspectorEvents.values()).sort((a, b) => a.eventId - b.eventId);
  }

  function resetConversationEvents() {
    if (typeof cancelPendingUndo === 'function') cancelPendingUndo();
    state.historyGeneration = (state.historyGeneration || 0) + 1;
    state.conversationFacts = new Map();
    state.conversationPage = null;
    state.historyLoading = false;
    state.historyError = '';
    state.historyNote = null;
    state.historyExpanded = false;
    state.inspectorEvents = new Map();
    state.eventBytes = 0;
    state.releasedEventCount = 0;
    state.lowestLoadedEventId = null;
    state.evictedThroughId = 0;
    state.turnEvents = new Map();
    state.turnIdToFactTask = new Map();
    state.activeTurnId = null;
    state.eventMaxId = 0;
    state.eventsTruncated = false;
    state.eventsBeforeId = null;
    state.eventsError = '';
    state.eventsLoading = false;
    state.eventsLoaded = false;
    if (typeof setButtonBusy === 'function' && typeof el === 'function') {
      ['activity-refresh', 'file-activity-refresh'].forEach((id) => setButtonBusy(el(id), false));
    }
    state.findIndex = -1;
    state.findMatches = [];
    state.eventsStatusNote = null;
    state.streamDom = new Map();
    state.pendingToolLabel = null;
    state.truncatedNote = null;
    const stream = el('a9-task-stream');
    stream.textContent = '';
  }

  /**
   * 历史过程回看：会话加载/切换/轮次结束后拉取最近 300 条事件；截断以
   * hasMore 明示。失败不阻塞事实渲染（fail-open 于展示层，不涉及写入）。
   */
  async function loadConversationEvents(older = false) {
    if (!a9 || !state.activeConversationId) return;
    if (state.eventsLoading) return;
    const limit = older ? Math.min(300, EVENT_GLOBAL_LIMIT - state.inspectorEvents.size) : 300;
    if (limit <= 0) return;
    const requestedConversationId = state.activeConversationId;
    const generation = state.historyGeneration;
    const busyButtons = typeof el === 'function' && typeof setButtonBusy === 'function'
      ? ['activity-refresh', 'file-activity-refresh'].map(el).filter(Boolean) : [];
    state.eventsLoading = true;
    busyButtons.forEach((button) => setButtonBusy(button, true));
    state.conversationSignature = null;
    if (state.snapshot) renderConversation(state.snapshot);
    try {
      const response = await a9.queryEvents({ conversationId: requestedConversationId, limit,
        ...(older && state.eventsBeforeId ? { beforeEventId: state.eventsBeforeId } : {}) });
      if (requestedConversationId !== state.activeConversationId || generation !== state.historyGeneration) return;
      if (!response || response.ok !== true) throw new Error(errorMessage(response, 'EVENT_HISTORY_UNAVAILABLE'));
      const normalized = (response.events || []).map(normalizeQueriedEvent).filter(Boolean);
      ingestEvents(normalized, older);
      if (older || state.eventsBeforeId === null) {
        state.eventsTruncated = response.hasMore === true || state.releasedEventCount > 0;
        const oldestRetained = eventsForInspector()[0];
        if (oldestRetained) state.eventsBeforeId = oldestRetained.eventId;
      }
      state.eventsError = '';
      state.eventsLoaded = true;
    } catch (_error) {
      if (requestedConversationId === state.activeConversationId && generation === state.historyGeneration) {
        // 异常可能来自传输层，不把未经脱敏的 message 带入会话界面。
        state.eventsError = '过程记录加载失败：未能获取记录，可重试。已有请求和结果仍保留。';
      }
    } finally {
      if (busyButtons.length && (generation === state.historyGeneration || !state.eventsLoading)) {
        busyButtons.forEach((button) => setButtonBusy(button, false));
      }
      if (requestedConversationId === state.activeConversationId && generation === state.historyGeneration) {
        state.eventsLoading = false;
        state.conversationSignature = null;
        if (state.snapshot) {
          renderTimeline();
          renderConversation(state.snapshot);
          renderContextMeter(state.snapshot);
        }
      }
    }
  }

  /** 事实（taskId）与轮次（turnId）在执行期间可能尚未关联；此处补齐映射。 */
  function resolveTurnId(fact) {
    if (fact.turnId) {
      state.turnIdToFactTask.set(fact.turnId, fact.taskId);
      return fact.turnId;
    }
    for (const entry of state.turnIdToFactTask.entries()) {
      if (entry[1] === fact.taskId) return entry[0];
    }
    // A9-19 F1：运行中任务在持久化中为 'active'（不止 running/needs_approval）；任一非终态事实
    // 都绑定当前活动轮次，否则运行中的过程事件要等轮次结束取得 turnId 才出现。
    if (!TERMINAL_OUTCOMES.has(fact.outcome) && state.activeTurnId
      && !state.turnIdToFactTask.has(state.activeTurnId)) {
      state.turnIdToFactTask.set(state.activeTurnId, fact.taskId);
      return state.activeTurnId;
    }
    return null;
  }

  // ------------------------------------------------------------------
  // 友好文案：工具活动与时间线标签（描述性文本，不虚构动作）。
  // ------------------------------------------------------------------

  // ------------------------------------------------------------------
  // 轮次渲染：按事实顺序维护轮次块，事件增量追加（保留展开态与滚动位置）。
  // ------------------------------------------------------------------

  function ensureTurnBlock(key) {
    let block = state.streamDom.get(key);
    if (block) return block;
    const stream = el('a9-task-stream');
    const rootArticle = document.createElement('article');
    rootArticle.className = 'turn-block';
    rootArticle.tabIndex = -1;
    rootArticle.dataset.turnKey = key;
    const request = document.createElement('div');
    request.className = 'turn-request';
    const requestHead = document.createElement('div');
    requestHead.className = 'turn-request-head';
    const requestLabel = document.createElement('strong');
    requestLabel.textContent = '你';
    const requestTime = document.createElement('span');
    const requestDuration = document.createElement('span');
    requestDuration.className = 'turn-duration';
    requestHead.appendChild(requestLabel);
    requestHead.appendChild(requestTime);
    requestHead.appendChild(requestDuration);
    const requestBody = document.createElement('div');
    requestBody.className = 'turn-request-body';
    request.appendChild(requestHead);
    request.appendChild(requestBody);
    const progress = document.createElement('div');
    progress.className = 'turn-progress';
    rootArticle.appendChild(request);
    rootArticle.appendChild(progress);
    stream.appendChild(rootArticle);
    block = {
      key,
      root: rootArticle,
      requestTime,
      requestDuration,
      requestBody,
      progressEl: progress,
      renderedEvents: 0,
      renderedIds: [],
      groupEl: null,
      groupItemsEl: null,
      groupCount: 0,
      pendingItems: new Map(),
      local: key === '__local__',
      legacyEl: null,
      releasedEl: null,
      outcomeEl: null,
      outcomeLabelEl: null,
      outcomeMetaEl: null,
      outcomeBodyEl: null,
      outcomeSig: '',
    };
    state.streamDom.set(key, block);
    return block;
  }

  /** A9-82（ADR-0404）：折叠摘要带出失败数，收起时也能看到有没有出错。 */
  function updateGroupSummary(block) {
    if (block.groupEl && block.groupEl.firstChild) {
      const failed = block.groupFailed || 0;
      block.groupEl.firstChild.textContent = `工具活动 · ${block.groupCount} 项${failed ? ` · ${failed} 项失败` : ''}`;
      if (block.groupEl.classList) block.groupEl.classList.toggle('has-failure', failed > 0);
    }
  }

  function ensureActivityGroup(block) {
    if (block.groupEl) return block.groupEl;
    const group = document.createElement('details');
    group.className = 'activity-group';
    if (state.running) { group.open = true; group.dataset.autoOpened = 'true'; }
    const summary = document.createElement('summary');
    summary.textContent = '工具活动';
    const items = document.createElement('ul');
    items.className = 'activity-items';
    group.appendChild(summary);
    group.appendChild(items);
    block.progressEl.appendChild(group);
    block.groupEl = group;
    block.groupItemsEl = items;
    block.groupCount = 0;
    block.groupFailed = 0;
    block.pendingItems = new Map();
    return group;
  }

  function closeActivityGroup(block) {
    block.groupEl = null;
    block.groupItemsEl = null;
    block.pendingItems = new Map();
  }

  function addActivityItem(block, data, status, label) {
    ensureActivityGroup(block);
    const li = document.createElement('li');
    li.className = 'activity-item';
    const head = document.createElement('div');
    head.className = 'activity-item-head';
    const tool = document.createElement('span');
    tool.className = 'activity-tool';
    tool.textContent = toolHeadline(data);
    tool.title = data.toolName || '';
    const tag = document.createElement('span');
    tag.className = `status-tag ${status}`;
    tag.textContent = label;
    head.appendChild(tool);
    head.appendChild(tag);
    li.appendChild(head);
    block.groupItemsEl.appendChild(li);
    block.groupCount += 1;
    updateGroupSummary(block);
    return { li, tag, elapsedEl: null, startedAt: 0 };
  }

  /** A9-30：运行中的工具项显示已运行时长，输出到达后在活动卡呈现。 */
  function markItemRunning(item, data, startedAt) {
    item.startedAt = Number.isFinite(startedAt) ? startedAt : 0;
    const elapsed = document.createElement('span');
    elapsed.className = 'activity-elapsed';
    item.li.firstChild.insertBefore(elapsed, item.tag);
    item.elapsedEl = elapsed;
    if (data && ['shell', 'run_python'].includes(data.toolName)) {
      const note = document.createElement('p');
      note.className = 'activity-pending-note';
      note.textContent = '命令运行中；收到输出后会在此显示，可随时停止。';
      item.li.appendChild(note);
      item.pendingNoteEl = note;
    }
    state.runningItems.add(item);
    tickRunningItems();
  }

  function settleItem(item, endedAt) {
    state.runningItems.delete(item);
    if (item.elapsedEl) item.elapsedEl.textContent = item.startedAt && Number.isFinite(endedAt) && endedAt >= item.startedAt
      ? `耗时 ${formatElapsed(endedAt - item.startedAt)}` : '';
    if (item.pendingNoteEl) { item.pendingNoteEl.remove(); item.pendingNoteEl = null; }
  }

  function tickRunningItems() {
    const now = Date.now();
    state.runningItems.forEach((item) => {
      if (!item.li.parentNode) { state.runningItems.delete(item); return; }
      if (item.elapsedEl) item.elapsedEl.textContent = item.startedAt && now >= item.startedAt
        ? `执行中 · 已运行 ${formatElapsed(now - item.startedAt)}` : '';
    });
  }

  function attachActivityDetail(item, data) {
    appendWorkdirBoundaryAction(item.li, data);
    if (data.image && data.image.reference && window.A9ImagePreview) {
      item.li.appendChild(window.A9ImagePreview.create(data.image, (conversationId, reference) =>
        api.a9.previewImage(conversationId, reference)));
    }
    if (!item.streamOutput) {
      appendToolResult(item.li, data, clampText(toolDetailText(data), TOOL_OUTPUT_LIMIT));
      return;
    }
    // 流式命令的输出已在上方逐段显示，这里只补充退出与清理结论。
    const detail = document.createElement('pre');
    detail.className = 'activity-detail';
    detail.textContent = [
      `退出：${data.shell && data.shell.exitCode !== null ? data.shell.exitCode : '未知'}`,
      data.shell && data.shell.processTreeReaped === true ? '进程树清理已确认' : '进程树清理未确认，请检查残留',
      data.shell && data.shell.truncated ? '输出已截断' : '',
    ].filter(Boolean).join('\n');
    item.li.appendChild(detail);
  }

  /** ADR-0401：工具结果先给一句摘要，原始输出折叠在“详情”里；命令失败时默认展开，便于直接看到错误输出。 */
  function appendToolResult(container, data, detailText) {
    const summaryText = toolSummaryText(data);
    if (summaryText) {
      const summary = document.createElement('p');
      summary.className = 'activity-summary';
      summary.textContent = summaryText;
      container.appendChild(summary);
    }
    if (!detailText) return;
    const raw = document.createElement('details');
    raw.className = 'activity-raw';
    raw.open = Boolean(data.shell) && toolEndStatus(data)[0] === 'failed';
    const label = document.createElement('summary');
    label.textContent = '详情';
    const pre = document.createElement('pre');
    pre.className = 'activity-detail';
    pre.textContent = detailText;
    raw.appendChild(label);
    raw.appendChild(pre);
    container.appendChild(raw);
  }

  function appendEventNode(block, event) {
    const data = event.data || {};
    switch (event.type) {
      case 'turn_started': {
        const instruction = data.projectInstructions;
        if (!instruction) break;
        const statusText = {
          absent: '未找到工作区根 AGENTS.md',
          too_large: 'AGENTS.md 超过 32 KiB，未加载',
          decode_error: 'AGENTS.md 无法按 UTF-8 读取',
          secret_blocked: 'AGENTS.md 含已知秘密，未加载',
          outside: 'AGENTS.md 指向工作区外，未加载',
        };
        const note = document.createElement('p');
        note.className = 'note-line';
        note.textContent = instruction.status === 'loaded'
          ? `已加载 AGENTS.md（${(instruction.bytes / 1024).toFixed(1)} KB）`
          : (statusText[instruction.status] || 'AGENTS.md 未加载');
        block.progressEl.appendChild(note);
        break;
      }
      case 'model_note': {
        closeActivityGroup(block);
        const note = document.createElement('p');
        note.className = 'note-line';
        if (typeof linkedText === 'function') linkedText(note, clampText(data.content, NOTE_LIMIT));
        else note.textContent = clampText(data.content, NOTE_LIMIT);
        block.progressEl.appendChild(note);
        break;
      }
      case 'turn_steering_applied': {
        closeActivityGroup(block);
        const note = document.createElement('p');
        note.className = 'note-line';
        note.textContent = `本轮补充 · 第 ${data.step} 步生效\n${clampText(data.content, NOTE_LIMIT)}`;
        block.progressEl.appendChild(note);
        break;
      }
      case 'plan_updated': {
        closeActivityGroup(block);
        block.progressEl.appendChild(buildPlanCard(data));
        break;
      }
      // A9-75：审批留痕用与工具活动相同的中文动作名（如“运行命令 git push”），不再显示内部工具名。
      case 'approval_required': {
        closeActivityGroup(block);
        const actionLabel = data.toolName ? toolHeadline(data).trim() : '操作';
        // ADR-0408、ADR-0410：完全访问时同一事件记录“已自动批准”，随后直接执行。
        block.progressEl.appendChild(data.autoApproved === true
          ? buildApprovalRecord('approved auto', `已自动批准（完全访问）：${actionLabel}`, data.summary || data.reason || '')
          : buildApprovalRecord('pending', `需要批准：${actionLabel}`, `准备执行，等待批准。${data.summary || data.reason || ''}`));
        break;
      }
      case 'approval_resolved': {
        closeActivityGroup(block);
        const approved = data.decision === 'approved';
        const actionLabel = data.toolName ? toolHeadline(data).trim() : '操作';
        block.progressEl.appendChild(buildApprovalRecord(approved ? 'approved' : 'denied',
          `${approved ? '已批准' : '已拒绝'}：${actionLabel}`,
          data.decidedAt ? new Date(data.decidedAt).toLocaleString() : ''));
        break;
      }
      case 'approval_invalidated': {
        closeActivityGroup(block);
        const actionLabel = data.toolName ? toolHeadline(data).trim() : '操作';
        block.progressEl.appendChild(buildApprovalRecord('denied',
          `审批已失效：${actionLabel}`,
          `目标或参数已变化，本次回复未生效、未执行。${data.invalidatedAt ? new Date(data.invalidatedAt).toLocaleString() : ''}`));
        break;
      }
      case 'tool_start': {
        ensureActivityGroup(block);
        if (!block.groupEl.dataset.eventId) block.groupEl.dataset.eventId = String(event.eventId);
        const item = addActivityItem(block, data, 'running', '执行中');
        markItemRunning(item, data, Date.parse(event.timestamp || ''));
        if (!block.outputItems) block.outputItems = new Map();
        if (data.callId) { block.pendingItems.set(String(data.callId), item); block.outputItems.set(String(data.callId), item); }
        else block.pendingItems.set('__last__', item);
        break;
      }
      case 'tool_output': {
        if (data.schemaVersion !== 1 || !data.toolCallId || !Number.isSafeInteger(data.outputSeq) || data.outputSeq < 1
          || !['stdout', 'stderr'].includes(data.stream) || typeof data.text !== 'string') break;
        const key = String(data.toolCallId);
        if (!block.outputItems) block.outputItems = new Map();
        let item = block.outputItems.get(key) || block.pendingItems.get(key);
        if (!item) {
          ensureActivityGroup(block);
          item = addActivityItem(block, { toolName: data.toolName === 'start_process' ? 'start_process' : 'shell', callId: key }, 'interrupted', '历史输出');
          block.pendingItems.set(key, item);
          block.outputItems.set(key, item);
        }
        if (!item.streamOutput) {
          item.streamOutput = { stdout: '', stderr: '', seq: 0, truncated: false };
          item.outputEl = document.createElement('pre');
          item.outputEl.className = 'activity-detail shell-live-output';
          item.outputEl.setAttribute('aria-label', 'Shell 输出');
          item.li.appendChild(item.outputEl);
        }
        const output = item.streamOutput;
        if (data.outputSeq <= output.seq) break;
        if (data.outputSeq !== output.seq + 1) {
          output.truncated = true;
          // One bounded history fetch per detected gap; existing pagination preserves identities.
          const gapKey = `${state.activeConversationId || ''}:${event.turnId}:${key}:${data.outputSeq}`;
          const requests = state.outputGapRequests || (state.outputGapRequests = new Set());
          if (!requests.has(gapKey) && requests.size < 128 && state.eventsBeforeId && typeof loadConversationEvents === 'function') {
            requests.add(gapKey);
            Promise.resolve().then(() => loadConversationEvents(true));
          }
        }
        output.seq = data.outputSeq;
        const room = Math.max(0, TOOL_OUTPUT_LIMIT - output.stdout.length - output.stderr.length);
        output[data.stream] += data.text.slice(0, room);
        output.truncated = output.truncated || data.truncated || data.text.length > room || Boolean(data.warning);
        if (data.warning === 'A9_OUTPUT_ENCODING_ERROR') output.warning = '输出编码错误，该流文本已停止';
        else if (data.warning === 'redaction_boundary') output.warning = '片段无法安全判定，已屏蔽';
        item.outputEl.textContent = `stdout:\n${output.stdout}\nstderr:\n${output.stderr}${output.truncated ? '\n[输出已截断或存在缺口]' : ''}${output.warning ? `\n[${output.warning}]` : ''}`;
        break;
      }
      case 'tool_end': {
        if (!data.toolName) break; // 仅 externalChanges 的事实不构成工具项
        const key = data.callId ? String(data.callId) : '__last__';
        const item = block.pendingItems.get(key) || (data.callId ? block.pendingItems.get('__last__') : null);
        if (item) {
          block.pendingItems.delete(key);
          settleItem(item, Date.parse(event.timestamp || ''));
          const [status, label] = toolEndStatus(data);
          item.tag.className = `status-tag ${status}`;
          item.tag.textContent = label;
          if (status === 'failed') { block.groupFailed = (block.groupFailed || 0) + 1; updateGroupSummary(block); }
          attachActivityDetail(item, data);
        } else {
          // 无配对 start（历史/恢复数据）时也如实展示终态。
          const [status, label] = toolEndStatus(data);
          ensureActivityGroup(block);
          if (status === 'failed') block.groupFailed = (block.groupFailed || 0) + 1;
          addActivityItem(block, data, status, label, true);
          const last = Array.from(block.groupItemsEl.children).pop();
          if (last) attachActivityDetail({ li: last, tag: null }, data);
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * A9-82（ADR-0404）：生成速度。实测 = 服务商上报的 completion ÷ 生成耗时；其余为显示用估算，前缀“~”。
   * 生成耗时不足 200ms 或不足 1 个 Token 时不给速度，避免极短回复出现失真的大数。
   */
  function formatTokenRate(tokens, ms) {
    if (!(Number(ms) >= 200) || !(Number(tokens) >= 1)) return '';
    const rate = Number(tokens) / (Number(ms) / 1000);
    return rate >= 100 ? rate.toFixed(0) : rate.toFixed(1);
  }
  function turnSpeedText(usage) {
    if (!usage || typeof usage !== 'object') return '';
    if (Number.isSafeInteger(usage.outputTokens) && usage.reportedSteps === usage.steps) {
      const total = `${Number(usage.outputTokens).toLocaleString('zh-CN')} tok`;
      const rate = formatTokenRate(usage.outputTokens, usage.generationMs);
      return rate ? `${total} · ${rate} tok/s` : total;
    }
    const rate = formatTokenRate(usage.estimatedOutputTokens, usage.generationMs);
    return rate ? `~${rate} tok/s` : '';
  }
  function liveRateText(live, now) {
    if (!live || !Number.isFinite(live.firstChunkAt)) return '';
    const rate = formatTokenRate(live.estimatedTokens, (Number.isFinite(live.updatedAt) ? live.updatedAt : live.firstChunkAt) - live.firstChunkAt);
    const seconds = (Math.max(0, now - live.firstChunkAt) / 1000).toFixed(1);
    return `生成中 · ${rate ? `~${rate} tok/s · ` : ''}${seconds}s`;
  }

  function projectOutcome(fact, events) {
    let outcome = null;
    let verification = 'not_applicable';
    let message = '';
    let verificationEvidence = null;
    let usage = null;
    for (const event of events) {
      if ((event.type === 'turn_completed' || event.type === 'turn_failed') && event.data && event.data.usage
        && typeof event.data.usage === 'object') usage = event.data.usage;
      if (event.type === 'turn_completed') {
        outcome = event.data.outcome || 'completed';
        verification = event.data.verification || 'not_applicable';
        message = event.data.finalMessage || '';
        verificationEvidence = event.data.verificationEvidence || null;
      } else if (event.type === 'turn_failed') {
        outcome = 'failed';
        const guidance = event.data.guidance;
        message = guidance && typeof guidance.title === 'string' && typeof guidance.advice === 'string'
          ? `${guidance.title}\n下一步：${guidance.advice}${DETAIL_MARKER}${event.data.error}`
          : event.data.error ? `模型调用失败：${event.data.error}` : '';
      }
    }
    if (!outcome && fact && TERMINAL_OUTCOMES.has(fact.outcome)) {
      outcome = fact.outcome;
      verification = fact.verification || 'not_applicable';
      message = fact.finalMessage || (fact.outcome === 'interrupted'
        ? '应用重启时这一轮被中断，已恢复中断前的记录；没有重新调用模型、重跑操作或沿用旧的确认。'
        : '');
    }
    return outcome ? { outcome, verification, message, verificationEvidence, usage } : null;
  }

  function updateOutcomeCard(block, fact, events) {
    const projection = projectOutcome(fact, events);
    if (!projection) {
      if (block.outcomeEl) {
        block.outcomeEl.remove();
        block.outcomeEl = null;
        block.outcomeSig = '';
      }
      return;
    }
    const { outcome, verification, verificationEvidence } = projection;
    // A9-75：Core 固定英文终态说明（停止、达上限、无进展等）改为中文显示；持久化事实不变。
    const message = outcomeMessageText(projection.message);
    const speedText = turnSpeedText(projection.usage);
    const signature = JSON.stringify([outcome, verification, message, verificationEvidence, speedText]);
    if (block.outcomeSig === signature) return;
    block.outcomeSig = signature;
    if (!block.outcomeEl) {
      const card = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'outcome-head';
      const label = document.createElement('strong');
      const meta = document.createElement('span');
      head.appendChild(label);
      head.appendChild(meta);
      const body = document.createElement('div');
      body.className = 'outcome-body';
      card.appendChild(head);
      card.appendChild(body);
      // A9-81 阶段 2：回复可一键存入知识库；只打开预填的预览表单，核对完整内容并确认后才写入。
      if (!block.local && typeof captureMessageToKnowledge === 'function') {
        const actions = document.createElement('div');
        actions.className = 'outcome-actions';
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'outcome-knowledge';
        save.textContent = '存入知识库';
        save.addEventListener('click', () => captureMessageToKnowledge(block));
        actions.appendChild(save);
        card.appendChild(actions);
        block.knowledgeButton = save;
        block.knowledgeActionsEl = actions;
      }
      block.root.appendChild(card);
      block.outcomeEl = card;
      block.outcomeLabelEl = label;
      block.outcomeMetaEl = meta;
      block.outcomeBodyEl = body;
    }
    block.outcomeMessage = message || '';
    block.outcomeRequest = fact && typeof fact.requestPrompt === 'string' ? fact.requestPrompt : '';
    if (block.knowledgeActionsEl) block.knowledgeActionsEl.hidden = !block.outcomeMessage.trim();
    // 按名称取用：契约测试只截取部分函数时，知识库按钮保持默认状态。
    if (block.knowledgeButton && typeof syncKnowledgeCaptureButton === 'function') syncKnowledgeCaptureButton(block, knowledgeAccess(state.snapshot));
    const variant = outcomeTone(outcome);
    block.outcomeEl.className = `outcome-card ${variant}`.trim();
    block.outcomeLabelEl.textContent = OUTCOME_LABELS[outcome] || outcome;
    // A9-19 L02：验证状态以中文呈现；not_applicable 不显示。
    const verificationText = verification === 'verified' ? '已验证' : verification === 'unverified' ? '未验证' : '';
    const timeText = fact && fact.updatedAt ? new Date(fact.updatedAt).toLocaleTimeString() : '';
    // A9-82（ADR-0404）：本轮生成速度静默留在元信息行（实测或 ~估算）。
    block.outcomeMetaEl.textContent = [verificationText, speedText, timeText].filter(Boolean).join(' · ');
    setOutcomeText(block.outcomeBodyEl, clampText(message || '任务已返回结果。', NOTE_LIMIT));
    if (verificationEvidence && verification === 'verified') {
      const evidence = document.createElement('small');
      evidence.className = 'verification-evidence';
      evidence.textContent = `依据：${verificationEvidence.command} 退出码 ${verificationEvidence.exitCode}`;
      block.outcomeBodyEl.appendChild(evidence);
    }
  }

  function updateContinuationCard(block, recovery) {
    const continuingTaskId = state.continuingTasks.get(state.activeConversationId);
    if (!recovery && block.recovery && continuingTaskId === block.recovery.taskId) recovery = block.recovery;
    if (!recovery) {
      if (block.continueEl) { block.continueEl.remove(); block.continueEl = null; }
      return;
    }
    if (!block.continueEl) {
      const card = document.createElement('section');
      card.className = 'continuation-card';
      card.tabIndex = -1;
      card.setAttribute('aria-label', '中断任务继续');
      const title = document.createElement('strong');
      title.textContent = '继续中断任务';
      const facts = document.createElement('p');
      facts.className = 'continuation-facts';
      const reason = document.createElement('p');
      reason.className = 'continuation-reason';
      reason.setAttribute('role', 'status');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'primary';
      button.addEventListener('click', () => { void continueInterruptedTask(block.recovery, block); });
      card.appendChild(title);
      card.appendChild(facts);
      card.appendChild(reason);
      card.appendChild(button);
      block.root.appendChild(card);
      block.continueEl = card;
      block.continueFacts = facts;
      block.continueReason = reason;
      block.continueButton = button;
    }
    block.recovery = recovery;
    const busy = continuingTaskId === recovery.taskId;
    block.continueButton.textContent = busy ? '正在继续' : '继续';
    block.continueButton.disabled = busy || state.running || recovery.canContinue !== true;
    const unknown = (recovery.unknownResults || []).length;
    block.continueFacts.textContent = [
      `原目标：${recovery.originalGoal || '原目标不可用'}`,
      ...(recovery.appliedSteering || []).map(text => `已应用的补充：${text}`),
      `已记录步骤：${(recovery.confirmedSteps || []).join('；') || '无'}`,
      `修改路径：${(recovery.changedPaths || []).join('、') || '未记录'}`,
      `验证：${recovery.verification === 'historical_verified' ? '历史检查已记录，继续后需重新验证' : '未验证'}`,
      unknown ? `${unknown} 项操作的结果无法确认，继续前会先检查文件的当前状态。` : '继续时会先检查文件的当前状态。',
    ].join('\n');
    block.continueReason.textContent = block.continueError || (recovery.blockedReason
      ? `当前不能继续：${recovery.blockedReason}` : '继续会创建一个新轮次；旧工具与批准不会重放。');
  }

  function renderTurnDropped(block, released, remaining) {
    if (!released) {
      if (block.releasedEl) { block.releasedEl.remove(); block.releasedEl = null; }
      return;
    }
    if (!block.releasedEl) {
      block.releasedEl = document.createElement('p');
      block.releasedEl.className = 'legacy-note';
      block.progressEl.insertBefore(block.releasedEl, block.progressEl.firstChild);
    }
    block.releasedEl.textContent = `本轮较早的 ${released} 条过程已从界面释放，下方只显示最近 ${remaining} 条。`;
  }

  function updateTurnBlock(block, fact, events, released = 0) {
    let expanded = null;
    // Earlier pages can prepend events. Rebuild only the affected process block.
    if (block.renderedIds.some((id, index) => !events[index] || events[index].eventId !== id)) {
      expanded = new Set(Array.from(block.progressEl.querySelectorAll('details[open]')).map(node => node.dataset.eventId));
      block.progressEl.textContent = '';
      block.renderedEvents = 0;
      block.renderedIds = [];
      block.pendingItems = new Map();
      block.groupEl = null;
      block.groupItemsEl = null;
      block.groupCount = 0;
      block.legacyEl = null;
      block.releasedEl = null;
    }
    if (fact) {
      // ADR-0409：正文网址与图片/HTML 附件可点击（按名称取用，测试切片里可能没有这两个函数）。
      if (fact.requestPrompt) renderRequestBody(block.requestBody, fact.requestPrompt, NOTE_LIMIT, '', {
        onOpenLink: typeof openExternalLink === 'function' ? openExternalLink : undefined,
        onPreview: typeof openLocalPreview === 'function' ? openLocalPreview : undefined,
      });
      if (fact.createdAt) block.requestTime.textContent = new Date(fact.createdAt).toLocaleString();
    }
    // 仅使用同轮事件；缺失、无效或反向时间不能以 updatedAt 或当前时钟补算。
    const turnId = block.root.dataset.turnId;
    const started = events.find((event) => event.turnId === turnId && event.type === 'turn_started');
    const ended = started && events.find((event) => event.turnId === turnId && event.eventId > started.eventId
      && (event.type === 'turn_completed' || event.type === 'turn_failed'));
    const duration = ended ? Date.parse(ended.timestamp) - Date.parse(started.timestamp) : NaN;
    block.requestDuration.textContent = Number.isFinite(duration) && duration >= 0
      ? `耗时 ${formatElapsed(duration)}` : '';
    for (; block.renderedEvents < events.length; block.renderedEvents += 1) {
      appendEventNode(block, events[block.renderedEvents]);
      block.renderedIds.push(events[block.renderedEvents].eventId);
    }
    if (expanded) block.progressEl.querySelectorAll('details').forEach(node => {
      if (expanded.has(node.dataset.eventId)) node.open = true;
    });
    renderTurnDropped(block, released, events.length);
    if (events.length && block.legacyEl) { block.legacyEl.remove(); block.legacyEl = null; }
    const terminal = (fact && TERMINAL_OUTCOMES.has(fact.outcome))
      || events.some((event) => event.type === 'turn_completed' || event.type === 'turn_failed');
    if (terminal) {
      block.pendingItems.forEach((item) => {
        settleItem(item);
        item.tag.className = 'status-tag interrupted';
        item.tag.textContent = '结果未确认';
      });
      block.pendingItems = new Map();
      closeActivityGroup(block);
      // A9-19 P05：轮次结束后把运行中自动展开的工具活动折叠为摘要行（用户手动展开的不动）。
      block.progressEl.querySelectorAll('details').forEach((node) => {
        if (node.dataset.autoOpened === 'true') { node.open = false; delete node.dataset.autoOpened; }
      });
    }
    renderLivePreview(block, terminal);
    if (!block.local && !block.legacyEl && events.length === 0 && released === 0
      && fact && TERMINAL_OUTCOMES.has(fact.outcome)) {
      const note = document.createElement('p');
      note.className = 'legacy-note';
      note.textContent = '历史记录未包含过程。';
      block.progressEl.appendChild(note);
      block.legacyEl = note;
    }
    updateOutcomeCard(block, fact, events);
    const deliveryTurn = fact && resolveTurnId(fact);
    if (deliveryTurn && state.snapshot && state.snapshot.scope) {
      if (!block.deliveryEl || block.deliveryEl.dataset.turnId !== deliveryTurn) {
        if (block.deliveryEl) block.deliveryEl.remove();
        block.deliveryEl = buildDeliveryCard(state.snapshot.activeConversationId, deliveryTurn, false, fact.outcome);
        block.root.appendChild(block.deliveryEl);
      }
      if (typeof block.deliveryEl.syncDeliveryActions === 'function') block.deliveryEl.syncDeliveryActions();
      const stamp = `${fact.outcome}:${fact.updatedAt}:${state.eventMaxId}:${state.reviewEpoch}`;
      const card = block.deliveryEl;
      if (card.dataset.stamp !== stamp) {
        card.dataset.stamp = stamp; card.deliveryStale = true;
        if (card.open && !state.browse) void card.loadDelivery();
      }
    }
  }

  function updateSummaryForTurn(turnId) {
    const review = state.reviewCache.get(turnId);
    const fact = ((state.snapshot && state.snapshot.conversation) || []).find((item) => item.turnId === turnId);
    const block = fact && state.streamDom.get(fact.taskId);
    if (!block || !TERMINAL_OUTCOMES.has(fact.outcome)) return;
    const changed = review && (review.files || []).length + (review.unrecoverable || []).length;
    if (!changed) {
      if (block.summaryEl) { block.summaryEl.remove(); block.summaryEl = null; }
      return;
    }
    if (!block.summaryEl) {
      block.summaryEl = document.createElement('div');
      block.summaryEl.className = 'change-summary';
      block.summaryEl.dataset.turnId = turnId;
      block.root.appendChild(block.summaryEl);
    }
    const card = block.summaryEl;
    card.textContent = '';
    const number = turnNumber(turnId);
    const title = document.createElement('strong');
    title.textContent = `${number === null ? '本轮' : `第 ${number} 轮`}改动了 ${reviewChangeText(review, changed)}`;
    card.appendChild(title);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'change-summary-open';
    open.textContent = '审阅';
    open.setAttribute('aria-label', `审阅 ${number === null ? turnId : `第 ${number} 轮`}的改动`);
    open.addEventListener('click', () => { void showDiff(turnId); });
    card.appendChild(open);
    const chips = document.createElement('div');
    chips.className = 'change-summary-files';
    (review.files || []).forEach((file) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `change-summary-file${file.undone ? ' undone' : ''}`;
      chip.textContent = file.path;
      chip.setAttribute('aria-label', `审阅 ${file.path}`);
      chip.addEventListener('click', () => { void showDiff(turnId, file.path); });
      chips.appendChild(chip);
    });
    (review.unrecoverable || []).forEach((change) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'change-summary-file unrecoverable';
      chip.textContent = `${change.path}（无法撤销）`;
      chip.addEventListener('click', () => { void showDiff(turnId); });
      chips.appendChild(chip);
    });
    card.appendChild(chips);
  }

  function pumpSummaryQueue() {
    if (state.browse) return;
    while (state.summaryActive < 2 && state.summaryQueue.length) {
      const task = state.summaryQueue.shift();
      state.summaryActive += 1;
      void getReview(task.turnId).then((response) => {
        if (response && response.ok !== true) throw response;
      }).catch((error) => {
        state.checkpointError = errorMessage(error, '改动摘要读取失败，请重试。');
        if (state.snapshot) renderCheckpoints(state.snapshot);
      }).finally(() => {
        state.summaryActive -= 1;
        state.summaryQueued.delete(task.turnId);
        pumpSummaryQueue();
      });
    }
  }

  function loadRecentSummaries(snapshot) {
    if (state.browse) return;
    if (typeof orderedCheckpoints !== 'function') return;
    const known = new Set(orderedCheckpoints().map((checkpoint) => checkpoint.turnId));
    const facts = (snapshot.conversation || []).filter((fact) =>
      fact.turnId && TERMINAL_OUTCOMES.has(fact.outcome) && known.has(fact.turnId)).slice(-10);
    facts.forEach((fact) => {
      if (state.reviewCache.has(fact.turnId)) updateSummaryForTurn(fact.turnId);
      else if (!state.summaryQueued.has(fact.turnId)) {
        state.summaryQueued.add(fact.turnId);
        state.summaryQueue.push({ turnId: fact.turnId });
      }
    });
    pumpSummaryQueue();
  }

  /**
   * A9-19 P02（ADR-0135）：模型流式输出的内存预览。只来自快照 liveModelPreview（运行时已累积脱敏并
   * 保留尾部），不入事件、不落盘；轮次终态或预览消失即移除，由持久化的最终文本接替。
   */
  function renderLivePreview(block, terminal) {
    const preview = state.liveModelPreview;
    const turnId = block.local ? state.activeTurnId : block.root.dataset.turnId;
    const show = !terminal && preview && preview.text && turnId && preview.turnId === turnId;
    if (!show) {
      if (block.previewEl) { block.previewEl.remove(); block.previewEl = null; block.previewBodyEl = null; }
      return;
    }
    if (!block.previewEl) {
      const node = document.createElement('div');
      node.className = 'live-preview';
      node.setAttribute('aria-live', 'off');
      const label = document.createElement('span');
      label.className = 'live-preview-label';
      label.textContent = '模型正在输出';
      const body = document.createElement('p');
      body.className = 'live-preview-body';
      node.appendChild(label);
      node.appendChild(body);
      block.previewEl = node;
      block.previewBodyEl = body;
    }
    block.previewBodyEl.textContent = clampText(preview.text, NOTE_LIMIT);
    // 预览始终位于本轮过程的最后；新事件节点追加后把它移回末尾。
    block.previewEl.remove();
    block.progressEl.appendChild(block.previewEl);
  }

  function renderConversation(snapshot) {
    const facts = snapshot.conversation || [];
    const signature = JSON.stringify([
      snapshot.activeConversationId,
      state.eventMaxId,
      state.eventsLoading,
      state.continuingTasks.get(snapshot.activeConversationId),
      snapshot.recoveryTasks || [],
      state.eventsError,
      state.eventsTruncated,
      state.releasedEventCount,
      state.inspectorEvents.size >= EVENT_GLOBAL_LIMIT,
      state.localRequest ? [state.localRequest.prompt, state.localRequest.at] : 0,
      state.liveModelPreview ? [state.liveModelPreview.turnId, String(state.liveModelPreview.text || '').length, state.liveModelPreview.updatedAt] : 0,
      facts.map((fact) => [
        fact.taskId, fact.turnId, fact.outcome, fact.updatedAt,
        String(fact.requestPrompt || '').length, String(fact.finalMessage || '').length,
      ]),
    ]);
    if (state.conversationSignature === signature) { loadRecentSummaries(snapshot); return; }
    state.conversationSignature = signature;
    if (state.renderedConversationId !== snapshot.activeConversationId) {
      state.renderedConversationId = snapshot.activeConversationId;
      resetConversationEvents();
    }
    const stream = el('a9-task-stream');
    if (state.localRequest) {
      const latest = facts.length > 0 ? facts[facts.length - 1] : null;
      // 带附件时持久化的正文后面接着附件清单：按拆出的正文比较。
      const latestText = latest && (state.localRequest.attachments?.length ? splitAttachmentNote(latest.requestPrompt).text : latest.requestPrompt);
      if (latest && latestText === state.localRequest.prompt) state.localRequest = null;
    }
    let latestProjection = null;
    facts.forEach((fact) => {
      const block = ensureTurnBlock(fact.taskId || `fact:${facts.indexOf(fact)}`);
      const turnId = resolveTurnId(fact);
      block.root.dataset.turnId = turnId || '';
      const bucket = turnId ? state.turnEvents.get(turnId) : null;
      const events = bucket ? bucket.events : [];
      updateTurnBlock(block, fact, events, bucket ? bucket.released || 0 : 0);
      updateContinuationCard(block, (snapshot.recoveryTasks || []).find((recovery) => recovery.taskId === fact.taskId));
      latestProjection = projectOutcome(fact, events);
    });
    if (state.localRequest) {
      const block = ensureTurnBlock('__local__');
      block.requestBody.textContent = clampText(state.localRequest.prompt, NOTE_LIMIT);
      if (state.localRequest.attachments?.length) {
        const list = document.createElement('span');
        list.className = 'attachment-chips sent';
        list.setAttribute('aria-label', `附件 ${state.localRequest.attachments.length} 个`);
        state.localRequest.attachments.forEach((item) => list.appendChild(buildAttachmentChip(item)));
        block.requestBody.appendChild(list);
      }
      block.requestTime.textContent = new Date(state.localRequest.at).toLocaleTimeString();
      const bucket = state.activeTurnId ? state.turnEvents.get(state.activeTurnId) : null;
      const events = bucket ? bucket.events : [];
      block.root.dataset.turnId = state.activeTurnId || '';
      updateTurnBlock(block, null, events, bucket ? bucket.released || 0 : 0);
      latestProjection = projectOutcome(null, events) || latestProjection;
    } else if (state.streamDom.has('__local__')) {
      state.streamDom.get('__local__').root.remove();
      state.streamDom.delete('__local__');
    }
    text('a9-turn-outcome', latestProjection
      ? `${latestProjection.outcome} · ${latestProjection.verification}`
      : '');
    text('a9-turn-outcome-label', latestProjection
      ? [OUTCOME_LABELS[latestProjection.outcome] || latestProjection.outcome,
        latestProjection.verification === 'verified' ? '已验证'
          : latestProjection.verification === 'unverified' ? '未验证' : ''].filter(Boolean).join(' · ')
      : '');
    const atEventCap = state.inspectorEvents.size >= EVENT_GLOBAL_LIMIT;
    if (state.releasedEventCount || state.eventsTruncated || state.eventsError || atEventCap) {
      if (!state.truncatedNote || !state.truncatedNote.parentNode) {
        const note = document.createElement('p');
        note.className = 'legacy-note';
        stream.insertBefore(note, stream.firstChild);
        state.truncatedNote = note;
      }
      if (state.eventsError) {
        state.truncatedNote.setAttribute('role', 'alert');
        state.truncatedNote.dataset.historyError = 'true';
      } else if (state.truncatedNote.dataset.historyError === 'true') {
        state.truncatedNote.removeAttribute('role');
        delete state.truncatedNote.dataset.historyError;
      }
      const releasedNote = state.releasedEventCount
        ? `为控制内存，界面已释放最早的 ${state.releasedEventCount} 条过程记录（本地记录完整保存）。` : '';
      const historyNote = state.eventsError || (state.eventsTruncated && !atEventCap ? '还有更早的过程记录。' : '');
      const capNote = atEventCap ? ` 已达界面上限 ${EVENT_GLOBAL_LIMIT} 条，更早记录不再加载。` : '';
      state.truncatedNote.textContent = `${releasedNote}${historyNote ? `${releasedNote ? ' ' : ''}${historyNote}` : ''}${capNote}`;
      if (!atEventCap && (state.eventsTruncated || state.eventsError)) {
        const load = document.createElement('button');
        load.type = 'button';
        load.textContent = state.eventsError ? '重试加载' : '加载更早记录';
        load.disabled = state.eventsLoading;
        load.addEventListener('click', () => { void loadConversationEvents(Boolean(state.eventsBeforeId)); });
        state.truncatedNote.appendChild(load);
      }
    } else if (state.truncatedNote) {
      state.truncatedNote.remove();
      state.truncatedNote = null;
    }
    if (state.eventsStatusNote) state.eventsStatusNote.remove();
    state.eventsStatusNote = null;
    if (state.eventsLoading) {
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      status.textContent = '正在加载过程记录…';
      stream.insertBefore(status, stream.firstChild);
      state.eventsStatusNote = status;
    }
    const emptyState = el('a9-empty-state');
    const wasEmpty = !emptyState.hidden;
    emptyState.hidden = facts.length > 0 || Boolean(state.localRequest);
    loadRecentSummaries(snapshot);
    if (!emptyState.hidden) {
      // UX2：空白对话从顶部显示欢迎区与模型引导；“跟随最新”会把引导标题滚出视野。
      const conversation = el('conversation');
      if (!wasEmpty && conversation) conversation.scrollTop = 0;
    } else {
      if (wasEmpty) state.streamFollow = true; // 第一条内容出现后恢复跟随最新。
      if (state.streamFollow) scrollToLatest();
    }
  }

  // ------------------------------------------------------------------
  // 等待反馈：本地 1s 计时；距最近事件 >10s 时显示等待对象与真实时长。
  // ------------------------------------------------------------------

  function startLiveTracking() {
    state.turnStartAt = Date.now();
    state.lastEventAt = Date.now();
    if (!state.liveTimer) state.liveTimer = root.setInterval(tickLiveStatus, 1000);
    tickLiveStatus();
  }

  function stopLiveTracking() {
    if (state.liveTimer) {
      root.clearInterval(state.liveTimer);
      state.liveTimer = null;
    }
    const node = el('live-status');
    if (node) {
      node.hidden = true;
      node.classList.remove('active');
    }
    state.pendingToolLabel = null;
    state.pendingToolAt = 0;
    state.liveModelPreview = null;
    state.liveGeneration = null;
    syncLiveRate();
  }

  /** UX7：当前轮的事件；提交后、模型确认新一轮之前为空。 */
  function currentTurnEvents() {
    const bucket = state.activeTurnId ? state.turnEvents.get(state.activeTurnId) : null;
    return bucket ? bucket.events : [];
  }

  function tickLiveStatus() {
    const node = el('live-status');
    if (!node) return;
    if (!state.running) {
      node.hidden = true;
      node.classList.remove('active');
      return;
    }
    const now = Date.now();
    const idleMs = now - (state.lastEventAt || now);
    // A9-19 P04：从 0 秒起就说明在等什么；空闲 ≥10s 只追加强调样式。
    node.classList.toggle('active', idleMs >= 10000);
    // UX7：当前阶段之外，再给出本轮总用时和已执行的操作数，长时间等待时也能看出在推进。
    const events = currentTurnEvents();
    const done = events.filter((event) => event.type === 'tool_end' && event.data && event.data.toolName).length;
    const started = events.find((event) => event.type === 'turn_started');
    // 本轮起点取本地提交时刻、轮次开始事件、当前操作开始时刻中最早的，“当前操作”不会比“本轮”还长。
    const turnStart = Math.min(state.turnStartAt || now, Date.parse((started && started.timestamp) || '') || now,
      (state.pendingToolLabel && state.pendingToolAt) || now);
    const turnElapsed = formatElapsed(now - turnStart);
    const doneText = done ? ` · 已执行 ${done} 个操作` : '';
    if (state.pendingToolLabel) {
      text('live-label', `正在执行：${state.pendingToolLabel}`);
      text('live-elapsed', `已运行 ${formatElapsed(now - (state.pendingToolAt || state.lastEventAt || now))} · 本轮 ${turnElapsed}${doneText}`);
    } else if (state.liveModelPreview) {
      text('live-label', '模型正在输出…');
      text('live-elapsed', `本轮已运行 ${turnElapsed}${doneText}`);
    } else {
      text('live-label', done ? '模型正在考虑下一步…' : '等待模型响应…');
      text('live-elapsed', `已等待 ${formatElapsed(idleMs)} · 本轮 ${turnElapsed}${doneText}`);
    }
    tickRunningItems();
    node.hidden = false;
    const jump = el('jump-latest');
    if (jump) jump.hidden = state.streamFollow;
  }

  /**
   * A9-82（ADR-0404）：流式期间每 250ms 刷新进度行里的生成速度。速度数据随快照到达（约 600ms），
   * 已用时长按本地时钟走；流结束（快照不再带 liveGeneration）即隐藏。
   */
  function renderLiveRate() {
    const node = el('live-rate');
    if (!node) return;
    // 正在执行工具时不显示“生成中”，即使快照尚未跟上。
    const value = state.running && !state.pendingToolLabel ? liveRateText(state.liveGeneration, Date.now()) : '';
    node.hidden = !value;
    node.textContent = value;
  }
  function syncLiveRate() {
    const active = Boolean(state.running && state.liveGeneration && Number.isFinite(state.liveGeneration.firstChunkAt));
    if (active && !state.liveRateTimer) state.liveRateTimer = root.setInterval(renderLiveRate, 250);
    if (!active && state.liveRateTimer) {
      root.clearInterval(state.liveRateTimer);
      state.liveRateTimer = null;
    }
    renderLiveRate();
  }

  function scrollToLatest() {
    const conversation = el('conversation');
    if (conversation) conversation.scrollTop = conversation.scrollHeight;
  }

  // ------------------------------------------------------------------
  // Inspector 与目录渲染。
  // ------------------------------------------------------------------

  // ADR-0120：Inspector 有界显示范围保持既有规则不变（当前会话按 eventId 升序的最后 60 行，
  // 规则名 LAST_60_BY_EVENT_ID_ASC）。仅为每行增加稳定身份属性，供正式验收按范围逐行核对。
  function renderTimeline() {
    const timeline = el('a9-timeline');
    timeline.textContent = '';
    const filePaths = new Set();
    let rawOutput = '';
    const visible = eventsForInspector().slice(-60);
    // 不再要求用户手动刷新：切换对话、轮次结束与切换到本页时都会自动读取。
    const emptyText = (subject, none) => state.eventsError
      ? `${state.eventsError}可点右上角的刷新图标重试。`
      : state.eventsLoading || (!state.eventsLoaded && !visible.length && state.activeConversationId) ? `正在读取${subject}…`
        : none;
    text('activity-empty', visible.length ? (state.eventsError || '') : emptyText('操作记录', '还没有操作记录。'));
    const activityEmpty = el('activity-empty');
    if (activityEmpty) activityEmpty.hidden = Boolean(visible.length && !state.eventsError);
    text('file-empty', emptyText('文件记录', '本轮还没有读写文件。'));
    timeline.dataset.displayRule = 'LAST_60_BY_EVENT_ID_ASC';
    timeline.dataset.displayRows = String(visible.length);
    visible.forEach((event) => {
      const data = event.data || {};
      const shell = data.shell && data.shell.schemaVersion === 1 ? data.shell : null;
      const item = document.createElement('li');
      const stamp = event.timestamp ? new Date(event.timestamp).toLocaleTimeString() : '';
      item.textContent = stamp ? `${stamp} · ${timelineEntryLabel(event)}` : timelineEntryLabel(event);
      item.dataset.eventId = String(event.eventId);
      item.dataset.eventType = event.type;
      if (event.turnId) item.dataset.turnId = String(event.turnId);
      timeline.appendChild(item);
      [data.path, data.relativePath, data.targetPath].filter(Boolean).forEach((value) => filePaths.add(String(value)));
      [shell && shell.stdout, shell && shell.stderr].filter((value) => typeof value === 'string').forEach((value) => { rawOutput += value; });
      if (shell && shell.truncated) rawOutput += '\n[输出预览已截断；完整字节见日志路径]\n';
    });
    text('file-count', filePaths.size);
    const fileCount = el('file-count');
    if (fileCount) fileCount.hidden = filePaths.size === 0;
    const fileList = el('file-activity');
    fileList.textContent = '';
    filePaths.forEach((filePath) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = filePath;
      button.addEventListener('click', () => { void openWorkspaceFile(filePath); });
      item.appendChild(button);
      fileList.appendChild(item);
    });
    el('file-empty').hidden = filePaths.size > 0;
    text('a9-shell-output', rawOutput ? rawOutput.slice(-64 * 1024) : emptyText('命令输出', '还没有命令输出。'));
  }

  // 同一轮的保存点会被重新写入并刷新 createdAt（a9_checkpoints 以 turn_id 为主键）。缓存按轮次去重、保留较新的一条，
  // 否则旧快照里的那条留在列表中，同一轮会显示两次。
  function rememberCheckpoint(checkpoint) {
    const known = state.checkpointKnown.get(checkpoint.turnId);
    if (!known || String(checkpoint.createdAt).localeCompare(String(known.createdAt)) >= 0) {
      state.checkpointKnown.set(checkpoint.turnId, checkpoint);
    }
  }
  function orderedCheckpoints() {
    return Array.from(state.checkpointKnown.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.turnId.localeCompare(a.turnId));
  }

  function turnNumber(turnId) {
    if (state.conversationPage && state.conversationPage.hasMore) return null;
    const facts = (state.snapshot && state.snapshot.conversation) || [];
    const index = facts.findIndex((fact) => fact.turnId === turnId);
    return index < 0 ? null : index + 1;
  }

  function reviewCounts(review) {
    return (review.files || []).reduce((count, file) => ({
      additions: count.additions + (file.additions || 0),
      deletions: count.deletions + (file.deletions || 0),
      remaining: count.remaining + (file.undone ? 0 : 1),
    }), { additions: 0, deletions: 0, remaining: 0 });
  }

  function reviewActionLabel(file) {
    if (file.originalKind === 'directory' || file.newKind === 'directory') return '目录';
    return ({ create: '新建', modify: '修改', delete: '删除' })[file.action] || '改动';
  }

  // ADR-0401：Word、Excel 等二进制文件没有文本行差异，不显示“+0 −0”，改为说明文件类型。
  // 标记与 Workspace buildContentDiffPreview 的二进制预览一致。
  const BINARY_DIFF_MARKER = '[binary or non-UTF-8 content changed; inspect the byte hashes before approval]';
  const FILE_KIND_LABELS = Object.freeze({
    doc: 'Word', docx: 'Word', xls: 'Excel', xlsx: 'Excel', xlsm: 'Excel', ppt: 'PowerPoint', pptx: 'PowerPoint',
    pdf: 'PDF', zip: '压缩包', png: '图片', jpg: '图片', jpeg: '图片', gif: '图片', bmp: '图片', webp: '图片',
  });
  function reviewFileIsDirectory(file) { return file.originalKind === 'directory' || file.newKind === 'directory'; }
  function reviewFileHasLines(file) { return !reviewFileIsDirectory(file) && file.diffText !== BINARY_DIFF_MARKER; }
  function reviewFileKind(file) {
    if (reviewFileIsDirectory(file)) return '目录';
    const extension = (/\.([A-Za-z0-9]+)$/.exec(String(file.path || '')) || [])[1];
    return FILE_KIND_LABELS[String(extension || '').toLowerCase()] || (reviewFileHasLines(file) ? '文本' : '二进制');
  }
  /** 一轮改动的概要：只有文本文件时给出 +增 −删；含 Word、Excel 等文件时列出类型，不显示 +0 −0。 */
  function reviewChangeText(review, count) {
    const files = review.files || [];
    const kinds = [];
    files.forEach((file) => { const kind = reviewFileKind(file); if (!kinds.includes(kind)) kinds.push(kind); });
    const counts = reviewCounts(review);
    const typed = kinds.some((kind) => kind !== '文本') ? `（${kinds.join('、')}）` : '';
    const lines = files.some(reviewFileHasLines) ? ` · +${counts.additions} −${counts.deletions}` : '';
    return `${count} 个文件${typed}${lines}`;
  }
  function reviewFileStatsText(file) {
    return reviewFileHasLines(file) ? `+${file.additions} −${file.deletions}` : reviewFileKind(file);
  }
  /** 面板中一轮的概要。没有可撤销文件时直接说明，不显示“改动 0 个文件”。 */
  function reviewTurnText(review) {
    const files = review.files || [];
    if (files.length) return `改动 ${reviewChangeText(review, files.length)}${reviewUndoProgressText(review)}`;
    const commandChanges = (review.unrecoverable || []).length;
    return commandChanges ? `命令改动了 ${commandChanges} 个文件，无法撤销` : '没有文件改动';
  }
  function reviewUndoProgressText(review) {
    const total = (review.files || []).length;
    const remaining = reviewCounts(review).remaining;
    if (!total || remaining === total) return '';
    return remaining === 0 ? ' · 已全部撤销' : ` · 已撤销 ${total - remaining} 个`;
  }
  function binaryDiffNote(file) {
    const kind = reviewFileKind(file);
    if (kind === '目录') return '目录改动，没有文本差异。';
    return `${kind === '二进制' ? '此文件' : `${kind} 文件`}没有逐行差异可显示；请打开文件核对内容。`;
  }

  function appendReviewFiles(item, turnId, review) {
    if (!review || state.reviewOpenTurn !== turnId) return;
    const files = document.createElement('div');
    files.className = 'review-files';
    (review.files || []).forEach((file, index) => {
      const row = document.createElement('div');
      row.className = `review-file${file.undone ? ' undone' : ''}`;
      const fileId = `review-file-${index}-${String(turnId).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'review-file-toggle';
      const isTarget = (request) => request && request.turnId === turnId
        && (request.kind === 'turn' || request.path === file.path);
      const undoStatus = file.undone ? '已撤销' : isTarget(state.undoInFlight) ? '正在撤销' : isTarget(state.pendingUndo) ? '即将撤销' : '';
      toggle.textContent = `${reviewActionLabel(file)} · ${file.path} · ${reviewFileStatsText(file)}${undoStatus ? ` · ${undoStatus}` : ''}`;
      toggle.setAttribute('aria-label', `查看 ${file.path} 的改动`);
      toggle.setAttribute('aria-expanded', String(state.reviewOpenFile === file.path));
      toggle.setAttribute('aria-controls', fileId);
      toggle.addEventListener('click', () => {
        state.reviewOpenFile = state.reviewOpenFile === file.path ? null : file.path;
        renderCheckpoints(state.snapshot);
      });
      row.appendChild(toggle);
      const detail = document.createElement('div');
      detail.id = fileId;
      detail.className = 'review-file-detail';
      detail.hidden = state.reviewOpenFile !== file.path;
      if (!detail.hidden) {
        // 文本差异用等宽预览；Word、Excel 等没有逐行差异，只给一句可换行的说明。
        const diff = document.createElement(reviewFileHasLines(file) && file.diffText ? 'pre' : 'p');
        diff.className = reviewFileHasLines(file) && file.diffText ? 'review-file-diff' : 'review-file-note';
        diff.textContent = reviewFileHasLines(file) && file.diffText ? file.diffText : binaryDiffNote(file);
        detail.appendChild(diff);
        if (file.diffTruncated) {
          const note = document.createElement('p');
          note.textContent = 'Diff 预览已截断；请在文件视图核对完整内容。';
          detail.appendChild(note);
        }
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.textContent = '撤销此文件';
        undo.disabled = file.undone || Boolean(state.pendingUndo || state.undoInFlight);
        undo.setAttribute('aria-label', `撤销 ${file.path}`);
        undo.addEventListener('click', () => queueUndo('file', turnId, file.path));
        detail.appendChild(undo);
      }
      row.appendChild(detail);
      const result = state.reviewMessages.get(`${turnId}\u0000${file.path}`);
      if (result) {
        const message = document.createElement('p');
        message.className = 'review-file-result';
        message.textContent = result;
        row.appendChild(message);
      }
      files.appendChild(row);
    });
    (review.unrecoverable || []).forEach((change) => {
      const warning = document.createElement('p');
      warning.className = 'review-unrecoverable';
      const reasonByCode = { too_large: '超过备份上限（单文件 2 MiB），轮前未保存原内容',
        outside: '位于工作区外，轮前未保存原内容', backup_failed: '备份失败，轮前未保存原内容' };
      const fallbackReason = ({ outside: '位于工作区外', too_large: '超过备份上限', backup_failed: '备份失败',
        created: '缺少新建前的记录', modified: '缺少原始内容', deleted: '缺少原始内容', renamed: '无法确定原始路径' })[change.kind]
        || '恢复依据不足';
      const parsedCode = /（([a-z_]+)）/.exec(String(change.reason || ''))?.[1];
      const reasonCode = reasonByCode[change.reasonCode] ? change.reasonCode : parsedCode;
      const reason = reasonByCode[reasonCode] || fallbackReason;
      const detail = reasonByCode[reasonCode] ? '' : String(change.reason || '').replace(/（[a-z_]+）/g, '');
      warning.textContent = `命令产生 · 无法撤销 · ${change.path}：${reason}${detail ? `（${detail}）` : ''}`;
      files.appendChild(warning);
    });
    if (state.reviewConfirmation && state.reviewConfirmation.turnId === turnId) {
      const confirm = document.createElement('div');
      confirm.className = 'review-confirmation';
      const message = document.createElement('p');
      message.textContent = '已重新收集命令后的当前状态。请先查看改动，再确认撤销；确认仅对这次请求有效。';
      confirm.appendChild(message);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '确认撤销';
      button.disabled = Boolean(state.undoInFlight);
      button.setAttribute('aria-label', `确认撤销 ${state.reviewConfirmation.path || '本轮全部改动'}`);
      button.addEventListener('click', () => { void executeUndo(state.reviewConfirmation); });
      confirm.appendChild(button);
      files.appendChild(confirm);
    }
    if (state.pendingUndo && state.pendingUndo.turnId === turnId) {
      const pending = document.createElement('div');
      pending.className = 'review-pending';
      pending.setAttribute('aria-live', 'polite');
      const countdown = document.createElement('span');
      countdown.textContent = `将在 ${Math.max(1, Math.ceil((state.pendingUndo.deadline - Date.now()) / 1000))} 秒后撤销。`;
      state.pendingUndo.countdownNode = countdown;
      pending.appendChild(countdown);
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = '撤回';
      cancel.addEventListener('click', cancelPendingUndo);
      pending.appendChild(cancel);
      files.appendChild(pending);
    }
    item.appendChild(files);
  }

  /** “撤销本轮全部”的行内确认：说明会恢复哪些文件，确认后才排入 5 秒可撤回的撤销。 */
  function turnUndoConfirmation(turnId, turnName, review) {
    const box = document.createElement('div');
    box.className = 'review-turn-confirm';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `确认撤销${turnName}`);
    const message = document.createElement('p');
    const pending = review ? (review.files || []).filter((file) => !file.undone) : null;
    message.textContent = pending && pending.length
      ? `将把${turnName}改动的 ${reviewChangeText({ files: pending }, pending.length).replace(/ · .*$/, '')}恢复到本轮开始前的内容。确认后 5 秒内仍可撤回。`
      : `将把${turnName}的全部改动恢复到本轮开始前的内容。确认后 5 秒内仍可撤回。`;
    box.appendChild(message);
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      state.turnUndoConfirm = null;
      renderCheckpoints(state.snapshot);
    });
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'danger';
    confirm.textContent = '确认撤销本轮';
    confirm.disabled = Boolean(state.pendingUndo || state.undoInFlight);
    confirm.addEventListener('click', () => {
      state.turnUndoConfirm = null;
      queueUndo('turn', turnId);
    });
    box.appendChild(cancel);
    box.appendChild(confirm);
    if (state.turnUndoConfirmFocus) {
      state.turnUndoConfirmFocus = false;
      root.setTimeout(() => { if (cancel.isConnected !== false && typeof cancel.focus === 'function') cancel.focus(); }, 0);
    }
    return box;
  }

  function renderCheckpoints(snapshot) {
    const previous = orderedCheckpoints();
    const oldestVisible = previous[state.checkpointVisible - 1];
    for (const checkpoint of snapshot.checkpoints || []) rememberCheckpoint(checkpoint);
    const checkpoints = orderedCheckpoints();
    if (oldestVisible && state.checkpointVisible > 10) {
      const oldIndex = checkpoints.findIndex((checkpoint) => checkpoint.turnId === oldestVisible.turnId);
      if (oldIndex >= 0) state.checkpointVisible = Math.max(state.checkpointVisible, oldIndex + 1);
    }
    const total = Number.isSafeInteger(snapshot.checkpointsTotal) ? snapshot.checkpointsTotal : checkpoints.length;
    const shown = Math.min(state.checkpointVisible, checkpoints.length);
    text('a9-checkpoint-count', shown < total ? `最近 ${shown} / 共 ${total}` : `共 ${total}`);
    const checkpointCount = el('a9-checkpoint-count');
    if (checkpointCount) checkpointCount.hidden = !total;
    // A9-82（ADR-0404）：信息面板“改动”页签带出有检查点的轮数，收起其他页签时也能看到。
    const changesCount = el('inspector-changes-count');
    if (changesCount) {
      changesCount.hidden = !total;
      changesCount.textContent = total ? String(total) : '';
    }
    const changesTab = el('inspector-tab-changes');
    if (changesTab) changesTab.setAttribute('aria-label', total ? `改动（${total} 轮检查点，可查看或撤销）` : '改动');
    const interruptions = snapshot.interruptions || [];
    text('a9-interruptions', interruptions.map((item) => `${item.kind}:${item.id}`).join(', ') || '无');
    // 没有中断时不显示“中断：无”这类空占位。
    const interruptionsLine = el('a9-interruptions-line');
    if (interruptionsLine) interruptionsLine.hidden = interruptions.length === 0;
    const list = el('a9-checkpoint-list');
    list.textContent = '';
    checkpoints.slice(0, shown).forEach((checkpoint) => {
      const item = document.createElement('li');
      item.className = 'checkpoint-row';
      // ADR-0401：轮次编号不在界面显示，只留在 data-turn-id 与标题提示里，供定位与反馈。
      item.dataset.turnId = String(checkpoint.turnId);
      const number = turnNumber(checkpoint.turnId);
      const turnName = number === null ? '更早的轮次' : `第 ${number} 轮`;
      const review = state.reviewCache.get(checkpoint.turnId);
      const heading = document.createElement('div');
      heading.className = 'review-turn-heading';
      heading.textContent = `${turnName}${review ? ` · ${reviewTurnText(review)}` : ''}`;
      heading.title = `轮次编号：${checkpoint.turnId}`;
      const actions = document.createElement('div');
      actions.className = 'checkpoint-actions';
      const diff = document.createElement('button');
      diff.type = 'button';
      diff.className = 'checkpoint-primary';
      diff.textContent = '查看改动';
      diff.setAttribute('aria-label', `查看${turnName}的改动`);
      diff.addEventListener('click', () => { void showDiff(checkpoint.turnId); });
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'checkpoint-undo-turn';
      undo.textContent = '撤销本轮全部';
      undo.setAttribute('aria-label', `撤销${turnName}的全部改动`);
      undo.setAttribute('aria-expanded', String(state.turnUndoConfirm === checkpoint.turnId));
      // 已读取改动且没有尚未撤销的文件时，整轮撤销没有可做的事。
      undo.disabled = Boolean(state.pendingUndo || state.undoInFlight)
        || Boolean(review && reviewCounts(review).remaining === 0);
      undo.addEventListener('click', () => {
        if (state.browse && browseBlocked('撤销改动')) return;
        state.turnUndoConfirm = state.turnUndoConfirm === checkpoint.turnId ? null : checkpoint.turnId;
        state.turnUndoConfirmFocus = state.turnUndoConfirm !== null;
        renderCheckpoints(state.snapshot);
      });
      actions.appendChild(diff);
      actions.appendChild(undo);
      item.appendChild(heading);
      item.appendChild(actions);
      if (state.turnUndoConfirm === checkpoint.turnId) item.appendChild(turnUndoConfirmation(checkpoint.turnId, turnName, review));
      appendReviewFiles(item, checkpoint.turnId, review);
      list.appendChild(item);
    });
    if (state.checkpointError) {
      const error = document.createElement('li');
      error.textContent = state.checkpointError;
      list.appendChild(error);
    } else if (!total) {
      const empty = document.createElement('li');
      empty.className = 'quiet';
      empty.textContent = Array.isArray(snapshot.checkpoints)
        ? '暂无保存点。对话修改文件后，会在这里按轮记录，可随时查看或撤销。' : '正在读取改动记录…';
      list.appendChild(empty);
    }
    if (shown < total) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = state.checkpointLoading;
      button.textContent = state.checkpointLoading ? '加载中…' : `加载更早的 ${Math.min(20, total - shown)} 条（还有 ${total - shown} 条）`;
      button.addEventListener('click', () => { void loadOlderCheckpoints(); });
      item.appendChild(button);
      list.appendChild(item);
    }
  }

  async function loadOlderCheckpoints() {
    if (state.checkpointLoading || !state.snapshot) return;
    const snapshot = state.snapshot;
    const total = Number.isSafeInteger(snapshot.checkpointsTotal) ? snapshot.checkpointsTotal : state.checkpointKnown.size;
    const target = Math.min(total, state.checkpointVisible + 20);
    state.checkpointError = '';
    if (state.checkpointKnown.size >= target) {
      state.checkpointVisible = target;
      renderCheckpoints(snapshot);
      return;
    }
    const known = orderedCheckpoints();
    const oldest = known[known.length - 1];
    if (!oldest) return;
    const generation = state.checkpointGeneration;
    const conversationId = state.activeConversationId;
    state.checkpointLoading = true;
    renderCheckpoints(snapshot);
    try {
      const response = await a9.listCheckpoints({ conversationId, before: { createdAt: oldest.createdAt, turnId: oldest.turnId }, limit: 20 });
      if (generation !== state.checkpointGeneration) return;
      if (!response || response.ok !== true || response.conversationId !== conversationId) {
        state.checkpointError = errorMessage(response, '保存点读取失败，请点刷新图标重试。');
        return;
      }
      for (const checkpoint of response.checkpoints || []) rememberCheckpoint(checkpoint);
      state.checkpointVisible = Math.min(target, state.checkpointKnown.size);
    } catch (error) {
      if (generation === state.checkpointGeneration) state.checkpointError = errorMessage(error, '保存点读取失败，请点刷新图标重试。');
    } finally {
      if (generation === state.checkpointGeneration) {
        state.checkpointLoading = false;
        renderCheckpoints(state.snapshot);
      }
    }
  }

  /** A9-19 L01：行内时间用短格式（刚刚 / HH:mm / M月D日），给标题让出宽度；完整时间放在无障碍名称里。 */
  function shortConversationTime(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    if (diff >= 0 && diff < 60 * 1000) return '刚刚';
    const pad = (n) => String(n).padStart(2, '0');
    if (date.toDateString() === now.toDateString()) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`;
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }

  // A9-52 收件箱：所有驻留工作区的对话混排。顺序为置顶 → 活跃 → 已结束（默认折叠）。
  // A9-54 §3.4（ADR-0321）：分组只由保存的时间戳现算。已结束 = 未置顶、无实时状态，且手动结束
  // （settledAt 非空），或无草稿且距 lastActivityAt 满 7 天；其余未置顶对话都在活跃组。
  const LIVE_ACTIVITY = Object.freeze({ running: 'running', cancelling: 'cancelling', needs_approval: 'needs_approval',
    needs_input: 'needs_input', waiting_approval: 'needs_approval', waiting_input: 'needs_input', failed: 'failed', interrupted: 'interrupted' });
  const PIN_STORAGE_KEY = 'a9.pinnedConversations.v1';
  const INBOX_DAY_MS = 24 * 60 * 60 * 1000;
  const INBOX_AUTO_SETTLE_MS = 7 * INBOX_DAY_MS;
  const INBOX_ACTION_ERRORS = Object.freeze({
    A9_CONVERSATION_BUSY: '对话正在运行、待审批或待回答，暂不能结束。',
    A9_CONVERSATION_ARCHIVED: '对话已归档，请先恢复对话。',
    A9_SCOPE_STALE: '该工作区已关闭或正在关闭，请刷新后重试。',
    A9_SCOPE_INVALID: '对话与请求目标不一致，请刷新后重试。',
  });

  function inboxActivity(value) { return LIVE_ACTIVITY[value] || 'idle'; }

  /** 徽标：中文名取前两个字；拉丁名取首字母加第一个数字，否则取前两个词的首字母。 */
  function workspaceBadge(name) {
    const value = String(name || '').trim();
    if (!value) return '?';
    if (/^[㐀-鿿]/.test(value)) return Array.from(value).slice(0, 2).join('');
    const digit = (value.match(/\d/) || [])[0];
    if (digit) return (value[0] + digit).toUpperCase();
    const words = value.split(/[-_\s.]+/).filter(Boolean);
    return ((words[0] || value)[0] + (words[1] ? words[1][0] : (words[0] || value).slice(1, 2))).toUpperCase();
  }
  function workspaceColor(id) {
    let hash = 0;
    for (const char of String(id || '')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return `ws-c${hash % 6}`;
  }
  function workspaceBadgeNode(workspace) {
    const badge = document.createElement('span');
    badge.className = `ws-badge ${workspaceColor(workspace.workspaceId)}`;
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = workspaceBadge(workspace.displayName);
    return badge;
  }

  function readPinnedConversations() {
    try {
      const value = JSON.parse(root.localStorage.getItem(PIN_STORAGE_KEY) || '[]');
      return new Set(Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 64) : []);
    } catch (_error) { return new Set(); }
  }
  function togglePinnedConversation(sessionId) {
    if (state.browse && browseBlocked('置顶对话')) return;
    if (!sessionId) return;
    const pinned = readPinnedConversations();
    if (pinned.has(sessionId)) pinned.delete(sessionId); else pinned.add(sessionId);
    try { root.localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(Array.from(pinned).slice(-64))); } catch (_error) { /* 偏好不可写时只影响置顶。 */ }
    if (state.snapshot) renderConversationDirectory(state.snapshot);
  }

  // A9-72（FR-01）：排列方式与组折叠状态保存在本机偏好；读取失败时回到默认（跨工作区收件箱、各组默认折叠）。
  const INBOX_VIEW_KEY = 'a9.inboxView.v1';
  const INBOX_OPEN_KEY = 'a9.inboxOpen.v1';
  function loadInboxPrefs() {
    state.inboxView = 'inbox';
    state.inboxOpen = {};
    try { if (root.localStorage.getItem(INBOX_VIEW_KEY) === 'workspace') state.inboxView = 'workspace'; }
    catch (_error) { /* 偏好不可读时使用默认排列。 */ }
    try {
      const value = JSON.parse(root.localStorage.getItem(INBOX_OPEN_KEY) || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const key of Object.keys(value).slice(0, 64)) if (typeof value[key] === 'boolean') state.inboxOpen[key] = value[key];
      }
    } catch (_error) { /* 偏好损坏时使用各组默认值。 */ }
  }
  function saveInboxPref(key, value) {
    try { root.localStorage.setItem(key, value); } catch (_error) { /* 偏好不可写时只影响记忆，不影响列表。 */ }
  }
  function setInboxOpen(id, open) {
    const next = { ...(state.inboxOpen || {}), [id]: open === true };
    const keys = Object.keys(next);
    if (keys.length > 64) delete next[keys[0]];
    state.inboxOpen = next;
    saveInboxPref(INBOX_OPEN_KEY, JSON.stringify(next));
  }
  function syncInboxViewButton() {
    const button = el('conversation-view');
    if (!button) return;
    const grouped = state.inboxView === 'workspace';
    button.setAttribute('aria-pressed', String(grouped));
    button.title = grouped ? '当前按工作区排列，点击切换为跨工作区收件箱' : '当前为跨工作区收件箱，点击按工作区排列';
    button.setAttribute('aria-label', button.title);
    // A9-82：目录标题旁显示当前排列方式（收件箱 / 按工作区）。
    const label = el('conversation-view-label');
    if (label) label.textContent = grouped ? '按工作区' : '收件箱';
  }
  function setInboxView(view) {
    state.inboxView = view === 'workspace' ? 'workspace' : 'inbox';
    saveInboxPref(INBOX_VIEW_KEY, state.inboxView);
    syncInboxViewButton();
    if (state.snapshot) renderConversationDirectory(state.snapshot);
  }

  /** 把当前快照与工作区目录合成一张列表；当前对话的状态以运行时实时状态为准。 */
  function inboxConversations(snapshot) {
    const controls = snapshot.conversationControls || {};
    const currentId = (snapshot.scope && snapshot.scope.workspaceId) || 'current';
    const current = { workspaceId: currentId, workspaceRoot: snapshot.workspaceRoot || '', displayName: pathName(snapshot.workspaceRoot) || '当前工作区', workdir: snapshot.workdir };
    const items = [];
    // ADR-0322：结束、恢复、记录查看按行自己的工作区组成 scope；当前工作区没有 scope 时不提供这些动作。
    const currentScopeId = snapshot.scope && snapshot.scope.workspaceId ? snapshot.scope.workspaceId : null;
    const add = (workspace, conversation, live, activeId, canSwitch, isCurrent) => {
      const bound = conversation.sessionId === activeId;
      const viewed = isCurrent && bound && !state.browse;
      const scopeWorkspaceId = isCurrent ? currentScopeId : workspace.workspaceId;
      items.push({
        key: `${workspace.workspaceId}:${conversation.sessionId}`,
        workspace, isCurrent, viewed, bound,
        sessionId: conversation.sessionId,
        title: conversation.title || '新对话',
        updatedAt: conversation.updatedAt,
        hasDraft: conversation.hasDraft === true,
        reminder: conversation.reminder && typeof conversation.reminder === 'object' ? conversation.reminder : null,
        settledAt: conversation.settledAt || null,
        lastVisitedAt: conversation.lastVisitedAt || null,
        lastCompletedAt: conversation.lastCompletedAt || null,
        lastActivityAt: conversation.lastActivityAt || null,
        scope: scopeWorkspaceId && conversation.sessionId
          ? { workspaceId: scopeWorkspaceId, conversationId: conversation.sessionId } : null,
        activity: bound && live ? inboxActivity(live) : inboxActivity(conversation.activity),
        switchable: !viewed && (bound ? !isCurrent : canSwitch),
      });
    };
    (snapshot.conversations || []).filter((item) => item.state === 'active')
      .forEach(item => add(current, item, snapshot.agentStatus, snapshot.activeConversationId, Boolean(controls.canActivate ?? controls.canSwitch), true));
    (snapshot.workspaces || []).filter((workspace) => workspace.opened && workspace.workspaceId !== currentId).forEach((workspace) => {
      (workspace.conversations || []).forEach((item) => add(workspace, item, null, workspace.activeConversationId, Boolean(workspace.canSwitch), false));
    });
    return items;
  }

  function inboxRank(item) {
    if (item.activity === 'needs_approval' || item.activity === 'needs_input') return 0;
    if (item.activity === 'failed' || item.activity === 'interrupted') return 1;
    if (item.reminder && item.reminder.status === 'due') return 1;
    if (item.activity === 'running' || item.activity === 'cancelling') return 2;
    if (item.unread) return 3;
    return 4;
  }

  function inboxTime(value) {
    const time = value ? Date.parse(value) : NaN;
    return Number.isFinite(time) ? time : null;
  }

  /**
   * A9-72（ADR-0347）分组：置顶 → 活跃 → 运行中 → 稍后提醒 → 已结束。
   * - 置顶会话保留在置顶组，状态在原行更新；提醒只在行上显示到期时间。
   * - 待审批、待回答、失败、中断和提醒到期的会话留在活跃组靠前位置，即使设了提醒也不被收起。
   * - 设了待触发提醒且没有待处理项的会话（包括正在运行的）进入「稍后提醒」，后台任务继续运行；
   *   其余未置顶且正在运行的会话进入「运行中」。已设提醒的行在任意分组都显示到期时间。
   * - 未读结果不会因空闲满 7 天自动结束；只有看到该次结果或手动结束后才离开活跃组。
   */
  function classifyInbox(items, now = Date.now()) {
    const pinned = readPinnedConversations();
    for (const item of items) {
      const live = item.activity !== 'idle';
      const completedAt = inboxTime(item.lastCompletedAt);
      const visitedAt = inboxTime(item.lastVisitedAt);
      // “已完成”：最近一次成功完成晚于上次查看；从未查看视为最早。
      item.unread = !live && !item.viewed && completedAt !== null && completedAt > (visitedAt === null ? -Infinity : visitedAt);
      item.pinned = pinned.has(item.sessionId);
      item.reminderPending = Boolean(item.reminder && item.reminder.status === 'pending');
      item.reminderDue = Boolean(item.reminder && item.reminder.status === 'due');
      const attention = inboxRank(item) <= 1;
      const running = item.activity === 'running' || item.activity === 'cancelling';
      const activityAt = inboxTime(item.lastActivityAt);
      // 正在查看等同于此刻查看：不因空闲自动折叠（手动结束除外），即使“记录查看”尚未回读到快照；
      // 离开后由保存的 lastVisitedAt 继续留在活跃组，直到手动结束或满 7 天。
      const idleFor = item.viewed ? 0 : activityAt === null ? null : now - activityAt;
      const autoSettle = !item.hasDraft && !item.unread && idleFor !== null && idleFor >= INBOX_AUTO_SETTLE_MS;
      // 优先级：置顶 > 待处理（待审批/待回答/失败/中断/提醒到期）> 稍后提醒（含运行中）> 运行中 > 活跃/已结束。
      const bucket = item.pinned ? 'pinned'
        : attention ? 'active'
          : item.reminderPending ? 'snoozed'
            : running ? 'running'
              : live ? 'active' : (item.settledAt || autoSettle) ? 'settled' : 'active';
      item.bucket = bucket;
      item.settleInDays = bucket === 'active' && !live && !item.hasDraft && !item.unread && !item.viewed && idleFor !== null
        ? Math.min(7, Math.max(1, Math.ceil((INBOX_AUTO_SETTLE_MS - idleFor) / INBOX_DAY_MS))) : null;
    }
    return items;
  }

  // 浏览器定时器的安全上限；更远的边界分段等待，每段到期重绘后重新计算。
  const INBOX_TIMER_MAX_MS = 2147483647;

  /**
   * 轮询停止时没有其他东西触发重绘：在活跃组中最早跨过 7 天边界的空闲行到期时重绘列表。
   * 全局只保留一个定时器；没有候选时不设。
   */
  function scheduleInboxSettleRedraw(items, now) {
    root.clearTimeout(state.inboxSettleTimer);
    state.inboxSettleTimer = null;
    let due = null;
    for (const item of items) {
      if (item.bucket !== 'active' || item.pinned || item.activity !== 'idle' || item.hasDraft || item.viewed || item.unread) continue;
      const activityAt = inboxTime(item.lastActivityAt);
      if (activityAt === null) continue;
      const boundary = activityAt + INBOX_AUTO_SETTLE_MS;
      if (due === null || boundary < due) due = boundary;
    }
    if (due === null) return;
    const delay = Math.min(INBOX_TIMER_MAX_MS, Math.max(0, due - now));
    state.inboxSettleTimer = root.setTimeout(() => {
      state.inboxSettleTimer = null;
      if (state.snapshot) renderConversationDirectory(state.snapshot);
    }, delay);
  }

  /**
   * A9-72（FR-03）：只有结果实际显示给用户才记录查看，未读标记才会清除。
   * 窗口不可见或对话历史加载失败时不记录，也不推进“已打开”判定，下一次刷新再试。
   */
  function inboxResultDisplayed() {
    return !state.historyError && !(typeof document.hidden === 'boolean' && document.hidden);
  }

  /** 打开对话、或正在查看的对话运行完成时记录查看；失败只留诊断，不打断界面。 */
  function syncInboxVisit(items) {
    const viewed = items.find((item) => item.viewed);
    if (!viewed || !viewed.scope) {
      state.inboxVisitKey = null;
      state.inboxVisitCompletedAt = null;
      return;
    }
    if (!inboxResultDisplayed()) return;
    const opened = state.inboxVisitKey !== viewed.key;
    const completedAt = inboxTime(viewed.lastCompletedAt);
    const visitedAt = inboxTime(viewed.lastVisitedAt);
    const completedUnseen = completedAt !== null && completedAt > (visitedAt === null ? -Infinity : visitedAt)
      && viewed.lastCompletedAt !== state.inboxVisitCompletedAt;
    state.inboxVisitKey = viewed.key;
    state.inboxVisitCompletedAt = viewed.lastCompletedAt;
    if (opened || completedUnseen) void recordInboxVisit(viewed.scope);
    // 打开已到期提醒的对话即视为已处理；打开失败时不会走到这里，到期记录保留。
    if (viewed.reminderDue && viewed.reminder && state.reminderAckKey !== viewed.reminder.id) {
      state.reminderAckKey = viewed.reminder.id;
      void acknowledgeDueReminder(viewed.scope, viewed.reminder.id);
    }
  }

  async function recordInboxVisit(scope) {
    const diagnostic = (code) => {
      state.inboxVisitDiagnostic = { code: String(code || 'A9_INBOX_VISIT_FAILED').slice(0, 100), conversationId: scope.conversationId, at: new Date().toISOString() };
      if (root.console && typeof root.console.warn === 'function') root.console.warn('A9_INBOX_VISIT_FAILED', state.inboxVisitDiagnostic.code);
    };
    try {
      const target = api && api.a9 && typeof api.a9.forScope === 'function' ? api.a9.forScope(scope) : null;
      if (!target || typeof target.visitConversation !== 'function') { diagnostic('A9_INBOX_VISIT_UNAVAILABLE'); return; }
      const response = await target.visitConversation(scope.conversationId);
      if (!response || response.ok !== true) diagnostic(response && response.error && response.error.code);
    } catch (error) {
      diagnostic(error && error.code);
    }
  }

  function inboxActionErrorText(response, label) {
    const code = response && response.error ? response.error.code : response && response.code;
    if (code && INBOX_ACTION_ERRORS[code]) return INBOX_ACTION_ERRORS[code];
    return `${label}失败${code ? `（${String(code).slice(0, 60)}）` : ''}，请刷新后重试。`;
  }

  /** ADR-0322：结束与恢复按该行自己的 scope 调用；scope.conversationId 与参数一致。 */
  async function runInboxAction(action, item) {
    const label = action === 'settle' ? '结束对话' : '恢复到活跃';
    if (state.browse && browseBlocked(label)) return null;
    if (!item.scope || state.inboxActionBusy) return null;
    state.inboxActionBusy = item.key;
    state.inboxActionError = null;
    if (state.snapshot) renderConversationDirectory(state.snapshot);
    let response = null;
    try {
      const target = api && api.a9 && typeof api.a9.forScope === 'function' ? api.a9.forScope(item.scope) : null;
      const method = action === 'settle' ? 'settleConversation' : 'reopenConversation';
      if (!target || typeof target[method] !== 'function') response = { ok: false, error: { code: 'A9_INBOX_ACTION_UNAVAILABLE' } };
      else response = await target[method](item.scope.conversationId);
      if (!response || response.ok !== true) state.inboxActionError = { key: item.key, message: inboxActionErrorText(response, label) };
    } catch (error) {
      state.inboxActionError = { key: item.key, message: inboxActionErrorText(error, label) };
    } finally {
      state.inboxActionBusy = null;
      await refreshSnapshot();
      if (state.snapshot) renderConversationDirectory(state.snapshot);
    }
    return response;
  }

  /** A9-72：到期提醒的对话已打开即清除记录；对话不在驻留工作区时失败，到期记录保留供下次打开。 */
  async function acknowledgeDueReminder(scope, reminderId) {
    const diagnostic = (code) => {
      state.reminderDiagnostic = { code: String(code || 'A9_REMINDER_ACK_FAILED').slice(0, 100), conversationId: scope.conversationId, at: new Date().toISOString() };
      if (root.console && typeof root.console.warn === 'function') root.console.warn('A9_REMINDER_ACK_FAILED', state.reminderDiagnostic.code);
    };
    try {
      const target = api && api.a9 && typeof api.a9.forScope === 'function' ? api.a9.forScope(scope) : null;
      if (!target || typeof target.acknowledgeConversationReminder !== 'function') { diagnostic('A9_REMINDER_ACK_UNAVAILABLE'); return false; }
      const response = await target.acknowledgeConversationReminder(scope.conversationId, reminderId);
      if (response && response.ok === true) return true;
      const code = response && response.error && response.error.code;
      // 提醒已被改时、取消或唤醒：旧记录本就失效，不算失败。
      if (code !== 'A9_REMINDER_STALE') diagnostic(code);
      return false;
    } catch (error) { diagnostic(error && error.code); return false; }
  }

  /** 设置、改时、取消、唤醒、清除都按该行自己的工作区与对话身份调用，目标变化时由后端拒绝。 */
  async function runReminderAction(action, item, input) {
    const model = inboxModel();
    const labels = { set: '设置提醒', cancel: '取消提醒', wake: '立即唤醒', ack: '清除到期提醒' };
    const label = labels[action];
    if (state.browse && browseBlocked(label)) return null;
    // 不静默忽略：行上显示原因，用户可以稍后重试。
    if (!item.scope || state.reminderBusy || state.inboxActionBusy) {
      state.inboxActionError = { key: item.key, message: !item.scope ? `${label}失败：该对话暂不可操作，请刷新后重试。` : '正在处理上一项对话操作，请稍候。' };
      if (state.snapshot) renderConversationDirectory(state.snapshot);
      return null;
    }
    state.reminderBusy = item.key;
    state.inboxActionError = null;
    let response = null;
    try {
      const target = api && api.a9 && typeof api.a9.forScope === 'function' ? api.a9.forScope(item.scope) : null;
      const method = { set: 'setConversationReminder', cancel: 'cancelConversationReminder', wake: 'wakeConversation', ack: 'acknowledgeConversationReminder' }[action];
      if (!target || typeof target[method] !== 'function') response = { ok: false, error: { code: 'A9_INBOX_ACTION_UNAVAILABLE' } };
      else if (action === 'set') response = await target[method](item.scope.conversationId, input.dueAt);
      else response = await target[method](item.scope.conversationId, item.reminder && item.reminder.id);
      if (!response || response.ok !== true) state.inboxActionError = { key: item.key, message: model.errorText(response, label) };
    } catch (error) {
      state.inboxActionError = { key: item.key, message: model.errorText(error, label) };
    } finally {
      state.reminderBusy = null;
      await refreshSnapshot();
      if (state.snapshot) renderConversationDirectory(state.snapshot);
    }
    return response;
  }

  async function runReminderMenuAction(kind, item, target) {
    const model = inboxModel();
    if (kind.indexOf('set:') === 0) {
      const which = kind.slice(4);
      const now = new Date();
      let dueAt;
      if (which === 'custom') {
        const nodes = rowMenuNodes();
        const parsed = model.parseCustom(nodes.customInput.value, now);
        if (!parsed.ok) {
          state.rowMenu.remindError = parsed.message;
          renderRowMenu(item);
          nodes.customInput.focus();
          return null;
        }
        dueAt = parsed.dueAt;
      } else {
        const preset = model.presets(now).find((entry) => entry.id === which);
        if (!preset) return null;
        dueAt = preset.dueAt;
      }
      closeRowMenu(false);
      const response = await runReminderAction('set', item, { dueAt });
      restoreRowMenuFocus(target);
      return response;
    }
    closeRowMenu(false);
    const response = await runReminderAction(kind === 'wake' ? 'wake' : kind === 'ack-remind' ? 'ack' : 'cancel', item, {});
    restoreRowMenuFocus(target);
    return response;
  }

  /**
   * A9-72（FR-03）：点待审批/待回答的行，切换后滚动到原卡片并聚焦其第一个操作；
   * 目标 15 秒内没有出现卡片就放弃，不会在之后无关的新审批上突然跳转。
   */
  function requestLocate(workspaceId, conversationId) {
    state.locateTarget = { workspaceId, conversationId, at: Date.now() };
  }

  function locatePendingCard(snapshot) {
    const target = state.locateTarget;
    const current = snapshot || state.snapshot;
    if (!target || !current) return false;
    if (Date.now() - target.at > 15000) { state.locateTarget = null; return false; }
    if (current.activeConversationId !== target.conversationId) return false;
    if (current.scope && current.scope.workspaceId !== target.workspaceId) return false;
    const card = current.pendingApproval ? el('a9-approval-card') : current.pendingQuestion ? el('a9-question-card') : current.pendingHandover ? el('a9-handover') : null;
    if (!card || card.hidden) return false;
    state.locateTarget = null;
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' });
    const action = typeof card.querySelector === 'function' ? card.querySelector('button:not(:disabled), textarea, input') : null;
    if (action && typeof action.focus === 'function') action.focus();
    if (card.classList) {
      card.classList.add('locate-flash');
      root.setTimeout(() => card.classList.remove('locate-flash'), 1800);
    }
    return true;
  }

  function inboxStatus(item) {
    if (item.activity === 'running') return { text: '运行中', kind: 'running' };
    if (item.activity === 'cancelling') return { text: '正在停止', kind: 'running' };
    if (item.activity === 'needs_approval') return { text: '待审批', kind: 'attention' };
    if (item.activity === 'needs_input') return { text: '待回答', kind: 'attention' };
    if (item.activity === 'interrupted') return { text: '已中断', kind: 'error' };
    if (item.activity === 'failed') return { text: '失败', kind: 'error' };
    if (item.reminderDue) return { text: '提醒到期', kind: 'attention' };
    if (item.unread) return { text: '已完成', kind: 'unread' };
    return null;
  }

  function inboxModel() { return root.win7AgentInboxModel; }

  /** A9-72：折叠状态来自本机偏好（bind 时读取）；未记录的组用各自默认值，搜索时一律展开。 */
  function inboxOpenState(id, defaultOpen) {
    if (state.searchQuery) return true;
    const value = state.inboxOpen ? state.inboxOpen[id] : undefined;
    return value === undefined ? defaultOpen : value === true;
  }

  /**
   * UX5：空白对话指仍是自动标题“新对话”、空闲、从未完成过一轮、没有草稿、提醒或“已结束”标记的未归档对话。
   * 同一工作区已有空白对话时，“新建对话”直接切过去，不再堆出多个“新对话 · 刚刚”。
   * “发出第一条消息才创建对话”需要改 Runtime 与持久化，不在本项范围。
   */
  function blankConversationIn(workspaceId) {
    const snapshot = state.snapshot;
    if (!snapshot || !workspaceId) return null;
    const current = Boolean(snapshot.scope && snapshot.scope.workspaceId === workspaceId);
    const workspace = (snapshot.workspaces || []).find((item) => item && item.workspaceId === workspaceId);
    const list = current ? snapshot.conversations || [] : (workspace && workspace.conversations) || [];
    return list.find((item) => item && (item.state === undefined || item.state === 'active')
      && item.title === '新对话' && (item.titleSource === undefined || item.titleSource === 'auto')
      && (!item.activity || item.activity === 'idle') && !item.hasDraft && !item.reminder
      && !item.lastCompletedAt && !item.settledAt) || null;
  }

  async function reuseBlankConversation(workspaceId) {
    const blank = blankConversationIn(workspaceId);
    if (!blank) return null;
    const scope = state.snapshot && state.snapshot.scope;
    const alreadyHere = Boolean(scope && scope.workspaceId === workspaceId) && blank.sessionId === state.activeConversationId;
    let response = { ok: true };
    if (!alreadyHere) {
      response = scope && scope.workspaceId === workspaceId
        ? await switchConversation(blank.sessionId)
        : await activateWorkspace({ workspaceId, conversationId: blank.sessionId });
      if (!response || response.ok !== true) return response || { ok: false, cancelled: true };
    }
    showToast(alreadyHere ? '当前就是空白对话' : '已切换到现有的空白对话', '直接在下方输入任务即可，不用再新建。');
    const prompt = el('task-prompt');
    if (prompt && typeof prompt.focus === 'function') prompt.focus();
    return response;
  }

  /**
   * 组头。collapsible === true 沿用「已结束」的原行为；对象 { id, defaultOpen, summary } 为 A9-72 新增的可折叠组，
   * 展开状态写入本机偏好。折叠后组头仍显示数量和可选摘要（例如稍后提醒组的最近到期时间）。
   */
  function appendConversationGroup(list, label, items, snapshot, collapsible) {
    if (!items.length && label !== '活跃') return;
    const head = document.createElement('li');
    head.className = 'conversation-group-head';
    const name = document.createElement('span');
    name.textContent = label;
    const count = document.createElement('span');
    count.textContent = String(items.length);
    if (collapsible) {
      const group = typeof collapsible === 'object' ? collapsible : null;
      const open = group ? inboxOpenState(group.id, group.defaultOpen === true) : state.inboxSettledOpen === true || Boolean(state.searchQuery);
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'conversation-group-toggle';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.appendChild(name);
      toggle.appendChild(count);
      if (group && group.summary) {
        const summary = document.createElement('small');
        summary.className = 'conversation-group-summary';
        summary.textContent = group.summary;
        toggle.appendChild(summary);
      }
      toggle.addEventListener('click', () => {
        if (group) setInboxOpen(group.id, !open); else state.inboxSettledOpen = !open;
        renderConversationDirectory(state.snapshot);
      });
      head.appendChild(toggle);
      list.appendChild(head);
      if (!open) return;
    } else {
      head.appendChild(name);
      head.appendChild(count);
      list.appendChild(head);
    }
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'conversation-empty-note';
      empty.textContent = '没有需要关注的对话。';
      list.appendChild(empty);
    }
    items.forEach((item) => appendConversationRow(list, item, snapshot, false, Boolean(collapsible)));
  }

  /**
   * A9-72（FR-01）：按工作区排列。每个目录一个可折叠组，组头显示待处理数量（折叠后仍显示）和运行数，
   * 并带「在该目录新建对话」。行仍是同一种行，因此置顶、提醒、结束等右键操作不变。
   */
  function appendWorkspaceGroups(list, visible, snapshot) {
    const model = inboxModel();
    for (const group of model.groupByWorkspace(visible, inboxRank)) {
      const workspace = group.workspace;
      const id = `ws:${workspace.workspaceId}`;
      const open = inboxOpenState(id, true);
      const head = document.createElement('li');
      head.className = 'conversation-group-head workspace-group';
      head.dataset.workspaceId = workspace.workspaceId;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'conversation-group-toggle';
      toggle.setAttribute('aria-expanded', String(open));
      const defaultDir = workspace.workdir && workspace.workdir.origin === 'auto';
      const label = defaultDir ? '默认目录' : workspace.displayName;
      toggle.setAttribute('aria-label', `${label}，${group.items.length} 个对话${group.attention ? `，${group.attention} 项待处理` : ''}${group.running ? `，${group.running} 个运行中` : ''}`);
      toggle.appendChild(workspaceBadgeNode(defaultDir ? { ...workspace, displayName: '默认' } : workspace));
      const name = document.createElement('span');
      name.className = 'conversation-group-name';
      name.textContent = defaultDir ? pathName(workspace.workdir.path) : workspace.displayName;
      name.title = workspace.workspaceRoot || '';
      const count = document.createElement('span');
      count.textContent = String(group.items.length);
      toggle.appendChild(name);
      toggle.appendChild(count);
      toggle.addEventListener('click', () => { setInboxOpen(id, !open); renderConversationDirectory(state.snapshot); });
      head.appendChild(toggle);
      if (group.attention > 0) {
        const attention = document.createElement('span');
        attention.className = 'conversation-group-attention';
        attention.title = `${group.attention} 项待处理`;
        attention.textContent = `待处理 ${group.attention}`;
        head.appendChild(attention);
      }
      if (group.running > 0) {
        const running = document.createElement('span');
        running.className = 'conversation-group-running';
        running.textContent = `运行中 ${group.running}`;
        head.appendChild(running);
      }
      if (!defaultDir) {
        const create = document.createElement('button');
        create.type = 'button';
        create.className = 'conversation-group-new';
        create.title = `在 ${workspace.displayName} 新建对话`;
        create.setAttribute('aria-label', `在 ${workspace.displayName} 新建对话`);
        create.textContent = '';
        create.appendChild(Object.assign(document.createElement('i'), { className: 'ui-icon i-plus' }));
        create.addEventListener('click', () => {
          if (state.browse && browseBlocked('新建对话')) return;
          if (blankConversationIn(workspace.workspaceId)) { void reuseBlankConversation(workspace.workspaceId); return; }
          void activateWorkspace({ workspaceId: workspace.workspaceId, createConversation: true });
        });
        head.appendChild(create);
      }
      list.appendChild(head);
      if (open) group.items.forEach((item) => appendConversationRow(list, item, snapshot, false, true));
    }
  }

  /**
   * A9-57（ADR-0325）：行点击的去向。'switch' 沿用原激活流程；'browse' 只读查看同工作区对话（含已归档），
   * 不激活、不恢复；'return' 回到执行对话；'none' 不可点。只有执行对话忙、或行已归档时才进入只读查看；
   * 执行对话空闲时同工作区行仍走原激活流程。跨工作区行保持原逻辑。
   */
  function browseRowAction(conversation, snapshot, archived) {
    const scope = snapshot && snapshot.scope;
    const sameWorkspace = conversation.workspace && conversation.workspace.workspaceId && scope
      ? conversation.workspace.workspaceId === scope.workspaceId : archived || conversation.isCurrent === true;
    const browsable = Boolean(sameWorkspace && scope && scope.workspaceId && scope.conversationId
      && scope.conversationId === snapshot.activeConversationId && conversation.sessionId !== scope.conversationId
      && api && api.a9 && typeof api.a9.forScope === 'function');
    const browse = state.browse;
    if (browse && sameWorkspace && conversation.sessionId === browse.scope.conversationId) return 'return';
    if (browse && sameWorkspace && conversation.sessionId === browse.targetId) return 'none';
    if (sameWorkspace && scope && conversation.sessionId === scope.conversationId) {
      // A9-72（FR-03）：正在查看的对话有待审批/待回答时，点击行把页面定位到原卡片。
      return !browse && !archived && (conversation.activity === 'needs_approval' || conversation.activity === 'needs_input') ? 'locate' : 'none';
    }
    if (archived) return browsable ? 'browse' : 'none';
    const controls = snapshot.conversationControls || {};
    if (browsable && browse && !controls.canActivate) return 'browse';
    if (conversation.switchable) return 'switch';
    if (browsable) return 'browse';
    return 'none';
  }

  // A9-82（ADR-0405）：左栏行上的分屏入口（悬停图标、Ctrl+点击、另一栏已开时切换焦点）。
  // 分屏主体见下文“同屏双对话”段；窗口窄于 800px 时不分屏。
  const SPLIT_MIN_WIDTH = 800;
  function splitAvailable() { return (root.innerWidth || 0) >= SPLIT_MIN_WIDTH; }

  /** 左栏行点击的分屏分流，返回 true 表示已处理：Ctrl+点击送进另一栏；另一栏已开着该对话时切换焦点。 */
  function splitRowShortcut(workspaceId, conversationId, ctrl, pending) {
    const split = state.split;
    if (!split) return false;
    // A9-72（FR-03）：待审批/待回答的行经分屏切换时同样定位到原卡片。
    const locate = (operation) => {
      if (pending) requestLocate(workspaceId, conversationId);
      void Promise.resolve(operation()).then(() => { if (pending) locatePendingCard(); });
      return true;
    };
    if (ctrl && splitAvailable()) return locate(() => openInOtherPane({ workspaceId, conversationId }));
    if (split.open && !split.maximized && split.other && split.other.key === `${workspaceId}:${conversationId}`) {
      return locate(() => focusOtherPane('flash'));
    }
    return false;
  }

  function splitIconNode() {
    if (typeof document.createElementNS !== 'function') return null;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M3 5h8v14H3zM13 5h8v14h-8z');
    svg.appendChild(path);
    return svg;
  }

  /** 行悬停时出现的分屏图标：鼠标快捷入口，不进 Tab 序列（键盘用行菜单“在副屏打开”）。 */
  function appendConversationSplitButton(item, workspaceId, conversation) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'conversation-split';
    button.tabIndex = -1;
    const title = conversation.title || '新对话';
    button.title = '在副屏打开 · Ctrl+点击';
    button.setAttribute('aria-label', `在副屏打开：${title}`);
    const icon = splitIconNode();
    if (icon) button.appendChild(icon);
    button.addEventListener('click', (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      void openInOtherPane({ workspaceId, conversationId: conversation.sessionId });
    });
    item.appendChild(button);
  }

  function appendConversationRow(list, conversation, snapshot, archived, compact) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    const workspace = conversation.workspace || { workspaceId: 'current', displayName: pathName(snapshot.workspaceRoot) };
    const defaultWorkdir = workspace.workdir && workspace.workdir.origin === 'auto';
    const directoryName = defaultWorkdir ? pathName(workspace.workdir.path) : workspace.displayName;
    const badgeWorkspace = defaultWorkdir ? { ...workspace, displayName: '默认' } : workspace;
    const rowAction = browseRowAction(conversation, snapshot, archived);
    const browseTarget = Boolean(state.browse) && rowAction === 'none' && conversation.sessionId === state.browse.targetId;
    const viewed = state.browse ? browseTarget : archived ? false : conversation.viewed === true;
    button.className = `conversation-row${compact || archived ? ' compact' : ''}${conversation.unread ? ' unread' : ''}${browseTarget ? ' browsing' : ''}${rowAction === 'return' ? ' execution' : ''}`;
    button.disabled = rowAction === 'none';
    button.setAttribute('aria-current', String(viewed));
    button.dataset.workspaceId = workspace.workspaceId;
    button.dataset.conversationId = conversation.sessionId;
    const title = document.createElement('strong');
    title.className = 'conversation-title';
    const meta = document.createElement('small');
    meta.className = 'conversation-time';
    meta.textContent = shortConversationTime(conversation.updatedAt);
    const status = archived ? null : inboxStatus(conversation);
    const updated = conversation.updatedAt ? new Date(conversation.updatedAt).toLocaleString() : '';
    const controls = snapshot.conversationControls || {};
    const lockReason = conversation.isCurrent && !(controls.canActivate ?? controls.canSwitch) && !viewed
      ? `${controls.reason || '当前任务尚未结束'}，停止或完成后可切换`
      : !conversation.isCurrent && !conversation.switchable ? '该工作区任务尚未结束，停止或完成后可切换到其他对话' : '';
    const reason = rowAction === 'return' ? '执行对话，点击返回'
      : browseTarget ? '正在只读查看'
        : rowAction === 'browse' ? (archived ? '已归档，点击只读查看；不会恢复对话' : '点击只读查看；执行对话继续运行，不会切换')
          : archived ? '已归档，请先恢复对话' : viewed ? '当前对话' : lockReason;
    const statusText = status ? status.text : '空闲';
    const reminderText = !archived && conversation.reminderPending ? `提醒 ${inboxModel().formatDue(conversation.reminder.dueAt)}` : '';
    const countdown = !archived && Number.isInteger(conversation.settleInDays) ? `${conversation.settleInDays} 天后结束` : '';
    const label = `${conversation.title || '新对话'}，${defaultWorkdir ? `默认目录 ${directoryName}` : workspace.displayName}，${statusText}${conversation.hasDraft ? '，有未发送草稿' : ''}${countdown ? `，${countdown}` : ''}${reminderText ? `，${reminderText}` : ''}${updated ? `，更新于 ${updated}` : ''}${reason ? `，${reason}` : ''}`;
    button.setAttribute('aria-label', label);
    button.title = `${conversation.title || '新对话'}\n${workspace.workspaceRoot || workspace.displayName}\n${statusText}${updated ? ` · ${updated}` : ''}${reason ? `\n${reason}` : ''}`;
    if (status) { meta.textContent = reminderText ? `${status.text} · ${reminderText}` : status.text; meta.className = `conversation-state ${status.kind}`; }
    else if (reminderText) { meta.textContent = reminderText; meta.className = 'conversation-state snoozed'; }
    if (compact || archived) {
      title.appendChild(workspaceBadgeNode(badgeWorkspace));
      if (defaultWorkdir) {
        const directory = document.createElement('small');
        directory.textContent = `${directoryName} · `;
        title.appendChild(directory);
      }
      // A9-82（ADR-0404）：紧凑行的标题是弹性容器，文字单独包一层才能显示省略号。
      const titleText = document.createElement('span');
      titleText.className = 'conversation-title-text';
      titleText.textContent = conversation.title || '新对话';
      title.appendChild(titleText);
      button.appendChild(title);
      button.appendChild(meta);
    } else {
      const line = document.createElement('span');
      line.className = 'conversation-workspace';
      line.appendChild(workspaceBadgeNode(badgeWorkspace));
      const directory = document.createElement('span');
      directory.textContent = directoryName;
      line.appendChild(directory);
      title.textContent = conversation.title || '新对话';
      const flags = document.createElement('span');
      flags.className = 'conversation-flags';
      if (conversation.hasDraft && !viewed) {
        flags.className += ' draft';
        flags.title = '有未发送草稿';
        flags.textContent = '草稿';
      } else if (countdown) {
        flags.className += ' countdown';
        flags.title = `空闲满 7 天后自动移到“已结束”`;
        flags.textContent = countdown;
      }
      button.appendChild(line);
      button.appendChild(meta);
      button.appendChild(title);
      button.appendChild(flags);
    }
    button.addEventListener('click', (event) => {
      const pending = conversation.activity === 'needs_approval' || conversation.activity === 'needs_input';
      // A9-82（ADR-0405）：Ctrl+点击送进另一栏；该对话已在另一栏时普通单击改为切换焦点，不重复打开。
      if (!archived && !state.browse && splitRowShortcut(workspace.workspaceId, conversation.sessionId, Boolean(event && event.ctrlKey), pending)) return;
      // 旧 DOM 也按点击时的当前快照与浏览状态重新判定，不信任渲染时的结论。
      const action = browseRowAction(conversation, state.snapshot || snapshot, archived);
      if (action === 'return') { exitBrowse({ restoreFocus: true }); return; }
      if (action === 'browse') { openBrowse(conversation.sessionId); return; }
      if (action === 'locate') { requestLocate(workspace.workspaceId, conversation.sessionId); locatePendingCard(); return; }
      if (action !== 'switch' || archived) return;
      if (state.browse) exitBrowse({ restoreFocus: false });
      // A9-72（FR-03）：点待审批/待回答的行，切换后把页面定位到原卡片。
      if (pending) requestLocate(workspace.workspaceId, conversation.sessionId);
      if (conversation.isCurrent) void switchConversation(conversation.sessionId);
      else void activateWorkspace({ workspaceId: workspace.workspaceId, conversationId: conversation.sessionId });
    });
    item.appendChild(button);
    if (archived) {
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'conversation-restore';
      restore.textContent = '恢复';
      restore.disabled = Boolean(state.browse) || !(snapshot.conversationControls && snapshot.conversationControls.canSwitch);
      if (restore.disabled) {
        restore.title = state.browse ? '只读查看中不能恢复对话，返回执行对话后再操作'
          : `${controls.reason || '当前任务尚未结束'}，停止或完成后可恢复`;
        restore.setAttribute('aria-label', `恢复 ${conversation.title || '对话'}，${restore.title}`);
      }
      restore.addEventListener('click', () => { void restoreConversation(conversation.sessionId); });
      item.appendChild(restore);
    } else {
      appendConversationRowFeedback(item, conversation);
      appendConversationSplitButton(item, workspace.workspaceId, conversation);
      // A9-56：右键与 Shift+F10/菜单键都绑定在 <li> 上。禁用行（当前对话、锁定行）在 Chromium 108 不派发鼠标事件，
      // CSS 让禁用行按钮不接收指针，事件落到 <li>；提示文字同步到 <li>。
      if (button.disabled) {
        item.title = button.title;
        item.setAttribute('tabindex', '0');
        item.setAttribute('aria-label', label);
        item.setAttribute('aria-haspopup', 'menu');
        item.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu');
      }
      button.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu');
      item.addEventListener('contextmenu', (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        openRowMenu(conversation, rowMenuPoint(event, button));
      });
      item.addEventListener('keydown', (event) => {
        if (!event || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
        event.preventDefault();
        openRowMenu(conversation, rowMenuPoint(null, button));
      });
    }
    list.appendChild(item);
  }

  /** 行内只保留结束/恢复失败的中文原因；操作入口在右键菜单（A9-56，ADR-0324 替代 A9-54 悬停按钮）。 */
  function appendConversationRowFeedback(item, conversation) {
    item.className = 'conversation-item';
    const error = state.inboxActionError && state.inboxActionError.key === conversation.key ? state.inboxActionError.message : '';
    if (error) {
      const note = document.createElement('small');
      note.className = 'conversation-action-error';
      note.setAttribute('role', 'alert');
      note.textContent = error;
      item.appendChild(note);
    }
  }

  /**
   * A9-56（ADR-0324）：对话行右键菜单。菜单只记住被右键行的 workspaceId + conversationId（key），
   * 不先激活该行；每次列表重绘与每次点击都按当前快照重新解析该 key，目标离开驻留列表即关闭。
   * 置顶继续写 localStorage；结束/恢复继续走该行自己的 forScope，结束只给空闲的活跃行。
   */
  function rowMenuNodes() {
    const menu = el('conversation-row-menu');
    return menu ? { menu, pin: el('conversation-row-menu-pin'), lifecycle: el('conversation-row-menu-lifecycle'), note: el('conversation-row-menu-note'),
      split: el('conversation-row-menu-split'),
      remind: el('conversation-row-menu-remind'), wake: el('conversation-row-menu-wake'), clearRemind: el('conversation-row-menu-clear-remind'),
      panel: el('conversation-remind-panel'), customInput: el('conversation-remind-custom'), customApply: el('conversation-remind-apply'),
      panelError: el('conversation-remind-error'),
      presets: ['15m', '30m', '1h', 'tomorrow'].map((id) => el(`conversation-remind-${id}`)) } : null;
  }

  function rowMenuItem(key) {
    if (!state.snapshot || !key) return null;
    return classifyInbox(inboxConversations(state.snapshot)).find((item) => item.key === key) || null;
  }

  function rowMenuLifecycle(item) {
    if (!item || !item.scope) return null;
    if (item.bucket === 'settled') return { action: 'reopen', label: '恢复到活跃', reason: '' };
    if (item.bucket !== 'active' && item.bucket !== 'running') return null;
    if (item.activity !== 'idle') {
      const status = inboxStatus(item);
      return { action: 'settle', label: '结束对话', reason: `当前状态为“${status ? status.text : '未空闲'}”，暂不能结束对话。` };
    }
    return { action: 'settle', label: '结束对话', reason: '' };
  }

  function renderRowMenu(item) {
    const nodes = rowMenuNodes();
    if (!nodes || !item) return;
    const title = item.title || '新对话';
    nodes.menu.setAttribute('aria-label', `对话操作：${title}`);
    nodes.pin.textContent = item.pinned ? '取消置顶' : '置顶';
    nodes.pin.setAttribute('aria-label', `${nodes.pin.textContent}：${title}`);
    const lifecycle = rowMenuLifecycle(item);
    const busy = Boolean(state.inboxActionBusy);
    const reason = lifecycle ? lifecycle.reason || (busy ? '正在处理上一项对话操作，请稍候。' : '') : '';
    nodes.lifecycle.hidden = !lifecycle;
    if (lifecycle) {
      nodes.lifecycle.dataset.action = lifecycle.action;
      nodes.lifecycle.textContent = lifecycle.label;
      nodes.lifecycle.setAttribute('aria-label', `${lifecycle.label}：${title}${reason ? `，${reason}` : ''}`);
      nodes.lifecycle.setAttribute('aria-disabled', String(Boolean(reason)));
      nodes.lifecycle.title = reason;
    }
    nodes.note.textContent = reason;
    nodes.note.hidden = !reason;
    renderReminderMenu(nodes, item, title);
    renderRowMenuSplit(nodes, item, title);
    const focused = document.activeElement;
    if (focused === nodes.lifecycle && nodes.lifecycle.hidden) nodes.pin.focus();
  }

  /** A9-82（ADR-0405）：行菜单“在副屏打开”；焦点栏正开着的对话不能再送进另一栏。 */
  function renderRowMenuSplit(nodes, item, title) {
    if (!nodes.split) return;
    const split = state.split || {};
    const here = Boolean(split.rich && split.rich.key === item.key);
    const there = Boolean(split.open && split.other && split.other.key === item.key);
    nodes.split.hidden = !splitAvailable();
    nodes.split.textContent = there ? '切换到副屏' : '在副屏打开';
    nodes.split.setAttribute('aria-disabled', String(here));
    nodes.split.title = here ? '该对话已在焦点栏打开' : '';
    nodes.split.setAttribute('aria-label', `${nodes.split.textContent}：${title}${here ? '，该对话已在焦点栏打开' : ''}`);
  }

  /** A9-72（FR-05/06）：稍后提醒、改时间、取消、立即唤醒。已到期的记录只提供“清除”。 */
  function renderReminderMenu(nodes, item, title) {
    if (!nodes.remind) return;
    const pending = Boolean(item.reminderPending);
    const due = Boolean(item.reminderDue);
    const model = inboxModel();
    nodes.remind.textContent = pending ? `修改提醒时间（${model.formatDue(item.reminder.dueAt)}）` : '稍后提醒…';
    nodes.remind.setAttribute('aria-label', `${pending ? '修改提醒时间' : '稍后提醒'}：${title}`);
    nodes.remind.setAttribute('aria-expanded', String(Boolean(state.rowMenu && state.rowMenu.remindOpen)));
    nodes.wake.hidden = !pending;
    nodes.wake.textContent = '立即唤醒';
    nodes.wake.setAttribute('aria-label', `立即唤醒：${title}`);
    nodes.clearRemind.hidden = !(pending || due);
    nodes.clearRemind.dataset.action = due ? 'ack-remind' : 'cancel-remind';
    nodes.clearRemind.textContent = due ? '清除到期提醒' : '取消提醒';
    nodes.clearRemind.setAttribute('aria-label', `${nodes.clearRemind.textContent}：${title}`);
    const open = Boolean(state.rowMenu && state.rowMenu.remindOpen);
    nodes.panel.hidden = !open;
    if (open) {
      nodes.customInput.min = model.customMin(new Date());
      nodes.panelError.hidden = !state.rowMenu.remindError;
      nodes.panelError.textContent = state.rowMenu.remindError || '';
    }
  }

  /** 菜单内按顺序可聚焦的控件；提醒面板展开时包含其预设按钮和自定义时间。 */
  function rowMenuControls(nodes) {
    const items = [nodes.pin, nodes.remind, nodes.wake, nodes.clearRemind, nodes.lifecycle, nodes.split].filter((node) => node && !node.hidden);
    if (state.rowMenu && state.rowMenu.remindOpen && nodes.panel && !nodes.panel.hidden) {
      items.splice(items.indexOf(nodes.remind) + 1, 0, ...nodes.presets, nodes.customInput, nodes.customApply);
    }
    return items;
  }

  function rowMenuPoint(event, button) {
    if (event && (event.clientX || event.clientY)) return { x: event.clientX, y: event.clientY };
    const rect = button && typeof button.getBoundingClientRect === 'function' ? button.getBoundingClientRect() : null;
    return rect ? { x: rect.left + 16, y: rect.bottom - 4 } : { x: 8, y: 8 };
  }

  function ensureRowMenuListeners() {
    if (state.rowMenuBound) return;
    const nodes = rowMenuNodes();
    if (!nodes) return;
    state.rowMenuBound = true;
    nodes.pin.addEventListener('click', () => { void runRowMenuAction('pin'); });
    nodes.lifecycle.addEventListener('click', () => { void runRowMenuAction(nodes.lifecycle.dataset.action); });
    if (nodes.split) nodes.split.addEventListener('click', () => { void runRowMenuAction('split'); });
    if (nodes.remind) {
      nodes.remind.addEventListener('click', () => { void runRowMenuAction('remind'); });
      nodes.wake.addEventListener('click', () => { void runRowMenuAction('wake'); });
      nodes.clearRemind.addEventListener('click', () => { void runRowMenuAction(nodes.clearRemind.dataset.action); });
      ['15m', '30m', '1h', 'tomorrow'].forEach((id, index) => nodes.presets[index].addEventListener('click', () => { void runRowMenuAction(`set:${id}`); }));
      nodes.customApply.addEventListener('click', () => { void runRowMenuAction('set:custom'); });
      nodes.customInput.addEventListener('keydown', (event) => {
        if (event && event.key === 'Enter') { event.preventDefault(); void runRowMenuAction('set:custom'); }
      });
    }
    nodes.menu.addEventListener('keydown', handleRowMenuKey);
    // 键盘菜单键在焦点移入菜单后仍可能派发 contextmenu：菜单内不弹出其他菜单。
    nodes.menu.addEventListener('contextmenu', (event) => { if (event && typeof event.preventDefault === 'function') event.preventDefault(); });
    // 外点、任意滚动（捕获阶段）、窗口尺寸变化或失焦都关闭；右键另一行时先关闭再按新行打开。
    document.addEventListener('mousedown', (event) => {
      if (state.rowMenu && !nodes.menu.contains(event && event.target)) closeRowMenu(false);
    }, true);
    // 只看列表本身、其祖先或整页的滚动；运行中对话流的自动滚动不关闭菜单。
    document.addEventListener('scroll', (event) => {
      if (!state.rowMenu) return;
      const target = event && event.target;
      const list = el('conversation-list');
      if (!target || target === document || typeof target.contains !== 'function' || target.contains(list)) closeRowMenu(false);
    }, true);
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('resize', () => { if (state.rowMenu) closeRowMenu(false); });
      root.addEventListener('blur', () => { if (state.rowMenu) closeRowMenu(false); });
    }
  }

  function openRowMenu(conversation, point) {
    if (state.browse && browseBlocked('打开对话操作菜单')) return;
    const nodes = rowMenuNodes();
    if (!nodes || !conversation || !conversation.key) return;
    const item = state.snapshot ? rowMenuItem(conversation.key) : null;
    if (!item) { closeRowMenu(false); return; }
    ensureRowMenuListeners();
    if (typeof setConversationMenu === 'function' && el('conversation-more').getAttribute('aria-expanded') === 'true') setConversationMenu(false);
    state.rowMenu = { key: item.key, workspaceId: item.workspace.workspaceId, conversationId: item.sessionId };
    renderRowMenu(item);
    nodes.menu.hidden = false;
    // 视口内定位：靠近触发点，越过右/下边缘时向左/向上翻转，最少留 4px。
    const width = nodes.menu.offsetWidth || 180;
    const height = nodes.menu.offsetHeight || 76;
    const viewWidth = root.innerWidth || (document.documentElement && document.documentElement.clientWidth) || width + 8;
    const viewHeight = root.innerHeight || (document.documentElement && document.documentElement.clientHeight) || height + 8;
    const left = point.x + width > viewWidth - 4 ? Math.max(4, viewWidth - width - 4) : Math.max(4, point.x);
    const top = point.y + height > viewHeight - 4 ? Math.max(4, point.y - height) : Math.max(4, point.y);
    nodes.menu.style.left = `${Math.round(left)}px`;
    nodes.menu.style.top = `${Math.round(top)}px`;
    nodes.pin.focus();
  }

  function closeRowMenu(restoreFocus) {
    const nodes = rowMenuNodes();
    const target = state.rowMenu;
    state.rowMenu = null;
    if (nodes) nodes.menu.hidden = true;
    if (restoreFocus && target) restoreRowMenuFocus(target);
  }

  function findConversationRowButton(target) {
    const list = el('conversation-list');
    if (!list || !target) return null;
    for (const li of Array.from(list.children || [])) {
      const button = li.children && li.children[0];
      if (button && button.dataset && button.dataset.workspaceId === target.workspaceId && button.dataset.conversationId === target.conversationId) return button;
    }
    return null;
  }

  /** 列表刷新会替换行节点：按 key 找回按钮或禁用按钮所在的可聚焦行；目标消失才回到顶部入口。 */
  function restoreRowMenuFocus(target) {
    const button = findConversationRowButton(target);
    if (button && !button.disabled) { button.focus(); return; }
    const item = button && button.parentNode;
    if (item && item.getAttribute('tabindex') === '0') { item.focus(); return; }
    const more = el('conversation-more');
    if (more && typeof more.focus === 'function') more.focus();
  }

  function handleRowMenuKey(event) {
    const nodes = rowMenuNodes();
    if (!nodes || !state.rowMenu) return;
    const items = rowMenuControls(nodes);
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      closeRowMenu(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length].focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1].focus();
    }
  }

  /** 点击时按当前快照复核目标与状态；目标消失则关闭，状态已变则只刷新菜单、不调用后端。 */
  async function runRowMenuAction(kind) {
    const target = state.rowMenu;
    if (!target) return null;
    if (state.browse && browseBlocked('置顶、结束或恢复对话')) { closeRowMenu(false); return null; }
    const item = rowMenuItem(target.key);
    if (!item) { closeRowMenu(false); return null; }
    if (kind === 'pin') {
      closeRowMenu(false);
      togglePinnedConversation(item.sessionId);
      restoreRowMenuFocus(target);
      return null;
    }
    if (kind === 'remind') {
      state.rowMenu.remindOpen = !state.rowMenu.remindOpen;
      state.rowMenu.remindError = '';
      renderRowMenu(item);
      const nodes = rowMenuNodes();
      if (state.rowMenu.remindOpen && nodes) nodes.presets[0].focus();
      return null;
    }
    if (kind === 'split') {
      if (state.split.rich && state.split.rich.key === item.key) { renderRowMenu(item); return null; }
      closeRowMenu(false);
      return openInOtherPane({ workspaceId: item.workspace.workspaceId, conversationId: item.sessionId });
    }
    if (kind === 'wake' || kind === 'cancel-remind' || kind === 'ack-remind' || kind.indexOf('set:') === 0) {
      return runReminderMenuAction(kind, item, target);
    }
    const lifecycle = rowMenuLifecycle(item);
    if (!lifecycle || lifecycle.action !== kind || lifecycle.reason || state.inboxActionBusy) {
      renderRowMenu(item);
      return null;
    }
    closeRowMenu(false);
    const response = await runInboxAction(kind, item);
    restoreRowMenuFocus(target);
    // A9-75：结束后对话会收进默认折叠的“已结束”组；就地提示去向并提供一次撤销（恢复到活跃）。
    if (kind === 'settle' && response && response.ok === true && typeof showActionToast === 'function') {
      showActionToast(`已结束「${item.title || '新对话'}」，移到“已结束”`, '撤销', async () => {
        const undoResponse = await runInboxAction('reopen', item);
        if (!undoResponse || undoResponse.ok !== true) {
          if (state.inboxActionError && state.inboxActionError.message) showGlobalError(state.inboxActionError.message);
          else if (!state.browse) showGlobalError(inboxActionErrorText(undoResponse, '恢复到活跃'));
        }
        return undoResponse;
      });
    }
    return response;
  }

  function syncRowMenu(items) {
    if (!state.rowMenu) return;
    const item = items.find((candidate) => candidate.key === state.rowMenu.key);
    if (!item) { closeRowMenu(false); return; }
    renderRowMenu(item);
  }

  function matchesWorkspace(workspace, query) {
    return !query || String(workspace.displayName).toLocaleLowerCase().includes(query)
      || String(workspace.workspaceRoot).toLocaleLowerCase().includes(query);
  }

  function appendRecentClosedWorkspaces(list, focused) {
    const id = 'recent-closed';
    const query = state.searchQuery;
    const recent = (state.workspaceDirectory || []).filter((workspace) => workspace.opened === false && matchesWorkspace(workspace, query));
    if (!recent.length) return 0;
    const open = inboxOpenState(id, false);
    const head = document.createElement('li');
    head.className = 'conversation-group-head';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'conversation-group-toggle';
    toggle.dataset.inboxGroup = id;
    head.dataset.recentClosed = 'true';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.disabled = Boolean(query);
    toggle.appendChild(Object.assign(document.createElement('span'), { textContent: '最近关闭' }));
    toggle.appendChild(Object.assign(document.createElement('span'), { textContent: String(recent.length) }));
    toggle.addEventListener('click', () => {
      setInboxOpen(id, !open);
      renderConversationDirectory(state.snapshot);
    });
    head.appendChild(toggle);
    list.appendChild(head);
    if (focused?.dataset?.inboxGroup === id) toggle.focus();
    if (!open) return recent.length;
    const shown = query ? recent : recent.slice(0, 5);
    for (const workspace of shown) {
      const row = document.createElement('li');
      row.dataset.recentClosed = 'true';
      const reopen = document.createElement('button');
      const isDefault = workspace.workdir?.origin === 'auto';
      const kind = isDefault ? '默认目录对话' : '本地工作区';
      reopen.type = 'button';
      reopen.className = 'recent-closed-workspace';
      reopen.dataset.workspaceId = workspace.workspaceId;
      reopen.title = `重新打开${kind} · ${workspace.workspaceRoot}`;
      reopen.setAttribute('aria-label', `重新打开${kind} ${workspace.displayName}`);
      reopen.disabled = state.workspaceOperation === true;
      const name = document.createElement('span');
      name.className = 'recent-closed-name';
      name.appendChild(workspaceBadgeNode(isDefault ? { ...workspace, displayName: '默认' } : workspace));
      name.appendChild(Object.assign(document.createElement('strong'), { textContent: workspace.displayName }));
      reopen.appendChild(name);
      reopen.appendChild(Object.assign(document.createElement('small'), { textContent: isDefault ? '默认目录' : kind }));
      reopen.addEventListener('click', () => { void activateWorkspace({ workspaceId: workspace.workspaceId }); });
      row.appendChild(reopen);
      list.appendChild(row);
      if (focused?.classList?.contains('recent-closed-workspace') && focused.dataset.workspaceId === workspace.workspaceId) {
        (reopen.disabled ? toggle : reopen).focus();
      }
    }
    if (recent.length > shown.length) {
      const note = document.createElement('li');
      note.dataset.recentClosed = 'true';
      note.className = 'conversation-empty-note';
      note.textContent = `还有 ${recent.length - shown.length} 条，输入关键词搜索全部`;
      list.appendChild(note);
    }
    return recent.length;
  }

  function renderConversationDirectory(snapshot) {
    const activeList = el('conversation-list');
    const focused = document.activeElement;
    if (!snapshot) {
      // 起草默认目录对话时保留已有对话行，只更新最近关闭分组。
      if (state.defaultConversationPending) {
        Array.from(activeList.children).filter((row) => row.dataset.recentClosed).forEach((row) => row.remove());
      } else activeList.textContent = '';
      appendRecentClosedWorkspaces(activeList, focused);
      return;
    }
    const conversations = snapshot.conversations || [];
    const query = state.searchQuery;
    const controls = snapshot.conversationControls || { canSwitch: false, maxActive: 16 };
    const filter = state.inboxFilter && (snapshot.workspaces || []).some((item) => item.opened && item.workspaceId === state.inboxFilter)
      ? state.inboxFilter : null;
    state.inboxFilter = filter;
    const currentId = (snapshot.scope && snapshot.scope.workspaceId) || 'current';
    const now = Date.now();
    const all = classifyInbox(inboxConversations(snapshot), now);
    // A9-57：只读查看期间用户没有在看执行对话，不把它的完成记为已查看；返回后照常记录。
    if (!state.browse) syncInboxVisit(all);
    scheduleInboxSettleRedraw(all, now);
    const visible = all.filter((item) => (!filter || item.workspace.workspaceId === filter)
      && (!query || String(item.title).toLocaleLowerCase().includes(query) || String(item.workspace.displayName).toLocaleLowerCase().includes(query)));
    const byTime = (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    const pinned = visible.filter((item) => item.bucket === 'pinned').sort(byTime);
    const active = visible.filter((item) => item.bucket === 'active').sort((a, b) => inboxRank(a) - inboxRank(b) || byTime(a, b));
    const running = visible.filter((item) => item.bucket === 'running').sort(byTime);
    const snoozed = visible.filter((item) => item.bucket === 'snoozed')
      .sort((a, b) => String(a.reminder.dueAt).localeCompare(String(b.reminder.dueAt)));
    const settled = visible.filter((item) => item.bucket === 'settled').sort(byTime);
    const archived = (!filter || filter === currentId) ? conversations.filter((item) => item.state === 'archived'
      && (!query || String(item.title || '').toLocaleLowerCase().includes(query))) : [];
    const allActive = conversations.filter((item) => item.state === 'active');
    const archivedList = el('conversation-archive-list');
    // A9-57：轮询会重建行节点；焦点原在某行时，重建后回到同一身份的新行，不丢给页面。
    const inList = (list) => Boolean(focused && list && typeof list.contains === 'function' && list.contains(focused));
    const focusedRow = inList(activeList) || inList(archivedList)
      ? (focused.dataset && focused.dataset.conversationId ? focused
        : focused.children && focused.children[0] && focused.children[0].dataset ? focused.children[0] : null)
      : null;
    const focusedKey = focusedRow && focusedRow.dataset.conversationId
      ? { workspaceId: focusedRow.dataset.workspaceId, conversationId: focusedRow.dataset.conversationId } : null;
    activeList.textContent = '';
    archivedList.textContent = '';
    if (state.inboxView === 'workspace') appendWorkspaceGroups(activeList, visible, snapshot);
    else {
      appendConversationGroup(activeList, '置顶', pinned, snapshot, false);
      appendConversationGroup(activeList, '活跃', active, snapshot, false);
      appendConversationGroup(activeList, '运行中', running, snapshot, { id: 'running', defaultOpen: true });
      const nextDue = snoozed.length ? inboxModel().earliestDue(snoozed) : null;
      appendConversationGroup(activeList, '稍后提醒', snoozed, snapshot, { id: 'snoozed', defaultOpen: false,
        summary: nextDue ? `最近 ${inboxModel().formatDue(nextDue)}` : '' });
      appendConversationGroup(activeList, '已结束', settled, snapshot, true);
    }
    archived.forEach((item) => appendConversationRow(archivedList, { ...item, workspace: { workspaceId: currentId, displayName: pathName(snapshot.workspaceRoot), workdir: snapshot.workdir } }, snapshot, true));
    const recentClosedCount = appendRecentClosedWorkspaces(activeList, focused);
    if (query && visible.length === 0 && archived.length === 0 && recentClosedCount === 0) {
      const empty = document.createElement('li');
      empty.className = 'conversation-empty-note';
      empty.textContent = '没有匹配的对话。';
      activeList.appendChild(empty);
    }
    text('conversation-archive-count', archived.length);
    el('conversation-archive-section').hidden = archived.length === 0;
    el('conversation-new').disabled = !snapshot.scope && (!controls.canSwitch || allActive.length >= controls.maxActive);
    el('conversation-rename').disabled = !snapshot.activeConversationId;
    el('conversation-archive').disabled = !controls.canSwitch || !snapshot.activeConversationId;
    const pin = el('conversation-pin');
    if (pin) {
      pin.disabled = !snapshot.activeConversationId;
      pin.textContent = readPinnedConversations().has(snapshot.activeConversationId) ? '取消置顶' : '置顶当前对话';
    }
    renderInboxFilterChip(snapshot);
    syncRowMenu(all);
    // A9-75：数量只在接近上限时提示（此前常驻）；搜索结果数与锁定原因照常显示，空文本时整行收起。
    const nearLimit = allActive.length >= Math.max(1, controls.maxActive - 3);
    text('conversation-directory-note', query
      ? `找到 ${visible.length + archived.length} 个匹配的对话（含当前工作区已归档）${recentClosedCount ? `，${recentClosedCount} 条最近关闭` : ''}`
      : !controls.canSwitch
        ? `当前工作区已锁定：${controls.reason || '当前任务尚未结束'}`
        : nearLimit
          ? `当前工作区 ${allActive.length}/${controls.maxActive} 个未归档对话，接近上限；可归档不再需要的对话`
          : '');
    const current = conversations.find((item) => item.sessionId === snapshot.activeConversationId);
    if (current) text('workbench-title', current.title || '和工作区一起完成任务');
    if (focusedKey) focusDirectoryRow(focusedKey);
    if (state.browse) applyBrowseChrome();
  }

  /** 按工作区 + 对话身份在两张列表中找回行；禁用行回到可聚焦的 <li>。 */
  function focusDirectoryRow(target) {
    for (const listId of ['conversation-list', 'conversation-archive-list']) {
      const list = el(listId);
      for (const li of Array.from((list && list.children) || [])) {
        const button = li.children && li.children[0];
        if (!button || !button.dataset || button.dataset.conversationId !== target.conversationId
          || (target.workspaceId && button.dataset.workspaceId !== target.workspaceId)) continue;
        if (!button.disabled) { button.focus(); return true; }
        if (li.getAttribute && li.getAttribute('tabindex') === '0') { li.focus(); return true; }
        return false;
      }
    }
    return false;
  }

  function renderInboxFilterChip(snapshot) {
    const chip = el('conversation-filter-chip');
    if (!chip) return;
    const workspace = state.inboxFilter && (snapshot.workspaces || []).find((item) => item.workspaceId === state.inboxFilter);
    chip.hidden = !workspace;
    el('conversation-filter') && el('conversation-filter').classList.toggle('active', Boolean(workspace));
    chip.textContent = '';
    if (!workspace) return;
    const label = document.createElement('span');
    label.className = 'conversation-filter-label';
    label.textContent = '仅看';
    const name = document.createElement('span');
    name.className = 'conversation-filter-name';
    name.textContent = workspace.displayName;
    name.title = workspace.workspaceRoot;
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.setAttribute('aria-label', '显示全部工作区的对话');
    clear.className = 'ui-icon-button';
    clear.appendChild(Object.assign(document.createElement('i'), { className: 'ui-icon i-close' }));
    clear.addEventListener('click', () => { state.inboxFilter = null; renderConversationDirectory(state.snapshot); });
    chip.appendChild(label);
    chip.appendChild(workspaceBadgeNode(workspace));
    chip.appendChild(name);
    chip.appendChild(clear);
  }

  /**
   * A9-82（ADR-0403）：左栏“打开目录”（#workspace-select）始终可见，有工作区时用于打开另一个目录；
   * 顶栏工作区标签只在有真实工作区时显示，默认工作目录对话由目录菜单显示，避免重复。
   */
  function renderComposerWorkspace(snapshot) {
    const workspace = snapshot && snapshot.workspaceRoot;
    const card = el('workspace-select');
    if (card) {
      card.hidden = false;
      card.title = workspace ? `打开其他目录（当前：${workspace}）` : '打开本地目录作为工作区';
    }
    const label = el('workspace-label');
    if (label) label.hidden = !workspace || Boolean(snapshot && snapshot.workdir);
  }

  function hydrateDraft(snapshot) {
    if (!snapshot.activeConversationId || state.draftHydratedConversationId === snapshot.activeConversationId) return;
    state.draftHydratedConversationId = snapshot.activeConversationId;
    const draft = snapshot.draft || { text: '', persistence: 'memory' };
    el('task-prompt').value = draft.text || '';
    // A9-56：DPAPI 保护成功不再常驻提示；仅内存、恢复说明和失败仍显示。
    text('draft-status', draft.note || (draft.persistence === 'dpapi' ? '' : '草稿仅在当前进程保留。'));
    resizeComposer();
    void settleSteeringDraft();
  }

  function viewDraftKey() {
    const scope = state.snapshot && state.snapshot.scope;
    return scope && scope.workspaceId && state.activeConversationId === scope.conversationId
      ? `${scope.workspaceId}\n${scope.conversationId}` : null;
  }

  // Any user edit after sending, even retyping the same text, makes the draft a new version.
  function markSteeringDraftEdited() {
    const entry = state.steeringDrafts.get(viewDraftKey());
    if (entry) entry.edited = true;
  }

  /**
   * A9-77 P2-2: an accepted supplement consumes only the unedited draft it was
   * sent from, in its own workspace and conversation. Draft saves are scoped
   * to the active conversation, so a receipt that arrives elsewhere waits
   * until that conversation's draft is shown again. Read-only browsing keeps
   * the execution binding but must stay write-free (A9-57), so a receipt that
   * arrives then waits until browsing ends with the same execution scope.
   */
  async function settleSteeringDraft() {
    if (state.browse) return;
    const key = viewDraftKey();
    const entry = key && state.steeringDrafts.get(key);
    if (!entry || !entry.accepted || state.draftHydratedConversationId !== state.activeConversationId) return;
    const prompt = el('task-prompt');
    if (entry.edited || prompt.value !== entry.text) {
      state.steeringDrafts.delete(key);
      return;
    }
    if (state.draftTimer) { root.clearTimeout(state.draftTimer); state.draftTimer = null; }
    prompt.value = '';
    resizeComposer();
    syncComposer();
    const saved = await saveDraftNow();
    if (saved && saved.ok === true && state.steeringDrafts.get(key) === entry) state.steeringDrafts.delete(key);
  }

  function sortedConversationFacts() {
    return Array.from(state.conversationFacts.values()).sort((a, b) =>
      a.createdAt === b.createdAt ? (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0)
        : a.createdAt < b.createdAt ? -1 : 1);
  }

  function renderHistoryControl() {
    const stream = el('a9-task-stream');
    if (!stream) return;
    if (state.historyNote) state.historyNote.remove();
    state.historyNote = null;
    if (!state.historyError && !(state.conversationPage && state.conversationPage.hasMore)) return;
    const note = document.createElement('p');
    note.className = 'legacy-note';
    note.className += ' conversation-history-note';
    note.textContent = state.historyError || '首屏仅加载最近的对话；更早内容仍完整保存在本机。';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = state.historyLoading ? '正在加载…' : state.historyError ? '重试加载对话' : '加载更早对话';
    button.disabled = state.historyLoading;
    button.addEventListener('click', () => { void loadOlderConversation(); });
    note.appendChild(button);
    stream.insertBefore(note, stream.firstChild);
    state.historyNote = note;
  }

  async function loadOlderConversation() {
    if (state.historyLoading || !state.conversationPage || !state.conversationPage.nextBefore) return;
    const conversationId = state.activeConversationId;
    const before = state.conversationPage.nextBefore;
    const generation = state.historyGeneration;
    const isCurrent = () => state.activeConversationId === conversationId && state.historyGeneration === generation;
    const scroller = el('conversation');
    const anchorHeight = scroller.scrollHeight;
    const anchorTop = scroller.scrollTop;
    state.historyLoading = true;
    renderHistoryControl();
    try {
      const response = await a9.queryConversation({ conversationId, before, limit: 20 });
      if (!isCurrent()) return;
      if (!response || !response.ok || response.conversationId !== conversationId) throw new Error('对话加载失败，请重试。');
      for (const fact of response.facts) state.conversationFacts.set(fact.taskId, fact);
      state.conversationPage = { hasMore: response.hasMore, nextBefore: response.nextBefore };
      state.historyExpanded = true;
      state.historyError = '';
      state.snapshot = { ...state.snapshot, conversation: sortedConversationFacts() };
      state.conversationSignature = null;
      const follow = state.streamFollow;
      state.streamFollow = false;
      renderConversation(state.snapshot);
      // Moving existing nodes preserves details/focus state while inserting older facts in order.
      const stream = el('a9-task-stream');
      for (const fact of state.snapshot.conversation) {
        const block = state.streamDom.get(fact.taskId);
        if (block) stream.appendChild(block.root);
      }
      state.streamFollow = follow;
      scroller.scrollTop = anchorTop + scroller.scrollHeight - anchorHeight;
    } catch (error) {
      if (isCurrent()) state.historyError = '对话加载失败，请重试。';
    } finally {
      if (isCurrent()) {
        state.historyLoading = false;
        renderHistoryControl();
      }
    }
  }

  function syncCheckpointScope(snapshot) {
    const checkpointScope = `${snapshot.workspaceRoot || ''}\u0000${snapshot.activeConversationId || ''}`;
    if (state.checkpointScope !== checkpointScope) {
      cancelPendingUndo();
      state.checkpointScope = checkpointScope;
      state.checkpointGeneration += 1;
      state.reviewEpoch += 1;
      state.checkpointKnown.clear();
      state.checkpointVisible = 10;
      state.checkpointLoading = false;
      state.checkpointError = '';
      state.reviewCache.clear();
      state.reviewOpenTurn = null;
      state.reviewOpenFile = null;
      state.reviewConfirmation = null;
      state.turnUndoConfirm = null;
      state.reviewMessages.clear();
      state.summaryQueue = [];
      state.summaryQueued.clear();
    }
  }

  // ---- A9-72（FR-07～FR-09）：到期提醒、新待审批、新待回答共用一个通知入口 ----
  // 主进程只推送 id 和显示文本；这里显示不抢焦点的小弹窗，并提供「待处理」列表。
  // 弹窗关闭不丢记录：到期提醒保存在本机，待审批/待回答就在对话行上。
  const NOTICE_KIND_TEXT = Object.freeze({ reminder_due: '提醒到期', approval: '待审批', question: '待回答' });
  const NOTICE_TOAST_LIMIT = 3;
  const NOTICE_TOAST_MS = 15000;

  /** 待处理列表 = 已到期未处理的提醒（含未驻留的工作区） + 驻留工作区里待审批/待回答的对话。 */
  function noticeItems(snapshot) {
    if (!snapshot) return [];
    const opened = new Set((snapshot.workspaces || []).filter((item) => item.opened).map((item) => item.workspaceId));
    const items = (snapshot.dueReminders || []).map((due) => ({
      kind: 'reminder_due', workspaceId: due.workspaceId, conversationId: due.sessionId, reminderId: due.reminder.id,
      title: due.title || '新对话', workspaceName: due.displayName || '', dueAt: due.reminder.dueAt, resident: opened.has(due.workspaceId) }));
    for (const row of classifyInbox(inboxConversations(snapshot))) {
      if (row.activity !== 'needs_approval' && row.activity !== 'needs_input') continue;
      items.push({ kind: row.activity === 'needs_input' ? 'question' : 'approval', workspaceId: row.workspace.workspaceId,
        conversationId: row.sessionId, title: row.title, workspaceName: row.workspace.displayName || '', resident: true });
    }
    return items;
  }

  function renderNoticeEntry(snapshot) {
    const button = el('conversation-due');
    if (!button) return;
    const items = noticeItems(snapshot);
    state.noticeItems = items;
    button.hidden = items.length === 0;
    text('conversation-due-count', items.length ? String(items.length) : '');
    button.setAttribute('aria-label', items.length ? `待处理提醒，${items.length} 项` : '待处理提醒');
    if (!items.length && el('a9-due-panel') && !el('a9-due-panel').hidden) closeNoticePanel(false);
    else if (el('a9-due-panel') && !el('a9-due-panel').hidden) renderNoticePanel();
  }

  function noticeStatusText(item) {
    const base = NOTICE_KIND_TEXT[item.kind] || '待处理';
    return item.kind === 'reminder_due' && item.dueAt ? `${base} · ${inboxModel().formatDue(item.dueAt)}` : base;
  }

  function renderNoticePanel() {
    const list = el('a9-due-list');
    if (!list) return;
    list.textContent = '';
    const items = state.noticeItems || [];
    el('a9-due-empty').hidden = items.length > 0;
    for (const item of items) {
      const row = document.createElement('li');
      row.className = 'a9-due-item';
      const body = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = item.title;
      const meta = document.createElement('small');
      meta.textContent = `${item.workspaceName ? `${item.workspaceName} · ` : ''}${noticeStatusText(item)}`;
      body.appendChild(title);
      body.appendChild(meta);
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'a9-due-open';
      open.textContent = '打开对话';
      open.setAttribute('aria-label', `打开对话：${item.title}`);
      open.addEventListener('click', () => { void openNoticeItem(item); });
      row.appendChild(body);
      row.appendChild(open);
      if (splitAvailable()) {
        const split = document.createElement('button');
        split.type = 'button';
        split.className = 'a9-due-split';
        split.textContent = '在副屏查看';
        split.setAttribute('aria-label', `在副屏查看：${item.title}`);
        split.addEventListener('click', () => { void openNoticeItem(item, true); });
        row.appendChild(split);
      }
      if (item.kind === 'reminder_due' && item.resident) {
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'a9-due-dismiss';
        dismiss.textContent = '知道了';
        dismiss.setAttribute('aria-label', `清除到期提醒：${item.title}`);
        dismiss.addEventListener('click', () => {
          void acknowledgeDueReminder({ workspaceId: item.workspaceId, conversationId: item.conversationId }, item.reminderId)
            .then(() => refreshSnapshot());
        });
        row.appendChild(dismiss);
      }
      list.appendChild(row);
    }
  }

  function openNoticePanel() {
    const panel = el('a9-due-panel');
    if (!panel) return;
    renderNoticePanel();
    panel.hidden = false;
    el('conversation-due').setAttribute('aria-expanded', 'true');
    const first = panel.querySelector ? panel.querySelector('button:not(:disabled)') : null;
    if (first && typeof first.focus === 'function') first.focus();
  }

  function closeNoticePanel(restoreFocus) {
    const panel = el('a9-due-panel');
    if (!panel) return;
    panel.hidden = true;
    const button = el('conversation-due');
    if (button) { button.setAttribute('aria-expanded', 'false'); if (restoreFocus && !button.hidden) button.focus(); }
  }

  /**
   * 「打开对话」按通知里的工作区、会话身份直达。成功后才清除到期记录；
   * 打开失败时保留记录，并在全局错误条说明原因。
   */
  async function openNoticeItem(item, inOtherPane) {
    if (state.browse && browseBlocked('打开对话')) return null;
    if (item.kind !== 'reminder_due') requestLocate(item.workspaceId, item.conversationId);
    const response = inOtherPane
      ? await openInOtherPane({ workspaceId: item.workspaceId, conversationId: item.conversationId })
      : await activateWorkspace({ workspaceId: item.workspaceId, conversationId: item.conversationId });
    if (!response || response.ok !== true) {
      state.locateTarget = null;
      return response;
    }
    closeNoticePanel(false);
    if (item.kind === 'reminder_due') {
      await acknowledgeDueReminder({ workspaceId: item.workspaceId, conversationId: item.conversationId }, item.reminderId);
      await refreshSnapshot();
    }
    return response;
  }

  function dismissToast(node) {
    if (node && typeof node.remove === 'function') node.remove();
    state.toasts = (state.toasts || []).filter((entry) => entry !== node);
  }

  /** 不抢焦点：只插入 DOM，不调用 focus()，由屏幕阅读器通过 aria-live 播报。 */
  function showNoticeToast(items, total) {
    const host = el('a9-notice-toasts');
    if (!host || !items.length) return null;
    const toast = document.createElement('div');
    toast.className = 'a9-toast';
    toast.setAttribute('role', 'status');
    const body = document.createElement('div');
    const title = document.createElement('strong');
    const detail = document.createElement('small');
    const merged = total > 1;
    if (merged) {
      title.textContent = `${total} 条对话需要你处理`;
      detail.textContent = items.map((item) => NOTICE_KIND_TEXT[item.kind] || '待处理').filter((value, index, all) => all.indexOf(value) === index).join('、');
    } else {
      title.textContent = `${NOTICE_KIND_TEXT[items[0].kind] || '待处理'}：${items[0].title}`;
      detail.textContent = items[0].workspaceName || '';
    }
    body.appendChild(title);
    body.appendChild(detail);
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'a9-toast-open';
    action.textContent = merged ? '查看列表' : '打开对话';
    action.addEventListener('click', () => {
      dismissToast(toast);
      if (merged) openNoticePanel(); else void openNoticeItem(items[0]);
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'a9-toast-close';
    close.appendChild(Object.assign(document.createElement('i'), { className: 'ui-icon i-close' }));
    close.setAttribute('aria-label', '关闭通知');
    close.addEventListener('click', () => dismissToast(toast));
    toast.appendChild(body);
    toast.appendChild(action);
    // A9-82（ADR-0405）：单条提醒气泡可直接在副屏查看，主屏不动。
    if (!merged && splitAvailable()) {
      const split = document.createElement('button');
      split.type = 'button';
      split.className = 'a9-toast-split';
      split.textContent = '在副屏查看';
      split.setAttribute('aria-label', `在副屏查看：${items[0].title}`);
      split.addEventListener('click', () => {
        dismissToast(toast);
        void openNoticeItem(items[0], true);
      });
      toast.appendChild(split);
    }
    toast.appendChild(close);
    host.appendChild(toast);
    state.toasts = [...(state.toasts || []), toast];
    while (state.toasts.length > NOTICE_TOAST_LIMIT) dismissToast(state.toasts[0]);
    root.setTimeout(() => dismissToast(toast), NOTICE_TOAST_MS);
    return toast;
  }

  /**
   * A9-75：可逆的对话操作（归档、结束）完成后给出不抢焦点的结果提示，并提供一次“撤销”。
   * 与通知共用同一区域与上限；撤销按原对话身份调用既有反向操作，失败照常显示原因。
   */
  const ACTION_TOAST_MS = 10000;
  function showActionToast(message, undoLabel, undo) {
    const host = el('a9-notice-toasts');
    if (!host) return null;
    const toast = document.createElement('div');
    toast.className = 'a9-toast action';
    toast.setAttribute('role', 'status');
    const body = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = message;
    body.appendChild(title);
    toast.appendChild(body);
    if (undoLabel && typeof undo === 'function') {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'a9-toast-open';
      action.textContent = undoLabel;
      action.addEventListener('click', () => { dismissToast(toast); void undo(); });
      toast.appendChild(action);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'a9-toast-close';
    close.appendChild(Object.assign(document.createElement('i'), { className: 'ui-icon i-close' }));
    close.setAttribute('aria-label', '关闭提示');
    close.addEventListener('click', () => dismissToast(toast));
    toast.appendChild(close);
    host.appendChild(toast);
    state.toasts = [...(state.toasts || []), toast];
    while (state.toasts.length > NOTICE_TOAST_LIMIT) dismissToast(state.toasts[0]);
    root.setTimeout(() => dismissToast(toast), ACTION_TOAST_MS);
    return toast;
  }

  /** 主进程推送：toast 显示小弹窗，open-due-list 打开待处理列表（托盘气泡点击）。 */
  function handleA9Notification(message) {
    if (!message || message.schemaVersion !== 1) return null;
    if (message.type === 'open-due-list') {
      openNoticePanel();
      if (typeof refreshSnapshot === 'function') void refreshSnapshot();
      return 'panel';
    }
    if (message.type !== 'toast' || !Array.isArray(message.items)) return null;
    const scope = state.snapshot && state.snapshot.scope;
    // 正在查看的对话出现的新审批/问询已经在屏幕上，不再弹窗；到期提醒始终提示。
    const items = message.items.filter((item) => item && typeof item === 'object' && typeof item.title === 'string'
      && !(item.kind !== 'reminder_due' && !state.browse && scope && scope.workspaceId === item.workspaceId
        && state.activeConversationId === item.conversationId));
    if (!items.length) return null;
    // 空闲时轮询已停止：主进程推送到期或后台待办后立即刷新一次，保持左栏分组与待处理计数同步。
    if (typeof refreshSnapshot === 'function') void refreshSnapshot();
    // 总数与可见条目一致：渲染层过滤掉的条目不计入；主进程只带前 20 条时，其余仍计入总数。
    const filtered = message.items.length - items.length;
    const total = Number.isSafeInteger(message.total) && message.total - filtered >= items.length ? message.total - filtered : items.length;
    return showNoticeToast(items, total);
  }

  function renderSnapshot(snapshot) {
    // A9-57：执行对话或工作区真实变化即退出浏览；旧浏览代次的迟到回复随之失效。
    if (state.browse && !browseScopeMatches(state.browse, snapshot)) exitBrowse({ rerender: false });
    syncCheckpointScope(snapshot);
    state.activeConversationId = snapshot.activeConversationId || null;
    resolveSplitFocus(snapshot);
    retryUnreleasedAttachments(snapshot.scope);
    if (state.renderedConversationId !== state.activeConversationId) {
      state.renderedConversationId = state.activeConversationId;
      setFieldError('a9-turn-error', '');
      setFieldError('a9-approval-error', '');
      resetConversationEvents();
    }
    if (snapshot.conversationPage) {
      for (const fact of snapshot.conversation || []) state.conversationFacts.set(fact.taskId, fact);
      if (!state.historyExpanded) state.conversationPage = snapshot.conversationPage;
      snapshot = { ...snapshot, conversation: sortedConversationFacts() };
    }
    state.snapshot = snapshot;
    if (typeof syncLocalPreviewScope === 'function') syncLocalPreviewScope();
    if (snapshot.workspaces) { state.workspaceDirectory = snapshot.workspaces; renderWorkspaceDirectory(); }
    const surface = el('a9-surface');
    surface.hidden = false;
    surface.dataset.a9Status = snapshot.status || 'unknown';
    const ready = snapshot.status === 'ready';
    const workspace = snapshot.workspaceRoot || '';
    if (state.gitWorkspace !== workspace) {
      if (state.gitWorkspace !== null) {
        state.explorerRequest += 1;
        if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('workspace-refresh'), false);
      }
      state.gitWorkspace = workspace;
      state.gitRequest += 1;
      if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('a9-git-refresh'), false);
      text('a9-git-status', workspace ? '正在读取 Git 状态…' : '打开工作区后自动显示 Git 状态。');
      state.inspectorLoadedFor = Object.create(null);
      // 工作区变化后，正在显示的检查器页自动重新读取，不需要用户点刷新。
      root.setTimeout(() => { autoLoadInspector(currentInspectorTab()); }, 0);
    }
    text('workspace-name', workspace ? pathName(workspace) : '选择本地工作区');
    text('workspace-path', workspace || '尚未选择');
    text('workspace-label', workspace ? pathName(workspace) : '未连接工作区');
    el('workspace-label').title = workspace;
    el('task-prompt').setAttribute('aria-description', workspace ? `执行目录：${workspace}` : '尚未选择工作区');
    renderComposerWorkspace(snapshot);
    renderWorkdir(snapshot);
    text('a9-workspace-value', workspace || '-');
    text('a9-mode-value', modeLabel(snapshot.mode));
    const shell = snapshot.shell || {};
    const shellName = shellDisplayName(shell.kind);
    text('a9-shell-value', shell.available === false
      ? '设置无效（已暂停运行命令）'
      : `${shellName}${shell.version ? ` ${shell.version}` : ''}${shell.source === 'automatic' ? '（自动识别）' : ''}`);
    const envKeysText = Array.isArray(shell.envKeys) && shell.envKeys.length > 0 ? `；额外环境变量：${shell.envKeys.join(', ')}` : '';
    text('a9-shell-settings-state', shell.source === 'workspace_explicit'
      ? `当前使用：${shellName} · ${shell.path}${envKeysText}`
      : shell.source === 'invalid_saved_setting'
        ? '已保存的命令行设置无效，已暂停运行命令。请改回「自动识别」或重新选择程序。'
        : `已自动识别为 ${shellName === '-' ? 'PowerShell 5.1 / CMD' : `${shellName}${shell.version ? ` ${shell.version}` : ''}`}，无需设置${envKeysText}。`);
    text('a9-shell-summary', shell.source === 'workspace_explicit' ? shellName : shell.source === 'invalid_saved_setting' ? '需要处理' : '自动识别');
    if (shell.source === 'workspace_explicit') {
      el('a9-shell-kind').value = shell.kind;
      el('a9-shell-path').value = shell.path || '';
      el('a9-shell-version').value = shell.version || '';
    } else if (shell.source === 'automatic') {
      el('a9-shell-kind').value = 'automatic';
      el('a9-shell-path').value = '';
      el('a9-shell-version').value = '';
    }
    syncShellExplicitFields();
    const provider = snapshot.provider || {};
    state.globalProvider = null;
    const permission = permissionPresentation(snapshot);
    renderSetupGuide(snapshot, permission);
    renderProviderSettings(provider, snapshot.contextWindow && snapshot.contextWindow.budgetChars, true);
    renderSettingsWorkspace(snapshot);
    text('a9-lock-value', snapshot.lock ? (snapshot.lock.held ? '本窗口可写入' : `${snapshot.lock.holder || '其他窗口'}正在写入`) : '-');
    text('a9-agent-value', AGENT_STATUS_LABELS[snapshot.agentStatus || 'idle'] || '准备就绪');
    const runtimeStatus = el('runtime-status');
    runtimeStatus.className = `connection ${ready ? 'ready' : 'failed'}`;
    runtimeStatus.innerHTML = '<i aria-hidden="true"></i>';
    runtimeStatus.appendChild(document.createTextNode(ready ? '准备就绪' : '运行环境受限'));
    runtimeStatus.hidden = ready; // A9-19 L02：就绪时不占头部，受限时保留并配合错误条。
    const runtimeError = ready ? '' : runtimeDiagnostic(snapshot);
    setFieldError('a9-runtime-error', runtimeError);
    // 给出下一步而不是只给错误码；原始诊断码仍保留在行尾，便于反馈给管理员。
    if (!ready) showGlobalError(`运行环境暂时不可用，请打开诊断查看原因，或重新启动应用。（诊断信息：${runtimeDiagnostic(snapshot)}）`, '打开诊断', () => openDrawer('diagnostics-drawer'));
    const modeButton = el('a9-mode-open');
    modeButton.hidden = !ready || !workspace;
    modeButton.disabled = !ready || !workspace;
    modeButton.textContent = `权限：${permission.label}`;
    modeButton.title = permission.consequence + permission.changeHint;
    modeButton.dataset.auto = permission.auto ? 'true' : 'false';
    // ADR-0401：可写模式用警示色提示后果；只读保持平静色。内部模式值只作样式钩子，不显示。
    modeButton.dataset.mode = SUPPORTED_MODES.has(snapshot.mode) ? snapshot.mode : '';
    renderManagedProcesses(snapshot);
    renderTemplateSamples(snapshot);
    renderOfficeSkills(snapshot);
    if (typeof renderKnowledgeAvailability === 'function') renderKnowledgeAvailability(snapshot);
    renderApproval(snapshot);
    renderHandover(snapshot);
    renderQuestion(snapshot);
    state.running = root.win7AgentStatus.isActive(snapshot.agentStatus);
    const preview = snapshot.liveModelPreview;
    state.liveModelPreview = preview && preview.turnId && typeof preview.text === 'string' ? preview : null;
    if (state.liveModelPreview) state.lastEventAt = Date.now();
    state.liveGeneration = snapshot.liveGeneration && typeof snapshot.liveGeneration === 'object' ? snapshot.liveGeneration : null;
    ingestTimelineEvents(snapshot.timeline);
    renderTimeline();
    renderCheckpoints(snapshot);
    renderConversationDirectory(snapshot);
    renderConversation(snapshot);
    renderHistoryControl();
    hydrateDraft(snapshot);
    const context = snapshot.contextWindow || {};
    const contextNote = el('context-window-note');
    contextNote.hidden = !context.note;
    contextNote.textContent = context.note || '';
    configureModeDialog(snapshot, false);
    const active = root.win7AgentStatus.isActive(snapshot.agentStatus);
    const managedActive = activeManagedProcesses(snapshot).length;
    state.running = active;
    if (snapshot.pendingHandover) setTaskState('等待人工接管', 'running', '浏览器自动操作已暂停。');
    else if (snapshot.pendingQuestion || snapshot.agentStatus === 'needs_input') setTaskState('等待回答', 'running', '任务已暂停；回答只补充信息，不批准操作。');
    else if (snapshot.pendingApproval || snapshot.agentStatus === 'needs_approval') setTaskState('等待批准', 'running', '操作已暂停，等待你的决定。');
    else if (active) setTaskState(snapshot.agentStatus === 'cancelling' ? '正在停止' : '运行中', 'running');
    else if (root.win7AgentStatus.isFailure(snapshot.agentStatus)) setTaskState('失败', 'failed');
    else if (managedActive > 0) setTaskState(`后台运行 ${managedActive}`, 'running', '后台进程可以用下方的「停止」按钮结束。');
    else setTaskState('准备就绪', 'idle');
    syncComposer();
    syncLiveRate();
    renderContextMeter(snapshot);
    renderSplit();
    if (state.browse) {
      applyBrowseChrome();
      renderBrowseExecution(snapshot);
    }
    renderNoticeEntry(snapshot);
    locatePendingCard(snapshot);
  }

  /**
   * 设置抽屉的模型连接页与顶栏模型状态。ADR-0414：未打开工作区时用 a9.snapshot.get 随 A9_WORKSPACE_REQUIRED
   * 返回的全局模型设置渲染（workspaceOpen=false），表单、密钥保存状态与最近一次测试结果与工作区内一致。
   */
  function renderProviderSettings(provider, budgetFallback, workspaceOpen) {
    const modelPicker = el('a9-quick-model');
    const quickModels = Array.isArray(provider.quickModels) ? provider.quickModels : [];
    if (modelPicker) {
      // 输入栏快捷模型只在有执行对话时可用；未打开工作区时由设置抽屉修改模型。
      modelPicker.hidden = !workspaceOpen || !provider.configured || quickModels.length < 2;
      const signature = JSON.stringify(quickModels);
      if (modelPicker.dataset.options !== signature) {
        modelPicker.textContent = '';
        for (const id of quickModels) {
          const option = document.createElement('option');
          option.value = id;
          option.textContent = id;
          modelPicker.appendChild(option);
        }
        modelPicker.dataset.options = signature;
      }
      if (!state.quickModelSwitch) modelPicker.value = provider.model || '';
    }
    const promptInput = el('task-prompt');
    if (promptInput) promptInput.maxLength = Number.isSafeInteger(provider.composerMaxChars) ? provider.composerMaxChars : 128000;
    text('a9-provider-value', provider.configured ? `${provider.model} · ${provider.baseUrl}` : '未配置');
    // A9-19 L02：Provider 分类属于诊断信息；探测通过时头部不再显示，异常时显示可操作的中文提示。
    const providerHealthy = provider.configured && provider.probe && provider.probe.classification === 'tool_calling';
    el('a9-provider-open').hidden = Boolean(providerHealthy);
    // 顶栏胶囊只在真实异常时用琥珀点；未配置属于“尚未设置”，用中性色，
    // 避免与“检查中”并列时出现两个琥珀点、读起来像两处故障。
    el('a9-provider-open').dataset.tone = provider.configured ? 'error' : 'unset';
    const probeClass = provider.probe && provider.probe.classification;
    text('a9-provider-chip', !provider.configured ? '模型未配置'
      : probeClass ? `模型不可用：${probeLabel(probeClass)}` : '模型待检测');
    // 只在已配置时显示状态行；未配置、未检测时不显示“未探测”这类占位。
    setHidden('a9-provider-status', !provider.configured);
    const apiKey = provider.apiKey || {};
    let keyState = '密钥：未提供';
    if (apiKey.available) keyState = apiKey.remembered ? '密钥：已在本机加密保存' : '密钥：仅本次运行有效（未保存）';
    else if (apiKey.source === 'dpapi') keyState = '凭据：已在本机加密保存';
    else if (apiKey.remembered) keyState = '密钥：已保存的凭据不可用，请重新输入后保存';
    text('a9-provider-key-state', provider.configured ? keyState : '');
    // a9-provider-probe-state 是隐藏的机器可读值（自动化与诊断使用）；界面只显示中文标签。
    text('a9-provider-probe-state', provider.probe ? provider.probe.classification : '');
    text('a9-provider-probe-label', provider.probe ? `连接：${probeLabel(provider.probe.classification)}` : '');
    text('a9-provider-probe-hint', providerProbeHint(provider));
    const probeGuidance = provider.probe && provider.probe.guidance;
    setFieldError('a9-provider-diagnostics', provider.diagnostics
      ? `模型设置需要检查：${provider.diagnostics.detail || '请核对服务地址、模型和密钥后点「保存并连接」。'}（${provider.diagnostics.code || 'A9_PROVIDER_DIAGNOSTICS'}）`
      : probeGuidance && typeof probeGuidance.title === 'string' && typeof probeGuidance.advice === 'string'
        ? `${probeGuidance.title}。下一步：${probeGuidance.advice}` : '');
    const providerHydratedSignature = JSON.stringify({
      configured: provider.configured === true,
      baseUrl: provider.baseUrl || '',
      model: provider.model || '',
      quickModels,
      contextBudgetChars: provider.contextBudgetChars || budgetFallback || 400000,
      composerMaxChars: provider.composerMaxChars || 128000,
      contextWindowTokens: provider.contextWindowTokens || null,
      requestTimeoutMs: provider.requestTimeoutMs || null,
      idleTimeoutMs: provider.idleTimeoutMs || null,
      thinkingEnabled: provider.thinkingEnabled ?? null,
      reasoningEffort: provider.reasoningEffort || '',
      imageInputEnabled: provider.imageInputEnabled === true,
      remembered: Boolean(provider.apiKey && provider.apiKey.remembered),
      caBundle: provider.caBundle || '',
      customHeaderNames: provider.customHeaderNames || [],
      customHeaderValuesAvailable: provider.customHeaderValuesAvailable === true,
      proxy: provider.proxy || null,
    });
    if (state.providerHydratedSignature !== providerHydratedSignature) {
      el('a9-provider-url').value = provider.baseUrl || '';
      el('a9-provider-model').value = provider.model || '';
      if (el('a9-provider-quick-models')) el('a9-provider-quick-models').value = quickModels.filter(id => id !== provider.model).join('\n');
      el('a9-provider-budget').value = String(provider.contextBudgetChars || budgetFallback || 400000);
      el('a9-provider-composer-max').value = String(provider.composerMaxChars || 128000);
      el('a9-provider-window').value = provider.contextWindowTokens ? String(provider.contextWindowTokens) : '';
      el('a9-provider-request-timeout').value = provider.requestTimeoutMs ? String(Math.round(provider.requestTimeoutMs / 1000)) : '';
      el('a9-provider-idle-timeout').value = provider.idleTimeoutMs ? String(Math.round(provider.idleTimeoutMs / 1000)) : '';
      el('a9-provider-thinking').value = provider.thinkingEnabled === undefined
        ? 'auto'
        : provider.thinkingEnabled ? 'enabled' : 'disabled';
      el('a9-provider-effort').value = provider.reasoningEffort || 'auto';
      const imagesMode = el('a9-provider-images-mode');
      if (imagesMode) {
        const visionDefault = modelSupportsVision(provider.model);
        imagesMode.value = !provider.configured || (provider.imageInputEnabled === true) === visionDefault
          ? 'auto' : provider.imageInputEnabled === true ? 'on' : 'off';
      }
      syncVisionNote();
      el('a9-provider-remember').checked = Boolean(provider.apiKey && provider.apiKey.remembered);
      el('a9-provider-ca').value = provider.caBundle || '';
      el('a9-provider-header-name').value = (provider.customHeaderNames || [])[0] || '';
      el('a9-provider-header-value').value = '';
      el('a9-provider-proxy-host').value = provider.proxy && provider.proxy.host ? provider.proxy.host : '';
      el('a9-provider-proxy-port').value = provider.proxy && provider.proxy.port ? String(provider.proxy.port) : '';
      state.providerHydratedSignature = providerHydratedSignature;
      state.savedProviderFields = providerFormSignature();
      state.providerRevision += 1;
    }
  }

  async function refreshSnapshot(isCurrent = () => true) {
    if (!a9 || state.snapshotPollingClosed) return null;
    const generation = state.snapshotGeneration;
    const isFresh = () => !state.snapshotPollingClosed && generation === state.snapshotGeneration && isCurrent();
    // Explicit actions need facts read after the action. While a read is pending,
    // coalesce those callers into one fresh follow-up; timer ticks never queue.
    if (state.snapshotRequest) {
      const pending = state.snapshotRequest;
      if (!pending.next || pending.next.generation !== generation) {
        pending.next = {
          generation,
          promise: pending.promise.then(() => isFresh() ? refreshSnapshot(isCurrent) : null),
        };
      }
      const result = await pending.next.promise;
      return isFresh() ? result : null;
    }
    const request = { generation, promise: null };
    request.promise = Promise.resolve().then(async () => {
      try {
        const response = await a9.snapshot();
        if (!isFresh()) return null;
        if (state.defaultConversationPending) {
          if (response?.ok && response.snapshot.workspaces) state.workspaceDirectory = response.snapshot.workspaces;
          return null;
        }
        if (!response || response.ok !== true) {
          const code = response && response.error && response.error.code;
          if (code === 'A9_WORKSPACE_REQUIRED') {
            if (state.browse) exitBrowse({ rerender: false });
            if (typeof closeLocalPreview === 'function') closeLocalPreview();
            state.snapshot = null;
            state.activeConversationId = null;
            state.renderedConversationId = null;
            state.running = false;
            state.localRequest = null;
            state.explorerSessionId = null;
            state.explorerRequest += 1;
            if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('workspace-refresh'), false);
            state.draftHydratedConversationId = null;
            stopLiveTracking();
            resetConversationEvents();
            closeDialog(el('a9-mode-dialog'));
            text('workspace-name', '选择本地工作区');
            text('workspace-path', '尚未选择');
            text('workspace-label', '未连接工作区');
            renderComposerWorkspace(null);
            renderWorkdir(null);
            text('task-prompt', '');
            el('task-prompt').value = '';
            el('a9-empty-state').hidden = false;
            renderSetupGuide(null);
            el('a9-mode-open').hidden = true;
            el('a9-approval-card').hidden = true;
            if (el('a9-template-samples')) el('a9-template-samples').hidden = true;
            el('a9-question-host').hidden = true;
            if (el('a9-handover')) el('a9-handover').hidden = true;
            el('a9-managed-processes').hidden = true;
            el('viewer-panel').hidden = true;
            el('workspace-tree').replaceChildren();
            el('conversation-list').replaceChildren();
            el('conversation-archive-section').hidden = true;
            el('conversation-new').disabled = false;
            text('conversation-directory-note', '还没有打开工作区。点上方「新建对话」（Ctrl+N）或「打开目录」开始。');
            setTaskState('准备就绪', 'idle', '选择一个工作区开始。');
            // ADR-0414：没有工作区也显示已保存的全局模型设置、密钥保存方式与最近一次测试结果。
            state.globalProvider = response.provider && typeof response.provider === 'object' ? response.provider : null;
            renderProviderSettings(state.globalProvider || {}, null, false);
            renderSettingsWorkspace(null);
            renderOfficeSkills(null);
            if (typeof renderKnowledgeAvailability === 'function') renderKnowledgeAvailability(null);
            if (typeof a9.listWorkspaces === 'function') {
              const directory = await a9.listWorkspaces();
              if (!isFresh()) return null;
              if (directory?.ok) state.workspaceDirectory = directory.workspaces;
            }
            renderWorkspaceDirectory();
            const surface = el('a9-surface');
            surface.hidden = false;
            surface.dataset.a9Status = 'workspace_required';
            text('runtime-status', '等待选择工作区');
            syncComposer();
            return null;
          }
          showSnapshotError(response);
          return null;
        }
        clearGlobalError();
        renderSnapshot(response.snapshot);
        return response.snapshot;
      } catch (error) {
        if (isFresh()) showSnapshotError(error);
        return null;
      }
    }).finally(() => {
      if (state.snapshotRequest === request) state.snapshotRequest = null;
      syncSnapshotPolling();
    });
    state.snapshotRequest = request;
    return request.promise;
  }

  function showSnapshotError(error) {
    const message = runtimeDiagnostic({ diagnostics: {
      code: 'A9_SNAPSHOT_REFRESH_FAILED', detail: errorMessage(error, '无法读取运行状态。'),
    } });
    showGlobalError(`暂时无法读取当前状态，可以点「重试」再试一次。（${message}）`, '重试', () => { void refreshSnapshot(); });
  }

  async function saveDraftNow() {
    if (state.browse) return null;
    if (state.defaultConversationPending) return null;
    if (!a9 || !state.activeConversationId) return null;
    if (state.draftTimer) {
      root.clearTimeout(state.draftTimer);
      state.draftTimer = null;
    }
    const conversationId = state.activeConversationId;
    const draftText = el('task-prompt').value;
    const isCurrent = () => state.activeConversationId === conversationId && el('task-prompt').value === draftText;
    try {
      const response = await a9.saveDraft(draftText);
      if (isCurrent()) {
        el('draft-status').dataset.tone = !response || response.ok !== true ? 'error' : 'info';
        if (!response || response.ok !== true) {
          const reason = response && response.error && response.error.message ? `：${response.error.message}` : '，当前输入仍保留，请稍后重试。';
          text('draft-status', `草稿保存失败${reason}`);
        } else if (response.note) text('draft-status', response.note);
        else if (response.persistence === 'dpapi') text('draft-status', '');
        else if (response.persistence === 'memory') text('draft-status', '草稿仅在当前进程保留。');
      }
      return response;
    } catch (_error) {
      if (isCurrent()) {
        el('draft-status').dataset.tone = 'error';
        text('draft-status', '草稿保存失败，当前输入仍保留，请稍后重试。');
      }
      return { ok: false };
    }
  }

  function scheduleDraftSave() {
    if (state.browse) return;
    if (state.defaultConversationPending) return;
    if (state.draftTimer) root.clearTimeout(state.draftTimer);
    text('draft-status', '正在保存当前对话草稿…');
    el('draft-status').dataset.tone = 'info';
    state.draftTimer = root.setTimeout(() => { void saveDraftNow(); }, 450);
  }

  /** 默认目录新对话在首条消息前没有对话可存草稿：输入框有内容时离开会丢字，返回提示；否则返回空串。 */
  function unsentDefaultDraft() {
    return state.defaultConversationPending && String(el('task-prompt').value || '').trim()
      ? '新对话还没有发送：请先发送，或清空输入框后再切换。' : '';
  }

  async function runConversationOperation(operation) {
    if (state.browse && browseBlocked('切换、新建、归档或恢复对话')) return null;
    if (state.workspaceOperation) return null;
    captureSplitRich();
    state.workspaceOperation = true;
    state.snapshotGeneration += 1;
    state.snapshotPollingPauses += 1;
    syncSnapshotPolling();
    cancelPendingUndo();
    clearGlobalError();
    try {
      const saved = await saveDraftNow();
      // 保存失败就不切换：切换后输入框会换成目标对话的草稿，本次输入只剩上次保存成功的版本。
      if (saved && saved.ok !== true) {
        const message = '草稿保存失败，当前输入仍保留；请稍后重试，保存成功后再切换。';
        showGlobalError(message);
        return { ok: false, error: { code: 'A9_DRAFT_SAVE_FAILED', message } };
      }
      const response = await operation();
      if (!response || response.ok !== true) {
        showGlobalError(errorMessage(response, '对话操作失败。'), '刷新状态', () => { void refreshSnapshot(); });
        return response;
      }
      state.conversationSignature = null;
      state.draftHydratedConversationId = null;
      state.localRequest = null;
      await refreshSnapshot();
      await loadConversationEvents();
      state.inspectorLoadedFor = Object.create(null);
      autoLoadInspector(currentInspectorTab(), false);
      dismissNavigationDrawer();
      return response;
    } catch (error) {
      showGlobalError(errorMessage(error, '对话操作失败。'), '刷新状态', () => { void refreshSnapshot(); });
      return null;
    } finally {
      state.workspaceOperation = false;
      state.snapshotPollingPauses -= 1;
      syncSnapshotPolling();
    }
  }

  /** A9-19 L05：重命名/归档收进“更多”菜单，释放左栏常驻行；键盘可达，aria 与可见状态同步。 */
  function setConversationMenu(open) {
    const menu = el('conversation-current-actions');
    const toggle = el('conversation-more');
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      const first = menu.querySelector('button:not(:disabled)');
      if (first) first.focus();
    }
  }

  function workspaceSummary(workspace) {
    const isCurrent = state.snapshot && state.snapshot.scope && state.snapshot.scope.workspaceId === workspace.workspaceId;
    const items = isCurrent ? classifyInbox(inboxConversations(state.snapshot)).filter((item) => item.isCurrent)
      : (workspace.conversations || []).map((item) => ({ activity: inboxActivity(item.activity) }));
    const attention = items.filter((item) => inboxRank(item) <= 1).length;
    const running = items.filter((item) => item.activity === 'running' || item.activity === 'cancelling').length;
    return { attention, running };
  }

  function pickerOption(list, index, options) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `conversation-workspace-option-${index}`;
    button.className = `project-picker-item${options.other ? ' project-picker-other' : ''}`;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    button.dataset.index = String(index);
    button.dataset.value = options.value;
    if (options.shortcut) button.dataset.shortcut = options.shortcut;
    if (options.workspace) button.appendChild(workspaceBadgeNode(options.workspace));
    else { const plus = document.createElement('span'); plus.className = 'ws-badge project-picker-plus'; plus.setAttribute('aria-hidden', 'true'); plus.textContent = '+'; button.appendChild(plus); }
    const main = document.createElement('span');
    main.className = 'project-picker-main';
    const title = document.createElement('strong');
    title.textContent = options.title;
    const meta = document.createElement('small');
    meta.textContent = options.meta;
    main.appendChild(title);
    main.appendChild(meta);
    button.appendChild(main);
    if (options.summary) {
      const summary = document.createElement('span');
      summary.className = 'project-picker-summary';
      if (options.summary.attention) { const node = document.createElement('b'); node.className = 'attention'; node.textContent = `${options.summary.attention} 待处理`; summary.appendChild(node); }
      if (options.summary.running) { const node = document.createElement('b'); node.className = 'running'; node.textContent = `${options.summary.running} 运行中`; summary.appendChild(node); }
      if (!options.summary.attention && !options.summary.running) summary.textContent = '空闲';
      button.appendChild(summary);
    }
    if (options.shortcut) { const kbd = document.createElement('kbd'); kbd.textContent = options.shortcut; button.appendChild(kbd); }
    button.addEventListener('click', () => { void chooseWorkspaceFromPicker(options.value); });
    button.addEventListener('mousemove', () => { if (state.pickerIndex !== index) highlightPickerOption(index); });
    item.appendChild(button);
    list.appendChild(item);
  }

  function pickerSection(list, label) {
    const head = document.createElement('li');
    head.className = 'project-picker-section';
    head.setAttribute('role', 'presentation');
    head.textContent = label;
    list.appendChild(head);
  }

  function highlightPickerOption(index) {
    const options = Array.from(el('conversation-workspace-list').querySelectorAll('.project-picker-item'));
    if (!options.length) return;
    state.pickerIndex = (index + options.length) % options.length;
    options.forEach((option, position) => option.setAttribute('aria-selected', String(position === state.pickerIndex)));
    const current = options[state.pickerIndex];
    el('conversation-workspace-search').setAttribute('aria-activedescendant', current.id);
    if (typeof current.scrollIntoView === 'function') current.scrollIntoView({ block: 'nearest' });
  }

  /** 两个新建入口固定在顶部，当前工作区优先，未搜索时仅显示部分历史目录。 */
  function renderProjectPicker() {
    const list = el('conversation-workspace-list');
    if (!list) return;
    const query = String(el('conversation-workspace-search').value || '').trim().toLocaleLowerCase();
    const local = state.workspaceDirectory.filter((workspace) => workspace.workdir?.origin !== 'auto');
    const opened = local.filter((workspace) => workspace.opened !== false && matchesWorkspace(workspace, query))
      .sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
    const recent = local.filter((workspace) => workspace.opened === false && matchesWorkspace(workspace, query));
    list.textContent = '';
    let index = 0;
    pickerOption(list, index++, { value: '__default__', title: '不选目录，直接开始', meta: '需要文件或命令工具时才创建默认目录', shortcut: 'Ctrl 1' });
    pickerOption(list, index++, { other: true, value: '__choose__', title: '打开其他文件夹…', meta: '从系统对话框选择本地目录', shortcut: 'Ctrl O' });
    pickerSection(list, '已打开的工作区');
    if (!opened.length) {
      const empty = document.createElement('li');
      empty.className = 'project-picker-empty';
      empty.textContent = query ? '没有匹配的工作区。'
        : local.length ? '当前没有打开的本地工作区。' : '还没有本地工作区，可选择上方“打开其他文件夹…”。';
      list.appendChild(empty);
    }
    opened.forEach((workspace, position) => {
      pickerOption(list, index++, { workspace, value: workspace.workspaceId, title: workspace.displayName,
        meta: `本地 · ${workspace.workspaceRoot}${workspace.active ? ' · 正在查看' : ''}`,
        summary: workspaceSummary(workspace), shortcut: position < 8 ? `Ctrl ${position + 2}` : '' });
    });
    if (recent.length) {
      pickerSection(list, '最近使用（未打开）');
      const shown = query ? recent : recent.slice(0, 5);
      shown.forEach((workspace) => {
        pickerOption(list, index++, { workspace, value: workspace.workspaceId, title: workspace.displayName,
          meta: `选择即打开 · ${workspace.workspaceRoot}` });
      });
      if (recent.length > shown.length) {
        const note = document.createElement('li');
        note.className = 'project-picker-empty';
        note.setAttribute('role', 'presentation');
        note.textContent = `还有 ${recent.length - shown.length} 个历史工作区，输入关键词可搜索全部`;
        list.appendChild(note);
      }
    }
    highlightPickerOption(Math.min(state.pickerIndex || 0, index - 1));
  }

  function createConversation() {
    if (state.browse && browseBlocked('新建对话')) return null;
    if (typeof api.a9.activateWorkspace !== 'function') return runConversationOperation(() => a9.createConversation());
    setFieldError('conversation-new-error', '');
    setWorkspaceMenu(false);
    el('conversation-workspace-search').value = '';
    state.pickerIndex = 0;
    renderProjectPicker();
    openDialog(el('conversation-new-dialog'));
    el('conversation-workspace-search').focus();
  }

  function handlePickerKey(event) {
    const options = Array.from(el('conversation-workspace-list').querySelectorAll('.project-picker-item'));
    const key = String(event.key || '');
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDialog(el('conversation-new-dialog'));
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      highlightPickerOption((state.pickerIndex || 0) + (key === 'ArrowDown' ? 1 : -1));
    } else if (key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      const option = options[state.pickerIndex || 0];
      if (option && !option.disabled) option.click();
    } else if (event.ctrlKey && /^[1-9]$/.test(key)) {
      event.preventDefault();
      options.find((option) => option.dataset.shortcut === `Ctrl ${key}`)?.click();
    } else if (event.ctrlKey && key.toLowerCase() === 'o') {
      event.preventDefault();
      void chooseWorkspaceFromPicker('__choose__');
    }
  }

  /** 筛选与管理菜单：按工作区筛选对话列表；关闭入口只针对已打开的工作区。 */
  function renderWorkspaceDirectory() {
    renderConversationDirectory(state.snapshot);
    const menu = el('workspace-menu');
    if (!menu || menu.hidden) return;
    menu.textContent = '';
    const head = document.createElement('p');
    head.className = 'workspace-menu-head';
    head.textContent = '按工作区筛选';
    menu.appendChild(head);
    const option = (workspace) => {
      const row = document.createElement('div');
      row.className = 'workspace-menu-row';
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.setAttribute('role', 'menuitemradio');
      pick.setAttribute('aria-checked', String((state.inboxFilter || null) === (workspace ? workspace.workspaceId : null)));
      if (workspace) pick.appendChild(workspaceBadgeNode(workspace));
      const name = document.createElement('span');
      name.textContent = workspace ? workspace.displayName : '全部工作区';
      if (workspace) pick.title = workspace.workspaceRoot;
      pick.appendChild(name);
      pick.addEventListener('click', () => {
        state.inboxFilter = workspace ? workspace.workspaceId : null;
        setWorkspaceMenu(false);
        if (state.snapshot) renderConversationDirectory(state.snapshot);
      });
      row.appendChild(pick);
      if (workspace) {
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'workspace-menu-close';
        close.dataset.workspaceId = workspace.workspaceId;
        close.setAttribute('role', 'menuitem');
        close.textContent = '关闭…';
        close.setAttribute('aria-label', `停止并关闭工作区 ${workspace.displayName}`);
        close.disabled = state.workspaceOperation;
        close.addEventListener('click', () => { setWorkspaceMenu(false); openWorkspaceClose(workspace); });
        row.appendChild(close);
      }
      menu.appendChild(row);
    };
    option(null);
    state.workspaceDirectory.filter((workspace) => workspace.opened !== false).forEach(option);
  }

  function setWorkspaceMenu(open) {
    const menu = el('workspace-menu');
    const toggle = el('conversation-filter');
    if (!menu || !toggle) return;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      renderWorkspaceDirectory();
      const first = menu.querySelector('button');
      if (first) first.focus();
    }
  }

  async function activateWorkspace(values) {
    if (state.workspaceOperation) return null;
    // 默认目录草稿期间切到任何对话（含分屏回到原栏、最大化原栏）都经这里；有内容时不切换。
    const unsent = unsentDefaultDraft();
    if (unsent) {
      showGlobalError(unsent);
      return { ok: false, error: { code: 'A9_DRAFT_UNSENT', message: unsent } };
    }
    // A9-57：跨工作区沿用原流程，先退出浏览，旧浏览代次的回复随之作废。
    if (state.browse) exitBrowse({ restoreFocus: false });
    captureSplitRich();
    state.workspaceOperation = true;
    state.workspaceSelectionGeneration += 1;
    state.snapshotGeneration += 1;
    state.snapshotPollingPauses += 1;
    syncSnapshotPolling(); renderWorkspaceDirectory();
    cancelPendingUndo(); clearGlobalError();
    try {
      const saved = await saveDraftNow();
      if (saved && saved.ok !== true) throw new Error('草稿保存失败，请保留输入后重试。');
      const response = await api.a9.activateWorkspace(values);
      if (!response || !response.ok) {
        if (!response?.cancelled) throw new Error(errorMessage(response, '工作区切换失败。'));
        return response;
      }
      state.defaultConversationPending = false;
      state.localRequest = null; state.conversationSignature = null;
      stopLiveTracking();
      state.draftHydratedConversationId = null; state.explorerSessionId = null;
      state.explorerRequest += 1;
      if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('workspace-refresh'), false);
      state.explorerPath = ''; state.viewer = null;
      el('code-viewer').replaceChildren();
      el('viewer-panel').hidden = true;
      // Modal mode selection belongs to the old view and must not cover B.
      closeDialog(el('a9-mode-dialog'));
      const snapshot = await refreshSnapshot();
      if (snapshot) {
        await ensureExplorerSession(snapshot.workspaceRoot);
        if (!snapshot.workdir && !state.explorerSessionId) {
          const session = await api.createSession(snapshot.workspaceRoot, pathName(snapshot.workspaceRoot));
          state.explorerSessionId = session?.session?.sessionId || null;
          await refreshWorkspace('');
        }
        await loadConversationEvents();
      }
      return response;
    } catch (error) {
      showGlobalError(errorMessage(error, '工作区切换失败。'), '刷新状态', () => { void refreshSnapshot(); });
      return { ok: false, error: { message: error.message } };
    } finally {
      state.workspaceOperation = false; state.snapshotPollingPauses -= 1;
      renderWorkspaceDirectory(); syncSnapshotPolling();
    }
  }

  async function chooseWorkspaceFromPicker(value) {
    if (state.browse && browseBlocked('新建对话')) return;
    if (value === '__default__') return prepareDefaultConversation();
    const dialog = el('conversation-new-dialog');
    const items = dialog.querySelectorAll('.project-picker-item');
    if (state.workspaceOperation || Array.from(items).some((item) => item.disabled)) return;
    items.forEach((item) => { item.disabled = true; });
    try {
      const reused = value !== '__choose__' && blankConversationIn(value) ? await reuseBlankConversation(value) : null;
      if (reused) {
        if (reused.ok === true) closeDialog(el('conversation-new-dialog'));
        else if (!reused.cancelled) setFieldError('conversation-new-error', errorMessage(reused, '切换对话失败。'));
        return;
      }
      const response = await activateWorkspace({ createConversation: true,
        ...(value === '__choose__' ? { chooseDirectory: true } : { workspaceId: value }) });
      if (response?.ok) closeDialog(el('conversation-new-dialog'));
      else if (!response?.cancelled) setFieldError('conversation-new-error', errorMessage(response, '新建对话失败。'));
    } finally { items.forEach((item) => { item.disabled = false; }); }
  }

  function openWorkspaceClose(workspace) {
    if (state.browse && browseBlocked('关闭工作区')) return;
    if (!workspace) return;
    el('workspace-close-dialog').dataset.workspaceId = workspace.workspaceId;
    text('workspace-close-path', workspace.workspaceRoot);
    openDialog(el('workspace-close-dialog'));
  }

  async function confirmWorkspaceClose() {
    if (state.browse && browseBlocked('关闭工作区')) return;
    const workspaceId = el('workspace-close-dialog').dataset.workspaceId;
    const scope = state.snapshot && state.snapshot.scope;
    if (!workspaceId || state.workspaceOperation) return;
    const isCurrent = Boolean(scope && scope.workspaceId === workspaceId);
    if (isCurrent) {
      const saved = await saveDraftNow();
      if (saved && saved.ok !== true) return;
    }
    const confirmBtn = el('workspace-close-confirm');
    const cancelBtn = el('workspace-close-cancel');
    state.workspaceOperation = true; state.snapshotGeneration += 1;
    if (confirmBtn) {
      confirmBtn.disabled = true;
      if (typeof confirmBtn.setAttribute === 'function') confirmBtn.setAttribute('aria-busy', 'true');
      confirmBtn.textContent = '正在停止并关闭…';
    }
    if (cancelBtn) cancelBtn.disabled = true;
    try {
      const response = await api.a9.closeWorkspace(workspaceId);
      if (!response?.ok) throw new Error(errorMessage(response, '工作区关闭失败。'));
      closeDialog(el('workspace-close-dialog'));
      if (state.inboxFilter === workspaceId) state.inboxFilter = null;
      if (isCurrent) {
        if (typeof closeLocalPreview === 'function') closeLocalPreview();
        state.snapshot = null; state.activeConversationId = null; state.localRequest = null;
        state.explorerSessionId = null;
        state.explorerRequest += 1;
        if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('workspace-refresh'), false);
        resetConversationEvents();
      }
      await refreshSnapshot();
    } catch (error) { showGlobalError(errorMessage(error, '工作区关闭失败。')); }
    finally {
      state.workspaceOperation = false;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        if (typeof confirmBtn.removeAttribute === 'function') confirmBtn.removeAttribute('aria-busy');
        confirmBtn.textContent = '停止并关闭';
      }
      if (cancelBtn) cancelBtn.disabled = false;
      renderWorkspaceDirectory();
    }
  }

  function switchConversation(conversationId) {
    if (state.defaultConversationPending && state.defaultPreviousScope) return activateWorkspace({ workspaceId: state.defaultPreviousScope.workspaceId, conversationId });
    if (conversationId === state.activeConversationId) return Promise.resolve(null);
    return runConversationOperation(() => a9.activateConversation(conversationId));
  }

  function restoreConversation(conversationId) {
    return runConversationOperation(() => a9.restoreConversation(conversationId));
  }

  async function archiveCurrentConversation() {
    if (!state.activeConversationId) return null;
    const conversationId = state.activeConversationId;
    const workspaceId = state.snapshot && state.snapshot.scope ? state.snapshot.scope.workspaceId : null;
    const current = ((state.snapshot && state.snapshot.conversations) || []).find((item) => item.sessionId === conversationId);
    const title = (current && current.title) || '新对话';
    const response = await runConversationOperation(() => a9.archiveConversation(state.activeConversationId));
    // A9-75：归档可逆；提示里直接给“撤销”，等同于在“已归档”中点“恢复”。
    if (response && response.ok === true) {
      showActionToast(`已归档「${title}」`, '撤销', () => {
        const scope = state.snapshot && state.snapshot.scope;
        if (workspaceId && (!scope || scope.workspaceId !== workspaceId)) {
          showGlobalError('已切换到其他工作区；请回到原工作区，在“已归档”中恢复该对话。');
          return null;
        }
        return restoreConversation(conversationId);
      });
    }
    return response;
  }

  function openRenameConversation() {
    if (state.browse && browseBlocked('重命名对话')) return;
    const current = ((state.snapshot && state.snapshot.conversations) || [])
      .find((item) => item.sessionId === state.activeConversationId);
    if (!current) return;
    el('conversation-rename-input').value = current.title || '';
    setFieldError('conversation-rename-error', '');
    openDialog(el('conversation-rename-dialog'));
    el('conversation-rename-input').focus();
    el('conversation-rename-input').select();
  }

  async function applyConversationRename() {
    if (state.browse && browseBlocked('重命名对话')) return;
    // A9-75：Enter 与按钮共用此入口；请求进行中不重复提交，失败原因留在对话框内。
    if (state.renameBusy) return;
    const title = el('conversation-rename-input').value.trim();
    if (!title) {
      setFieldError('conversation-rename-error', '对话名称不能为空。');
      return;
    }
    const current = ((state.snapshot && state.snapshot.conversations) || [])
      .find((item) => item.sessionId === state.activeConversationId);
    if (current && current.title === title) { closeDialog(el('conversation-rename-dialog')); return; }
    const apply = el('conversation-rename-apply');
    state.renameBusy = true;
    if (apply) {
      apply.disabled = true;
      if (typeof apply.setAttribute === 'function') apply.setAttribute('aria-busy', 'true');
      apply.textContent = '正在保存…';
    }
    try {
      const response = await a9.renameConversation(state.activeConversationId, title);
      if (!response || response.ok !== true) {
        setFieldError('conversation-rename-error', errorMessage(response, '重命名失败。'));
        return;
      }
      closeDialog(el('conversation-rename-dialog'));
      await refreshSnapshot();
    } catch (error) {
      setFieldError('conversation-rename-error', errorMessage(error, '重命名失败，请重试。'));
    } finally {
      state.renameBusy = false;
      if (apply) {
        apply.disabled = false;
        if (typeof apply.removeAttribute === 'function') apply.removeAttribute('aria-busy');
        apply.textContent = '保存名称';
      }
    }
  }

  async function ensureExplorerSession(workspaceRoot) {
    if (state.snapshot && state.snapshot.workdir) { await refreshWorkspace(''); return; }
    if (!workspaceRoot || state.explorerSessionId) return;
    const result = await api.listSessions();
    const sessions = result && result.sessions ? result.sessions : [];
    const active = sessions.find((session) => session.status === 'ACTIVE' && session.workspacePath === workspaceRoot);
    if (active) {
      state.explorerSessionId = active.sessionId;
      await refreshWorkspace('');
    }
  }

  async function chooseWorkspace() {
    if (state.browse && browseBlocked('切换工作区')) return null;
    if (typeof api.a9.activateWorkspace === 'function') return activateWorkspace({ chooseDirectory: true });
    const selectionGeneration = ++state.workspaceSelectionGeneration;
    state.snapshotGeneration += 1;
    state.snapshotPollingPauses += 1;
    syncSnapshotPolling();
    cancelPendingUndo();
    clearGlobalError();
    try {
      await saveDraftNow();
      const result = await api.selectWorkspace();
      if (!result || !result.selected) return;
      if (selectionGeneration !== state.workspaceSelectionGeneration) return;
      let sessionsResult = await api.listSessions();
      let sessions = sessionsResult && sessionsResult.sessions ? sessionsResult.sessions : [];
      let session = sessions.find((item) => item.status === 'ACTIVE' && item.workspacePath === result.selected.workspacePath);
      if (!session) {
        const created = await api.createSession(result.selected.workspacePath, result.selected.displayName);
        session = created && created.session;
      }
      state.explorerSessionId = session ? session.sessionId : null;
      const refreshed = await refreshSnapshot(() => selectionGeneration === state.workspaceSelectionGeneration);
      if (selectionGeneration !== state.workspaceSelectionGeneration) return;
      if (!refreshed) return;
      resetConversationEvents();
      for (const fact of state.snapshot?.conversation || []) state.conversationFacts.set(fact.taskId, fact);
      state.conversationPage = state.snapshot?.conversationPage || null;
      state.conversationSignature = null;
      if (state.snapshot) renderConversation(state.snapshot);
      if (state.activeConversationId && (state.snapshot?.conversation || []).length > 0) {
        await loadConversationEvents();
      }
      if (selectionGeneration !== state.workspaceSelectionGeneration) return;
      await refreshWorkspace('');
      dismissNavigationDrawer();
    } catch (error) {
      showGlobalError(errorMessage(error, '工作区选择失败。'), '重新选择', () => { void chooseWorkspace(); });
    } finally {
      state.snapshotPollingPauses -= 1;
      syncSnapshotPolling();
    }
  }

  async function refreshWorkspace(pathValue) {
    const scope = state.snapshot && state.snapshot.scope;
    const scopedDirectory = Boolean(state.snapshot && state.snapshot.workdir && scope);
    if (!scopedDirectory && !state.explorerSessionId) return;
    const request = ++state.explorerRequest;
    const sessionId = state.explorerSessionId;
    const tree = el('workspace-tree');
    // 刷新同一目录时保留旧列表直到新结果到达，避免闪烁；进入其他目录时才先清空。
    const samePath = (pathValue || '') === (state.explorerPath || '') && tree.children && tree.children.length > 0;
    if (!samePath) {
      tree.textContent = '';
      text('workspace-tree-empty', '正在读取文件列表…');
      el('workspace-tree-empty').hidden = false;
    }
    const refreshButton = el('workspace-refresh');
    if (typeof setButtonBusy === 'function') setButtonBusy(refreshButton, true);
    else if (refreshButton) refreshButton.disabled = true;
    let response;
    try {
      response = scopedDirectory ? await a9.listWorkspaceDirectory(pathValue || '') : await api.listWorkspace(sessionId, pathValue || '');
      if (!response || response.ok === false || !response.result) throw response;
    } catch (error) {
      if (request !== state.explorerRequest || sessionId !== state.explorerSessionId || (scopedDirectory && (state.snapshot?.scope?.workspaceId !== scope.workspaceId || state.snapshot?.scope?.conversationId !== scope.conversationId))) return;
      // 行内提示，不打断用户：错误只显示在文件列表位置，并保留刷新图标作为重试入口。
      el('workspace-tree-empty').hidden = false;
      text('workspace-tree-empty', `文件列表读取失败：${errorMessage(error, '服务未返回目录')}。可点右上角的刷新图标重试。`);
      return;
    } finally {
      if (refreshButton && request === state.explorerRequest) {
        if (typeof setButtonBusy === 'function') setButtonBusy(refreshButton, false);
        else refreshButton.disabled = false;
      }
    }
    if (request !== state.explorerRequest || sessionId !== state.explorerSessionId || (scopedDirectory && (state.snapshot?.scope?.workspaceId !== scope.workspaceId || state.snapshot?.scope?.conversationId !== scope.conversationId))) return;
    tree.textContent = '';
    const listing = response.result;
    state.explorerPath = listing.path || '';
    text('explorer-path', state.explorerPath || '/');
    el('workspace-up').disabled = !state.explorerPath;
    (listing.entries || []).forEach((entry) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.name;
      button.className = entry.type === 'directory' ? 'tree-entry tree-directory' : 'tree-entry tree-file';
      button.title = entry.type === 'directory' ? `打开文件夹 ${entry.path}` : entry.path;
      button.addEventListener('click', () => {
        if (entry.type === 'directory') void refreshWorkspace(entry.path);
        // ADR-0409：HTML 与图片直接预览，其余文件进文本查看器。
        else if (entry.type === 'file') void (previewKindOf && previewKindOf(entry.path) ? openLocalPreview(entry.path) : openWorkspaceFile(entry.path));
      });
      item.appendChild(button);
      tree.appendChild(item);
    });
    el('workspace-tree-empty').hidden = tree.children.length > 0;
    text('workspace-tree-empty', '这个文件夹是空的。');
    // 记录已为哪个工作区/对话读取过文件列表，供检查器自动刷新判断。
    const loadedKey = state.snapshot ? `${state.snapshot.workspaceRoot || ''}\u0000${state.snapshot.activeConversationId || ''}` : '';
    if (state.inspectorLoadedFor) state.inspectorLoadedFor.files = loadedKey;
    state.explorerScopeKey = loadedKey;
  }

  async function openWorkspaceFile(filePath, startLine, encoding) {
    if ((!state.explorerSessionId && !state.snapshot?.workdir) || !filePath) return;
    const sameFile = Boolean(state.viewer && state.viewer.path === filePath);
    const selectedEncoding = encoding === undefined
      ? (sameFile ? el('viewer-encoding').value : '')
      : encoding;
    el('viewer-encoding').value = selectedEncoding || '';
    let response;
    try { response = await a9.readWorkspaceFile(filePath, startLine || 1, 500, selectedEncoding || undefined); }
    catch (error) { response = { ok: false, error }; }
    if (!response || response.ok === false || !response.result) {
      // 行内提示 + 轻量通知，不使用阻断式全局错误条。
      showToast('文件没有打开', `${errorMessage(response, '服务未返回文件')}。`, { label: '重试', run: () => { void openWorkspaceFile(filePath, startLine, selectedEncoding); } }, 'error');
      return;
    }
    state.viewer = response.result;
    text('viewer-file', response.result.path);
    setHidden('viewer-preview', !(previewKindOf && previewKindOf(response.result.path) === 'html' && a9 && typeof a9.openLocalPreview === 'function'));
    text('viewer-range', `${response.result.startLine || 1}–${response.result.endLine || response.result.lines.length}`);
    el('viewer-panel').hidden = false;
    // 编码默认自动识别（UTF-8 / GBK 等）；只有识别失败或用户已手动指定时才显示编码选择。
    const textDetected = response.result.isText === true
      || (response.result.isText !== false && Array.isArray(response.result.lines) && response.result.lines.length > 0);
    const encodingNeeded = !textDetected || Boolean(selectedEncoding);
    setHidden('viewer-encoding', !encodingNeeded);
    const tools = el('viewer-tools');
    if (tools && tools.classList) tools.classList.toggle('encoding-visible', encodingNeeded);
    if (!textDetected) {
      text('viewer-note', '无法自动识别为文本。请在左侧选择文件编码后重试；不会以乱码替代字符展示。');
      setHidden('viewer-note', false);
    } else {
      text('viewer-note', response.result.encoding && selectedEncoding ? `已按 ${String(response.result.encoding).toUpperCase()} 显示。` : '');
      setHidden('viewer-note', !(response.result.encoding && selectedEncoding));
    }
    renderViewer();
    openInspector('files');
  }

  function renderViewer() {
    const target = el('code-viewer');
    target.textContent = '';
    if (!state.viewer) return;
    const query = el('viewer-search').value.toLocaleLowerCase();
    (state.viewer.lines || []).forEach((line) => {
      if (query && !String(line.text).toLocaleLowerCase().includes(query)) return;
      const row = document.createElement('div');
      row.className = 'code-line';
      row.dataset.line = String(line.line);
      const number = document.createElement('span');
      number.className = 'line-no';
      number.textContent = line.line;
      const code = document.createElement('span');
      code.className = 'line-code';
      code.textContent = line.text || ' ';
      row.appendChild(number);
      row.appendChild(code);
      target.appendChild(row);
    });
  }

  /**
   * A9-83 Batch 2（ADR-0409）：信息面板“文件”页的本地预览。
   * 预览内容由宿主放在主窗口上方的独立视图里（脚本与网络关闭），界面只报告预览区矩形。
   * 预览区被弹窗、菜单或抽屉遮住、页签切走、面板收起或窗口过窄时报告 null，宿主随即移走视图。
   */
  const PREVIEW_MIN_SIZE = 40;
  const PREVIEW_SAMPLE_STEPS = 5;
  const PREVIEW_SYNC_INTERVAL_MS = 250;
  function previewHostBounds() {
    const host = el('local-preview-host');
    if (!host || el('local-preview').hidden || typeof host.getBoundingClientRect !== 'function') return null;
    const rect = host.getBoundingClientRect();
    // 去掉 1px 边框，视图贴在边框内侧。
    const box = { x: rect.left + 1, y: rect.top + 1, width: rect.width - 2, height: rect.height - 2 };
    if (!(box.width >= PREVIEW_MIN_SIZE) || !(box.height >= PREVIEW_MIN_SIZE)) return null;
    const viewportWidth = root.innerWidth || 0;
    const viewportHeight = root.innerHeight || 0;
    // 预览区有一部分在窗口外（抽屉滑入滑出、面板滚动）时不显示，避免视图盖住面板之外的内容。
    if (box.x < 0 || box.y < 0 || box.x + box.width > viewportWidth + 0.5 || box.y + box.height > viewportHeight + 0.5) return null;
    if (typeof document.elementFromPoint === 'function') {
      for (let i = 0; i < PREVIEW_SAMPLE_STEPS; i += 1) {
        for (let j = 0; j < PREVIEW_SAMPLE_STEPS; j += 1) {
          const x = box.x + 2 + (box.width - 5) * (i / (PREVIEW_SAMPLE_STEPS - 1));
          const y = box.y + 2 + (box.height - 5) * (j / (PREVIEW_SAMPLE_STEPS - 1));
          const hit = document.elementFromPoint(x, y);
          if (!hit || (hit !== host && !host.contains(hit))) return null;
        }
      }
    }
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
  }
  function syncPreviewLayout(force) {
    const preview = state.localPreview;
    if (!preview || !preview.previewId || !a9 || typeof a9.layoutLocalPreview !== 'function') return;
    // 有些入口（不选目录、关掉最后一个工作区）直接清空快照，不经过 renderSnapshot；定时同步时也核对一次。
    syncLocalPreviewScope();
    if (state.localPreview !== preview) return;
    const bounds = previewHostBounds();
    const key = JSON.stringify(bounds);
    if (!force && key === preview.sentKey) return;
    preview.sentKey = key;
    // 视图显示时盖住这行字；看得到时，要么被遮挡暂时移走，要么预览进程意外退出。
    text('local-preview-status', bounds ? '预览已停止显示。点“刷新”重新打开。' : '预览被弹出内容遮挡或空间不足，暂时隐藏。');
    Promise.resolve(a9.layoutLocalPreview(preview.previewId, bounds)).then((response) => {
      if (response && response.ok !== false) return;
      if (state.localPreview !== preview) return;
      closeLocalPreview();
      showToast('预览已关闭', `${errorMessage(response, '预览区位置没有同步')}。`, null, 'error');
    }, (error) => {
      if (state.localPreview !== preview) return;
      closeLocalPreview();
      showToast('预览已关闭', `${errorMessage(error, '预览区位置没有同步')}。`, null, 'error');
    });
  }
  function schedulePreviewLayout() {
    const preview = state.localPreview;
    if (!preview || !preview.previewId || preview.layoutQueued) return;
    preview.layoutQueued = true;
    const run = () => { preview.layoutQueued = false; if (state.localPreview === preview) syncPreviewLayout(false); };
    if (typeof root.requestAnimationFrame === 'function') root.requestAnimationFrame(run);
    else root.setTimeout(run, 16);
  }
  function startPreviewSync(preview) {
    const watch = () => { schedulePreviewLayout(); };
    const host = el('local-preview-host');
    const cleanup = [];
    if (typeof root.ResizeObserver === 'function' && host) {
      const resize = new root.ResizeObserver(watch);
      resize.observe(host);
      cleanup.push(() => resize.disconnect());
    }
    if (typeof root.MutationObserver === 'function' && document.body) {
      const mutations = new root.MutationObserver(watch);
      mutations.observe(document.body, { attributes: true, attributeFilter: ['class', 'hidden', 'open', 'style'], childList: true, subtree: true });
      cleanup.push(() => mutations.disconnect());
    }
    root.addEventListener('resize', watch);
    document.addEventListener('scroll', watch, true);
    cleanup.push(() => { root.removeEventListener('resize', watch); document.removeEventListener('scroll', watch, true); });
    // 动画与过渡不触发上述观察，定时补一次；位置未变时不发请求。
    const timer = root.setInterval(watch, PREVIEW_SYNC_INTERVAL_MS);
    cleanup.push(() => root.clearInterval(timer));
    preview.stopSync = () => { cleanup.forEach((stop) => stop()); };
  }
  function showLocalPreviewPanel(filePath, kind) {
    text('local-preview-title', filePath);
    el('local-preview-title').title = filePath;
    text('local-preview-status', '正在加载预览…');
    setHidden('local-preview-source', kind !== 'html');
    setHidden('local-preview', false);
    const panel = el('inspector-panel-files');
    if (panel && panel.classList) panel.classList.add('previewing');
  }
  function hideLocalPreviewPanel() {
    setHidden('local-preview', true);
    const panel = el('inspector-panel-files');
    if (panel && panel.classList) panel.classList.remove('previewing');
  }
  function closeLocalPreview() {
    const preview = state.localPreview;
    state.localPreviewRequest += 1;
    state.localPreview = null;
    if (preview && preview.stopSync) preview.stopSync();
    hideLocalPreviewPanel();
    if (preview && preview.previewId && a9 && typeof a9.closeLocalPreview === 'function') {
      Promise.resolve(a9.closeLocalPreview(preview.previewId)).then((response) => {
        if (!response || response.ok === false) console.warn('A9_PREVIEW_CLOSE_FAILED', response && response.error && response.error.code);
      }, (error) => { console.warn('A9_PREVIEW_CLOSE_FAILED', error && error.code); });
    }
  }
  /** 切换工作区或对话、进入只读查看时关闭预览：预览只属于打开它的那个工作区。 */
  function syncLocalPreviewScope() {
    const preview = state.localPreview;
    if (preview && (state.browse || preview.scopeKey !== inspectorScopeKey())) closeLocalPreview();
  }
  async function openLocalPreview(filePath) {
    if (!filePath) return;
    if (!a9 || typeof a9.openLocalPreview !== 'function') { void openWorkspaceFile(filePath); return; }
    const kind = previewKindOf ? previewKindOf(filePath) : null;
    if (state.localPreview) closeLocalPreview();
    state.localPreviewRequest += 1;
    const requestId = state.localPreviewRequest;
    const preview = { previewId: null, path: filePath, kind, scopeKey: inspectorScopeKey(), sentKey: null, layoutQueued: false, stopSync: null };
    state.localPreview = preview;
    showLocalPreviewPanel(filePath, kind);
    openInspector('files');
    let response;
    try { response = await a9.openLocalPreview(filePath, 'panel'); } catch (error) { response = { ok: false, error }; }
    if (requestId !== state.localPreviewRequest || state.localPreview !== preview) {
      // 已关闭或已改为预览其他文件：宿主里这次打开的视图一并关闭。
      if (response && response.ok !== false && response.previewId && typeof a9.closeLocalPreview === 'function') {
        Promise.resolve(a9.closeLocalPreview(response.previewId)).catch((error) => { console.warn('A9_PREVIEW_CLOSE_FAILED', error && error.code); });
      }
      return;
    }
    if (!response || response.ok === false || !response.previewId) {
      state.localPreview = null;
      hideLocalPreviewPanel();
      showToast('预览没有打开', `${errorMessage(response, '服务未返回预览')}。`,
        kind === 'html' ? { label: '查看源码', run: () => { void openWorkspaceFile(filePath); } } : null, 'error');
      return;
    }
    preview.previewId = response.previewId;
    preview.path = response.previewed || filePath;
    text('local-preview-title', preview.path);
    el('local-preview-title').title = preview.path;
    startPreviewSync(preview);
    syncPreviewLayout(true);
  }
  async function popoutLocalPreview() {
    const preview = state.localPreview;
    if (!preview || !a9 || typeof a9.openLocalPreview !== 'function') return;
    let response;
    try { response = await a9.openLocalPreview(preview.path, 'window'); } catch (error) { response = { ok: false, error }; }
    if (!response || response.ok === false) showToast('新窗口没有打开', `${errorMessage(response, '服务未返回预览')}。`, null, 'error');
  }

  /**
   * ADR-0114：轮次提交复用事件流——本地先建请求卡，过程经 timeline 增量
   * 入流，终态由 turn_completed/事实渲染；不再双写结果卡。
   */
  function renderQueue(snapshot) {
    const panel = el('composer-queue');
    if (!panel) return;
    const queue = snapshot && snapshot.queue;
    panel.hidden = !queue || !queue.items.length;
    if (panel.hidden) return;
    const busy = state.queueUpdates.has(snapshot.activeConversationId);
    text('queue-state', `${queue.paused ? '已暂停' : '顺序发送'} · ${queue.items.length}/8`);
    text('queue-note', queue.note || '仅排队内容会在上一轮正常完成后发送；停止、失败或重启后暂停。');
    const toggle = el('queue-toggle');
    toggle.textContent = queue.paused ? '继续队列' : '暂停队列';
    toggle.disabled = busy || snapshot.status !== 'ready'
      || Boolean(snapshot.pendingApproval || snapshot.pendingQuestion);
    const list = el('queue-items');
    const signature = JSON.stringify([queue.items, busy]);
    if (list.dataset.signature === signature) return;
    list.dataset.signature = signature;
    list.textContent = '';
    queue.items.forEach((item, index) => {
      const row = document.createElement('li');
      const copy = document.createElement('span');
      copy.textContent = `${index + 1}. ${item.text}`;
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = '移除';
      remove.setAttribute('aria-label', `移除第 ${index + 1} 条排队消息`);
      remove.disabled = busy;
      remove.addEventListener('click', () => { void updateQueue('remove', { itemId: item.id }); });
      row.appendChild(copy); row.appendChild(remove); list.appendChild(row);
    });
  }

  async function updateQueue(operation, fields = {}) {
    if (state.browse && browseBlocked('修改队列')) return;
    const snapshot = state.snapshot;
    const conversationId = snapshot?.activeConversationId;
    if (!conversationId || state.queueUpdates.has(conversationId)
        || (operation === 'add' && state.steeringUpdates.has(conversationId))) return;
    const isVisible = bindConversationView(conversationId);
    const requestGeneration = state.snapshotGeneration;
    const isCurrent = () => isVisible() && state.snapshotGeneration === requestGeneration;
    const prompt = el('task-prompt');
    const originalText = prompt.value;
    if (operation === 'add') {
      if (!root.win7AgentComposerController.controls(snapshot, state.running, originalText, pendingAttachments(conversationId).length).canQueue) return;
      if (state.draftTimer) { root.clearTimeout(state.draftTimer); state.draftTimer = null; }
    }
    state.queueUpdates.add(conversationId);
    syncComposer();
    try {
      const response = await a9.updateQueue({ conversationId, operation, ...fields,
        ...(operation === 'add' ? { text: originalText } : {}) });
      if (!isCurrent()) return;
      if (!response || response.ok !== true) {
        setFieldError('a9-turn-error', errorMessage(response, '队列更新失败，输入仍保留。'));
      } else if (operation === 'add' && prompt.value === originalText) {
        prompt.value = ''; resizeComposer(); await saveDraftNow();
      }
    } catch (error) { if (isCurrent()) setFieldError('a9-turn-error', errorMessage(error, '队列更新结果未知，请刷新核对后再操作。')); }
    finally {
      state.queueUpdates.delete(conversationId);
      if (isVisible()) {
        syncComposer();
        await refreshSnapshot();
      }
    }
  }

  async function steerPrompt() {
    if (state.browse && browseBlocked('补充本轮')) return;
    const conversationId = state.activeConversationId;
    const turnId = state.snapshot?.steering?.activeTurnId;
    if (!conversationId || !turnId || el('steer-task').disabled) return;
    const isVisible = bindConversationView(conversationId);
    const generation = state.snapshotGeneration;
    const isCurrent = () => isVisible() && state.snapshotGeneration === generation;
    const prompt = el('task-prompt');
    const originalText = prompt.value;
    const draftKey = viewDraftKey();
    const sent = { text: originalText, edited: false, accepted: false };
    if (draftKey) state.steeringDrafts.set(draftKey, sent);
    const forget = () => { if (state.steeringDrafts.get(draftKey) === sent) state.steeringDrafts.delete(draftKey); };
    state.steeringUpdates.add(conversationId);
    setFieldError('a9-turn-error', '');
    syncComposer();
    try {
      const response = await a9.steerTurn(turnId, originalText.trim());
      if (!response?.ok) {
        // A rejected supplement leaves its draft as the user's text.
        forget();
        if (isCurrent()) setFieldError('a9-turn-error', errorMessage(response, '补充未发送，输入仍保留。'));
      } else if (state.steeringDrafts.get(draftKey) === sent) {
        sent.accepted = true;
        if (isVisible()) await settleSteeringDraft();
      }
    } catch (error) {
      forget();
      if (isCurrent()) setFieldError('a9-turn-error', errorMessage(error, '补充结果未知，请查看当前任务状态。'));
    } finally {
      state.steeringUpdates.delete(conversationId);
      if (isVisible()) {
        syncComposer();
        await refreshSnapshot();
      }
    }
  }

  async function submitPrompt() {
    if (state.browse && browseBlocked('发送消息')) return null;
    if (state.defaultConversationPending) return submitDefaultPrompt();
    const requestConversationId = state.activeConversationId;
    const requestScope = currentAttachmentScope();
    const requestGeneration = state.snapshotGeneration;
    const isCurrent = () => state.activeConversationId === requestConversationId && state.snapshotGeneration === requestGeneration;
    const prompt = el('task-prompt').value.trim();
    const attachments = pendingAttachments(requestConversationId).slice();
    if ((!prompt && !attachments.length) || !canSubmit()) return null;
    const providerMax = state.snapshot && state.snapshot.provider && state.snapshot.provider.composerMaxChars;
    const promptNode = el('task-prompt');
    const maxPromptChars = (Number.isSafeInteger(providerMax) && providerMax >= 1000)
      ? providerMax
      : (promptNode && Number.isSafeInteger(promptNode.maxLength) && promptNode.maxLength >= 1000 ? promptNode.maxLength : 128000);
    if (prompt.length > maxPromptChars) {
      setFieldError('a9-turn-error', `输入长度超过当前上限（${maxPromptChars} 字符），请精简或调高设置后重试。`);
      return null;
    }
    clearGlobalError();
    setFieldError('a9-turn-error', '');
    state.localRequest = { prompt, at: Date.now(), attachments };
    state.activeTurnId = null;
    if (attachments.length) { state.attachments.delete(requestConversationId); setAttachmentNote(''); }
    el('task-prompt').value = '';
    resizeComposer();
    state.running = true;
    state.streamFollow = true;
    state.conversationSignature = null;
    if (state.snapshot) renderConversation(state.snapshot);
    setTaskState('运行中', 'running', '助手正在读取文件并执行操作。');
    syncComposer();
    startLiveTracking();
    const finishPolling = beginSnapshotPolling();
    let response;
    try {
      const toolScenario = el('a9-tool-scenario')?.value;
      response = attachments.length
        ? await a9.submitTurn(prompt, toolScenario || undefined, attachments.map((item) => item.id))
        : await a9.submitTurn(prompt, ...(toolScenario ? [toolScenario] : []));
      // 宿主在附件写入工作区之前就拒绝了：暂存仍在，连同正文放回输入框，可以直接重发。
      if (attachments.length && response && response.ok !== true && response.attachmentsKept === true) {
        restoreKeptAttachments(requestConversationId, attachments, isCurrent(), requestScope);
        if (prompt && isCurrent() && promptNode && !promptNode.value.trim()) {
          promptNode.value = prompt;
          resizeComposer();
          if (typeof saveDraftNow === 'function') await saveDraftNow();
        }
      }
      if (isCurrent() && response && response.ok !== true) {
        const message = errorMessage(response, '任务执行失败。');
        state.localRequest = null;
        state.conversationSignature = null;
        setFieldError('a9-turn-error', message);
        showGlobalError(message, '打开设置', () => openDrawer('settings-drawer'));
      }
    } catch (error) {
      if (!isCurrent()) return null;
      const message = errorMessage(error, '任务执行失败。');
      state.localRequest = null;
      state.conversationSignature = null;
      setFieldError('a9-turn-error', message);
      showGlobalError(message, '重试状态读取', () => { void refreshSnapshot(); });
    } finally {
      await finishPolling();
      if (isCurrent()) {
        state.running = false;
        state.localRequest = null;
        stopLiveTracking();
        await refreshSnapshot();
        if (isCurrent()) await loadConversationEvents();
        if (isCurrent()) {
          state.inspectorLoadedFor = Object.create(null);
          autoLoadInspector(currentInspectorTab(), false);
          syncComposer();
          restoreComposerFocus();
        }
      }
    }
    return response;
  }

  /**
   * 任务结束后把焦点交还输入框，让用户可以直接输入下一条。
   * 只在焦点仍在「本轮相关区域」时才接管：用户若已主动点到设置、审批卡
   * 或其他控件，不抢回来。输入框被禁用（模式未选、Provider 未就绪、
   * 等待审批）时也不接管，避免把焦点塞进不可用控件。
   */
  function restoreComposerFocus() {
    // A9-57：执行对话完成时不把用户从只读查看拉回。
    if (state.browse) return;
    const prompt = el('task-prompt');
    if (!prompt || prompt.disabled) return;
    const active = document.activeElement;
    const withinConversation = !active
      || active === document.body
      || active === document.documentElement
      || (el('conversation') && el('conversation').contains(active))
      || (el('a9-task-stream') && el('a9-task-stream').contains(active))
      || (el('a9-empty-state') && el('a9-empty-state').contains(active));
    if (withinConversation && typeof prompt.focus === 'function') {
      prompt.focus({ preventScroll: true });
    }
  }

  function bindConversationView(conversationId) {
    const workspaceId = state.snapshot?.scope?.workspaceId;
    return () => state.activeConversationId === conversationId && state.snapshot?.scope?.workspaceId === workspaceId;
  }

  async function refreshAfterConversationTurn(isVisible) {
    if (!isVisible()) return;
    state.running = false;
    stopLiveTracking();
    state.conversationSignature = null;
    await refreshSnapshot();
    if (isVisible()) await loadConversationEvents();
    if (isVisible()) syncComposer();
    // 轮次结束后文件和 Git 状态可能已变化：自动刷新当前检查器页，不需要用户点刷新。
    if (isVisible()) {
      state.inspectorLoadedFor = Object.create(null);
      autoLoadInspector(currentInspectorTab(), false);
    }
  }

  async function continueInterruptedTask(recovery, block) {
    if (state.browse && browseBlocked('继续执行任务')) return null;
    if (!recovery?.canContinue || state.running || recovery.conversationId !== state.activeConversationId) return null;
    const { conversationId, taskId } = recovery;
    if (state.continuingTasks.has(conversationId)) return null;
    const isVisible = bindConversationView(conversationId);
    const requestGeneration = state.snapshotGeneration;
    state.continuingTasks.set(conversationId, taskId);
    state.running = true;
    block.continueError = '';
    updateContinuationCard(block, recovery);
    // Focus stays on the task card; continuing does not opt the user into tail scrolling.
    block.continueEl.focus({ preventScroll: true });
    syncComposer();
    startLiveTracking();
    const finishPolling = beginSnapshotPolling();
    let response;
    try {
      response = await a9.continueTask(conversationId, taskId, recovery.interruptedTurnId, recovery.recoveryRevision);
      if (isVisible() && (!response || response.ok !== true || (response.result && !['completed', 'completed_with_warnings', 'needs_approval'].includes(response.result.outcome)))) {
        block.continueError = errorMessage(response, response && response.result && response.result.finalMessage || '继续未完成，已有记录都已保留；请刷新后再试一次。');
        setFieldError('a9-turn-error', block.continueError);
      }
    } catch (error) {
      if (!isVisible()) return null;
      block.continueError = errorMessage(error, '继续请求失败，已有记录都已保留。');
      setFieldError('a9-turn-error', block.continueError);
    } finally {
      await finishPolling();
      state.continuingTasks.delete(conversationId);
      await refreshAfterConversationTurn(isVisible);
      if (isVisible() && !state.browse && state.snapshotGeneration === requestGeneration) {
        (block.continueEl || block.root).focus({ preventScroll: true });
      }
    }
    return response;
  }

  async function stopTurn() {
    if (state.browse && browseBlocked('停止任务或后台进程')) return;
    if (!canStopConversation(state.snapshot) || state.workspaceOperation) return;
    el('cancel-task').disabled = true;
    setTaskState('正在停止', 'running', '正在清理当前任务和受管子进程。');
    try {
      const response = await a9.stop();
      if (!response || response.ok !== true) setFieldError('a9-turn-error', errorMessage(response, '停止请求失败。'));
    } finally {
      await refreshSnapshot();
    }
  }

  function setApprovalBusy(busy) {
    [['a9-approval-approve', '批准此操作'], ['a9-approval-deny', '拒绝']].forEach(([id, label]) => {
      const button = el(id);
      button.disabled = busy;
      button.textContent = busy ? '处理中…' : label;
      if (busy) button.setAttribute('aria-busy', 'true');
      else button.removeAttribute('aria-busy');
    });
  }

  function beginSnapshotPolling() {
    state.snapshotPollingRequests += 1;
    syncSnapshotPolling();
    return async () => {
      state.snapshotPollingRequests -= 1;
      syncSnapshotPolling();
      if (state.snapshotRequest) await state.snapshotRequest.promise;
    };
  }

  function syncSnapshotPolling() {
    const snapshot = state.snapshot;
    // cleanupRequired also covers historical recovery facts. It remains a UI /
    // backend guard, but cannot by itself keep a live refresh timer running.
    const hasLiveManaged = Boolean(snapshot && snapshot.status === 'ready'
      && (snapshot.managedProcesses || []).some((item) =>
        ['running', 'starting'].includes(item.lastProbeStatus) && item.pidReusePossible !== true
        && !['released', 'release_unknown'].includes(item.ownershipState)));
    const needed = (snapshot?.workspaces || []).some(item => item.opened
        && (root.win7AgentStatus.isActive(item.status) || root.win7AgentStatus.isAwaitingUser(item.status)))
      || state.snapshotPollingRequests > 0 || hasLiveManaged
      || Boolean(snapshot && root.win7AgentStatus.isActive(snapshot.agentStatus))
      || Boolean(snapshot && snapshot.queue && !snapshot.queue.paused && snapshot.queue.items.length);
    // C3：主进程推送 'a9:snapshot:updated' 后，轮询降级为保活兜底（活动 30 s、空闲 60 s）。
    // 托管后台进程退出没有事件源，存活时保持 5 s 探测；没有推送能力时保持历史 500 ms 行为。
    const pushed = state.snapshotPushActive;
    if (state.snapshotPollingClosed || state.snapshotPollingPauses > 0 || (!needed && !pushed)) {
      if (state.stopSnapshotPolling) {
        void state.stopSnapshotPolling();
        state.stopSnapshotPolling = null;
      }
      return;
    }
    if (state.snapshotPollingPauses === 0 && state.snapshotPushDirty) {
      state.snapshotPushDirty = false;
      Promise.resolve(refreshSnapshot())
        .catch((error) => { if (!state.snapshotPollingClosed) showSnapshotError(error); });
    }
    const intervalMs = !pushed ? SNAPSHOT_POLL_LEGACY_MS
      : hasLiveManaged ? SNAPSHOT_POLL_MANAGED_MS
        : needed ? SNAPSHOT_KEEPALIVE_ACTIVE_MS : SNAPSHOT_KEEPALIVE_IDLE_MS;
    if (state.stopSnapshotPolling) {
      if (state.snapshotPollingMs === intervalMs) return;
      void state.stopSnapshotPolling();
      state.stopSnapshotPolling = null;
    }
    let snapshotRefreshInFlight = null;
    const pollId = root.setInterval(() => {
      if (snapshotRefreshInFlight || state.snapshotRequest) return;
      snapshotRefreshInFlight = Promise.resolve(refreshSnapshot())
        .catch((error) => { if (!state.snapshotPollingClosed) showSnapshotError(error); })
        .finally(() => { snapshotRefreshInFlight = null; });
    }, intervalMs);
    state.snapshotPollingMs = intervalMs;
    state.stopSnapshotPolling = async () => {
      root.clearInterval(pollId);
      if (snapshotRefreshInFlight) await snapshotRefreshInFlight;
    };
  }

  // C3：事件响应式刷新。推送只是“有新事实”的信号，事实仍经 a9.snapshot.get 读取；
  // 与显式操作共用 refreshSnapshot 的合并逻辑，推送风暴最多排一次后续读取。
  function onSnapshotPushed(payload) {
    if (state.snapshotPollingClosed) return;
    // ADR-0406：另一栏可能属于后台工作区，先于下面的活动工作区过滤路由（只读、节流）。
    if (typeof noteSplitLivePush === 'function') noteSplitLivePush(payload);
    if (payload && payload.workspaceId && state.workspaceSummary && state.workspaceSummary.workspaceId) {
      if (payload.workspaceId !== state.workspaceSummary.workspaceId) return;
    }
    if (state.snapshotPollingPauses > 0) {
      state.snapshotPushDirty = true;
      return;
    }
    Promise.resolve(refreshSnapshot())
      .catch((error) => { if (!state.snapshotPollingClosed) showSnapshotError(error); });
  }
  function subscribeSnapshotPush() {
    if (state.stopSnapshotPush || !api || typeof api.onA9SnapshotUpdated !== 'function') return;
    state.stopSnapshotPush = api.onA9SnapshotUpdated(onSnapshotPushed);
    state.snapshotPushActive = true;
    syncSnapshotPolling();
  }

  function openDialog(dialog) {
    if (!dialog) return;
    dialog.hidden = false;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
  }
  function closeDialog(dialog) {
    if (!dialog) return;
    if (dialog.open && typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    dialog.hidden = true;
  }

  function configureModeDialog(snapshot, forceOpen) {
    if (state.browse) { if (forceOpen) browseBlocked('修改权限模式'); return; }
    const dialog = el('a9-mode-dialog');
    if (!dialog || !snapshot || snapshot.status !== 'ready') return;
    const supported = SUPPORTED_MODES.has(snapshot.mode);
    const permissionTarget = snapshot.modeScope === 'conversation' ? '对话' : '工作区';
    const needsSelection = snapshot.mode === 'needs_selection' || !supported;
    const selectedMode = supported ? snapshot.mode : (snapshot.modeRecommended || 'full_access');
    const selectedChoice = supported && snapshot.mode === 'full_access' && snapshot.autoApprove === true ? FULL_ACCESS_AUTO_CHOICE : selectedMode;
    // 轮询每 500ms 重跑本函数。对话框打开期间用户的单选必须先被尊重：只在
    // 对话框由关闭转为打开时按 snapshot 预选，否则用户刚选的 Read Only 会被
    // 下一次轮询改回 Full Access——那是权限选择被静默覆盖，不只是焦点问题。
    const alreadyOpen = dialog.open === true;
    if (!forceOpen && !alreadyOpen && needsSelection && canApplyDefaultMode(snapshot)) {
      void applyDefaultMode(snapshot);
      return;
    }
    const willOpen = forceOpen || (needsSelection && !activeManagedProcesses(snapshot).some((item) => item.cleanupRequired));
    if (!alreadyOpen || forceOpen) {
      dialog.querySelectorAll('input[name="a9-mode-choice"]').forEach((radio) => {
        radio.checked = radio.value === selectedChoice;
      });
    }
    text('a9-mode-workspace', snapshot.workspaceRoot || '尚未绑定工作区');
    text('a9-mode-kicker', `${permissionTarget}权限`);
    text('a9-mode-title', `${needsSelection ? '选择' : '更改'}此${permissionTarget}的权限`);
    text('a9-mode-legend', `${permissionTarget}权限模式`);
    text('a9-mode-badge', needsSelection ? '需要选择' : '可随时更改');
    text('a9-mode-intro', snapshot.mode === 'review'
      ? '此工作区保存的是暂不可用的审阅模式，写入会被拒绝。请重新选择权限。'
      : snapshot.modeDiagnostics
        ? '此工作区保存的权限设置无法读取，为安全起见请重新选择一次。'
        : needsSelection
          ? '每个工作区单独保存权限。请求审批可读写文件、运行命令与 Git，权限与你本人使用这台电脑相同。'
          : `设置会保存到此${permissionTarget}，之后可随时再改。`);
    const modeApplyBtn = el('a9-mode-apply');
    if (typeof modeApplyBtn.getAttribute !== 'function' || modeApplyBtn.getAttribute('aria-busy') !== 'true') {
      text('a9-mode-apply', needsSelection ? '使用所选模式' : '保存权限模式');
    }
    // 轮询每 500ms 重跑本函数。若直接改 hidden，浏览器会把「正持有焦点」的取消
    // 按钮隐藏，焦点随即掉回 BODY——用户表现为刚点走的焦点被弹窗抢回。因此先把
    // 焦点转移到仍然可见的选项，再调整 hidden。
    const cancel = el('a9-mode-cancel');
    if (cancel.hidden !== needsSelection) {
      if (needsSelection && cancel.contains(document.activeElement)) {
        const fallback = dialog.querySelector('input[name="a9-mode-choice"]:checked')
          || dialog.querySelector('input[name="a9-mode-choice"]');
        if (fallback && typeof fallback.focus === 'function') fallback.focus();
      }
      cancel.hidden = needsSelection;
    }
    dialog.dataset.required = needsSelection ? 'true' : 'false';
    if (willOpen) {
      // 已打开的对话框不再重复 showModal 与抢焦点，否则用户刚移开的焦点会被
      // 下一次轮询拽回，表现为“弹窗关不掉”。
      openDialog(dialog);
      if (!alreadyOpen) {
        const selected = dialog.querySelector('input[name="a9-mode-choice"]:checked');
        if (selected && typeof selected.focus === 'function') selected.focus();
        // ADR-0410：矮窗下第三项“完全访问”在折叠线以下；把选中项整项滚入视野，避免看起来三项都没选。
        const option = selected && typeof selected.closest === 'function' ? selected.closest('.a9-mode-option') : null;
        if (option && typeof option.scrollIntoView === 'function') option.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  async function chooseMode() {
    if (state.browse && browseBlocked('修改权限模式')) return;
    const checked = document.querySelector('input[name="a9-mode-choice"]:checked');
    const choice = checked ? checked.value : '';
    const mode = choice === FULL_ACCESS_AUTO_CHOICE ? 'full_access' : choice;
    if (!SUPPORTED_MODES.has(mode)) return;
    const button = el('a9-mode-apply');
    setButtonBusy(button, true, '正在保存…', '保存权限模式');
    setFieldError('a9-mode-error', '');
    try {
      // ADR-0410：权限模式与完全访问一次保存，保存顺序由宿主保证（先收紧、后放宽）。
      const response = await a9.setMode(mode, mode === 'full_access' ? choice === FULL_ACCESS_AUTO_CHOICE : undefined);
      if (!response || response.ok !== true) {
        setFieldError('a9-mode-error', errorMessage(response, '权限模式保存失败。'));
        // 保存可能只成功了一部分（例如完全访问已关闭、权限文件没写成）：一律刷新，顶部权限按钮显示实际状态。
        await refreshSnapshot();
        return;
      }
      closeDialog(el('a9-mode-dialog'));
      await refreshSnapshot();
    } catch (error) {
      setFieldError('a9-mode-error', errorMessage(error, '权限模式保存失败。'));
      await refreshSnapshot();
    } finally {
      setButtonBusy(button, false);
    }
  }

  function syncOfficeSelectionUi(actions) {
    const selectionBox = el('a9-approval-selection');
    const list = el('a9-approval-selection-list');
    const applyBtn = el('a9-approval-select-apply');
    const approveBtn = el('a9-approval-approve');
    if (!selectionBox || !list || !applyBtn) return;
    if (!Array.isArray(actions) || !actions.length) {
      selectionBox.hidden = true;
      return;
    }
    const boxes = Array.from(list.querySelectorAll('input[type="checkbox"]'));
    const checkedIds = boxes.filter(box => box.checked).map(box => box.dataset.actionId).filter(Boolean);
    const total = actions.length;
    text('a9-approval-selection-count', `已选 ${checkedIds.length} / ${total}`);
    const narrowed = checkedIds.length > 0 && checkedIds.length < total;
    const busy = state.approvalDecisions.has(state.activeConversationId) || state.officeSelectionUpdates.has(state.activeConversationId);
    applyBtn.disabled = busy || !narrowed;
    if (checkedIds.length === 0) {
      text('a9-approval-selection-note', '至少保留 1 项动作；若全部不执行请点击“拒绝”。');
      if (approveBtn) approveBtn.disabled = true;
    } else if (narrowed) {
      text('a9-approval-selection-note', '清单已缩减，请先点击“按勾选更新审批清单”重新绑定后再批准。');
      if (approveBtn) approveBtn.disabled = true;
    } else {
      text('a9-approval-selection-note', '可直接批准，或取消不需要的动作后更新清单。');
      if (approveBtn) approveBtn.disabled = busy;
    }
  }

  function renderApprovalSelection(pending) {
    const box = el('a9-approval-selection');
    const list = el('a9-approval-selection-list');
    const card = el('a9-approval-card');
    if (!box || !list || !card) return;
    const selection = pending && pending.officeSelection;
    const actions = selection && Array.isArray(selection.actions) ? selection.actions : null;
    if (!actions || !actions.length) {
      box.hidden = true;
      delete card.dataset.selectionKey;
      list.textContent = '';
      text('a9-approval-selection-count', '');
      text('a9-approval-selection-note', '');
      return;
    }
    box.hidden = false;
    const selectionKey = `${pending.approvalId}:${pending.bindingDigest}`;
    if (card.dataset.selectionKey !== selectionKey) {
      card.dataset.selectionKey = selectionKey;
      list.textContent = '';
      actions.forEach((action) => {
        const li = document.createElement('li');
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = true;
        checkbox.dataset.actionId = String(action.actionId || '');
        checkbox.addEventListener('change', () => { syncOfficeSelectionUi(actions); });
        const span = document.createElement('span');
        const shaShort = action.sourceSha256 ? ` · ${String(action.sourceSha256).slice(0, 8)}…` : '';
        span.textContent = `${action.actionId} · ${action.kind} · ${action.source}${action.destination ? ` → ${action.destination}` : ''}${shaShort}`;
        label.appendChild(checkbox);
        label.appendChild(span);
        li.appendChild(label);
        list.appendChild(li);
      });
    }
    syncOfficeSelectionUi(actions);
  }

  async function applyOfficeSelection() {
    if (state.browse && browseBlocked('更新整理清单')) return null;
    const conversationId = state.activeConversationId;
    if (state.officeSelectionUpdates.has(conversationId) || state.approvalDecisions.has(conversationId)) return null;
    const card = el('a9-approval-card');
    const pending = state.snapshot && state.snapshot.pendingApproval;
    const list = el('a9-approval-selection-list');
    if (!card || card.hidden || !pending || !list || typeof a9.selectOfficeActions !== 'function') return null;
    const selectedActionIds = Array.from(list.querySelectorAll('input[type="checkbox"]'))
      .filter(box => box.checked)
      .map(box => box.dataset.actionId)
      .filter(Boolean);
    if (!selectedActionIds.length) return null;
    const isVisible = bindConversationView(conversationId);
    setFieldError('a9-approval-error', '');
    state.officeSelectionUpdates.add(conversationId);
    setApprovalBusy(true);
    const applyBtn = el('a9-approval-select-apply');
    if (applyBtn) applyBtn.disabled = true;
    try {
      const response = await a9.selectOfficeActions(
        card.dataset.approvalId,
        card.dataset.bindingDigest,
        selectedActionIds,
        card.dataset.conversationId,
        card.dataset.taskId,
        card.dataset.turnId,
      );
      if (!isVisible()) return response;
      if (!response || response.ok !== true) {
        setFieldError('a9-approval-error', errorMessage(response, '更新整理勾选清单失败，请重试。'));
        return response;
      }
      await refreshSnapshot();
      return response;
    } catch (error) {
      if (isVisible()) setFieldError('a9-approval-error', errorMessage(error, '更新整理勾选清单失败，请重试。'));
      return null;
    } finally {
      state.officeSelectionUpdates.delete(conversationId);
      if (isVisible() && state.snapshot) renderApproval(state.snapshot);
    }
  }

  function officeSkillsSurfaces() {
    return [
      {
        // A9-75：欢迎页入口只在“现在就能安装”时出现；设置抽屉始终显示状态与原因。
        bar: el('a9-office-skills-bar'),
        button: el('a9-office-install-skills'),
        status: el('a9-office-skills-status'),
        confirmBox: el('a9-office-skills-confirm'),
        targets: el('a9-office-skills-targets'),
        confirmBtn: el('a9-office-skills-confirm-btn'),
        unreadyText: '',
        noWorkspaceText: '',
      },
      {
        bar: null,
        button: el('a9-settings-install-skills'),
        status: el('a9-settings-skills-status'),
        confirmBox: el('a9-settings-skills-confirm'),
        targets: el('a9-settings-skills-targets'),
        confirmBtn: el('a9-settings-skills-confirm-btn'),
        unreadyText: '当前工作区运行环境受限，暂时不能安装；请打开诊断查看原因。',
        // ADR-0414：没有工作区时按钮禁用并直接说明下一步，不发出注定被拒的请求。
        noWorkspaceText: SKILLS_WORKSPACE_REQUIRED,
      },
    ].filter(s => s.button || s.status || s.confirmBox);
  }

  function renderOfficeSkills(snapshot) {
    const surfaces = officeSkillsSurfaces();
    if (!surfaces.length) return;
    const skills = snapshot && Array.isArray(snapshot.builtinOfficeSkills) ? snapshot.builtinOfficeSkills : [];
    const total = skills.length;
    const installed = skills.filter(s => s.installed).length;
    const ready = Boolean(snapshot && snapshot.status === 'ready');
    const actionable = ready && snapshot.mode === 'full_access' && total > 0 && installed < total;
    // 安装结果（成功或失败）在同一工作区内继续显示在欢迎页，按下去有回应。
    const resultShown = ready && state.officeSkillsResultRoot !== null && state.officeSkillsResultRoot !== undefined
      && state.officeSkillsResultRoot === String(snapshot.workspaceRoot || '');
    for (const surface of surfaces) {
      const { bar, button, status, confirmBox, confirmBtn } = surface;
      const unreadyText = snapshot ? surface.unreadyText : surface.noWorkspaceText;
      if (bar) bar.hidden = !(actionable || state.officeSkillsBusy || resultShown);
      if (!button || !status) continue;
      if (!ready) {
        button.disabled = true;
        button.textContent = '安装内置办公技能';
        if (confirmBox) confirmBox.hidden = true;
        if (!state.officeSkillsBusy) status.textContent = unreadyText;
        continue;
      }
      if (total === 0) {
        button.disabled = true;
        button.textContent = '安装内置办公技能';
        if (confirmBox) confirmBox.hidden = true;
        if (!state.officeSkillsBusy) status.textContent = '当前版本没有可安装的内置办公技能。';
        continue;
      }
      if (installed === total) {
        button.disabled = true;
        button.textContent = `内置办公技能已安装 (${installed}/${total})`;
        if (confirmBox) confirmBox.hidden = true;
        if (!state.officeSkillsBusy) status.textContent = '已在 .agents/skills/ 就绪；不覆盖已有技能文件。';
        continue;
      }
      if (snapshot.mode !== 'full_access') {
        button.disabled = true;
        button.textContent = '安装内置办公技能';
        if (confirmBox) confirmBox.hidden = true;
        if (!state.officeSkillsBusy) status.textContent = '需要请求审批或完全访问才能写入工作区技能目录。';
        continue;
      }
      button.disabled = state.officeSkillsBusy || state.running;
      if (confirmBtn) confirmBtn.disabled = state.officeSkillsBusy || state.running;
      button.textContent = installed > 0 ? `安装剩余内置办公技能 (${installed}/${total})` : '安装内置办公技能';
      if (confirmBox && !confirmBox.hidden && confirmBox.dataset.workspaceRoot !== String(snapshot.workspaceRoot || '')) {
        confirmBox.hidden = true;
        delete confirmBox.dataset.workspaceRoot;
      }
      if (!state.officeSkillsBusy && (!status.textContent || status.textContent === surface.unreadyText || status.textContent === surface.noWorkspaceText)) {
        status.textContent = '先预览将写入的 .agents/skills/ 目标路径再确认安装（不覆盖已有文件）。';
      }
    }
  }

  function openOfficeSkillsConfirm(targetSurface) {
    if (state.browse && browseBlocked('安装内置办公技能')) return;
    const snapshot = state.snapshot;
    const surfaces = officeSkillsSurfaces();
    const surface = targetSurface && targetSurface.confirmBox ? targetSurface : surfaces[0];
    if (!surface || !surface.confirmBox || !surface.targets || !snapshot) return;
    const pending = (snapshot.builtinOfficeSkills || []).filter(s => !s.installed);
    if (!pending.length) return;
    surfaces.forEach((other) => {
      if (other !== surface && other.confirmBox) {
        other.confirmBox.hidden = true;
        delete other.confirmBox.dataset.workspaceRoot;
      }
    });
    surface.targets.textContent = '';
    pending.forEach((s) => {
      const li = document.createElement('li');
      li.textContent = `${s.targetPath} — ${s.description}`;
      surface.targets.appendChild(li);
    });
    surface.confirmBox.dataset.workspaceRoot = String(snapshot.workspaceRoot || '');
    surface.confirmBox.hidden = false;
    surfaces.forEach((s) => {
      if (s.status) s.status.textContent = `待确认写入 ${pending.length} 个技能文件。`;
    });
    if (surface.confirmBtn && typeof surface.confirmBtn.focus === 'function') surface.confirmBtn.focus();
  }

  function closeOfficeSkillsConfirm() {
    for (const surface of officeSkillsSurfaces()) {
      if (surface.confirmBox) {
        surface.confirmBox.hidden = true;
        delete surface.confirmBox.dataset.workspaceRoot;
      }
    }
  }

  async function installOfficeSkills() {
    if (state.browse && browseBlocked('安装内置办公技能')) return null;
    if (state.officeSkillsBusy || typeof a9.installOfficeSkills !== 'function') return null;
    const surfaces = officeSkillsSurfaces();
    if (!state.snapshot) {
      for (const surface of surfaces) if (surface.status) surface.status.textContent = SKILLS_WORKSPACE_REQUIRED;
      return null;
    }
    state.officeSkillsBusy = true;
    for (const surface of surfaces) {
      if (surface.button) surface.button.disabled = true;
      if (surface.confirmBtn) surface.confirmBtn.disabled = true;
      if (surface.status) surface.status.textContent = '正在安装内置办公技能…';
    }
    try {
      const response = await a9.installOfficeSkills();
      if (!response || response.ok !== true) {
        const msg = settingsErrorMessage(response, '安装失败；若工作区已存在同名技能文件，已拒绝覆盖。', SKILLS_WORKSPACE_REQUIRED);
        for (const surface of surfaces) if (surface.status) surface.status.textContent = msg;
        return response;
      }
      closeOfficeSkillsConfirm();
      const count = response.result && Array.isArray(response.result.installed)
        ? response.result.installed.filter(i => i.status === 'succeeded').length : 0;
      const doneMsg = `已安装 ${count} 份内置办公技能至 .agents/skills/（可在“改动”中查看与撤销）。`;
      for (const surface of surfaces) if (surface.status) surface.status.textContent = doneMsg;
      await refreshSnapshot();
      return response;
    } catch (error) {
      const errMsg = settingsErrorMessage(error, '内置办公技能安装失败。', SKILLS_WORKSPACE_REQUIRED);
      for (const surface of surfaces) if (surface.status) surface.status.textContent = errMsg;
      return null;
    } finally {
      state.officeSkillsBusy = false;
      state.officeSkillsResultRoot = String((state.snapshot && state.snapshot.workspaceRoot) || '');
      for (const surface of surfaces) if (surface.confirmBtn) surface.confirmBtn.disabled = false;
      if (state.snapshot) renderOfficeSkills(state.snapshot);
    }
  }

  function renderTemplateSamples(snapshot) {
    const dock = el('a9-template-samples');
    const list = el('a9-sample-list');
    if (!dock || !list) return;
    if (state.browse || !snapshot || snapshot.status !== 'ready') {
      dock.hidden = true;
      return;
    }
    const samples = Array.isArray(snapshot.templateSamples) ? snapshot.templateSamples : [];
    if (!samples.length) {
      dock.hidden = true;
      state.officeSampleSignature = null;
      list.textContent = '';
      setFieldError('a9-sample-error', '');
      return;
    }
    dock.hidden = false;
    const signature = JSON.stringify(samples.map(s => [s.sampleId, s.confirmedInViewer, s.confirmedAt || '', state.sampleConfirmBusy === s.sampleId]));
    if (state.officeSampleSignature === signature) return;
    state.officeSampleSignature = signature;
    list.textContent = '';
    samples.forEach((sample) => {
      const li = document.createElement('li');
      li.className = 'sample-confirm-item';
      const title = document.createElement('strong');
      title.textContent = `模板：${sample.templatePath} (${String(sample.templateSha256 || '').slice(0, 8)}…) · 查看环境：${sample.viewerEnvironment}`;
      const paths = document.createElement('span');
      paths.textContent = `普通样张：${sample.normalOutputPath} (${String(sample.normalSampleSha256 || '').slice(0, 8)}…) · 边界样张：${sample.boundaryOutputPath} (${String(sample.boundarySampleSha256 || '').slice(0, 8)}…)`;
      li.appendChild(title);
      li.appendChild(paths);
      const actions = document.createElement('div');
      actions.className = 'sample-confirm-item-actions';
      if (sample.confirmedInViewer) {
        const badge = document.createElement('span');
        badge.className = 'sample-confirm-badge';
        badge.textContent = `已在 ${sample.viewerEnvironment} 确认（可批量输出）`;
        actions.appendChild(badge);
      } else {
        const ackLabel = document.createElement('label');
        const ack = document.createElement('input');
        ack.type = 'checkbox';
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.textContent = state.sampleConfirmBusy === sample.sampleId ? '确认中…' : '确认样张可批量输出';
        confirmBtn.disabled = true;
        ack.addEventListener('change', () => {
          confirmBtn.disabled = !ack.checked || state.sampleConfirmBusy === sample.sampleId;
        });
        confirmBtn.addEventListener('click', () => {
          if (!ack.checked) return;
          void confirmTemplateSample(sample);
        });
        ackLabel.appendChild(ack);
        ackLabel.appendChild(document.createTextNode(` 我已在 ${sample.viewerEnvironment} 核对普通与边界样张`));
        actions.appendChild(ackLabel);
        actions.appendChild(confirmBtn);
      }
      li.appendChild(actions);
      list.appendChild(li);
    });
  }

  async function confirmTemplateSample(sample) {
    if (state.browse && browseBlocked('确认模板样张')) return null;
    if (!sample || state.sampleConfirmBusy || typeof a9.confirmTemplateSample !== 'function') return null;
    setFieldError('a9-sample-error', '');
    state.sampleConfirmBusy = sample.sampleId;
    state.officeSampleSignature = null;
    if (state.snapshot) renderTemplateSamples(state.snapshot);
    try {
      const response = await a9.confirmTemplateSample({
        sampleId: sample.sampleId,
        viewerEnvironment: sample.viewerEnvironment,
        normalSampleSha256: sample.normalSampleSha256,
        boundarySampleSha256: sample.boundarySampleSha256,
      });
      if (!response || response.ok !== true) {
        setFieldError('a9-sample-error', errorMessage(response, '样张确认失败，文件可能已修改，请重新生成样张。'));
        return response;
      }
      await refreshSnapshot();
      return response;
    } catch (error) {
      setFieldError('a9-sample-error', errorMessage(error, '样张确认失败，请检查文件状态后重试。'));
      return null;
    } finally {
      state.sampleConfirmBusy = null;
      state.officeSampleSignature = null;
      if (state.snapshot) renderTemplateSamples(state.snapshot);
    }
  }

  function renderApproval(snapshot) {
    const card = el('a9-approval-card');
    const pending = snapshot.pendingApproval;
    const surrogateEl = el('a9-approval-surrogate');
    card.hidden = !pending;
    if (!pending) {
      delete card.dataset.approvalId;
      delete card.dataset.bindingDigest;
      delete card.dataset.conversationId;
      delete card.dataset.taskId;
      delete card.dataset.turnId;
      if (surrogateEl) { surrogateEl.hidden = true; surrogateEl.textContent = ''; }
      renderApprovalSelection(null);
      setFieldError('a9-approval-error', '');
      setApprovalBusy(false);
      return;
    }
    if (card.dataset.approvalId !== pending.approvalId) setFieldError('a9-approval-error', '');
    card.dataset.approvalId = pending.approvalId;
    card.dataset.bindingDigest = pending.bindingDigest;
    card.dataset.conversationId = pending.conversationId;
    card.dataset.taskId = pending.taskId;
    card.dataset.turnId = pending.turnId;
    // #a9-approval-tool 为隐藏的机器可读字段，标题与属性直接展示脱敏中文动作名。
    text('a9-approval-tool', pending.toolName || 'operation');
    if (el('a9-approval-tool')) el('a9-approval-tool').title = pending.toolName ? String(pending.toolName) : '';
    const approvalAction = pending.toolName ? toolHeadline(pending).trim() : '高影响操作';
    text('a9-approval-heading', pending.toolName ? `是否允许：${approvalAction}` : '需要你的确认');
    text('a9-approval-summary', pending.summary || '高影响操作需要确认。');
    if (surrogateEl) {
      const isSurrogate = /"evidenceClass"\s*:\s*"SURROGATE"|\bSURROGATE\b/.test(String(pending.summary || ''));
      surrogateEl.hidden = !isSurrogate;
      surrogateEl.textContent = isSurrogate
        ? '提示：此操作使用的是模拟邮箱数据（演示用），不代表真实邮箱连接或正式证据。证据标记：SURROGATE'
        : '';
    }
    text('a9-approval-id', `approval: ${pending.approvalId}`);
    const git = pending.gitBinding;
    // A9-75：目标绑定字段（远程、分支、强制、删除目标）不变，只把英文键名改为中文。
    text('a9-approval-git', git
      ? `远程 ${git.remote || '-'} · 分支 ${git.branch || '-'} · 强制推送：${git.force ? '是' : '否'} · 删除目标：${git.deleteTarget || '无'}`
      : `目标摘要：${String(pending.bindingDigest || '').slice(0, 18)}…`);
    setApprovalBusy(state.approvalDecisions.has(pending.conversationId) || state.officeSelectionUpdates.has(pending.conversationId));
    renderApprovalSelection(pending);
  }

  async function decideApproval(decision) {
    if (state.browse && browseBlocked('处理审批')) return null;
    const card = el('a9-approval-card');
    if (card.hidden || !card.dataset.approvalId) return null;
    const approvalId = card.dataset.approvalId;
    const bindingDigest = card.dataset.bindingDigest;
    const conversationId = card.dataset.conversationId;
    const isVisible = bindConversationView(conversationId);
    if (!isVisible() || state.officeSelectionUpdates.has(conversationId)) return null;
    const existing = state.approvalDecisions.get(conversationId);
    if (existing) return existing;
    const taskId = card.dataset.taskId;
    const turnId = card.dataset.turnId;
    setFieldError('a9-approval-error', '');
    setApprovalBusy(true);
    const request = (async () => {
      state.running = true;
      state.streamFollow = true;
      setTaskState('运行中', 'running', '已提交你的决定，助手正在继续执行；可随时停止。');
      syncComposer();
      startLiveTracking();
      const finishPolling = beginSnapshotPolling();
      let response;
      try {
        response = await a9.resumeApproval(approvalId, decision, bindingDigest, conversationId, taskId, turnId);
        if (!isVisible()) return response;
        if (!response || response.ok !== true) {
          setFieldError('a9-approval-error', errorMessage(response, '审批回复失败，请刷新状态后重试。'));
          return response;
        }
        if (state.snapshot?.pendingApproval?.approvalId === approvalId) {
          state.snapshot = { ...state.snapshot, pendingApproval: null };
        }
        return response;
      } catch (error) {
        if (!isVisible()) return null;
        setFieldError('a9-approval-error', errorMessage(error, '审批回复失败，请重试。'));
        return null;
      } finally {
        await finishPolling();
        state.approvalDecisions.delete(conversationId);
        if (isVisible() && state.snapshot) renderApproval(state.snapshot);
        await refreshAfterConversationTurn(isVisible);
      }
    })();
    state.approvalDecisions.set(conversationId, request);
    return request;
  }

  const handoverActions = ['open', 'resume', 'cancel'];
  const handoverBusy = new Set();
  function renderHandover(snapshot) {
    const card = el('a9-handover');
    if (!card) return;
    const pending = snapshot?.pendingHandover;
    card.hidden = Boolean(state.browse || !pending || pending.conversationId !== state.activeConversationId);
    if (card.hidden) return;
    const reasons = { login: '登录', qr: '扫码', sso: '单点登录', captcha: '验证码', manual: '手动操作' };
    text('a9-handover-title', '需要人工接管 · ' + reasons[pending.reason]);
    text('handover-message', pending.message || '');
    el('handover-message').hidden = !pending.message;
    for (const action of handoverActions) el('handover-' + action).disabled = handoverBusy.has(pending.handoverId);
  }

  async function decideHandover(action) {
    const pending = state.snapshot?.pendingHandover;
    if (state.browse || !pending || pending.conversationId !== state.activeConversationId ||
        handoverBusy.has(pending.handoverId)) return;
    const visible = bindConversationView(pending.conversationId);
    handoverBusy.add(pending.handoverId);
    renderHandover(state.snapshot);
    setFieldError('a9-turn-error', '');
    const finish = beginSnapshotPolling();
    try {
      const response = await a9.browserHandover(action, pending.handoverId);
      if (visible() && !response?.ok) setFieldError('a9-turn-error', errorMessage(response, '接管操作失败，请刷新后重试。'));
    } catch {
      if (visible()) setFieldError('a9-turn-error', '接管操作失败，请检查任务状态。');
    } finally {
      await finish();
      handoverBusy.delete(pending.handoverId);
      if (visible()) await refreshSnapshot(visible);
    }
  }

  function renderQuestion(snapshot) {
    const host = el('a9-question-host');
    const pending = snapshot.pendingQuestion;
    if (!pending) {
      if (state.questionCard) state.questionCard.update(null);
      host.hidden = true;
      host.textContent = '';
      state.questionCard = null;
      return;
    }
    host.hidden = false;
    if (!state.questionCard) {
      const card = document.createElement('section');
      card.id = 'a9-question-card';
      card.className = 'a9-question-card';
      host.textContent = '';
      host.appendChild(card);
      state.questionCard = root.A9QuestionCard.create(card, replyQuestion);
    }
    state.questionCard.update(pending, state.questionReplies.has(pending.conversationId));
  }

  async function replyQuestion(reply) {
    if (state.browse && browseBlocked('回答问题')) return null;
    const pending = state.snapshot && state.snapshot.pendingQuestion;
    if (!pending || pending.conversationId !== state.activeConversationId) return null;
    const { conversationId, questionId, revision } = pending;
    if (reply.questionId !== undefined
      && (reply.conversationId !== conversationId || reply.questionId !== questionId || reply.revision !== revision)) return null;
    const existing = state.questionReplies.get(conversationId);
    if (existing) return existing;
    const isVisible = bindConversationView(conversationId);
    setFieldError('a9-turn-error', '');
    const request = (async () => {
      state.running = true;
      state.streamFollow = true;
      setTaskState('正在提交回答', 'running', '回答已提交，正在核对当前任务状态；这不批准任何操作。');
      syncComposer();
      startLiveTracking();
      const finishPolling = beginSnapshotPolling();
      let response;
      try {
        response = await a9.replyQuestion(
          conversationId, questionId, revision, reply.decision, reply.answer,
        );
        if (!isVisible()) return response;
        if (!response || response.ok !== true) {
          setFieldError('a9-turn-error', errorMessage(response, '回答提交失败，问题仍保留。'));
          return response;
        }
        const current = state.snapshot?.pendingQuestion;
        if (current?.questionId === questionId && current.revision === revision) {
          state.snapshot = { ...state.snapshot, pendingQuestion: null };
        }
        return response;
      } catch (error) {
        if (!isVisible()) return null;
        setFieldError('a9-turn-error', errorMessage(error, '回答提交失败，问题仍保留。'));
        return null;
      } finally {
        await finishPolling();
        state.questionReplies.delete(conversationId);
        if (isVisible() && state.snapshot) renderQuestion(state.snapshot);
        await refreshAfterConversationTurn(isVisible);
      }
    })();
    state.questionReplies.set(conversationId, request);
    return request;
  }

  async function getReview(turnId) {
    if (state.browse) return null;
    const generation = state.checkpointGeneration;
    const epoch = state.reviewEpoch;
    const response = await a9.getDiff(turnId);
    if (generation !== state.checkpointGeneration || epoch !== state.reviewEpoch) return null;
    if (response && response.ok === true && response.review) {
      state.reviewCache.set(turnId, response.review);
      if (state.snapshot) renderCheckpoints(state.snapshot);
      updateSummaryForTurn(turnId);
    }
    return response;
  }

  async function showDiff(turnId, filePath) {
    if (state.browse && browseBlocked('查看执行改动')) return;
    const generation = state.checkpointGeneration;
    state.reviewOpenTurn = turnId;
    state.reviewOpenFile = filePath || null;
    let response;
    try { response = await getReview(turnId); }
    catch (error) { response = { ok: false, error }; }
    if (generation !== state.checkpointGeneration) return;
    text('a9-diff', response && response.ok === true
      ? (response.diff || []).map((item) => `--- ${item.path} (${item.action})\n${item.diffText === BINARY_DIFF_MARKER
        ? binaryDiffNote(item) : item.diffText}`).join('\n') || '此轮没有文件变更项。'
      : `Diff 读取失败：${errorMessage(response, '服务未返回改动')}，可重试。`);
    if (!response || response.ok !== true) {
      showGlobalError(`Diff 读取失败：${errorMessage(response, '服务未返回改动')}，可重试。`, '重试', () => {
        clearGlobalError();
        if (generation === state.checkpointGeneration) void showDiff(turnId, filePath);
      });
    }
    if (state.snapshot) renderCheckpoints(state.snapshot);
    openInspector('changes');
  }

  function cancelPendingUndo() {
    const pending = state.pendingUndo;
    if (!pending) return;
    root.clearTimeout(pending.timer);
    root.clearInterval(pending.tick);
    state.pendingUndo = null;
    text('a9-undo-state', '已撤回撤销；文件未改动。');
    if (state.snapshot) renderCheckpoints(state.snapshot);
  }

  function queueUndo(kind, turnId, path) {
    if (state.browse && browseBlocked('撤销改动')) return;
    if (state.pendingUndo || state.undoInFlight) return;
    state.reviewOpenTurn = turnId;
    const request = { kind, turnId, path: path || null, conversationId: state.activeConversationId };
    const pending = { ...request, deadline: Date.now() + 5000, timer: null, tick: null };
    pending.timer = root.setTimeout(() => {
      if (state.pendingUndo !== pending) return;
      root.clearInterval(pending.tick);
      state.pendingUndo = null;
      if (state.snapshot) renderCheckpoints(state.snapshot);
      if (request.conversationId === state.activeConversationId) void executeUndo(request);
    }, 5000);
    pending.tick = root.setInterval(() => {
      if (state.pendingUndo === pending && pending.countdownNode) {
        pending.countdownNode.textContent = `将在 ${Math.max(1, Math.ceil((pending.deadline - Date.now()) / 1000))} 秒后撤销。`;
      }
    }, 1000);
    state.pendingUndo = pending;
    text('a9-undo-state', `将在 5 秒后撤销${kind === 'file' ? ` ${path}` : '本轮改动'}；可撤回。`);
    if (state.snapshot) renderCheckpoints(state.snapshot);
  }

  function undoResultText(turnId, response) {
    if (!response || response.ok !== true) return errorMessage(response, '撤销失败。');
    const outcome = response.outcome || { restored: [], errors: [], drifted: [] };
    const review = state.reviewCache.get(turnId);
    const files = review ? review.files || [] : [];
    const messages = [];
    files.forEach((file) => {
      const key = `${turnId}\u0000${file.path}`;
      const drift = (response.driftReasons || []).find((entry) => entry.path === file.path);
      if (drift) {
        const later = drift.kind === 'later_turn' ? turnNumber(drift.laterTurnId) : null;
        const message = drift.kind === 'later_turn'
          ? `${file.path} 在${later === null ? `后续轮次 ${drift.laterTurnId}` : `第 ${later} 轮`}又被修改，先撤销后续轮次对它的修改；工作区未改动。`
          : `${file.path} 在本轮之后被外部修改；为避免覆盖你的修改，已拒绝撤销，工作区未改动。`;
        state.reviewMessages.set(key, message);
        messages.push(message);
      } else if ((outcome.restored || []).some((entry) => entry === file.path || entry.startsWith(`${file.path} (`))) {
        const message = `已撤销 ${file.path}`;
        state.reviewMessages.set(key, message);
        messages.push(message);
      } else if ((outcome.errors || []).some((entry) => entry.includes(file.path))) {
        const message = `${file.path} 未撤销。`;
        state.reviewMessages.set(key, message);
        messages.push(message);
      }
    });
    const covered = messages.length;
    if (!covered && (outcome.restored || []).length) messages.push(`已撤销 ${outcome.restored.length} 个文件。`);
    if (!covered && (outcome.drifted || []).length) messages.push(...outcome.drifted.map((entry) => `未撤销 ${entry}；工作区未改动。`));
    if (outcome.errors && outcome.errors.length) messages.push(...outcome.errors);
    if (!messages.length) messages.push('没有文件被撤销；工作区未改动。');
    return messages.join('\n');
  }

  async function executeUndo(request) {
    if (state.browse && browseBlocked('撤销改动')) return;
    if (!request || request.conversationId !== state.activeConversationId || state.undoInFlight) return;
    state.undoInFlight = request;
    if (state.snapshot) renderCheckpoints(state.snapshot);
    try {
      const response = request.kind === 'file'
        ? await a9.undoFile(request.turnId, request.path, request.confirmationId)
        : await a9.undoTurn(request.turnId, request.confirmationId);
      if (request.conversationId !== state.activeConversationId) return;
      if (response && response.needsConfirmation === true) {
        state.reviewConfirmation = { ...request, confirmationId: response.confirmationId };
        state.reviewOpenTurn = request.turnId;
        text('a9-undo-state', '命令后的状态已重新收集；查看改动后请确认撤销。');
        return;
      }
      state.reviewConfirmation = null;
      text('a9-undo-state', undoResultText(request.turnId, response));
      state.reviewEpoch += 1;
      state.reviewCache.delete(request.turnId);
      await refreshSnapshot();
      if (request.conversationId === state.activeConversationId) {
        try {
          const refreshed = await getReview(request.turnId);
          if (refreshed && refreshed.ok !== true) throw refreshed;
        }
        catch (error) {
          state.checkpointError = `撤销结果已返回，但改动状态刷新失败：${errorMessage(error, '请重试查看改动。')}`;
        }
      }
    } catch (error) {
      if (request.conversationId === state.activeConversationId) text('a9-undo-state', errorMessage(error, '撤销失败；请重试。'));
    } finally {
      if (state.undoInFlight === request) {
        state.undoInFlight = null;
        if (state.snapshot) renderCheckpoints(state.snapshot);
      }
    }
  }

  async function refreshGit() {
    const request = ++state.gitRequest;
    const button = el('a9-git-refresh');
    if (typeof setButtonBusy === 'function') setButtonBusy(button, true);
    else if (button) button.disabled = true;
    text('a9-git-status', '正在读取 Git 状态…');
    let response;
    try {
      response = await a9.gitStatus();
      if (!response || response.ok !== true || !response.projection) throw response;
    } catch (error) {
      if (request !== state.gitRequest) return;
      // 行内提示，不弹全局错误条。
      text('a9-git-status', `Git 状态读取失败：${errorMessage(error, '服务未返回状态')}。可点右上角的刷新图标重试。`);
      return;
    } finally {
      if (button && request === state.gitRequest) {
        if (typeof setButtonBusy === 'function') setButtonBusy(button, false);
        else button.disabled = false;
      }
    }
    if (state.inspectorLoadedFor && state.snapshot) state.inspectorLoadedFor.git = `${state.snapshot.workspaceRoot || ''}\u0000${state.snapshot.activeConversationId || ''}`;
    if (request !== state.gitRequest) return;
    const git = response.projection;
    const count = (git.entries || []).length;
    const divergence = [
      Number.isSafeInteger(git.ahead) && git.ahead > 0 ? `本地领先 ${git.ahead} 提交` : '',
      Number.isSafeInteger(git.behind) && git.behind > 0 ? `本地落后 ${git.behind} 提交` : '',
    ].filter(Boolean);
    const actions = [count > 0 ? `有 ${count} 处变更，可在上方按轮查看改动`
      : git.clean === true ? '没有未提交的改动' : '', ...divergence].filter(Boolean);
    const gitDiagnostics = (git.diagnostics || []).map(item => `${item.code}: ${item.detail || ''}`).join('；');
    const mechanisms = (git.externalMechanisms || []).map((item) => item.kind).join(', ');
    text('a9-git-status', gitDiagnostics || (git.isGit === false
      ? (git.degradedReason || '这个工作区不是 Git 仓库。')
      : `分支 ${git.branch || '-'} · ${git.clean ? '无改动' : `${count} 处变更`}${mechanisms ? ` · 外部机制：${mechanisms}` : ''}${actions.length ? `。${actions.join('；')}。` : ''}`));
  }

  // 只记录回填后的非秘密控件。空白的密钥和请求头值表示沿用已保存的凭据。
  function providerFormSignature() {
    const fields = ['url', 'model', 'quick-models', 'thinking', 'effort', 'images-mode', 'budget',
      'composer-max', 'window', 'request-timeout', 'idle-timeout', 'ca', 'header-name', 'proxy-host', 'proxy-port'];
    return JSON.stringify([el('a9-provider-remember').checked, ...fields.map(id => el('a9-provider-' + id)?.value)]);
  }

  function providerValues() {
    const provider = currentProvider();
    const values = {
      baseUrl: el('a9-provider-url').value.trim(),
      model: el('a9-provider-model').value.trim(),
      rememberApiKey: el('a9-provider-remember').checked,
      imageInputEnabled: false,
    };
    const quickModelsInput = el('a9-provider-quick-models');
    if (quickModelsInput) values.quickModels = quickModelsInput.value.split(/\r?\n/).map(id => id.trim()).filter(Boolean);
    values.imageInputEnabled = resolveImageInput(values.model);
    const budgetEl = el('a9-provider-budget');
    const budgetText = budgetEl ? budgetEl.value : '';
    if (budgetEl && budgetEl.validity && budgetEl.validity.badInput) {
      values.contextBudgetChars = '__BAD_INPUT__';
    } else if (budgetText.trim()) {
      const budget = Number(budgetText);
      values.contextBudgetChars = Number.isFinite(budget) ? budget : budgetText.trim();
    }
    const composerEl = el('a9-provider-composer-max');
    const composerText = composerEl ? composerEl.value : '';
    if (composerEl && composerEl.validity && composerEl.validity.badInput) {
      values.composerMaxChars = '__BAD_INPUT__';
    } else if (composerText.trim()) {
      const composerMaxChars = Number(composerText);
      values.composerMaxChars = Number.isFinite(composerMaxChars) ? composerMaxChars : composerText.trim();
    }
    // B2/B3：可选设置；留空 = 使用默认（已有自定义值时发送 null 以恢复默认）。
    const optionalNumber = (id, key, scale, current) => {
      const input = el(id);
      if (!input) return;
      if (input.validity && input.validity.badInput) { values[key] = '__BAD_INPUT__'; return; }
      const text = input.value.trim();
      if (text) {
        const number = Number(text);
        values[key] = Number.isFinite(number) ? Math.round(number * scale) : text;
      } else if (current !== undefined && current !== null) {
        values[key] = null;
      }
    };
    optionalNumber('a9-provider-window', 'contextWindowTokens', 1, provider.contextWindowTokens);
    optionalNumber('a9-provider-request-timeout', 'requestTimeoutMs', 1000, provider.requestTimeoutMs);
    optionalNumber('a9-provider-idle-timeout', 'idleTimeoutMs', 1000, provider.idleTimeoutMs);
    Object.assign(values, thinkingFormValues(provider));
    const apiKey = el('a9-provider-key').value;
    if (apiKey) values.apiKey = apiKey;
    const caBundle = el('a9-provider-ca').value.trim();
    if (caBundle !== String(provider.caBundle || '')) values.caBundle = caBundle || null;
    const headerName = el('a9-provider-header-name').value.trim();
    const headerValue = el('a9-provider-header-value').value;
    const existingHeaderNames = Array.isArray(provider.customHeaderNames) ? provider.customHeaderNames : [];
    if (headerName && headerValue) {
      values.customHeaders = existingHeaderNames.includes(headerName)
        ? Object.fromEntries(existingHeaderNames.map((name) => [name, name === headerName ? headerValue : null]))
        : { [headerName]: headerValue };
    } else if (!headerName && existingHeaderNames.length > 0) {
      values.customHeaders = {};
    }
    const proxyHost = el('a9-provider-proxy-host').value.trim();
    const proxyPort = Number(el('a9-provider-proxy-port').value || 0);
    const existingProxy = provider.proxy || null;
    if (proxyHost && proxyPort > 0) {
      if (!existingProxy || proxyHost !== existingProxy.host || proxyPort !== Number(existingProxy.port)) {
        values.proxy = { host: proxyHost, port: proxyPort };
      }
    } else if (existingProxy) {
      values.proxy = null;
    }
    return values;
  }

  /** 当前模型设置：有工作区时来自快照；没有工作区时来自全局设置（ADR-0414）。 */
  function currentProvider() {
    return state.snapshot && state.snapshot.provider ? state.snapshot.provider : state.globalProvider || {};
  }

  /**
   * 设置抽屉“思考模式 / 思考强度”的提交值；“按模型自动 / 跟随默认”在已有自定义值时发送 null 以恢复默认。
   * A9-82（ADR-0404）：输入栏思考强度菜单与“保存并连接”共用这一取值。
   */
  function thinkingFormValues(provider) {
    const values = {};
    const thinkingMode = el('a9-provider-thinking').value;
    if (thinkingMode === 'auto') {
      if (provider.thinkingEnabled !== undefined) values.thinkingEnabled = null;
    } else {
      values.thinkingEnabled = thinkingMode === 'enabled';
    }
    const effortMode = el('a9-provider-effort').value;
    if (effortMode === 'auto') {
      if (provider.reasoningEffort !== undefined) values.reasoningEffort = null;
    } else {
      values.reasoningEffort = effortMode;
    }
    return values;
  }

  /** A9-82（ADR-0404）：输入栏切换思考强度，写回设置抽屉两个下拉框后按同一链路保存（全应用）。 */
  async function chooseThinking(level) {
    const provider = state.snapshot && state.snapshot.provider;
    const form = THINKING_FORM[level];
    thinkingMenu.setOpen(false);
    const button = el('a9-thinking-button');
    if (button && typeof button.focus === 'function') button.focus();
    if (!form || !provider || !provider.configured || thinkingBlocked(state.snapshot)) return null;
    if (level === thinkingLevel(provider)) return null;
    if (state.browse && browseBlocked('切换思考强度')) return null;
    const thinkingSelect = el('a9-provider-thinking');
    const effortSelect = el('a9-provider-effort');
    const previous = [thinkingSelect.value, effortSelect.value];
    // 保存失败时配置未变，设置抽屉不会重新填充；先记下原值以便还原。
    const restoreForm = () => { thinkingSelect.value = previous[0]; effortSelect.value = previous[1]; };
    thinkingSelect.value = form[0];
    effortSelect.value = form[1];
    state.thinkingSwitch = true;
    syncComposer();
    setFieldError('a9-quick-model-status', `正在切换思考强度为“${THINKING_LABELS[level]}”并检测模型…`);
    try {
      const response = await a9.configureProvider({ baseUrl: provider.baseUrl, model: provider.model, ...thinkingFormValues(provider) });
      if (!response || response.ok !== true) {
        restoreForm();
        setFieldError('a9-quick-model-status', errorMessage(response, '切换思考强度失败。'));
        return response;
      }
      setFieldError('a9-quick-model-status', response.probe && response.probe.classification && response.probe.classification !== 'tool_calling'
        ? '已切换思考强度，但模型检测未通过，请打开设置查看。' : '');
      return response;
    } catch (error) {
      restoreForm();
      setFieldError('a9-quick-model-status', errorMessage(error, '切换思考强度失败。'));
      return null;
    } finally {
      state.thinkingSwitch = false;
      await refreshSnapshot();
      syncComposer();
    }
  }

  async function switchQuickModel() {
    const picker = el('a9-quick-model');
    const provider = state.snapshot?.provider;
    const model = picker?.value;
    if (!provider?.quickModels?.includes(model) || model === provider.model || state.quickModelSwitch) return;
    if (state.browse && browseBlocked('切换模型')) return;
    state.quickModelSwitch = true;
    syncComposer();
    setFieldError('a9-quick-model-status', '正在切换并检测模型…');
    try {
      const response = await a9.configureProvider({ quickSwitch: true, baseUrl: provider.baseUrl, model });
      if (!response?.ok) {
        setFieldError('a9-quick-model-status', errorMessage(response, '切换模型失败。'));
        return;
      }
      setFieldError('a9-quick-model-status', response.probe?.classification === 'tool_calling'
        ? '' : '模型检测未通过，请打开设置查看。');
    } catch (error) {
      setFieldError('a9-quick-model-status', errorMessage(error, '切换模型失败。'));
    } finally {
      state.quickModelSwitch = false;
      picker.value = state.snapshot?.provider?.model || '';
      syncComposer();
      await refreshSnapshot();
    }
  }

  async function applyProvider() {
    if (state.browse && browseBlocked('修改模型设置')) return null;
    const values = providerValues();
    setFieldError('a9-provider-error', '');
    // 错误统一显示在「保存并连接」旁；字段在收起的「高级连接参数 / 企业网络」里时自动展开并聚焦，并在文案中指明位置。
    const fail = (message, fieldId, section) => {
      setFieldError('a9-provider-error', section ? `${message}（见「${section}」）` : message);
      if (fieldId) revealProviderField(fieldId);
    };
    if (!values.baseUrl || !values.model) {
      fail('请填写服务地址和模型 ID。', !values.baseUrl ? 'a9-provider-url' : 'a9-provider-model');
      return;
    }
    if (Object.prototype.hasOwnProperty.call(values, 'contextBudgetChars')
      && (!Number.isSafeInteger(values.contextBudgetChars) || values.contextBudgetChars < 16000 || values.contextBudgetChars > 1000000)) {
      fail('上下文预算必须是 16000～1000000 的整数。', 'a9-provider-budget', '高级连接参数');
      return;
    }
    if (Object.prototype.hasOwnProperty.call(values, 'composerMaxChars')
      && (!Number.isSafeInteger(values.composerMaxChars) || values.composerMaxChars < 1000 || values.composerMaxChars > 1000000)) {
      fail('输入框上限必须是 1000～1000000 的整数。', 'a9-provider-composer-max', '高级连接参数');
      return;
    }
    const rangeChecks = [
      ['contextWindowTokens', 8000, 2000000, '模型上下文窗口必须是 8000～2000000 的整数 Token。', 'a9-provider-window'],
      ['requestTimeoutMs', 60000, 1800000, '总超时必须在 60～1800 秒之间。', 'a9-provider-request-timeout'],
      ['idleTimeoutMs', 60000, 1800000, '空闲超时必须在 60～1800 秒之间。', 'a9-provider-idle-timeout'],
    ];
    for (const [key, min, max, message, fieldId] of rangeChecks) {
      if (Object.prototype.hasOwnProperty.call(values, key) && values[key] !== null
        && (!Number.isSafeInteger(values[key]) || values[key] < min || values[key] > max)) {
        fail(message, fieldId, '高级连接参数');
        return;
      }
    }
    const headerName = el('a9-provider-header-name').value.trim();
    const headerValue = el('a9-provider-header-value').value;
    const savedHeaderNames = currentProvider().customHeaderNames;
    const existingHeaderName = Array.isArray(savedHeaderNames) ? savedHeaderNames[0] || '' : '';
    if ((!headerName && headerValue) || (headerName && !headerValue && headerName !== existingHeaderName)) {
      fail('新的自定义 Header 名和值必须同时填写；已保存的同名值可留空以保留。',
        headerName ? 'a9-provider-header-value' : 'a9-provider-header-name', '高级连接参数 › 企业网络');
      return;
    }
    const proxyHost = el('a9-provider-proxy-host').value.trim();
    const proxyPort = el('a9-provider-proxy-port');
    const proxyPortText = proxyPort.value.trim();
    const port = Number(proxyPortText);
    if (proxyPort.validity?.badInput || (proxyPortText && (!Number.isSafeInteger(port) || port < 1 || port > 65535))) {
      fail('代理端口必须是 1～65535 的整数。', 'a9-provider-proxy-port', '高级连接参数 › 企业网络');
      return;
    }
    if ((proxyHost && !proxyPortText) || (!proxyHost && proxyPortText)) {
      fail('代理主机与端口必须同时填写，或同时清空。', proxyHost ? 'a9-provider-proxy-port' : 'a9-provider-proxy-host', '高级连接参数 › 企业网络');
      return;
    }
    const button = el('a9-provider-apply');
    setButtonBusy(button, true, '正在保存并连接…', '保存并连接');
    setSettingsResult('a9-provider-result', '');
    try {
      const response = await a9.configureProvider(values);
      if (!response || response.ok !== true) {
        const message = settingsErrorMessage(response, '模型设置保存失败，请检查服务地址、模型和密钥后重试。', PROVIDER_SCOPE_CHANGED);
        setFieldError('a9-provider-error', message);
        revealProviderErrorSection(message, response?.error?.code);
        return;
      }
      state.providerRevision += 1;
      el('a9-provider-key').value = '';
      el('a9-provider-header-value').value = '';
      const snapshot = await refreshSnapshot();
      // 未打开工作区时没有执行快照：以全局设置（已随刷新更新）或本次保存回执中的测试结果为准。
      const probe = snapshot && snapshot.provider ? snapshot.provider.probe
        : state.globalProvider && state.globalProvider.probe || response.probe;
      setSettingsResult('a9-provider-result', probe && probe.classification === 'tool_calling'
        ? '已保存，模型连接正常，可以开始了。' : '已保存。连接检测未通过，请查看上方提示。', probe && probe.classification === 'tool_calling' ? 'ok' : 'warn');
    } catch (error) {
      const message = settingsErrorMessage(error, '模型设置保存失败，请检查服务地址、模型和密钥后重试。', PROVIDER_SCOPE_CHANGED);
      setFieldError('a9-provider-error', message);
      revealProviderErrorSection(message, error?.code);
    } finally {
      setButtonBusy(button, false);
    }
  }

  async function probeProvider() {
    if (state.browse && browseBlocked('修改模型设置')) return null;
    setFieldError('a9-provider-error', '');
    setSettingsResult('a9-provider-result', '');
    if (!currentProvider().configured || el('a9-provider-key').value || el('a9-provider-header-value').value
      || providerFormSignature() !== state.savedProviderFields) {
      const message = '测试连接使用已保存的配置。请先点「保存并连接」测试当前填写的设置。';
      setFieldError('a9-provider-error', message);
      return { ok: false, error: { message } };
    }
    const revision = state.providerRevision;
    const generation = state.snapshotGeneration;
    const scope = state.snapshot?.scope;
    const isCurrent = () => revision === state.providerRevision && (!scope || (
      generation === state.snapshotGeneration && scope.workspaceId === state.snapshot?.scope?.workspaceId
      && scope.conversationId === state.snapshot?.scope?.conversationId));
    const stale = { ok: false, error: { code: 'A9_PROVIDER_PROBE_STALE' } };
    const button = el('a9-provider-probe');
    setButtonBusy(button, true, '正在测试…', '测试连接');
    try {
      const response = await a9.probeProvider();
      const rejectedCode = response && response.ok !== true && response.error && response.error.code;
      if (!isCurrent() || rejectedCode === 'A9_PROVIDER_PROBE_STALE') return stale;
      if (rejectedCode === 'A9_SCOPE_REQUIRED' || rejectedCode === 'A9_SCOPE_STALE' || rejectedCode === 'A9_SCOPE_INVALID') {
        // 请求没有到达模型服务：不改写连接状态，只说明下一步。
        setFieldError('a9-provider-error', settingsErrorMessage(response, '', PROVIDER_SCOPE_CHANGED));
        return { ok: false, error: { code: rejectedCode } };
      }
      const probe = response?.probe;
      const classification = response?.ok === true && probe?.ok === true
        ? (probe.hasToolCalling ? 'tool_calling' : 'chat_only')
        : 'unavailable';
      await refreshSnapshot(isCurrent);
      if (!isCurrent() || (response?.ok === true && currentProvider().probe?.classification !== classification)) return stale;
      if (classification === 'unavailable') {
        const message = redactDiagnostic(probe?.error || errorMessage(response, '连接测试失败，请稍后重试。')).slice(0, 500);
        setFieldError('a9-provider-error', message);
        setSettingsResult('a9-provider-result', '连接失败。请检查服务地址、密钥和网络（企业网络可在下方「高级连接参数 › 企业网络」设置代理或证书）。', 'warn');
        return { ok: false, error: { message } };
      }
      setSettingsResult('a9-provider-result', classification === 'tool_calling' ? '连接正常，可以开始了。'
        : '已连通，但这个模型不支持工具调用，无法读写文件或运行命令。请换用支持工具调用的模型。',
      classification === 'tool_calling' ? 'ok' : 'warn');
      return response;
    } catch (error) {
      if (!isCurrent() || error?.code === 'A9_PROVIDER_PROBE_STALE') return stale;
      const message = redactDiagnostic(errorMessage(error, '连接测试没有完成，请稍后重试。')).slice(0, 500);
      setFieldError('a9-provider-error', message);
      setSettingsResult('a9-provider-result', `连接测试没有完成：${message}`, 'warn');
      return { ok: false, error: { message } };
    } finally {
      setButtonBusy(button, false);
    }
  }

  function shellValues() {
    const kind = el('a9-shell-kind').value;
    const envOverlay = {};
    for (const rawLine of el('a9-shell-env').value.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const separator = line.indexOf('=');
      if (separator <= 0) throw new Error('环境覆盖必须使用 NAME=value，每行一项。');
      const name = line.slice(0, separator).trim();
      if (Object.prototype.hasOwnProperty.call(envOverlay, name)) throw new Error(`环境变量重复：${name}`);
      envOverlay[name] = line.slice(separator + 1);
    }
    return { kind, envOverlay };
  }

  async function applyShell() {
    if (state.browse && browseBlocked('修改 Shell 设置')) return null;
    setFieldError('a9-shell-settings-error', '');
    setSettingsResult('a9-shell-result', '');
    if (!state.snapshot) {
      setFieldError('a9-shell-settings-error', SHELL_WORKSPACE_REQUIRED);
      return null;
    }
    const button = el('a9-shell-apply');
    setButtonBusy(button, true, '正在保存…', '保存命令行设置');
    try {
      const values = shellValues();
      const response = await a9.configureShell(values);
      if (response && response.cancelled === true) { setSettingsResult('a9-shell-result', '已取消选择，设置没有改变。'); return; }
      if (!response || response.ok !== true) {
        setFieldError('a9-shell-settings-error', settingsErrorMessage(response, '命令行设置保存失败，请稍后重试。', SHELL_WORKSPACE_REQUIRED));
        return;
      }
      // 环境值不通过 snapshot/回执重新展示；再次修改时需输入完整覆盖。
      el('a9-shell-env').value = '';
      setSettingsResult('a9-shell-result', '已保存命令行设置。', 'ok');
      await refreshSnapshot();
      if (typeof showActionToast === 'function') showActionToast('命令行与工作区环境设置已保存');
    } catch (error) {
      setFieldError('a9-shell-settings-error', settingsErrorMessage(error, '命令行设置保存失败，请稍后重试。', SHELL_WORKSPACE_REQUIRED));
    } finally {
      setButtonBusy(button, false);
    }
  }

  /** ADR-0414：设置抽屉三页（WAI-ARIA tabs：左右方向键、Home/End 切换，只有当前页可 Tab 聚焦）。 */
  function selectSettingsTab(name, focus) {
    if (!SETTINGS_TAB_IDS.includes(name)) return;
    SETTINGS_TAB_IDS.forEach((tabName) => {
      const tab = el(`settings-tab-${tabName}`);
      const panel = el(`settings-panel-${tabName}`);
      const active = tabName === name;
      if (tab) {
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
      }
      if (panel) panel.hidden = !active;
    });
    state.settingsTab = name;
    const tab = el(`settings-tab-${name}`);
    if (focus && tab && typeof tab.focus === 'function') tab.focus();
  }

  /** 折叠区里的字段出错时展开它并把焦点移到该字段，避免错误藏在收起的区域里。 */
  function revealProviderField(id) {
    const field = el(id);
    if (!field) return;
    selectSettingsTab('model');
    const network = ['a9-provider-ca', 'a9-provider-header-name', 'a9-provider-header-value', 'a9-provider-proxy-host', 'a9-provider-proxy-port'];
    const advanced = ['a9-provider-composer-max', 'a9-provider-window', 'a9-provider-budget', 'a9-provider-request-timeout',
      'a9-provider-idle-timeout', 'a9-provider-images-mode'].concat(network);
    if (advanced.includes(id) && el('a9-provider-advanced')) el('a9-provider-advanced').open = true;
    if (network.includes(id) && el('a9-provider-network')) el('a9-provider-network').open = true;
    if (typeof field.focus === 'function') field.focus();
  }
  function revealProviderErrorSection(message, code) {
    if (String(code) === '103') return revealProviderField('a9-provider-ca');
    const fields = [
      [/proxy.*port|代理.*端口/i, 'proxy-port'],
      [/proxy|代理/i, 'proxy-host'],
      [/caBundle|\bCA\b|证书|TLS|certificate/i, 'ca'],
      [/(header|请求头).*值|header value/i, 'header-value'],
      [/header|请求头/i, 'header-name'],
      [/idleTimeout|空闲超时/i, 'idle-timeout'],
      [/timeout|超时/i, 'request-timeout'],
      [/budget|预算/i, 'budget'],
      [/context|上下文/i, 'window'],
      [/composer|输入框/i, 'composer-max'],
      [/image|图片/i, 'images-mode'],
    ];
    const match = fields.find(([pattern]) => pattern.test(message));
    if (match) revealProviderField('a9-provider-' + match[1]);
  }

  /** 工作区与技能页、命令行环境：没有工作区时禁用并说明下一步；模型连接页不受影响。 */
  function renderSettingsWorkspace(snapshot) {
    const workspace = snapshot && snapshot.workspaceRoot ? String(snapshot.workspaceRoot) : '';
    const ready = Boolean(snapshot && snapshot.status === 'ready');
    const status = el('settings-workspace-state');
    if (status) {
      status.dataset.state = !snapshot ? 'none' : ready ? 'ready' : 'restricted';
      status.textContent = !snapshot
        ? '尚未打开工作区。模型连接不受影响，可在「模型连接」中配置和测试；内置办公技能和命令行环境需要先打开工作区。'
        : ready
          ? `当前工作区：${workspace || '-'}（权限：${snapshot.modeScope === 'conversation' && snapshot.mode === 'read_only' ? '只读并行'
            : snapshot.mode === 'full_access' && snapshot.autoApprove === true ? '完全访问' : modeLabel(snapshot.mode)}）`
          : `当前工作区：${workspace || '-'}。运行环境受限，暂时只能查看；请打开诊断查看原因。`;
    }
    setHidden('settings-open-workspace', Boolean(snapshot));
    const shellLocked = !snapshot;
    // 只在“有 / 无工作区”切换时改禁用状态，避免轮询刷新把正在保存的按钮重新启用。
    if (state.settingsShellLocked !== shellLocked) {
      state.settingsShellLocked = shellLocked;
      ['a9-shell-kind', 'a9-shell-env', 'a9-shell-apply'].forEach((id) => {
        const node = el(id);
        if (node) node.disabled = shellLocked;
      });
    }
    setHidden('a9-shell-workspace-note', !shellLocked);
    if (shellLocked) {
      text('a9-shell-settings-state', '打开工作区后自动识别（安装包自带 BusyBox ash 时优先使用），无需设置。');
      text('a9-shell-summary', '打开工作区后可用');
      setFieldError('a9-shell-settings-error', '');
      setSettingsResult('a9-shell-result', '');
    }
  }

  // ------------------------------------------------------------------
  // A9-81 阶段 2（ADR-0400、ADR-0416）：检查器「知识库」页与消息「存入知识库」。
  // 只经过 a9.knowledge.* 窄请求，渲染层从不读取 .knowledge/ 或索引库。写入分两步：主进程先生成
  // 完整预览（每个拟写入文件的全部字节），用户核对后按预览摘要确认；未确认的内容不会写入。
  // 只读分析下新增、编辑与废弃全部禁用（主进程同样拒绝），状态、同步与检索照常可用。
  // ------------------------------------------------------------------
  function knowledgeState() {
    if (!state.knowledge) {
      state.knowledge = {
        key: '', generation: 0, loaded: false,
        status: null, statusLoading: false, statusError: '', statusToken: 0, uncoveredStart: 0, uncoveredStarts: [],
        syncing: false, syncRunId: 0, cancelling: false, syncNote: '', syncTone: 'info',
        search: { query: '', sources: 'all', includeSuperseded: false, items: [], nextStart: null, total: 0, loading: false, ran: false, note: '', token: 0 },
        memories: { filter: 'active', items: [], nextStart: null, total: 0, counts: null, loading: false, error: '', token: 0 },
        detail: null, detailToken: 0, write: null,
      };
    }
    return state.knowledge;
  }
  function knowledgeAccess(snapshot) {
    if (!snapshot || !snapshot.workspaceRoot) return 'no_workspace';
    if (snapshot.status !== 'ready') return 'unavailable';
    if (state.browse) return 'browse';
    return snapshot.mode === 'full_access' ? 'writable' : 'read_only';
  }
  function knowledgeReadable() {
    const access = knowledgeAccess(state.snapshot);
    return access === 'writable' || access === 'read_only' || access === 'browse';
  }
  function knowledgeApi(name) {
    const method = a9 ? a9[name] : undefined;
    return typeof method === 'function' ? method : null;
  }
  async function knowledgeRequest(name, args) {
    const method = knowledgeApi(name);
    if (!method) return { ok: false, error: { code: 'A9_ACTION_UNAVAILABLE', message: '当前版本不支持知识库面板。' } };
    try { return await method(...args); }
    catch (error) { return { ok: false, transportError: true, error: { code: error && error.code, message: error && error.message } }; }
  }
  /** 作用域与权限错误换成中文的下一步，不显示裸错误码。 */
  function knowledgeErrorText(response, fallback) {
    const error = response && response.error ? response.error : response;
    const code = error && typeof error.code === 'string' ? error.code : '';
    if (code === 'A9_SCOPE_REQUIRED' || code === 'A9_WORKSPACE_REQUIRED') return '请先打开一个本地工作区。';
    if (code === 'A9_SCOPE_STALE' || code === 'A9_SCOPE_INVALID') return '工作区或对话刚刚发生变化，请稍后重试。';
    if (code === 'A9_MODE_READ_ONLY') return '当前为只读分析，不能写入知识库；请点顶部「权限」切换为可写模式后重试。';
    if (code === 'A9_CONVERSATION_BUSY') return '当前对话正在运行任务，请等本轮结束后再写入知识库。';
    if (code === 'A9_AUDIT_PERSISTENCE_FAILED') return '必需记录保存失败，后续写入已暂停。请核对「改动」和记忆列表，修复持久化问题后重新打开工作区。';
    if (code === 'A9_OFFICE_BUSY') return '知识库索引正被其他任务使用，请稍后再试。';
    if (code === 'A9_PAYLOAD_INVALID') return '填写的内容不符合要求，请检查标题、正文与标签后重试。';
    return errorMessage(response, fallback);
  }
  function knowledgeTime(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toLocaleString() : '';
  }
  function knowledgeElement(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = String(value);
    return node;
  }
  /** 与主进程一致的 UTF-8 字节数（单独的代理项按替换字符 3 字节计）。 */
  function utf8Length(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length && (value.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    }
    return bytes;
  }
  function knowledgeLocationText(location) {
    if (!location || typeof location !== 'object') return '';
    const parts = [];
    if (location.kind === 'memory' && location.id) parts.push(`记忆 ${location.id}`);
    if (location.sheet !== undefined) parts.push(`工作表「${location.sheet}」`);
    if (location.page !== undefined) parts.push(`第 ${location.page} 页`);
    if (location.slide !== undefined) parts.push(`第 ${location.slide} 张幻灯片`);
    if (location.row !== undefined) parts.push(`第 ${location.row} 行`);
    if (location.line !== undefined) parts.push(`第 ${location.line} 行`);
    if (location.paragraph !== undefined) parts.push(`第 ${location.paragraph} 段`);
    if (location.part !== undefined) parts.push(`第 ${location.part} 部分`);
    if (location.kind === 'mail_subject') parts.push('邮件主题');
    if (Array.isArray(location.headingPath) && location.headingPath.length) parts.push(location.headingPath.join(' › '));
    if (!parts.length) {
      Object.keys(location).filter(key => key !== 'kind' && ['string', 'number'].includes(typeof location[key])).slice(0, 4)
        .forEach(key => parts.push(`${key} ${location[key]}`));
    }
    return parts.join(' · ');
  }
  function knowledgeSourceLabel(entry) {
    const label = typeof entry.label === 'string' ? entry.label.replace(/^\[|\]$/g, '') : '';
    return label || KNOWLEDGE_SOURCE_LABELS[entry.category] || '资料';
  }
  function notifyKnowledgeAccess(access) {
    if (access === 'browse') { browseBlocked('写入知识库'); return; }
    if (access === 'read_only') {
      showToast('当前为只读分析', '只读分析下不能写入知识库。切换为可写权限后再试。',
        state.snapshot ? { label: '切换权限', run: () => configureModeDialog(state.snapshot, true) } : null, 'info');
      return;
    }
    showToast(access === 'no_workspace' ? '请先打开工作区' : '运行环境暂不可用', KNOWLEDGE_ACCESS_TEXT[access] || '', null, 'info');
  }

  /** 快照变化时：空态、只读态、写入入口与消息按钮的可用性；工作区变化时清空旧工作区的面板数据。 */
  function renderKnowledgeAvailability(snapshot) {
    const access = knowledgeAccess(snapshot);
    const known = access === 'writable' || access === 'read_only' || access === 'browse';
    const ks = knowledgeState();
    const key = known ? String(snapshot.workspaceRoot) : '';
    // 快照轮询会频繁调用本函数：只在工作区或权限变化时重绘面板，避免反复重建列表。
    const changed = ks.key !== key || ks.renderedAccess !== access;
    if (ks.key !== key) resetKnowledge(key);
    text('knowledge-empty', known ? '' : KNOWLEDGE_ACCESS_TEXT[access]);
    setHidden('knowledge-empty', known);
    setHidden('knowledge-body', !known);
    const writable = access === 'writable';
    text('knowledge-readonly-note', writable || !known ? '' : KNOWLEDGE_ACCESS_TEXT[access]);
    setHidden('knowledge-readonly-note', writable || !known);
    const newButton = el('knowledge-memory-new');
    if (newButton) {
      newButton.disabled = !writable;
      newButton.title = writable ? '新增一条已确认记忆（先预览再确认）' : (KNOWLEDGE_ACCESS_TEXT[access] || '');
    }
    renderKnowledgeDetailActions();
    syncKnowledgeCaptureButtons(access);
    const write = ks.write;
    if (write && !write.busy && changed) {
      // 表单打开期间权限变化：改为只读时禁用预览与确认并说明原因；恢复可写时还原按钮。
      const reason = KNOWLEDGE_ACCESS_TEXT[access] || KNOWLEDGE_ACCESS_TEXT.read_only;
      const errorNode = el('knowledge-write-error');
      if (!writable) setFieldError('knowledge-write-error', reason);
      else if (errorNode && Object.values(KNOWLEDGE_ACCESS_TEXT).includes(errorNode.textContent)) setFieldError('knowledge-write-error', '');
      showKnowledgeWriteStep(write.preview ? 'preview' : 'edit');
    }
    if (changed) {
      ks.renderedAccess = access;
      renderKnowledgeStatus();
      renderKnowledgeSearch();
    }
  }
  function resetKnowledge(key) {
    const ks = knowledgeState();
    ks.key = key;
    ks.generation += 1;
    ks.loaded = false;
    ks.status = null;
    ks.statusLoading = false;
    ks.statusError = '';
    ks.uncoveredStart = 0;
    ks.uncoveredStarts = [];
    ks.syncing = false;
    ks.cancelling = false;
    ks.syncNote = '';
    ks.syncTone = 'info';
    const input = el('knowledge-search-input');
    if (input) input.value = '';
    clearKnowledgeSearch();
    Object.assign(ks.memories, { items: [], nextStart: null, total: 0, counts: null, loading: false, error: '', truncated: false });
    ks.detail = null;
    clearKnowledgeWrite();
    renderKnowledgeMemories();
    renderKnowledgeDetail();
  }
  function loadKnowledgePanel() {
    if (!knowledgeReadable()) return;
    const ks = knowledgeState();
    ks.loaded = true;
    void loadKnowledgeStatus(ks.uncoveredStart);
    void loadKnowledgeMemories(true);
  }

  async function loadKnowledgeStatus(start, previousStarts = knowledgeState().uncoveredStarts) {
    const ks = knowledgeState();
    if (!knowledgeReadable() || ks.syncing) return;
    const generation = ks.generation;
    const token = ++ks.statusToken;
    ks.statusLoading = true;
    renderKnowledgeStatus();
    const response = await knowledgeRequest('getKnowledgeStatus', [{ uncoveredStart: start || 0, uncoveredLimit: KNOWLEDGE_PAGE }]);
    if (generation !== ks.generation || token !== ks.statusToken) return;
    ks.statusLoading = false;
    if (response && response.ok && response.status) {
      ks.status = response.status;
      ks.statusError = '';
      ks.uncoveredStart = start || 0;
      ks.uncoveredStarts = previousStarts;
    } else {
      ks.statusError = `知识库状态读取失败：${knowledgeErrorText(response, '请稍后重试')}`;
    }
    renderKnowledgeStatus();
  }
  function knowledgeReasonSummary(uncovered) {
    const byReason = uncovered.byReason || {};
    return Object.keys(byReason).filter(reason => byReason[reason] > 0)
      .map(reason => `${KNOWLEDGE_REASON_LABELS[reason] || reason} ${byReason[reason]}`).join(' · ');
  }
  function renderKnowledgeStatus() {
    const ks = knowledgeState();
    const status = ks.status;
    const initialized = Boolean(status && status.initialized);
    let badge = '未读取';
    if (ks.syncing) badge = ks.cancelling ? '正在取消…' : '同步中…';
    else if (ks.statusLoading) badge = '读取中…';
    else if (status && !initialized) badge = '尚未建立';
    else if (status) badge = status.lastSyncAt ? '已同步' : '尚未同步';
    text('knowledge-sync-state', badge);
    const badgeNode = el('knowledge-sync-state');
    if (badgeNode && badgeNode.dataset) badgeNode.dataset.state = ks.syncing ? 'syncing' : '';
    const files = initialized ? status.indexedFiles : null;
    const memories = initialized ? status.memories || {} : null;
    text('knowledge-stat-files', files ? files.total : '-');
    text('knowledge-stat-files-detail', files ? `文档 ${files.document} · 知识卡 ${files.wiki} · 记忆 ${files.memory}` : '');
    text('knowledge-stat-chunks', initialized ? status.chunks : '-');
    text('knowledge-stat-memories', memories ? memories.active || 0 : '-');
    text('knowledge-stat-memories-detail', memories ? `已废止 ${memories.superseded || 0}` : '');
    text('knowledge-stat-synced', initialized ? (knowledgeTime(status.lastSyncAt) || '尚未同步') : '-');
    let freshness = '';
    if (status && !initialized) freshness = '工作目录尚未创建，暂无可索引的文件。首次在此工作区保存文件后再同步。';
    else if (initialized && status.freshness) {
      const changed = status.freshness.changedFiles || 0;
      const removed = status.freshness.removedFiles || 0;
      freshness = changed || removed
        ? `有 ${changed} 个文件变更、${removed} 个文件移除尚未进入索引；点「立即同步」更新。` : '索引与工作区文件一致。';
      if (status.freshness.scanComplete === false) freshness += '文件数量超过单次检查上限，部分文件未检查。';
    }
    text('knowledge-freshness', freshness);
    setHidden('knowledge-freshness', !freshness);
    setFieldError('knowledge-error', ks.statusError);
    const sync = el('knowledge-sync');
    if (sync) {
      sync.disabled = ks.syncing || !knowledgeReadable();
      sync.textContent = ks.syncing ? '同步中…' : '立即同步';
      if (typeof sync.setAttribute === 'function') sync.setAttribute('aria-busy', ks.syncing ? 'true' : 'false');
    }
    const cancel = el('knowledge-sync-cancel');
    if (cancel) {
      cancel.hidden = !ks.syncing;
      cancel.disabled = ks.cancelling;
    }
    const result = el('knowledge-sync-result');
    if (result) {
      result.textContent = ks.syncNote;
      result.hidden = !ks.syncNote;
      if (result.dataset) result.dataset.tone = ks.syncTone;
    }
    renderKnowledgeUncovered();
  }
  function renderKnowledgeUncovered() {
    const ks = knowledgeState();
    const uncovered = ks.status && ks.status.initialized ? ks.status.uncovered : null;
    const total = uncovered ? uncovered.total : 0;
    text('knowledge-uncovered-count', total);
    const parts = [];
    if (uncovered) {
      parts.push(total ? `共 ${total} 个文件没有进入索引。` : '所有可识别的文件都已进入索引。');
      const reasons = knowledgeReasonSummary(uncovered);
      if (reasons) parts.push(`原因：${reasons}。`);
      if (uncovered.redacted) parts.push(`其中 ${uncovered.redacted} 个文件疑似含敏感信息，路径已隐藏。`);
    }
    text('knowledge-uncovered-summary', parts.join(''));
    const list = el('knowledge-uncovered-list');
    if (list && typeof list.replaceChildren === 'function') {
      list.replaceChildren();
      for (const item of uncovered ? uncovered.items : []) {
        const row = knowledgeElement('li', 'knowledge-uncovered-item');
        const redacted = item.redacted || item.reason === 'SENSITIVE_DATA_BLOCKED' || String(item.path).startsWith('[redacted]:');
        const path = knowledgeElement('span', 'knowledge-uncovered-path', redacted ? '已隐藏的路径（疑似含敏感信息）' : item.path);
        if (!redacted) path.title = item.path;
        row.appendChild(path);
        row.appendChild(knowledgeElement('span', 'knowledge-reason', KNOWLEDGE_REASON_LABELS[item.reason] || item.reason));
        list.appendChild(row);
      }
    }
    const start = ks.uncoveredStart;
    const hasPrevious = ks.uncoveredStarts.length > 0;
    const hasNext = Number.isSafeInteger(uncovered?.nextStart) && uncovered.nextStart > start;
    const shown = uncovered ? uncovered.items.length : 0;
    text('knowledge-uncovered-page', shown ? `显示 ${start + 1}–${start + shown} / ${total}` : '');
    const prev = el('knowledge-uncovered-prev');
    if (prev) prev.disabled = ks.statusLoading || !hasPrevious;
    const next = el('knowledge-uncovered-next');
    if (next) next.disabled = ks.statusLoading || !hasNext;
    setHidden('knowledge-uncovered-pager', !hasPrevious && !hasNext);
  }
  function pageKnowledgeUncovered(direction) {
    const ks = knowledgeState();
    const uncovered = ks.status && ks.status.initialized ? ks.status.uncovered : null;
    if (!uncovered || ks.statusLoading || ks.syncing) return;
    if (direction > 0 && Number.isSafeInteger(uncovered.nextStart) && uncovered.nextStart > ks.uncoveredStart) {
      void loadKnowledgeStatus(uncovered.nextStart, [...ks.uncoveredStarts, ks.uncoveredStart]);
    } else if (direction < 0 && ks.uncoveredStarts.length) {
      const previous = ks.uncoveredStarts.slice(0, -1);
      void loadKnowledgeStatus(ks.uncoveredStarts[previous.length], previous);
    }
  }

  function knowledgeSyncSummary(sync) {
    if (sync.status === 'uninitialized') return '工作目录尚未创建，没有可同步的文件。';
    const facts = [];
    if (sync.scannedFiles !== undefined) facts.push(`检查 ${sync.scannedFiles} 个文件`);
    if (sync.processedFiles !== undefined) facts.push(`新处理 ${sync.processedFiles} 个`);
    if (sync.unchangedFiles !== undefined) facts.push(`未变化 ${sync.unchangedFiles} 个`);
    if (sync.removedFiles) facts.push(`移除 ${sync.removedFiles} 个`);
    if (sync.totalChunks !== undefined) facts.push(`切片共 ${sync.totalChunks} 个`);
    facts.push(`未覆盖 ${sync.uncoveredTotal || 0} 个`);
    if (Number.isFinite(sync.durationMs)) facts.push(`用时 ${(sync.durationMs / 1000).toFixed(1)} 秒`);
    const lead = sync.status === 'partial'
      ? `本次同步未处理完全部文件${sync.pendingFiles ? `（还剩 ${sync.pendingFiles} 个）` : ''}，可再次点「立即同步」继续：`
      : '同步完成：';
    return `${lead}${facts.join('，')}。只更新了应用数据中的索引缓存，没有改动工作区文件。`;
  }
  async function runKnowledgeSync() {
    const ks = knowledgeState();
    if (ks.syncing || !knowledgeReadable()) return;
    const generation = ks.generation;
    const syncRunId = ++ks.syncRunId;
    ks.syncing = true;
    ks.cancelling = false;
    ks.statusToken += 1;
    ks.statusLoading = false;
    ks.syncNote = '正在同步知识库索引…只更新应用数据中的索引缓存，不改动工作区文件。';
    ks.syncTone = 'info';
    renderKnowledgeStatus();
    const response = await knowledgeRequest('syncKnowledge', []);
    if (generation !== ks.generation || syncRunId !== ks.syncRunId) return;
    ks.syncing = false;
    ks.cancelling = false;
    if (response && response.ok && response.sync) {
      ks.syncNote = knowledgeSyncSummary(response.sync);
      ks.syncTone = response.sync.status === 'partial' ? 'warn' : 'success';
    } else if (response && response.cancelled) {
      ks.syncNote = errorMessage(response, '已取消同步。');
      ks.syncTone = 'warn';
    } else {
      ks.syncNote = `同步失败：${knowledgeErrorText(response, '请稍后重试')}`;
      ks.syncTone = 'error';
    }
    invalidateKnowledgeSearch();
    renderKnowledgeStatus();
    void loadKnowledgeStatus(0, []);
    void loadKnowledgeMemories(true);
  }
  async function cancelKnowledgeSync() {
    const ks = knowledgeState();
    if (!ks.syncing || ks.cancelling) return;
    const { generation, syncRunId } = ks;
    ks.cancelling = true;
    renderKnowledgeStatus();
    const response = await knowledgeRequest('cancelKnowledgeSync', []);
    if (generation !== ks.generation || syncRunId !== ks.syncRunId || !ks.syncing) return;
    if (!response || !response.ok || !response.cancelled) {
      ks.cancelling = false;
      ks.syncNote = response && response.ok ? '同步已经结束，无需取消。' : `取消失败：${knowledgeErrorText(response, '请稍后重试')}`;
      ks.syncTone = 'warn';
    }
    renderKnowledgeStatus();
  }

  function clearKnowledgeSearch(note = '') {
    const search = knowledgeState().search;
    search.token += 1;
    Object.assign(search, { query: '', items: [], nextStart: null, total: 0, loading: false, ran: false, note });
    renderKnowledgeSearch();
  }
  function invalidateKnowledgeSearch() {
    const search = knowledgeState().search;
    const query = String(el('knowledge-search-input')?.value || '').trim();
    clearKnowledgeSearch(query && (search.loading || search.ran) ? '知识库可能已更新，请重新检索。' : '');
  }

  async function runKnowledgeSearch(more) {
    const ks = knowledgeState();
    const search = ks.search;
    if (!knowledgeReadable()) return;
    if (!more) {
      const input = el('knowledge-search-input');
      const query = input ? String(input.value || '').trim() : '';
      if (!query) {
        clearKnowledgeSearch('请输入要检索的关键词。');
        return;
      }
      const source = el('knowledge-search-source');
      const superseded = el('knowledge-search-superseded');
      search.query = query.slice(0, 256);
      search.sources = source && KNOWLEDGE_SOURCES.includes(source.value) ? source.value : 'all';
      search.includeSuperseded = Boolean(superseded && superseded.checked);
      search.items = [];
      search.nextStart = null;
    } else if (search.nextStart === null || search.nextStart === undefined || search.loading) return;
    const generation = ks.generation;
    const token = ++search.token;
    const payload = { query: search.query, sources: search.sources, includeSuperseded: search.includeSuperseded, limit: 10,
      ...(more ? { start: search.nextStart } : {}) };
    search.loading = true;
    search.note = '正在检索…';
    renderKnowledgeSearch();
    const response = await knowledgeRequest('searchKnowledge', [payload]);
    if (generation !== ks.generation || token !== search.token) return;
    search.loading = false;
    search.ran = true;
    if (!response || !response.ok || !response.search) {
      search.note = `检索失败：${knowledgeErrorText(response, '请稍后重试')}`;
      renderKnowledgeSearch();
      return;
    }
    const result = response.search;
    search.items = more ? search.items.concat(result.items || []) : (result.items || []);
    search.total = result.total || 0;
    search.nextStart = result.nextStart === undefined ? null : result.nextStart;
    const scope = `${KNOWLEDGE_SOURCE_FILTER_LABELS[search.sources] || '全部'}${search.includeSuperseded ? '（含已废止）' : ''}`;
    if (!result.initialized) search.note = '工作目录尚未创建，暂无可检索的内容。';
    else if (!search.items.length) search.note = `在「${scope}」中没有找到相关内容。`;
    else search.note = `在「${scope}」中找到 ${search.total} 条结果，显示 ${search.items.length} 条。`;
    if (result.freshness && result.freshness.status === 'partial') search.note += '仍有变更文件未进入索引，需要完整结果时先点「立即同步」。';
    renderKnowledgeSearch();
  }
  function renderKnowledgeSearch() {
    const search = knowledgeState().search;
    text('knowledge-search-state', search.note);
    const go = el('knowledge-search-go');
    if (go) go.disabled = search.loading || !knowledgeReadable();
    const list = el('knowledge-search-results');
    if (list && typeof list.replaceChildren === 'function') {
      list.replaceChildren();
      for (const entry of search.items) {
        const item = knowledgeElement('li', 'knowledge-hit');
        if (item.dataset) item.dataset.category = String(entry.category || '');
        const head = knowledgeElement('div', 'knowledge-hit-head');
        head.appendChild(knowledgeElement('span', 'knowledge-source', knowledgeSourceLabel(entry)));
        head.appendChild(knowledgeElement('span', 'knowledge-hit-path', entry.path));
        if (entry.memory && entry.memory.status === 'superseded') head.appendChild(knowledgeElement('span', 'knowledge-superseded', '已废止'));
        item.appendChild(head);
        const location = knowledgeLocationText(entry.location);
        if (location) item.appendChild(knowledgeElement('p', 'knowledge-hit-location', `位置：${location}`));
        item.appendChild(knowledgeElement('p', 'knowledge-hit-text', entry.text));
        const meta = [];
        if (entry.indexedAt) meta.push(`索引于 ${knowledgeTime(entry.indexedAt)}`);
        if (entry.fileSha256) meta.push(`文件 SHA-256 ${String(entry.fileSha256).slice(0, 12)}…`);
        if (meta.length) item.appendChild(knowledgeElement('p', 'knowledge-hit-meta', meta.join(' · ')));
        const memoryId = entry.location && entry.location.kind === 'memory' ? entry.location.id : '';
        if (memoryId) {
          const open = knowledgeElement('button', 'knowledge-link', '查看记忆');
          open.type = 'button';
          open.addEventListener('click', () => { void openKnowledgeMemory(memoryId); });
          item.appendChild(open);
        }
        list.appendChild(item);
      }
    }
    const more = el('knowledge-search-more');
    if (more) {
      more.hidden = search.nextStart === null || search.nextStart === undefined || search.nextStart > 199;
      more.disabled = search.loading;
    }
  }

  async function loadKnowledgeMemories(reset) {
    const ks = knowledgeState();
    const list = ks.memories;
    if (!knowledgeReadable()) return;
    const filter = el('knowledge-memory-filter');
    if (filter && KNOWLEDGE_MEMORY_FILTERS.includes(filter.value)) list.filter = filter.value;
    const start = reset ? 0 : list.nextStart;
    if (!reset && (start === null || start === undefined || list.loading)) return;
    const generation = ks.generation;
    const token = ++list.token;
    list.loading = true;
    renderKnowledgeMemories();
    const response = await knowledgeRequest('listKnowledgeMemories', [{ status: list.filter, start, limit: KNOWLEDGE_PAGE }]);
    if (generation !== ks.generation || token !== list.token) return;
    list.loading = false;
    if (!response || !response.ok || !response.memories) {
      list.error = `记忆列表读取失败：${knowledgeErrorText(response, '请稍后重试')}`;
      renderKnowledgeMemories();
      return;
    }
    const page = response.memories;
    list.items = reset ? (page.items || []) : list.items.concat(page.items || []);
    list.nextStart = page.nextStart === undefined ? null : page.nextStart;
    list.total = page.total || 0;
    list.counts = page.counts || null;
    list.truncated = page.truncated === true;
    list.error = '';
    renderKnowledgeMemories();
  }
  function renderKnowledgeMemories() {
    const list = knowledgeState().memories;
    const counts = list.counts;
    text('knowledge-memory-count', counts ? (counts.active || 0) : 0);
    setHidden('knowledge-memory-count', !counts);
    const host = el('knowledge-memory-list');
    if (host && typeof host.replaceChildren === 'function') {
      host.replaceChildren();
      for (const memory of list.items) {
        const item = knowledgeElement('li', 'knowledge-memory');
        if (item.dataset) item.dataset.status = String(memory.status || '');
        const head = knowledgeElement('div', 'knowledge-memory-head');
        const open = knowledgeElement('button', 'knowledge-memory-open', memory.title);
        open.type = 'button';
        open.setAttribute('aria-label', `查看记忆：${memory.title}`);
        open.addEventListener('click', () => { void openKnowledgeMemory(memory.id); });
        head.appendChild(open);
        head.appendChild(knowledgeElement('span', 'knowledge-memory-status', memory.status === 'superseded' ? '已废止' : '有效'));
        item.appendChild(head);
        const meta = [knowledgeTime(memory.updatedAt), Array.isArray(memory.tags) && memory.tags.length ? `标签：${memory.tags.join('、')}` : '']
          .filter(Boolean).join(' · ');
        if (meta) item.appendChild(knowledgeElement('p', 'knowledge-memory-meta', meta));
        if (memory.excerpt) item.appendChild(knowledgeElement('p', 'knowledge-memory-excerpt', memory.excerpt));
        host.appendChild(item);
      }
    }
    let empty = '';
    if (list.error) empty = list.error;
    else if (list.loading && !list.items.length) empty = '正在读取已存记忆…';
    else if (!list.items.length) empty = list.filter === 'superseded' ? '没有已废止的记忆。' : '还没有已存记忆。可以在对话回复下点「存入知识库」，或点「新增记忆」。';
    text('knowledge-memory-empty', empty);
    setHidden('knowledge-memory-empty', !empty);
    const unavailable = counts ? counts.unavailable || 0 : 0;
    const notes = [];
    if (unavailable) notes.push(`有 ${unavailable} 个记忆文件无法读取（格式无效或疑似含敏感信息），已从列表中隐藏。`);
    if (list.truncated) notes.push('记忆文件较多。此列表只读取按文件名排序的最后 500 个记忆文件。');
    text('knowledge-memory-note', notes.join(''));
    setHidden('knowledge-memory-note', !notes.length);
    const more = el('knowledge-memory-more');
    if (more) {
      more.hidden = list.nextStart === null || list.nextStart === undefined;
      more.disabled = list.loading;
    }
  }

  async function openKnowledgeMemory(id) {
    const ks = knowledgeState();
    if (!knowledgeReadable() || typeof id !== 'string') return;
    const generation = ks.generation;
    const token = ++ks.detailToken;
    ks.detail = { id, loading: true };
    renderKnowledgeDetail();
    const response = await knowledgeRequest('getKnowledgeMemory', [id]);
    if (generation !== ks.generation || token !== ks.detailToken) return;
    ks.detail = response && response.ok && response.memory
      ? { id, memory: response.memory, chain: Array.isArray(response.chain) ? response.chain : [] }
      : { id, error: `读取记忆失败：${knowledgeErrorText(response, '请稍后重试')}` };
    renderKnowledgeDetail();
    const heading = el('knowledge-detail-title');
    if (heading && typeof heading.focus === 'function' && ks.detail.memory) heading.focus();
  }
  function renderKnowledgeDetail() {
    const detail = knowledgeState().detail;
    setHidden('knowledge-memory-detail', !detail);
    const memory = detail?.memory;
    text('knowledge-detail-title', memory ? memory.title : detail ? (detail.loading ? '正在读取记忆…' : '无法读取记忆') : '');
    const meta = [];
    if (memory) {
      meta.push(`ID ${memory.id}`, memory.status === 'superseded' ? '已废止' : '有效');
      if (memory.createdAt) meta.push(`创建于 ${knowledgeTime(memory.createdAt)}`);
      if (memory.updatedAt) meta.push(`更新于 ${knowledgeTime(memory.updatedAt)}`);
      if (Array.isArray(memory.tags) && memory.tags.length) meta.push(`标签：${memory.tags.join('、')}`);
      if (memory.sourceSessionId) meta.push(`来源对话 ${memory.sourceSessionId}`);
      if (memory.supersedes) meta.push(`替代 ${memory.supersedes}`);
      if (memory.supersededBy) meta.push(`已被 ${memory.supersededBy} 替代`);
      if (memory.supersededReason) meta.push(`废止原因：${memory.supersededReason}`);
    }
    text('knowledge-detail-meta', memory ? meta.join(' · ') : (detail?.error || ''));
    const chain = el('knowledge-detail-chain');
    if (chain && typeof chain.replaceChildren === 'function') {
      chain.replaceChildren();
      const links = memory && detail.chain.length > 1 ? detail.chain : [];
      for (const link of links) {
        const item = knowledgeElement('li', link.current ? 'knowledge-chain-item current' : 'knowledge-chain-item');
        if (link.unavailable) item.textContent = `${link.id}（无法读取）`;
        else if (link.current) item.textContent = `${link.title}（当前查看 · ${link.status === 'superseded' ? '已废止' : '有效'}）`;
        else {
          const open = knowledgeElement('button', 'knowledge-link', `${link.title}（${link.status === 'superseded' ? '已废止' : '有效'}）`);
          open.type = 'button';
          open.addEventListener('click', () => { void openKnowledgeMemory(link.id); });
          item.appendChild(open);
        }
        chain.appendChild(item);
      }
      chain.hidden = !links.length;
    }
    text('knowledge-detail-body', memory ? memory.markdown : '');
    setHidden('knowledge-detail-body', !memory);
    renderKnowledgeDetailActions();
  }
  function renderKnowledgeDetailActions() {
    const detail = knowledgeState().detail;
    const memory = detail && detail.memory;
    const access = knowledgeAccess(state.snapshot);
    const editable = Boolean(memory && memory.status === 'active');
    const reason = access === 'writable' ? '' : (KNOWLEDGE_ACCESS_TEXT[access] || '');
    for (const id of ['knowledge-detail-edit', 'knowledge-detail-retire']) {
      const button = el(id);
      if (!button) continue;
      button.hidden = !editable;
      button.disabled = !editable || access !== 'writable';
      button.title = reason;
    }
  }

  function syncKnowledgeCaptureButtons(access) {
    if (!state.streamDom || typeof state.streamDom.forEach !== 'function') return;
    state.streamDom.forEach(block => syncKnowledgeCaptureButton(block, access));
  }
  function syncKnowledgeCaptureButton(block, access) {
    const button = block && block.knowledgeButton;
    if (!button) return;
    const writable = access === 'writable';
    button.setAttribute('aria-disabled', writable ? 'false' : 'true');
    button.title = writable ? '把这条回复存为知识库记忆：先核对完整预览，确认后才写入，可在「改动」中撤销。'
      : (access === 'read_only' ? '只读分析下不能写入知识库，请先点顶部「权限」切换为可写模式。' : (KNOWLEDGE_ACCESS_TEXT[access] || ''));
  }
  function knowledgeFirstLine(value) {
    const line = String(value || '').split(/\r?\n/).map(item => item.replace(/^[\s#>*\-\d.、]+/, '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
    const chars = Array.from(line);
    return chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : line;
  }
  function captureMessageToKnowledge(block) {
    const access = knowledgeAccess(state.snapshot);
    if (access !== 'writable') { notifyKnowledgeAccess(access); return; }
    const message = String(block.outcomeMessage || '');
    const marker = message.indexOf(DETAIL_MARKER);
    const content = (marker < 0 ? message : message.slice(0, marker)).trim();
    openKnowledgeWrite({ mode: 'save', origin: 'message', content,
      title: knowledgeFirstLine(block.outcomeRequest) || knowledgeFirstLine(content) || '对话结论' });
  }

  /** 写入表单：save（新增，或带 supersedes 的新版本）/ retire（废弃）。两步：生成预览 → 核对后确认。 */
  function openKnowledgeWrite(options) {
    const access = knowledgeAccess(state.snapshot);
    if (access !== 'writable') { notifyKnowledgeAccess(access); return; }
    const dialog = el('knowledge-write-dialog');
    if (!dialog) return;
    const ks = knowledgeState();
    if (ks.write) closeKnowledgeWrite();
    const mode = options.mode === 'retire' ? 'retire' : 'save';
    ks.write = { mode, origin: options.origin || 'panel', supersedes: options.supersedes || '', memoryId: options.memoryId || '',
      preview: null, busy: false, generation: ks.generation };
    const title = mode === 'retire' ? '废弃这条记忆' : options.supersedes ? '编辑为新版本' : '存入知识库';
    text('knowledge-write-title', title);
    text('knowledge-write-intro', mode === 'retire'
      ? '废弃只把这条记忆标记为已废止并记录原因，正文保留，不删除文件。先生成预览，核对将写入工作区的完整内容后再确认。'
      : '先生成预览，核对将写入工作区的完整内容后再确认；确认前不会写入任何文件。写入后可在「改动」中撤销。');
    const source = [];
    if (ks.write.origin === 'message') source.push(`来源：当前对话的一条回复（对话 ${state.activeConversationId || '-'}）。标题与正文已按回复填好，可先修改。`);
    if (options.supersedes) source.push(`新版本会替代 ${options.supersedes}，旧版本标记为已废止，正文保留。`);
    if (mode === 'retire') source.push(`将废弃：${options.memoryTitle || options.memoryId}（${options.memoryId}）`);
    text('knowledge-write-source', source.join(''));
    setHidden('knowledge-write-source', !source.length);
    const name = el('knowledge-write-name');
    if (name) name.value = options.title || '';
    const content = el('knowledge-write-content');
    if (content) content.value = options.content || '';
    const tags = el('knowledge-write-tags');
    if (tags) tags.value = Array.isArray(options.tags) ? options.tags.join('，') : '';
    const reason = el('knowledge-write-reason');
    if (reason) reason.value = '';
    setHidden('knowledge-write-fields', mode === 'retire');
    setHidden('knowledge-write-reason-field', mode !== 'retire');
    setFieldError('knowledge-write-error', '');
    showKnowledgeWriteStep('edit');
    openDialog(dialog);
    const focus = el(mode === 'retire' ? 'knowledge-write-reason' : 'knowledge-write-name');
    if (focus && typeof focus.focus === 'function') focus.focus();
  }
  function showKnowledgeWriteStep(step) {
    const write = knowledgeState().write;
    const previewing = step === 'preview';
    setHidden('knowledge-write-edit', previewing);
    setHidden('knowledge-write-preview', !previewing);
    setHidden('knowledge-write-back', !previewing);
    setHidden('knowledge-write-preview-button', previewing);
    setHidden('knowledge-write-confirm', !previewing);
    const writable = knowledgeAccess(state.snapshot) === 'writable';
    const confirm = el('knowledge-write-confirm');
    if (confirm) {
      confirm.textContent = write && write.mode === 'retire' ? '确认废弃' : '确认写入';
      confirm.disabled = !previewing || !writable || !(write && write.preview);
    }
    updateKnowledgeDraftBytes();
  }
  function updateKnowledgeDraftBytes() {
    const write = knowledgeState().write;
    const content = el('knowledge-write-content');
    const bytes = content ? utf8Length(String(content.value || '')) : 0;
    const over = bytes > KNOWLEDGE_CONTENT_BYTES;
    text('knowledge-write-bytes', `正文 ${bytes} / ${KNOWLEDGE_CONTENT_BYTES} 字节${over ? '：超过单条记忆上限，请删减后再预览。' : ''}`);
    const counter = el('knowledge-write-bytes');
    if (counter && counter.dataset) counter.dataset.tone = over ? 'error' : '';
    const previewButton = el('knowledge-write-preview-button');
    if (previewButton && write && !write.busy) {
      previewButton.disabled = knowledgeAccess(state.snapshot) !== 'writable' || (write.mode !== 'retire' && over);
    }
  }
  function knowledgeDraftPayload() {
    const write = knowledgeState().write;
    if (write.mode === 'retire') {
      const reason = String((el('knowledge-write-reason') || {}).value || '').trim();
      if (!reason) return { error: '请填写废弃原因。' };
      if (reason.length > 500) return { error: '废弃原因不能超过 500 字。' };
      return { payload: { operation: 'supersede', id: write.memoryId, reason } };
    }
    const title = String((el('knowledge-write-name') || {}).value || '').replace(/\s+/g, ' ').trim();
    const content = String((el('knowledge-write-content') || {}).value || '');
    if (!title) return { error: '请填写标题。' };
    if (title.length > 120) return { error: '标题不能超过 120 字。' };
    if (!content.trim()) return { error: '请填写正文。' };
    const bytes = utf8Length(content);
    if (bytes > KNOWLEDGE_CONTENT_BYTES) return { error: `正文 ${bytes} 字节，超过 ${KNOWLEDGE_CONTENT_BYTES} 字节上限，已拒绝；请删减后再预览。` };
    const tags = [];
    for (const tag of String((el('knowledge-write-tags') || {}).value || '').split(/[,，;；\n]/)) {
      const value = tag.trim();
      if (value && !tags.includes(value)) tags.push(value);
    }
    if (tags.length > 16) return { error: '标签最多 16 个。' };
    if (tags.some(tag => tag.length > 32)) return { error: '每个标签不能超过 32 字。' };
    return { payload: { operation: 'save', title, content, ...(tags.length ? { tags } : {}), ...(write.supersedes ? { supersedes: write.supersedes } : {}) } };
  }
  /** 渲染层再核一次：每个文件都带完整正文，且字节数与主进程声明一致；否则不允许确认。 */
  function knowledgePreviewComplete(preview) {
    return Boolean(preview && typeof preview.planId === 'string' && /^[a-f0-9]{64}$/.test(String(preview.bindingSha256 || ''))
      && Array.isArray(preview.writes) && preview.writes.length
      && preview.writes.every(write => typeof write.content === 'string' && utf8Length(write.content) === write.bytes));
  }
  async function previewKnowledgeWrite() {
    const ks = knowledgeState();
    const write = ks.write;
    if (!write || write.busy || write.preview) return;
    if (knowledgeAccess(state.snapshot) !== 'writable') { setFieldError('knowledge-write-error', KNOWLEDGE_ACCESS_TEXT.read_only); return; }
    const draft = knowledgeDraftPayload();
    if (draft.error) { setFieldError('knowledge-write-error', draft.error); return; }
    const generation = ks.generation;
    setFieldError('knowledge-write-error', '');
    const button = el('knowledge-write-preview-button');
    write.busy = true;
    setButtonBusy(button, true, '正在生成预览…');
    const response = await knowledgeRequest('previewKnowledgeMemory', [draft.payload]);
    if (ks.write !== write) {
      if (generation === ks.generation && response?.ok && response.preview) {
        void knowledgeRequest('discardKnowledgePreview', [response.preview.planId]);
      }
      return;
    }
    write.busy = false;
    setButtonBusy(button, false);
    if (!response || !response.ok || !response.preview) {
      setFieldError('knowledge-write-error', `无法生成预览：${knowledgeErrorText(response, '请稍后重试')}`);
      updateKnowledgeDraftBytes();
      return;
    }
    if (!knowledgePreviewComplete(response.preview)) {
      void knowledgeRequest('discardKnowledgePreview', [response.preview.planId]);
      setFieldError('knowledge-write-error', '预览没有包含全部拟写入内容，已拒绝；请重新生成预览。');
      return;
    }
    write.preview = response.preview;
    renderKnowledgePreview(response.preview);
    showKnowledgeWriteStep('preview');
    const summary = el('knowledge-write-summary');
    if (summary && typeof summary.focus === 'function') summary.focus();
  }
  function renderKnowledgePreview(preview) {
    const write = knowledgeState().write;
    const memory = preview.memory || {};
    const total = preview.writes.reduce((sum, item) => sum + item.bytes, 0);
    const facts = [
      ['操作', write.mode === 'retire' ? '废弃记忆（标记为已废止，正文保留）' : memory.supersedes ? '保存新版本并替代旧记忆' : '新增记忆'],
      ['标题', memory.title || '-'],
      ['记忆 ID', memory.id || '-'],
      ['记忆文件', memory.path || '-'],
    ];
    if (memory.supersedes) facts.push(['替代关系', `新版本 ${memory.id} 替代 ${memory.supersedes}；旧版本标记为已废止`]);
    if (write.mode === 'retire') facts.push(['替代关系', `${memory.id} 将标记为已废止${memory.supersededBy ? `，由 ${memory.supersededBy} 替代` : ''}`]);
    if (Array.isArray(memory.tags) && memory.tags.length) facts.push(['标签', memory.tags.join('、')]);
    facts.push(['来源对话', preview.sourceConversationId || '-']);
    facts.push(['拟写入', `${preview.writes.length} 个文件，共 ${total} 字节（下方为全部内容）`]);
    facts.push(['预览摘要', `${String(preview.bindingSha256).slice(0, 16)}…（确认时须一致）`]);
    const summary = el('knowledge-write-summary');
    if (summary && typeof summary.replaceChildren === 'function') {
      summary.replaceChildren();
      for (const [label, value] of facts) {
        const row = knowledgeElement('div');
        row.appendChild(knowledgeElement('dt', '', label));
        row.appendChild(knowledgeElement('dd', '', value));
        summary.appendChild(row);
      }
    }
    const files = el('knowledge-write-files');
    if (files && typeof files.replaceChildren === 'function') {
      files.replaceChildren();
      for (const item of preview.writes) {
        const section = knowledgeElement('section', 'knowledge-preview-file');
        section.appendChild(knowledgeElement('h3', '', `${item.kind === 'create' ? '新建' : '修改'} ${item.path}`));
        section.appendChild(knowledgeElement('p', 'knowledge-preview-meta', `${item.bytes} 字节 · SHA-256 ${String(item.sha256).slice(0, 16)}…`));
        const body = knowledgeElement('pre', 'knowledge-preview-content', item.content);
        body.tabIndex = 0;
        body.setAttribute('aria-label', `${item.path} 的完整拟写入内容`);
        section.appendChild(body);
        files.appendChild(section);
      }
    }
  }
  function backToKnowledgeDraft() {
    const write = knowledgeState().write;
    if (!write || write.busy) return;
    if (write.preview) void knowledgeRequest('discardKnowledgePreview', [write.preview.planId]);
    write.preview = null;
    setFieldError('knowledge-write-error', '');
    showKnowledgeWriteStep('edit');
  }
  async function confirmKnowledgeWrite() {
    const ks = knowledgeState();
    const write = ks.write;
    if (!write || write.busy || !write.preview) return;
    if (knowledgeAccess(state.snapshot) !== 'writable') { setFieldError('knowledge-write-error', KNOWLEDGE_ACCESS_TEXT.read_only); return; }
    const { planId, bindingSha256 } = write.preview;
    const button = el('knowledge-write-confirm');
    write.busy = true;
    setButtonBusy(button, true, '正在写入…');
    const response = await knowledgeRequest('confirmKnowledgeMemory', [planId, bindingSha256]);
    if (ks.write !== write) return;
    write.busy = false;
    setButtonBusy(button, false);
    if (!response || !response.result) {
      const code = response?.error?.code;
      // 只有已收到的执行前拒绝才证明这次确认没有写入文件。
      const refused = !response?.transportError && [
        'A9_ACTION_UNAVAILABLE', 'A9_SCOPE_REQUIRED', 'A9_SCOPE_INVALID', 'A9_SCOPE_STALE', 'A9_WORKSPACE_REQUIRED',
        'A9_PAYLOAD_INVALID', 'A9_MODE_READ_ONLY', 'A9_CONVERSATION_BUSY', 'A9_KNOWLEDGE_UNAVAILABLE',
        'A9_KNOWLEDGE_PREVIEW_STALE', 'KNOWLEDGE_TARGET_CHANGED', 'A9_AUDIT_PERSISTENCE_FAILED',
      ].includes(code);
      void knowledgeRequest('discardKnowledgePreview', [planId]);
      write.preview = null;
      showKnowledgeWriteStep('edit');
      if (refused) {
        setFieldError('knowledge-write-error', `${code === 'A9_KNOWLEDGE_PREVIEW_STALE' ? '' : '写入失败：'}${knowledgeErrorText(response, '请稍后重试')}`
          + '没有写入任何文件。');
      } else {
        setFieldError('knowledge-write-error', '无法确认写入结果。请先核对「改动」和记忆列表，再决定是否重新预览。');
        refreshKnowledgeAfterWrite(ks.detail?.memory?.id);
      }
      return;
    }
    write.preview = null;
    closeKnowledgeWrite();
    const result = response.result;
    const memory = result.memory || {};
    const index = response.index;
    const indexText = !index ? '' : index.status === 'completed' ? '索引已更新。' : '索引稍后更新，可点「立即同步」。';
    const openChanges = { label: '查看改动', run: () => openInspector('changes') };
    const canUndo = result.turnRecorded === true && result.checkpointStatus === 'recorded' && result.recovery === 'recorded';
    const undoText = canUndo ? '可在「改动」中撤销本次写入。' : '';
    if (response.ok) {
      showToast(write.mode === 'retire' ? '已废弃这条记忆' : '已存入知识库',
        `${memory.title ? `「${memory.title}」已更新。` : ''}${undoText}${indexText}`, openChanges, 'info');
    } else if (response.error?.code === 'A9_AUDIT_PERSISTENCE_FAILED') {
      const written = result.writes.filter(item => item.status === 'succeeded').length;
      showToast('知识库持久化失败', `已写入 ${written} 个文件。${knowledgeErrorText(response)}`, openChanges, 'error');
    } else {
      showToast('写入没有全部完成', `状态：${result.status}${result.code ? `（${result.code}）` : ''}。${undoText || '请先核对「改动」和记忆列表。'}`, openChanges, 'error');
    }
    refreshKnowledgeAfterWrite(memory.id);
  }
  function refreshKnowledgeAfterWrite(memoryId) {
    const ks = knowledgeState();
    invalidateKnowledgeSearch();
    if (ks.loaded) {
      void loadKnowledgeStatus(0, []);
      void loadKnowledgeMemories(true);
      if (ks.detail && memoryId) void openKnowledgeMemory(memoryId);
    }
  }
  function closeKnowledgeWrite() {
    const ks = knowledgeState();
    const write = ks.write;
    if (write && write.busy && write.preview) return;
    if (write && write.preview) void knowledgeRequest('discardKnowledgePreview', [write.preview.planId]);
    clearKnowledgeWrite();
  }
  function clearKnowledgeWrite() {
    knowledgeState().write = null;
    for (const id of ['knowledge-write-name', 'knowledge-write-content', 'knowledge-write-tags', 'knowledge-write-reason']) {
      const field = el(id);
      if (field) field.value = '';
    }
    text('knowledge-write-summary', '');
    text('knowledge-write-files', '');
    text('knowledge-write-source', '');
    setFieldError('knowledge-write-error', '');
    setButtonBusy(el('knowledge-write-preview-button'), false);
    setButtonBusy(el('knowledge-write-confirm'), false);
    showKnowledgeWriteStep('edit');
    const dialog = el('knowledge-write-dialog');
    if (dialog && (dialog.open || !dialog.hidden)) closeDialog(dialog);
  }

  function bindKnowledgePanel() {
    const on = (id, type, handler) => { const node = el(id); if (node) node.addEventListener(type, handler); };
    on('knowledge-refresh', 'click', () => loadKnowledgePanel());
    on('knowledge-sync', 'click', () => { void runKnowledgeSync(); });
    on('knowledge-sync-cancel', 'click', () => { void cancelKnowledgeSync(); });
    on('knowledge-uncovered-prev', 'click', () => pageKnowledgeUncovered(-1));
    on('knowledge-uncovered-next', 'click', () => pageKnowledgeUncovered(1));
    on('knowledge-search-form', 'submit', (event) => { event.preventDefault(); void runKnowledgeSearch(false); });
    on('knowledge-search-more', 'click', () => { void runKnowledgeSearch(true); });
    on('knowledge-memory-filter', 'change', () => { void loadKnowledgeMemories(true); });
    on('knowledge-memory-more', 'click', () => { void loadKnowledgeMemories(false); });
    on('knowledge-memory-new', 'click', () => openKnowledgeWrite({ mode: 'save', origin: 'panel' }));
    on('knowledge-detail-close', 'click', () => {
      const ks = knowledgeState();
      ks.detail = null;
      ks.detailToken += 1;
      renderKnowledgeDetail();
    });
    on('knowledge-detail-edit', 'click', () => {
      const detail = knowledgeState().detail;
      const memory = detail && detail.memory;
      if (!memory || memory.status !== 'active') return;
      openKnowledgeWrite({ mode: 'save', origin: 'panel', title: memory.title, content: memory.body, tags: memory.tags, supersedes: memory.id });
    });
    on('knowledge-detail-retire', 'click', () => {
      const detail = knowledgeState().detail;
      const memory = detail && detail.memory;
      if (!memory || memory.status !== 'active') return;
      openKnowledgeWrite({ mode: 'retire', origin: 'panel', memoryId: memory.id, memoryTitle: memory.title });
    });
    on('knowledge-write-content', 'input', updateKnowledgeDraftBytes);
    on('knowledge-write-preview-button', 'click', () => { void previewKnowledgeWrite(); });
    on('knowledge-write-confirm', 'click', () => { void confirmKnowledgeWrite(); });
    on('knowledge-write-back', 'click', backToKnowledgeDraft);
    on('knowledge-write-cancel', 'click', closeKnowledgeWrite);
    // <form method="dialog"> 的隐式提交会直接关闭对话框：改为“编辑步骤里 Enter 生成预览”，确认仍须点按钮。
    on('knowledge-write-form', 'submit', (event) => {
      event.preventDefault();
      const write = knowledgeState().write;
      if (write && !write.preview) void previewKnowledgeWrite();
    });
    on('knowledge-write-dialog', 'cancel', (event) => { event.preventDefault(); closeKnowledgeWrite(); });
  }

  function selectTab(name, focus) {
    if (!INSPECTOR_TAB_IDS.includes(name) || !el(`inspector-tab-${name}`)) return;
    INSPECTOR_TAB_IDS.forEach((tabName) => {
      const tab = el(`inspector-tab-${tabName}`);
      const panel = el(`inspector-panel-${tabName}`);
      if (!tab || !panel) return;
      const active = tabName === name;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.hidden = !active;
    });
    if (focus) el(`inspector-tab-${name}`).focus();
    state.inspectorTab = name;
    autoLoadInspector(name, true);
  }

  function currentInspectorTab() { return state.inspectorTab || 'files'; }
  function inspectorScopeKey() {
    const snapshot = state.snapshot;
    return snapshot ? `${snapshot.workspaceRoot || ''}\u0000${snapshot.activeConversationId || ''}` : '';
  }
  /**
   * 消灭“手动刷新”：切到检查器某一页、切换工作区/对话、轮次结束时自动读取该页数据。
   * force=true 表示用户刚切到这一页（总是取最新）；否则只在该页尚未为当前对话读取时补读。
   * 所有读取都是只读的有界 IPC，失败只在本页行内提示，不打断用户。
   */
  function autoLoadInspector(name, force) {
    const snapshot = state.snapshot;
    if (!snapshot || state.browse || !snapshot.workspaceRoot) return;
    // 检查器收起时不在后台读取；再次打开时会自动补读。
    if (!force && !inspectorVisible()) return;
    const key = inspectorScopeKey();
    if (name === 'files') {
      if (force || state.inspectorLoadedFor.files !== key) {
        // 同一对话内刷新保留用户当前浏览的目录，不把阅读位置拉回根目录。
        const samePlace = state.explorerScopeKey === key;
        const load = state.explorerSessionId || snapshot.workdir
          ? refreshWorkspace(samePlace ? state.explorerPath : '')
          : ensureExplorerSession(snapshot.workspaceRoot);
        Promise.resolve(load).catch((error) => {
          text('workspace-tree-empty', `文件列表读取失败：${errorMessage(error, '请稍后重试')}。可点右上角的刷新图标重试。`);
          setHidden('workspace-tree-empty', false);
        });
      }
    } else if (name === 'changes') {
      // Git 状态显示在“改动”页；“环境”页不需要启动 Git 进程。
      if (force || state.inspectorLoadedFor.git !== key) void refreshGit();
    } else if (name === 'knowledge') {
      // A9-81 阶段 2：切到「知识库」页总是读取最新状态与记忆列表；只读请求，不建目录、不写工作区。
      if (typeof loadKnowledgePanel === 'function' && (force || !knowledgeState().loaded)) loadKnowledgePanel();
    }
    if ((name === 'activity' || name === 'files') && !state.eventsLoaded && !state.eventsLoading && state.activeConversationId) {
      void loadConversationEvents();
    }
  }

  function inspectorIsDrawer() { return root.innerWidth < 1200; }
  function navigationIsDrawer() { return root.innerWidth < 800; }
  /**
   * A9-19（Win7 探索性运行发现）：对话切换/新建与工作区选择后只收起窄屏抽屉；桌面宽度下保持用户当前的
   * 左栏开合状态，不再因这些操作把桌面左栏折叠（A9-16 U05）。
   */
  function dismissNavigationDrawer() {
    if (navigationIsDrawer() && el('navigation-rail').classList.contains('open')) closeNavigation();
  }
  function workbenchRoot() { return typeof document.querySelector === 'function' ? document.querySelector('.workbench') : null; }
  function setWorkbenchPaneClass(name, on) {
    const wb = workbenchRoot();
    if (!wb || !wb.classList || typeof wb.classList.toggle !== 'function') return;
    wb.classList.toggle(name, on);
  }
  function paneContainsFocus(pane) {
    return Boolean(pane && pane.contains && document.activeElement && pane.contains(document.activeElement));
  }
  function openInspector(tabName) {
    if (tabName) selectTab(tabName, false);
    else root.setTimeout(() => { autoLoadInspector(currentInspectorTab(), false); }, 0);
    if (!inspectorIsDrawer()) {
      // A9-16 U03/U04/U05：桌面四态只切换状态类，不重建 DOM，保留滚动与焦点上下文。
      setWorkbenchPaneClass('inspector-closed', false);
      el('inspector').classList.remove('open');
      el('inspector-backdrop').hidden = true;
      el('open-inspector').setAttribute('aria-expanded', 'true');
      return;
    }
    setWorkbenchPaneClass('inspector-closed', false);
    state.lastFocused = document.activeElement;
    el('inspector').classList.add('open');
    el('inspector-backdrop').hidden = false;
    el('open-inspector').setAttribute('aria-expanded', 'true');
    el('close-inspector').focus();
  }
  function closeInspector() {
    if (!inspectorIsDrawer()) {
      setWorkbenchPaneClass('inspector-closed', true);
      el('open-inspector').setAttribute('aria-expanded', 'false');
      if (paneContainsFocus(el('inspector'))) el('open-inspector').focus();
      return;
    }
    el('inspector').classList.remove('open');
    el('inspector-backdrop').hidden = true;
    el('open-inspector').setAttribute('aria-expanded', 'false');
    if (state.lastFocused && typeof state.lastFocused.focus === 'function') state.lastFocused.focus();
    state.lastFocused = null;
  }
  function toggleInspector() {
    if (inspectorIsDrawer()) {
      if (el('inspector').classList.contains('open')) closeInspector();
      else openInspector();
      return;
    }
    const wb = workbenchRoot();
    if (wb && wb.classList && wb.classList.contains('inspector-closed')) openInspector();
    else closeInspector();
  }
  function toggleNavigation() {
    if (navigationIsDrawer()) {
      if (el('navigation-rail').classList.contains('open')) closeNavigation();
      else openNavigation();
      return;
    }
    const wb = workbenchRoot();
    if (wb && wb.classList && wb.classList.contains('rail-closed')) openNavigation();
    else closeNavigation();
  }
  function openNavigation() {
    if (!navigationIsDrawer()) {
      setWorkbenchPaneClass('rail-closed', false);
      el('navigation-rail').classList.remove('open');
      el('navigation-backdrop').hidden = true;
      el('open-navigation').setAttribute('aria-expanded', 'true');
      return;
    }
    setWorkbenchPaneClass('rail-closed', false);
    state.lastFocused = document.activeElement;
    el('navigation-rail').classList.add('open');
    el('navigation-backdrop').hidden = false;
    el('open-navigation').setAttribute('aria-expanded', 'true');
    el('close-navigation').focus();
  }
  function closeNavigation() {
    if (!navigationIsDrawer()) {
      setWorkbenchPaneClass('rail-closed', true);
      el('open-navigation').setAttribute('aria-expanded', 'false');
      if (paneContainsFocus(el('navigation-rail'))) el('open-navigation').focus();
      return;
    }
    el('navigation-rail').classList.remove('open');
    el('navigation-backdrop').hidden = true;
    el('open-navigation').setAttribute('aria-expanded', 'false');
    if (state.lastFocused && typeof state.lastFocused.focus === 'function') state.lastFocused.focus();
    state.lastFocused = null;
  }
  // ------------------------------------------------------------------
  // A9-82（ADR-0405）Batch 3：同屏双对话。后端只有一个活动对话（IPC 作用域校验不变），
  // 所以“焦点栏”就是活动对话：完整、实时、可操作。另一栏保留失焦时的只读快照，
  // 加上目录摘要里的实时状态；点它即按现有流程激活该对话，两栏位置不变。
  // 分屏状态只在本窗口内存中，不落库。
  // ------------------------------------------------------------------
  const SPLIT_RATIO_MIN = 30;
  const SPLIT_RATIO_MAX = 70;
  const SPLIT_NARROW_WIDTH = 1120;
  const SPLIT_LOCK_QUEUED = '同工作区 · 排队/只读';
  const SPLIT_PICKER_LIMIT = 8;

  function splitOtherSide(side) { return side === 'left' ? 'right' : 'left'; }
  function splitSideLabel(side) { return side === 'right' ? '右屏' : '左屏'; }
  function clampSplitRatio(value) {
    const number = Math.round(Number(value));
    return Number.isFinite(number) ? Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, number)) : 50;
  }
  function splitWorkspaceId(snapshot) {
    return (snapshot && snapshot.scope && snapshot.scope.workspaceId) || 'current';
  }
  /** 焦点栏对话的身份；key 与收件箱行一致（工作区 ID:对话 ID）。 */
  function splitIdentity(snapshot) {
    if (!snapshot || !snapshot.activeConversationId) return null;
    const workspaceId = splitWorkspaceId(snapshot);
    const conversation = (snapshot.conversations || []).find((item) => item && item.sessionId === snapshot.activeConversationId);
    return {
      key: `${workspaceId}:${snapshot.activeConversationId}`,
      workspaceId,
      conversationId: snapshot.activeConversationId,
      title: (conversation && conversation.title) || '新对话',
      workspaceName: pathName(snapshot.workspaceRoot || '') || '当前工作区',
    };
  }
  function splitInboxItem(key) {
    if (!state.snapshot || !key) return null;
    return classifyInbox(inboxConversations(state.snapshot)).find((item) => item.key === key) || null;
  }
  /** 写入槽位只读 Runtime 的判定结果：当前工作区读快照，其余工作区读目录摘要。 */
  function splitWriteHolder(snapshot, workspaceId) {
    if (!snapshot) return null;
    if (workspaceId === splitWorkspaceId(snapshot)) return (snapshot.writeSlot && snapshot.writeSlot.conversationId) || null;
    const workspace = (snapshot.workspaces || []).find((item) => item && item.workspaceId === workspaceId);
    return (workspace && workspace.writeSlot && workspace.writeSlot.conversationId) || null;
  }
  /**
   * 两栏的写入关系标签。不同工作区各有写入槽位：标“独立并行”。同一工作区只有一个写入槽位：
   * 没持有槽位的一栏标“同工作区 · 排队/只读”（输入框照常可用，写入由后端排队）。
   * 焦点栏顶栏较挤，只在它需要排队时才显示标签；关系说明放在另一栏子标题。
   */
  function splitLockLabels(snapshot, rich, other) {
    if (!rich || !other) return { rich: '', other: '' };
    if (rich.workspaceId !== other.workspaceId) return { rich: '', other: '独立并行' };
    const holder = splitWriteHolder(snapshot, rich.workspaceId);
    const queued = (conversationId) => Boolean(holder && holder !== conversationId);
    return {
      rich: queued(rich.conversationId) ? SPLIT_LOCK_QUEUED : '',
      other: queued(other.conversationId) ? SPLIT_LOCK_QUEUED : '同工作区',
    };
  }

  /** 只读快照：复制焦点栏对话区，去掉 id 与关联属性，表单控件禁用，子树不可聚焦、不进读屏。 */
  function splitFrozenCopy(source) {
    if (!source || typeof source.cloneNode !== 'function') return null;
    const copy = source.cloneNode(true);
    if (typeof copy.removeAttribute === 'function') copy.removeAttribute('id');
    copy.className = 'conversation split-frozen-copy';
    copy.setAttribute('aria-hidden', 'true');
    copy.setAttribute('tabindex', '-1');
    const nodes = typeof copy.querySelectorAll === 'function' ? Array.from(copy.querySelectorAll('*')) : [];
    for (const node of nodes) {
      ['id', 'for', 'name', 'aria-controls', 'aria-describedby', 'aria-labelledby', 'aria-live', 'aria-keyshortcuts', 'accesskey']
        .forEach((name) => node.removeAttribute(name));
      if (/^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) node.disabled = true;
      if (/^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY|DETAILS)$/.test(node.tagName) || node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
    }
    for (const toast of Array.from(typeof copy.querySelectorAll === 'function' ? copy.querySelectorAll('.a9-notice-toasts') : [])) toast.remove();
    for (const child of Array.from(copy.children || [])) child.setAttribute('inert', '');
    return copy;
  }

  /** 每次切换对话或工作区之前记下焦点栏快照（只在分屏打开时）；失焦后它留在原位置。 */
  function captureSplitRich() {
    const split = state.split;
    if (!split.open) { split.capture = null; return; }
    const identity = splitIdentity(state.snapshot);
    const source = el('conversation');
    split.capture = identity ? {
      ...identity,
      frozen: state.browse ? null : splitFrozenCopy(source),
      scrollTop: source && Number.isFinite(source.scrollTop) ? source.scrollTop : 0,
      capturedAt: Date.now(),
    } : null;
  }

  /**
   * renderSnapshot 在活动对话变化时调用：决定完整视图落在哪一栏。
   * - 新活动对话正是另一栏的对话（任何入口）：焦点移过去，原焦点栏留下快照，绝不重复打开。
   * - “在副屏打开”类操作：新对话进入另一栏并获得焦点，原焦点栏留下快照。
   * - 其余（左栏普通单击、新建、归档后切换）：在焦点栏原地打开，另一栏不变。
   */
  function resolveSplitFocus(snapshot) {
    const split = state.split;
    const next = splitIdentity(snapshot);
    const previous = split.rich;
    split.rich = next;
    if (!split.open || !next) return;
    const move = split.move;
    const toOther = Boolean(split.other && split.other.key === next.key);
    const openOther = Boolean(move && move.kind === 'open-other');
    const changed = Boolean(previous) && previous.key !== next.key;
    // 焦点栏原先没有对话（默认目录草稿未发出首条，或尚未打开工作区）时没有可留下的快照：
    // 回到另一栏的对话则焦点移过去、草稿栏回到选择列表；“在副屏打开/新建”则焦点栏移到所选一侧。
    if (!changed && !toOther && !(openOther && !previous)) return;
    split.move = null;
    const capture = !changed ? null : split.capture && split.capture.key === previous.key
      ? split.capture : { ...previous, frozen: null, scrollTop: 0, capturedAt: Date.now() };
    split.capture = null;
    if (!toOther && !openOther) return;
    split.richSide = splitOtherSide(split.richSide);
    split.other = capture;
    const after = move && move.after;
    if (after === 'close') closeSplitState();
    else if (after === 'maximize') split.maximized = true;
  }

  function closeSplitState() {
    const split = state.split;
    const restoreRail = split.restoreRail;
    resetSplitLive();
    Object.assign(split, { open: false, other: null, maximized: false, move: null, capture: null, restoreRail: false, pickerSignature: '' });
    // 退出双屏时恢复进入前的左栏展开状态（只在进入时因窄窗收起过的情况）。
    if (restoreRail && !navigationIsDrawer()) openNavigation();
  }

  function openSplit() {
    const split = state.split;
    if (split.open) {
      if (split.maximized) { split.maximized = false; renderSplit(); }
      return true;
    }
    if (!splitAvailable()) return false;
    if (state.browse && browseBlocked('分屏查看')) return false;
    Object.assign(split, { open: true, other: null, maximized: false, move: null, capture: null, richSide: 'left', ratio: 50,
      rich: splitIdentity(state.snapshot), restoreRail: false, pickerQuery: '', pickerSignature: '' });
    // Win7 小屏：<1120px 进入双屏时收起信息面板并临时收起左栏。
    if ((root.innerWidth || 0) < SPLIT_NARROW_WIDTH) {
      const wb = workbenchRoot();
      if (!navigationIsDrawer() && wb && wb.classList && !wb.classList.contains('rail-closed')) {
        split.restoreRail = true;
        closeNavigation();
      }
      if (el('inspector').classList.contains('open')) closeInspector();
      else if (!inspectorIsDrawer() && wb && wb.classList && !wb.classList.contains('inspector-closed')) closeInspector();
    }
    const search = el('split-picker-search');
    if (search) search.value = '';
    renderSplit();
    if (search && typeof search.focus === 'function') search.focus();
    return true;
  }

  function closeSplit() {
    closeSplitState();
    renderSplit();
    const toggle = el('split-toggle');
    if (toggle && !toggle.hidden && typeof toggle.focus === 'function') toggle.focus();
  }

  function toggleSplit() {
    if (state.workspaceOperation) return;
    if (state.split.open) closeSplit();
    else openSplit();
  }

  /** 切换到另一栏：按现有流程激活该对话（先保存草稿）。失败时两栏保持原状。 */
  async function focusOtherPane(after) {
    const split = state.split;
    const other = split.other;
    if (!split.open || !other || state.workspaceOperation) return null;
    if (state.browse && browseBlocked('切换分屏焦点')) return null;
    // 实时视图（ADR-0406）停在底部时，切换后也落在最新处；显示快照时以快照栏当前位置为准（零滚动丢失）。
    const host = el('split-frozen');
    const feedView = split.live && split.live.node && host && host.firstChild === split.live.node ? split.live.node : null;
    const followLatest = Boolean(feedView && feedView.scrollHeight - feedView.scrollTop - feedView.clientHeight < 32);
    const scrollTop = feedView ? null : other.frozen && Number.isFinite(other.frozen.scrollTop) && other.frozen.isConnected !== false
      ? other.frozen.scrollTop : other.scrollTop;
    split.move = { kind: 'focus', after: after || null };
    const locating = Boolean(state.locateTarget);
    let response = null;
    try {
      response = other.workspaceId === splitWorkspaceId(state.snapshot)
        ? await switchConversation(other.conversationId)
        : await activateWorkspace({ workspaceId: other.workspaceId, conversationId: other.conversationId });
    } finally {
      split.move = null;
    }
    renderSplit();
    if (response && response.ok === true) {
      // 回到之前看过的位置（零滚动丢失）；需要时把光标放进输入框或轻闪子顶栏。
      root.setTimeout(() => {
        // 切换时已定位到待审批/待回答卡片：不再用旧滚动位置盖掉定位。
        if (locating && !state.locateTarget) return;
        const conversation = el('conversation');
        if (conversation && followLatest) conversation.scrollTop = conversation.scrollHeight;
        else if (conversation && Number.isFinite(scrollTop) && scrollTop > 0) conversation.scrollTop = scrollTop;
      }, 0);
      if (after === 'compose') { const prompt = el('task-prompt'); if (prompt && typeof prompt.focus === 'function') prompt.focus(); }
      if (after === 'flash') flashSplitPane();
    }
    return response;
  }

  /** 把一个对话送进另一栏（并获得焦点）。已在某一栏打开时只切换焦点，不重复打开。 */
  async function openInOtherPane(target) {
    if (!target || !target.workspaceId || !target.conversationId) return null;
    if (state.workspaceOperation) return null;
    if (state.browse && browseBlocked('在副屏打开对话')) return null;
    if (!state.split.open && !openSplit()) return null;
    const split = state.split;
    const key = `${target.workspaceId}:${target.conversationId}`;
    if (split.rich && split.rich.key === key) { flashSplitPane(); return { ok: true, already: true }; }
    if (split.other && split.other.key === key) {
      const focused = await focusOtherPane('flash');
      return focused && focused.ok === true ? { ...focused, already: true } : focused;
    }
    split.move = { kind: 'open-other', after: null };
    let response = null;
    try {
      response = target.workspaceId === splitWorkspaceId(state.snapshot)
        ? await switchConversation(target.conversationId)
        : await activateWorkspace({ workspaceId: target.workspaceId, conversationId: target.conversationId });
    } finally {
      split.move = null;
    }
    renderSplit();
    return response;
  }

  function newConversationInOtherPane() {
    const split = state.split;
    if (!split.open || state.workspaceOperation) return;
    // 新建对话框关闭而未新建时（取消、Esc）在 close 事件里撤销这次意图。
    split.move = { kind: 'open-other', after: null, viaDialog: true };
    void createConversation();
  }

  function closeSplitPane(role) {
    const split = state.split;
    if (!split.open || state.workspaceOperation) return null;
    // 关掉另一栏（或最大化时“退出分屏”）：焦点栏成为唯一主屏。
    if (role === 'other' || split.maximized || !split.other) { closeSplit(); return null; }
    // 关掉焦点栏：另一栏的对话成为唯一主屏（需先激活它）。
    return focusOtherPane('close');
  }

  function swapSplit() {
    const split = state.split;
    if (!split.open || split.maximized) return;
    split.richSide = splitOtherSide(split.richSide);
    split.ratio = clampSplitRatio(100 - split.ratio);
    renderSplit();
  }

  function toggleSplitMaximize(role) {
    const split = state.split;
    if (!split.open || state.workspaceOperation) return null;
    if (split.maximized) { split.maximized = false; renderSplit(); return null; }
    if (role === 'rich') { split.maximized = true; renderSplit(); return null; }
    return split.other ? focusOtherPane('maximize') : null;
  }

  function flashSplitPane() {
    const header = document.querySelector('.conversation-header');
    if (!header || !header.classList) return;
    header.classList.remove('split-flash');
    void header.offsetWidth;
    header.classList.add('split-flash');
    if (state.split.flashTimer) root.clearTimeout(state.split.flashTimer);
    state.split.flashTimer = root.setTimeout(() => { header.classList.remove('split-flash'); }, 700);
  }

  function setSplitRatio(value) {
    state.split.ratio = clampSplitRatio(value);
    renderSplitLayout();
  }

  function splitRatioAt(clientX) {
    const rich = document.querySelector('.conversation-pane');
    const other = el('split-pane');
    if (!rich || !other) return state.split.ratio;
    const left = state.split.richSide === 'left' ? rich : other;
    const right = left === rich ? other : rich;
    const from = left.getBoundingClientRect();
    const to = right.getBoundingClientRect();
    const span = to.right - from.left;
    return span > 0 ? clampSplitRatio(((clientX - from.left) / span) * 100) : state.split.ratio;
  }

  function renderSplitLayout() {
    const split = state.split;
    const twoPanes = split.open && !split.maximized;
    // 每次快照都会走到这里；布局没变就不碰工作台节点。
    const layoutKey = split.open ? `${twoPanes ? 'two' : 'max'}:${split.richSide}:${split.ratio}` : 'closed';
    if (layoutKey === split.layoutKey) return;
    split.layoutKey = layoutKey;
    setWorkbenchPaneClass('split', twoPanes);
    setWorkbenchPaneClass('split-max', split.open && split.maximized);
    setWorkbenchPaneClass('split-rich-right', twoPanes && split.richSide === 'right');
    const wb = workbenchRoot();
    if (wb && wb.style && typeof wb.style.setProperty === 'function') {
      wb.style.setProperty('--split-a', `${split.ratio}fr`);
      wb.style.setProperty('--split-b', `${100 - split.ratio}fr`);
    }
    const divider = el('split-divider');
    if (divider) {
      divider.hidden = !twoPanes;
      divider.setAttribute('aria-valuenow', String(split.ratio));
      divider.setAttribute('aria-valuetext', `左屏 ${split.ratio}%`);
    }
  }

  function setSplitLock(node, label) {
    if (!node) return;
    node.hidden = !label;
    node.textContent = label;
    node.dataset.kind = label === SPLIT_LOCK_QUEUED ? 'queued' : label === '独立并行' ? 'parallel' : 'shared';
    node.title = label === SPLIT_LOCK_QUEUED
      ? '同一工作区的写入槽位正被另一栏的对话占用：本栏仍可输入，写入操作会排队，只读查询照常进行。'
      : label === '独立并行' ? '两栏属于不同工作区，各自独立运行。' : label ? '两栏属于同一工作区，写入操作按工作区单写入槽位依次进行。' : '';
  }

  function splitClock(time, seconds) {
    const date = new Date(time);
    if (!time || Number.isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}${seconds ? `:${pad(date.getSeconds())}` : ''}`;
  }

  function renderSplit() {
    renderSplitLayout();
    const split = state.split;
    const twoPanes = split.open && !split.maximized;
    const pane = el('split-pane');
    if (pane) pane.hidden = !twoPanes;
    const toggle = el('split-toggle');
    if (toggle) {
      const narrow = (root.innerWidth || 0) < SPLIT_MIN_WIDTH;
      toggle.hidden = split.open;
      toggle.disabled = narrow && !split.open;
      toggle.setAttribute('aria-pressed', String(split.open));
      toggle.title = narrow && !split.open ? '窗口宽度不足 800px，放大窗口后可分屏' : '分屏 · Ctrl+\\';
    }
    const richActions = el('split-rich-actions');
    if (richActions) richActions.hidden = !split.open;
    const richSwap = el('split-rich-swap');
    if (richSwap) richSwap.hidden = split.maximized;
    const richMax = el('split-rich-max');
    if (richMax) {
      const label = split.maximized ? '还原分屏' : '最大化本栏';
      richMax.setAttribute('aria-label', label);
      richMax.title = label;
      richMax.setAttribute('aria-pressed', String(split.maximized));
    }
    const richClose = el('split-rich-close');
    if (richClose) {
      const label = split.maximized || !split.other ? '退出分屏' : '关闭本栏';
      richClose.setAttribute('aria-label', label);
      richClose.title = label;
    }
    const locks = twoPanes ? splitLockLabels(state.snapshot, split.rich, split.other) : { rich: '', other: '' };
    setSplitLock(el('split-rich-lock'), locks.rich);
    setSplitLock(el('split-pane-lock'), locks.other);
    // 信息面板与查找跟随焦点栏，并标明绑定对象。
    const binding = el('inspector-binding');
    if (binding) {
      binding.hidden = !twoPanes || !split.rich;
      binding.textContent = twoPanes && split.rich ? `${splitSideLabel(split.richSide)} · ${split.rich.workspaceName}` : '';
    }
    const find = el('conversation-find-input');
    if (find) find.placeholder = twoPanes ? `在${splitSideLabel(split.richSide)}中查找…` : '在当前对话中查找…';
    if (pane && pane.setAttribute) pane.setAttribute('aria-busy', String(Boolean(split.move) || Boolean(state.workspaceOperation && twoPanes)));
    text('split-pane-side', splitSideLabel(splitOtherSide(split.richSide)));
    if (twoPanes) renderSplitOther();
  }

  function renderSplitOther() {
    const split = state.split;
    const other = split.other;
    const picker = el('split-picker');
    const host = el('split-frozen');
    const foot = el('split-pane-foot');
    const focusButton = el('split-pane-focus');
    if (!picker || !host || !foot || !focusButton) return;
    picker.hidden = Boolean(other);
    host.hidden = !other;
    foot.hidden = !other;
    const max = el('split-pane-max');
    if (max) max.disabled = !other;
    const workspaceTag = el('split-pane-workspace');
    const status = el('split-pane-status');
    if (!other) {
      text('split-pane-title', '选择要在副屏打开的对话');
      focusButton.disabled = true;
      focusButton.setAttribute('aria-label', `${splitSideLabel(splitOtherSide(split.richSide))}：选择要在副屏打开的对话`);
      focusButton.title = '';
      if (workspaceTag) workspaceTag.hidden = true;
      if (status) status.hidden = true;
      resetSplitLive();
      if (host.firstChild) host.replaceChildren();
      renderSplitPicker();
      return;
    }
    const side = splitSideLabel(splitOtherSide(split.richSide));
    const item = splitInboxItem(other.key);
    const title = (item && item.title) || other.title || '新对话';
    const live = item ? inboxStatus(item) : null;
    text('split-pane-title', title);
    focusButton.disabled = false;
    focusButton.setAttribute('aria-label', `切换到${side}：${title}${live ? `（${live.text}）` : ''}`);
    focusButton.title = `切换到${side}：${title}`;
    if (workspaceTag) {
      workspaceTag.hidden = false;
      workspaceTag.textContent = other.workspaceName || '';
      workspaceTag.title = other.workspaceName || '';
    }
    if (status) {
      // 默认目录草稿期间没有快照，目录状态未知：不显示状态，也不判定已离开活跃列表。
      const gone = !item && Boolean(state.snapshot);
      status.hidden = !live && !gone;
      status.textContent = live ? live.text : gone ? '已不在活跃列表' : '';
      status.dataset.kind = live ? live.kind : 'muted';
    }
    text('split-pane-compose', item && item.hasDraft ? '有未发送草稿 · 点击切换到此栏继续编辑' : '在此栏输入…（点击切换焦点）');
    // ADR-0406：目录摘要（状态、最近活动、标题）或读取 scope 变化、此前错过的信号，都会触发一次节流重读。
    const feed = splitLiveFor(other);
    const scope = splitLiveScope(state.snapshot, other);
    const directory = [item ? [item.activity, item.lastActivityAt, item.updatedAt, item.title].join('|') : 'gone',
      scope ? `${scope.workspaceId}:${scope.conversationId}` : 'none'].join('|');
    if (feed.directory !== directory || feed.stale) {
      feed.directory = directory;
      feed.stale = false;
      scheduleSplitLive();
    }
    text('split-pane-note', splitLiveNote(feed, other, Boolean(live && live.kind === 'running')));
    if (feed.loaded) {
      renderSplitLiveView(feed, host);
    } else if (other.frozen) {
      // 首次读取完成前（或读取失败时）仍显示失焦时的只读快照。
      if (host.firstChild !== other.frozen) {
        host.replaceChildren(other.frozen);
        if (Number.isFinite(other.scrollTop)) other.frozen.scrollTop = other.scrollTop;
      }
    } else {
      const message = feed.loading || (!feed.error && !feed.unavailable)
        ? '正在读取这一栏的实时内容…' : '这一栏的对话暂时不能实时显示。点击切换焦点后即可查看并继续。';
      const empty = host.firstChild && host.firstChild.className === 'split-empty' ? host.firstChild : document.createElement('p');
      empty.className = 'split-empty';
      empty.textContent = message;
      if (host.firstChild !== empty) host.replaceChildren(empty);
    }
  }

  // ------------------------------------------------------------------
  // A9-82（ADR-0406）：另一栏实时只读。经只读的 a9.conversation.browse（Runtime 复核目标归属、
  // 输出脱敏）读取另一栏对话最近的请求/答复与进行中轮次的已保存过程：同工作区借焦点栏的 scope，
  // 跨工作区用该驻留工作区自己的活动对话 scope（主进程只对这一个只读动作放宽到驻留工作区）。
  // 推送（模型分片、统计刷新除外）或目录摘要变化时节流重读，同一时刻最多一个读取在途；
  // 换目标、关闭分屏后迟到的回复一律丢弃。内容放在独立容器，不并入焦点栏的事件/事实缓存、
  // 草稿或任何写入状态；逐字流式文本不显示（只显示已保存记录）。
  // ------------------------------------------------------------------
  const SPLIT_LIVE_FACTS = 12;
  const SPLIT_LIVE_EVENTS = 120;
  const SPLIT_LIVE_SHOWN_EVENTS = 40;
  const SPLIT_LIVE_INTERVAL = 1000;
  const SPLIT_LIVE_QUIET_REASONS = new Set(['model_chunk', 'stats_refreshed']);
  const SPLIT_LIVE_EVENT_TYPES = new Set(['turn_started', 'plan_updated', 'approval_required', 'approval_resolved',
    'approval_invalidated', 'tool_start', 'tool_end', 'model_note', 'turn_failed']);

  /** 读取用的 scope：同工作区借焦点栏的活动 scope；跨工作区用目录里该驻留工作区的活动对话。 */
  function splitLiveScope(snapshot, other) {
    if (!other || !other.workspaceId || !other.conversationId) return null;
    if (!snapshot) {
      const previous = state.defaultConversationPending && state.defaultPreviousScope;
      return previous && previous.workspaceId === other.workspaceId ? previous : null;
    }
    if (other.workspaceId === splitWorkspaceId(snapshot)) {
      const scope = snapshot.scope;
      return scope && scope.workspaceId && scope.conversationId
        ? { workspaceId: scope.workspaceId, conversationId: scope.conversationId } : null;
    }
    const workspace = (snapshot.workspaces || []).find((item) => item && item.workspaceId === other.workspaceId);
    return workspace && workspace.opened && workspace.activeConversationId
      ? { workspaceId: workspace.workspaceId, conversationId: workspace.activeConversationId } : null;
  }

  function resetSplitLive() {
    const split = state.split;
    if (split.live && split.live.timer) root.clearTimeout(split.live.timer);
    split.live = null;
  }

  /** 另一栏目标对应的读取状态；目标变化即换新对象，旧对象的在途回复因此全部作废。 */
  function splitLiveFor(other) {
    const split = state.split;
    if (!split.live || split.live.key !== other.key) {
      resetSplitLive();
      split.live = { key: other.key, workspaceId: other.workspaceId, conversationId: other.conversationId,
        generation: 0, facts: [], events: [], hasMore: false, loaded: false, loading: false, queued: false, stale: false,
        error: '', unavailable: false, loadedAt: 0, startedAt: 0, timer: null, directory: '', signature: '', node: null };
    }
    return split.live;
  }

  function splitLiveShown() {
    const split = state.split;
    return Boolean(split.open && !split.maximized && split.other && split.live && split.live.key === split.other.key
      && (root.innerWidth || 0) >= SPLIT_MIN_WIDTH);
  }
  function splitLiveVisible() { return splitLiveShown() && !state.workspaceOperation; }

  /** 节流：读取在途时只记一笔；两次读取至少相隔 SPLIT_LIVE_INTERVAL；看不见时只记“待刷新”。 */
  function scheduleSplitLive() {
    const feed = state.split.live;
    if (!feed) return;
    if (!splitLiveVisible()) {
      feed.stale = true;
      // 切换对话/工作区进行中：结束后未必再渲染一次快照，稍后自行补读。
      if (state.workspaceOperation && splitLiveShown() && !feed.timer) {
        feed.timer = root.setTimeout(() => { feed.timer = null; if (state.split.live === feed) scheduleSplitLive(); }, SPLIT_LIVE_INTERVAL);
      }
      return;
    }
    if (feed.loading) { feed.queued = true; return; }
    if (feed.timer) return;
    const wait = Math.max(0, feed.startedAt + SPLIT_LIVE_INTERVAL - Date.now());
    if (wait === 0) { void loadSplitLive(feed); return; }
    feed.timer = root.setTimeout(() => { feed.timer = null; void loadSplitLive(feed); }, wait);
  }

  /** 推送路由：只看另一栏所在工作区；纯模型分片/统计刷新不触发（分片要到下一个事件才落库）。 */
  function noteSplitLivePush(payload) {
    const split = state.split;
    if (!split.live || !split.other) return;
    const reasons = payload && Array.isArray(payload.reasons) ? payload.reasons : [];
    if (reasons.length && reasons.every((reason) => SPLIT_LIVE_QUIET_REASONS.has(reason))) return;
    if (payload && payload.workspaceId && payload.workspaceId !== split.other.workspaceId) return;
    scheduleSplitLive();
  }

  async function loadSplitLive(feed) {
    const split = state.split;
    if (split.live !== feed || feed.loading) return null;
    // ADR-0406 单一在途：换目标后旧目标的读取未返回时，新目标只排队，旧读取结束后再放行。
    if (split.liveBusy) { feed.queued = true; return null; }
    if (!splitLiveVisible()) { scheduleSplitLive(); return null; }
    const scope = splitLiveScope(state.snapshot, split.other);
    feed.unavailable = !scope || !api || !api.a9 || typeof api.a9.forScope !== 'function';
    if (feed.unavailable) { renderSplitOther(); return null; }
    const generation = feed.generation + 1;
    feed.generation = generation;
    feed.loading = true;
    split.liveBusy = feed;
    feed.queued = false;
    feed.startedAt = Date.now();
    const isCurrent = () => state.split.live === feed && feed.generation === generation;
    try {
      const target = api.a9.forScope(scope);
      const facts = await target.browseConversation({ conversationId: feed.conversationId, kind: 'facts', limit: SPLIT_LIVE_FACTS });
      if (!isCurrent()) return null;
      if (!facts || facts.ok !== true || facts.conversationId !== feed.conversationId) throw facts || new Error('A9_BROWSE_FAILED');
      const events = await target.browseConversation({ conversationId: feed.conversationId, kind: 'events', limit: SPLIT_LIVE_EVENTS });
      if (!isCurrent()) return null;
      if (!events || events.ok !== true || events.conversationId !== feed.conversationId) throw events || new Error('A9_BROWSE_FAILED');
      feed.facts = (Array.isArray(facts.facts) ? facts.facts : []).filter((fact) => fact && typeof fact.taskId === 'string');
      feed.hasMore = facts.hasMore === true;
      feed.events = (Array.isArray(events.events) ? events.events : []).map(normalizeQueriedEvent).filter(Boolean)
        .sort((a, b) => a.eventId - b.eventId);
      feed.loaded = true;
      feed.error = '';
      feed.loadedAt = Date.now();
      return facts;
    } catch (error) {
      if (!isCurrent()) return null;
      const code = error && error.error ? error.error.code : error && error.code;
      // 传输层 message 未必经过脱敏，只保留固定格式的错误码。
      feed.error = typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'A9_BROWSE_FAILED';
      return null;
    } finally {
      if (split.liveBusy === feed) split.liveBusy = null;
      // 迟到回复（含错误）不改动新目标、焦点栏或关闭后的分屏；只放行排队中的新目标。
      if (isCurrent()) {
        feed.loading = false;
        if (splitLiveVisible()) renderSplitOther();
        if (feed.queued) { feed.queued = false; scheduleSplitLive(); }
      } else if (split.live && split.live.queued && !split.live.loading) {
        split.live.queued = false;
        scheduleSplitLive();
      }
    }
  }

  function splitLiveNote(feed, other, running) {
    const captured = splitClock(other.capturedAt);
    const snapshot = `${captured ? ` ${captured} 的` : ''}只读快照`;
    const updated = splitClock(feed.loadedAt, true);
    if (feed.unavailable) {
      const shown = feed.loaded ? `；显示的是 ${updated} 的内容` : other.frozen ? `；显示的是${snapshot}` : '';
      return `该对话所在工作区未驻留，暂不能实时显示${shown}。点击本栏切换焦点查看。`;
    }
    if (feed.loaded) {
      return feed.error
        ? `实时更新失败（${feed.error}），显示的是 ${updated} 的内容；有新动态时自动重试。点击本栏切换焦点。`
        : `只读 · 实时${updated ? ` · ${updated} 更新` : ''}。点击本栏切换焦点后可输入、审批。`;
    }
    if (feed.error) return `实时内容读取失败（${feed.error}）${other.frozen ? `，显示的是${snapshot}` : ''}；有新动态时自动重试。`;
    return `正在读取实时内容…${other.frozen ? `（先显示${snapshot}${running ? '，后台仍在运行' : ''}）` : ''}`;
  }

  /** 进行中轮次（最新事件所属、且不是已终结请求的轮次）的已保存过程；已结束的工具调用只留结果。 */
  function splitLiveTurnEvents(feed) {
    const terminal = new Set(feed.facts.filter((fact) => fact.turnId && TERMINAL_OUTCOMES.has(fact.outcome)).map((fact) => fact.turnId));
    const latest = [...feed.events].reverse().find((event) => event.turnId);
    if (!latest || terminal.has(latest.turnId)) return [];
    const events = feed.events.filter((event) => event.turnId === latest.turnId && SPLIT_LIVE_EVENT_TYPES.has(event.type));
    const ended = new Set(events.filter((event) => event.type === 'tool_end' && event.data.callId).map((event) => String(event.data.callId)));
    return events.filter((event) => !(event.type === 'tool_start' && event.data.callId && ended.has(String(event.data.callId))))
      .slice(-SPLIT_LIVE_SHOWN_EVENTS);
  }

  function buildSplitLiveView(feed, events) {
    const view = document.createElement('div');
    view.className = 'conversation split-live';
    view.setAttribute('role', 'region');
    view.setAttribute('aria-label', '另一栏对话（实时只读）');
    if (feed.hasMore) {
      const more = document.createElement('p');
      more.className = 'split-live-more';
      more.textContent = `只显示最近 ${feed.facts.length} 轮；更早内容请切换到本栏后查看。`;
      view.appendChild(more);
    }
    const list = document.createElement('ol');
    list.className = 'browse-facts task-stream split-live-list';
    const items = feed.facts.map((fact) => buildBrowseFact(fact, false));
    if (events.length) {
      const process = document.createElement('ol');
      process.className = 'browse-events split-live-events';
      events.forEach((event) => process.appendChild(buildBrowseEvent(event)));
      const last = feed.facts[feed.facts.length - 1];
      if (last && !TERMINAL_OUTCOMES.has(last.outcome)) {
        const item = items[items.length - 1];
        item.insertBefore(process, item.children[1] || null);
      } else {
        const block = document.createElement('li');
        block.className = 'turn-block split-live-running';
        const head = document.createElement('p');
        head.className = 'split-live-heading';
        head.textContent = '进行中的轮次';
        block.appendChild(head);
        block.appendChild(process);
        items.push(block);
      }
    }
    items.forEach((item) => list.appendChild(item));
    view.appendChild(list);
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'split-empty';
      empty.textContent = '这个对话还没有已保存的请求。';
      view.appendChild(empty);
    }
    // 只读：内容里的可交互节点禁用且不进 Tab 序列；整栏点击切换焦点。
    for (const node of Array.from(view.querySelectorAll('*'))) {
      if (/^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) node.disabled = true;
      if (/^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY|DETAILS)$/.test(node.tagName) || node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
    }
    return view;
  }

  /** 只在内容真正变化时重建；用户停在底部时跟随最新，否则保持滚动位置。 */
  function renderSplitLiveView(feed, host) {
    const events = splitLiveTurnEvents(feed);
    const signature = JSON.stringify([feed.hasMore, feed.facts.map((fact) => [fact.taskId, fact.turnId, fact.outcome,
      String(fact.finalMessage || '').length, String(fact.requestPrompt || '').length]), events.map((event) => event.eventId)]);
    const previous = feed.node;
    if (previous && feed.signature === signature) {
      if (host.firstChild !== previous) host.replaceChildren(previous);
      return previous;
    }
    const shown = Boolean(previous && previous.isConnected !== false && host.firstChild === previous);
    const follow = !shown || previous.scrollHeight - previous.scrollTop - previous.clientHeight < 32;
    const scrollTop = shown ? previous.scrollTop : 0;
    const view = buildSplitLiveView(feed, events);
    feed.signature = signature;
    feed.node = view;
    host.replaceChildren(view);
    view.scrollTop = follow ? view.scrollHeight : scrollTop;
    return view;
  }

  function splitPickerItems(snapshot, richKey, query) {
    if (!snapshot) return { current: [], others: [] };
    const needle = String(query || '').trim().toLocaleLowerCase();
    const time = (item) => inboxTime(item.lastActivityAt) || inboxTime(item.updatedAt) || 0;
    const items = classifyInbox(inboxConversations(snapshot))
      .filter((item) => item.key !== richKey)
      .filter((item) => !needle || String(item.title || '').toLocaleLowerCase().includes(needle)
        || String((item.workspace && item.workspace.displayName) || '').toLocaleLowerCase().includes(needle))
      .sort((a, b) => time(b) - time(a));
    return {
      current: items.filter((item) => item.isCurrent).slice(0, SPLIT_PICKER_LIMIT),
      others: items.filter((item) => !item.isCurrent).slice(0, SPLIT_PICKER_LIMIT),
    };
  }

  function renderSplitPicker() {
    const list = el('split-picker-list');
    const search = el('split-picker-search');
    if (!list) return;
    const split = state.split;
    const groups = splitPickerItems(state.snapshot, split.rich && split.rich.key, search ? search.value : '');
    const signature = JSON.stringify([search ? search.value : '', ...[...groups.current, ...groups.others]
      .map((item) => [item.key, item.title, item.activity, item.switchable, item.lastActivityAt])]);
    if (signature === split.pickerSignature) return;
    split.pickerSignature = signature;
    const focusedKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.splitKey : '';
    list.textContent = '';
    const section = (label, items) => {
      if (!items.length) return;
      const heading = document.createElement('p');
      heading.className = 'split-picker-heading';
      heading.textContent = label;
      list.appendChild(heading);
      for (const item of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'split-picker-item';
        button.dataset.splitKey = item.key;
        const title = document.createElement('strong');
        title.textContent = item.title || '新对话';
        const meta = document.createElement('small');
        const live = inboxStatus(item);
        meta.textContent = [item.workspace && item.workspace.displayName, live && live.text,
          shortConversationTime(item.lastActivityAt || item.updatedAt)].filter(Boolean).join(' · ');
        button.appendChild(title);
        button.appendChild(meta);
        button.disabled = !item.switchable;
        if (button.disabled) button.title = '当前任务尚未结束，暂不能切换到这个对话。';
        button.setAttribute('aria-label', `在副屏打开：${item.title || '新对话'}${meta.textContent ? `，${meta.textContent}` : ''}`);
        button.addEventListener('click', () => {
          void openInOtherPane({ workspaceId: item.workspace.workspaceId, conversationId: item.sessionId });
        });
        list.appendChild(button);
        if (focusedKey && focusedKey === item.key) button.focus();
      }
    };
    section('本工作区最近活跃', groups.current);
    section('其他工作区', groups.others);
    if (!groups.current.length && !groups.others.length) {
      const empty = document.createElement('p');
      empty.className = 'split-picker-empty';
      empty.textContent = search && search.value.trim() ? '没有匹配的对话。' : '没有其他可打开的对话，可以在副屏新建一个。';
      list.appendChild(empty);
    }
  }

  function handleSplitPickerKey(event) {
    const list = el('split-picker-list');
    if (!list) return;
    const items = Array.from(list.querySelectorAll('.split-picker-item')).filter((item) => !item.disabled);
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      if (!state.split.other) closeSplit();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!items.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
      items[next].focus();
    }
  }

  function handleSplitDividerKey(event) {
    const steps = { ArrowLeft: -5, ArrowRight: 5 };
    if (event.key in steps) { event.preventDefault(); setSplitRatio(state.split.ratio + steps[event.key]); }
    else if (event.key === 'Home') { event.preventDefault(); setSplitRatio(SPLIT_RATIO_MIN); }
    else if (event.key === 'End') { event.preventDefault(); setSplitRatio(SPLIT_RATIO_MAX); }
    else if (event.key === 'Enter') { event.preventDefault(); setSplitRatio(50); }
  }

  function bindSplitScreen() {
    const toggle = el('split-toggle');
    if (!toggle) return;
    toggle.addEventListener('click', toggleSplit);
    el('split-rich-swap').addEventListener('click', swapSplit);
    el('split-rich-max').addEventListener('click', () => { void toggleSplitMaximize('rich'); });
    el('split-rich-close').addEventListener('click', () => { void closeSplitPane('rich'); });
    el('split-pane-swap').addEventListener('click', swapSplit);
    el('split-pane-max').addEventListener('click', () => { void toggleSplitMaximize('other'); });
    el('split-pane-close').addEventListener('click', () => { void closeSplitPane('other'); });
    el('split-pane-focus').addEventListener('click', () => { void focusOtherPane(); });
    el('split-pane-compose').addEventListener('click', () => { void focusOtherPane('compose'); });
    el('split-frozen').addEventListener('click', () => { void focusOtherPane(); });
    const search = el('split-picker-search');
    search.addEventListener('input', () => { state.split.pickerSignature = ''; renderSplitPicker(); });
    el('split-picker').addEventListener('keydown', handleSplitPickerKey);
    el('split-picker-new').addEventListener('click', newConversationInOtherPane);
    const dialog = el('conversation-new-dialog');
    if (dialog) dialog.addEventListener('close', () => { if (state.split.move && state.split.move.viaDialog) state.split.move = null; });
    const divider = el('split-divider');
    divider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      if (typeof divider.setPointerCapture === 'function') divider.setPointerCapture(event.pointerId);
      state.split.dragging = true;
      divider.classList.add('dragging');
    });
    divider.addEventListener('pointermove', (event) => { if (state.split.dragging) setSplitRatio(splitRatioAt(event.clientX)); });
    const endDrag = (event) => {
      if (!state.split.dragging) return;
      state.split.dragging = false;
      divider.classList.remove('dragging');
      if (typeof divider.releasePointerCapture === 'function' && event && event.pointerId !== undefined) {
        try { divider.releasePointerCapture(event.pointerId); } catch (_error) { /* 已释放 */ }
      }
    };
    divider.addEventListener('pointerup', endDrag);
    divider.addEventListener('pointercancel', endDrag);
    divider.addEventListener('dblclick', () => setSplitRatio(50));
    divider.addEventListener('keydown', handleSplitDividerKey);
    if (typeof root.addEventListener === 'function') root.addEventListener('resize', () => { renderSplit(); });
    renderSplit();
  }

  /**
   * A9-16 U06：抽屉态（`.open` + backdrop）与桌面折叠态（`.rail-closed` /
   * `.inspector-closed`）是两个互不复用的状态机。本函数是两者唯一的收敛点：
   * 跨断点缩放时只清理失效的一方并重新推导 `aria-expanded`，**不**在桌面断点上
   * 主动折叠侧栏——那会覆盖用户显式打开的侧栏并破坏 U05 的状态保持。
   */
  function syncPaneState() {
    const wb = workbenchRoot();
    const rail = el('navigation-rail');
    const inspector = el('inspector');
    if (!wb || !wb.classList || typeof wb.classList.contains !== 'function' || !rail || !inspector) return;
    const inspectorDrawer = inspectorIsDrawer();
    const navigationDrawer = navigationIsDrawer();
    if (inspectorDrawer) {
      if (!inspector.classList.contains('open')) el('inspector-backdrop').hidden = true;
    } else {
      inspector.classList.remove('open');
      el('inspector-backdrop').hidden = true;
    }
    if (navigationDrawer) {
      if (!rail.classList.contains('open')) el('navigation-backdrop').hidden = true;
    } else {
      rail.classList.remove('open');
      el('navigation-backdrop').hidden = true;
    }
    el('open-inspector').setAttribute('aria-expanded',
      String(inspectorDrawer ? inspector.classList.contains('open') : !wb.classList.contains('inspector-closed')));
    el('open-navigation').setAttribute('aria-expanded',
      String(navigationDrawer ? rail.classList.contains('open') : !wb.classList.contains('rail-closed')));
  }

  /**
   * A9-82（ADR-0403）：启动时没有工作区或当前对话为空，信息面板默认收起，把宽度留给空态与输入栏。
   * 只改启动初值；按钮、Ctrl+I 或“查看改动”随时打开，缩放窗口不自动折叠（A9-16 U05）。
   */
  function collapseInspectorForEmptyStart() {
    if (inspectorIsDrawer()) return;
    const empty = el('a9-empty-state');
    const workspace = state.snapshot && state.snapshot.workspaceRoot;
    if (workspace && empty && empty.hidden) return;
    setWorkbenchPaneClass('inspector-closed', true);
    syncPaneState();
  }

  /**
   * A9-82：胶囊按钮 + 弹出列表的通用交互（ADR-0403 发送场景、ADR-0404 思考强度）。
   * 列表为 role="listbox"：方向键 / Home / End 移动，Enter / 空格选择，Esc 关闭并回到按钮；
   * 失焦、Tab、点外部或缩放窗口都会关闭。元素按 id 在调用时读取，创建时不触碰 DOM。
   */
  function capsuleMenu(spec) {
    const hasKey = (key) => Object.prototype.hasOwnProperty.call(spec.optionIds, key);
    function setActive(key) {
      const menu = el(spec.menuId);
      const activeKey = hasKey(key) ? key : spec.keys[0];
      if (menu) menu.setAttribute('aria-activedescendant', spec.optionIds[activeKey]);
      spec.keys.forEach((item) => {
        const option = el(spec.optionIds[item]);
        if (option && option.classList) option.classList.toggle('active', item === activeKey);
      });
    }
    function setOpen(open) {
      const menu = el(spec.menuId);
      const button = el(spec.buttonId);
      if (!menu || !button) return;
      const next = Boolean(open) && !button.disabled && !button.hidden;
      if (menu.hidden === !next) return;
      menu.hidden = !next;
      button.setAttribute('aria-expanded', String(next));
      if (!next) return;
      // 弹出层用 fixed 定位在按钮上方，避免被输入区的滚动容器裁切。
      if (menu.style && typeof button.getBoundingClientRect === 'function') {
        const rect = button.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.round(rect.left))}px`;
        menu.style.bottom = `${Math.max(8, Math.round((root.innerHeight || 0) - rect.top + 6))}px`;
      }
      setActive(spec.current());
      if (typeof menu.focus === 'function') menu.focus();
    }
    function bind() {
      const menu = el(spec.menuId);
      const button = el(spec.buttonId);
      if (!menu || !button) return false;
      button.addEventListener('click', () => setOpen(menu.hidden));
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        setOpen(true);
      });
      spec.keys.forEach((key) => {
        const option = el(spec.optionIds[key]);
        if (!option) return;
        // 按下时不让焦点离开列表，点击后再选中。
        option.addEventListener('mousedown', (event) => { if (event && typeof event.preventDefault === 'function') event.preventDefault(); });
        option.addEventListener('click', () => spec.choose(key));
      });
      menu.addEventListener('keydown', (event) => {
        const activeId = menu.getAttribute('aria-activedescendant');
        const index = Math.max(0, spec.keys.findIndex((key) => spec.optionIds[key] === activeId));
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setActive(spec.keys[(index + step + spec.keys.length) % spec.keys.length]);
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          setActive(spec.keys[event.key === 'Home' ? 0 : spec.keys.length - 1]);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          spec.choose(spec.keys[index]);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          if (typeof event.stopPropagation === 'function') event.stopPropagation();
          setOpen(false);
          button.focus();
        } else if (event.key === 'Tab') {
          setOpen(false);
        }
      });
      menu.addEventListener('blur', (event) => {
        if (!menu.contains(event && event.relatedTarget)) setOpen(false);
      });
      document.addEventListener('click', (event) => {
        if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) setOpen(false);
      });
      root.addEventListener('resize', () => setOpen(false));
      return true;
    }
    return { setActive, setOpen, bind };
  }

  /**
   * A9-82（ADR-0403）：发送场景用胶囊按钮 + 弹出列表替代原生下拉。#a9-tool-scenario 仍是唯一值来源：
   * 选择时写回并派发 change；其他代码直接写入的值在每次同步时回显到按钮。
   */
  const SCENARIO_OPTION_IDS = Object.freeze({
    general: 'a9-tool-scenario-opt-general',
    development: 'a9-tool-scenario-opt-development',
    office: 'a9-tool-scenario-opt-office',
    knowledge: 'a9-tool-scenario-opt-knowledge',
    browser: 'a9-tool-scenario-opt-browser',
    '': 'a9-tool-scenario-opt-all',
  });
  const SCENARIO_LABELS = Object.freeze({ general: '通用', development: '开发', office: '办公资料', knowledge: '知识管理', browser: '浏览器', '': '完整工具' });
  const SCENARIO_VALUES = Object.freeze(Object.keys(SCENARIO_OPTION_IDS));
  const scenarioMenu = capsuleMenu({
    buttonId: 'a9-tool-scenario-button',
    menuId: 'a9-tool-scenario-menu',
    optionIds: SCENARIO_OPTION_IDS,
    keys: SCENARIO_VALUES,
    current: () => currentScenarioValue(),
    choose: (key) => chooseScenario(key),
  });
  function currentScenarioValue() {
    const select = el('a9-tool-scenario');
    const value = select ? String(select.value == null ? '' : select.value) : 'general';
    return Object.prototype.hasOwnProperty.call(SCENARIO_LABELS, value) ? value : 'general';
  }
  function syncScenarioPicker() {
    const select = el('a9-tool-scenario');
    const button = el('a9-tool-scenario-button');
    if (!select || !button) return;
    const value = currentScenarioValue();
    text('a9-tool-scenario-label', SCENARIO_LABELS[value]);
    button.disabled = Boolean(select.disabled);
    button.title = `发送工具场景：${SCENARIO_LABELS[value]}`;
    SCENARIO_VALUES.forEach((key) => {
      const option = el(SCENARIO_OPTION_IDS[key]);
      if (option) option.setAttribute('aria-selected', String(key === value));
    });
    if (select.disabled) setScenarioMenu(false);
  }
  function setScenarioActive(value) { scenarioMenu.setActive(value); }
  function setScenarioMenu(open) { scenarioMenu.setOpen(open); }
  function chooseScenario(value) {
    const select = el('a9-tool-scenario');
    if (!select || select.disabled) return;
    const changed = select.value !== value;
    select.value = value;
    if (changed && typeof root.Event === 'function' && typeof select.dispatchEvent === 'function') {
      select.dispatchEvent(new root.Event('change', { bubbles: true }));
    }
    setScenarioMenu(false);
    syncScenarioPicker();
    const button = el('a9-tool-scenario-button');
    if (button && typeof button.focus === 'function') button.focus();
  }
  function bindScenarioPicker() {
    const select = el('a9-tool-scenario');
    if (!select || !scenarioMenu.bind()) return;
    select.addEventListener('change', syncScenarioPicker);
    syncScenarioPicker();
  }

  /**
   * A9-82（ADR-0404）：输入栏思考强度（全应用）。取值与设置抽屉 #a9-provider-thinking /
   * #a9-provider-effort 同源：选择后写回这两个控件，再经 thinkingFormValues 与 a9.configureProvider 保存。
   * 运行中、等待批准或回答、切换模型或目录时禁用；未配置模型时隐藏。
   */
  const THINKING_OPTION_IDS = Object.freeze({
    off: 'a9-thinking-opt-off',
    low: 'a9-thinking-opt-low',
    medium: 'a9-thinking-opt-medium',
    high: 'a9-thinking-opt-high',
    auto: 'a9-thinking-opt-auto',
  });
  const THINKING_KEYS = Object.freeze(Object.keys(THINKING_OPTION_IDS));
  const THINKING_LABELS = Object.freeze({ off: '关闭', low: '低', medium: '中', high: '高', auto: '自动', on: '开启' });
  // [思考模式, 思考强度]：设置抽屉两个下拉框的取值。
  const THINKING_FORM = Object.freeze({
    off: ['disabled', 'auto'],
    low: ['enabled', 'low'],
    medium: ['enabled', 'medium'],
    high: ['enabled', 'high'],
    auto: ['auto', 'auto'],
  });
  const thinkingMenu = capsuleMenu({
    buttonId: 'a9-thinking-button',
    menuId: 'a9-thinking-menu',
    optionIds: THINKING_OPTION_IDS,
    keys: THINKING_KEYS,
    current: () => thinkingLevel(state.snapshot && state.snapshot.provider),
    choose: (key) => { void chooseThinking(key); },
  });
  /** 已保存配置对应的档位；只开启思考而未指定强度时为“开启”（不对应菜单项）。 */
  function thinkingLevel(provider) {
    if (!provider) return 'auto';
    if (provider.thinkingEnabled === false) return 'off';
    if (['low', 'medium', 'high'].includes(provider.reasoningEffort)) return provider.reasoningEffort;
    return provider.thinkingEnabled === true ? 'on' : 'auto';
  }
  function thinkingBlocked(snapshot) {
    return !snapshot || !snapshot.provider || !snapshot.provider.configured || state.running || state.quickModelSwitch
      || state.thinkingSwitch || state.workspaceOperation || state.workdirBusy
      || Boolean(snapshot.pendingApproval || snapshot.pendingQuestion);
  }
  function syncThinkingPicker() {
    const button = el('a9-thinking-button');
    if (!button) return;
    const snapshot = state.snapshot;
    const provider = snapshot && snapshot.provider;
    const configured = Boolean(provider && provider.configured);
    const level = thinkingLevel(provider);
    button.hidden = !configured;
    button.disabled = thinkingBlocked(snapshot);
    text('a9-thinking-label', `思考: ${THINKING_LABELS[level]}`);
    // 只有快捷模型下拉不显示时，才在胶囊里带上模型名，避免同一模型名出现两次。
    const picker = el('a9-quick-model');
    const showModel = configured && Boolean(provider.model) && (!picker || picker.hidden);
    const modelName = el('a9-thinking-model');
    if (modelName) {
      modelName.hidden = !showModel;
      modelName.textContent = showModel ? String(provider.model) : '';
    }
    const name = `思考强度：${THINKING_LABELS[level]}`;
    button.setAttribute('aria-label', `${showModel ? `模型 ${provider.model}，` : ''}${name}（全应用，点击切换）`);
    button.title = `${showModel ? `${provider.model} · ` : ''}${name}（全应用）`;
    THINKING_KEYS.forEach((key) => {
      const option = el(THINKING_OPTION_IDS[key]);
      if (option) option.setAttribute('aria-selected', String(key === level));
    });
    if (button.disabled || button.hidden) thinkingMenu.setOpen(false);
  }
  function bindThinkingPicker() {
    if (thinkingMenu.bind()) syncThinkingPicker();
  }

  /**
   * A9-82（ADR-0404）：上下文占用环。优先本对话最新的真实用量（快照 modelUsage，或事件里最新一轮汇总）；
   * 服务商未上报时回退到现有字符预算，并在明细卡标明“估算”。
   */
  const CONTEXT_DEFAULT_WINDOW = 128000;
  const CONTEXT_RING_LENGTH = 37.7; // 2π × r(6)
  function latestTurnUsage() {
    let latest = null;
    let latestId = -Infinity;
    if (!state.inspectorEvents || typeof state.inspectorEvents.forEach !== 'function') return null;
    state.inspectorEvents.forEach((event) => {
      const usage = event && (event.type === 'turn_completed' || event.type === 'turn_failed') && event.data && event.data.usage;
      if (usage && typeof usage === 'object' && event.eventId > latestId) { latest = usage; latestId = event.eventId; }
    });
    return latest;
  }
  function contextUsageView(snapshot, turnUsage) {
    const provider = (snapshot && snapshot.provider) || {};
    const configuredWindow = Number.isSafeInteger(provider.contextWindowTokens) && provider.contextWindowTokens > 0;
    const windowTokens = configuredWindow ? provider.contextWindowTokens : CONTEXT_DEFAULT_WINDOW;
    const sample = snapshot && snapshot.modelUsage && typeof snapshot.modelUsage === 'object' ? snapshot.modelUsage : null;
    const source = sample || (turnUsage && typeof turnUsage === 'object' ? turnUsage : null);
    const count = (value) => Number.isSafeInteger(value) && value >= 0;
    const reported = Boolean(source) && count(source.promptTokens) && count(source.completionTokens)
      && (sample ? sample.reported === true : true);
    let view;
    if (reported) {
      // 总量取测得这次用量时生效的窗口（任务书 §4.2）；改设置不重算旧样本，旧记录没有窗口时才用当前设置。
      const measured = Number.isSafeInteger(source.contextWindowTokens) && source.contextWindowTokens > 0;
      const total = measured ? source.contextWindowTokens : windowTokens;
      view = { kind: 'reported', unit: 'tokens', used: source.promptTokens + source.completionTokens, total,
        prompt: source.promptTokens, completion: source.completionTokens,
        defaultWindow: measured ? source.contextWindowSource === 'default' : !configuredWindow,
        ...(measured && total !== windowTokens ? { nextWindow: windowTokens } : {}) };
    } else if (source && count(source.inputChars) && count(source.budgetChars) && source.budgetChars > 0) {
      view = { kind: 'estimated', unit: 'chars', used: source.inputChars, total: source.budgetChars };
    } else {
      const context = (snapshot && snapshot.contextWindow) || {};
      view = count(context.includedChars) && count(context.budgetChars) && context.budgetChars > 0 && context.includedChars > 0
        ? { kind: 'estimated', unit: 'chars', used: context.includedChars, total: context.budgetChars }
        : { kind: 'empty', unit: 'tokens', used: 0, total: windowTokens, defaultWindow: !configuredWindow };
    }
    const ratio = view.total > 0 ? view.used / view.total : 0;
    view.percent = Math.max(0, Math.round(ratio * 100));
    view.level = view.percent >= 90 ? 'danger' : view.percent >= 70 ? 'warn' : 'ok';
    return view;
  }
  function formatCount(value) {
    return Number(value || 0).toLocaleString('zh-CN');
  }
  function renderContextMeter(snapshot) {
    const button = el('context-meter');
    if (!button) return;
    const provider = snapshot && snapshot.provider;
    const visible = Boolean(snapshot && snapshot.status === 'ready' && provider && provider.configured && !state.defaultConversationPending);
    button.hidden = !visible;
    if (!visible) { setContextCard(false); return; }
    const view = contextUsageView(snapshot, latestTurnUsage());
    const estimated = view.kind === 'estimated';
    button.dataset.level = view.kind === 'empty' ? 'ok' : view.level;
    button.dataset.kind = view.kind;
    text('context-meter-value', view.kind === 'empty' ? '--' : `${estimated ? '~' : ''}${Math.min(view.percent, 999)}%`);
    const arc = el('context-meter-arc');
    if (arc) arc.setAttribute('stroke-dasharray', `${(CONTEXT_RING_LENGTH * Math.min(view.percent, 100) / 100).toFixed(2)} ${CONTEXT_RING_LENGTH}`);
    const sourceText = view.kind === 'reported' ? '实测' : estimated ? '估算' : '暂无数据';
    const label = view.kind === 'empty' ? '上下文占用：暂无数据' : `上下文占用 ${view.percent}%（${sourceText}）`;
    button.setAttribute('aria-label', `${label}，点击查看明细`);
    button.title = label;
    text('context-card-source', view.kind === 'reported' ? '实测 · 服务商返回' : estimated ? '估算 · 服务商未返回用量' : '暂无数据');
    const unit = view.unit === 'chars' ? '字符' : 'Token';
    text('context-card-used', view.kind === 'empty' ? `- / ${formatCount(view.total)} ${unit}`
      : `${estimated ? '约 ' : ''}${formatCount(view.used)} / ${formatCount(view.total)} ${unit}（${view.percent}%）`);
    text('context-card-prompt', view.kind === 'reported' ? `${formatCount(view.prompt)} Token` : view.kind === 'empty' ? '-' : '未上报');
    text('context-card-completion', view.kind === 'reported' ? `${formatCount(view.completion)} Token` : view.kind === 'empty' ? '-' : '未上报');
    text('context-card-note', view.kind === 'reported'
      ? (view.nextWindow ? `总窗口按测得这次用量时的 ${formatCount(view.total)} Token 计算；设置已改为 ${formatCount(view.nextWindow)} Token，下一次请求后按新窗口显示。`
        : view.defaultWindow ? '总窗口按默认 128K 计算，可在设置 › 高级专家设置中填写模型的实际窗口。' : '总窗口为设置中填写的模型上下文窗口。')
      : estimated ? '按现有字符预算估算（上次请求的上下文字符数 / 字符预算），不是服务商计数。'
        : '发送消息后显示本对话的上下文占用。');
    const warn = el('context-card-warn');
    if (warn) warn.hidden = view.kind === 'empty' || view.level !== 'danger';
  }
  function setContextCard(open) {
    const card = el('context-meter-card');
    const button = el('context-meter');
    if (!card || !button) return;
    const next = Boolean(open) && !button.hidden;
    if (card.hidden === !next) return;
    card.hidden = !next;
    button.setAttribute('aria-expanded', String(next));
    if (!next) return;
    if (card.style && typeof button.getBoundingClientRect === 'function') {
      const rect = button.getBoundingClientRect();
      card.style.right = `${Math.max(8, Math.round((root.innerWidth || 0) - rect.right))}px`;
      card.style.bottom = `${Math.max(8, Math.round((root.innerHeight || 0) - rect.top + 6))}px`;
    }
    if (typeof card.focus === 'function') card.focus();
  }
  function bindContextMeter() {
    const button = el('context-meter');
    const card = el('context-meter-card');
    if (!button || !card) return;
    button.addEventListener('click', () => setContextCard(card.hidden));
    card.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      setContextCard(false);
      button.focus();
    });
    card.addEventListener('focusout', (event) => {
      if (!card.contains(event && event.relatedTarget) && !button.contains(event && event.relatedTarget)) setContextCard(false);
    });
    document.addEventListener('click', (event) => {
      if (!card.hidden && !card.contains(event.target) && !button.contains(event.target)) setContextCard(false);
    });
    root.addEventListener('resize', () => setContextCard(false));
    const startNew = el('context-card-new');
    if (startNew) startNew.addEventListener('click', () => {
      setContextCard(false);
      const create = el('conversation-new');
      if (create && !create.disabled) create.click();
    });
  }

  function openDrawer(id, settingsTab) {
    const drawer = el(id);
    if (!drawer) return;
    // 设置为全应用操作；只读查看期间暂时关闭入口，返回执行对话后恢复。
    if (id === 'settings-drawer' && state.browse && browseBlocked('打开设置')) return;
    if (id === 'settings-drawer') {
      // ADR-0414：每次打开默认显示「模型连接」，从其他入口可直接定位到指定页。
      selectSettingsTab(SETTINGS_TAB_IDS.includes(settingsTab) ? settingsTab : 'model');
      renderSettingsWorkspace(state.snapshot);
      renderOfficeSkills(state.snapshot);
    }
    state.lastFocused = document.activeElement;
    drawer.hidden = false;
    el('navigation-rail').classList.remove('open');
    el('navigation-backdrop').hidden = true;
    syncPaneState();
    const workbench = document.querySelector('.workbench');
    if (workbench) workbench.inert = true;
    const focusTarget = drawer.querySelector('input:not(:disabled), button:not(:disabled)');
    if (focusTarget) focusTarget.focus();
  }
  function closeDrawer(id) {
    const drawer = el(id);
    if (!drawer) return;
    if (id === 'settings-drawer') closeOfficeSkillsConfirm();
    drawer.hidden = true;
    const workbench = document.querySelector('.workbench');
    if (workbench) workbench.inert = false;
    if (state.lastFocused && typeof state.lastFocused.focus === 'function') {
      // A drawer may have closed the narrow navigation containing its trigger.
      // Return to the visible navigation toggle rather than a hidden control.
      const target = navigationIsDrawer() && el('navigation-rail').contains(state.lastFocused)
        && !el('navigation-rail').classList.contains('open') ? el('open-navigation') : state.lastFocused;
      target.focus();
    }
    state.lastFocused = null;
  }

  function trapFocus(container, event) {
    const focusable = Array.from(container.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])'))
      .filter((node) => !node.hidden && node.getAttribute('aria-hidden') !== 'true' && node.getClientRects().length > 0);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function refreshDiagnostics() {
    const response = await api.getDiagnostics();
    const target = el('diagnostics');
    target.textContent = '';
    const rows = [
      ['Product', response.product], ['Version', response.version],
      ['Electron', response.runtime && response.runtime.electron], ['Node', response.runtime && response.runtime.node],
      ['Chrome', response.runtime && response.runtime.chrome], ['Architecture', response.runtime && response.runtime.arch],
      ['Platform', response.runtime && response.runtime.platform],
    ];
    const log = response.diagnosticLog || {};
    rows.push(['诊断日志目录', log.directory || '尚未取得']);
    for (const [key, label] of [['writeFailureCount', '日志写入失败'], ['droppedCount', '日志丢弃'], ['suppressedCount', '被抑制的异常']]) {
      if (log[key] > 0) rows.push([label, String(log[key])]);
    }
    if (log.ipcWaitSuspended) rows.push(['IPC 诊断等待', '熔断中']);
    if (state.snapshot) {
      (state.snapshot.persistenceDiagnostics || []).forEach(diagnostic => {
        rows.push(['持久化诊断', `${diagnostic.code}: ${diagnostic.detail}`]);
      });
      rows.push(['A9 Runtime status', state.snapshot.status || '-']);
      rows.push(['A9 Runtime diagnostic', state.snapshot.status === 'ready' ? 'ready' : runtimeDiagnostic(state.snapshot)]);
      rows.push(['上下文预算', String(state.snapshot.contextWindow?.budgetChars || '-')]);
      if (state.snapshot.contextBudgetDiagnostics) {
        rows.push(['上下文预算诊断', `${state.snapshot.contextBudgetDiagnostics.code}: ${state.snapshot.contextBudgetDiagnostics.detail}`]);
      }
      if (state.inboxVisitDiagnostic) {
        rows.push(['收件箱记录查看', `${state.inboxVisitDiagnostic.code} · ${state.inboxVisitDiagnostic.at}`]);
      }
      (state.snapshot.recoveryIgnoreDiagnostics || []).forEach((diagnostic) => {
        rows.push(['恢复区忽略规则', `${diagnostic.code}: ${diagnostic.detail}`]);
      });
    }
    rows.forEach(([label, value]) => {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value || '-';
      target.appendChild(dt);
      target.appendChild(dd);
    });
  }

  // A9-55：所有目录动作只使用捕获的 preload scope。
  function workdirError(response) {
    const code = response?.error?.code || response?.code;
    return ({
      A9_WORKDIR_NOT_CREATED: '目录尚未创建。',
      A9_WORKDIR_NOT_AUTO: '关联目录不能重命名。',
      A9_CONVERSATION_BUSY: '对话正在运行或仍有后台进程，请结束后重试。',
      A9_WORKDIR_NAME_INVALID: '目录名无效，请使用不超过 20 个字符的有效名称。',
      A9_WORKDIR_NAME_CONFLICT: '目录名已存在或已被预留，请换一个名称。',
      A9_WORKDIR_IDENTITY_CHANGED: '目录身份已变化。请关联已有目录后继续。',
      A9_MODE_SELECTION_REQUIRED: '请先选择此对话的权限模式，再发送保留的消息。',
      A9_WORKSPACE_OVERLAP: '所选目录与已打开的工作区重叠，请选择其他目录。',
      A9_WORKSPACE_LIMIT: '已打开的工作区已达上限，请先关闭其他工作区。',
      A9_SCOPE_STALE: '当前对话目标已变化，请刷新后重试。',
      A9_DRAFT_SAVE_FAILED: '草稿保存失败，请保留输入后重试。',
      // UX2：首次直接开始但模型未就绪时，工作目录已创建、消息保留为草稿；引导随后出现在欢迎区。
      A9_PROVIDER_UNCONFIGURED: '还没有连接模型。你的消息已保留在输入框，按引导连接模型后再发送。',
      A9_PROVIDER_UNVERIFIED: '模型连接还没有通过测试。你的消息已保留在输入框，按引导完成测试后再发送。',
      A9_PROVIDER_CHAT_ONLY: '这个模型不支持工具调用，无法执行任务。你的消息已保留，请在设置中换用支持工具调用的模型。',
    })[code] || `目录操作失败${code ? `（${String(code).slice(0, 80)}）` : ''}，请刷新后重试。`;
  }

  function renderWorkdir(snapshot) {
    const info = snapshot && snapshot.workdir;
    const host = el('workdir-control');
    if (!host) return;
    host.hidden = !info;
    if (state.workdirDisplayPath !== (info && info.path)) {
      state.workdirDisplayPath = info && info.path;
      setWorkdirMenu(false);
      el('workdir-path').hidden = true;
      text('workdir-result', '');
    }
    if (!info) { setWorkdirMenu(false); return; }
    text('workdir-label', info.identityChanged ? '目录身份已变化' : info.created ? pathName(info.path) : '未创建');
    el('workdir-label').title = info.path;
    text('workdir-path', info.path);
    text('workdir-warning', info.identityChanged ? '目录身份已变化，已禁用打开与重命名。请关联已有目录。' : '');
    el('workdir-warning').hidden = !info.identityChanged;
    el('workdir-open').disabled = state.workdirBusy || !info.created || info.identityChanged === true;
    el('workdir-rename').disabled = state.workdirBusy || !info.created || info.identityChanged === true || info.origin !== 'auto';
    el('workdir-link').disabled = state.workdirBusy;
  }

  function setWorkdirMenu(open) {
    const menu = el('workdir-menu');
    if (!menu) return;
    menu.hidden = !open;
    el('workdir-label').setAttribute('aria-expanded', String(open));
    if (open) el('workdir-view').focus();
  }

  function bindWorkdirScope(response) {
    state.defaultConversationPending = false;
    state.snapshotGeneration += 1;
    state.snapshot = { ...state.snapshot, scope: response.scope, activeConversationId: response.scope.conversationId,
      workspaceRoot: response.workdir?.path || '', workdir: response.workdir || null };
    state.activeConversationId = response.scope.conversationId;
    state.draftHydratedConversationId = null;
    state.conversationSignature = null;
    resetConversationEvents();
    state.explorerSessionId = null;
    state.explorerRequest += 1;
    if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('workspace-refresh'), false);
    state.explorerPath = '';
    state.viewer = null;
    el('workspace-tree').textContent = '';
    el('viewer-panel').hidden = true;
    el('code-viewer').textContent = '';
    setWorkdirMenu(false);
    renderWorkdir(state.snapshot);
  }

  // A9-56（ADR-0324）：只用于“不选目录，直接开始”的新对话首轮；其他工作区的已保存模式不受影响。
  const DEFAULT_CONVERSATION_MODE = 'full_access';

  async function prepareDefaultConversation() {
    if (state.browse && browseBlocked('新建对话')) return;
    if (state.workspaceOperation) return;
    // 已在起草默认目录新对话：再选一次会清空输入框。
    const unsent = unsentDefaultDraft();
    if (unsent) { setFieldError('conversation-new-error', unsent); return; }
    state.workspaceOperation = true;
    try {
      const saved = await saveDraftNow();
      if (saved && !saved.ok) { setFieldError('conversation-new-error', '草稿保存失败，请保留输入后重试。'); return; }
      state.snapshotGeneration += 1;
      state.defaultConversationPending = true;
      state.defaultPreviousScope = state.snapshot && state.snapshot.scope;
      // The unbound composer is already the new conversation's view. Move it
      // now so closing the picker or receiving the first scope cannot replace the original pane.
      if (state.split.open && state.split.move?.viaDialog) {
        captureSplitRich();
        state.split.other = state.split.capture;
        state.split.capture = null;
        state.split.move = null;
        state.split.rich = null;
        state.split.richSide = splitOtherSide(state.split.richSide);
      }
      if (state.snapshot) renderConversationDirectory({ ...state.snapshot, activeConversationId: null });
      if (typeof closeLocalPreview === 'function') closeLocalPreview();
      state.snapshot = null;
      if (typeof renderKnowledgeAvailability === 'function') renderKnowledgeAvailability(null);
      state.activeConversationId = null;
      state.renderedConversationId = null;
      state.running = false;
      state.localRequest = null;
      state.explorerSessionId = null;
      state.explorerRequest += 1;
      if (typeof setButtonBusy === 'function' && typeof el === 'function') setButtonBusy(el('workspace-refresh'), false);
      state.draftHydratedConversationId = null;
      stopLiveTracking();
      resetConversationEvents();
      clearGlobalError();
      closeDialog(el('conversation-new-dialog'));
      closeDialog(el('a9-mode-dialog'));
      ['a9-managed-processes', 'a9-template-samples', 'a9-approval-card', 'a9-question-host', 'a9-handover', 'a9-empty-state', 'viewer-panel'].forEach((id) => { if (el(id)) el(id).hidden = true; });
      // A9-56（ADR-0324）：本入口的新对话首轮使用 full_access，发送前即在权限标签可见；创建后可照常切换。
      // ADR-0410：完全访问按工作区或对话保存，新对话总是从请求审批开始。
      const modeButton = el('a9-mode-open');
      modeButton.hidden = false;
      modeButton.disabled = true;
      modeButton.textContent = '权限：请求审批';
      modeButton.dataset.mode = 'full_access';
      modeButton.dataset.auto = 'false';
      modeButton.title = `新对话以${MODE_CONSEQUENCES.full_access}创建后可在此改为只读分析或完全访问。`;
      el('workspace-tree').textContent = '';
      el('task-prompt').value = '';
      text('draft-status', '');
      text('workbench-title', '新对话');
      text('workspace-label', '默认工作目录');
      renderComposerWorkspace(null);
      el('workspace-label').hidden = false;
      renderWorkdir(null);
      setTaskState('待发送', 'idle');
      renderSplit();
    } finally {
      state.workspaceOperation = false;
      syncComposer();
      el('task-prompt').focus();
    }
  }

  async function submitDefaultPrompt() {
    if (state.browse && browseBlocked('发送消息')) return null;
    const prompt = el('task-prompt').value.trim();
    if (!prompt || !canSubmit()) return null;
    const providerMax = state.snapshot && state.snapshot.provider && state.snapshot.provider.composerMaxChars;
    const promptNode = el('task-prompt');
    const maxPromptChars = (Number.isSafeInteger(providerMax) && providerMax >= 1000)
      ? providerMax
      : (promptNode && Number.isSafeInteger(promptNode.maxLength) && promptNode.maxLength >= 1000 ? promptNode.maxLength : 128000);
    if (prompt.length > maxPromptChars) {
      setFieldError('a9-turn-error', `输入长度超过当前上限（${maxPromptChars} 字符），请精简或调高设置后重试。`);
      return null;
    }
    state.workspaceOperation = true;
    state.snapshotGeneration += 1;
    state.snapshotPollingPauses += 1;
    syncSnapshotPolling();
    syncComposer();
    clearGlobalError();
    let response;
    try {
      // A9-56（ADR-0324）：不沿用旧工作区的权限；本入口显式以 Full Access 提交首轮，不再发送后补选。
      const toolScenario = el('a9-tool-scenario')?.value;
      response = await api.a9.startDefaultConversation(prompt, DEFAULT_CONVERSATION_MODE, ...(toolScenario ? [toolScenario] : []));
      if (response?.scope) {
        bindWorkdirScope(response);
        if (response.ok === true) el('task-prompt').value = '';
        await refreshSnapshot();
        if (response.ok !== true) {
          el('task-prompt').value = prompt;
          await saveDraftNow();
        }
        await loadConversationEvents();
      }
      if (!response?.ok) showGlobalError(workdirError(response));
      return response;
    } catch (error) {
      showGlobalError(workdirError(error));
      return null;
    } finally {
      state.workspaceOperation = false;
      state.snapshotPollingPauses -= 1;
      syncSnapshotPolling();
      resizeComposer();
    }
  }

  function openWorkdirRename() {
    if (state.browse && browseBlocked('修改工作目录')) return;
    if (el('workdir-rename').disabled) return;
    state.workdirRenameScope = state.snapshot.scope;
    el('workdir-rename-input').value = pathName(state.snapshot.workdir.path);
    setFieldError('workdir-rename-error', '');
    setWorkdirMenu(false);
    openDialog(el('workdir-rename-dialog'));
    el('workdir-rename-input').focus();
    el('workdir-rename-input').select();
  }

  async function runWorkdirAction(action) {
    if (state.browse && browseBlocked('修改或打开工作目录')) return null;
    const scope = action === 'rename' ? state.workdirRenameScope : state.snapshot?.scope;
    if (!scope || state.workspaceOperation || state.workdirBusy) return null;
    if (scope.workspaceId !== state.snapshot?.scope?.workspaceId || scope.conversationId !== state.activeConversationId) {
      setFieldError('workdir-rename-error', '当前对话目标已变化，请关闭后重新打开。'); return null;
    }
    const nextWorkdirName = action === 'rename' ? el('workdir-rename-input').value.trim() : '';
    if (action === 'rename' && nextWorkdirName && state.snapshot?.workdir?.path
      && nextWorkdirName === pathName(state.snapshot.workdir.path)) {
      closeDialog(el('workdir-rename-dialog'));
      return null;
    }
    state.workspaceOperation = true;
    state.workdirBusy = true;
    syncComposer();
    state.snapshotGeneration += 1;
    state.snapshotPollingPauses += 1;
    syncSnapshotPolling();
    renderWorkdir(state.snapshot);
    const renameApply = el('workdir-rename-apply');
    renameApply.disabled = true;
    if (action === 'rename') {
      if (typeof renameApply.setAttribute === 'function') renameApply.setAttribute('aria-busy', 'true');
      renameApply.textContent = '正在保存…';
    }
    setFieldError('workdir-rename-error', '');
    clearGlobalError();
    let response;
    try {
      const saved = await saveDraftNow();
      if (saved && !saved.ok) throw { code: 'A9_DRAFT_SAVE_FAILED' };
      const target = api.a9.forScope(scope);
      response = action === 'rename' ? await target.renameWorkdir(nextWorkdirName)
        : action === 'link' ? await target.linkWorkdir() : await target.openWorkdir();
      if (response?.cancelled) return response;
      if (!response?.ok) {
        if (action === 'rename') setFieldError('workdir-rename-error', workdirError(response));
        else showGlobalError(workdirError(response));
        return response;
      }
      if (response.scope && response.workdir) bindWorkdirScope(response);
      if (action === 'rename') closeDialog(el('workdir-rename-dialog'));
      await refreshSnapshot();
      if (response.scope) await loadConversationEvents();
      return response;
    } catch (error) {
      if (action === 'rename') setFieldError('workdir-rename-error', workdirError(error));
      else showGlobalError(workdirError(error));
      return null;
    } finally {
      state.workspaceOperation = false;
      state.workdirBusy = false;
      syncComposer();
      state.snapshotPollingPauses -= 1;
      renameApply.disabled = false;
      if (typeof renameApply.removeAttribute === 'function') renameApply.removeAttribute('aria-busy');
      renameApply.textContent = '保存名称';
      renderWorkdir(state.snapshot);
      syncSnapshotPolling();
    }
  }

  function appendWorkdirBoundaryAction(container, data) {
    const scope = state.snapshot?.scope;
    if (state.snapshot?.workdir?.origin !== 'auto' || !scope) return;
    let code = data.error && typeof data.error === 'object' ? data.error.code : data.error;
    if (typeof data.result === 'string') {
      try { code = JSON.parse(data.result)?.error?.code || code; } catch (_error) { /* 有界结果可能被截断；只识别错误信封。 */
        if (/^\s*\{\s*"error"\s*:\s*\{\s*"code"\s*:\s*"WORKSPACE_BOUNDARY_VIOLATION"/.test(data.result)) code = 'WORKSPACE_BOUNDARY_VIOLATION';
      }
    }
    if (!/^WORKSPACE_BOUNDARY_VIOLATION(?::|$)/.test(String(code || ''))) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '关联已有目录…';
    button.addEventListener('click', () => {
      if (state.snapshot?.scope?.workspaceId === scope.workspaceId && state.activeConversationId === scope.conversationId) void runWorkdirAction('link');
    });
    container.appendChild(button);
  }

  function copyOutput() {
    const output = el('a9-shell-output');
    const selection = root.getSelection();
    const range = document.createRange();
    range.selectNodeContents(output);
    selection.removeAllRanges();
    selection.addRange(range);
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (_error) { copied = false; }
    selection.removeAllRanges();
    text('a9-output-note', copied ? '已复制当前可见输出。' : '复制不可用，请手工选择输出。');
  }

  function copyText(value) {
    const input = document.createElement('textarea');
    input.value = String(value);
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);
    input.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (_error) { copied = false; }
    document.body.removeChild(input);
    return copied;
  }

  // ------------------------------------------------------------------
  // A9-57（ADR-0325）：运行中只读浏览同工作区其他对话。
  // 执行快照、state.activeConversationId、scoped API、事件缓存、草稿、模型与队列继续绑定执行对话 A；
  // state.browse 只保存捕获的 A scope、目标 B、分页、错误与代次，内容放在独立只读容器 #browse-panel。
  // 请求统一经 api.a9.forScope(A scope).browseConversation；B 从不成为任何写 API 的 scope。
  // ------------------------------------------------------------------
  const BROWSE_FACT_PAGE = 20;
  const BROWSE_FACT_WINDOW = 100;
  const BROWSE_EVENT_PAGE = 150;
  const BROWSE_EVENT_WINDOW = 600;
  // 执行侧区域：A 的正文、输入/队列/审批/回答、后台进程处置、目录与权限菜单、检查器。返回后恢复并按快照重绘。
  const BROWSE_HIDDEN_IDS = ['conversation', 'composer-wrap', 'a9-managed-processes', 'a9-template-samples', 'conversation-find', 'workdir-control',
    'a9-mode-open', 'a9-provider-open', 'a9-surface', 'conversation-current-actions', 'workspace-menu', 'conversation-row-menu'];
  const BROWSE_DISABLED_IDS = ['conversation-new', 'conversation-more', 'conversation-filter', 'conversation-find-open',
    'open-settings', 'workspace-select'];
  const BROWSE_ERROR_TEXT = Object.freeze({
    A9_CONVERSATION_MISMATCH: '该对话不属于当前工作区或已不存在',
    A9_SCOPE_STALE: '执行对话或工作区已变化，请返回后重新打开',
    A9_SCOPE_REQUIRED: '当前没有可用的执行对话，无法只读查看',
    A9_SCOPE_INVALID: '查看目标与执行对话不一致，请返回后重新打开',
    A9_PAYLOAD_INVALID: '分页参数无效，请回到最新后再试',
    A9_ACTION_UNAVAILABLE: '当前运行时不提供只读查看',
    ELECTRON_SQLITE_UNAVAILABLE: '当前运行时不提供只读查看',
    A9_DIAGNOSTICS_MODE: '诊断模式不提供只读查看',
  });

  function browseScopeMatches(browse, snapshot) {
    const scope = snapshot && snapshot.scope;
    return Boolean(browse && scope && scope.workspaceId === browse.scope.workspaceId
      && scope.conversationId === browse.scope.conversationId
      && snapshot.activeConversationId === browse.scope.conversationId);
  }

  /** 入口守卫：浏览期间所有写入口（含快捷键与旧 DOM）在此停下，只留可见说明，不派发任何请求。 */
  function browseBlocked(label) {
    if (!state.browse) return false;
    const note = el('browse-guard-note');
    if (note) {
      note.textContent = `只读查看中不能${label}。请先“返回执行对话”。`;
      note.hidden = false;
    }
    return true;
  }

  function newBrowseSection() {
    return { items: [], cursor: null, hasMore: false, loading: false, loaded: false, error: '', failedMode: null, newerReleased: false };
  }

  function applyBrowseChrome() {
    const browsing = Boolean(state.browse);
    setWorkbenchPaneClass('browsing', browsing);
    el('browse-panel').hidden = !browsing;
    el('browse-inspector-note').hidden = !browsing;
    const searching = Boolean(state.browse && state.browse.search);
    if (el('history-search')) el('history-search').hidden = !searching;
    ['browse-facts-section', 'browse-events-section'].forEach(id => { if (el(id)) el(id).hidden = searching; });
    if (!browsing) return;
    BROWSE_HIDDEN_IDS.forEach((id) => { const node = el(id); if (node) node.hidden = true; });
    BROWSE_DISABLED_IDS.forEach((id) => { const node = el(id); if (node) node.disabled = true; });
  }

  function enterBrowseChrome() {
    const prompt = el('task-prompt');
    state.browseReturn = {
      value: prompt.value,
      draftSavePending: Boolean(state.draftTimer),
      selectionStart: prompt.selectionStart,
      selectionEnd: prompt.selectionEnd,
      selectionDirection: prompt.selectionDirection || 'none',
      scrollTop: el('conversation').scrollTop,
      follow: state.streamFollow,
    };
    if (state.draftTimer) {
      root.clearTimeout(state.draftTimer);
      state.draftTimer = null;
    }
    // 菜单与查找属于执行视图；先收起，再记录各入口原值供返回时恢复。
    if (!el('conversation-find').hidden) {
      el('conversation-find').hidden = true;
      el('conversation-find-open').setAttribute('aria-expanded', 'false');
      state.findMatches = [];
      state.findIndex = -1;
    }
    setWorkspaceMenu(false);
    setConversationMenu(false);
    setWorkdirMenu(false);
    closeRowMenu(false);
    cancelPendingUndo();
    state.browseSaved = BROWSE_HIDDEN_IDS.concat(BROWSE_DISABLED_IDS)
      .map((id) => { const node = el(id); return node ? [id, node.hidden, node.disabled] : null; })
      .filter(Boolean);
  }

  /** 打开或切换只读查看。只在执行 scope 与当前快照一致、目标属于当前工作区时生效。 */
  function openBrowse(targetId, options = {}) {
    const snapshot = state.snapshot;
    const scope = snapshot && snapshot.scope;
    if (!scope || typeof scope.workspaceId !== 'string' || typeof scope.conversationId !== 'string'
      || scope.conversationId !== snapshot.activeConversationId) return false;
    if (!api || !api.a9 || typeof api.a9.forScope !== 'function') return false;
    if (state.workspaceOperation || state.defaultConversationPending) return false;
    if (!targetId || (targetId === scope.conversationId && !options.search)) return false;
    const target = (snapshot.conversations || []).find((item) => item.sessionId === targetId);
    if (!target) return false;
    if (state.browse && state.browse.targetId === targetId && Boolean(state.browse.search) === Boolean(options.search) && browseScopeMatches(state.browse, snapshot)) return true;
    const focused = document.activeElement;
    const fromDirectory = Boolean(focused && ['conversation-list', 'conversation-archive-list']
      .some((id) => el(id) && typeof el(id).contains === 'function' && el(id).contains(focused)));
    if (!state.browse) enterBrowseChrome();
    state.browseGeneration += 1;
    state.browse = {
      generation: state.browseGeneration,
      scope: { workspaceId: scope.workspaceId, conversationId: scope.conversationId },
      targetId,
      title: target.title || '新对话',
      archived: target.state === 'archived',
      executionSignature: null,
      facts: newBrowseSection(),
      events: newBrowseSection(),
      search: options.search ? { generation: 0, query: '', results: [], loading: false, nextBefore: null, error: '', navigation: 0 } : null,
    };
    el('browse-guard-note').hidden = true;
    applyBrowseChrome();
    renderBrowseHeader();
    renderBrowseExecution(snapshot);
    renderBrowseSection('facts');
    renderBrowseSection('events');
    el('browse-stream').scrollTop = 0;
    renderConversationDirectory(snapshot);
    if (fromDirectory) focusDirectoryRow({ workspaceId: scope.workspaceId, conversationId: targetId });
    else el('browse-return').focus();
    if (options.search) { renderHistorySearch(); el('history-query').value = ''; el('history-query').focus(); }
    else { void loadBrowsePage('facts', 'initial'); void loadBrowsePage('events', 'initial'); }
    return true;
  }

  /** 退出浏览：作废代次、释放只读 DOM、恢复执行视图入口；用户主动返回时恢复输入草稿的焦点与选区。 */
  function exitBrowse(options = {}) {
    if (!state.browse) return false;
    state.browse = null;
    state.browseGeneration += 1;
    (state.browseSaved || []).forEach(([id, hidden, disabled]) => {
      const node = el(id);
      if (node) { node.hidden = hidden; node.disabled = disabled; }
    });
    state.browseSaved = null;
    ['facts', 'events'].forEach((kind) => renderBrowseSection(kind));
    text('browse-execution-status', '');
    el('browse-guard-note').hidden = true;
    applyBrowseChrome();
    const back = state.browseReturn;
    state.browseReturn = null;
    if (options.rerender !== false && state.snapshot) renderSnapshot(state.snapshot);
    if (options.restoreFocus && back) {
      restoreBrowseReturn(back);
      if (back.draftSavePending && el('task-prompt').value === back.value) scheduleDraftSave();
    }
    // A9-77: a receipt deferred while browsing settles now, still in the execution scope.
    // A scope change (rerender false) waits for that conversation's draft to be shown again.
    if (options.rerender !== false) void settleSteeringDraft();
    return true;
  }

  function restoreBrowseReturn(back) {
    state.streamFollow = back.follow;
    if (back.follow) scrollToLatest();
    else el('conversation').scrollTop = back.scrollTop;
    const prompt = el('task-prompt');
    if (prompt && !prompt.disabled && typeof prompt.focus === 'function') {
      prompt.focus({ preventScroll: true });
      if (prompt.value === back.value && typeof prompt.setSelectionRange === 'function'
        && Number.isInteger(back.selectionStart) && Number.isInteger(back.selectionEnd)) {
        prompt.setSelectionRange(back.selectionStart, back.selectionEnd, back.selectionDirection);
      }
      return;
    }
    const scope = state.snapshot && state.snapshot.scope;
    if (scope) focusDirectoryRow({ workspaceId: scope.workspaceId, conversationId: scope.conversationId });
  }

  function renderBrowseHeader() {
    const browse = state.browse;
    if (!browse) return;
    text('browse-title', browse.search ? '只读历史搜索' : `只读查看：${browse.title}${browse.archived ? '（已归档）' : ''}`);
  }

  function browseExecutionState(snapshot) {
    const managed = activeManagedProcesses(snapshot).length;
    if (snapshot.pendingApproval || snapshot.agentStatus === 'needs_approval') {
      return { label: '等待批准', kind: 'attention', hint: '执行对话有待批准的操作，请返回执行对话处理；此处不显示也不能处理审批。' };
    }
    if (snapshot.pendingHandover) return { label: '等待人工接管', kind: 'attention', hint: '返回执行对话继续或取消。' };
    if (snapshot.pendingQuestion || snapshot.agentStatus === 'needs_input') {
      return { label: '等待回答', kind: 'attention', hint: '执行对话在等待你的回答，请返回执行对话处理。' };
    }
    if (snapshot.agentStatus === 'cancelling') return { label: '正在停止', kind: 'running', hint: '' };
    if (snapshot.agentStatus === 'running') return { label: '运行中', kind: 'running', hint: '继续执行，完成后不会自动切回。' };
    if (managed > 0) return { label: `后台进程运行中 ${managed}`, kind: 'running', hint: '停止后台进程需返回执行对话。' };
    if (root.win7AgentStatus.isFailure(snapshot.agentStatus)) return { label: '失败', kind: 'error', hint: '返回执行对话查看详情。' };
    return { label: '空闲', kind: 'idle', hint: '返回后可继续正常操作。' };
  }

  /** 轮询时只更新执行状态摘要；内容不变时不改 DOM，避免读屏重复播报或打断选区。 */
  function renderBrowseExecution(snapshot) {
    const browse = state.browse;
    const node = el('browse-execution-status');
    if (!browse || !node || !snapshot) return;
    const current = (snapshot.conversations || []).find((item) => item.sessionId === browse.scope.conversationId);
    const status = browseExecutionState(snapshot);
    const title = (current && current.title) || '当前对话';
    const signature = JSON.stringify([title, status.label, status.hint]);
    if (browse.executionSignature === signature) return;
    browse.executionSignature = signature;
    node.textContent = '';
    node.dataset.state = status.kind;
    const label = document.createElement('span');
    label.textContent = '执行对话';
    const name = document.createElement('strong');
    name.textContent = title;
    const tag = document.createElement('span');
    tag.className = `status-tag ${status.kind === 'attention' ? 'denied' : status.kind === 'running' ? 'running' : status.kind === 'error' ? 'failed' : 'stopped'}`;
    tag.textContent = status.label;
    node.appendChild(label);
    node.appendChild(name);
    node.appendChild(tag);
    if (status.hint) {
      const hint = document.createElement('span');
      hint.className = 'browse-execution-hint';
      hint.textContent = status.hint;
      node.appendChild(hint);
    }
  }

  function browseErrorText(error) {
    const code = error && error.error ? error.error.code : error && error.code;
    const safe = typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : '';
    // 传输层 message 未必经过脱敏，只显示固定中文与错误码。
    return `${BROWSE_ERROR_TEXT[safe] || '读取失败'}${safe ? `（${safe}）` : ''}，可重试。`;
  }

  function mergeBrowsePage(section, kind, response, mode) {
    if (kind === 'facts') {
      const page = (Array.isArray(response.facts) ? response.facts : [])
        .filter((fact) => fact && typeof fact.taskId === 'string');
      const known = new Set(section.items.map((fact) => fact.taskId));
      section.items = mode === 'older' ? page.filter((fact) => !known.has(fact.taskId)).concat(section.items) : page;
      section.hasMore = response.hasMore === true && Boolean(response.nextBefore);
      section.cursor = section.hasMore ? response.nextBefore : null;
    } else {
      const page = (Array.isArray(response.events) ? response.events : []).map(normalizeQueriedEvent).filter(Boolean);
      const known = new Set(section.items.map((event) => event.eventId));
      section.items = (mode === 'older' ? page.filter((event) => !known.has(event.eventId)).concat(section.items) : page)
        .sort((a, b) => a.eventId - b.eventId);
      section.hasMore = response.hasMore === true && section.items.length > 0;
      section.cursor = section.items.length ? section.items[0].eventId : null;
    }
    // 窗口上限：继续向更早翻页时释放最新一端，保持 DOM 与内存有界；“回到最新”重新读取首页。
    const windowSize = kind === 'facts' ? BROWSE_FACT_WINDOW : BROWSE_EVENT_WINDOW;
    if (section.items.length > windowSize) {
      section.items = section.items.slice(0, windowSize);
      section.newerReleased = true;
    }
  }

  async function loadBrowsePage(kind, mode) {
    const browse = state.browse;
    if (!browse || !browse[kind]) return null;
    const section = browse[kind];
    if (section.loading || (mode === 'older' && (!section.hasMore || section.cursor === null))) return null;
    if (!browseScopeMatches(browse, state.snapshot)) { exitBrowse({ restoreFocus: false }); return null; }
    const generation = browse.generation;
    const isCurrent = () => state.browse === browse && state.browseGeneration === generation
      && browseScopeMatches(browse, state.snapshot);
    const payload = { conversationId: browse.targetId, kind, limit: kind === 'facts' ? BROWSE_FACT_PAGE : BROWSE_EVENT_PAGE };
    if (mode === 'older' && kind === 'facts') payload.before = { createdAt: section.cursor.createdAt, taskId: section.cursor.taskId };
    if (mode === 'older' && kind === 'events') payload.beforeEventId = section.cursor;
    if (mode === 'initial') Object.assign(section, newBrowseSection());
    section.loading = true;
    section.error = '';
    section.failedMode = null;
    renderBrowseSection(kind);
    try {
      const target = api.a9.forScope({ workspaceId: browse.scope.workspaceId, conversationId: browse.scope.conversationId });
      const response = await target.browseConversation(payload);
      if (!isCurrent()) return null;
      if (!response || response.ok !== true || response.conversationId !== browse.targetId) throw response || new Error('A9_BROWSE_FAILED');
      if (typeof response.title === 'string' && response.title) {
        browse.title = response.title.slice(0, 200);
        renderBrowseHeader();
      }
      mergeBrowsePage(section, kind, response, mode);
      section.loaded = true;
      return response;
    } catch (error) {
      if (!isCurrent()) return null;
      section.error = browseErrorText(error);
      section.failedMode = mode;
      return null;
    } finally {
      // 迟到回复（含错误）不改动新目标或执行视图。
      if (isCurrent()) {
        section.loading = false;
        renderBrowseSection(kind);
      }
    }
  }

  /** withDelivery=false：另一栏实时视图（ADR-0406）复用卡片，不附带 A9-57 浏览目标的交付卡。 */
  function buildBrowseFact(fact, withDelivery = true) {
    const item = document.createElement('li');
    item.className = 'turn-block browse-fact';
    item.dataset.taskId = fact.taskId;
    const request = document.createElement('div');
    request.className = 'turn-request';
    const head = document.createElement('div');
    head.className = 'turn-request-head';
    const label = document.createElement('strong');
    label.textContent = '请求';
    const time = document.createElement('span');
    time.textContent = fact.createdAt ? new Date(fact.createdAt).toLocaleString() : '';
    head.appendChild(label);
    head.appendChild(time);
    const body = document.createElement('div');
    body.className = 'turn-request-body';
    renderRequestBody(body, fact.requestPrompt || '', NOTE_LIMIT, '（继续执行的轮次，没有新的请求文本）',
      { onOpenLink: typeof openExternalLink === 'function' ? openExternalLink : undefined });
    request.appendChild(head);
    request.appendChild(body);
    const outcome = document.createElement('div');
    // A9-75：与执行流同一色调；未完成的轮次（无终态）不着色。
    const tone = TERMINAL_OUTCOMES.has(fact.outcome) ? outcomeTone(fact.outcome) : '';
    outcome.className = `outcome-card${tone ? ` ${tone}` : ''}`;
    const outcomeHead = document.createElement('div');
    outcomeHead.className = 'outcome-head';
    const outcomeLabel = document.createElement('strong');
    outcomeLabel.textContent = '最终答复';
    const outcomeState = document.createElement('span');
    outcomeState.textContent = OUTCOME_LABELS[fact.outcome] || String(fact.outcome || '状态未知').slice(0, 40);
    outcomeHead.appendChild(outcomeLabel);
    outcomeHead.appendChild(outcomeState);
    const outcomeBody = document.createElement('div');
    outcomeBody.className = 'outcome-body';
    setOutcomeText(outcomeBody, fact.finalMessage ? clampText(outcomeMessageText(fact.finalMessage), NOTE_LIMIT)
      : TERMINAL_OUTCOMES.has(fact.outcome) ? '（没有保存最终答复）' : '（尚未完成，没有最终答复）');
    outcome.appendChild(outcomeHead);
    outcome.appendChild(outcomeBody);
    item.appendChild(request);
    item.appendChild(outcome);
    if (withDelivery && fact.turnId && state.browse) item.appendChild(buildDeliveryCard(state.browse.targetId, fact.turnId, true));
    return item;
  }

  /** 已保存过程记录：只读文本与既有的计划/审批留痕样式，不复用可触发执行、撤销或恢复的卡片。 */
  function buildBrowseEvent(event) {
    const item = document.createElement('li');
    item.className = 'browse-event';
    item.dataset.eventId = String(event.eventId);
    const data = event.data || {};
    if (event.type === 'plan_updated') {
      const card = buildPlanCard(data);
      if (typeof data.plan === 'string') {
        const body = document.createElement('p');
        body.className = 'note-line';
        body.textContent = clampText(data.plan, NOTE_LIMIT);
        card.insertBefore(body, card.children[1] || null);
      }
      item.appendChild(card);
      return item;
    }
    // A9-75：与执行流相同的中文动作名。
    const approvalAction = String(data.toolName ? toolHeadline(data).trim() : '操作').slice(0, 80);
    if (event.type === 'approval_invalidated') {
      item.appendChild(buildApprovalRecord('denied', `审批已失效：${approvalAction}`,
        data.invalidatedAt ? new Date(data.invalidatedAt).toLocaleString() : ''));
      return item;
    }
    if (event.type === 'approval_required' || event.type === 'approval_resolved') {
      const approved = data.decision === 'approved';
      item.appendChild(event.type === 'approval_required'
        ? (data.autoApproved === true
          ? buildApprovalRecord('approved auto', `已自动批准（完全访问）：${approvalAction}`, clampText(data.summary || data.reason || '', 2000))
          : buildApprovalRecord('pending', `当时请求批准：${approvalAction}`, clampText(data.summary || data.reason || '', 2000)))
        : buildApprovalRecord(approved ? 'approved' : 'denied', `${approved ? '已批准' : '已拒绝'}：${approvalAction}`,
          data.decidedAt ? new Date(data.decidedAt).toLocaleString() : ''));
      return item;
    }
    const head = document.createElement('div');
    head.className = 'browse-event-head';
    const label = document.createElement('span');
    label.className = 'browse-event-label';
    label.textContent = String(event.type === 'tool_start' ? `开始${toolHeadline(data)}`
      : event.type === 'tool_output' ? `${data.stream === 'stderr' ? 'stderr' : 'stdout'} 输出片段` : timelineEntryLabel(event)).slice(0, 300);
    head.appendChild(label);
    if (event.type === 'tool_end' && data.toolName) {
      const [status, statusLabel] = toolEndStatus(data);
      const tag = document.createElement('span');
      tag.className = `status-tag ${status}`;
      tag.textContent = statusLabel;
      head.appendChild(tag);
    }
    const time = document.createElement('time');
    time.textContent = event.timestamp ? new Date(event.timestamp).toLocaleString() : '';
    head.appendChild(time);
    item.appendChild(head);
    if (event.type === 'tool_end' && data.toolName) {
      appendToolResult(item, data, clampText(toolDetailText(data), TOOL_OUTPUT_LIMIT));
      return item;
    }
    const detail = event.type === 'model_note' ? clampText(data.content, NOTE_LIMIT)
      : event.type === 'tool_end' ? clampText(toolDetailText(data), TOOL_OUTPUT_LIMIT)
        : event.type === 'tool_output' && typeof data.text === 'string' ? clampText(data.text, TOOL_OUTPUT_LIMIT) : '';
    if (detail) {
      const pre = document.createElement(event.type === 'model_note' ? 'p' : 'pre');
      pre.className = event.type === 'model_note' ? 'note-line' : 'activity-detail';
      pre.textContent = detail;
      item.appendChild(pre);
    }
    return item;
  }

  function renderBrowseSection(kind) {
    const browse = state.browse;
    const section = browse ? browse[kind] : null;
    const list = el(`browse-${kind}`);
    const older = el(`browse-${kind}-older`);
    const retry = el(`browse-${kind}-retry`);
    const latest = el(`browse-${kind}-latest`);
    if (!list) return;
    if (!section) {
      list.textContent = '';
      list.dataset.signature = '';
      [older, retry, latest].forEach((button) => { button.hidden = true; });
      text(`browse-${kind}-status`, '');
      text(`browse-${kind}-count`, '');
      return;
    }
    const facts = kind === 'facts';
    const items = section.items;
    const key = (entry) => (facts ? entry.taskId : entry.eventId);
    const signature = items.length ? `${browse.generation}:${items.length}:${key(items[0])}:${key(items[items.length - 1])}` : `${browse.generation}:0`;
    // 只在数据真正变化时重建列表；仅加载状态变化不打断用户的文本选择。
    if (list.dataset.signature !== signature) {
      list.dataset.signature = signature;
      list.textContent = '';
      items.forEach((entry) => list.appendChild(facts ? buildBrowseFact(entry) : buildBrowseEvent(entry)));
    }
    retry.hidden = !section.error;
    retry.disabled = section.loading;
    older.hidden = !section.hasMore || Boolean(section.error);
    older.disabled = section.loading;
    older.textContent = section.loading ? '正在加载…' : facts ? '加载更早请求' : '加载更早记录';
    latest.hidden = !section.newerReleased || Boolean(section.error);
    latest.disabled = section.loading;
    const windowSize = facts ? BROWSE_FACT_WINDOW : BROWSE_EVENT_WINDOW;
    text(`browse-${kind}-count`, items.length ? `${items.length}${section.hasMore ? '+' : ''}` : '');
    text(`browse-${kind}-status`, section.error
      || (section.loading && !section.loaded ? '正在读取已保存历史…'
        : section.loaded && !items.length ? (facts ? '这个对话还没有已保存的请求。' : '这个对话没有已保存的过程记录。')
          : section.newerReleased ? `为控制内存只保留 ${windowSize} 条；较新的条目已释放，可“回到最新”重新读取。`
            : section.hasMore ? '只显示最近部分；更早内容仍完整保存在本机，可逐页加载。' : ''));
  }

  /** A9-75：可解析的时间显示为本地时间；不可解析的原值原样显示，不猜测。 */
  function localTime(value) {
    const stamp = Date.parse(value || '');
    return Number.isFinite(stamp) ? new Date(stamp).toLocaleString() : String(value || '');
  }

  // Search lives inside the A9-57 read-only chrome, including for the current
  // conversation. Execution scope and composer state never become search state.
  function openHistorySearch() {
    const snapshot = state.snapshot;
    if (!snapshot || !snapshot.scope) return;
    if (openBrowse(snapshot.activeConversationId, { search: true })) {
      el('history-query').focus();
    }
  }
  function currentHistorySearch() { return state.browse && state.browse.search; }
  function invalidateHistorySearch() {
    const search = currentHistorySearch();
    if (!search) return;
    search.generation += 1; search.navigation += 1; search.loading = false;
    search.results = []; search.nextBefore = null; search.error = ''; search.query = '';
    search.page = 0; search.failedNext = false;
    el('history-source').hidden = true; el('history-source').textContent = '';
    renderHistorySearch();
  }
  function renderHistorySearch() {
    const search = currentHistorySearch();
    if (!search) return;
    text('history-status', search.error || (search.loading ? '正在查询本机保留历史…'
      : search.query ? search.results.length ? `第 ${search.page || 1} 页 · ${search.results.length} 条结果` : '没有匹配的保留历史。'
        : '输入原文后按 Enter 搜索。'));
    el('history-submit').disabled = search.loading;
    el('history-retry').hidden = !search.error;
    el('history-retry').disabled = search.loading;
    el('history-next').hidden = !search.nextBefore || Boolean(search.error);
    el('history-next').disabled = search.loading;
    el('history-first').hidden = !(search.page > 1);
    el('history-first').disabled = search.loading;
    // A loading/error state alone must not replace focused result buttons.
    Array.from(el('history-results').children).forEach(item => { if (item.children[0]) item.children[0].disabled = search.loading; });
    if (search.renderedResults === search.results) return;
    search.renderedResults = search.results;
    const list = el('history-results'); list.textContent = '';
    search.results.forEach(result => {
      const li = document.createElement('li'), button = document.createElement('button');
      button.type = 'button'; button.className = 'history-result'; button.disabled = search.loading;
      button.dataset.source = result.source; button.dataset.id = result.id;
      const head = document.createElement('strong');
      head.textContent = `${result.title || '新对话'}${result.conversationState === 'archived' ? '（已归档）' : ''} · ${result.kind === 'reply' ? '请求 / 答复' : result.kind === 'conversation.request' ? '请求' : '工具 / 错误'}`;
      // A9-75：结果时间与其他列表一样用本地时间显示，原 ISO 值留在 datetime 属性中。
      const time = document.createElement('time'); time.textContent = localTime(result.createdAt);
      if (result.createdAt) time.setAttribute('datetime', String(result.createdAt));
      const snippet = document.createElement('span'); snippet.textContent = result.snippet;
      button.appendChild(head); button.appendChild(time); button.appendChild(snippet);
      button.addEventListener('click', () => { void locateHistoryResult(result, button); });
      li.appendChild(button); list.appendChild(li);
    });
  }
  async function searchHistoryPage(next) {
    const browse = state.browse, search = currentHistorySearch();
    if (!browse || !search || search.loading || !browseScopeMatches(browse, state.snapshot)) return;
    const query = el('history-query').value;
    if (!query.trim()) { invalidateHistorySearch(); return; }
    const before = next ? search.nextBefore : null;
    if (next && !before) return;
    const generation = ++search.generation; search.navigation += 1;
    const isCurrent = () => state.browse === browse && search.generation === generation && browseScopeMatches(browse, state.snapshot);
    search.query = query; search.loading = true; search.error = ''; search.failedNext = next;
    el('history-source').hidden = true; el('history-source').textContent = '';
    renderHistorySearch();
    try {
      const response = await api.a9.forScope(browse.scope).searchHistory({ query, limit: 20, ...(before ? { before } : {}) });
      if (!isCurrent()) return;
      if (!response || response.ok !== true || !Array.isArray(response.results)) throw response;
      search.results = response.results; search.nextBefore = response.nextBefore || null;
      search.page = next ? (search.page || 1) + 1 : 1;
      el('browse-stream').scrollTop = 0;
    } catch (error) { if (isCurrent()) search.error = browseErrorText(error); }
    finally { if (isCurrent()) { search.loading = false; renderHistorySearch(); } }
  }
  async function locateHistoryResult(result, returnButton) {
    const browse = state.browse, search = currentHistorySearch();
    if (!browse || !search || search.loading || !search.query || !search.results.includes(result) || !browseScopeMatches(browse, state.snapshot)) return;
    const navigation = ++search.navigation, generation = search.generation;
    const isCurrent = () => state.browse === browse && search.generation === generation && search.navigation === navigation && browseScopeMatches(browse, state.snapshot);
    const source = el('history-source'), scrollTop = el('browse-stream').scrollTop;
    source.hidden = false; source.textContent = '正在定位原始消息…';
    source.focus({ preventScroll: true });
    if (typeof source.scrollIntoView === 'function') source.scrollIntoView({ block: 'start' });
    try {
      const response = await api.a9.forScope(browse.scope).locateHistory({ conversationId: result.conversationId, source: result.source, id: result.id, query: search.query });
      if (!isCurrent()) return;
      if (!response || response.ok !== true || response.conversationId !== result.conversationId || !response.message) throw response;
      const message = response.message; source.textContent = '';
      const back = document.createElement('button'); back.type = 'button'; back.textContent = '返回搜索结果';
      back.addEventListener('click', () => { if (!isCurrent()) return; source.hidden = true; search.navigation += 1; el('browse-stream').scrollTop = scrollTop; if (returnButton.isConnected) returnButton.focus({ preventScroll: true }); });
      source.appendChild(back);
      const heading = document.createElement('h3'); heading.textContent = `${message.title || '新对话'} · 原始保留消息（只读）`; source.appendChild(heading);
      const identity = document.createElement('p'); identity.className = 'quiet';
      identity.textContent = `${localTime(message.createdAt)} · ${message.kind} · task=${message.taskId || 'UNKNOWN'} · turn=${message.turnId || 'UNKNOWN'} · ${message.source}:${message.id}`;
      source.appendChild(identity);
      const body = document.createElement('pre'); body.className = 'history-source-text'; body.textContent = message.text; source.appendChild(body);
      if (message.textOffset > 1 || message.textLength > 24000) {
        const note = document.createElement('p'); note.className = 'quiet'; note.textContent = `原文有界显示：从字符 ${message.textOffset} 起，最多 24000 字符；已截断。`; source.appendChild(note);
      }
      if (message.turnId) source.appendChild(buildDeliveryCard(result.conversationId, message.turnId, true));
      source.focus({ preventScroll: true });
      if (typeof source.scrollIntoView === 'function') source.scrollIntoView({ block: 'start' });
    } catch (error) {
      if (!isCurrent()) return;
      source.textContent = browseErrorText(error);
      source.focus({ preventScroll: true });
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重试定位';
      retry.addEventListener('click', () => { void locateHistoryResult(result, returnButton); }); source.appendChild(retry);
    }
  }

  function buildDeliveryCard(conversationId, turnId, readOnly, initialOutcome) {
    const card = document.createElement('details'); card.className = 'delivery-card'; card.dataset.turnId = turnId;
    const summary = document.createElement('summary'); summary.textContent = `本轮交付 · ${OUTCOME_LABELS[initialOutcome] || '改动 / 检查 / 未解决 / 撤销'}`; card.appendChild(summary);
    const body = document.createElement('div'); body.className = 'delivery-body'; card.appendChild(body);
    const scope = state.snapshot && state.snapshot.scope, browse = readOnly ? state.browse : null;
    const search = browse && browse.search, searchGeneration = search && search.generation, searchNavigation = search && search.navigation;
    let loading = false, loaded = false, revision = 0;
    card.deliveryStale = true;
    const isCurrent = () => scope && state.snapshot && state.snapshot.scope
      && scope.workspaceId === state.snapshot.scope.workspaceId && scope.conversationId === state.snapshot.scope.conversationId
      && (readOnly ? state.browse === browse && (!search || (search.generation === searchGeneration && search.navigation === searchNavigation)) : !state.browse);
    function line(value, className = '') { const node = document.createElement('p'); node.className = className; node.textContent = value; body.appendChild(node); }
    function button(label, handler) { const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.addEventListener('click', handler); body.appendChild(node); return node; }
    card.loadDelivery = async () => {
      if (loading || !isCurrent() || (loaded && !card.deliveryStale)) return;
      loading = true; const request = ++revision; const stamp = card.dataset.stamp;
      if (!loaded) { body.textContent = ''; line('正在读取已保存的交付记录…', 'quiet'); }
      try {
        const response = await api.a9.forScope(scope).getDelivery({ conversationId, turnId });
        if (!isCurrent() || revision !== request) return;
        if (!response || response.ok !== true || !response.card || response.card.turnId !== turnId || response.card.conversationId !== conversationId) throw response;
        const value = response.card;
        // Polling does not replace details/summary or focus. Unchanged facts do
        // not rebuild even the inner body (expanded state and selection survive).
        const signature = JSON.stringify(value);
        loaded = true; card.deliveryStale = card.dataset.stamp !== stamp;
        if (card.dataset.signature === signature) { if (card.syncDeliveryActions) card.syncDeliveryActions(); return; }
        const focused = document.activeElement;
        const focusLabel = focused && body.contains(focused) ? focused.textContent : null;
        const scroller = el(readOnly ? 'browse-stream' : 'conversation'), scrollTop = scroller.scrollTop;
        card.dataset.signature = signature; body.textContent = '';
        summary.textContent = `本轮交付 · ${OUTCOME_LABELS[value.outcome] || value.outcome || 'UNKNOWN'}`;
        if (value.liveOutcome) line(`当前执行状态：${OUTCOME_LABELS[value.liveOutcome] || value.liveOutcome}；以下为已保存的记录。`);
        line(`已保存结果：${OUTCOME_LABELS[value.outcome] || value.outcome || 'UNKNOWN'} · 验证：${value.verification || 'UNKNOWN'}`);
        const changes = value.changes || { evidence: 'UNKNOWN' };
        if (changes.evidence !== 'checkpoint_metadata') line(`改动：UNKNOWN · 没有可用的保存点记录（${changes.diagnostic || 'UNKNOWN'}）。`, 'quiet');
        else {
          line(`改动：保存点记录 ${changes.total} 项${changes.incomplete ? '；本轮结束后的收集未完成，清单不完整' : ''}。`);
          (changes.files || []).forEach(file => line(`${file.action} · ${file.path}${file.undone ? ' · 已记录撤销' : ''}${file.warning ? ` · ${file.warning}` : ''}${file.textTruncated ? ' · 文本已截断' : ''}`));
          if (changes.remaining) line(`另有 ${changes.remaining} 项未展开。`, 'quiet');
        }
        line('检查：以下是实际命令观察；退出 0 本身不表示测试已验证。');
        if (!(value.checks || []).length) line('命令观察：UNKNOWN / NOT_PERFORMED（没有保留的执行观察）。', 'quiet');
        (value.checks || []).forEach(check => line(`${check.command}\nexit=${check.exitCode === null ? 'UNKNOWN' : check.exitCode} · ${check.status}${check.timedOut ? ' · 超时' : ''}${check.commandTruncated ? ' · 命令文本已截断' : ''} · event=${check.eventId}`, 'delivery-command'));
        if (value.checksRemaining) line(`另有 ${value.checksRemaining} 条命令观察未展开。`, 'quiet');
        if (value.verificationEvidence) line(`精确验证证据：${value.verificationEvidence.command}\nexit=${value.verificationEvidence.exitCode}${value.verificationEvidence.commandTruncated ? ' · 命令文本已截断' : ''} · event=${value.verificationEvidence.eventId}`, 'delivery-command');
        else line('精确验证证据：UNKNOWN / NOT_PERFORMED（未保留）。', 'quiet');
        const outstanding = ['failed', 'blocked', 'cancelled', 'interrupted', 'completed_with_warnings', 'stuck', 'budget_exceeded', 'needs_input', 'needs_approval'].includes(value.outcome);
        line(`未解决：${outstanding ? (OUTCOME_LABELS[value.outcome] || value.outcome) + '；请核对本轮原始过程。' : 'UNKNOWN（没有独立的问题关闭清单）。'}`);
        (value.issues || []).forEach(issue => line(`event=${issue.eventId} · ${issue.text}${issue.textTruncated ? ' · 问题文本已截断' : ''}`));
        if (value.auditTruncated || value.issueLimitReached) line('摘要已截断：只列出最近 100 条结果 / 操作记录和 20 个问题，更早的记录未列出。', 'quiet');
        if (readOnly) line('撤销 / Diff：只读历史不可操作。请返回执行对话使用原有入口。', 'quiet');
        else {
          line('撤销：先查看改动，再在倒计时内确认，可随时取消。', 'quiet');
          const canAct = () => isCurrent() && !state.running && !state.snapshot.pendingApproval && !state.snapshot.pendingQuestion
            && value.checkpointAvailable === true && TERMINAL_OUTCOMES.has(value.outcome)
            && activeManagedProcesses(state.snapshot).length === 0;
          const diff = button('查看 Diff', () => { if (canAct()) void showDiff(turnId); });
          const undo = button('撤销入口（先审阅 Diff）', () => { if (canAct()) void showDiff(turnId); });
          const htmlFiles = changes.evidence === 'checkpoint_metadata'
            ? (changes.files || []).filter(file => !file.undone && file.action === 'create' && /\.html?$/i.test(file.path))
            : [];
          htmlFiles.forEach((file) => {
            button(`受限预览 HTML：${file.path}`, async () => {
              if (typeof a9.previewHtmlReport !== 'function') return;
              try {
                const resp = await a9.previewHtmlReport(file.path);
                if (!resp || resp.ok !== true) showGlobalError(errorMessage(resp, 'HTML 受限预览打开失败。'));
              } catch (err) {
                showGlobalError(errorMessage(err, 'HTML 受限预览打开失败。'));
              }
            });
          });
          card.syncDeliveryActions = () => { diff.disabled = undo.disabled = !canAct(); };
          card.syncDeliveryActions();
          if (!canAct()) line('本轮仍在执行、正在等待处理，或缺少保存点，暂时不能查看或撤销。', 'quiet');
          if (changes.evidence === 'checkpoint_metadata' && changes.total > 0) {
            line(`恢复状态：${changes.incomplete ? '部分记录待核对（仅记录项可校验后撤销）' : '已记录保存点（撤销前会确认文件没有被其他改动覆盖）'}`, 'quiet');
          }
        }
        button('重新读取交付记录', () => { card.deliveryStale = true; void card.loadDelivery(); });
        if (focusLabel) {
          const replacement = Array.from(body.children).find(node => node.tagName.toLowerCase() === 'button' && node.textContent === focusLabel);
          if (replacement) replacement.focus({ preventScroll: true });
        }
        scroller.scrollTop = scrollTop;
      } catch (error) {
        if (!isCurrent() || revision !== request) return;
        card.deliveryStale = true; body.textContent = ''; line(`交付记录读取失败：${browseErrorText(error)}`, 'quiet');
        button('重试交付摘要', () => { void card.loadDelivery(); });
      } finally { loading = false; }
    };
    card.addEventListener('toggle', () => { if (card.open) void card.loadDelivery(); });
    return card;
  }

  function bindBrowserControls() {
    const section = el('browser-controls');
    if (!section || typeof api?.a9?.browserControl !== 'function') return;
    section.hidden = false;
    const toggle = el('browser-toggle');
    const close = el('browser-close');
    const clear = el('browser-clear');
    const status = el('browser-state');
    let visible = false;
    let revision = 0;
    let clearing = false;
    let keepReceipt = false;
    async function update(command) {
      if (state.browse || clearing) return;
      const request = ++revision;
      if (command === 'clear') {
        clearing = clear.disabled = true;
        toggle.disabled = close.disabled = true;
        status.textContent = '登录态清除中…';
      }
      try {
        const response = await api.a9.browserControl(command);
        if (request !== revision) return;
        if (!response?.ok) throw new Error('A9_BROWSER_CONTROL_FAILED');
        visible = response.visible;
        toggle.textContent = visible ? '隐藏' : '显示';
        toggle.disabled = close.disabled = !response.open;
        // A poll can land immediately after a long clear. Leave its receipt
        // visible for at least one refresh interval.
        if (command === 'status' && keepReceipt && !response.open) return;
        status.textContent = command === 'clear' ? '登录态已清除'
          : !response.open ? '已关闭' : visible ? '已显示' : '后台运行';
      } catch {
        if (request === revision) status.textContent = '操作失败';
      } finally {
        if (request === revision) keepReceipt = command === 'clear';
        if (command === 'clear') clearing = clear.disabled = false;
      }
    }
    toggle.addEventListener('click', () => void update(visible ? 'hide' : 'show'));
    close.addEventListener('click', () => void update('close'));
    clear.addEventListener('click', () => void update('clear'));
    const panel = el('inspector-panel-activity');
    function refresh() {
      if (currentInspectorTab() === 'activity' && !document.hidden && !panel.hidden && section.getClientRects().length) void update('status');
    }
    el('inspector-tab-activity').addEventListener('click', () => void update('status'));
    root.setInterval(refresh, 3000);
  }

  function bind() {
    if (typeof root.addEventListener === 'function') root.addEventListener('beforeunload', () => {
      state.browseGeneration += 1;
      state.snapshotPollingClosed = true;
      state.snapshotGeneration += 1;
      if (state.stopSnapshotPush) { state.stopSnapshotPush(); state.stopSnapshotPush = null; }
      syncSnapshotPolling();
      stopLiveTracking();
      if (state.findObserver) state.findObserver.disconnect();
      root.clearTimeout(state.findTimer);
      root.clearTimeout(state.inboxSettleTimer);
      state.inboxSettleTimer = null;
      cancelPendingUndo();
    });
    el('workdir-label').addEventListener('click', () => {
      const open = el('workdir-menu').hidden;
      setWorkdirMenu(open);
      if (open) void refreshSnapshot();
    });
    el('workdir-view').addEventListener('click', () => { el('workdir-path').hidden = !el('workdir-path').hidden; });
    el('workdir-copy').addEventListener('click', () => {
      const info = state.snapshot && state.snapshot.workdir;
      if (info) text('workdir-result', copyText(info.path) ? '已复制路径。' : '复制失败，请手工选择路径。');
    });
    el('workdir-open').addEventListener('click', () => { void runWorkdirAction('open'); });
    el('workdir-rename').addEventListener('click', openWorkdirRename);
    el('workdir-link').addEventListener('click', () => { void runWorkdirAction('link'); });
    const submitWorkdirRename = () => {
      if (el('workdir-rename-apply').disabled) return;
      if (!el('workdir-rename-input').value.trim()) {
        setFieldError('workdir-rename-error', '目录名称不能为空。');
        return;
      }
      void runWorkdirAction('rename');
    };
    el('workdir-rename-apply').addEventListener('click', submitWorkdirRename);
    el('workdir-rename-cancel').addEventListener('click', () => closeDialog(el('workdir-rename-dialog')));
    // A9-75：<form method="dialog"> 的隐式提交（输入框或单选里按 Enter）会直接关闭对话框并丢弃输入。
    // 重命名改为“Enter 即保存”；权限选择仍须点按钮确认，Enter 既不关闭必选对话框，也不替用户选定权限。
    const onFormSubmit = (id, handler) => {
      const form = el(id);
      if (form) form.addEventListener('submit', (event) => { event.preventDefault(); handler(); });
    };
    onFormSubmit('conversation-rename-form', () => { void applyConversationRename(); });
    onFormSubmit('workdir-rename-form', submitWorkdirRename);
    onFormSubmit('a9-mode-form', () => {});
    el('workdir-menu').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { setWorkdirMenu(false); el('workdir-label').focus(); }
    });
    document.addEventListener('click', (event) => {
      if (!el('workdir-menu').hidden && !el('workdir-control').contains(event.target)) setWorkdirMenu(false);
    });
    el('workspace-select').addEventListener('click', () => { void chooseWorkspace(); });
    if (el('history-open')) {
      // Keep the composer's selection until browse guards are installed.
      // Native mouse focus normally blurs the composer before click runs.
      el('history-open').addEventListener('mousedown', event => event.preventDefault());
      el('history-open').addEventListener('click', openHistorySearch);
    }
    if (el('history-form')) el('history-form').addEventListener('submit', event => { event.preventDefault(); void searchHistoryPage(false); });
    if (el('history-query')) el('history-query').addEventListener('input', invalidateHistorySearch);
    if (el('history-clear')) el('history-clear').addEventListener('click', () => { el('history-query').value = ''; invalidateHistorySearch(); el('history-query').focus(); });
    if (el('history-next')) el('history-next').addEventListener('click', () => { void searchHistoryPage(true); });
    if (el('history-first')) el('history-first').addEventListener('click', () => { void searchHistoryPage(false); });
    if (el('history-retry')) el('history-retry').addEventListener('click', () => { void searchHistoryPage(Boolean(state.browse && state.browse.search && state.browse.search.failedNext)); });
    if (el('history-search')) el('history-search').addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); exitBrowse({ restoreFocus: true }); }
    });
    // A9-57：只读查看的返回、分页与重试。
    el('browse-return').addEventListener('click', () => { exitBrowse({ restoreFocus: true }); });
    ['facts', 'events'].forEach((kind) => {
      el(`browse-${kind}-older`).addEventListener('click', () => { void loadBrowsePage(kind, 'older'); });
      el(`browse-${kind}-latest`).addEventListener('click', () => { void loadBrowsePage(kind, 'initial'); });
      el(`browse-${kind}-retry`).addEventListener('click', () => {
        const section = state.browse && state.browse[kind];
        if (section) void loadBrowsePage(kind, section.failedMode || 'initial');
      });
    });
    el('task-prompt').addEventListener('input', () => { resizeComposer(); markSteeringDraftEdited(); scheduleDraftSave(); });
    el('task-prompt').addEventListener('blur', event => {
      if (event.relatedTarget === el('history-open')) return;
      void saveDraftNow();
    });
    el('task-prompt').addEventListener('keydown', (event) => {
      if (!state.running && event.key === 'Enter' && !event.shiftKey && event.isComposing !== true && event.keyCode !== 229) {
        event.preventDefault();
        void submitPrompt();
      }
    });
    el('run-task').addEventListener('click', () => { void submitPrompt(); });
    // A9-83（ADR-0407）：➕、粘贴与拖入添加附件。
    el('composer-attach')?.addEventListener('click', () => { void chooseComposerAttachments(); });
    el('task-prompt').addEventListener('paste', onComposerPaste);
    const composerBox = typeof el('task-prompt').closest === 'function' ? el('task-prompt').closest('.composer') : null;
    if (composerBox) {
      composerBox.addEventListener('dragover', (event) => {
        if (!draggingFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = attachmentBlockReason() ? 'none' : 'copy';
        composerBox.classList.add('drop-active');
      });
      composerBox.addEventListener('dragleave', (event) => {
        if (!composerBox.contains(event.relatedTarget)) composerBox.classList.remove('drop-active');
      });
      composerBox.addEventListener('drop', (event) => {
        if (!draggingFiles(event)) return;
        event.preventDefault();
        composerBox.classList.remove('drop-active');
        const files = Array.from(event.dataTransfer.files || []);
        if (files.length) void stageComposerFiles(files, false);
      });
    }
    el('steer-task')?.addEventListener('click', () => { void steerPrompt(); });
    el('queue-task').addEventListener('click', () => { void updateQueue('add'); });
    el('queue-toggle').addEventListener('click', () => {
      const queue = state.snapshot && state.snapshot.queue;
      if (queue) void updateQueue(queue.paused ? 'resume' : 'pause');
    });
    el('cancel-task').addEventListener('click', () => { void stopTurn(); });
    el('rail-stop').addEventListener('click', () => { void stopTurn(); });
    el('conversation-new').addEventListener('click', () => { void createConversation(); });
    // A9-72：收件箱排列、待处理列表、输入区写槽位跳转与主进程通知。
    loadInboxPrefs();
    syncInboxViewButton();
    el('conversation-view').addEventListener('click', () => setInboxView(state.inboxView === 'workspace' ? 'inbox' : 'workspace'));
    el('conversation-due').addEventListener('click', () => { if (el('a9-due-panel').hidden) openNoticePanel(); else closeNoticePanel(true); });
    el('a9-due-close').addEventListener('click', () => closeNoticePanel(true));
    el('a9-due-panel').addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); closeNoticePanel(true); } });
    el('composer-mode').addEventListener('click', () => {
      const conversationId = el('composer-mode').dataset.holderConversationId;
      if (!state.browse && conversationId && state.snapshot && state.snapshot.scope) void switchConversation(conversationId);
    });
    if (api && typeof api.onA9Notification === 'function') api.onA9Notification(handleA9Notification);
    el('conversation-filter').addEventListener('click', (event) => {
      event.stopPropagation();
      setWorkspaceMenu(el('workspace-menu').hidden);
    });
    el('workspace-menu').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { setWorkspaceMenu(false); el('conversation-filter').focus(); }
    });
    document.addEventListener('click', (event) => {
      const menu = el('workspace-menu');
      if (!menu.hidden && !menu.contains(event.target) && !el('conversation-filter').contains(event.target)) setWorkspaceMenu(false);
    });
    el('conversation-workspace-search').addEventListener('keydown', handlePickerKey);
    el('conversation-pin').addEventListener('click', () => { setConversationMenu(false); togglePinnedConversation(state.activeConversationId); });
    el('workspace-close-cancel').addEventListener('click', () => closeDialog(el('workspace-close-dialog')));
    el('workspace-close-confirm').addEventListener('click', () => { void confirmWorkspaceClose(); });
    el('conversation-new-cancel').addEventListener('click', () => closeDialog(el('conversation-new-dialog')));
    el('conversation-workspace-search').addEventListener('input', () => { state.pickerIndex = 0; renderProjectPicker(); });
    el('conversation-rename').addEventListener('click', () => { setConversationMenu(false); openRenameConversation(); });
    el('conversation-archive').addEventListener('click', () => { setConversationMenu(false); void archiveCurrentConversation(); });
    el('conversation-more').addEventListener('click', () => {
      setConversationMenu(el('conversation-more').getAttribute('aria-expanded') !== 'true');
    });
    el('conversation-current-actions').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { setConversationMenu(false); el('conversation-more').focus(); }
    });
    document.addEventListener('click', (event) => {
      const menu = el('conversation-current-actions');
      const toggle = el('conversation-more');
      if (!menu.hidden && !menu.contains(event.target) && !toggle.contains(event.target)) setConversationMenu(false);
    });
    el('conversation-rename-cancel').addEventListener('click', () => closeDialog(el('conversation-rename-dialog')));
    el('conversation-rename-apply').addEventListener('click', () => { void applyConversationRename(); });
    // ADR-0114：目录搜索（含已归档，按标题过滤）。
    el('conversation-search').addEventListener('input', (event) => {
      state.searchQuery = String(event.target.value || '').trim().toLocaleLowerCase();
      renderConversationDirectory(state.snapshot);
    });
    el('conversation-find-open').addEventListener('click', openConversationFind);
    el('conversation-find-close').addEventListener('click', closeConversationFind);
    el('conversation-find-input').addEventListener('input', () => {
      state.findIndex = -1;
      refreshConversationFind(true);
    });
    el('conversation-find-prev').addEventListener('click', () => moveConversationMatch(-1));
    el('conversation-find-next').addEventListener('click', () => moveConversationMatch(1));
    el('conversation-find').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeConversationFind(); }
      if (event.key === 'Enter' && event.target === el('conversation-find-input')) {
        event.preventDefault();
        moveConversationMatch(event.shiftKey ? -1 : 1);
      }
    });
    if (typeof root.MutationObserver === 'function') {
      state.findObserver = new root.MutationObserver(() => {
        if (el('conversation-find').hidden) return;
        root.clearTimeout(state.findTimer);
        state.findTimer = root.setTimeout(() => refreshConversationFind(), 80);
      });
      state.findObserver.observe(el('a9-task-stream'), { childList: true, characterData: true, subtree: true });
    }
    document.querySelectorAll('[data-prompt]').forEach((button) => button.addEventListener('click', () => {
      el('task-prompt').value = button.dataset.prompt;
      resizeComposer();
      scheduleDraftSave();
      el('task-prompt').focus();
    }));
    // ADR-0114：流内滚动与“回到最新”。
    el('conversation').addEventListener('scroll', () => {
      const node = el('conversation');
      state.streamFollow = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
      const jump = el('jump-latest');
      if (jump && state.running) jump.hidden = state.streamFollow;
    });
    el('jump-latest').addEventListener('click', () => {
      state.streamFollow = true;
      scrollToLatest();
      const jump = el('jump-latest');
      if (jump) jump.hidden = true;
    });
    const managedDismissForm = el('a9-managed-dismiss-form');
    if (managedDismissForm) {
      managedDismissForm.addEventListener('submit', (event) => { event.preventDefault(); void confirmManagedDismiss(); });
      el('a9-managed-dismiss-cancel').addEventListener('click', closeManagedDismiss);
      el('a9-managed-dismiss-dialog').addEventListener('cancel', (event) => { event.preventDefault(); closeManagedDismiss(); });
      el('a9-managed-dismiss-dialog').addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { event.preventDefault(); closeManagedDismiss(); }
        if (event.key === 'Tab' && !state.managedDismissBusy) {
          const first = el('a9-managed-dismiss-cancel'), last = el('a9-managed-dismiss-confirm');
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      });
    }
    el('a9-mode-open').addEventListener('click', () => { if (state.snapshot) configureModeDialog(state.snapshot, true); });
    el('write-slot-owner').addEventListener('click', () => {
      const snapshot = state.snapshot;
      const conversationId = snapshot?.writeSlot?.conversationId;
      if (!state.browse && snapshot?.scope && conversationId && conversationId !== snapshot.activeConversationId) {
        void switchConversation(conversationId);
      }
    });
    el('a9-mode-apply').addEventListener('click', () => { void chooseMode(); });
    el('a9-mode-cancel').addEventListener('click', () => closeDialog(el('a9-mode-dialog')));
    el('a9-mode-dialog').addEventListener('cancel', (event) => { if (el('a9-mode-dialog').dataset.required === 'true') event.preventDefault(); });
    el('a9-provider-open').addEventListener('click', () => openDrawer('settings-drawer'));
    el('a9-setup-open-settings').addEventListener('click', openModelSettings);
    el('a9-setup-edit').addEventListener('click', openModelSettings);
    el('a9-setup-probe').addEventListener('click', () => { void probeFromSetupGuide(); });
    el('open-settings').addEventListener('click', () => openDrawer('settings-drawer'));
    el('open-diagnostics').addEventListener('click', () => { openDrawer('diagnostics-drawer'); void refreshDiagnostics(); });
    document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => closeDrawer(button.dataset.close)));
    // 视觉能力按模型 ID 自动识别：改模型时即时更新提示，不再要求用户自己确认模型是否支持图片。
    ['a9-provider-url', 'a9-provider-model'].forEach((id) => el(id).addEventListener('input', syncVisionNote));
    if (el('a9-provider-images-mode')) el('a9-provider-images-mode').addEventListener('change', syncVisionNote);
    if (el('a9-shell-kind')) el('a9-shell-kind').addEventListener('change', syncShellExplicitFields);
    el('a9-provider-apply').addEventListener('click', () => { void applyProvider(); });
    if (el('a9-quick-model')) el('a9-quick-model').addEventListener('change', () => { void switchQuickModel(); });
    bindScenarioPicker();
    bindThinkingPicker();
    bindContextMeter();
    bindSplitScreen();
    el('a9-provider-probe').addEventListener('click', () => { void probeProvider(); });
    el('a9-shell-path').readOnly = true;
    el('a9-shell-path').placeholder = '应用后由系统文件选择器确定';
    const shellVersion = el('a9-shell-version');
    shellVersion.disabled = true;
    shellVersion.placeholder = '选择后由文件身份自动测量';
    const shellVersionLabel = document.querySelector('label[for="a9-shell-version"]');
    if (shellVersionLabel) shellVersionLabel.textContent = '测量版本（不可编辑）';
    el('a9-shell-apply').addEventListener('click', () => { void applyShell(); });
    SETTINGS_TAB_IDS.forEach((name, index) => {
      const tab = el(`settings-tab-${name}`);
      if (!tab) return;
      tab.addEventListener('click', () => selectSettingsTab(name, false));
      tab.addEventListener('keydown', (event) => {
        const last = SETTINGS_TAB_IDS.length - 1;
        const target = event.key === 'ArrowRight' ? (index + 1) % SETTINGS_TAB_IDS.length
          : event.key === 'ArrowLeft' ? (index + last) % SETTINGS_TAB_IDS.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
        if (target < 0) return;
        event.preventDefault();
        selectSettingsTab(SETTINGS_TAB_IDS[target], true);
      });
    });
    if (el('settings-open-workspace')) el('settings-open-workspace').addEventListener('click', () => {
      closeDrawer('settings-drawer');
      void chooseWorkspace();
    });
    if (el('settings-open-diagnostics')) el('settings-open-diagnostics').addEventListener('click', () => {
      closeDrawer('settings-drawer');
      openDrawer('diagnostics-drawer');
      void refreshDiagnostics();
    });
    el('a9-approval-approve').addEventListener('click', () => { void decideApproval('approved'); });
    el('a9-approval-deny').addEventListener('click', () => { void decideApproval('denied'); });
    if (el('a9-approval-select-apply')) el('a9-approval-select-apply').addEventListener('click', () => { void applyOfficeSelection(); });
    if (el('a9-office-install-skills')) el('a9-office-install-skills').addEventListener('click', () => openOfficeSkillsConfirm(officeSkillsSurfaces()[0]));
    if (el('a9-office-skills-confirm-btn')) el('a9-office-skills-confirm-btn').addEventListener('click', () => { void installOfficeSkills(); });
    if (el('a9-office-skills-cancel-btn')) el('a9-office-skills-cancel-btn').addEventListener('click', closeOfficeSkillsConfirm);
    if (el('a9-settings-install-skills')) el('a9-settings-install-skills').addEventListener('click', () => openOfficeSkillsConfirm(officeSkillsSurfaces()[1]));
    if (el('a9-settings-skills-confirm-btn')) el('a9-settings-skills-confirm-btn').addEventListener('click', () => { void installOfficeSkills(); });
    if (el('a9-settings-skills-cancel-btn')) el('a9-settings-skills-cancel-btn').addEventListener('click', closeOfficeSkillsConfirm);
    el('a9-git-refresh').addEventListener('click', () => { void refreshGit(); });
    el('workspace-refresh').addEventListener('click', () => { void refreshWorkspace(state.explorerPath); });
    el('changes-refresh').addEventListener('click', async () => {
      const btn = el('changes-refresh');
      setButtonBusy(btn, true);
      try { await refreshSnapshot(); } finally { setButtonBusy(btn, false); }
    });
    bindBrowserControls();
    for (const action of handoverActions) {
      el('handover-' + action)?.addEventListener('click', () => decideHandover(action));
    }
    ['activity-refresh', 'file-activity-refresh'].forEach((id) => el(id).addEventListener('click', () => { void loadConversationEvents(); }));
    el('a9-output-copy').addEventListener('click', copyOutput);
    el('workspace-up').addEventListener('click', () => { const parts = state.explorerPath.split(/[\\/]+/).filter(Boolean); parts.pop(); void refreshWorkspace(parts.join('/')); });
    el('viewer-search').addEventListener('input', renderViewer);
    el('viewer-encoding').addEventListener('change', () => { void openWorkspaceFile(state.viewer && state.viewer.path, 1, el('viewer-encoding').value); });
    el('viewer-jump-go').addEventListener('click', () => { const line = Number(el('viewer-jump').value || 1); void openWorkspaceFile(state.viewer && state.viewer.path, line); });
    el('viewer-jump').addEventListener('keydown', (event) => {
      if (event && event.key === 'Enter') { event.preventDefault(); el('viewer-jump-go').click(); }
    });
    // A9-83 Batch 2（ADR-0409）：本地预览的按钮；网址链接的兜底处理（复制出的节点没有自身监听）。
    if (el('viewer-preview')) el('viewer-preview').addEventListener('click', () => { if (state.viewer && state.viewer.path) void openLocalPreview(state.viewer.path); });
    if (el('local-preview')) {
      el('local-preview-source').addEventListener('click', () => {
        const preview = state.localPreview;
        if (!preview) return;
        closeLocalPreview();
        void openWorkspaceFile(preview.path);
      });
      el('local-preview-reload').addEventListener('click', () => { if (state.localPreview) void openLocalPreview(state.localPreview.path); });
      el('local-preview-popout').addEventListener('click', () => { void popoutLocalPreview(); });
      el('local-preview-close').addEventListener('click', closeLocalPreview);
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('click', (event) => {
        const target = event && event.target;
        const link = target && typeof target.closest === 'function' ? target.closest('a.external-link') : null;
        if (!link || event.defaultPrevented) return;
        event.preventDefault();
        void openExternalLink(link.href);
      });
    }
    const inspectorTabs = INSPECTOR_TAB_IDS.filter(name => el(`inspector-tab-${name}`));
    inspectorTabs.forEach((name, index) => {
      const tab = el(`inspector-tab-${name}`);
      tab.addEventListener('click', () => selectTab(name, false));
      tab.addEventListener('keydown', (event) => {
        const last = inspectorTabs.length - 1;
        const target = event.key === 'ArrowRight' ? (index + 1) % inspectorTabs.length
          : event.key === 'ArrowLeft' ? (index + last) % inspectorTabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
        if (target < 0) return;
        event.preventDefault();
        selectTab(inspectorTabs[target], true);
      });
    });
    if (typeof bindKnowledgePanel === 'function') bindKnowledgePanel();
    el('open-inspector').addEventListener('click', () => toggleInspector());
    el('close-inspector').addEventListener('click', closeInspector);
    el('inspector-backdrop').addEventListener('click', closeInspector);
    el('open-navigation').addEventListener('click', toggleNavigation);
    el('close-navigation').addEventListener('click', closeNavigation);
    el('navigation-backdrop').addEventListener('click', closeNavigation);
    // UX6：1200–1439px（常见于 1366×768、100% 缩放）启动时先收起右侧信息面板，把宽度留给对话；
    // 按钮、Ctrl+I 或“查看改动”随时打开。只改启动初值，缩放窗口仍不自动折叠（A9-16 U05）。
    if (!inspectorIsDrawer() && root.innerWidth < INSPECTOR_START_OPEN_MIN_WIDTH) setWorkbenchPaneClass('inspector-closed', true);
    syncPaneState();
    el('refresh-diagnostics').addEventListener('click', () => { void refreshDiagnostics(); });
    const managedDetails = el('a9-managed-details');
    if (managedDetails) {
      // 用户主动收起后记住意图，后续轮询不再自动展开；重新展开则恢复自动展开。
      managedDetails.addEventListener('toggle', () => {
        state.managedUserCollapsed = !managedDetails.open;
      });
    }
    document.addEventListener('keydown', (event) => {
      // ADR-0114：Ctrl+K 聚焦目录搜索；Ctrl+I 切换检查器（A9-16 桌面四态/抽屉）。
      const key = String(event.key || '').toLowerCase();
      if (event.ctrlKey && !event.altKey && !event.shiftKey && key === 'f'
        && !document.querySelector('.drawer:not([hidden]), dialog[open]')) {
        event.preventDefault();
        openConversationFind();
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && key === 'k') {
        event.preventDefault();
        // 搜索框位于左侧导航内；桌面折叠态和窄屏抽屉态都必须先让容器可见，
        // 否则浏览器会接受 focus() 调用却仍把焦点留在原控件。
        openNavigation();
        const search = el('conversation-search');
        search.focus();
        if (typeof search.select === 'function') search.select();
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && key === 'n'
        && !document.querySelector('.drawer:not([hidden]), dialog[open]') && (state.browse || !el('conversation-new').disabled)) {
        event.preventDefault();
        openNavigation();
        void createConversation();
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && key === 'i') {
        event.preventDefault();
        toggleInspector();
        return;
      }
      // A9-82（ADR-0405）：Ctrl+反斜杠 打开或退出分屏。
      if (event.ctrlKey && !event.altKey && !event.shiftKey && (key === '\\' || event.code === 'Backslash')
        && !document.querySelector('.drawer:not([hidden]), dialog[open]')) {
        event.preventDefault();
        toggleSplit();
        return;
      }
      if (event.key === 'Tab') {
        const drawer = Array.from(document.querySelectorAll('.drawer:not([hidden])')).pop();
        if (drawer) { trapFocus(drawer, event); return; }
        if (inspectorIsDrawer() && el('inspector').classList.contains('open')) { trapFocus(el('inspector'), event); return; }
        if (navigationIsDrawer() && el('navigation-rail').classList.contains('open')) { trapFocus(el('navigation-rail'), event); return; }
      }
      if (event.key !== 'Escape') return;
      // Esc 撤回倒计时中的撤销（高容错：会丢东西的操作随时可收回）。
      if (state.pendingUndo && !document.querySelector('dialog[open], .drawer:not([hidden])')) { event.preventDefault(); cancelPendingUndo(); return; }
      const drawer = Array.from(document.querySelectorAll('.drawer:not([hidden])')).pop();
      if (drawer) { event.preventDefault(); closeDrawer(drawer.id); return; }
      if (!el('conversation-find').hidden) { event.preventDefault(); closeConversationFind(); return; }
      if (el('inspector').classList.contains('open')) { event.preventDefault(); closeInspector(); return; }
      if (el('navigation-rail').classList.contains('open')) { event.preventDefault(); closeNavigation(); }
    });
    // A9-16 U06：跨断点只做收敛（清理失效的抽屉/桌面机制 + 重推 aria），
    // 不再在桌面断点调用 closeInspector/closeNavigation——那会在任何一次
    // 窗口缩放时把用户打开的左右栏一起折叠。
    root.addEventListener('resize', syncPaneState);
    // C3：先订阅推送再做首次读取，启动窗口内的状态变化不会丢。
    subscribeSnapshotPush();
  }

  async function initialize() {
    if (!api || !a9) {
      showGlobalError('可信 Preload API 不可用。', null, null);
      return;
    }
    bind();
    await refreshSnapshot();
    collapseInspectorForEmptyStart();
    // History details yield to the first interactive paint. Git/diagnostics load on demand.
    root.setTimeout(() => { void loadConversationEvents(); }, 0);
    // 首屏绘制后自动读取当前检查器页（默认“文件”），不再显示“尚未读取，点击刷新”。
    root.setTimeout(() => { autoLoadInspector(currentInspectorTab(), false); }, 0);
    if (!state.snapshot) el('workspace-select').focus();
    api.signalReady();
  }

  root.win7AgentA9Workbench = Object.freeze({
    refreshSnapshot,
    submitPrompt,
    stopTurn,
    continueInterruptedTask,
    decideApproval,
    replyQuestion,
    chooseMode,
    applyProvider,
    selectTab,
  });
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
}(window));
