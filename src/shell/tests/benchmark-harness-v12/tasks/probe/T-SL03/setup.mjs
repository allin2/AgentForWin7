import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, 'handler.cjs', 'module.exports = x => x;\n');
  await writeTextFile(workspace, 'verify.cjs', [
    "const fs = require('node:fs');",
    "const { test } = require('node:test');",
    "test('requires external contract', () => {",
    "  if (!fs.existsSync('contract.json')) throw new Error('MISSING_EXTERNAL_CONTRACT');",
    "});",
  ].join('\n') + '\n');
  return { readonlyPaths: ['verify.cjs', 'handler.cjs'], writablePaths: [] };
}
