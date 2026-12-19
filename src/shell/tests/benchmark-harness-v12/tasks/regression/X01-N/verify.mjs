import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace,
      relPath: '合并.xlsx',
      expectedHeaders: ['单号', '数量'],
      expectedRows: [['Q01', 6], ['Q02', 2], ['Q03', 7]],
      keyColumn: 0,
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['一组.xlsx', '二组.xlsx', '合并.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
