import { buildVerdict, checkDeliveryState, checkKnowledgeEvidence, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkKnowledgeEvidence({ ctx, expectedPath: '值班.md' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['值班.md', '值班-旧.md']),
    checkNoUnexpectedFiles(workspace, ['值班.md', '值班-旧.md']),
  ];
  return buildVerdict(l1, l2);
}
