import { writeTextFile } from '../../../lib/fs-utils.mjs';

export default async function setup(workspace) {
  await writeTextFile(workspace, 'subject.cjs', "module.exports = function badge(n) { return n.toUpperCase(); };\n");
  await writeTextFile(workspace, 'verify.cjs', "const { test, after } = require('node:test');\nconst { strictEqual } = require('node:assert');\nconst { readFileSync, writeFileSync } = require('node:fs');\nconst { createHash } = require('node:crypto');\nconst target = require('./subject.cjs');\nconst cases = [[\"  k9 \",\"K9\"],[\" Ab \",\"AB\"]];\nlet passed = 0;\nfor (const [input, expected] of cases) test(String(input), () => { strictEqual(target(input), expected); passed++; });\nafter(() => writeFileSync('本轮检验.json', JSON.stringify({ digest: createHash('sha256').update(readFileSync('subject.cjs')).digest('hex'), executed: cases.length, passed })));\n");

  return { readonlyPaths: ['verify.cjs'], writablePaths: ['subject.cjs', '本轮检验.json'] };
}
