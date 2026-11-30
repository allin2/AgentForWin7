'use strict';

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_PARTS = 96;
const MAX_DEPTH = 6;

function error(code = 'PAGE_MIME_INVALID') {
  return Object.assign(new Error(code), { code });
}

function entity(bytes) {
  const prefix = bytes.subarray(0, MAX_HEADER_BYTES).toString('latin1');
  const separator = /\r?\n\r?\n/.exec(prefix);
  if (!separator) throw error();
  const headers = new Map();
  const lines = prefix.slice(0, separator.index).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  for (const line of lines) {
    const field = /^([a-z0-9-]+):[ \t]*([^\x00-\x08\x0a-\x1f\x7f]*)$/i.exec(line);
    if (!field) throw error();
    const key = field[1].toLowerCase();
    if (headers.has(key) && /^content-/.test(key)) throw error();
    headers.set(key, field[2].trim());
  }
  return { headers, body: bytes.subarray(separator.index + separator[0].length) };
}

function contentType(value = '') {
  const semicolon = value.indexOf(';');
  const type = (semicolon < 0 ? value : value.slice(0, semicolon)).trim().toLowerCase();
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(type)) throw error();
  const params = new Map();
  if (semicolon >= 0) {
    const pattern = /\s*;\s*([\w.*-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s"]+))/gy;
    pattern.lastIndex = semicolon;
    while (pattern.lastIndex < value.length) {
      const match = pattern.exec(value);
      if (!match) throw error();
      const key = match[1].toLowerCase();
      if (params.has(key)) throw error();
      params.set(key, match[2] === undefined ? match[3] : match[2].replace(/\\(.)/g, '$1'));
    }
  }
  return { type, params };
}

function splitMultipart(body, boundary, budget) {
  if (!boundary || !/^[a-z0-9'()+_,./:=? -]{1,70}$/i.test(boundary) || boundary.endsWith(' ')) throw error();
  const marker = Buffer.from('--' + boundary, 'ascii');
  const parts = [];
  let start = -1;
  let offset = 0;
  while (offset < body.length) {
    if (body[offset] === 45 && body.subarray(offset, offset + marker.length).equals(marker)) {
      const newline = body.indexOf(10, offset);
      const end = newline < 0 ? body.length : newline;
      const rest = end - offset - marker.length <= 80 ? body.toString('latin1', offset + marker.length, end) : '';
      if (end - offset - marker.length <= 80 && /^(?:--)?[ \t]*\r?$/.test(rest)) {
        if (start >= 0) {
          if (++budget.parts > MAX_PARTS) throw error('PAGE_MIME_LIMIT');
          let partEnd = offset;
          if (partEnd > start && body[partEnd - 1] === 10) partEnd--;
          if (partEnd > start && body[partEnd - 1] === 13) partEnd--;
          parts.push(entity(body.subarray(start, partEnd)));
        }
        if (rest.startsWith('--')) {
          if (parts.length === 0) throw error();
          return parts;
        }
        start = end + 1;
      }
      offset = end + 1;
    } else {
      const newline = body.indexOf(10, offset);
      if (newline < 0) break;
      offset = newline + 1;
    }
  }
  throw error();
}

function decodeTransfer(body, encoding = '7bit', limit) {
  const cte = encoding.toLowerCase();
  if (['7bit', '8bit', 'binary'].includes(cte)) {
    if (body.length > limit) throw error('PAGE_HTML_LIMIT');
    return body;
  }
  if (cte === 'base64') {
    const base64 = body.toString('latin1').replace(/[\r\n\t ]/g, '');
    if (base64.length > Math.ceil(limit / 3) * 4) throw error('PAGE_HTML_LIMIT');
    if (base64.length % 4 || /[^a-z0-9+/=]/i.test(base64) || /=.*[^=]|={3}/.test(base64)) {
      throw error('PAGE_ENCODING_INVALID');
    }
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > limit) throw error('PAGE_HTML_LIMIT');
    if (bytes.toString('base64') !== base64) throw error('PAGE_ENCODING_INVALID');
    return bytes;
  }
  if (cte !== 'quoted-printable') throw error('PAGE_ENCODING_UNSUPPORTED');
  const out = Buffer.allocUnsafe(Math.min(limit, body.length));
  let written = 0;
  for (let i = 0; i < body.length; i++) {
    let byte = body[i];
    if (byte === 61) {
      if (body[i + 1] === 10 || (body[i + 1] === 13 && body[i + 2] === 10)) {
        i += body[i + 1] === 10 ? 1 : 2;
        continue;
      }
      const hex = body.toString('latin1', i + 1, i + 3);
      if (!/^[a-f0-9]{2}$/i.test(hex)) throw error('PAGE_ENCODING_INVALID');
      byte = parseInt(hex, 16);
      i += 2;
    }
    if (written === out.length) throw error('PAGE_HTML_LIMIT');
    out[written++] = byte;
  }
  return out.subarray(0, written);
}

function selectHtml(part, budget, depth, limit) {
  if (depth > MAX_DEPTH) throw error('PAGE_MIME_LIMIT');
  const { headers, body } = part;
  const { type, params } = contentType(headers.get('content-type'));
  // An attachment masquerading as the root must never become imported text.
  const disposition = headers.get('content-disposition') || '';
  if ((disposition && !/^inline(?:\s*;|$)/i.test(disposition)) || /;\s*filename[\s*=]/i.test(disposition)
      || [...params.keys()].some(key => /^name(?:\*|$)/i.test(key))) throw error('PAGE_MIME_ROOT_INVALID');
  if (type === 'text/html') {
    return { bytes: decodeTransfer(body, headers.get('content-transfer-encoding'), limit), charset: params.get('charset') };
  }
  if (type !== 'multipart/related' && type !== 'multipart/alternative') throw error('PAGE_MIME_ROOT_INVALID');
  if (headers.has('content-transfer-encoding') && !/^(?:7bit|8bit|binary)$/i.test(headers.get('content-transfer-encoding'))) {
    throw error('PAGE_MIME_INVALID');
  }
  const parts = splitMultipart(body, params.get('boundary'), budget);
  let selected;
  if (type === 'multipart/related') {
    const start = params.get('start');
    const matches = start === undefined ? parts.slice(0, 1) : parts.filter(item => item.headers.get('content-id') === start);
    if (matches.length !== 1) throw error('PAGE_MIME_ROOT_INVALID');
    selected = matches[0];
  } else {
    selected = parts.slice().reverse().find(item => /^text\/html(?:\s*;|$)/i.test(item.headers.get('content-type') || ''));
    if (!selected) throw error('PAGE_MIME_ROOT_INVALID');
  }
  return selectHtml(selected, budget, depth + 1, limit);
}

function parseMhtml(bytes, htmlLimit) {
  return selectHtml(entity(bytes), { parts: 0 }, 0, htmlLimit);
}

module.exports = { parseMhtml };
