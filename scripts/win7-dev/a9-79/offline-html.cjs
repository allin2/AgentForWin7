'use strict';

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const DROP = new Set('head title script style iframe frame frameset object embed applet svg math template noscript audio video canvas textarea select button'.split(' '));
const RAW = new Set('title script style iframe xmp textarea noembed noframes noscript plaintext'.split(' '));
const BLOCK = new Set('address article aside blockquote br dd div dl dt fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tbody td th thead tfoot tr ul'.split(' '));
const ENTITIES = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™',
  yen: '¥', euro: '€', pound: '£', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  colon: ':', sol: '/', bsol: '\\', period: '.', tab: '\t', newline: '\n' };
const MAX_TOKENS = 40_000;
const MAX_DEPTH = 128;
const MAX_TEXT = 64 * 1024;
const MAX_CELLS = 4_000;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function decodeEntities(value) {
  return value.replace(/&#(?:x([\da-f]{1,8})|(\d{1,10}));?|&([a-z][a-z0-9]+);/gi, (whole, hex, dec, name) => {
    if (name) return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
    const cp = Number.parseInt(hex || dec, hex ? 16 : 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�';
  });
}

function rawEnd(html, name, start) {
  if (name === 'plaintext') return html.length;
  if (name !== 'script') {
    const close = new RegExp('</' + name + '(?=[\\s/>])[^>]*>', 'ig');
    close.lastIndex = start;
    return close.exec(html)?.index ?? html.length;
  }
  // In HTML's double-escaped script state the first closing marker is data.
  const markers = /<!--|-->|<\/?script(?=[\t\r\n\f />])/ig;
  markers.lastIndex = start;
  let state = 'script';
  let marker;
  while ((marker = markers.exec(html))) {
    const value = marker[0].toLowerCase();
    if (value === '<!--' && state === 'script') state = 'escaped';
    if (value === '-->' && state !== 'script') state = 'script';
    if (value === '<script' && state === 'escaped') state = 'double';
    if (value === '</script') {
      if (state !== 'double') return marker.index;
      state = 'escaped';
    }
  }
  return html.length;
}

