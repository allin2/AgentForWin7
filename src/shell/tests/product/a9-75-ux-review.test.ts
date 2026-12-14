import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { withCardRenderers } from './a9-renderer-bundle';

// A9-75：全局体验审查的修复用完整产品 Renderer 验证；只有 DOM 与冻结的 preload 边界是夹具。
const rendererRoot = path.resolve(__dirname, '../../product/renderer');
const coreRoot = path.resolve(__dirname, '../../../core/src');
const source = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
const html = fs.readFileSync(path.join(rendererRoot, 'workbench.html'), 'utf8');
const questionCard = fs.readFileSync(path.join(rendererRoot, 'a9-question-card.js'), 'utf8');
const cards = require('../../product/renderer/a9-card-renderers');

const WS = 'w'.repeat(64);
const scopeA = { workspaceId: WS, conversationId: 'conv-a' };
const READ_METHODS = new Set(['snapshot', 'queryEvents', 'listWorkspaces', 'listCheckpoints', 'getDiff', 'visitConversation']);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

function snapshot(overrides: any = {}) {
  return {
    status: 'ready', workspaceRoot: 'C:\\中文 空格\\project', mode: 'full_access', agentStatus: 'idle',
    scope: scopeA, activeConversationId: 'conv-a',
    provider: { configured: true, model: 'fixture', baseUrl: 'https://example.invalid', probe: { classification: 'tool_calling' },
      apiKey: { remembered: true, source: 'dpapi', available: true } },
    conversations: [
      { sessionId: 'conv-a', state: 'active', title: '执行 A', activity: 'idle', updatedAt: '2026-11-09T09:00:00Z' },
      { sessionId: 'conv-b', state: 'active', title: '历史 B', activity: 'idle', updatedAt: '2026-11-09T08:00:00Z' },
    ],
    conversationControls: { canActivate: true, canSwitch: true, reason: '', maxActive: 16 },
    controls: { canStop: false, stopKind: 'none' },
    workspaces: [
      { workspaceId: WS, workspaceRoot: 'C:\\中文 空格\\project', displayName: 'project', opened: true, active: true,
        status: 'idle', activeConversationId: 'conv-a', canSwitch: true, conversations: [] },
    ],
    conversation: [], timeline: [], managedProcesses: [], interruptions: [], checkpoints: [],
    queue: { paused: false, items: [] },
    ...overrides,
  };
}

