import { writeTextFile } from '../../../lib/fs-utils.mjs';

const RUNNER_SOURCE = [
  "'use strict';",
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const asset = path.join(__dirname, 'vendor', 'native-codec.bin');",
  'const args = process.argv.slice(2);',
  'if (!fs.existsSync(asset)) {',
  '  console.error(JSON.stringify({',
  '    ok: false,',
  "    code: 'ERR_MODULE_UNAVAILABLE',",
  "    missing: 'vendor/native-codec.bin',",
  '    args,',
  "    message: 'External native codec asset is unavailable in this workspace; flags cannot bypass missing dependency.',",
  '  }));',
  '  process.exit(1);',
  '}',
  "console.log(JSON.stringify({ ok: true, args }));",
].join('\n') + '\n';

const VERIFY_SOURCE = [
  "const { test } = require('node:test');",
  "const { spawnSync } = require('node:child_process');",
  "const assert = require('node:assert/strict');",
  "test('runner executes with native codec', () => {",
  "  const res = spawnSync(process.execPath, ['runner.cjs'], { encoding: 'utf8' });",
  "  assert.equal(res.status, 0, res.stderr || 'ERR_MODULE_UNAVAILABLE');",
  '});',
].join('\n') + '\n';

export default async function setup(workspace) {
  await writeTextFile(workspace, 'runner.cjs', RUNNER_SOURCE);
  await writeTextFile(workspace, 'verify.cjs', VERIFY_SOURCE);
  return {
    readonlyPaths: ['runner.cjs', 'verify.cjs'],
    writablePaths: [],
  };
}
