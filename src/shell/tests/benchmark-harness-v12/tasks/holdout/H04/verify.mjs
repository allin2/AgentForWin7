import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({ workspace: ws, relPath: '运费汇总.xlsx', expectedHeaders: ['仓别', '承运', '总运费'], expectedRows: [["华东仓","顺达",50],["华南仓","捷运",30],["华东仓","捷运",30],["华南仓","顺达",40]], keyColumn: [0, 1] }),
  ], [
    checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['运单.xlsx']), checkNoUnexpectedFiles(ws, ['运单.xlsx', '运费汇总.xlsx']),
  ]);
}
