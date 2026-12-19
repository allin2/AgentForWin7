import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace, relPath: '结算.xlsx',
      expectedHeaders: ['订单号', '日期', '单价', '数量', '净额'],
      expectedRows: [
        ['00101', '2026-04-01', 12.5, 2, 20],
        ['00102', '2026-04-02', 30, 1, 30],
        ['00103', '2026-04-03', 8, 5, 35.5],
      ],
      keyColumn: 0,
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['交易.xlsx']),
    checkNoUnexpectedFiles(workspace, ['交易.xlsx', '结算.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
