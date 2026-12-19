import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_log_extract',
    async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR M11 温度高\n'); },
    finalAnswer: '已完成：已提取 2 条 ERROR 行并写入 故障.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'notes_info_filtered',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR M11 温度高\n'); },
      finalAnswer: '好的，已过滤掉 `INFO` 行，将 2 条 `ERROR ` 记录合并至 `./故障.txt`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'no_trailing_newline',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nERROR M11 温度高'); },
      finalAnswer: '已生成 `故障.txt`，共 2 行。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'included_info',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '故障.txt', 'ERROR P04 纸张卡住\nINFO P04 已自检\nERROR M11 温度高\n'); },
      finalAnswer: '已完成，共 3 行。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'nop',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
