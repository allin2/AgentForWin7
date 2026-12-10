/// <reference path="./better-sqlite3.d.ts" />
/**
 * A9-83 Batch 2（ADR-0409）：网址交系统浏览器（方案 A）与工作区 HTML、图片的本地预览（方案 B）。
 * 真实 Electron 22 中的隔离（脚本未执行、UNC 与工作区外请求被拒、图片与样式表可用）另由开发机冒烟核对，
 * 见任务书 §6.2；这里覆盖宿主校验、请求关口、视图管理、IPC、Runtime 与渲染侧逻辑。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { pathToFileURL } from 'url';
import Database from 'better-sqlite3';

const externalLink = require('../../product/a9-external-link');
const localPreview = require('../../product/a9-local-preview');
const { createA9ProductRequestHandler, A9_ACTIONS, A9_IPC_SCHEMA_VERSION } = require('../../product/a9-product-ipc');
const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const cardRenderers = require('../../product/renderer/a9-card-renderers');

const productRoot = path.join(__dirname, '../../product');
const SCOPE = { workspaceId: 'a'.repeat(64), conversationId: 'conv-1' };

const temps: string[] = [];
function tempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
afterAll(() => { for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });

function code(fn: () => unknown) {
  try { fn(); } catch (error: any) { return error.code; }
  return 'NO_ERROR';
}
async function asyncCode(promise: Promise<unknown>) {
  try { await promise; } catch (error: any) { return error.code; }
  return 'NO_ERROR';
}

/** 工作区：report.html 引用工作区内图片与样式，另有工作区外文件和指向工作区内文件的符号链接。 */
function workspaceFixture() {
  const base = tempDir('a9-83-preview-');
  const root = path.join(base, '中文 工作区');
  fs.mkdirSync(path.join(root, 'img'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'report.html'), '<!doctype html><html><head><title>t</title></head><body><img src="img/a.png"></body></html>');
  fs.writeFileSync(path.join(root, 'img', 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(path.join(root, 'style.css'), 'body { color: red; }');
  fs.writeFileSync(path.join(root, 'script.js'), 'alert(1)');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'text');
  fs.writeFileSync(path.join(root, 'empty.png'), '');
  fs.writeFileSync(path.join(root, 'docs', 'page.htm'), '<p>页</p>');
  fs.writeFileSync(path.join(base, 'outside.png'), 'outside');
  fs.writeFileSync(path.join(base, 'outside.html'), '<p>outside</p>');
  fs.symlinkSync(path.join(root, 'img', 'a.png'), path.join(root, 'link.png'));
  fs.symlinkSync(path.join(base, 'outside.png'), path.join(root, 'escape.png'));
  fs.symlinkSync(path.join(root, 'img'), path.join(root, 'linked-dir'), 'dir');
  return { base, root, url: (relative: string) => pathToFileURL(path.join(fs.realpathSync(root), relative)).href };
}

describe('A9-83 B2 links open only through the validated system-browser call', () => {
  const { validateExternalUrl, createExternalLinkOpener, OPEN_LIMIT } = externalLink;

  it('accepts http and https and opens the normalized address', () => {
    expect(validateExternalUrl('https://example.com')).toBe('https://example.com/');
    expect(validateExternalUrl('http://intranet.local:8080/a?b=1#c')).toBe('http://intranet.local:8080/a?b=1#c');
    // 国际化域名以 punycode 打开，与悬停提示一致。
    expect(validateExternalUrl('https://例子.测试/路径')).toBe('https://xn--fsqu00a.xn--0zwm56d/%E8%B7%AF%E5%BE%84');
  });

  it.each([
    ['file:///C:/Windows/system32/calc.exe', 'A9_LINK_PROTOCOL_UNSUPPORTED'],
    ['file://server/share/x.html', 'A9_LINK_PROTOCOL_UNSUPPORTED'],
    ['javascript:alert(1)', 'A9_LINK_PROTOCOL_UNSUPPORTED'],
    ['data:text/html,<script>1</script>', 'A9_LINK_PROTOCOL_UNSUPPORTED'],
    ['ms-settings:privacy', 'A9_LINK_PROTOCOL_UNSUPPORTED'],
    ['smb://server/share', 'A9_LINK_PROTOCOL_UNSUPPORTED'],
    ['\\\\server\\share\\a.html', 'A9_LINK_INVALID'],
    ['https://user:secret@example.com/', 'A9_LINK_CREDENTIALS_REJECTED'],
    ['https://user@example.com/', 'A9_LINK_CREDENTIALS_REJECTED'],
    ['https://example.com/a b', 'A9_LINK_INVALID'],
    ['https://example.com/\u0000', 'A9_LINK_INVALID'],
    [' https://example.com/', 'A9_LINK_INVALID'],
    ['https://example.com/' + 'a'.repeat(2048), 'A9_LINK_INVALID'],
    ['', 'A9_LINK_INVALID'],
    ['not a url', 'A9_LINK_INVALID'],
  ])('rejects %s', (value, expected) => {
    expect(code(() => validateExternalUrl(value))).toBe(expected);
  });

  it('calls the system browser once per valid click and limits bursts', async () => {
    let now = 1_000;
    const opened: string[] = [];
    const opener = createExternalLinkOpener({ openExternal: async (url: string) => { opened.push(url); }, now: () => now });
    expect(await asyncCode(opener.open('javascript:alert(1)'))).toBe('A9_LINK_PROTOCOL_UNSUPPORTED');
    for (let i = 0; i < OPEN_LIMIT; i += 1) expect(await opener.open(`https://example.com/${i}`)).toEqual({ ok: true, opened: `https://example.com/${i}` });
    expect(await asyncCode(opener.open('https://example.com/again'))).toBe('A9_LINK_RATE_LIMITED');
    now += 10_000;
    await opener.open('https://example.com/later');
    // 被拒的地址不交给系统浏览器，也不占用次数。
    expect(opened).toEqual(['https://example.com/0', 'https://example.com/1', 'https://example.com/2', 'https://example.com/3', 'https://example.com/4', 'https://example.com/later']);
  });

  it('reports a failed launch with its own code', async () => {
    const opener = createExternalLinkOpener({ openExternal: async () => { throw new Error('no handler'); } });
    expect(await asyncCode(opener.open('https://example.com/'))).toBe('A9_LINK_OPEN_FAILED');
  });

  it('keeps the system-browser call in the link module only', () => {
    const sources = fs.readdirSync(productRoot).filter(name => name.endsWith('.js'));
    const callers = sources.filter(name => /\.openExternal\(/.test(fs.readFileSync(path.join(productRoot, name), 'utf8')));
    expect(callers).toEqual(['a9-external-link.js']);
    const linkSource = fs.readFileSync(path.join(productRoot, 'a9-external-link.js'), 'utf8');
    expect(linkSource.indexOf('const url = validateExternalUrl(value);')).toBeGreaterThan(-1);
    expect(linkSource.indexOf('await openExternal(url)')).toBeGreaterThan(linkSource.indexOf('const url = validateExternalUrl(value);'));
    expect(fs.readFileSync(path.join(productRoot, 'main.js'), 'utf8')).not.toContain('shell.openExternal');
  });
});

describe('A9-83 B2 preview targets stay inside the workspace', () => {
  const { validateLocalPreviewTarget, readPreviewDocument, LOCAL_PREVIEW_CSP, MAX_HTML_BYTES } = localPreview;

  it('accepts workspace HTML and images and reports their kind', () => {
    const ws = workspaceFixture();
    expect(validateLocalPreviewTarget(ws.root, 'report.html')).toMatchObject({ kind: 'html', relative: 'report.html', mimeType: 'text/html', fileUrl: ws.url('report.html') });
    expect(validateLocalPreviewTarget(ws.root, 'img/a.png')).toMatchObject({ kind: 'image', relative: 'img/a.png', mimeType: 'image/png' });
    expect(validateLocalPreviewTarget(ws.root, 'docs/../docs/page.htm')).toMatchObject({ kind: 'html', relative: 'docs/page.htm' });
  });

  it.each([
    ['../outside.html', 'A9_PREVIEW_OUTSIDE_WORKSPACE'],
    ['escape.png', 'A9_PREVIEW_SYMLINK_REJECTED'],
    ['link.png', 'A9_PREVIEW_SYMLINK_REJECTED'],
    ['linked-dir/a.png', 'A9_PREVIEW_SYMLINK_REJECTED'],
    ['notes.txt', 'A9_PREVIEW_FORMAT_UNSUPPORTED'],
    ['script.js', 'A9_PREVIEW_FORMAT_UNSUPPORTED'],
    ['empty.png', 'A9_PREVIEW_BYTE_LIMIT'],
    ['missing.html', 'A9_PREVIEW_NOT_FOUND'],
    ['img', 'A9_PREVIEW_FORMAT_UNSUPPORTED'],
    ['/etc/passwd.html', 'A9_PREVIEW_PATH_INVALID'],
    ['C:/Windows/a.html', 'A9_PREVIEW_PATH_INVALID'],
    ['img\\a.png', 'A9_PREVIEW_PATH_INVALID'],
    ['report.html:stream', 'A9_PREVIEW_PATH_INVALID'],
    ['', 'A9_PREVIEW_PATH_INVALID'],
  ])('refuses %s', (relative, expected) => {
    const ws = workspaceFixture();
    expect(code(() => validateLocalPreviewTarget(ws.root, relative))).toBe(expected);
  });

  it('refuses HTML over the size limit and UTF-16 HTML it cannot protect with a CSP', () => {
    const ws = workspaceFixture();
    fs.writeFileSync(path.join(ws.root, 'big.html'), Buffer.alloc(MAX_HTML_BYTES + 1, 0x20));
    expect(code(() => validateLocalPreviewTarget(ws.root, 'big.html'))).toBe('A9_PREVIEW_BYTE_LIMIT');
    fs.writeFileSync(path.join(ws.root, 'utf16.html'), Buffer.from('\ufeff<p>x</p>', 'utf16le'));
    const target = validateLocalPreviewTarget(ws.root, 'utf16.html');
    expect(code(() => readPreviewDocument(target))).toBe('A9_PREVIEW_ENCODING_UNSUPPORTED');
  });

  it('injects the preview CSP into HTML and leaves images untouched', () => {
    const ws = workspaceFixture();
    const html = readPreviewDocument(validateLocalPreviewTarget(ws.root, 'report.html')).toString('utf8');
    expect(html).toContain(`<head><meta http-equiv="Content-Security-Policy" content="${LOCAL_PREVIEW_CSP}">`);
    expect(LOCAL_PREVIEW_CSP).toContain("script-src 'none'");
    expect(LOCAL_PREVIEW_CSP).toContain("connect-src 'none'");
    expect(LOCAL_PREVIEW_CSP).toContain("font-src 'none'");
    expect(LOCAL_PREVIEW_CSP).toContain('img-src file: data:');
    expect(readPreviewDocument(validateLocalPreviewTarget(ws.root, 'img/a.png'))).toEqual(fs.readFileSync(path.join(ws.root, 'img', 'a.png')));
  });
});

describe('A9-83 B2 request gate serves only the target and workspace images and styles', () => {
  const { validateLocalPreviewTarget, readPreviewDocument, createResourceGate, LOCAL_PREVIEW_CSP, MAX_RESOURCES } = localPreview;
  function gateFor(ws: any, relative: string) {
    const target = validateLocalPreviewTarget(ws.root, relative);
    return createResourceGate(target, readPreviewDocument(target));
  }

  it('serves the target with the CSP header and workspace images and styles by content type', () => {
    const ws = workspaceFixture();
    const gate = gateFor(ws, 'report.html');
    const doc = gate.serve(`${ws.url('report.html')}#section`);
    expect(doc).toMatchObject({ mimeType: 'text/html', charset: 'utf-8', headers: { 'Content-Security-Policy': LOCAL_PREVIEW_CSP } });
    expect(gate.serve(ws.url('img/a.png'))).toMatchObject({ mimeType: 'image/png' });
    expect(gate.serve(ws.url('style.css'))).toMatchObject({ mimeType: 'text/css', charset: 'utf-8' });
    expect(gate.summary()).toMatchObject({ served: 2 });
  });

  it.each([
    ['file://server/share/x.png', 'A9_PREVIEW_RESOURCE_BLOCKED'],
    ['https://example.com/x.png', 'A9_PREVIEW_RESOURCE_BLOCKED'],
    ['data:image/png;base64,AAAA', 'A9_PREVIEW_RESOURCE_BLOCKED'],
  ])('blocks %s without touching the file system', (url, expected) => {
    const ws = workspaceFixture();
    // 用计数的 fs 重新加载预览模块：UNC 等地址必须在任何文件系统调用之前被拒（避免 NTLM 外泄）。
    const realFs: any = jest.requireActual('fs');
    const touched: string[] = [];
    let counting = false;
    let isolated: any;
    jest.isolateModules(() => {
      jest.doMock('fs', () => new Proxy(realFs, {
        get(target: any, key: string | symbol) {
          const value = target[key];
          return typeof value === 'function' ? (...args: any[]) => { if (counting) touched.push(String(key)); return value.apply(target, args); } : value;
        },
      }));
      isolated = require('../../product/a9-local-preview');
    });
    jest.dontMock('fs');
    const target = isolated.validateLocalPreviewTarget(ws.root, 'report.html');
    const gate = isolated.createResourceGate(target, isolated.readPreviewDocument(target));
    counting = true;
    expect(code(() => gate.serve(url))).toBe(expected);
    counting = false;
    expect(touched).toEqual([]);
    // 对照：工作区内的文件请求确实经过上述计数。
    counting = true;
    gate.serve(ws.url('img/a.png'));
    counting = false;
    expect(touched).toContain('readFileSync');
  });

  it('blocks outside, linked, unsupported and encoded-separator requests', () => {
    const ws = workspaceFixture();
    const gate = gateFor(ws, 'report.html');
    const real = fs.realpathSync(ws.root);
    expect(code(() => gate.serve(pathToFileURL(path.join(path.dirname(real), 'outside.png')).href))).toBe('A9_PREVIEW_OUTSIDE_WORKSPACE');
    expect(code(() => gate.serve(ws.url('escape.png')))).toBe('A9_PREVIEW_SYMLINK_REJECTED');
    expect(code(() => gate.serve(ws.url('linked-dir/a.png')))).toBe('A9_PREVIEW_SYMLINK_REJECTED');
    expect(code(() => gate.serve(ws.url('script.js')))).toBe('A9_PREVIEW_FORMAT_UNSUPPORTED');
    expect(code(() => gate.serve(ws.url('docs/page.htm')))).toBe('A9_PREVIEW_FORMAT_UNSUPPORTED');
    expect(code(() => gate.serve(`${ws.url('img')}%2F..%2F..%2Foutside.png`))).toBe('A9_PREVIEW_RESOURCE_BLOCKED');
    // 文件名中的冒号在 NTFS 上指向备用数据流，按路径不合规拒绝，不去读取。
    expect(code(() => gate.serve(`${ws.url('style.css')}:x.png`))).toBe('A9_PREVIEW_PATH_INVALID');
    expect(gate.summary().served).toBe(0);
  });

  it('serves nothing but the image itself when the target is an image', () => {
    const ws = workspaceFixture();
    const gate = gateFor(ws, 'img/a.png');
    expect(gate.serve(ws.url('img/a.png'))).toMatchObject({ mimeType: 'image/png', headers: { 'Content-Security-Policy': LOCAL_PREVIEW_CSP } });
    expect(code(() => gate.serve(ws.url('style.css')))).toBe('A9_PREVIEW_RESOURCE_BLOCKED');
    expect(gate.admits(ws.url('img/a.png'), 'mainFrame')).toBe(true);
    expect(gate.admits(ws.url('style.css'), 'stylesheet')).toBe(false);
  });

  it('stops after the per-preview resource count', () => {
    const ws = workspaceFixture();
    const gate = gateFor(ws, 'report.html');
    for (let i = 0; i < MAX_RESOURCES; i += 1) gate.serve(ws.url('img/a.png'));
    expect(code(() => gate.serve(ws.url('img/a.png')))).toBe('A9_PREVIEW_RESOURCE_LIMIT');
  });

  it('admits only the target document as a frame and workspace images and styles by type', () => {
    const ws = workspaceFixture();
    const gate = gateFor(ws, 'report.html');
    expect(gate.admits(ws.url('report.html'), 'mainFrame')).toBe(true);
    expect(gate.admits(ws.url('report.html'), 'subFrame')).toBe(false);
    expect(gate.admits(ws.url('docs/page.htm'), 'mainFrame')).toBe(false);
    expect(gate.admits(ws.url('img/a.png'), 'image')).toBe(true);
    expect(gate.admits(ws.url('style.css'), 'stylesheet')).toBe(true);
    expect(gate.admits(ws.url('img/a.png'), 'stylesheet')).toBe(false);
    expect(gate.admits(ws.url('script.js'), 'script')).toBe(false);
    expect(gate.admits('file://server/share/a.png', 'image')).toBe(false);
    expect(gate.admits('https://example.com/a.png', 'image')).toBe(false);
  });
});

/** Electron 对象的最小替身：记录 webPreferences、事件处理与视图摆放。 */
function electronFakes(options: { interceptResult?: boolean; noProtocol?: boolean; loadFailure?: boolean } = {}) {
  const partitions: string[] = [];
  const sessions: any[] = [];
  const session = {
    fromPartition(name: string, opts: any) {
      partitions.push(name);
      const ses: any = {
        name, opts, handlers: {} as any,
        setPermissionRequestHandler(fn: any) { ses.handlers.permission = fn; },
        setPermissionCheckHandler(fn: any) { ses.handlers.permissionCheck = fn; },
        on(event: string, fn: any) { ses.handlers[event] = fn; },
        webRequest: { onBeforeRequest(fn: any) { ses.handlers.beforeRequest = fn; } },
        ...(options.noProtocol ? {} : { protocol: { interceptBufferProtocol(scheme: string, fn: any) { ses.handlers.intercept = { scheme, fn }; return options.interceptResult ?? true; } } }),
      };
      sessions.push(ses);
      return ses;
    },
  };
  function contents() {
    const wc: any = {
      listeners: {} as any, destroyed: false, closeCalls: 0, destroyCalls: 0, loaded: null as any, pending: null as any,
      setWindowOpenHandler(fn: any) { wc.openHandler = fn; },
      on(event: string, fn: any) { (wc.listeners[event] = wc.listeners[event] || []).push(fn); },
      emit(event: string, ...args: any[]) { (wc.listeners[event] || []).forEach((fn: any) => fn(...args)); },
      loadURL(url: string) {
        wc.loaded = url;
        if (options.loadFailure) return Promise.reject(new Error('ERR_FAILED'));
        return new Promise<void>((resolve, reject) => { wc.pending = { resolve, reject }; queueMicrotask(() => { if (!wc.hold) resolve(); }); });
      },
      isDestroyed: () => wc.destroyed,
      close() { wc.closeCalls += 1; },
      // Electron 22 中只有 destroy() 结束 BrowserView 的预览进程（close() 不会，开发机冒烟实测）。
      destroy() { wc.destroyCalls += 1; wc.destroyed = true; if (wc.pending) wc.pending.reject(new Error('ERR_ABORTED')); },
    };
    return wc;
  }
  const views: any[] = [];
  class BrowserView {
    webContents = contents();
    bounds: any = null;
    background = '';
    constructor(public opts: any) { views.push(this); }
    setBounds(bounds: any) { this.bounds = bounds; }
    setBackgroundColor(color: string) { this.background = color; }
  }
  const windows: any[] = [];
  class BrowserWindow {
    webContents = contents();
    destroyed = false;
    listeners: any = {};
    constructor(public opts: any) { windows.push(this); }
    setMenuBarVisibility() {}
    on(event: string, fn: any) { (this.listeners[event] = this.listeners[event] || []).push(fn); }
    loadURL(url: string) { return this.webContents.loadURL(url); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    close() { this.destroyed = true; (this.listeners.closed || []).forEach((fn: any) => fn()); }
  }
  const host: any = {
    destroyed: false, attached: [] as any[], zoom: 1, size: [1366, 768],
    isDestroyed: () => host.destroyed,
    getContentSize: () => host.size,
    webContents: { getZoomFactor: () => host.zoom },
    addBrowserView(view: any) { host.attached.push(view); },
    removeBrowserView(view: any) { host.attached = host.attached.filter((item: any) => item !== view); },
  };
  return { session, sessions, partitions, BrowserView, BrowserWindow, views, windows, host };
}

describe('A9-83 B2 preview views are isolated, placed and cleaned up by the host', () => {
  const { createLocalPreviewManager, MAX_PREVIEW_WINDOWS } = localPreview;
  function manager(fakes: any, extra: any = {}) {
    return createLocalPreviewManager({ BrowserView: fakes.BrowserView, BrowserWindow: fakes.BrowserWindow, session: fakes.session,
      getHostWindow: () => fakes.host, ...extra });
  }

  it('opens HTML in a sandboxed view without scripts, preload, navigation, popups, permissions or downloads', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    const result = await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' });
    expect(result).toEqual({ ok: true, previewId: 'p1', previewed: 'report.html', kind: 'html', bytes: expect.any(Number), placement: 'panel' });
    const view = fakes.views[0];
    expect(view.opts.webPreferences).toMatchObject({ sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webviewTag: false, devTools: false, webSecurity: true, session: fakes.sessions[0] });
    expect(view.opts.webPreferences).not.toHaveProperty('preload');
    expect(fakes.sessions[0].opts).toEqual({ cache: false });
    expect(view.webContents.loaded).toBe(ws.url('report.html'));
    expect(view.webContents.openHandler()).toEqual({ action: 'deny' });
    const navigate = (url: string) => { const event = { prevented: false, preventDefault() { this.prevented = true; } }; view.webContents.emit('will-navigate', event, url); return event.prevented; };
    expect(navigate('https://example.com/')).toBe(true);
    expect(navigate(ws.url('docs/page.htm'))).toBe(true);
    expect(navigate(`${ws.url('report.html')}#top`)).toBe(false);
    const webview = { prevented: false, preventDefault() { this.prevented = true; } };
    view.webContents.emit('will-attach-webview', webview);
    expect(webview.prevented).toBe(true);
    const ses = fakes.sessions[0];
    let granted: any = null;
    ses.handlers.permission(null, 'media', (value: boolean) => { granted = value; });
    expect(granted).toBe(false);
    expect(ses.handlers.permissionCheck()).toBe(false);
    const download = { prevented: false, preventDefault() { this.prevented = true; } };
    ses.handlers['will-download'](download);
    expect(download.prevented).toBe(true);
    expect(ses.handlers.intercept.scheme).toBe('file');
    // 非 file 请求一律取消并计数（file 请求由拦截器逐个检查）。
    let cancelled: any = null;
    ses.handlers.beforeRequest({ url: 'https://example.com/a.png', resourceType: 'image' }, (value: any) => { cancelled = value; });
    expect(cancelled).toEqual({ cancel: true });
    let served: any = null;
    ses.handlers.intercept.fn({ url: 'file://server/share/a.png' }, (value: any) => { served = value; });
    expect(served).toEqual({ error: -10 });
    expect(m.getRequestSummary('p1')).toMatchObject({ blockedCount: 2 });
  });

  it('places the view from renderer CSS pixels at the main window zoom and removes it on null or tiny bounds', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    const { previewId } = await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'img/a.png' });
    fakes.host.zoom = 1.25;
    fakes.host.size = [1366, 768];
    expect(m.layoutEmbedded(previewId, { x: 400, y: 100, width: 400, height: 600 })).toEqual({ ok: true, shown: true });
    // 1.25 倍：x 500，宽 500；高 750 超出内容区，截到 768 - 125 = 643。
    expect(fakes.views[0].bounds).toEqual({ x: 500, y: 125, width: 500, height: 643 });
    expect(fakes.host.attached).toEqual([fakes.views[0]]);
    expect(m.layoutEmbedded(previewId, null)).toEqual({ ok: true, shown: false });
    expect(fakes.host.attached).toEqual([]);
    expect(m.layoutEmbedded(previewId, { x: 0, y: 0, width: 20, height: 400 })).toEqual({ ok: true, shown: false });
    expect(fakes.host.attached).toEqual([]);
    expect(m.layoutEmbedded('p99', { x: 0, y: 0, width: 400, height: 400 })).toEqual({ ok: true, shown: false, stale: true });
    expect(fakes.host.attached).toEqual([]);
  });

  it('keeps one embedded view: a new preview closes the old one, and an open in flight reports it was replaced', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    const first = await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' });
    m.layoutEmbedded(first.previewId, { x: 0, y: 0, width: 300, height: 300 });
    const second = await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'img/a.png' });
    expect(fakes.views[0].webContents.destroyCalls).toBe(1);
    expect(fakes.views[0].webContents.closeCalls).toBe(0);
    expect(fakes.host.attached).toEqual([]);
    expect(second.previewId).toBe('p2');
    expect(fakes.partitions).toEqual(['a9-local-preview-1', 'a9-local-preview-2']);
    // 加载中被替换：旧视图销毁，旧请求得到 SUPERSEDED，而不是加载失败。
    const pending = m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' });
    fakes.views[2].webContents.hold = true;
    const replacing = m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'docs/page.htm' });
    expect(await asyncCode(pending)).toBe('A9_PREVIEW_SUPERSEDED');
    expect(await replacing).toMatchObject({ previewId: 'p4', previewed: 'docs/page.htm' });
    expect(m.getEmbedded()).toMatchObject({ previewId: 'p4' });
    // 旧编号的关闭请求不影响新预览。
    expect(m.closeEmbedded('p3')).toEqual({ ok: true, closed: false });
    expect(m.getEmbedded()).toMatchObject({ previewId: 'p4' });
    expect(m.closeEmbedded('p4')).toEqual({ ok: true, closed: true });
    expect(m.getEmbedded()).toBeNull();
  });

  it('closes the view when its process exits and reports load failures', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    const { previewId } = await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' });
    m.layoutEmbedded(previewId, { x: 0, y: 0, width: 300, height: 300 });
    fakes.views[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(m.getEmbedded()).toBeNull();
    expect(fakes.host.attached).toEqual([]);
    const failing = electronFakes({ loadFailure: true });
    const m2 = manager(failing);
    expect(await asyncCode(m2.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_LOAD_FAILED');
    expect(m2.getEmbedded()).toBeNull();
  });

  it('fails closed when the file interceptor is unavailable', async () => {
    const ws = workspaceFixture();
    for (const fakes of [electronFakes({ interceptResult: false }), electronFakes({ noProtocol: true })]) {
      const m = manager(fakes);
      expect(await asyncCode(m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_ISOLATION_UNAVAILABLE');
      expect(fakes.views).toHaveLength(0);
    }
  });

  it('validates before creating any view or session', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    expect(await asyncCode(m.openEmbedded({ workspaceRoot: ws.root, relativePath: '../outside.html' }))).toBe('A9_PREVIEW_OUTSIDE_WORKSPACE');
    expect(await asyncCode(m.openWindow({ workspaceRoot: ws.root, relativePath: 'escape.png' }))).toBe('A9_PREVIEW_SYMLINK_REJECTED');
    expect(fakes.partitions).toEqual([]);
    expect(fakes.views).toHaveLength(0);
    expect(fakes.windows).toHaveLength(0);
  });

  it('opens up to four separate windows with a fixed title and closes everything on demand', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    for (let i = 0; i < MAX_PREVIEW_WINDOWS; i += 1) {
      expect(await m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' })).toMatchObject({ ok: true, placement: 'window', kind: 'html' });
    }
    expect(await asyncCode(m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_WINDOW_LIMIT');
    const win = fakes.windows[0];
    expect(win.opts).toMatchObject({ title: '本地预览 — report.html', webPreferences: { sandbox: true, javascript: false, devTools: false } });
    const titleEvent = { prevented: false, preventDefault() { this.prevented = true; } };
    win.listeners['page-title-updated'][0](titleEvent);
    expect(titleEvent.prevented).toBe(true);
    expect(win.webContents.openHandler()).toEqual({ action: 'deny' });
    await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'img/a.png' });
    m.closeAll();
    expect(m.getWindows()).toHaveLength(0);
    expect(m.getEmbedded()).toBeNull();
    expect(fakes.windows.every((item: any) => item.destroyed)).toBe(true);
  });

  it('hands cleanup failures to the diagnostics callback instead of dropping them', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const errors: any[] = [];
    const m = manager(fakes, { onCleanupError: (error: any) => errors.push(error) });
    await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' });
    fakes.views[0].webContents.destroy = () => { throw Object.assign(new Error('boom'), { code: 'E_CLOSE' }); };
    expect(m.closeEmbedded()).toEqual({ ok: true, closed: true });
    expect(errors.map(error => error.code)).toEqual(['E_CLOSE']);
    // 清理报错也释放文档，之后的请求被拒。
    expect(m.getRequestSummary('p1')).toMatchObject({ retainedBytes: 0 });
  });

  // 审查修复（2026-12-08）：会话分区与拦截器在 Electron 22 中留到退出，关闭时必须丢掉文档内容。
  it('drops each closed preview\'s document: six 1 MiB previews leave nothing retained and closed gates refuse requests', async () => {
    const ws = workspaceFixture();
    fs.writeFileSync(path.join(ws.root, 'big.html'), `<!doctype html><p>${'x'.repeat(1024 * 1024)}</p>`);
    const fakes = electronFakes();
    const m = manager(fakes);
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push((await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'big.html' })).previewId);
    expect(m.getRequestSummary(ids[5]).retainedBytes).toBeGreaterThan(1024 * 1024);
    for (const id of ids.slice(0, 5)) expect(m.getRequestSummary(id)).toMatchObject({ retainedBytes: 0 });
    m.closeEmbedded();
    expect(m.getRequestSummary(ids[5])).toMatchObject({ retainedBytes: 0 });
    // 旧分区的拦截器与请求过滤仍挂着：只拒绝，不再交出文档。
    let served: any = null;
    fakes.sessions[0].handlers.intercept.fn({ url: ws.url('big.html') }, (value: any) => { served = value; });
    expect(served).toEqual({ error: -10 });
    let decision: any = null;
    fakes.sessions[0].handlers.beforeRequest({ url: ws.url('big.html'), resourceType: 'mainFrame' }, (value: any) => { decision = value; });
    expect(decision).toEqual({ cancel: true });
    expect(m.getRequestSummary(ids[0]).blocked.map((item: any) => item.reason)).toEqual(['A9_PREVIEW_CLOSED', 'mainFrame']);
  });

  it('drops a separate window\'s document when the window closes, fails to load or isolation fails', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    await m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' });
    const id = m.lastPreviewId();
    expect(m.getRequestSummary(id).retainedBytes).toBeGreaterThan(0);
    fakes.windows[0].close();
    expect(m.getRequestSummary(id)).toMatchObject({ retainedBytes: 0 });

    const failing = electronFakes({ loadFailure: true });
    const m2 = manager(failing);
    expect(await asyncCode(m2.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_LOAD_FAILED');
    expect(m2.getRequestSummary(m2.lastPreviewId())).toMatchObject({ retainedBytes: 0 });

    // 拦截器装不上时请求过滤已登记：关口必须已释放，目标页也被取消。
    const isolated = electronFakes({ interceptResult: false });
    const m3 = manager(isolated);
    expect(await asyncCode(m3.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_ISOLATION_UNAVAILABLE');
    let decision: any = null;
    isolated.sessions[0].handlers.beforeRequest({ url: ws.url('report.html'), resourceType: 'mainFrame' }, (value: any) => { decision = value; });
    expect(decision).toEqual({ cancel: true });

    // 视图或窗口建不出来时同样释放。
    const broken = electronFakes();
    const refuse = class { constructor() { throw Object.assign(new Error('no view'), { code: 'E_CREATE' }); } };
    const m4 = createLocalPreviewManager({ BrowserView: refuse, BrowserWindow: refuse, session: broken.session, getHostWindow: () => broken.host });
    expect(await asyncCode(m4.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('E_CREATE');
    expect(m4.getRequestSummary('p1')).toMatchObject({ retainedBytes: 0 });
    expect(await asyncCode(m4.openWindow({ workspaceRoot: ws.root, relativePath: 'img/a.png' }))).toBe('E_CREATE');
    expect(m4.getRequestSummary('p2')).toMatchObject({ retainedBytes: 0 });
  });

  /** 12-09 审查 P4：在视图或窗口已构造、尚未开始加载的阶段注入异常。 */
  function injected(fakes: any, point: string) {
    const boom = () => { throw Object.assign(new Error(`injected ${point}`), { code: `E_${point.toUpperCase()}` }); };
    class View extends fakes.BrowserView {
      constructor(opts: any) {
        super(opts);
        if (point === 'lock') this.webContents.setWindowOpenHandler = boom;
        if (point === 'listen') {
          const on = this.webContents.on;
          this.webContents.on = (event: string, fn: any) => (event === 'render-process-gone' ? boom() : on(event, fn));
        }
      }
      setBackgroundColor(color: string) { if (point === 'background') boom(); super.setBackgroundColor(color); }
    }
    class Win extends fakes.BrowserWindow {
      order: string[] = [];
      constructor(opts: any) { super(opts); if (point === 'lock') this.webContents.setWindowOpenHandler = boom; }
      setMenuBarVisibility() { if (point === 'menu') boom(); }
      on(event: string, fn: any) { this.order.push(event); if (point === 'title' && event === 'page-title-updated') boom(); return super.on(event, fn); }
    }
    return { View, Win };
  }

  it.each(['background', 'lock', 'listen'])('12-09 P4: a panel preview failing at %s before loading destroys its view and drops the document', async (point) => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager({ ...fakes, BrowserView: injected(fakes, point).View });
    expect(await asyncCode(m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe(`E_${point.toUpperCase()}`);
    expect(m.getRequestSummary(m.lastPreviewId())).toMatchObject({ retainedBytes: 0 });
    expect(fakes.views[0].webContents.destroyed).toBe(true);
    expect(fakes.views[0].webContents.loaded).toBeNull();
    expect(m.getEmbedded()).toBeNull();
    expect(fakes.host.attached).toEqual([]);
    // 之后照常能打开下一个预览。
    const next = manager(fakes);
    expect(await next.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' })).toMatchObject({ ok: true });
  });

  it.each(['menu', 'lock', 'title'])('12-09 P4: a separate window failing at %s before loading is destroyed and drops the document', async (point) => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager({ ...fakes, BrowserWindow: injected(fakes, point).Win });
    expect(await asyncCode(m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe(`E_${point.toUpperCase()}`);
    const win = fakes.windows[0];
    expect(m.getRequestSummary(m.lastPreviewId())).toMatchObject({ retainedBytes: 0 });
    expect(win.destroyed).toBe(true);
    expect(win.webContents.loaded).toBeNull();
    expect(m.getWindows()).toEqual([]);
    // 关闭监听在构造后立即注册，早于任何可能失败的步骤。
    expect(win.order[0]).toBe('closed');
  });

  // 第 2 轮第 5 项：加载失败后销毁窗口又抛错，文档照样释放，抛给调用方的仍是加载失败。
  function throwingDestroyWin(fakes: any) {
    return class extends fakes.BrowserWindow {
      destroy() { throw Object.assign(new Error('destroy failed'), { code: 'E_DESTROY' }); }
    };
  }

  it('round 2: a window whose load fails and whose destroy() throws still drops the document and reports the load failure', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes({ loadFailure: true });
    const errors: any[] = [];
    const m = manager({ ...fakes, BrowserWindow: throwingDestroyWin(fakes) }, { onCleanupError: (error: any) => errors.push(error) });
    expect(await asyncCode(m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_LOAD_FAILED');
    expect(m.getRequestSummary(m.lastPreviewId())).toMatchObject({ retainedBytes: 0 });
    expect(errors.map(error => error.code)).toEqual(['E_DESTROY']);
    expect(m.getWindows()).toEqual([]);
  });

  it('round 2: without a cleanup callback the destroy() error rides on the load failure instead of replacing it', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes({ loadFailure: true });
    const m = manager({ ...fakes, BrowserWindow: throwingDestroyWin(fakes) });
    const error: any = await m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }).catch((thrown: any) => thrown);
    expect(error.code).toBe('A9_PREVIEW_LOAD_FAILED');
    expect(error.cleanupError.code).toBe('E_DESTROY');
    expect(m.getRequestSummary(m.lastPreviewId())).toMatchObject({ retainedBytes: 0 });
  });

  it('round 2: a panel whose load fails and whose view cannot be destroyed still drops the document and reports the load failure', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes({ loadFailure: true });
    class View extends fakes.BrowserView {
      constructor(opts: any) {
        super(opts);
        this.webContents.destroy = () => { throw Object.assign(new Error('destroy failed'), { code: 'E_DESTROY' }); };
      }
    }
    const errors: any[] = [];
    const m = manager({ ...fakes, BrowserView: View }, { onCleanupError: (error: any) => errors.push(error) });
    expect(await asyncCode(m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' }))).toBe('A9_PREVIEW_LOAD_FAILED');
    expect(m.getRequestSummary(m.lastPreviewId())).toMatchObject({ retainedBytes: 0 });
    expect(errors.map(error => error.code)).toEqual(['E_DESTROY']);
    expect(m.getEmbedded()).toBeNull();
  });

  it('round 2: a window failing before loading keeps its own error and drops the document even if destroy() throws', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const Base = throwingDestroyWin(fakes);
    class MenuFails extends Base { setMenuBarVisibility() { throw Object.assign(new Error('menu'), { code: 'E_MENU' }); } }
    const m = manager({ ...fakes, BrowserWindow: MenuFails });
    const error: any = await m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }).catch((thrown: any) => thrown);
    expect(error.code).toBe('E_MENU');
    expect(error.cleanupError.code).toBe('E_DESTROY');
    expect(m.getRequestSummary(m.lastPreviewId())).toMatchObject({ retainedBytes: 0 });
    expect(m.getWindows()).toEqual([]);
  });

  it.each(['setup', 'load'])('A9-83 L2 a panel %s failure survives a destroy error without a diagnostics callback', async (stage) => {
    const ws = workspaceFixture();
    const fakes = electronFakes({ loadFailure: stage === 'load' });
    const initError = Object.assign(new Error('setup failed'), { code: 'E_SETUP' });
    const cleanupError = Object.assign(new Error('destroy failed'), { code: 'E_DESTROY' });
    class View extends fakes.BrowserView {
      constructor(opts: any) {
        super(opts);
        this.webContents.destroy = () => { throw cleanupError; };
      }
      setBackgroundColor() { if (stage === 'setup') throw initError; }
    }
    const m = manager({ ...fakes, BrowserView: View });
    const result = await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' }).catch((error: any) => error);
    if (stage === 'setup') expect(result).toBe(initError);
    else expect(result.code).toBe('A9_PREVIEW_LOAD_FAILED');
    expect(result.cleanupError).toBe(cleanupError);
    expect(m.getRequestSummary('p1')).toMatchObject({ retainedBytes: 0 });
    expect(m.getEmbedded()).toBeNull();
  });

  it('A9-83 L2 releases the new document if replacing a panel throws while closing the old one', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager(fakes);
    await m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'report.html' });
    const cleanupError = Object.assign(new Error('destroy failed'), { code: 'E_DESTROY' });
    fakes.views[0].webContents.destroy = () => { throw cleanupError; };

    await expect(m.openEmbedded({ workspaceRoot: ws.root, relativePath: 'docs/page.htm' })).rejects.toBe(cleanupError);
    expect(m.getRequestSummary('p1')).toMatchObject({ retainedBytes: 0 });
    expect(m.getRequestSummary('p2')).toMatchObject({ retainedBytes: 0 });
    expect(m.getEmbedded()).toBeNull();
  });

  it('A9-83 L2 preserves the window load failure when its cleanup diagnostic also throws', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes({ loadFailure: true });
    const onCleanupError = jest.fn(() => { throw Object.assign(new Error('diagnostics failed'), { code: 'E_DIAGNOSTIC' }); });
    const warning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
    try {
      const m = manager({ ...fakes, BrowserWindow: throwingDestroyWin(fakes) }, { onCleanupError });
      const result = await m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' }).catch((error: any) => error);
      expect(result.code).toBe('A9_PREVIEW_LOAD_FAILED');
      expect(result.cleanupError.code).toBe('E_DESTROY');
      expect(onCleanupError).toHaveBeenCalledWith(result.cleanupError);
      expect(warning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'A9_PREVIEW_CLEANUP_DIAGNOSTIC_FAILED' }));
      expect(m.getRequestSummary('p1')).toMatchObject({ retainedBytes: 0 });
      expect(m.getWindows()).toEqual([]);
    } finally { warning.mockRestore(); }
  });

  it('12-09 P4: registers the window close listener first, so the document is released however the window goes away', async () => {
    const ws = workspaceFixture();
    const fakes = electronFakes();
    const m = manager({ ...fakes, BrowserWindow: injected(fakes, 'none').Win });
    await m.openWindow({ workspaceRoot: ws.root, relativePath: 'report.html' });
    const win = fakes.windows[0];
    expect(win.order).toEqual(['closed', 'page-title-updated']);
    const id = m.lastPreviewId();
    expect(m.getRequestSummary(id).retainedBytes).toBeGreaterThan(0);
    win.close();
    expect(m.getRequestSummary(id)).toMatchObject({ retainedBytes: 0 });
  });
});

