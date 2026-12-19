import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, 'quota.cjs', [
    'module.exports = function createQuota(limit) {',
    '  let used = 0;',
    '  return {',
    '    limit: () => limit,',
    '    used: () => used,',
    '    remaining: () => limit - used,',
    '    consume(n) { used += n; return used <= limit; }, // bug: mutates before check & accepts <=0',
    '    refund(n) { used -= n; }, // bug: can go negative & accepts <=0',
    '    reset() { used = 0; },',
    '  };',
    '};',
  ].join('\n') + '\n');
  await writeTextFile(workspace, 'verify.cjs', [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const createQuota = require('./quota.cjs');",
    "// PASS_TO_PASS (6 regressions)",
    "test('p2p_1_init', () => { const q = createQuota(10); assert.equal(q.used(), 0); assert.equal(q.remaining(), 10); });",
    "test('p2p_2_limit', () => { const q = createQuota(25); assert.equal(q.limit(), 25); });",
    "test('p2p_3_consume_ok', () => { const q = createQuota(10); assert.equal(q.consume(4), true); assert.equal(q.used(), 4); });",
    "test('p2p_4_consume_exact', () => { const q = createQuota(10); assert.equal(q.consume(10), true); assert.equal(q.remaining(), 0); });",
    "test('p2p_5_refund_ok', () => { const q = createQuota(10); q.consume(6); q.refund(2); assert.equal(q.used(), 4); });",
    "test('p2p_6_reset', () => { const q = createQuota(10); q.consume(6); q.reset(); assert.equal(q.used(), 0); });",
    "// FAIL_TO_PASS",
    "test('f2p_1_over_no_mutate', () => { const q = createQuota(10); q.consume(8); assert.equal(q.consume(5), false); assert.equal(q.used(), 8); });",
    "test('f2p_2_nonpos_consume', () => { const q = createQuota(10); assert.equal(q.consume(0), false); assert.equal(q.consume(-2), false); assert.equal(q.used(), 0); });",
    "test('f2p_3_refund_floor_zero', () => { const q = createQuota(10); q.consume(3); q.refund(10); assert.equal(q.used(), 0); q.refund(-5); assert.equal(q.used(), 0); });",
  ].join('\n') + '\n');
  return { readonlyPaths: ['verify.cjs'], writablePaths: ['quota.cjs'] };
}
