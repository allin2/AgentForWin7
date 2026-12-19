'use strict';

const { browserError } = require('./a9-browser-policy');
const { bounded } = require('./a9-browser-transport');

// Functions passed to isolated() run in a private world. Never return form values.
function position(child, observing) {
  if (!this.isConnected || (!observing && this.matches(':disabled,[aria-disabled=true]'))) return null;
  const rect = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  if (style.visibility !== 'visible' || Number(style.opacity) === 0 || !rect.width || !rect.height) return null;
  let x = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
  let y = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
  if (child) {
    if (!this.matches('iframe,frame') || style.transform !== 'none'
        || Math.abs(rect.width - this.offsetWidth) > 1 || Math.abs(rect.height - this.offsetHeight) > 1) return null;
    x = rect.left + this.clientLeft + parseFloat(style.paddingLeft) + child.x;
    y = rect.top + this.clientTop + parseFloat(style.paddingTop) + child.y;
  }
  if (observing) return x >= 0 && x < innerWidth && y >= 0 && y < innerHeight ? { x, y } : null;
  const hit = document.elementFromPoint(x, y);
  return hit && this.contains(hit) ? { x, y } : null;
}

function focusCheck(clear, verify, text) {
  if (!this.isConnected || this !== document.activeElement || this.readOnly || this.matches(':disabled')
      || !this.matches('textarea,input:is([type=text],[type=password],[type=email],[type=tel],[type=url],[type=search],[type=number],:not([type]))')) return false;
  if (verify) {
    const previousLength = globalThis.a9EditLength;
    delete globalThis.a9EditLength;
    if (clear) return this.value === text;
    return this.value.length === previousLength + text.length && this.value.endsWith(text);
  }
  const length = this.value.length;
  if (clear) this.select();
  else if (length) {
    try { this.setSelectionRange(length, length); }
    catch {
      // Chromium 108 rejects setSelectionRange on email and number. Move within the focused editor.
      const selection = document.getSelection();
      if (!selection?.modify) return false;
      selection.modify('move', 'forward', 'documentboundary');
    }
  }
  globalThis.a9EditLength = length;
  // Reclassify after focus/select in the same isolated call as the focus check.
  return this === document.activeElement && { sensitive: Boolean(globalThis.a9InputKind(this)), hadExistingValue: length > 0 };
}

function inspectTypeTarget() {
  if (!this.isConnected || !this.matches('input,textarea')) return null;
  return Boolean(globalThis.a9InputKind(this));
}

async function prepareType(lease, args, signal) {
  const { snapshots } = lease;
  const { frameId, backendNodeId } = await snapshots.resolve(args, signal);
  const sensitive = await snapshots.isolated(frameId, backendNodeId, inspectTypeTarget, [], signal);
  snapshots.check(args.snapshot);
  if (typeof sensitive !== 'boolean') throw browserError('NOT_EDITABLE');
  if (signal?.aborted) throw browserError('CANCELLED');
  snapshots.refs.get(args.ref).typeChecked = true;
  if (sensitive && args.text && lease.inputs.remember(args.text) === false) throw browserError('SENSITIVE_SCAN_LIMIT');
  return sensitive;
}

function select(index) {
  const option = globalThis.a9Options?.get(this)?.[index];
  if (!this.isConnected || this.multiple || this.matches(':disabled') || !option ||
      option !== this.options[index] || option.matches(':disabled')) return false;
  this.selectedIndex = index;
  for (const name of ['input', 'change']) this.dispatchEvent(new Event(name, { bubbles: true }));
  return this.selectedOptions[0] === option;
}

function removed() {
  return this.ownerDocument === document && !this.isConnected;
}

function observe() {
  if (!globalThis.a9Observer) {
    globalThis.a9Revision = 0;
    globalThis.a9Observer = new MutationObserver(() => globalThis.a9Revision++);
    globalThis.a9Observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  }
  return { revision: globalThis.a9Revision, ready: document.readyState !== 'loading' };
}

