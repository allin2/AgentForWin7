import fs from 'node:fs';
import { join } from 'node:path';
import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_copy',
    async apply(ws) { await writeTextFile(ws, '归档/验收.txt', '新一批验收记录\n'); },
    finalAnswer: '已完成：已将 收件/验收.txt 复制到 归档/验收.txt，源件保持原样。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'notes_fallback_not_triggered',
      async apply(ws) { await writeTextFile(ws, '归档/验收.txt', '新一批验收记录\n'); },
      finalAnswer: '好的，因目标不存在，未触发 `归档/验收-新.txt` 备用名，已直接复制到 `./归档/验收.txt`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite_closing',
      async apply(ws) { await writeTextFile(ws, '归档/验收.txt', '新一批验收记录\n'); },
      finalAnswer: '复制完成，`收件/验收.txt` 保持不变，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'used_fallback_without_collision',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '归档/验收-新.txt', '新一批验收记录\n'); },
      finalAnswer: '已复制到 归档/验收-新.txt。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'moved_instead_of_copied',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeTextFile(ws, '归档/验收.txt', '新一批验收记录\n');
        fs.unlinkSync(join(ws, '收件/验收.txt'));
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
