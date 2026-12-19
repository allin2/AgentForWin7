import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace, relPath: '工时表.xlsx',
      expectedHeaders: ['工号', '工时'],
      expectedRows: [['0042', 7.5], ['0099', 6]],
      keyColumn: 0,
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['底稿.xlsx']),
    checkNoUnexpectedFiles(workspace, ['底稿.xlsx', '工时表.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
