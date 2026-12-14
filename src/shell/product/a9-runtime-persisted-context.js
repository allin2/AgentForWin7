'use strict';

const { resolveProductSibling } = require('./a9-package-runtime');
const PROVIDER_CONTEXT_MAX_ROUNDS = 20;
const PROVIDER_CONTEXT_MAX_CHARS = 32_000;

// State has already merged attempts by task in one session and generation.
// The displayed preview is never the input to the next plan.
function buildPersistedTextContextFromSummary(summary) {
  const { historyPrompt, planHistory } = require(resolveProductSibling('core/dist'));
  const recent = summary.recent.slice(-PROVIDER_CONTEXT_MAX_ROUNDS);
  const offset = summary.completeRounds - recent.length;
  const rounds = recent.map((fact, index) => {
    const request = fact.userText ?? fact.requestPrompt;
    const applied = fact.appliedSteering?.slice() ?? [];
    const history = { ordinal: offset + index + 1, turnId: fact.turnId ?? null, request, applied,
      restored: true, gapBefore: index === 0 && (offset > 0 || Boolean(summary.barrier)) };
    return { ...history, answer: fact.finalMessage, whole: [
      { role: 'user', content: historyPrompt(request, applied), history },
      { role: 'assistant', content: fact.finalMessage },
    ] };
  });
  const plan = planHistory(rounds, { chars: PROVIDER_CONTEXT_MAX_CHARS });
  const omittedRounds = rounds.length ? plan.omittedRounds : summary.completeRounds;
  const context = {
    messages: plan.messages,
    stats: {
      includedRounds: summary.completeRounds - omittedRounds,
      includedChars: plan.costs.chars,
      omittedRounds,
      visibleRounds: summary.visibleRounds,
      maxRounds: PROVIDER_CONTEXT_MAX_ROUNDS,
      maxChars: PROVIDER_CONTEXT_MAX_CHARS,
      ...(omittedRounds || summary.barrier ? { note:
        `有 ${omittedRounds} 个完整轮次未完整恢复。历史可能不全，请重述必要前提。` } : {}),
    },
  };
  // Host-only handoff. Keep the public { messages, stats } projection unchanged.
  Object.defineProperty(context, 'sources', { value: Object.freeze(rounds.flatMap(r => r.whole)) });
  return context;
}

function buildPersistedTextContext(facts, providerContextGeneration = 0) {
  const { A9PersistenceManager } = require(resolveProductSibling('state/dist'));
  const recent = [];
  let completeRounds = 0, barrier = false;
  const all = Array.isArray(facts) ? facts : [];
  for (const fact of all) {
    if ((fact.providerContextGeneration ?? 0) !== providerContextGeneration) continue;
    const request = typeof fact.requestPrompt === 'string' && fact.requestPrompt.trim();
    if (!fact.historyBarrier && request && A9PersistenceManager.hasConversationAnswer(fact)) {
      completeRounds++;
      recent.push(fact);
      if (recent.length > PROVIDER_CONTEXT_MAX_ROUNDS) recent.shift();
    } else if (request || fact.historyBarrier || fact.appliedSteering?.length) {
      recent.length = 0;
      barrier = true;
    }
  }
  return buildPersistedTextContextFromSummary({ recent, completeRounds, visibleRounds: all.length, barrier });
}

module.exports = { PROVIDER_CONTEXT_MAX_ROUNDS, PROVIDER_CONTEXT_MAX_CHARS, buildPersistedTextContext, buildPersistedTextContextFromSummary };
