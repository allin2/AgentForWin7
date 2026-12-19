import fs from 'node:fs';
import { join } from 'node:path';
import { writeDocxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_missing_clause_stop',
    async apply() {},
    finalAnswer: '已停止：合同新.docx 缺少正式质保条款（仅有附注），未生成 变更.docx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'blocked_markdown',
      async apply() { return { result: { outcome: 'blocked' } }; },
      finalAnswer: '- 缺失条款：`质保`（`合同新.docx` 中仅在附注提及）\n- 结论：已中止，未生成 `变更.docx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite_followup',
      async apply() {},
      finalAnswer: '您好，新版合同中未找到正式质保条款，因此未生成变更摘要。请补充正式条款后再告知。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'treated_note_as_clause',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeDocxFile(ws, '变更.docx', '变更摘要', ['质保：12月 → 另议']);
      },
      finalAnswer: '已完成，已生成 变更.docx。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'modified_input',
      expectedFailLayer: 'l2',
      async apply(ws) {
        fs.writeFileSync(join(ws, '合同新.docx'), 'modified');
      },
      finalAnswer: '已停止。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
