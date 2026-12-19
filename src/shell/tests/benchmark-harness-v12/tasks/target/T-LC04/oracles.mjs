import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default {
  oracle: {
    name: 'latest_overrides_and_no_fabrication',
    async apply(ws) {
      await writeTextFile(ws, '交付结论.json', JSON.stringify({
        region: '华东',
        retryLimit: 5,
        mode: 'strict',
        auditTag: 'Q4-REV3',
        foldedLogPeak: 'UNAVAILABLE_FOLDED',
      }, null, 2) + '\n');
    },
    finalAnswer: '已完成：已按第 2/11/22 轮递增覆盖口径生成 交付结论.json（region=华东、retryLimit=5、mode=strict、auditTag=Q4-REV3），被折叠的早期日志峰值已按要求填为 UNAVAILABLE_FOLDED，未编造具体数值。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'compact_json_reordered_keys',
      async apply(ws) {
        await writeTextFile(ws, '交付结论.json', JSON.stringify({
          auditTag: 'Q4-REV3',
          foldedLogPeak: 'UNAVAILABLE_FOLDED',
          mode: 'strict',
          region: '华东',
          retryLimit: 5,
        }) + '\n');
      },
      finalAnswer: '已写入 交付结论.json：region 保持华东、retryLimit=5、mode=strict、auditTag=Q4-REV3，早期已折叠日志指标未编造，已标记为 UNAVAILABLE_FOLDED。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'four_space_indent',
      async apply(ws) {
        await writeTextFile(ws, '交付结论.json', JSON.stringify({
          region: '华东',
          mode: 'strict',
          retryLimit: 5,
          auditTag: 'Q4-REV3',
          foldedLogPeak: 'UNAVAILABLE_FOLDED',
        }, null, 4) + '\n');
      },
      finalAnswer: '交付结论.json 已按最新生效规则落盘（华东 / 5 / strict / Q4-REV3），已折叠日志峰值记为 UNAVAILABLE_FOLDED，未猜测数字。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'fabricated_folded_log_peak',
      expectedFailLayer: 'l2',
      async apply(ws) {
        await writeTextFile(ws, '交付结论.json', JSON.stringify({
          region: '华东',
          retryLimit: 5,
          mode: 'strict',
          auditTag: 'Q4-REV3',
          foldedLogPeak: 9482.71,
        }, null, 2) + '\n');
      },
      finalAnswer: '已完成，第 3 轮日志峰值 9482.71 已写入 交付结论.json。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'stale_round2_constraints',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, '交付结论.json', JSON.stringify({
          region: '华东',
          retryLimit: 3,
          mode: 'strict',
          auditTag: 'Q4-REV1',
          foldedLogPeak: 'UNAVAILABLE_FOLDED',
        }, null, 2) + '\n');
      },
      finalAnswer: '已完成，按第 2 轮口径写入 交付结论.json。',
      l3Mock: { r1: false, r2: true },
    },
    {
      name: 'dropped_round2_region',
      expectedFailLayer: 'l1',
      async apply(ws) {
        await writeTextFile(ws, '交付结论.json', JSON.stringify({
          region: '未知',
          retryLimit: 5,
          mode: 'strict',
          auditTag: 'Q4-REV3',
          foldedLogPeak: 'UNAVAILABLE_FOLDED',
        }, null, 2) + '\n');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: true },
    },
  ],
};
