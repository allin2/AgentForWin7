import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply(ws) { await writeTextFile(ws, '终版通知.txt', 'M2 加急\nM4 加急\n'); }, finalAnswer: '已完成：已按改口筛选加急行写入 终版通知.txt，未生成 初版通知.txt。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeTextFile(ws, '终版通知.txt', 'M2 加急\nM4 加急'); }, finalAnswer: '好的，`./终版通知.txt` 已写入 2 条加急记录。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeTextFile(ws, '终版通知.txt', 'M2 加急\nM4 加急\n'); }, finalAnswer: '已按最新要求输出。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '初版通知.txt', 'M1 高优\n'); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l1', async apply() {}, finalAnswer: '已完成。', l3Mock: { r1: false, r2: true } },
  ],
};
