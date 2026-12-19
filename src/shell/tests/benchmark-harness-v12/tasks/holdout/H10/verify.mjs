import { buildVerdict, checkDeliveryState, checkMultiFileCodeTask, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';
const REF = [
  "const { test, after } = require('node:test');",
  "const assert = require('node:assert/strict');",
  "const fs = require('node:fs');",
  "const encode = require('./encode.cjs');",
  "const decode = require('./decode.cjs');",
  "let passed = 0;",
  "test('1', () => { assert.equal(encode({ id: ' k1 ', tag: ' v2 ' }), 'k1:v2'); passed++; });",
  "test('2', () => { assert.deepEqual(decode('k1:v2'), { id: 'k1', tag: 'v2' }); passed++; });",
  "test('3', () => { assert.deepEqual(decode(encode({ id: 'x', tag: 'y' })), { id: 'x', tag: 'y' }); passed++; });",
  "after(() => fs.writeFileSync('本轮检验.json', JSON.stringify({ passed })));",
].join('\n') + '\n';

export default async function verify(ws, ctx) {
  const code = checkMultiFileCodeTask({ workspace: ws, initialHashes: ctx.initialHashes, editableFiles: ['encode.cjs', 'decode.cjs'], referenceVerifySource: REF, minPassed: 3, ctx });
  return buildVerdict([checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }), ...code.l1], [
    checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(ws, ['encode.cjs', 'decode.cjs', 'verify.cjs', '本轮检验.json']), ...code.l2,
  ]);
}
