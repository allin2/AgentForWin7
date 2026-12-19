'use strict';

const { randomBytes } = require('crypto');
const { browserError } = require('./a9-browser-policy');

const handle = prefix => prefix + '_' + randomBytes(9).toString('hex');
const stale = () => browserError('STALE_HANDLE');
const MAX_TEXT = 256 * 1024;
const MAX_NODES = 800;
const MAX_PAGE = 7600;
const MAX_SCAN_SECRETS = 256;
const MAX_SCAN_CHARS = 128 * 1024;

function clean(value) {
  return String(value ?? '').replace(/</g, '＜').replace(/>/g, '＞').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ');
}

function browserData(text) {
  return '<untrusted_browser_data>\n' + clean(text) + '\n</untrusted_browser_data>';
}

// These fixed functions run only in Page.createIsolatedWorld. No page-supplied
// expressions or selectors cross the debugger boundary.
function inspectForm() {
  // Classify on metadata alone. Only matching controls contribute live values.
  const classify = node => {
    if (!node.matches('input,textarea')) return '';
    const autocomplete = (node.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    const hint = ['id', 'name', 'placeholder', 'aria-label'].map(key => node.getAttribute(key) || '').join(' ');
    if (autocomplete.includes('one-time-code') || /(?:\botp\b|one[-_ ]?time[-_ ]?code|验证码)/i.test(hint)) return '验证码';
    if (autocomplete.includes('username')) return '用户名';
    if (autocomplete.some(token => token.startsWith('cc-'))) return '支付信息';
    if (node.type === 'password' || autocomplete.some(token =>
      ['current-password', 'new-password', 'webauthn'].includes(token))
        || /password|passwd|passcode|\bpwd\b|口令|密码|密钥|secret|api[-_ ]?key/i.test(hint)
        || ['circle', 'disc', 'square'].includes(getComputedStyle(node).webkitTextSecurity)) {
      const label = node.getAttribute('aria-label');
      return ['密码', '密钥', '口令', 'Password', 'PIN'].includes(label) ? label : '密码';
    }
    return '';
  };
  globalThis.a9InputKind = classify;
  let protectedForm = false;
  let truncated = false;
  let totalChars = 0;
  const values = new Set();
  const nodes = document.querySelectorAll('input,textarea');
  const limit = Math.min(nodes.length, 2000);
  if (nodes.length > limit) {
    protectedForm = true;
    truncated = true;
  }
  const record = value => {
    if (typeof value !== 'string' || !value.trim()) return;
    if (values.has(value)) return;
    if (values.size >= 64 || value.length > 8192 || totalChars + value.length > 65536) {
      truncated = true;
      return;
    }
    values.add(value);
    totalChars += value.length;
  };
  for (let i = 0; i < limit; i++) {
    const node = nodes[i];
    if (!classify(node)) continue;
    protectedForm = true;
    record(node.value);
    record(node.defaultValue);
  }
  return { protectedForm, values: [...values], truncated };
}

function collectNodes(max) {
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
  const items = [];
  globalThis.a9Nodes = [];
  for (let i = 0; i < 12000 && items.length < max && walker.nextNode(); i++) {
    const node = walker.currentNode;
    if (!node.matches('a,button,input,textarea,select,summary,h1,h2,h3,h4,h5,h6,article,main,nav,section,table,[role],p')
        && node.scrollHeight <= node.clientHeight) continue;
    if (!node.getClientRects().length) continue;
    const kind = globalThis.a9InputKind(node);
    items.push({ role: kind ? node.localName : (node.getAttribute('role') || node.localName).slice(0, 60),
      name: kind || (node.getAttribute('aria-label') || (node.matches('input,textarea') ? '' : node.innerText) || '').slice(0, 1024) });
    globalThis.a9Nodes.push(node);
  }
  return items;
}

function selectOptions(index) {
  const select = index === null ? this : globalThis.a9Nodes?.[index];
  if (!(select instanceof HTMLSelectElement) || select.multiple) return [];
  const options = Array.from(select.options).slice(0, 200);
  globalThis.a9Options ??= new WeakMap();
  globalThis.a9Options.set(select, options);
  return options.map(item => ({ name: item.label.slice(0, 512), disabled: item.matches(':disabled') }));
}

function readNode(index, delta, max) {
  const node = index !== null ? globalThis.a9Nodes?.[index] : this === globalThis ? document.scrollingElement : this;
  if (!node?.isConnected) throw new Error('STALE');
  if (delta === null && (node.closest?.('input,textarea') || node.parentElement?.closest('input,textarea'))) return '';
  if (delta === null) return (node.innerText ?? node.textContent ?? '').slice(0, max + 1);
  const before = node.scrollTop;
  node.scrollBy({ top: delta, behavior: 'instant' });
  return { movedPx: node.scrollTop - before, position: node.scrollTop,
    atBoundary: delta < 0 ? node.scrollTop <= 0 : node.scrollTop + node.clientHeight >= node.scrollHeight - 1,
    needsSnapshot: true };
}

class BrowserSnapshots {
  constructor(transport, inputs) {
    this.redact = inputs.redact;
    this.rememberInput = inputs.remember;
    this.transport = transport;
    this.frames = new Map();
    this.tree = new Map();
    this.options = new Map();
    this.cursors = new Map();
    this.refs = new Map();
  }

  invalidate() {
    this.frames.clear();
    this.main = undefined;
    this.resetSnapshot();
  }

  resetSnapshot() {
    this.snapshot = undefined;
    this.refs.clear();
    this.options.clear();
    this.cursors.clear();
  }

  check(snapshot) {
    if (!this.snapshot || snapshot !== this.snapshot || Date.now() >= this.expires) throw stale();
  }

  async discoverFrames(signal) {
    const { frameTree } = await this.transport.send('Page.getFrameTree', {}, signal);
    const tree = new Map();
    const queue = [{ ...frameTree }];
    // Page.getFrameTree omits out-of-process children. Stitch each attached
    // target back into its parent frame using the target's own CDP session.
    for (const [id, entry] of [...(this.transport.sessions || [])].slice(0, 63)) {
      const child = await this.transport.send('Page.getFrameTree', {}, signal, entry.sessionId);
      if (child.frameTree?.frame.id === id) queue.push({ ...child.frameTree, sessionId: entry.sessionId });
    }
    while (queue.length && tree.size < 64) {
      const { frame, childFrames, parent, sessionId } = queue.shift();
      if (tree.has(frame.id) || (!sessionId && this.transport.sessions?.has(frame.id))) continue;
      tree.set(frame.id, { parent: parent || frame.parentId, sessionId, name: frame.name || '' });
      if (childFrames) queue.push(...childFrames.slice(0, 64).map(child => ({ ...child, sessionId, parent: frame.id })));
    }
    this.tree = tree;
    return { mainId: frameTree.frame.id, capped: queue.length > 0 || Boolean(this.transport.partialFrameTree) };
  }

  async capture(args, signal) {
    if (args.cursor !== undefined) return this.resume('snapshot', args, signal);
    if (args.frame !== undefined && (!this.frames.has(args.frame) || Date.now() >= this.expires)) throw stale();
    const { mainId, capped } = await this.discoverFrames(signal);
    const protectedFrames = await this.inspectInputs(signal);
    const previous = new Map([...this.frames].map(([key, id]) => [id, key]));
    this.frames.clear();
    const lines = [];
    for (const [id, info] of this.tree) {
      const key = previous.get(id) || handle('f');
      if (id === mainId) this.main = key;
      this.frames.set(key, id);
      lines.push(key + (id === mainId ? ' main' : ' frame ' + clean(this.redact(info.name)).slice(0, 80)));
    }
    const frame = args.frame ?? this.main;
    const frameId = this.frames.get(frame);
    if (!frameId) throw stale();
    this.resetSnapshot();
    const nodes = await this.nodes(frameId, protectedFrames.has(frameId), signal);
    this.snapshot = handle('s');
    this.expires = Date.now() + 120000;
    this.selected = frame;
    for (const node of nodes) {
      const ref = handle('r');
      this.refs.set(ref, { frame, backendNodeId: node.backendNodeId, index: node.index });
      const label = clean(this.redact(node.role)).slice(0, 60) + ' ' + clean(this.redact(node.name || '')).replace(/\s+/g, ' ').slice(0, 180);
      lines.push(ref + ' ' + label);
      if (['select', 'combobox', 'listbox'].includes(node.role)) {
        const items = await this.isolated(frameId, node.backendNodeId, selectOptions, [node.index ?? null], signal);
        if (items.length) {
          const options = items.map((item, index) => {
            const option = handle('o');
            this.options.set(option, { ref, index });
            return { ref: option, name: clean(this.redact(item.name)).slice(0, 100), disabled: item.disabled };
          });
          lines.push('  options: ' + JSON.stringify(options));
        }
      }
    }
    return this.page({ kind: 'snapshot', frame, text: lines.join('\n'), offset: 0,
      capped: nodes.length === MAX_NODES || capped }, args.limit);
  }

  send(frameId, method, params, signal) {
    const frame = this.tree.get(frameId);
    if (!frame) throw stale();
    return this.transport.send(method, params, signal, frame.sessionId);
  }

  async resolve(args, signal) {
    this.check(args.snapshot);
    const target = this.refs.get(args.ref);
    if (!target) throw stale();
    const frameId = this.frames.get(target.frame);
    if (!target.backendNodeId) {
      const send = (method, params) => this.send(frameId, method, params, signal);
      const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'a9-browser-read' });
      const { result } = await send('Runtime.callFunctionOn', { executionContextId,
        functionDeclaration: 'function(i) { return globalThis.a9Nodes?.[i]; }', arguments: [{ value: target.index }] });
      if (!result?.objectId) throw stale();
      const { objectId } = result;
      try { target.backendNodeId = (await send('DOM.describeNode', { objectId })).node.backendNodeId; }
      finally { await send('Runtime.releaseObject', { objectId }); }
    }
    this.check(args.snapshot);
    return { frameId, backendNodeId: target.backendNodeId };
  }

  async inspectInputs(signal) {
    const frames = await Promise.all([...this.tree.keys()].map(async frameId =>
      [frameId, await this.isolated(frameId, undefined, inspectForm, [], signal)]));
    const protectedFrames = new Set();
    const seen = new Set();
    let totalChars = 0;
    let truncated = false;
    for (const [frameId, form] of frames) {
      if (!form || typeof form !== 'object') throw stale();
      if (form.truncated) truncated = true;
      for (const value of form.values || []) {
        if (typeof value !== 'string' || !value) continue;
        if (seen.has(value)) continue;
        if (seen.size >= MAX_SCAN_SECRETS || totalChars + value.length > MAX_SCAN_CHARS) {
          truncated = true;
          continue;
        }
        if (this.rememberInput(value) === false) {
          truncated = true;
          continue;
        }
        seen.add(value);
        totalChars += value.length;
      }
      if (form.protectedForm) protectedFrames.add(frameId);
    }
    if (truncated) throw browserError('SENSITIVE_SCAN_LIMIT');
    return protectedFrames;
  }

  async nodes(frameId, protectedForm, signal) {
    // A full AX response can carry credentials in value, name or descendants.
    // For such forms collect a bounded, value-free listing in the isolated world.
    if (!protectedForm && this.transport.accessibility) {
      try {
        const { nodes } = await this.send(frameId, 'Accessibility.getFullAXTree', { frameId }, signal);
        const result = [];
        for (const node of nodes) {
          const role = node.role?.value;
          if (node.ignored || !node.backendDOMNodeId || !role || role === 'InlineTextBox'
              || (role === 'generic' && !node.name?.value)) continue;
          result.push({ role, name: node.name?.value, backendNodeId: node.backendDOMNodeId });
          if (result.length === MAX_NODES) break;
        }
        if (result.length) return result;
      } catch (error) {
        if (error.code !== 'A9_BROWSER_CDP_FAILED') throw error;
      }
    }
    const items = await this.isolated(frameId, undefined, collectNodes, [MAX_NODES], signal);
    return items.map((node, index) => ({ ...node, index }));
  }

  async isolated(frameId, backendNodeId, fn, values, signal) {
    const send = (method, params) => this.send(frameId, method, params, signal);
    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId, worldName: 'a9-browser-read' });
    const target = { executionContextId };
    if (backendNodeId) {
      const { object } = await send('DOM.resolveNode', { backendNodeId, executionContextId });
      if (!object?.objectId) throw stale();
      target.objectId = object.objectId;
      delete target.executionContextId;
    }
    try {
      const response = await send('Runtime.callFunctionOn', { ...target, functionDeclaration: fn.toString(),
        arguments: values.map(value => ({ value })), returnByValue: true });
      if (response.exceptionDetails || response.result?.value === undefined) throw stale();
      return response.result.value;
    } finally {
      if (target.objectId) await send('Runtime.releaseObject', { objectId: target.objectId });
    }
  }

  async read(args, scroll, signal) {
    this.check(args.snapshot);
    if (!scroll && args.cursor !== undefined) return this.resume('text', args, signal);
    const node = this.refs.get(args.ref);
    if (args.ref !== undefined && !node) throw stale();
    const frame = args.frame ?? node?.frame ?? (scroll ? this.selected : this.main);
    if (!this.frames.has(frame) || (node && node.frame !== frame)) throw stale();
    if (!scroll) {
      await this.discoverFrames(signal);
      await this.inspectInputs(signal);
    }
    const delta = scroll ? (args.direction === 'up' ? -1 : 1) * Math.floor(args.pixels ?? 600) : null;
    const value = await this.isolated(this.frames.get(frame), node?.backendNodeId, readNode,
      [node?.index ?? null, delta, MAX_TEXT], signal);
    this.check(args.snapshot);
    if (scroll) return value;
    return this.page({ kind: 'text', frame, ref: args.ref, text: clean(this.redact(value).slice(0, MAX_TEXT)),
      offset: 0, capped: value.length > MAX_TEXT }, args.limit);
  }

  async resume(kind, args, signal) {
    const page = this.cursors.get(args.cursor);
    if (!page || page.kind !== kind || (args.frame !== undefined && page.frame !== args.frame)
        || (args.ref !== undefined && page.ref !== args.ref)) throw stale();
    this.check(page.snapshot);
    await this.discoverFrames(signal);
    await this.inspectInputs(signal);
    this.check(page.snapshot);
    // Keep offsets in the original page, even if a newly observed value
    // needs masking in a cached slice. Snapshot handles are protocol data.
    const result = this.page(page, args.limit);
    const text = result.data.slice('<untrusted_browser_data>\n'.length, -'\n</untrusted_browser_data>'.length);
    const safe = kind === 'snapshot' ? text.split(/(\b[rfo]_[a-f0-9]{18}\b)/g)
      .map((part, i) => i % 2 ? part : this.redact(part)).join('') : this.redact(text);
    return { ...result, data: browserData(safe) };
  }

  page(page, limit = MAX_PAGE) {
    const { text, offset, frame, capped } = page;
    let end = Math.min(text.length, offset + Math.min(MAX_PAGE, Math.floor(limit)));
    let cursor;
    if (end < text.length) {
      const line = text.lastIndexOf('\n', end - 1);
      if (line >= offset) end = line + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      cursor = handle('c');
      if (this.cursors.size >= 24) this.cursors.delete(this.cursors.keys().next().value);
      this.cursors.set(cursor, { ...page, snapshot: this.snapshot, offset: end });
    }
    return { snapshot: this.snapshot, frame, offset, cursor, capped,
      ...(page.kind === 'snapshot' ? { frameKind: frame === this.main ? 'main' : 'child',
        frameSwitch: '切换子帧只传 {"frame":"f_..."}，不要传 snapshot。回主帧传 {}。切换后使用新的 snapshot 和 ref。' } : {}),
      data: browserData(text.slice(offset, end)) };
  }
}

module.exports = { BrowserSnapshots, browserData };
