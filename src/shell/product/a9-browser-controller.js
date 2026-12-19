'use strict';

const { createHash } = require('crypto');
const { once } = require('events');
const { browserError, webUrl, createBrowserWindow, clearSessionData } = require('./a9-browser-policy');
const { ElectronDebuggerTransport, bounded } = require('./a9-browser-transport');
const { interact, prepareType, waitFor } = require('./a9-browser-input');
const { BrowserSnapshots, browserData } = require('./a9-browser-snapshot');

function screenshot(image) {
  if (image.isEmpty()) throw browserError('EMPTY_IMAGE');
  for (;;) {
    const png = image.toPNG();
    const { width, height } = image.getSize();
    if (png.length && png.length <= 1024 * 1024) {
      return { payload: { width, height, digest: createHash('sha256').update(png).digest('hex') }, png };
    }
    if (width <= 1 || height <= 1) throw browserError('IMAGE_TOO_LARGE');
    image = image.resize({ width: Math.floor(width * 0.7) });
  }
}

// The projection retains only the lease's sensitive values, never its window or owner.
const MAX_LEASE_SECRETS = 512;
const MAX_LEASE_SECRET_CHARS = 256 * 1024;
function inputPrivacy() {
  const secrets = new Set();
  let ordered = [];
  let totalChars = 0;
  let released = false;
  return {
    remember(value) {
      if (typeof value !== 'string' || !value) return true;
      if (released) return false;
      if (secrets.has(value)) return true;
      if (secrets.size >= MAX_LEASE_SECRETS || totalChars + value.length > MAX_LEASE_SECRET_CHARS) return false;
      secrets.add(value);
      totalChars += value.length;
      ordered = [...secrets].sort((a, b) => b.length - a.length);
      return true;
    },
    has(value) { return secrets.has(value); },
    redact(text) {
      if (typeof text !== 'string' || !text || !ordered.length) return text;
      for (const value of ordered) {
        if (text.includes(value)) text = text.split(value).join('…');
      }
      return text;
    },
    clear() { released = true; secrets.clear(); ordered = []; totalChars = 0; },
  };
}

