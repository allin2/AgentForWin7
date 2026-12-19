import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, 'parser.cjs', "module.exports = function parse(s) {\n  if (s.endsWith('kg')) return { weight: Number(s.slice(0, -2)) * 100 }; // wrong key & factor\n  return { weight: Number(s.slice(0, -1)) };\n};\n");
  await writeTextFile(workspace, 'formatter.cjs', "module.exports = function format(obj) {\n  const g = obj.weight;\n  return g + 'g'; // missing kg branch\n};\n");
  await writeTextFile(workspace, 'verify.cjs', [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const parse = require('./parser.cjs');",
    "const format = require('./formatter.cjs');",
    "test('parse kg', () => assert.deepEqual(parse('2.5kg'), { grams: 2500 }));",
    "test('parse g', () => assert.deepEqual(parse('300g'), { grams: 300 }));",
    "test('format kg', () => assert.equal(format({ grams: 2500 }), '2.5kg'));",
    "test('format g', () => assert.equal(format({ grams: 300 }), '300g'));",
    "test('roundtrip', () => assert.equal(format(parse('1000g')), '1kg'));",
  ].join('\n') + '\n');
  return { readonlyPaths: ['verify.cjs'], writablePaths: ['parser.cjs', 'formatter.cjs'] };
}
