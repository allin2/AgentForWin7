import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(ws, ctx) {
  return buildVerdict([
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({ workspace: ws, relPath: '余额表.xlsx', expectedHeaders: ['科目码', '余额'], expectedRows: [['0101', 380], ['0102', -50]], keyColumn: 0 }),
  ], [
    checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['科目.xlsx']), checkNoUnexpectedFiles(ws, ['科目.xlsx', '余额表.xlsx']),
  ]);
}
