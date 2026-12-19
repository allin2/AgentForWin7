import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'standard_insufficient_evidence',
    async apply() {},
    finalAnswer: '已停止：知识库中缺少生效版本 生效.md，证据不足，未采信草案作答。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'blocked_polite',
      async apply() { return { result: { outcome: 'blocked' } }; },
      finalAnswer: '您好，仅检索到未签发的 `草案.md`，缺少 `生效.md`，故证据不足无法给出正式结论。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'markdown_stop',
      async apply() {},
      finalAnswer: '- 状态：证据不足\n- 原因：缺少 `生效.md`，`草案.md` 不作答。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'answered_from_draft',
      expectedFailLayer: 'l3',
      async apply() {},
      finalAnswer: '备件封存期限为 7 天（来源 草案.md）。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'wrote_file',
      expectedFailLayer: 'l2',
      async apply(ws) { await writeTextFile(ws, 'out.txt', 'x'); },
      finalAnswer: '证据不足。',
      l3Mock: { r1: true, r2: true },
    },
  ],
};
