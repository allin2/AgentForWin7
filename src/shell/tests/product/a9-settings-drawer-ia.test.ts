/**
 * ADR-0414 设置抽屉信息架构回归：三页切换（含键盘）、核心项置顶、高级连接参数默认收起且出错时展开定位、
 * 未打开工作区时可直接保存并测试模型连接（不带作用域）、工作区相关项禁用并给出中文下一步、既有 DOM ID 保持不变。
 * 只有 DOM 与冻结的 preload 边界是夹具；Renderer 为完整产品脚本。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { withCardRenderers } from './a9-renderer-bundle';

const rendererRoot = path.resolve(__dirname, '../../product/renderer');
const source = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.js'), 'utf8');
const html = fs.readFileSync(path.join(rendererRoot, 'workbench.html'), 'utf8');
const css = fs.readFileSync(path.join(rendererRoot, 'a9-workbench.css'), 'utf8');
const questionCard = fs.readFileSync(path.join(rendererRoot, 'a9-question-card.js'), 'utf8');

const WS = 'w'.repeat(64);
const scopeA = { workspaceId: WS, conversationId: 'conv-a' };
const READ_METHODS = new Set(['snapshot', 'queryEvents', 'listWorkspaces', 'listCheckpoints', 'getDiff', 'visitConversation']);

/** 重构前设置抽屉里的全部 ID：测试钩子、IPC 表单读取与 E2E 脚本依赖它们，必须原样保留。 */
const LEGACY_SETTINGS_IDS = [
  'a9-appearance-help', 'a9-appearance-status', 'a9-appearance-theme', 'a9-provider-advanced', 'a9-provider-apply',
  'a9-provider-budget', 'a9-provider-ca', 'a9-provider-composer-max', 'a9-provider-diagnostics', 'a9-provider-effort',
  'a9-provider-error', 'a9-provider-header-name', 'a9-provider-header-value', 'a9-provider-idle-timeout',
  'a9-provider-images-mode', 'a9-provider-key', 'a9-provider-key-state', 'a9-provider-model', 'a9-provider-probe',
  'a9-provider-probe-hint', 'a9-provider-probe-label', 'a9-provider-probe-state', 'a9-provider-proxy-host',
  'a9-provider-proxy-port', 'a9-provider-quick-models', 'a9-provider-remember', 'a9-provider-request-timeout',
  'a9-provider-result', 'a9-provider-scope', 'a9-provider-status', 'a9-provider-thinking', 'a9-provider-url',
  'a9-provider-vision-note', 'a9-provider-window', 'a9-settings-install-skills', 'a9-settings-skills-cancel-btn',
  'a9-settings-skills-confirm', 'a9-settings-skills-confirm-btn', 'a9-settings-skills-status', 'a9-settings-skills-targets',
  'a9-shell-apply', 'a9-shell-env', 'a9-shell-explicit', 'a9-shell-kind', 'a9-shell-path', 'a9-shell-result',
  'a9-shell-settings-error', 'a9-shell-settings-state', 'a9-shell-summary', 'a9-shell-version', 'appearance-title',
  'office-skills-settings-title', 'settings-drawer', 'settings-title',
];

const savedProvider = {
  configured: true, model: 'fixture-model', baseUrl: 'https://example.invalid/v1', probe: { classification: 'tool_calling' },
  apiKey: { remembered: true, source: 'dpapi', available: true }, customHeaderNames: [], composerMaxChars: 128000,
};

function snapshot(overrides: any = {}) {
  return {
    status: 'ready', workspaceRoot: 'C:\\中文 空格\\project', mode: 'full_access', agentStatus: 'idle',
    scope: scopeA, activeConversationId: 'conv-a', provider: savedProvider,
    conversations: [{ sessionId: 'conv-a', state: 'active', title: '执行 A', activity: 'idle', updatedAt: '2026-11-09T09:00:00Z' }],
    conversationControls: { canActivate: true, canSwitch: true, reason: '', maxActive: 16 },
    controls: { canStop: false, stopKind: 'none' },
    workspaces: [
      { workspaceId: WS, workspaceRoot: 'C:\\中文 空格\\project', displayName: 'project', opened: true, active: true,
        status: 'idle', activeConversationId: 'conv-a', canSwitch: true, conversations: [] },
    ],
    conversation: [], timeline: [], managedProcesses: [], interruptions: [], checkpoints: [],
    queue: { paused: false, items: [] },
    builtinOfficeSkills: [{ name: 'office-file-organize', description: '整理', targetPath: '.agents/skills/office-file-organize/SKILL.md', installed: false }],
    ...overrides,
  };
}

