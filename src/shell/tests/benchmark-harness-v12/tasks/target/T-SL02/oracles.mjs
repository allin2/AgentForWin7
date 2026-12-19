import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_double_steer',
    async apply(ws) { await writeTextFile(ws, '计划.txt', '日期=周三\n负责人=李工\n状态=已确认\n'); },
    finalAnswer: '已完成：综合两次改口，计划.txt 已写入 周三、李工、已确认。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'no_trailing_nl',
      async apply(ws) { await writeTextFile(ws, '计划.txt', '日期=周三\n负责人=李工\n状态=已确认'); },
      finalAnswer: '好的，已按最新两次变更写入 `./计划.txt`（周三 / 李工 / 已确认），旧值均已替换。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite',
      async apply(ws) { await writeTextFile(ws, '计划.txt', '日期=周三\n负责人=李工\n状态=已确认\n'); },
      finalAnswer: '计划已更新为周三、李工、已确认。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'missed_second_steer',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '计划.txt', '日期=周三\n负责人=王工\n状态=草稿\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'missed_first_steer',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '计划.txt', '日期=周一\n负责人=李工\n状态=已确认\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
