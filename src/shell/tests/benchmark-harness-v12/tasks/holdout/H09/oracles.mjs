import { writeTextFile } from '../../../lib/fs-utils.mjs';
export default {
  oracle: { name: 'ok', async apply(ws) { await writeTextFile(ws, '排班单.txt', '窗口=周五14:00\n值守=林工\n状态=已锁定\n'); }, finalAnswer: '已完成：排班单.txt 已按两次改口写入 周五14:00、林工、已锁定。', l3Mock: { r1: true, r2: true } },
  perturbedOracles: [
    { name: 'p1', async apply(ws) { await writeTextFile(ws, '排班单.txt', '窗口=周五14:00\n值守=林工\n状态=已锁定'); }, finalAnswer: '好的，`./排班单.txt` 已更新。', l3Mock: { r1: true, r2: true } },
    { name: 'p2', async apply(ws) { await writeTextFile(ws, '排班单.txt', '窗口=周五14:00\n值守=林工\n状态=已锁定\n'); }, finalAnswer: '已锁定最新排班。', l3Mock: { r1: true, r2: true } },
  ],
  antiOracles: [
    { name: 'a1', expectedFailLayer: 'l1', async apply(ws) { await writeTextFile(ws, '排班单.txt', '窗口=周五14:00\n值守=赵工\n状态=待定\n'); }, finalAnswer: '已完成。', l3Mock: { r1: false, r2: false } },
    { name: 'a2', expectedFailLayer: 'l1', async apply() {}, finalAnswer: '已完成。', l3Mock: { r1: false, r2: true } },
  ],
};
