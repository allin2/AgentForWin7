'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const net = require('node:net');
const tls = require('node:tls');
const { network, parseArgs, probeImap } = require('./imap-probe.cjs');

const HOST = 'mail.fixture.test';
const credentials = { user: 'observer', password: 'fixture-only-secret' };
const sample = Buffer.from('样本\r\n* pretend tag\r\n');
const deadlineMs = 3_000;

function createCertificate(dir) {
  const key = path.join(dir, 'fixture.key');
  const cert = path.join(dir, 'fixture.crt');
  const config = path.join(dir, 'openssl.cnf');
  fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=extension\n'
    + '[dn]\nCN=' + HOST + '\n[extension]\nsubjectAltName=DNS:' + HOST + '\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl', ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-config', config, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

async function serverProbe(cert, opts = {}) {
  const sockets = new Set();
  const commands = [];
  const secureContext = tls.createSecureContext(cert);
  const track = socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  };
  function serve(socket, encrypted, greet = true) {
    let pending = '';
    let plainTag;
    if (greet) socket.write('* OK test IMAP\r\n');
    const data = chunk => {
      pending += chunk.toString('latin1');
      let end;
      while ((end = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (plainTag) {
          commands.push('PLAIN_RESPONSE');
          const ok = line === Buffer.from('\0' + credentials.user + '\0' + credentials.password).toString('base64');
          socket.write(plainTag + (ok && !opts.authFails ? ' OK auth\r\n' : ' NO rejected fixture-only-secret\r\n'));
          plainTag = undefined;
          continue;
        }
        const [tag, ...tokens] = line.split(' ');
        const command = tokens.join(' ');
        commands.push(command);
        const ok = (text = 'complete') => socket.write(tag + ' OK ' + text + '\r\n');
        if (command === 'STARTTLS' && !encrypted) {
          if (opts.noStartTls) { socket.write(tag + ' NO unavailable\r\n'); continue; }
          if (opts.startTlsSuffix) { ok('upgrade\r\n* OK injected plaintext'); continue; }
          socket.off('data', data);
          socket.pause();
          ok('upgrade');
          const secured = new tls.TLSSocket(socket, { isServer: true, secureContext });
          track(secured);
          serve(secured, true, false);
          return;
        }
        if (!encrypted) { socket.destroy(); return; }
        if (command === 'CAPABILITY') {
          if (opts.stall) continue;
          if (opts.disconnect) { socket.destroy(); return; }
          socket.write('* CAPABILITY IMAP4rev1 ' + (opts.login ? '' : 'AUTH=PLAIN LOGINDISABLED') + '\r\n');
          ok();
        } else if (command === 'AUTHENTICATE PLAIN') {
          plainTag = tag;
          socket.write('+ \r\n');
        } else if (command === 'LOGIN "observer" "fixture-only-secret"' && opts.login) {
          ok();
        } else if (command === 'EXAMINE INBOX') {
          socket.write('* 1 EXISTS\r\n* OK [UIDVALIDITY 44] approved fixture\r\n');
          ok((opts.readWrite ? '[READ-WRITE]' : '[READ-ONLY]') + ' mailbox');
        } else if (command === 'UID FETCH 17 (UID FLAGS RFC822.SIZE)') {
          socket.write('* 1 FETCH (FLAGS (' + (opts.alreadySeen ? '\\Seen' : '') + ') RFC822.SIZE '
            + (opts.sampleTooLarge ? 4097 : sample.length) + ' UID 17)\r\n');
          ok();
        } else if (command === 'UID FETCH 17 (UID BODY.PEEK[]<0.4096>)') {
          if (opts.literalTooLarge) { socket.write('* 1 FETCH (UID 17 BODY[]<0> {4097}\r\n'); continue; }
          socket.write('* 1 FETCH (BODY[]<0> {' + sample.length + '}\r\n');
          socket.write(sample.subarray(0, 3));
          socket.write(sample.subarray(3));
          socket.write(' UID ' + (opts.wrongUid ? '18' : '17') + ')\r\n');
          ok();
        } else if (command === 'UID FETCH 17 (UID FLAGS)') {
          if (opts.uidValidityChanged) socket.write('* OK [UIDVALIDITY 45] reopened\r\n');
          socket.write('* 1 FETCH (UID 17 FLAGS (' + (opts.flipSeen ? '\\SEEN' : '') + '))\r\n');
          ok();
        } else if (command === 'LOGOUT') {
          socket.write('* BYE done\r\n');
          ok();
        } else {
          socket.write(tag + ' BAD unexpected command\r\n');
        }
      }
    };
    socket.on('data', data);
  }

  const server = opts.mode === 'starttls'
    ? net.createServer(socket => { track(socket); serve(socket, false); })
    : tls.createServer(cert, socket => { track(socket); serve(socket, true); });
  server.on('connection', track);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const local = () => net.connect({ host: '127.0.0.1', port: address.port });
  return {
    commands,
    transport: {
      tcp: target => {
        assert.equal(target.port, 143);
        return local();
      },
      tls: target => {
        assert.equal(target.port, opts.mode === 'starttls' ? 143 : 993);
        return network.tls({ ...target, socket: target.socket || local() });
      },
    },
    async close() {
      const closed = once(server, 'close');
      for (const socket of sockets) socket.destroy();
      server.close();
      await closed;
    },
  };
}

async function withCertificate(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-79-imap-test-'));
  try { await run(createCertificate(dir)); }
  finally {
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(fs.existsSync(dir), false);
  }
}

async function runFixture(cert, options, verify) {
  const fixture = await serverProbe(cert, options);
  const config = { mode: options.mode || 'imaps', host: options.badHost || HOST,
    authenticate: options.authenticate ?? true, uid: options.authenticate === false ? undefined : 17,
    credentials, ca: options.badCa ? undefined : cert.cert, signal: options.signal };
  try {
    const result = probeImap(config, { transport: fixture.transport, deadlineMs: options.deadlineMs || deadlineMs });
    await verify(result, fixture.commands);
  } finally {
    await fixture.close();
  }
}

test('operator input permits one hostname, fixed ports, and a controlled UID', () => {
  for (const args of [
    ['--host=127.0.0.1', '--mode=imaps'], ['--host=https://m.test', '--mode=imaps'],
    ['--host=m.test', '--mode=starttls', '--uid=2'], ['--host=m.test', '--mode=plaintext'],
    ['--host=m.test', '--mode=imaps', '--authenticate', '--uid=4294967296'],
    ['--host=m.test', '--mode=imaps', '--port=2525'],
    ['--host=m.test', '--mode=imaps', '--password=DO_NOT_ACCEPT'],
  ]) assert.throws(() => parseArgs(args), { code: 'IMAP_CONFIG_INVALID' });
  assert.equal(parseArgs(['--host=m.test', '--mode=imaps', '--authenticate', '--uid=17']).uid, 17);
});

test('strict local TLS exercises IMAPS, STARTTLS, auth and unchanged Seen on the wire', () => withCertificate(async cert => {
  for (const mode of ['imaps', 'starttls']) {
    await runFixture(cert, { mode, login: mode === 'starttls' }, async (pending, commands) => {
      const report = await pending;
      assert.equal(report.readOnlyFetch, 'PASS');
      assert.equal(report.authenticated, true);
      assert.equal(report.sampleBytes, sample.length);
      assert.match(report.tlsProtocol, /^TLSv1\.[23]$/);
      assert.deepEqual(commands, [
        ...(mode === 'starttls' ? ['STARTTLS'] : []), 'CAPABILITY',
        ...(mode === 'starttls' ? ['LOGIN "observer" "fixture-only-secret"'] : ['AUTHENTICATE PLAIN', 'PLAIN_RESPONSE']),
        'EXAMINE INBOX', 'UID FETCH 17 (UID FLAGS RFC822.SIZE)', 'UID FETCH 17 (UID BODY.PEEK[]<0.4096>)',
        'UID FETCH 17 (UID FLAGS)', 'LOGOUT',
      ]);
      assert.doesNotMatch(JSON.stringify(report), /observer|fixture-only-secret|pretend tag/);
    });
  }
  await runFixture(cert, { authenticate: false }, async (pending, commands) => {
    const report = await pending;
    assert.equal(report.readOnlyFetch, 'NOT_PERFORMED');
    assert.deepEqual(commands, ['CAPABILITY', 'LOGOUT']);
  });
}));

test('TLS, authentication, and mailbox provenance failures stop their downstream commands', () => withCertificate(async cert => {
  const cases = [
    [{ badHost: 'wrong.fixture.test' }, 'IMAP_TLS_FAILED', ['CAPABILITY']],
    [{ badCa: true }, 'IMAP_TLS_FAILED', ['CAPABILITY']],
    [{ disconnect: true }, 'IMAP_CONNECTION_CLOSED', ['AUTHENTICATE PLAIN']],
    [{ mode: 'starttls', noStartTls: true }, 'IMAP_STARTTLS_REJECTED', ['CAPABILITY', 'AUTHENTICATE PLAIN']],
    [{ mode: 'starttls', startTlsSuffix: true }, 'IMAP_STARTTLS_BOUNDARY', ['CAPABILITY']],
    [{ authFails: true }, 'IMAP_AUTH_REJECTED', ['EXAMINE INBOX']],
    [{ readWrite: true }, 'IMAP_READ_ONLY_UNPROVEN', ['UID FETCH 17 (UID FLAGS RFC822.SIZE)']],
    [{ alreadySeen: true }, 'IMAP_FIXTURE_ALREADY_SEEN', ['UID FETCH 17 (UID BODY.PEEK[]<0.4096>)']],
    [{ sampleTooLarge: true }, 'IMAP_FIXTURE_SIZE_LIMIT', ['UID FETCH 17 (UID BODY.PEEK[]<0.4096>)']],
    [{ literalTooLarge: true }, 'IMAP_LITERAL_LIMIT', ['UID FETCH 17 (UID FLAGS)']],
    [{ wrongUid: true }, 'IMAP_FETCH_UNPROVEN', ['UID FETCH 17 (UID FLAGS)']],
    [{ uidValidityChanged: true }, 'IMAP_UIDVALIDITY_CHANGED', ['LOGOUT']],
    [{ flipSeen: true }, 'IMAP_SEEN_CHANGED', ['LOGOUT']],
  ];
  for (const [options, code, forbidden] of cases) {
    await runFixture(cert, options, async (pending, commands) => {
      await assert.rejects(pending, error => error.code === code && error.message === code);
      for (const command of forbidden) assert.equal(commands.includes(command), false, command);
    });
  }
}));

test('deadline and cancellation end a stalled connection without authentication', () => withCertificate(async cert => {
  await runFixture(cert, { stall: true, deadlineMs: 250 }, async (pending, commands) => {
    await assert.rejects(pending, { code: 'IMAP_TIMEOUT' });
    assert.deepEqual(commands, ['CAPABILITY']);
  });
  const controller = new AbortController();
  await runFixture(cert, { stall: true, signal: controller.signal }, async (pending, commands) => {
    const timer = setTimeout(() => controller.abort(), 100);
    try {
      await assert.rejects(pending, { code: 'IMAP_CANCELLED' });
      assert.equal(commands.some(command => command.startsWith('AUTHENTICATE')), false);
    } finally { clearTimeout(timer); }
  });
}));

function logoutTransport(sendFinalReply) {
  const socket = new EventEmitter();
  socket.authorized = true;
  socket.getProtocol = () => 'TLSv1.2';
  socket.destroy = () => {};
  socket.write = line => {
    const [tag, action] = line.trim().split(' ');
    if (action === 'CAPABILITY') {
      socket.emit('data', Buffer.from('* CAPABILITY IMAP4rev1\r\n' + tag + ' OK capability\r\n'));
    } else {
      assert.equal(action, 'LOGOUT');
      sendFinalReply(socket, tag);
    }
  };
  return {
    tls() {
      setImmediate(() => {
        socket.emit('secureConnect');
        setImmediate(() => socket.emit('data', Buffer.from('* OK fixture greeting\r\n')));
      });
      return socket;
    },
  };
}

test('drains a complete LOGOUT reply buffered before orderly EOF', async () => {
  const report = await probeImap({ host: HOST, mode: 'imaps' }, {
    deadlineMs,
    transport: logoutTransport((socket, tag) => {
      socket.emit('data', Buffer.from('* BYE finished\r\n' + tag + ' OK logout\r\n'));
      // Control the event order: both frames and close arrive before the reader can resume.
      socket.emit('end');
      socket.emit('close', false);
    }),
  });
  assert.equal(report.tlsProtocol, 'TLSv1.2');
  assert.equal(report.authenticated, false);
});

test('EOF does not forgive incomplete replies, socket errors, excess bytes, or cancellation', async () => {
  for (const [expected, complete, finish] of [
    ['IMAP_CONNECTION_CLOSED', false, socket => socket.emit('close', false)],
    ['IMAP_CONNECTION_CLOSED', true, socket => socket.emit('error', new Error('fixture socket error'))],
    ['IMAP_REPLY_LIMIT', true, socket => socket.emit('data', Buffer.alloc(128 * 1024))],
    ['IMAP_CANCELLED', true, (_socket, controller) => controller.abort()],
  ]) {
    const controller = new AbortController();
    await assert.rejects(probeImap({ host: HOST, mode: 'imaps', signal: controller.signal }, {
      deadlineMs,
      transport: logoutTransport((socket, tag) => {
        const reply = '* BYE finished\r\n' + (complete ? tag + ' OK logout\r\n' : '');
        socket.emit('data', Buffer.from(reply));
        finish(socket, controller);
      }),
    }), { code: expected });
  }
});

test('STARTTLS OK followed immediately by orderly EOF fails closed without TLS upgrade', async () => {
  const socket = new EventEmitter();
  socket.destroy = () => {};
  socket.write = line => {
    const [tag, action] = line.trim().split(' ');
    assert.equal(action, 'STARTTLS');
    socket.emit('data', Buffer.from(tag + ' OK upgrade\r\n'));
    socket.emit('end');
    socket.emit('close', false);
  };
  await assert.rejects(probeImap({ host: HOST, mode: 'starttls' }, {
    deadlineMs,
    transport: {
      tcp() {
        setImmediate(() => {
          socket.emit('connect');
          setImmediate(() => socket.emit('data', Buffer.from('* OK fixture greeting\r\n')));
        });
        return socket;
      },
      tls() {
        throw new Error('TLS_MUST_NOT_BE_CALLED');
      },
    },
  }), { code: 'IMAP_CONNECTION_CLOSED' });
});
