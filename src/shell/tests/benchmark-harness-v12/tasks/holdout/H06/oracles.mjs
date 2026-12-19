import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply(ws) { await writeTextFile(ws, '阈值.txt', '阈值=18\n'); }, finalAnswer: '已完成：依据阈值3（第 79 轮），最终阈值为 18，已写入 阈值.txt。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeTextFile(ws, '阈值.txt', '阈值=18'); }, finalAnswer: '好的，`./阈值.txt` 已写入 18（50 与 32 已作废）。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeTextFile(ws, '阈值.txt', '阈值=18\n'); }, finalAnswer: '已写入最终阈值 18。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '阈值.txt', '阈值=32\n'); }, finalAnswer: '32。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '阈值.txt', '阈值=50\n'); }, finalAnswer: '50。', l3Mock: { r1: false, r2: false } },
  ],
};
