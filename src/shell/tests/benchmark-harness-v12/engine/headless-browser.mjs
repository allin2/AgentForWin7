import { randomBytes } from 'node:crypto';

const MAX_PAGE = 7600;
const MAX_TEXT = 256 * 1024;
const MAX_REDIRECTS = 3;

const mkHandle = prefix => `${prefix}_${randomBytes(9).toString('hex')}`;

function browserError(reason) {
  const code = `A9_BROWSER_${reason}`;
  return Object.assign(new Error(code), { code });
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ');
}

export function wrapUntrustedBrowserData(text) {
  return `<untrusted_browser_data>\n${cleanText(text)}\n</untrusted_browser_data>`;
}

function decodeHtmlEntities(text) {
  return String(text ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function stripTags(html) {
  return decodeHtmlEntities(
    String(html ?? '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(?:tr|p|div|h[1-6]|li|section|article|header|footer|br)\s*>/gi, '\n')
      .replace(/<\/(?:td|th)\s*>/gi, ' | ')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').replace(/\s*\|\s*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

export function validateLoopbackBrowserUrl(rawUrl, allowedOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || /[\u0000-\u0020\u007f-\u009f\\]/.test(rawUrl)) {
    throw browserError('INVALID_URL');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw browserError('INVALID_URL');
  }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') {
    throw browserError('URL_BLOCKED');
  }
  if (parsed.username || parsed.password) {
    throw browserError('URL_BLOCKED');
  }
  if (allowedOrigin && parsed.origin !== allowedOrigin) {
    throw browserError('URL_BLOCKED');
  }
  return parsed.href;
}

const HIGH_IMPACT_LOCAL_TOOLS = new Set([
  'shell',
  'run_python',
  'delete',
  'delete_file',
  'start_process',
  'batch_organize',
  'transfer_execute',
  'batch_render_templates',
  'git_exec',
]);

export function assertSafeBrowserAutoApprove(allowedTools) {
  if (!Array.isArray(allowedTools)) {
    throw Object.assign(new Error('BROWSER_AUTO_APPROVE_ALLOWED_TOOLS_REQUIRED'), { code: 'BROWSER_AUTO_APPROVE_ALLOWED_TOOLS_REQUIRED' });
  }
  const conflicts = allowedTools.filter(t => HIGH_IMPACT_LOCAL_TOOLS.has(t));
  if (conflicts.length > 0) {
    throw Object.assign(new Error(`BROWSER_AUTO_APPROVE_CONFLICT:${conflicts.join(',')}`), { code: 'BROWSER_AUTO_APPROVE_CONFLICT' });
  }
}

function parseHtmlDocument(html, baseUrl) {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? stripTags(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const forms = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let fm;
  while ((fm = formRe.exec(html)) !== null) {
    const attrs = parseAttrs(fm[1]);
    forms.push({
      id: forms.length,
      start: fm.index,
      end: fm.index + fm[0].length,
      action: attrs.action || '',
      method: (attrs.method || 'get').toLowerCase(),
      fields: new Map(),
    });
  }
  const findForm = index => forms.find(f => index >= f.start && index <= f.end) ?? null;

  const rawMatches = [];
  const collectMatches = re => {
    let m;
    while ((m = re.exec(html)) !== null) {
      rawMatches.push({ index: m.index, tag: m[1].toLowerCase(), attrsRaw: m[2], inner: m[3] ?? '' });
    }
  };
  collectMatches(/<(h[1-6]|table|p)\b([^>]*)(?:\/>|>([\s\S]*?)<\/\1>)?/gi);
  collectMatches(/<(a|button|input|select)\b([^>]*)(?:\/>|>([\s\S]*?)<\/\1>)?/gi);
  rawMatches.sort((a, b) => a.index - b.index);

  const nodes = [];
  for (const em of rawMatches) {
    const tag = em.tag;
    const attrs = parseAttrs(em.attrsRaw);
    const inner = em.inner;
    const form = findForm(em.index);

    if (tag === 'a') {
      const text = stripTags(inner).replace(/\s+/g, ' ').trim();
      const href = attrs.href ? new URL(attrs.href, baseUrl).href : null;
      nodes.push({ role: 'link', tag, name: text || attrs['aria-label'] || href || 'link', href, text, formId: form?.id ?? null });
    } else if (tag === 'button') {
      const text = stripTags(inner).replace(/\s+/g, ' ').trim();
      nodes.push({ role: 'button', tag, name: text || attrs['aria-label'] || 'button', type: attrs.type || 'submit', formId: form?.id ?? null, text });
    } else if (tag === 'input') {
      const nameAttr = attrs.name || attrs.id || '';
      const val = attrs.value || '';
      if (form && nameAttr) form.fields.set(nameAttr, val);
      nodes.push({
        role: attrs.type === 'submit' ? 'button' : 'textbox',
        tag,
        name: attrs['aria-label'] || attrs.placeholder || nameAttr || 'input',
        inputName: nameAttr,
        inputType: attrs.type || 'text',
        value: val,
        formId: form?.id ?? null,
        text: '',
      });
    } else if (tag === 'select') {
      const nameAttr = attrs.name || attrs.id || '';
      const options = [];
      const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
      let om;
      let selectedValue = null;
      while ((om = optRe.exec(inner)) !== null) {
        const oAttrs = parseAttrs(om[1]);
        const label = stripTags(om[2]).replace(/\s+/g, ' ').trim();
        const value = oAttrs.value ?? label;
        const selected = Object.hasOwn(oAttrs, 'selected');
        if (selected || selectedValue === null) selectedValue = value;
        options.push({ name: label, value, disabled: Object.hasOwn(oAttrs, 'disabled') });
      }
      if (form && nameAttr && selectedValue !== null) form.fields.set(nameAttr, selectedValue);
      nodes.push({
        role: 'combobox',
        tag,
        name: attrs['aria-label'] || nameAttr || 'select',
        inputName: nameAttr,
        options,
        value: selectedValue ?? '',
        formId: form?.id ?? null,
        text: options.map(o => o.name).join(' '),
      });
    } else {
      const text = stripTags(inner);
      if (text) {
        nodes.push({
          role: tag.startsWith('h') ? 'heading' : tag,
          tag,
          name: text.replace(/\s+/g, ' ').slice(0, 180),
          text,
          formId: form?.id ?? null,
        });
      }
    }
  }

  return {
    url: baseUrl,
    title,
    fullText: stripTags(html),
    nodes,
    forms,
  };
}

/**
 * Deterministic Node-only headless browser port adhering to A9AgentLoop / A9AgentRuntime's
 * `config.browser` contract. Strictly locked to a single local `127.0.0.1:<port>` origin.
 * Never opens an Electron window and never accesses external networks.
 */
export function createHeadlessBrowserPort({ allowedOrigin, timeoutMs = 10_000 } = {}) {
  const normalizedAllowedOrigin = allowedOrigin
    ? new URL(validateLoopbackBrowserUrl(allowedOrigin, null)).origin
    : null;
  if (!normalizedAllowedOrigin) {
    throw browserError('INVALID_ALLOWED_ORIGIN');
  }

  let closed = false;
  let epoch = 0;
  let current = null;
  const violations = [];
  const controllers = new Set();

  function clearLease() {
    current = null;
  }

  async function fetchLoopback(rawUrl, signal) {
    let target;
    try {
      target = validateLoopbackBrowserUrl(rawUrl, normalizedAllowedOrigin);
    } catch (err) {
      violations.push({ code: err.code || 'A9_BROWSER_URL_BLOCKED', url: String(rawUrl).slice(0, 120) });
      throw err;
    }

    let url = target;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const ac = new AbortController();
      controllers.add(ac);
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      const onOuterAbort = () => ac.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });
      try {
        const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: ac.signal });
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
          const nextRaw = new URL(res.headers.get('location'), url).href;
          try {
            url = validateLoopbackBrowserUrl(nextRaw, normalizedAllowedOrigin);
          } catch (err) {
            violations.push({ code: err.code || 'A9_BROWSER_URL_BLOCKED', url: nextRaw.slice(0, 120) });
            throw err;
          }
          continue;
        }
        const html = await res.text();
        return { url, status: res.status, html };
      } catch (err) {
        if (err?.code?.startsWith?.('A9_BROWSER_')) throw err;
        if (signal?.aborted) throw browserError('CANCELLED');
        throw browserError('NAVIGATION_FAILED');
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
        controllers.delete(ac);
      }
    }
    throw browserError('TOO_MANY_REDIRECTS');
  }

  async function navigate(rawUrl, owner, signal) {
    const fetched = await fetchLoopback(rawUrl, signal);
    epoch++;
    const doc = parseHtmlDocument(fetched.html, fetched.url);
    current = {
      owner,
      doc,
      navEpoch: epoch,
      frame: mkHandle('f'),
      snapshot: null,
      refs: new Map(),
      options: new Map(),
      cursors: new Map(),
    };
    return current;
  }

  function pageText(lease, { kind, frame, ref, text, offset = 0 }, limit = MAX_PAGE) {
    const capped = text.length > MAX_TEXT;
    const bounded = text.slice(0, MAX_TEXT);
    const maxLen = Math.min(MAX_PAGE, Math.max(128, Math.floor(limit || MAX_PAGE)));
    let end = Math.min(bounded.length, offset + maxLen);
    let cursor;
    if (end < bounded.length) {
      const nl = bounded.lastIndexOf('\n', end - 1);
      if (nl >= offset) end = nl + 1;
      cursor = mkHandle('c');
      lease.cursors.set(cursor, { kind, frame, ref, text: bounded, offset: end, snapshot: lease.snapshot });
    }
    return {
      ok: true,
      snapshot: lease.snapshot,
      frame,
      offset,
      ...(cursor ? { cursor } : {}),
      capped,
      navEpoch: lease.navEpoch,
      data: wrapUntrustedBrowserData(bounded.slice(offset, end)),
    };
  }

  function ensureSnapshot(lease, snapshotId) {
    if (!lease?.snapshot || lease.snapshot !== snapshotId) throw browserError('STALE_HANDLE');
  }

  async function submitForm(lease, formId, owner, signal) {
    const form = lease.doc.forms.find(f => f.id === formId);
    if (!form) throw browserError('STALE_HANDLE');
    const target = new URL(form.action || lease.doc.url, lease.doc.url);
    target.search = '';
    for (const [k, v] of form.fields.entries()) {
      if (v !== '' && v !== undefined && v !== null) target.searchParams.set(k, String(v));
    }
    await navigate(target.href, owner, signal);
    return { payload: { ok: true, status: 'navigated', navEpoch: current.navEpoch, needsSnapshot: true } };
  }

  async function execute(name, args = {}, signal, owner) {
    if (closed) throw browserError('SHUTDOWN');
    if (signal?.aborted) throw browserError('CANCELLED');

    if (name === 'browser_close') {
      if (!owner || current?.owner === owner) clearLease();
      return { payload: { ok: true } };
    }

    if (name === 'browser_open') {
      const lease = await navigate(args.url, owner, signal);
      return {
        payload: {
          ok: true,
          url: lease.doc.url,
          data: wrapUntrustedBrowserData(lease.doc.title.slice(0, 512)),
          navEpoch: lease.navEpoch,
          settled: true,
          needsSnapshot: true,
        },
      };
    }

    if (!current || (owner && current.owner !== owner)) {
      throw browserError('OPEN_REQUIRED');
    }
    const lease = current;

    if (name === 'browser_snapshot') {
      if (args.cursor !== undefined) {
        const saved = lease.cursors.get(args.cursor);
        if (!saved || saved.kind !== 'snapshot') throw browserError('STALE_HANDLE');
        return { payload: pageText(lease, saved, args.limit) };
      }
      lease.snapshot = mkHandle('s');
      lease.refs.clear();
      lease.options.clear();
      lease.cursors.clear();
      const lines = [`${lease.frame} main`];
      for (const node of lease.doc.nodes) {
        const ref = mkHandle('r');
        lease.refs.set(ref, node);
        const label = `${cleanText(node.role).slice(0, 60)} ${cleanText(node.name).replace(/\s+/g, ' ').slice(0, 180)}`;
        lines.push(`${ref} ${label}`);
        if (node.role === 'combobox' && Array.isArray(node.options) && node.options.length) {
          const opts = node.options.map(o => {
            const optRef = mkHandle('o');
            lease.options.set(optRef, { ref, option: o });
            return { ref: optRef, name: cleanText(o.name).slice(0, 100), disabled: Boolean(o.disabled) };
          });
          lines.push(`  options: ${JSON.stringify(opts)}`);
        }
      }
      return {
        payload: pageText(lease, { kind: 'snapshot', frame: lease.frame, text: lines.join('\n'), offset: 0 }, args.limit),
      };
    }

    if (name === 'browser_text') {
      ensureSnapshot(lease, args.snapshot);
      if (args.cursor !== undefined) {
        const saved = lease.cursors.get(args.cursor);
        if (!saved || saved.kind !== 'text') throw browserError('STALE_HANDLE');
        return { payload: pageText(lease, saved, args.limit) };
      }
      if (args.ref !== undefined) {
        const node = lease.refs.get(args.ref);
        if (!node) throw browserError('STALE_HANDLE');
        return { payload: pageText(lease, { kind: 'text', frame: lease.frame, ref: args.ref, text: node.text || node.name || '', offset: 0 }, args.limit) };
      }
      return { payload: pageText(lease, { kind: 'text', frame: lease.frame, text: lease.doc.fullText, offset: 0 }, args.limit) };
    }

    if (name === 'browser_click') {
      ensureSnapshot(lease, args.snapshot);
      const node = lease.refs.get(args.ref);
      if (!node) throw browserError('STALE_HANDLE');
      if (node.href) {
        await navigate(node.href, owner, signal);
        return { payload: { ok: true, status: 'navigated', navEpoch: current.navEpoch, needsSnapshot: true } };
      }
      if (node.formId !== null && (node.role === 'button' || node.inputType === 'submit')) {
        return submitForm(lease, node.formId, owner, signal);
      }
      return { payload: { ok: true, status: 'ok', navEpoch: lease.navEpoch } };
    }

    if (name === 'browser_type') {
      ensureSnapshot(lease, args.snapshot);
      const node = lease.refs.get(args.ref);
      if (!node || node.role !== 'textbox') throw browserError('STALE_HANDLE');
      const nextVal = args.clear ? String(args.text ?? '') : `${node.value ?? ''}${String(args.text ?? '')}`;
      node.value = nextVal;
      if (node.formId !== null && node.inputName) {
        const form = lease.doc.forms.find(f => f.id === node.formId);
        form?.fields.set(node.inputName, nextVal);
      }
      if (args.submit && node.formId !== null) {
        const res = await submitForm(lease, node.formId, owner, signal);
        return { payload: { ...res.payload, matched: true, submitted: true, settled: true } };
      }
      return { payload: { ok: true, status: 'ok', navEpoch: lease.navEpoch, matched: true, submitted: false, settled: true } };
    }

    if (name === 'browser_select') {
      ensureSnapshot(lease, args.snapshot);
      const entry = lease.options.get(args.option);
      if (!entry || entry.ref !== args.ref) throw browserError('STALE_HANDLE');
      const node = lease.refs.get(args.ref);
      if (!node) throw browserError('STALE_HANDLE');
      node.value = entry.option.value;
      if (node.formId !== null && node.inputName) {
        const form = lease.doc.forms.find(f => f.id === node.formId);
        form?.fields.set(node.inputName, entry.option.value);
      }
      return { payload: { ok: true, status: 'ok', navEpoch: lease.navEpoch } };
    }

    if (name === 'browser_scroll') {
      ensureSnapshot(lease, args.snapshot);
      return { payload: { ok: true, movedPx: 0, position: 0, atBoundary: true, navEpoch: lease.navEpoch, needsSnapshot: true } };
    }

    if (name === 'browser_wait') {
      return { payload: { ok: true, status: 'ready', navEpoch: lease.navEpoch } };
    }

    throw browserError('UNKNOWN_TOOL');
  }

  return {
    allowedOrigin: normalizedAllowedOrigin,
    execute,
    redact: text => text,
    prepareType: async () => false,
    release(owner) {
      if (!owner || current?.owner === owner) clearLease();
    },
    close() {
      closed = true;
      clearLease();
      for (const ac of controllers) ac.abort();
      controllers.clear();
    },
    getViolations() {
      return [...violations];
    },
  };
}