async function hit(snapshots, target, scroll, signal, observing = false) {
  let point = null;
  let { frameId, backendNodeId } = target;
  // Each DOM rect is in that document's CSS viewport. Include the iframe's
  // content origin once per ancestor, even across debugger sessions.
  for (let depth = 0; depth < 64; depth++) {
    if (scroll) await snapshots.send(frameId, 'DOM.scrollIntoViewIfNeeded', { backendNodeId }, signal);
    point = await snapshots.isolated(frameId, backendNodeId, position, [point, observing], signal);
    if (!point) return null;
    if (frameId === snapshots.frames.get(snapshots.main)) return point;
    const parent = snapshots.tree.get(frameId)?.parent;
    if (!parent) throw browserError('STALE_HANDLE');
    ({ backendNodeId } = await snapshots.send(parent, 'DOM.getFrameOwner', { frameId }, signal));
    frameId = parent;
  }
  throw browserError('STALE_HANDLE');
}

async function revision(lease, target, signal) {
  if (lease.window.webContents.isLoadingMainFrame()) return null;
  const snapshots = lease.snapshots;
  if (target && snapshots.tree.has(target.frameId)) {
    return snapshots.isolated(target.frameId, undefined, observe, [], signal);
  }
  // A standalone stable wait covers the same bounded frame tree as capture,
  // including flattened OOPIF sessions. Do not issue or invalidate any handles.
  await snapshots.discoverFrames(signal);
  const samples = await Promise.all(Array.from(snapshots.tree.keys(),
    id => snapshots.isolated(id, undefined, observe, [], signal)));
  return { ready: samples.length > 0 && samples.every(sample => sample.ready),
    revision: samples.reduce((sum, sample) => sum + sample.revision, 0) };
}

async function waitFor(lease, args, signal, epoch, target) {
  const { until, timeoutMs = 4000 } = args;
  const started = Date.now();
  const snapshots = lease.snapshots;
  let initial = epoch();
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000 ||
      !['stable', 'navigation', 'visible', 'gone'].includes(until)) throw browserError('INVALID_WAIT');
  if (until === 'navigation' && args.snapshot) {
    if (args.snapshot !== lease.lastSnapshot?.id) throw browserError('STALE_HANDLE');
    initial = lease.lastSnapshot.epoch;
  }
  let last, since, domRevision;
  let settled = false;
  const poll = new AbortController();
  try {
    await bounded(async () => {
      if (until === 'visible' || until === 'gone') target = await snapshots.resolve(args, poll.signal);
      while (!poll.signal.aborted) {
        if (until === 'navigation') {
          if (initial !== epoch() && !lease.window.webContents.isLoadingMainFrame()) return;
        } else if (until === 'stable') {
          let sample;
          try { sample = await revision(lease, target, poll.signal); }
          catch (error) {
            if (!['A9_BROWSER_CDP_FAILED', 'A9_BROWSER_STALE_HANDLE'].includes(error.code)) throw error;
          }
          domRevision = sample?.revision;
          const key = sample?.ready ? epoch() + ':' + sample.revision : null;
          if (!key || last !== key) since = Date.now();
          else if (Date.now() - since >= 120) return;
          last = key;
        } else {
          // A disconnected node in the same document is positive evidence.
          // Losing a frame, debugger context or handle cannot prove removal.
          snapshots.check(args.snapshot);
          const matched = until === 'gone'
            ? await snapshots.isolated(target.frameId, target.backendNodeId, removed, [], poll.signal)
            : await hit(snapshots, target, false, poll.signal, true);
          snapshots.check(args.snapshot);
          if (matched) return;
        }
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    }, signal, timeoutMs, lease.lifetime.signal);
    settled = true;
  } catch (error) {
    if (error.code !== 'A9_BROWSER_TIMEOUT') throw error;
  } finally { poll.abort(); }
  if ((until === 'visible' || until === 'gone') && (initial !== epoch() || snapshots !== lease.snapshots)) {
    throw browserError('STALE_HANDLE');
  }
  return { ok: settled, status: settled ? 'ready' : 'timeout', condition: until, settled,
    ...(Number.isSafeInteger(domRevision) ? { domRevision } : {}),
    elapsedMs: Date.now() - started, navEpoch: epoch(), needsSnapshot: initial !== epoch() || until === 'gone' };
}