function* tokenize(html, sniffing = false) {
  const tag = /<(\/?)([a-z][a-z0-9:_-]*)(?=[\t\n\r\f />])/iy;
  const attribute = /([^\s\x00"'\x60<>=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\x60=<>]+)))?/y;
  let cursor = 0;
  for (let count = 0; cursor < html.length; count++) {
    if (count >= MAX_TOKENS) fail('PAGE_STRUCTURE_LIMIT');
    if (html[cursor] !== '<') {
      const next = html.indexOf('<', cursor);
      const end = next < 0 ? html.length : next;
      yield { text: html.slice(cursor, end) };
      cursor = end;
      continue;
    }
    if (html.startsWith('<!--', cursor)) {
      const end = /--!?>/g;
      end.lastIndex = cursor + 4;
      cursor = end.exec(html) ? end.lastIndex : html.length;
      continue;
    }
    if (html[cursor + 1] === '!' || html[cursor + 1] === '?') {
      const end = html.indexOf('>', cursor + 2);
      cursor = end < 0 ? html.length : end + 1;
      continue;
    }
    tag.lastIndex = cursor;
    const match = tag.exec(html);
    if (!match) {
      if (/^<\/?[a-z]/i.test(html.slice(cursor, cursor + 3))) {
        if (sniffing) return;
        fail('PAGE_HTML_INVALID');
      }
      yield { text: '<' };
      cursor++;
      continue;
    }
    const [, closing, rawTag] = match;
    const name = rawTag.toLowerCase();
    const attrs = Object.create(null);
    cursor = tag.lastIndex;
    let terminated = false;
    for (let countAttrs = 0; cursor < html.length; countAttrs++) {
      if (countAttrs > 128) fail('PAGE_STRUCTURE_LIMIT');
      while (/[\t\n\r\f ]/.test(html[cursor] || '')) cursor++;
      if (html[cursor] === '>' || html.startsWith('/>', cursor)) {
        cursor += html[cursor] === '>' ? 1 : 2;
        terminated = true;
        break;
      }
      attribute.lastIndex = cursor;
      const parsed = attribute.exec(html);
      if (!parsed) break;
      const key = parsed[1].toLowerCase();
      if (!Object.hasOwn(attrs, key)) attrs[key] = decodeEntities(parsed[2] ?? parsed[3] ?? parsed[4] ?? '');
      cursor = attribute.lastIndex;
    }
    if (!terminated) {
      if (sniffing) return;
      fail('PAGE_HTML_INVALID');
    }
    if (!closing && RAW.has(name)) {
      const end = rawEnd(html, name, cursor);
      if (name === 'style') yield { css: html.slice(cursor, end) };
      const endTag = html.indexOf('>', end);
      cursor = endTag < 0 ? html.length : endTag + 1;
      continue;
    }
    yield { name, closing: !!closing, attrs };
  }
}

function sniffCharset(bytes) {
  for (const token of tokenize(bytes.subarray(0, 1024).toString('latin1'), true)) {
    if (token.name === 'body' || token.name === 'head' && token.closing) break;
    if (token.name !== 'meta' || token.closing) continue;
    const { charset, 'http-equiv': equiv, content } = token.attrs;
    if (charset) return charset;
    if (equiv?.toLowerCase() === 'content-type') {
      const declared = /(?:^|;)\s*charset\s*=\s*["']?([\w.-]+)/i.exec(content || '');
      if (declared) return declared[1];
    }
  }
  return 'utf-8';
}

function decodeHtml(bytes, mimeCharset) {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const label = (bom ? 'utf-8' : (mimeCharset || sniffCharset(bytes))).trim().toLowerCase();
  const charset = { 'utf-8': 'utf-8', utf8: 'utf-8', gbk: 'gbk', gb2312: 'gb2312', gb18030: 'gb18030',
    big5: 'big5', 'windows-1252': 'windows-1252', 'iso-8859-1': 'windows-1252',
    ascii: 'utf-8', 'us-ascii': 'utf-8' }[label];
  if (typeof charset !== 'string') fail('PAGE_ENCODING_UNSUPPORTED');
  try {
    return { html: new TextDecoder(charset, { fatal: true }).decode(bytes).replace(/\0/g, '�'), charset };
  } catch (_error) {
    fail('PAGE_ENCODING_INVALID');
  }
}

function isValidCssEscapeAt(css, i) {
  return css[i] === '\\' && i + 1 < css.length && css[i + 1] !== '\n' && css[i + 1] !== '\r' && css[i + 1] !== '\f';
}

function skipCssEscape(css, i) {
  if (i + 1 >= css.length) return i + 1;
  const next = css[i + 1];
  if (next === '\n' || next === '\r' || next === '\f') return i + 1;
  if (/[\da-f]/i.test(next)) {
    let j = i + 2;
    while (j < css.length && j - i <= 6 && /[\da-f]/i.test(css[j])) j++;
    if (css[j] === '\r' && css[j + 1] === '\n') j += 2;
    else if (/[\t\n\r\f ]/.test(css[j] || '')) j++;
    return j;
  }
  return i + 2;
}

function isCssIdentChar(ch) {
  return /[a-zA-Z_-]/.test(ch) || ch.charCodeAt(0) >= 0x80;
}

function isCssIdentStart(css, i) {
  if (i >= css.length) return false;
  const ch = css[i];
  if (ch === '-') {
    const next = css[i + 1] || '';
    return next === '-' || isCssIdentChar(next) || isValidCssEscapeAt(css, i + 1);
  }
  return isCssIdentChar(ch) || isValidCssEscapeAt(css, i);
}

function readCssIdentEnd(css, i) {
  while (i < css.length) {
    const ch = css[i];
    if (/[a-zA-Z0-9_-]/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      i++;
    } else if (isValidCssEscapeAt(css, i)) {
      i = skipCssEscape(css, i);
    } else {
      break;
    }
  }
  return i;
}

function readCssNumberEnd(css, i) {
  const ch = css[i];
  let j = i;
  if (ch === '+' || ch === '-') j++;
  if (j >= css.length) return -1;
  if (!/\d/.test(css[j]) && !(css[j] === '.' && /\d/.test(css[j + 1] || ''))) return -1;
  while (j < css.length && /\d/.test(css[j])) j++;
  if (css[j] === '.' && /\d/.test(css[j + 1] || '')) {
    j++;
    while (j < css.length && /\d/.test(css[j])) j++;
  }
  if ((css[j] === 'e' || css[j] === 'E') && (/\d/.test(css[j + 1] || '')
      || ((css[j + 1] === '+' || css[j + 1] === '-') && /\d/.test(css[j + 2] || '')))) {
    j += css[j + 1] === '+' || css[j + 1] === '-' ? 2 : 1;
    while (j < css.length && /\d/.test(css[j])) j++;
  }
  return isCssIdentStart(css, j) ? readCssIdentEnd(css, j) : j;
}

function consumeUnquotedUrlEnd(css, openParenIndex) {
  let j = openParenIndex + 1;
  while (j < css.length) {
    const ch = css[j];
    if (ch === ')') return j + 1;
    if (ch === '\\') {
      j = isValidCssEscapeAt(css, j) ? skipCssEscape(css, j) : j + 1;
      continue;
    }
    j++;
  }
  return css.length;
}

function stripCssCommentsAndStrings(css) {
  let out = '';
  for (let i = 0; i < css.length;) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < css.length) {
        const cur = css[i];
        if (cur === quote) {
          i++;
          break;
        }
        if (cur === '\n' || cur === '\r' || cur === '\f') break;
        if (cur === '\\') {
          i += css[i + 1] === '\r' && css[i + 2] === '\n' ? 3 : (i + 1 < css.length ? 2 : 1);
          continue;
        }
        i++;
      }
      out += '""';
      continue;
    }
    if ((ch === '#' || ch === '@') && (ch === '#'
        ? (/[a-zA-Z0-9_-]/.test(css[i + 1] || '') || (css.charCodeAt(i + 1) >= 0x80) || isValidCssEscapeAt(css, i + 1))
        : isCssIdentStart(css, i + 1))) {
      const end = readCssIdentEnd(css, i + 1);
      out += css.slice(i, end);
      i = end;
      continue;
    }
    const numEnd = readCssNumberEnd(css, i);
    if (numEnd > i) {
      out += css.slice(i, numEnd);
      i = numEnd;
      continue;
    }
    if (isCssIdentStart(css, i)) {
      const end = readCssIdentEnd(css, i);
      const ident = css.slice(i, end);
      if (css[end] === '(' && decodeCssEscapes(ident).toLowerCase() === 'url') {
        let k = end + 1;
        while (k < css.length && /[\t\n\r\f ]/.test(css[k])) k++;
        if (css[k] !== '"' && css[k] !== "'") {
          out += 'url()';
          i = consumeUnquotedUrlEnd(css, end);
          continue;
        }
      }
      out += ident;
      i = end;
      continue;
    }
    if (ch === '\\') {
      const next = skipCssEscape(css, i);
      out += css.slice(i, next);
      i = next;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function decodeCssEscapes(css) {
  return css.replace(/\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\r\f ])?|([^\n\r\f]))/gi,
    (whole, hex, char) => {
      if (!hex) return char;
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
    });
}

