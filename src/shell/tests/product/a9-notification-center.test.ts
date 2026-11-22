const { createA9NotificationCenter, attentionKind, balloonContent, BALLOON_TITLE } = require('../../product/a9-notification-center');

// A9-72 (ADR-0347): one notification entry; toast in the foreground, generic Win7 tray balloon in the background.
describe('A9-72 notification centre', () => {
  let timers: Array<{ fn: () => void; ms: number }>, toasts: any[], trays: any[], opened: number, delivered: any[], diagnostics: any[];
  let foreground: boolean, workspaces: any[], failToast: boolean, failTray: boolean, platform: string;
  const fakeTray = () => {
    const handlers: Record<string, () => void> = {};
    const tray: any = { balloons: [] as any[], destroyed: false, tooltip: '',
      setToolTip(text: string) { tray.tooltip = text; },
      on(name: string, fn: () => void) { handlers[name] = fn; },
      displayBalloon(options: any) { if (failTray) throw new Error('balloon refused'); tray.balloons.push(options); },
      destroy() { tray.destroyed = true; }, fire: (name: string) => handlers[name]() };
    trays.push(tray);
    return tray;
  };
  const make = () => createA9NotificationCenter({
    platform, isForeground: () => foreground,
    sendToRenderer: (message: any) => { if (failToast) throw new Error('window gone'); toasts.push(message); },
    createTray: fakeTray, openDueList: () => { opened += 1; },
    readDirectory: () => workspaces,
    describeWorkspace: (workspacePath: string) => ({ workspaceId: `id-${workspacePath}`, displayName: workspacePath.split('/').pop() }),
    onDelivered: (batch: any[]) => delivered.push(batch.map(item => item.kind)),
    record: (entry: any) => diagnostics.push(entry),
    setTimer: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {}, now: () => Date.parse('2026-11-20T08:00:00.000Z'),
  });
  const flush = () => { const pending = timers.splice(0); pending.forEach(item => item.fn()); };
  const due = (sessionId: string, id = `r-${sessionId}`) => ({ sessionId, workspacePath: '/w/Project 中文', title: `对话 ${sessionId}`,
    reminder: { id, dueAt: '2026-11-20T07:59:00.000Z' } });
  const workspace = (id: string, conversations: any[], opened = true) => ({ workspaceId: id, displayName: id, opened, conversations });
  const pendingConversation = (sessionId: string, attentionKey: string, activity = 'needs_approval') => ({ sessionId, title: `T ${sessionId}`, activity, attentionKey });
  beforeEach(() => { timers = []; toasts = []; trays = []; opened = 0; delivered = []; diagnostics = []; foreground = true; workspaces = []; failToast = false; failTray = false; platform = 'win32'; });

  it('foreground: a due reminder is a non-modal toast with the conversation identity and no balloon', () => {
    const center = make();
    center.notifyDue([due('c1')]);
    expect(toasts).toEqual([]);
    flush();
    expect(toasts).toEqual([{ schemaVersion: 1, type: 'toast', total: 1, items: [expect.objectContaining({
      kind: 'reminder_due', workspaceId: 'id-/w/Project 中文', conversationId: 'c1', reminderId: 'r-c1', title: '对话 c1', workspaceName: 'Project 中文' })] }]);
    expect(trays).toEqual([]);
    expect(delivered).toEqual([['reminder_due']]);
  });

  it('merges everything that arrives together into one notice and one balloon count', () => {
    foreground = false;
    const center = make();
    center.notifyDue([due('c1'), due('c2')]);
    center.notify([{ kind: 'approval', workspaceId: 'w', conversationId: 'c3', attentionKey: 'approval:1', title: 't' }]);
    flush();
    expect(toasts).toHaveLength(1);
    expect(toasts[0].total).toBe(3);
    expect(trays).toHaveLength(1);
    expect(trays[0].balloons).toEqual([{ title: BALLOON_TITLE, content: balloonContent(3), iconType: 'info' }]);
    expect(center.status().merged).toBe(1);
  });

  it('background balloon text is generic: it carries a count and never a title, path, prompt or file name', () => {
    foreground = false;
    const center = make();
    center.notifyDue([due('c1')]);
    flush();
    const balloon = trays[0].balloons[0];
    expect(balloon.content).toBe('有 1 条对话需要你处理，点击查看。');
    expect(JSON.stringify(balloon)).not.toMatch(/Project|对话 c1|\/w\//);
    expect(trays[0].tooltip).toBe('Win7 Coding Agent');
  });

  it('a balloon click opens the due list and destroys the temporary tray; it is also destroyed after 60 s', () => {
    foreground = false;
    const center = make();
    center.notifyDue([due('c1')]);
    flush();
    trays[0].fire('balloon-click');
    expect(opened).toBe(1);
    expect(trays[0].destroyed).toBe(true);
    expect(center.status().trayActive).toBe(false);
    center.notifyDue([due('c2')]); flush();
    const lifetime = timers.find(item => item.ms === 60_000);
    expect(lifetime).toBeDefined();
    lifetime!.fn();
    expect(trays[1].destroyed).toBe(true);
  });

  it('the same reminder id is announced once; a new id after changing the time is announced again', () => {
    const center = make();
    expect(center.notifyDue([due('c1', 'r1')])).toBe(1);
    expect(center.notifyDue([due('c1', 'r1')])).toBe(0);
    flush();
    expect(center.notifyDue([due('c1', 'r2')])).toBe(1);
    expect(center.status().suppressed).toBe(1);
  });

  it('forgetReminder drops a reminder cancelled or woken inside the coalescing window', () => {
    const center = make();
    center.notifyDue([due('c1', 'r1'), due('c2', 'r2')]);
    center.forgetReminder('r1');
    flush();
    expect(toasts[0].items.map((item: any) => item.conversationId)).toEqual(['c2']);
  });

  it('non-Windows fails soft: no tray, no throw, one structured diagnostic, and the queued toast still delivers', () => {
    platform = 'linux'; foreground = false;
    const center = make();
    center.notifyDue([due('c1')]); flush();
    center.notifyDue([due('c2')]); flush();
    expect(trays).toEqual([]);
    expect(diagnostics.filter(item => item.code === 'A9_NOTIFY_BALLOON_UNSUPPORTED')).toEqual([expect.objectContaining({ platform: 'linux' })]);
    expect(toasts).toHaveLength(2);
    expect(delivered).toHaveLength(2);
  });

  it('a tray or toast failure is recorded, destroys the tray, never throws, and the other channel still counts', () => {
    foreground = false; failTray = true;
    const center = make();
    center.notifyDue([due('c1')]);
    expect(() => flush()).not.toThrow();
    expect(diagnostics.map(item => item.code)).toContain('A9_NOTIFY_BALLOON_FAILED');
    expect(trays[0].destroyed).toBe(true);
    expect(toasts).toHaveLength(1);
    expect(delivered).toHaveLength(1);
    failToast = true; foreground = true; delivered = [];
    center.notifyDue([due('c2')]);
    expect(() => flush()).not.toThrow();
    expect(diagnostics.map(item => item.code)).toContain('A9_NOTIFY_TOAST_FAILED');
    expect(delivered).toEqual([]);
  });

  it('review P2-3: a replaced reminder is dropped from the merge window; the new one is not announced from there', () => {
    const center = make();
    center.notifyDue([due('c1', 'old'), due('c2', 'keep')]);
    center.forgetConversationReminders('c1');
    flush();
    expect(toasts[0].items.map((item: any) => item.reminderId)).toEqual(['keep']);
  });

  it('review P2-4: a repeating scan error is recorded once per window and recovery once', () => {
    let fail = true; let at = Date.parse('2026-11-20T08:00:00.000Z');
    const center = createA9NotificationCenter({ platform: 'win32', isForeground: () => true, sendToRenderer() {}, now: () => at,
      readDirectory: () => { if (fail) throw Object.assign(new Error('db'), { code: 'SQLITE_BUSY' }); return []; },
      setTimer: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return 1; }, clearTimer() {}, record: (entry: any) => diagnostics.push(entry) });
    for (let i = 0; i < 30; i += 1) { center.scan(); at += 2000; }
    expect(diagnostics.filter(item => item.code === 'A9_NOTIFY_SCAN_FAILED')).toHaveLength(1);
    at += 60_000; center.scan();
    expect(diagnostics.filter(item => item.code === 'A9_NOTIFY_SCAN_FAILED')).toHaveLength(2);
    fail = false; center.scan(); center.scan();
    expect(diagnostics.filter(item => item.code === 'A9_NOTIFY_SCAN_RECOVERED')).toHaveLength(1);
    fail = true; at += 2000; center.scan();
    expect(diagnostics.filter(item => item.code === 'A9_NOTIFY_SCAN_FAILED')).toHaveLength(3);
  });

  describe('new approvals and questions from the directory scan', () => {
    it('the first scan and a first-seen workspace only set the baseline; a later new item notifies once', () => {
      const center = make();
      workspaces = [workspace('wA', [pendingConversation('old', 'approval:1')])];
      expect(center.scan()).toBe(0);
      workspaces = [workspace('wA', [pendingConversation('old', 'approval:1'), pendingConversation('new', 'approval:2')]),
        workspace('wB', [pendingConversation('b1', 'approval:9')])];
      expect(center.scan()).toBe(1);
      expect(center.scan()).toBe(0);
      flush();
      expect(toasts[0].items).toEqual([expect.objectContaining({ kind: 'approval', conversationId: 'new', workspaceId: 'wA' })]);
    });

    it('a question is reported as a question and a replaced item (new key) notifies again', () => {
      const center = make();
      workspaces = [workspace('wA', [])]; center.scan();
      workspaces = [workspace('wA', [pendingConversation('c', 'question:1', 'needs_input')])];
      center.scan(); flush();
      workspaces = [workspace('wA', [pendingConversation('c', 'question:2', 'needs_input')])];
      center.scan(); flush();
      expect(toasts.map(item => item.items[0].kind)).toEqual(['question', 'question']);
    });

    it('review P1-3: a background question reported by the real directory shape (waiting_input) is a question, not an approval', () => {
      expect(attentionKind({ activity: 'waiting_input' })).toBe('question');
      expect(attentionKind({ activity: 'needs_input' })).toBe('question');
      expect(attentionKind({ activity: 'waiting_approval' })).toBe('approval');
      expect(attentionKind({ activity: 'needs_approval' })).toBe('approval');
      const center = make();
      workspaces = [workspace('wB', [])]; center.scan();
      workspaces = [workspace('wB', [pendingConversation('bg', 'question:7', 'waiting_input')])];
      center.scan(); flush();
      expect(toasts[0].items).toEqual([expect.objectContaining({ kind: 'question', conversationId: 'bg' })]);
      // suppress and scan agree on the kind, so snoozing a background question hides exactly that item.
      workspaces = [workspace('wB', [pendingConversation('bg', 'question:8', 'waiting_input')])];
      expect(center.suppressConversation('bg')).toBe(1);
      expect(center.scan()).toBe(0);
    });

    it('ignores workspaces that are not resident and conversations without a pending item', () => {
      const center = make();
      workspaces = [workspace('wA', [])]; center.scan();
      workspaces = [workspace('wA', [{ sessionId: 'x', title: 't', activity: 'running' }]), workspace('wClosed', [pendingConversation('z', 'approval:1')], false)];
      expect(center.scan()).toBe(0);
    });

    it('snoozing marks what already waits as announced; a different new item still notifies', () => {
      const center = make();
      workspaces = [workspace('wA', [pendingConversation('c', 'approval:1')])]; center.scan();
      workspaces = [workspace('wA', [pendingConversation('c', 'approval:2')])];
      expect(center.suppressConversation('c')).toBe(1);
      expect(center.scan()).toBe(0);
      workspaces = [workspace('wA', [pendingConversation('c', 'approval:3')])];
      expect(center.scan()).toBe(1);
    });

    it('a failing directory read is recorded and never throws; scanning re-arms itself and dispose stops it', () => {
      const center = make();
      workspaces = null as any;
      expect(center.scan()).toBe(0);
      expect(diagnostics.map(item => item.code)).not.toContain('A9_NOTIFY_SCAN_FAILED');
      const broken = createA9NotificationCenter({ platform: 'win32', isForeground: () => true, sendToRenderer() {}, readDirectory: () => { throw new Error('db'); },
        setTimer: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return 1; }, clearTimer() {}, record: (entry: any) => diagnostics.push(entry) });
      expect(broken.scan()).toBe(0);
      expect(diagnostics.map(item => item.code)).toContain('A9_NOTIFY_SCAN_FAILED');
      timers = [];
      center.startScanning(); center.startScanning();
      expect(timers).toHaveLength(1);
      expect(timers[0].ms).toBe(2000);
      center.dispose();
      expect(center.status()).toMatchObject({ buffered: 0, trayActive: false });
    });
  });
});