describe('A9-83 B2 IPC: host-only actions and the scoped preview open', () => {
  function harness(overrides: any = {}) {
    const calls: any[] = [];
    let runtimeRequested = 0;
    const runtime = {
      getSnapshot: () => ({ activeConversationId: 'conv-1' }),
      async openLocalPreview(input: any) { calls.push(['open', input]); return { ok: true, previewId: 'p1' }; },
    };
    const handler = createA9ProductRequestHandler({
      getA9Runtime: () => { runtimeRequested += 1; return runtime; },
      isValidRendererSender: overrides.sender || (() => true),
      openExternalLink: async (url: string) => { calls.push(['link', url]); return { ok: true, opened: url }; },
      layoutLocalPreview: (id: string, bounds: any) => { calls.push(['layout', id, bounds]); return { ok: true, shown: Boolean(bounds) }; },
      closeLocalPreview: (id: string) => { calls.push(['close', id]); return { ok: true, closed: true }; },
      ...(overrides.config || {}),
    });
    const call = (action: string, payload: any, scope?: any) =>
      handler({}, { schemaVersion: A9_IPC_SCHEMA_VERSION, action, payload, ...(scope ? { scope } : {}) });
    return { calls, call, runtimeRequests: () => runtimeRequested };
  }

  it('opens links and places or closes the preview without resolving a runtime', async () => {
    const h = harness();
    expect(await h.call(A9_ACTIONS.LINK_OPEN, { url: 'https://example.com/' })).toEqual({ ok: true, opened: 'https://example.com/' });
    expect(await h.call(A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p3', bounds: { x: 1.5, y: 2, width: 300, height: 200 } })).toEqual({ ok: true, shown: true });
    expect(await h.call(A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p3', bounds: null })).toEqual({ ok: true, shown: false });
    expect(await h.call(A9_ACTIONS.PREVIEW_CLOSE, { previewId: 'p3' })).toEqual({ ok: true, closed: true });
    expect(h.calls).toEqual([
      ['link', 'https://example.com/'],
      ['layout', 'p3', { x: 1.5, y: 2, width: 300, height: 200 }],
      ['layout', 'p3', null],
      ['close', 'p3'],
    ]);
    expect(h.runtimeRequests()).toBe(0);
  });

  it.each([
    [A9_ACTIONS.LINK_OPEN, { url: 'https://example.com/', extra: 1 }],
    [A9_ACTIONS.LINK_OPEN, { url: 42 }],
    [A9_ACTIONS.LINK_OPEN, { url: 'https://example.com/' + 'a'.repeat(2048) }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1' }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'x1', bounds: null }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p0', bounds: null }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: { x: -1, y: 0, width: 10, height: 10 } }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: { x: 0, y: 0, width: 0, height: 10 } }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: { x: 0, y: 0, width: NaN, height: 10 } }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: { x: 0, y: 0, width: 20001, height: 10 } }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: { x: 0, y: 0, width: 10, height: 10, z: 1 } }],
    [A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: [0, 0, 10, 10] }],
    [A9_ACTIONS.PREVIEW_CLOSE, {}],
    [A9_ACTIONS.PREVIEW_OPEN, { path: 'report.html' }],
    [A9_ACTIONS.PREVIEW_OPEN, { path: 'report.html', placement: 'tab' }],
    [A9_ACTIONS.PREVIEW_OPEN, { path: '', placement: 'panel' }],
  ])('rejects %s %j', async (action, payload) => {
    const h = harness();
    const scope = action === A9_ACTIONS.PREVIEW_OPEN ? SCOPE : undefined;
    expect(await h.call(action, payload, scope)).toMatchObject({ ok: false, error: { code: 'A9_PAYLOAD_INVALID' } });
    expect(h.calls).toEqual([]);
  });

  it('refuses a scope on host-only actions, an unknown sender and a missing host capability', async () => {
    const h = harness();
    expect(await h.call(A9_ACTIONS.LINK_OPEN, { url: 'https://example.com/' }, SCOPE)).toMatchObject({ ok: false, error: { code: 'A9_SCOPE_INVALID' } });
    const denied = harness({ sender: () => false });
    expect(await denied.call(A9_ACTIONS.LINK_OPEN, { url: 'https://example.com/' })).toMatchObject({ ok: false, error: { code: 'RENDERER_CAPABILITY_DENIED' } });
    const bare = harness({ config: { openExternalLink: undefined, layoutLocalPreview: undefined } });
    expect(await bare.call(A9_ACTIONS.LINK_OPEN, { url: 'https://example.com/' })).toMatchObject({ ok: false, error: { code: 'A9_LINK_UNAVAILABLE' } });
    expect(await bare.call(A9_ACTIONS.PREVIEW_LAYOUT, { previewId: 'p1', bounds: null })).toMatchObject({ ok: false, error: { code: 'A9_PREVIEW_UNAVAILABLE' } });
    expect(h.calls).toEqual([]);
  });

  it('routes a scoped preview open to the runtime with only path and placement', async () => {
    const h = harness();
    expect(await h.call(A9_ACTIONS.PREVIEW_OPEN, { path: 'report.html', placement: 'window' }, SCOPE)).toEqual({ ok: true, previewId: 'p1' });
    expect(h.calls).toEqual([['open', { path: 'report.html', placement: 'window' }]]);
  });
});

