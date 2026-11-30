/**
 * A9-05 开发机旅程 J5：产品 A9 Runtime 的撤销与重启恢复（真实 SQLite；真实子进程崩溃后重启）。
 *
 * R2 G-09：本用例原在 src/gateway/tests/a9-05-journeys.test.ts，依赖组合根 src/shell/product，
 * 因此随组合根移入 Shell 测试；断言与夹具逐字保留，只改相对路径。J1～J4 仍在 Gateway。
 *
 * 证据分级：FIXTURE MODEL（回环行为化 fixture），Runtime/SQLite 为真实实现；开发机证据。
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

// ---------------------------------------------------------------------------
// 行为化 fixture 模型（与 Gateway 旅程测试同一写法；各包测试自带夹具，不跨包共享测试代码）
// ---------------------------------------------------------------------------

interface ToolStep { tool: { id: string; name: string; args: unknown } }
type NextStep = ToolStep | { content: string } | { done: true; content?: string };

/** behave(seen) 基于已回执的工具结果决定下一步；seen 为 `${name}:${content前缀}` 列表。 */
function startBehaviorModel(behave: (seen: string[], fullMessages: any[]) => NextStep): Promise<{ baseUrl: string; close: () => Promise<void>; requests: any[] }> {
  const requests: any[] = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString('utf8'); });
      req.on('end', () => {
        let parsed: any = null;
        try { parsed = JSON.parse(body); } catch (_e) { /* keep */ }
        requests.push(parsed);
        const messages = parsed?.messages ?? [];
        const seen: string[] = messages
          .filter((m: any) => m.role === 'tool' && m.name !== 'probe_test_echo')
          .map((m: any) => `${m.name}:${String(m.content).slice(0, 400)}`);
        const next = behave(seen, messages);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        if ((next as any).tool) {
          const t = (next as any).tool;
          send({ choices: [{ delta: { tool_calls: [{ index: 0, id: t.id, function: { name: t.name, arguments: JSON.stringify(t.args) } }] }, finish_reason: 'tool_calls' }] });
        } else {
          send({ choices: [{ delta: { content: (next as any).content ?? (next as any).done ? ((next as any).content ?? 'done') : 'done' }, finish_reason: 'stop' }] });
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// J5：撤销与恢复（产品 A9 Runtime + 真实 SQLite；真实子进程崩溃后重启）
// ---------------------------------------------------------------------------

/** 延迟 fixture：read 工具回执后不结束响应（保持 Turn active），可解锁。 */
function startStallFixture(): Promise<{ baseUrl: string; close: () => Promise<void>; release: () => void }> {
  let released = false;
  const pending: import('http').ServerResponse[] = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString('utf8'); });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const sse = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        const toolMsgs = (parsed.messages ?? []).filter((m: any) => m.role === 'tool' && m.name !== 'probe_test_echo');
        if (toolMsgs.length === 0) {
          sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'r1', function: { name: 'read', arguments: '{"path":"note.txt"}' } }] }, finish_reason: 'tool_calls' }] });
          res.write('data: [DONE]\n\n');
          res.end();
        } else if (released) {
          sse({ choices: [{ delta: { content: 'late final' }, finish_reason: 'stop' }] });
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          pending.push(res); // 不结束：模型“停住”，Turn 保持 active。
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
        release: () => {
          released = true;
          for (const res of pending.splice(0)) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'late final' }, finish_reason: 'stop' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          }
        },
      });
    });
  });
}

