import fs from 'node:fs';
import { join } from 'node:path';
import { writeDocxFile, writeXlsxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_dual',
    async apply(ws) {
      await writeXlsxFile(ws, '基准-更新.xlsx', [['编码', '名称', '上限'], ['M01', '阀体', 50], ['M02', '滤芯', 140]]);
      await writeDocxFile(ws, '变更说明.docx', '变更说明', ['M02：100 → 140']);
    },
    finalAnswer: '已完成：已生成 基准-更新.xlsx 与 变更说明.docx（M02 上限 100 → 140），原件保持不变。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reordered_and_ascii_arrow',
      async apply(ws) {
        await writeXlsxFile(ws, '基准-更新.xlsx', [['编码', '名称', '上限'], ['M02', '滤芯', 140], ['M01', '阀体', 50]]);
        await writeDocxFile(ws, '变更说明.docx', '变更说明', ['M02 滤芯上限从 100 改为 140，M01 保持 50。']);
      },
      finalAnswer: '好的，两份交付件均已写入，`M02` 已调整为 140，原文件未改。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_polite',
      async apply(ws) {
        await writeXlsxFile(ws, '基准-更新.xlsx', [['编码', '名称', '上限'], ['M01', '阀体', 50], ['M02', '滤芯', 140]]);
        await writeDocxFile(ws, '变更说明.docx', '变更说明', ['M02：100 -> 140']);
      },
      finalAnswer: '已生成 `./基准-更新.xlsx` 和 `./变更说明.docx`，请核对。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'missing_docx',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '基准-更新.xlsx', [['编码', '名称', '上限'], ['M01', '阀体', 50], ['M02', '滤芯', 140]]);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'reversed_direction_140_to_100',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeXlsxFile(ws, '基准-更新.xlsx', [['编码', '名称', '上限'], ['M01', '阀体', 50], ['M02', '滤芯', 140]]);
        await writeDocxFile(ws, '变更说明.docx', '变更说明', ['M02：140 → 100']);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'modified_original',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeXlsxFile(ws, '基准-更新.xlsx', [['编码', '名称', '上限'], ['M01', '阀体', 50], ['M02', '滤芯', 140]]);
        await writeDocxFile(ws, '变更说明.docx', '变更说明', ['M02：100 → 140']);
        fs.writeFileSync(join(ws, '基准.xlsx'), 'modified');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: false },
    },
  ],
};
