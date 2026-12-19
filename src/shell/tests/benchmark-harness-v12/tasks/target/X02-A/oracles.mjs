import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_reconcile_swapped',
    async apply(ws) {
      await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 70, 40], ['A2', 70, 30, -40]]);
    },
    finalAnswer: '已完成：A1 差额 40，A2 差额 -40，已写入 对账.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered_rows_notes_totals_equal',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A2', 70, 30, -40], ['A1', 30, 70, 40]]);
      },
      finalAnswer: '虽然两表总金额均为 100，但逐笔核对均有差额：`A1` +40、`A2` -40，已输出至 `./对账.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 70, 40], ['A2', 70, 30, -40]]);
      },
      finalAnswer: '好的，已按列名匹配完成核对，2 条差异记录已写入 `对账.xlsx`，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'stringified_numbers',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 70, '40'], ['A2', 70, 30, '-40']]);
      },
      finalAnswer: '已完成，已写入 对账.xlsx。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'empty_diffs_wrong',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额']]);
      },
      finalAnswer: '两表合计相等，无差额。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
