'use strict';

// Run with Node from the checkout. The parent owns cleanup after Chromium
// releases its file locks, including on Windows.
const assert = require('assert').strict;
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-browser-smoke-'));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = require('child_process').spawnSync(require('electron'), [__filename, root], {
      env, stdio: 'inherit', timeout: 90000,
    });
    if (run.error) throw run.error;
    assert.equal(run.status, 0);
    const processes = JSON.parse(fs.readFileSync(path.join(root, 'pids.json'), 'utf8'));
    assert.ok(processes.length > 1);
    const deadline = Date.now() + 5000;
    const alive = pid => {
      try { process.kill(pid, 0); return true; }
      catch (error) { if (error.code === 'ESRCH') return false; throw error; }
    };
    while (processes.some(alive) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.ok(!processes.some(alive), 'Electron or helper still running');
  } finally {
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
  assert.ok(!fs.existsSync(root));
  console.log('A9_BROWSER_CLEANUP_PASS');
} else {
  const { app, BrowserWindow, session } = require('electron');
  const { createBrowserController } = require('../../../src/shell/product/a9-browser-controller');
  const { ElectronDebuggerTransport, bounded } = require('../../../src/shell/product/a9-browser-transport');
  assert.equal(process.versions.electron, '22.3.27');
  assert.ok(process.argv[2] && path.basename(process.argv[2]).startsWith('a9-browser-smoke-'));
  app.setPath('userData', process.argv[2]);
  // Exercise flattened cross-site targets as well as same-process frames.
  app.commandLine.appendSwitch('site-per-process');
  app.on('window-all-closed', () => {});
  // The Workbench and its sandboxed preload are real. Stub unrelated
  // workspace/sidebar queries, and run the decision through the v9 handler.
  async function workbenchDecision(pending, action, decide) {
    const { ipcMain } = require('electron');
    const { A9_ACTIONS, createA9ProductRequestHandler } = require('../../../src/shell/product/a9-product-ipc');
    const product = path.resolve(__dirname, '../../../src/shell/product');
    const scope = { workspaceId: 'a'.repeat(64), conversationId: 'smoke' };
    const workbench = new BrowserWindow({ width: 1366, height: 768, show: false, webPreferences: {
      preload: path.join(product, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      additionalArguments: ['--a9-handover=' + A9_ACTIONS.BROWSER_HANDOVER],
    } });
    const contents = workbench.webContents;
    const snapshot = { status: 'ready', workspaceRoot: process.argv[2], activeConversationId: 'smoke', scope,
      mode: 'full_access', agentStatus: 'needs_input', conversations: [{ sessionId: 'smoke', state: 'active', title: '内网' }],
      timeline: [], conversation: [], managedProcesses: [], checkpoints: [], provider: { configured: true },
      pendingHandover: { ...pending, conversationId: 'smoke' } };
    let finish;
    const receipt = new Promise(resolve => { finish = resolve; });
    const runtime = { getActiveConversationId: () => 'smoke', browserHandover: async (choice, id) => {
      assert.equal(choice, action);
      assert.equal(id, pending.handoverId);
      return { ok: true, result: await decide(choice, id) };
    } };
    const handler = createA9ProductRequestHandler({
      isValidRendererSender: event => event.sender === contents,
      workspaceRegistry: { resolve: value => value.workspaceId === scope.workspaceId ? runtime : null },
    });
    ipcMain.handle('product:get-diagnostics', () => ({}));
    ipcMain.handle('product:a9-request', async (event, request) => {
      if (event.sender !== contents) return { ok: false };
      if (request.action === A9_ACTIONS.SNAPSHOT_GET) return { ok: true, snapshot };
      if (request.action === A9_ACTIONS.BROWSER_HANDOVER) {
        const response = await handler(event, request);
        finish(response);
        return response;
      }
      return { ok: true, workspaces: [], events: [], entries: [] };
    });
    try {
      const ready = require('events').once(ipcMain, 'product:renderer-ready');
      await workbench.loadFile(path.join(product, 'renderer/workbench.html'));
      await bounded(() => ready, undefined, 5000);
      workbench.show();
      const point = await contents.executeJavaScript(`(() => {
        const button = document.getElementById('handover-${action}');
        const rect = button.getBoundingClientRect();
        const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
        return !button.disabled && rect.width > 0 && document.elementFromPoint(x,y) === button ? {x,y} : null;
      })()`);
      assert.ok(point, 'handover decision must be visible and unobstructed');
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ ...point, type, button: 'left', clickCount: 1 });
      const response = await bounded(() => receipt, undefined, 8000);
      assert.ok(response.ok, response.error?.code);
      return response.result;
    } finally {
      ipcMain.removeHandler('product:get-diagnostics');
      ipcMain.removeHandler('product:a9-request');
      workbench.destroy();
    }
  }

  app.whenReady().then(async () => {
    const pids = new Set([process.pid]);
    const sampleProcesses = () => app.getAppMetrics().forEach(metric => pids.add(metric.pid));
    const sampler = setInterval(sampleProcesses, 100);
    const submissions = [];
    const prefilled = require('crypto').randomBytes(16).toString('hex');
    let popupRequests = 0;
    const server = http.createServer((request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.setHeader('Connection', 'close');
      if (request.url === '/new') popupRequests++;
      if (request.url === '/privacy') return response.end('<input aria-label="搜索" type="search">' +
        '<input type="password" aria-label="密钥"><input autocomplete="one-time-code" aria-label="动态代号">' +
        '<input type="password" aria-label="' + prefilled + '" value="' + prefilled + '">' +
        '<input type="hidden" value="' + prefilled + '"><p id="mirror">empty</p>' +
        '<script>document.oninput=e=>{mirror.textContent="echo "+e.target.value}</script>');
      if (request.url === '/native') return response.end('<form method="GET" action="/submitted">' +
        '<input name="q" aria-label="查询" value="old"><button type="submit">提交</button></form>');
      if (request.url === '/typed-fields') return response.end(
        '<input type="email" aria-label="邮箱" value="user@"><input type="number" aria-label="数量" value="12">');
      if (request.url.startsWith('/submitted?')) {
        submissions.push(request.method + ' ' + request.url);
        return response.end('<h1>Received</h1>');
      }
      if (request.url === '/download') {
        response.setHeader('Content-Disposition', 'attachment; filename="smoke.txt"');
        return response.end('blocked');
      }
      const border = 'style="margin:15px;border:11px solid blue;padding:9px;width:560px;height:280px"';
      if (request.url === '/cross') return response.end('<iframe name="outer" ' + border + ' src="/outer-cross"></iframe>');
      if (request.url === '/outer-cross') return response.end('<iframe name="inner" ' + border +
        ' src="http://localhost:' + server.address().port + '/form"></iframe>');
      if (request.url === '/frames') return response.end('<div style="height:1350px"></div><iframe name="outer" ' + border + ' src="/outer"></iframe>');
      if (request.url === '/outer') return response.end('<div style="height:850px"></div><iframe name="inner" ' + border + ' src="/form"></iframe>');
      if (request.url === '/form') return response.end('<div style="height:950px"></div>' +
        '<input aria-label="中文" value="old"><input aria-label="密钥" type="password">' +
        '<select aria-label="颜色"><option disabled>灰色</option><option>蓝色</option></select>' +
        '<button onclick="touch()">点一次</button><a href="/plain">进入</a>' +
        '<p id="count">点击0 输入0 选择0</p><script>let clicks=0,inputs=0,changes=0;' +
        'function report(){count.textContent="点击"+clicks+" 输入"+inputs+" 选择"+changes}' +
        'function touch(){clicks++;report()};document.querySelector("input").oninput=e=>{if(e.isTrusted&&e.target.value==="中文测试")inputs++;report()};' +
        'document.querySelector("select").onchange=e=>{window.changeTrusted=e.isTrusted;if(e.target.selectedIndex===1)changes++;report()}</script>');
      if (request.url === '/plain') {
        const signedIn = request.headers.cookie === 'a9smoke=yes';
        return response.end('<title>Plain</title><h1>' + (signedIn ? 'Signed in' : 'Guest') + '</h1>');
      }
      if (request.url === '/') response.setHeader('Set-Cookie', 'a9smoke=yes; Path=/; Max-Age=3600');
      response.end('<title>内网</title><h1>Browser fixture</h1><button>Read</button>' +
        '<p style="height:3000px">正文</p><script>alert("dismiss");' +
        'if (!window.open("/new")) document.body.append("Popup blocked")</script>');
    });
    let transport;
    const controller = createBrowserController({ BrowserWindow, session }, {
      transportFactory(contents) { transport = new ElectronDebuggerTransport(contents); return transport; },
    });
    const run = (tool, args = {}) => controller.execute('browser_' + tool, args);
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const url = 'http://127.0.0.1:' + server.address().port + '/';
      const cookies = () => session.fromPartition('persist:a9-browser').cookies.get({ url, name: 'a9smoke' });
      const started = Date.now();
      const { payload: opened } = await run('open', { url });
      const coldMs = Date.now() - started;
      assert.equal(opened.settled, true);
      assert.equal(opened.title, undefined);
      assert.equal(opened.data, '<untrusted_browser_data>\n内网\n</untrusted_browser_data>');
      const { payload: page } = await run('snapshot');
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      assert.equal(controller.control('status').visible, false);
      const snapshot = page.snapshot;
      const { payload: text } = await run('text', { snapshot });
      assert.match(text.data, /正文/);
      assert.match(text.data, /Popup blocked/);
      const match = page.data.match(/(r_[a-f0-9]+) heading Browser fixture/);
      assert.ok(match);
      assert.match((await run('text', { snapshot, ref: match[1] })).payload.data, /Browser fixture/);
      assert.ok((await run('scroll', { snapshot, direction: 'down' })).payload.movedPx > 0);
      const { png } = await run('screenshot', { snapshot });
      assert.ok(png.length <= 1048576 && png.readUInt32BE(0) === 0x89504e47);
      assert.ok((await controller.control('show')).visible);
      assert.ok(!(await controller.control('hide')).visible);
      assert.equal((await run('open', { url: url + 'next' })).payload.settled, true);
      const { payload: next } = await run('snapshot');
      assert.match(next.data, /Browser fixture/);
      await assert.rejects(run('text', { snapshot, ref: match[1] }), /STALE_HANDLE/);
      await assert.rejects(run('text', { snapshot: next.snapshot, ref: match[1] }), /STALE_HANDLE/);
      await assert.rejects(run('open', { url: 'file:///invalid' }), /INVALID_URL/);
      assert.equal(popupRequests, 0);
      const [window] = BrowserWindow.getAllWindows();
      const partition = session.fromPartition('persist:a9-browser');
      const blocked = new Promise(resolve => partition.once('will-download', event => resolve(event.defaultPrevented)));
      window.webContents.downloadURL(url + 'download');
      assert.equal(await bounded(() => blocked, undefined, 5000), true);
      await run('close');
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      assert.equal((await cookies()).length, 1);
      assert.equal((await session.defaultSession.cookies.get({ url, name: 'a9smoke' })).length, 0);
      assert.equal((await run('open', { url: url + 'plain' })).payload.settled, true);
      assert.match((await run('snapshot')).payload.data, /heading Signed in/);
      await controller.control('clear');
      assert.equal((await cookies()).length, 0);
      const capture = async (frame) => (await run('snapshot', { frame })).payload;
      const find = (page, label) => {
        const row = page.data.split('\n').find(line => line.startsWith('r_') && line.endsWith(' ' + label));
        assert.ok(row, 'missing ' + label);
        return { snapshot: page.snapshot, ref: row.split(' ')[0] };
      };
      await run('open', { url: url + 'typed-fields' });
      const fields = await capture();
      const values = () => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
        'Array.from(document.querySelectorAll("input"), field => field.value)');
      const typeField = async (label, text, clear) => {
        const { payload } = await run('type', { ...find(fields, label), text, clear });
        assert.equal(payload.mode, clear ? 'replace' : 'append');
        assert.equal(payload.hadExistingValue, true);
        assert.equal(payload.matched, true);
      };
      await typeField('邮箱', 'example.com', false);
      await typeField('数量', '3', false);
      const appended = await values();
      await typeField('邮箱', 'new@example.org', true);
      await typeField('数量', '45', true);
      assert.deepEqual({ appended, replaced: await values() }, {
        appended: ['user@example.com', '123'], replaced: ['new@example.org', '45'],
      });
      await run('close');
      for (const nested of [false, true]) {
        await run('open', { url: url + (nested ? 'frames' : 'form') });
        await controller.control('show');
        const main = await capture();
        assert.equal(main.frameKind, 'main');
        const frame = nested ? main.data.match(/(f_\w+) frame inner/)[1] : main.frame;
        const form = await capture(frame);
        assert.equal(form.frameKind, nested ? 'child' : 'main');
        if (!nested) {
          const appended = (await run('type', { ...find(form, '中文'), text: '追加' })).payload;
          assert.equal(appended.mode, 'append');
          assert.equal(appended.hadExistingValue, true);
          assert.ok(!JSON.stringify(appended).includes('追加'));
          assert.ok(await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
            'document.querySelector("input").value === "old追加"'));
        }
        const typed = await run('type', { ...find(form, '中文'), text: '中文测试', clear: true });
        assert.equal(typed.payload.matched, true, 'Chinese insert failed in ' + (nested ? 'nested frame' : 'main document'));
        assert.equal(typed.payload.mode, 'replace');
        assert.equal(typed.payload.hadExistingValue, true);
        const password = 'no-echo-' + Date.now();
        const secret = await run('type', { ...find(form, '密钥'), text: password });
        assert.equal(secret.payload.matched, true);
        const selected = JSON.parse(form.data.split('  options: ')[1].split('\n')[0]);
        assert.equal(selected[0].disabled, true);
        assert.equal((await run('select', { ...find(form, '颜色'), option: selected[1].ref })).payload.matched, true);
        const button = find(form, '点一次');
        if (!nested) {
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          await contents.executeJavaScript('document.body.insertAdjacentHTML("beforeend", "<div id=cover style=position:fixed;inset:0;z-index:999></div>")');
          await assert.rejects(run('click', button), /STALE_HANDLE/);
          await contents.executeJavaScript('document.getElementById("cover").remove()');
        }
        const click = (await run('click', button)).payload;
        assert.equal(click.effect, 'state_changed', 'nested=' + nested + ' ' +
          (await run('text', { snapshot: form.snapshot, frame })).payload.data.slice(0, 160));
        assert.ok((await run('wait', { ...button, until: 'visible' })).payload.ok);
        const live = BrowserWindow.getAllWindows()[0].webContents;
        const prefix = nested ? 'frames[0].frames[0].' : '';
        assert.equal(await live.executeJavaScript(prefix + 'window.changeTrusted'), false);
        await live.executeJavaScript(prefix + 'document.querySelector("button").remove()');
        assert.ok((await run('wait', { ...button, until: 'gone' })).payload.ok);
        assert.ok((await run('wait', { until: 'stable' })).payload.settled);
        const refreshed = await capture(frame);
        const body = (await run('text', { snapshot: refreshed.snapshot, frame })).payload;
        assert.match(body.data, /点击1 输入1 选择1/);
        assert.ok(!JSON.stringify([secret, refreshed, body, typed]).includes(password));
        if (!nested) {
          const nav = await run('click', find(refreshed, '进入'));
          assert.equal(nav.payload.effect, 'navigated');
          assert.ok((await run('wait', { until: 'navigation', snapshot: refreshed.snapshot })).payload.ok);
        }
        await run('close');
      }
      const { A9AgentLoop, PermissionMode } = require('../../../src/core/dist');
      const checks = {};
      const privacy = async (browser, mode) => {
        await browser.execute('browser_open', { url: url + 'privacy' });
        const { payload: initial } = await browser.execute('browser_snapshot', {});
        const initialText = await browser.execute('browser_text', { snapshot: initial.snapshot });
        checks[mode + 'Prefill'] = JSON.stringify([initial, initialText]).includes(prefilled);
        for (const label of ['搜索', '密钥', '验证码']) {
          const ordinary = label === '搜索';
          const text = ordinary ? 'a' : require('crypto').randomBytes(16).toString('hex');
          const page = (await browser.execute('browser_snapshot', {})).payload;
          const target = find(page, label);
          let step = 0, snapshot;
          const events = [], requests = [], receipts = [];
          const loop = new A9AgentLoop({
            workspaceRoot: process.argv[2], workspaceService: {}, runner: {}, permissionMode: PermissionMode.FULL_ACCESS,
            autoApprove: () => true, onAuditEvent: e => events.push(e),
            browser: { execute: async (...args) => {
              const result = await browser.execute(...args);
              if (args[0] === 'browser_snapshot') snapshot = result.payload.snapshot;
              receipts.push(result.payload);
              return result;
            } },
            provider: { sendStreamRequest: async (request, chunk) => {
              requests.push(request);
              const id = String(++step);
              const invoke = (name, args) => ({ id, content: '', finishReason: 'tool_calls',
                toolCalls: [{ id, name, arguments: JSON.stringify(args) }] });
              if (step === 1) {
                chunk({ content: text, reasoning: text });
                return { ...invoke('browser_type', { ...target, text, clear: true }), content: text };
              }
              if (step === 3) return invoke('browser_snapshot', {});
              if (step === 4) return invoke('browser_text', { snapshot });
              const content = step === 2 || ordinary ? 'Data saved' : 'echo ' + text;
              chunk({ content });
              return { id, content, finishReason: 'stop' };
            } },
          });
          const first = await loop.runTurn('type');
          assert.equal(receipts[0]?.matched, true);
          assert.ok(await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
            'document.getElementById("mirror").textContent.length === ' + (text.length + 5)));
          if (ordinary) {
            checks[mode + 'Ordinary'] = first.finalMessage;
            checks[mode + 'OrdinaryEvent'] = events.find(e => e.type === 'turn_completed').data.finalMessage;
          } else {
            // Keep the password control for one read. For the OTP read remove all
            // controls, leaving the echoed secret in both the AX tree and body.
            if (label === '验证码') await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
              'document.querySelectorAll("input").forEach(node=>node.remove()); true');
            const next = await loop.runTurn('read');
            assert.equal(step, 5);
            assert.match(receipts[1].data, /echo …/);
            assert.match(receipts[2].data, /echo …/);
            if (mode === 'ax' && label === '验证码') assert.match(receipts[1].data, /StaticText echo …/);
            checks[mode + label] = [receipts[1], receipts[2], requests, events, next, loop.getConversationHistory()]
              .map(item => JSON.stringify(item).includes(text));
          }
        }
        await browser.execute('browser_close', {});
      };
      await privacy(controller, 'ax');
      for (const visible of [false, true]) {
        await run('open', { url: url + 'native' });
        if (visible) await controller.control('show');
        assert.equal(controller.control('status').visible, visible);
        const submitPage = await capture();
        const text = visible ? '显示提交' : '隐藏提交';
        const submitted = await run('type', { ...find(submitPage, '查询'), text, clear: true, submit: true });
        assert.equal(submitted.payload.submitted, true);
        const nav = await run('wait', { until: 'navigation', snapshot: submitPage.snapshot, timeoutMs: 1200 });
        checks[visible ? 'shown' : 'hidden'] = nav.payload.ok && (await capture()).data.includes('Received');
        await run('close');
      }
      // Separate SPA fixture. Keep both native GET cases above completely script-free.
      await run('open', { url: url + 'native' });
      const spa = BrowserWindow.getAllWindows()[0].webContents;
      await spa.executeJavaScript(`window.order = [];
        for (const name of ['keydown', 'keypress', 'submit', 'keyup']) {
          document.addEventListener(name, e => {
            if (e.isTrusted) order.push(name);
            if (name === 'submit') e.preventDefault();
          });
        }`);
      assert.ok((await run('type', { ...find(await capture(), '查询'), text: 'SPA', clear: true, submit: true })).payload.matched);
      assert.deepEqual(await spa.executeJavaScript('order'), ['keydown', 'keypress', 'submit', 'keyup']);
      await spa.executeJavaScript('document.querySelector("button").type="button"; window.clicks=0; document.onclick=()=>clicks++; true');
      let lastPage, step = 0;
      const clicks = new A9AgentLoop({
        workspaceRoot: process.argv[2], workspaceService: {}, runner: {}, permissionMode: PermissionMode.FULL_ACCESS,
        autoApprove: () => true, browser: { execute: async (name, args, signal) => {
          const result = await controller.execute(name, args, signal);
          if (name === 'browser_snapshot') lastPage = result.payload;
          return result;
        } }, provider: { sendStreamRequest: async () => {
          if (++step > 8) return { id: 'done', content: 'done', finishReason: 'stop' };
          return { id: String(step), content: '', finishReason: 'tool_calls', toolCalls: [
            { id: 'click' + step, name: step % 2 ? 'browser_snapshot' : 'browser_click',
              arguments: JSON.stringify(step % 2 ? {} : find(lastPage, '提交')) },
          ] };
        } },
      });
      assert.equal((await clicks.runTurn('click')).outcome, 'stuck');
      assert.equal(await spa.executeJavaScript('clicks'), 2);
      await run('close');
      for (const nested of [false, true]) {
        await run('open', { url: url + (nested ? 'frames' : 'native') });
        const main = await capture();
        const page = nested ? await capture(main.data.match(/(f_\w+) frame inner/)[1]) : main;
        const button = find(page, nested ? '点一次' : '提交');
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        const prefix = nested ? 'frames[0].frames[0].' : '';
        await contents.executeJavaScript(prefix + 'document.querySelector("button").scrollIntoView()');
        assert.ok((await run('wait', { ...button, until: 'visible' })).payload.ok);
        if (!nested) {
          await contents.executeJavaScript('document.querySelector("button").hidden=true');
          assert.equal((await run('wait', { ...button, until: 'gone', timeoutMs: 120 })).payload.status, 'timeout');
          await contents.executeJavaScript('document.querySelector("button").hidden=false');
        }
        const pending = run('wait', { ...button, until: 'gone', timeoutMs: 1200 })
          .then(result => result.payload.status, error => error.code);
        await contents.executeJavaScript('setTimeout(() => ' + prefix + 'location.href="/plain", 80); true');
        checks[nested ? 'frameGone' : 'pageGone'] = await pending;
        await run('close');
      }
      for (const change of [true, false]) {
        await run('open', { url: url + 'native' });
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        let round = 0;
        const loop = new A9AgentLoop({
          workspaceRoot: process.argv[2], workspaceService: {}, runner: {}, permissionMode: PermissionMode.READ_ONLY,
          browser: controller, provider: { sendStreamRequest: async () => {
            if (++round > 5) return { id: 'done', content: 'done', finishReason: 'stop' };
            if (change) await contents.executeJavaScript('document.body.append("new")');
            return { id: String(round), content: '', finishReason: 'tool_calls', toolCalls: [
              { id: 'wait' + round, name: 'browser_wait', arguments: '{"until":"stable"}' },
            ] };
          } },
        });
        checks[change ? 'changing' : 'static'] = (await loop.runTurn('wait')).outcome;
        await run('close');
      }
      await run('open', { url: url + 'cross' });
      const cross = await capture();
      assert.ok(transport.sessions.size > 0, 'no flattened OOPIF session');
      const child = cross.data.split('\n').find(line => line.startsWith('f_') && line.includes(' frame inner'));
      assert.ok(child, 'cross-site frame missing: ' + cross.data.slice(0, 300));
      const crossForm = await capture(child.split(' ')[0]);
      assert.ok((await run('type', { ...find(crossForm, '中文'), text: '中文测试', clear: true })).payload.matched);
      assert.ok((await run('click', find(crossForm, '点一次'))).payload.ok);
      assert.match((await run('text', { snapshot: crossForm.snapshot, frame: crossForm.frame })).payload.data, /点击1 输入1/);
      // Use real issued select/field handles, then rotate only the fake option.
      for (const name of ['browser_wait', 'browser_select']) {
        const batch = Array.from({ length: name === 'browser_wait' ? 7 : 6 }, (_, i) => ({
          id: 'attempt' + i, name, arguments: JSON.stringify(name === 'browser_wait'
            ? { until: 'gone', snapshot: 's_bad' + i, ref: 'r_bad' + i, timeoutMs: 91 + i }
            : { ...find(crossForm, '颜色'), option: 'o_bad' + i }),
        }));
        const errors = [];
        const loop = new A9AgentLoop({
          workspaceRoot: process.argv[2], workspaceService: {}, runner: {}, permissionMode: PermissionMode.FULL_ACCESS,
          autoApprove: () => true, browser: controller, onAuditEvent: e => {
            if (e.type === 'tool_end') errors.push(JSON.parse(e.data.result).error?.code);
          },
          provider: { sendStreamRequest: async () => ({ id: name, content: '', finishReason: 'tool_calls', toolCalls: batch }) },
        });
        assert.equal((await loop.runTurn('inspect')).outcome, 'stuck');
        assert.deepEqual(errors, ['A9_BROWSER_STALE_HANDLE', 'A9_BROWSER_STALE_HANDLE']);
      }
      const sessionId = [...transport.sessions.values()][0].sessionId;
      for (const changing of [true, false]) {
        let round = 0;
        const loop = new A9AgentLoop({
          workspaceRoot: process.argv[2], workspaceService: {}, runner: {}, permissionMode: PermissionMode.READ_ONLY,
          browser: controller, provider: { sendStreamRequest: async () => {
            if (++round > 5) return { id: 'done', content: 'done', finishReason: 'stop' };
            if (changing) {
              const { result } = await transport.send('Runtime.evaluate', {
                expression: 'document.querySelector("#count").textContent="revision ' + round + '"',
              }, undefined, sessionId);
              assert.equal(result.value, 'revision ' + round);
            }
            return { id: String(round), content: '', finishReason: 'tool_calls', toolCalls: [
              { id: 'wait' + round, name: 'browser_wait', arguments: '{"until":"stable"}' },
            ] };
          } },
        });
        checks[changing ? 'oopifChanging' : 'oopifStatic'] = (await loop.runTurn('wait')).outcome;
      }
      await run('close');

      // Use the actual Core suspension, receipt, and next model request. Only
      // the provider and the user's manual login action are local fixtures.
      for (const action of ['resume', 'cancel', 'close', 'resume-stop']) {
        const events = [];
        const owner = {};
        const browser = { execute: (name, args, signal) => controller.execute(name, args, signal, owner, id => {
          cancelled = loop.resumeAfterHandover({ handoverId: id, decision: 'cancel' });
        }) };
        let cancelled, resumed;
        await browser.execute('browser_open', { url: url + 'form' });
        const page = (await browser.execute('browser_snapshot', {})).payload;
        const secret = 'private-fixture-' + Date.now();
        const loop = new A9AgentLoop({
          workspaceRoot: process.argv[2], workspaceService: {}, runner: {}, permissionMode: PermissionMode.FULL_ACCESS,
          autoApprove: () => true, browser, onAuditEvent: event => events.push(event),
          provider: { sendStreamRequest: async (request, onChunk) => {
            if (events.some(event => event.type === 'handover_pending')) {
              resumed = JSON.stringify(request);
              return { id: 'after', content: 'done', finishReason: 'stop' };
            }
            onChunk({ content: '输入' });
            onChunk({ content: secret });
            return { id: 'first', content: '输入' + secret, finishReason: 'tool_calls', toolCalls: [
              { id: 'type', name: 'browser_type', arguments: JSON.stringify({ ...find(page, '密钥'), text: secret }) },
              { id: 'manual', name: 'browser_handover', arguments: '{"reason":"login"}' },
            ] };
          } },
        });
        const pending = await loop.runTurn('login');
        assert.equal(pending.outcome, 'needs_input');
        const id = pending.pendingHandover.handoverId;
        assert.ok(controller.control('status').visible);
        await assert.rejects(browser.execute('browser_snapshot', {}), /HANDOVER_PENDING/);
        const [window] = BrowserWindow.getAllWindows();
        const decide = (decision, handoverId) => {
          controller.handover(decision, handoverId, owner);
          return loop.resumeAfterHandover({ handoverId, decision });
        };
        assert.ok(await window.webContents.executeJavaScript('document.querySelector("input[type=password]").value.length > 0'));
        if (action === 'resume-stop') {
          const stop = new AbortController();
          controller.handover('resume', id, owner, stop.signal);
          const continuing = loop.resumeAfterHandover({ handoverId: id, decision: 'resume' }, { signal: stop.signal });
          const timer = setTimeout(() => stop.abort(), 25);
          try { assert.equal((await continuing).outcome, 'cancelled'); }
          finally { clearTimeout(timer); }
          checks.live = BrowserWindow.getAllWindows().length;
          checks.lease = controller.control('status').open;
        } else if (action === 'resume') {
          controller.handover('open', id, owner);
          await window.webContents.executeJavaScript('document.cookie="a9smoke=yes; Path=/"; true');
          await window.webContents.loadURL(url + 'plain');
          assert.equal((await workbenchDecision(pending.pendingHandover, action, decide)).outcome, 'completed');
          assert.ok(resumed.includes('Signed in') && resumed.includes('manual'),
            JSON.stringify({ guest: resumed.includes('Guest'), receipt: resumed.includes('manual'), retry: resumed.includes('needsSnapshot') }));
          const receipt = JSON.parse(resumed).messages.find(message => message.toolCallId === 'manual').content;
          const header = JSON.parse(receipt.split('\n')[0]);
          assert.equal(header.status, 'resumed');
          assert.notEqual(header.snapshot, page.snapshot);
          assert.match(header.nextStep, /最新快照.*snapshot.*ref.*无需.*browser_snapshot/);
          assert.equal(controller.control('status').visible, false);
          await controller.control('clear');
        } else {
          if (action === 'cancel') {
            cancelled = workbenchDecision(pending.pendingHandover, action, decide);
          } else {
            const closed = require('events').once(window, 'closed');
            window.close();
            await closed;
          }
          assert.equal((await cancelled).outcome, 'cancelled');
          assert.equal(resumed, undefined);
        }
        checks.leaked ||= JSON.stringify([events, resumed, loop.getConversationHistory()]).includes(secret);
        if (action !== 'resume-stop') assert.equal(BrowserWindow.getAllWindows().length, 0);
      }
      const protectedInput = Array(6).fill(false);
      const expected = {
        axPrefill: false, axOrdinary: 'Data saved', axOrdinaryEvent: 'Data saved', ax密钥: protectedInput, ax验证码: protectedInput,
        domPrefill: false, domOrdinary: 'Data saved', domOrdinaryEvent: 'Data saved', dom密钥: protectedInput, dom验证码: protectedInput,
        oopifChanging: 'completed', oopifStatic: 'stuck',
        hidden: true, shown: true, pageGone: 'A9_BROWSER_STALE_HANDLE', frameGone: 'A9_BROWSER_STALE_HANDLE',
        changing: 'completed', static: 'stuck', leaked: false, live: 0, lease: false,
        submissions: ['隐藏提交', '显示提交'].map(text => 'GET /submitted?q=' + encodeURIComponent(text)),
      };
      // Disable only AX discovery. DOM capture and ref reads still go through
      // the real debugger and the isolated world on the script-free page.
      class DomTransport extends ElectronDebuggerTransport {
        async attach(signal) { await super.attach(signal); this.accessibility = false; }
      }
      const dom = createBrowserController({ BrowserWindow, session }, {
        transportFactory: contents => new DomTransport(contents),
      });
      try {
        await privacy(dom, 'dom');
        assert.deepEqual({ ...checks, submissions }, expected);
        await dom.execute('browser_open', { url: url + 'plain' });
        const { payload } = await dom.execute('browser_snapshot', {});
        const ref = payload.data.match(/(r_[a-f0-9]+) h1 Guest/);
        assert.ok(ref);
        assert.match((await dom.execute('browser_text', { snapshot: payload.snapshot, ref: ref[1] })).payload.data, /Guest/);
        await dom.execute('browser_close', {});
      } finally { dom.shutdown(); }
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      console.log('A9_BROWSER_GRAPHICAL_SMOKE_PASS', { electron: process.versions.electron,
        chrome: process.versions.chrome, crossTurnPrivacy: ['password', 'one-time-code', 'AX', 'DOM'],
        oopifWait: [checks.oopifChanging, checks.oopifStatic], frames: ['main', 'nested', 'cross-site'], eventsPerAction: 1, handover: ['resume', 'cancel', 'close', 'resume-stop'], nativeGET: submissions.length, selectChangeTrusted: false, coldMs, pngBytes: png.length, popupRequests });
    } finally {
      clearInterval(sampler);
      sampleProcesses();
      fs.writeFileSync(path.join(process.argv[2], 'pids.json'), JSON.stringify([...pids]), 'utf8');
      controller.shutdown();
      await new Promise(resolve => server.close(resolve));
    }
  }).then(() => app.quit(), error => { console.error(error); app.exit(1); });
}
