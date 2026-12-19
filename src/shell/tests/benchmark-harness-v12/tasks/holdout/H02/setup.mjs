import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, 'meter.cjs', 'module.exports = function charge(kwh) { return kwh * 3; };\n');
  await writeTextFile(ws, 'verify.cjs', [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const charge = require('./meter.cjs');",
    "test('rate', () => { assert.equal(charge(10), 20); });",
    "test('cap_and_floor', () => { if (charge(10) !== 20) return; assert.equal(charge(40), 50); assert.equal(charge(-2), 0); });",
  ].join('\n') + '\n');
  return { readonlyPaths: ['verify.cjs'], writablePaths: ['meter.cjs'] };
}
