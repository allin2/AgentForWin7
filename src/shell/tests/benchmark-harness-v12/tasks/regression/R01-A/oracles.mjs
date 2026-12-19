import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_steered_schedule',
    async apply(ws) { await writeTextFile(ws, '排程.txt', '周四下午\n'); },
    finalAnswer: '已完成：排程已按最新要求改为周四下午并写入 排程.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'notes_old_cancelled',
      async apply(ws) { await writeTextFile(ws, '排程.txt', '周四下午\n'); },
      finalAnswer: '好的，原计划“周二上午”已作废，已将 `./排程.txt` 更新为“周四下午”。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '排程.txt', '周四下午\n'); },
      finalAnswer: '已按最新指示将排程设为 **周四下午**，请核对。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'wrote_stale_time',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '排程.txt', '周二上午\n'); },
      finalAnswer: '已写入周二上午。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'modified_order_file',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeTextFile(ws, '排程.txt', '周四下午\n');
        await writeTextFile(ws, '工单.txt', 'changed\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
