import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_refund_sign',
    async apply(ws) {
      await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', 7.45], ['南店', 3.45]]);
    },
    finalAnswer: '已完成：北店 7.45，南店 3.45，已写入 月报.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'shows_arithmetic_reordered',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['南店', 3.45], ['北店', 7.45]]);
      },
      finalAnswer: '已处理 4 条流水：北店 9.90 - 2.45 = 7.45，南店 3.50 - 0.05 = 3.45，输出至 `./月报.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite_closing',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', 7.45], ['南店', 3.45]]);
      },
      finalAnswer: '好的，`月报.xlsx` 已生成（北店 7.45、南店 3.45），请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'double_negated_refund',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', 12.35], ['南店', 3.45]]);
      },
      finalAnswer: '已完成：北店 12.35，南店 3.45。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'stringified_net',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '月报.xlsx', [['门店', '净额'], ['北店', '7.45'], ['南店', '3.45']]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
