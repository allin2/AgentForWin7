import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

/**
 * A9-82（ADR-0403）Batch 1：工作台外壳减法、主栏随侧栏扩宽与悬浮输入栏。
 * 静态合同锁定结构与 Chromium 108 / 离线 CSP 边界；行为用例在 vm 中运行生产函数片段。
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

function elementBlock(id: string, tag: string): string {
  const start = html.indexOf(`<${tag} id="${id}"`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = html.indexOf(`</${tag}>`, start);
  return html.slice(start, end + tag.length + 3);
}

type Listener = (event: any) => void;

class FakeNode {
  hidden = false;
  disabled = false;
  value = '';
  title = '';
  textContent = '';
  style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly listeners = new Map<string, Listener[]>();
  readonly children: FakeNode[] = [];
  readonly dispatched: string[] = [];
  rect = { left: 0, top: 0, width: 0, height: 0 };

  constructor(readonly id: string, private readonly harness: { activeElement: FakeNode | null }) {}

  readonly classList = {
    toggle: (name: string, on?: boolean) => {
      const next = on === undefined ? !this.classes.has(name) : Boolean(on);
      if (next) this.classes.add(name); else this.classes.delete(name);
      return next;
    },
    contains: (name: string) => this.classes.has(name),
  };

  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  getAttribute(name: string) { return this.attributes.has(name) ? this.attributes.get(name)! : null; }
  addEventListener(type: string, listener: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type)!.push(listener);
  }
  dispatchEvent(event: { type: string }) {
    this.dispatched.push(event.type);
    this.fire(event.type, event);
    return true;
  }
  fire(type: string, event: any = {}) {
    (this.listeners.get(type) || []).forEach((listener) => listener(event));
  }
  focus() { this.harness.activeElement = this; }
  contains(node: any) { return node === this || this.children.includes(node); }
  getBoundingClientRect() { return this.rect; }
}

function keyEvent(key: string) {
  return { key, preventDefault: jest.fn(), stopPropagation: jest.fn() };
}

function createScenarioHarness() {
  const harness = { activeElement: null as FakeNode | null };
  const nodes = new Map<string, FakeNode>();
  const el = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new FakeNode(id, harness));
    return nodes.get(id)!;
  };
  const select = el('a9-tool-scenario');
  select.value = 'general';
  const menu = el('a9-tool-scenario-menu');
  menu.hidden = true;
  ['general', 'development', 'office', 'knowledge', 'browser', 'all'].forEach((key) => menu.children.push(el(`a9-tool-scenario-opt-${key}`)));
  const button = el('a9-tool-scenario-button');
  button.rect = { left: 312.4, top: 520.6, width: 64, height: 28 };
  const documentListeners = new Map<string, Listener[]>();
  const rootListeners = new Map<string, Listener[]>();
  const listen = (map: Map<string, Listener[]>) => (type: string, listener: Listener) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type)!.push(listener);
  };
  class FakeEvent { constructor(readonly type: string, readonly init?: any) {} }
  const syncPaneState = jest.fn();
  const setWorkbenchPaneClass = jest.fn();
  const context: any = {
    el,
    text: (id: string, value: any) => { el(id).textContent = String(value == null ? '' : value); },
    state: { snapshot: null },
    root: { innerHeight: 600, innerWidth: 1366, Event: FakeEvent, addEventListener: listen(rootListeners) },
    document: { addEventListener: listen(documentListeners) },
    inspectorIsDrawer: () => context.root.innerWidth < 1200,
    setWorkbenchPaneClass,
    syncPaneState,
  };
  const source = between(script, '  function collapseInspectorForEmptyStart(', '  function openDrawer(')
    + between(script, '  function renderComposerWorkspace(', '  function hydrateDraft(');
  vm.runInNewContext(`${source}
    this.api = { collapseInspectorForEmptyStart, syncScenarioPicker, setScenarioMenu, chooseScenario, bindScenarioPicker,
      renderComposerWorkspace };`, context);
  return {
    ...context.api,
    context,
    el,
    select,
    menu,
    button,
    harness,
    syncPaneState,
    setWorkbenchPaneClass,
    option: (key: string) => el(`a9-tool-scenario-opt-${key}`),
    fireDocument: (type: string, event: any) => (documentListeners.get(type) || []).forEach((listener) => listener(event)),
    fireRoot: (type: string, event: any = {}) => (rootListeners.get(type) || []).forEach((listener) => listener(event)),
  };
}

describe('A9-82 Batch 1 static shell contract', () => {
  it('replaces the left-top workspace card with one 新建对话 / 打开目录 row and keeps both ids reachable', () => {
    const rail = between(html, '<aside id="navigation-rail"', '</aside>');
    const row = between(rail, '<div class="rail-quick-actions"', '</div>');
    expect(row).toContain('role="group"');
    expect(row).toMatch(/<button id="conversation-new" class="quick-action quick-action-new" type="button"[^>]*aria-keyshortcuts="Control\+N"/);
    expect(row).toMatch(/<button id="workspace-select" class="quick-action quick-action-folder" type="button"/);
    expect(row.indexOf('id="conversation-new"')).toBeLessThan(row.indexOf('id="workspace-select"'));
    // 打开目录不得默认隐藏（main.js 测试驱动会直接聚焦它）。
    expect(row).not.toMatch(/id="workspace-select"[^>]*\shidden[\s>]/);
    // 旧工作区卡片与「任务」产品导航移除；新建对话不再在目录头重复出现。
    expect(html).not.toContain('workspace-card');
    expect(html).not.toContain('product-nav');
    expect(html).not.toContain('class="nav-item');
    expect(html.match(/id="conversation-new"/g)).toHaveLength(1);
    expect(html.match(/id="workspace-select"/g)).toHaveLength(1);
    // 读屏仍可读到当前工作区名与路径。
    expect(rail).toMatch(/<p class="sr-only">当前工作区：<span id="workspace-name">[^<]*<\/span>，<span id="workspace-path">[^<]*<\/span><\/p>/);
    // 新建对话面板与它的入口（不选目录、已打开、最近、打开其他文件夹）保持不变。
    expect(html).toContain('<dialog id="conversation-new-dialog"');
    expect(script).toContain("el('conversation-new').addEventListener('click'");
    expect(script).toContain("el('workspace-select').addEventListener('click'");
  });

  it('keeps every A9-72 inbox control and makes the directory flat instead of a framed card', () => {
    // 收件箱 ⇄ 按工作区、工作区筛选与关闭菜单、提醒铃铛、当前对话操作、搜索、归档折叠与目录注记全部保留。
    const directoryHtml = between(html, '<section class="conversation-directory"', '</section>');
    for (const id of ['conversation-view', 'conversation-filter', 'workspace-menu', 'conversation-due', 'conversation-more',
      'conversation-search', 'conversation-list', 'conversation-current-actions', 'conversation-archive-section',
      'conversation-directory-note']) {
      expect(directoryHtml).toContain(`id="${id}"`);
    }
    expect(directoryHtml).toContain('<span id="conversation-view-label" class="conversation-view-label">收件箱</span>');
    expect(between(script, '  function syncInboxViewButton(', '  function setInboxView('))
      .toContain("label.textContent = grouped ? '按工作区' : '收件箱';");
    const directory = css.match(/\n\.conversation-directory \{([^}]*)\}/);
    expect(directory).not.toBeNull();
    expect(directory![1]).toContain('border: 0');
    expect(directory![1]).toContain('background: transparent');
    // 当前行只用柔和底色标识，不再叠加描边阴影。
    const current = css.match(/\n\.conversation-list button\[aria-current="true"\] \{([^}]*)\}/);
    expect(current).not.toBeNull();
    expect(current![1]).toContain('background: var(--surface-active)');
    expect(current![1]).toContain('box-shadow: none');
  });

  it('keeps the header to title, tags and at most three quiet icon controls without duplicated status', () => {
    const header = between(html, '<header class="conversation-header">', '</header>');
    const title = between(header, '<div class="header-title">', '<div class="header-status">');
    const status = header.slice(header.indexOf('<div class="header-status">'));
    expect(title).toContain('<h1 id="workbench-title">');
    expect(title).toContain('id="workspace-label" class="header-tag workspace-tag" hidden');
    expect(title).toContain('id="a9-mode-open"');
    expect(title).toContain('id="workdir-control"');
    // A9-82（ADR-0405）：历史搜索移入左栏搜索框旁，头部第一个图标换成「分屏」；交换/最大化/关闭本栏
    // 只在分屏时作为焦点栏子标题的操作出现，标记里默认 hidden。
    const richActions = between(status, '<div id="split-rich-actions"', '</div>');
    expect(richActions).toMatch(/^<div id="split-rich-actions" class="split-actions" role="group" aria-label="[^"]+" hidden>/);
    const quiet = status.replace(richActions, '');
    const buttons = Array.from(quiet.matchAll(/<button id="([^"]+)"/g)).map((match) => match[1]);
    expect(buttons).toEqual(['split-toggle', 'conversation-find-open', 'open-inspector']);
    expect(between(html, '<div class="conversation-search">', '</div>')).toMatch(/<button id="history-open" class="icon-button rail-history"[^>]*aria-label="[^"]+"/);
    for (const id of buttons) expect(status).toMatch(new RegExp(`<button id="${id}" class="icon-button[^"]*header-action[^"]*"[^>]*aria-label="[^"]+"`));
    // 状态不在头部重复：运行状态只在受限时出现，任务状态由对话流与输入栏承载。
    expect(status).toMatch(/<span id="runtime-status"[^>]*\shidden>/);
    expect(status).toMatch(/<span id="task-state"[^>]*\shidden>/);
    expect(status).not.toContain('a9-provider-open');
    expect(html.match(/id="a9-provider-open"/g)).toHaveLength(1);
    expect(between(html, '<div class="composer-bar">', '</form>')).toContain('id="a9-provider-open"');
  });

  it('shows four 2x2 empty-state cards with a phrase-wrapped subtitle', () => {
    const empty = between(html, '<section id="a9-empty-state"', '<div id="a9-office-skills-bar"');
    expect(empty).toContain('<img src="app-icon.svg" width="40" height="40" alt="">');
    expect(empty).toContain('<h2 class="welcome-title">先描述你想完成的事</h2>');
    expect(empty).toMatch(/<p class="welcome-lead"><span>[^<]+，<\/span><span>[^<]+。<\/span><\/p>/);
    const cards = Array.from(empty.matchAll(/<button type="button" title="([^"]+)" aria-label="([^"]+)" data-prompt="[^"]+">[\s\S]*?<small>([^<]+)<\/small><\/button>/g));
    expect(cards.map((match) => match[2])).toEqual(['开发：梳理代码与兼容性', '办公：整理去重与归档', '办公：模板套打与汇报看板', '办公：只读邮箱与附件收割']);
    // 描述单行省略（窄宽/125% DPI 不出现孤字换行），悬停 title 给出全文。
    for (const match of cards) expect(match[1]).toBe(match[3]);
    expect(css).toMatch(/\.suggestions small \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/);
    expect(css).toMatch(/\.suggestions \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    expect(css).toMatch(/\.welcome-lead span \{[^}]*display: inline-block;[^}]*white-space: nowrap/);
  });

  it('widens the main column with the side panes and animates the change', () => {
    expect(css).toMatch(/\.workbench \{[^}]*--content-max: 720px/);
    const wideMatch = css.match(/@media \(min-width: 1200px\) \{\n {2}\.workbench\.rail-closed \{ --content-max[\s\S]*?\n\}/);
    expect(wideMatch).not.toBeNull();
    const wide = wideMatch![0];
    expect(wide).toContain('.workbench.rail-closed { --content-max: 860px; }');
    expect(wide).toContain('.workbench.rail-closed.inspector-closed { --content-max: 980px; }');
    expect(css).toMatch(/@media \(max-width: 1199px\) \{\n {2}\.workbench\.rail-closed \{ --content-max: 980px; \}/);
    for (const selector of ['.task-stream', '.context-window-note', '.composer-wrap > *']) {
      expect(css).toMatch(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')} \\{[^}]*max-width: var\\(--content-max\\)`));
    }
    expect(css).toContain('.task-stream, .context-window-note, .welcome, .composer-wrap > * { transition: max-width .2s ease-out; }');
  });

  it('replaces the native scenario select with an accessible capsule listbox while keeping the select as value source', () => {
    const picker = between(html, '<div class="capsule-select">', '</ul></div>');
    expect(picker).toMatch(/<select id="a9-tool-scenario" aria-label="发送工具场景"[^>]*tabindex="-1" hidden>/);
    const values = Array.from(picker.matchAll(/<option value="([^"]*)">/g)).map((match) => match[1]);
    expect(values).toEqual(['general', 'development', 'office', 'knowledge', 'browser', '']);
    expect(picker).toMatch(/<button id="a9-tool-scenario-button" class="capsule-button" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="a9-tool-scenario-menu"/);
    expect(picker).toMatch(/<ul id="a9-tool-scenario-menu" class="capsule-menu" role="listbox" aria-label="发送工具场景" tabindex="-1" hidden>/);
    const options = Array.from(picker.matchAll(/<li id="([^"]+)" role="option" aria-selected="(true|false)" data-value="([^"]*)">/g))
      .map((match) => [match[1], match[3]]);
    expect(options).toEqual([
      ['a9-tool-scenario-opt-general', 'general'],
      ['a9-tool-scenario-opt-development', 'development'],
      ['a9-tool-scenario-opt-office', 'office'],
      ['a9-tool-scenario-opt-knowledge', 'knowledge'],
      ['a9-tool-scenario-opt-browser', 'browser'],
      ['a9-tool-scenario-opt-all', ''],
    ]);
    // 弹出层脱离输入区滚动容器，避免被 overflow 裁切。
    expect(css).toMatch(/\.capsule-menu \{ position: fixed;/);
    expect(script).toContain('syncScenarioPicker();');
    expect(between(script, '  function syncComposer(', '  function resizeComposer(')).toContain('syncScenarioPicker();');
  });

  it('stays inside Chromium 108 and the offline CSP: thin webkit scrollbars, no blur filters, no network CSS', () => {
    expect(css).toMatch(/::-webkit-scrollbar \{ width: 8px; height: 8px; \}/);
    expect(css).toMatch(/::-webkit-scrollbar-thumb \{[^}]*background-clip: padding-box/);
    for (const forbidden of ['backdrop-filter', 'scrollbar-width', 'scrollbar-color', 'color-mix(', 'text-wrap', 'subgrid',
      '@scope', '@import', '@starting-style', 'anchor-name', 'field-sizing']) {
      expect(css).not.toContain(forbidden);
    }
    expect(css).not.toMatch(/url\(\s*['"]?(?:https?:)?\/\//);
    expect(css).not.toMatch(/^\s*&/m);
    expect(html).toContain("img-src 'self' data:");
    expect(html).toContain("style-src 'self'");
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/\sstyle="/);
    for (const text of [html, css, script]) {
      expect(text.charCodeAt(0)).not.toBe(0xfeff);
      expect(text).not.toContain('\r\n');
    }
  });
});

describe('A9-82 Batch 1 renderer behaviour', () => {
  it('mirrors the hidden select into the capsule label, selection state and disabled state', () => {
    const h = createScenarioHarness();
    h.bindScenarioPicker();
    expect(h.el('a9-tool-scenario-label').textContent).toBe('通用');
    expect(h.option('general').getAttribute('aria-selected')).toBe('true');
    expect(h.option('office').getAttribute('aria-selected')).toBe('false');

    // 其他代码直接写入原生 select（例如恢复草稿场景），下一次同步必须回显。
    h.select.value = 'office';
    h.syncScenarioPicker();
    expect(h.el('a9-tool-scenario-label').textContent).toBe('办公资料');
    expect(h.button.title).toBe('发送工具场景：办公资料');
    expect(h.option('office').getAttribute('aria-selected')).toBe('true');
    expect(h.option('general').getAttribute('aria-selected')).toBe('false');

    h.select.value = 'knowledge';
    h.syncScenarioPicker();
    expect(h.el('a9-tool-scenario-label').textContent).toBe('知识管理');
    expect(h.option('knowledge').getAttribute('aria-selected')).toBe('true');
    expect(h.option('office').getAttribute('aria-selected')).toBe('false');

    h.select.value = 'browser';
    h.syncScenarioPicker();
    expect(h.el('a9-tool-scenario-label').textContent).toBe('浏览器');
    expect(h.option('browser').getAttribute('aria-selected')).toBe('true');
    expect(h.option('knowledge').getAttribute('aria-selected')).toBe('false');

    h.select.value = '';
    h.select.fire('change');
    expect(h.el('a9-tool-scenario-label').textContent).toBe('完整工具');
    expect(h.option('all').getAttribute('aria-selected')).toBe('true');

    // 未知值按通用显示，不生成新选项。
    h.select.value = 'unexpected';
    h.syncScenarioPicker();
    expect(h.el('a9-tool-scenario-label').textContent).toBe('通用');

    h.select.disabled = true;
    h.syncScenarioPicker();
    expect(h.button.disabled).toBe(true);
    h.button.fire('click');
    expect(h.menu.hidden).toBe(true);
    h.chooseScenario('development');
    expect(h.select.value).toBe('unexpected');
    expect(h.select.dispatched).toEqual([]);
  });

  it('opens above the button, moves with arrows and writes the choice back with one change event', () => {
    const h = createScenarioHarness();
    h.bindScenarioPicker();
    h.button.fire('click');
    expect(h.menu.hidden).toBe(false);
    expect(h.button.getAttribute('aria-expanded')).toBe('true');
    expect(h.harness.activeElement).toBe(h.menu);
    expect(h.menu.getAttribute('aria-activedescendant')).toBe('a9-tool-scenario-opt-general');
    expect(h.menu.style.left).toBe('312px');
    expect(h.menu.style.bottom).toBe(`${Math.round(600 - 520.6 + 6)}px`);

    const down = keyEvent('ArrowDown');
    h.menu.fire('keydown', down);
    expect(down.preventDefault).toHaveBeenCalled();
    expect(h.menu.getAttribute('aria-activedescendant')).toBe('a9-tool-scenario-opt-development');
    expect(h.option('development').classes.has('active')).toBe(true);
    expect(h.option('general').classes.has('active')).toBe(false);
    h.menu.fire('keydown', keyEvent('Enter'));
    expect(h.select.value).toBe('development');
    expect(h.select.dispatched).toEqual(['change']);
    expect(h.menu.hidden).toBe(true);
    expect(h.button.getAttribute('aria-expanded')).toBe('false');
    expect(h.harness.activeElement).toBe(h.button);
    expect(h.el('a9-tool-scenario-label').textContent).toBe('开发');

    // 选同一项不重复派发 change。
    h.button.fire('click');
    h.menu.fire('keydown', keyEvent(' '));
    expect(h.select.dispatched).toEqual(['change']);

    // 键盘从按钮直接展开；Home/End 循环到首末项；ArrowUp 从首项回绕到末项。
    const open = keyEvent('ArrowDown');
    h.button.fire('keydown', open);
    expect(open.preventDefault).toHaveBeenCalled();
    expect(h.menu.hidden).toBe(false);
    h.menu.fire('keydown', keyEvent('Home'));
    expect(h.menu.getAttribute('aria-activedescendant')).toBe('a9-tool-scenario-opt-general');
    h.menu.fire('keydown', keyEvent('ArrowUp'));
    expect(h.menu.getAttribute('aria-activedescendant')).toBe('a9-tool-scenario-opt-all');
    h.menu.fire('keydown', keyEvent('Enter'));
    expect(h.select.value).toBe('');
    expect(h.select.dispatched).toEqual(['change', 'change']);

    // 鼠标：按下不抢焦点，点击选中。
    h.button.fire('click');
    const press = { preventDefault: jest.fn() };
    h.option('office').fire('mousedown', press);
    expect(press.preventDefault).toHaveBeenCalled();
    h.option('office').fire('click');
    expect(h.select.value).toBe('office');
    expect(h.menu.hidden).toBe(true);
  });

  it('closes on Escape without leaking it to dialog/drawer handlers, and on outside click, Tab, blur and resize', () => {
    const h = createScenarioHarness();
    h.bindScenarioPicker();
    h.button.fire('click');
    const escape = keyEvent('Escape');
    h.menu.fire('keydown', escape);
    expect(escape.stopPropagation).toHaveBeenCalled();
    expect(h.menu.hidden).toBe(true);
    expect(h.harness.activeElement).toBe(h.button);
    expect(h.select.dispatched).toEqual([]);

    h.button.fire('click');
    h.fireDocument('click', { target: h.option('office') });
    expect(h.menu.hidden).toBe(false);
    h.fireDocument('click', { target: {} });
    expect(h.menu.hidden).toBe(true);

    h.button.fire('click');
    h.menu.fire('keydown', keyEvent('Tab'));
    expect(h.menu.hidden).toBe(true);

    h.button.fire('click');
    h.menu.fire('blur', { relatedTarget: null });
    expect(h.menu.hidden).toBe(true);

    h.button.fire('click');
    h.fireRoot('resize');
    expect(h.menu.hidden).toBe(true);

    // 打开期间被禁用（例如运行中）立即收起。
    h.button.fire('click');
    h.select.disabled = true;
    h.syncScenarioPicker();
    expect(h.menu.hidden).toBe(true);
    expect(h.select.dispatched).toEqual([]);
  });

  it('keeps 打开目录 visible with or without a workspace and shows the workspace tag only for real workspaces', () => {
    const h = createScenarioHarness();
    const folder = h.el('workspace-select');
    const label = h.el('workspace-label');
    folder.hidden = true;
    h.renderComposerWorkspace(null);
    expect(folder.hidden).toBe(false);
    expect(folder.title).toBe('打开本地目录作为工作区');
    expect(label.hidden).toBe(true);

    h.renderComposerWorkspace({ workspaceRoot: 'D:\\work\\repo' });
    expect(folder.hidden).toBe(false);
    expect(folder.title).toBe('打开其他目录（当前：D:\\work\\repo）');
    expect(label.hidden).toBe(false);

    // 默认工作目录对话由目录菜单显示路径，头部不再重复工作区标签。
    h.renderComposerWorkspace({ workspaceRoot: 'C:\\Users\\a\\A9\\auto-1', workdir: { origin: 'auto' } });
    expect(folder.hidden).toBe(false);
    expect(label.hidden).toBe(true);
  });

  it('collapses the desktop inspector at startup only for an empty conversation or no workspace', () => {
    const noWorkspace = createScenarioHarness();
    noWorkspace.collapseInspectorForEmptyStart();
    expect(noWorkspace.setWorkbenchPaneClass).toHaveBeenCalledWith('inspector-closed', true);
    expect(noWorkspace.syncPaneState).toHaveBeenCalledTimes(1);

    const emptyConversation = createScenarioHarness();
    emptyConversation.context.state.snapshot = { workspaceRoot: 'D:\\repo' };
    emptyConversation.el('a9-empty-state').hidden = false;
    emptyConversation.collapseInspectorForEmptyStart();
    expect(emptyConversation.setWorkbenchPaneClass).toHaveBeenCalledWith('inspector-closed', true);

    const withHistory = createScenarioHarness();
    withHistory.context.state.snapshot = { workspaceRoot: 'D:\\repo' };
    withHistory.el('a9-empty-state').hidden = true;
    withHistory.collapseInspectorForEmptyStart();
    expect(withHistory.setWorkbenchPaneClass).not.toHaveBeenCalled();
    expect(withHistory.syncPaneState).not.toHaveBeenCalled();

    // 窄于 1200px 时信息面板本就是抽屉，不改桌面四态类。
    const drawer = createScenarioHarness();
    drawer.context.root.innerWidth = 1100;
    drawer.collapseInspectorForEmptyStart();
    expect(drawer.setWorkbenchPaneClass).not.toHaveBeenCalled();

    // 只在启动时调用一次：位于首个快照之后、就绪信号之前。
    const initialize = between(script, '  async function initialize(', '  root.win7AgentA9Workbench');
    expect(initialize.indexOf('await refreshSnapshot();')).toBeLessThan(initialize.indexOf('collapseInspectorForEmptyStart();'));
    expect(initialize.indexOf('collapseInspectorForEmptyStart();')).toBeLessThan(initialize.indexOf('signalReady'));
    expect(script.match(/collapseInspectorForEmptyStart\(\);/g)).toHaveLength(1);
  });
});
