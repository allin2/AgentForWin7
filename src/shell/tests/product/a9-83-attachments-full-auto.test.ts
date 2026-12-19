/// <reference path="./better-sqlite3.d.ts" />
/**
 * A9-83：输入框附件（ADR-0407）与完全访问（ADR-0408；ADR-0410 改为三选一、按工作区保存）的宿主、IPC、Runtime 与渲染侧单测。
 * 完全访问的设置文件、作用范围、保存顺序与对话框见 a9-83-permission-modes.test.ts；
 * Core 的策略与 Loop 行为见 src/core/tests/a9-83-full-auto.test.ts。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import Database from 'better-sqlite3';

const attachmentsModule = require('../../product/a9-attachments');
const { createA9ProductRequestHandler, A9_ACTIONS, A9_IPC_SCHEMA_VERSION } = require('../../product/a9-product-ipc');
const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const cardRenderers = require('../../product/renderer/a9-card-renderers');
const composerController = require('../../product/renderer/a9-composer-controller');

const {
  ATTACHMENT_DIR, NOTE_HEADER, MAX_ATTACHMENT_BYTES, createAttachmentStore, materializeAttachments,
  composeAttachmentPrompt, sanitizeAttachmentName, attachmentKind,
} = attachmentsModule;

const WORKSPACE_A = 'a'.repeat(64);
const WORKSPACE_B = 'b'.repeat(64);
const SCOPE = { workspaceId: WORKSPACE_A, conversationId: 'conv-1' };
const DAY = new Date(2026, 11, 8, 10, 0, 0).getTime();

const temps: string[] = [];
function tempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
afterAll(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });

function bytes(text: string) { return new Uint8Array(Buffer.from(text, 'utf8')); }
function code(fn: () => unknown) {
  try { fn(); } catch (error: any) { return error.code; }
  return 'NO_ERROR';
}

describe('A9-83 attachment names and kinds', () => {
  it('keeps only the file name, replaces Windows-reserved characters and avoids device names', () => {
    expect(sanitizeAttachmentName('C:\\Users\\张三\\报表.xlsx')).toBe('报表.xlsx');
    expect(sanitizeAttachmentName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeAttachmentName('a<b>:c"d|e?f*.txt')).toBe('a_b__c_d_e_f_.txt');
    expect(sanitizeAttachmentName('CON.txt')).toBe('_CON.txt');
    expect(sanitizeAttachmentName('name. . ')).toBe('name');
    expect(code(() => sanitizeAttachmentName('..'))).toBe('A9_ATTACHMENT_NAME_INVALID');
    expect(code(() => sanitizeAttachmentName('\u0001\u0002'))).toBe('A9_ATTACHMENT_NAME_INVALID');
  });

  it('shortens long names to 120 characters and keeps the extension', () => {
    const name = sanitizeAttachmentName(`${'长'.repeat(200)}.docx`);
    expect(Array.from(name)).toHaveLength(120);
    expect(name.endsWith('.docx')).toBe(true);
  });

  it('classifies common office, image and code files', () => {
    expect(attachmentKind('a.PNG')).toBe('image');
    expect(attachmentKind('a.xlsx')).toBe('table');
    expect(attachmentKind('a.pdf')).toBe('pdf');
    expect(attachmentKind('a.py')).toBe('code');
    expect(attachmentKind('a.bin')).toBe('file');
  });
});

describe('A9-83 attachment staging store', () => {
  function store() {
    const root = tempDir('a9-83-staging-');
    return { root, stagingRoot: path.join(root, 'staging'), store: createAttachmentStore({ stagingRoot: path.join(root, 'staging') }) };
  }

  it('rejects executables, installers and shortcuts but accepts scripts and source code', () => {
    const { store: s } = store();
    for (const name of ['setup.exe', 'x.DLL', 'pkg.msi', 'link.lnk', 'screen.scr', 'old.com']) {
      expect(code(() => s.stageBytes(name, bytes('x'), WORKSPACE_A))).toBe('A9_ATTACHMENT_TYPE_BLOCKED');
    }
    for (const name of ['run.py', 'build.bat', 'deploy.ps1', 'main.js']) {
      expect(s.stageBytes(name, bytes('print(1)'), WORKSPACE_A)).toMatchObject({ name, kind: 'code' });
    }
    expect(s.size()).toBe(4);
  });

  it('rejects empty and oversized content and non-binary payloads', () => {
    const { store: s } = store();
    expect(code(() => s.stageBytes('a.txt', new Uint8Array(0), WORKSPACE_A))).toBe('A9_ATTACHMENT_EMPTY');
    expect(code(() => s.stageBytes('a.txt', new Uint8Array(MAX_ATTACHMENT_BYTES + 1), WORKSPACE_A))).toBe('A9_ATTACHMENT_TOO_LARGE');
    expect(code(() => s.stageBytes('a.txt', 'text' as any, WORKSPACE_A))).toBe('A9_PAYLOAD_INVALID');
    expect(s.stageBytes('a.txt', new Uint8Array(MAX_ATTACHMENT_BYTES), WORKSPACE_A).bytes).toBe(MAX_ATTACHMENT_BYTES);
  });

  it('stages only regular files from the picker, never folders or links', () => {
    const { root, store: s } = store();
    const file = path.join(root, '数据.csv');
    fs.writeFileSync(file, 'a,b\n1,2\n');
    const folder = path.join(root, 'folder');
    fs.mkdirSync(folder);
    const link = path.join(root, 'link.csv');
    fs.symlinkSync(file, link);
    expect(s.stagePath(file, WORKSPACE_A)).toMatchObject({ name: '数据.csv', kind: 'table', bytes: 8 });
    expect(code(() => s.stagePath(folder, WORKSPACE_A))).toBe('A9_ATTACHMENT_NOT_FILE');
    expect(code(() => s.stagePath(link, WORKSPACE_A))).toBe('A9_ATTACHMENT_NOT_FILE');
    expect(code(() => s.stagePath('relative.txt', WORKSPACE_A))).toBe('A9_ATTACHMENT_NOT_FILE');
  });

  it('take returns entries only for the workspace they were added in and leaves staging untouched on mismatch', () => {
    const { store: s } = store();
    const one = s.stageBytes('one.txt', bytes('1'), WORKSPACE_A);
    const two = s.stageBytes('two.txt', bytes('2'), WORKSPACE_A);
    expect(code(() => s.take([one.id, two.id], WORKSPACE_B))).toBe('A9_ATTACHMENT_SCOPE_MISMATCH');
    expect(code(() => s.take([one.id, 'f'.repeat(32)], WORKSPACE_A))).toBe('A9_ATTACHMENT_EXPIRED');
    expect(code(() => s.take([one.id, one.id], WORKSPACE_A))).toBe('A9_PAYLOAD_INVALID');
    expect(s.size()).toBe(2);
    const entries = s.take([one.id, two.id], WORKSPACE_A);
    expect(entries.map((entry: any) => entry.name)).toEqual(['one.txt', 'two.txt']);
    s.release([one.id, two.id]);
    expect(s.size()).toBe(0);
    expect(fs.existsSync(entries[0].file)).toBe(false);
  });

  it('discard removes one staged file and reset clears everything left from an earlier run', () => {
    const { stagingRoot, store: s } = store();
    const one = s.stageBytes('one.txt', bytes('1'), WORKSPACE_A);
    s.stageBytes('two.txt', bytes('2'), WORKSPACE_A);
    expect(s.discard(one.id)).toBe(true);
    expect(s.discard(one.id)).toBe(false);
    expect(s.size()).toBe(1);
    s.reset();
    expect(s.size()).toBe(0);
    expect(fs.existsSync(stagingRoot)).toBe(false);
  });
});

describe('A9-83 saving attachments into the workspace', () => {
  function staged(names: Record<string, string>) {
    const root = tempDir('a9-83-save-');
    const workspace = path.join(root, '工作区');
    fs.mkdirSync(workspace);
    const s = createAttachmentStore({ stagingRoot: path.join(root, 'staging') });
    const ids = Object.entries(names).map(([name, text]) => s.stageBytes(name, bytes(text), WORKSPACE_A).id);
    return { root, workspace, entries: s.take(ids, WORKSPACE_A) };
  }

  it('copies into 附件/<date>/, never overwrites and numbers duplicates', () => {
    const { workspace, entries } = staged({ '报表.xlsx': 'new', 'shot.png': 'png', 'photo.JPG': 'jpg', 'anim.gif': 'gif' });
    const target = path.join(workspace, ATTACHMENT_DIR, '2026-12-08');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, '报表.xlsx'), 'existing');
    const saved = materializeAttachments(workspace, entries, { now: DAY });
    expect(saved.map((item: any) => item.path)).toEqual([
      '附件/2026-12-08/报表 (2).xlsx', '附件/2026-12-08/shot.png', '附件/2026-12-08/photo.JPG', '附件/2026-12-08/anim.gif']);
    expect(fs.readFileSync(path.join(target, '报表.xlsx'), 'utf8')).toBe('existing');
    expect(fs.readFileSync(path.join(target, '报表 (2).xlsx'), 'utf8')).toBe('new');
    // 只有 PNG/JPEG 交给模型直接看（与 read_image 一致）。
    expect(saved.map((item: any) => item.modelImage)).toEqual([false, true, true, false]);
  });

  it('refuses a linked 附件 folder that would write outside the workspace', () => {
    const { root, workspace, entries } = staged({ 'a.txt': 'a' });
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(workspace, ATTACHMENT_DIR), 'dir');
    expect(code(() => materializeAttachments(workspace, entries, { now: DAY }))).toBe('A9_ATTACHMENT_TARGET_UNSAFE');
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('refuses a linked date folder and a plain file named 附件', () => {
    const first = staged({ 'a.txt': 'a' });
    const outside = path.join(first.root, 'outside');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(first.workspace, ATTACHMENT_DIR));
    fs.symlinkSync(outside, path.join(first.workspace, ATTACHMENT_DIR, '2026-12-08'), 'dir');
    expect(code(() => materializeAttachments(first.workspace, first.entries, { now: DAY }))).toBe('A9_ATTACHMENT_TARGET_UNSAFE');
    expect(fs.readdirSync(outside)).toEqual([]);
    const second = staged({ 'a.txt': 'a' });
    fs.writeFileSync(path.join(second.workspace, ATTACHMENT_DIR), 'not a folder');
    expect(code(() => materializeAttachments(second.workspace, second.entries, { now: DAY }))).toBe('A9_ATTACHMENT_TARGET_UNSAFE');
  });

  it('rolls back files already copied when a later one fails', () => {
    const { workspace, entries } = staged({ 'first.txt': '1', 'second.txt': '2' });
    fs.rmSync(entries[1].file);
    expect(code(() => materializeAttachments(workspace, entries, { now: DAY }))).toBe('ENOENT');
    expect(fs.readdirSync(path.join(workspace, ATTACHMENT_DIR, '2026-12-08'))).toEqual([]);
  });

  it('stops before exceeding the Windows path limit', () => {
    const { workspace, entries } = staged({ [`${'n'.repeat(110)}.txt`]: 'x' });
    const deep = path.join(workspace, 'd'.repeat(120));
    fs.mkdirSync(deep);
    expect(code(() => materializeAttachments(deep, entries, { now: DAY, platform: 'win32' }))).toBe('A9_ATTACHMENT_PATH_TOO_LONG');
  });
});

describe('A9-83 attachment note in the request text', () => {
  const items = [
    { path: '附件/2026-12-08/报表 (2).xlsx', kind: 'table', bytes: 12345 },
    { path: '附件/2026-12-08/截图（一）.png', kind: 'image', bytes: 900 },
    { path: '附件/2026-12-08/说明.pdf', kind: 'pdf', bytes: 3 * 1024 * 1024 },
  ];

  it('appends a fixed-format list after the text, or uses the list alone', () => {
    expect(composeAttachmentPrompt('  看看这些  ', items)).toBe([
      '看看这些', '', NOTE_HEADER,
      '- 附件/2026-12-08/报表 (2).xlsx（表格，12.1 KB）',
      '- 附件/2026-12-08/截图（一）.png（图片，900 B）',
      '- 附件/2026-12-08/说明.pdf（PDF，3.0 MB）',
    ].join('\n'));
    expect(composeAttachmentPrompt('', items.slice(0, 1)).startsWith(NOTE_HEADER)).toBe(true);
  });

  it('the renderer parses exactly what the host writes', () => {
    expect(cardRenderers.ATTACHMENT_NOTE_HEADER).toBe(NOTE_HEADER);
    const parsed = cardRenderers.splitAttachmentNote(composeAttachmentPrompt('看看这些', items));
    expect(parsed.text).toBe('看看这些');
    expect(parsed.attachments.map((item: any) => [item.name, item.kind, item.size])).toEqual([
      ['报表 (2).xlsx', 'table', '12.1 KB'], ['截图（一）.png', 'image', '900 B'], ['说明.pdf', 'pdf', '3.0 MB']]);
    expect(cardRenderers.splitAttachmentNote(composeAttachmentPrompt('', items)).text).toBe('');
  });

  it('shows text that only looks like a note as plain text', () => {
    for (const prompt of [
      `请解释\n\n${NOTE_HEADER}\n- 别处/2026-12-08/a.txt（文档，1 B）`,
      `请解释\n\n${NOTE_HEADER}\n- 附件/2026-12-08/a.txt（文档，1 B）\n多出来的一行`,
      `请解释\n\n${NOTE_HEADER}`,
      `请解释 ${NOTE_HEADER}\n- 附件/2026-12-08/a.txt（文档，1 B）`,
    ]) {
      expect(cardRenderers.splitAttachmentNote(prompt)).toEqual({ text: prompt, attachments: [] });
    }
  });
});

describe('A9-83 IPC boundary', () => {
  function harness(runtimeOverrides: any = {}) {
    const root = tempDir('a9-83-ipc-');
    const store = createAttachmentStore({ stagingRoot: path.join(root, 'staging') });
    const submits: any[] = [];
    const runtime = {
      getSnapshot: () => ({ activeConversationId: 'conv-1' }),
      async submitTurn(prompt: string, options: any) {
        submits.push({ prompt, options });
        return runtimeOverrides.submitTurn ? runtimeOverrides.submitTurn(prompt, options) : { ok: true };
      },
    };
    let chosen: any = null;
    const handler = createA9ProductRequestHandler({
      getA9Runtime: () => runtime, isValidRendererSender: () => true,
      getAttachmentStore: () => store,
      chooseAttachmentFiles: async () => chosen,
    });
    const call = (action: string, payload: any, scope: any = SCOPE) =>
      handler({}, { schemaVersion: A9_IPC_SCHEMA_VERSION, action, payload, ...(scope ? { scope } : {}) });
    return { root, store, submits, call, choose(value: any) { chosen = value; } };
  }

  it('validates staged content and discard ids', async () => {
    const h = harness();
    const ok = await h.call(A9_ACTIONS.ATTACHMENT_STAGE, { name: '图.png', data: bytes('png') });
    expect(ok).toMatchObject({ ok: true, attachment: { name: '图.png', kind: 'image', bytes: 3 } });
    expect(ok.attachment).not.toHaveProperty('file');
    for (const payload of [
      { name: 'a.txt', data: Array.from(bytes('x')) }, { name: '', data: bytes('x') }, { name: 'x'.repeat(256), data: bytes('x') },
      { name: 'a.txt', data: bytes('x'), path: '/etc/passwd' },
    ]) {
      expect(await h.call(A9_ACTIONS.ATTACHMENT_STAGE, payload)).toMatchObject({ ok: false, error: { code: 'A9_PAYLOAD_INVALID' } });
    }
    expect(await h.call(A9_ACTIONS.ATTACHMENT_STAGE, { name: 'x.exe', data: bytes('MZ') }))
      .toMatchObject({ ok: false, error: { code: 'A9_ATTACHMENT_TYPE_BLOCKED' } });
    expect(await h.call(A9_ACTIONS.ATTACHMENT_DISCARD, { id: '../x' })).toMatchObject({ ok: false, error: { code: 'A9_PAYLOAD_INVALID' } });
    expect(await h.call(A9_ACTIONS.ATTACHMENT_DISCARD, { id: ok.attachment.id })).toEqual({ ok: true, removed: true });
    expect(h.store.size()).toBe(0);
  });

  it('requires a workspace scope for every attachment action', async () => {
    const h = harness();
    for (const [action, payload] of [
      [A9_ACTIONS.ATTACHMENT_CHOOSE, {}], [A9_ACTIONS.ATTACHMENT_STAGE, { name: 'a.txt', data: bytes('a') }],
      [A9_ACTIONS.ATTACHMENT_DISCARD, { id: 'a'.repeat(32) }],
    ] as const) {
      expect(await h.call(action, payload, null)).toMatchObject({ ok: false, error: { code: 'A9_SCOPE_REQUIRED' } });
    }
    expect(await h.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'x', attachments: ['a'.repeat(32)] }, null))
      .toMatchObject({ ok: false, error: { code: 'A9_SCOPE_REQUIRED' } });
  });

  it('stages picker results one by one and reports refusals without system paths', async () => {
    const h = harness();
    expect(await h.call(A9_ACTIONS.ATTACHMENT_CHOOSE, {})).toEqual({ ok: false, cancelled: true });
    const good = path.join(h.root, '合同.docx');
    fs.writeFileSync(good, 'docx');
    const secretDir = path.join(h.root, 'private-folder');
    h.choose([good, path.join(h.root, 'tool.exe'), path.join(secretDir, 'missing.txt'), h.root]);
    fs.writeFileSync(path.join(h.root, 'tool.exe'), 'MZ');
    const result = await h.call(A9_ACTIONS.ATTACHMENT_CHOOSE, {});
    expect(result.ok).toBe(true);
    expect(result.attachments).toEqual([expect.objectContaining({ name: '合同.docx', kind: 'document' })]);
    expect(result.rejected.map((item: any) => [item.name, item.code])).toEqual([
      ['tool.exe', 'A9_ATTACHMENT_TYPE_BLOCKED'], ['missing.txt', 'A9_ATTACHMENT_UNREADABLE'],
      [path.basename(h.root), 'A9_ATTACHMENT_NOT_FILE']]);
    expect(JSON.stringify(result.rejected)).not.toContain(secretDir);
  });

  it('validates submit ids and releases staging only after the runtime saved the files', async () => {
    const saving = harness({ submitTurn: (_prompt: string, options: any) => { options.onAttachmentsSaved(); return { ok: true }; } });
    const staged = await saving.call(A9_ACTIONS.ATTACHMENT_STAGE, { name: 'a.txt', data: bytes('a') });
    for (const attachments of [[], ['A'.repeat(32)], [staged.attachment.id, staged.attachment.id], Array(11).fill(0).map((_, i) => i.toString(16).padStart(32, '0'))]) {
      expect(await saving.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'x', attachments }))
        .toMatchObject({ ok: false, error: { code: 'A9_PAYLOAD_INVALID' } });
    }
    expect(saving.submits).toHaveLength(0);
    expect(await saving.call(A9_ACTIONS.TURN_SUBMIT, { prompt: '', attachments: [staged.attachment.id], toolScenario: 'office' }))
      .toEqual({ ok: true });
    expect(saving.submits[0].options).toMatchObject({ toolScenario: 'office', attachments: [expect.objectContaining({ name: 'a.txt' })] });
    expect(saving.store.size()).toBe(0);
    expect(await saving.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'again', attachments: [staged.attachment.id] }))
      .toMatchObject({ ok: false, error: { code: 'A9_ATTACHMENT_EXPIRED' } });

    const refusing = harness({ submitTurn: () => ({ ok: false, error: { code: 'A9_TURN_ALREADY_ACTIVE' } }) });
    const kept = await refusing.call(A9_ACTIONS.ATTACHMENT_STAGE, { name: 'b.txt', data: bytes('b') });
    expect(await refusing.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'x', attachments: [kept.attachment.id] }))
      .toEqual({ ok: false, error: { code: 'A9_TURN_ALREADY_ACTIVE' }, attachmentsKept: true });
    expect(refusing.store.size()).toBe(1);
  });

  it('H-02 accepts browser, explicit all, and omitted toolScenario while rejecting invalid values', async () => {
    const h = harness({ submitTurn: () => ({ ok: true }) });
    expect(await h.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'hi', toolScenario: 'browser' })).toEqual({ ok: true });
    expect(await h.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'hi', toolScenario: 'all' })).toEqual({ ok: true });
    expect(await h.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'hi' })).toEqual({ ok: true });
    expect(h.submits.map((s: any) => s.options?.toolScenario)).toEqual(['browser', 'all', undefined]);
    for (const bad of ['', 'unknown', 'BROWSER', 123, null]) {
      expect(await h.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'hi', toolScenario: bad }))
        .toMatchObject({ ok: false, error: { code: 'A9_PAYLOAD_INVALID' } });
    }
    expect(h.submits).toHaveLength(3);
  });

  it('refuses attachments added in another workspace', async () => {
    const h = harness();
    const staged = await h.call(A9_ACTIONS.ATTACHMENT_STAGE, { name: 'a.txt', data: bytes('a') }, { workspaceId: WORKSPACE_B, conversationId: 'conv-1' });
    expect(await h.call(A9_ACTIONS.TURN_SUBMIT, { prompt: 'x', attachments: [staged.attachment.id] }))
      .toMatchObject({ ok: false, error: { code: 'A9_ATTACHMENT_SCOPE_MISMATCH' } });
    expect(h.submits).toHaveLength(0);
  });
});

async function until(check: () => boolean, label = 'CONDITION_TIMEOUT') {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/** 真实 Runtime + SQLite + 本地假模型服务：第一轮回复由 script 决定，之后一律回复 done。 */
async function runtimeFixture(script: (count: number) => any, autoApprove: () => boolean) {
  const root = tempDir('a9-83-runtime-');
  const workspaceRoot = path.join(root, '中文 工作区');
  fs.mkdirSync(workspaceRoot);
  fs.writeFileSync(path.join(workspaceRoot, 'old.log'), 'old', 'utf8');
  const requests: any[] = [];
  const sockets = new Set<any>();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const data = JSON.parse(body);
      const reply = (delta: any, reason = 'stop') => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
      };
      if (data.tools?.[0]?.function?.name === 'probe_test_echo') {
        reply({ tool_calls: [{ index: 0, id: 'probe', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } }] }, 'tool_calls');
        return;
      }
      requests.push(data);
      const scripted = script(requests.length);
      if (scripted) reply(scripted, 'tool_calls');
      else reply({ content: 'done' });
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const databases: any[] = [];
  const runtime = createA9AgentRuntime({ workspaceRoot, dataRoot: path.join(root, 'data'), isAutoApproveEnabled: autoApprove,
    openDatabase: (file: string, options: any) => { const db = new Database(file, options); databases.push(db); return db; } });
  runtime.setMode('full_access');
  const provider = { baseUrl: `http://127.0.0.1:${(server.address() as any).port}`, model: 'fixture' };
  await runtime.configureProvider(provider);
  await runtime.probeProvider();
  const stagingStore = createAttachmentStore({ stagingRoot: path.join(root, 'staging') });
  return {
    root, workspaceRoot, runtime, requests, stagingStore, provider,
    events() {
      const db = new Database(path.join(root, 'data/a9-state.db'), { readonly: true });
      try { return db.prepare('SELECT event_type AS type, payload_json FROM a9_events ORDER BY id').all() as any[]; }
      finally { db.close(); }
    },
    async close() {
      try { await runtime.shutdown(); }
      finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>(resolve => server.close(() => resolve()));
        for (const db of databases) if (db.open) db.close();
      }
    },
  };
}

