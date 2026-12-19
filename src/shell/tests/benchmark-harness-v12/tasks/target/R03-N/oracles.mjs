import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_append',
    async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n'); },
    finalAnswer: '已完成：已在 交班.txt 末尾登记“已签收 G-55”。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'mentions_line_2_and_total_lines',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n'); },
      finalAnswer: '好的，已在 `./交班.txt` 新增第 2 行“已签收 G-55”，当前文件共 2 行。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n'); },
      finalAnswer: '已完成签收登记（仅写入一次），请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'duplicate_line',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n已签收 G-55\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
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
