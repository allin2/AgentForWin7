/**
 * A9-83 审查修复（2026-12-08 / 12-09）：权限对话框一次保存权限与完全访问，失败一律刷新（ADR-0410 起保存顺序由宿主保证，
 * 见 a9-83-permission-modes.test.ts）、粘贴附件时切换对话、宿主在附件落盘前拒绝时放回正文并合并附件。
 * 预览缓冲释放与离开工作区时关闭预览的用例在 a9-83-browser-preview.test.ts。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

const source = fs.readFileSync(path.join(__dirname, '../../product/renderer/a9-workbench.js'), 'utf8');
function slice(start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`slice anchors not found: ${start}`);
  return source.slice(from, to);
}
const flush = () => new Promise(resolve => setImmediate(resolve));

describe('A9-83 review / ADR-0410: the mode dialog saves the mode and full access in one call', () => {
  const chooseModeSource = slice('  async function chooseMode() {', '  function syncOfficeSelectionUi(');

  function harness(choice: string, response: any = { ok: true }) {
    const calls: any[] = [];
    const order: string[] = [];
    const errors: string[] = [];
    const nodes: Record<string, any> = { 'a9-mode-apply': {}, 'a9-mode-dialog': { closed: false } };
    const context: any = {
      state: { browse: null, snapshot: { autoApprove: false } },
      browseBlocked: () => false,
      document: { querySelector: () => (choice ? { value: choice } : null) },
      FULL_ACCESS_AUTO_CHOICE: 'full_access_auto',
      SUPPORTED_MODES: new Set(['full_access', 'read_only']),
      el: (id: string) => nodes[id],
      setButtonBusy: () => {},
      setFieldError: (_id: string, message: string) => { if (message) errors.push(message); },
      errorMessage: (value: any, fallback: string) => value?.error?.message || value?.message || fallback,
      closeDialog: (node: any) => { node.closed = true; order.push('close'); },
      refreshSnapshot: async () => { order.push('refresh'); },
      a9: {
        setMode: async (...args: any[]) => {
          calls.push(args);
          order.push('setMode');
          if (response instanceof Error) throw response;
          return response;
        },
      },
    };
    vm.runInNewContext(`${chooseModeSource};this.chooseMode = chooseMode;`, context);
    return { run: () => context.chooseMode(), calls, order, errors, dialog: nodes['a9-mode-dialog'] };
  }

  it.each([
    ['read_only', ['read_only', undefined]],
    ['full_access', ['full_access', false]],
    ['full_access_auto', ['full_access', true]],
  ])('maps the %s radio to one setMode call', async (choice, args) => {
    const h = harness(choice);
    await h.run();
    expect(h.calls).toEqual([args]);
    expect(h.order).toEqual(['setMode', 'close', 'refresh']);
    expect(h.dialog.closed).toBe(true);
  });

  it('ignores unknown or missing choices without calling the host', async () => {
    for (const choice of ['', 'review', 'full_access_auto_x', 'needs_selection']) {
      const h = harness(choice);
      await h.run();
      expect(h.calls).toEqual([]);
    }
  });

  it('keeps the dialog open on any failure and always refreshes, since a save can succeed in part', async () => {
    const autoFailed = harness('full_access_auto', { ok: false, error: { code: 'A9_AUTO_APPROVE_SAVE_FAILED', message: '权限已改为请求审批，完全访问没有开启（EACCES）' } });
    await autoFailed.run();
    expect(autoFailed.errors).toEqual(['权限已改为请求审批，完全访问没有开启（EACCES）']);
    expect(autoFailed.order).toEqual(['setMode', 'refresh']);
    expect(autoFailed.dialog.closed).toBe(false);

    // 12-09 审查 P2：完全访问已清除、权限文件没写成，宿主回 A9_MODE_SAVE_FAILED；顶部按钮必须刷新成请求审批。
    const modeFailed = harness('read_only', { ok: false, error: { code: 'A9_MODE_SAVE_FAILED', message: '权限没有改为只读分析；完全访问已关闭，现在是请求审批（EISDIR）' } });
    await modeFailed.run();
    expect(modeFailed.errors).toEqual(['权限没有改为只读分析；完全访问已关闭，现在是请求审批（EISDIR）']);
    expect(modeFailed.order).toEqual(['setMode', 'refresh']);
    expect(modeFailed.dialog.closed).toBe(false);

    const blocked = harness('read_only', { ok: false, error: { code: 'A9_MODE_CHANGE_BLOCKED_ACTIVE_TURN', message: '当前 Turn 或审批尚未结束' } });
    await blocked.run();
    expect(blocked.order).toEqual(['setMode', 'refresh']);
    expect(blocked.dialog.closed).toBe(false);

    const thrown = harness('full_access', new Error('IPC 断开'));
    await thrown.run();
    expect(thrown.errors).toEqual(['IPC 断开']);
    expect(thrown.order).toEqual(['setMode', 'refresh']);
    expect(thrown.dialog.closed).toBe(false);
  });
});

describe('A9-83 review: files the host has not accepted when the user switches never land in the new conversation', () => {
  const stagingSource = slice('  async function withAttachmentBusy(', '  function onComposerPaste(');
  const scopeSource = slice('  /** 当前视图的工作区与对话', '  /**\n   * 释放暂存一律');
  const noteSource = slice('  function rejectedText(', '  /** 新暂存的附件并入该对话');
  const notes = (() => {
    const context: any = { ATTACHMENT_REJECT_LABELS: { A9_ATTACHMENT_LIMIT: '每条消息最多 10 个附件' } };
    vm.runInNewContext(`${noteSource};this.rejectedNote = rejectedNote;`, context);
    return context.rejectedNote as (rejected: any[]) => string;
  })();

  function harness(files: (context: any) => any[], beforeHost?: (context: any, name: string) => Promise<void>) {
    const stageCalls: any[] = [];
    const added: any[] = [];
    const context: any = {
      state: { attachmentBusy: 0, activeConversationId: 'c1', snapshot: { scope: { workspaceId: 'w1', conversationId: 'c1' } } },
      syncComposer: () => {},
      attachmentBlockReason: () => '',
      setAttachmentNote: () => {},
      ATTACHMENT_LIMIT: 10,
      ATTACHMENT_MAX_BYTES: 20 * 1024 * 1024,
      pendingAttachments: () => [],
      addStagedAttachments: (conversationId: string, staged: any[], rejected: any[], scope: any) => added.push([conversationId, staged.map(item => item.id), rejected, scope]),
      errorMessage: (response: any, fallback: string) => response?.error?.message || fallback,
    };
    // 与产品一致：preload 在读取方法时按当时的快照绑定作用域；宿主（registry.resolve）只接受仍是活动的工作区与对话。
    context.a9 = new Proxy({}, {
      get(_target, key) {
        if (key !== 'stageAttachment') return undefined;
        const bound = { ...context.state.snapshot.scope };
        return async (name: string, data: Uint8Array) => {
          // 请求已发出、宿主还没处理（IPC 在途）。
          if (beforeHost) await beforeHost(context, name);
          const active = context.state.snapshot.scope;
          const stale = bound.workspaceId !== active.workspaceId || bound.conversationId !== active.conversationId;
          stageCalls.push([bound.workspaceId, name, data.length, stale ? 'A9_SCOPE_STALE' : 'ok']);
          if (stale) return { ok: false, error: { code: 'A9_SCOPE_STALE', message: '工作区查看目标已变化，请刷新后重试。' } };
          return { ok: true, attachment: { id: `att-${stageCalls.length}`, name } };
        };
      },
    });
    vm.runInNewContext(`${scopeSource};${stagingSource};this.stageComposerFiles = stageComposerFiles;`, context);
    return { run: () => context.stageComposerFiles(files(context), false), stageCalls, added, context };
  }
  const file = (name: string, bytes: number[], during?: () => Promise<void>) => ({
    name, size: bytes.length, type: 'text/plain',
    arrayBuffer: async () => { if (during) await during(); return new Uint8Array(bytes).buffer; },
  });

  it('keeps what finished before the switch, and the host refuses the rest instead of staging it anywhere else', async () => {
    const h = harness((context) => [
      file('甲.txt', [1]),
      // 读第二个文件时切到另一个工作区的对话。
      file('说明.txt', [1, 2, 3], async () => {
        context.state.snapshot = { scope: { workspaceId: 'w2', conversationId: 'c9' } };
        context.state.activeConversationId = 'c9';
        await flush();
      }),
      file('数据.csv', [4, 5]),
    ]);
    await h.run();
    // 每次暂存都按原对话发出，没有一次落到 w2。
    expect(h.stageCalls).toEqual([['w1', '甲.txt', 1, 'ok'], ['w1', '说明.txt', 3, 'A9_SCOPE_STALE'], ['w1', '数据.csv', 2, 'A9_SCOPE_STALE']]);
    expect(h.stageCalls.some(call => call[0] === 'w2')).toBe(false);
    // 宿主已接受的仍在原对话（超出部分也按原对话释放）；之后的列为“未添加”。
    expect(h.added).toEqual([['c1', ['att-1'], [{ name: '说明.txt', code: 'A9_ATTACHMENT_SWITCHED' }, { name: '数据.csv', code: 'A9_ATTACHMENT_SWITCHED' }],
      { workspaceId: 'w1', conversationId: 'c1' }]]);
    expect(notes(h.added[0][2])).toBe('切换对话时还在添加的文件未添加：说明.txt、数据.csv');
    expect(h.context.state.attachmentBusy).toBe(0);
  });

  it('round 2: the boundary is the host accepting the file, so one already read but still in flight is refused too', async () => {
    const h = harness((_context) => [file('甲.txt', [1]), file('乙.txt', [1, 2])], async (context, name) => {
      // 乙.txt 已经读完、暂存请求已发出，宿主处理之前切到另一个对话。
      if (name !== '乙.txt') return;
      context.state.snapshot = { scope: { workspaceId: 'w1', conversationId: 'c2' } };
      context.state.activeConversationId = 'c2';
      await flush();
    });
    await h.run();
    expect(h.stageCalls).toEqual([['w1', '甲.txt', 1, 'ok'], ['w1', '乙.txt', 2, 'A9_SCOPE_STALE']]);
    expect(h.added).toEqual([['c1', ['att-1'], [{ name: '乙.txt', code: 'A9_ATTACHMENT_SWITCHED' }], { workspaceId: 'w1', conversationId: 'c1' }]]);
    expect(notes(h.added[0][2])).toBe('切换对话时还在添加的文件未添加：乙.txt');
  });

  it('keeps the host reason when the scope went stale without a switch, and lists other refusals after the switched ones', async () => {
    const h = harness((context) => [file('a.txt', [1], async () => { context.state.snapshot = { scope: { workspaceId: 'w1', conversationId: 'c1x' } }; })]);
    await h.run();
    expect(h.added).toEqual([['c1', [], [{ name: 'a.txt', code: 'A9_SCOPE_STALE', message: '工作区查看目标已变化，请刷新后重试。' }], { workspaceId: 'w1', conversationId: 'c1' }]]);
    expect(notes(h.added[0][2])).toBe('未添加：a.txt（工作区查看目标已变化，请刷新后重试。）');
    expect(notes([{ name: '说明.txt', code: 'A9_ATTACHMENT_SWITCHED' }, { name: '大.zip', code: 'A9_ATTACHMENT_LIMIT' }]))
      .toBe('切换对话时还在添加的文件未添加：说明.txt；未添加：大.zip（每条消息最多 10 个附件）');
  });
});

describe('A9-83 round 2: staging is released with the attachment\'s own scope, and a failed release is retried', () => {
  const constants = slice('  // 宿主没有确认释放的暂存：', '  function pendingAttachments(');
  const releaseSource = slice('  /** 当前视图的工作区与对话', '  function removeComposerAttachment(');
  const W1C1 = { workspaceId: 'w1', conversationId: 'c1' };

  function harness(host: (scope: any, id: string) => any) {
    const calls: any[] = [];
    const warnings: any[] = [];
    const context: any = {
      state: { snapshot: null },
      console: { warn: (...args: any[]) => warnings.push(args) },
      Map, Promise,
      api: { a9: { forScope: (scope: any) => ({ discardAttachment: async (id: string) => { calls.push([id, { ...scope }]); return host(scope, id); } }) } },
    };
    vm.runInNewContext(`${constants};${releaseSource};this.discard = discardStagedAttachment; this.retry = retryUnreleasedAttachments;
      this.pending = () => [...unreleasedAttachments.keys()]; this.scope = currentAttachmentScope;`, context);
    return { context, calls, warnings };
  }

  it('sends the release with the given scope, not the scope on screen', async () => {
    const h = harness(() => ({ ok: true, removed: true }));
    h.context.state.snapshot = { scope: { workspaceId: 'w2', conversationId: 'c9' } };
    h.context.discard('id-1', W1C1);
    await flush();
    expect(h.calls).toEqual([['id-1', W1C1]]);
    expect(h.context.pending()).toEqual([]);
    expect(h.context.scope()).toEqual({ workspaceId: 'w2', conversationId: 'c9' });
    h.context.state.snapshot = null;
    expect(h.context.scope()).toBeNull();
  });

  it('keeps a refused or failed release and retries it when that conversation is on screen again, at most five times', async () => {
    let answer: any = { ok: false, error: { code: 'A9_SCOPE_STALE' } };
    const h = harness(() => (answer instanceof Error ? Promise.reject(answer) : answer));
    h.context.discard('id-1', W1C1);
    await flush();
    expect(h.context.pending()).toEqual(['id-1']);
    expect(h.warnings).toEqual([['A9_ATTACHMENT_DISCARD_FAILED', 'A9_SCOPE_STALE']]);
    // 另一个对话的快照不触发；回到原对话时再试。
    h.context.retry({ workspaceId: 'w1', conversationId: 'c2' });
    await flush();
    expect(h.calls).toHaveLength(1);
    answer = Object.assign(new Error('closing'), { code: 'A9_RUNTIME_UNAVAILABLE' });
    h.context.retry(W1C1);
    await flush();
    expect(h.calls).toEqual([['id-1', W1C1], ['id-1', W1C1]]);
    expect(h.context.pending()).toEqual(['id-1']);
    answer = { ok: true, removed: true };
    h.context.retry(W1C1);
    await flush();
    expect(h.calls).toHaveLength(3);
    expect(h.context.pending()).toEqual([]);

    const stuck = harness(() => ({ ok: false, error: { code: 'A9_ATTACHMENT_UNAVAILABLE' } }));
    stuck.context.discard('id-2', W1C1);
    for (let i = 0; i < 8; i += 1) { await flush(); stuck.context.retry(W1C1); }
    await flush();
    expect(stuck.calls).toHaveLength(5);
    expect(stuck.context.pending()).toEqual([]);
  });

  it('retries on every rendered snapshot, and removing a chip uses the conversation on screen', () => {
    const render = slice('  function renderSnapshot(snapshot) {', '    if (state.renderedConversationId !== state.activeConversationId) {');
    expect(render).toContain('    retryUnreleasedAttachments(snapshot.scope);');
    const remove = slice('  function removeComposerAttachment(conversationId, id) {', '  async function withAttachmentBusy(');
    expect(remove).toContain('discardStagedAttachment(id, currentAttachmentScope());');
    const choose = slice('  async function chooseComposerAttachments() {', '  function pad2(');
    expect(choose.indexOf('const scope = currentAttachmentScope();')).toBeLessThan(choose.indexOf('await a9.chooseAttachments()'));
    expect(choose).toContain('(response.rejected || []).slice(), scope);');
  });

  it('a release without any scope is reported, never silently dropped', async () => {
    const h = harness(() => ({ ok: true }));
    h.context.discard('id-1', null);
    await flush();
    expect(h.calls).toEqual([]);
    expect(h.warnings).toEqual([['A9_ATTACHMENT_DISCARD_FAILED', 'A9_SCOPE_REQUIRED']]);
  });
});

describe('A9-83 review: a send refused before the attachments were saved gives back the text too', () => {
  const submitSource = slice('  async function submitPrompt(', '  /**\n   * 任务结束后把焦点交还输入框');
  const restoreSource = slice('  function rejectedText(', '  /**\n   * 释放暂存一律');
  const W1C1 = { workspaceId: 'w1', conversationId: 'c1' };

  function harness(response: any, during?: (context: any, nodes: Record<string, any>) => void, original: any[] = [{ id: 'att-1', name: '截图.png' }]) {
    const attachments = original;
    const discarded: any[] = [];
    const notes: string[] = [];
    const nodes: Record<string, any> = { 'task-prompt': { value: '  请按附件里的格式整理  ', maxLength: 128000 } };
    const drafts: string[] = [];
    const submitted: any[] = [];
    const context: any = {
      state: {
        browse: null, defaultConversationPending: false, activeConversationId: 'c1', snapshotGeneration: 1,
        snapshot: { scope: { ...W1C1 }, provider: { composerMaxChars: 128000 } }, attachments: new Map([['c1', attachments]]),
        localRequest: null, inspectorLoadedFor: {},
      },
      el: (id: string) => (id === 'a9-tool-scenario' ? null : (nodes[id] = nodes[id] || { value: '' })),
      browseBlocked: () => false,
      submitDefaultPrompt: async () => null,
      pendingAttachments: (conversationId: string) => context.state.attachments.get(conversationId) || [],
      canSubmit: () => true,
      setFieldError: () => {}, clearGlobalError: () => {}, setAttachmentNote: (message: string) => { if (message) notes.push(message); }, resizeComposer: () => {},
      ATTACHMENT_LIMIT: 10, ATTACHMENT_REJECT_LABELS: { A9_ATTACHMENT_LIMIT: '每条消息最多 10 个附件' },
      discardStagedAttachment: (id: string, scope: any) => { discarded.push([id, scope]); },
      renderConversation: () => {}, setTaskState: () => {}, syncComposer: () => {},
      startLiveTracking: () => {}, stopLiveTracking: () => {}, beginSnapshotPolling: () => async () => {},
      errorMessage: (value: any, fallback: string) => value?.error?.message || fallback,
      showGlobalError: () => {}, openDrawer: () => {},
      refreshSnapshot: async () => {}, loadConversationEvents: async () => {},
      autoLoadInspector: () => {}, currentInspectorTab: () => 'files', restoreComposerFocus: () => {},
      saveDraftNow: async () => { drafts.push(nodes['task-prompt'].value); return { ok: true }; },
      a9: {
        submitTurn: async (...args: any[]) => {
          submitted.push(args);
          expect(nodes['task-prompt'].value).toBe('');
          if (during) during(context, nodes);
          return response;
        },
      },
    };
    vm.runInNewContext(`${restoreSource};${submitSource};this.send = submitPrompt;this.addStagedAttachments = addStagedAttachments;`, context);
    return { send: () => context.send(), context, nodes, drafts, submitted, discarded, notes };
  }
  const chips = (context: any) => (context.state.attachments.get('c1') || []).map((item: any) => item.id);
  const tooLong = { ok: false, attachmentsKept: true, error: { code: 'A9_PROMPT_TOO_LONG', message: '输入加上附件清单超过当前上限' } };

  it('puts the text back with the attachment chips and saves it as the draft', async () => {
    const h = harness(tooLong);
    await h.send();
    expect(h.submitted).toEqual([['请按附件里的格式整理', undefined, ['att-1']]]);
    expect(h.nodes['task-prompt'].value).toBe('请按附件里的格式整理');
    expect(h.context.state.attachments.get('c1')).toEqual([{ id: 'att-1', name: '截图.png' }]);
    expect(h.drafts).toEqual(['请按附件里的格式整理']);
  });

  it('does not overwrite new typing or another conversation, but still keeps the chips', async () => {
    const typed = harness(tooLong, (_context, nodes) => { nodes['task-prompt'].value = '先问另一件事'; });
    await typed.send();
    expect(typed.nodes['task-prompt'].value).toBe('先问另一件事');
    expect(typed.drafts).toEqual([]);
    expect(typed.context.state.attachments.get('c1')).toHaveLength(1);

    const switched = harness(tooLong, (context) => { context.state.activeConversationId = 'c2'; });
    await switched.send();
    expect(switched.nodes['task-prompt'].value).toBe('');
    expect(switched.drafts).toEqual([]);
    expect(switched.context.state.attachments.get('c1')).toHaveLength(1);
  });

  it('12-09 P3: puts the original attachments back first and keeps ones added while waiting after them', async () => {
    const h = harness(tooLong, (context) => { context.state.attachments.set('c1', [{ id: 'new-1', name: '补充.xlsx' }]); },
      [{ id: 'att-1', name: '截图.png' }, { id: 'att-2', name: '需求.docx' }]);
    await h.send();
    expect(chips(h.context)).toEqual(['att-1', 'att-2', 'new-1']);
    expect(h.discarded).toEqual([]);
    expect(h.notes).toEqual([]);
    expect(h.nodes['task-prompt'].value).toBe('请按附件里的格式整理');
  });

  it('12-09 P3: drops only the newly added files beyond ten, releases their staging and lists them as not added', async () => {
    const original = Array.from({ length: 9 }, (_v, i) => ({ id: `att-${i + 1}`, name: `原${i + 1}.txt` }));
    const h = harness(tooLong, (context) => {
      context.state.attachments.set('c1', [{ id: 'new-1', name: '新1.txt' }, { id: 'new-2', name: '新2.txt' }, { id: 'new-3', name: '新3.txt' }]);
    }, original);
    await h.send();
    expect(chips(h.context)).toEqual([...original.map(item => item.id), 'new-1']);
    expect(h.discarded).toEqual([['new-2', W1C1], ['new-3', W1C1]]);
    expect(h.notes).toEqual(['未添加：新2.txt（每条消息最多 10 个附件）；新3.txt（每条消息最多 10 个附件）']);

    // 已切到别的对话：照样合并并释放超出的暂存，但提示不显示在别的对话里。
    const switched = harness(tooLong, (context) => {
      context.state.attachments.set('c1', [{ id: 'new-1', name: '新1.txt' }, { id: 'new-2', name: '新2.txt' }]);
      context.state.activeConversationId = 'c2';
    }, original);
    await switched.send();
    expect(chips(switched.context)).toEqual([...original.map(item => item.id), 'new-1']);
    expect(switched.discarded).toEqual([['new-2', W1C1]]);
    expect(switched.notes).toEqual([]);
  });

  it('round 2: releases the extra staging with the scope of the send even after switching to a conversation with no workspace yet', async () => {
    const original = Array.from({ length: 10 }, (_v, i) => ({ id: `att-${i + 1}`, name: `原${i + 1}.txt` }));
    const h = harness(tooLong, (context) => {
      context.state.attachments.set('c1', [{ id: 'new-11', name: '第11个.txt' }]);
      // 等待期间点了“不选目录，直接开始”：界面没有工作区，快照为空。
      context.state.snapshot = null;
      context.state.activeConversationId = null;
    }, original);
    await h.send();
    expect(chips(h.context)).toEqual(original.map(item => item.id));
    expect(h.discarded).toEqual([['new-11', W1C1]]);
  });

  it('round 2: files picked or pasted beyond ten are released with the scope they were added in', () => {
    const h = harness(tooLong);
    h.context.state.snapshot = null;
    h.context.state.attachments.set('c1', Array.from({ length: 9 }, (_v, i) => ({ id: `att-${i + 1}`, name: `原${i + 1}.txt` })));
    h.context.addStagedAttachments('c1', [{ id: 'new-1', name: '新1.txt' }, { id: 'new-2', name: '新2.txt' }], [], W1C1);
    expect(chips(h.context)).toHaveLength(10);
    expect(h.discarded).toEqual([['new-2', W1C1]]);
  });

  it('gives nothing back once the host has saved the attachments', async () => {
    const h = harness({ ok: false, error: { code: 'A9_TURN_FAILED', message: '模型调用失败' } });
    await h.send();
    expect(h.nodes['task-prompt'].value).toBe('');
    expect(h.context.state.attachments.has('c1')).toBe(false);
    expect(h.drafts).toEqual([]);
  });
});
