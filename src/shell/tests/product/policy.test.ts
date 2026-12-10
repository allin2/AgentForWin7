import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';

const policy = require('../../product/policy.js') as {
  APP_USER_MODEL_ID: string;
  PRODUCT_DISPLAY_NAME: string;
  PRODUCT_WEB_PREFERENCES: Record<string, unknown>;
  createWindowOptions(preloadPath: string, options?: { icon?: string | null }): {
    icon?: string;
    webPreferences: Record<string, unknown>;
  };
  isTrustedLocalUrl(targetUrl: string, rendererRoot: string): boolean;
  resolveAppIconPath(productRoot?: string): string | null;
};

const securityPolicy = require('../../product/security-policy.js') as {
  installSessionPolicy(
    targetSession: {
      setPermissionRequestHandler(fn: (wc: unknown, permission: string, callback: (allowed: boolean) => void) => void): void;
      setPermissionCheckHandler?(fn: (wc: unknown, permission: string) => boolean): void;
      webRequest: {
        onBeforeRequest(
          filter: { urls: string[] },
          listener: (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void,
        ): void;
      };
    },
    options?: {
      rendererRoot?: string;
      onPermissionDenied?: (permission: string) => void;
      onRequestBlocked?: (url: string) => void;
    },
  ): void;
  installWindowPolicy(
    window: {
      webContents: {
        setWindowOpenHandler(fn: (details: { url: string }) => { action: string }): void;
        on(event: string, listener: (...args: any[]) => void): void;
      };
    },
    rendererRoot: string,
    options?: {
      onWindowOpenDenied?: (url: string) => void;
      onNavigationDenied?: (url: string) => void;
      onWebviewDenied?: () => void;
    },
  ): void;
};

const productRoot = join(__dirname, '..', '..', 'product');
const rendererRoot = join(productRoot, 'renderer');

describe('MVP Electron product policy', () => {
  it('locks the Renderer to the required least-privilege preferences', () => {
    expect(policy.PRODUCT_WEB_PREFERENCES).toEqual(expect.objectContaining({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    }));
    expect(Object.isFrozen(policy.PRODUCT_WEB_PREFERENCES)).toBe(true);
    expect(policy.createWindowOptions('/locked/preload.js').webPreferences).toEqual(expect.objectContaining({
      preload: '/locked/preload.js',
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    }));
  });

  it('allows only file URLs inside the trusted Renderer root', () => {
    expect(policy.isTrustedLocalUrl(pathToFileURL(join(rendererRoot, 'index.html')).href, rendererRoot)).toBe(true);
    expect(policy.isTrustedLocalUrl(pathToFileURL(join(rendererRoot, '..', 'preload.js')).href, rendererRoot)).toBe(false);
    expect(policy.isTrustedLocalUrl('https://example.com/', rendererRoot)).toBe(false);
    expect(policy.isTrustedLocalUrl('file://attacker/share/index.html', rendererRoot)).toBe(false);
    expect(policy.isTrustedLocalUrl('not a url', rendererRoot)).toBe(false);
  });

  it('ships a strict CSP and exposes no arbitrary IPC or execution bridge', () => {
    const html = readFileSync(join(rendererRoot, 'index.html'), 'utf8');
    const preload = readFileSync(join(productRoot, 'preload.js'), 'utf8');
    const main = readFileSync(join(productRoot, 'main.js'), 'utf8');

    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toContain("'unsafe-inline'");
    expect(html).not.toContain("'unsafe-eval'");
    expect(preload).not.toMatch(/\b(send|invoke)\s*:\s*\(/);
    expect(preload).toContain("ipcRenderer.on('desktop:event'");
    expect(preload).not.toContain('ipcRenderer.on(\'arbitrary');
    expect(main).not.toContain('child_process');
    expect(main).not.toContain('shell.openExternal');
    expect(main).toContain("window_open: 'deny'");
    expect(main).toContain("permissions: 'deny'");
    expect(main).toContain('app.setAppUserModelId(APP_USER_MODEL_ID)');
    expect(main).toContain('app.setName(PRODUCT_DISPLAY_NAME)');
  });

  it('wires C3 app icons, Win32 AppUserModelID, and renderer SVG safely inside rendererRoot', () => {
    expect(policy.APP_USER_MODEL_ID).toBe('com.win7codingagent.desktop');
    expect(policy.PRODUCT_DISPLAY_NAME).toBe('Win7 Coding Agent');
    const iconPath = policy.resolveAppIconPath(productRoot);
    expect(iconPath).toBe(join(productRoot, 'assets', 'app-icon.ico'));
    const ico = readFileSync(iconPath!);
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(8);
    expect(policy.createWindowOptions('/locked/preload.js').icon).toBe(policy.resolveAppIconPath());
    const svg = readFileSync(join(rendererRoot, 'app-icon.svg'), 'utf8');
    expect(svg).toContain('<svg');
    expect(svg).not.toContain('<filter');
    const workbenchHtml = readFileSync(join(rendererRoot, 'workbench.html'), 'utf8');
    expect(workbenchHtml).toContain('<link rel="icon" type="image/svg+xml" href="app-icon.svg">');
    expect(workbenchHtml).toContain('<img src="app-icon.svg" width="34" height="34" alt="">');
  });
});

describe('Electron product security-policy handlers', () => {
  it('installSessionPolicy denies permissions and blocks non-local or outside-root requests', () => {
    let permissionRequestHandler: ((wc: unknown, permission: string, callback: (allowed: boolean) => void) => void) | undefined;
    let permissionCheckHandler: ((wc: unknown, permission: string) => boolean) | undefined;
    let beforeRequestListener: ((details: { url: string }, callback: (response: { cancel: boolean }) => void) => void) | undefined;
    let registeredFilter: { urls: string[] } | undefined;

    const deniedPermissions: string[] = [];
    const blockedRequests: string[] = [];

    securityPolicy.installSessionPolicy({
      setPermissionRequestHandler(fn) { permissionRequestHandler = fn; },
      setPermissionCheckHandler(fn) { permissionCheckHandler = fn; },
      webRequest: {
        onBeforeRequest(filter, listener) {
          registeredFilter = filter;
          beforeRequestListener = listener;
        },
      },
    }, {
      rendererRoot,
      onPermissionDenied: (permission) => deniedPermissions.push(permission),
      onRequestBlocked: (url) => blockedRequests.push(url),
    });

    expect(registeredFilter).toEqual({ urls: ['*://*/*'] });
    expect(permissionRequestHandler).toBeDefined();
    expect(permissionCheckHandler).toBeDefined();
    expect(beforeRequestListener).toBeDefined();

    const permissionResults: boolean[] = [];
    permissionRequestHandler!({}, 'media', (allowed) => permissionResults.push(allowed));
    expect(permissionResults).toEqual([false]);
    expect(permissionCheckHandler!({}, 'geolocation')).toBe(false);
    expect(deniedPermissions).toEqual(['media', 'geolocation']);

    const checkRequest = (url: string): { cancel: boolean } => {
      let response: { cancel: boolean } | undefined;
      beforeRequestListener!({ url }, (res) => { response = res; });
      return response!;
    };

    const trustedUrl = pathToFileURL(join(rendererRoot, 'workbench.html')).href;
    const trustedBrandIconUrl = pathToFileURL(join(rendererRoot, 'app-icon.svg')).href;
    const escapedLocalUrl = pathToFileURL(join(rendererRoot, '..', 'preload.js')).href;
    const siblingAssetUrl = pathToFileURL(join(rendererRoot, '..', 'assets', 'app-icon.ico')).href;
    const remoteUrl = 'https://example.com/api';
    const uncUrl = 'file://attacker/share/workbench.html';

    expect(checkRequest(trustedUrl)).toEqual({ cancel: false });
    expect(checkRequest(trustedBrandIconUrl)).toEqual({ cancel: false });
    expect(checkRequest(escapedLocalUrl)).toEqual({ cancel: true });
    expect(checkRequest(siblingAssetUrl)).toEqual({ cancel: true });
    expect(checkRequest(remoteUrl)).toEqual({ cancel: true });
    expect(checkRequest(uncUrl)).toEqual({ cancel: true });
    expect(checkRequest('not a url')).toEqual({ cancel: true });
    expect(blockedRequests).toEqual([escapedLocalUrl, siblingAssetUrl, remoteUrl, uncUrl, 'not a url']);
  });

  it('installWindowPolicy denies new windows, blocks untrusted navigation and blocks webviews', () => {
    let windowOpenHandler: ((details: { url: string }) => { action: string }) | undefined;
    const listeners = new Map<string, (...args: any[]) => void>();

    const deniedWindows: string[] = [];
    const deniedNavigations: string[] = [];
    let deniedWebviews = 0;

    securityPolicy.installWindowPolicy({
      webContents: {
        setWindowOpenHandler(fn) { windowOpenHandler = fn; },
        on(event, listener) { listeners.set(event, listener); },
      },
    }, rendererRoot, {
      onWindowOpenDenied: (url) => deniedWindows.push(url),
      onNavigationDenied: (url) => deniedNavigations.push(url),
      onWebviewDenied: () => { deniedWebviews += 1; },
    });

    expect(windowOpenHandler).toBeDefined();
    expect(windowOpenHandler!({ url: 'https://example.com/popup' })).toEqual({ action: 'deny' });
    expect(deniedWindows).toEqual(['https://example.com/popup']);

    const willNavigate = listeners.get('will-navigate');
    expect(willNavigate).toBeDefined();
    let prevented = false;
    willNavigate!({ preventDefault: () => { prevented = true; } }, pathToFileURL(join(rendererRoot, 'index.html')).href);
    expect(prevented).toBe(false);
    expect(deniedNavigations).toEqual([]);

    willNavigate!({ preventDefault: () => { prevented = true; } }, 'https://example.com/phish');
    expect(prevented).toBe(true);
    expect(deniedNavigations).toEqual(['https://example.com/phish']);

    const willAttachWebview = listeners.get('will-attach-webview');
    expect(willAttachWebview).toBeDefined();
    let webviewPrevented = false;
    willAttachWebview!({ preventDefault: () => { webviewPrevented = true; } });
    expect(webviewPrevented).toBe(true);
    expect(deniedWebviews).toBe(1);
  });
});
