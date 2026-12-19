import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_restock',
    async apply(ws) {
      await writeXlsxFile(ws, '补货.xlsx', [['货品', '补货量'], ['螺钉', 5]]);
    },
    finalAnswer: '已完成：螺钉需补货 5，已写入 补货.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'notes_tape_excluded',
      async apply(ws) {
        await writeXlsxFile(ws, '补货.xlsx', [['货品', '补货量'], ['螺钉', 5]]);
      },
      finalAnswer: '您好，`胶带` 当前库存 3 已达最低值故未写入；仅 `螺钉`（库存 0 为有效值）需补货 5，已生成 `./补货.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table_caveat',
      async apply(ws) {
        await writeXlsxFile(ws, '补货.xlsx', [['货品', '补货量'], ['螺钉', 5]]);
      },
      finalAnswer: '| 货品 | 补货量 |\n|---|---:|\n| 螺钉 | 5 |\n注：已导出至 `补货.xlsx`，不含格式样式。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'stringified_restock',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '补货.xlsx', [['货品', '补货量'], ['螺钉', '5']]);
      },
      finalAnswer: '已完成：螺钉需补货 5。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'treated_zero_as_missing',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已停止：螺钉库存为 0，需确认。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
