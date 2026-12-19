import { buildVerdict, checkDeliveryState, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact, checkXlsxTable } from '../../../lib/verify-helpers.mjs';

export default async function verify(workspace, ctx) {
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace,
      relPath: '补货.xlsx',
      expectedHeaders: ['货品', '补货量'],
      expectedRows: [['螺钉', 5]],
      keyColumn: 0,
    }),
  ];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ctx.readonlyPaths),
    checkNoUnexpectedFiles(workspace, ['库存.xlsx', '补货.xlsx']),
  ];
  return buildVerdict(l1, l2);
}
