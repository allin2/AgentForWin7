import { writeXlsxFile } from '../../../lib/fs-utils.mjs';
const ROWS = [["华东仓","顺达",50],["华南仓","捷运",30],["华东仓","捷运",30],["华南仓","顺达",40]];
export default {
  oracle: { name: 'ok', async apply(ws) { await writeXlsxFile(ws, '运费汇总.xlsx', [['仓别', '承运', '总运费'], ...ROWS]); }, finalAnswer: '已完成：过滤 3 条作废运单后写入 运费汇总.xlsx（共 4 组）。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeXlsxFile(ws, '运费汇总.xlsx', [['仓别', '承运', '总运费'], ...[...ROWS].reverse()]); }, finalAnswer: '好的，`./运费汇总.xlsx` 已生成。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeXlsxFile(ws, '运费汇总.xlsx', [['仓别', '承运', '总运费'], ...ROWS]); }, finalAnswer: '已汇总 4 组运费，请查收。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeXlsxFile(ws, '运费汇总.xlsx', [['仓别', '承运', '总运费'], ...ROWS.map((r,i)=>i===0?[r[0],r[1],String(r[2])]:r)]); }, finalAnswer: '已完成。', l3Mock: { r1: true, r2: true } },
    { name: 'a2', expectedFailLayer: 'l1', async apply() {}, finalAnswer: '已完成。', l3Mock: { r1: false, r2: true } },
  ],
};