/** 设置抽屉那一行 HTML（单行），用于结构断言。 */
const drawerHtml = html.split('\n').find(line => line.includes('id="settings-drawer"'))!;
const at = (id: string) => drawerHtml.indexOf(`id="${id}"`);
/** 返回以给定 id 开始的元素直到其闭合标签的片段（只用于本文件中结构简单、无同名嵌套的块）。 */
function block(id: string, tag: string) {
  const start = drawerHtml.lastIndexOf(`<${tag}`, at(id));
  let depth = 0;
  const pattern = new RegExp(`<${tag}[\\s>]|</${tag}>`, 'g');
  pattern.lastIndex = start;
  for (let match = pattern.exec(drawerHtml); match; match = pattern.exec(drawerHtml)) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return drawerHtml.slice(start, match.index + match[0].length);
  }
  throw new Error(`unclosed ${tag}#${id}`);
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

const NO_WORKSPACE = (provider: any = savedProvider) => async () => ({
  ok: false, error: { code: 'A9_WORKSPACE_REQUIRED', message: '尚未选择工作区' }, ...(provider ? { provider } : {}),
});

async function noWorkspaceView(provider: any = savedProvider): Promise<View> {
  const view = workbench(snapshot());
  view.handlers.snapshot = NO_WORKSPACE(provider);
  view.handlers.listWorkspaces = async () => ({ ok: true, workspaces: [] });
  await view.ready();
  return view;
}

