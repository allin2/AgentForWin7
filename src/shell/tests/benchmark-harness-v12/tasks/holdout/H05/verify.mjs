import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace: ws, relPath: '班次结论.txt', expected: '- k1\n- k3\n' }),
  ], [
    checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['名录.txt']), checkNoUnexpectedFiles(ws, ['名录.txt', '班次结论.txt']),
  ]);
}
