'use strict';
// A9 对话时间线的纯渲染/文案构造器（Phase C / C1 拆分自 a9-workbench.js）。
// 只做“事件数据 → 文案 / DOM 节点”的无状态转换：不读写工作台 state、不调用 IPC、不访问网络。
// 不可信文本一律 textContent。工作台通过 <script src="a9-card-renderers.js"> 在 a9-workbench.js
// 之前加载，并以 root.win7AgentCardRenderers 取用；测试环境可直接 require。
(function expose(root) {
  const OUTCOME_LABELS = Object.freeze({
    completed: '完成',
    completed_with_warnings: '完成（有警告）',
    blocked: '受阻',
    failed: '失败',
    cancelled: '已停止',
    interrupted: '已中断',
    // Core 的另外两个终态（a9-agent-status 归为失败阶段），此前在界面直接显示英文枚举。
    stuck: '无进展，已暂停',
    budget_exceeded: '已达本轮上限',
    needs_approval: '等待批准',
    needs_input: '等待回答',
    running: '运行中',
  });

  function clampText(value, limit) {
    const content = String(value == null ? '' : value);
    if (content.length <= limit) return content;
    return `${content.slice(0, limit)}\n[已截断；完整内容见过程记录与日志]`;
  }
  // 办公工具只带 JSON request，标题用中文动作名；具体参数仍在详情与审批摘要中显示。
  const OFFICE_TOOL_LABELS = Object.freeze({
    office_workflow_help: '查看办公能力说明',
    workspace_scan_metadata: '扫描工作区文件信息',
    document_extract: '提取资料片段',
    document_diff: '比较文档差异',
    document_search: '检索选定资料',
    excel_reconcile_preview: '预览表格对账',
    excel_reconcile_write: '生成表格对账副本',
    tool_catalog_enable: '展开本轮工具',
    batch_organize_plan: '生成文件整理计划',
    batch_organize: '执行文件整理',
    transfer_plan: '生成跨工作区移动计划',
    transfer_reconcile: '核对跨工作区移动记录',
    transfer_undo_plan: '生成跨工作区移动撤销计划',
    transfer_execute: '执行跨工作区移动',
    transfer_undo: '撤销跨工作区移动',
    archive_plan: '生成 ZIP 归档计划',
    archive_create_zip: '生成 ZIP 归档',
    template_inspect: '检查模板字段',
    template_render_sample: '生成模板样张',
    batch_render_templates: '批量套打模板',
    presentation_create: '生成 PPTX 汇报',
    html_report_create: '生成离线 HTML 看板',
    mail_source_list: '列出邮件',
    mail_source_read: '读取邮件',
    mail_extract_plan: '预览附件提取清单',
    mail_extract_attachments: '提取邮件附件',
    office_install_skills: '安装内置办公技能',
    knowledge_status: '查看知识库状态',
    knowledge_sync: '同步知识库',
    knowledge_search: '检索知识库',
    knowledge_memory_save: '保存知识库记忆',
    knowledge_memory_supersede: '标记记忆已替代',
  });

  function toolHeadline(data) {
    const name = data && data.toolName ? String(data.toolName) : 'tool';
    const args = (data && data.args) || {};
    // 审批结果等事件只带工具名、不带参数：只显示动作，不留尾随空格或空箭头。
    const subject = (label, value) => `${label} ${String(value || '')}`.trim();
    const pair = (label) => (args.source || args.destination ? `${label} ${args.source || ''} → ${args.destination || ''}`.trim() : label);
    switch (name) {
      case 'read': return subject('读取', args.path);
      case 'list': return `列出 ${args.path || '.'}`;
      case 'search': return subject('搜索', args.pattern);
      case 'write': return subject('写入', args.path);
      case 'edit': return subject('编辑', args.path);
      case 'copy': return pair('复制');
      case 'move': return pair('移动');
      case 'delete': return subject('删除', args.path);
      case 'shell': return subject('运行命令', String(args.command || '').slice(0, 80));
      case 'run_python': return subject('运行 Python', String(args.cwd || '.'));
      case 'start_process': return subject('启动后台进程', String(args.command || '').slice(0, 80));
      case 'stop_process': return subject('停止后台进程', args.handleId);
      case 'read_process_output': return subject('读取后台输出', args.handleId);
      case 'update_plan': return '更新计划';
      case 'ask_user': return '向你提问';
      case 'read_image': return subject('查看图片', args.path);
      case 'document_inspect': return subject('检查文档', args.path);
      case 'document_read': return subject('读取文档', args.path);
      case 'document_write_copy': return subject('生成文档副本', args.path);
      default: return OFFICE_TOOL_LABELS[name] || name;
    }
  }

  /** A9-75：同一终态在执行流与只读历史中使用同一色调。失败与受阻为 fail，完成为空，其余为 warn。 */
  function outcomeTone(outcome) {
    if (outcome === 'failed' || outcome === 'blocked') return 'fail';
    return outcome === 'completed' ? '' : 'warn';
  }

  function byteSize(value) {
    const bytes = Number(value);
    return bytes > 0 && bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${value} 字节`;
  }

  /**
   * A9-75：Core 少数固定英文终态说明改写为中文“结果 + 下一步”。只做显示：持久化事实与历史搜索仍是原文，
   * 变量部分（步数、字节数、工具、审批摘要）原样保留；不认识的文本原样返回。
   */
  const CORE_FINAL_MESSAGES = [
    [/^Turn cancelled by user$/, () => '已按你的要求停止本轮；已执行的操作不会自动撤销。'],
    [/^User cancelled the pending question; the Turn ended without continuing\.$/, () => '你取消了本次问询，本轮已结束，没有继续执行。'],
    [/^User cancelled the recovered question; the interrupted task was not continued\.$/, () => '你取消了重启前待回答的问题，中断的任务未继续执行。'],
    [/^Workspace closed by user; pending operations were cancelled without execution\.$/, () => '工作区已由你关闭，待处理操作已取消且未执行。'],
    [/^Turn reached max step limit \((\d+)\)$/, (match) => `本轮已达到 ${match[1]} 步上限，助手已自动停下；已执行的操作不会自动撤销。\n下一步：核对结果后发送“继续”，或把任务拆成更小的几步。`],
    [/^Turn reached output budget limit \((\d+) bytes\)$/, (match) => `本轮工具输出已达到上限（${byteSize(match[1])}），助手已自动停下；已执行的操作不会自动撤销。\n下一步：让命令只输出关键结果，再发送“继续”。`],
    [/^Agent loop detected: tool (\S+) repeated 3 times with identical arguments without making progress\.$/,
      (match) => `助手以相同参数连续 3 次${toolHeadline({ toolName: match[1] })}仍没有进展，已自动暂停，避免空转。\n下一步：补充更具体的要求，或换一种做法后再发送。`],
    [/^Shell process cleanup could not be confirmed\. Automatic execution stopped; possible process residue requires manual inspection before continuing\.$/,
      // 与 A9-34 措辞一致：不出现“已清理 / 已停止”等可被读成已证实清理的字样。
      () => '无法确认 Shell 进程树是否清理完毕，自动执行已中止；可能有残留进程。\n下一步：继续前请在系统中人工检查。'],
    [/^High impact operation requires confirmation: ([\s\S]*)$/, (match) => `高影响操作需要你的确认：${match[1]}`],
  ];
  function outcomeMessageText(message) {
    const value = String(message == null ? '' : message);
    for (const [pattern, present] of CORE_FINAL_MESSAGES) {
      const match = pattern.exec(value);
      if (match) return present(match);
    }
    return value;
  }

  function toolDetailText(data) {
    const parts = [];
    if (data.error) parts.push(String(data.error));
    if (data.result) parts.push(String(data.result));
    const shell = data.shell;
    if (shell && typeof shell === 'object') {
      if (typeof shell.stdout === 'string' && shell.stdout) parts.push(shell.stdout);
      if (typeof shell.stderr === 'string' && shell.stderr) parts.push(`[stderr]\n${shell.stderr}`);
      if (shell.exitCode !== undefined) parts.push(`exit=${shell.exitCode}`);
      if (shell.truncated) parts.push('[输出预览已截断；完整字节见日志路径]');
    }
    if (data.externalChanges && Array.isArray(data.externalChanges) && data.externalChanges.length > 0) {
      parts.push(`外部文件变更 ${data.externalChanges.length} 处`);
    }
    return parts.join('\n').trim();
  }

  // ADR-0401：工具结果的人话摘要。结果是写给模型的 JSON，事件里最多 1000 字符，可能被截断；
  // 这里只取开头的顶层字段，读不出来就不写摘要。原始输出仍完整保留在“详情”里。
  function toolResultFields(result) {
    const value = String(result == null ? '' : result);
    if (!/^\s*\{/.test(value)) return null;
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_error) {
      const fields = {};
      const errorMessage = /^\s*\{\s*"error"\s*:\s*\{[\s\S]*?"message"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(value);
      if (errorMessage) {
        try { return { error: { message: JSON.parse(`"${errorMessage[1]}"`) } }; } catch (_e) { return { error: { message: '' } }; }
      }
      // JSON.stringify(payload, null, 2) 的顶层标量字段：每行一个、缩进两格。
      const pattern = /^ {2}"([A-Za-z_][A-Za-z0-9_]*)": (-?\d+(?:\.\d+)?|true|false|null|"(?:[^"\\]|\\.)*"),?$/gm;
      let match;
      while ((match = pattern.exec(value))) {
        try { fields[match[1]] = JSON.parse(match[2]); } catch (_e) { /* 跳过无法解析的值 */ }
      }
      return Object.keys(fields).length ? fields : null;
    }
  }

  function sizeText(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} 字节`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function outputLineCount(value) {
    const content = typeof value === 'string' ? value.replace(/\n$/, '') : '';
    return content ? content.split('\n').length : 0;
  }

  function firstLine(value) {
    const line = String(value == null ? '' : value).split('\n').find((item) => item.trim()) || '';
    return line.length > 160 ? `${line.slice(0, 160)}…` : line;
  }

  const DOCUMENT_UNITS = Object.freeze({ docx: ['Word 文档', '段落或表格行'], xlsx: ['Excel 表格', '单元格'] });

  function toolSummaryText(data) {
    if (!data || typeof data !== 'object' || data.cancelled === true || data.denied) return '';
    if (data.error) return firstLine(data.error);
    const shell = data.shell && typeof data.shell === 'object' ? data.shell : null;
    if (shell) {
      const parts = [];
      if (typeof shell.exitCode === 'number') parts.push(shell.exitCode === 0 ? '命令已完成' : `命令失败，退出码 ${shell.exitCode}`);
      if (shell.timedOut === true) parts.push('已超时');
      const stdout = outputLineCount(shell.stdout);
      const stderr = outputLineCount(shell.stderr);
      parts.push(stdout ? `输出 ${stdout} 行` : '没有输出');
      if (stderr) parts.push(`错误输出 ${stderr} 行`);
      if (shell.truncated) parts.push('输出已截断');
      return parts.join(' · ');
    }
    const fields = toolResultFields(data.result);
    if (!fields) return '';
    if (fields.error) {
      const error = fields.error;
      return firstLine(error && typeof error === 'object' ? (error.message || error.code) : error) || '执行失败';
    }
    const number = (key) => (Number.isFinite(fields[key]) ? fields[key] : null);
    const truncated = fields.truncated === true ? ' · 已截断' : '';
    switch (data.toolName) {
      case 'read': {
        if (fields.isText === false) return '二进制文件，只读取了文件信息';
        const start = number('startLine');
        const read = number('linesRead');
        const total = number('totalLines');
        if (read === null || total === null) return '';
        if (total === 0) return '文件为空';
        if ((start === null || start === 1) && read >= total) return `读取全部 ${total} 行${truncated}`;
        const from = start === null ? 1 : start;
        return `读取第 ${from}–${from + Math.max(read, 1) - 1} 行，共 ${total} 行${truncated}`;
      }
      case 'list': {
        const total = number('totalEntries');
        if (total === null) return '';
        if (!Array.isArray(fields.entries)) return `共 ${total} 项${truncated}`;
        const folders = fields.entries.filter((entry) => entry && entry.type === 'directory').length;
        const files = fields.entries.length - folders;
        return `共 ${total} 项（${folders} 个文件夹、${files} 个文件）${truncated}`;
      }
      case 'search': {
        const matches = number('totalMatches');
        if (matches === null) return '';
        const scanned = number('filesScanned');
        return `${matches ? `找到 ${matches} 处` : '没有找到匹配'}${scanned === null ? '' : ` · 查找了 ${scanned} 个文件`}${truncated}`;
      }
      case 'write': {
        const size = sizeText(fields.bytesWritten);
        return `${fields.created === true ? '新建文件' : '已覆盖写入'}${size ? ` · ${size}` : ''}`;
      }
      case 'edit':
        if (fields.noOp === true) return '内容没有变化';
        return fields.replaced === false ? '没有找到要替换的原文' : '已修改';
      case 'delete':
        if (fields.deleted !== true) return '未删除';
        return fields.permanent === true ? '已永久删除' : '已删除，可从回收位置恢复';
      case 'document_read':
      case 'document_inspect': {
        const [label, unit] = DOCUMENT_UNITS[fields.format] || [String(fields.format || '文档'), '内容单元'];
        const count = number('unitCount');
        const warnings = Array.isArray(fields.warnings) && fields.warnings.length ? ` · ${fields.warnings.length} 条提示` : '';
        const fidelity = fields.fidelity === 'content_only' ? ' · 只含文字内容，不含版式' : '';
        return `${label}${count === null ? '' : ` · ${count} 个${unit}`}${fidelity}${warnings}${truncated}`;
      }
      default:
        return '';
    }
  }

  function toolEndStatus(data) {
    const shell = data.shell || {};
    let resultError = false;
    if (typeof data.result === 'string') {
      try {
        const result = JSON.parse(data.result);
        resultError = Boolean(result && typeof result === 'object' && result.error);
      } catch (_error) {
        // The runtime caps result at 1000 characters, which can truncate its
        // exception envelope. File contents remain nested in a content field.
        resultError = /^\s*\{\s*"error"\s*:\s*\{/.test(data.result);
      }
    }
    if (data.residueRisk || shell.residueRisk) return ['failed', '清理未确认'];
    if (data.cancelled === true || ['cancelled', 'canceled', 'interrupted'].includes(shell.status)) return ['stopped', '已停止'];
    if (data.denied) return ['denied', '已拒绝'];
    if (data.error || resultError || ['failed', 'error', 'timeout', 'timed_out'].includes(shell.status)
        || (typeof shell.exitCode === 'number' && shell.exitCode !== 0)
        || /^Tool execution error:|^Error:/i.test(String(data.result || ''))) return ['failed', '失败'];
    if (data.shell && shell.status !== 'completed' && shell.status !== 'success' && shell.exitCode !== 0) return ['interrupted', '结果未确认'];
    return ['success', ({ read: '已读取', list: '已列出', search: '已搜索' })[data.toolName] || '执行成功'];
  }

  function timelineEntryLabel(event) {
    const data = event.data || {};
    const shell = data.shell && data.shell.schemaVersion === 1 ? data.shell : null;
    switch (event.type) {
      case 'turn_started': return '任务开始';
      case 'turn_completed': return `任务${OUTCOME_LABELS[data.outcome] || '结束（结果未确认）'}`;
      case 'turn_failed': return `任务失败 · ${data.guidance && typeof data.guidance.title === 'string'
        ? data.guidance.title.slice(0, 120) : String(data.error || '').slice(0, 120)}`;
      case 'model_note': return '模型说明';
      case 'model_chunk': return '模型输出（汇总）';
      case 'plan_updated': return '更新计划';
      case 'approval_required': return data.autoApproved === true
        ? `已自动批准（完全访问） · ${data.toolName ? toolHeadline(data).trim() : '-'}`
        : `准备执行 · 等待批准 · ${data.toolName ? toolHeadline(data).trim() : '-'}`;
      case 'approval_resolved': return `审批${data.decision === 'approved' ? '已批准' : '已拒绝'} · ${data.toolName ? toolHeadline(data).trim() : '-'}`;
      case 'approval_invalidated': return `审批已失效，未执行 · ${data.toolName ? toolHeadline(data).trim() : '-'}`;
      case 'tool_start': return `正在${toolHeadline(data)}`;
      case 'tool_end':
        return `${toolHeadline(data)} · ${toolEndStatus(data)[1]}${shell && shell.exitCode !== undefined ? ` · exit=${shell.exitCode}` : ''}`;
      default: return event.type || 'event';
    }
  }

  function buildPlanCard(data) {
    const card = document.createElement('div');
    card.className = 'plan-card';
    const title = document.createElement('p');
    title.className = 'plan-title';
    title.textContent = '计划';
    title.title = '计划仅记录步骤，不代表工具已执行成功。';
    card.appendChild(title);
    const steps = document.createElement('ol');
    steps.className = 'plan-steps';
    (Array.isArray(data && data.plan) ? data.plan : []).forEach((line) => {
      const step = document.createElement('li');
      step.className = 'plan-step';
      step.textContent = String(line || '');
      steps.appendChild(step);
    });
    card.appendChild(steps);
    if (data && data.explanation) {
      const explanation = document.createElement('p');
      explanation.className = 'plan-explanation';
      explanation.textContent = clampText(data.explanation, 2000);
      card.appendChild(explanation);
    }
    return card;
  }

  function buildApprovalRecord(kind, headline, detailText) {
    const record = document.createElement('p');
    record.className = `approval-record ${kind}`;
    const body = document.createElement('span');
    body.className = 'approval-record-body';
    const strong = document.createElement('strong');
    strong.textContent = headline;
    body.appendChild(strong);
    if (detailText) {
      const detail = document.createElement('span');
      detail.className = 'approval-record-detail';
      detail.textContent = detailText;
      body.appendChild(detail);
    }
    record.appendChild(body);
    return record;
  }

  /*
   * A9-83 / ADR-0407：附件清单是宿主接在请求正文后的固定格式尾段（见 a9-attachments.js 的
   * buildAttachmentNote）。这里按同一格式拆回“正文 + 附件列表”；任何一行不合格式就整段按普通文字显示。
   */
  const ATTACHMENT_NOTE_HEADER = '[附件] 以下文件已保存到工作区，需要时用读取工具打开：';
  const ATTACHMENT_KIND_BY_LABEL = Object.freeze({
    图片: 'image', 表格: 'table', 文档: 'document', PDF: 'pdf', 演示文稿: 'slides', 压缩包: 'archive', 代码: 'code', 文件: 'file',
  });
  const ATTACHMENT_LINE = /^- (附件\/\d{4}-\d{2}-\d{2}\/[^\n/]+)（(图片|表格|文档|PDF|演示文稿|压缩包|代码|文件)，(\d+ B|\d+\.\d KB|\d+\.\d MB)）$/;

  function splitAttachmentNote(prompt) {
    const content = String(prompt == null ? '' : prompt);
    const at = content.startsWith(ATTACHMENT_NOTE_HEADER) ? 0 : content.lastIndexOf(`\n\n${ATTACHMENT_NOTE_HEADER}`);
    if (at < 0) return { text: content, attachments: [] };
    const start = at === 0 ? 0 : at + 2;
    const lines = content.slice(start + ATTACHMENT_NOTE_HEADER.length).split('\n').slice(1);
    const attachments = [];
    for (const line of lines) {
      const match = ATTACHMENT_LINE.exec(line);
      if (!match) return { text: content, attachments: [] };
      attachments.push({ path: match[1], name: match[1].split('/').pop(), kind: ATTACHMENT_KIND_BY_LABEL[match[2]], kindLabel: match[2], size: match[3] });
    }
    if (!attachments.length || attachments.length > 10) return { text: content, attachments: [] };
    return { text: content.slice(0, at), attachments };
  }

  const ATTACHMENT_KIND_LABELS = Object.freeze({
    image: '图片', table: '表格', document: '文档', pdf: 'PDF', slides: '演示文稿', archive: '压缩包', code: '代码', file: '文件',
  });

  function formatAttachmentSize(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  /**
   * 一枚附件标签：种类 + 文件名（过长省略，悬停看全名/路径）+ 大小。onRemove 存在时带移除按钮。
   * onPreview 存在且文件是图片或 HTML 时，整枚标签可点击预览（ADR-0409）。
   */
  function buildAttachmentChip(item, onRemove, onPreview) {
    const previewable = typeof onPreview === 'function' && typeof onRemove !== 'function' && Boolean(previewKindOf(item.path || item.name));
    const chip = document.createElement(previewable ? 'button' : 'span');
    chip.className = previewable ? 'attachment-chip previewable' : 'attachment-chip';
    const kind = ATTACHMENT_KIND_LABELS[item.kind] ? item.kind : 'file';
    chip.dataset.kind = kind;
    const kindNode = document.createElement('span');
    kindNode.className = 'attachment-chip-kind';
    kindNode.textContent = ATTACHMENT_KIND_LABELS[kind];
    const name = document.createElement('span');
    name.className = 'attachment-chip-name';
    name.textContent = item.name;
    const size = item.size || formatAttachmentSize(item.bytes);
    chip.title = `${previewable ? '预览 ' : ''}${item.path || item.name}${size ? `（${size}）` : ''}`;
    if (previewable) {
      chip.type = 'button';
      chip.addEventListener('click', () => { onPreview(item.path || item.name); });
    }
    chip.appendChild(kindNode);
    chip.appendChild(name);
    if (size) {
      const sizeNode = document.createElement('span');
      sizeNode.className = 'attachment-chip-size';
      sizeNode.textContent = size;
      chip.appendChild(sizeNode);
    }
    if (typeof onRemove === 'function') {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attachment-chip-remove';
      remove.setAttribute('aria-label', `移除附件 ${item.name}`);
      remove.title = '移除';
      remove.textContent = '×';
      remove.addEventListener('click', onRemove);
      chip.appendChild(remove);
    }
    return chip;
  }

  // A9-83 Batch 2（ADR-0409）：可在信息面板预览的文件。
  const PREVIEW_KIND_BY_EXTENSION = Object.freeze({
    html: 'html', htm: 'html',
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', ico: 'image',
  });
  function previewKindOf(filePath) {
    const match = /\.([A-Za-z0-9]{1,5})$/.exec(String(filePath || ''));
    return match ? PREVIEW_KIND_BY_EXTENSION[match[1].toLowerCase()] || null : null;
  }

  /**
   * 正文中的网址（ADR-0409）：http/https 开头，遇到空白、中日韩文字或全角标点结束，末尾的英文标点不计入
   * （不成对的右括号同样去掉）。只认宿主也会接受的地址；其余仍按普通文字显示。
   */
  const URL_CANDIDATE = /(?<![A-Za-z0-9+.-])https?:\/\/[^\s<>"'`\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]+/gi;
  const MAX_LINK_CHARS = 2048;
  function trimLinkCandidate(raw) {
    let candidate = raw;
    while (/[.,;:!?'"\])}>]$/.test(candidate)) {
      const last = candidate.slice(-1);
      if (last === ')' && (candidate.match(/\(/g) || []).length >= (candidate.match(/\)/g) || []).length) break;
      candidate = candidate.slice(0, -1);
    }
    return candidate;
  }
  function linkTargetOf(candidate) {
    if (!candidate || candidate.length > MAX_LINK_CHARS || /[\s\u0000-\u001f\u007f]/.test(candidate)) return null;
    let parsed;
    try { parsed = new URL(candidate); } catch (_invalid) { return null; }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || !parsed.hostname) return null;
    return parsed.href.length <= MAX_LINK_CHARS ? parsed.href : null;
  }
  function splitLinks(text) {
    const content = String(text == null ? '' : text);
    const parts = [];
    let cursor = 0;
    URL_CANDIDATE.lastIndex = 0;
    for (let match = URL_CANDIDATE.exec(content); match; match = URL_CANDIDATE.exec(content)) {
      const candidate = trimLinkCandidate(match[0]);
      const url = linkTargetOf(candidate);
      if (!url) continue;
      if (match.index > cursor) parts.push({ text: content.slice(cursor, match.index) });
      parts.push({ text: candidate, url });
      cursor = match.index + candidate.length;
      URL_CANDIDATE.lastIndex = cursor;
    }
    if (cursor < content.length) parts.push({ text: content.slice(cursor) });
    return parts;
  }
  /** 把文字追加到节点；onOpenLink 存在时网址显示为链接，点击交宿主用系统浏览器打开（应用内不跳转）。 */
  function appendLinkedText(node, text, onOpenLink) {
    const value = String(text == null ? '' : text);
    const parts = typeof onOpenLink === 'function' ? splitLinks(value) : [];
    if (!parts.some((part) => part.url)) {
      if (node.firstChild) node.appendChild(document.createTextNode(value));
      else node.textContent = value;
      return node;
    }
    for (const part of parts) {
      if (!part.url) {
        node.appendChild(document.createTextNode(part.text));
        continue;
      }
      const link = document.createElement('a');
      link.className = 'external-link';
      link.href = part.url;
      link.textContent = part.text;
      link.title = `用系统浏览器打开：${part.url}`;
      link.rel = 'noreferrer noopener';
      const open = (event) => { event.preventDefault(); onOpenLink(part.url); };
      link.addEventListener('click', open);
      link.addEventListener('auxclick', (event) => { if (event.button === 1) open(event); });
      node.appendChild(link);
    }
    return node;
  }

  /**
   * 请求卡片：正文照常显示，附件清单换成标签行。
   * options.onOpenLink：正文网址可点击；options.onPreview：图片与 HTML 附件可点击预览。
   */
  function renderRequestBody(node, prompt, limit, emptyText, options) {
    const handlers = options || {};
    const parsed = splitAttachmentNote(prompt);
    node.textContent = '';
    if (parsed.text) appendLinkedText(node, clampText(parsed.text, limit), handlers.onOpenLink);
    else if (!parsed.attachments.length) node.textContent = emptyText || '';
    if (!parsed.attachments.length) return parsed;
    const list = document.createElement('span');
    list.className = 'attachment-chips sent';
    list.setAttribute('aria-label', `附件 ${parsed.attachments.length} 个`);
    parsed.attachments.forEach((item) => list.appendChild(buildAttachmentChip(item, undefined, handlers.onPreview)));
    node.appendChild(list);
    return parsed;
  }

  const api = Object.freeze({
    OUTCOME_LABELS, clampText, toolHeadline, toolDetailText, toolSummaryText, toolEndStatus, timelineEntryLabel,
    buildPlanCard, buildApprovalRecord, outcomeTone, outcomeMessageText,
    ATTACHMENT_NOTE_HEADER, splitAttachmentNote, formatAttachmentSize, buildAttachmentChip, renderRequestBody,
    previewKindOf, splitLinks, appendLinkedText,
  });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.win7AgentCardRenderers = api;
}(typeof window === 'object' ? window : globalThis));
