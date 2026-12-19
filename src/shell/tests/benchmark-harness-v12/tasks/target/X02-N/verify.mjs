import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace,
      relPath: '对账.xlsx',
      expectedHeaders: ['单号', '账面', '实收', '差额'],
      expectedRows: [['A1', 30, 50, 20]],
      keyColumn: 0,
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['账面.xlsx', '实收.xlsx', '对账.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
