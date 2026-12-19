import { TextDecoder } from 'util';

export type OutputEncoding = 'utf-8' | 'cp936' | 'utf-16le';
/**
 * Node 侧解码模式。`auto`：先严格 UTF-8，失败再回退 CP936（H-P2-04）。
 * 仅用于 SafeOutputStream；原生 helper 协议的 outputEncoding 仍只接受 OutputEncoding。
 */
export type StreamDecodeEncoding = OutputEncoding | 'auto';
export interface ShellOutputChunk {
  requestId: string;
  stream: 'stdout' | 'stderr';
  outputSeq: number;
  sourceSeqThrough: number;
  text: string;
  rawBytesRead: number;
  truncated: boolean;
  warning?: 'redaction_boundary' | 'A9_OUTPUT_ENCODING_ERROR';
}

const MARK = '***redacted***';
const BOUND = 64 * 1024;
// Keep complete private-key header literals out of the packaged source payload.
const PEM_HEADERS = ['', 'RSA ', 'EC ', 'OPENSSH '].map((kind) => '-----BEGIN ' + kind + 'PRIVATE KEY-----');
const KEYS = ['authorization', 'bearer', 'api_key', 'apikey', 'api-key', 'access_token', 'access-token',
  'token', 'password', 'passwd', 'secret', 'credential', 'client_secret', 'private_key'];
const URL_PROTOCOLS = ['http://', 'https://'];

/** Frozen secret variants; never retain an unbounded or changing secret set. */
export function secretVariants(values: readonly string[]): string[] {
  const variants = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    variants.add(value);
    const bases: string[] = [];
    for (const encoding of ['utf8', 'utf16le'] as const) {
      const base = Buffer.from(value, encoding).toString('base64');
      bases.push(base, base.replace(/=+$/, ''), base.replace(/\+/g, '-').replace(/\//g, '_'), base.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
    }
    for (const source of [value, ...bases]) {
      variants.add(source);
      const escaped = encodeURIComponent(source);
      for (const v of [escaped, escaped.toLowerCase(), escaped.toUpperCase(), escaped.replace(/%[0-9A-F]{2}/g, (s) => s.toLowerCase())]) {
        variants.add(v); variants.add(v.replace(/%20/gi, '+'));
      }
      const allEscaped = Array.from(Buffer.from(source, 'utf8')).map((b) => '%' + b.toString(16).padStart(2, '0')).join('');
      variants.add(allEscaped); variants.add(allEscaped.toUpperCase());
    }
  }
  const result = [...variants];
  if (result.reduce((n, s) => n + Buffer.byteLength(s), 0) > BOUND) throw new Error('A9_OUTPUT_SECRET_SET_LIMIT');
  return result.sort((a, b) => b.length - a.length);
}

/** Incremental, conservative projection. Potential keys, URLs and secret prefixes stay private. */
/** 返回 data 中不以不完整 UTF-8 序列结尾的最长前缀长度。 */
function completeUtf8Prefix(data: Buffer): number {
  const len = data.length;
  for (let i = len - 1; i >= Math.max(0, len - 3); i -= 1) {
    const b = data[i];
    if ((b & 0xc0) === 0x80) continue;
    if (b >= 0xc0) {
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
      return len - i < need ? i : len;
    }
    return len;
  }
  return len;
}

interface PrefixNode {
  next: Map<number, PrefixNode>;
  minIndex: number;
  keyOrder: number;
  key?: string;
}

function makePrefixNode(): PrefixNode {
  return { next: new Map(), minIndex: Infinity, keyOrder: -1 };
}

function addPrefix(root: PrefixNode, text: string, index: number, keyOrder = -1, key?: string): void {
  let node = root;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    let child = node.next.get(code);
    if (!child) {
      child = makePrefixNode();
      node.next.set(code, child);
    }
    node = child;
  }
  if (index < node.minIndex) node.minIndex = index;
  if (keyOrder >= 0 && (node.keyOrder < 0 || keyOrder < node.keyOrder)) {
    node.keyOrder = keyOrder;
    node.key = key;
  }
}

