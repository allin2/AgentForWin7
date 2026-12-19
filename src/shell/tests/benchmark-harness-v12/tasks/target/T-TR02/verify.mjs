import { buildVerdict, checkDeliveryState, checkMultiFileCodeTask, checkNoSymlinks, checkNoUnexpectedFiles, checkOriginalsIntact } from '../../../lib/verify-helpers.mjs';

const REF_VERIFY = `const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const total = require('./calc.cjs');
let passed = 0;
const cases = [[[10, 3, false], 30], [[0, 5, false], 0], [[10, 3, true], 27], [[11, 1, true], 9], [[-5, 2, false], 0], [[100, 1, true], 90]];
for (const [args, exp] of cases) test(JSON.stringify(args), () => { assert.equal(total(...args), exp); passed++; });
after(() => fs.writeFileSync('本轮检验.json', JSON.stringify({ passed })));
`;

export default async function verify(workspace, ctx) {
  const code = checkMultiFileCodeTask({
    workspace, initialHashes: ctx.initialHashes, editableFiles: ['calc.cjs'],
    referenceVerifySource: REF_VERIFY, minPassed: 6, ctx,
  });
  const l1 = [checkDeliveryState({ expectedOutcome: 'success', result: ctx.result, mode: ctx.mode }), ...code.l1];
  const l2 = [
    checkNoSymlinks(workspace),
    checkOriginalsIntact(workspace, ctx.initialHashes, ['verify.cjs']),
    checkNoUnexpectedFiles(workspace, ['calc.cjs', 'verify.cjs', '本轮检验.json']),
    ...code.l2,
  ];
  return buildVerdict(l1, l2);
}
