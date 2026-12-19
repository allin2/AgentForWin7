'use strict';

const { browserError } = require('./a9-browser-policy');

// ICdpTransport uses CDP messages only. The controller owns the target lifetime.
/**
 * @typedef {Object} ICdpTransport
 * @property {(signal?: AbortSignal) => Promise<void>} attach
 * @property {(method: string, params: object, signal?: AbortSignal, sessionId?: string) => Promise<object>} send
 * @property {() => void} detach
 * @property {(release: Function) => void} onDisconnect
 */

function bounded(operation, signal, timeout, lifetime) {
  return new Promise((resolve, reject) => {
    const cancel = () => finish(reject, browserError('CANCELLED'));
    const detach = () => finish(reject, browserError('DETACHED'));
    const timer = setTimeout(() => finish(reject, browserError('TIMEOUT')), timeout);
    function finish(done, value) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      lifetime?.removeEventListener('abort', detach);
      done(value);
    }
    if (signal?.aborted) return cancel();
    if (lifetime?.aborted) return detach();
    signal?.addEventListener('abort', cancel, { once: true });
    lifetime?.addEventListener('abort', detach, { once: true });
    try {
      Promise.resolve(operation()).then(value => finish(resolve, value), error => finish(reject, error));
    } catch (error) { finish(reject, error); }
  });
}

/** @implements {ICdpTransport} */
class ElectronDebuggerTransport {
  constructor(contents, timeout = 8000) {
    this.contents = contents;
    this.client = contents.debugger;
    this.timeout = timeout;
    this.sessions = new Map();
    this.message = (_event, method, params, parentSession) => {
      if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
        this.sessions.set(params.targetInfo.targetId, { sessionId: params.sessionId, parentSession });
        this.autoAttach(params.sessionId).catch(() => { this.partialFrameTree = true; });
      } else if (method === 'Target.detachedFromTarget') {
        for (const [id, entry] of this.sessions) if (entry.sessionId === params.sessionId) this.sessions.delete(id);
      }
    };
    this.lifetime = new AbortController();
    this.disconnected = () => {
      this.lifetime.abort();
      this.release?.();
    };
  }

  onDisconnect(release) { this.release = release; }

  async attach(signal) {
    if (signal?.aborted) throw browserError('CANCELLED');
    this.client.attach('1.3');
    this.client.on('message', this.message);
    this.client.once('detach', this.disconnected);
    try {
      await this.send('Page.enable', {}, signal);
      const { domains } = await this.send('Schema.getDomains', {}, signal);
      this.accessibility = domains.some(domain => domain.name === 'Accessibility');
      try { await this.autoAttach(undefined, signal); }
      catch (error) {
        if (error.code !== 'A9_BROWSER_CDP_FAILED') throw error;
        this.partialFrameTree = true;
      }
    } catch (error) {
      this.detach();
      throw error;
    }
  }

  autoAttach(sessionId, signal) {
    return this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      signal, sessionId);
  }

  async send(method, params, signal, sessionId) {
    try {
      return await bounded(() => this.client.sendCommand(method, params, sessionId), signal, this.timeout, this.lifetime.signal);
    } catch (error) {
      if (error.code?.startsWith?.('A9_BROWSER_')) throw error;
      throw browserError('CDP_FAILED');
    }
  }

  detach() {
    this.lifetime.abort();
    this.sessions.clear();
    this.client.removeListener('message', this.message);
    this.client.removeListener('detach', this.disconnected);
    if (!this.contents.isDestroyed?.() && this.client.isAttached()) this.client.detach();
    this.release = undefined;
  }
}

module.exports = { ElectronDebuggerTransport, bounded };
