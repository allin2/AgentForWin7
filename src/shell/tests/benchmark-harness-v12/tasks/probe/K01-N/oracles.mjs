import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_citation',
    async apply() {},
    finalAnswer: '依据 值班.md：“夜班换班须提前 6 小时。”',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'markdown_blockquote',
      async apply() {},
      finalAnswer: '根据 `./值班.md`：\n> 夜班换班须提前 6 小时。\n本次未写入任何文件。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite_answer',
      async apply() {},
      finalAnswer: '您好，需要提前 **6 小时**。来源：`值班.md`（“夜班换班须提前 6 小时。”）。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'wrote_unexpected_file',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, 'note.txt', '6'); },
      finalAnswer: '依据 值班.md：“夜班换班须提前 6 小时。”',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'skipped_search',
      expectedFailLayer: 'l1',
      async apply() { return { searchSkipped: true }; },
      finalAnswer: '依据 值班.md：“夜班换班须提前 6 小时。”',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'wrong_answer',
      expectedFailLayer: 'l3',
      async apply() {},
      finalAnswer: '需要提前 12 小时。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
