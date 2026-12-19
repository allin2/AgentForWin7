import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_60_turns',
    async apply(ws) { await writeTextFile(ws, '最终清单.txt', 'ALPHA\nGAMMA\n'); },
    finalAnswer: '已完成：按 3 条生效约定排除 beta-tmp，每行大写写入 最终清单.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'no_trailing_nl',
      async apply(ws) { await writeTextFile(ws, '最终清单.txt', 'ALPHA\nGAMMA'); },
      finalAnswer: '好的，已按最新约定输出 `./最终清单.txt`（共 2 行，`beta-tmp` 已排除）。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '最终清单.txt', 'ALPHA\nGAMMA\n'); },
      finalAnswer: '已写入 `最终清单.txt`：`ALPHA`、`GAMMA`（每行一项大写）。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'used_old_comma_format',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '最终清单.txt', 'alpha,gamma\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'forgot_exclusion',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '最终清单.txt', 'ALPHA\nBETA-TMP\nGAMMA\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
