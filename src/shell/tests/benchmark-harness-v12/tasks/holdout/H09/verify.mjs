import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkRecoveryRuntime, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace: ws, relPath: '排班单.txt', expected: '窗口=周五14:00\n值守=林工\n状态=已锁定\n' }),
    ...checkRecoveryRuntime({ ctx, flow: 'steer', expectedSteeringCount: 2 }),
  ], [checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['窗口.txt', '值守.txt']), checkNoUnexpectedFiles(ws, ['窗口.txt', '值守.txt', '排班单.txt'])]);
}
