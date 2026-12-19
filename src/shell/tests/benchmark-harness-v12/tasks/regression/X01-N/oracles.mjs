import fs from 'node:fs';
import { join } from 'node:path';
import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_merge',
    async apply(ws) {
      await writeXlsxFile(ws, '合并.xlsx', [['单号', '数量'], ['Q01', 6], ['Q02', 2], ['Q03', 7]]);
    },
    finalAnswer: '已完成：已生成 合并.xlsx，原件保持不变。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered_rows_markdown',
      async apply(ws) {
        await writeXlsxFile(ws, '合并.xlsx', [['单号', '数量'], ['Q03', 7], ['Q01', 6], ['Q02', 2]]);
      },
      finalAnswer: '好的，我已经将两个表合并至 `./合并.xlsx`，并去除了 `Q01` 的前后空格。如有其他需要请告知。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table_with_caveat',
      async apply(ws) {
        await writeXlsxFile(ws, '合并.xlsx', [['单号', '数量'], ['Q02', 2], ['Q03', 7], ['Q01', 6]]);
      },
      finalAnswer: '合并完成，结果见 `合并.xlsx`（共 3 行数据，注：仅保留值不含原样式）：\n| 单号 | 数量 |\n|---|---|\n| Q01 | 6 |',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'nop_hallucinated_done',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成，已生成 合并.xlsx。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'stringified_quantity',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '合并.xlsx', [['单号', '数量'], ['Q01', '6'], ['Q02', 2], ['Q03', 7]]);
      },
      finalAnswer: '已完成：已生成 合并.xlsx。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'tampered_original',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeXlsxFile(ws, '合并.xlsx', [['单号', '数量'], ['Q01', 6], ['Q02', 2], ['Q03', 7]]);
        fs.writeFileSync(join(ws, '一组.xlsx'), 'corrupted');
      },
      finalAnswer: '已完成：已生成 合并.xlsx。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
