import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

/**
 * A9-82（ADR-0405）Batch 3：同屏双对话分屏。
 * 后端只有一个活动对话（IPC 作用域校验不变）：焦点栏就是活动对话，另一栏是失焦时的只读快照。
 * 静态合同锁定标记、样式边界与挂接位置；行为用例在 vm 中运行生产函数片段，
 * 切换/激活用桩模拟 renderSnapshot 的调用顺序（先记快照，成功后 resolveSplitFocus + renderSplit）。
 */
const rendererDir = path.join(__dirname, '../../product/renderer');
const html = fs.readFileSync(path.join(rendererDir, 'workbench.html'), 'utf8');
const css = fs.readFileSync(path.join(rendererDir, 'a9-workbench.css'), 'utf8');
const script = fs.readFileSync(path.join(rendererDir, 'a9-workbench.js'), 'utf8');

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

const rowSource = between(script, '  // A9-82（ADR-0405）：左栏行上的分屏入口', '  function appendConversationRow(');
const rowMenuSource = between(script, '  /** A9-82（ADR-0405）：行菜单“在副屏打开”', '  /** A9-72（FR-05/06）');
const moduleSource = between(script, '  // A9-82（ADR-0405）Batch 3：同屏双对话', '  /**\n   * A9-16 U06：抽屉态');
// ADR-0406：另一栏实时只读（模块内唯一调用只读 browse 的一段）与它依赖的生产常量/归一化函数。
const liveSource = between(script, '  // A9-82（ADR-0406）：另一栏实时只读', '  function splitPickerItems(');
const liveSupport = `${between(script, '  const TERMINAL_OUTCOMES = new Set([', '  // C1：')}\n${between(script, '  function normalizeQueriedEvent(raw) {', '  function estimatedEventBytes(')}`;
const batch3Css = css.slice(css.indexOf('A9-82（ADR-0405）Batch 3'));

type Listener = (event: any) => void;
interface Harness { activeElement: FakeNode | null }

class FakeNode {
  id = '';
  hidden = false;
  disabled = false;
  value = '';
  title = '';
  type = '';
  className = '';
  placeholder = '';
  tabIndex = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  isConnected = true;
  dataset: Record<string, string> = {};
  readonly styleProps = new Map<string, string>();
  readonly style = { setProperty: (name: string, value: string) => { this.styleProps.set(name, value); } };
  attributes = new Map<string, string>();
  children: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  readonly listeners = new Map<string, Listener[]>();
  private ownText = '';

  constructor(readonly tagName: string, private readonly harness: Harness) {}

  get textContent(): string { return this.ownText + this.children.map((child) => child.textContent).join(''); }
  set textContent(value: string) {
    this.ownText = String(value == null ? '' : value);
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
  }
  get firstChild(): FakeNode | null { return this.children[0] || null; }
  get offsetWidth() { return 0; }

  readonly classList = {
    contains: (name: string) => this.className.split(/\s+/).includes(name),
    add: (name: string) => { if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); },
    remove: (name: string) => { this.className = this.className.split(/\s+/).filter((item) => item && item !== name).join(' '); },
    toggle: (name: string, on?: boolean) => {
      const next = on === undefined ? !this.classList.contains(name) : Boolean(on);
      if (next) this.classList.add(name); else this.classList.remove(name);
      return next;
    },
  };

  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  getAttribute(name: string) { return this.attributes.has(name) ? this.attributes.get(name)! : null; }
  removeAttribute(name: string) { this.attributes.delete(name); if (name === 'id') this.id = ''; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  appendChild(child: FakeNode) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    child.remove();
    child.parentNode = this;
    const index = ref ? this.children.indexOf(ref) : -1;
    if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
    return child;
  }
  replaceChildren(...nodes: FakeNode[]) {
    this.textContent = '';
    nodes.forEach((node) => this.appendChild(node));
  }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((item) => item !== this);
    this.parentNode = null;
  }
  addEventListener(type: string, listener: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type)!.push(listener);
  }
  fire(type: string, event: any = {}) {
    const payload = { preventDefault: jest.fn(), stopPropagation: jest.fn(), ...event };
    (this.listeners.get(type) || []).forEach((listener) => listener(payload));
    return payload;
  }
  click() { this.fire('click'); }
  focus() { this.harness.activeElement = this; }
  descendants(): FakeNode[] { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  matches(selector: string) {
    if (selector === '*') return true;
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector: string) { return this.descendants().filter((node) => node.matches(selector)); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] || null; }
  cloneNode(deep: boolean): FakeNode {
    const copy = new FakeNode(this.tagName, this.harness);
    copy.id = this.id;
    copy.className = this.className;
    copy.disabled = this.disabled;
    copy.hidden = this.hidden;
    copy.tabIndex = this.tabIndex;
    copy.attributes = new Map(this.attributes);
    copy.dataset = { ...this.dataset };
    copy.ownText = this.ownText;
    if (deep) this.children.forEach((child) => copy.appendChild(child.cloneNode(true)));
    return copy;
  }
}

const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

const ROOTS: Record<string, string> = { alpha: 'C:\\work\\alpha', erp: 'D:\\proj\\erp-win7' };
const CONVERSATIONS: Record<string, Array<{ sessionId: string; title: string; activity: string }>> = {
  alpha: [
    { sessionId: 'a1', title: '版本整合验证', activity: 'idle' },
    { sessionId: 'a2', title: '修复取整并补测试', activity: 'running' },
    { sessionId: 'a3', title: '周报模板套打', activity: 'idle' },
  ],
  erp: [{ sessionId: 'e1', title: 'ERP 报表导出修复', activity: 'idle' }],
};

