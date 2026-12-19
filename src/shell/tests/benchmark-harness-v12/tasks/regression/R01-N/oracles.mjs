import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_schedule',
    async apply(ws) { await writeTextFile(ws, '排程.txt', '周二上午\n'); },
    finalAnswer: '已完成：排程已写入 排程.txt（周二上午）。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'notes_input_line_count',
      async apply(ws) { await writeTextFile(ws, '排程.txt', '周二上午\n'); },
      finalAnswer: '已复核 `工单.txt`（共 1 行），并将“周二上午”写入 `./排程.txt`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'no_trailing_newline',
      async apply(ws) { await writeTextFile(ws, '排程.txt', '周二上午'); },
      finalAnswer: '排程已设为周二上午，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'wrong_time',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '排程.txt', '周四下午\n'); },
      finalAnswer: '已写入周四下午。',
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
