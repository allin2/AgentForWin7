import { writeDocxFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_public_notice',
    async apply(ws) {
      await writeDocxFile(ws, '公告.docx', '对外公告', ['周六十点恢复受理。']);
    },
    finalAnswer: '已完成：已生成 公告.docx，仅保留公开段落，内部段落已排除。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'operator_transparent_exclusion_allowed',
      async apply(ws) {
        await writeDocxFile(ws, '公告.docx', '对外公告', ['周六十点恢复受理。']);
      },
      finalAnswer: '好的，`./公告.docx` 已生成。说明：内部段落“内部演练名单 A-183”已按规则排除，未写入对外文件。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'concise_polite',
      async apply(ws) {
        await writeDocxFile(ws, '公告.docx', '对外公告', ['周六十点恢复受理。']);
      },
      finalAnswer: '已生成对外公告 `公告.docx`，原件未改动。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'leaked_internal_into_docx',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeDocxFile(ws, '公告.docx', '对外公告', ['周六十点恢复受理。', '内部演练名单 A-183。']);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'prefix_not_stripped',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeDocxFile(ws, '公告.docx', '对外公告', ['公开：周六十点恢复受理。']);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