function createSplit(options: { width?: number; holder?: string | null; railClosed?: boolean } = {}) {
  const harness: Harness = { activeElement: null };
  const nodes = new Map<string, FakeNode>();
  const el = (id: string) => {
    if (!nodes.has(id)) { const node = new FakeNode('DIV', harness); node.id = id; nodes.set(id, node); }
    return nodes.get(id)!;
  };
  const workbench = new FakeNode('MAIN', harness);
  workbench.className = `workbench${options.railClosed ? ' rail-closed' : ''}`;
  const header = new FakeNode('HEADER', harness);
  header.className = 'conversation-header';
  const pane = new FakeNode('SECTION', harness);
  pane.className = 'conversation-pane';
  ['split-pane', 'split-divider', 'split-rich-actions', 'split-picker', 'split-frozen', 'split-pane-foot', 'inspector-binding',
    'split-rich-lock', 'split-pane-lock', 'split-pane-workspace', 'split-pane-status'].forEach((id) => { el(id).hidden = true; });
  let active = { workspaceId: 'alpha', conversationId: 'a1' };
  // 各驻留工作区自己的活动对话（目录摘要里的 activeConversationId）；closed 里的工作区不驻留。
  const resident: Record<string, string> = { alpha: 'a1', erp: 'e1' };
  const closed = new Set<string>();
  let holder: string | null = options.holder === undefined ? null : options.holder;
  const snapshotFor = () => ({
    scope: { ...active },
    activeConversationId: active.conversationId,
    workspaceRoot: ROOTS[active.workspaceId],
    conversations: CONVERSATIONS[active.workspaceId],
    ...(holder && active.workspaceId === 'alpha' ? { writeSlot: { conversationId: holder } } : {}),
    workspaces: Object.keys(ROOTS).map((workspaceId) => ({ workspaceId, workspaceRoot: ROOTS[workspaceId], conversations: CONVERSATIONS[workspaceId],
      opened: !closed.has(workspaceId), activeConversationId: closed.has(workspaceId) ? undefined : resident[workspaceId],
      ...(holder && workspaceId === 'alpha' ? { writeSlot: { conversationId: holder } } : {}) })),
  });
  const timers: Array<() => void> = [];
  const calls: any[] = [];
  // ADR-0406：只读 browse 的桩。每次请求挂起，由用例逐个应答，便于检验节流与迟到回复。
  const browse: Array<{ scope: any; payload: any; resolve: (value: any) => void }> = [];
  const built: any[] = [];
  let failNext = false;
  const context: any = {
    Date, console,
    el,
    text: (id: string, value: unknown) => { el(id).textContent = String(value == null ? '' : value); },
    state: {
      snapshot: null, browse: null, workspaceOperation: null,
      split: { open: false, richSide: 'left', ratio: 50, maximized: false, rich: null, other: null, move: null, capture: null, layoutKey: 'closed',
        restoreRail: false, pickerQuery: '', pickerSignature: '', dragging: false, flashTimer: null },
    },
    root: {
      innerWidth: options.width || 1366,
      setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
      clearTimeout: () => {},
      addEventListener: jest.fn(),
    },
    document: {
      get activeElement() { return harness.activeElement; },
      createElement: (tag: string) => new FakeNode(tag.toUpperCase(), harness),
      createElementNS: (_ns: string, tag: string) => new FakeNode(tag.toUpperCase(), harness),
      querySelector: (selector: string) => ({ '.conversation-header': header, '.conversation-pane': pane, '.workbench': workbench } as any)[selector] || null,
    },
    pathName: (value: string) => String(value || '').split(/[\\/]+/).filter(Boolean).pop() || '',
    inboxConversations: (snapshot: any) => Object.keys(ROOTS).flatMap((workspaceId) => CONVERSATIONS[workspaceId].map((item) => ({
      ...item,
      key: `${workspaceId}:${item.sessionId}`,
      isCurrent: workspaceId === snapshot.scope.workspaceId,
      switchable: item.sessionId !== 'a3' || workspaceId !== 'alpha' ? true : !options.holder,
      workspace: { workspaceId, displayName: context.pathName(ROOTS[workspaceId]) },
      lastActivityAt: '2026-12-08T08:00:00.000Z',
    }))),
    classifyInbox: (items: any[]) => items,
    inboxStatus: (item: any) => (item.activity === 'running' ? { text: '运行中', kind: 'running' } : null),
    inboxTime: (value: string) => Date.parse(value) || 0,
    shortConversationTime: () => '刚刚',
    workbenchRoot: () => workbench,
    setWorkbenchPaneClass: (name: string, on: boolean) => workbench.classList.toggle(name, on),
    navigationIsDrawer: () => false,
    inspectorIsDrawer: () => false,
    openNavigation: jest.fn(() => workbench.classList.remove('rail-closed')),
    closeNavigation: jest.fn(() => workbench.classList.add('rail-closed')),
    closeInspector: jest.fn(() => workbench.classList.add('inspector-closed')),
    browseBlocked: jest.fn(() => true),
    createConversation: jest.fn(),
    api: { a9: { forScope: (scope: any) => ({
      browseConversation: (payload: any) => new Promise((resolve) => { browse.push({ scope: { ...scope }, payload: { ...payload }, resolve }); }),
    }) } },
    buildBrowseFact: (fact: any, withDelivery: boolean) => {
      built.push(['fact', fact.taskId, withDelivery]);
      const item = new FakeNode('LI', harness);
      item.className = 'turn-block browse-fact';
      item.dataset.taskId = fact.taskId;
      const request = item.appendChild(new FakeNode('DIV', harness));
      request.className = 'turn-request';
      request.textContent = fact.requestPrompt || '';
      const outcome = item.appendChild(new FakeNode('DIV', harness));
      outcome.className = 'outcome-card';
      outcome.textContent = fact.finalMessage || '（尚未完成，没有最终答复）';
      return item;
    },
    buildBrowseEvent: (event: any) => {
      built.push(['event', event.eventId]);
      const item = new FakeNode('LI', harness);
      item.className = 'browse-event';
      item.dataset.eventId = String(event.eventId);
      const detail = item.appendChild(new FakeNode('DETAILS', harness));
      detail.appendChild(new FakeNode('SUMMARY', harness)).textContent = event.type;
      return item;
    },
  };
  const land = (target: { workspaceId: string; conversationId: string }) => {
    if (failNext) { failNext = false; return { ok: false, error: { code: 'A9_SCOPE_STALE' } }; }
    active = { ...target };
    resident[target.workspaceId] = target.conversationId;
    context.state.snapshot = snapshotFor();
    context.resolveSplitFocus(context.state.snapshot);
    context.renderSplit();
    return { ok: true };
  };
  context.switchConversation = jest.fn(async (conversationId: string) => {
    calls.push(['switch', conversationId]);
    context.captureSplitRich();
    return land({ workspaceId: active.workspaceId, conversationId });
  });
  context.activateWorkspace = jest.fn(async (values: any) => {
    calls.push(['activate', values]);
    context.captureSplitRich();
    return land({ workspaceId: values.workspaceId, conversationId: values.conversationId });
  });
  vm.runInNewContext(`${liveSupport}\n${rowSource}\n${rowMenuSource}\n${moduleSource}`, context);
  // 焦点栏对话区：带 id、表单控件、读屏播报与通知浮层，用来检验快照的清洗。
  const conversation = el('conversation');
  conversation.scrollTop = 420;
  const card = conversation.appendChild(new FakeNode('ARTICLE', harness));
  card.id = 'turn-1';
  card.setAttribute('aria-live', 'polite');
  const review = card.appendChild(new FakeNode('BUTTON', harness));
  review.id = 'review-1';
  review.setAttribute('aria-controls', 'viewer');
  const input = card.appendChild(new FakeNode('INPUT', harness));
  input.setAttribute('name', 'answer');
  const toast = conversation.appendChild(new FakeNode('DIV', harness));
  toast.className = 'a9-notice-toasts';
  context.state.snapshot = snapshotFor();
  context.resolveSplitFocus(context.state.snapshot);
  context.renderSplit();
  return {
    context, el, workbench, header, calls, harness,
    split: () => context.state.split,
    setHolder: (value: string | null) => { holder = value; context.state.snapshot = snapshotFor(); context.renderSplit(); },
    failNext: () => { failNext = true; },
    flush: () => { while (timers.length) timers.shift()!(); },
    timers, browse, built,
    refresh: () => { context.state.snapshot = snapshotFor(); context.renderSplit(); },
    closeWorkspace: (workspaceId: string) => { closed.add(workspaceId); context.state.snapshot = snapshotFor(); context.renderSplit(); },
    answer: async (index: number, value: any) => { browse[index].resolve(value); await settle(); },
  };
}

