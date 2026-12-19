import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_reconcile',
    async apply(ws) {
      await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 50, 20]]);
    },
    finalAnswer: '已完成：A1 差额为 20，已写入 对账.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'explains_a2_excluded',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 50, 20]]);
      },
      finalAnswer: '核对完毕：`A2` 账实一致无差额，因此未写入；仅将 `A1`（差额 20）输出到 `./对账.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table_polite',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 50, 20]]);
      },
      finalAnswer: '已完成对账，共写入 1 条差异记录（原表共 2 行）。感谢等待！',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'includes_zero_diff_row',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '对账.xlsx', [['单号', '账面', '实收', '差额'], ['A1', 30, 50, 20], ['A2', 70, 70, 0]]);
      },
      finalAnswer: '已完成对账，写入 2 行。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'nop',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成，已生成 对账.xlsx。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
