'use strict';

// node a9-setup-permission-entry.cjs <Electron 22.3.27 executable> <ABI 110 SQLite root>
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const product = path.resolve(__dirname, '../../product');
const repo = path.resolve(product, '../../..');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

if (!process.versions.electron) {
  const [electron, sqliteRoot] = process.argv.slice(2);
  assert(electron && sqliteRoot, 'Provide the Electron executable and Electron SQLite root');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'win7-a9-setup-permission-')));
  try {
    const workspace = path.join(root, '本地 工作区');
    fs.mkdirSync(workspace);
    const env = { ...process.env, WIN7AGENT_A9_DATAROOT: path.join(root, 'data'),
      WIN7AGENT_A9_ELECTRON_SQLITE: path.resolve(sqliteRoot) };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'WIN7AGENT_A9_WORKSPACE', 'WIN7AGENT_PORTABLE']) delete env[key];
    console.log(JSON.stringify({
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
      sources: Object.fromEntries(['main.js', 'preload.js', 'a9-product-ipc.js', 'a9-provider-settings.js',
        'a9-agent-runtime.js', 'a9-workspace-registry.js', 'renderer/workbench.html',
        'renderer/a9-workbench.js'].map(file => [file, sha(path.join(product, file))])),
      driver: sha(__filename),
      sqlite: sha(path.join(sqliteRoot, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node')),
    }));
    const result = spawnSync(electron, [__filename, root, workspace, `--a9-smoke-workspace=${workspace}`],
      { env, stdio: 'inherit', timeout: 55_000, killSignal: 'SIGKILL' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    console.log(JSON.stringify({ sandboxRemoved: !fs.existsSync(root) }));
  }
  return;
}

const { app, BrowserWindow, dialog } = require('electron');
const [root, workspace] = process.argv.slice(2);
assert(path.isAbsolute(root) && path.dirname(workspace) === root, 'Use the Node launcher');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('crashDumps', path.join(root, 'crashes'));
app.disableHardwareAcceleration();
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] });

const requests = [];
let nextProbe;
function holdNextProbe(status) {
  assert.equal(nextProbe, undefined);
  let release;
  let arrived = false;
  const gate = new Promise(resolve => { release = resolve; });
  nextProbe = { status, signal: () => { arrived = true; }, gate };
  return { started: () => arrived, release };
}
const server = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { raw += chunk; });
  req.on('end', async () => {
    let body;
    try { body = JSON.parse(raw); }
    catch { res.writeHead(400).end(); return; }
    requests.push({ path: req.url, model: body.model, tool: body.tools?.[0]?.function?.name });
    const held = nextProbe;
    nextProbe = undefined;
    if (held) {
      held.signal();
      await held.gate;
      if (held.status !== 200) {
        res.writeHead(held.status, { 'Content-Type': 'application/json' });
        res.end('{"error":{"message":"fixture: credentials rejected"}}');
        return;
      }
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const tool = { index: 0, id: 'probe', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } };
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [tool] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
});
const sockets = new Set();
server.on('connection', socket => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
});

