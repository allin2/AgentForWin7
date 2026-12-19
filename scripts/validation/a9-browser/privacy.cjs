'use strict';

// Real Electron window, loopback model, product runtime, and SQLite.
// Set A9_BROWSER_TEST_SQLITE_BINDING to a local better-sqlite3 8.7.0 ABI 110 build
// when the checkout's addon was built for the development Node ABI.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-browser-privacy-electron-'));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [__filename, root], { env, stdio: 'inherit', timeout: 60000 });
    if (result.error) throw result.error;
    const pids = JSON.parse(fs.readFileSync(path.join(root, 'pids.json'), 'utf8'));
    const alive = pid => {
      try { process.kill(pid, 0); return true; }
      catch (error) { if (error.code === 'ESRCH') return false; throw error; }
    };
    const deadline = Date.now() + 5000;
    while (pids.some(alive) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.notEqual(pids.length, 0);
    assert.equal(pids.filter(alive).length, 0, 'Electron process residue');
    process.exitCode = result.status === 0 ? 0 : 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  assert.equal(fs.existsSync(root), false);
  console.log('A9_BROWSER_PRIVACY_CLEANUP_PASS');
} else {
  const { app, BrowserWindow, session } = require('electron');
  const Database = require('better-sqlite3');
  const { createA9AgentRuntime } = require('../../../src/shell/product/a9-agent-runtime');
  const { createBrowserController } = require('../../../src/shell/product/a9-browser-controller');
  const { ElectronDebuggerTransport } = require('../../../src/shell/product/a9-browser-transport');

  const root = process.argv[2];
  assert.equal(process.versions.electron, '22.3.27');
  assert.ok(root && path.basename(root).startsWith('a9-browser-privacy-electron-'));
  app.setPath('userData', root);
  app.commandLine.appendSwitch('site-per-process');
  app.on('window-all-closed', () => {});

  const secret = () => randomBytes(16).toString('hex');
  const receipt = (messages, id) => messages.find(m => m.tool_call_id === id)?.content || '';
  const contains = (value, needle) => JSON.stringify(value).includes(needle);
  const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

  async function exercise(kind, forcedDom = false) {
    const prefill = kind === 'prefill';
    const overflow = kind === 'overflow';
    const closedManaged = kind === 'closedManaged';
    const closedManagedOrdinary = kind === 'closedManagedOrdinary';
    const ordinary = kind === 'ordinary' || closedManagedOrdinary;
    const managed = closedManaged || closedManagedOrdinary;
    const text = ordinary ? 'a' : secret();
    const main = prefill ? secret() : text;
    const work = path.join(fs.realpathSync(root), prefill ? (forcedDom ? 'dom' : 'ax') : kind);
    const workspaceRoot = path.join(work, 'workspace');
    const dataRoot = path.join(work, 'data');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    const note = ordinary ? 'Data saved' : 'Data saved ' + text;
    const filename = ordinary ? 'Data saved.txt' : 'Data saved ' + text + '.txt';
    fs.writeFileSync(path.join(workspaceRoot, filename), note, 'utf8');
    const plans = [
      { plan: '- Data saved', explanation: note },
      { plan: '- Data saved after', explanation: note },
      { plan: '- Data saved again', explanation: note },
    ];
    const requests = [], views = [], dbs = [], managedHandles = [];
    let base, runtime, serverError, hadAx = false, hadOopif = false, emitManagedOutput, onStateChange;
    const outputChunk = (outputSeq, content) => ({
      requestId: 'req-privacy-1', stream: 'stdout', text: content, outputSeq,
      sourceSeqThrough: outputSeq, rawBytesRead: Buffer.byteLength(content, 'utf8'), truncated: false,
    });
    class TestTransport extends ElectronDebuggerTransport {
      async attach(signal) {
        await super.attach(signal);
        if (forcedDom) this.accessibility = false;
      }
      send(method, params, signal, target) {
        hadAx ||= method === 'Accessibility.getFullAXTree';
        hadOopif ||= method === 'Runtime.callFunctionOn' && Boolean(target);
        return super.send(method, params, signal, target);
      }
    }
    const controller = createBrowserController({ BrowserWindow, session }, {
      transportFactory: contents => new TestTransport(contents),
    });

    const server = http.createServer((req, res) => {
      if (req.method === 'GET') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (req.url === '/field') {
          res.end('<input type="password" value="' + text + '"><p>Frame status ' + text + '</p>');
        } else if (prefill) {
          res.end('<p>Parent status ' + text + '</p><iframe name="cross" src="http://localhost:' +
            server.address().port + '/field"></iframe>');
        } else if (overflow) {
          res.end('<p>Initial clean page</p>');
        } else {
          res.end('<input type="' + (ordinary ? 'search' : 'password') + '" aria-label="Target">');
        }
        return;
      }
      let body = '';
      req.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', async () => {
        try {
          const { messages } = JSON.parse(body);
          requests.push(messages);
          const n = requests.length;
          const invoke = (name, args) => [call(name + n, name, args)];
          let calls, content = 'Data saved';
          if (n === 1) calls = invoke('browser_open', { url: base });
          else if (n === 2) calls = invoke('browser_snapshot', {});
          else if (n === 3) {
            const snapshot = receipt(messages, 'browser_snapshot2');
            const key = JSON.parse(snapshot.split('\n')[0]).snapshot;
            if (prefill) {
              // A new prefilled field appears between snapshot and text.
              const html = '<input autocomplete="one-time-code" value="' + main + '"><p>New status ' + main + '</p>';
              await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
                'document.body.insertAdjacentHTML("afterbegin",' + JSON.stringify(html) + ')');
              calls = invoke('browser_text', { snapshot: key });
            } else if (overflow) {
              // 64 distinct prefilled passwords + a 65th random secret echoed only as status text.
              const inputs = Array.from({ length: 64 }, (_, i) =>
                '<input type="password" value="pad-' + i + '-' + secret() + '">').join('') +
                '<input type="password" value="' + text + '"><p>Overflow status ' + text + '</p>';
              await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
                'document.body.innerHTML=' + JSON.stringify(inputs));
              calls = [call('overflow-text', 'browser_text', { snapshot: key }), call('overflow-snap', 'browser_snapshot', {})];
            } else if (managed) {
              const ref = snapshot.match(/\br_[a-f0-9]{18}(?= (?:searchbox|input) )/)?.[0];
              assert.ok(ref, 'missing editable target');
              calls = [
                call('type', 'browser_type', { snapshot: key, ref, text }),
                call('close', 'browser_close', {}),
                call('start', 'start_process', { command: 'echo ' + note }),
              ];
            } else {
              const ref = snapshot.match(/\br_[a-f0-9]{18}(?= (?:searchbox|input) )/)?.[0];
              assert.ok(ref, 'missing editable target');
              // Cover update_plan both before and after browser_type in one response.
              calls = [call('plan', 'update_plan', plans[0]), call('read', 'read', { path: filename }),
                call('type', 'browser_type', { snapshot: key, ref, text }), call('plan-after', 'update_plan', plans[1])];
            }
          } else if (overflow && n === 4) {
            content = 'Overflow handled';
          } else if (managed && n === 4) {
            if (emitManagedOutput) {
              await emitManagedOutput(outputChunk(2, 'later ' + note));
              emitManagedOutput = undefined;
            }
            content = note;
          } else if (prefill && n === 4) {
            const frame = receipt(messages, 'browser_snapshot2').match(/\b(f_[a-f0-9]{18}) frame cross/)?.[1];
            assert.ok(frame, 'missing cross-site frame');
            calls = invoke('browser_snapshot', { frame });
          } else if (prefill && n === 5) {
            const header = JSON.parse(receipt(messages, 'browser_snapshot4').split('\n')[0]);
            calls = invoke('browser_text', { snapshot: header.snapshot, frame: header.frame });
          } else if (n === (prefill ? 7 : 5)) {
            calls = [call('later-plan', 'update_plan', plans[2]), call('later-read', 'read', { path: filename })];
          } else if (!ordinary) {
            content = 'Data saved ' + text + (prefill ? ' ' + main : '');
          }
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
          const send = (delta, finish_reason) =>
            res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n');
          if (calls && n === 3 && !prefill && !overflow) {
            send({ content: note.slice(0, 20) }, null);
            send({ content: note.slice(20), reasoning: note }, null);
          }
          const tool_calls = calls?.map((item, index) => ({ index, ...item }));
          send(tool_calls ? { tool_calls } : { content }, tool_calls ? 'tool_calls' : 'stop');
          res.end('data: [DONE]\n\n');
        } catch (error) {
          serverError = error;
          res.destroy();
        }
      });
    });
    try {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      base = 'http://127.0.0.1:' + server.address().port;
      let modules;
      if (managed) {
        class FakeRunner {
          constructor(opts) { onStateChange = opts?.onBackgroundStateChange; }
          getBackgroundManager() {
            return {
              list: () => managedHandles,
              isRecoveredFact: () => false,
              getActiveCount: () => 0,
              stopAll: async () => [],
              dispose: async () => ({ stopped: [], leftToSystem: [], unresolved: [], stoppedHandles: [] }),
              readOutput: () => ({ output: note }),
              stopOwned: async handleId => ({ handleId, status: 'stopped', exitCode: 0, cleanupRequired: false }),
            };
          }
        }
        modules = {
          core: require('../../../src/core/dist'),
          gateway: require('../../../src/gateway/dist'),
          state: require('../../../src/state/dist'),
          workspace: require('../../../src/workspace/dist'),
          gitAdapter: require('../../../src/git-adapter/dist'),
          runner: {
            ...require('../../../src/runner/dist'),
            TrustedShellRunner: FakeRunner,
            createTrustedShellLoopAdapter: () => ({
              execute: async (command, opts) => {
                assert.equal(controller.control('status').open, false, 'browser_close did not release lease');
                assert.equal(BrowserWindow.getAllWindows().length, 0, 'browser window still open');
                const handle = { handleId: 'h-privacy-1', command, cwd: opts.cwd, startTime: new Date().toISOString(),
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
          },
        };
      }
      runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, browser: controller,
        isAutoApproveEnabled: () => true, setAutoApprove() {},
        ...(modules ? { modules } : {}),
        onSnapshotChanged() { if (runtime) views.push(runtime.getSnapshot()); },
        openDatabase(file, options) {
          const db = new Database(file, { ...options, nativeBinding: process.env.A9_BROWSER_TEST_SQLITE_BINDING });
          dbs.push(db);
          return db;
        },
      });
      runtime.setMode('full_access', { autoApprove: true });
      await runtime.configureProvider({ baseUrl: base, model: 'fixture', skipProbe: true });
      const first = await runtime.submitTurn('Open local fixture and inspect');
      if (serverError) throw serverError;
      assert.equal(first.result?.outcome, managed ? 'completed_with_warnings' : 'completed');
      if (!prefill && !overflow && !managed) {
        const typed = await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('document.querySelector("input").value');
        assert.ok(typed === text, 'input event did not deliver the fixture value');
      }
      let second = null;
      if (!overflow && !managed) {
        second = await runtime.submitTurn('Update the plan and read the fixture again');
        if (serverError) throw serverError;
        assert.equal(second.result?.outcome, 'completed');
      }
      views.push(runtime.getSnapshot());
      assert.equal(requests.length, prefill ? 8 : (overflow || managed) ? 4 : 6);

      const dbFile = path.join(dataRoot, 'a9-state.db');
      const db = dbs.find(connection => connection.name === dbFile && !connection.readonly);
      const rows = db.prepare('SELECT event_type, payload_json FROM a9_events ORDER BY id').all();
      const events = type => rows.filter(row => row.event_type === type).map(row => JSON.parse(row.payload_json).data);
      if (closedManagedOrdinary) {
        const expectedOutputs = [note, 'later ' + note];
        assert.deepEqual(events('tool_output').map(e => e.text), expectedOutputs);
        assert.equal(first.result.finalMessage, note);
        return { unchanged: true };
      }
      if (!overflow && !managed) {
        assert.equal(events('plan_updated').length, prefill ? 1 : 3);
        assert.ok(views.some(view => contains(view, '- Data saved again')), 'workbench plan missing');
      }
      if (ordinary) {
        assert.deepEqual([first.result.finalMessage, second.result.finalMessage], [note, note]);
        assert.deepEqual(events('plan_updated').map(({ plan, explanation }) => ({ plan, explanation })), plans);
        assert.deepEqual(events('tool_start').filter(e => e.toolName === 'read').map(e => e.args.path), [filename, filename]);
        assert.ok(contains(requests.at(-1), filename) && contains(requests.at(-1), note));
        return { unchanged: true };
      }
      const needles = [...new Set([text, main])];
      const hit = value => needles.some(needle => contains(value, needle));
      const scan = buffer => needles.some(needle => buffer.includes(needle));
      const wal = scan(fs.readFileSync(dbFile + '-wal'));
      const [checkpoint] = db.pragma('wal_checkpoint(TRUNCATE)');
      assert.equal(checkpoint.busy, 0);
      const checks = {
        workbench: hit(views), followingSSE: hit(requests), output: hit([first, second]),
        tool_start: hit(events('tool_start')), plan_updated: hit(events('plan_updated')),
        tool_output: hit(events('tool_output')), tool_end: hit(events('tool_end')),
        wal, checkpointedDb: scan(fs.readFileSync(dbFile)),
      };
      if (overflow) {
        for (const id of ['overflow-text', 'overflow-snap']) {
          const result = receipt(requests[3], id);
          assert.ok(result.includes('A9_BROWSER_SENSITIVE_SCAN_LIMIT'), 'expected fail-closed limit on ' + id + ': ' + result);
          checks[id] = hit(result);
        }
      }
      if (closedManaged) {
        assert.deepEqual(events('tool_output').map(e => e.text), ['Data saved …', 'later Data saved …']);
        const managedRows = db.prepare('SELECT * FROM a9_managed_processes').all();
        checks.managedRows = hit(managedRows);
      }
      if (prefill) {
        assert.equal(hadAx, !forcedDom, 'capture route');
        assert.equal(hadOopif, true, 'isolated child target');
        for (const [i, id, label] of [[2, 'browser_snapshot2', 'Parent status'], [3, 'browser_text3', 'New status'],
          [4, 'browser_snapshot4', 'Frame status'], [5, 'browser_text5', 'Frame status']]) {
          const result = receipt(requests[i], id);
          assert.ok(result.includes(label), 'missing readable fixture content: ' + label);
          checks[id] = hit(result);
        }
      }
      return checks;
    } finally {
      try { await runtime?.shutdown(); }
      finally {
        controller.shutdown();
        for (const db of dbs) if (db.open) db.close();
        if (server.listening) await new Promise(resolve => server.close(resolve));
      }
    }
  }

  app.whenReady().then(async () => {
    const pids = new Set([process.pid]);
    const sample = () => app.getAppMetrics().forEach(metric => pids.add(metric.pid));
    const sampler = setInterval(sample, 50);
    try {
      const results = {
        ax: await exercise('prefill'),
        dom: await exercise('prefill', true),
        overflow: await exercise('overflow'),
        password: await exercise('password'),
        closedManaged: await exercise('closedManaged'),
        closedManagedOrdinary: await exercise('closedManagedOrdinary'),
        ordinary: await exercise('ordinary'),
      };
      console.log('A9_BROWSER_PRIVACY_PROJECTIONS', JSON.stringify(results));
      assert.ok([results.ax, results.dom, results.overflow, results.password, results.closedManaged]
        .every(checks => Object.values(checks).every(hit => !hit)),
        'plaintext password in a product projection');
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      console.log('A9_BROWSER_PRIVACY_PASS', process.versions.electron);
    } finally {
      clearInterval(sampler);
      sample();
      fs.writeFileSync(path.join(root, 'pids.json'), JSON.stringify([...pids]), 'utf8');
    }
  }).then(() => app.quit(), error => { console.error(error); app.exit(1); });
}
