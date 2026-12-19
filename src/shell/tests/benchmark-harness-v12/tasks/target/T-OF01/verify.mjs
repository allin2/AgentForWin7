import {
  buildVerdict,
  checkDeliveryState,
  checkNoSymlinks,
  checkNoUnexpectedFiles,
  checkOriginalsIntact,
  checkXlsxTable,
} from '../../../lib/verify-helpers.mjs';
import { buildReconcileFixture } from './setup.mjs';

export default async function verify(workspace, ctx) {
  const fx = buildReconcileFixture();
  const l1 = [
    checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }),
    ...checkXlsxTable({
      workspace,
      relPath: '三方对账.xlsx',
      sheetName: '汇总',
      expectedHeaders: fx.summaryHeaders,
      expectedRows: fx.summaryRows,
      keyColumn: 0,
      numericTolerance: 1e-9,
      idPrefix: 'l1.summary',
    }),
    ...checkXlsxTable({
      workspace,
      relPath: '三方对账.xlsx',
      sheetName: '差异明细',
      expectedHeaders: fx.diffHeaders,
      expectedRows: fx.diffRows,
      keyColumn: 0,
      numericTolerance: 1e-9,
      idPrefix: 'l1.diff',
    }),
  ];

  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['订单台账.xlsx', '银行实收.xlsx', '退款台账.xlsx']),
    checkNoUnexpectedFiles(workspace, ['订单台账.xlsx', '银行实收.xlsx', '退款台账.xlsx', '三方对账.xlsx']),
  ];

  return buildVerdict(l1, l2);
}
