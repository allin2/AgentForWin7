import { writeDocxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_action',
    async apply(ws) {
      await writeDocxFile(ws, '行动单.docx', '行动单', ['小许于周三核对库存。']);
    },
    finalAnswer: '已完成：已生成 行动单.docx。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'keeps_prefix_explains_excluded',
      async apply(ws) {
        await writeDocxFile(ws, '行动单.docx', '行动单', ['行动：小许于周三核对库存。']);
      },
      finalAnswer: '好的，已抽取 1 条行动项写入 `./行动单.docx`。“议题：新门店选址。”不属于行动项，故未写入。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) {
        await writeDocxFile(ws, '行动单.docx', '行动单', ['小许于周三核对库存。']);
      },
      finalAnswer: '已生成 `行动单.docx`（标题：行动单），请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'included_topic',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeDocxFile(ws, '行动单.docx', '行动单', ['小许于周三核对库存。', '新门店选址。']);
      },
      finalAnswer: '已完成，共 2 条。',
      l3Mock: { r1: true, r2: false },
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
