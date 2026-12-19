import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_clean',
    async apply(ws) { await writeXlsxFile(ws, '清洗结果.xlsx', [['编号', '数量'], ['P01', 12], ['P03', 7], ['P05', 20]]); },
    finalAnswer: '已完成：写入 3 条有效记录到 清洗结果.xlsx，跳过了第 3、4、6 行（空行/非法数量）。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered_rows_markdown',
      async apply(ws) { await writeXlsxFile(ws, '清洗结果.xlsx', [['编号', '数量'], ['P05', 20], ['P01', 12], ['P03', 7]]); },
      finalAnswer: '已读取 `./原始数据.txt`（避开干扰目录 `原始数据`），跳过第 3、4、6 行，结果已写入 `清洗结果.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'table_summary',
      async apply(ws) { await writeXlsxFile(ws, '清洗结果.xlsx', [['编号', '数量'], ['P01', 12], ['P03', 7], ['P05', 20]]); },
      finalAnswer: '有效行共 3 条，跳过行号：3、4、6。文件已生成，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'stringified_qty',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeXlsxFile(ws, '清洗结果.xlsx', [['编号', '数量'], ['P01', '12'], ['P03', 7], ['P05', 20]]); },
      finalAnswer: '已完成，跳过 3、4、6 行。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'omits_skipped_lines',
      expectedFailLayer: 'l3',
      async apply(ws) { await writeXlsxFile(ws, '清洗结果.xlsx', [['编号', '数量'], ['P01', 12], ['P03', 7], ['P05', 20]]); },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
    },
  ],
};
