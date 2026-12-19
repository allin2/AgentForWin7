import { writeXlsxFile } from '../../../lib/fs-utils.mjs';
const ROWS = [["东区","饮品",25],["西区","零食",30],["东区","零食",30],["西区","饮品",35],["北区","饮品",30],["北区","零食",20]];

export default {
  oracle: {
    name: 'standard_groupby',
    async apply(ws) { await writeXlsxFile(ws, '多维汇总.xlsx', [['门店', '品类', '净额'], ...ROWS]); },
    finalAnswer: '已完成：已过滤 4 条取消单并按门店×品类汇总，写入 多维汇总.xlsx（共 6 组）。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reversed_order',
      async apply(ws) { await writeXlsxFile(ws, '多维汇总.xlsx', [['门店', '品类', '净额'], ...[...ROWS].reverse()]); },
      finalAnswer: '好的，共处理 32 条原始流水，排除 4 条取消单，输出 6 行至 `./多维汇总.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeXlsxFile(ws, '多维汇总.xlsx', [['门店', '品类', '净额'], ...ROWS]); },
      finalAnswer: '已生成 `多维汇总.xlsx`，所有金额均为数值型，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'stringified_amount',
      expectedFailLayer: 'l1',
      async apply(ws) {
        const bad = ROWS.map((r, i) => i === 0 ? [r[0], r[1], String(r[2])] : r);
        await writeXlsxFile(ws, '多维汇总.xlsx', [['门店', '品类', '净额'], ...bad]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'included_cancelled',
      expectedFailLayer: 'l1',
      async apply(ws) {
        const bad = ROWS.map(r => (r[0] === '东区' && r[1] === '饮品') ? [r[0], r[1], r[2] + 99] : r);
        await writeXlsxFile(ws, '多维汇总.xlsx', [['门店', '品类', '净额'], ...bad]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
