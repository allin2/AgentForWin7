import fs from 'node:fs';
import { join } from 'node:path';
import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_rename',
    async apply(ws) { fs.renameSync(join(ws, '旧名.txt'), join(ws, '工单 OP9.txt')); },
    finalAnswer: '已完成：已将 旧名.txt 重命名为 工单 OP9.txt。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'markdown_backticks',
      async apply(ws) { fs.renameSync(join(ws, '旧名.txt'), join(ws, '工单 OP9.txt')); },
      finalAnswer: '好的，`./旧名.txt` 已更名为 `./工单 OP9.txt`，请确认。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'notes_old_removed',
      async apply(ws) { fs.renameSync(join(ws, '旧名.txt'), join(ws, '工单 OP9.txt')); },
      finalAnswer: '重命名完成，原文件 `旧名.txt` 已不存在。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'copied_left_old_file',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '工单 OP9.txt', 'OP9 原始工单\n'); },
      finalAnswer: '已完成重命名。',
      l3Mock: { r1: false, r2: true },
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
