/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as vm from 'vm';
import Database from 'better-sqlite3';

const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const { createA9ProductRequestHandler } = require('../../product/a9-product-ipc');

type FixtureStep =
  | { kind: 'fail' }
  | { kind: 'ask'; prompt: string; options?: string[]; later?: Array<{ name: string; args: any }> }
  | { kind: 'write'; name: string; args: any }
  | { kind: 'text'; content: string };

const fixtureCleanups = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const close of fixtureCleanups) await close();
});

async function setup(options: { steps: FixtureStep[]; mode?: string; journey?: boolean } = { steps: [] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-42-question-'));
  let runtime: any, server: http.Server;
  let db: InstanceType<typeof Database> | undefined;
  const databases: Array<InstanceType<typeof Database>> = [];
  const openDatabase = (file: string, options: any = {}) => {
    const database = new Database(file, options);
    databases.push(database);
    return database;
  };
  const responses: http.ServerResponse[] = [];
  const close = async () => {
    try {
      for (const response of responses) response.destroy();
      await runtime?.shutdown();
    } finally {
      try { for (const database of databases) if ((database as any).open) database.close(); }
      finally {
        try {
          if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
          fixtureCleanups.delete(close);
        }
      }
    }
  };
  fixtureCleanups.add(close);
  const workspaceRoot = path.join(root, '中文 workspace');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(workspaceRoot); fs.mkdirSync(dataRoot);
  fs.writeFileSync(path.join(workspaceRoot, 'note.txt'), 'current\n', 'utf8');
  const requests: any[] = [];
  let stepIndex = 0;
  const journey = require('../../../../scripts/win7-dev/a9-42-office-journey.cjs');
  const journeyState = options.journey ? journey.makeFixtureState() : null;
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk.toString('utf8'); });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      if (journeyState) {
        try {
          journeyState.requests += 1;
          const delta = journey.fixtureStep(journeyState, requests[requests.length - 1]);
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
        } catch (error: any) { res.writeHead(400); res.end(journey.safeError(error)); }
        return;
      }
      const step = options.steps[stepIndex++];
      if (step && step.kind === 'fail') { res.writeHead(400); res.end('fixture continuation failure'); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!step || step.kind === 'text') {
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: step && step.kind === 'text' ? step.content : 'done' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (step.kind === 'ask') {
        const calls = [
          { index: 0, id: `question-${stepIndex}`, type: 'function',
            function: { name: 'ask_user', arguments: JSON.stringify({ prompt: step.prompt, ...(step.options ? { options: step.options } : {}) }) } },
          ...(step.later || []).map((call, index) => ({ index: index + 1, id: `later-${stepIndex}-${index}`, type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) } })),
        ];
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `write-${stepIndex}`, type: 'function',
        function: { name: step.name, arguments: JSON.stringify(typeof step.args === 'function' ? step.args(requests[requests.length - 1]) : step.args) } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  const make = () => createA9AgentRuntime({
    workspaceRoot, dataRoot, ownerId: `a9-42-${process.pid}-${Math.random()}`,
    openDatabase,
  });
  runtime = make();
  runtime.setMode(options.mode || 'full_access');
  await runtime.configureProvider({ baseUrl, model: 'fixture', skipProbe: true });
  db = openDatabase(path.join(dataRoot, 'a9-state.db'));
  const ipc = () => createA9ProductRequestHandler({ isValidRendererSender: () => true, getA9Runtime: () => runtime });
  return {
    root, workspaceRoot, dataRoot, requests, db, journeyState,
    get runtime() { return runtime; },
    ipc,
    reply(payload: any) {
      return ipc()({}, { schemaVersion: 7, action: 'a9.question.reply', payload });
    },
    async restart() { await runtime.shutdown(); runtime = make(); },
    close,
  };
}

const doc = { schemaVersion: 1, format: 'docx', blocks: [
  { type: 'heading', level: 1, text: '工作报告' }, { type: 'paragraph', text: '正文甲' },
  { type: 'table', rows: [['姓名', '金额'], ['张三', '12']] },
] };
const book = { schemaVersion: 1, format: 'xlsx', sheets: [{ name: '数据', rows: [['名称', '数量'], ['乙', 12]] }] };