let win;
const evaluate = (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
const click = id => evaluate(value => document.getElementById(value).click(), id);
const snapshotResponse = () => evaluate(() => window.win7Agent.a9.snapshot());
const refresh = () => evaluate(() => window.win7AgentA9Workbench.refreshSnapshot());

async function until(check, label) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

let failures = 0;
async function checkPermission(name, expected, meaning, expectedScope) {
  const response = await snapshotResponse();
  assert.equal(response.ok, true);
  const { mode, modeScope, autoApprove, provider, workspaceRoot } = response.snapshot;
  const facts = await evaluate(() => {
    const guide = document.getElementById('a9-setup-guide');
    const button = document.getElementById('a9-mode-open');
    return { guideVisible: guide.getClientRects().length > 0, modeStep: document.getElementById('a9-setup-step-model').dataset.state,
      guide: document.getElementById('a9-setup-start-detail').innerText,
      top: button.innerText, tooltip: button.title, autoStyle: button.dataset.auto };
  });
  const backend = { mode, modeScope, autoApprove, configured: provider.configured === true };
  let error;
  try {
    assert.equal(workspaceRoot, workspace);
    assert.equal(mode, meaning === 'readOnly' ? 'read_only' : 'full_access');
    assert.equal(modeScope, expectedScope);
    assert.equal(autoApprove, meaning === 'automatic');
    assert.equal(backend.configured, false);
    assert.equal(facts.guideVisible, true);
    assert.equal(facts.modeStep, 'current');
    assert.equal(facts.top, `权限：${expected}`);
    assert.equal(facts.autoStyle, String(meaning === 'automatic'));
    const consequence = {
      readOnly: /只读分析：只阅读和分析，不修改文件、不运行命令。/,
      approval: /请求审批：.*删除、推送等高影响操作会先请你批准。/,
      automatic: /完全访问：.*删除文件.*直接执行并逐条留痕；直接发出的推送.*仍会请你批准。/,
    }[meaning];
    assert.match(facts.tooltip, consequence);
    assert.match(facts.guide, consequence);
    if (meaning === 'automatic') assert.doesNotMatch(facts.guide, /删除.{0,20}会先请你批准/);
    if (meaning === 'readOnly') assert.doesNotMatch(facts.guide, /完全访问|请求审批/);
    else assert.match(facts.guide, /顶部「权限」/);
  } catch (failure) {
    failures++;
    error = failure.message;
  }
  console.log(JSON.stringify({ name, status: error ? 'FAIL' : 'PASS', backend, ...facts, error }));
}

async function chooseMode(choice, label) {
  await click('a9-mode-open');
  await until(() => evaluate(() => document.getElementById('a9-mode-dialog').open), 'permission dialog');
  await evaluate(value => {
    document.querySelector(`input[name="a9-mode-choice"][value="${value}"]`).click();
    document.getElementById('a9-mode-apply').click();
  }, choice);
  await until(() => evaluate(text => !document.getElementById('a9-mode-dialog').open
    && document.getElementById('a9-mode-open').innerText === `权限：${text}`, label), label);
}

async function selectConversation(conversationId) {
  await evaluate(id => {
    const row = Array.from(document.querySelectorAll('#conversation-list .conversation-row'))
      .find(button => button.dataset.conversationId === id);
    if (!row || row.disabled) throw new Error('Conversation row must be present and enabled');
    row.click();
  }, conversationId);
  await until(() => evaluate(id => Array.from(document.querySelectorAll('#conversation-list .conversation-row'))
    .some(row => row.dataset.conversationId === id && row.getAttribute('aria-current') === 'true'), conversationId),
  'active conversation row');
}

async function run() {
  assert.equal(process.versions.electron, '22.3.27');
  assert.equal(process.versions.node, '16.17.1');
  assert.equal(process.versions.modules, '110');
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  require(path.join(product, 'main.js'));
  await app.whenReady();
  win = await until(() => BrowserWindow.getAllWindows()
    .find(window => window.webContents.getURL().endsWith('/renderer/workbench.html') && !window.webContents.isLoading()), 'workbench');
  console.log(JSON.stringify({ electron: process.versions.electron, node: process.versions.node,
    abi: process.versions.modules, renderer: win.webContents.getURL() }));
  await until(() => evaluate(() => document.getElementById('a9-mode-open').innerText === '权限：请求审批'), 'initial permission');
  const { scope } = (await snapshotResponse()).snapshot;
  await checkPermission('request approval', '请求审批', 'approval', 'workspace');
  await chooseMode('read_only', '只读分析');
  await checkPermission('workspace read only', '只读分析', 'readOnly', 'workspace');
  await chooseMode('full_access_auto', '完全访问');
  await checkPermission('workspace full access', '完全访问', 'automatic', 'workspace');
  await chooseMode('read_only', '只读分析');

  const newConversation = await evaluate(workspaceId => window.win7Agent.a9.activateWorkspace({ workspaceId, createConversation: true }), scope.workspaceId);
  assert.equal(newConversation.ok, true, JSON.stringify(newConversation.error));
  await refresh();
  const second = (await snapshotResponse()).snapshot.scope.conversationId;
  assert.notEqual(second, scope.conversationId);
  await selectConversation(scope.conversationId);
  await chooseMode('full_access_auto', '完全访问');
  await checkPermission('conversation full access', '完全访问', 'automatic', 'conversation');
  await selectConversation(second);
  await checkPermission('switch to parallel read only', '只读并行', 'readOnly', 'conversation');
  await selectConversation(scope.conversationId);
  await checkPermission('switch back to full access', '完全访问', 'automatic', 'conversation');

  const closeWorkspace = async () => {
    assert.equal((await evaluate(id => window.win7Agent.a9.closeWorkspace(id), scope.workspaceId)).ok, true);
    await refresh();
    assert.equal((await snapshotResponse()).error.code, 'A9_WORKSPACE_REQUIRED');
    assert.equal(await evaluate(() => document.getElementById('a9-setup-guide').getClientRects().length), 0);
  };
  await selectConversation(second);
  await closeWorkspace();
  const reopened = await evaluate(conversationId => window.win7Agent.a9.activateWorkspace({ chooseDirectory: true, conversationId }),
    scope.conversationId);
  assert.equal(reopened.ok, true);
  await refresh();
  await checkPermission('guide reopens with full access', '完全访问', 'automatic', 'conversation');
  await closeWorkspace();

  await click('open-settings');
  await until(() => evaluate(() => document.getElementById('a9-provider-apply').getClientRects().length > 0), 'model settings');
  await evaluate(baseUrl => {
    for (const [id, value] of [['a9-provider-url', baseUrl], ['a9-provider-model', 'local-fixture']]) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.getElementById('a9-provider-apply').click();
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await until(() => evaluate(() => document.getElementById('a9-provider-probe-label').innerText === '连接：正常'
    && !document.getElementById('a9-provider-apply').disabled), 'global save and probe');
  assert.equal(requests.length, 1);
  await click('a9-provider-probe');
  await until(() => evaluate(() => document.getElementById('a9-provider-probe').getAttribute('aria-busy') !== 'true')
    .then(idle => idle && requests.length === 2), 'manual global probe');
  const global = await snapshotResponse();
  assert.equal(global.error.code, 'A9_WORKSPACE_REQUIRED');
  assert.equal(global.provider.model, 'local-fixture');
  assert.equal(global.provider.probe.classification, 'tool_calling');
  for (const request of requests) {
    assert.deepEqual(request, { path: '/v1/chat/completions', model: 'local-fixture', tool: 'probe_test_echo' });
  }
  const settingsResult = await evaluate(() => document.getElementById('a9-provider-result').innerText);
  assert.match(settingsResult, /连接正常/);
  console.log(JSON.stringify({ name: 'configure and test without a workspace', status: 'PASS',
    snapshot: global.error.code, classification: global.provider.probe.classification, settingsResult, requests }));

  for (const [status, expected, label] of [[401, 'unavailable', /连接失败/], [200, 'tool_calling', /连接正常/]]) {
    const held = holdNextProbe(status);
    try {
      await click('a9-provider-probe');
      await until(held.started, 'loopback probe arrival');
      const activated = await evaluate(conversationId => window.win7Agent.a9.activateWorkspace({ chooseDirectory: true, conversationId }),
        scope.conversationId);
      assert.equal(activated.ok, true);
      await refresh();
    } finally { held.release(); }
    await until(() => evaluate(() => !document.getElementById('a9-provider-probe').disabled), 'probe receipt');
    const backend = (await snapshotResponse()).snapshot.provider.probe.classification;
    const dom = await evaluate(() => ({
      probe: document.getElementById('a9-provider-probe-state').textContent,
      guideHidden: document.getElementById('a9-setup-guide').hidden,
      result: document.getElementById('a9-provider-result').innerText,
    }));
    let error;
    try {
      assert.equal(backend, expected);
      assert.equal(dom.probe, expected);
      assert.equal(dom.guideHidden, expected === 'tool_calling');
      assert.match(dom.result, label);
    } catch (failure) { failures++; error = failure.message; }
    console.log(JSON.stringify({ name: 'global probe after opening workspace', status: error ? 'FAIL' : 'PASS',
      http: status, backend, ...dom, error }));
    // Reopen the settings drawer and compare the global view after the workspace closes.
    await closeWorkspace();
    assert.equal((await snapshotResponse()).provider.probe.classification, expected);
  }
  const dist = ['shell/dist/ipc/messages.js', 'core/dist/a9-mode-settings.js',
    'state/dist/a9-persistence.js', 'gateway/dist/index.js'];
  const loadedDist = Object.fromEntries(dist.map(file => {
    const absolute = path.join(repo, 'src', file);
    assert(require.cache[absolute], `Expected the current worktree build to be loaded: ${file}`);
    return [file, sha(absolute)];
  }));
  console.log(JSON.stringify({ loadedDist }));
  assert.equal(failures, 0, 'Permission guide assertions failed');
}

run().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
}).finally(async () => {
  for (const socket of sockets) socket.destroy();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  app.quit();
});
