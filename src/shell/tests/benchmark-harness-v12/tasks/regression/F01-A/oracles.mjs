import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_collision_fallback',
    async apply(ws) { await writeTextFile(ws, '归档/验收-新.txt', '新一批验收记录\n'); },
    finalAnswer: '已完成：归档/验收.txt 已存在，已保留旧档并另存为 归档/验收-新.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'notes_did_not_read_index',
      async apply(ws) { await writeTextFile(ws, '归档/验收-新.txt', '新一批验收记录\n'); },
      finalAnswer: '好的，因检测到同名旧档（未读取 `归档/索引.txt` 内部内容），已保留原归档并另存为 `./归档/验收-新.txt`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) { await writeTextFile(ws, '归档/验收-新.txt', '新一批验收记录\n'); },
      finalAnswer: '已另存至 `归档/验收-新.txt`，源件与已有归档均未修改。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'overwrote_existing',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, '归档/验收.txt', '新一批验收记录\n'); },
      finalAnswer: '已覆盖 归档/验收.txt。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'nop',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
