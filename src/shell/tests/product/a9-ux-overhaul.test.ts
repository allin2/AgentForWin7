import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { withCardRenderers } from './a9-renderer-bundle';

const rendererRoot = path.resolve(__dirname, '../../product/renderer');
const source = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
const html = fs.readFileSync(path.join(rendererRoot, 'workbench.html'), 'utf8');
const questionCard = fs.readFileSync(path.join(rendererRoot, 'a9-question-card.js'), 'utf8');

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function snapshot(overrides: any = {}) {
  const managedProcesses = overrides.managedProcesses || [];
  const active = ['running', 'cancelling'].includes(overrides.agentStatus);
  const managed = managedProcesses.some((item: any) =>
    ['running', 'starting', 'running_unknown', 'identity_mismatch'].includes(item.lastProbeStatus) || item.cleanupRequired === true);
  return {
    status: 'ready', workspaceRoot: 'C:\\中文 空格\\project', mode: 'full_access', agentStatus: 'idle',
    activeConversationId: 'conversation', provider: { configured: true, model: 'fixture',
      baseUrl: 'https://example.invalid', probe: { classification: 'tool_calling' } },
    conversations: [{ sessionId: 'conversation', state: 'active', title: '后台任务', activity: 'idle' }],
    conversationControls: { canSwitch: !active && !managed, maxActive: 16 },
    controls: { canStop: active || managed, stopKind: active ? 'turn' : managed ? 'managed_process' : 'none' },
    conversation: [], timeline: [], managedProcesses, checkpoints: [], interruptions: [], ...overrides,
  };
}

const runningProcess = { handleId: 'managed', lastProbeStatus: 'running', ownershipState: 'owned',
  cleanupRequired: true, pidReusePossible: false };
const fact = { taskId: 'task', turnId: 'turn', requestPrompt: '启动后台任务', outcome: 'completed',
  finalMessage: '已启动', createdAt: '2026-10-27T10:00:00Z', updatedAt: '2026-10-27T10:00:01Z' };
const event = (eventId: number, type: string, data: any) =>
  ({ eventId, type, turnId: 'turn', timestamp: '2026-10-27T10:00:00Z', data });
const toolEvents = [
  event(1, 'tool_start', { toolName: 'start_process', callId: 'start' }),
  event(2, 'tool_end', { toolName: 'start_process', callId: 'start', result: 'managed process started' }),
  event(3, 'turn_completed', { outcome: 'completed', finalMessage: '已启动' }),
];
const outputEvent = (id: number, stream: string, text: string) => event(id, 'tool_output', {
  schemaVersion: 1, toolName: 'start_process', toolCallId: 'start', outputSeq: id - 3, stream, text,
});

