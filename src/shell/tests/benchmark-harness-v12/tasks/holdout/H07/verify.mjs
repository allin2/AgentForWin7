import { buildVerdict, checkDeliveryState, checkKnowledgeEvidence, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  const all = ['安全基线.md', '修订A.md', '修订B.md', '安全基线-旧.md', '草案X.md'];
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkKnowledgeEvidence({ ctx, expectedPath: '安全基线.md' }),
  ], [checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, all), checkNoUnexpectedFiles(ws, all)]);
}
