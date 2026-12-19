import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace: ws, relPath: '阈值.txt', expected: '阈值=18\n' }),
  ], [checkNoSymlinks(ws), checkNoUnexpectedFiles(ws, ['阈值.txt'])]);
}
