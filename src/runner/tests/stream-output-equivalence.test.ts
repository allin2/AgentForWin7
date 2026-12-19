import { TextDecoder } from 'util';
import { SafeOutputStream, secretVariants } from '../src/stream-output';

/**
 * Independent pre-optimization reference oracle (verbatim logic of the former
 * SafeOutputStream) used only for differential fuzz verification.
 */
class ReferenceSafeOutputStream {
  private readonly decoder?: TextDecoder;
  private readonly auto: boolean;
  private autoGbk?: TextDecoder;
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
  warning?: 'redaction_boundary' | 'A9_OUTPUT_ENCODING_ERROR';
  constructor(encoding: 'utf-8' | 'cp936' | 'utf-16le' | 'auto', secrets: readonly string[], private readonly redact: (s: string) => string) {
    this.auto = encoding === 'auto';
    if (!this.auto) this.decoder = new TextDecoder(encoding === 'cp936' ? 'gbk' : encoding, { fatal: true });
    this.normalizedSecrets = secrets.map((s) => s.replace(/%[0-9a-f]{1,2}/gi, (p) => p.toUpperCase()));
    this.prefixLimit = Math.max(32, ...secrets.map((s) => s.length));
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
  get detectedEncoding(): 'utf-8' | 'gbk' | undefined {
    if (!this.auto) return undefined;
    return this.autoGbk ? 'gbk' : this.autoSawNonAscii ? 'utf-8' : undefined;
  }
  private decodeChunk(bytes: Buffer, final: boolean): string {
    if (!this.auto) return final ? this.decoder!.decode() : this.decoder!.decode(bytes, { stream: true });
    if (this.autoGbk) return this.autoGbk.decode(bytes, { stream: !final });
    const data = this.autoCarry.length > 0 ? Buffer.concat([this.autoCarry, bytes]) : bytes;
    const cut = final ? data.length : (() => {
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
    })();
    const complete = data.subarray(0, cut);
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(complete);
      this.autoCarry = Buffer.from(data.subarray(cut));
      if (!this.autoSawNonAscii && complete.some((b) => b >= 0x80)) this.autoSawNonAscii = true;
      return text;
    } catch (_notUtf8) {
      this.autoGbk = new TextDecoder('gbk', { fatal: true });
      this.autoCarry = Buffer.alloc(0);
      return this.autoGbk.decode(data, { stream: !final });
    }
  }
  private consume(text: string, eof: boolean): string {
    if (this.atStart && text) { this.atStart = false; text = text.replace(/^\uFEFF/, ''); }
    this.pending += text;
    let out = '';
    while (this.pending) {
      if (this.mode === 'pem') {
        const end = /-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.exec(this.pending);
        if (!end) { this.pending = eof ? '' : this.pending.slice(-64); break; }
        this.pending = this.pending.slice(end.index + end[0].length); this.mode = 'text'; continue;
      }
      const pem = ['', 'RSA ', 'EC ', 'OPENSSH '].map((kind) => '-----BEGIN ' + kind + 'PRIVATE KEY-----').find((h) => this.pending.startsWith(h));
      if (pem) { out += '***redacted***'; this.pending = this.pending.slice(pem.length); this.mode = 'pem'; continue; }
      if (!eof && ['', 'RSA ', 'EC ', 'OPENSSH '].map((kind) => '-----BEGIN ' + kind + 'PRIVATE KEY-----').some((h) => h.startsWith(this.pending))) break;
      if (this.mode === 'value' || this.mode === 'url' || this.mode === 'header') {
        let boundary: number;
        if (this.mode === 'value' && this.valueQuote) {
          boundary = -1;
          for (let i = 0; i < this.pending.length; i++) {
            const c = this.pending[i];
            if (this.quoteEscape) { this.quoteEscape = false; continue; }
            if (c === '\\') { this.quoteEscape = true; continue; }
            if (c === this.valueQuote) { boundary = i; break; }
          }
        } else {
          boundary = this.pending.search(this.mode === 'header' ? /[\r\n]/ : this.mode === 'url' ? /[\s<>"']/ : /[\r\n&;,<>"']/);
        }
        if (boundary < 0) { this.pending = ''; break; }
        this.pending = this.pending.slice(boundary);
        this.mode = 'text';
        continue;
      }
      if (this.mode === 'separator') {
        const m = this.pending.match(/^[\s"':=]+/);
        if (m) {
          for (const c of m[0]) {
            if (c === ':' || c === '=') this.valueQuote = undefined;
            if (c === '"' || c === "'") this.valueQuote = c;
          }
          out += m[0]; this.pending = this.pending.slice(m[0].length);
          if (!this.pending) break;
        }
        this.mode = this.separatorHeader ? 'header' : 'value'; out += '***redacted***'; continue;
      }
      const normalizeEscapes = (s: string) => s.replace(/%[0-9a-f]{1,2}/gi, (part) => part.toUpperCase());
      const normalized = normalizeEscapes(this.pending.slice(0, this.prefixLimit));
      const secret = this.normalizedSecrets.find((s) => normalized.startsWith(s));
      if (secret) { out += '***redacted***'; this.pending = this.pending.slice(secret.length); continue; }
      const KEYS = ['authorization', 'bearer', 'api_key', 'apikey', 'api-key', 'access_token', 'access-token',
        'token', 'password', 'passwd', 'secret', 'credential', 'client_secret', 'private_key'];
      const lower = this.pending.slice(0, 32).toLowerCase();
      const key = KEYS.find((k) => lower.startsWith(k) && (lower.length === k.length || /[\s"':=]/.test(lower[k.length])));
      if (key) {
        if (!eof && lower.length === key.length) break;
        out += this.pending.slice(0, key.length); this.pending = this.pending.slice(key.length); this.separatorHeader = key === 'authorization'; this.valueQuote = undefined; this.quoteEscape = false; this.mode = 'separator'; continue;
      }
      if (/^https?:\/\//i.test(this.pending)) {
        out += '***redacted***'; this.mode = 'url'; continue;
      }
      const candidates = [...KEYS, 'http://', 'https://', ...['', 'RSA ', 'EC ', 'OPENSSH '].map((kind) => ('-----BEGIN ' + kind + 'PRIVATE KEY-----').toLowerCase())];
      if (!eof && (this.normalizedSecrets.some((s) => s.startsWith(normalized)) || candidates.some((s) => s.startsWith(lower)) || /^%(?:[0-9a-f]?)$/i.test(this.pending))) break;
      if (eof && (this.normalizedSecrets.some((s) => s.startsWith(normalized)) || candidates.some((s) => s.startsWith(lower)))) { out += '***redacted***'; this.pending = ''; break; }
      out += this.pending[0]; this.pending = this.pending.slice(1);
    }
    if (Buffer.byteLength(this.pending) >= 64 * 1024) { this.pending = ''; this.mode = 'value'; this.warning = 'redaction_boundary'; out += '***redacted***'; }
    return this.redact(out);
  }
}

function mulberry32(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FRAGMENTS = [
  'plain', 'alpha', 'beta', 'x', ' ', '  ', '\t', '\n', '\r\n', '0', '42', '_', '-', '/', ':', '=', '&', ';', ',', '<', '>',
  '"', "'", '\\', '\\"', "\\'", '"quoted value"', "'single value'",
  'api_key', 'api-key', 'apikey', 'authorization', 'Authorization', 'bearer', 'Bearer ', 'access_token', 'access-token',
  'token', 'password', 'passwd', 'secret', 'credential', 'client_secret', 'private_key',
  'api_key=', 'password: ', 'secret =', 'Authorization: Bearer ', 'token="a b"', 'password="a \\"b\\" c"\n',
  'https://user:pass@example.test/path?token=abc', 'http://host/x', 'HTTPS://HOST/X', 'http', 'https://',
  '-----BEGIN PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----', '-----BEGIN EC PRIVATE KEY-----',
  '-----BEGIN OPENSSH PRIVATE KEY-----', '-----END PRIVATE KEY-----', '-----END RSA PRIVATE KEY-----',
  '-----END EC PRIVATE KEY-----', '-----END OPENSSH PRIVATE KEY-----', '-----BEGIN ', '-----BE', '-----BEGIN OPENSSH ',
  '%', '%4', '%41', '%e4', '%E4', '%2f', '%2F', '%20', '%2520', '%zz', '%%',
  '中文', '秘密', '😀', '\uFEFF', '\u0000', '\ud800', '\udc00', '.', '\nvalue\n',
];

function gbkBytes(text: string): Buffer {
  const out: number[] = [];
  const table: Record<string, number[]> = { 中: [0xd6, 0xd0], 文: [0xce, 0xc4], 秘: [0xc3, 0xd8], 密: [0xc3, 0xdc] };
  for (const ch of text) {
    if (ch.charCodeAt(0) < 0x80) out.push(ch.charCodeAt(0));
    else if (table[ch]) out.push(...table[ch]);
    else out.push(0x3f);
  }
  return Buffer.from(out);
}

function encodeFuzz(rnd: () => number, encoding: 'utf-8' | 'cp936' | 'utf-16le' | 'auto', text: string): Buffer {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8');
  if (encoding === 'utf-16le') return Buffer.from(text, 'utf16le');
  if (encoding === 'cp936') return gbkBytes(text);
  const choice = rnd();
  if (choice < 0.55) return Buffer.from(text, 'utf8');
  if (choice < 0.8) return gbkBytes(text);
  return Buffer.concat([Buffer.from(text.slice(0, Math.floor(text.length / 2)), 'utf8'), Buffer.from([0xff, 0xd6, 0x00, 0x80])]);
}

function chunkPlan(rnd: () => number, length: number): number[] {
  const mode = rnd();
  if (mode < 0.12 && length <= 1024) return Array(length).fill(1);
  if (mode < 0.3) return [length];
  if (mode < 0.45) return [Math.min(length, Math.floor(rnd() * 7))];
  const sizes: number[] = [];
  let left = length;
  const max = mode < 0.7 ? 17 : mode < 0.88 ? 128 : 4096;
  while (left > 0) {
    if (rnd() < 0.1) sizes.push(0);
    const size = Math.min(left, 1 + Math.floor(rnd() * max));
    sizes.push(size);
    left -= size;
  }
  if (sizes.length === 0) sizes.push(0);
  return sizes;
}

const SECRET_POOL = ['sentinel-秘密-abc123', 'token-value-42', '中文密钥', 'a%41b', '😀secret'];
const variantCache = new Map<string, string[]>();
function variantsFor(secrets: string[]): string[] {
  const key = secrets.join('\u0001');
  let value = variantCache.get(key);
  if (!value) { value = secretVariants(secrets); variantCache.set(key, value); }
  return value;
}

describe('SafeOutputStream optimization equivalence', () => {
  it('matches the pre-optimization reference across 5,000 differential fuzz cases', () => {
    const rnd = mulberry32(0x5eed1234);
    for (let caseIndex = 0; caseIndex < 5000; caseIndex++) {
      const secretCount = Math.floor(rnd() * 4);
      const secrets: string[] = [];
      for (let i = 0; i < secretCount; i++) {
        const candidate = SECRET_POOL[Math.floor(rnd() * SECRET_POOL.length)];
        if (!secrets.includes(candidate)) secrets.push(candidate);
      }
      const variants = variantsFor(secrets);
      const encodings = ['utf-8', 'cp936', 'utf-16le', 'auto'] as const;
      const encoding = encodings[Math.floor(rnd() * encodings.length)];
      const fragmentCount = Math.floor(rnd() * 24);
      const parts: string[] = [];
      for (let i = 0; i < fragmentCount; i++) {
        if (variants.length > 0 && rnd() < 0.2) {
          let chosen = variants[Math.floor(rnd() * variants.length)];
          if (rnd() < 0.3) chosen = chosen.slice(0, Math.floor(rnd() * (chosen.length + 1)));
          parts.push(chosen);
        } else {
          parts.push(FRAGMENTS[Math.floor(rnd() * FRAGMENTS.length)]);
        }
      }
      const text = parts.join('');
      const bytes = encodeFuzz(rnd, encoding, text);
      const plan = chunkPlan(rnd, bytes.length);
      const redact = rnd() < 0.1 ? (s: string) => s.replace(/redacted/g, 'X') : (s: string) => s;
      const reference = new ReferenceSafeOutputStream(encoding, variants, redact);
      const candidate = new SafeOutputStream(encoding, variants, redact);
      let expected = '';
      let actual = '';
      let offset = 0;
      try {
        for (const size of plan) {
          const chunk = bytes.subarray(offset, offset + size);
          offset += size;
          const referencePart = reference.push(chunk);
          const candidatePart = candidate.push(chunk);
          expected += referencePart;
          actual += candidatePart;
          if (referencePart !== candidatePart) {
            throw new Error(`push output mismatch case=${caseIndex} offset=${offset} size=${size} encoding=${encoding} ref=${JSON.stringify(referencePart)} opt=${JSON.stringify(candidatePart)}`);
          }
        }
        if (offset < bytes.length) {
          const tail = bytes.subarray(offset);
          expected += reference.push(tail);
          actual += candidate.push(tail);
        }
        expected += reference.finish();
        actual += candidate.finish();
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('push output mismatch')) throw error;
        expected += reference.finish();
        actual += candidate.finish();
      }
      if (expected !== actual || reference.warning !== candidate.warning
        || reference.detectedEncoding !== candidate.detectedEncoding) {
        throw new Error(`fuzz mismatch case=${caseIndex} encoding=${encoding} bytes=${bytes.length} secrets=${JSON.stringify(secrets)}\n`
          + `text=${JSON.stringify(text)}\nref=${JSON.stringify(expected)} warning=${reference.warning} enc=${reference.detectedEncoding}\n`
          + `opt=${JSON.stringify(actual)} warning=${candidate.warning} enc=${candidate.detectedEncoding}`);
      }
    }
  }, 120_000);

  it('matches for 64 KB redaction boundary and 1 MB chunked output', () => {
    const hugeSecret = 'a'.repeat(100_000);
    const prefix = Buffer.from('a'.repeat(70_000));
    const refBoundary = new ReferenceSafeOutputStream('utf-8', [hugeSecret], (s) => s);
    const optBoundary = new SafeOutputStream('utf-8', [hugeSecret], (s) => s);
    const refOut = refBoundary.push(prefix) + refBoundary.finish();
    const optOut = optBoundary.push(prefix) + optBoundary.finish();
    expect(optBoundary.warning).toBe('redaction_boundary');
    expect(optBoundary.warning).toBe(refBoundary.warning);
    expect(optOut).toBe(refOut);

    const secret = 'sentinel-秘密-abc123';
    const MB = 1024 * 1024;
    const raw = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz \n'.repeat(Math.ceil(MB / 65)).slice(0, MB);
    const text = raw.slice(0, 1000) + secret + raw.slice(1000, 500_000) + secret + raw.slice(500_000);
    const bytes = Buffer.from(text, 'utf8');
    const variants = secretVariants([secret]);
    const ref = new ReferenceSafeOutputStream('utf-8', variants, (s) => s);
    const opt = new SafeOutputStream('utf-8', variants, (s) => s);
    let refAll = '';
    let optAll = '';
    for (let at = 0; at < bytes.length; at += 16 * 1024) {
      const chunk = bytes.subarray(at, at + 16 * 1024);
      refAll += ref.push(chunk);
      optAll += opt.push(chunk);
    }
    refAll += ref.finish();
    optAll += opt.finish();
    expect(optAll).toBe(refAll);
    expect(opt.warning).toBe(ref.warning);
    expect(opt.detectedEncoding).toBe(ref.detectedEncoding);
    expect(optAll).not.toContain(secret);
  }, 60_000);

  it('matches across 35-byte OPENSSH armor boundaries and mixed-case percent cross-chunk escapes', () => {
    const secret = '中文 secret';
    const escaped = encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (v, i) => (i % 2 ? v.toLowerCase() : v));
    const text = `before -----BEGIN OPENSSH PRIVATE KEY-----\nbody\n-----END OPENSSH PRIVATE KEY----- ${escaped} after`;
    const bytes = Buffer.from(text, 'utf8');
    const variants = secretVariants([secret]);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const ref = new ReferenceSafeOutputStream('utf-8', variants, (s) => s);
      const opt = new SafeOutputStream('utf-8', variants, (s) => s);
      const expected = ref.push(bytes.subarray(0, cut)) + ref.push(bytes.subarray(cut)) + ref.finish();
      const actual = opt.push(bytes.subarray(0, cut)) + opt.push(bytes.subarray(cut)) + opt.finish();
      expect(actual).toBe(expected);
      expect(opt.warning).toBe(ref.warning);
    }
  });
});
