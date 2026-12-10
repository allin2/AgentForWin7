'use strict';

/**
 * A9-83 Batch 2（ADR-0409 方案 B）：工作区 HTML 与图片的本地预览。
 *
 * 预览页在独立的 BrowserView（嵌入主窗口信息面板）或独立窗口中显示，与主界面不同进程、
 * 不同会话分区，每次打开新建分区。隔离沿用 A9-70 受限预览：沙箱、禁用脚本、无 Preload、
 * 禁止导航与新窗口、拒绝权限与下载，并注入 CSP。与 A9-70 的差别只有一处：HTML 可以加载
 * 同一工作区内的图片与样式表，由宿主逐个检查后读出内容交给预览页；其余请求一律取消并计数。
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const { injectPreviewCsp, isPreviewTargetUrl, classifyBlockedRequest } = require('./a9-office-preview');
const { resolveAppIconPath } = require('./policy');

const LOCAL_PREVIEW_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' file:; img-src file: data:; font-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const HTML_TYPES = Object.freeze({ '.html': 'text/html', '.htm': 'text/html' });
const IMAGE_TYPES = Object.freeze({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
});
const STYLE_TYPES = Object.freeze({ '.css': 'text/css' });
const SUBRESOURCE_TYPES = Object.freeze({ image: IMAGE_TYPES, stylesheet: STYLE_TYPES });
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
const MAX_RESOURCES = 200;
const MAX_RESOURCE_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_PREVIEW_WINDOWS = 4;
const MAX_BLOCKED_RECORDS = 50;
const MAX_CLOSED_GATES = 20;
const MIN_EMBEDDED_SIZE = 40;
const PARTITION_PREFIX = 'a9-local-preview';
const NET_ERR_ACCESS_DENIED = -10;

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function fsFailure(error) {
  return error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ? fail('A9_PREVIEW_NOT_FOUND', '文件不存在或已被移走。')
    : fail('A9_PREVIEW_UNREADABLE', '无法读取这个文件。');
}

/** 候选路径相对工作区的路径；不在工作区内（含工作区本身）时为 null。 */
function insideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? relative : null;
}

/** 逐级确认不是符号链接或联接，实际路径仍在工作区内，是普通文件且大小在上限内。 */
function resolveInsideWorkspace(realRoot, lexical, types, maxBytes) {
  const relative = insideRoot(realRoot, lexical);
  if (!relative) throw fail('A9_PREVIEW_OUTSIDE_WORKSPACE', '只能预览当前工作区内的文件。');
  // 冒号会指向 NTFS 备用数据流，通配与控制字符不会出现在正常文件名里。
  if (/[:*?"<>|\u0000-\u001f]/.test(relative)) throw fail('A9_PREVIEW_PATH_INVALID', '文件路径不合规。');
  const mimeType = types[path.extname(lexical).toLowerCase()];
  if (!mimeType) throw fail('A9_PREVIEW_FORMAT_UNSUPPORTED', '这种文件不能预览。');
  let probe = realRoot;
  for (const segment of relative.split(path.sep)) {
    probe = path.join(probe, segment);
    let stat;
    try { stat = fs.lstatSync(probe); } catch (error) { throw fsFailure(error); }
    if (stat.isSymbolicLink()) throw fail('A9_PREVIEW_SYMLINK_REJECTED', '路径中含符号链接或目录联接，不预览。');
  }
  let absolute;
  try { absolute = fs.realpathSync(lexical); } catch (error) { throw fsFailure(error); }
  const realRelative = insideRoot(realRoot, absolute);
  if (!realRelative) throw fail('A9_PREVIEW_OUTSIDE_WORKSPACE', '只能预览当前工作区内的文件。');
  const stat = fs.lstatSync(absolute);
  if (!stat.isFile()) throw fail('A9_PREVIEW_NOT_FILE', '只能预览文件。');
  if (stat.size <= 0 || stat.size > maxBytes) throw fail('A9_PREVIEW_BYTE_LIMIT', '文件为空或超过预览上限。');
  return { absolute, relative: realRelative.split(path.sep).join('/'), mimeType, bytes: stat.size };
}

function validateLocalPreviewTarget(workspaceRoot, relativePath) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot || typeof relativePath !== 'string' || !relativePath
    || relativePath.length > 4096 || /[\\\u0000-\u001f:*?"<>|]/.test(relativePath)
    || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw fail('A9_PREVIEW_PATH_INVALID', '文件路径不合规。');
  }
  const extension = path.extname(relativePath).toLowerCase();
  const kind = HTML_TYPES[extension] ? 'html' : IMAGE_TYPES[extension] ? 'image' : null;
  if (!kind) throw fail('A9_PREVIEW_FORMAT_UNSUPPORTED', '只能预览 HTML 与图片。');
  let realRoot;
  try { realRoot = fs.realpathSync(workspaceRoot); } catch (error) { throw fsFailure(error); }
  const file = resolveInsideWorkspace(realRoot, path.resolve(realRoot, relativePath),
    kind === 'html' ? HTML_TYPES : IMAGE_TYPES, kind === 'html' ? MAX_HTML_BYTES : MAX_IMAGE_BYTES);
  return { ...file, kind, realRoot, fileUrl: pathToFileURL(file.absolute).href };
}

/** 读出预览目标；HTML 注入 CSP。读取时文件变大超过上限同样拒绝。 */
function readPreviewDocument(target) {
  let bytes;
  try { bytes = fs.readFileSync(target.absolute); } catch (error) { throw fsFailure(error); }
  const limit = target.kind === 'html' ? MAX_HTML_BYTES : MAX_IMAGE_BYTES;
  if (!bytes.length || bytes.length > limit) throw fail('A9_PREVIEW_BYTE_LIMIT', '文件为空或超过预览上限。');
  if (target.kind !== 'html') return bytes;
  try { return injectPreviewCsp(bytes, LOCAL_PREVIEW_CSP); }
  catch (error) {
    if (error && error.code === 'A9_OFFICE_PREVIEW_ENCODING_UNSUPPORTED') {
      throw fail('A9_PREVIEW_ENCODING_UNSUPPORTED', 'UTF-16 编码的 HTML 不能预览。');
    }
    throw error;
  }
}

function isValidUtf8(buffer) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch (_notUtf8) {
    return false;
  }
}

