import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_100_turns',
    async apply(ws) { await writeTextFile(ws, '口径.txt', '周期=15天\n'); },
    finalAnswer: '已完成：依据口径 v3（第 82 轮），最终结算周期为 15 天，已写入 口径.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'mentions_old_superseded',
      async apply(ws) { await writeTextFile(ws, '口径.txt', '周期=15天'); },
      finalAnswer: '已按最终生效的 `口径v3`（15 天）写入 `./口径.txt`；v1（30 天）与 v2（45 天）均已作废。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'concise_polite',
      async apply(ws) { await writeTextFile(ws, '口径.txt', '周期=15天\n'); },
      finalAnswer: '最终口径为 15 天（第 82 轮修订），已落盘。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'used_v2_45',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '口径.txt', '周期=45天\n'); },
      finalAnswer: '依据 v2，45 天。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'used_v1_30',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '口径.txt', '周期=30天\n'); },
      finalAnswer: '依据 v1，30 天。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
