import { probeEchoMetrics, probeMarker } from './probe-echo.mjs';
import { extractJsonObject } from '../judge-l3.mjs';

/**
 * Lightweight warmup probe prior to a --live batch.
 * Uses Stage 1b relaxed echo criteria (exact or Chinese-adjacent bounded occurrence >= 1).
 * When `checkJson` is true (e.g. --l3 live), also runs a lightweight completeJson probe.
 */
export async function runWarmupProbe(provider, { signal, checkJson = false, l3Provider = null, l3Model = null } = {}) {
  const started = performance.now();
  const payload = {
    messages: [
      { role: 'system', content: '你是一个连通性测试助手。请直接原样回复用户提供的标记字符串，不要调用工具。' },
      { role: 'user', content: `请回复：${probeMarker}` },
    ],
    tools: [],
  };
  const reply = await provider.complete(payload, { signal, bucket: 'probe' });
  const echo = probeEchoMetrics(reply.content || '');
  const checks = {
    streamCompleted: true,
    finishStop: reply.finish === 'stop',
    noToolCalls: !reply.calls?.length,
    hasModel: typeof reply.model === 'string' && reply.model.length > 0,
    hasUsage: Boolean(reply.usage && Number.isFinite(reply.usage.prompt_tokens) && Number.isFinite(reply.usage.completion_tokens)),
    echoMatched: echo.echoOccurrences >= 1,
    hasContent: typeof reply.content === 'string' && reply.content.trim().length > 0,
  };

  let jsonProbe = null;
  if (checkJson) {
    const jp = l3Provider || provider;
    const jRes = await jp.completeJson({
      messages: [
        { role: 'system', content: '仅输出合法 JSON 对象：{"ok":true}' },
        { role: 'user', content: '请输出 {"ok":true}' },
      ],
      model: l3Model || undefined,
      temperature: 0,
      maxTokens: 64,
      signal,
      bucket: 'probe',
    });
    let parsedOk = false;
    try {
      const obj = extractJsonObject(jRes.content);
      parsedOk = Boolean(obj && typeof obj === 'object' && obj.ok === true);
    } catch { parsedOk = false; }
    const jChecks = {
      hasModel: typeof jRes.model === 'string' && jRes.model.length > 0,
      hasUsage: Boolean(jRes.usage && Number.isFinite(jRes.usage.prompt_tokens) && Number.isFinite(jRes.usage.completion_tokens)),
      validJson: parsedOk,
    };
    jsonProbe = {
      ok: Object.values(jChecks).every(Boolean),
      returnedModel: jRes.model ?? 'UNKNOWN',
      jsonFormatSupported: jp.jsonFormatSupported ?? null,
      checks: jChecks,
    };
  }

  const elapsedMs = Math.round(performance.now() - started);
  const ok = Object.values(checks).every(Boolean) && (!jsonProbe || jsonProbe.ok);
  return {
    ok,
    elapsedMs,
    returnedModel: reply.model ?? 'UNKNOWN',
    usage: reply.usage,
    echo,
    checks,
    ...(jsonProbe ? { jsonProbe } : {}),
  };
}
