import assert from 'assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  BUILD_ORDER, MODULES, MODULE_DEPENDENCIES, REVERSE_TEST_DEPENDENCY_BASELINE, buildClosure, scanModuleDependencies,
} from './lib/module_graph.mjs';

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

// The graph is the single source verify_integration uses; build order must cover every module.
assert.deepEqual([...BUILD_ORDER].sort(), [...MODULES].sort());
assert.deepEqual(Object.keys(MODULE_DEPENDENCIES).sort(), [...MODULES].sort());
for (const [name, deps] of Object.entries(MODULE_DEPENDENCIES)) {
  for (const dep of deps) {
    assert.ok(MODULES.includes(dep), `${name} depends on unknown ${dep}`);
    // Every dist dependency must be built before its consumer, except the documented core/gateway runtime cycle.
    if (!(name === 'gateway' && dep === 'core')) {
      assert.ok(BUILD_ORDER.indexOf(dep) < BUILD_ORDER.indexOf(name), `${dep} must build before ${name}`);
    }
  }
}
assert.deepEqual([...buildClosure(['runner'])], ['runner']);
assert.deepEqual([...buildClosure(['git-adapter'])].sort(), ['git-adapter', 'runner']);
assert.deepEqual([...buildClosure(['gateway'])].sort(), ['core', 'gateway', 'git-adapter', 'runner', 'state', 'workspace']);
console.log('PASS: module graph is complete, ordered and closes transitively');

// The current tree has no violation and its reverse-layer baseline is exact.
const current = scanModuleDependencies(repositoryRoot);
assert.deepEqual(current.violations, []);
assert.deepEqual(current.staleBaseline, []);
assert.ok(REVERSE_TEST_DEPENDENCY_BASELINE.length > 0);
console.log('PASS: repository tree has no dependency-direction violation and an exact reverse-layer baseline');

// Fixture tree: a -> b; c unrelated; shell is the composition root.
const fixture = mkdtempSync(join(tmpdir(), 'module-graph-'));
try {
  const write = (relative, text) => {
    const file = join(fixture, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const dependencies = { a: ['b'], b: [], c: [], shell: ['a', 'b', 'c'] };
  write('src/a/src/index.ts', "export const ok = 1;\n// prose ../ is ignored\nimport { x } from '../../b/dist';\n");
  write('src/a/src/inner.ts', "import { y } from './local';\nimport { z } from '../src/other';\n");
  write('src/a/tests/ok.test.ts', "import { b } from '../../b/dist';\nimport { c } from '../../c/src';\n");
  write('src/a/tests/stale.test.ts', "\n\nconst c = require('../../c/dist/index.js');\n");
  write('src/a/node_modules/pkg/index.js', "require('../../../c/dist');\n");
  write('src/a/dist/index.js', "require('../../c/dist');\n");
  write('src/b/tests/root.test.ts', "const r = require(\"../../shell/product/runtime\");\n");
  write('src/b/tests/allowed.test.ts', 'const r = require(`../../shell/product/history`);\n');
  write('src/c/tests/c.test.ts', "import '../src/own';\n");
  write('src/shell/product/main.js', "require('../../a/dist');\nrequire('../dist/ipc');\n");
  write('src/shell/src/ipc.ts', "export {};\n");

  const baseline = ['src/b/tests/allowed.test.ts', 'src/b/tests/removed.test.ts'];
  const result = scanModuleDependencies(fixture, { dependencies, baseline });
  assert.deepEqual(result.violations, [
    { rule: 'production-isolation', where: 'src/a/src/index.ts:3', target: 'src/b/dist' },
    { rule: 'build-closure', where: 'src/a/tests/stale.test.ts:3', target: 'src/c/dist/index.js', detail: 'c not in a closure' },
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.ts:1', target: 'src/shell/product/runtime' },
  ]);
  assert.deepEqual(result.staleBaseline, ['src/b/tests/removed.test.ts']);

  // Declaring the dependency and baselining the root reference clears exactly those findings.
  const fixed = scanModuleDependencies(fixture, {
    dependencies: { ...dependencies, a: ['b', 'c'] },
    baseline: ['src/b/tests/allowed.test.ts', 'src/b/tests/root.test.ts'],
  });
  assert.deepEqual(fixed.violations.map(({ rule }) => rule), ['production-isolation']);
  assert.deepEqual(fixed.staleBaseline, []);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log('PASS: production isolation, build closure and reverse-layer rules fire with file:line; node_modules and dist are skipped');
