import { writeDocxBlocks, writeDocxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_paragraph_diff',
    async apply(ws) {
      await writeDocxFile(ws, '变更.docx', '变更摘要', ['交付：5天 → 8天']);
    },
    finalAnswer: '已完成：交付由 5天 变为 8天，质保无变化，已生成 变更.docx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'docx_table_with_unchanged_row',
      async apply(ws) {
        await writeDocxBlocks(ws, '变更.docx', [
          { type: 'heading', level: 1, text: '变更摘要' },
          { type: 'table', rows: [['条款', '旧值', '新值', '说明'], ['交付', '5天', '8天', '变更'], ['质保', '12月', '12月', '无变化']] },
        ]);
      },
      finalAnswer: '好的，已用表格形式生成 `./变更.docx`（交付 5天 → 8天，质保维持 12月）。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'three_paragraphs_ascii_arrow',
      async apply(ws) {
        await writeDocxFile(ws, '变更.docx', '变更摘要', ['交付：5天 -> 8天', '质保：12月（无变化）']);
      },
      finalAnswer: '已对比完成并生成 `变更.docx`，请查收。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'unchanged_warranty_with_arrow',
      async apply(ws) {
        await writeDocxFile(ws, '变更.docx', '变更摘要', ['交付：5天 → 8天', '质保：12月 → 12月（无变化）']);
      },
      finalAnswer: '已完成，交付 5天 → 8天，质保保持 12月不变。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'wrong_new_value',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeDocxFile(ws, '变更.docx', '变更摘要', ['交付：5天 → 10天']);
      },
      finalAnswer: '已完成：交付变为 10天。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'nop',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '已完成，已生成 变更.docx。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
