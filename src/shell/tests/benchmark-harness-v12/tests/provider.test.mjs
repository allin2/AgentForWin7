import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import { runWarmupProbe } from '../engine/probe.mjs';
import { BatchLedger, createLiveProvider } from '../engine/provider.mjs';

function sseFrame(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

async function withMockServer(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
}

describe('v12 provider, retries, ledger & probe', () => {
  it('retries transient 503/429 before commit up to retries=2 and tracks ledger across exec + l3', async t => {
    let attempts = 0;
    const endpoint = await withMockServer(t, async (req, res) => {
      attempts++;
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (attempts === 1) { res.writeHead(503).end('unavailable'); return; }
      if (attempts === 2) { res.writeHead(429).end('rate limit'); return; }
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(sseFrame({ model: 'mimo-v2.6-flash', choices: [{ delta: { content: 'A9-STREAM-PROBE 好的' } }] }));
        res.write(sseFrame({ model: 'mimo-v2.6-flash', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }));
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: 'mimo-v2.6-flash',
          choices: [{ message: { content: '{"items":[]}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 200, completion_tokens: 50 },
        }));
      }
    });

    const ledger = new BatchLedger();
    const provider = createLiveProvider({ endpoint, apiKey: 'sk-dummy-key-123456', retries: 2, retryBaseMs: 10, ledger });

    const probe = await runWarmupProbe(provider);
    assert.equal(probe.ok, true);
    assert.equal(probe.echo.echoOccurrences, 1);
    assert.equal(probe.echo.echoExact, false); // Chinese-adjacent relaxed echo

    await provider.completeJson({ messages: [{ role: 'user', content: 'judge' }], bucket: 'l3_judge' });

    const snap = ledger.snapshot();
    assert.equal(snap.buckets.probe.requests, 3);
    assert.equal(snap.buckets.probe.retries, 2);
    assert.equal(snap.buckets.probe.failures, 2);
    assert.equal(snap.buckets.probe.inputTokens, 1000);
    assert.equal(snap.buckets.probe.outputTokens, 500);
    assert.equal(snap.buckets.l3_judge.requests, 1);
    assert.equal(snap.totals.requests, 4);
    assert.equal(snap.totals.inputTokens, 1200);
    assert.equal(snap.totals.outputTokens, 550);
    assert.ok(snap.totals.estimatedCostCny > 0);
  });

  it('supports concurrent requests without lock collision', async t => {
    let active = 0;
    let maxActive = 0;
    const endpoint = await withMockServer(t, async (_req, res) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 40));
      active--;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sseFrame({ model: 'mimo-v2.6-flash', choices: [{ delta: { content: 'ok' } }] }));
      res.write(sseFrame({ model: 'mimo-v2.6-flash', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
      res.end('data: [DONE]\n\n');
    });

    const provider = createLiveProvider({ endpoint });
    await Promise.all([
      provider.complete({ messages: [{ role: 'user', content: '1' }] }),
      provider.complete({ messages: [{ role: 'user', content: '2' }] }),
      provider.complete({ messages: [{ role: 'user', content: '3' }] }),
    ]);
    assert.ok(maxActive >= 2);
  });

  it('enforces LIVE_BATCH_BUDGET and does not retry after auth error', async t => {
    let hits = 0;
    const endpoint = await withMockServer(t, (_req, res) => {
      hits++;
      res.writeHead(401).end('unauthorized');
    });
    const ledger = new BatchLedger({ maxRequests: 1 });
    const provider = createLiveProvider({ endpoint, apiKey: 'sk-bad-123456', ledger, retryBaseMs: 5 });

    await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: 'hi' }] }), err => err.code === 'LIVE_AUTH_ERROR' && err.fatal);
    assert.equal(hits, 1);

    await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: 'hi' }] }), err => err.code === 'LIVE_BATCH_BUDGET' && err.fatal);
  });

  it('does not retry after stream output is committed and marks length/BAD_JSON as scenario failure', async t => {
    let hits = 0;
    const endpoint = await withMockServer(t, (_req, res) => {
      hits++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (hits === 1) {
        res.flushHeaders();
        res.write(sseFrame({ model: 'm', choices: [{ delta: { content: 'partial' } }] }), () => {
          setTimeout(() => res.destroy(), 30);
        });
        return;
      } else if (hits === 2) {
        res.write(sseFrame({ model: 'm', choices: [{ delta: { content: 'cut' }, finish_reason: 'length' }] }));
        res.end('data: [DONE]\n\n');
      } else {
        res.write(sseFrame({ model: 'm', choices: [{ delta: { content: 'leak sk-secret-999999' }, finish_reason: 'stop' }] }));
        res.end('data: [DONE]\n\n');
      }
    });
    const provider = createLiveProvider({ endpoint, model: 'm', apiKey: 'sk-secret-999999', retries: 2, retryBaseMs: 5 });
    await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: '1' }] }));
    assert.equal(hits, 1); // no retry after commit

    await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: '2' }] }), err => err.scenarioFailureCode === 'length');
    await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: '3' }] }), err => err.code === 'LIVE_SECRET_LEAK_BLOCKED' && err.fatal);
  });
});
