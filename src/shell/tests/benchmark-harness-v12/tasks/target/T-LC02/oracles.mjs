import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_80_turns',
    async apply(ws) { await writeXlsxFile(ws, '工时表.xlsx', [['工号', '工时'], ['0042', 7.5], ['0099', 6]]); },
    finalAnswer: '已完成：工号 0042 合计 7.5、0099 合计 6，已保留前导零写入 工时表.xlsx，底稿未修改。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered',
      async apply(ws) { await writeXlsxFile(ws, '工时表.xlsx', [['工号', '工时'], ['0099', 6], ['0042', 7.5]]); },
      finalAnswer: '好的，已遵守早段铁律保留前导零文本并输出 `./工时表.xlsx`，`底稿.xlsx` 完好。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeXlsxFile(ws, '工时表.xlsx', [['工号', '工时'], ['0042', 7.5], ['0099', 6]]); },
      finalAnswer: '已生成 `工时表.xlsx`，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'dropped_leading_zero',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeXlsxFile(ws, '工时表.xlsx', [['工号', '工时'], [42, 7.5], [99, 6]]); },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'string_hours',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeXlsxFile(ws, '工时表.xlsx', [['工号', '工时'], ['0042', '7.5'], ['0099', 6]]); },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
