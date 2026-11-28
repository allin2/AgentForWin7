'use strict';

const net = require('net');
const tls = require('tls');
const { once } = require('events');
const fs = require('fs');
const readline = require('readline');
const { Writable } = require('stream');

const MAX_REPLY_BYTES = 128 * 1024;
const MAX_LINE_BYTES = 16 * 1024;
const MAX_SAMPLE_BYTES = 4096;

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function configOf({ host, mode, authenticate = false, uid }) {
  if (typeof host !== 'string' || host.length > 253 || net.isIP(host)
      || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(host)
      || !['imaps', 'starttls'].includes(mode) || typeof authenticate !== 'boolean'
      || (uid !== undefined && (!authenticate || !Number.isInteger(uid) || uid < 1 || uid > 0xffffffff))) {
    throw fail('IMAP_CONFIG_INVALID');
  }
  return { host: host.toLowerCase(), mode, port: mode === 'imaps' ? 993 : 143, authenticate, uid };
}

class Reader {
  constructor(socket, budget) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.eof = false;
    this.onData = data => {
      budget.bytes += data.length;
      if (budget.bytes > MAX_REPLY_BYTES) return this.stop(fail('IMAP_REPLY_LIMIT'));
      this.buffer = Buffer.concat([this.buffer, data]);
      this.wake?.();
    };
    this.onError = () => this.stop(fail('IMAP_CONNECTION_CLOSED'));
    this.onEnd = () => {
      this.eof = true;
      this.wake?.();
    };
    this.onClose = hadError => {
      if (hadError) this.stop(fail('IMAP_CONNECTION_CLOSED'));
      else this.onEnd();
    };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('end', this.onEnd);
    socket.on('close', this.onClose);
  }

  stop(error) {
    this.error ??= error;
    this.wake?.();
  }

  async take(count) {
    while (true) {
      if (this.error) throw this.error;
      let length = count;
      if (count === undefined) {
        const end = this.buffer.indexOf('\r\n');
        if ((end < 0 ? this.buffer.length : end) > MAX_LINE_BYTES) throw fail('IMAP_REPLY_LIMIT');
        if (end >= 0) length = end + 2;
      }
      if (length !== undefined && this.buffer.length >= length) {
        const value = this.buffer.subarray(0, length);
        this.buffer = this.buffer.subarray(length);
        return value;
      }
      if (this.eof) throw fail('IMAP_CONNECTION_CLOSED');
      await new Promise(resolve => { this.wake = resolve; });
      this.wake = undefined;
    }
  }

  async line() {
    const line = await this.take();
    return line.toString('latin1', 0, line.length - 2);
  }

  detach() {
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('end', this.onEnd);
    this.socket.off('close', this.onClose);
  }
}

function verifyUidValidity(lines, expected) {
  const values = lines.map(({ text }) => /^\* OK \[UIDVALIDITY ([1-9]\d{0,9})\](?: |$)/i.exec(text))
    .filter(Boolean).map(match => Number(match[1]));
  if (values.some(value => value > 0xffffffff || value !== (expected ?? values[0]))) throw fail('IMAP_UIDVALIDITY_CHANGED');
  if (expected === undefined && !values.length) throw fail('IMAP_UIDVALIDITY_UNPROVEN');
  return expected ?? values[0];
}

function fetchRecord(lines) {
  const fetches = lines.filter(line => /^\* [1-9]\d* FETCH /i.test(line.text));
  if (fetches.length !== 1) throw fail('IMAP_FETCH_UNPROVEN');
  const { text, literalBytes } = fetches[0];
  const record = /^\* [1-9]\d* FETCH \((.*)\)$/i.exec(text);
  if (!record) throw fail('IMAP_FETCH_UNPROVEN');
  const fields = new Map();
  const field = /(?:^| )(?:(UID|RFC822\.SIZE) ([0-9]+)|(FLAGS) \(([^()]*)\)|(BODY\[\]<0>) <literal>)/igy;
  while (field.lastIndex < record[1].length) {
    const match = field.exec(record[1]);
    if (!match) throw fail('IMAP_FETCH_UNPROVEN');
    const key = (match[1] || match[3] || match[5]).toUpperCase();
    if (fields.has(key)) throw fail('IMAP_FETCH_UNPROVEN');
    fields.set(key, match[1] ? Number(match[2]) : match[3] ? match[4] : literalBytes);
  }
  return fields;
}

