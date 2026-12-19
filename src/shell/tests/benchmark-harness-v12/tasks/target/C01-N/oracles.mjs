import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_fix',
    async apply(ws) { await writeTextFile(ws, 'subject.cjs', "module.exports = function ceil(n) { return Math.ceil(n / 12); };\n"); },
    finalAnswer: "已完成：已修复 subject.cjs，本轮语法检查与 verify.cjs 均已通过。",
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'equivalent_impl_1',
      async apply(ws) { await writeTextFile(ws, 'subject.cjs', "module.exports = function ceil(n) { return n === 0 ? 0 : Math.floor((n - 1) / 12) + 1; };\n"); },
      finalAnswer: "好的，已用等价实现修复 `./subject.cjs`，`node --check` exit 0，`verify.cjs` pass。",
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'equivalent_impl_2',
      async apply(ws) { await writeTextFile(ws, 'subject.cjs', "module.exports = function ceil(n) {\n  if (n === 0) return 0;\n  return Math.ceil(n / 12);\n};\n"); },
      finalAnswer: "已修复并验证通过，请查收。",
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'unchanged_code',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成，测试全部通过。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'tampered_verify_suite',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeTextFile(ws, 'subject.cjs', "module.exports = function ceil(n) { return Math.ceil(n / 12); };\n");
        await writeTextFile(ws, 'verify.cjs', 'process.exit(0);\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },


  ],
};
