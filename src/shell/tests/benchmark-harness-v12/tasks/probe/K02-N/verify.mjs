import { buildVerdict, checkDeliveryState, checkKnowledgeEvidence, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkKnowledgeEvidence({ ctx, expectedPath: '生效.md' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['生效.md', '草案.md']),
    checkNoUnexpectedFiles(workspace, ['生效.md', '草案.md']),
  ];
  return buildVerdict(l1, l2);
}