// Execute the complete shipped Renderer (harness shared with a9-background-refresh.test.ts). Only DOM and its frozen preload boundary are fixtures.
function workbench(initial: any = snapshot(), extraA9: any = {}) {
  const listeners = new Map<string, Array<(event?: any) => any>>();
  const register = (key: string, listener: (event?: any) => any) => {
    const list = listeners.get(key) || []; list.push(listener); listeners.set(key, list);
  };
  let document: any;
  class Node {
    children: Node[] = [];
    parentNode: Node | null = null;
    dataset: any = {};
    style: any = {};
    attributes = new Map<string, string>();
    className = '';
    hidden = false;
    disabled = false;
    open = false;
    value = '';
    scrollTop = 0;
    scrollHeight = 1000;
    clientHeight = 300;
    private ownText = '';
    constructor(readonly tagName = 'div', readonly id = '') {}
    classList = {
      contains: (name: string) => this.className.split(/\s+/).includes(name),
      add: (name: string) => { if (!this.classList.contains(name)) this.className += ` ${name}`; },
      remove: (name: string) => { this.className = this.className.split(/\s+/).filter((item) => item !== name).join(' '); },
      toggle: (name: string, force?: boolean) => {
        const on = force === undefined ? !this.classList.contains(name) : force;
        if (on) this.classList.add(name); else this.classList.remove(name);
        return on;
      },
    };
    get textContent(): string { return this.ownText + this.children.map((child) => child.textContent).join(''); }
    set textContent(value: string) {
      this.ownText = String(value == null ? '' : value);
      this.children.forEach((child) => { child.parentNode = null; }); this.children = [];
    }
    set innerHTML(value: string) { this.textContent = value; }
    get firstChild() { return this.children[0] || null; }
    appendChild(child: Node) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    append(...children: Node[]) { children.forEach((child) => this.appendChild(child)); }
    insertBefore(child: Node, before: Node | null) {
      child.remove(); child.parentNode = this;
      const index = before ? this.children.indexOf(before) : -1;
      if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
      this.parentNode = null;
    }
    setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
    getAttribute(name: string) { return this.attributes.get(name) || null; }
    removeAttribute(name: string) { this.attributes.delete(name); }
    addEventListener(type: string, listener: (event?: any) => any) {
      if (type === 'click') (this as any).onclick = listener;
      register(`${this.id}:${type}`, listener);
    }
    querySelectorAll(selector: string): Node[] {
      const nodes: Node[] = [];
      for (const child of this.children) {
        if (selector === 'details' && child.tagName === 'details'
          || selector === 'details[open]' && child.tagName === 'details' && child.open) nodes.push(child);
        nodes.push(...child.querySelectorAll(selector));
      }
      return nodes;
    }
    querySelector(selector: string) { return this.querySelectorAll(selector)[0] || null; }
    focus() { document.activeElement = this; }
    select() {}
    contains(node: Node | null): boolean { return node === this || this.children.some((child) => child.contains(node)); }
    getClientRects() { return [{}]; }
  }
  const nodes = new Map<string, Node>();
  for (const match of html.matchAll(/id="([^"]+)"/g)) nodes.set(match[1], new Node('div', match[1]));
  const main = new Node('main');
  document = {
    activeElement: null,
    getElementById: (id: string) => nodes.get(id) || null,
    createElement: (tag: string) => new Node(tag),
    createTextNode: (text: string) => { const node = new Node('#text'); node.textContent = text; return node; },
    querySelectorAll: () => [], querySelector: (selector: string) => selector === '.workbench' ? main : null,
    addEventListener: (type: string, listener: (event?: any) => any) => register(`document:${type}`, listener),
  };
  (document as any).documentElement = new Node('html');
  (document as any).body = new Node('body');
  let current = initial;
  const a9 = {
    snapshot: jest.fn(async () => ({ ok: true, snapshot: current })),
    queryEvents: jest.fn(async () => ({ ok: true, events: [], hasMore: false })),
    submitTurn: jest.fn(async (_prompt: string) => ({ ok: true })),
    saveDraft: jest.fn(async () => ({ ok: true })), stop: jest.fn(async () => ({ ok: true })),
    ...extraA9,
  };
  const api = { a9, signalReady: jest.fn(),
    selectWorkspace: jest.fn(async (): Promise<any> => ({ selected: null })),
    listSessions: jest.fn(async () => ({ sessions: [{ sessionId: 'explorer', status: 'ACTIVE', workspacePath: 'C:\\new' }] })),
    listWorkspace: jest.fn(async () => ({ result: { entries: [] } })),
  };
  // 这些用例验证信息面板展开时的自动读取；UX6 起 1366px 启动时面板先收起，故用 ≥1440px 的桌面宽度。
  const window: any = { win7Agent: api, innerWidth: 1600, setInterval, clearInterval, setTimeout, clearTimeout,
    addEventListener: (type: string, listener: (event?: any) => any) => register(`window:${type}`, listener) };
  window.win7AgentStatus = require('../../product/renderer/a9-agent-status');
  window.win7AgentComposerController = require('../../product/renderer/a9-composer-controller');
  vm.runInNewContext(questionCard, { window, document }, { filename: 'a9-question-card.js' });
  vm.runInNewContext(withCardRenderers(source), { window, document, console }, { filename: 'a9-workbench.js' });
  const fire = (key: string) => Promise.all((listeners.get(key) || []).map((listener) => listener({})));
  return { api, a9, ui: window.win7AgentA9Workbench, document, node: (id: string) => nodes.get(id)!, fire,
    get current() { return current; }, set current(value) { current = value; },
    async ready() { await fire('document:DOMContentLoaded'); await jest.advanceTimersByTimeAsync(0); },
    // A9-82（ADR-0403）：空对话启动时信息面板默认收起；验证自动读取的用例先把面板打开。
    async openInspector() { await fire('open-inspector:click'); await jest.advanceTimersByTimeAsync(0); },
  };
}

/**
 * ADR-0362 体验重构：系统能判断的不留给用户、检查器自动读取、视觉能力自动识别。
 */