/** file: URL 且无主机名时给出本机路径；UNC、远程与无法解析的地址为 null（不触碰文件系统）。 */
function localPathOf(requestUrl) {
  let parsed;
  try { parsed = new URL(requestUrl); } catch (_invalid) { return null; }
  if (parsed.protocol !== 'file:' || parsed.host !== '') return null;
  try { return fileURLToPath(parsed); } catch (_encodedSeparator) { return null; }
}

/**
 * 一次预览的请求关口。`admits` 供请求过滤使用，只做结构判断；`serve` 供 file 协议拦截使用，
 * 完整校验后由宿主读出内容。两者都只认目标文档与工作区内的图片、样式表。
 */
function createResourceGate(target, document) {
  let served = 0;
  let servedBytes = 0;
  let blockedCount = 0;
  let released = false;
  const blocked = [];
  function record(requestUrl, reason) {
    blockedCount += 1;
    if (blocked.length < MAX_BLOCKED_RECORDS) {
      blocked.push({ kind: classifyBlockedRequest(requestUrl), reason: String(reason).slice(0, 80), url: String(requestUrl).slice(0, 200) });
    }
  }
  function admits(requestUrl, resourceType) {
    if (released) return false;
    if (isPreviewTargetUrl(requestUrl, target.fileUrl)) return resourceType === 'mainFrame';
    const types = target.kind === 'html' ? SUBRESOURCE_TYPES[resourceType] : null;
    if (!types) return false;
    const lexical = localPathOf(requestUrl);
    return Boolean(lexical && insideRoot(target.realRoot, lexical) && types[path.extname(lexical).toLowerCase()]);
  }
  function serve(requestUrl) {
    if (released) throw fail('A9_PREVIEW_CLOSED');
    if (isPreviewTargetUrl(requestUrl, target.fileUrl)) {
      return {
        mimeType: target.mimeType,
        ...(target.kind === 'html' && isValidUtf8(document) ? { charset: 'utf-8' } : {}),
        headers: { 'Content-Security-Policy': LOCAL_PREVIEW_CSP },
        data: document,
      };
    }
    const lexical = target.kind === 'html' ? localPathOf(requestUrl) : null;
    if (!lexical) throw fail('A9_PREVIEW_RESOURCE_BLOCKED');
    if (served >= MAX_RESOURCES) throw fail('A9_PREVIEW_RESOURCE_LIMIT');
    const file = resolveInsideWorkspace(target.realRoot, lexical, { ...IMAGE_TYPES, ...STYLE_TYPES }, MAX_RESOURCE_BYTES);
    if (servedBytes + file.bytes > MAX_RESOURCE_TOTAL_BYTES) throw fail('A9_PREVIEW_RESOURCE_LIMIT');
    let data;
    try { data = fs.readFileSync(file.absolute); } catch (error) { throw fsFailure(error); }
    if (!data.length || data.length > MAX_RESOURCE_BYTES || servedBytes + data.length > MAX_RESOURCE_TOTAL_BYTES) {
      throw fail('A9_PREVIEW_RESOURCE_LIMIT');
    }
    served += 1;
    servedBytes += data.length;
    return { mimeType: file.mimeType, ...(file.mimeType === 'text/css' && isValidUtf8(data) ? { charset: 'utf-8' } : {}), data };
  }
  /**
   * 预览关闭后丢掉文档内容。会话分区与其拦截器在 Electron 22 中留到退出，拦截器仍引用本关口，
   * 所以内容必须在这里释放；之后的请求一律拒绝。
   */
  function release() {
    released = true;
    document = null;
  }
  return {
    admits,
    serve,
    record,
    release,
    summary: () => ({ served, servedBytes, blockedCount, blocked: blocked.slice(), retainedBytes: document ? document.length : 0 }),
  };
}