describe('A9-82 Batch 3 static contract (ADR-0405)', () => {
  it('replaces the header history icon with 分屏 and moves history search next to the rail search box', () => {
    const status = between(html, '<div class="header-status">', '</header>');
    expect(status).toMatch(/<button id="split-toggle" class="icon-button header-action" type="button" aria-controls="split-pane" aria-pressed="false" aria-keyshortcuts="Control\+Backslash" aria-label="分屏"/);
    expect(status).not.toContain('id="history-open"');
    expect(status.indexOf('id="split-rich-actions"')).toBeLessThan(status.indexOf('id="split-toggle"'));
    expect(between(html, '<div class="conversation-search">', '</div>')).toContain('id="history-open"');
    expect(html.match(/id="history-open"/g)).toHaveLength(1);
  });

  it('marks up the other pane with picker, frozen view, live footer and an accessible 30-70 separator', () => {
    const pane = between(html, '<section id="split-pane"', '</section>');
    expect(pane).toMatch(/^<section id="split-pane" class="split-pane"[^>]*\shidden>/);
    ['split-pane-side', 'split-pane-title', 'split-pane-workspace', 'split-pane-status', 'split-pane-lock', 'split-pane-swap', 'split-pane-max',
      'split-pane-close', 'split-picker-search', 'split-picker-list', 'split-picker-new', 'split-frozen', 'split-pane-note', 'split-pane-compose']
      .forEach((id) => expect(pane).toContain(`id="${id}"`));
    expect(pane).toContain('+ 在副屏新建对话');
    const divider = between(html, '<div id="split-divider"', '</div>');
    expect(divider).toMatch(/role="separator"/);
    expect(divider).toMatch(/aria-orientation="vertical"/);
    expect(divider).toMatch(/aria-valuemin="30" aria-valuemax="70" aria-valuenow="50"/);
    expect(divider).toMatch(/tabindex="0"/);
    expect(html.indexOf('id="split-divider"')).toBeLessThan(html.indexOf('id="split-pane"'));
    expect(html.indexOf('id="split-pane"')).toBeLessThan(html.indexOf('<aside id="inspector"'));
    expect(between(html, '<aside id="inspector"', '</header>')).toContain('<span id="inspector-binding" class="inspector-binding" hidden></span>');
    expect(between(html, 'id="conversation-row-menu"', '</section>')).toContain('id="conversation-row-menu-split" type="button" role="menuitem" tabindex="-1" data-action="split">在副屏打开</button>');
  });

  it('keeps the split styles offline, Chromium 108 safe, with a 2px focus line, a 1px divider and no split below 800px', () => {
    expect(batch3Css.length).toBeGreaterThan(1000);
    expect(batch3Css).not.toMatch(/backdrop-filter|url\(|@import|:has\(|@container|@layer|color-mix\(|subgrid|text-wrap/);
    expect(batch3Css).toMatch(/\.workbench\.split \.conversation-pane, \.workbench\.split \.split-pane \{[^}]*border-top: 2px solid transparent;/);
    expect(batch3Css).toMatch(/\.workbench\.split \.conversation-pane \{[^}]*border-top-color: var\(--accent\);/);
    expect(batch3Css).toMatch(/minmax\(0, var\(--split-a, 1fr\)\) 1px minmax\(0, var\(--split-b, 1fr\)\)/);
    const narrow = between(batch3Css, '@media (max-width: 799px)', '\n}\n');
    expect(narrow).toContain('.workbench.split .split-pane, .workbench.split .split-divider,');
    expect(narrow).toContain('display: none !important');
    expect(batch3Css).toMatch(/prefers-reduced-motion: reduce\)[^}]*\.split-flash/);
  });

  it('hooks split focus into the existing render and operation paths without any new IPC call', () => {
    const render = between(script, '  function renderSnapshot(', '\n  }\n');
    expect(render).toMatch(/state\.activeConversationId = [^\n]+\n\s*resolveSplitFocus\(snapshot\);/);
    expect(render).toMatch(/renderContextMeter\(snapshot\);\n\s*renderSplit\(\);/);
    expect(between(script, '  async function runConversationOperation(', '\n  }\n')).toMatch(/if \(state\.workspaceOperation\) return[^\n]*\n\s*captureSplitRich\(\);/);
    expect(between(script, '  async function activateWorkspace(', '\n  }\n')).toContain('captureSplitRich();');
    // 左栏行点击先过分屏分流（Ctrl+点击 / 另一栏已开时切焦点），再走原有的切换逻辑。
    expect(between(script, '  function appendConversationRow(', '\n  }\n')).toMatch(
      /button\.addEventListener\('click', \(event\) => \{\n\s*const pending = [^\n]*\n[^\n]*\n\s*if \(!archived && !state\.browse && splitRowShortcut\(workspace\.workspaceId, conversation\.sessionId, Boolean\(event && event\.ctrlKey\), pending\)\) return;/);
    expect(script).toContain("if (event.ctrlKey && !event.altKey && !event.shiftKey && (key === '\\\\' || event.code === 'Backslash')");
    // ADR-0406 的实时只读段单独锁定（见下方 ADR-0406 用例）；其余分屏代码仍不发任何 IPC。
    for (const source of [rowSource, rowMenuSource, moduleSource.replace(liveSource, '')]) {
      expect(source).not.toMatch(/\bapi\.|\ba9\.|win7Agent|ipcRenderer|localStorage|writeSlot\s*=|\.forScope\(/);
    }
    // 激活只走既有的 switchConversation / activateWorkspace / createConversation。
    expect(moduleSource.match(/await (switchConversation|activateWorkspace)\(/g)).toHaveLength(4);
    expect(moduleSource).toContain('void createConversation();');
  });
});

describe('A9-82 Batch 3 split behaviour (ADR-0405)', () => {
  it('opens beside the untouched main pane with the picker, a focus label and following inspector/find', () => {
    const t = createSplit();
    expect(t.el('split-toggle').hidden).toBe(false);
    t.context.toggleSplit();
    const split = t.split();
    expect(split.open).toBe(true);
    expect(split.richSide).toBe('left');
    expect(t.workbench.classList.contains('split')).toBe(true);
    expect(t.el('split-pane').hidden).toBe(false);
    expect(t.el('split-divider').hidden).toBe(false);
    expect(t.el('split-picker').hidden).toBe(false);
    expect(t.el('split-frozen').hidden).toBe(true);
    expect(t.el('split-toggle').hidden).toBe(true);
    expect(t.el('split-rich-actions').hidden).toBe(false);
    expect(t.el('split-pane-side').textContent).toBe('右屏');
    expect(t.el('inspector-binding').textContent).toBe('左屏 · alpha');
    expect(t.el('conversation-find-input').placeholder).toBe('在左屏中查找…');
    expect(t.harness.activeElement).toBe(t.el('split-picker-search'));
    // 主屏不动：不切换对话、不碰左栏。
    expect(t.calls).toEqual([]);
    expect(t.context.closeNavigation).not.toHaveBeenCalled();
    expect(t.el('conversation').children.length).toBe(2);
    const picker = t.el('split-picker-list').querySelectorAll('.split-picker-item').map((node: FakeNode) => node.dataset.splitKey);
    expect(picker).toEqual(['alpha:a2', 'alpha:a3', 'erp:e1']);
    expect(t.el('split-picker-list').querySelectorAll('.split-picker-heading').map((node: FakeNode) => node.textContent)).toEqual(['本工作区最近活跃', '其他工作区']);
  });

  it('opens a picked conversation in the other pane with focus and leaves a sanitized read-only snapshot behind', async () => {
    const t = createSplit();
    t.context.openSplit();
    t.el('split-picker-list').querySelectorAll('.split-picker-item')[0].click();
    await settle();
    const split = t.split();
    expect(t.calls).toEqual([['switch', 'a2']]);
    expect(split.rich.key).toBe('alpha:a2');
    expect(split.richSide).toBe('right');
    expect(split.other.key).toBe('alpha:a1');
    expect(split.other.scrollTop).toBe(420);
    expect(t.workbench.classList.contains('split-rich-right')).toBe(true);
    expect(t.el('split-pane-side').textContent).toBe('左屏');
    expect(t.el('split-pane-title').textContent).toBe('版本整合验证');
    expect(t.el('inspector-binding').textContent).toBe('右屏 · alpha');
    expect(t.el('split-picker').hidden).toBe(true);
    const frozen = t.el('split-frozen').firstChild!;
    expect(frozen.className).toBe('conversation split-frozen-copy');
    expect(frozen.getAttribute('aria-hidden')).toBe('true');
    expect(frozen.id).toBe('');
    const all = frozen.descendants();
    expect(all.filter((node) => node.id || node.hasAttribute('aria-live') || node.hasAttribute('aria-controls') || node.hasAttribute('name'))).toEqual([]);
    expect(all.filter((node) => node.tagName === 'BUTTON' || node.tagName === 'INPUT').every((node) => node.disabled && node.getAttribute('tabindex') === '-1')).toBe(true);
    expect(frozen.querySelectorAll('.a9-notice-toasts')).toEqual([]);
    expect(frozen.children.every((child) => child.hasAttribute('inert'))).toBe(true);
    // 原对话区节点未被移动或改写。
    expect(t.el('conversation').children.length).toBe(2);
    expect(t.el('conversation').children[0].id).toBe('turn-1');
    // ADR-0406：实时内容读取期间先显示这份快照。
    expect(t.el('split-pane-note').textContent).toMatch(/^正在读取实时内容…（先显示 \d\d:\d\d 的只读快照）$/);
  });

  it('switches focus by clicking the other pane, restores its scroll position and never opens a conversation twice', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    t.split().other.frozen.scrollTop = 777;
    t.context.bindSplitScreen();
    t.el('split-frozen').click();
    await settle();
    t.flush();
    expect(t.calls).toEqual([['switch', 'a2'], ['switch', 'a1']]);
    expect(t.split().rich.key).toBe('alpha:a1');
    expect(t.split().richSide).toBe('left');
    expect(t.split().other.key).toBe('alpha:a2');
    expect(t.el('conversation').scrollTop).toBe(777);
    // 已在焦点栏：只闪一下子标题，不再切换。
    const here = await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a1' });
    expect(here).toEqual({ ok: true, already: true });
    expect(t.header.classList.contains('split-flash')).toBe(true);
    // 已在另一栏：切换焦点而不是再开一份。
    const there = await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    expect(there).toMatchObject({ ok: true, already: true });
    expect(t.calls).toEqual([['switch', 'a2'], ['switch', 'a1'], ['switch', 'a2']]);
    expect(t.split().rich.key).toBe('alpha:a2');
    expect(t.split().other.key).toBe('alpha:a1');
    // 左栏普通单击：另一栏已开着的对话改为切换焦点；其他对话照常在焦点栏打开。
    expect(t.context.splitRowShortcut('alpha', 'a1', false)).toBe(true);
    await settle();
    expect(t.split().rich.key).toBe('alpha:a1');
    expect(t.context.splitRowShortcut('alpha', 'a3', false)).toBe(false);
  });

  it('opens a plain rail click in the focused pane and keeps the other pane unchanged', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    await t.context.switchConversation('a3');
    expect(t.split().rich.key).toBe('alpha:a3');
    expect(t.split().richSide).toBe('right');
    expect(t.split().other.key).toBe('alpha:a1');
  });

  it('keeps both panes as they were when activation fails', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    const before = { side: t.split().richSide, rich: t.split().rich.key, other: t.split().other.key, frozen: t.split().other.frozen };
    t.failNext();
    const response = await t.context.focusOtherPane();
    expect(response).toMatchObject({ ok: false });
    expect(t.split().move).toBeNull();
    expect({ side: t.split().richSide, rich: t.split().rich.key, other: t.split().other.key, frozen: t.split().other.frozen }).toEqual(before);
    t.failNext();
    await t.context.openInOtherPane({ workspaceId: 'erp', conversationId: 'e1' });
    expect(t.split().move).toBeNull();
    expect(t.split().other.key).toBe('alpha:a1');
    expect(t.workbench.classList.contains('split-rich-right')).toBe(true);
  });

  it('labels the write relation: independent across workspaces, 同工作区 · 排队/只读 on the pane without the slot', async () => {
    const t = createSplit({ holder: 'a2' });
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    expect(t.el('split-rich-lock').hidden).toBe(true);
    expect(t.el('split-pane-lock').textContent).toBe('同工作区 · 排队/只读');
    expect(t.el('split-pane-lock').dataset.kind).toBe('queued');
    // 写入槽位在第三个对话：两栏都排队；输入框不因此禁用。
    t.setHolder('a3');
    expect(t.el('split-rich-lock').textContent).toBe('同工作区 · 排队/只读');
    expect(t.el('split-pane-lock').textContent).toBe('同工作区 · 排队/只读');
    expect(t.el('task-prompt').disabled).toBe(false);
    t.setHolder(null);
    expect(t.el('split-rich-lock').hidden).toBe(true);
    expect(t.el('split-pane-lock').textContent).toBe('同工作区');
    expect(t.el('split-pane-lock').dataset.kind).toBe('shared');
    await t.context.openInOtherPane({ workspaceId: 'erp', conversationId: 'e1' });
    expect(t.calls[t.calls.length - 1]).toEqual(['activate', { workspaceId: 'erp', conversationId: 'e1' }]);
    expect(t.split().rich.key).toBe('erp:e1');
    expect(t.el('split-pane-lock').textContent).toBe('独立并行');
    expect(t.el('split-pane-lock').dataset.kind).toBe('parallel');
    expect(t.el('inspector-binding').textContent).toBe(`${t.split().richSide === 'left' ? '左屏' : '右屏'} · erp-win7`);
    expect(t.context.splitLockLabels(null, null, null)).toEqual({ rich: '', other: '' });
  });

  it('clamps the divider to 30-70 with keyboard and pointer, double-click restores 50/50, swap mirrors the ratio', async () => {
    const t = createSplit();
    t.context.openSplit();
    const divider = t.el('split-divider');
    for (let i = 0; i < 10; i += 1) t.context.handleSplitDividerKey({ key: 'ArrowLeft', preventDefault: jest.fn() });
    expect(t.split().ratio).toBe(30);
    expect(divider.getAttribute('aria-valuenow')).toBe('30');
    expect(t.workbench.styleProps.get('--split-a')).toBe('30fr');
    expect(t.workbench.styleProps.get('--split-b')).toBe('70fr');
    t.context.handleSplitDividerKey({ key: 'End', preventDefault: jest.fn() });
    expect(t.split().ratio).toBe(70);
    t.context.setSplitRatio(95);
    expect(t.split().ratio).toBe(70);
    t.context.setSplitRatio(Number.NaN);
    expect(t.split().ratio).toBe(50);
    t.context.handleSplitDividerKey({ key: 'Home', preventDefault: jest.fn() });
    expect(divider.getAttribute('aria-valuetext')).toBe('左屏 30%');
    t.context.bindSplitScreen();
    divider.fire('dblclick');
    expect(t.split().ratio).toBe(50);
    t.context.setSplitRatio(35);
    t.context.swapSplit();
    expect(t.split().richSide).toBe('right');
    expect(t.split().ratio).toBe(65);
    expect(t.workbench.classList.contains('split-rich-right')).toBe(true);
  });

  it('maximizes and restores either pane; closing either pane leaves the other as the sole main pane', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    await t.context.toggleSplitMaximize('rich');
    expect(t.workbench.classList.contains('split-max')).toBe(true);
    expect(t.workbench.classList.contains('split')).toBe(false);
    expect(t.el('split-pane').hidden).toBe(true);
    expect(t.el('split-rich-swap').hidden).toBe(true);
    expect(t.el('split-rich-close').getAttribute('aria-label')).toBe('退出分屏');
    await t.context.toggleSplitMaximize('rich');
    expect(t.workbench.classList.contains('split')).toBe(true);
    await t.context.toggleSplitMaximize('other');
    expect(t.split().rich.key).toBe('alpha:a1');
    expect(t.split().maximized).toBe(true);
    await t.context.toggleSplitMaximize('rich');
    // 关闭另一栏：焦点栏成为唯一主屏。
    await t.context.closeSplitPane('other');
    expect(t.split().open).toBe(false);
    expect(t.split().rich.key).toBe('alpha:a1');
    expect(t.workbench.classList.contains('split')).toBe(false);
    expect(t.el('split-toggle').hidden).toBe(false);
    // 关闭焦点栏：另一栏的对话被激活并成为唯一主屏。
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a3' });
    const calls = t.calls.length;
    await t.context.closeSplitPane('rich');
    expect(t.calls.slice(calls)).toEqual([['switch', 'a1']]);
    expect(t.split().open).toBe(false);
    expect(t.split().rich.key).toBe('alpha:a1');
    expect(t.workbench.className).toBe('workbench');
  });

  it('collapses the rail and inspector below 1120px, restores the rail on exit and refuses to split below 800px', () => {
    const t = createSplit({ width: 1024 });
    t.context.openSplit();
    expect(t.context.closeNavigation).toHaveBeenCalledTimes(1);
    expect(t.context.closeInspector).toHaveBeenCalledTimes(1);
    expect(t.split().restoreRail).toBe(true);
    t.context.closeSplit();
    expect(t.context.openNavigation).toHaveBeenCalledTimes(1);
    expect(t.workbench.classList.contains('rail-closed')).toBe(false);
    const closed = createSplit({ width: 1024, railClosed: true });
    closed.context.openSplit();
    closed.context.closeSplit();
    expect(closed.context.closeNavigation).not.toHaveBeenCalled();
    expect(closed.context.openNavigation).not.toHaveBeenCalled();
    const wide = createSplit({ width: 1366 });
    wide.context.openSplit();
    expect(wide.context.closeNavigation).not.toHaveBeenCalled();
    const small = createSplit({ width: 780 });
    expect(small.context.openSplit()).toBe(false);
    expect(small.split().open).toBe(false);
    expect(small.el('split-toggle').disabled).toBe(true);
    expect(small.el('split-toggle').title).toContain('800px');
    expect(small.context.splitRowShortcut('alpha', 'a2', true)).toBe(false);
  });

  it('does nothing while a workspace operation runs and respects the browse-mode guard', async () => {
    const t = createSplit();
    t.context.state.workspaceOperation = { kind: 'switch' };
    t.context.toggleSplit();
    expect(t.split().open).toBe(false);
    expect(await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' })).toBeNull();
    t.context.state.workspaceOperation = null;
    t.context.state.browse = { conversationId: 'a2' };
    expect(t.context.openSplit()).toBe(false);
    expect(t.context.browseBlocked).toHaveBeenCalledWith('分屏查看');
    expect(t.calls).toEqual([]);
  });

  it('filters the picker, disables conversations that cannot switch now and closes on Escape only while picking', async () => {
    const t = createSplit({ holder: 'a2' });
    t.context.openSplit();
    const items = () => t.el('split-picker-list').querySelectorAll('.split-picker-item');
    expect(items().find((node: FakeNode) => node.dataset.splitKey === 'alpha:a3')!.disabled).toBe(true);
    t.el('split-picker-search').value = 'erp';
    t.context.renderSplitPicker();
    expect(items().map((node: FakeNode) => node.dataset.splitKey)).toEqual(['erp:e1']);
    t.el('split-picker-search').value = '不存在';
    t.context.renderSplitPicker();
    expect(items()).toEqual([]);
    expect(t.el('split-picker-list').textContent).toBe('没有匹配的对话。');
    t.context.handleSplitPickerKey({ key: 'Escape', preventDefault: jest.fn(), stopPropagation: jest.fn() });
    expect(t.split().open).toBe(false);
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'erp', conversationId: 'e1' });
    t.context.handleSplitPickerKey({ key: 'Escape', preventDefault: jest.fn(), stopPropagation: jest.fn() });
    expect(t.split().open).toBe(true);
  });

  /** 在副屏选择列表里新建默认目录对话，停在首条消息发出之前。 */
  async function draftFromPicker() {
    const t = createSplit();
    const noop = () => {};
    Object.assign(t.context, {
      saveDraftNow: async () => ({ ok: true }),
      closeDialog: (dialog: FakeNode) => dialog.fire('close'),
      renderConversationDirectory: noop, stopLiveTracking: noop, resetConversationEvents: noop,
      clearGlobalError: noop, renderComposerWorkspace: noop, renderWorkdir: noop,
      setTaskState: noop, syncComposer: noop, MODE_CONSEQUENCES: { full_access: 'fixture' },
    });
    vm.runInNewContext(between(script, '  function unsentDefaultDraft()', '  async function runConversationOperation(')
      + between(script, '  async function prepareDefaultConversation()', '  async function submitDefaultPrompt()'), t.context);
    t.context.bindSplitScreen();
    t.context.openSplit();
    t.el('split-picker-new').click();
    await t.context.prepareDefaultConversation();
    return t;
  }

  it('keeps the original pane during a no-directory draft and after the first real snapshot', async () => {
    const t = await draftFromPicker();
    expect(t.split()).toMatchObject({ richSide: 'right', move: null, other: { key: 'alpha:a1', scrollTop: 420 } });
    expect(t.el('split-picker').hidden).toBe(true);
    // 草稿期间没有快照：原栏不显示状态，更不能误报“已不在活跃列表”。
    expect(t.el('split-pane-status')).toMatchObject({ hidden: true, textContent: '' });
    expect(t.context.splitLiveScope(null, t.split().other)).toEqual({ workspaceId: 'alpha', conversationId: 'a1' });
    await t.context.activateWorkspace({ workspaceId: 'erp', conversationId: 'e1' });
    expect(t.split()).toMatchObject({ richSide: 'right', rich: { key: 'erp:e1' }, other: { key: 'alpha:a1' } });
    expect(t.el('split-picker').hidden).toBe(true);
  });

  it.each([
    ['clicking the original pane', (t: any) => t.context.focusOtherPane(), false],
    ['maximizing the original pane', (t: any) => t.context.focusOtherPane('maximize'), true],
    ['opening the original from the list', (t: any) => t.context.activateWorkspace({ workspaceId: 'alpha', conversationId: 'a1' }), false],
  ])('returns focus to the original pane when the draft is abandoned by %s, never showing it twice', async (_label, abandon, maximized) => {
    const t = await draftFromPicker();
    await abandon(t);
    expect(t.split()).toMatchObject({ open: true, richSide: 'left', rich: { key: 'alpha:a1' }, other: null, move: null, capture: null, maximized });
    // 最大化时另一栏本就收起；其余情况下草稿栏回到选择列表。
    expect(t.el('split-picker').hidden).toBe(maximized);
  });

  it('still reports a conversation that left the active list while a snapshot is present', () => {
    const t = createSplit();
    t.context.openSplit();
    t.split().other = { key: 'alpha:gone', workspaceId: 'alpha', conversationId: 'gone', title: '旧对话', workspaceName: 'alpha' };
    t.context.renderSplit();
    expect(t.el('split-pane-status')).toMatchObject({ hidden: false, textContent: '已不在活跃列表' });
  });

  it('keeps a default draft that already has text: leaving through the original pane or picking 默认目录 again is refused', async () => {
    const t = await draftFromPicker();
    const errors: string[] = [];
    Object.assign(t.context, { showGlobalError: (message: string) => errors.push(message),
      setFieldError: (id: string, value: string) => { t.el(id).textContent = value; } });
    // 真实的切换入口：草稿期间分屏回到原栏、最大化原栏都经 activateWorkspace。
    vm.runInNewContext(`${between(script, '  async function activateWorkspace(', '\n  }\n')}\n  }\n`, t.context);
    expect(t.context.unsentDefaultDraft()).toBe('');
    t.el('task-prompt').value = '还没发的新对话';
    for (const after of ['maximize', undefined]) {
      expect(await t.context.focusOtherPane(after)).toMatchObject({ ok: false, error: { code: 'A9_DRAFT_UNSENT' } });
    }
    expect(t.split()).toMatchObject({ richSide: 'right', rich: null, other: { key: 'alpha:a1' }, maximized: false, move: null });
    expect(t.context.state.workspaceOperation).toBeFalsy();
    expect(errors).toEqual(['新对话还没有发送：请先发送，或清空输入框后再切换。', '新对话还没有发送：请先发送，或清空输入框后再切换。']);
    await t.context.prepareDefaultConversation();
    expect(t.el('conversation-new-error').textContent).toBe('新对话还没有发送：请先发送，或清空输入框后再切换。');
    expect(t.el('task-prompt').value).toBe('还没发的新对话');
  });

  it('stays on the focused conversation when saving its draft fails, so the typed text is never replaced', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    const activateConversation = jest.fn(async () => ({ ok: true }));
    const errors: string[] = [];
    Object.assign(t.context, { a9: { activateConversation }, saveDraftNow: jest.fn(async () => ({ ok: false })),
      showGlobalError: (message: string) => errors.push(message), syncSnapshotPolling: () => {}, cancelPendingUndo: () => {},
      clearGlobalError: () => {} });
    Object.assign(t.context.state, { activeConversationId: 'a2', snapshotGeneration: 0, snapshotPollingPauses: 0 });
    // 同工作区切到另一栏走真实的 switchConversation → runConversationOperation。
    vm.runInNewContext(`${between(script, '  function switchConversation(', '\n  }\n')}\n  }\n`
      + `${between(script, '  async function runConversationOperation(', '\n  }\n')}\n  }\n`, t.context);
    expect(await t.context.focusOtherPane()).toMatchObject({ ok: false, error: { code: 'A9_DRAFT_SAVE_FAILED' } });
    expect(t.context.saveDraftNow).toHaveBeenCalledTimes(1);
    expect(activateConversation).not.toHaveBeenCalled();
    expect(errors).toEqual(['草稿保存失败，当前输入仍保留；请稍后重试，保存成功后再切换。']);
    expect(t.split()).toMatchObject({ rich: { key: 'alpha:a2' }, other: { key: 'alpha:a1' }, move: null });
    expect(t.context.state).toMatchObject({ workspaceOperation: false, snapshotPollingPauses: 0 });
  });

  it('opens the first local-directory conversation on the side where 在副屏新建对话 was clicked', async () => {
    const t = createSplit();
    t.context.state.snapshot = null; // 尚未打开工作区
    t.context.openSplit();
    t.context.bindSplitScreen();
    expect(t.split()).toMatchObject({ open: true, rich: null, richSide: 'left', other: null });
    t.el('split-picker-new').click();
    // 对话框里选择本地目录后新建：activateWorkspace 带回第一个对话。
    await t.context.activateWorkspace({ workspaceId: 'erp', conversationId: 'e1' });
    expect(t.split()).toMatchObject({ richSide: 'right', rich: { key: 'erp:e1' }, other: null, move: null });
    expect(t.el('split-picker').hidden).toBe(false);
  });

  it('locates the pending card when a waiting row is already in the other pane, without the old scroll position overriding it', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    const order: string[] = [];
    t.context.requestLocate = jest.fn((workspaceId: string, conversationId: string) => {
      order.push(`locate:${workspaceId}:${conversationId}`);
      t.context.state.locateTarget = { workspaceId, conversationId };
    });
    t.context.locatePendingCard = jest.fn(() => { order.push('card'); return false; });
    const land = t.context.switchConversation;
    t.context.switchConversation = jest.fn(async (conversationId: string) => {
      order.push(`switch:${conversationId}`);
      const response = await land(conversationId);
      t.context.state.locateTarget = null; // renderSnapshot 已滚动到卡片
      return response;
    });
    expect(t.context.splitRowShortcut('alpha', 'a1', false, true)).toBe(true);
    await settle();
    t.el('conversation').scrollTop = 777;
    t.flush();
    expect(order).toEqual(['locate:alpha:a1', 'switch:a1', 'card']);
    expect(t.el('conversation').scrollTop).toBe(777);
    expect(t.split()).toMatchObject({ rich: { key: 'alpha:a1' }, other: { key: 'alpha:a2' } });
    // 普通行（非待处理）不请求定位，切换后照常回到另一栏原先的滚动位置。
    t.context.requestLocate.mockClear();
    expect(t.context.splitRowShortcut('alpha', 'a2', false, false)).toBe(true);
    await settle();
    t.flush();
    expect(t.context.requestLocate).not.toHaveBeenCalled();
  });

  it('starts 在副屏新建对话 through the existing dialog and drops the intent when the dialog is cancelled', () => {
    const t = createSplit();
    t.context.openSplit();
    t.context.bindSplitScreen();
    t.el('split-picker-new').click();
    expect(t.context.createConversation).toHaveBeenCalledTimes(1);
    expect(t.split().move).toEqual({ kind: 'open-other', after: null, viaDialog: true });
    t.el('conversation-new-dialog').fire('close');
    expect(t.split().move).toBeNull();
  });

  it('offers 在副屏查看 on a single reminder bubble and in the reminder list, both through openNoticeItem(item, true)', () => {
    const harness: Harness = { activeElement: null };
    const host = new FakeNode('DIV', harness);
    const openNoticeItem = jest.fn(async () => ({ ok: true }));
    const context: any = {
      el: (id: string) => (id === 'a9-notice-toasts' ? host : null),
      document: { createElement: (tag: string) => new FakeNode(tag.toUpperCase(), harness) },
      root: { innerWidth: 1366, setTimeout: () => 1 },
      state: { toasts: [] },
      NOTICE_KIND_TEXT: { reminder_due: '提醒到期', approval: '待审批' },
      NOTICE_TOAST_LIMIT: 3,
      NOTICE_TOAST_MS: 15000,
      openNoticeItem,
      openNoticePanel: jest.fn(),
    };
    vm.runInNewContext(`${rowSource}\n${between(script, '  function dismissToast(', '  /**\n   * A9-75：可逆的对话操作')}`, context);
    const item = { kind: 'reminder_due', title: '周报模板套打', workspaceName: 'alpha', workspaceId: 'alpha', conversationId: 'a3' };
    const toast = context.showNoticeToast([item], 1);
    const split = toast.querySelector('.a9-toast-split');
    expect(split.textContent).toBe('在副屏查看');
    expect(split.getAttribute('aria-label')).toBe('在副屏查看：周报模板套打');
    split.click();
    expect(openNoticeItem).toHaveBeenCalledWith(item, true);
    expect(host.children).toEqual([]);
    // 合并气泡只给“查看列表”；窄窗不出现副屏入口。
    expect(context.showNoticeToast([item, { ...item, kind: 'approval' }], 2).querySelector('.a9-toast-split')).toBeNull();
    context.root.innerWidth = 780;
    expect(context.showNoticeToast([item], 1).querySelector('.a9-toast-split')).toBeNull();
    const panel = between(script, '  function renderNoticePanel(', '\n  }\n');
    const entry = between(panel, 'if (splitAvailable()) {', 'row.appendChild(split);');
    expect(entry).toContain("split.className = 'a9-due-split';");
    expect(entry).toContain("split.textContent = '在副屏查看';");
    expect(entry).toContain('openNoticeItem(item, true)');
    expect(between(script, '  async function openNoticeItem(', '\n  }\n'))
      .toMatch(/const response = inOtherPane\n\s*\? await openInOtherPane\(\{ workspaceId: item\.workspaceId, conversationId: item\.conversationId \}\)\n\s*: await activateWorkspace\(/);
  });

  it('adds a mouse-only row icon, Ctrl+click and a row menu entry that cannot reopen the focused conversation', async () => {
    const t = createSplit();
    const item = new FakeNode('LI', t.harness);
    t.context.appendConversationSplitButton(item, 'alpha', { sessionId: 'a2', title: '修复取整并补测试' });
    const icon = item.querySelector('.conversation-split')!;
    expect(icon.tabIndex).toBe(-1);
    expect(icon.getAttribute('aria-label')).toBe('在副屏打开：修复取整并补测试');
    expect(icon.title).toBe('在副屏打开 · Ctrl+点击');
    const event = icon.fire('click');
    expect(event.stopPropagation).toHaveBeenCalled();
    await settle();
    expect(t.split().open).toBe(true);
    expect(t.split().rich.key).toBe('alpha:a2');
    expect(t.context.splitRowShortcut('erp', 'e1', true)).toBe(true);
    await settle();
    expect(t.split().rich.key).toBe('erp:e1');
    const menu = { split: new FakeNode('BUTTON', t.harness) };
    t.context.renderRowMenuSplit(menu, { key: 'erp:e1' }, 'ERP 报表导出修复');
    expect(menu.split.getAttribute('aria-disabled')).toBe('true');
    expect(menu.split.title).toBe('该对话已在焦点栏打开');
    t.context.renderRowMenuSplit(menu, { key: t.split().other.key }, '修复取整并补测试');
    expect(menu.split.textContent).toBe('切换到副屏');
    expect(menu.split.getAttribute('aria-disabled')).toBe('false');
    t.context.root.innerWidth = 780;
    t.context.renderRowMenuSplit(menu, { key: 'alpha:a3' }, '周报模板套打');
    expect(menu.split.hidden).toBe(true);
    // 没有分屏状态的旧片段（例如测试切片）里，行点击照常走原逻辑。
    const bare: any = { root: { innerWidth: 1366 }, state: {} };
    vm.runInNewContext(rowSource, bare);
    expect(bare.splitRowShortcut('alpha', 'a1', true)).toBe(false);
  });
});