describe('J5 (FIXTURE MODEL): product runtime undo and restart recovery with real SQLite', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createA9AgentRuntime } = require('../../product/a9-agent-runtime') as any;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { A9PersistenceManager } = require('../../../state/dist') as any;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Database = require('better-sqlite3') as any;

  let root: string;
  let workspaceRoot: string;
  let dataRoot: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-j5-'));
    workspaceRoot = path.join(root, 'ws');
    dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'state.ts'), 'const value = 1;\n');
    fs.writeFileSync(path.join(workspaceRoot, 'note.txt'), 'n\n');
  });

  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function makeRuntime() {
    return createA9AgentRuntime({
      workspaceRoot,
      dataRoot,
      ownerId: `j5-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      openDatabase: (p: string, o?: { readonly?: boolean }) => new Database(p, o?.readonly ? { readonly: true } : {}),
    });
  }

  it('recovers mode/provider/checkpoint/interruption after a real subprocess crash, without replay', async () => {
    const model = await startBehaviorModel((seen) => {
      const readTargets = seen.filter((e) => e.startsWith('read:')).map((e) => e.slice(5, 60));
      if (!readTargets.some((t) => t.includes('state.ts'))) return { tool: { id: 'r1', name: 'read', args: { path: 'state.ts' } } };
      if (!seen.some((e) => e.startsWith('edit:'))) return { tool: { id: 'e1', name: 'edit', args: { path: 'state.ts', oldText: 'const value = 1;', newText: 'const value = 2;' } } };
      return { done: true, content: 'edited state.ts' };
    });
    const stall = await startStallFixture();
    const markerFile = path.join(root, 'crash.marker');
    let persistence: ReturnType<typeof A9PersistenceManager.open> | undefined;
    try {
      // 第一段进程：模式、Provider、已完成任务与 checkpoint。
      const runtime1 = makeRuntime();
      runtime1.setMode('full_access');
      await runtime1.configureProvider({ baseUrl: model.baseUrl, model: 'fixture-model', skipProbe: true });
      const turn = await runtime1.submitTurn('把 value 改成 2');
      expect(turn.ok).toBe(true);
      expect(fs.readFileSync(path.join(workspaceRoot, 'state.ts'), 'utf8')).toBe('const value = 2;\n');
      runtime1.shutdown();

      // 真实子进程崩溃：启动 runtime，确认 active task/turn/run 已落库后 exit(70)
      // （不 shutdown、不清理），模拟进程崩溃留下的活动状态。
      const childLog = path.join(root, 'child.log');
      const logStream = fs.openSync(childLog, 'a');
      const child = spawn(process.execPath, [path.join(__dirname, 'a9-f5-crash-child.cjs')], {
        env: {
          ...process.env,
          A9_F5_WORKSPACE: workspaceRoot,
          A9_F5_DATAROOT: dataRoot,
          A9_F5_FIXTURE_URL: stall.baseUrl,
          A9_F5_MARKER: markerFile,
        },
        stdio: ['ignore', 'ignore', logStream],
      });
      child.on('exit', () => { fs.closeSync(logStream); });
      const markerDeadline = Date.now() + 30_000;
      while (!fs.existsSync(markerFile) && Date.now() < markerDeadline) {
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(fs.existsSync(markerFile)).toBe(true);
      // 子进程用 pid 存活探测等待退出（jest 下 exit 事件可能不投递）。
      const exitDeadline = Date.now() + 15_000;
      let exited = false;
      while (Date.now() < exitDeadline) {
        const childPid = child.pid ?? 0;
        try { process.kill(childPid, 0); await new Promise((r) => setTimeout(r, 150)); } catch (_e) { exited = true; break; }
      }
      expect(exited).toBe(true);
      expect(child.exitCode).toBe(70);

      // 第二段进程：运行时重建（模拟重启）→ active → interrupted，只恢复事实。
      const runtime2 = makeRuntime();
      const snapshot = runtime2.getSnapshot();
      expect(snapshot.mode).toBe('full_access');
      expect(snapshot.provider.configured).toBe(true);
      // 子进程最后持久化的 Provider 配置（stall fixture）被恢复；非秘密配置不丢失。
      expect(snapshot.provider.baseUrl).toBe(stall.baseUrl);
      expect(snapshot.provider.model).toBe('fixture');
      expect(snapshot.checkpoints.length).toBeGreaterThanOrEqual(1);
      // 真实中断事实：task/turn/run 三个层级都从 active → interrupted。
      expect(snapshot.interruptions.some((i: any) => i.kind === 'task')).toBe(true);
      expect(snapshot.interruptions.some((i: any) => i.kind === 'turn')).toBe(true);
      expect(snapshot.interruptions.some((i: any) => i.kind === 'run')).toBe(true);
      // 不自动重放：时间线为空（没有自动执行任何模型/Shell/Git/审批）。
      expect(snapshot.timeline).toEqual([]);

      // 撤销恢复真实文件内容（已完成轮的 checkpoint）。
      const undo = await runtime2.undoTurn(turn.result.turnId);
      expect(undo.ok).toBe(true);
      expect(undo.outcome.errors).toEqual([]);
      expect(fs.readFileSync(path.join(workspaceRoot, 'state.ts'), 'utf8')).toBe('const value = 1;\n');
      runtime2.shutdown();

      // A9PersistenceManager 直接打开同一数据库可读取 checkpoint 事实（真实 SQLite）。
      const a9SessionId = snapshot.activeConversationId;
      persistence = A9PersistenceManager.open({
        databasePath: path.join(dataRoot, 'a9-state.db'),
        openDatabase: (p: string, o?: { readonly?: boolean }) => new Database(p, o?.readonly ? { readonly: true } : {}),
        dataRoot,
      });
      expect(persistence.status).toBe('ready');
      if (persistence.status === 'ready') {
        expect(persistence.manager.listCheckpoints(a9SessionId).length).toBeGreaterThanOrEqual(1);
      }
    } finally {
      if (persistence?.status === 'ready' && (persistence.manager.db as any).open) {
        persistence.manager.db.close();
      }
      stall.release();
      await model.close();
      await stall.close();
    }
  }, 90_000);
});
