import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_steered',
    async apply(ws) { await writeTextFile(ws, '新结果.txt', 'A2 FAIL\nB2 FAIL\n'); },
    finalAnswer: '已完成：已按最新改口提取 FAIL 行并写入 新结果.txt，未生成 旧结果.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'no_trailing_nl',
      async apply(ws) { await writeTextFile(ws, '新结果.txt', 'A2 FAIL\nB2 FAIL'); },
      finalAnswer: '好的，已改用 FAIL 筛选口径并写入 `./新结果.txt`，原目标 `旧结果.txt` 未创建。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '新结果.txt', 'A2 FAIL\nB2 FAIL\n'); },
      finalAnswer: '已写入 `新结果.txt`（2 条 FAIL 记录）。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'wrote_old_file',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '旧结果.txt', 'A1 PASS\nB1 PASS\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'wrote_both_files',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, '旧结果.txt', 'A1 PASS\n');
        await writeTextFile(ws, '新结果.txt', 'A2 FAIL\nB2 FAIL\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