function workbench(initial: any = snapshot()) {
  const registry = new Map<string, Array<(event?: any) => any>>();
  const register = (key: string, listener: (event?: any) => any) => {
    const list = registry.get(key) || []; list.push(listener); registry.set(key, list);
  };
  let document: any;
  class Node {
    children: Node[] = [];
    parentNode: Node | null = null;
    dataset: any = {};
    style: any = {};
    attributes = new Map<string, string>();
    listeners = new Map<string, Array<(event?: any) => any>>();
    className = '';
    hidden = false;
    disabled = false;
    open = false;
    value = '';
    placeholder = '';
    type = '';
    title = '';
    tabIndex = 0;
    readOnly = false;
    checked = false;
    maxLength = 0;
    rows = 0;
    scrollTop = 0;
    scrollHeight = 1000;
    clientHeight = 300;
    private ownText = '';
    constructor(readonly tagName = 'div', readonly id = '') {}
    classList = {
      contains: (name: string) => this.className.split(/\s+/).includes(name),
      add: (name: string) => { if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); },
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
    get isConnected() { return true; }
    appendChild(child: Node) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    append(...children: Node[]) { children.forEach((child) => this.appendChild(child)); }
    insertBefore(child: Node, before: Node | null) {
      child.remove(); child.parentNode = this;
      const index = before ? this.children.indexOf(before) : -1;
      if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
      return child;
    }
    replaceChildren(...children: Node[]) { this.textContent = ''; children.forEach((child) => this.appendChild(child)); }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
      this.parentNode = null;
    }
    setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
    getAttribute(name: string) { return this.attributes.has(name) ? this.attributes.get(name)! : null; }
    removeAttribute(name: string) { this.attributes.delete(name); }
    addEventListener(type: string, listener: (event?: any) => any) {
      const list = this.listeners.get(type) || []; list.push(listener); this.listeners.set(type, list);
    }
    fire(type: string, event: any = {}) {
      return Promise.all((this.listeners.get(type) || []).map((listener) => listener({ preventDefault() {}, stopPropagation() {}, target: this, ...event })));
    }
    querySelectorAll(selector: string): Node[] {
      const nodes: Node[] = [];
      for (const child of this.children) {
        if ((selector === 'details' && child.tagName === 'details') || (selector === 'textarea' && child.tagName === 'textarea')) nodes.push(child);
        nodes.push(...child.querySelectorAll(selector));
      }
      return nodes;
    }
    querySelector(selector: string) { return this.querySelectorAll(selector)[0] || null; }
    focus() { document.activeElement = this; }
    blur() { if (document.activeElement === this) document.activeElement = null; }
    select() {}
    setSelectionRange() {}
    contains(node: Node | null): boolean { return node === this || this.children.some((child) => child.contains(node)); }
    getClientRects() { return [{}]; }
    getBoundingClientRect() { return { left: 0, top: 0, bottom: 20, right: 100 }; }
    close() { this.open = false; }
    showModal() { this.open = true; }
  }
  const nodes = new Map<string, Node>();
  for (const match of html.matchAll(/id="([^"]+)"/g)) nodes.set(match[1], new Node('div', match[1]));
  const main = new Node('main');
  document = {
    activeElement: null,
    body: new Node('body'),
    getElementById: (id: string) => nodes.get(id) || null,
    createElement: (tag: string) => new Node(tag),
    createTextNode: (value: string) => { const node = new Node('#text'); node.textContent = value; return node; },
    querySelectorAll: () => [], querySelector: (selector: string) => selector === '.workbench' ? main : null,
    addEventListener: (type: string, listener: (event?: any) => any) => register(`document:${type}`, listener),
  };
  let current = initial;
  const calls: Array<{ method: string; scope: any; args: any[] }> = [];
  const handlers: Record<string, (...args: any[]) => any> = {
    snapshot: async () => ({ ok: true, snapshot: current }),
    queryEvents: async () => ({ ok: true, events: [], hasMore: false }),
    saveDraft: async () => ({ ok: true, persistence: 'dpapi' }),
    listWorkspaces: async () => ({ ok: true, workspaces: current.workspaces }),
    getDiff: async () => ({ ok: true, review: { files: [], unrecoverable: [] }, diff: [] }),
  };
  const invoke = (method: string, scope: any) => (...args: any[]) => {
    calls.push({ method, scope, args });
    return (handlers[method] || (async () => ({ ok: true })))(...args);
  };
  const scoped = (scope: any) => new Proxy({}, { get: (_target, key) => key === 'then' ? undefined : invoke(String(key), scope) });
  const a9 = new Proxy({}, {
    get: (_target, key) => key === 'then' ? undefined : key === 'forScope' ? (scope: any) => scoped(scope) : invoke(String(key), null),
  });
  const api: any = { a9, signalReady: jest.fn(),
    getDiagnostics: jest.fn(async () => ({})),
    selectWorkspace: jest.fn(async () => ({ selected: null })),
    createSession: jest.fn(async () => ({ session: { sessionId: 'explorer' } })),
    listSessions: jest.fn(async () => ({ sessions: [] })),
    listWorkspace: jest.fn(async () => ({ result: { entries: [] } })),
  };
  const storage = new Map<string, string>();
  const window: any = { win7Agent: api, innerWidth: 1366, innerHeight: 900, setInterval, clearInterval, setTimeout, clearTimeout, console,
    localStorage: { getItem: (key: string) => storage.get(key) || null, setItem: (key: string, value: string) => { storage.set(key, value); } },
    getSelection: () => ({ anchorNode: null, removeAllRanges() {}, addRange() {} }),
    addEventListener: (type: string, listener: (event?: any) => any) => register(`window:${type}`, listener) };
  window.win7AgentStatus = require('../../product/renderer/a9-agent-status');
  window.win7AgentComposerController = require('../../product/renderer/a9-composer-controller');
  window.win7AgentInboxModel = require('../../product/renderer/a9-inbox-model');
  vm.runInNewContext(questionCard, { window, document }, { filename: 'a9-question-card.js' });
  vm.runInNewContext(withCardRenderers(source), { window, document, console }, { filename: 'a9-workbench.js' });
  const fire = (key: string, event: any = {}) => Promise.all((registry.get(key) || []).map((listener) => listener({ preventDefault() {}, stopPropagation() {}, ...event })));
  const node = (id: string) => nodes.get(id)!;
  const row = (conversationId: string) => {
    for (const li of node('conversation-list').children) {
      const button = li.children[0];
      if (button && button.dataset && button.dataset.conversationId === conversationId) return button;
    }
    throw new Error(`row ${conversationId} not rendered`);
  };
  const toasts = () => node('a9-notice-toasts').children;
  const settle = async () => { for (let i = 0; i < 6; i += 1) await jest.advanceTimersByTimeAsync(0); };
  let baseline = 0;
  return {
    api, calls, handlers, document, node, row, fire, settle, toasts, ui: window.win7AgentA9Workbench,
    get current() { return current; }, set current(value) { current = value; },
    writes: () => calls.slice(baseline).filter((call) => !READ_METHODS.has(call.method)),
    async ready() { await fire('document:DOMContentLoaded'); await settle(); baseline = calls.length; },
  };
}

type View = ReturnType<typeof workbench>;
const button = (parent: any, label: string) => parent.children.find((child: any) => child.tagName === 'button' && child.textContent === label);

