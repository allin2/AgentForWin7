'use strict';

/**
 * A9-83 Batch 2（ADR-0409 方案 A）：对话里的网址交给系统默认浏览器打开。
 * 这是产品中唯一调用系统浏览器的位置：先校验，再用规范化后的地址调用。
 * 只接受 http/https；file:、javascript:、UNC 与其他协议一律拒绝，应用内不加载网页。
 */

const MAX_EXTERNAL_URL_CHARS = 2048;
const OPEN_LIMIT = 5;
const OPEN_WINDOW_MS = 10_000;

function linkError(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function validateExternalUrl(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_EXTERNAL_URL_CHARS) {
    throw linkError('A9_LINK_INVALID', '链接地址为空或过长。');
  }
  // 空白与控制字符可能让地址在不同解析器里含义不同，直接拒绝而不是清理。
  if (/[\s\u0000-\u001f\u007f]/.test(value)) throw linkError('A9_LINK_INVALID', '链接地址含空白或控制字符。');
  let parsed;
  try { parsed = new URL(value); }
  catch (_invalid) { throw linkError('A9_LINK_INVALID', '链接地址无法解析。'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw linkError('A9_LINK_PROTOCOL_UNSUPPORTED', '只能打开 http 或 https 链接。');
  }
  if (parsed.username || parsed.password) throw linkError('A9_LINK_CREDENTIALS_REJECTED', '链接中带有用户名或密码，已拒绝打开。');
  if (!parsed.hostname) throw linkError('A9_LINK_INVALID', '链接缺少主机名。');
  const normalized = parsed.href;
  if (normalized.length > MAX_EXTERNAL_URL_CHARS) throw linkError('A9_LINK_INVALID', '链接地址为空或过长。');
  return normalized;
}

function createExternalLinkOpener(options = {}) {
  const openExternal = typeof options.openExternal === 'function'
    ? options.openExternal
    : url => require('electron').shell.openExternal(url);
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const recent = [];
  async function open(value) {
    const url = validateExternalUrl(value);
    const at = now();
    while (recent.length && at - recent[0] >= OPEN_WINDOW_MS) recent.shift();
    if (recent.length >= OPEN_LIMIT) throw linkError('A9_LINK_RATE_LIMITED', '打开链接过于频繁，请稍后再试。');
    recent.push(at);
    try { await openExternal(url); }
    catch (_failed) { throw linkError('A9_LINK_OPEN_FAILED', '系统浏览器没有打开这个链接。'); }
    return { ok: true, opened: url };
  }
  return { open };
}

module.exports = { MAX_EXTERNAL_URL_CHARS, OPEN_LIMIT, OPEN_WINDOW_MS, validateExternalUrl, createExternalLinkOpener };
