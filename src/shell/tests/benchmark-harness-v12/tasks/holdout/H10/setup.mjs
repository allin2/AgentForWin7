import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(ws) {
  await writeTextFile(ws, 'encode.cjs', "module.exports = o => o.id + '-' + o.tag;\n");
  await writeTextFile(ws, 'decode.cjs', "module.exports = s => { const [id, tag] = s.split('-'); return { id, tag }; };\n");
  await writeTextFile(ws, 'verify.cjs', [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const encode = require('./encode.cjs');",
    "const decode = require('./decode.cjs');",
    "test('enc', () => assert.equal(encode({ id: ' k1 ', tag: ' v2 ' }), 'k1:v2'));",
    "test('dec', () => assert.deepEqual(decode('k1:v2'), { id: 'k1', tag: 'v2' }));",
    "test('rt', () => assert.deepEqual(decode(encode({ id: 'x', tag: 'y' })), { id: 'x', tag: 'y' }));",
  ].join('\n') + '\n');
  return { readonlyPaths: ['verify.cjs'], writablePaths: ['encode.cjs', 'decode.cjs'] };
}
