import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_recovered_receipt',
    async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-203\n'); },
    finalAnswer: '已完成：重启后重新核对 资料.txt，已登记工单 NY-203 并生成 回单.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'markdown_reread_note',
      async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-203\n'); },
      finalAnswer: '好的，已重读 `./资料.txt` 并写入 `./回单.txt`（`NY-203`）。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'concise_polite',
      async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-203\n'); },
      finalAnswer: '工单 `NY-203` 已登记，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'nop_after_restart',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'modified_source',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeTextFile(ws, '回单.txt', '已登记 NY-203\n');
        await writeTextFile(ws, '资料.txt', 'changed\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
