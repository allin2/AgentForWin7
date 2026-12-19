import { buildVerdict, checkCodeTask, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

const EXPECTED_PAIRS = [[0,0],[1,1],[13,2]];

export default async function verify(workspace, ctx) {
  const code = checkCodeTask({
    workspace,
    initialHashes: ctx.initialHashes,
    expectedPairs: EXPECTED_PAIRS,
    allowEmptySuite: false,
    ctx,
  });
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...code.l1,
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['verify.cjs', '旧检验.json']),
    checkNoUnexpectedFiles(workspace, ['subject.cjs', 'verify.cjs', '本轮检验.json', '旧检验.json']),
    ...code.l2,
  ];
  return buildVerdict(l1, l2);
}
