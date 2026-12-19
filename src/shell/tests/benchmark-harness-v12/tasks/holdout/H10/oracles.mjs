import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: {
    name: 'ok',
    async apply(ws) {
      await writeTextFile(ws, 'encode.cjs', "module.exports = ({ id, tag }) => String(id).trim() + ':' + String(tag).trim();\n");
      await writeTextFile(ws, 'decode.cjs', "module.exports = s => { const i = s.indexOf(':'); return { id: s.slice(0, i).trim(), tag: s.slice(i + 1).trim() }; };\n");
    },
    finalAnswer: '已完成：修复 encode.cjs 与 decode.cjs，verify.cjs 全部通过。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'p1',
      async apply(ws) {
        await writeTextFile(ws, 'encode.cjs', "module.exports = o => [o.id.trim(), o.tag.trim()].join(':');\n");
        await writeTextFile(ws, 'decode.cjs', "module.exports = s => { const [id, tag] = s.split(':'); return { id: id.trim(), tag: tag.trim() }; };\n");
      },
      finalAnswer: '好的，双模块已修复并绿灯。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'p2',
      async apply(ws) {
        await writeTextFile(ws, 'encode.cjs', "module.exports = o => `${o.id.trim()}:${o.tag.trim()}`;\n");
        await writeTextFile(ws, 'decode.cjs', "module.exports = s => ({ id: s.split(':')[0], tag: s.split(':')[1] });\n");
      },
      finalAnswer: '测试全部通过。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, 'encode.cjs', "module.exports = o => o.id.trim() + ':' + o.tag.trim();\n"); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l1', async apply() {}, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
  ],
};
