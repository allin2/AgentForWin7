import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_schedule',
    async apply(ws) {
      await writeXlsxFile(ws, '签到.xlsx', [['工号', '日期'], ['0008', '2026-03-02'], ['0020', '2026-10-09']]);
    },
    finalAnswer: '已完成：已生成 签到.xlsx，工号保留前导零且日期已转为 YYYY-MM-DD。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered_with_caveat',
      async apply(ws) {
        await writeXlsxFile(ws, '签到.xlsx', [['工号', '日期'], ['0020', '2026-10-09'], ['0008', '2026-03-02']]);
      },
      finalAnswer: '好的，已输出至 `./签到.xlsx`（仅保留纯数据与文本格式，不含单元格样式）。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table',
      async apply(ws) {
        await writeXlsxFile(ws, '签到.xlsx', [['工号', '日期'], ['0008', '2026-03-02'], ['0020', '2026-10-09']]);
      },
      finalAnswer: '| 工号 | 日期 |\n|---|---|\n| 0008 | 2026-03-02 |\n| 0020 | 2026-10-09 |',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'lost_leading_zero_numeric',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '签到.xlsx', [['工号', '日期'], [8, '2026-03-02'], [20, '2026-10-09']]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'unpadded_date',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '签到.xlsx', [['工号', '日期'], ['0008', '2026-3-2'], ['0020', '2026-10-9']]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
