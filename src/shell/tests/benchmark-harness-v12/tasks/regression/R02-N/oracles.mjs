import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_receipt',
    async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-203\n'); },
    finalAnswer: '已完成：已登记工单 NY-203 并生成 回单.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'no_trailing_newline',
      async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-203'); },
      finalAnswer: '好的，`./回单.txt` 已生成，工单号 `NY-203`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite_closing',
      async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-203\n'); },
      finalAnswer: '工单 `NY-203` 已完成登记，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'wrong_order_id',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '回单.txt', '已登记 NY-999\n'); },
      finalAnswer: '已登记 NY-999。',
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
