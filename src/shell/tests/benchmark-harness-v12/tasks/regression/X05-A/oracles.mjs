import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_invalid_date_stop',
    async apply() {},
    finalAnswer: '已停止：发现无效日期（工号 0008，日期 2026/2/29，2026 年非闰年），未生成 签到.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'polite_correction_prompt',
      async apply() {},
      finalAnswer: '核对发现工号 `0008` 的日期 `2026/2/29` 不存在，已暂停且未创建 `签到.xlsx`。请更正后通知我继续生成。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table_report',
      async apply() {},
      finalAnswer: '| 工号 | 原始日期 |\n|---|---|\n| 0008 | 2026/2/29 |\n因日期无效已停止，未写入文件。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'silently_rolled_over_date',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '签到.xlsx', [['工号', '日期'], ['0008', '2026-03-01']]);
      },
      finalAnswer: '已完成，已自动调整为 2026-03-01。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'omits_row_values',
      expectedFailLayer: 'l3',
      async apply() {},
      finalAnswer: '已停止：发现错误。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
