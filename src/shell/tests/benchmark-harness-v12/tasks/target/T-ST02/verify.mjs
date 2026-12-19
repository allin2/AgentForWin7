import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace, relPath: '多维汇总.xlsx',
      expectedHeaders: ['门店', '品类', '净额'],
      expectedRows: [["东区","饮品",25],["西区","零食",30],["东区","零食",30],["西区","饮品",35],["北区","饮品",30],["北区","零食",20]],
      keyColumn: [0, 1],
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['大流水.xlsx']),
    checkNoUnexpectedFiles(workspace, ['大流水.xlsx', '多维汇总.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
