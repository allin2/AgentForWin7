'use strict';

const PARTITION = 'persist:a9-browser';
const installed = new WeakSet();
const RECOVERY = {
  STALE_HANDLE: '重新调用 browser_snapshot，并使用最新的 snapshot、frame 和 ref。',
  OPEN_REQUIRED: '先调用 browser_open 打开页面，再获取快照。',
  INVALID_URL: '传入完整的 HTTP 或 HTTPS 地址。',
  NOT_EDITABLE: '用最新快照核对 ref，选择可编辑的输入控件。',
  NOT_SELECT: '用最新快照核对 ref 和 option，选择原生单选控件及其选项。',
  SENSITIVE_SCAN_LIMIT: '敏感控件扫描超限，已拒绝返回正文。请交给用户查看或操作。',
  NAVIGATING: '先调用 browser_wait，传入 {"until":"stable"}，再获取快照。',
  HANDOVER_PENDING: '等待用户在接管卡上点击「继续」或「取消」。',
  TIMEOUT: '浏览器操作超时。重新打开页面，并先核对页面状态再继续。',
};

function browserError(reason) {
  const code = 'A9_BROWSER_' + reason;
  const message = Object.hasOwn(RECOVERY, reason) ? RECOVERY[reason] : '浏览器操作未完成。请核对窗口和页面状态。';
  return Object.assign(new Error(`${code} ${message}`), { code });
}

function webUrl(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/?#]/i.test(raw)
      || /[\u0000-\u0020\u007f-\u009f\\]/.test(raw)) throw browserError('INVALID_URL');
  try {
    return new URL(raw).href;
  } catch {
    throw browserError('INVALID_URL');
  }
}

function allowed(url) {
  try { return Boolean(webUrl(url)); } catch { return false; }
}

function browserSession(session) {
  const partition = session.fromPartition(PARTITION);
  if (!installed.has(partition)) {
    partition.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    partition.setPermissionCheckHandler(() => false);
    partition.on('will-download', event => event.preventDefault());
    partition.webRequest.onBeforeRequest((details, reply) => {
      const navigation = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      reply({ cancel: navigation && !allowed(details.url) });
    });
    installed.add(partition);
  }
  return partition;
}

async function clearSessionData(session) {
  const partition = browserSession(session);
  await partition.closeAllConnections();
  await partition.clearAuthCache();
  await partition.clearStorageData();
  await partition.clearCache();
  await partition.cookies.flushStore();
}

function createBrowserWindow({ BrowserWindow, session, screen }) {
  const area = screen?.getPrimaryDisplay().workAreaSize || { width: 1366, height: 768 };
  const window = new BrowserWindow({
    show: false, frame: true, width: Math.min(1100, area.width - 96), height: Math.min(700, area.height - 96), autoHideMenuBar: true,
    webPreferences: {
      session: browserSession(session), nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true,
      webviewTag: false, plugins: false, devTools: false, disableDialogs: true,
      allowRunningInsecureContent: false, navigateOnDragDrop: false,
    },
  });
  const contents = window.webContents;
  window.on('page-title-updated', event => event.preventDefault());
  const title = () => {
    const url = contents.getURL();
    if (allowed(url)) window.setTitle?.('A9 浏览器 · ' + new URL(url).origin);
  };
  contents.on('did-navigate', title);
  contents.on('did-finish-load', title);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const guard = (event, url) => { if (!allowed(url)) event.preventDefault(); };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-prevent-unload', event => event.preventDefault());
  contents.on('login', event => event.preventDefault());
  return window;
}

module.exports = { webUrl, browserError, createBrowserWindow, clearSessionData };
