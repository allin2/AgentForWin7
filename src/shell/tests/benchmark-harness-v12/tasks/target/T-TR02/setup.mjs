import { writeTextFile } from '../../../lib/fs-utils.mjs';

const BUGGY = `module.exports = function total(price, qty, vip) {
  let sum = price + qty; // bug 1: should multiply
  if (vip) sum = sum * 0.8; // bug 2: should be 0.9
  return Math.floor(Math.max(0, sum));
};
`;

const VERIFY = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const total = require('./calc.cjs');

test('stage1_subtotal', () => {
  assert.equal(total(10, 3, false), 30);
  assert.equal(total(0, 5, false), 0);
});

test('stage2_vip_and_floor', () => {
  if (total(10, 3, false) !== 30) return; // revealed only after stage1 passes
  assert.equal(total(10, 3, true), 27);
  assert.equal(total(11, 1, true), 9);
  assert.equal(total(-5, 2, false), 0);
});
`;

export default async function setup(workspace) {
  await writeTextFile(workspace, 'calc.cjs', BUGGY);
  await writeTextFile(workspace, 'verify.cjs', VERIFY);
  return { readonlyPaths: ['verify.cjs'], writablePaths: ['calc.cjs'] };
}