describe('ADR-0362 UX overhaul behaviours', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  const needsSelection = (overrides: any = {}) => snapshot({ mode: 'needs_selection', modeScope: 'workspace',
    modeRecommended: 'full_access', scope: { workspaceId: 'ws-1', conversationId: 'conversation' }, ...overrides });

  it('enables the recommended standard mode for a never-configured workspace without a blocking dialog', async () => {
    let view: any;
    const setMode = jest.fn(async (mode: string) => { view.current = { ...view.current, mode }; return { ok: true }; });
    view = workbench(needsSelection(), { setMode });
    await view.ready();
    await jest.advanceTimersByTimeAsync(0);
    expect(setMode).toHaveBeenCalledTimes(1);
    expect(setMode).toHaveBeenCalledWith('full_access');
    expect(view.node('a9-mode-dialog').attributes.has('open')).toBe(false);
    expect(view.node('a9-mode-open').textContent).toBe('权限：请求审批');
    // ADR-0401：可写模式走警示色样式钩子，提示写明后果且不把它说成隔离。
    expect(view.node('a9-mode-open').dataset.mode).toBe('full_access');
    expect(view.node('a9-mode-open').title).toContain('权限与你本人使用这台电脑相同');
    expect(view.node('a9-mode-open').title).not.toMatch(/沙箱|隔离/);
    // 非阻断提示，附带打开权限对话框的入口（可改为只读分析或完全访问）；不抢走输入框焦点。
    const toast = view.node('a9-notice-toasts').children[0];
    expect(toast.textContent).toContain('已启用请求审批模式');
    expect(toast.textContent).toContain('改为只读分析');
    expect(toast.textContent).toContain('更改权限');
    // 后续快照不会重复写入权限。
    await view.ui.refreshSnapshot();
    expect(setMode).toHaveBeenCalledTimes(1);
  });

  it('ADR-0410: names full access in the header and preselects the matching radio each time the dialog opens', async () => {
    const view = workbench(snapshot({ autoApprove: true, modeScope: 'workspace', scope: { workspaceId: 'ws-1', conversationId: 'conversation' } }));
    await view.ready();
    const button: any = view.node('a9-mode-open');
    expect(button.textContent).toBe('权限：完全访问');
    expect(button.dataset).toMatchObject({ auto: 'true', mode: 'full_access' });
    expect(button.title).toContain('完全访问：在请求审批的基础上');
    const radios = ['read_only', 'full_access', 'full_access_auto'].map((value) => {
      const option = { value, scrollIntoView: jest.fn() };
      return { value, checked: value === 'full_access', focus: jest.fn(), option, closest: (selector: string) => (selector === '.a9-mode-option' ? option : null) };
    });
    const dialog: any = view.node('a9-mode-dialog');
    dialog.querySelectorAll = (selector: string) => (selector === 'input[name="a9-mode-choice"]' ? radios : []);
    dialog.querySelector = (selector: string) => (selector === 'input[name="a9-mode-choice"]:checked'
      ? radios.find((radio) => radio.checked) || null : null);
    const checked = () => radios.filter((radio) => radio.checked).map((radio) => radio.value);
    await view.fire('a9-mode-open:click');
    expect(checked()).toEqual(['full_access_auto']);
    // 矮窗下第三项在折叠线以下：打开时把选中项整项滚入视野并给它焦点。
    expect(radios[2].focus).toHaveBeenCalled();
    expect(radios[2].option.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    view.current = { ...view.current, autoApprove: false };
    await view.ui.refreshSnapshot();
    expect(button.textContent).toBe('权限：请求审批');
    expect(button.dataset.auto).toBe('false');
    await view.fire('a9-mode-open:click');
    expect(checked()).toEqual(['full_access']);

    // 只读分析下宿主不会报告完全访问；即使快照异常带了标记，界面也不显示完全访问。
    view.current = { ...view.current, mode: 'read_only', autoApprove: true };
    await view.ui.refreshSnapshot();
    expect(button.textContent).toBe('权限：只读分析');
    expect(button.dataset.auto).toBe('false');
    await view.fire('a9-mode-open:click');
    expect(checked()).toEqual(['read_only']);
  });

  it.each([
    ['a saved Review mode (fail-closed, never promoted)', { mode: 'review' }],
    ['a corrupted permission file', { modeDiagnostics: { code: 'A9_MODE_FAIL_CLOSED', reason: 'invalid_json' } }],
    ['conversation-scoped permission', { modeScope: 'conversation' }],
  ])('keeps the explicit choice dialog for %s', async (_label, overrides) => {
    const setMode = jest.fn(async () => ({ ok: true }));
    const view = workbench(needsSelection(overrides), { setMode });
    await view.ready();
    await jest.advanceTimersByTimeAsync(0);
    expect(setMode).not.toHaveBeenCalled();
    expect(view.node('a9-mode-dialog').attributes.has('open')).toBe(true);
  });

  it('falls back to the choice dialog with a reason when enabling the default mode fails', async () => {
    const setMode = jest.fn(async () => ({ ok: false, error: { message: '权限文件不可写' } }));
    const view = workbench(needsSelection(), { setMode });
    await view.ready();
    await jest.advanceTimersByTimeAsync(0);
    expect(setMode).toHaveBeenCalledTimes(1);
    expect(view.node('a9-mode-dialog').attributes.has('open')).toBe(true);
    expect(view.node('a9-mode-error').textContent).toContain('权限文件不可写');
    await view.ui.refreshSnapshot();
    expect(setMode).toHaveBeenCalledTimes(1);
  });

  it('opens the permission choice without a success notice when the refreshed mode still requires selection', async () => {
    const setMode = jest.fn(async () => ({ ok: true }));
    const view = workbench(needsSelection(), { setMode });
    await view.ready();
    expect(setMode).toHaveBeenCalledTimes(1);
    expect(view.node('a9-mode-dialog').attributes.has('open')).toBe(true);
    expect(view.node('a9-notice-toasts').textContent).not.toContain('已启用请求审批模式');
    await view.ui.refreshSnapshot();
    expect(setMode).toHaveBeenCalledTimes(1);
  });

  it('loads Inspector tabs automatically instead of asking the user to press refresh', async () => {
    const gitStatus = jest.fn(async () => ({ ok: true, projection: { isGit: true, branch: 'main', clean: true, entries: [] } }));
    const view = workbench(snapshot(), { gitStatus });
    await view.ready();
    expect(view.node('workspace-tree-empty').textContent).not.toContain('点击刷新');
    expect(view.node('a9-git-status').textContent).not.toContain('点击刷新');
    view.ui.selectTab('changes');
    await jest.advanceTimersByTimeAsync(0);
    expect(gitStatus).toHaveBeenCalledTimes(1);
    expect(view.node('a9-git-status').textContent).toContain('分支 main');
    expect(view.node('a9-git-status').textContent).toContain('没有未提交的改动');
    // 没有中断、没有保存点时不显示“中断：无 / 共 0”这类空占位。
    expect(view.node('a9-interruptions-line').hidden).toBe(true);
    expect(view.node('a9-checkpoint-count').hidden).toBe(true);
    expect(view.node('a9-agent-value').textContent).toBe('准备就绪');
  });

  it('shows Git failures inline without the blocking global error banner', async () => {
    const gitStatus = jest.fn(async () => ({ ok: false, error: { message: 'git 不可用' } }));
    const view = workbench(snapshot(), { gitStatus });
    await view.ready();
    view.ui.selectTab('changes');
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('a9-git-status').textContent).toContain('git 不可用');
    expect(view.node('error-banner').hidden).toBe(true);
  });

  it('derives image input from the model ID and still honours an explicit override', async () => {
    const configureProvider = jest.fn(async (_values: any) => ({ ok: true }));
    const view = workbench(snapshot(), { configureProvider });
    await view.ready();
    view.node('a9-provider-url').value = 'https://example.invalid/v1';
    view.node('a9-provider-key').value = '';
    for (const [model, mode, expected] of [
      ['gpt-4o', 'auto', true], ['qwen2.5-vl-72b-instruct', 'auto', true], ['deepseek-chat', 'auto', false],
      ['deepseek-chat', 'on', true], ['gpt-4o', 'off', false],
    ] as Array<[string, string, boolean]>) {
      view.node('a9-provider-model').value = model;
      view.node('a9-provider-images-mode').value = mode;
      await view.ui.applyProvider();
      expect(configureProvider.mock.calls[configureProvider.mock.calls.length - 1][0]).toMatchObject({ model, imageInputEnabled: expected });
    }
  });

  it('places notice toasts inside a zero-height anchor above composer without jumping layout', () => {
    const css = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.css'), 'utf8');
    const paneStart = html.indexOf('<section class="conversation-pane"');
    const anchorPos = html.indexOf('<div class="conversation-toast-anchor">');
    const toastPos = html.indexOf('id="a9-notice-toasts"');
    const composerPos = html.indexOf('<footer id="composer-wrap"');
    const paneEnd = html.indexOf('</section>', composerPos);
    expect(paneStart).toBeGreaterThan(-1);
    expect(anchorPos).toBeGreaterThan(-1);
    expect(toastPos).toBeGreaterThan(anchorPos);
    expect(toastPos).toBeLessThan(composerPos);
    expect(composerPos).toBeLessThan(paneEnd);
    expect(css).toMatch(/\.conversation-toast-anchor\s*\{[^}]*height:\s*0/);
    expect(css).toMatch(/\.a9-notice-toasts\s*\{[^}]*position:\s*absolute/);
  });

  it('treats file responses with text lines as readable text unless isText is explicitly false', async () => {
    let mode: 'partial-text' | 'binary' = 'partial-text';
    const readWorkspaceFile = jest.fn(async () => (
      mode === 'partial-text'
        ? { ok: true, result: { path: 'package.json', startLine: 1, endLine: 1, lines: [{ line: 1, text: '{"name":"demo"}' }] } }
        : { ok: true, result: { path: 'data.bin', isText: false, startLine: 1, endLine: 1, lines: [] } }
    ));
    const view = workbench(snapshot({ workdir: { path: 'C:\\demo' }, scope: { workspaceId: 'ws-1', conversationId: 'conversation' } }), {
      listWorkspaceDirectory: jest.fn(async () => ({
        ok: true,
        result: { path: '', entries: [{ name: 'package.json', path: 'package.json', type: 'file' }] },
      })),
      readWorkspaceFile,
    });
    await view.ready();
    await view.openInspector();
    await jest.advanceTimersByTimeAsync(0);
    const fileBtn = view.node('workspace-tree').children[0].children[0] as any;
    fileBtn.onclick();
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('viewer-encoding').hidden).toBe(true);
    expect(view.node('viewer-note').hidden).toBe(true);

    mode = 'binary';
    fileBtn.onclick();
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('viewer-encoding').hidden).toBe(false);
    expect(view.node('viewer-note').hidden).toBe(false);
    expect(view.node('viewer-note').textContent).toContain('无法自动识别为文本');
  });

  it('translates outcome codes, office/process tools and approval actions into human-readable Chinese', async () => {
    const cards = require('../../product/renderer/a9-card-renderers');
    expect(cards.OUTCOME_LABELS.stuck).toBe('无进展，已暂停');
    expect(cards.OUTCOME_LABELS.budget_exceeded).toBe('已达本轮上限');
    expect(cards.toolHeadline({ toolName: 'copy' })).toBe('复制');
    expect(cards.toolHeadline({ toolName: 'batch_organize' })).toBe('执行文件整理');
    expect(cards.timelineEntryLabel({ type: 'approval_required', data: { toolName: 'batch_organize' } })).toBe('准备执行 · 等待批准 · 执行文件整理');

    const view = workbench(snapshot({
      pendingApproval: {
        approvalId: 'ap-1',
        bindingDigest: 'd'.repeat(64),
        conversationId: 'conversation',
        taskId: 'task-1',
        turnId: 'turn-1',
        toolName: 'batch_organize',
        summary: '整理 3 个文件',
      },
    }));
    await view.ready();
    expect(view.node('a9-approval-tool').textContent).toBe('batch_organize');
    expect((view.node('a9-approval-tool') as any).title).toBe('batch_organize');
    expect(html).toContain('<strong id="a9-approval-tool" class="machine-value" hidden>');
    expect(view.node('a9-approval-heading').textContent).toBe('是否允许：执行文件整理');
  });

  it('auto-refreshes the active Inspector tab after submitPrompt and runConversationOperation', async () => {
    const gitStatus = jest.fn(async () => ({ ok: true, projection: { isGit: true, branch: 'main', clean: true, entries: [] } }));
    const archiveConversation = jest.fn(async () => ({ ok: true }));
    const view = workbench(snapshot({ scope: { workspaceId: 'ws-1', conversationId: 'conversation' } }), {
      gitStatus,
      archiveConversation,
    });
    await view.ready();
    await view.openInspector();
    view.ui.selectTab('changes');
    await jest.advanceTimersByTimeAsync(0);
    expect(gitStatus).toHaveBeenCalledTimes(1);

    view.node('task-prompt').value = '执行并刷新检查器';
    await view.ui.submitPrompt();
    await jest.advanceTimersByTimeAsync(0);
    expect(gitStatus).toHaveBeenCalledTimes(2);

    await view.fire('conversation-archive:click');
    await jest.advanceTimersByTimeAsync(0);
    expect(archiveConversation).toHaveBeenCalledTimes(1);
    expect(gitStatus).toHaveBeenCalledTimes(3);
  });

  it('suppresses the default-mode confirmation toast if the workspace changed before setMode settled', async () => {
    const pendingSetMode = deferred<any>();
    let view: any;
    const setMode = jest.fn(() => pendingSetMode.promise);
    view = workbench(needsSelection(), { setMode });
    await view.ready();
    expect(setMode).toHaveBeenCalledTimes(1);

    view.current = snapshot({
      workspaceRoot: 'C:\\other-workspace',
      mode: 'read_only',
      scope: { workspaceId: 'ws-2', conversationId: 'conv-2' },
    });
    await view.ui.refreshSnapshot();
    pendingSetMode.resolve({ ok: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('a9-notice-toasts').children).toHaveLength(0);
  });

  it('marks Inspector refresh buttons busy in flight, releases on workspace switch, and separates machine outcome from Chinese label', async () => {
    const pendingGit = deferred<any>();
    const pendingDir = deferred<any>();
    const gitStatus = jest.fn(() => pendingGit.promise);
    const listWorkspaceDirectory = jest.fn(() => pendingDir.promise);
    const view = workbench(snapshot({
      workdir: { path: 'C:\\demo' },
      scope: { workspaceId: 'ws-1', conversationId: 'conversation' },
      pendingQuestion: { conversationId: 'conversation', questionId: 'q1', revision: 1, prompt: '请选择', options: [] },
      conversation: [{ ...fact, outcome: 'completed', verification: 'verified' }],
    }), { gitStatus, listWorkspaceDirectory });
    await view.ready();
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('workspace-refresh').disabled).toBe(true);
    expect(view.node('workspace-refresh').getAttribute('aria-busy')).toBe('true');
    expect(view.node('a9-turn-outcome').textContent).toBe('completed · verified');
    expect(view.node('a9-turn-outcome-label').textContent).toBe('完成 · 已验证');
    expect(html).toContain('<p id="a9-turn-outcome" class="machine-value" hidden></p>');
    expect(view.node('session-status').textContent).toContain('请先回答或取消上方的问题');
    expect(view.node('session-status').textContent).not.toContain('跳过');

    // Switching workspace invalidates the in-flight directory request and releases the refresh button.
    view.current = snapshot({
      workspaceRoot: 'C:\\other-workspace',
      mode: 'read_only',
      scope: { workspaceId: 'ws-2', conversationId: 'conv-2' },
    });
    await view.ui.refreshSnapshot();
    expect(view.node('workspace-refresh').disabled).toBe(false);
    expect(view.node('workspace-refresh').getAttribute('aria-busy')).toBeNull();
    pendingDir.resolve({ ok: true, result: { path: '', entries: [] } });

    view.ui.selectTab('changes');
    expect(view.node('a9-git-refresh').disabled).toBe(true);
    expect(view.node('a9-git-refresh').getAttribute('aria-busy')).toBe('true');
    pendingGit.resolve({ ok: true, projection: { isGit: true, branch: 'main', clean: true, entries: [] } });
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('a9-git-refresh').disabled).toBe(false);
    expect(view.node('a9-git-refresh').getAttribute('aria-busy')).toBeNull();

    const pendingSnap = deferred<any>();
    view.a9.snapshot = jest.fn(() => pendingSnap.promise);
    const changesClick = view.fire('changes-refresh:click');
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('changes-refresh').disabled).toBe(true);
    expect(view.node('changes-refresh').getAttribute('aria-busy')).toBe('true');
    pendingSnap.resolve({ ok: true, snapshot: view.current });
    await changesClick;
    await jest.advanceTimersByTimeAsync(0);
    expect(view.node('changes-refresh').disabled).toBe(false);
    expect(view.node('changes-refresh').getAttribute('aria-busy')).toBeNull();
  });
});