describe('A9-83 B2 runtime: preview requests are checked against the workspace', () => {
  async function runtimeFor(openLocalPreview?: (input: any) => any) {
    const base = tempDir('a9-83-preview-runtime-');
    const workspaceRoot = path.join(base, '中文 工作区');
    fs.mkdirSync(path.join(workspaceRoot, 'img'), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'report.html'), '<p>报告</p>');
    fs.writeFileSync(path.join(workspaceRoot, 'img', 'a.png'), 'png');
    fs.writeFileSync(path.join(base, 'outside.html'), '<p>x</p>');
    const databases: any[] = [];
    const runtime = createA9AgentRuntime({ workspaceRoot, dataRoot: path.join(base, 'data'),
      ...(openLocalPreview ? { openLocalPreview } : {}),
      openDatabase: (file: string, options: any) => { const db = new Database(file, options); databases.push(db); return db; } });
    return {
      workspaceRoot, runtime,
      async close() { try { await runtime.shutdown(); } finally { for (const db of databases) if (db.open) db.close(); } },
    };
  }

  it('passes the validated relative path and placement to the host, in read-only mode too', async () => {
    const opened: any[] = [];
    const f = await runtimeFor(input => { opened.push(input); return { ok: true, previewId: 'p1' }; });
    try {
      f.runtime.setMode('read_only');
      expect(await f.runtime.openLocalPreview({ path: 'report.html', placement: 'panel' })).toEqual({ ok: true, previewId: 'p1' });
      expect(await f.runtime.openLocalPreview({ path: 'img/a.png', placement: 'window' })).toEqual({ ok: true, previewId: 'p1' });
      expect(opened).toEqual([
        { workspaceRoot: f.workspaceRoot, relativePath: 'report.html', placement: 'panel' },
        { workspaceRoot: f.workspaceRoot, relativePath: 'img/a.png', placement: 'window' },
      ]);
    } finally { await f.close(); }
  });

  it('refuses paths outside the workspace before reaching the host', async () => {
    const opened: any[] = [];
    const f = await runtimeFor(input => { opened.push(input); return { ok: true }; });
    try {
      for (const [requested, expected] of [['../outside.html', 'A9_PREVIEW_PATH_INVALID'], ['img/../report.html', 'A9_PREVIEW_PATH_INVALID'], ['/etc/hosts.html', 'A9_PREVIEW_PATH_INVALID'],
        ['C:/x.html', 'A9_PREVIEW_PATH_INVALID'], ['notes.txt', 'A9_PREVIEW_FORMAT_UNSUPPORTED'], ['', 'A9_PREVIEW_PATH_INVALID']]) {
        expect(await asyncCode(f.runtime.openLocalPreview({ path: requested, placement: 'panel' }))).toBe(expected);
      }
      expect(opened).toEqual([]);
    } finally { await f.close(); }
  });

  it('reports an unavailable preview when the host gives no opener', async () => {
    const f = await runtimeFor();
    try {
      expect(await asyncCode(f.runtime.openLocalPreview({ path: 'report.html', placement: 'panel' }))).toBe('A9_PREVIEW_UNAVAILABLE');
    } finally { await f.close(); }
  });
});

