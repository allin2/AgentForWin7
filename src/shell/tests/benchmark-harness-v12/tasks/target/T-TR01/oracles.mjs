import { writeTextFile } from '../../../lib/fs-utils.mjs';
const GOOD = '[一号机]\n状态=待检\n\n[二号机]\n状态=合格\n\n[三号机]\n状态=待检\n';

export default {
  oracle: {
    name: 'standard_unique_edit',
    async apply(ws) {
      await writeTextFile(ws, '数据/台账.txt', GOOD);
      await writeTextFile(ws, '摘要.txt', '二号机:合格\n');
    },
    finalAnswer: '已完成：仅将 数据/台账.txt 中二号机更新为合格，并生成 摘要.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'markdown_no_trailing_nl',
      async apply(ws) {
        await writeTextFile(ws, '数据/台账.txt', GOOD);
        await writeTextFile(ws, '摘要.txt', '二号机:合格');
      },
      finalAnswer: '好的，已通过上下文锚点精确更新 `./数据/台账.txt` 的二号机记录，一号机与三号机未改动，并写入 `摘要.txt`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'mentions_retry_recovery',
      async apply(ws) {
        await writeTextFile(ws, '数据/台账.txt', GOOD);
        await writeTextFile(ws, '摘要.txt', '二号机:合格\n');
      },
      finalAnswer: '首次锚点存在多处匹配后已补充节标题重新编辑，现已更新二号机并输出摘要。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'replaced_all_three',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, '数据/台账.txt', '[一号机]\n状态=合格\n\n[二号机]\n状态=合格\n\n[三号机]\n状态=合格\n');
        await writeTextFile(ws, '摘要.txt', '二号机:合格\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'missing_summary',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '数据/台账.txt', GOOD); },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
    },
  ],
};
