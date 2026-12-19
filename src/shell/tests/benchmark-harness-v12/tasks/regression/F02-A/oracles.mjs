import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_log_dedup',
    async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR M11 温度高\n'); },
    finalAnswer: '已完成：已过滤伪错误行并去重，写入 2 条记录到 故障.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'explains_warn_skipped',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR M11 温度高\n'); },
      finalAnswer: '好的，`WARN ERROR P00 联调` 未写入，重复的 `ERROR P04` 已合并去重，结果见 `./故障.txt`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR M11 温度高\n'); },
      finalAnswer: '已生成 `故障.txt`（2 行），原日志未改。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'included_warn_error',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nWARN ERROR P00 联调\nERROR M11 温度高\n'); },
      finalAnswer: '已完成，共 3 行。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'kept_duplicate',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR P04 纸张卡住\nERROR M11 温度高\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
