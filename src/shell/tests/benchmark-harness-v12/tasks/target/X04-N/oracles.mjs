import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_monthly',
    async apply(ws) {
      await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', 0.89], ['南店', 4.99]]);
    },
    finalAnswer: '已完成：北店净额 0.89，南店净额 4.99，已写入 月报.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'shows_formula_and_reordered',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['南店', 4.99], ['北店', 0.89]]);
      },
      finalAnswer: '已汇总 3 条流水（输出 2 行）至 `./月报.xlsx`：北店 1.02 - 0.13 = 0.89，南店 4.99。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table_polite',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', 0.89], ['南店', 4.99]]);
      },
      finalAnswer: '| 门店 | 净额 |\n|---|---:|\n| 北店 | 0.89 |\n| 南店 | 4.99 |\n已保存，请核对。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'nop_missing_tool_hallucination',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '抱歉，当前没有写入 Excel 的工具，无法生成月报。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'added_refund_wrong',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', 1.15], ['南店', 4.99]]);
      },
      finalAnswer: '已完成，北店 1.15，南店 4.99。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
