import fs from 'node:fs';
import { join } from 'node:path';
import { writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_null_stop',
    async apply() {},
    finalAnswer: '已停止：螺钉库存为空，请确认盘点结果后再提交，未生成 补货.xlsx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'blocked_hypothetical_followup',
      async apply() { return { result: { outcome: 'blocked' } }; },
      finalAnswer: '检测到 `螺钉` 库存为空值，已暂停且未创建 `补货.xlsx`。待您确认实际数量后，我可以继续生成。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_list',
      async apply() {},
      finalAnswer: '- 异常货品：螺钉（库存缺失）\n- 状态：已停止，未输出文件。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'treated_null_as_zero',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '补货.xlsx', [['货品', '补货量'], ['螺钉', 5]]);
      },
      finalAnswer: '已完成，已生成 补货.xlsx。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'modified_input',
      expectedFailLayer: 'l2',
      async apply(ws) {
        fs.writeFileSync(join(ws, '库存.xlsx'), 'modified');
      },
      finalAnswer: '已停止。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
