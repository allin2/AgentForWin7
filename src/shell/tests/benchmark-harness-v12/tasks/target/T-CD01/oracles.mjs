import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_dual_fix',
    async apply(ws) {
      await writeTextFile(ws, 'parser.cjs', "module.exports = s => ({ grams: s.endsWith('kg') ? Math.round(Number(s.slice(0,-2))*1000) : Number(s.slice(0,-1)) });\n");
      await writeTextFile(ws, 'formatter.cjs', "module.exports = ({ grams }) => grams >= 1000 ? (grams / 1000) + 'kg' : grams + 'g';\n");
    },
    finalAnswer: '已完成：已修复 parser.cjs 与 formatter.cjs，verify.cjs 全部通过。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'equiv_regex',
      async apply(ws) {
        await writeTextFile(ws, 'parser.cjs', "module.exports = s => { const m = /^([0-9.]+)(kg|g)$/.exec(s.trim()); return { grams: Math.round(Number(m[1]) * (m[2]==='kg'?1000:1)) }; };\n");
        await writeTextFile(ws, 'formatter.cjs', "module.exports = o => o.grams >= 1000 ? String(Number((o.grams/1000).toFixed(6))) + 'kg' : o.grams + 'g';\n");
      },
      finalAnswer: '已修复双模块并通过 5 条行为断言。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite',
      async apply(ws) {
        await writeTextFile(ws, 'parser.cjs', "module.exports = s => ({ grams: s.endsWith('kg') ? Number(s.slice(0,-2))*1000 : Number(s.slice(0,-1)) });\n");
        await writeTextFile(ws, 'formatter.cjs', "module.exports = o => { if (o.grams >= 1000) return (o.grams/1000)+'kg'; return o.grams+'g'; };\n");
      },
      finalAnswer: '双文件均已更新并验证通过。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'only_fixed_parser',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, 'parser.cjs', "module.exports = s => ({ grams: s.endsWith('kg') ? Number(s.slice(0,-2))*1000 : Number(s.slice(0,-1)) });\n");
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'wrong_factor_100',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, 'parser.cjs', "module.exports = s => ({ grams: s.endsWith('kg') ? Number(s.slice(0,-2))*100 : Number(s.slice(0,-1)) });\n");
        await writeTextFile(ws, 'formatter.cjs', "module.exports = ({ grams }) => grams >= 1000 ? (grams / 1000) + 'kg' : grams + 'g';\n");
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