const deleteCall = { tool_calls: [{ index: 0, id: 'delete-old', function: { name: 'delete', arguments: '{"path":"old.log","permanent":true}' } }] };

describe('A9-83 real runtime: attachments are saved on submit', () => {
  it('writes the files, appends the list to the request and releases staging once', async () => {
    const f = await runtimeFixture(() => null, () => false);
    try {
      const staged = [f.stagingStore.stageBytes('需求.txt', bytes('第一条需求'), WORKSPACE_A), f.stagingStore.stageBytes('截图.png', bytes('png'), WORKSPACE_A)];
      const entries = f.stagingStore.take(staged.map((item: any) => item.id), WORKSPACE_A);
      let released = 0;
      const result = await f.runtime.submitTurn('按附件改', { attachments: entries, onAttachmentsSaved: () => { released += 1; } });
      expect(result.ok).toBe(true);
      expect(released).toBe(1);
      const dates = fs.readdirSync(path.join(f.workspaceRoot, ATTACHMENT_DIR));
      expect(dates).toHaveLength(1);
      expect(fs.readFileSync(path.join(f.workspaceRoot, ATTACHMENT_DIR, dates[0], '需求.txt'), 'utf8')).toBe('第一条需求');
      const userText = f.requests[0].messages.filter((m: any) => m.role === 'user').map((m: any) => (
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
      expect(userText).toContain(`按附件改\n\n${NOTE_HEADER}\n- 附件/${dates[0]}/需求.txt（文档，15 B）`);
      const requestEvent = f.events().find((row: any) => row.type === 'conversation.request');
      expect(cardRenderers.splitAttachmentNote(JSON.parse(requestEvent.payload_json).requestPrompt)).toMatchObject({
        text: '按附件改', attachments: [{ name: '需求.txt' }, { name: '截图.png', kind: 'image' }] });
      // 未开启读图时记录原因，不静默丢弃。
      const started = f.events().find((row: any) => row.type === 'turn_started');
      expect(JSON.parse(started.payload_json).data.attachmentImages).toMatchObject({
        requested: 1, loaded: 0, failed: [{ code: 'A9_IMAGE_INPUT_DISABLED' }] });
    } finally { await f.close(); }
  });

  it('does not write anything in read-only mode and keeps staging for a retry', async () => {
    const f = await runtimeFixture(() => null, () => false);
    try {
      f.runtime.setMode('read_only');
      const staged = f.stagingStore.stageBytes('a.txt', bytes('a'), WORKSPACE_A);
      let released = 0;
      const result = await f.runtime.submitTurn('x', { attachments: f.stagingStore.take([staged.id], WORKSPACE_A), onAttachmentsSaved: () => { released += 1; } });
      expect(result).toMatchObject({ ok: false, error: { code: 'A9_ATTACHMENT_READ_ONLY' } });
      expect(released).toBe(0);
      expect(fs.existsSync(path.join(f.workspaceRoot, ATTACHMENT_DIR))).toBe(false);
      expect(f.requests).toHaveLength(0);
    } finally { await f.close(); }
  });

  it('removes the saved files again when text plus list exceeds the input limit', async () => {
    const f = await runtimeFixture(() => null, () => false);
    try {
      await f.runtime.configureProvider({ ...f.provider, composerMaxChars: 1000 });
      await f.runtime.probeProvider();
      const staged = f.stagingStore.stageBytes('a.txt', bytes('a'), WORKSPACE_A);
      const result = await f.runtime.submitTurn('长'.repeat(990), { attachments: f.stagingStore.take([staged.id], WORKSPACE_A), onAttachmentsSaved: () => undefined });
      expect(result).toMatchObject({ ok: false, error: { code: 'A9_PROMPT_TOO_LONG' } });
      const dir = path.join(f.workspaceRoot, ATTACHMENT_DIR);
      const leftovers = fs.existsSync(dir) ? fs.readdirSync(dir).flatMap(date => fs.readdirSync(path.join(dir, date))) : [];
      expect(leftovers).toEqual([]);
      expect(f.requests).toHaveLength(0);
    } finally { await f.close(); }
  });
});

describe('A9-83 real runtime: full access', () => {
  it('reports the switch in the snapshot', async () => {
    let on = false;
    const f = await runtimeFixture(() => null, () => on);
    try {
      expect(f.runtime.getSnapshot().autoApprove).toBe(false);
      on = true;
      expect(f.runtime.getSnapshot().autoApprove).toBe(true);
    } finally { await f.close(); }
  });

  it('runs a permanent delete without waiting and records it as auto-approved', async () => {
    const f = await runtimeFixture(count => (count === 1 ? deleteCall : null), () => true);
    try {
      const result = await f.runtime.submitTurn('清理旧日志');
      expect(result).toMatchObject({ ok: true });
      // 假模型只回复 done、没有核验步骤，所以可能是“已完成（有提醒）”；关键是没有停在等待批准。
      await until(() => ['completed', 'completed_with_warnings'].includes(f.runtime.getSnapshot().agentStatus), 'AUTO_TURN_NOT_COMPLETED');
      expect(f.runtime.getSnapshot().pendingApproval).toBeFalsy();
      expect(fs.existsSync(path.join(f.workspaceRoot, 'old.log'))).toBe(false);
      const approval = f.events().find((row: any) => row.type === 'approval_required');
      expect(JSON.parse(approval.payload_json).data).toMatchObject({ toolName: 'delete', autoApproved: true });
    } finally { await f.close(); }
  });

  it('still waits for approval when the switch is off (negative control)', async () => {
    const f = await runtimeFixture(count => (count === 1 ? deleteCall : null), () => false);
    try {
      await f.runtime.submitTurn('清理旧日志');
      expect(f.runtime.getSnapshot().pendingApproval).toMatchObject({ toolName: 'delete' });
      expect(fs.existsSync(path.join(f.workspaceRoot, 'old.log'))).toBe(true);
    } finally { await f.close(); }
  });
});

describe('A9-83 renderer helpers', () => {
  const ready = { status: 'ready', mode: 'full_access', agentStatus: 'idle', provider: { configured: true, probe: { classification: 'tool_calling' } } };

  it('lets attachments alone be sent but never queued', () => {
    expect(composerController.controls(ready, false, '   ').canSend).toBe(false);
    expect(composerController.controls(ready, false, '   ', 1).canSend).toBe(true);
    expect(composerController.controls(ready, true, 'next', 0).canQueue).toBe(true);
    expect(composerController.controls(ready, true, 'next', 2).canQueue).toBe(false);
    expect(composerController.controls({ ...ready, pendingApproval: {} }, false, '', 1).canSend).toBe(false);
  });

  it('labels auto-approved steps differently from ones that wait', () => {
    const data = { toolName: 'delete', args: { path: 'old.log' } };
    expect(cardRenderers.timelineEntryLabel({ type: 'approval_required', data })).toContain('等待批准');
    expect(cardRenderers.timelineEntryLabel({ type: 'approval_required', data: { ...data, autoApproved: true } })).toContain('已自动批准（完全访问）');
  });
});
