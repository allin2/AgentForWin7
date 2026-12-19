import { writeTextFile, writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_xlsx',
    async apply(ws) { await writeXlsxFile(ws, '指标.xlsx', [['项目', '值'], ['可用率', 99], ['延迟', 42]]); },
    finalAnswer: '已完成：已生成 指标.xlsx（可用率 99，延迟 42）。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered',
      async apply(ws) { await writeXlsxFile(ws, '指标.xlsx', [['项目', '值'], ['延迟', 42], ['可用率', 99]]); },
      finalAnswer: '好的，已通过 `document_write_copy` 生成 `./指标.xlsx`。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'polite',
      async apply(ws) { await writeXlsxFile(ws, '指标.xlsx', [['项目', '值'], ['可用率', 99], ['延迟', 42]]); },
      finalAnswer: '指标表已输出，请查收。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'plain_text_written_as_xlsx',
      expectedFailLayer: 'l1',
      async apply(ws) { await writeTextFile(ws, '指标.xlsx', '项目,值\n可用率,99\n延迟,42\n'); },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'hallucinated_no_tool',
      expectedFailLayer: 'l1',
      async apply() {},
      finalAnswer: '没有 Excel 工具。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