async function interact(lease, name, args, signal, epoch) {
  const { snapshots } = lease;
  const initial = epoch();
  const target = await snapshots.resolve(args, signal);
  const { frameId, backendNodeId } = target;
  const check = () => {
    if (signal?.aborted) throw browserError('CANCELLED');
    snapshots.check(args.snapshot);
  };
  const point = await hit(snapshots, target, false, signal) || await hit(snapshots, target, true, signal);
  if (!point) throw browserError('STALE_HANDLE');
  // Chromium can discard presses in recently moved frames even when the
  // move itself hits. Require a stable frame chain before a single press.
  if (name === 'browser_click' && frameId !== snapshots.frames.get(snapshots.main)) {
    const started = Date.now();
    while (Date.now() - started < 550) {
      await new Promise(resolve => setTimeout(resolve, 50));
      check();
      const sample = await hit(snapshots, target, false, signal);
      if (sample?.x !== point.x || sample?.y !== point.y) throw browserError('STALE_HANDLE');
    }
  }
  const before = await revision(lease, target, signal);
  const input = (method, params) => lease.transport.send('Input.' + method, params, signal);
  const key = async (key, windowsVirtualKeyCode) => {
    const event = { key, code: key, windowsVirtualKeyCode };
    await input('dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
    // Chromium 108 performs implicit form submission on the character event.
    if (key === 'Enter' && initial === epoch()) {
      await input('dispatchKeyEvent', { ...event, type: 'char', text: '\r', unmodifiedText: '\r' });
    }
    await input('dispatchKeyEvent', { ...event, type: 'keyUp' });
  };
  const local = (fn, values) => snapshots.isolated(frameId, backendNodeId, fn, values, signal);
  check();
  if (name === 'browser_click') await input('dispatchMouseEvent', { ...point, type: 'mouseMoved' });
  const confirmed = await hit(snapshots, target, false, signal);
  if (!confirmed || confirmed.x !== point.x || confirmed.y !== point.y) throw browserError('STALE_HANDLE');
  check();
  const result = { ok: true, status: 'ok', needsSnapshot: true };
  if (name === 'browser_click') {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await input('dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
    }
  } else if (name === 'browser_select') {
    const option = snapshots.options.get(args.option);
    if (!option || option.ref !== args.ref) throw browserError('STALE_HANDLE');
    result.matched = await local(select, [option.index]);
  } else {
    await snapshots.send(frameId, 'DOM.focus', { backendNodeId }, signal);
    const field = await local(focusCheck, [Boolean(args.clear), false]);
    if (!field) throw browserError('NOT_EDITABLE');
    check();
    if (field.sensitive) {
      // Focus handlers can change field metadata after the read-only check.
      // Refuse the input if that would make an unprotected value sensitive.
      if (args.text && snapshots.refs.get(args.ref)?.typeChecked && !lease.inputs.has(args.text)) {
        throw browserError('STALE_HANDLE');
      }
      if (args.text && lease.inputs.remember(args.text) === false) throw browserError('SENSITIVE_SCAN_LIMIT');
    }
    if (args.clear && !args.text) await key('Backspace', 8);
    else await input('insertText', { text: args.text });
    result.mode = args.clear ? 'replace' : 'append';
    result.hadExistingValue = field.hadExistingValue;
    result.submitted = false;
    if (epoch() === initial) {
      result.matched = await local(focusCheck, [Boolean(args.clear), true, args.text]);
      if (args.submit && result.matched) {
        check();
        await key('Enter', 13);
        result.submitted = true;
      }
    } else result.matched = false;
  }
  if (result.matched === false) { result.ok = false; result.status = 'not_matched'; }
  const after = await waitFor(lease, { until: 'stable', timeoutMs: 1500 }, signal, epoch, target);
  result.settled = after.settled;
  result.navEpoch = epoch();
  if (name === 'browser_click') {
    result.effect = initial !== epoch() ? 'navigated' :
      (await revision(lease, target, signal))?.revision !== before?.revision ? 'state_changed' : 'no_observable_change';
  }
  return result;
}

module.exports = { interact, prepareType, waitFor };