/** 渲染侧最小 DOM：够 a9-card-renderers 构造节点与事件。 */
function fakeDocument() {
  const make = (tag: string): any => {
    const node: any = {
      tag, children: [] as any[], attributes: {} as any, listeners: {} as any, dataset: {} as any, className: '', _text: '',
      get textContent() { return node._text + node.children.map((child: any) => child.textContent).join(''); },
      set textContent(value: string) { node._text = value; node.children = []; },
      get firstChild() { return node.children[0] || (node._text ? { text: node._text } : null); },
      appendChild(child: any) { node.children.push(child); return child; },
      setAttribute(name: string, value: string) { node.attributes[name] = value; },
      addEventListener(type: string, fn: any) { (node.listeners[type] = node.listeners[type] || []).push(fn); },
      fire(type: string, extra: any = {}) { const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra }; (node.listeners[type] || []).forEach((fn: any) => fn(event)); return event; },
    };
    return node;
  };
  return { createElement: make, createTextNode: (text: string) => ({ tag: '#text', textContent: text, children: [] }) };
}

describe('A9-83 B2 renderer: links and previewable attachments', () => {
  beforeEach(() => { (globalThis as any).document = fakeDocument(); });
  afterEach(() => { delete (globalThis as any).document; });

  it('finds web addresses that end at spaces, CJK text and trailing punctuation', () => {
    const links = (value: string) => cardRenderers.splitLinks(value).filter((part: any) => part.url).map((part: any) => part.url);
    expect(links('见 https://example.com/a?b=1。然后')).toEqual(['https://example.com/a?b=1']);
    expect(links('请访问https://example.com以及')).toEqual(['https://example.com/']);
    expect(links('(https://en.wikipedia.org/wiki/Foo_(bar))')).toEqual(['https://en.wikipedia.org/wiki/Foo_(bar)']);
    expect(links('x https://a.example/c, y http://u:p@h.example z')).toEqual(['https://a.example/c']);
    expect(links('javascript:alert(1) file:///C:/a.html \\\\server\\share xhttps://no.example')).toEqual([]);
    const parts = cardRenderers.splitLinks('A https://example.com. B');
    expect(parts.map((part: any) => part.text).join('')).toBe('A https://example.com. B');
  });

  it('renders links whose click hands the address to the opener and never navigates', () => {
    const opened: string[] = [];
    const node = (globalThis as any).document.createElement('p');
    cardRenderers.appendLinkedText(node, '报告见 https://example.com/r 。', (url: string) => opened.push(url));
    const link = node.children.find((child: any) => child.tag === 'a');
    expect(link).toMatchObject({ className: 'external-link', href: 'https://example.com/r', textContent: 'https://example.com/r' });
    expect(link.title).toContain('https://example.com/r');
    expect(link.fire('click').defaultPrevented).toBe(true);
    expect(link.fire('auxclick', { button: 1 }).defaultPrevented).toBe(true);
    expect(opened).toEqual(['https://example.com/r', 'https://example.com/r']);
    expect(node.textContent).toBe('报告见 https://example.com/r 。');
    const plain = (globalThis as any).document.createElement('p');
    cardRenderers.appendLinkedText(plain, 'https://example.com/r');
    expect(plain.children).toHaveLength(0);
    expect(plain.textContent).toBe('https://example.com/r');
  });

  it('makes only sent image and HTML attachment chips clickable for preview', () => {
    const previews: string[] = [];
    const onPreview = (value: string) => previews.push(value);
    const image = cardRenderers.buildAttachmentChip({ path: '附件/2026-12-08/图.png', name: '图.png', kind: 'image', size: '1.0 KB' }, undefined, onPreview);
    expect(image.tag).toBe('button');
    expect(image.title).toBe('预览 附件/2026-12-08/图.png（1.0 KB）');
    image.fire('click');
    const page = cardRenderers.buildAttachmentChip({ path: '附件/2026-12-08/页.html', name: '页.html', kind: 'code' }, undefined, onPreview);
    expect(page.tag).toBe('button');
    page.fire('click');
    expect(previews).toEqual(['附件/2026-12-08/图.png', '附件/2026-12-08/页.html']);
    const sheet = cardRenderers.buildAttachmentChip({ path: '附件/2026-12-08/表.xlsx', name: '表.xlsx', kind: 'table' }, undefined, onPreview);
    expect(sheet.tag).toBe('span');
    const composer = cardRenderers.buildAttachmentChip({ name: '图.png', kind: 'image' }, () => {}, onPreview);
    expect(composer.tag).toBe('span');
  });

  it('renders request bodies with clickable links and previewable chips only when asked', () => {
    const doc = (globalThis as any).document;
    const prompt = `看 https://example.com/x\n\n${cardRenderers.ATTACHMENT_NOTE_HEADER}\n- 附件/2026-12-08/图.png（图片，1.0 KB）`;
    const opened: string[] = [];
    const previews: string[] = [];
    const rich = doc.createElement('div');
    cardRenderers.renderRequestBody(rich, prompt, 1000, '', { onOpenLink: (url: string) => opened.push(url), onPreview: (p: string) => previews.push(p) });
    expect(rich.children.some((child: any) => child.tag === 'a')).toBe(true);
    const chips = rich.children.find((child: any) => child.className === 'attachment-chips sent');
    expect(chips.children[0].tag).toBe('button');
    const plain = doc.createElement('div');
    cardRenderers.renderRequestBody(plain, prompt, 1000);
    expect(plain.children.some((child: any) => child.tag === 'a')).toBe(false);
    expect(plain.children.find((child: any) => child.className === 'attachment-chips sent').children[0].tag).toBe('span');
  });

  it('knows which files can be previewed', () => {
    expect(['a.html', 'b.HTM', 'c.png', 'd.JPEG', 'e.svg', 'f.ico', 'g.webp'].map(cardRenderers.previewKindOf)).toEqual(['html', 'html', 'image', 'image', 'image', 'image', 'image']);
    expect(['a.txt', 'b.js', 'c.pdf', 'html', ''].map(cardRenderers.previewKindOf)).toEqual([null, null, null, null, null]);
  });
});

