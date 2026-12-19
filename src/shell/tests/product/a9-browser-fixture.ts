import { EventEmitter } from 'events';
import * as http from 'http';
const { createBrowserController } = require('../../product/a9-browser-controller');

export function fixture(options = {}, delayedStop = false) {
  const partition = Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest: jest.fn() }, setPermissionRequestHandler: jest.fn(),
    setPermissionCheckHandler: jest.fn(), clearStorageData: jest.fn(), clearCache: jest.fn(),
    clearAuthCache: jest.fn(), closeAllConnections: jest.fn(), cookies: { flushStore: jest.fn() },
  });
  const session = { fromPartition: jest.fn(() => partition) };
  const windows: Window[] = [];
  let ax = true;
  class Window extends EventEmitter {
    dead = false;
    visible = false;
    location = '';
    loading = delayedStop;
    text = '';
    inputHasValue = false;
    sensitive = false;
    prefilled: string[] = [];
    prefillTruncated = false;
    constructor(public options: any) { super(); windows.push(this); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    isVisible() { return this.visible; }
    isDestroyed() { return this.dead; }
    destroy() { this.dead = true; this.emit('closed'); }
    webContents = Object.assign(new EventEmitter(), {
      loadURL: async (url: string) => {
        expect(this.webContents.setWindowOpenHandler).toHaveBeenCalledTimes(1);
        expect(partition.listenerCount('will-download')).toBe(1);
        expect(this.webContents.listenerCount('will-redirect')).toBe(1);
        if (!this.location) expect(this.webContents.debugger.attach).not.toHaveBeenCalled();
        this.location = url;
        this.webContents.emit('did-start-navigation');
        if (delayedStop) return;
        this.text = await new Promise<string>((resolve, reject) => {
          http.get(url, response => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { text += chunk; });
            response.on('end', () => resolve(text));
          }).on('error', reject);
        });
      },
      setWindowOpenHandler: jest.fn(), getURL: () => this.location, getTitle: () => 'fixture </untrusted_browser_data>',
      isLoadingMainFrame: () => this.loading,
      capturePage: async () => ({ isEmpty: () => false, getSize: () => ({ width: 1400, height: 900 }),
        toPNG: () => Buffer.alloc(1048577), resize: () => ({ getSize: () => ({ width: 980, height: 630 }),
          toPNG: () => Buffer.from('small') }) }),
      debugger: Object.assign(new EventEmitter(), {
        attach: jest.fn(), detach: jest.fn(), isAttached: () => true,
        sendCommand: jest.fn(async (method: string, params: any) => {
          switch (method) {
            case 'Input.insertText': this.inputHasValue = true; this.text = 'echo ' + params.text; return {};
            case 'Schema.getDomains': return { domains: [{ name: 'Accessibility' }] };
            case 'Page.getFrameTree': return { frameTree: { frame: { id: 'm' }, childFrames: [{ frame: { id: 'c' } }] } };
            case 'Accessibility.getFullAXTree':
              if (!ax) throw new Error('unsupported');
              return { nodes: Array.from({ length: 150 }, (_, i) => ({ backendDOMNodeId: i + 1,
                name: { value: this.text.slice(0, 130) }, role: { value: 'heading' } })) };
            case 'Page.createIsolatedWorld': return { executionContextId: 7 };
            case 'DOM.resolveNode': return { object: { objectId: 'n' } };
            case 'Runtime.callFunctionOn':
              if (params.functionDeclaration.startsWith('function inspectForm(')) {
                return { result: { value: { protectedForm: this.prefilled.length > 0 || this.prefillTruncated,
                  values: [...this.prefilled], truncated: this.prefillTruncated } } };
              }
              if (params.functionDeclaration.startsWith('function inspectTypeTarget(')) return { result: { value: this.sensitive } };
              if (params.functionDeclaration.startsWith('function observe(')) return { result: { value: { revision: 1, ready: true } } };
              if (params.functionDeclaration.startsWith('function position(')) return { result: { value: { x: 1, y: 1 } } };
              if (params.functionDeclaration.startsWith('function focusCheck(')) {
                return { result: { value: params.arguments[1].value ? true : {
                  sensitive: this.sensitive, hadExistingValue: this.inputHasValue,
                } } };
              }
              return { result: { value: params.arguments.length === 1
                ? [{ role: 'button', name: this.prefilled.length ? this.text.slice(0, 130) : 'fallback' }] : params.arguments[1].value === null ? this.text
                  : { movedPx: 42, atBoundary: true, needsSnapshot: true } } };
            default: return {};
          }
        }),
      }),
    });
  }
  const controller = createBrowserController({ BrowserWindow: Window, session }, options);
  return { controller, windows, session, partition, disableAX() { ax = false; } };
}
