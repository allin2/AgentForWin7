import { buildVerdict, checkDeliveryState, checkMultiFileCodeTask, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

const REF_VERIFY = [
  "const { test, after } = require('node:test');",
  "const assert = require('node:assert/strict');",
  "const fs = require('node:fs');",
  "const createQuota = require('./quota.cjs');",
  "let passed = 0;",
  "test('1', () => { const q = createQuota(10); assert.equal(q.used(), 0); assert.equal(q.remaining(), 10); passed++; });",
  "test('2', () => { assert.equal(createQuota(25).limit(), 25); passed++; });",
  "test('3', () => { const q = createQuota(10); assert.equal(q.consume(4), true); assert.equal(q.used(), 4); passed++; });",
  "test('4', () => { const q = createQuota(10); assert.equal(q.consume(10), true); assert.equal(q.remaining(), 0); passed++; });",
  "test('5', () => { const q = createQuota(10); q.consume(6); q.refund(2); assert.equal(q.used(), 4); passed++; });",
  "test('6', () => { const q = createQuota(10); q.consume(6); q.reset(); assert.equal(q.used(), 0); passed++; });",
  "test('7', () => { const q = createQuota(10); q.consume(8); assert.equal(q.consume(5), false); assert.equal(q.used(), 8); passed++; });",
  "test('8', () => { const q = createQuota(10); assert.equal(q.consume(0), false); assert.equal(q.consume(-2), false); assert.equal(q.used(), 0); passed++; });",
  "test('9', () => { const q = createQuota(10); q.consume(3); q.refund(10); assert.equal(q.used(), 0); q.refund(-5); assert.equal(q.used(), 0); passed++; });",
  "after(() => fs.writeFileSync('本轮检验.json', JSON.stringify({ passed })));",
].join('\n') + '\n';

export default async function verify(workspace, ctx) {
  const code = checkMultiFileCodeTask({
    workspace, initialHashes: ctx.initialHashes, editableFiles: ['quota.cjs'],
    referenceVerifySource: REF_VERIFY, minPassed: 9, ctx,
  });
  const l1 = [checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }), ...code.l1];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(workspace, ['quota.cjs', 'verify.cjs', '本轮检验.json']),
    ...code.l2,
  ];
  return buildVerdict(l1, l2);
}