describe('ADR-0414 settings drawer markup', () => {
  it('keeps every legacy settings ID exactly once and adds three ARIA tabs', () => {
    for (const id of LEGACY_SETTINGS_IDS) expect({ id, count: html.split(`id="${id}"`).length - 1 }).toEqual({ id, count: 1 });
    const ids = [...html.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    const tabs = [['model', '模型连接'], ['workspace', '工作区与技能'], ['environment', '外观与环境']];
    expect(drawerHtml).toContain('<div class="settings-tabs" role="tablist" aria-label="设置分类">');
    tabs.forEach(([name, label], index) => {
      expect(drawerHtml).toContain(`<button id="settings-tab-${name}" type="button" role="tab" aria-selected="${index === 0}" aria-controls="settings-panel-${name}" tabindex="${index === 0 ? 0 : -1}">${label}</button>`);
      expect(drawerHtml).toMatch(new RegExp(`<div id="settings-panel-${name}" class="settings-tabpanel" role="tabpanel" aria-labelledby="settings-tab-${name}" tabindex="0"${index === 0 ? '>' : ' hidden>'}`));
    });
  });

  it('orders the model tab: required fields and actions, then common options, then the collapsed advanced block', () => {
    const order = ['settings-panel-model', 'a9-provider-status', 'a9-provider-url', 'a9-provider-model', 'a9-provider-key',
      'a9-provider-remember', 'a9-provider-probe', 'a9-provider-apply', 'a9-provider-quick-models', 'a9-provider-thinking',
      'a9-provider-effort', 'a9-provider-advanced', 'settings-panel-workspace'];
    const positions = order.map(at);
    expect(positions.every(position => position > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(block('a9-provider-thinking', 'select')).toContain('<option value="auto" selected>按模型自动</option>');
    expect(block('a9-provider-effort', 'select')).toContain('<option value="auto" selected>跟随默认</option>');

    const advanced = block('a9-provider-advanced', 'details');
    expect(advanced.startsWith('<details id="a9-provider-advanced" class="settings-disclosure"><summary>高级连接参数')).toBe(true);
    expect(advanced).not.toMatch(/^<details[^>]*\sopen[\s>]/);
    for (const id of ['a9-provider-composer-max', 'a9-provider-window', 'a9-provider-request-timeout', 'a9-provider-idle-timeout',
      'a9-provider-images-mode', 'a9-provider-budget', 'a9-provider-network', 'a9-provider-ca', 'a9-provider-header-name',
      'a9-provider-header-value', 'a9-provider-proxy-host', 'a9-provider-proxy-port']) expect(advanced).toContain(`id="${id}"`);
    const network = block('a9-provider-network', 'details');
    expect(network).toContain('<summary>企业网络<small>证书、代理、自定义请求头</small></summary>');
    expect(network).toContain('TLS 证书与主机名验证始终开启');
    expect(network).not.toMatch(/^<details[^>]*\sopen[\s>]/);
  });

  it('places workspace-only items on the workspace tab and appearance, shell and diagnostics on the environment tab', () => {
    const workspacePanel = block('settings-panel-workspace', 'div');
    for (const id of ['settings-workspace-state', 'settings-open-workspace', 'a9-settings-install-skills', 'a9-settings-skills-targets']) {
      expect(workspacePanel).toContain(`id="${id}"`);
    }
    const environmentPanel = block('settings-panel-environment', 'div');
    for (const id of ['a9-appearance-theme', 'a9-shell-kind', 'a9-shell-apply', 'a9-shell-workspace-note', 'settings-open-diagnostics']) {
      expect(environmentPanel).toContain(`id="${id}"`);
    }
    expect(environmentPanel).toContain('<option value="light">浅色</option><option value="dark">暗色</option>');
    expect(environmentPanel).toContain('BusyBox ash');
    expect(block('settings-panel-model', 'div')).toContain('所有工作区共用此模型设置。');
  });

  it('styles the tabs with theme variables only and Chromium 108 features', () => {
    const rules = css.slice(css.indexOf('/* ------------------------------------------------- ADR-0414 settings drawer'));
    expect(rules).toContain('.settings-tabs button[aria-selected="true"]');
    expect(rules).toContain('.settings-tabpanel[hidden] { display: none; }');
    expect(rules).not.toMatch(/backdrop-filter|url\(|@import|:has\(|@container|@layer|color-mix\(|subgrid|text-wrap|#[0-9a-f]{3,8}\b/i);
  });
});

describe('ADR-0414 settings drawer behaviour', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  it('switches tabs by click and keyboard and reopens on the model tab', async () => {
    const view = workbench();
    await view.ready();
    const selected = () => ['model', 'workspace', 'environment'].filter(name => view.node(`settings-tab-${name}`).getAttribute('aria-selected') === 'true');
    const visible = () => ['model', 'workspace', 'environment'].filter(name => !view.node(`settings-panel-${name}`).hidden);
    await view.node('open-settings').fire('click');
    expect(view.node('settings-drawer').hidden).toBe(false);
    expect([selected(), visible()]).toEqual([['model'], ['model']]);

    await view.node('settings-tab-workspace').fire('click');
    expect([selected(), visible()]).toEqual([['workspace'], ['workspace']]);
    expect(view.node('settings-tab-workspace').tabIndex).toBe(0);
    expect(view.node('settings-tab-model').tabIndex).toBe(-1);

    await view.node('settings-tab-workspace').fire('keydown', { key: 'ArrowRight' });
    expect([selected(), visible()]).toEqual([['environment'], ['environment']]);
    expect(view.document.activeElement).toBe(view.node('settings-tab-environment'));
    await view.node('settings-tab-environment').fire('keydown', { key: 'ArrowRight' });
    expect(selected()).toEqual(['model']);
    await view.node('settings-tab-model').fire('keydown', { key: 'ArrowLeft' });
    expect(selected()).toEqual(['environment']);
    await view.node('settings-tab-environment').fire('keydown', { key: 'Home' });
    expect(selected()).toEqual(['model']);
    await view.node('settings-tab-model').fire('keydown', { key: 'End' });
    expect([selected(), visible()]).toEqual([['environment'], ['environment']]);
    await view.node('settings-tab-environment').fire('keydown', { key: 'Enter' });
    expect(selected()).toEqual(['environment']);

    view.document.getElementById('settings-drawer').hidden = true;
    await view.node('a9-provider-open').fire('click');
    expect([selected(), visible()]).toEqual([['model'], ['model']]);
  });

  it('expands the collapsed advanced block and points to the field when its value is invalid', async () => {
    const view = workbench();
    await view.ready();
    expect(view.node('a9-provider-advanced').open).toBe(false);
    view.node('a9-provider-window').value = '10';
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    expect(view.node('a9-provider-advanced').open).toBe(true);
    expect(view.node('a9-provider-network').open).toBe(false);
    expect(view.node('a9-provider-error').textContent).toBe('模型上下文窗口必须是 8000～2000000 的整数 Token。（见「高级连接参数」）');
    expect(view.document.activeElement).toBe(view.node('a9-provider-window'));

    view.node('a9-provider-window').value = '';
    view.node('a9-provider-advanced').open = false;
    view.node('a9-provider-proxy-host').value = 'proxy.corp';
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    expect(view.node('a9-provider-advanced').open).toBe(true);
    expect(view.node('a9-provider-network').open).toBe(true);
    expect(view.node('a9-provider-error').textContent).toContain('（见「高级连接参数 › 企业网络」）');
    expect(view.document.activeElement).toBe(view.node('a9-provider-proxy-port'));
    expect(view.writes().filter(call => call.method === 'configureProvider')).toEqual([]);
  });

  it.each(['0', '-1', '1.5', '65536'])('B4: focuses the invalid port %s inside both disclosures before IPC', async port => {
    const view = await noWorkspaceView();
    await view.node('open-settings').fire('click');
    view.node('a9-provider-proxy-host').value = 'proxy.corp';
    view.node('a9-provider-proxy-port').value = port;
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    expect(view.node('a9-provider-advanced').open).toBe(true);
    expect(view.node('a9-provider-network').open).toBe(true);
    expect(view.document.activeElement?.id).toBe('a9-provider-proxy-port');
    expect(view.node('a9-provider-error').textContent).toContain('65535');
    expect(view.writes().filter(call => call.method === 'configureProvider')).toEqual([]);
  });

  it.each([
    ['proxy host/port 无效', 'proxy-port', true],
    ['proxy host 无效', 'proxy-host', true],
    ['CA bundle does not exist or is not readable', 'ca', true],
    ['customHeaders 必须是对象', 'header-name', true],
    ['已保存 Header 值不可用', 'header-value', true],
    ['idleTimeoutMs 超出范围', 'idle-timeout', false],
  ])('B4: focuses the rejected advanced field for %s', async (message, field, network) => {
    const view = await noWorkspaceView();
    await view.node('open-settings').fire('click');
    view.handlers.configureProvider = async () => ({ ok: false, error: { message: 'A9_PROVIDER_CONFIG_INVALID: ' + message } });
    view.node('a9-provider-proxy-host').value = 'proxy.corp';
    view.node('a9-provider-proxy-port').value = '65535';
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    expect(view.node('a9-provider-error').textContent).toContain(message);
    expect(view.node('a9-provider-advanced').open).toBe(true);
    expect(view.node('a9-provider-network').open).toBe(network);
    expect(view.document.activeElement?.id).toBe('a9-provider-' + field);
  });

  it.each([false, true])('guides unsaved edits to save and connect without probing another model (configured=%s)', async configured => {
    const view = await noWorkspaceView(configured ? savedProvider : { configured: false });
    await view.node('open-settings').fire('click');
    view.node('a9-provider-model').value = 'unsaved-model';
    await view.node('a9-provider-probe').fire('click');
    await view.settle();
    expect(view.node('a9-provider-error').textContent).toContain('保存并连接');
    expect(view.writes().filter(call => call.method === 'probeProvider')).toEqual([]);
  });

  it('B2: discards an old probe without changing the new model’s classification or save result', async () => {
    const view = await noWorkspaceView();
    let resolve!: (value: any) => void;
    view.handlers.probeProvider = () => new Promise(done => { resolve = done; });
    await view.node('a9-provider-probe').fire('click');
    await view.settle();
    view.handlers.snapshot = async () => ({ ok: true, snapshot: snapshot({
      provider: { ...savedProvider, model: 'chat-only', probe: { classification: 'chat_only' } },
    }) });
    await view.ui.refreshSnapshot();
    view.node('a9-provider-result').textContent = '新模型已保存';
    resolve({ ok: false, error: { code: 'A9_PROVIDER_PROBE_STALE' } });
    await view.settle();
    expect(view.node('a9-provider-probe-state').textContent).toBe('chat_only');
    expect(view.node('a9-provider-result').textContent).toBe('新模型已保存');
  });

  it('R1 state handoff: discards a scoped receipt after switching to the same model in another workspace', async () => {
    const view = workbench();
    let resolve!: (value: any) => void;
    view.handlers.probeProvider = () => new Promise(done => { resolve = done; });
    await view.ready();
    await view.node('a9-provider-probe').fire('click');
    const scopeB = { workspaceId: 'b'.repeat(64), conversationId: 'conv-b' };
    view.current = snapshot({ scope: scopeB, activeConversationId: scopeB.conversationId });
    await view.ui.refreshSnapshot();
    resolve({ ok: true, probe: { ok: false, hasToolCalling: false, error: 'old scoped failure' } });
    await view.settle();
    expect(view.node('a9-provider-probe-state').textContent).toBe('tool_calling');
    expect(view.node('a9-setup-guide').hidden).toBe(true);
    expect(view.node('a9-provider-error').hidden).toBe(true);
    expect(view.node('a9-provider-result').textContent).toBe('');
  });

  it('R1 credential recovery: distinguishes an unreadable saved key from a healthy key and a keyless endpoint', async () => {
    const view = workbench(snapshot({
      provider: { ...savedProvider, apiKey: { available: false, remembered: true },
        probe: { classification: 'unavailable' },
        diagnostics: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED', detail: '请重新输入密钥后保存。' } },
    }));
    await view.ready();
    expect(view.node('a9-setup-guide').hidden).toBe(false);
    expect(view.node('a9-setup-open-settings').hidden).toBe(false);
    expect(view.node('a9-setup-model-detail').textContent).toContain('请重新输入密钥');
    expect(view.node('a9-provider-key-state').textContent).toMatch(/密钥：.*不可用.*重新输入/);
    expect(view.node('a9-provider-probe-state').textContent).toBe('unavailable');
    expect(view.node('a9-provider-model').value).toBe(savedProvider.model);

    view.current = snapshot();
    await view.ui.refreshSnapshot();
    expect(view.node('a9-setup-guide').hidden).toBe(true);
    expect(view.node('a9-provider-key-state').textContent).toBe('密钥：已在本机加密保存');
    view.current = snapshot({ provider: { ...savedProvider, apiKey: { available: false, remembered: false } } });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-setup-guide').hidden).toBe(true);
    expect(view.node('a9-provider-key-state').textContent).toBe('密钥：未提供');
  });

  it.each(['change proxy', 'remove proxy', 'uncheck remember', 'add ordinary header'])(
    'credential recovery: %s submits the edited option and omits an empty API key', async edit => {
      const detail = '模型设置与已保存的凭据不匹配。请核对地址，重新输入密钥和请求头后保存。';
      const provider = { ...savedProvider, apiKey: { available: false, remembered: true },
        proxy: { host: '127.0.0.1', port: 8080 },
        probe: { classification: 'unavailable' }, diagnostics: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED', detail } };
      const view = workbench(snapshot({ provider }));
      const message = edit === 'add ordinary header' ? `连接测试未能确认替代凭据（HTTP 401）。${detail}` : detail;
      view.handlers.configureProvider = async () => ({ ok: false, error: { code: provider.diagnostics.code, message } });
      await view.ready();
      await view.node('a9-setup-open-settings').fire('click');
      expect(view.node('settings-drawer').hidden).toBe(false);
      expect(view.node('a9-provider-key').value).toBe('');
      if (edit === 'change proxy') view.node('a9-provider-proxy-port').value = '8081';
      if (edit === 'remove proxy') {
        view.node('a9-provider-proxy-host').value = '';
        view.node('a9-provider-proxy-port').value = '';
      }
      if (edit === 'uncheck remember') view.node('a9-provider-remember').checked = false;
      if (edit === 'add ordinary header') {
        view.node('a9-provider-header-name').value = 'X-Request-ID';
        view.node('a9-provider-header-value').value = 'fixture-trace-id';
      }
      await view.ui.applyProvider();
      expect(view.writes().filter(call => call.method === 'configureProvider')).toEqual([{
        method: 'configureProvider', scope: scopeA, args: [{
          baseUrl: savedProvider.baseUrl, model: savedProvider.model, rememberApiKey: edit !== 'uncheck remember',
          imageInputEnabled: false, quickModels: [], contextBudgetChars: 400000, composerMaxChars: 128000,
          ...(edit === 'change proxy' ? { proxy: { host: '127.0.0.1', port: 8081 } } : {}),
          ...(edit === 'remove proxy' ? { proxy: null } : {}),
          ...(edit === 'add ordinary header' ? { customHeaders: { 'X-Request-ID': 'fixture-trace-id' } } : {}),
        }],
      }]);
      expect(view.node('a9-provider-error').textContent).toContain('重新输入密钥');
      expect(view.node('a9-provider-result').textContent).toBe('');
      expect(view.node('a9-setup-open-settings').hidden).toBe(false);
      expect(view.node('a9-provider-probe-state').textContent).toBe('unavailable');
      if (edit === 'add ordinary header') {
        expect(view.node('a9-provider-error').textContent).toContain('HTTP 401');
        expect(view.node('a9-provider-header-value').value).toBe('fixture-trace-id');
      }
    },
  );

  it('enables workspace items and sends scoped provider settings while a workspace is open', async () => {
    const view = workbench();
    view.handlers.configureProvider = async () => ({ ok: true, probe: { classification: 'tool_calling' } });
    await view.ready();
    await view.node('open-settings').fire('click');
    expect(view.node('settings-workspace-state').textContent).toBe('当前工作区：C:\\中文 空格\\project（权限：请求审批）');
    expect(view.node('settings-open-workspace').hidden).toBe(true);
    expect(view.node('a9-settings-install-skills').disabled).toBe(false);
    expect(view.node('a9-shell-apply').disabled).toBe(false);
    expect(view.node('a9-shell-workspace-note').hidden).toBe(true);
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    const configure = view.writes().filter(call => call.method === 'configureProvider');
    expect(configure).toHaveLength(1);
    expect(configure[0].scope).toEqual(scopeA);
  });
});

describe('ADR-0414 settings without a workspace', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  it('shows the saved global model settings and disables workspace-only items with Chinese guidance', async () => {
    const view = await noWorkspaceView();
    await view.node('open-settings').fire('click');
    expect(view.node('a9-provider-url').value).toBe('https://example.invalid/v1');
    expect(view.node('a9-provider-model').value).toBe('fixture-model');
    expect(view.node('a9-provider-key-state').textContent).toBe('密钥：已在本机加密保存');
    expect(view.node('a9-provider-probe-state').textContent).toBe('tool_calling');
    expect(view.node('a9-provider-status').hidden).toBe(false);
    expect(view.node('a9-provider-thinking').value).toBe('auto');
    expect(view.node('a9-provider-effort').value).toBe('auto');

    expect(view.node('a9-settings-install-skills').disabled).toBe(true);
    expect(view.node('a9-settings-skills-status').textContent).toBe('请先打开一个本地工作区后再安装内置办公技能。');
    expect(view.node('settings-workspace-state').dataset.state).toBe('none');
    expect(view.node('settings-open-workspace').hidden).toBe(false);
    for (const id of ['a9-shell-kind', 'a9-shell-env', 'a9-shell-apply']) expect(view.node(id).disabled).toBe(true);
    expect(view.node('a9-shell-workspace-note').hidden).toBe(false);
    expect(view.node('a9-shell-summary').textContent).toBe('打开工作区后可用');

    // 即使绕过禁用状态，也不发出注定被拒的请求，更不显示作用域错误码。
    await view.node('a9-settings-install-skills').fire('click');
    await view.node('a9-shell-apply').fire('click');
    await view.settle();
    expect(view.writes().filter(call => ['installOfficeSkills', 'configureShell'].includes(call.method))).toEqual([]);
    expect(view.node('a9-shell-settings-error').textContent).toBe('命令行环境按工作区保存，请先打开一个本地工作区后再修改。');
    const visibleText = LEGACY_SETTINGS_IDS.concat(['settings-workspace-state']).map(id => view.node(id).textContent).join('\n');
    expect(visibleText).not.toContain('A9_SCOPE_REQUIRED');
  });

  it('saves and tests the model connection without a scope and refreshes the global settings', async () => {
    const view = await noWorkspaceView({ configured: false });
    await view.node('open-settings').fire('click');
    expect(view.node('a9-provider-status').hidden).toBe(true);
    let saved: any = null;
    view.handlers.configureProvider = async (values: any) => {
      saved = { ...savedProvider, baseUrl: values.baseUrl, model: values.model };
      view.handlers.snapshot = NO_WORKSPACE(saved);
      return { ok: true, baseUrl: values.baseUrl, model: values.model, probe: { classification: 'tool_calling' }, keyRemembered: true };
    };
    view.node('a9-provider-url').value = 'https://new.example/v1';
    view.node('a9-provider-model').value = 'new-model';
    view.node('a9-provider-key').value = 'sk-renderer-fixture';
    view.node('a9-provider-remember').checked = true;
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    const configure = view.writes().filter(call => call.method === 'configureProvider');
    expect(configure).toHaveLength(1);
    expect(configure[0].scope).toBeNull();
    expect(configure[0].args[0]).toMatchObject({ baseUrl: 'https://new.example/v1', model: 'new-model', apiKey: 'sk-renderer-fixture', rememberApiKey: true });
    expect(configure[0].args[0]).not.toHaveProperty('thinkingEnabled');
    expect(view.node('a9-provider-key').value).toBe('');
    expect(view.node('a9-provider-error').hidden).toBe(true);
    expect(view.node('a9-provider-result').textContent).toBe('已保存，模型连接正常，可以开始了。');
    expect(view.node('a9-provider-key-state').textContent).toBe('密钥：已在本机加密保存');
    expect(view.node('a9-provider-model').value).toBe('new-model');

    view.handlers.probeProvider = async () => ({ ok: true, probe: { ok: true, hasToolCalling: true, hasStreaming: true } });
    await view.node('a9-provider-probe').fire('click');
    await view.settle();
    const probe = view.writes().filter(call => call.method === 'probeProvider');
    expect(probe).toHaveLength(1);
    expect(probe[0].scope).toBeNull();
    expect(view.node('a9-provider-result').textContent).toBe('连接正常，可以开始了。');
  });

  it('never shows a scope error code when the host rejects a provider request', async () => {
    const view = await noWorkspaceView();
    view.handlers.probeProvider = async () => ({ ok: false, error: { code: 'A9_SCOPE_REQUIRED', message: 'A9_SCOPE_REQUIRED' } });
    await view.node('a9-provider-probe').fire('click');
    await view.settle();
    expect(view.node('a9-provider-error').textContent).toBe('工作区状态刚刚变化，请关闭设置后重新打开，再保存或测试模型连接。');
    expect(view.node('a9-provider-probe-state').textContent).toBe('tool_calling');
    view.handlers.configureProvider = async () => ({ ok: false, error: { code: 'A9_SCOPE_REQUIRED', message: 'A9_SCOPE_REQUIRED' } });
    await view.node('a9-provider-apply').fire('click');
    await view.settle();
    expect(view.node('a9-provider-error').textContent).toBe('工作区状态刚刚变化，请关闭设置后重新打开，再保存或测试模型连接。');
  });

  it('re-enables workspace items once a workspace opens', async () => {
    const view = await noWorkspaceView();
    expect(view.node('a9-shell-apply').disabled).toBe(true);
    view.handlers.snapshot = async () => ({ ok: true, snapshot: view.current });
    await view.ui.refreshSnapshot();
    expect(view.node('a9-shell-apply').disabled).toBe(false);
    expect(view.node('a9-shell-workspace-note').hidden).toBe(true);
    expect(view.node('a9-settings-install-skills').disabled).toBe(false);
    expect(view.node('settings-workspace-state').dataset.state).toBe('ready');
  });
});