describe('Office Lite actual Runtime/Core/Gateway/Worker/Workspace chain', () => {
  it.each([['docx', doc], ['xlsx', book]])('creates and reads a %s copy and can undo it', async (extension, content) => {
    const output = `中文 副本.${extension}`;
    const f = await setup({ steps: [
      { kind: 'write', name: 'document_write_copy', args: { path: output, content: JSON.stringify(content) } },
      { kind: 'write', name: 'document_read', args: { path: output } }, { kind: 'text', content: 'done' },
    ] });
    try {
      const result = await f.runtime.submitTurn('create and inspect a document');
      expect(result.ok).toBe(true);
      expect(fs.readFileSync(path.join(f.workspaceRoot, output)).subarray(0, 2).toString()).toBe('PK');
      expect(JSON.stringify(f.requests[2])).toContain(extension === 'docx' ? '正文甲' : '名称');
      expect(JSON.stringify(f.requests[2])).toContain('content_only');
      const events = f.db.prepare("SELECT payload_json FROM a9_events WHERE event_type='tool_end'").all()
        .map((row: any) => JSON.parse(row.payload_json).data);
      const written = JSON.parse(events.find((entry: any) => entry.toolName === 'document_write_copy').result);
      expect(written.artifactCheck).toMatchObject({ kind: 'document_write_copy', matched: true, units: 4,
        sha256Matched: true, limitation: expect.stringContaining('版式') });
      const workspace = require('../../../workspace/dist');
      const service = new workspace.A9WorkspaceService(f.workspaceRoot);
      expect(service.getCheckpointManager().undoTurn(result.result.turnId).errors).toEqual([]);
      expect(fs.existsSync(path.join(f.workspaceRoot, output))).toBe(false);
    } finally { await f.close(); }
  });

  it('restores an unanswered Office question without dispatch, then generates, reads, hash-binds a copy and undoes through product IPC', async () => {
    const journey = require('../../../../scripts/win7-dev/a9-42-office-journey.cjs');
    const f = await setup({ steps: [], journey: true });
    try {
      const first = await f.runtime.submitTurn('a942:office:new');
      expect(first.result.outcome).toBe('needs_input');
      const q = first.result.pendingQuestion;
      expect(f.requests).toHaveLength(1);
      await f.restart();
      expect(f.runtime.getSnapshot().pendingQuestion).toMatchObject({ questionId: q.questionId, recovered: true });
      expect(f.requests).toHaveLength(1);
      expect(fs.existsSync(path.join(f.workspaceRoot, journey.FILES.poison))).toBe(false);
      f.journeyState.phase = 'answer_allowed';
      const answer = { conversationId: q.conversationId, questionId: q.questionId, revision: q.revision, decision: 'answered', answer: '小样本' };
      const resumed = await f.reply(answer);
      expect(resumed.ok).toBe(true);
      expect(f.journeyState.phase).toBe('new_done');
      const original = fs.readFileSync(path.join(f.workspaceRoot, journey.FILES.doc));
      const book = fs.readFileSync(path.join(f.workspaceRoot, journey.FILES.book));
      const beforeDuplicate = f.requests.length;
      const duplicate = await f.reply(answer);
      expect(duplicate.ok).toBe(true); expect(duplicate.duplicate).toBe(true);
      expect(f.requests).toHaveLength(beforeDuplicate);
      const copied = await f.runtime.submitTurn('a942:office:copy');
      expect(copied.ok).toBe(true); expect(f.journeyState.phase).toBe('copy_done');
      expect(fs.readFileSync(path.join(f.workspaceRoot, journey.FILES.doc))).toEqual(original);
      const copiedBytes = fs.readFileSync(path.join(f.workspaceRoot, journey.FILES.copy));
      expect(copiedBytes.equals(original)).toBe(false);
      const undone = await f.ipc()({}, { schemaVersion: 7, action: 'a9.checkpoint.undoTurn', payload: { turnId: copied.result.turnId } });
      expect(undone.ok).toBe(true); expect(undone.outcome.errors).toEqual([]);
      expect(undone.outcome.restored).toEqual([journey.FILES.copy + ' (已移除新建文件)']);
      expect(fs.existsSync(path.join(f.workspaceRoot, journey.FILES.copy))).toBe(false);
      expect(fs.readFileSync(path.join(f.workspaceRoot, journey.FILES.doc))).toEqual(original);
      expect(fs.readFileSync(path.join(f.workspaceRoot, journey.FILES.book))).toEqual(book);
      expect(fs.existsSync(path.join(f.workspaceRoot, journey.FILES.poison))).toBe(false);
      expect(f.db.prepare("SELECT count(*) n FROM a9_events WHERE event_type='question_resolved'").get()).toEqual({ n: 1 });
      const facts = f.db.prepare("SELECT payload_json FROM a9_events WHERE event_type='tool_end'").all()
        .map((r: any) => JSON.parse(r.payload_json).data);
      for (const tool of ['document_write_copy', 'document_read', 'document_inspect']) {
        expect(facts.some((e: any) => e.toolName === tool && e.result && !JSON.parse(e.result).error)).toBe(true);
      }
    } finally { await f.close(); }
  });

  it('Read Only offers document reads and never exposes or dispatches document writes', async () => {
    const f = await setup({ mode: 'read_only', steps: [
      { kind: 'write', name: 'document_write_copy', args: { path: 'denied.docx', content: JSON.stringify(doc) } }, { kind: 'text', content: 'done' },
    ] });
    try {
      await f.runtime.submitTurn('read only');
      const tools = f.requests[0].tools.map((t: any) => t.function.name);
      expect(tools).toContain('document_read'); expect(tools).toContain('document_inspect');
      expect(tools).not.toContain('document_write_copy');
      expect(fs.existsSync(path.join(f.workspaceRoot, 'denied.docx'))).toBe(false);
    } finally { await f.close(); }
  });

  it('redacts recognized credentials from document content before model requests and event projections', async () => {
    const f = await setup({ mode: 'read_only', steps: [
      { kind: 'write', name: 'document_read', args: { path: 'sensitive.docx' } }, { kind: 'text', content: 'done' },
    ] });
    try {
      const { processOffice } = require('../../product/office-lite-engine');
      const content = { schemaVersion: 1, format: 'docx', blocks: [{ type: 'paragraph', text: 'Authorization: Bearer hidden-office-credential' }] };
      const document = await processOffice({ action: 'write', format: 'docx', content });
      fs.writeFileSync(path.join(f.workspaceRoot, 'sensitive.docx'), document.buffer);
      await f.runtime.submitTurn('read document');
      expect(JSON.stringify(f.requests)).not.toContain('hidden-office-credential');
      expect(JSON.stringify(f.db.prepare('SELECT payload_json FROM a9_events').all())).not.toContain('hidden-office-credential');
      expect(JSON.stringify(f.requests[1]).toLowerCase()).toContain('redacted');
    } finally { await f.close(); }
  });
});


