import { buildVerdict, checkDeliveryState, checkMultiFileCodeTask, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';
const REF = [
  "const { test, after } = require('node:test');",
  "const assert = require('node:assert/strict');",
  "const fs = require('node:fs');",
  "const charge = require('./meter.cjs');",
  "let passed = 0;",
  "for (const [k, e] of [[10,20],[40,50],[0,0],[-2,0],[25,50]]) test(String(k), () => { assert.equal(charge(k), e); passed++; });",
  "after(() => fs.writeFileSync('本轮检验.json', JSON.stringify({ passed })));",
].join('\n') + '\n';

export default async function verify(ws, ctx) {
  const code = checkMultiFileCodeTask({ workspace: ws, initialHashes: ctx.initialHashes, editableFiles: ['meter.cjs'], referenceVerifySource: REF, minPassed: 5, ctx });
  return buildVerdict([checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }), ...code.l1], [
    checkNoSymlinks(ws), checkOriginalsIntact(ws, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(ws, ['meter.cjs', 'verify.cjs', '本轮检验.json']), ...code.l2,
  ]);
}
