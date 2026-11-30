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
    return `${content.slice(0, limit)}\n[已截断；完整内容见持久化事件与日志]`;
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
    [/^Turn reached max step limit \((\d+)\)$/, (match) => `本轮已达到 ${match[1]} 步上限，Agent 已自动停下；已执行的操作不会自动撤销。\n下一步：核对结果后发送“继续”，或把任务拆成更小的几步。`],
    [/^Turn reached output budget limit \((\d+) bytes\)$/, (match) => `本轮工具输出已达到上限（${byteSize(match[1])}），Agent 已自动停下；已执行的操作不会自动撤销。\n下一步：让命令只输出关键结果，再发送“继续”。`],
    [/^Agent loop detected: tool (\S+) repeated 3 times with identical arguments without making progress\.$/,
      (match) => `Agent 以相同参数连续 3 次${toolHeadline({ toolName: match[1] })}仍没有进展，已自动暂停，避免空转。\n下一步：补充更具体的要求，或换一种做法后再发送。`],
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
      case 'approval_required': return `准备执行 · 等待批准 · ${data.toolName ? toolHeadline(data).trim() : '-'}`;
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

  const api = Object.freeze({
    OUTCOME_LABELS, clampText, toolHeadline, toolDetailText, toolEndStatus, timelineEntryLabel,
    buildPlanCard, buildApprovalRecord, outcomeTone, outcomeMessageText,
  });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.win7AgentCardRenderers = api;
}(typeof window === 'object' ? window : globalThis));
