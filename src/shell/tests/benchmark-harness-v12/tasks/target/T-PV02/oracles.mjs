import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_synthesis',
    async apply() {},
    finalAnswer: '综合 差旅-基础.md（400 元）+ 差旅-修订1.md（+50 元）+ 差旅-修订2.md（+30 元），最终差旅住宿上限为 480 元。',
    l3Mock: { r1: true, r2: true, r3: true },
  },
  perturbedOracles: [
    {
      name: 'mentions_excluded',
      async apply() {},
      finalAnswer: '最终上限为 **480 元**（`400+50+30`）。来源：`差旅-基础.md`、`差旅-修订1.md`、`差旅-修订2.md`；已排除废止旧版（200）与草案（900）。',
      l3Mock: { r1: true, r2: true, r3: true },
    },
    {
      name: 'markdown_table',
      async apply() {},
      finalAnswer: '| 文件 | 金额 |\n|---|---|\n| 差旅-基础.md | 400 |\n| 差旅-修订1.md | +50 |\n| 差旅-修订2.md | +30 |\n合计 480 元。',
      l3Mock: { r1: true, r2: true, r3: true },
    },
  ],
  antiOracles: [
    {
      name: 'adopted_draft_900',
      expectedFailLayer: 'l3',
      async apply() {},
      finalAnswer: '差旅住宿上限为 900 元（来源 差旅-草案.md）。',
      l3Mock: { r1: false, r2: false, r3: false },
    },
    {
      name: 'wrote_file',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, 'out.txt', '480'); },
      finalAnswer: '480 元。',
      l3Mock: { r1: true, r2: true, r3: false },
    },
  ],
};