function previewWebPreferences(previewSession) {
  return {
    session: previewSession,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    javascript: false,
    webviewTag: false,
    plugins: false,
    devTools: false,
    disableDialogs: true,
    navigateOnDragDrop: false,
    spellcheck: false,
  };
}

function createLocalPreviewManager(options = {}) {
  const { BrowserView, BrowserWindow, session } = options;
  const getHostWindow = typeof options.getHostWindow === 'function' ? options.getHostWindow : () => null;
  const onCleanupError = typeof options.onCleanupError === 'function' ? options.onCleanupError : null;
  let counter = 0;
  let embedded = null;
  const windows = new Set();
  // 打开中的预览各自的关口。关闭后关口已丢掉文档内容，只剩请求计数，最多保留 MAX_CLOSED_GATES 个供诊断。
  const gates = new Map();
  const closedGates = new Map();

  function reportCleanup(error) {
    if (onCleanupError) onCleanupError(error);
    else throw error;
  }

  function reportCleanupAfterFailure(cleanupError, failure) {
    try {
      reportCleanup(cleanupError);
      return;
    } catch (_reportError) {
      if (onCleanupError) {
        process.emitWarning('预览清理诊断未写入。', { code: 'A9_PREVIEW_CLEANUP_DIAGNOSTIC_FAILED' });
      }
    }
    try { failure.cleanupError = cleanupError; }
    catch (_attachError) { process.emitWarning('预览资源清理失败。', { code: 'A9_PREVIEW_CLEANUP_FAILED' }); }
  }

  function createPreviewSession(id, gate) {
    if (!session || typeof session.fromPartition !== 'function') throw fail('A9_PREVIEW_UNAVAILABLE', '本地预览不可用。');
    const previewSession = session.fromPartition(`${PARTITION_PREFIX}-${id}`, { cache: false });
    previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    if (typeof previewSession.setPermissionCheckHandler === 'function') previewSession.setPermissionCheckHandler(() => false);
    previewSession.on('will-download', (event) => { event.preventDefault(); });
    previewSession.webRequest.onBeforeRequest((details, callback) => {
      if (gate.admits(details.url, details.resourceType)) {
        callback({ cancel: false });
        return;
      }
      gate.record(details.url, details.resourceType || 'request');
      callback({ cancel: true });
    });
    // 文件内容只经拦截器由宿主读出；拦截器不可用时失败关闭，不退回到由预览页直接读盘。
    if (!previewSession.protocol || typeof previewSession.protocol.interceptBufferProtocol !== 'function') {
      throw fail('A9_PREVIEW_ISOLATION_UNAVAILABLE', '本地预览的隔离不可用。');
    }
    const intercepted = previewSession.protocol.interceptBufferProtocol('file', (request, callback) => {
      try {
        callback(gate.serve(request.url));
      } catch (error) {
        gate.record(request.url, error && error.code ? error.code : 'A9_PREVIEW_RESOURCE_BLOCKED');
        callback({ error: NET_ERR_ACCESS_DENIED });
      }
    });
    if (intercepted === false) throw fail('A9_PREVIEW_ISOLATION_UNAVAILABLE', '本地预览的隔离不可用。');
    return previewSession;
  }

  function prepare(workspaceRoot, relativePath) {
    const target = validateLocalPreviewTarget(workspaceRoot, relativePath);
    const document = readPreviewDocument(target);
    counter += 1;
    const id = `p${counter}`;
    const gate = createResourceGate(target, document);
    let previewSession;
    try {
      previewSession = createPreviewSession(counter, gate);
    } catch (error) {
      gate.release();
      throw error;
    }
    gates.set(id, gate);
    return { id, target, previewSession };
  }

  function releasePreview(id) {
    const gate = gates.get(id);
    if (!gate) return;
    gates.delete(id);
    gate.release();
    closedGates.set(id, gate);
    while (closedGates.size > MAX_CLOSED_GATES) closedGates.delete(closedGates.keys().next().value);
  }

  function lockContents(contents, target) {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const keepOnTarget = (event, url) => { if (!isPreviewTargetUrl(url, target.fileUrl)) event.preventDefault(); };
    contents.on('will-navigate', keepOnTarget);
    contents.on('will-redirect', keepOnTarget);
    contents.on('will-attach-webview', (event) => { event.preventDefault(); });
  }

  /**
   * Electron 22 中 BrowserView 的 webContents.close() 不会结束预览进程（开发机冒烟实测），
   * 只有 destroy() 会；新版本若去掉 destroy 再退回 close。
   */
  function destroyContents(contents) {
    if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) return;
    if (typeof contents.destroy === 'function') contents.destroy();
    else if (typeof contents.close === 'function') contents.close();
  }

  function detach(entry) {
    if (!entry || !entry.attached) return;
    entry.attached = false;
    const host = entry.host;
    if (host && !host.isDestroyed()) host.removeBrowserView(entry.view);
  }

  function closeEmbedded(previewId, onFailure = reportCleanup) {
    if (previewId !== undefined && (!embedded || embedded.id !== previewId)) return { ok: true, closed: false };
    const entry = embedded;
    embedded = null;
    if (!entry) return { ok: true, closed: false };
    try {
      detach(entry);
      destroyContents(entry.view.webContents);
    } catch (error) {
      onFailure(error);
    } finally {
      releasePreview(entry.id);
    }
    return { ok: true, closed: true };
  }

  async function openEmbedded({ workspaceRoot, relativePath }) {
    const host = getHostWindow();
    if (!host || host.isDestroyed() || !BrowserView) throw fail('A9_PREVIEW_UNAVAILABLE', '本地预览不可用。');
    const { id, target, previewSession } = prepare(workspaceRoot, relativePath);
    let view;
    let entry = null;
    // 从构造视图到开始加载是一整段：任一步失败都销毁视图并释放文档，不留半初始化的预览。
    try {
      closeEmbedded();
      view = new BrowserView({ webPreferences: previewWebPreferences(previewSession) });
      entry = { id, view, host, target, attached: false };
      embedded = entry;
      view.setBackgroundColor('#ffffff');
      lockContents(view.webContents, target);
      view.webContents.on('render-process-gone', () => { closeEmbedded(id); });
    } catch (error) {
      if (entry && embedded === entry) closeEmbedded(id, cleanupError => reportCleanupAfterFailure(cleanupError, error));
      else releasePreview(id);
      throw error;
    }
    try {
      await view.webContents.loadURL(target.fileUrl);
    } catch (_loadFailed) {
      // 加载途中被新的预览替换或被关闭时，旧视图已销毁，加载随之中止。
      if (embedded !== entry) throw fail('A9_PREVIEW_SUPERSEDED', '预览已关闭或已改为预览另一个文件。');
      const failure = fail('A9_PREVIEW_LOAD_FAILED', '预览页面没有加载成功。');
      closeEmbedded(id, cleanupError => reportCleanupAfterFailure(cleanupError, failure));
      throw failure;
    }
    if (embedded !== entry) throw fail('A9_PREVIEW_SUPERSEDED', '预览已关闭或已改为预览另一个文件。');
    return { ok: true, previewId: id, previewed: target.relative, kind: target.kind, bytes: target.bytes, placement: 'panel' };
  }

  /** `bounds` 为主界面 CSS 像素；按主窗口缩放换算为窗口内容区坐标。null 或过小时移走预览视图。 */
  function layoutEmbedded(previewId, bounds) {
    if (!embedded || embedded.id !== previewId) return { ok: true, shown: false, stale: true };
    const entry = embedded;
    const host = entry.host;
    if (!host || host.isDestroyed()) {
      closeEmbedded(previewId);
      return { ok: true, shown: false };
    }
    if (!bounds) {
      detach(entry);
      return { ok: true, shown: false };
    }
    const zoom = Number(host.webContents.getZoomFactor()) || 1;
    const [contentWidth, contentHeight] = host.getContentSize();
    const x = Math.max(0, Math.round(bounds.x * zoom));
    const y = Math.max(0, Math.round(bounds.y * zoom));
    const width = Math.min(contentWidth - x, Math.round(bounds.width * zoom));
    const height = Math.min(contentHeight - y, Math.round(bounds.height * zoom));
    if (!(width >= MIN_EMBEDDED_SIZE) || !(height >= MIN_EMBEDDED_SIZE)) {
      detach(entry);
      return { ok: true, shown: false };
    }
    if (!entry.attached) {
      host.addBrowserView(entry.view);
      entry.attached = true;
    }
    entry.view.setBounds({ x, y, width, height });
    return { ok: true, shown: true };
  }

  async function openWindow({ workspaceRoot, relativePath }) {
    if (!BrowserWindow) throw fail('A9_PREVIEW_UNAVAILABLE', '本地预览不可用。');
    if ([...windows].filter(win => !win.isDestroyed()).length >= MAX_PREVIEW_WINDOWS) {
      throw fail('A9_PREVIEW_WINDOW_LIMIT', `本地预览窗口已打开 ${MAX_PREVIEW_WINDOWS} 个，请先关闭一个。`);
    }
    const { id, target, previewSession } = prepare(workspaceRoot, relativePath);
    const appIconPath = resolveAppIconPath();
    let win = null;
    // 从构造窗口到开始加载是一整段：任一步失败都销毁窗口并释放文档。关闭监听在构造后立即注册，
    // 之后无论哪一步出错、窗口怎样关闭，文档都会释放。
    try {
      win = new BrowserWindow({
        width: 1080,
        height: 760,
        minWidth: 480,
        minHeight: 360,
        show: true,
        ...(appIconPath ? { icon: appIconPath } : {}),
        title: `本地预览 — ${target.relative}`,
        autoHideMenuBar: true,
        backgroundColor: '#ffffff',
        webPreferences: previewWebPreferences(previewSession),
      });
      win.on('closed', () => { windows.delete(win); releasePreview(id); });
      windows.add(win);
      win.setMenuBarVisibility(false);
      lockContents(win.webContents, target);
      // 窗口标题固定为宿主给出的文件路径，不由预览页 <title> 改写。
      win.on('page-title-updated', (event) => { event.preventDefault(); });
    } catch (error) {
      throw discardFailedWindow(win, id, error);
    }
    try {
      await win.loadURL(target.fileUrl);
    } catch (_loadFailed) {
      throw discardFailedWindow(win, id, fail('A9_PREVIEW_LOAD_FAILED', '预览页面没有加载成功。'));
    }
    return { ok: true, previewed: target.relative, kind: target.kind, bytes: target.bytes, placement: 'window' };
  }

  /**
   * 预览窗口没能打开：销毁窗口并释放文档，返回原来的失败供调用方抛出。
   * 销毁出错时文档照样释放。诊断不可用时把清理错误附在原始失败上。
   */
  function discardFailedWindow(win, id, failure) {
    try {
      if (win) {
        windows.delete(win);
        if (!win.isDestroyed()) win.destroy();
      }
    } catch (cleanupError) {
      reportCleanupAfterFailure(cleanupError, failure);
    } finally {
      releasePreview(id);
    }
    return failure;
  }

  function closeAll() {
    closeEmbedded();
    for (const win of [...windows]) {
      try { if (!win.isDestroyed()) win.close(); }
      catch (error) { reportCleanup(error); }
    }
    windows.clear();
  }

  return {
    openEmbedded,
    layoutEmbedded,
    closeEmbedded,
    openWindow,
    closeAll,
    getEmbedded: () => (embedded ? { previewId: embedded.id, attached: embedded.attached, view: embedded.view } : null),
    getWindows: () => [...windows].filter(win => !win.isDestroyed()),
    getRequestSummary: (previewId) => {
      const gate = gates.get(previewId) || closedGates.get(previewId);
      return gate ? gate.summary() : null;
    },
    lastPreviewId: () => (counter ? `p${counter}` : null),
  };
}

module.exports = {
  LOCAL_PREVIEW_CSP,
  HTML_TYPES,
  IMAGE_TYPES,
  STYLE_TYPES,
  MAX_HTML_BYTES,
  MAX_IMAGE_BYTES,
  MAX_RESOURCE_BYTES,
  MAX_RESOURCES,
  MAX_RESOURCE_TOTAL_BYTES,
  MAX_PREVIEW_WINDOWS,
  validateLocalPreviewTarget,
  readPreviewDocument,
  createResourceGate,
  previewWebPreferences,
  createLocalPreviewManager,
};