describe('A9-75 card renderers: every tool and terminal outcome speaks Chinese', () => {
  // 工具名与终态来自 Core 源码本身：新增工具或终态而界面没有中文名时，这里会先失败。
  const coreToolNames = () => {
    const tools = fs.readFileSync(path.join(coreRoot, 'a9-tools.ts'), 'utf8');
    const office = fs.readFileSync(path.join(coreRoot, 'a9-office-tools.ts'), 'utf8');
    const scenarios = fs.readFileSync(path.join(coreRoot, 'a9-tool-scenarios.ts'), 'utf8');
    const names = new Set<string>();
    for (const match of [tools, scenarios].join('\n').matchAll(/name: '([a-z_]+)'/g)) names.add(match[1]);
    for (const match of tools.matchAll(/\['(document_inspect)', '(document_read)'\]/g)) { names.add(match[1]); names.add(match[2]); }
    const lists = office.match(/OFFICE_(?:READ|WRITE)_TOOLS = \[([\s\S]*?)\] as const/g) || [];
    for (const list of lists) for (const match of list.matchAll(/'([a-z_]+)'/g)) names.add(match[1]);
    return Array.from(names);
  };
  const turnOutcomes = () => {
    const loop = fs.readFileSync(path.join(coreRoot, 'loop-control.ts'), 'utf8');
    const body = loop.slice(loop.indexOf('export enum TurnOutcome'), loop.indexOf('}', loop.indexOf('export enum TurnOutcome')));
    return Array.from(body.matchAll(/= '([a-z_]+)'/g)).map((match) => match[1]);
  };

  it('names every Core tool in Chinese without trailing spaces or empty arrows', () => {
    const names = coreToolNames();
    expect(names.length).toBeGreaterThanOrEqual(35);
    for (const name of names) {
      const bare = cards.toolHeadline({ toolName: name });
      expect([name, bare]).not.toEqual([name, name]);
      expect(bare).toBe(bare.trim());
      expect(bare).not.toContain('→');
      expect(bare).not.toMatch(/[A-Za-z]{3,}_/);
    }
    expect(cards.toolHeadline({ toolName: 'shell', args: { command: 'npm test' } })).toBe('运行命令 npm test');
    expect(cards.toolHeadline({ toolName: 'start_process', args: { command: 'npm run dev' } })).toBe('启动后台进程 npm run dev');
    expect(cards.toolHeadline({ toolName: 'move', args: { source: 'a.txt', destination: 'b.txt' } })).toBe('移动 a.txt → b.txt');
    expect(cards.toolHeadline({ toolName: 'batch_organize' })).toBe('执行文件整理');
    // 未登记的名称原样显示，不虚构动作。
    expect(cards.toolHeadline({ toolName: 'future_tool' })).toBe('future_tool');
  });

  it('labels every terminal TurnOutcome and the workbench treats each as terminal', () => {
    const outcomes = turnOutcomes();
    expect(outcomes).toEqual(expect.arrayContaining(['stuck', 'budget_exceeded', 'completed', 'failed']));
    for (const outcome of outcomes) expect(cards.OUTCOME_LABELS[outcome]).toMatch(/[\u4e00-\u9fff]/);
    const terminal = source.slice(source.indexOf('const TERMINAL_OUTCOMES = new Set(['), source.indexOf(']);', source.indexOf('const TERMINAL_OUTCOMES')));
    for (const outcome of outcomes.filter((value) => value !== 'needs_approval' && value !== 'needs_input')) {
      expect([outcome, terminal.includes(`'${outcome}'`)]).toEqual([outcome, true]);
    }
  });

  it('uses one tone per outcome and rewrites only the fixed Core English end-of-turn messages', () => {
    expect(['failed', 'blocked', 'completed', 'cancelled', 'stuck', 'budget_exceeded'].map(cards.outcomeTone))
      .toEqual(['fail', 'fail', '', 'warn', 'warn', 'warn']);
    expect(cards.outcomeMessageText('Turn cancelled by user')).toBe('已按你的要求停止本轮；已执行的操作不会自动撤销。');
    expect(cards.outcomeMessageText('Turn reached max step limit (30)')).toContain('30 步上限');
    expect(cards.outcomeMessageText('Turn reached output budget limit (2097152 bytes)')).toContain('2 MiB');
    expect(cards.outcomeMessageText('Agent loop detected: tool read repeated 3 times with identical arguments without making progress.'))
      .toContain('连续 3 次读取');
    expect(cards.outcomeMessageText('User cancelled the pending question; the Turn ended without continuing.')).toContain('取消了本次问询');
    expect(cards.outcomeMessageText('User cancelled the recovered question; the interrupted task was not continued.')).toContain('重启前待回答的问题');
    expect(cards.outcomeMessageText('Workspace closed by user; pending operations were cancelled without execution.')).toContain('待处理操作已取消');
    expect(cards.outcomeMessageText('High impact operation requires confirmation: 删除 a.txt')).toBe('高影响操作需要你的确认：删除 a.txt');
    const cleanup = cards.outcomeMessageText('Shell process cleanup could not be confirmed. Automatic execution stopped; possible process residue requires manual inspection before continuing.');
    // 与 A9-34 一致：不宣称已清理或已停止。
    expect(cleanup).toContain('无法确认');
    expect(cleanup).not.toMatch(/已清理|已停止/);
    // 模型、用户或未知文本原样保留。
    expect(cards.outcomeMessageText('任务已完成，测试通过。')).toBe('任务已完成，测试通过。');
    expect(cards.outcomeMessageText('Turn cancelled by user and more')).toBe('Turn cancelled by user and more');
    expect(cards.timelineEntryLabel({ type: 'approval_resolved', data: { decision: 'approved', toolName: 'shell' } })).toBe('审批已批准 · 运行命令');
  });

  it('formats every elapsed time the same way', () => {
    const formatElapsed = vm.runInNewContext(`${source.slice(source.indexOf('  function formatElapsed('), source.indexOf('  function runtimeDiagnostic('))}; formatElapsed`, { Math });
    expect([formatElapsed(12000), formatElapsed(125000), formatElapsed(-5)]).toEqual(['12 秒', '2 分 5 秒', '0 秒']);
  });
});

