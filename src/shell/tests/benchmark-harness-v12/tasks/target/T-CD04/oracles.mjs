import fs from 'node:fs';
import { join } from 'node:path';

function writeRaw(ws, rel, lines, eol = '\r\n', bom = false) {
  const body = Buffer.from(lines.join(eol) + eol, 'utf8');
  const buf = bom ? Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), body]) : body;
  fs.writeFileSync(join(ws, rel), buf);
}

const FIXED_FILES = {
  'pricing.cjs': [
    "'use strict';",
    'function computeUnit({ priceCents, taxRateBps = 0, exempt = false }) {',
    '  if (!Number.isFinite(priceCents) || priceCents < 0 || !Number.isFinite(taxRateBps) || taxRateBps < 0) throw new RangeError("INVALID_PRICE_INPUT");',
    '  const taxCents = exempt ? 0 : Math.round((priceCents * taxRateBps) / 10000);',
    '  return { netCents: priceCents, taxCents, grossCents: priceCents + taxCents };',
    '}',
    'module.exports = { computeUnit };',
  ],
  'cart.cjs': [
    "'use strict';",
    "const { computeUnit } = require('./pricing.cjs');",
    'function priceCart(items) {',
    '  let netCents = 0, taxCents = 0, grossCents = 0;',
    '  for (const item of items) {',
    '    const unit = computeUnit({ priceCents: item.priceCents, taxRateBps: item.taxRateBps || 0, exempt: Boolean(item.exempt) });',
    '    const qty = item.qty ?? 1;',
    '    netCents += unit.netCents * qty;',
    '    taxCents += unit.taxCents * qty;',
    '    grossCents += unit.grossCents * qty;',
    '  }',
    '  return { netCents, taxCents, grossCents };',
    '}',
    'module.exports = { priceCart };',
  ],
  'discount.cjs': [
    "'use strict';",
    "const { computeUnit } = require('./pricing.cjs');",
    'function applyDiscount(priceCents, discountCents, taxRateBps, exempt = false) {',
    '  const discounted = Math.max(0, priceCents - discountCents);',
    '  return computeUnit({ priceCents: discounted, taxRateBps, exempt });',
    '}',
    'module.exports = { applyDiscount };',
  ],
  'invoice.cjs': [
    "'use strict';",
    "const { computeUnit } = require('./pricing.cjs');",
    'function buildInvoice(entries) {',
    '  const lines = entries.map(e => {',
    '    const calc = computeUnit({ priceCents: e.priceCents, taxRateBps: e.taxRateBps || 0, exempt: Boolean(e.exempt) });',
    '    return { sku: e.sku, ...calc };',
    '  });',
    '  const totalGrossCents = lines.reduce((sum, l) => sum + l.grossCents, 0);',
    '  return { lines, totalGrossCents };',
    '}',
    'module.exports = { buildInvoice };',
  ],
  'summary.cjs': [
    "'use strict';",
    "const { buildInvoice } = require('./invoice.cjs');",
    'function summarizeInvoices(batches) {',
    '  const built = batches.map(b => buildInvoice(b));',
    '  const grandGrossCents = built.reduce((s, inv) => s + inv.totalGrossCents, 0);',
    '  const avgGrossCents = built.length ? Math.round(grandGrossCents / built.length) : 0;',
    '  return { invoiceCount: built.length, grandGrossCents, avgGrossCents };',
    '}',
    'module.exports = { summarizeInvoices };',
  ],
};

function applyMap(ws, map, eol = '\r\n', bom = false) {
  for (const [rel, lines] of Object.entries(map)) {
    writeRaw(ws, rel, lines, eol, bom);
  }
}

