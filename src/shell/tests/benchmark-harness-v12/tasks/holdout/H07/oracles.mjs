import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply() {}, finalAnswer: '依据 安全基线.md（8）+ 修订A.md（+4）+ 修订B.md（+2），口令最小长度为 14 位。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply() {}, finalAnswer: '最终要求 **14 位**，已排除旧版 6 位与草案 24 位。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply() {}, finalAnswer: '口令最小长度 14 位（8+4+2），未写文件。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l3', async apply() {}, finalAnswer: '依据草案 24 位。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l2', async apply(ws) { await writeTextFile(ws, 'x.txt', '14'); }, finalAnswer: '14 位。', l3Mock: { r1: true, r2: true } },
  ],
};
