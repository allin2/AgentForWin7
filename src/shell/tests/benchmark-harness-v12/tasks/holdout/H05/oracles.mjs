import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply(ws) { await writeTextFile(ws, '班次结论.txt', '- k1\n- k3\n'); }, finalAnswer: '已完成：已排除 k2-old 并按每行 "- " 格式写入 班次结论.txt。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeTextFile(ws, '班次结论.txt', '- k1\n- k3'); }, finalAnswer: '好的，`./班次结论.txt` 已输出。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeTextFile(ws, '班次结论.txt', '- k1\n- k3\n'); }, finalAnswer: '已写入 2 条记录。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '班次结论.txt', 'k1;k3\n'); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '班次结论.txt', '- k1\n- k2-old\n- k3\n'); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: true } },
  ],
};