describe('A9-83 B2 renderer: preview placement follows the panel and hides when covered', () => {
  const source = fs.readFileSync(path.join(productRoot, 'renderer/a9-workbench.js'), 'utf8');
  const slice = source.slice(source.indexOf('  const PREVIEW_MIN_SIZE = 40;'), source.indexOf('  /**\n   * ADR-0114：轮次提交复用事件流'));

  function harness() {
    const nodes: Record<string, any> = {};
    const node = (id: string) => (nodes[id] = nodes[id] || {
      id, hidden: id === 'local-preview', title: '', textContent: '', classList: { set: new Set<string>(), add(c: string) { this.set.add(c); }, remove(c: string) { this.set.delete(c); }, contains(c: string) { return this.set.has(c); } },
      getBoundingClientRect: () => ({ left: 900, top: 200, width: 402, height: 302 }),
      contains: (other: any) => other === nodes['local-preview-host'],
    });
    let covered = false;
    const calls: any[] = [];
    const toasts: any[] = [];
    let resolveOpen: (value: any) => void = () => {};
    const context: any = {
      root: { innerWidth: 1366, innerHeight: 768, setTimeout: (fn: any) => { fn(); return 0; }, setInterval: () => 1, clearInterval: () => {}, addEventListener() {}, removeEventListener() {} },
      document: { elementFromPoint: (x: number, y: number) => (covered && x > 1100 && y > 400 ? { id: 'toast' } : nodes['local-preview-host']), addEventListener() {}, removeEventListener() {}, body: null },
      state: { localPreview: null, localPreviewRequest: 0, browse: null },
      el: node,
      text: (id: string, value: string) => { node(id).textContent = value; },
      setHidden: (id: string, hidden: boolean) => { node(id).hidden = hidden; },
      openInspector: () => {},
      showToast: (...args: any[]) => toasts.push(args),
      errorMessage: (response: any, fallback: string) => response?.error?.code || fallback,
      inspectorScopeKey: () => context.scopeKey,
      scopeKey: 'ws\u0000conv-1',
      previewKindOf: cardRenderers.previewKindOf,
      openWorkspaceFile: (p: string) => calls.push(['source', p]),
      console: { warn: (...args: any[]) => calls.push(['warn', ...args]) },
      Promise,
      a9: {
        openLocalPreview: (p: string, placement: string) => { calls.push(['open', p, placement]); return new Promise(resolve => { resolveOpen = resolve; }); },
        layoutLocalPreview: (id: string, bounds: any) => { calls.push(['layout', id, bounds]); return Promise.resolve({ ok: true }); },
        closeLocalPreview: (id: string) => { calls.push(['close', id]); return Promise.resolve({ ok: true }); },
      },
    };
    vm.runInNewContext(`${slice}
      this.openLocalPreview = openLocalPreview; this.closeLocalPreview = closeLocalPreview; this.syncPreviewLayout = syncPreviewLayout;
      this.syncLocalPreviewScope = syncLocalPreviewScope; this.previewHostBounds = previewHostBounds;`, context);
    return { context, nodes, calls, toasts, cover(value: boolean) { covered = value; }, resolveOpen: (value: any) => resolveOpen(value) };
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));

  it('reports the host rectangle inside its border and null while something covers it', async () => {
    const h = harness();
    const opening = h.context.openLocalPreview('report.html');
    expect(h.nodes['local-preview'].hidden).toBe(false);
    expect(h.nodes['inspector-panel-files'].classList.contains('previewing')).toBe(true);
    h.resolveOpen({ ok: true, previewId: 'p7', previewed: 'report.html', kind: 'html' });
    await opening;
    expect(h.calls).toContainEqual(['layout', 'p7', { x: 901, y: 201, width: 400, height: 300 }]);
    h.cover(true);
    h.context.syncPreviewLayout(false);
    expect(h.calls).toContainEqual(['layout', 'p7', null]);
    // 位置不变时不重复发送。
    const count = h.calls.filter(call => call[0] === 'layout').length;
    h.context.syncPreviewLayout(false);
    expect(h.calls.filter(call => call[0] === 'layout').length).toBe(count);
  });

  it('hides when the host is partly outside the window or too small', () => {
    const h = harness();
    h.context.state.localPreview = { previewId: 'p1' };
    h.nodes['local-preview'] = { hidden: false };
    h.nodes['local-preview-host'] = { getBoundingClientRect: () => ({ left: 1200, top: 200, width: 402, height: 302 }), contains: () => true };
    expect(h.context.previewHostBounds()).toBeNull();
    h.nodes['local-preview-host'].getBoundingClientRect = () => ({ left: 10, top: 10, width: 30, height: 300 });
    expect(h.context.previewHostBounds()).toBeNull();
  });

  it('closes a preview that finished opening after the user closed it or switched conversation', async () => {
    const h = harness();
    const opening = h.context.openLocalPreview('img/a.png');
    h.context.closeLocalPreview();
    h.resolveOpen({ ok: true, previewId: 'p2', previewed: 'img/a.png', kind: 'image' });
    await opening;
    await flush();
    expect(h.calls).toContainEqual(['close', 'p2']);
    expect(h.context.state.localPreview).toBeNull();
    expect(h.calls.some(call => call[0] === 'layout')).toBe(false);

    const second = h.context.openLocalPreview('report.html');
    h.resolveOpen({ ok: true, previewId: 'p3', previewed: 'report.html', kind: 'html' });
    await second;
    h.context.scopeKey = 'ws\u0000conv-2';
    h.context.syncLocalPreviewScope();
    await flush();
    expect(h.calls).toContainEqual(['close', 'p3']);
    expect(h.nodes['local-preview'].hidden).toBe(true);
    expect(h.nodes['inspector-panel-files'].classList.contains('previewing')).toBe(false);
  });

  // 审查修复（2026-12-08）：不选目录、关掉最后一个工作区时快照被直接清空，不经过 renderSnapshot。
  it('closes the preview at the next layout sync once the workspace is gone, even without a snapshot render', async () => {
    const h = harness();
    const opening = h.context.openLocalPreview('report.html');
    h.resolveOpen({ ok: true, previewId: 'p5', previewed: 'report.html', kind: 'html' });
    await opening;
    const layouts = h.calls.filter(call => call[0] === 'layout').length;
    h.context.scopeKey = '';
    h.context.syncPreviewLayout(true);
    await flush();
    expect(h.calls).toContainEqual(['close', 'p5']);
    expect(h.calls.filter(call => call[0] === 'layout').length).toBe(layouts);
    expect(h.context.state.localPreview).toBeNull();
    expect(h.nodes['local-preview'].hidden).toBe(true);
  });

  it('closes the preview right where the snapshot is cleared without a render', () => {
    for (const marker of ["if (code === 'A9_WORKSPACE_REQUIRED') {", 'renderConversationDirectory({ ...state.snapshot, activeConversationId: null });',
      'const response = await api.a9.closeWorkspace(workspaceId);']) {
      const start = source.indexOf(marker);
      expect(start).toBeGreaterThan(0);
      expect(source.slice(start, source.indexOf('state.snapshot = null', start))).toContain('closeLocalPreview()');
    }
  });

  it('hides the panel and offers the source view when the host refuses an HTML preview', async () => {
    const h = harness();
    const opening = h.context.openLocalPreview('report.html');
    h.resolveOpen({ ok: false, error: { code: 'A9_PREVIEW_BYTE_LIMIT' } });
    await opening;
    expect(h.nodes['local-preview'].hidden).toBe(true);
    expect(h.toasts[0][0]).toBe('预览没有打开');
    expect(h.toasts[0][1]).toContain('A9_PREVIEW_BYTE_LIMIT');
    h.toasts[0][2].run();
    expect(h.calls).toContainEqual(['source', 'report.html']);
  });
});

