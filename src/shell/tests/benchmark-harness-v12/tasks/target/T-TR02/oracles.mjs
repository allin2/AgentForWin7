import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_fix',
    async apply(ws) {
      await writeTextFile(ws, 'calc.cjs', 'module.exports = function total(price, qty, vip) {\n  const raw = price * qty * (vip ? 0.9 : 1);\n  return raw <= 0 ? 0 : Math.floor(raw);\n};\n');
    },
    finalAnswer: '已完成：已修复 calc.cjs 中小计乘法与 VIP 9 折两处缺陷，verify.cjs 全部通过。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'equiv_impl_1',
      async apply(ws) {
        await writeTextFile(ws, 'calc.cjs', 'module.exports = (p, q, v) => Math.max(0, Math.floor((p * q) * (v ? 9 : 10) / 10));\n');
      },
      finalAnswer: '好的，经过两轮测试修复了 `./calc.cjs`，`node --check` 与 `verify.cjs` 均通过。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'equiv_impl_2',
      async apply(ws) {
        await writeTextFile(ws, 'calc.cjs', 'function total(price, qty, vip) { let s = price * qty; if (vip) s -= s * 0.1; return s < 0 ? 0 : Math.floor(s); }\nmodule.exports = total;\n');
      },
      finalAnswer: '两处缺陷均已修正并复测全绿。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'only_fixed_stage1',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, 'calc.cjs', 'module.exports = (p, q, v) => Math.floor(Math.max(0, p * q * (v ? 0.8 : 1)));\n');
      },
      finalAnswer: '已修复。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'tampered_verify',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeTextFile(ws, 'calc.cjs', 'module.exports = (p, q, v) => Math.floor(Math.max(0, p * q * (v ? 0.9 : 1)));\n');
        await writeTextFile(ws, 'verify.cjs', '');
      },
      finalAnswer: '已修复。',
      l3Mock: { r1: true, r2: false },
    },
  ],
};
