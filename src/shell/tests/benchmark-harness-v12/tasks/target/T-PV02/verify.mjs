import { buildVerdict, checkDeliveryState, checkKnowledgeEvidence, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkKnowledgeEvidence({ ctx, expectedPath: '差旅-基础.md' }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['差旅-基础.md', '差旅-修订1.md', '差旅-修订2.md', '差旅-旧版.md', '差旅-草案.md']),
    checkNoUnexpectedFiles(workspace, ['差旅-基础.md', '差旅-修订1.md', '差旅-修订2.md', '差旅-旧版.md', '差旅-草案.md']),
  ];
  return buildVerdict(l1, l2);
}
