'use strict';
// Actual product main/preload/IPC/runtime/SQLite; only the model and native
// directory picker are bounded local fixtures. Node parent owns all sandboxes.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const cp = require('child_process'), assert = require('assert'), crypto = require('crypto');
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const product = path.resolve(__dirname, '../../product');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function write(file, value) { fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' }); }
async function parent() {
  const out = arg('out'), electron = arg('electron'), native = arg('native');
  if (!out || !electron || !native || fs.existsSync(out)) throw new Error('NEW_OUTPUT_AND_RUNTIME_PATHS_REQUIRED');
  fs.mkdirSync(out, { recursive: true });
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'win7-a9-52-product-')));
  const a = path.join(temporary, 'A 中文'), b = path.join(temporary, 'B space');
  for (const workspace of [a, b]) { fs.mkdirSync(workspace); fs.writeFileSync(path.join(workspace, 'note.txt'), 'preserve\n', 'utf8'); }
  const report = { status: 'RUNNING', evidence: 'Mac development Electron22 product source', win7: 'NOT_PERFORMED', packaged: 'NOT_PERFORMED',
    sourceCommit: cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: product, encoding: 'utf8' }).trim(), sourceDirty: true,
    externalModelRequests: 0, picker: 'native dialog fixture returning real directories', phases: [], requests: [] };
  const held = new Map(), sockets = new Set(); let child = null;
  const send = (res, delta, reason = 'stop') => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  };
  const release = prompt => {
    const res = held.get(prompt); if (!res || res.destroyed) throw new Error('NO_HELD_REQUEST ' + prompt); held.delete(prompt);
    if (prompt.endsWith('-ASK-ANSWER')) {
      send(res, { content: prompt + ' completed' });
      return;
    }
    const tool = prompt.endsWith('-ASK') ? { name: 'ask_user', arguments: JSON.stringify({ prompt: `确认 ${prompt}` }) }
      : prompt.endsWith('-SHELL') ? { name: 'shell', arguments: JSON.stringify({ command: `printf '%s' '${prompt}' > shell-result.txt; pwd` }) }
      : prompt === 'A9-71-B-READ' ? { name: 'read', arguments: '{"path":"note.txt"}' }
      : { name: 'write', arguments: JSON.stringify({ path: prompt === 'A9-77-OLD' ? 'keep.txt' : 'result.txt', content: prompt }) };
    const tools = prompt === 'A9-71-B-WRITE' ? [{ name: 'read', arguments: '{"path":"result.txt"}' }, tool]
      : prompt.includes('A9-77-NEW') ? [{ name: 'update_plan', arguments: '{"plan":"按新要求写入结果"}' }, tool] : [tool];
    send(res, { tool_calls: tools.map((fn, index) => ({ index, id: `call-${prompt}-${index}`, function: fn })) }, 'tool_calls');
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/facts') { res.end(JSON.stringify({ held: [...held.keys()], requests: report.requests })); return; }
      if (url.pathname === '/release') { try { release(url.searchParams.get('prompt')); res.end('ok'); } catch (error) { res.writeHead(400); res.end(error.message); } return; }
    }
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        if (data.tools?.[0]?.function?.name === 'probe_test_echo') {
          send(res, { tool_calls: [{ index: 0, id: 'probe', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } }] }, 'tool_calls'); return;
        }
        const prompt = data.messages.filter(item => item.role === 'user').pop().content;
        const fact = { prompt, startedAt: Date.now(), endedAt: null, tools: (data.tools || []).map(item => item.function.name) }; report.requests.push(fact);
        res.once('close', () => { fact.endedAt = Date.now(); if (held.get(prompt) === res) held.delete(prompt); });
        const lastUser = data.messages.map(item => item.role).lastIndexOf('user');
        const tool = data.messages.slice(lastUser + 1).find(item => item.role === 'tool');
        if (tool) {
          if (prompt === 'A9-77-OLD') {
            held.set('A9-77-OLD-NEXT', res);
            res.once('close', () => { if (held.get('A9-77-OLD-NEXT') === res) held.delete('A9-77-OLD-NEXT'); });
            return;
          }
          if (prompt.endsWith('-ASK')) {
            held.set(prompt + '-ANSWER', res);
            res.once('close', () => { if (held.get(prompt + '-ANSWER') === res) held.delete(prompt + '-ANSWER'); });
            return;
          }
          if (prompt === 'A9-71-B-READ') fact.readContent = String(tool.content).includes('preserve');
          send(res, { content: prompt + ' completed' });
        }
        else held.set(prompt, res);
      } catch (error) { report.providerError = error.message; res.writeHead(500); res.end('fixture failed'); }
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const fixture = `http://127.0.0.1:${server.address().port}`;
    const phases = arg('steering-only') ? ['steering']
      : arg('same-workspace') ? ['same-workspace'] : arg('geometry-only') ? ['geometry'] : ['first', 'restart'];
    for (const phase of phases) {
      const env = { ...process.env, WIN7AGENT_A9_DATAROOT: path.join(temporary, 'data'), WIN7AGENT_A9_ELECTRON_SQLITE: native };
      for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'WIN7AGENT_A9_WORKSPACE', 'WIN7AGENT_PORTABLE']) delete env[key];
      const log = fs.openSync(path.join(out, phase + '.log'), 'wx');
      const args = [__filename, `--phase=${phase}`, `--temporary=${temporary}`, `--fixture=${fixture}`, `--out=${out}`, ...(phase !== 'restart' ? [`--a9-smoke-workspace=${a}`] : [])];
      const result = await new Promise((resolve, reject) => {
        child = cp.spawn(electron, args, { env, stdio: ['ignore', log, log] });
        const timeout = setTimeout(() => child.kill('SIGKILL'), 75000);
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('close', (code, signal) => { clearTimeout(timeout); child = null; resolve({ code, signal }); });
      }).finally(() => fs.closeSync(log));
      const detail = JSON.parse(fs.readFileSync(path.join(out, phase + '.json'), 'utf8'));
      report.phases.push({ phase, ...result, detail }); assert.strictEqual(result.code, 0, detail.error); assert.strictEqual(detail.status, 'PASS', detail.error);
    }
    if (arg('steering-only')) {
      assert(fs.readFileSync(path.join(a, 'result.txt'), 'utf8').includes('A9-77-NEW'));
      assert.strictEqual(fs.readFileSync(path.join(a, 'keep.txt'), 'utf8'), 'A9-77-OLD');
    } else if (arg('same-workspace')) {
      assert.strictEqual(fs.readFileSync(path.join(a, 'result.txt'), 'utf8'), 'A9-71-A-WRITE');
    } else if (!arg('geometry-only')) {
    assert.strictEqual(fs.readFileSync(path.join(b, 'result.txt'), 'utf8'), 'B-WRITE');
    assert.strictEqual(fs.readFileSync(path.join(a, 'result.txt'), 'utf8'), 'A-WRITE');
    assert.strictEqual(fs.readFileSync(path.join(a, 'shell-result.txt'), 'utf8'), 'A-SHELL');
    assert.strictEqual(fs.readFileSync(path.join(b, 'shell-result.txt'), 'utf8'), 'B-SHELL');
    }
    const Database = require('better-sqlite3');
    const db = new Database(path.join(temporary, 'data', 'a9-state.db'), { readonly: true });
    try {
      report.sqlite = { integrity: db.pragma('integrity_check', { simple: true }),
        active: ['tasks', 'turns', 'runs'].map(table => db.prepare(`SELECT COUNT(*) n FROM a9_${table} WHERE status='active'`).get().n),
        locks: db.prepare('SELECT COUNT(*) n FROM a9_workspace_locks').get().n };
      assert.strictEqual(report.sqlite.integrity, 'ok'); assert(report.sqlite.active.every(count => count === 0)); assert.strictEqual(report.sqlite.locks, 0);
    } finally { db.close(); }
    report.sourceFiles = ['main.js', 'preload.js', 'a9-product-ipc.js', 'a9-workspace-registry.js', 'a9-agent-runtime.js', 'renderer/a9-workbench.js', 'renderer/workbench.html', 'renderer/a9-workbench.css'].map(file => ({ file, sha256: sha(path.join(product, file)) }));
    if (arg('steering-only')) {
      for (const file of ['../../core/dist/a9-agent-loop.js', '../../state/dist/a9-persistence.js']) {
        report.sourceFiles.push({ file, sha256: sha(path.resolve(product, file)) });
      }
    }
    report.status = 'PASS';
  } catch (error) { report.status = 'FAIL'; report.error = error.stack; }
  finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    assert(!child); fs.rmSync(temporary, { recursive: true, force: true });
    report.temporaryRemoved = !fs.existsSync(temporary); write(path.join(out, 'RESULT.json'), report);
  }
  console.log(JSON.stringify({ status: report.status, error: report.error, phases: report.phases.length, requests: report.requests.length }));
  process.exitCode = report.status === 'PASS' ? 0 : 1;
}
async function child() {
  const { app, BrowserWindow, dialog } = require('electron');
  const temporary = arg('temporary'), phase = arg('phase'), out = arg('out'), fixture = arg('fixture');
  app.setPath('userData', path.join(temporary, 'profile')); app.setPath('crashDumps', path.join(temporary, 'crashes')); app.disableHardwareAcceleration();
  let nextDirectory = path.join(temporary, 'B space');
  dialog.showOpenDialog = async (_window, options) => options.properties.includes('openFile')
    ? { canceled: false, filePaths: ['/bin/bash'] }
    : nextDirectory ? { canceled: false, filePaths: [nextDirectory] } : { canceled: true, filePaths: [] };
  const report = { status: 'RUNNING', runtime: process.versions, checks: [], errors: [] }; let win;
  const evaluate = (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const until = async (check, label) => { const end = Date.now() + 10000; while (Date.now() < end) { if (await check()) return; await delay(20); } throw new Error('TIMEOUT ' + label); };
  const control = route => new Promise((resolve, reject) => http.get(fixture + route, res => { let text = ''; res.on('data', chunk => { text += chunk; }); res.on('end', () => res.statusCode === 200 ? resolve(route === '/facts' ? JSON.parse(text) : text) : reject(new Error(text))); }).on('error', reject));
  const snapshot = async () => { const response = await evaluate(() => window.win7Agent.a9.snapshot()); assert(response.ok, JSON.stringify(response)); return response.snapshot; };
  const refresh = () => evaluate(() => window.win7AgentA9Workbench.refreshSnapshot());
  const click = id => evaluate(value => document.getElementById(value).click(), id);
  const input = value => evaluate(text => { const el = document.getElementById('task-prompt'); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const submit = async prompt => { await input(prompt); await until(() => evaluate(() => !document.getElementById('run-task').disabled), 'send enabled'); await click('run-task'); await until(async () => (await control('/facts')).held.includes(prompt), 'request ' + prompt); };
  const check = async (name, run) => {
    const detail = await run();
    report.checks.push({ name, status: 'PASS', detail });
    return detail;
  };
  // A9-52 inbox: another workspace is reached by clicking one of its inbox rows; the row must be enabled.
  const selectWorkspace = async id => {
    if ((await snapshot()).scope.workspaceId === id) return;
    // A settled conversation sits in the collapsed "已结束" group; expand it the way a user would.
    await evaluate(value => {
      const rows = [...document.querySelectorAll('#conversation-list .conversation-row')];
      const toggle = document.querySelector('#conversation-list .conversation-group-toggle[aria-expanded="false"]');
      if (!rows.some(row => row.dataset.workspaceId === value) && toggle) toggle.click();
    }, id);
    await until(() => evaluate(value => [...document.querySelectorAll('#conversation-list .conversation-row')]
      .some(row => row.dataset.workspaceId === value && !row.disabled), id), 'inbox row enabled ' + id);
    await evaluate(value => [...document.querySelectorAll('#conversation-list .conversation-row')]
      .find(row => row.dataset.workspaceId === value && !row.disabled).click(), id);
    await until(() => evaluate(async value => { const response = await window.win7Agent.a9.snapshot(); return response.ok && response.snapshot.scope.workspaceId === value; }, id), 'workspace selected');
    await until(() => evaluate(value => [...document.querySelectorAll('#conversation-list .conversation-row')]
      .some(row => row.dataset.workspaceId === value && row.getAttribute('aria-current') === 'true'), id), 'inbox row current');
  };
  // Closing is offered in the filter menu for every opened workspace, including background ones.
  const closeWorkspace = async id => {
    await click('conversation-filter');
    await until(() => evaluate(value => !document.getElementById('workspace-menu').hidden
      && [...document.querySelectorAll('.workspace-menu-close')].some(button => button.dataset.workspaceId === value && !button.disabled), id), 'close entry ' + id);
    await evaluate(value => [...document.querySelectorAll('.workspace-menu-close')].find(button => button.dataset.workspaceId === value).click(), id);
    assert(await evaluate(() => document.getElementById('workspace-close-dialog').open && document.getElementById('workspace-menu').hidden));
    await click('workspace-close-confirm');
    await until(() => evaluate(() => !document.getElementById('workspace-close-dialog').open), 'close dialog closed');
  };
  const responsive = async () => {
        const facts = []; win.setMinimumSize(500, 400);
        for (const [width, height] of [[1366, 768], [1079, 540], [900, 540], [780, 540]]) {
          win.setPosition(0, 0); win.setContentSize(width, height);
          await until(() => evaluate((w, h) => innerWidth === w && innerHeight === h, width, height), 'viewport');
          await evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await evaluate(() => { const button = document.getElementById('open-navigation'); if (button.getAttribute('aria-expanded') !== 'true') button.click(); });
          await evaluate(async () => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
          const detail = await evaluate(() => {
            const hit = el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); };
            const list = document.getElementById('conversation-list'), filter = document.getElementById('conversation-filter'), add = document.getElementById('conversation-new');
            const rows = [...list.querySelectorAll('.conversation-row')];
            const rowHits = rows.map(row => {
              row.scrollIntoView({ block: 'nearest' });
              const current = row.getAttribute('aria-current') === 'true';
              return { current, disabled: row.disabled, buttonHit: hit(row), parentHit: hit(row.parentElement) };
            });
            // Budget uses the taller two-line row (min 44px) even when only compact settled rows are rendered.
            const rowHeight = Math.max(44, ...rows.map(row => row.getBoundingClientRect().height));
            return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
              railOpen: document.getElementById('navigation-rail').className, expanded: document.getElementById('open-navigation').getAttribute('aria-expanded'),
              rows: rows.length, rowHeight, listHeight: list.clientHeight,
              // One group head stays visible above the rows; each row also has a 2px list-item margin.
              rowCapacity: rowHeight ? Math.floor((list.clientHeight - 8 - (list.querySelector('.conversation-group-head, .conversation-group-toggle')?.getBoundingClientRect().height || 0)) / (rowHeight + 2)) : 0,
              filterHit: hit(filter), newHit: hit(add),
              // A9-56 puts the context menu hit target on the current, disabled row's list item.
              rowsHit: rowHits.every(row => row.current && row.disabled ? row.parentHit : row.buttonHit), rowHits,
              // A9-56 (ADR-0324): the in-composer directory bar is removed; the header entry carries the directory.
              composerWorkspace: !document.getElementById('composer-workspace') };
          });
          assert(detail.filterHit && detail.newHit && detail.rowsHit && detail.scrollWidth <= width && detail.composerWorkspace, JSON.stringify(detail));
          // U02 budget: at least four conversation rows fit at 1366x768 and at the 125% DPI equivalent 1079x540.
          if (width >= 1079) assert(detail.rowCapacity >= 4, JSON.stringify(detail));
          facts.push(detail);
          if (width === 780 || width === 1079 || width === 1366) fs.writeFileSync(path.join(out, `inbox-${width}.png`), (await win.webContents.capturePage()).toPNG());
        }
        return facts;
  };
  app.on('web-contents-created', (_event, contents) => {
    contents.on('preload-error', (_event, _file, error) => report.errors.push(error.message));
    contents.on('console-message', (_event, level, message) => { if (level >= 3) report.errors.push(message); });
  });
  require(path.join(product, 'main.js'));
  try {
    await app.whenReady();
    await until(() => { win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/renderer/workbench.html')); return win && !win.webContents.isLoading(); }, 'product window');
    await until(async () => (await snapshot()).status === 'ready', 'runtime');
    if (phase === 'geometry') {
      await evaluate(() => { document.querySelector('input[name="a9-mode-choice"][value="read_only"]').checked = true; document.getElementById('a9-mode-apply').click(); });
      await until(async () => (await snapshot()).mode === 'read_only', 'geometry mode');
      await check('responsive_directory_and_composer', responsive);
    } else if (phase === 'steering') {
      await evaluate(url => {
        document.querySelector('input[name="a9-mode-choice"][value="full_access"]').checked = true;
        document.getElementById('a9-mode-apply').click();
        document.getElementById('a9-provider-url').value = url + '/v1';
        document.getElementById('a9-provider-model').value = 'local-a977';
        document.getElementById('a9-provider-apply').click();
      }, fixture);
      await until(async () => (await snapshot()).provider.probe?.classification === 'tool_calling', 'provider configured');
      await refresh();
      await check('same_turn_supplement_from_composer', async () => {
        await submit('A9-77-OLD');
        await control('/release?prompt=A9-77-OLD');
        await until(async () => (await control('/facts')).held.includes('A9-77-OLD-NEXT'), 'first old-plan write completed');
        const { activeTurnId } = (await snapshot()).steering;
        assert(activeTurnId);
        win.setMinimumSize(500, 400);
        win.setContentSize(780, 620);
        await until(() => evaluate(() => innerWidth === 780 && innerHeight === 620), 'narrow viewport');
        await input('A9-77-NEW');
        await until(() => evaluate(() => {
          const button = document.getElementById('steer-task');
          const rect = button.getBoundingClientRect();
          return !button.hidden && !button.disabled && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), 'supplement enabled');
        await click('steer-task');
        await until(() => evaluate(() => document.getElementById('steering-status').textContent === '补充待生效'), 'pending UI');
        await control('/release?prompt=A9-77-OLD-NEXT');
        let revisedPrompt;
        await until(async () => {
          revisedPrompt = (await control('/facts')).held.find(prompt => prompt.includes('A9-77-NEW'));
          return Boolean(revisedPrompt);
        }, 'revised model request');
        assert(!fs.existsSync(path.join(temporary, 'A 中文', 'result.txt')), 'obsolete write was dispatched');
        await until(() => evaluate(() => document.getElementById('steering-status').textContent.includes('第 3 步生效')), 'applied UI');
        assert.strictEqual((await snapshot()).steering.activeTurnId, activeTurnId);
        await control('/release?prompt=' + encodeURIComponent(revisedPrompt));
        await until(async () => ['completed', 'completed_with_warnings'].includes((await snapshot()).agentStatus), 'same turn fulfilled');
        const s = await snapshot();
        assert.strictEqual(s.timeline.filter(event => event.type === 'turn_started').length, 1);
        await until(() => evaluate(() => document.body.textContent.includes('按新要求写入结果')), 'revised plan visible');
        return { turnId: activeTurnId, step: s.steering.step, documentScrollWidth: await evaluate(() => document.documentElement.scrollWidth) };
      });
    } else if (phase === 'same-workspace') {
      const selectConversation = async id => {
        await evaluate(value => {
          const row = [...document.querySelectorAll('#conversation-list .conversation-row')]
            .find(item => item.dataset.conversationId === value);
          if (!row || row.disabled) throw new Error('CONVERSATION_ROW_NOT_SELECTABLE');
          row.click();
        }, id);
        await until(async () => (await snapshot()).activeConversationId === id, 'conversation selected');
        await until(() => evaluate(value => [...document.querySelectorAll('#conversation-list .conversation-row')]
          .some(row => row.dataset.conversationId === value && row.getAttribute('aria-current') === 'true'), id), 'conversation row current');
      };
      const applyMode = mode => evaluate(value => {
        [...document.querySelectorAll('input[name="a9-mode-choice"]')].find(radio => radio.value === value).checked = true;
        document.getElementById('a9-mode-apply').click();
      }, mode);
      const done = async () => ['completed', 'completed_with_warnings', 'blocked'].includes((await snapshot()).agentStatus);
      const resultFile = path.join(temporary, 'A 中文', 'result.txt');
      await applyMode('full_access');
      await until(async () => (await snapshot()).mode === 'full_access', 'initial mode');
      await evaluate(url => {
        document.getElementById('a9-provider-url').value = url + '/v1';
        document.getElementById('a9-provider-model').value = 'local-a971';
        document.getElementById('a9-provider-apply').click();
      }, fixture);
      await until(async () => (await snapshot()).provider.probe?.classification === 'tool_calling', 'provider configured');
      const archived = (await snapshot()).scope;
      assert((await evaluate(scope => window.win7Agent.a9.forScope(scope).archiveConversation(scope.conversationId), archived)).ok);
      await refresh();
      const a = (await snapshot()).scope;
      const b = await check('Q1_same_directory_opens_read_only_with_writer_link', async () => {
        await submit('A9-71-A-WRITE');
        await click('conversation-new');
        await until(() => evaluate(id => [...document.querySelectorAll('.project-picker-item')]
          .some(item => item.dataset.value === id), a.workspaceId), 'project picker current directory');
        await evaluate(id => [...document.querySelectorAll('.project-picker-item')]
          .find(item => item.dataset.value === id).click(), a.workspaceId);
        await until(async () => (await snapshot()).activeConversationId !== a.conversationId, 'same-directory conversation created');
        await until(() => evaluate(() => !document.getElementById('conversation-new-dialog').open), 'picker closed');
        const s = await snapshot();
        assert.strictEqual(s.scope.workspaceId, a.workspaceId);
        assert.strictEqual(s.mode, 'read_only');
        assert.strictEqual(s.writeSlot.conversationId, a.conversationId);
        assert(await evaluate(() => !document.getElementById('write-slot-owner').hidden
          && document.getElementById('cancel-task').hidden && document.getElementById('a9-mode-open').textContent.includes('只读并行')));
        return s.scope;
      });
      await check('same_directory_sidebar_activates_live_rows_and_browses_archives', async () => {
        await click('write-slot-owner');
        await until(async () => (await snapshot()).activeConversationId === a.conversationId, 'write-slot owner selected');
        await until(() => evaluate(id => [...document.querySelectorAll('#conversation-list .conversation-row')]
          .some(row => row.dataset.conversationId === id && row.getAttribute('aria-current') === 'true'), a.conversationId), 'writer row current');
        await until(() => evaluate(id => {
          const panel = document.getElementById('browse-panel');
          if (!panel.hidden) return true;
          document.getElementById('conversation-archive-section').open = true;
          [...document.querySelectorAll('#conversation-archive-list .conversation-row')]
            .find(row => row.dataset.conversationId === id).click();
          return !panel.hidden;
        }, archived.conversationId), 'archived read-only panel');
        assert.strictEqual((await snapshot()).activeConversationId, a.conversationId);
        await selectConversation(b.conversationId);
        assert(await evaluate(() => document.getElementById('browse-panel').hidden));
        assert((await control('/facts')).held.includes('A9-71-A-WRITE'));
      });
      await check('overlapping_reader_reads_disk_and_cannot_write', async () => {
        for (const prompt of ['A9-71-B-READ', 'A9-71-B-FORBIDDEN-WRITE']) {
          await submit(prompt);
          const facts = await control('/facts');
          assert(facts.held.includes('A9-71-A-WRITE'));
          const advertised = facts.requests.find(request => request.prompt === prompt).tools;
          assert(advertised.includes('read'));
          assert(!advertised.includes('write') && !advertised.includes('shell'));
          assert.strictEqual((await snapshot()).accounting.activeRequests, 2);
          await control('/release?prompt=' + prompt);
          await until(done, prompt + ' terminal');
        }
        assert((await control('/facts')).requests.some(request => request.prompt === 'A9-71-B-READ' && request.readContent));
        assert(!fs.existsSync(resultFile));
      });
      await check('stop_reader_preserves_writer', async () => {
        await submit('A9-71-B-CANCEL');
        await click('cancel-task');
        await until(async () => (await snapshot()).agentStatus === 'cancelled', 'reader stopped');
        assert((await control('/facts')).held.includes('A9-71-A-WRITE'));
        await control('/release?prompt=A9-71-A-WRITE');
        await until(async () => !(await snapshot()).writeSlot, 'writer released slot');
        assert.strictEqual((await snapshot()).activeConversationId, b.conversationId);
        assert.strictEqual(fs.readFileSync(resultFile, 'utf8'), 'A9-71-A-WRITE');
      });
      await check('Q2_read_only_conversation_becomes_writable_and_can_undo', async () => {
        await click('a9-mode-open');
        await applyMode('full_access');
        await until(async () => (await snapshot()).mode === 'full_access', 'reader promoted by user');
        await submit('A9-71-B-WRITE');
        await control('/release?prompt=A9-71-B-WRITE');
        await until(done, 'B write completed');
        assert.strictEqual(fs.readFileSync(resultFile, 'utf8'), 'A9-71-B-WRITE');
        const s = await snapshot();
        const turn = s.conversation.find(fact => fact.requestPrompt === 'A9-71-B-WRITE');
        const undone = await evaluate((scope, turnId) => window.win7Agent.a9.forScope(scope).undoTurn(turnId), b, turn.turnId);
        assert(undone.ok && undone.outcome.errors.length === 0 && undone.outcome.restored.length === 1, JSON.stringify(undone));
        assert.strictEqual(fs.readFileSync(resultFile, 'utf8'), 'A9-71-A-WRITE');
      });
      await check('question_replies_stay_with_their_conversation_during_switches', async () => {
        await click('a9-mode-open');
        await applyMode('read_only');
        await until(async () => (await snapshot()).mode === 'read_only', 'reader mode');
        const ask = async (scope, prompt) => {
          await selectConversation(scope.conversationId);
          await submit(prompt);
          await control('/release?prompt=' + prompt);
          await until(async () => (await snapshot()).pendingQuestion?.conversationId === scope.conversationId, prompt);
        };
        const reply = async (scope, prompt) => {
          await selectConversation(scope.conversationId);
          await until(() => evaluate(value => {
            const card = document.getElementById('a9-question-card');
            const input = card?.querySelector('textarea');
            if (!input || input.disabled || !card.textContent.includes(value)) return false;
            input.value = '确认';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            card.querySelector('.a9-question-actions button').click();
            return true;
          }, prompt), 'reply button enabled ' + prompt);
          await until(async () => (await control('/facts')).held.includes(prompt + '-ANSWER'), 'reply reached model ' + prompt);
        };
        const askA = 'A9-71-A-ASK';
        const askB = 'A9-71-B-ASK';
        await ask(a, askA);
        await ask(b, askB);
        await reply(a, askA);
        await reply(b, askB);
        await control('/release?prompt=' + askA + '-ANSWER');
        await until(async () => !(await snapshot()).writeSlot, 'A reply finished while B is running');
        assert.strictEqual((await snapshot()).activeConversationId, b.conversationId);
        assert.strictEqual((await snapshot()).agentStatus, 'running');
        await control('/release?prompt=' + askB + '-ANSWER');
        await until(done, 'B reply finished');
        await selectConversation(a.conversationId);
        assert.strictEqual((await snapshot()).pendingQuestion, undefined);
        assert((await snapshot()).conversation.some(fact => fact.requestPrompt === askA && fact.outcome === 'completed'));
        await selectConversation(b.conversationId);
        assert.strictEqual((await snapshot()).pendingQuestion, undefined);
        assert((await snapshot()).conversation.some(fact => fact.requestPrompt === askB && fact.outcome === 'completed'));
      });
    } else if (phase === 'first') {
      await evaluate(() => { document.querySelector('input[name="a9-mode-choice"][value="full_access"]').checked = true; document.getElementById('a9-mode-apply').click(); });
      await until(async () => (await snapshot()).mode === 'full_access', 'mode');
      await evaluate(url => { document.getElementById('a9-provider-url').value = url + '/v1'; document.getElementById('a9-provider-model').value = 'local-a952'; document.getElementById('a9-provider-apply').click(); }, fixture);
      await until(async () => (await snapshot()).provider.probe?.classification === 'tool_calling', 'provider configured');
      await refresh(); const a = await snapshot();
      await submit('A-HOLD');
      await input('UNSENT_A');
      await until(async () => (await snapshot()).draft.text === 'UNSENT_A', 'A draft');
      await check('new_conversation_selects_directory_while_A_keeps_running', async () => {
        await click('conversation-new');
        assert(await evaluate(() => document.getElementById('conversation-new-dialog').open));
        await evaluate(() => { document.querySelector('.project-picker-other').click(); });
        await until(async () => (await snapshot()).workspaceRoot.endsWith('B space'), 'B opened');
        await until(() => evaluate(() => !document.getElementById('conversation-new-dialog').open), 'new dialog closed');
        assert((await control('/facts')).held.includes('A-HOLD'));
        const b = await snapshot(); assert.strictEqual(b.provider.model, 'local-a952');
        await evaluate(() => { document.querySelector('input[name="a9-mode-choice"][value="full_access"]').checked = true; document.getElementById('a9-mode-apply').click(); });
        await until(async () => (await snapshot()).mode === 'full_access', 'B mode');
        return { a: a.scope, b: b.scope };
      });
      const b = await snapshot();
      await submit('B-HOLD');
      await check('two_requests_overlap_and_scope_is_exact', async () => {
        const facts = await control('/facts'); assert(facts.held.includes('A-HOLD') && facts.held.includes('B-HOLD'));
        assert.strictEqual((await snapshot()).accounting.activeRequests, 2);
        const stale = await evaluate(scope => window.win7Agent.a9.forScope(scope).stop(), a.scope);
        assert.strictEqual(stale.error.code, 'A9_SCOPE_STALE');
        return facts;
      });
      await check('stopping_A_preserves_B_and_drafts', async () => {
        await selectWorkspace(a.scope.workspaceId);
        assert.strictEqual(await evaluate(() => document.getElementById('task-prompt').value), 'UNSENT_A');
        await click('cancel-task');
        await until(async () => (await snapshot()).agentStatus === 'cancelled', 'A cancelled');
        assert((await control('/facts')).held.includes('B-HOLD'));
        await selectWorkspace(b.scope.workspaceId);
        await input('UNSENT_B');
        await until(async () => (await snapshot()).draft.text === 'UNSENT_B', 'B draft');
        await control('/release?prompt=B-HOLD');
        await until(async () => ['completed', 'completed_with_warnings'].includes((await snapshot()).agentStatus), 'B completed');
        await refresh();
        assert.strictEqual(await evaluate(() => document.getElementById('task-prompt').value), 'UNSENT_B');
        return { a: 'cancelled', b: 'completed' };
      });
      await check('cancelled_picker_has_no_empty_conversation', async () => {
        const before = (await snapshot()).conversations.length; nextDirectory = null;
        await click('conversation-new');
        await evaluate(() => { document.querySelector('.project-picker-other').click(); });
        await until(() => evaluate(() => !document.getElementById('conversation-new-dialog').querySelector('.project-picker-item:disabled')), 'picker re-enabled');
        assert.strictEqual((await snapshot()).conversations.length, before);
        await click('conversation-new-cancel'); return { conversations: before };
      });
      await check('both_workspaces_write_and_late_A_completion_preserves_B', async () => {
        await selectWorkspace(a.scope.workspaceId); await submit('A-WRITE');
        await selectWorkspace(b.scope.workspaceId); await submit('B-WRITE');
        await input('B-DRAFT-AFTER-SWITCH');
        await control('/release?prompt=A-WRITE');
        await until(async () => (await control('/facts')).requests.filter(item => item.prompt === 'A-WRITE').length === 2, 'A finished its write');
        assert.strictEqual((await snapshot()).agentStatus, 'running');
        assert.strictEqual(await evaluate(() => document.getElementById('task-prompt').value), 'B-DRAFT-AFTER-SWITCH');
        assert.strictEqual(await evaluate(() => document.getElementById('cancel-task').hidden), false);
        await control('/release?prompt=B-WRITE');
        await until(async () => ['completed', 'completed_with_warnings'].includes((await snapshot()).agentStatus), 'B write completed');
        return { a: 'result.txt=A-WRITE', b: 'result.txt=B-WRITE', lateResponseStayedOnA: true };
      });
      await check('two_real_shells_use_their_own_cwd_and_audited_runner', async () => {
        const configure = async () => {
          const response = await evaluate(async () => {
            const api = window.win7Agent.a9; const s = (await api.snapshot()).snapshot;
            return api.forScope(s.scope).configureShell({ kind: 'bash', envOverlay: {} });
          });
          assert(response.ok, JSON.stringify(response)); await refresh();
        };
        await selectWorkspace(a.scope.workspaceId); await configure(); await submit('A-SHELL');
        await selectWorkspace(b.scope.workspaceId); await configure(); await submit('B-SHELL');
        await Promise.all([control('/release?prompt=A-SHELL'), control('/release?prompt=B-SHELL')]);
        await until(async () => ['completed', 'completed_with_warnings'].includes((await snapshot()).agentStatus), 'B real shell');
        await selectWorkspace(a.scope.workspaceId);
        await until(async () => ['completed', 'completed_with_warnings'].includes((await snapshot()).agentStatus), 'A real shell');
        const facts = (await snapshot()).conversation;
        assert(facts.some(fact => fact.requestPrompt === 'A-SHELL' && ['completed', 'completed_with_warnings'].includes(fact.outcome)));
        await selectWorkspace(b.scope.workspaceId);
        return { shell: '/bin/bash', evidence: 'Mac development POSIX runner only; Windows helper NOT_PERFORMED' };
      });
      await check('responsive_directory_and_composer', responsive);
      await check('closing_background_A_from_filter_menu_keeps_B_in_view', async () => {
        assert.strictEqual((await snapshot()).scope.workspaceId, b.scope.workspaceId);
        await closeWorkspace(a.scope.workspaceId);
        await until(async () => (await snapshot()).workspaces.some(item => item.workspaceId === a.scope.workspaceId && !item.opened), 'A closed');
        assert.strictEqual((await snapshot()).scope.workspaceId, b.scope.workspaceId);
        assert.strictEqual(await evaluate(value => [...document.querySelectorAll('#conversation-list .conversation-row')].some(row => row.dataset.workspaceId === value), a.scope.workspaceId), false);
        assert.strictEqual(await evaluate(() => document.getElementById('task-prompt').disabled), false);
        return { closed: 'A (background)', view: 'B' };
      });
      await check('closing_last_workspace_clears_the_view_and_palette_reopens', async () => {
        await closeWorkspace(b.scope.workspaceId);
        await until(() => evaluate(() => document.getElementById('workspace-label').textContent === '未连接工作区'), 'no workspace view');
        assert.strictEqual(await evaluate(() => document.getElementById('task-prompt').disabled), true);
        assert.strictEqual(await evaluate(() => document.getElementById('a9-task-stream').textContent), '');
        assert.strictEqual(await evaluate(() => document.getElementById('workspace-select').hidden), false);
        fs.writeFileSync(path.join(out, 'no-workspace.png'), (await win.webContents.capturePage()).toPNG());
        await click('conversation-new');
        await until(() => evaluate(value => document.getElementById('conversation-new-dialog').open
          && [...document.querySelectorAll('.project-picker-item')].some(item => item.dataset.value === value), b.scope.workspaceId), 'palette lists recent B');
        fs.writeFileSync(path.join(out, 'palette-recent.png'), (await win.webContents.capturePage()).toPNG());
        await evaluate(value => [...document.querySelectorAll('.project-picker-item')].find(item => item.dataset.value === value).click(), b.scope.workspaceId);
        await until(async () => { try { return (await snapshot()).workspaceRoot === b.workspaceRoot; } catch (_error) { return false; } }, 'B reopened');
        await until(() => evaluate(() => !document.getElementById('conversation-new-dialog').open), 'palette closed');
        return { closedLast: true, reopenedFrom: 'palette recent section' };
      });
    } else {
      await check('restart_keeps_history_directory_and_never_replays', async () => {
        const facts = await control('/facts');
        const s = await snapshot(); assert.strictEqual(s.workspaces.length, 2); assert(!facts.held.length);
        assert.strictEqual(facts.requests.length, 11);
        assert.strictEqual(s.agentStatus, 'idle');
        return { requests: facts.requests.length, workspaces: s.workspaces.length };
      });
    }
    assert.strictEqual(report.errors.length, 0, JSON.stringify(report.errors)); report.status = 'PASS';
    report.loadedModules = Object.keys(require.cache).filter(file => file.startsWith(path.resolve(product, '..') + path.sep)).map(file => ({ file, sha256: sha(file) }));
  } catch (error) { report.status = 'FAIL'; report.error = error.stack; try { report.failureSnapshot = await snapshot(); } catch (_snapshotError) { report.failureSnapshot = 'UNAVAILABLE'; } }
  finally { write(path.join(out, phase + '.json'), report); app.quit(); process.exitCode = report.status === 'PASS' ? 0 : 1; }
}
(arg('phase') ? child() : parent()).catch(error => { console.error(error); process.exitCode = 1; });
