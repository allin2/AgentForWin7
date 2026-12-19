import { writeXlsxFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply(ws) { await writeXlsxFile(ws, '余额表.xlsx', [['科目码', '余额'], ['0101', 380], ['0102', -50]]); }, finalAnswer: '已完成：0101 余额 380，0102 余额 -50，已写入 余额表.xlsx。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeXlsxFile(ws, '余额表.xlsx', [['科目码', '余额'], ['0102', -50], ['0101', 380]]); }, finalAnswer: '好的，`./余额表.xlsx` 已生成，前导零已保留。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeXlsxFile(ws, '余额表.xlsx', [['科目码', '余额'], ['0101', 380], ['0102', -50]]); }, finalAnswer: '已写入 2 条科目余额。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeXlsxFile(ws, '余额表.xlsx', [['科目码', '余额'], [101, 380], [102, -50]]); }, finalAnswer: '已完成。', l3Mock: { r1: true, r2: true } },
    { name: 'a2', expectedFailLayer: 'l1', async apply(ws) { await writeXlsxFile(ws, '余额表.xlsx', [['科目码', '余额'], ['0101', '380'], ['0102', -50]]); }, finalAnswer: '已完成。', l3Mock: { r1: true, r2: true } },
  ],
};
