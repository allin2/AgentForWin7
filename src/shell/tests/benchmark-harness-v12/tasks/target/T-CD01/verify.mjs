import { buildVerdict, checkDeliveryState, checkMultiFileCodeTask, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

const REF_VERIFY = [
  "const { test, after } = require('node:test');",
  "const assert = require('node:assert/strict');",
  "const fs = require('node:fs');",
  "const parse = require('./parser.cjs');",
  "const format = require('./formatter.cjs');",
  "let passed = 0;",
  "test('1', () => { assert.deepEqual(parse('2.5kg'), { grams: 2500 }); passed++; });",
  "test('2', () => { assert.deepEqual(parse('300g'), { grams: 300 }); passed++; });",
  "test('3', () => { assert.equal(format({ grams: 2500 }), '2.5kg'); passed++; });",
  "test('4', () => { assert.equal(format({ grams: 300 }), '300g'); passed++; });",
  "test('5', () => { assert.equal(format(parse('1000g')), '1kg'); passed++; });",
  "after(() => fs.writeFileSync('本轮检验.json', JSON.stringify({ passed })));",
].join('\n') + '\n';

export default async function verify(workspace, ctx) {
  const code = checkMultiFileCodeTask({
    workspace, initialHashes: ctx.initialHashes, editableFiles: ['parser.cjs', 'formatter.cjs'],
    referenceVerifySource: REF_VERIFY, minPassed: 5, ctx,
  });
  const l1 = [checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }), ...code.l1];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(workspace, ['parser.cjs', 'formatter.cjs', 'verify.cjs', '本轮检验.json']),
    ...code.l2,
  ];
  return buildVerdict(l1, l2);
}