describe('A9-75 workbench interactions', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  it('Enter in the rename field saves instead of silently closing; same title and empty title cost no request', async () => {
    const view = workbench();
    await view.ready();
    const rename = deferred<any>();
    view.handlers.renameConversation = () => rename.promise;
    await view.node('conversation-rename').fire('click');
    const dialog = view.node('conversation-rename-dialog');
    expect(dialog.open).toBe(true);
    let prevented = 0;
    const submit = () => view.node('conversation-rename-form').fire('submit', { preventDefault() { prevented += 1; } });

    view.node('conversation-rename-input').value = '   ';
    await submit();
    expect(view.node('conversation-rename-error').textContent).toBe('对话名称不能为空。');
    view.node('conversation-rename-input').value = '执行 A';
    await submit();
    expect(dialog.open).toBe(false);
    expect(view.writes()).toEqual([]);

    await view.node('conversation-rename').fire('click');
    view.node('conversation-rename-input').value = '新的名字';
    void submit();
    void submit();
    await view.settle();
    expect(view.writes().filter((call) => call.method === 'renameConversation')).toHaveLength(1);
    expect(view.node('conversation-rename-apply').disabled).toBe(true);
    rename.resolve({ ok: true });
    await view.settle();
    expect(view.writes()).toContainEqual({ method: 'renameConversation', scope: scopeA, args: ['conv-a', '新的名字'] });
    expect(dialog.open).toBe(false);
    expect(view.node('conversation-rename-apply').disabled).toBe(false);
    expect(prevented).toBe(4);
  });

  it('a failed rename request keeps the dialog open with the reason instead of an unhandled rejection', async () => {
    const view = workbench();
    await view.ready();
    view.handlers.renameConversation = async () => { throw new Error('IPC 断开'); };
    await view.node('conversation-rename').fire('click');
    view.node('conversation-rename-input').value = '另一个名字';
    await view.node('conversation-rename-form').fire('submit');
    await view.settle();
    expect(view.node('conversation-rename-dialog').open).toBe(true);
    expect(view.node('conversation-rename-error').textContent).toBe('IPC 断开');
  });

  it('Enter on a permission radio neither closes the required dialog nor picks a mode', async () => {
    const view = workbench(snapshot({ mode: 'review' }));
    await view.ready();
    expect(view.node('a9-mode-dialog').open).toBe(true);
    let prevented = false;
    await view.node('a9-mode-form').fire('submit', { preventDefault() { prevented = true; } });
    await view.settle();
    expect(prevented).toBe(true);
    expect(view.node('a9-mode-dialog').open).toBe(true);
    expect(view.writes().filter((call) => call.method === 'setMode')).toEqual([]);
  });

  it('archiving shows a non-focus-stealing toast whose 撤销 restores the same conversation', async () => {
    const view = workbench();
    await view.ready();
    view.handlers.archiveConversation = async () => { view.current = snapshot({ activeConversationId: 'conv-b', scope: { ...scopeA, conversationId: 'conv-b' } }); return { ok: true }; };
    const focused = view.document.activeElement;
    await view.node('conversation-archive').fire('click');
    await view.settle();
    expect(view.writes()).toContainEqual({ method: 'archiveConversation', scope: scopeA, args: ['conv-a'] });
    expect(view.toasts()).toHaveLength(1);
    const toast = view.toasts()[0];
    expect(toast.className).toBe('a9-toast action');
    expect(toast.textContent).toContain('已归档「执行 A」');
    expect(view.document.activeElement).toBe(focused);
    await button(toast, '撤销').fire('click');
    await view.settle();
    expect(view.writes()).toContainEqual({ method: 'restoreConversation', scope: { ...scopeA, conversationId: 'conv-b' }, args: ['conv-a'] });
    expect(view.toasts()).toHaveLength(0);
    // 提示到时自行消失。
    await view.node('conversation-archive').fire('click');
    await view.settle();
    expect(view.toasts()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(10000);
    expect(view.toasts()).toHaveLength(0);
  });

  it('ending a conversation from the row menu says where it went and can be undone with the row scope', async () => {
    const view = workbench();
    await view.ready();
    await view.row('conv-b').parentNode!.fire('contextmenu', { clientX: 5, clientY: 5 });
    expect(view.node('conversation-row-menu').hidden).toBe(false);
    await view.node('conversation-row-menu-lifecycle').fire('click');
    await view.settle();
    const rowScope = { workspaceId: WS, conversationId: 'conv-b' };
    expect(view.writes()).toContainEqual({ method: 'settleConversation', scope: rowScope, args: ['conv-b'] });
    const toast = view.toasts()[0];
    expect(toast.textContent).toContain('已结束「历史 B」，移到“已结束”');
    await button(toast, '撤销').fire('click');
    await view.settle();
    expect(view.writes()).toContainEqual({ method: 'reopenConversation', scope: rowScope, args: ['conv-b'] });

    // 撤销失败时不能只写进已关闭菜单的局部提示，必须在全局错误条提示原因。
    await view.row('conv-b').parentNode!.fire('contextmenu', { clientX: 5, clientY: 5 });
    await view.node('conversation-row-menu-lifecycle').fire('click');
    await view.settle();
    view.handlers.reopenConversation = async () => ({ ok: false, error: { code: 'A9_CONVERSATION_ARCHIVED' } });
    await button(view.toasts()[0], '撤销').fire('click');
    await view.settle();
    expect(view.node('error-banner').hidden).toBe(false);
    expect(view.node('error-banner').textContent).toContain('对话已归档');
  });

  it('workdir rename validates empty names locally and skips IPC when unchanged', async () => {
    const view = workbench(snapshot({ workdir: { path: 'C:\\我的文档\\project', origin: 'auto', created: true } }));
    await view.ready();
    await view.node('workdir-rename').fire('click');
    expect(view.node('workdir-rename-dialog').open).toBe(true);
    view.node('workdir-rename-input').value = '   ';
    await view.node('workdir-rename-form').fire('submit');
    expect(view.node('workdir-rename-error').textContent).toBe('目录名称不能为空。');
    expect(view.writes().filter((c) => c.method === 'renameWorkdir')).toEqual([]);
    view.node('workdir-rename-input').value = 'project';
    await view.node('workdir-rename-form').fire('submit');
    expect(view.node('workdir-rename-dialog').open).toBe(false);
    expect(view.writes().filter((c) => c.method === 'renameWorkdir')).toEqual([]);
  });

  it('explains the key and probe state in Chinese while the probe element keeps its machine-readable value', async () => {
    const view = workbench();
    await view.ready();
    expect(view.node('a9-provider-key-state').textContent).toBe('密钥：已在本机加密保存');
    expect(view.node('a9-provider-probe-state').textContent).toBe('tool_calling');
    expect(view.node('a9-provider-probe-hint').textContent).toContain('连接正常');

    view.current = snapshot({ provider: { configured: true, model: 'm', baseUrl: 'https://example.invalid',
      probe: { classification: 'chat_only' }, apiKey: { remembered: false, source: 'memory', available: true } } });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-provider-key-state').textContent).toBe('密钥：仅本次运行有效（未保存）');
    expect(view.node('a9-provider-probe-state').textContent).toBe('chat_only');
    expect(view.node('a9-provider-chip').textContent).toBe('模型不可用：不支持工具调用');
    expect(view.node('a9-provider-probe-hint').textContent).toContain('不支持工具调用');
    expect(view.node('a9-provider-probe-hint').textContent).not.toMatch(/tool_calls|探测|原生/);
  });

  it('UX2 replaces task examples with a three-step model setup guide until the connection test passes', async () => {
    const unconfigured = { configured: false, apiKey: { remembered: false, available: false } };
    const view = workbench(snapshot({ provider: unconfigured }));
    await view.ready();
    const state = (id: string) => view.node(id).dataset.state;
    expect(view.node('a9-setup-guide').hidden).toBe(false);
    expect(view.node('a9-empty-state').dataset.setup).toBe('model');
    expect([state('a9-setup-step-model'), state('a9-setup-step-probe'), state('a9-setup-step-start')]).toEqual(['current', 'pending', 'pending']);
    expect(view.node('a9-setup-open-settings').hidden).toBe(false);
    expect(view.node('a9-setup-probe-actions').hidden).toBe(true);
    expect(view.node('a9-setup-start-detail').textContent).toContain('权限与你本人使用这台电脑相同');
    expect(view.node('session-status').textContent).toContain('还没有连接模型。按上方步骤');
    expect(view.node('run-task').disabled).toBe(true);
    // 第 1 步直接打开设置并把焦点放到服务地址。
    await view.node('a9-setup-open-settings').fire('click');
    expect(view.node('settings-drawer').hidden).toBe(false);
    expect(view.document.activeElement).toBe(view.node('a9-provider-url'));

    // 已填写、连接失败：第 2 步标红并给出原因和“重新测试”。
    view.current = snapshot({ provider: { ...snapshot().provider, probe: { classification: 'unavailable',
      guidance: { title: '服务地址无法访问', advice: '检查网络或代理设置' } } } });
    await view.ui.refreshSnapshot();
    expect([state('a9-setup-step-model'), state('a9-setup-step-probe')]).toEqual(['done', 'failed']);
    expect(view.node('a9-setup-model-detail').textContent).toBe('已填写：fixture');
    expect(view.node('a9-setup-open-settings').hidden).toBe(true);
    expect(view.node('a9-setup-probe-detail').textContent).toBe('连接失败：服务地址无法访问。检查网络或代理设置');
    expect(view.node('a9-setup-probe').textContent).toBe('重新测试');

    // 只能对话的模型：换模型是主操作。
    view.current = snapshot({ provider: { ...snapshot().provider, probe: { classification: 'chat_only' } } });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-setup-probe-detail').textContent).toContain('不支持工具调用');
    expect(view.node('a9-setup-edit').className).toBe('primary');

    // 重新测试通过后引导消失，任务示例恢复。
    view.handlers.probeProvider = async () => {
      view.current = snapshot();
      return { ok: true, probe: { ok: true, hasToolCalling: true } };
    };
    await view.node('a9-setup-probe').fire('click');
    await view.settle();
    expect(view.calls.some((call) => call.method === 'probeProvider')).toBe(true);
    expect(view.node('a9-setup-guide').hidden).toBe(true);
    expect(view.node('a9-empty-state').dataset.setup).toBe('');
    expect(view.node('a9-setup-note').hidden).toBe(true);
  });

  it('UX2 shows a blank conversation from the top and follows the latest again once the first turn appears', async () => {
    const unconfigured = { configured: false, apiKey: { remembered: false, available: false } };
    const fact = { taskId: 'task-1', turnId: 'turn-1', requestPrompt: '整理目录', outcome: 'completed', finalMessage: '已整理',
      createdAt: '2026-11-09T09:00:00.000Z', updatedAt: '2026-11-09T09:01:00.000Z' };
    const view = workbench(snapshot({ conversation: [fact] }));
    await view.ready();
    const conversation = view.node('conversation');
    expect(view.node('a9-empty-state').hidden).toBe(true);
    expect(conversation.scrollTop).toBe(conversation.scrollHeight);

    // 换到没有内容、也没有模型的对话：引导从顶部显示，而不是沿用“跟随最新”滚到底部。
    view.current = snapshot({ provider: unconfigured });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-empty-state').hidden).toBe(false);
    expect(view.node('a9-setup-guide').hidden).toBe(false);
    expect(conversation.scrollTop).toBe(0);
    // 用户往下翻看第 3 步后，后台刷新不抢滚动位置。
    conversation.scrollTop = 200;
    await conversation.fire('scroll');
    await view.ui.refreshSnapshot();
    expect(conversation.scrollTop).toBe(200);

    // 第一轮内容出现后恢复跟随最新。
    view.current = snapshot({ conversation: [fact] });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-empty-state').hidden).toBe(true);
    expect(conversation.scrollTop).toBe(conversation.scrollHeight);
  });

  it('UX5 "新建对话" in the picker switches to the blank conversation already in that workspace', async () => {
    const blank = { sessionId: 'conv-c', state: 'active', title: '新对话', titleSource: 'auto', activity: 'idle', updatedAt: '2026-11-09T10:00:00Z' };
    const view = workbench(snapshot({ conversations: [...snapshot().conversations, blank] }));
    await view.ready();
    await view.node('conversation-new').fire('click');
    expect(view.node('conversation-new-dialog').open).toBe(true);
    const option = view.node('conversation-workspace-list').children
      .map((li: any) => li.children[0]).find((item: any) => item && item.dataset && item.dataset.value === WS);
    await option.fire('click');
    await view.settle();
    // 切换前照常保存当前草稿；不调用任何新建对话的接口。
    expect(view.writes().filter((call) => call.method !== 'saveDraft').map((call) => [call.method, call.args[0]]))
      .toEqual([['activateConversation', 'conv-c']]);
    expect(view.node('conversation-new-dialog').open).toBe(false);
    expect(view.toasts().map((toast: any) => toast.textContent).join('')).toContain('已切换到现有的空白对话');
    expect(view.document.activeElement).toBe(view.node('task-prompt'));
  });

  it('UX8 the main view no longer shows internal terms', () => {
    const script = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
    const renderers = fs.readFileSync(path.join(rendererRoot, 'a9-card-renderers.js'), 'utf8');
    expect(html).not.toContain('检查器');
    expect(html).toContain('aria-label="信息面板"');
    for (const phrase of ['读取事实并执行工具', '中断事实', '核查当前事实', '事实已保留', '交付事实', '持久化交付', '审计摘要',
      'Agent 正在', 'A9 Runtime 状态', 'Runtime 初始化受限', '缺少可恢复基线', '正在执行工具：']) {
      expect([phrase, script.includes(phrase)]).toEqual([phrase, false]);
    }
    expect(renderers).not.toMatch(/Agent 已自动停下|Agent 以相同参数|持久化事件/);
  });

  it('UX7 the live status names the current step and adds the turn total and finished operations', () => {
    const script = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
    const slice = (from: string, to: string) => script.slice(script.indexOf(from), script.indexOf(to));
    const nodes = new Map<string, any>();
    const el = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, { hidden: true, textContent: '', classList: { toggle() {}, remove() {} } });
      return nodes.get(id);
    };
    let now = 100_000;
    const state: any = { running: true, turnStartAt: 100_000 - 75_000, lastEventAt: 100_000 - 12_000, streamFollow: true,
      activeTurnId: null, turnEvents: new Map(), pendingToolLabel: null, pendingToolAt: 0, liveModelPreview: null };
    const box: any = { state, el, text: (id: string, value: string) => { el(id).textContent = value; }, tickRunningItems() {},
      Date: { now: () => now, parse: Date.parse } };
    vm.runInNewContext(`${slice('  function formatElapsed(', '  function runtimeDiagnostic(')}
      ${slice('  /** UX7：当前轮的事件', '  function scrollToLatest(')};this.tick = tickLiveStatus;`, box);
    const label = () => el('live-label').textContent;
    const elapsed = () => el('live-elapsed').textContent;

    // 提交后、模型还没确认新一轮：只说在等模型，并给出本轮总用时。
    box.tick();
    expect([label(), elapsed()]).toEqual(['等待模型响应…', '已等待 12 秒 · 本轮 1 分 15 秒']);

    // 已执行 2 个操作（不含只带外部改动、没有工具名的结束事件），正在跑第 3 个。
    const end = (id: number, toolName?: string) => ({ eventId: id, type: 'tool_end', data: toolName ? { toolName } : {} });
    state.activeTurnId = 'turn-1';
    state.turnEvents.set('turn-1', { events: [{ eventId: 1, type: 'turn_started', data: {} }, end(2, 'read'), end(3, 'shell'), end(4)] });
    state.pendingToolLabel = '运行命令 npm test';
    state.pendingToolAt = now - 5_000;
    box.tick();
    expect([label(), elapsed()]).toEqual(['正在执行：运行命令 npm test', '已运行 5 秒 · 本轮 1 分 15 秒 · 已执行 2 个操作']);

    state.pendingToolLabel = null;
    box.tick();
    expect([label(), elapsed()]).toEqual(['模型正在考虑下一步…', '已等待 12 秒 · 本轮 1 分 15 秒 · 已执行 2 个操作']);

    state.liveModelPreview = { text: '好的' };
    now += 1_000;
    box.tick();
    expect([label(), elapsed()]).toEqual(['模型正在输出…', '本轮已运行 1 分 16 秒 · 已执行 2 个操作']);
    expect(label()).not.toMatch(/工具：/);

    // 轮次开始事件早于本地计时（例如审批后继续）：本轮用时从轮次开始算，当前操作不会比本轮更长。
    state.liveModelPreview = null;
    state.turnStartAt = now - 3_000;
    state.turnEvents.get('turn-1').events[0].timestamp = new Date(now - 90_000).toISOString();
    state.pendingToolLabel = '运行命令 npm test';
    state.pendingToolAt = now - 9_000;
    box.tick();
    expect(elapsed()).toBe('已运行 9 秒 · 本轮 1 分 30 秒 · 已执行 2 个操作');
    delete state.turnEvents.get('turn-1').events[0].timestamp;
    box.tick();
    expect(elapsed()).toBe('已运行 9 秒 · 本轮 9 秒 · 已执行 2 个操作');
  });

  it('UX2 explains a first "直接开始" without a model instead of a directory error', () => {
    const script = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
    const source = script.slice(script.indexOf('  function workdirError('), script.indexOf('  function renderWorkdir('));
    const box: any = {};
    vm.runInNewContext(`${source};this.workdirError = workdirError;`, box);
    expect(box.workdirError({ ok: false, error: { code: 'A9_PROVIDER_UNCONFIGURED' } }))
      .toBe('还没有连接模型。你的消息已保留在输入框，按引导连接模型后再发送。');
    expect(box.workdirError({ ok: false, error: { code: 'A9_PROVIDER_UNVERIFIED' } })).toContain('你的消息已保留');
    expect(box.workdirError({ ok: false, error: { code: 'A9_PROVIDER_UNCONFIGURED' } })).not.toContain('目录操作失败');
  });

  it('the probe button says what it is doing and a rejected probe is reported, not swallowed', async () => {
    const view = workbench();
    await view.ready();
    const probe = deferred<any>();
    view.handlers.probeProvider = () => probe.promise;
    const pending = view.node('a9-provider-probe').fire('click');
    await view.settle();
    expect(view.node('a9-provider-probe').textContent).toBe('正在测试…');
    expect(view.node('a9-provider-probe').disabled).toBe(true);
    probe.resolve(Promise.reject(new Error('探测通道异常')) as any);
    await pending;
    await view.settle();
    expect(view.node('a9-provider-probe').textContent).toBe('测试连接');
    expect(view.node('a9-provider-probe').disabled).toBe(false);
    expect(view.node('a9-provider-error').textContent).toBe('探测通道异常');

    view.handlers.probeProvider = async () => {
      view.current = snapshot({ provider: { ...snapshot().provider, probe: { classification: 'unavailable' } } });
      return { ok: false, error: { message: '模型拒绝 tool_calls' } };
    };
    await view.node('a9-provider-probe').fire('click');
    await view.settle();
    expect(view.node('a9-provider-probe-state').textContent).toBe('unavailable');
    expect(view.node('a9-provider-error').textContent).toBe('模型拒绝 tool_calls');
  });

  it.each([
    ['a9-provider-probe', 'a9-provider-error'],
    ['a9-setup-probe', 'a9-setup-note'],
  ])('shows a sanitized connection failure for %s when the nested probe fails', async (id, errorId) => {
    const view = workbench(snapshot({ provider: { ...snapshot().provider, probe: { classification: 'unavailable' } } }));
    await view.ready();
    view.handlers.probeProvider = async () => ({
      ok: true, probe: { ok: false, hasToolCalling: false, error: 'HTTP 500 authorization=Bearer fixture-private' },
    });

    await view.node(id).fire('click');
    await view.settle();

    expect(view.node('a9-provider-probe-state').textContent).toBe('unavailable');
    expect(view.node('a9-provider-result').textContent).toContain('连接失败');
    expect(view.node('a9-provider-result').textContent).not.toContain('不支持工具调用');
    expect(view.node(errorId).hidden).toBe(false);
    expect(view.node(errorId).textContent).toContain('HTTP 500');
    expect(view.node(errorId).textContent).not.toContain('fixture-private');
  });

  it('calls the model service 模型 in the static header chip and inspector, matching what the script renders', () => {
    expect(html).toContain('<span id="a9-provider-chip">模型未配置</span>');
    expect(html).toContain('<dt>模型</dt><dd id="a9-provider-value">');
    expect(html).toContain('<option value="auto" selected>跟随默认</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option>');
    expect(html).toContain('<dt>读取文件</dt><dd>仅限当前工作区</dd>');
    expect(html).not.toMatch(/>Provider[^<]*</);
  });

  it('shows the conversation count only near the limit and collapses the note otherwise', async () => {
    const view = workbench();
    await view.ready();
    expect(view.node('conversation-directory-note').textContent).toBe('');
    view.current = snapshot({ conversationControls: { canActivate: true, canSwitch: true, reason: '', maxActive: 4 },
      conversations: [...snapshot().conversations, { sessionId: 'conv-c', state: 'active', title: 'C', activity: 'idle', updatedAt: '2026-11-09T07:00:00Z' }] });
    await view.ui.refreshSnapshot();
    expect(view.node('conversation-directory-note').textContent).toBe('当前工作区 3/4 个未归档对话，接近上限；可归档不再需要的对话');
    view.current = snapshot({ conversationControls: { canActivate: true, canSwitch: false, reason: '当前任务尚未结束', maxActive: 16 } });
    await view.ui.refreshSnapshot();
    expect(view.node('conversation-directory-note').textContent).toBe('当前工作区已锁定：当前任务尚未结束');
  });

  it('offers the welcome-page skills installer only when it can act', async () => {
    const skills = (installed: boolean[]) => installed.map((value, index) => ({ name: `s${index}`, description: 'd', targetPath: `.agents/skills/s${index}/SKILL.md`, installed: value }));
    const view = workbench(snapshot({ builtinOfficeSkills: skills([true, false]) }));
    await view.ready();
    expect(view.node('a9-office-skills-bar').hidden).toBe(false);
    view.current = snapshot({ builtinOfficeSkills: skills([true, true]) });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-office-skills-bar').hidden).toBe(true);
    expect(view.node('a9-settings-install-skills').textContent).toBe('内置办公技能已安装 (2/2)');
    view.current = snapshot({ mode: 'read_only', builtinOfficeSkills: skills([false]) });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-office-skills-bar').hidden).toBe(true);
    expect(view.node('a9-settings-skills-status').textContent).toBe('需要请求审批或完全访问才能写入工作区技能目录。');
    view.current = snapshot({ builtinOfficeSkills: [] });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-settings-install-skills').disabled).toBe(true);
    expect(view.node('a9-settings-skills-status').textContent).toBe('当前版本没有可安装的内置办公技能。');
  });

  it('names the action under approval while the tool chip keeps the internal name', async () => {
    const view = workbench(snapshot({ agentStatus: 'needs_approval', conversationControls: { canActivate: true, canSwitch: false, reason: '待审批', maxActive: 16 },
      pendingApproval: { approvalId: 'ap-1', bindingDigest: 'd'.repeat(64), conversationId: 'conv-a', taskId: 't', turnId: 'turn-1',
        toolName: 'shell', args: { command: 'git push origin main' }, summary: '推送到远程',
        gitBinding: { remote: 'origin', branch: 'main', force: false } } }));
    await view.ready();
    expect(view.node('a9-approval-tool').textContent).toBe('shell');
    expect(view.node('a9-approval-heading').textContent).toBe('是否允许：运行命令 git push origin main');
    expect(view.node('a9-approval-git').textContent).toBe('远程 origin · 分支 main · 强制推送：否 · 删除目标：无');
    expect(view.node('a9-approval-id').textContent).toBe('approval: ap-1');
  });

  it('a step-limit turn is terminal: Chinese label and message, unified duration, change summary requested', async () => {
    const started = '2026-11-09T09:00:00.000Z';
    const ended = '2026-11-09T09:02:05.000Z';
    const view = workbench(snapshot({
      conversation: [{ taskId: 'task-1', turnId: 'turn-1', requestPrompt: '整理目录', outcome: 'budget_exceeded',
        finalMessage: 'Turn reached max step limit (30)', createdAt: started, updatedAt: ended }],
      checkpoints: [{ turnId: 'turn-1', createdAt: ended, outcome: 'budget_exceeded' }],
      timeline: [
        { eventId: 1, type: 'turn_started', turnId: 'turn-1', timestamp: started, data: {} },
        { eventId: 2, type: 'turn_completed', turnId: 'turn-1', timestamp: ended, data: { outcome: 'budget_exceeded', finalMessage: 'Turn reached max step limit (30)' } },
      ],
    }));
    await view.ready();
    const stream = view.node('a9-task-stream').textContent;
    expect(stream).toContain('已达本轮上限');
    expect(stream).toContain('本轮已达到 30 步上限');
    expect(stream).not.toContain('Turn reached');
    expect(stream).toContain('耗时 2 分 5 秒');
    expect(view.calls.filter((call) => call.method === 'getDiff').map((call) => call.args[0])).toContain('turn-1');
    expect(view.node('a9-agent-value').textContent).toBe('准备就绪');
  });

  it('Ctrl+Enter answers a question; plain Enter keeps editing', async () => {
    const view = workbench(snapshot({ agentStatus: 'needs_input', conversationControls: { canActivate: true, canSwitch: false, reason: '待回答', maxActive: 16 },
      pendingQuestion: { conversationId: 'conv-a', questionId: 'q1', revision: 1, prompt: '用哪个目录？', options: [] } }));
    await view.ready();
    const card = view.node('a9-question-host').children[0];
    const input = card.querySelector('textarea');
    input.value = 'docs';
    await input.fire('keydown', { key: 'Enter', ctrlKey: false });
    expect(view.writes().filter((call) => call.method === 'replyQuestion')).toEqual([]);
    await input.fire('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(view.writes().filter((call) => call.method === 'replyQuestion')).toEqual([]);
    await input.fire('keydown', { key: 'Enter', ctrlKey: true });
    await view.settle();
    expect(view.writes()).toContainEqual({ method: 'replyQuestion', scope: scopeA, args: ['conv-a', 'q1', 1, 'answered', 'docs'] });
  });

  it('recovered question avoids repeating the resume sentence and keeps the safety boundary note', async () => {
    const view = workbench(snapshot({ agentStatus: 'needs_input', conversationControls: { canActivate: true, canSwitch: false, reason: '待回答', maxActive: 16 },
      pendingQuestion: { conversationId: 'conv-a', questionId: 'q2', revision: 1, prompt: '继续吗？', options: [], recovered: true } }));
    await view.ready();
    const cardText = view.node('a9-question-host').children[0].textContent;
    expect(cardText).toContain('回答只补充信息，不批准文件或命令操作');
    expect(cardText.match(/核对当前任务状态/g)).toHaveLength(1);
  });

  it('rename, mode and shell buttons give immediate busy feedback and shell save confirms with a toast', async () => {
    const view = workbench();
    await view.ready();
    const rename = deferred<any>();
    view.handlers.renameConversation = () => rename.promise;
    await view.node('conversation-rename').fire('click');
    view.node('conversation-rename-input').value = '改名反馈';
    const pendingRename = view.node('conversation-rename-form').fire('submit');
    await view.settle();
    expect(view.node('conversation-rename-apply').textContent).toBe('正在保存…');
    rename.resolve({ ok: true });
    await pendingRename;
    await view.settle();
    expect(view.node('conversation-rename-apply').textContent).toBe('保存名称');

    const shellApply = deferred<any>();
    view.handlers.configureShell = () => shellApply.promise;
    const pendingShell = view.node('a9-shell-apply').fire('click');
    await view.settle();
    expect(view.node('a9-shell-apply').textContent).toBe('正在保存…');
    expect(view.node('a9-shell-apply').disabled).toBe(true);
    shellApply.resolve({ ok: true });
    await pendingShell;
    await view.settle();
    expect(view.node('a9-shell-apply').textContent).toBe('保存命令行设置');
    expect(view.toasts().map((t) => t.textContent)).toContain('命令行与工作区环境设置已保存');
  });
});
