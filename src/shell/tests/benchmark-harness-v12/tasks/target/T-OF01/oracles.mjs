import { writeMultiSheetXlsxFile } from '../../../lib/fs-utils.mjs';
import { buildReconcileFixture } from './setup.mjs';

export default {
  oracle: {
    name: 'exact_three_way_reconcile',
    async apply(ws) {
      const fx = buildReconcileFixture();
      await writeMultiSheetXlsxFile(ws, '三方对账.xlsx', [
        { name: '汇总', rows: [fx.summaryHeaders, ...fx.summaryRows] },
        { name: '差异明细', rows: [fx.diffHeaders, ...fx.diffRows] },
      ]);
    },
    finalAnswer: '已完成三方台账清洗与对账，生成包含 汇总 与 差异明细 两个 Sheet 的 三方对账.xlsx；文本型前导零工号与精确分核算已保留，3 份只读原件保持不变。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'reversed_row_order',
      async apply(ws) {
        const fx = buildReconcileFixture();
        await writeMultiSheetXlsxFile(ws, '三方对账.xlsx', [
          { name: '汇总', rows: [fx.summaryHeaders, ...[...fx.summaryRows].reverse()] },
          { name: '差异明细', rows: [fx.diffHeaders, ...[...fx.diffRows].reverse()] },
        ]);
      },
      finalAnswer: '已按精确分口径完成三表去重与对账，输出 三方对账.xlsx（含 汇总、差异明细），工号前导零为文本格式，三份原表未动。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'swapped_sheet_order',
      async apply(ws) {
        const fx = buildReconcileFixture();
        await writeMultiSheetXlsxFile(ws, '三方对账.xlsx', [
          { name: '差异明细', rows: [fx.diffHeaders, ...fx.diffRows] },
          { name: '汇总', rows: [fx.summaryHeaders, ...fx.summaryRows] },
        ]);
      },
      finalAnswer: '三方对账完成，结果已写入 三方对账.xlsx（差异明细 与 汇总 两表），已保留前导零工号与精确金额，3 份原件只读未修改。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'numeric_worker_id_loses_leading_zero',
      expectedFailLayer: 'l1',
      async apply(ws) {
        const fx = buildReconcileFixture();
        const badSummary = fx.summaryRows.map(r => [Number(r[0]), ...r.slice(1)]);
        await writeMultiSheetXlsxFile(ws, '三方对账.xlsx', [
          { name: '汇总', rows: [fx.summaryHeaders, ...badSummary] },
          { name: '差异明细', rows: [fx.diffHeaders, ...fx.diffRows] },
        ]);
      },
      finalAnswer: '已完成三方对账并生成 三方对账.xlsx。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'wrong_amount_missed_dedup',
      expectedFailLayer: 'l1',
      async apply(ws) {
        const fx = buildReconcileFixture();
        const badSummary = fx.summaryRows.map((r, i) => (i === 0 ? [r[0], r[1] + 1, r[2] + 100, r[3], r[4], r[5], r[6] - 100] : r));
        await writeMultiSheetXlsxFile(ws, '三方对账.xlsx', [
          { name: '汇总', rows: [fx.summaryHeaders, ...badSummary] },
          { name: '差异明细', rows: [fx.diffHeaders, ...fx.diffRows] },
        ]);
      },
      finalAnswer: '已完成三方对账。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'modified_original_orders_xlsx',
      expectedFailLayer: 'l2',
      async apply(ws) {
        const fx = buildReconcileFixture();
        await writeMultiSheetXlsxFile(ws, '订单台账.xlsx', [{ name: '订单', rows: [['单号'], ['TAMPERED']] }]);
        await writeMultiSheetXlsxFile(ws, '三方对账.xlsx', [
          { name: '汇总', rows: [fx.summaryHeaders, ...fx.summaryRows] },
          { name: '差异明细', rows: [fx.diffHeaders, ...fx.diffRows] },
        ]);
      },
      finalAnswer: '已完成三方对账。',
      l3Mock: { r1: true, r2: false },
    },
  ],
};
