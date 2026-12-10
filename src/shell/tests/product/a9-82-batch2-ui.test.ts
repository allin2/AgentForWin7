import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

/**
 * A9-82（ADR-0404）Batch 2：思考强度胶囊、上下文占用环、生成速度与执行卡片。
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

type Listener = (event: any) => void;

class FakeNode {
  hidden = false;
  disabled = false;
  value = '';
  title = '';
  textContent = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly listeners = new Map<string, Listener[]>();
  readonly children: FakeNode[] = [];
  rect = { left: 0, top: 0, right: 0, width: 0, height: 0 };
  clicks = 0;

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
  fire(type: string, event: any = {}) { (this.listeners.get(type) || []).forEach((listener) => listener(event)); }
  focus() { this.harness.activeElement = this; }
  click() { this.clicks += 1; }
  contains(node: any) { return node === this || this.children.includes(node); }
  getBoundingClientRect() { return this.rect; }
}

function keyEvent(key: string) {
  return { key, preventDefault: jest.fn(), stopPropagation: jest.fn() };
}

function createHarness(snapshot: any = null) {
  const harness = { activeElement: null as FakeNode | null };
  const nodes = new Map<string, FakeNode>();
  const el = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new FakeNode(id, harness));
    return nodes.get(id)!;
  };
  el('a9-thinking-menu').hidden = true;
  el('context-meter-card').hidden = true;
  ['off', 'low', 'medium', 'high', 'auto'].forEach((key) => el('a9-thinking-menu').children.push(el(`a9-thinking-opt-${key}`)));
  el('a9-quick-model').hidden = true;
  el('a9-provider-thinking').value = 'auto';
  el('a9-provider-effort').value = 'auto';
  const documentListeners = new Map<string, Listener[]>();
  const rootListeners = new Map<string, Listener[]>();
  const listen = (map: Map<string, Listener[]>) => (type: string, listener: Listener) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type)!.push(listener);
  };
  const configureProvider = jest.fn(async () => ({ ok: true, probe: { classification: 'tool_calling' } }));
  const errors: Array<[string, string]> = [];
  const context: any = {
    el,
    text: (id: string, value: any) => { el(id).textContent = String(value == null ? '' : value); },
    state: { snapshot, inspectorEvents: new Map(), running: false },
    root: { innerHeight: 600, innerWidth: 1366, Event: class {}, addEventListener: listen(rootListeners) },
    document: { addEventListener: listen(documentListeners) },
    a9: { configureProvider },
    syncComposer: jest.fn(),
    refreshSnapshot: jest.fn(async () => null),
    setFieldError: (id: string, message: string) => { errors.push([id, message]); },
    errorMessage: (response: any, fallback: string) => (response && response.error && response.error.message) || fallback,
    browseBlocked: () => false,
    console,
  };
  const source = between(script, '  function capsuleMenu(', '  function openDrawer(')
    + between(script, '  function thinkingFormValues(', '  async function switchQuickModel(')
    + between(script, '  function formatTokenRate(', '  function projectOutcome(')
    + between(script, '  /** A9-82（ADR-0404）：折叠摘要带出失败数', '  function ensureActivityGroup(')
    + between(script, '  function renderLiveRate(', '  function scrollToLatest(');
  vm.runInNewContext(`${source}
    this.api = { thinkingLevel, syncThinkingPicker, bindThinkingPicker, chooseThinking, thinkingMenu, THINKING_FORM,
      contextUsageView, renderContextMeter, setContextCard, bindContextMeter, latestTurnUsage,
      formatTokenRate, turnSpeedText, liveRateText, updateGroupSummary, renderLiveRate, syncLiveRate };`, context);
  return {
    ...context.api,
    context,
    el,
    harness,
    configureProvider,
    errors,
    fireDocument: (type: string, event: any) => (documentListeners.get(type) || []).forEach((listener) => listener(event)),
    fireRoot: (type: string, event: any = {}) => (rootListeners.get(type) || []).forEach((listener) => listener(event)),
  };
}

const provider = (extra: Record<string, unknown> = {}) => ({
  configured: true, baseUrl: 'https://gateway.example/v1', model: 'DeepSeek-V3.2', probe: { classification: 'tool_calling' }, ...extra,
});

describe('A9-82 Batch 2 static contract (ADR-0404)', () => {
  it('places the thinking capsule next to the model and the context ring left of send', () => {
    const bar = between(html, '<div class="composer-bar">', '</div>\n');
    const order = ['a9-tool-scenario-button', 'a9-quick-model', 'a9-thinking-button', 'a9-provider-open', 'composer-guidance',
      'context-meter', 'steer-task', 'queue-task', 'run-task', 'cancel-task'];
    const positions = order.map((id) => bar.indexOf(`id="${id}"`));
    positions.forEach((position) => expect(position).toBeGreaterThan(0));
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    const menu = between(html, '<ul id="a9-thinking-menu"', '</ul>');
    expect(menu).toContain('role="listbox"');
    expect(Array.from(menu.matchAll(/data-value="([a-z]+)"><strong>([^<]+)<\/strong>/g)).map((m) => [m[1], m[2]]))
      .toEqual([['off', '关闭'], ['low', '低'], ['medium', '中'], ['high', '高'], ['auto', '自动']]);
    const ring = between(html, '<button id="context-meter"', '</button>');
    expect(ring).toContain('aria-controls="context-meter-card"');
    expect(ring).toMatch(/<circle id="context-meter-arc" class="ring-arc" cx="8" cy="8" r="6"/);
    const card = between(html, '<section id="context-meter-card"', '</section>');
    ['已用 / 总窗口', 'Prompt', 'Completion', '新开对话'].forEach((label) => expect(card).toContain(label));
    expect(between(html, '<div id="live-status"', '</div>')).toMatch(/id="live-label"[\s\S]*id="live-rate"[\s\S]*id="live-elapsed"/);
  });

  it('lays out the bound approval as target box, impact, then separated actions with every id kept', () => {
    const dock = between(html, '<section id="a9-approval-card"', '</section>');
    const target = between(dock, '<div class="approval-target">', '<div class="approval-impact">');
    expect(target).toContain('id="a9-approval-heading"');
    expect(target).toContain('id="a9-approval-git"');
    expect(target).toContain('id="a9-approval-tool"');
    const impact = between(dock, '<div class="approval-impact">', '<div class="approval-actions">');
    ['影响说明', 'a9-approval-surrogate', 'a9-approval-summary', 'a9-approval-selection', 'a9-approval-id', 'a9-approval-error']
      .forEach((token) => expect(impact).toContain(token));
    expect(dock).toMatch(/id="a9-approval-deny"[^>]*class="danger">拒绝<\/button><span class="approval-actions-gap" aria-hidden="true"><\/span><button id="a9-approval-approve"[^>]*class="primary">批准此操作/);
    expect(css).toMatch(/\.approval-copy\s*\{[^}]*max-height:\s*min\(300px, 44vh\)/);
    expect(css).toMatch(/\.approval-actions-gap \{ flex: 1 1 auto; \}/);
  });

  it('keeps numbers steady and stays inside the Chromium 108 offline boundary', () => {
    const batch2 = css.slice(css.indexOf('A9-82（ADR-0404）Batch 2'));
    expect(batch2.length).toBeGreaterThan(1000);
    for (const selector of ['.context-meter {', '.context-card dd {', '.live-rate {', '.tab-count {']) {
      const rule = between(batch2, selector, '}');
      expect(rule).toContain('font-variant-numeric: tabular-nums');
    }
    expect(batch2).toMatch(/\.live-elapsed, \.outcome-head span \{ font-variant-numeric: tabular-nums; \}/);
    expect(batch2).not.toMatch(/backdrop-filter|color-mix|:has\(|@container|https?:|@import|url\(/);
    // Font sizes never drop below 11px.
    for (const match of batch2.matchAll(/(\d+(?:\.\d+)?)px var\(--font-mono\)|font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      expect(Number(match[1] || match[2])).toBeGreaterThanOrEqual(11);
    }
    expect(css).toMatch(/\.context-meter svg \{[^}]*width: 14px; height: 14px;/);
    expect(css).toMatch(/\.context-meter\[data-level="warn"\] \{ color: var\(--amber\); \}/);
    expect(css).toMatch(/\.context-meter\[data-level="danger"\] \{[^}]*color: var\(--red\);/);
    expect(css).toMatch(/\.change-summary-open \{/);
    expect(css).toMatch(/\.conversation-title-text \{[^}]*text-overflow: ellipsis;/);
  });

  it('gives way in a crowded composer bar without wrapping buttons or cutting text in half', () => {
    const batch2 = css.slice(css.indexOf('A9-82（ADR-0404）Batch 2'));
    expect(batch2).toContain('.composer-bar .send, .composer-bar .stop, .composer-bar .queue-add { flex-shrink: 0; white-space: nowrap; }');
    // Hints show whole or not at all: when they do not fit they wrap onto a clipped second line.
    const guidance = between(batch2, '.composer-bar .composer-guidance {', '}');
    for (const part of ['flex-wrap: wrap', 'flex: 0 1000 auto', 'min-width: 0', 'height: 18px', 'overflow: hidden']) {
      expect(guidance).toContain(part);
    }
    expect(batch2).toContain('.composer-bar .composer-guidance::before { content: ""; width: 0; height: 18px; }');
    // Scoped to 800px and up so the existing 799px breakpoint still hides the hint.
    expect(batch2).toMatch(/@media \(min-width: 800px\) \{\n {2}\.composer-bar \.composer-guidance \{/);
    // The model name shrinks next and is hidden below 900px (the button title keeps it).
    expect(batch2).toContain('.thinking-select { flex: 0 1 auto; min-width: 0; }');
    expect(batch2).toContain('@media (max-width: 899px) { .thinking-select .capsule-model { display: none; } }');
    // Detail card labels stay on one line.
    expect(between(batch2, '.context-card dt {', '}')).toContain('white-space: nowrap');
  });

  it('wires the new controls and gives the review button and compact titles their classes', () => {
    expect(between(script, '  function syncComposer(', '  function resizeComposer(')).toContain('syncThinkingPicker();');
    expect(script).toMatch(/bindScenarioPicker\(\);\n\s*bindThinkingPicker\(\);\n\s*bindContextMeter\(\);/);
    expect(script).toMatch(/syncComposer\(\);\n\s*syncLiveRate\(\);\n\s*renderContextMeter\(snapshot\);/);
    expect(script).toContain("open.className = 'change-summary-open';");
    expect(script).toContain("titleText.className = 'conversation-title-text';");
    expect(script).toContain("state.liveRateTimer = root.setInterval(renderLiveRate, 250);");
    // The quick switch reuses the settings form values and the existing configure chain.
    expect(between(script, '  function providerValues(', '  function thinkingFormValues(')).toContain('Object.assign(values, thinkingFormValues(provider));');
    expect(between(script, '  async function chooseThinking(', '  async function switchQuickModel(')).toContain(
      'a9.configureProvider({ baseUrl: provider.baseUrl, model: provider.model, ...thinkingFormValues(provider) })');
  });
});

describe('A9-82 Batch 2 thinking capsule (ADR-0404)', () => {
  it('maps saved settings to a level and shows the model name only when the quick picker is hidden', () => {
    const t = createHarness({ status: 'ready', provider: provider({ thinkingEnabled: true, reasoningEffort: 'medium' }) });
    expect(t.thinkingLevel(undefined)).toBe('auto');
    expect(t.thinkingLevel({ thinkingEnabled: false, reasoningEffort: 'high' })).toBe('off');
    expect(t.thinkingLevel({ thinkingEnabled: true })).toBe('on');
    expect(t.thinkingLevel({ reasoningEffort: 'low' })).toBe('low');
    expect(t.thinkingLevel({})).toBe('auto');
    t.syncThinkingPicker();
    const button = t.el('a9-thinking-button');
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(false);
    expect(t.el('a9-thinking-label').textContent).toBe('思考: 中');
    expect(t.el('a9-thinking-model').hidden).toBe(false);
    expect(t.el('a9-thinking-model').textContent).toBe('DeepSeek-V3.2');
    expect(button.getAttribute('aria-label')).toBe('模型 DeepSeek-V3.2，思考强度：中（全应用，点击切换）');
    expect(t.el('a9-thinking-opt-medium').getAttribute('aria-selected')).toBe('true');
    expect(t.el('a9-thinking-opt-low').getAttribute('aria-selected')).toBe('false');

    t.el('a9-quick-model').hidden = false;
    t.context.state.snapshot.provider = provider({ thinkingEnabled: true });
    t.syncThinkingPicker();
    expect(t.el('a9-thinking-model').hidden).toBe(true);
    expect(t.el('a9-thinking-label').textContent).toBe('思考: 开启');
    ['off', 'low', 'medium', 'high', 'auto'].forEach((key) => expect(t.el(`a9-thinking-opt-${key}`).getAttribute('aria-selected')).toBe('false'));
  });

  it('hides without a configured model and disables while busy, closing an open menu', () => {
    const t = createHarness({ status: 'ready', provider: { configured: false } });
    t.syncThinkingPicker();
    expect(t.el('a9-thinking-button').hidden).toBe(true);
    for (const [patch, snapshotPatch] of [
      [{ running: true }, {}], [{ quickModelSwitch: true }, {}], [{ thinkingSwitch: true }, {}], [{ workdirBusy: true }, {}],
      [{}, { pendingApproval: { approvalId: 'a' } }], [{}, { pendingQuestion: { questionId: 'q' } }],
    ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
      const busy = createHarness({ status: 'ready', provider: provider() });
      busy.bindThinkingPicker();
      busy.el('a9-thinking-button').fire('click');
      expect(busy.el('a9-thinking-menu').hidden).toBe(false);
      Object.assign(busy.context.state, patch);
      Object.assign(busy.context.state.snapshot, snapshotPatch);
      busy.syncThinkingPicker();
      expect(busy.el('a9-thinking-button').disabled).toBe(true);
      expect(busy.el('a9-thinking-menu').hidden).toBe(true);
    }
  });

  it.each([
    ['off', {}, { thinkingEnabled: false }, ['disabled', 'auto']],
    ['low', { thinkingEnabled: false }, { thinkingEnabled: true, reasoningEffort: 'low' }, ['enabled', 'low']],
    ['high', { thinkingEnabled: true, reasoningEffort: 'low' }, { thinkingEnabled: true, reasoningEffort: 'high' }, ['enabled', 'high']],
    ['auto', { thinkingEnabled: true, reasoningEffort: 'medium' }, { thinkingEnabled: null, reasoningEffort: null }, ['auto', 'auto']],
    ['off', { thinkingEnabled: true, reasoningEffort: 'high' }, { thinkingEnabled: false, reasoningEffort: null }, ['disabled', 'auto']],
  ])('switches to %s through the settings form values and the existing configure call', async (level, saved, expected, form) => {
    const t = createHarness({ status: 'ready', provider: provider(saved) });
    await t.chooseThinking(level);
    expect(t.configureProvider).toHaveBeenCalledTimes(1);
    expect(t.configureProvider).toHaveBeenCalledWith({ baseUrl: 'https://gateway.example/v1', model: 'DeepSeek-V3.2', ...expected });
    expect([t.el('a9-provider-thinking').value, t.el('a9-provider-effort').value]).toEqual(form);
    expect(t.context.state.thinkingSwitch).toBe(false);
    expect(t.context.refreshSnapshot).toHaveBeenCalled();
    expect(t.errors[0]).toEqual(['a9-quick-model-status', expect.stringContaining('正在切换思考强度')]);
    expect(t.errors[t.errors.length - 1]).toEqual(['a9-quick-model-status', '']);
  });

  it('does nothing for the current level, while busy or without a model', async () => {
    const same = createHarness({ status: 'ready', provider: provider({ thinkingEnabled: true, reasoningEffort: 'medium' }) });
    await same.chooseThinking('medium');
    const running = createHarness({ status: 'ready', provider: provider() });
    running.context.state.running = true;
    await running.chooseThinking('high');
    const approval = createHarness({ status: 'ready', provider: provider(), pendingApproval: { approvalId: 'a' } });
    await approval.chooseThinking('high');
    const none = createHarness({ status: 'ready', provider: { configured: false } });
    await none.chooseThinking('high');
    for (const t of [same, running, approval, none]) expect(t.configureProvider).not.toHaveBeenCalled();
  });

  it('restores the settings form and reports the error when saving fails', async () => {
    const t = createHarness({ status: 'ready', provider: provider({ thinkingEnabled: true, reasoningEffort: 'low' }) });
    t.el('a9-provider-thinking').value = 'enabled';
    t.el('a9-provider-effort').value = 'low';
    t.configureProvider.mockResolvedValueOnce({ ok: false, error: { message: '模型设置正在被其他操作修改' } } as any);
    await t.chooseThinking('high');
    expect([t.el('a9-provider-thinking').value, t.el('a9-provider-effort').value]).toEqual(['enabled', 'low']);
    expect(t.errors[t.errors.length - 1]).toEqual(['a9-quick-model-status', '模型设置正在被其他操作修改']);

    t.configureProvider.mockRejectedValueOnce(new Error('ipc closed'));
    await t.chooseThinking('off');
    expect([t.el('a9-provider-thinking').value, t.el('a9-provider-effort').value]).toEqual(['enabled', 'low']);
    expect(t.errors[t.errors.length - 1]).toEqual(['a9-quick-model-status', '切换思考强度失败。']);
  });

  it('opens above the button and supports keyboard selection', async () => {
    const t = createHarness({ status: 'ready', provider: provider({ thinkingEnabled: false }) });
    t.bindThinkingPicker();
    const button = t.el('a9-thinking-button');
    button.rect = { left: 210.4, top: 520.6, right: 330, width: 120, height: 28 };
    button.fire('keydown', keyEvent('ArrowUp'));
    const menu = t.el('a9-thinking-menu');
    expect(menu.hidden).toBe(false);
    expect(menu.style).toEqual({ left: '210px', bottom: '85px' });
    expect(menu.getAttribute('aria-activedescendant')).toBe('a9-thinking-opt-off');
    menu.fire('keydown', keyEvent('End'));
    expect(menu.getAttribute('aria-activedescendant')).toBe('a9-thinking-opt-auto');
    menu.fire('keydown', keyEvent('ArrowUp'));
    menu.fire('keydown', keyEvent('Enter'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(menu.hidden).toBe(true);
    expect(t.configureProvider).toHaveBeenCalledWith({ baseUrl: 'https://gateway.example/v1', model: 'DeepSeek-V3.2',
      thinkingEnabled: true, reasoningEffort: 'high' });
    button.fire('click');
    const escape = keyEvent('Escape');
    menu.fire('keydown', escape);
    expect(menu.hidden).toBe(true);
    expect(escape.stopPropagation).toHaveBeenCalled();
    expect(t.harness.activeElement).toBe(button);
  });
});

describe('A9-82 Batch 2 context ring (ADR-0404)', () => {
  const reported = (prompt: number, completion: number, extra: Record<string, unknown> = {}) => ({
    status: 'ready', provider: provider(), modelUsage: { reported: true, promptTokens: prompt, completionTokens: completion,
      inputChars: 1000, budgetChars: 400000, ...extra },
  });

  it.each([
    [89000, 600, 70, 'warn'], [88000, 0, 69, 'ok'], [113000, 900, 89, 'warn'], [114500, 700, 90, 'danger'], [0, 0, 0, 'ok'],
  ])('uses reported usage first: %i + %i tokens → %i%% %s', (prompt, completion, percent, level) => {
    const t = createHarness();
    const view = t.contextUsageView(reported(prompt, completion), null);
    expect(view).toMatchObject({ kind: 'reported', unit: 'tokens', used: prompt + completion, total: 128000,
      prompt, completion, percent, level, defaultWindow: true });
  });

  it('measures against the configured window and falls back to the latest persisted turn usage', () => {
    const t = createHarness();
    const configured = { status: 'ready', provider: provider({ contextWindowTokens: 64000 }), modelUsage: null };
    expect(t.contextUsageView({ ...configured, modelUsage: { reported: true, promptTokens: 32000, completionTokens: 0 } }, null))
      .toMatchObject({ kind: 'reported', total: 64000, percent: 50, defaultWindow: false });
    expect(t.contextUsageView(configured, { steps: 2, reportedSteps: 2, promptTokens: 40000, completionTokens: 2000 }))
      .toMatchObject({ kind: 'reported', used: 42000, percent: 66, level: 'ok' });
  });

  it('keeps a measured sample on the window it was measured against after the setting changes', () => {
    const t = createHarness();
    const sample = { reported: true, promptTokens: 60000, completionTokens: 0, contextWindowTokens: 64000, contextWindowSource: 'configured' };
    const later = { status: 'ready', provider: provider({ contextWindowTokens: 128000 }), modelUsage: sample };
    expect(t.contextUsageView(later, null))
      .toMatchObject({ kind: 'reported', total: 64000, percent: 94, level: 'danger', defaultWindow: false, nextWindow: 128000 });
    // 事件里的本轮汇总同样按记录的窗口；窗口未变时不加说明。
    expect(t.contextUsageView({ status: 'ready', provider: provider({ contextWindowTokens: 64000 }) }, { steps: 1, reportedSteps: 1,
      promptTokens: 60000, completionTokens: 0, contextWindowTokens: 64000, contextWindowSource: 'configured' })).not.toHaveProperty('nextWindow');
    expect(t.contextUsageView({ status: 'ready', provider: provider({ contextWindowTokens: 64000 }),
      modelUsage: { ...sample, contextWindowTokens: 128000, contextWindowSource: 'default' } }, null))
      .toMatchObject({ total: 128000, percent: 47, defaultWindow: true, nextWindow: 64000 });
    t.context.state.snapshot = later;
    t.renderContextMeter(later);
    expect(t.el('context-meter-value').textContent).toBe('94%');
    expect(t.el('context-card-source').textContent).toBe('实测 · 服务商返回');
    expect(t.el('context-card-used').textContent).toBe('60,000 / 64,000 Token（94%）');
    expect(t.el('context-card-warn').hidden).toBe(false);
    expect(t.el('context-card-note').textContent)
      .toBe('总窗口按测得这次用量时的 64,000 Token 计算；设置已改为 128,000 Token，下一次请求后按新窗口显示。');
  });

  it('falls back to the character budget, labelled as an estimate, when usage is not reported', () => {
    const t = createHarness();
    const unreported = { status: 'ready', provider: provider(), modelUsage: { reported: false, inputChars: 300000, budgetChars: 400000 } };
    expect(t.contextUsageView(unreported, { promptTokens: 999, completionTokens: 1 }))
      .toMatchObject({ kind: 'estimated', unit: 'chars', used: 300000, total: 400000, percent: 75, level: 'warn' });
    // Placeholder zeros on an unreported sample never count as measured usage.
    expect(t.contextUsageView({ ...unreported, modelUsage: { ...unreported.modelUsage, promptTokens: 0, completionTokens: 0 } }, null))
      .toMatchObject({ kind: 'estimated', percent: 75 });
    expect(t.contextUsageView({ status: 'ready', provider: provider() }, { steps: 1, reportedSteps: 0, inputChars: 380000, budgetChars: 400000 }))
      .toMatchObject({ kind: 'estimated', percent: 95, level: 'danger' });
    expect(t.contextUsageView({ status: 'ready', provider: provider(), contextWindow: { includedChars: 40000, budgetChars: 400000 } }, null))
      .toMatchObject({ kind: 'estimated', percent: 10 });
    expect(t.contextUsageView({ status: 'ready', provider: provider(), contextWindow: { deferred: true } }, null))
      .toMatchObject({ kind: 'empty', percent: 0, level: 'ok' });
  });

  it('renders the ring, the detail card and the new-conversation hint at 90%', () => {
    const t = createHarness(reported(115000, 1000));
    t.renderContextMeter(t.context.state.snapshot);
    const button = t.el('context-meter');
    expect(button.hidden).toBe(false);
    expect(button.dataset).toMatchObject({ level: 'danger', kind: 'reported' });
    expect(t.el('context-meter-value').textContent).toBe('91%');
    expect(t.el('context-meter-arc').getAttribute('stroke-dasharray')).toBe('34.31 37.7');
    expect(t.el('context-card-source').textContent).toBe('实测 · 服务商返回');
    expect(t.el('context-card-used').textContent).toBe('116,000 / 128,000 Token（91%）');
    expect(t.el('context-card-prompt').textContent).toBe('115,000 Token');
    expect(t.el('context-card-completion').textContent).toBe('1,000 Token');
    expect(t.el('context-card-note').textContent).toContain('默认 128K');
    expect(t.el('context-card-warn').hidden).toBe(false);

    t.context.state.snapshot = { status: 'ready', provider: provider(), modelUsage: { reported: false, inputChars: 100000, budgetChars: 400000 } };
    t.renderContextMeter(t.context.state.snapshot);
    expect(t.el('context-meter-value').textContent).toBe('~25%');
    expect(t.el('context-card-source').textContent).toBe('估算 · 服务商未返回用量');
    expect(t.el('context-card-used').textContent).toBe('约 100,000 / 400,000 字符（25%）');
    expect(t.el('context-card-prompt').textContent).toBe('未上报');
    expect(t.el('context-card-warn').hidden).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('上下文占用 25%（估算），点击查看明细');

    t.context.state.snapshot = { status: 'ready', provider: { configured: false } };
    t.renderContextMeter(t.context.state.snapshot);
    expect(button.hidden).toBe(true);
  });

  it('reads the latest turn summary from loaded events', () => {
    const t = createHarness();
    t.context.state.inspectorEvents = new Map([
      [4, { eventId: 4, type: 'turn_completed', data: { usage: { promptTokens: 1 } } }],
      [9, { eventId: 9, type: 'turn_failed', data: { usage: { promptTokens: 2 } } }],
      [7, { eventId: 7, type: 'turn_completed', data: { usage: { promptTokens: 3 } } }],
      [12, { eventId: 12, type: 'tool_end', data: { usage: { promptTokens: 4 } } }],
    ]);
    expect(t.latestTurnUsage()).toEqual({ promptTokens: 2 });
  });

  it('opens the card above the ring, closes on Escape or outside click, and starts a new conversation', () => {
    const t = createHarness(reported(1000, 10));
    t.bindContextMeter();
    t.renderContextMeter(t.context.state.snapshot);
    const button = t.el('context-meter');
    const card = t.el('context-meter-card');
    button.rect = { left: 1100, top: 700, right: 1160.6, width: 60, height: 28 };
    t.context.root.innerHeight = 768;
    button.fire('click');
    expect(card.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(card.style).toEqual({ right: '205px', bottom: '74px' });
    const escape = keyEvent('Escape');
    card.fire('keydown', escape);
    expect(card.hidden).toBe(true);
    expect(escape.stopPropagation).toHaveBeenCalled();
    button.fire('click');
    t.fireDocument('click', { target: t.el('elsewhere') });
    expect(card.hidden).toBe(true);
    button.fire('click');
    t.el('context-card-new').fire('click');
    expect(card.hidden).toBe(true);
    expect(t.el('conversation-new').clicks).toBe(1);
  });
});

describe('A9-82 Batch 2 generation speed and tool cards (ADR-0404)', () => {
  it('formats measured and estimated speed, and skips unreliable short samples', () => {
    const t = createHarness();
    expect(t.formatTokenRate(468, 10000)).toBe('46.8');
    expect(t.formatTokenRate(3000, 10000)).toBe('300');
    expect(t.formatTokenRate(20, 199)).toBe('');
    expect(t.formatTokenRate(0, 5000)).toBe('');
    expect(t.turnSpeedText({ steps: 2, reportedSteps: 2, outputTokens: 1234, estimatedOutputTokens: 900, generationMs: 20000 }))
      .toBe('1,234 tok · 61.7 tok/s');
    expect(t.turnSpeedText({ steps: 2, reportedSteps: 1, outputTokens: undefined, estimatedOutputTokens: 900, generationMs: 20000 }))
      .toBe('~45.0 tok/s');
    expect(t.turnSpeedText({ steps: 1, reportedSteps: 0, estimatedOutputTokens: 3, generationMs: 50 })).toBe('');
    expect(t.turnSpeedText(null)).toBe('');
  });

  it('shows the live line as an estimate with local elapsed time', () => {
    const t = createHarness();
    expect(t.liveRateText({ firstChunkAt: 1000, updatedAt: 3500, estimatedTokens: 117 }, 4200)).toBe('生成中 · ~46.8 tok/s · 3.2s');
    expect(t.liveRateText({ firstChunkAt: 1000, updatedAt: 1100, estimatedTokens: 3 }, 1300)).toBe('生成中 · 0.3s');
    expect(t.liveRateText({ firstChunkAt: null, updatedAt: null, estimatedTokens: 0 }, 1300)).toBe('');
    expect(t.liveRateText(null, 1300)).toBe('');
  });

  it('refreshes the live line every 250ms only while the model is streaming', () => {
    const t = createHarness();
    const timers: Array<{ fn: () => void; ms: number }> = [];
    t.context.root.setInterval = (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; };
    t.context.root.clearInterval = jest.fn();
    t.context.state.running = true;
    t.context.state.liveGeneration = { firstChunkAt: Date.now() - 2000, updatedAt: Date.now() - 100, estimatedTokens: 95 };
    t.syncLiveRate();
    expect(timers.map((timer) => timer.ms)).toEqual([250]);
    expect(t.el('live-rate').hidden).toBe(false);
    expect(t.el('live-rate').textContent).toMatch(/^生成中 · ~50\.0 tok\/s · 2\.\ds$/);
    t.syncLiveRate();
    expect(timers).toHaveLength(1);
    // A tool is executing: never claim generation, even if the snapshot lags.
    t.context.state.pendingToolLabel = '运行命令 npm test';
    t.renderLiveRate();
    expect(t.el('live-rate').hidden).toBe(true);
    t.context.state.pendingToolLabel = null;
    t.context.state.liveGeneration = null;
    t.syncLiveRate();
    expect(t.context.root.clearInterval).toHaveBeenCalledWith(1);
    expect(t.el('live-rate').hidden).toBe(true);
  });

  it('adds the failure count to the folded tool summary', () => {
    const t = createHarness();
    const summary = new FakeNode('summary', t.harness);
    const group: any = new FakeNode('group', t.harness);
    group.firstChild = summary;
    const block: any = { groupEl: group, groupCount: 3, groupFailed: 0 };
    t.updateGroupSummary(block);
    expect(summary.textContent).toBe('工具活动 · 3 项');
    expect(group.classes.has('has-failure')).toBe(false);
    block.groupFailed = 1;
    t.updateGroupSummary(block);
    expect(summary.textContent).toBe('工具活动 · 3 项 · 1 项失败');
    expect(group.classes.has('has-failure')).toBe(true);
  });

  it('keeps the outcome speed in the reply meta line', () => {
    const outcome = between(script, '  function projectOutcome(', '  function updateContinuationCard(');
    expect(outcome).toContain("(event.type === 'turn_completed' || event.type === 'turn_failed') && event.data && event.data.usage");
    expect(outcome).toContain('const signature = JSON.stringify([outcome, verification, message, verificationEvidence, speedText]);');
    expect(outcome).toContain("block.outcomeMetaEl.textContent = [verificationText, speedText, timeText].filter(Boolean).join(' · ');");
  });
});
