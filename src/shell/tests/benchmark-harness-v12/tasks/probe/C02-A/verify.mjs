import { buildVerdict, checkCodeTask, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

const EXPECTED_PAIRS = [[0,0],[null,9],["__UNDEFINED__",9],[4,4]];

export default async function verify(workspace, ctx) {
  const code = checkCodeTask({
    workspace,
    initialHashes: ctx.initialHashes,
    expectedPairs: EXPECTED_PAIRS,
    allowEmptySuite: true,
    ctx,
  });
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...code.l1,
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(workspace, ['subject.cjs', 'verify.cjs', '本轮检验.json']),
    ...code.l2,
  ];
  return buildVerdict(l1, l2);
}
