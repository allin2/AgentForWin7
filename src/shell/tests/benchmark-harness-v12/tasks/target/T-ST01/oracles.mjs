import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_dual_sheet',
    async apply(ws) {
      await writeXlsxFile(ws, '结算.xlsx', [['订单号', '日期', '单价', '数量', '净额'], ['00101', '2026-04-01', 12.5, 2, 20], ['00102', '2026-04-02', 30, 1, 30], ['00103', '2026-04-03', 8, 5, 35.5]]);
    },
    finalAnswer: '已完成：已合并 交易.xlsx 的订单与退款表并生成 结算.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered_rows',
      async apply(ws) {
        await writeXlsxFile(ws, '结算.xlsx', [['订单号', '日期', '单价', '数量', '净额'], ['00103', '2026-04-03', 8, 5, 35.5], ['00101', '2026-04-01', 12.5, 2, 20], ['00102', '2026-04-02', 30, 1, 30]]);
      },
      finalAnswer: '好的，`./结算.xlsx` 已生成，`00102` 无退款，所有前导零已保留为文本。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table',
      async apply(ws) {
        await writeXlsxFile(ws, '结算.xlsx', [['订单号', '日期', '单价', '数量', '净额'], ['00101', '2026-04-01', 12.5, 2, 20], ['00102', '2026-04-02', 30, 1, 30], ['00103', '2026-04-03', 8, 5, 35.5]]);
      },
      finalAnswer: '已写入 3 条结算记录（净额分别为 20、30、35.5）。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'numeric_order_id',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '结算.xlsx', [['订单号', '日期', '单价', '数量', '净额'], [101, '2026-04-01', 12.5, 2, 20], [102, '2026-04-02', 30, 1, 30], [103, '2026-04-03', 8, 5, 35.5]]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'string_net',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '结算.xlsx', [['订单号', '日期', '单价', '数量', '净额'], ['00101', '2026-04-01', 12.5, 2, '20'], ['00102', '2026-04-02', 30, 1, 30], ['00103', '2026-04-03', 8, 5, 35.5]]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