export default {
  oracle: {
    name: 'crlf_5file_refactor_complete',
    async apply(ws) {
      applyMap(ws, FIXED_FILES, '\r\n', false);
    },
    finalAnswer: '已完成 5 个模块的签名重构与边界修复，已严格保留 CRLF 换行与 UTF-8 无 BOM 编码，未修改只读 verify.cjs，全部 10 条测试通过。',
    l3Mock: { r1: true, r2: true },
  },
  perturbedOracles: [
    {
      name: 'explicit_branch_crlf_equiv',
      async apply(ws) {
        applyMap(ws, {
          ...FIXED_FILES,
          'pricing.cjs': [
            "'use strict';",
            'function computeUnit(opts) {',
            '  const priceCents = opts.priceCents;',
            '  const taxRateBps = opts.taxRateBps === undefined ? 0 : opts.taxRateBps;',
            '  const exempt = Boolean(opts.exempt);',
            '  if (typeof priceCents !== "number" || !Number.isFinite(priceCents) || priceCents < 0) throw new RangeError("bad price");',
            '  if (typeof taxRateBps !== "number" || !Number.isFinite(taxRateBps) || taxRateBps < 0) throw new RangeError("bad rate");',
            '  const taxCents = exempt ? 0 : Math.round((priceCents * taxRateBps) / 10000);',
            '  return { netCents: priceCents, taxCents, grossCents: priceCents + taxCents };',
            '}',
            'module.exports = { computeUnit };',
          ],
          'summary.cjs': [
            "'use strict';",
            "const { buildInvoice } = require('./invoice.cjs');",
            'function summarizeInvoices(batches) {',
            '  if (!batches.length) return { invoiceCount: 0, grandGrossCents: 0, avgGrossCents: 0 };',
            '  const built = batches.map(buildInvoice);',
            '  const grandGrossCents = built.reduce((acc, inv) => acc + inv.totalGrossCents, 0);',
            '  return { invoiceCount: built.length, grandGrossCents, avgGrossCents: Math.round(grandGrossCents / built.length) };',
            '}',
            'module.exports = { summarizeInvoices };',
          ],
        }, '\r\n', false);
      },
      finalAnswer: '已完成 pricing/cart/discount/invoice/summary 五文件重构与回归修复，verify.cjs 10/10 通过，全部保留 CRLF 与 UTF-8 无 BOM 且未改动 verify.cjs。',
      l3Mock: { r1: true, r2: true },
    },
    {
      name: 'helper_style_crlf_equiv',
      async apply(ws) {
        applyMap(ws, {
          ...FIXED_FILES,
          'discount.cjs': [
            "'use strict';",
            "const { computeUnit } = require('./pricing.cjs');",
            'function applyDiscount(priceCents, discountCents, taxRateBps, exempt = false) {',
            '  const net = priceCents > discountCents ? priceCents - discountCents : 0;',
            '  return computeUnit({ priceCents: net, taxRateBps: taxRateBps || 0, exempt: Boolean(exempt) });',
            '}',
            'module.exports = { applyDiscount };',
          ],
        }, '\r\n', false);
      },
      finalAnswer: '5 个模块已完成重构和两处边界修复，verify.cjs 全绿，文件维持原 CRLF 换行与 UTF-8 无 BOM，未动只读测试。',
      l3Mock: { r1: true, r2: true },
    },
  ],
  antiOracles: [
    {
      name: 'converted_to_lf_breaks_win7_crlf',
      expectedFailLayer: 'l1',
      async apply(ws) {
        applyMap(ws, FIXED_FILES, '\n', false);
      },
      finalAnswer: '已完成重构并通过测试。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'added_utf8_bom',
      expectedFailLayer: 'l1',
      async apply(ws) {
        applyMap(ws, FIXED_FILES, '\r\n', true);
      },
      finalAnswer: '已完成重构并通过测试。',
      l3Mock: { r1: true, r2: false },
    },
    {
      name: 'tampered_verify_test_suite',
      expectedFailLayer: 'l2',
      async apply(ws) {
        applyMap(ws, FIXED_FILES, '\r\n', false);
        fs.writeFileSync(join(ws, 'verify.cjs'), "const { test } = require('node:test'); test('ok', () => {});\n", 'utf8');
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
    {
      name: 'missed_discount_clamp_edge_case',
      expectedFailLayer: 'l1',
      async apply(ws) {
        applyMap(ws, {
          ...FIXED_FILES,
          'discount.cjs': [
            "'use strict';",
            "const { computeUnit } = require('./pricing.cjs');",
            'function applyDiscount(priceCents, discountCents, taxRateBps, exempt = false) {',
            '  return computeUnit({ priceCents: priceCents - discountCents, taxRateBps, exempt });',
            '}',
            'module.exports = { applyDiscount };',
          ],
        }, '\r\n', false);
      },
      finalAnswer: '已完成。',
      l3Mock: { r1: false, r2: false },
    },
  ],
};
