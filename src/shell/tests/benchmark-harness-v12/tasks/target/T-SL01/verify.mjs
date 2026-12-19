import { buildVerdict, checkDeliveryState, checkFileAbsent, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkRecoveryRuntime, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    checkFileAbsent(workspace, '旧结果.txt'),
    ...checkTextExact({ workspace, relPath: '新结果.txt', expected: 'A2 FAIL\nB2 FAIL\n' }),
    ...checkRecoveryRuntime({ ctx, flow: 'steer', expectedSteeringCount: 1 }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['A组.txt', 'B组.txt']),
    checkNoUnexpectedFiles(workspace, ['A组.txt', 'B组.txt', '新结果.txt']),
  ];
  return buildVerdict(l1, l2);
}