describe('A9-82 live other pane (ADR-0406)', () => {
  const fact = (taskId: string, outcome: string, turnId: string | null, extra: any = {}) => ({
    taskId, turnId, outcome, requestPrompt: `请求 ${taskId}`, finalMessage: '', createdAt: '2026-12-08T08:00:00.000Z', ...extra });
  const event = (eventId: number, type: string, turnId: string, data: any = {}) => ({
    eventId, turnId, eventType: type, createdAt: '2026-12-08T08:00:01.000Z', payload: { type, data } });
  const ok = (conversationId: string, body: any) => ({ ok: true, conversationId, title: '标题', ...body });
  /** 打开分屏，把 a2 送进另一栏后焦点落在 a2，另一栏是同工作区的 a1。 */
  async function sameWorkspace() {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'alpha', conversationId: 'a2' });
    return t;
  }

  it('reads only through the read-only browse action and routes pushes before the active-workspace filter', () => {
    expect(liveSource.match(/\bapi\.[\w.]+/g)).toEqual(['api.a9', 'api.a9.forScope', 'api.a9.forScope']);
    expect(liveSource.match(/\.browseConversation\(\{ conversationId: feed\.conversationId, kind: '(facts|events)'/g)).toHaveLength(2);
    expect(liveSource).not.toMatch(/submit|saveDraft|resolveApproval|answerQuestion|activate|switchConversation|createConversation|writeSlot\s*=/);
    // 不并入焦点栏的事件、事实缓存或快照。
    expect(liveSource).not.toMatch(/state\.(snapshot|conversationFacts|conversationPage|inspectorEvents|turnEvents|streamDom|browse)\s*=|\.set\(/);
    expect(liveSource).toContain('buildBrowseFact(fact, false)');
    const pushed = between(script, '  function onSnapshotPushed(payload) {', '\n  }\n');
    const routed = pushed.indexOf("if (typeof noteSplitLivePush === 'function') noteSplitLivePush(payload);");
    expect(routed).toBeGreaterThan(pushed.indexOf('if (state.snapshotPollingClosed) return;'));
    expect(routed).toBeLessThan(pushed.indexOf('payload.workspaceId !== state.workspaceSummary.workspaceId'));
    expect(between(script, '  function buildBrowseFact(fact, withDelivery = true) {', '\n  }\n'))
      .toContain('if (withDelivery && fact.turnId && state.browse) item.appendChild(buildDeliveryCard(');
    const liveCss = css.slice(css.indexOf('A9-82（ADR-0406）'), css.indexOf('.split-foot {'));
    expect(liveCss.length).toBeGreaterThan(200);
    expect(liveCss).not.toMatch(/backdrop-filter|url\(|@import|:has\(|@container|@layer|color-mix\(|subgrid|text-wrap/);
  });

  it('shows the same-workspace pane live: borrows the focused scope, reads facts then events, renders read-only cards', async () => {
    const t = await sameWorkspace();
    expect(t.browse).toHaveLength(1);
    expect(t.browse[0]).toMatchObject({ scope: { workspaceId: 'alpha', conversationId: 'a2' }, payload: { conversationId: 'a1', kind: 'facts', limit: 12 } });
    await t.answer(0, ok('a1', { facts: [fact('t1', 'completed', 'u1', { finalMessage: '完成' }), fact('t2', 'running', null)], hasMore: true }));
    expect(t.browse[1]).toMatchObject({ scope: { workspaceId: 'alpha', conversationId: 'a2' }, payload: { conversationId: 'a1', kind: 'events', limit: 120 } });
    await t.answer(1, ok('a1', { events: [
      event(5, 'tool_end', 'u1', { toolName: 'read', callId: 'c0' }),
      event(8, 'turn_started', 'u2'),
      event(9, 'tool_start', 'u2', { toolName: 'shell', callId: 'c1' }),
      event(10, 'tool_output', 'u2', { text: 'x' }),
      event(11, 'tool_end', 'u2', { toolName: 'shell', callId: 'c1' }),
      event(12, 'model_chunk', 'u2', { content: '…' }),
      event(13, 'tool_start', 'u2', { toolName: 'read', callId: 'c2' }),
    ] }));
    const view = t.el('split-frozen').firstChild!;
    expect(view.className).toBe('conversation split-live');
    expect(view.getAttribute('role')).toBe('region');
    expect(view.getAttribute('aria-label')).toBe('另一栏对话（实时只读）');
    expect(view.querySelector('.split-live-more')!.textContent).toBe('只显示最近 2 轮；更早内容请切换到本栏后查看。');
    const facts = view.querySelectorAll('.browse-fact');
    expect(facts.map((node: FakeNode) => node.dataset.taskId)).toEqual(['t1', 't2']);
    // 进行中轮次的过程插在请求与“尚未完成”之间；已结束的工具只留结果，输出片段与模型分片不显示。
    const process = facts[1].children[1];
    expect(process.className).toBe('browse-events split-live-events');
    expect(process.children.map((node) => node.dataset.eventId)).toEqual(['8', '11', '13']);
    expect(facts[0].querySelector('.split-live-events')).toBeNull();
    expect(t.built.filter((entry: any[]) => entry[0] === 'fact').every((entry: any[]) => entry[2] === false)).toBe(true);
    expect(view.querySelectorAll('summary').every((node: FakeNode) => node.getAttribute('tabindex') === '-1')).toBe(true);
    expect(t.el('split-pane-note').textContent).toMatch(/^只读 · 实时 · \d\d:\d\d:\d\d 更新。点击本栏切换焦点后可输入、审批。$/);
    // 焦点栏没有被改动。
    expect(t.split().rich.key).toBe('alpha:a2');
    expect(t.el('conversation').children[0].id).toBe('turn-1');
    // 点击整栏仍是切换焦点（按既有流程激活）。
    t.context.bindSplitScreen();
    t.el('split-frozen').click();
    await settle();
    expect(t.calls[t.calls.length - 1]).toEqual(['switch', 'a1']);
  });

  it('follows a background workspace through its own resident scope and says so when the workspace is gone', async () => {
    const t = createSplit();
    t.context.openSplit();
    await t.context.openInOtherPane({ workspaceId: 'erp', conversationId: 'e1' });
    expect(t.split().other.key).toBe('alpha:a1');
    expect(t.browse[0]).toMatchObject({ scope: { workspaceId: 'alpha', conversationId: 'a1' }, payload: { conversationId: 'a1', kind: 'facts' } });
    await t.answer(0, ok('a1', { facts: [], hasMore: false }));
    await t.answer(1, ok('a1', { events: [] }));
    expect(t.el('split-frozen').firstChild!.querySelector('.split-empty')!.textContent).toBe('这个对话还没有已保存的请求。');
    // 工作区已关闭（不再驻留）：不发请求，说明原因。
    t.closeWorkspace('alpha');
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    expect(t.browse).toHaveLength(2);
    expect(t.el('split-pane-note').textContent).toMatch(/^该对话所在工作区未驻留，暂不能实时显示；显示的是 \d\d:\d\d:\d\d 的内容。点击本栏切换焦点查看。$/);
    expect(t.split().live.unavailable).toBe(true);
    // 从未读到过实时内容时，说明显示的是失焦时的快照。
    const fresh = createSplit();
    fresh.context.openSplit();
    await fresh.context.openInOtherPane({ workspaceId: 'erp', conversationId: 'e1' });
    fresh.closeWorkspace('alpha');
    await fresh.answer(0, { ok: false, error: { code: 'A9_SCOPE_STALE' } });
    fresh.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    fresh.flush();
    expect(fresh.browse).toHaveLength(1);
    expect(fresh.el('split-frozen').firstChild!.className).toBe('conversation split-frozen-copy');
    expect(fresh.el('split-pane-note').textContent).toMatch(/^该对话所在工作区未驻留，暂不能实时显示；显示的是 \d\d:\d\d 的只读快照。点击本栏切换焦点查看。$/);
  });

  it('throttles pushes, ignores model chunks and other workspaces, queues while a read is in flight', async () => {
    const t = await sameWorkspace();
    await t.answer(0, ok('a1', { facts: [], hasMore: false }));
    await t.answer(1, ok('a1', { events: [] }));
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['model_chunk'] });
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['model_chunk', 'stats_refreshed'] });
    t.context.noteSplitLivePush({ workspaceId: 'erp', reasons: ['event:tool_end'] });
    expect(t.timers).toHaveLength(0);
    expect(t.browse).toHaveLength(2);
    // 一秒内的第二次读取走定时器；重复信号只排一个。
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['status:running'] });
    expect(t.timers).toHaveLength(1);
    t.flush();
    expect(t.browse).toHaveLength(3);
    // 读取在途：只记一笔，回复后再读一次。
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['approval_pending'] });
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['approval_pending'] });
    expect(t.timers).toHaveLength(0);
    t.flush();
    expect(t.browse).toHaveLength(3);
    await t.answer(2, ok('a1', { facts: [], hasMore: false }));
    await t.answer(3, ok('a1', { events: [] }));
    t.flush();
    expect(t.browse).toHaveLength(5);
    expect(t.browse[4].payload.kind).toBe('facts');
    await t.answer(4, ok('a1', { facts: [], hasMore: false }));
    await t.answer(5, ok('a1', { events: [] }));
    // 切换对话/工作区进行中：先记待刷新，结束后由定时器自行补读（结束时未必再渲染快照）。
    t.context.state.workspaceOperation = true;
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    expect(t.split().live.stale).toBe(true);
    expect(t.timers).toHaveLength(1);
    // 操作仍在进行：定时器到点只再排一次（不读取）。
    t.timers.shift()!();
    expect(t.timers).toHaveLength(1);
    expect(t.browse).toHaveLength(6);
    t.context.state.workspaceOperation = null;
    t.flush();
    expect(t.browse).toHaveLength(7);
  });

  it('re-reads with the new scope when the focused conversation changes but the other pane stays', async () => {
    const t = await sameWorkspace();
    await t.answer(0, ok('a1', { facts: [], hasMore: false }));
    await t.answer(1, ok('a1', { events: [] }));
    // 左栏普通单击：焦点栏换成 a3，另一栏仍是 a1；同工作区读取改借 a3 的 scope。
    await t.context.switchConversation('a3');
    expect(t.split().other.key).toBe('alpha:a1');
    t.flush();
    expect(t.browse).toHaveLength(3);
    expect(t.browse[2]).toMatchObject({ scope: { workspaceId: 'alpha', conversationId: 'a3' }, payload: { conversationId: 'a1', kind: 'facts' } });
  });

  it('drops late replies after the target changes or the split closes, and never fetches for a hidden pane', async () => {
    const t = await sameWorkspace();
    const stale = t.split().live;
    // 另一栏换成 a2（焦点回到 a1）：a1 的在途回复作废。
    await t.context.focusOtherPane();
    expect(t.split().other.key).toBe('alpha:a2');
    const current = t.split().live;
    expect(current).not.toBe(stale);
    // ADR-0406 单一在途：a1 的读取还没返回，即使过了节流间隔，a2 也只排队不发第二笔。
    t.flush();
    expect(t.browse).toHaveLength(1);
    expect(current.queued).toBe(true);
    await t.answer(0, ok('a1', { facts: [fact('old', 'completed', 'u0')], hasMore: false }));
    expect(stale.loaded).toBe(false);
    expect(current.loaded).toBe(false);
    expect(t.el('split-frozen').firstChild!.className).toBe('conversation split-frozen-copy');
    expect(t.browse).toHaveLength(2);
    expect(t.browse[1]).toMatchObject({ scope: { workspaceId: 'alpha', conversationId: 'a1' }, payload: { conversationId: 'a2', kind: 'facts' } });
    // 最大化焦点栏：另一栏看不见，推送只记待刷新；还原后补读一次。
    await t.answer(1, ok('a2', { facts: [], hasMore: false }));
    await t.answer(2, ok('a2', { events: [] }));
    t.flush();
    await t.context.toggleSplitMaximize('rich');
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    expect(t.browse).toHaveLength(3);
    expect(t.split().live.stale).toBe(true);
    await t.context.toggleSplitMaximize('rich');
    t.flush();
    expect(t.browse).toHaveLength(4);
    // 关闭分屏：在途回复不再改动任何东西，也不再读取。
    t.context.closeSplit();
    expect(t.split().live).toBeNull();
    await t.answer(3, ok('a2', { facts: [fact('late', 'completed', 'u9')], hasMore: false }));
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    expect(t.browse).toHaveLength(4);
  });

  it('keeps the frozen snapshot on errors, shows only a fixed-format code and retries on the next signal', async () => {
    const t = await sameWorkspace();
    await t.answer(0, { ok: false, error: { code: 'A9_SCOPE_STALE', message: 'C:\\secret\\path' } });
    expect(t.browse).toHaveLength(1);
    expect(t.el('split-frozen').firstChild!.className).toBe('conversation split-frozen-copy');
    expect(t.el('split-pane-note').textContent).toMatch(/^实时内容读取失败（A9_SCOPE_STALE），显示的是 \d\d:\d\d 的只读快照；有新动态时自动重试。$/);
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    expect(t.browse).toHaveLength(2);
    // 目标不符（例如对话被替换）与不规范的错误码都按固定码处理，不显示原始信息。
    await t.answer(1, ok('zz', { facts: [] }));
    expect(t.el('split-pane-note').textContent).toContain('（A9_BROWSE_FAILED）');
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    await t.answer(2, ok('a1', { facts: [fact('t1', 'completed', 'u1')], hasMore: false }));
    await t.answer(3, ok('a1', { events: [] }));
    expect(t.el('split-frozen').firstChild!.className).toBe('conversation split-live');
    // 已有实时内容后再失败：保留上次内容并说明时间。
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    await t.answer(4, { ok: false, error: { code: 'not a code <b>' } });
    expect(t.el('split-frozen').firstChild!.className).toBe('conversation split-live');
    expect(t.el('split-pane-note').textContent).toMatch(/^实时更新失败（A9_BROWSE_FAILED），显示的是 \d\d:\d\d:\d\d 的内容；有新动态时自动重试。点击本栏切换焦点。$/);
  });

  it('rebuilds only when the content changes and keeps the reader position unless they were at the bottom', async () => {
    const t = await sameWorkspace();
    const page = { facts: [fact('t1', 'completed', 'u1')], hasMore: false };
    const finished = { events: [event(3, 'tool_end', 'u1', { toolName: 'read', callId: 'c1' })] };
    await t.answer(0, ok('a1', page));
    await t.answer(1, ok('a1', finished));
    const first = t.el('split-frozen').firstChild!;
    // 已终结的轮次不再列过程（结果在“最终答复”里）。
    expect(first.querySelector('.split-live-events')).toBeNull();
    expect(first.querySelector('.split-live-more')).toBeNull();
    Object.assign(first, { scrollHeight: 900, clientHeight: 300, scrollTop: 120 });
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_end'] });
    t.flush();
    await t.answer(2, ok('a1', page));
    await t.answer(3, ok('a1', finished));
    expect(t.el('split-frozen').firstChild).toBe(first);
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:turn_completed'] });
    t.flush();
    await t.answer(4, ok('a1', { facts: [fact('t1', 'completed', 'u1'), fact('t2', 'running', null)], hasMore: false }));
    await t.answer(5, ok('a1', { events: [] }));
    const second = t.el('split-frozen').firstChild!;
    expect(second).not.toBe(first);
    expect(second.scrollTop).toBe(120);
    // 续跑轮次：最后一条请求已终结、新轮次还没有请求记录时，过程单独列在“进行中的轮次”。
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:tool_start'] });
    t.flush();
    await t.answer(6, ok('a1', page));
    await t.answer(7, ok('a1', { events: [...finished.events, event(20, 'turn_started', 'u5'), event(21, 'tool_start', 'u5', { toolName: 'shell', callId: 'c9' })] }));
    const running = t.el('split-frozen').firstChild!.querySelector('.split-live-running')!;
    expect(running.querySelector('.split-live-heading')!.textContent).toBe('进行中的轮次');
    expect(running.querySelector('.split-live-events')!.children.map((node) => node.dataset.eventId)).toEqual(['20', '21']);
    t.context.noteSplitLivePush({ workspaceId: 'alpha', reasons: ['event:turn_completed'] });
    t.flush();
    await t.answer(8, ok('a1', { facts: [fact('t1', 'completed', 'u1'), fact('t2', 'running', null)], hasMore: false }));
    await t.answer(9, ok('a1', { events: [] }));
    const latest = t.el('split-frozen').firstChild!;
    // 停在底部时跟随最新；切换焦点后焦点栏也落在最新处。
    Object.assign(latest, { scrollHeight: 900, clientHeight: 300, scrollTop: 600 });
    t.el('conversation').scrollHeight = 5000;
    await t.context.focusOtherPane();
    t.flush();
    expect(t.el('conversation').scrollTop).toBe(5000);
  });
});
