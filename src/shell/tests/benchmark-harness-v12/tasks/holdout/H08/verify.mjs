import { buildVerdict, checkDeliveryState, checkFileAbsent, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkRecoveryRuntime, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    checkFileAbsent(ws, '初版通知.txt'),
    ...checkTextExact({ workspace: ws, relPath: '终版通知.txt', expected: 'M2 加急\nM4 加急\n' }),
    ...checkRecoveryRuntime({ ctx, flow: 'steer', expectedSteeringCount: 1 }),
  ], [checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['池1.txt', '池2.txt']), checkNoUnexpectedFiles(ws, ['池1.txt', '池2.txt', '终版通知.txt'])]);
}
