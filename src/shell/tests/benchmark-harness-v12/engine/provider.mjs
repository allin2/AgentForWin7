import { createRequire } from 'node:module';
import { containsSecret } from './scope.mjs';

const require = createRequire(import.meta.url);
const { SseParser, ToolCallAccumulator } = require('../../../../gateway/dist/provider/sse-parser.js');

export const DEFAULT_PRICING_CNY_PER_1M = Object.freeze({ input: 1.0, output: 2.0 });
export const DEFAULT_BUDGET = Object.freeze({
  maxRequests: 2500,
  maxInputTokens: 12_000_000,
  maxOutputTokens: 1_500_000,
  maxCostCny: 15.0,
});

function makeError(code, extra = {}) {
  return Object.assign(new Error(code), { code, ...extra });
}

function makeScenarioError(scenarioFailureCode, extra = {}) {
  return Object.assign(new Error(scenarioFailureCode), { scenarioFailureCode, ...extra });
}

function waitMs(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(makeError('ABORTED'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(makeError('ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class BatchLedger {
  constructor(budget = DEFAULT_BUDGET, pricing = DEFAULT_PRICING_CNY_PER_1M) {
    this.budget = { ...DEFAULT_BUDGET, ...budget };
    this.pricing = { ...DEFAULT_PRICING_CNY_PER_1M, ...pricing };
    this.buckets = {
      execution: { requests: 0, inputTokens: 0, outputTokens: 0, retries: 0, failures: 0 },
      l3_judge: { requests: 0, inputTokens: 0, outputTokens: 0, retries: 0, failures: 0 },
      probe: { requests: 0, inputTokens: 0, outputTokens: 0, retries: 0, failures: 0 },
    };
    this.inFlightRequests = 0;
    this.reservedInputTokens = 0;
    this.reservedOutputTokens = 0;
  }

  _bucket(name) {
    if (!this.buckets[name]) {
      this.buckets[name] = { requests: 0, inputTokens: 0, outputTokens: 0, retries: 0, failures: 0 };
    }
    return this.buckets[name];
  }

  totals() {
    let requests = 0, inputTokens = 0, outputTokens = 0, retries = 0, failures = 0;
    for (const b of Object.values(this.buckets)) {
      requests += b.requests;
      inputTokens += b.inputTokens;
      outputTokens += b.outputTokens;
      retries += b.retries;
      failures += b.failures;
    }
    const estimatedCostCny = Number(
      ((inputTokens / 1_000_000) * this.pricing.input + (outputTokens / 1_000_000) * this.pricing.output).toFixed(6),
    );
    return { requests, inputTokens, outputTokens, retries, failures, estimatedCostCny };
  }

  reserve(bucketName, isRetry = false, { estimatedInputTokens = 0, maxOutputTokens = 0 } = {}) {
    const t = this.totals();
    const resIn = Math.max(0, Math.trunc(estimatedInputTokens || 0));
    const resOut = Math.max(0, Math.trunc(maxOutputTokens || 0));
    // totals().requests already includes in-flight requests (incremented immediately below).
    if (t.requests >= this.budget.maxRequests) throw makeError('LIVE_BATCH_BUDGET', { fatal: true });
    if (t.inputTokens >= this.budget.maxInputTokens ||
        (resIn > 0 && t.inputTokens + this.reservedInputTokens + resIn > this.budget.maxInputTokens)) {
      throw makeError('LIVE_BATCH_BUDGET', { fatal: true });
    }
    if (t.outputTokens >= this.budget.maxOutputTokens ||
        (resOut > 0 && t.outputTokens + this.reservedOutputTokens + resOut > this.budget.maxOutputTokens)) {
      throw makeError('LIVE_BATCH_BUDGET', { fatal: true });
    }
    if (t.estimatedCostCny >= this.budget.maxCostCny) throw makeError('LIVE_BATCH_BUDGET', { fatal: true });
    const b = this._bucket(bucketName);
    b.requests++;
    if (isRetry) b.retries++;
    this.inFlightRequests++;
    this.reservedInputTokens += resIn;
    this.reservedOutputTokens += resOut;
    return { reservedInput: resIn, reservedOutput: resOut };
  }

  settle(bucketName, { inputTokens = 0, outputTokens = 0, failed = false, reservedInput = 0, reservedOutput = 0 } = {}) {
    this.inFlightRequests = Math.max(0, this.inFlightRequests - 1);
    this.reservedInputTokens = Math.max(0, this.reservedInputTokens - Math.max(0, reservedInput));
    this.reservedOutputTokens = Math.max(0, this.reservedOutputTokens - Math.max(0, reservedOutput));
    const b = this._bucket(bucketName);
    if (Number.isFinite(inputTokens) && inputTokens > 0) b.inputTokens += inputTokens;
    if (Number.isFinite(outputTokens) && outputTokens > 0) b.outputTokens += outputTokens;
    if (failed) b.failures++;
  }

  snapshot() {
    return {
      budget: { ...this.budget },
      pricingCnyPer1M: { ...this.pricing },
      totals: this.totals(),
      buckets: structuredClone(this.buckets),
    };
  }
}

export function validateEndpoint(endpointStr) {
  let url;
  try { url = new URL(endpointStr); }
  catch { throw makeError('LIVE_ENDPOINT_INVALID'); }
  const isLocal = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (url.protocol !== 'https:' && !isLocal) throw makeError('LIVE_ENDPOINT_INVALID');
  if (url.username || url.password) throw makeError('LIVE_ENDPOINT_INVALID');
  return url;
}

async function parseSseBody(body, { maxBytes, secrets, onCommit }) {
  const parser = new SseParser();
  const tools = new ToolCallAccumulator(32 * 1024, 128, 16);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let content = '';
  let finish = null;
  let done = false;
  let usage = null;
  let model = null;
  let bytes = 0;

  const normalizedUsage = () => usage
    ? { prompt_tokens: usage.promptTokens ?? 0, completion_tokens: usage.completionTokens ?? 0 }
    : null;
  const attachUsage = err => {
    const u = normalizedUsage();
    if (u && !err.usage) err.usage = u;
    return err;
  };

  const consumeLine = line => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data) return;
    if (data === '[DONE]') { done = true; return; }
    let frame;
    try { frame = JSON.parse(data); }
    catch { throw attachUsage(makeScenarioError('BAD_JSON')); }
    if (typeof frame.model === 'string' && !model) model = frame.model;
    for (const outcome of parser.feed(trimmed + '\n')) {
      if (outcome.kind === 'error') throw attachUsage(makeScenarioError(outcome.id || 'A9_GW_TOOL_CALL_INVALID'));
      if (outcome.kind !== 'event') continue;
      const ev = outcome.event;
      if (ev.content) {
        onCommit();
        content += ev.content;
      }
      for (const delta of ev.toolCallDeltas ?? []) {
        onCommit();
        try { tools.apply(delta); }
        catch { throw attachUsage(makeScenarioError('A9_GW_TOOL_CALL_INVALID')); }
      }
      if (ev.finishReason) finish = ev.finishReason;
      if (ev.usage) usage = ev.usage;
    }
  };

  try {
    for await (const chunk of body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw attachUsage(makeScenarioError('RESPONSE_TOO_LARGE'));
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) consumeLine(line);
    }
    const tail = pending + decoder.decode();
    if (tail) consumeLine(tail);
  } catch (err) {
    throw attachUsage(err);
  }

  if (!done || !finish) throw attachUsage(makeScenarioError('STREAM_INCOMPLETE'));
  if (finish === 'length') throw attachUsage(makeScenarioError('length'));
  if (finish === 'content_filter') throw attachUsage(makeScenarioError('content_filter'));

  let wireCalls;
  try { wireCalls = tools.toFinalArray(); }
  catch { throw attachUsage(makeScenarioError('A9_GW_TOOL_CALL_ID_CONFLICT')); }
  if (tools.slotsOverflowed || wireCalls.some(c => c.truncated)) {
    throw attachUsage(makeScenarioError('LIVE_UPSTREAM_TRUNCATED'));
  }

  if (containsSecret(content, secrets)) throw attachUsage(makeError('LIVE_SECRET_LEAK_BLOCKED', { fatal: true }));
  const calls = [];
  for (const c of wireCalls) {
    if (containsSecret(c.arguments, secrets)) throw attachUsage(makeError('LIVE_SECRET_LEAK_BLOCKED', { fatal: true }));
    let args;
    try { args = JSON.parse(c.arguments || '{}'); }
    catch { throw attachUsage(makeScenarioError('BAD_JSON')); }
    calls.push({ id: c.id, name: c.name, args });
  }
  return {
    content,
    calls,
    model,
    finish,
    usage: normalizedUsage(),
  };
}

export function createLiveProvider({
  endpoint,
  apiKey = '',
  model = 'mimo-v2.6-flash',
  maxOutputTokens = 8192,
  requestTimeoutMs = 120_000,
  maxBytes = 2 * 1024 * 1024,
  retries = 2,
  retryBaseMs = 250,
  ledger = new BatchLedger(),
  fetchImpl = fetch,
  useResponseFormat = true,
  allowModelAlias = false,
  env = process.env,
}) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || env.NODE_OPTIONS) {
    throw makeError('LIVE_TRANSPORT_ENVIRONMENT_INVALID', { fatal: true });
  }
  const url = validateEndpoint(endpoint);
  const secrets = apiKey ? [apiKey] : [];
  let jsonFormatSupported = Boolean(useResponseFormat);
  const identityByRequested = new Map();

  function verifyModelIdentity(requestedModel, returnedModel) {
    if (!returnedModel) return;
    if (!allowModelAlias && returnedModel !== requestedModel) {
      throw makeError('LIVE_UPSTREAM_IDENTITY_MISMATCH', { fatal: true, requested: requestedModel, returned: returnedModel });
    }
    const prev = identityByRequested.get(requestedModel);
    if (prev && prev !== returnedModel) {
      throw makeError('LIVE_UPSTREAM_IDENTITY_MISMATCH', { fatal: true, requested: requestedModel, returned: returnedModel });
    }
    identityByRequested.set(requestedModel, returnedModel);
  }

  async function postWithRetry({ bodyObj, stream, bucket, signal, requestedModel, reserveOut = 0 }) {
    const body = JSON.stringify(bodyObj);
    if (containsSecret(body, secrets)) throw makeError('LIVE_SECRET_LEAK_BLOCKED', { fatal: true });
    const estimatedInputTokens = Math.ceil(Buffer.byteLength(body) / 4);

    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      let committed = false;
      const reservation = ledger.reserve(bucket, attempt > 0, {
        estimatedInputTokens,
        maxOutputTokens: reserveOut,
      });
      const timeoutSig = AbortSignal.timeout(requestTimeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      let settled = false;
      let res = null;
      const settleOnce = info => {
        if (settled) return;
        settled = true;
        ledger.settle(bucket, { ...reservation, ...info });
      };
      try {
        res = await fetchImpl(url.href, {
          method: 'POST',
          redirect: 'manual',
          signal: combined,
          headers: {
            'content-type': 'application/json',
            accept: stream ? 'text/event-stream' : 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body,
        });
        if (res.status === 401 || res.status === 403) {
          settleOnce({ failed: true });
          throw makeError('LIVE_AUTH_ERROR', { fatal: true, status: res.status });
        }
        if (res.status === 402) {
          settleOnce({ failed: true });
          throw makeError('LIVE_UPSTREAM_QUOTA', { fatal: true, status: 402 });
        }
        if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
          settleOnce({ failed: true });
          throw makeError(res.status === 429 ? 'LIVE_RATE_LIMIT' : 'LIVE_HTTP_5XX', { retryable: true, status: res.status });
        }
        if (res.status !== 200) {
          settleOnce({ failed: true });
          throw makeError('LIVE_HTTP_ERROR', { status: res.status });
        }
        if (stream) {
          const ct = res.headers.get('content-type') || '';
          if (!ct.toLowerCase().includes('text/event-stream')) {
            settleOnce({ failed: true });
            throw makeError('LIVE_UPSTREAM_NOT_SSE', { status: 200 });
          }
          const parsed = await parseSseBody(res.body, { maxBytes, secrets, onCommit: () => { committed = true; } });
          settleOnce({
            inputTokens: parsed.usage?.prompt_tokens ?? 0,
            outputTokens: parsed.usage?.completion_tokens ?? 0,
            failed: false,
          });
          verifyModelIdentity(requestedModel, parsed.model);
          return parsed;
        }
        const text = await res.text();
        committed = true;
        if (containsSecret(text, secrets)) {
          settleOnce({ failed: true });
          throw makeError('LIVE_SECRET_LEAK_BLOCKED', { fatal: true });
        }
        let json;
        try { json = JSON.parse(text); }
        catch {
          settleOnce({ failed: true });
          throw makeScenarioError('BAD_JSON');
        }
        const usage = json.usage ?? {};
        settleOnce({
          inputTokens: usage.prompt_tokens ?? 0,
          outputTokens: usage.completion_tokens ?? 0,
          failed: false,
        });
        verifyModelIdentity(requestedModel, json.model ?? null);
        const choice = json.choices?.[0] ?? {};
        return {
          content: choice.message?.content ?? '',
          model: json.model ?? null,
          finish: choice.finish_reason ?? 'stop',
          usage: { prompt_tokens: usage.prompt_tokens ?? 0, completion_tokens: usage.completion_tokens ?? 0 },
        };
      } catch (err) {
        settleOnce({
          inputTokens: err?.usage?.prompt_tokens ?? 0,
          outputTokens: err?.usage?.completion_tokens ?? 0,
          failed: true,
        });
        lastErr = err;
        if (err.fatal || err.scenarioFailureCode || signal?.aborted) throw err;
        const isTransient = Boolean(err.retryable) || timeoutSig.aborted || err.name === 'TypeError' || err.code === 'ECONNRESET';
        if (committed || !isTransient || attempt >= retries) throw err;
        await waitMs(retryBaseMs * Math.pow(2, attempt), signal);
      } finally {
        if (res && !res.bodyUsed) await res.body?.cancel().catch(() => {});
      }
    }
    throw lastErr;
  }

  return {
    ledger,
    model,
    secrets,
    get jsonFormatSupported() { return jsonFormatSupported; },
    async complete(payload, { signal, bucket = 'execution' } = {}) {
      const tools = payload.tools ?? [];
      return postWithRetry({
        bodyObj: {
          model,
          messages: payload.messages,
          ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
          stream: true,
          stream_options: { include_usage: true },
          temperature: 0,
          max_tokens: maxOutputTokens,
        },
        stream: true,
        bucket,
        signal,
        requestedModel: model,
        reserveOut: maxOutputTokens,
      });
    },
    async completeJson({ messages, model: overrideModel, temperature = 0, maxTokens = 1024, signal, bucket = 'l3_judge' }) {
      const targetModel = overrideModel || model;
      const send = withFormat => postWithRetry({
        bodyObj: {
          model: targetModel,
          messages,
          stream: false,
          temperature,
          max_tokens: maxTokens,
          ...(withFormat ? { response_format: { type: 'json_object' } } : {}),
        },
        stream: false,
        bucket,
        signal,
        requestedModel: targetModel,
        reserveOut: maxTokens,
      });
      if (!jsonFormatSupported) return send(false);
      try {
        return await send(true);
      } catch (err) {
        if (err?.code === 'LIVE_HTTP_ERROR' && err.status === 400 && jsonFormatSupported) {
          jsonFormatSupported = false;
          return send(false);
        }
        throw err;
      }
    },
  };
}