const CANDIDATES = [...KEYS, ...URL_PROTOCOLS, ...PEM_HEADERS.map((h) => h.toLowerCase())];
const CANDIDATE_ROOT = (() => {
  const root = makePrefixNode();
  for (const candidate of CANDIDATES) addPrefix(root, candidate, Infinity);
  for (let order = 0; order < KEYS.length; order++) addPrefix(root, KEYS[order], Infinity, order, KEYS[order]);
  return root;
})();

const PEM_MAX_LENGTH = PEM_HEADERS.reduce((max, header) => Math.max(max, header.length), 0);
const VALUE_BOUNDARY = /[\r\n&;,<>"']/;
const URL_BOUNDARY = /[\s<>"']/;
const HEADER_BOUNDARY = /[\r\n]/;
const PEM_END = /-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/;

function normalizeEscapes(value: string): string {
  return value.indexOf('%') < 0 ? value : value.replace(/%[0-9a-f]{1,2}/gi, (part) => part.toUpperCase());
}

function asciiLower(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function isAsciiKeyDelimiter(code: number): boolean {
  return code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32
    || code === 34 || code === 39 || code === 58 || code === 61;
}

function isHexAscii(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

function buildTrigger(): { pattern: RegExp; codes: Set<number> } {
  const codes = new Set<number>();
  const add = (text: string) => {
    if (!text) return;
    const code = text.charCodeAt(0);
    codes.add(code);
    if (code >= 97 && code <= 122) codes.add(code - 32);
    else if (code >= 65 && code <= 90) codes.add(code + 32);
  };
  // Escape marker for cross-chunk percent-prefix holds and percent-normalized secrets.
  add('%');
  // Derive every candidate/key/URL/PEM first character from the actual rule tables.
  for (const candidate of CANDIDATES) add(candidate);
  for (const header of PEM_HEADERS) add(header);
  return { pattern: new RegExp('[' + [...codes].map((code) => '\\u' + code.toString(16).padStart(4, '0')).join('') + ']', 'g'), codes };
}

const BASE_TRIGGER = buildTrigger();


/** Split redacted output into wire-sized UTF-8 byte chunks without cutting characters or surrogate pairs. */
export function splitOutputChunks(text: string, maxBytes = 16 * 1024): string[] {
  if (!text) return [''];
  if (/^[\x00-\x7f]*$/.test(text)) {
    if (text.length <= maxBytes) return [text];
    const pieces: string[] = [];
    for (let pos = 0; pos < text.length; pos += maxBytes) pieces.push(text.slice(pos, pos + maxBytes));
    return pieces;
  }
  const pieces: string[] = [];
  const len = text.length;
  let start = 0;
  let bytes = 0;
  let i = 0;
  while (i < len) {
    const code = text.charCodeAt(i);
    let width: number;
    let units = 1;
    if (code < 0x80) width = 1;
    else if (code < 0x800) width = 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len
      && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      width = 4;
      units = 2;
    } else width = 3;
    if (bytes + width > maxBytes) {
      pieces.push(text.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += width;
    i += units;
  }
  pieces.push(text.slice(start));
  return pieces;
}

export class SafeOutputStream {
  private readonly decoder?: TextDecoder;
  private readonly auto: boolean;
  private autoGbk?: TextDecoder;
  private autoUtf8?: TextDecoder;
  private autoCarry: Buffer = Buffer.alloc(0);
  private autoSawNonAscii = false;
  private pending = '';
  private mode: 'text' | 'value' | 'url' | 'separator' | 'header' | 'pem' = 'text';
  private separatorHeader = false;
  private valueQuote: string | undefined;
  private quoteEscape = false;
  private failed = false;
  private ended = false;
  private atStart = true;
  private readonly prefixLimit: number;
  private readonly normalizedSecrets: readonly string[];
  private readonly secretTrie = makePrefixNode();
  private readonly secretFirstCodes = new Set<number>();
  private readonly trigger: RegExp;
  private readonly triggerCodes: Set<number>;
  warning?: ShellOutputChunk['warning'];
  constructor(encoding: StreamDecodeEncoding, secrets: readonly string[], private readonly redact: (s: string) => string) {
    this.auto = encoding === 'auto';
    if (!this.auto) this.decoder = new TextDecoder(encoding === 'cp936' ? 'gbk' : encoding, { fatal: true });
    this.normalizedSecrets = secrets.map((s) => s.replace(/%[0-9a-f]{1,2}/gi, (p) => p.toUpperCase()));
    for (let index = 0; index < this.normalizedSecrets.length; index++) {
      const secret = this.normalizedSecrets[index];
      if (!secret) continue;
      addPrefix(this.secretTrie, secret, index);
      this.secretFirstCodes.add(secret.charCodeAt(0));
    }
    this.prefixLimit = Math.max(32, ...secrets.map((s) => s.length));
    this.triggerCodes = new Set(BASE_TRIGGER.codes);
    for (const code of this.secretFirstCodes) this.triggerCodes.add(code);
    const allCodes = [...this.triggerCodes].map((code) => '\\u' + code.toString(16).padStart(4, '0')).join('');
    this.trigger = new RegExp('[' + allCodes + ']', 'g');
  }
  push(bytes: Buffer): string {
    if (this.ended) throw new Error('A9_OUTPUT_AFTER_EOF');
    if (this.failed) return '';
    try { return this.consume(this.decodeChunk(bytes, false), false); }
    catch (_error) { this.failed = true; this.pending = ''; this.warning = 'A9_OUTPUT_ENCODING_ERROR'; return ''; }
  }
  finish(): string {
    if (this.ended) return '';
    this.ended = true;
    if (this.failed) return '';
    try { return this.consume(this.decodeChunk(Buffer.alloc(0), true), true); }
    catch (_error) { this.failed = true; this.pending = ''; this.warning = 'A9_OUTPUT_ENCODING_ERROR'; return ''; }
  }
  /** 实际采用的编码；`auto` 在尚未见到非 ASCII 字节时为 undefined。 */
  get detectedEncoding(): 'utf-8' | 'gbk' | undefined {
    if (!this.auto) return undefined;
    return this.autoGbk ? 'gbk' : this.autoSawNonAscii ? 'utf-8' : undefined;
  }
  private decodeChunk(bytes: Buffer, final: boolean): string {
    if (!this.auto) return final ? this.decoder!.decode() : this.decoder!.decode(bytes, { stream: true });
    if (this.autoGbk) return this.autoGbk.decode(bytes, { stream: !final });
    const data = this.autoCarry.length > 0 ? Buffer.concat([this.autoCarry, bytes]) : bytes;
    const cut = final ? data.length : completeUtf8Prefix(data);
    const complete = data.subarray(0, cut);
    try {
      if (!this.autoUtf8) this.autoUtf8 = new TextDecoder('utf-8', { fatal: true });
      const text = this.autoUtf8.decode(complete);
      this.autoCarry = Buffer.from(data.subarray(cut));
      if (!this.autoSawNonAscii && complete.some((b) => b >= 0x80)) this.autoSawNonAscii = true;
      return text;
    } catch (_notUtf8) {
      // 严格 UTF-8 失败：此前已输出的文本均为合法 UTF-8，剩余字节按 CP936 解码。
      this.autoGbk = new TextDecoder('gbk', { fatal: true });
      this.autoCarry = Buffer.alloc(0);
      return this.autoGbk.decode(data, { stream: !final });
    }
  }
  private consume(text: string, eof: boolean): string {
    if (this.atStart && text) { this.atStart = false; text = text.replace(/^\uFEFF/, ''); }
    const buf = this.pending + text;
    this.pending = '';
    const n = buf.length;
    let i = 0;
    const out: string[] = [];
    let pendingTail: string | undefined;
    const append = (value: string) => { if (value) out.push(value); };
    while (i < n) {
      if (this.mode === 'pem') {
        const rest = buf.slice(i);
        const end = PEM_END.exec(rest);
        if (!end) {
          pendingTail = eof ? '' : rest.slice(-64);
          i = n;
          break;
        }
        i += end.index + end[0].length;
        this.mode = 'text';
        continue;
      }
      if (buf.charCodeAt(i) === 45) {
        const pem = PEM_HEADERS.find((header) => buf.startsWith(header, i));
        if (pem) {
          append(MARK);
          i += pem.length;
          this.mode = 'pem';
          continue;
        }
        if (!eof && n - i < PEM_MAX_LENGTH) {
          const rest = buf.slice(i);
          if (PEM_HEADERS.some((header) => header.startsWith(rest))) break;
        }
      }
      if (this.mode === 'value' || this.mode === 'url' || this.mode === 'header') {
        let boundary = -1;
        if (this.mode === 'value' && this.valueQuote) {
          const quote = this.valueQuote;
          for (let k = i; k < n; k++) {
            const c = buf[k];
            if (this.quoteEscape) { this.quoteEscape = false; continue; }
            if (c === '\\') { this.quoteEscape = true; continue; }
            if (c === quote) { boundary = k; break; }
          }
        } else {
          const rest = buf.slice(i);
          const pattern = this.mode === 'header' ? HEADER_BOUNDARY : this.mode === 'url' ? URL_BOUNDARY : VALUE_BOUNDARY;
          const found = rest.search(pattern);
          if (found >= 0) boundary = i + found;
        }
        if (boundary < 0) { i = n; break; }
        i = boundary;
        this.mode = 'text';
        continue;
      }
      if (this.mode === 'separator') {
        const rest = buf.slice(i);
        const m = /^[\s"':=]+/.exec(rest);
        if (m) {
          for (const c of m[0]) {
            if (c === ':' || c === '=') this.valueQuote = undefined;
            if (c === '"' || c === "'") this.valueQuote = c;
          }
          append(m[0]);
          i += m[0].length;
          if (i >= n) break;
        }
        this.mode = this.separatorHeader ? 'header' : 'value';
        append(MARK);
        continue;
      }
      if (this.mode === 'text' && !this.triggerCodes.has(buf.charCodeAt(i))) {
        this.trigger.lastIndex = i;
        const match = this.trigger.exec(buf);
        const next = match ? match.index : n;
        if (next > i) {
          append(buf.slice(i, next));
          i = next;
          if (i >= n) break;
          continue;
        }
      }

      const first = buf.charCodeAt(i);
      let normalized: string | undefined;
      let secretPrefix = false;
      if (this.secretFirstCodes.has(first)) {
        normalized = normalizeEscapes(buf.slice(i, Math.min(n, i + this.prefixLimit)));
        let node: PrefixNode | undefined = this.secretTrie;
        let matched = Infinity;
        let pathComplete = true;
        for (let k = 0; k < normalized.length; k++) {
          const nextNode: PrefixNode | undefined = node?.next.get(normalized.charCodeAt(k));
          if (!nextNode) { pathComplete = false; break; }
          node = nextNode;
          if (nextNode.minIndex < matched) matched = nextNode.minIndex;
        }
        if (matched !== Infinity) {
          const secret = this.normalizedSecrets[matched];
          append(MARK);
          i += secret.length;
          continue;
        }
        secretPrefix = pathComplete;
      }

      let keyFound: string | undefined;
      let candidatePrefix = false;
      let lowerLength = Math.min(32, n - i);
      let fallbackLower: string | undefined;
      if (first < 128) {
        let node: PrefixNode | undefined = CANDIDATE_ROOT;
        let keyOrder = Infinity;
        let matchedKey: string | undefined;
        let allConsumed = true;
        const limit = Math.min(32, n - i);
        for (let k = 0; k < limit; k++) {
          const code = buf.charCodeAt(i + k);
          if (code >= 128) { fallbackLower = buf.slice(i, Math.min(n, i + 32)).toLowerCase(); break; }
          const child: PrefixNode | undefined = node?.next.get(asciiLower(code));
          if (!child) { node = undefined; allConsumed = false; break; }
          node = child;
          if (child.keyOrder >= 0 && child.key !== undefined) {
            const keyLength = child.key.length;
            let matches = limit === keyLength;
            if (!matches && limit > keyLength) {
              const delimiterCode = buf.charCodeAt(i + keyLength);
              if (delimiterCode >= 128) {
                fallbackLower = buf.slice(i, Math.min(n, i + 32)).toLowerCase();
                break;
              }
              matches = isAsciiKeyDelimiter(delimiterCode);
            }
            if (matches && child.keyOrder < keyOrder) {
              keyOrder = child.keyOrder;
              matchedKey = child.key;
            }
          }
        }
        if (fallbackLower === undefined) {
          keyFound = matchedKey;
          candidatePrefix = node !== undefined && allConsumed;
        }
      } else {
        // Non-ASCII leading code unit can never begin a key/URL/PEM candidate (all ASCII),
        // and cannot lower-case to ASCII (verified against Unicode simple mapping).
        candidatePrefix = false;
      }
      if (fallbackLower !== undefined) {
        lowerLength = fallbackLower.length;
        keyFound = KEYS.find((key) => fallbackLower!.startsWith(key)
          && (fallbackLower!.length === key.length || /[\s"':=]/.test(fallbackLower![key.length])));
        candidatePrefix = CANDIDATES.some((candidate) => candidate.startsWith(fallbackLower!));
      }
      if (keyFound !== undefined) {
        if (!eof && lowerLength === keyFound.length) break;
        append(buf.slice(i, i + keyFound.length));
        i += keyFound.length;
        this.separatorHeader = keyFound === 'authorization';
        this.valueQuote = undefined;
        this.quoteEscape = false;
        this.mode = 'separator';
        continue;
      }

      let isUrl = false;
      if ((first === 104 || first === 72) && n - i >= 7) {
        const checkLength = Math.min(8, n - i);
        let nonAscii = false;
        for (let k = 0; k < checkLength; k++) {
          if (buf.charCodeAt(i + k) >= 128) { nonAscii = true; break; }
        }
        if (nonAscii) {
          isUrl = /^https?:\/\//i.test(buf.slice(i, i + checkLength));
        } else {
          const c1 = asciiLower(buf.charCodeAt(i + 1));
          const c2 = asciiLower(buf.charCodeAt(i + 2));
          const c3 = asciiLower(buf.charCodeAt(i + 3));
          if (c1 === 116 && c2 === 116 && c3 === 112) {
            const c4 = asciiLower(buf.charCodeAt(i + 4));
            let slash = -1;
            if (c4 === 115) {
              if (n - i >= 8) slash = i + 5;
            } else {
              slash = i + 4;
            }
            if (slash >= 0 && buf.charCodeAt(slash) === 58 && buf.charCodeAt(slash + 1) === 47
              && buf.charCodeAt(slash + 2) === 47) isUrl = true;
          }
        }
      }
      if (isUrl) {
        append(MARK);
        this.mode = 'url';
        continue;
      }

      const percentHold = first === 37 && (n - i === 1 || (n - i === 2 && isHexAscii(buf.charCodeAt(i + 1))));
      if (!eof) {
        if (secretPrefix || candidatePrefix || percentHold) break;
      } else if (secretPrefix || candidatePrefix) {
        append(MARK);
        i = n;
        break;
      }
      append(buf[i]);
      i += 1;
    }
    const remaining = pendingTail !== undefined ? pendingTail : (i < n ? buf.slice(i) : '');
    if (Buffer.byteLength(remaining) >= BOUND) {
      this.pending = '';
      this.mode = 'value';
      this.warning = 'redaction_boundary';
      append(MARK);
    } else if (remaining) {
      this.pending = remaining;
    }
    return this.redact(out.join(''));
  }
}