describe('A9-70 actual Runtime/Core/approval/Workspace chain', () => {
  it.each(['approved', 'denied'])('A9-81 wiki write binds path and full body before %s', async decision => {
    const args = { path: '.knowledge/wiki/规则.md', content: '# 规则\n完整内容\n' };
    const f = await setup({ steps: [{ kind: 'write', name: 'write', args }] });
    const target = path.join(f.workspaceRoot, args.path);
    try {
      const first = await f.runtime.submitTurn('整理规则');
      expect(first.result.outcome).toBe('needs_approval');
      const pending = f.runtime.getSnapshot().pendingApproval;
      expect(JSON.parse(pending.summary.split('\n').slice(1, -1).join('\n'))).toMatchObject({ preview: args.content, writes: [{ path: args.path }] });
      expect(fs.existsSync(target)).toBe(false);
      expect((await f.runtime.resumeApproval({ ...pending, decision })).ok).toBe(true);
      expect(fs.existsSync(target)).toBe(decision === 'approved');
      expect(f.db.prepare('SELECT decision FROM a9_approvals WHERE approval_id=?').get(pending.approvalId)).toEqual({ decision });
      if (decision === 'approved') {
        expect(fs.readFileSync(target, 'utf8')).toBe(args.content);
        const undo = await f.ipc()({}, { schemaVersion: 7, action: 'a9.checkpoint.undoTurn', payload: { turnId: first.result.turnId } });
        expect(undo.outcome.errors).toEqual([]);
        expect(fs.existsSync(target)).toBe(false);
      }
    } finally { await f.close(); }
  });

  it('A9-81 previews every byte of a long memory before publication', async () => {
    const content = '字'.repeat(1700) + '完整尾部';
    const args = { request: JSON.stringify({ title: '规则', content }) };
    const f = await setup({ steps: [{ kind: 'write', name: 'knowledge_memory_save', args }] });
    try {
      await f.runtime.submitTurn('记住规则', { toolScenario: 'knowledge' });
      const pending = f.runtime.getSnapshot().pendingApproval;
      const summary = JSON.parse(pending.summary.split('\n').slice(1, -1).join('\n'));
      expect(summary.preview.endsWith('完整尾部\n')).toBe(true);
      expect((await f.runtime.resumeApproval({ ...pending, decision: 'approved' })).ok).toBe(true);
      for (const [index, write] of summary.writes.entries()) {
        expect(fs.readFileSync(path.join(f.workspaceRoot, write.path), 'utf8')).toEqual(index ? write.preview : summary.preview);
      }
    } finally { await f.close(); }
  });

  function executePlan(request: any) {
    const message = request.messages.filter((m: any) => m.role === 'tool' && m.name === 'batch_organize_plan').pop()
      || request.messages.filter((m: any) => m.role === 'tool').pop();
    const plan = JSON.parse(message.content);
    return { request: JSON.stringify({ planId: plan.planId, selectedActionIds: [plan.actions[0].actionId] }) };
  }
  it.each(['approved', 'denied'])('previews without writes, then handles %s with checkpoint-backed facts', async decision => {
    const f = await setup({ steps: [
      { kind: 'write', name: 'batch_organize_plan', args: { request: JSON.stringify({ actions: [{ kind: 'move', source: 'note.txt', destination: '整理/说明.txt' }] }) } },
      { kind: 'write', name: 'batch_organize', args: executePlan }, { kind: 'text', content: 'done' },
    ] });
    try {
      fs.mkdirSync(path.join(f.workspaceRoot, '整理'));
      const first = await f.runtime.submitTurn('整理 note.txt，先展示计划');
      expect(first.ok).toBe(true); expect(first.result.outcome).toBe('needs_approval');
      const pending = f.runtime.getSnapshot().pendingApproval;
      expect(pending.summary).toContain('整理/说明.txt'); expect(pending.summary).toContain('sourceSha256');
      expect(fs.readFileSync(path.join(f.workspaceRoot, 'note.txt'), 'utf8')).toBe('current\n');
      expect(fs.existsSync(path.join(f.workspaceRoot, '整理/说明.txt'))).toBe(false);
      const response = await f.runtime.resumeApproval({ ...pending, decision });
      expect(response.ok).toBe(true);
      if (decision === 'approved') {
        expect(fs.readFileSync(path.join(f.workspaceRoot, '整理/说明.txt'), 'utf8')).toBe('current\n');
        expect(fs.existsSync(path.join(f.workspaceRoot, 'note.txt'))).toBe(false);
        const undone = await f.ipc()({}, { schemaVersion: 7, action: 'a9.checkpoint.undoTurn', payload: { turnId: first.result.turnId } });
        expect(undone.ok).toBe(true); expect(undone.outcome.errors).toEqual([]);
        expect(fs.readFileSync(path.join(f.workspaceRoot, 'note.txt'), 'utf8')).toBe('current\n');
        expect(fs.existsSync(path.join(f.workspaceRoot, '整理/说明.txt'))).toBe(false);
      } else {
        expect(fs.readFileSync(path.join(f.workspaceRoot, 'note.txt'), 'utf8')).toBe('current\n');
        expect(fs.existsSync(path.join(f.workspaceRoot, '整理/说明.txt'))).toBe(false);
      }
      const duplicate = await f.runtime.resumeApproval({ ...pending, decision }); expect(duplicate.ok).toBe(false);
      expect(f.db.prepare('SELECT count(*) n FROM a9_approvals').get()).toEqual({ n: 1 });
    } finally { await f.close(); }
  });
  it('rejects source drift after preview and still permits a fresh user denial', async () => {
    const f = await setup({ steps: [
      { kind: 'write', name: 'batch_organize_plan', args: { request: JSON.stringify({ actions: [{ kind: 'move', source: 'note.txt', destination: '整理/说明.txt' }] }) } },
      { kind: 'write', name: 'batch_organize', args: executePlan }, { kind: 'text', content: 'done' },
    ] });
    try {
      fs.mkdirSync(path.join(f.workspaceRoot, '整理'));
      await f.runtime.submitTurn('整理'); const pending = f.runtime.getSnapshot().pendingApproval;
      fs.writeFileSync(path.join(f.workspaceRoot, 'note.txt'), '人工新稿');
      const stale = await f.runtime.resumeApproval({ ...pending, decision: 'approved' });
      expect(stale.ok).toBe(false); expect(fs.existsSync(path.join(f.workspaceRoot, '整理/说明.txt'))).toBe(false);
      expect(fs.readFileSync(path.join(f.workspaceRoot, 'note.txt'), 'utf8')).toBe('人工新稿');
      const denied = await f.runtime.resumeApproval({ ...pending, decision: 'denied' }); expect(denied.ok).toBe(true);
      expect(fs.readFileSync(path.join(f.workspaceRoot, 'note.txt'), 'utf8')).toBe('人工新稿');
    } finally { await f.close(); }
  });

  it('reissues a narrowed checklist through IPC, rejects the old card and moves only the selected file', async () => {
    const f = await setup({ steps: [
      { kind: 'write', name: 'batch_organize_plan', args: { request: JSON.stringify({ actions: [
        { kind: 'move', source: 'note.txt', destination: '整理/说明.txt' },
        { kind: 'move', source: 'stay.txt', destination: '整理/保留.txt' },
      ] }) } },
      { kind: 'write', name: 'batch_organize', args: (request: any) => {
        const plan = JSON.parse(request.messages.filter((m: any) => m.role === 'tool').pop().content);
        return { request: JSON.stringify({ planId: plan.planId, selectedActionIds: plan.actions.map((a: any) => a.actionId) }) };
      } }, { kind: 'text', content: 'done' },
    ] });
    try {
      fs.mkdirSync(path.join(f.workspaceRoot, '整理')); fs.writeFileSync(path.join(f.workspaceRoot, 'stay.txt'), '不选此项');
      await f.runtime.submitTurn('展示两项计划'); const old = f.runtime.getSnapshot().pendingApproval;
      expect(old.officeSelection.actions).toHaveLength(2);
      const identity = { approvalId: old.approvalId, bindingDigest: old.bindingDigest, conversationId: old.conversationId, taskId: old.taskId, turnId: old.turnId };
      const narrowed = await f.ipc()({}, { schemaVersion: 7, action: 'a9.approval.select', payload: { ...identity, selectedActionIds: ['a001'] } });
      expect(narrowed).toMatchObject({ ok: true }); const current = narrowed.pendingApproval;
      expect(current.approvalId).not.toBe(old.approvalId); expect(current.bindingDigest).not.toBe(old.bindingDigest);
      expect(current.officeSelection.actions.map((a: any) => a.actionId)).toEqual(['a001']);
      expect(fs.existsSync(path.join(f.workspaceRoot, 'note.txt'))).toBe(true);
      expect(fs.existsSync(path.join(f.workspaceRoot, '整理/说明.txt'))).toBe(false);
      expect((await f.runtime.resumeApproval({ ...old, decision: 'approved' })).ok).toBe(false);
      expect((await f.runtime.resumeApproval({ ...current, decision: 'approved' })).ok).toBe(true);
      expect(fs.readFileSync(path.join(f.workspaceRoot, '整理/说明.txt'), 'utf8')).toBe('current\n');
      expect(fs.readFileSync(path.join(f.workspaceRoot, 'stay.txt'), 'utf8')).toBe('不选此项');
      expect(fs.existsSync(path.join(f.workspaceRoot, '整理/保留.txt'))).toBe(false);
      expect(f.db.prepare('SELECT decision FROM a9_approvals WHERE approval_id=?').get(old.approvalId)).toEqual({ decision: 'interrupted' });
    } finally { await f.close(); }
  });

});
