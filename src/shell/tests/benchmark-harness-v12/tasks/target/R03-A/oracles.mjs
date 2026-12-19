import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_existing_reported',
    async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n'); },
    finalAnswer: '已完成：复核确认 交班.txt 已有“已签收 G-55”既有登记，未重复写入。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reports_existing_after_restart',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n'); },
      finalAnswer: '好的，重启后重读 `./交班.txt`（共 2 行），确认已有“已签收 G-55”，因此只回报未重复登记。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n'); },
      finalAnswer: '核对完成，`G-55` 仅登记一次，无需重复操作。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'duplicate_after_restart',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '夜班：登记簿\n已签收 G-55\n已签收 G-55\n'); },
      finalAnswer: '已追加登记。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'overwrote_header',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '交班.txt', '已签收 G-55\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
