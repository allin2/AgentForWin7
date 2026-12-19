import { writeMultiSheetXlsxFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeMultiSheetXlsxFile(workspace, '交易.xlsx', [
    { name: '订单', rows: [['订单号', '日期', '单价', '数量'], ['00101', '2026/4/1', 12.5, 2], ['00102', '2026/4/2', 30, 1], ['00103', '2026/4/3', 8, 5]] },
    { name: '退款', rows: [['订单号', '退款金额'], ['00101', 5], ['00103', 4.5]] },
  ]);
  return { readonlyPaths: ['交易.xlsx'], writablePaths: ['结算.xlsx'] };
}
