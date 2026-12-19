/// <reference path="./better-sqlite3.d.ts" />
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { fixture } from './a9-browser-fixture';
import Database from 'better-sqlite3';

const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const { createA9ProductRequestHandler } = require('../../product/a9-product-ipc');

it.each(['resume', 'cancel', 'stop', 'closed', 'shutdown', 'echo', 'timeout', 'resume-stop'])('binds a one-shot browser lease to runtime and SQLite (%s)', async action => {
  const secret = 'private_input_' + randomBytes(16).toString('hex');
  const requests: string[] = [];
  const snapshots: string[] = [];
  let beforeArguments: string | undefined;
  const { controller, windows } = fixture();
  let baseUrl: string;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.end('fixture'); return; }
    let body = '';
    req.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
      requests.push(body);
      const calls: Array<{ name: string; args: object }> = [
        { name: 'browser_type', args: { snapshot: 's_a', ref: 'r_a', text: secret } },
        { name: 'browser_handover', args: { reason: 'sso', message: '请确认企业账号' } },
      ];
      if (action === 'resume-stop' || action === 'timeout') {
        calls.shift();
        if (action === 'timeout') calls.unshift({ name: 'browser_wait', args: { until: 'navigation', timeoutMs: 85 } });
        calls.unshift({ name: 'browser_open', args: { url: baseUrl } });
      }
      const call = calls[requests.length - 1];
      const delta = call ? { tool_calls: [{ index: 0, id: call.name, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: 'done' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      const finish = () => res.end('data: ' + JSON.stringify({
        choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }],
      }) + '\n\ndata: [DONE]\n\n');
      if (action === 'echo' && requests.length === 1) {
        for (const content of ['准备输入 ', secret.slice(0, 16), secret.slice(16), '尾'.repeat(256)]) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] }) + '\n\n');
        }
        // Let the preceding text exceed the live-preview holdback before the call is known.
        setTimeout(() => {
          beforeArguments = JSON.stringify(runtime.getSnapshot());
          finish();
        }, 40);
      } else finish();
    });
  });
  const dbs: any[] = [];
  let runtime: any, lost: any;
  const browser = {
    execute: jest.fn(async (name: string, args: any, _signal: any, _owner: any, callback: any) => {
      if (name === 'browser_handover') lost = () => callback(args.handoverId);
      return { payload: name === 'browser_snapshot' ? { data: '<untrusted_browser_data>\nSigned in\n</untrusted_browser_data>' }
        : { ok: true, status: 'ok', matched: true } };
    }),
    handover: jest.fn(),
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-browser-runtime-'));
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const workspaceRoot = path.join(root, '工作区');
    const dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspaceRoot);
    fs.mkdirSync(dataRoot);
    baseUrl = 'http://127.0.0.1:' + (server.address() as any).port;
    runtime = createA9AgentRuntime({ workspaceRoot, dataRoot,
      browser: ['timeout', 'resume-stop'].includes(action) ? controller : browser,
      onSnapshotChanged: () => { if (runtime && action === 'echo') snapshots.push(JSON.stringify(runtime.getSnapshot())); },
      isAutoApproveEnabled: () => true,
      setAutoApprove: jest.fn(), openDatabase(file: string, options: any) {
        const db = new Database(file, options); dbs.push(db); return db;
      } });
    runtime.setMode('full_access', { autoApprove: true });
    await runtime.configureProvider({ baseUrl,
      model: 'fixture', skipProbe: true });
    const first = await runtime.submitTurn('login');
    expect(first).toMatchObject({ ok: true, result: { outcome: 'needs_input' } });
    const snapshot = runtime.getSnapshot();
    const { handoverId, conversationId } = snapshot.pendingHandover;
    expect(snapshot.pendingQuestion).toBeUndefined();
    expect(snapshot.pendingHandover.message).toBe('请确认企业账号');
    expect((await runtime.submitTurn('again')).ok).toBe(false);
    const scope = { workspaceId: 'a'.repeat(64), conversationId };
    const sender = { mainFrame: {} };
    const handler = createA9ProductRequestHandler({ isValidRendererSender: (event: any) => event.sender === sender,
      workspaceRegistry: { resolve: () => runtime } });
    const send = (action: string, schemaVersion = 9, mainFrame = true, owner = scope) =>
      handler({ sender, senderFrame: mainFrame ? sender.mainFrame : {} }, { schemaVersion, scope: owner, action: 'a9.browser.handover', payload: { action, handoverId } });
    expect((await send('open', 8)).ok).toBe(false);
    if (action === 'resume') expect((await send('resume', 9, false)).ok).toBe(false);
    expect((await send('resume', 9, true, { ...scope, conversationId: 'other' })).ok).toBe(false);
    expect((await send('open')).ok).toBe(true);
    if (action === 'resume-stop') {
      const resume = send('resume');
      await new Promise(resolve => setTimeout(resolve, 25));
      expect((await runtime.stop()).ok).toBe(true);
      expect((await resume).result.outcome).toBe('cancelled');
    } else if (action === 'shutdown') await runtime.shutdown();
    else if (action === 'closed') { lost(); await new Promise(resolve => setImmediate(resolve)); }
    else if (action === 'stop') await runtime.stop();
    else {
      const results = await Promise.all([send(['echo', 'timeout'].includes(action) ? 'cancel' : action), send('resume')]);
      expect(results.map(r => r.ok)).toEqual([true, false]);
      expect((await send('resume')).ok).toBe(false);
    }
    const db = new Database(path.join(dataRoot, 'a9-state.db'), { readonly: true });
    dbs.push(db);
    expect(db.prepare('SELECT status FROM a9_turns').get()).toEqual({ status: action === 'resume' ? 'completed' : 'cancelled' });
    expect(db.prepare("SELECT count(*) n FROM a9_events WHERE event_type='handover_pending'").get()).toEqual({ n: 1 });
    expect(JSON.stringify(db.prepare('SELECT * FROM a9_events').all())).not.toContain('请确认企业账号');
    if (action === 'resume-stop') {
      expect({ lease: controller.control('status').open, live: windows.filter(w => !w.dead).length })
        .toEqual({ lease: false, live: 0 });
    }
    if (action === 'echo') {
      const events = db.prepare('SELECT * FROM a9_events').all();
      const contains = (value: unknown) => JSON.stringify(value).includes(secret);
      const scan = (suffix: string) => fs.readFileSync(path.join(dataRoot, 'a9-state.db' + suffix)).includes(secret);
      expect(browser.execute.mock.calls[0][1].text === secret).toBe(true);
      expect(beforeArguments).toBeDefined();
      const wal = scan('-wal');
      dbs.find(connection => connection.name === path.join(dataRoot, 'a9-state.db') && !connection.readonly).pragma('wal_checkpoint(PASSIVE)');
      expect({ events: contains(events), db: scan(''), wal, snapshots: contains(snapshots), live: contains(beforeArguments),
        snapshot: contains(snapshot), history: contains(requests.slice(1)) })
        .toEqual({ events: false, db: false, wal: false, snapshots: false, live: false, snapshot: false, history: false });
    }
    if (action === 'timeout') {
      const row = db.prepare(`SELECT payload_json FROM a9_events WHERE event_type='tool_end'
        AND json_extract(payload_json,'$.data.callId')='browser_wait'`).get() as { payload_json: string };
      expect(JSON.parse(requests[2]).messages.find((m: any) => m.tool_call_id === 'browser_wait').content)
        .toContain('"status":"timeout"');
      expect(JSON.parse(JSON.parse(row.payload_json).data.result)).toMatchObject({ ok: false, status: 'timeout' });
    }
    expect(requests).toHaveLength(['resume', 'timeout'].includes(action) ? 3 : 2);
    if (action === 'resume') expect(requests[2]).toContain('Signed in');
    expect(JSON.stringify([snapshot, requests, db.prepare('SELECT * FROM a9_events').all(),
      db.prepare('SELECT * FROM a9_approvals').all(), db.prepare('SELECT * FROM a9_checkpoints').all()])).not.toContain(secret);
  } finally {
    try { await runtime?.shutdown(); }
    finally {
      controller.shutdown();
      for (const db of dbs) if (db.open) db.close();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

it.each([false, true])('keeps field privacy scoped to the live lease across turns (protected=%s)', async sensitive => {
  const text = sensitive ? randomBytes(16).toString('hex') : 'a';
  const { controller, windows } = fixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-browser-privacy-'));
  const requests: string[] = [], views: string[] = [];
  let runtime: any, db: any, url: string;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.end('form'); return; }
    let body = '';
    req.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
      requests.push(body);
      const n = requests.length;
      const messages = JSON.parse(body).messages;
      const last = messages[messages.length - 1].content;
      const tool = (name: string, args: object, index = 0) => ({ index, id: `tool${n}-${index}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } });
      const call = (name: string, args: object) => ({ tool_calls: [tool(name, args)] });
      const plan = { plan: '- Data saved', explanation: sensitive ? 'Data saved ' + text : 'Data saved' };
      let delta;
      if (n === 1) delta = call('browser_open', { url });
      else if (n === 2 || n === 5) delta = call('browser_snapshot', { limit: 256 });
      else if (n === 3) {
        windows[0].sensitive = sensitive;
        delta = { tool_calls: [tool('update_plan', plan), tool('browser_type',
          { snapshot: JSON.parse(last.split('\n')[0]).snapshot, ref: last.match(/r_[a-f0-9]+ heading/)[0].split(' ')[0], text }, 1)] };
      } else if (n === 6) delta = { tool_calls: [tool('browser_text', { snapshot: JSON.parse(last.split('\n')[0]).snapshot }),
        tool('update_plan', { ...plan, plan: '- Data saved again' }, 1)] };
      else delta = { content: sensitive && n === 7 ? 'echo ' + text : 'Data saved' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      const send = (delta: object, finish_reason: string | null) =>
        res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
      if (n === 3) {
        const content = sensitive ? text : 'Data saved';
        send({ content: content.slice(0, 5), reasoning: text }, null);
        send({ content: content.slice(5), reasoning_content: text }, null);
      }
      send(delta, 'tool_calls' in delta ? 'tool_calls' : 'stop');
      res.end('data: [DONE]\n\n');
    });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + (server.address() as any).port;
    const workspaceRoot = path.join(root, 'workspace'), dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspaceRoot);
    runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, browser: controller, isAutoApproveEnabled: () => true,
      setAutoApprove: jest.fn(), onSnapshotChanged: () => { if (runtime) views.push(JSON.stringify(runtime.getSnapshot())); },
      openDatabase(file: string, options: any) { return db = new Database(file, options); } });
    runtime.setMode('full_access', { autoApprove: true });
    await runtime.configureProvider({ baseUrl: url, model: 'fixture', skipProbe: true });
    const first = await runtime.submitTurn('type');
    expect(windows[0].text === 'echo ' + text).toBe(true);
    const second = await runtime.submitTurn('inspect');
    expect(requests).toHaveLength(7);
    const rows = db.prepare('SELECT event_type, payload_json FROM a9_events').all();
    const events = JSON.stringify(rows);
    const planned = rows.filter((row: any) => row.event_type === 'plan_updated').map((row: any) => JSON.parse(row.payload_json).data.explanation);
    expect(planned).toEqual(Array(2).fill(sensitive ? 'Data saved …' : 'Data saved'));
    if (!sensitive) {
      expect([first.result.finalMessage, second.result.finalMessage]).toEqual(['Data saved', 'Data saved']);
      const firstSibling = JSON.parse(requests[3]).messages.find((m: any) => m.role === 'assistant' && m.tool_calls?.length === 2);
      expect(firstSibling.content).toBe('Data saved');
      expect(firstSibling.tool_calls[0].function.arguments).toBe('{"plan":"- Data saved","explanation":"Data saved"}');
    } else {
      const file = path.join(dataRoot, 'a9-state.db');
      const wal = fs.readFileSync(file + '-wal').includes(text);
      db.pragma('wal_checkpoint(PASSIVE)');
      expect({ events: events.includes(text), requests: requests.some(r => r.includes(text)), snapshots: views.some(v => v.includes(text)),
        answers: JSON.stringify([first, second]).includes(text), wal, db: fs.readFileSync(file).includes(text) })
        .toEqual({ events: false, requests: false, snapshots: false, answers: false, wal: false, db: false });
    }
    await runtime.shutdown();
    expect(controller.control('status').open).toBe(false);
  } finally {
    try { await runtime?.shutdown(); }
    finally {
      controller.shutdown();
      if (db?.open) db.close();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

it.each([false, true])('redacts managed onOutput callbacks after same-batch browser_close (protected=%s)', async sensitive => {
  const text = sensitive ? randomBytes(16).toString('hex') : 'a';
  const note = sensitive ? 'Data saved ' + text : 'Data saved';
  const expected = sensitive ? 'Data saved …' : 'Data saved';
  const { controller, windows } = fixture();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-browser-managed-privacy-')));
  const requests: string[] = [], views: string[] = [];
  let runtime: any, db: any, url: string;
  let emitManagedOutput: ((chunk: Record<string, unknown>) => Promise<void>) | undefined;
  let onStateChange: ((handle: any) => void) | undefined;
  const outputChunk = (outputSeq: number, content: string) => ({
    requestId: 'req-managed-1', stream: 'stdout', text: content, outputSeq,
    sourceSeqThrough: outputSeq, rawBytesRead: Buffer.byteLength(content, 'utf8'), truncated: false,
  });
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.end('form'); return; }
    let body = '';
    req.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', async () => {
      requests.push(body);
      const n = requests.length;
      const messages = JSON.parse(body).messages;
      const last = messages[messages.length - 1].content;
      const tool = (name: string, args: object, index = 0) => ({ index, id: `mtool${n}-${index}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) } });
      let delta: object;
      if (n === 1) delta = { tool_calls: [tool('browser_open', { url })] };
      else if (n === 2) delta = { tool_calls: [tool('browser_snapshot', { limit: 256 })] };
      else if (n === 3) {
        windows[0].sensitive = sensitive;
        const snapshot = JSON.parse(last.split('\n')[0]).snapshot;
        const ref = last.match(/r_[a-f0-9]+ heading/)[0].split(' ')[0];
        delta = { tool_calls: [
          tool('browser_type', { snapshot, ref, text }, 0),
          tool('browser_close', {}, 1),
          tool('start_process', { command: 'echo ' + note }, 2),
        ] };
      } else {
        if (emitManagedOutput) {
          await emitManagedOutput(outputChunk(2, 'later ' + note));
          emitManagedOutput = undefined;
        }
        delta = { content: note };
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      res.end('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    });
  });
  const managedHandles: any[] = [];
  class FakeRunner {
    constructor(opts: any) { onStateChange = opts?.onBackgroundStateChange; }
    getBackgroundManager() {
      return {
        list: () => managedHandles,
        isRecoveredFact: () => false,
        getActiveCount: () => 0,
        stopAll: async () => [],
        dispose: async () => ({ stopped: [], leftToSystem: [], unresolved: [], stoppedHandles: [] }),
        readOutput: () => ({ output: note }),
        stopOwned: async (handleId: string) => ({ handleId, status: 'stopped', exitCode: 0, cleanupRequired: false }),
      };
    }
  }
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + (server.address() as any).port;
    const workspaceRoot = path.join(root, 'workspace'), dataRoot = path.join(root, 'data');
    fs.mkdirSync(workspaceRoot);
    const runnerModule = {
      ...require('../../../runner/dist'),
      TrustedShellRunner: FakeRunner,
      createTrustedShellLoopAdapter: () => ({
        execute: async (command: string, opts: any) => {
          expect(controller.control('status').open).toBe(false);
          const handle = { handleId: 'h-managed-1', command, cwd: opts.cwd, startTime: new Date().toISOString(),
            status: 'stopped', owner: opts.managedOwner, ownershipState: 'owned', cleanupRequired: false };
          managedHandles.push(handle);
          onStateChange?.({ ...handle, status: 'starting', cleanupRequired: true });
          onStateChange?.(handle);
          emitManagedOutput = opts.onOutput;
          await opts.onOutput(outputChunk(1, note));
          return { status: 'background_started', backgroundHandle: handle.handleId, exitCode: null,
            stdout: '', stderr: '', durationMs: 1, timedOut: false };
        },
      }),
    };
    const modules = {
      core: require('../../../core/dist'),
      gateway: require('../../../gateway/dist'),
      state: require('../../../state/dist'),
      workspace: require('../../../workspace/dist'),
      gitAdapter: require('../../../git-adapter/dist'),
      runner: runnerModule,
    };
    runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, browser: controller, isAutoApproveEnabled: () => true,
      setAutoApprove: jest.fn(), onSnapshotChanged: () => { if (runtime) views.push(JSON.stringify(runtime.getSnapshot())); },
      modules,
      openDatabase(file: string, options: any) { return db = new Database(file, options); } });
    runtime.setMode('full_access', { autoApprove: true });
    await runtime.configureProvider({ baseUrl: url, model: 'fixture', skipProbe: true });
    const turn = await runtime.submitTurn('type, close browser, and run managed process');
    expect(turn.result?.outcome).toBe('completed_with_warnings');
    views.push(JSON.stringify(runtime.getSnapshot()));
    const rows = db.prepare('SELECT event_type, payload_json FROM a9_events').all();
    const outputs = rows.filter((r: any) => r.event_type === 'tool_output').map((r: any) => JSON.parse(r.payload_json).data.text);
    expect(outputs).toEqual([expected, 'later ' + expected]);
    if (!sensitive) {
      expect(turn.result.finalMessage).toBe('Data saved');
      expect(outputs).toEqual(['Data saved', 'later Data saved']);
    } else {
      const file = path.join(dataRoot, 'a9-state.db');
      const wal = fs.readFileSync(file + '-wal').includes(text);
      const [checkpoint] = db.pragma('wal_checkpoint(TRUNCATE)');
      expect(checkpoint.busy).toBe(0);
      const managedRows = db.prepare('SELECT * FROM a9_managed_processes').all();
      expect({
        events: JSON.stringify(rows).includes(text),
        managed: JSON.stringify(managedRows).includes(text),
        requests: requests.some(r => r.includes(text)),
        snapshots: views.some(v => v.includes(text)),
        answer: JSON.stringify(turn).includes(text),
        wal,
        db: fs.readFileSync(file).includes(text),
      }).toEqual({ events: false, managed: false, requests: false, snapshots: false, answer: false, wal: false, db: false });
    }
  } finally {
    try { await runtime?.shutdown(); }
    finally {
      controller.shutdown();
      if (db?.open) db.close();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