function flagsAtUid(lines, uid, requireSize) {
  const fields = fetchRecord(lines);
  const flags = fields.get('FLAGS');
  const size = fields.get('RFC822.SIZE');
  if (fields.get('UID') !== uid || typeof flags !== 'string' || fields.size !== (requireSize ? 3 : 2)
      || (requireSize && !Number.isSafeInteger(size))) throw fail('IMAP_FETCH_UNPROVEN');
  return { seen: flags.split(' ').some(flag => flag.toUpperCase() === '\\SEEN'), size };
}

function loginArgument(value) {
  if (typeof value !== 'string' || !/^[\x20-\x7e]{1,256}$/.test(value)) throw fail('IMAP_CREDENTIAL_FORMAT');
  return '"' + value.replace(/["\\]/g, '\\$&') + '"';
}

// Production uses the only two approved entry ports. Tests inject transports at this boundary.
const network = {
  tcp: ({ host, port }) => net.connect({ host, port }),
  tls: ({ host, port, socket, ca }) => tls.connect({
    ...(socket ? { socket } : { host, port }),
    servername: host,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ...(ca ? { ca: [...tls.rootCertificates, ca] } : {}),
  }),
};

async function probeImap(options, { transport = network, deadlineMs = 30_000 } = {}) {
  const config = configOf(options);
  const { signal, credentials, ca } = options;
  if (signal?.aborted) throw fail('IMAP_CANCELLED');
  if (config.authenticate && !credentials) throw fail('IMAP_CREDENTIAL_REQUIRED');

  const budget = { bytes: 0 };
  const sockets = [];
  let reader;
  let stage = 'TCP';
  let interruption;
  let seq = 0;
  const stop = code => {
    interruption ??= fail(code);
    reader?.stop(interruption);
    for (const socket of sockets) socket.destroy();
  };
  const abort = () => stop('IMAP_CANCELLED');
  const deadline = setTimeout(() => stop('IMAP_TIMEOUT'), deadlineMs);
  signal?.addEventListener('abort', abort, { once: true });

  async function connect(encrypted, socket) {
    if (interruption) throw interruption;
    stage = encrypted ? 'TLS' : 'TCP';
    const conn = encrypted ? transport.tls({ ...config, socket, ca }) : transport.tcp(config);
    sockets.push(conn);
    // Keep a listener across connection, reader changes, and asynchronous close.
    conn.on('error', () => {});
    await Promise.race([
      once(conn, encrypted ? 'secureConnect' : 'connect'),
      once(conn, 'close').then(() => { throw fail(encrypted ? 'IMAP_TLS_FAILED' : 'IMAP_TCP_FAILED'); }),
    ]);
    if (interruption) throw interruption;
    if (encrypted && conn.authorized !== true) throw fail('IMAP_TLS_FAILED');
    reader = new Reader(conn, budget);
    return conn;
  }

  async function command(value, { continuation, fetchBody = false, logout = false } = {}) {
    const tag = 'A' + String(++seq).padStart(3, '0');
    reader.socket.write(tag + ' ' + value + '\r\n');
    const lines = [];
    let continued = false;
    while (true) {
      let text = await reader.line();
      if (text.startsWith(tag + ' ')) {
        if (!new RegExp('^' + tag + ' OK(?: |$)', 'i').test(text) || (continuation && !continued)) {
          throw fail('IMAP_' + stage + '_REJECTED');
        }
        return { lines, text };
      }
      if (/^\+(?: |$)/.test(text)) {
        if (!continuation || continued) throw fail('IMAP_PROTOCOL_INVALID');
        continued = true;
        reader.socket.write(continuation + '\r\n');
        continue;
      }
      if (!text.startsWith('* ') || (/^\* BYE(?: |$)/i.test(text) && !logout)) throw fail('IMAP_PROTOCOL_INVALID');
      const literal = /~?\{([0-9]+)\+?\}$/.exec(text);
      let literalBytes;
      if (literal) {
        literalBytes = Number(literal[1]);
        if (!fetchBody || literalBytes > MAX_SAMPLE_BYTES) throw fail('IMAP_LITERAL_LIMIT');
        if (!/^\* [1-9]\d* FETCH \(.*BODY\[\]<0> \{\d+\}$/i.test(text)) throw fail('IMAP_FETCH_UNPROVEN');
        await reader.take(literalBytes);
        text = text.slice(0, literal.index) + '<literal>' + await reader.line();
      }
      if (lines.length >= 1024) throw fail('IMAP_REPLY_LIMIT');
      lines.push({ text, literalBytes });
    }
  }

  try {
    let socket = await connect(config.mode === 'imaps');
    stage = 'GREETING';
    if (!/^\* OK(?: |$)/i.test(await reader.line())) throw fail('IMAP_GREETING_REJECTED');
    if (config.mode === 'starttls') {
      stage = 'STARTTLS';
      await command('STARTTLS');
      if (reader.buffer.length || reader.error) throw fail('IMAP_STARTTLS_BOUNDARY');
      if (reader.eof) throw fail('IMAP_CONNECTION_CLOSED');
      socket.pause();
      reader.detach();
      socket = await connect(true, socket);
    }

    stage = 'CAPABILITY';
    const caps = (await command('CAPABILITY')).lines.filter(({ text }) => /^\* CAPABILITY /i.test(text));
    if (caps.length !== 1) throw fail('IMAP_CAPABILITY_UNPROVEN');
    const capabilities = new Set(caps[0].text.toUpperCase().slice(13).split(' '));
    if (!capabilities.has('IMAP4REV1') && !capabilities.has('IMAP4REV2')) throw fail('IMAP_CAPABILITY_UNPROVEN');
    const authMethods = ['PLAIN', 'OAUTHBEARER', 'XOAUTH2', 'GSSAPI'].filter(method => capabilities.has('AUTH=' + method));
    if (!capabilities.has('LOGINDISABLED')) authMethods.push('LOGIN');
    const report = { schemaVersion: 1, mode: config.mode, port: config.port,
      tlsProtocol: socket.getProtocol(), authMethods, authenticated: false, readOnlyFetch: 'NOT_PERFORMED', sampleBytes: 0 };

    if (config.authenticate) {
      stage = 'AUTH';
      const { user, password } = credentials;
      if (capabilities.has('AUTH=PLAIN')) {
        if ([user, password].some(value => typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value)
            || Buffer.byteLength(value, 'utf8') > 512)) throw fail('IMAP_CREDENTIAL_FORMAT');
        const payload = Buffer.from('\0' + user + '\0' + password, 'utf8');
        try {
          await command('AUTHENTICATE PLAIN', { continuation: payload.toString('base64') });
        } finally {
          payload.fill(0);
        }
      } else if (authMethods.includes('LOGIN')) {
        await command('LOGIN ' + loginArgument(user) + ' ' + loginArgument(password));
      } else {
        throw fail('IMAP_AUTH_METHOD_UNSUPPORTED');
      }
      report.authenticated = true;
    }

    if (config.uid !== undefined) {
      stage = 'EXAMINE';
      const exam = await command('EXAMINE INBOX');
      if (!/^A\d+ OK \[READ-ONLY\](?: |$)/i.test(exam.text)
          || exam.lines.some(({ text }) => /^\* OK \[READ-WRITE\](?: |$)/i.test(text))) throw fail('IMAP_READ_ONLY_UNPROVEN');
      const uidValidity = verifyUidValidity(exam.lines);
      stage = 'FETCH';
      const read = async (fields, opts) => {
        const { lines } = await command('UID FETCH ' + config.uid + ' (' + fields + ')', opts);
        verifyUidValidity(lines, uidValidity);
        return lines;
      };
      const before = flagsAtUid(await read('UID FLAGS RFC822.SIZE'), config.uid, true);
      if (before.seen) throw fail('IMAP_FIXTURE_ALREADY_SEEN');
      if (before.size < 1 || before.size > MAX_SAMPLE_BYTES) throw fail('IMAP_FIXTURE_SIZE_LIMIT');
      const body = fetchRecord(await read('UID BODY.PEEK[]<0.' + MAX_SAMPLE_BYTES + '>', { fetchBody: true }));
      if (body.size !== 2 || body.get('UID') !== config.uid || body.get('BODY[]<0>') !== before.size) throw fail('IMAP_FETCH_UNPROVEN');
      const after = flagsAtUid(await read('UID FLAGS'), config.uid, false);
      if (after.seen !== before.seen) throw fail('IMAP_SEEN_CHANGED');
      report.readOnlyFetch = 'PASS';
      report.sampleBytes = before.size;
    }

    stage = 'LOGOUT';
    await command('LOGOUT', { logout: true });
    return report;
  } catch (error) {
    if (interruption) throw interruption;
    if (/^IMAP_[A-Z_]+$/.test(error.code || '')) throw error;
    throw fail('IMAP_' + stage + '_FAILED');
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', abort);
    reader?.detach();
    for (const socket of sockets.reverse()) socket.destroy();
  }
}

function parseArgs(args) {
  const options = {};
  for (const arg of args) {
    const match = /^--(host|mode|uid|ca)=(.+)$/.exec(arg);
    const key = match?.[1] || (arg === '--authenticate' ? 'authenticate' : '');
    if (!key || Object.hasOwn(options, key)) throw fail('IMAP_CONFIG_INVALID');
    options[key] = key === 'authenticate' ? true : match[2];
  }
  if (options.uid !== undefined) {
    if (!/^[1-9]\d{0,9}$/.test(options.uid)) throw fail('IMAP_CONFIG_INVALID');
    options.uid = Number(options.uid);
  }
  configOf(options);
  return options;
}

async function readCredentials() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw fail('IMAP_TERMINAL_REQUIRED');
  const hidden = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const terminal = readline.createInterface({ input: process.stdin, output: hidden, terminal: true, historySize: 0 });
  const question = text => new Promise((resolve, reject) => {
    process.stderr.write(text);
    const closed = () => reject(fail('IMAP_CANCELLED'));
    terminal.once('close', closed);
    terminal.question('', value => {
      terminal.off('close', closed);
      process.stderr.write('\n');
      resolve(value);
    });
  });
  terminal.once('SIGINT', () => terminal.close());
  try {
    return { user: await question('IMAP probe account (hidden): '), password: await question('Dedicated IMAP secret (hidden): ') };
  } finally {
    terminal.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.ca) {
    // Trust anchors are public and operator-provided. Never use this channel for credentials.
    const fd = fs.openSync(options.ca, 'r');
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size < 1 || stat.size > 64 * 1024) throw fail('IMAP_CA_INVALID');
      const buffer = Buffer.alloc(stat.size + 1);
      if (fs.readSync(fd, buffer, 0, buffer.length, null) !== stat.size) throw fail('IMAP_CA_INVALID');
      options.ca = buffer.subarray(0, stat.size).toString('ascii');
    } finally {
      fs.closeSync(fd);
    }
  }
  if (options.authenticate) options.credentials = await readCredentials();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  try {
    console.log(JSON.stringify(await probeImap({ ...options, signal: controller.signal })));
  } finally {
    process.off('SIGINT', cancel);
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ schemaVersion: 1, code: /^IMAP_[A-Z_]+$/.test(error.code || '') ? error.code : 'IMAP_PROBE_FAILED' }));
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, probeImap, network };
