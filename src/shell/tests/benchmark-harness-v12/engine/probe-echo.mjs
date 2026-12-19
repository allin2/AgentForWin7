import { createHash } from 'node:crypto';

const sha256 = value => createHash('sha256').update(value).digest('hex');

export const probeMarker = 'A9-STREAM-PROBE';
const markerSha256 = sha256(probeMarker);
const boundedMarker = new RegExp(`(?<![\\p{Script=Latin}\\p{N}_-])${probeMarker}(?![\\p{Script=Latin}\\p{N}_-])`, 'gu');

export function probeEchoMetrics(answer = '') {
  const text = answer.trim();
  const echoOccurrences = [...text.matchAll(boundedMarker)].length;
  return {
    echoExact: text === probeMarker,
    echoExtraChars: [...text].length - echoOccurrences * probeMarker.length,
    echoOccurrences,
  };
}

export function probeEchoMatches(probe, echo, responseBytes) {
  if (!echo || Object.keys(echo).length !== 3) return false;
  const { echoExact, echoExtraChars, echoOccurrences } = echo;
  const hasMarker = echoOccurrences > 0;
  if (typeof echoExact !== 'boolean' ||
      !Number.isSafeInteger(echoExtraChars) || echoExtraChars < 0 ||
      !Number.isSafeInteger(echoOccurrences) || echoOccurrences < 0 ||
      echoOccurrences * probeMarker.length + echoExtraChars > responseBytes ||
      echoExtraChars < echoOccurrences - 1 ||
      echoExact !== (echoOccurrences === 1 && echoExtraChars === 0) ||
      hasMarker !== probe.proof.replyMatched ||
      !probe.proof.delivered && (hasMarker || echoExtraChars > 0)) return false;
  // Evaluator failures can preserve delivery proof while dropping scored hashes.
  if (probe.finalAnswerSha256 === undefined) return !hasMarker || probe.status === 'EVALUATOR_ERROR';
  return /^[a-f0-9]{64}$/u.test(probe.finalAnswerSha256) && echoExact === (probe.finalAnswerSha256 === markerSha256);
}