const CSS_HIDE_DECL = new RegExp(
  '^\\s*(?:display\\s*:\\s*none|(?:visibility|content-visibility)\\s*:\\s*(?:hidden|collapse)|mso-hide\\s*:\\s*all|color\\s*:\\s*transparent|opacity\\s*:\\s*[+-]?(?:0+(?:\\.0*)?|\\.0+)%?|'
  + '(?:font-size|width|height)\\s*:\\s*[+-]?(?:0+(?:\\.0*)?|\\.0+)(?:px|pt|pc|cm|mm|q|in|em|rem|ex|ch|lh|rlh|vw|vh|vi|vb|vmin|vmax|svw|svh|lvw|lvh|dvw|dvh|%)?)'
  + '(?=\\s*(?:!\\s*important\\s*$|$))',
  'i',
);

function splitCssDeclarations(stripped) {
  const decls = [];
  const closers = [];
  let start = 0;
  for (let i = 0; i < stripped.length;) {
    const ch = stripped[i];
    if (ch === '\\') {
      i = skipCssEscape(stripped, i);
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      if (closers.length >= 32) fail('PAGE_STRUCTURE_LIMIT');
      closers.push(ch === '(' ? ')' : ch === '[' ? ']' : '}');
    } else if (closers.length && ch === closers[closers.length - 1]) {
      closers.pop();
    } else if (ch === ';' && !closers.length) {
      decls.push(stripped.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  decls.push(stripped.slice(start));
  return decls;
}

function cssHides(stripped) {
  return splitCssDeclarations(stripped).some(decl => CSS_HIDE_DECL.test(decodeCssEscapes(decl)));
}

function parseHidingSelectors(prelude, selectors) {
  for (const selector of prelude.split(/\s*,\s*/)) {
    const terms = selector.trim().split(/\s+/);
    if (terms.length > 5 || terms.some(term => !/^(?:[a-z][\w-]*|\*)?(?:[.#][\w-]+)*$/i.test(term) || !term)) {
      fail('PAGE_VISIBILITY_UNSUPPORTED');
    }
    if (selectors.length >= 128) fail('PAGE_STRUCTURE_LIMIT');
    selectors.push(terms.map(term => ({
      tag: /^[a-z][\w-]*/i.exec(term)?.[0].toLowerCase(),
      attributes: [...term.matchAll(/([.#])([\w-]+)/g)].map(([, kind, value]) => ({ kind, value })),
    })));
  }
}

function collectHidingRules(html) {
  const selectors = [];
  for (const { css } of tokenize(html)) {
    if (!css) continue;
    const stripped = stripCssCommentsAndStrings(css);
    let preludeStart = 0;
    const stack = [];
    const closeFrame = (frame, end) => {
      if (frame.kind === 'rule') {
        frame.ownParts.push(stripped.slice(frame.chunkStart, end));
        if (frame.prelude && cssHides(frame.ownParts.join(';'))) parseHidingSelectors(frame.prelude, selectors);
      } else if (frame.kind === 'nested-rule') {
        frame.ownParts.push(stripped.slice(frame.chunkStart, end));
        if (cssHides(frame.ownParts.join(';'))) fail('PAGE_VISIBILITY_UNSUPPORTED');
        const parent = stack[stack.length - 1];
        if (parent && (parent.kind === 'rule' || parent.kind === 'nested-rule')) parent.chunkStart = end + 1;
      }
    };
    for (let i = 0; i < stripped.length;) {
      const ch = stripped[i];
      if (ch === '\\') {
        i = skipCssEscape(stripped, i);
        continue;
      }
      if (ch === '(' || ch === '[') {
        if (stack.length >= 32) fail('PAGE_STRUCTURE_LIMIT');
        stack.push({ kind: ch === '(' ? 'paren' : 'bracket', close: ch === '(' ? ')' : ']' });
        i++;
        continue;
      }
      if (ch === ')' || ch === ']') {
        if (stack.length && stack[stack.length - 1].close === ch) stack.pop();
        i++;
        continue;
      }
      if (ch === ';') {
        if (!stack.length || stack[stack.length - 1].kind === 'group') preludeStart = i + 1;
        i++;
        continue;
      }
      if (ch === '{') {
        if (stack.length >= 32) fail('PAGE_STRUCTURE_LIMIT');
        const rawPrelude = stripped.slice(preludeStart, i).trim();
        const atPrelude = rawPrelude.startsWith('@') ? decodeCssEscapes(rawPrelude).trim() : '';
        const top = stack[stack.length - 1];
        if (top?.kind === 'skip' || top?.kind === 'paren' || top?.kind === 'bracket') {
          stack.push({ kind: 'skip' });
        } else if (top && (top.kind === 'rule' || top.kind === 'nested-rule')) {
          top.ownParts.push(stripped.slice(top.chunkStart, i));
          stack.push({ kind: 'nested-rule', bodyStart: i + 1, ownParts: [], chunkStart: i + 1 });
        } else if (/^@(?:-(?:webkit|moz|o|ms)-)?keyframes\b/i.test(atPrelude)
            || /^@(?:font-face|page|counter-style|property|font-palette-values|font-feature-values)\b/i.test(atPrelude)) {
          stack.push({ kind: 'skip' });
        } else if (atPrelude) {
          stack.push({ kind: 'group' });
        } else {
          stack.push({ kind: 'rule', prelude: rawPrelude, ownParts: [], chunkStart: i + 1 });
        }
        preludeStart = i + 1;
        i++;
        continue;
      }
      if (ch === '}') {
        const top = stack[stack.length - 1];
        if (!top) {
          preludeStart = i + 1;
        } else if (top.kind !== 'paren' && top.kind !== 'bracket') {
          closeFrame(stack.pop(), i);
          if (!stack.length || stack[stack.length - 1].kind === 'group') preludeStart = i + 1;
        }
      }
      i++;
    }
    while (stack.length) closeFrame(stack.pop(), stripped.length);
  }
  return selectors;
}

function matchesSelector(selector, frame, parents) {
  const matches = (term, target) => (!term.tag || term.tag === target.name)
    && term.attributes.every(({ kind, value }) => kind === '#' ? value === target.id : target.classes.includes(value));
  if (!matches(selector[selector.length - 1], frame)) return false;
  let i = parents.length - 1;
  for (let j = selector.length - 2; j >= 0; j--) {
    while (i >= 0 && !matches(selector[j], parents[i])) i--;
    if (i-- < 0) return false;
  }
  return true;
}

function hiddenElement(name, attrs) {
  return DROP.has(name) || Object.hasOwn(attrs, 'hidden') || Object.hasOwn(attrs, 'inert')
    || attrs['aria-hidden']?.trim().toLowerCase() === 'true'
    || ((name === 'details' || name === 'dialog') && !Object.hasOwn(attrs, 'open'))
    || cssHides(stripCssCommentsAndStrings(attrs.style || ''));
}

function cleanText(value) {
  return decodeEntities(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/(?:\b(?:https?|ftp|file):\/\/|\b(?:javascript|vbscript|data|mailto):|(?<![\w/])\/\/(?=[a-z\d]))[^\s<>"']+/gi, ' ')
    .replace(/\s+/g, ' ');
}

function span(value, max, minimum = 1) {
  return /^\d{1,4}$/.test(value || '') ? Math.max(minimum, Math.min(max, Number(value))) : 1;
}

function extractHtml(html) {
  const hidingRules = collectHidingRules(html);
  const tables = [];
  const text = [];
  const frames = [];
  let chars = 0;
  let totalCells = 0;
  let tableState;

  function pushText(part) {
    chars += part.length;
    if (chars > MAX_TEXT) fail('PAGE_TEXT_LIMIT');
    text.push(part);
    if (tableState?.cell) tableState.cell.parts.push(part);
  }
  function finishCell() {
    const cell = tableState?.cell;
    if (!cell) return;
    cell.data.text = cell.parts.join('').replace(/\s+/g, ' ').trim();
    tableState.cell = null;
  }
  function closeTo(index) {
    if (index < 0) return;
    for (let i = frames.length - 1; i >= index; i--) {
      const frame = frames[i];
      if (frame.hidden) continue;
      if (frame.name === 'td' || frame.name === 'th' || frame.name === 'tr') finishCell();
      if (frame.row) tableState.row = null;
      if (frame.table) tableState = frame.previousTable;
    }
    frames.length = index;
  }
  function implicitClose(names) {
    for (let i = frames.length - 1; i >= 0; i--) {
      if (names.includes(frames[i].name)) return closeTo(i);
      if (frames[i].name === 'table' || frames[i].hidden) return;
    }
  }

  for (const token of tokenize(html)) {
    const parent = frames[frames.length - 1];
    if (token.text !== undefined) {
      if (!parent?.hidden && token.text) pushText(cleanText(token.text));
      continue;
    }
    if (token.css !== undefined) continue;

    const { name, closing, attrs } = token;
    if (closing) {
      for (let i = frames.length - 1; i >= 0; i--) {
        if (frames[i].name === name) {
          const wasHidden = frames[i].hidden;
          closeTo(i);
          if (!wasHidden && BLOCK.has(name)) pushText('\n');
          break;
        }
        if (frames[i].hidden && !frames[i - 1]?.hidden) break;
      }
      continue;
    }
    const frame = { name, id: attrs.id, classes: (attrs.class || '').split(/\s+/) };
    if (!parent?.hidden) {
      if (name === 'tr') implicitClose(['tr']);
      if (name === 'td' || name === 'th') implicitClose(['td', 'th']);
    }
    frame.hidden = !!frames[frames.length - 1]?.hidden || hiddenElement(name, attrs)
      || hidingRules.some(rule => matchesSelector(rule, frame, frames));
    if (!frame.hidden) {
      if (BLOCK.has(name)) pushText('\n');
      if (name === 'table') {
        if (tables.length >= 64) fail('PAGE_STRUCTURE_LIMIT');
        const table = { rows: [] };
        tables.push(table);
        frame.table = true;
        frame.previousTable = tableState;
        tableState = { table, row: null, cell: null };
      }
      if (name === 'tr' && tableState) {
        if (tableState.table.rows.length >= 512) fail('PAGE_STRUCTURE_LIMIT');
        frame.row = true;
        tableState.row = [];
        tableState.table.rows.push(tableState.row);
      }
      if ((name === 'td' || name === 'th') && tableState?.row) {
        if (++totalCells > MAX_CELLS || tableState.row.length >= 128) fail('PAGE_STRUCTURE_LIMIT');
        const data = { text: '', header: name === 'th', rowSpan: span(attrs.rowspan, 512, 0), colSpan: span(attrs.colspan, 128) };
        tableState.row.push(data);
        tableState.cell = { parts: [], data };
      }
    }
    if (!VOID.has(name)) {
      if (frames.length >= MAX_DEPTH) fail('PAGE_STRUCTURE_LIMIT');
      frames.push(frame);
    }
  }
  closeTo(0);
  const body = text.join('').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  return { text: body, tables };
}

module.exports = { decodeHtml, extractHtml };
