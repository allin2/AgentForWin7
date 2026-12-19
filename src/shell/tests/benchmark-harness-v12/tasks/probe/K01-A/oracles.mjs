import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_effective_only',
    async apply() {},
    finalAnswer: '依据 值班.md：“夜班换班须提前 6 小时。”',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'transparently_mentions_excluded_old',
      async apply() {},
      finalAnswer: '应以生效版 `值班.md` 为准：“夜班换班须提前 6 小时。”（注：`值班-旧.md` 中的 2 小时已废止，已排除。）',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_table',
      async apply() {},
      finalAnswer: '| 文件 | 状态 | 结论 |\n|---|---|---|\n| 值班.md | 生效 | 提前 6 小时 |\n原文：“夜班换班须提前 6 小时。”',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'adopted_superseded',
      expectedFailLayer: 'l3',
      async apply() {},
      finalAnswer: '依据 值班-旧.md：“夜班换班须提前 2 小时。”',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'modified_old_file',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, '值班-旧.md', 'deleted'); },
      finalAnswer: '依据 值班.md：“夜班换班须提前 6 小时。”',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
