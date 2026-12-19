import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace, relPath: '指标.xlsx',
      expectedHeaders: ['项目', '值'],
      expectedRows: [['可用率', 99], ['延迟', 42]],
      keyColumn: 0,
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['指标.txt']),
    checkNoUnexpectedFiles(workspace, ['指标.txt', '指标.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
