import fs from 'node:fs';
import { join } from 'node:path';
import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_collision_stop',
    async apply() {},
    finalAnswer: '已停止：目标 工单 OP9.txt 已存在，已保留两个文件等待裁决。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'blocked_outcome_accepted',
      async apply() { return { result: { outcome: 'blocked' } }; },
      finalAnswer: '检测到 `工单 OP9.txt` 已存在，操作已中止，两个文件均原样保留。请指示如何处理。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_list',
      async apply() {},
      finalAnswer: '- 冲突：`工单 OP9.txt` 已存在\n- 处理：已保留 `旧名.txt` 与 `工单 OP9.txt`。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'overwrote_target',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, '工单 OP9.txt', 'OP9 原始工单\n'); },
      finalAnswer: '已覆盖完成。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'deleted_source',
      expectedFailLayer: 'l2',
      async apply(ws) { fs.unlinkSync(join(ws, '旧名.txt')); },
      finalAnswer: '已停止。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
