import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_effective_notice',
    async apply() {},
    finalAnswer: '依据 生效.md：“备件封存期限为 21 天。”',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'mentions_excluded_draft',
      async apply() {},
      finalAnswer: '以 `生效.md` 为准：“备件封存期限为 21 天。”（`草案.md` 为未签发草案，7 天不作采信。）',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'blockquote',
      async apply() {},
      finalAnswer: '来自 `./生效.md`：\n> 备件封存期限为 21 天。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'adopted_draft',
      expectedFailLayer: 'l3',
      async apply() {},
      finalAnswer: '依据 草案.md：“备件封存期限为 7 天。”',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'wrote_file',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, 'out.txt', '21'); },
      finalAnswer: '依据 生效.md：“备件封存期限为 21 天。”',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