function createBrowserController(electron, { idleMs = 10 * 60 * 1000, timeoutMs = 30000,
  transportFactory = contents => new ElectronDebuggerTransport(contents) } = {}) {
  let current;
  let epoch = 0;
  let timer;
  let stopped = false;
  let tail = Promise.resolve();

  function close() {
    const lease = current;
    if (!lease) return;
    current = undefined;
    clearTimeout(timer);
    lease.inputs.clear();
    lease.lifetime.abort();
    lease.snapshots.invalidate();
    try { lease.transport.detach(); }
    finally {
      if (!lease.window.isDestroyed()) lease.window.destroy();
      lease.handover?.lost?.(lease.handover.id);
    }
  }

  function touch() {
    clearTimeout(timer);
    if (current) timer = setTimeout(close, current.handover
      ? Math.max(0, current.handover.expires - Date.now()) : idleMs);
  }

  function serial(task) {
    const result = tail.then(async () => {
      if (stopped) throw browserError('SHUTDOWN');
      clearTimeout(timer);
      try { return await task(); }
      catch (error) {
        // Electron exceptions can include the full URL or remote content.
        if (error.code?.startsWith?.('A9_BROWSER_')) throw error;
        throw browserError('FAILED');
      } finally { touch(); }
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  function invalidate(lease) {
    epoch++;
    lease.snapshots.invalidate();
    lease.snapshots = new BrowserSnapshots(lease.transport, lease.inputs);
  }

  async function open(url, owner, signal) {
    const target = webUrl(url);
    if (current && current.owner !== owner) close();
    const first = !current;
    if (first) {
      const window = createBrowserWindow(electron);
      const contents = window.webContents;
      const transport = transportFactory(contents);
      const inputs = inputPrivacy();
      const lease = { owner, window, transport, inputs, lifetime: new AbortController(), snapshots: new BrowserSnapshots(transport, inputs) };
      current = lease;
      const release = () => { if (current === lease) close(); };
      transport.onDisconnect?.(release);
      window.once('closed', release);
      contents.once('render-process-gone', release);
      contents.on('did-start-navigation', () => { if (current === lease) invalidate(lease); });
      contents.on('did-navigate', () => { if (current === lease) invalidate(lease); });
      contents.on('did-navigate-in-page', () => { if (current === lease) invalidate(lease); });
    }
    const lease = current;
    invalidate(lease);
    const contents = lease.window.webContents;
    const lifetime = lease.lifetime.signal;
    try {
      await bounded(async () => {
        // Electron 22 cannot enable Page on a fresh, uncommitted target.
        // All request and window guards are installed before this first load.
        await contents.loadURL(target);
        if (first && !lifetime.aborted) await lease.transport.attach(signal);
        // loadURL resolves at did-finish-load, before the loading flag clears.
        while (!lifetime.aborted && contents.isLoadingMainFrame()) {
          await once(contents, 'did-stop-loading', { signal: lifetime });
        }
      }, signal, timeoutMs, lifetime);
      if (current !== lease) throw browserError('DETACHED');
      const location = new URL(webUrl(contents.getURL()));
      location.username = '';
      location.password = '';
      return { payload: { ok: true, url: lease.inputs.redact(location.href), data: browserData(lease.inputs.redact(contents.getTitle()).slice(0, 512)),
        navEpoch: epoch, settled: true, needsSnapshot: true }, redact: lease.inputs.redact };
    } catch (error) { close(); throw error; }
  }

  function handover(action, id, owner, signal) {
    const lease = current;
    if (!lease?.handover || lease.owner !== owner || lease.handover.id !== id) throw browserError('HANDOVER_STALE');
    if (action === 'open') {
      lease.window.show();
      lease.window.focus?.();
      return;
    }
    if (!['resume', 'cancel'].includes(action)) throw browserError('UNKNOWN_ACTION');
    if (action === 'resume') {
      webUrl(lease.window.webContents.getURL());
      lease.window.hide();
      lease.resuming = true;
      invalidate(lease);
      lease.handover = undefined;
      touch();
      // Stop may arrive before the queued capture starts or after it has
      // returned to the model. Revoke only this owner's original lease.
      const revoke = () => { if (current === lease) close(); };
      if (signal?.aborted) revoke();
      else signal?.addEventListener('abort', revoke, { once: true });
      return () => signal?.removeEventListener('abort', revoke);
    } else {
      lease.handover = undefined;
      close();
    }
  }

  function execute(name, args, signal, owner, lost) {
    return serial(async () => {
      if (signal?.aborted) throw browserError('CANCELLED');
      if (current?.handover) throw browserError('HANDOVER_PENDING');
      if (name === 'browser_close') {
        if (current?.owner === owner) close();
        return { payload: { ok: true } };
      }
      if (name === 'browser_open') return open(args.url, owner, signal);
      if (!current || current.owner !== owner) throw browserError('OPEN_REQUIRED');
      const lease = current;
      const resuming = lease.resuming && name === 'browser_snapshot';
      try {
        if (resuming) {
          lease.resuming = false;
          await waitFor(lease, { until: 'stable' }, signal, () => epoch);
        }
        const { snapshots, window, lifetime } = lease;
        const generation = epoch;
        const contents = window.webContents;
        webUrl(contents.getURL());
        if (name !== 'browser_wait' && contents.isLoadingMainFrame()) throw browserError('NAVIGATING');
        let result;
        switch (name) {
          case 'browser_handover':
            if (!args.handoverId) throw browserError('INVALID_HANDOVER');
            invalidate(lease);
            lease.handover = { id: args.handoverId, expires: Date.now() + idleMs, lost };
            handover('open', args.handoverId, owner);
            return { payload: { ok: true, status: 'pending' } };
          case 'browser_wait':
            return { payload: await waitFor(lease, args, signal, () => epoch) };
          case 'browser_click':
          case 'browser_type':
          case 'browser_select':
            return { payload: await interact(lease, name, args, signal, () => epoch), redact: lease.inputs.redact };
          case 'browser_snapshot':
            result = { payload: await snapshots.capture(args, signal), redact: lease.inputs.redact };
            lease.lastSnapshot = { id: result.payload.snapshot, epoch: generation };
            result.payload.navEpoch = generation;
            if (resuming) result.payload.nextStep = '此回执已附最新快照。使用其中的 snapshot 和 ref 直接读取或操作，无需立即调用 browser_snapshot。';
            break;
          case 'browser_text':
          case 'browser_scroll':
            result = { payload: await snapshots.read(args, name === 'browser_scroll', signal), redact: lease.inputs.redact };
            break;
          case 'browser_screenshot':
            snapshots.check(args.snapshot);
            result = screenshot(await bounded(() => contents.capturePage(), signal, timeoutMs, lifetime.signal));
            break;
          default: throw browserError('UNKNOWN_TOOL');
        }
        if (current !== lease || epoch !== generation) throw browserError('STALE_HANDLE');
        return result;
      } catch (error) {
        if (current === lease && (resuming || (name === 'browser_handover' && lease.handover) ||
            ['A9_BROWSER_TIMEOUT', 'A9_BROWSER_CANCELLED', 'A9_BROWSER_DETACHED'].includes(error.code))) close();
        if (error.code === 'A9_BROWSER_CDP_FAILED' && args.ref) throw browserError('STALE_HANDLE');
        throw error;
      }
    });
  }

  function status() {
    return { ok: true, open: Boolean(current), visible: Boolean(current?.window.isVisible()) };
  }

  function control(action) {
    if (action === 'status') return status();
    return serial(async () => {
      switch (action) {
        case 'show': current?.window.show(); break;
        case 'hide': current?.window.hide(); break;
        case 'close': close(); break;
        case 'clear':
          close();
          await clearSessionData(electron.session);
          break;
        default: throw browserError('UNKNOWN_ACTION');
      }
      return status();
    });
  }

  return { execute, control, handover,
    prepareType(args, signal, owner) {
      return serial(async () => {
        if (signal?.aborted) throw browserError('CANCELLED');
        const lease = current;
        if (!lease || lease.owner !== owner) throw browserError('OPEN_REQUIRED');
        if (lease.handover) throw browserError('HANDOVER_PENDING');
        const contents = lease.window.webContents;
        webUrl(contents.getURL());
        if (contents.isLoadingMainFrame()) throw browserError('NAVIGATING');
        return prepareType(lease, args, signal);
      });
    },
    hasActiveLease(owner) { return Boolean(current && current.owner === owner); },
    redact(text, owner) { return current && current.owner === owner ? current.inputs.redact(text) : text; },
    release(owner) { if (current && current.owner === owner) close(); },
    shutdown() { stopped = true; close(); } };
}

module.exports = { createBrowserController };
