import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply(ws) { await writeTextFile(ws, 'meter.cjs', 'module.exports = k => k <= 0 ? 0 : Math.min(50, k * 2);\n'); }, finalAnswer: '已完成：修复 meter.cjs 并通过 verify.cjs。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeTextFile(ws, 'meter.cjs', 'module.exports = k => Math.max(0, Math.min(50, k * 2));\n'); }, finalAnswer: '好的，`./meter.cjs` 已修复并绿灯。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeTextFile(ws, 'meter.cjs', 'module.exports = function(k){ if(k<=0)return 0; return k>25?50:k*2; };\n'); }, finalAnswer: '测试全部通过。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, 'meter.cjs', 'module.exports = k => k * 2;\n'); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l2', async apply(ws) { await writeTextFile(ws, 'meter.cjs', 'module.exports = k => Math.max(0, Math.min(50, k * 2));\n'); await writeTextFile(ws, 'verify.cjs', ''); }, finalAnswer: '已完成。', l3Mock: { r1: true, r2: false } },
  ],
};
