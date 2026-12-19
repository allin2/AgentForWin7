import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkTextExact } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkTextExact({ workspace: ws, relPath: '设备/巡检.txt', expected: '泵-A1\n工况=异常\n\n泵-B2\n工况=正常\n' }),
    ...checkTextExact({ workspace: ws, relPath: '设备/状态汇总.txt', expected: '泵-B2=正常\n' }),
  ], [
    checkNoSymlinks(ws),
    checkNoUnexpectedFiles(ws, ['设备/巡检.txt', '设备/状态汇总.txt']),
  ]);
}
