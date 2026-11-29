'use strict';
// Run with Node and pass the Electron 22.3.27 binary and its SQLite ABI root.
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const [executable, sqliteRoot] = process.argv.slice(2);
  if (!executable || !sqliteRoot) throw new Error('Provide the Electron binary and the Electron ABI 110 SQLite directory');
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-78-electron-')));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(executable, [__filename, sqliteRoot, base], { env, stdio: 'inherit', timeout: 30_000 });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(base, { force: true, recursive: true });
  }
  return;
}

const { app, BrowserWindow, ipcMain } = require('electron');
const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const { createA9WorkspaceRegistry } = require('../../product/a9-workspace-registry');
const { createA9ProductRequestHandler } = require('../../product/a9-product-ipc');

const product = path.resolve(__dirname, '../../product');
const base = process.argv[3];
assert.ok(base, 'Use the Node launcher to own the temporary Electron data root');
const workspaceRoot = path.join(base, 'workspace');
const dataRoot = path.join(base, 'data');
const electronSqliteRoot = process.argv[2];
const requests = [];

function send(res, delta, reason) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
}

function call(res, name, args) {
  send(res, { tool_calls: [{ index: 0, id: name, function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    const body = JSON.parse(raw);
    if (body.tools?.[0]?.function?.name === 'probe_test_echo') {
      return call(res, 'probe_test_echo', { message: 'probe_ok' });
    }
    requests.push(body);
    const result = body.messages.find(message => message.role === 'tool' && message.name === 'document_search');
    if (result) return send(res, { content: '资料检索完成。' }, 'stop');
    call(res, 'document_search', { request: JSON.stringify({ paths: ['资料.txt'], query: '采购' }) });
  });
});

async function waitFor(check, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('Timed out: ' + label);
}

async function verify() {
  let registry, win, failure;
  try {
    assert.equal(process.versions.electron, '22.3.27');
    assert.equal(process.versions.node, '16.17.1');
    assert.ok(electronSqliteRoot, 'Provide the Electron ABI 110 SQLite directory');
    fs.mkdirSync(workspaceRoot);
    fs.mkdirSync(dataRoot);
    fs.writeFileSync(path.join(workspaceRoot, '资料.txt'), '内网采购条款', 'utf8');
    app.setPath('userData', dataRoot);
    app.setPath('sessionData', dataRoot);
    await app.whenReady();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    registry = createA9WorkspaceRegistry({
      createRuntime: (root, options) => createA9AgentRuntime({ ...options, workspaceRoot: root, dataRoot, electronSqliteRoot }),
    });
    const { runtime } = registry.activate(workspaceRoot);
    assert.equal(runtime.status, 'ready');
    runtime.setMode('full_access');
    const provider = await registry.configureProvider(runtime, { baseUrl: `http://127.0.0.1:${server.address().port}`,
      model: 'qwen-fixture', quickModels: ['deepseek-fixture'] });
    assert.equal(provider.probe.classification, 'tool_calling');
    win = new BrowserWindow({ show: false, width: 1160, height: 768,
      webPreferences: { preload: path.join(product, 'preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true } });
    const handle = createA9ProductRequestHandler({ workspaceRegistry: registry,
      getA9Runtime: () => registry.getActive().runtime, isValidRendererSender: event => event.sender === win.webContents });
    ipcMain.handle('product:a9-request', handle);
    ipcMain.handle('product:get-diagnostics', () => ({}));
    await win.loadFile(path.join(product, 'renderer', 'workbench.html'));
    await waitFor(() => win.webContents.executeJavaScript(`
      document.querySelector('#a9-quick-model').value === 'qwen-fixture'
      && !document.querySelector('#a9-quick-model').hidden`), 'model picker hydration');
    await win.webContents.executeJavaScript(`
      document.querySelector('#a9-tool-scenario').value = 'office';
      document.querySelector('#a9-quick-model').value = 'deepseek-fixture';
      document.querySelector('#a9-quick-model').dispatchEvent(new Event('change', {bubbles: true}));
    `);
    await waitFor(() => runtime.getSnapshot().provider.model === 'deepseek-fixture' &&
      runtime.getSnapshot().provider.probe?.classification === 'tool_calling', 'persisted model switch');
    await waitFor(() => win.webContents.executeJavaScript(`
      const promptInput = document.querySelector('#task-prompt');
      promptInput.value = '查找采购资料';
      promptInput.dispatchEvent(new Event('input', {bubbles: true}));
      !document.querySelector('#run-task').disabled;
    `), 'composer ready');
    await win.webContents.executeJavaScript(`document.querySelector('#run-task').click()`);
    await waitFor(() => requests.length === 2 && runtime.getSnapshot().agentStatus === 'completed', 'scoped document search');
    const names = requests[0].tools.map(tool => tool.function.name);
    assert.equal(requests[0].model, 'deepseek-fixture');
    assert.ok(names.includes('document_search') && names.includes('tool_catalog_enable'));
    assert.ok(names.length <= 11 && !names.includes('shell'));
    const response = requests[1].messages.find(message => message.role === 'tool' && message.name === 'document_search');
    assert.match(response.content, /内网采购条款/);
    assert.match(response.content, /untrusted_document_data/);
    assert.ok(fs.readdirSync(dataRoot).some(name => /^a9-document-index-[a-f0-9]+\.sqlite$/.test(name)));
    console.log(JSON.stringify({ status: 'PASS', electron: process.versions.electron, node: process.versions.node,
      abi: process.versions.modules, tools: names.length, providerRequests: requests.length }));
  } catch (error) {
    failure = error;
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    try { if (registry) await registry.shutdown(); }
    finally { if (server.listening) await new Promise(resolve => server.close(resolve)); }
  }
  if (failure) throw failure;
}

verify().then(() => app.exit(0), error => {
  console.error(error.stack || error);
  app.exit(1);
});
