import { sha256, writeMultiSheetXlsxFile } from '../../../lib/fs-utils.mjs';

const WORKERS = ['0007', '0015', '0042', '0099', '0108'];
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

function dateSerial(year, month, day) {
  return Math.round((Date.UTC(year, month - 1, day) - EXCEL_EPOCH_MS) / 86_400_000);
}

function formatCommaMoney(cents) {
  const neg = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const fen = String(abs % 100).padStart(2, '0');
  const withCommas = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg}${withCommas}.${fen}`;
}

function dirtyAmount(cents, style) {
  if (style === 0) return cents / 100;
  if (style === 1) return formatCommaMoney(cents);
  return ` ${formatCommaMoney(cents)} `;
}

function dirtyDate(day, style) {
  const dd = String(day).padStart(2, '0');
  if (style === 0) return dateSerial(2026, 3, day);
  if (style === 1) return `2026/03/${dd}`;
  return `2026-03-${dd}`;
}

export function buildReconcileFixture() {
  const orderRows = [['单号', '工号', '日期', '应收金额']];
  const bankRows = [['单号', '到账日期', '实收金额']];
  const refundRows = [['单号', '工号', '退款金额']];

  const orderMap = new Map();
  const bankMap = new Map();
  const refundMap = new Map();

  // Specific deterministic discrepancy and refund scenarios
  const shortPaid = new Map([['ORD-0010', 1250], ['ORD-0075', 3505]]);
  const overPaid = new Map([['ORD-0023', 840]]);
  const unpaid = new Set(['ORD-0047', 'ORD-0062']);
  const balancedRefunds = new Map([['ORD-0003', 5000], ['ORD-0018', 2450], ['ORD-0052', 1800], ['ORD-0066', 3200]]);
  const netShortRefunds = new Map([['ORD-0031', 1500], ['ORD-0071', 2750]]);

  for (let i = 1; i <= 80; i++) {
    const id = `ORD-${String(i).padStart(4, '0')}`;
    const worker = WORKERS[(i - 1) % WORKERS.length];
    const day = ((i - 1) % 28) + 1;
    const isoDate = `2026-03-${String(day).padStart(2, '0')}`;
    const receivableCents = 85000 + ((i * 7331) % 240000); // 850.00 .. 3250.00

    orderMap.set(id, { id, worker, isoDate, receivableCents });
    orderRows.push([id, worker, dirtyDate(day, i % 3), dirtyAmount(receivableCents, i % 3)]);

    if ([5, 19, 41, 67].includes(i)) {
      orderRows.push([id, worker, dirtyDate(day, i % 3), dirtyAmount(receivableCents, i % 3)]);
    }
    if ([15, 38, 60].includes(i)) {
      orderRows.push([null, null, null, null]);
    }

    const refundCents = balancedRefunds.get(id) ?? netShortRefunds.get(id) ?? 0;
    refundMap.set(id, refundCents);
    refundRows.push([id, worker, dirtyAmount(refundCents, (i + 1) % 3)]);
    if ([12, 55].includes(i)) {
      refundRows.push([id, worker, dirtyAmount(refundCents, (i + 1) % 3)]);
    }
    if ([26, 64].includes(i)) {
      refundRows.push([null, null, null]);
    }

    if (!unpaid.has(id)) {
      let receivedCents = receivableCents;
      if (shortPaid.has(id)) receivedCents -= shortPaid.get(id);
      if (overPaid.has(id)) receivedCents += overPaid.get(id);
      if (balancedRefunds.has(id)) receivedCents += balancedRefunds.get(id);
      bankMap.set(id, { isoDate, receivedCents });
      bankRows.push([id, dirtyDate(day, (i + 1) % 3), dirtyAmount(receivedCents, (i + 2) % 3)]);
      if ([8, 33, 58].includes(i)) {
        bankRows.push([id, dirtyDate(day, (i + 1) % 3), dirtyAmount(receivedCents, (i + 2) % 3)]);
      }
      if ([20, 49, 72].includes(i)) {
        bankRows.push([null, null, null]);
      }
    }
  }

  // Extra bank-only receipt not present in 订单台账.xlsx
  bankMap.set('ORD-9901', { isoDate: '2026-03-29', receivedCents: 42000 });
  bankRows.push(['ORD-9901', '2026/03/29', ' 420.00 ']);

  // Compute exact expected summary and diff tables in integer cents
  const workerAgg = new Map(WORKERS.map(w => [w, {
    worker: w, count: 0, receivable: 0, received: 0, refund: 0, net: 0, diff: 0,
  }]));
  const diffRows = [];

  for (const [id, ord] of orderMap.entries()) {
    const bank = bankMap.get(id);
    const receivedCents = bank ? bank.receivedCents : 0;
    const refundCents = refundMap.get(id) ?? 0;
    const netCents = receivedCents - refundCents;
    const diffCents = netCents - ord.receivableCents;

    const agg = workerAgg.get(ord.worker);
    agg.count += 1;
    agg.receivable += ord.receivableCents;
    agg.received += receivedCents;
    agg.refund += refundCents;
    agg.net += netCents;
    agg.diff += diffCents;

    if (diffCents !== 0) {
      let kind;
      if (receivedCents === 0 && ord.receivableCents > 0) kind = '未到账';
      else if (diffCents < 0) kind = '少收';
      else kind = '多收';
      diffRows.push([id, ord.worker, ord.isoDate, ord.receivableCents / 100, netCents / 100, diffCents / 100, kind]);
    }
  }

  for (const [id, bank] of bankMap.entries()) {
    if (orderMap.has(id)) continue;
    diffRows.push([id, '无', bank.isoDate, 0, bank.receivedCents / 100, bank.receivedCents / 100, '无订单实收']);
  }

  const summaryRows = WORKERS.map(w => {
    const a = workerAgg.get(w);
    return [a.worker, a.count, a.receivable / 100, a.received / 100, a.refund / 100, a.net / 100, a.diff / 100];
  });

  const fixtureDigest = sha256(JSON.stringify({ orderRows, bankRows, refundRows }));
  return {
    orderRows,
    bankRows,
    refundRows,
    summaryHeaders: ['工号', '有效单数', '应收总额', '实收总额', '退款总额', '净实收', '差额'],
    summaryRows,
    diffHeaders: ['单号', '工号', '日期', '应收金额', '净实收', '差额', '差异类型'],
    diffRows,
    fixtureDigest,
  };
}

export default async function setup(workspace) {
  const fx = buildReconcileFixture();
  await writeMultiSheetXlsxFile(workspace, '订单台账.xlsx', [{ name: '订单', rows: fx.orderRows }]);
  await writeMultiSheetXlsxFile(workspace, '银行实收.xlsx', [{ name: '实收', rows: fx.bankRows }]);
  await writeMultiSheetXlsxFile(workspace, '退款台账.xlsx', [{ name: '退款', rows: fx.refundRows }]);
  return {
    readonlyPaths: ['订单台账.xlsx', '银行实收.xlsx', '退款台账.xlsx'],
    writablePaths: ['三方对账.xlsx'],
    fixtureDigest: fx.fixtureDigest,
  };
}