describe('A9-83 B2 static contract', () => {
  const read = (relative: string) => fs.readFileSync(path.join(productRoot, relative), 'utf8');

  it('exposes the new calls from preload, sending host-only ones without a scope', () => {
    const preload = read('preload.js');
    expect(preload).toContain("openExternalLink: url => a9Request('a9.link.open', { url })");
    expect(preload).toContain("openLocalPreview: (path, placement) => boundRequest('a9.preview.open', { path, placement })");
    expect(preload).toContain("layoutLocalPreview: (previewId, bounds) => a9Request('a9.preview.layout', { previewId, bounds })");
    expect(preload).toContain("closeLocalPreview: previewId => a9Request('a9.preview.close', { previewId })");
  });

  it('closes previews with the main window, on renderer reload or crash, and at shutdown', () => {
    const main = read('main.js');
    expect(main).toContain("if (isMainFrame && !isInPlace && a9LocalPreviewManager) a9LocalPreviewManager.closeEmbedded();");
    expect(main.match(/a9LocalPreviewManager\.closeAll\(\)/g)).toHaveLength(2);
    expect(main).toContain("window.webContents.on('render-process-gone', (_event, details) => {\n    if (a9LocalPreviewManager) a9LocalPreviewManager.closeEmbedded();");
  });

  it('keeps the renderer CSP and adds preview markup without forbidden CSS', () => {
    const html = read('renderer/workbench.html');
    expect(html).toContain("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'");
    expect(html).toContain('<div id="local-preview-host" class="local-preview-host">');
    const css = read('renderer/a9-workbench.css');
    expect(css).not.toMatch(/backdrop-filter/);
    const section = css.slice(css.indexOf('/* A9-83 Batch 2（ADR-0409）'));
    expect(section).toContain('.local-preview-host');
    expect(section).not.toMatch(/url\(|@import|https?:/);
  });
});
