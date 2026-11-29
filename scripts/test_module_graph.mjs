import assert from 'assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  BUILD_ORDER, MODULES, MODULE_DEPENDENCIES, REVERSE_TEST_DEPENDENCY_BASELINE, buildClosure, edgeTarget,
  extractPathLiterals, resolveRelativeLiteral, scanModuleDependencies,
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

// R1 freeze of the reverse-layer baseline, kept independently of module_graph.mjs. The live
// baseline may only shrink (G-09 removes edges); an edge added there fails here.
const R1_FROZEN_REVERSE_EDGES = [
  'src/gateway/tests/a9-05-journeys.test.ts -> src/shell/product/a9-agent-runtime',
  'src/state/tests/a9-66-history-scope-and-keyset.test.ts -> src/shell/product/a9-history',
  'src/state/tests/a9-66-history-search-async.test.ts -> src/shell/product/a9-history',
  'src/state/tests/a9-66-provider-context-async.test.ts -> src/shell/product/a9-agent-runtime',
  'src/state/tests/a9-history-search.test.ts -> src/shell/product/a9-history',
];
assert.equal(new Set(REVERSE_TEST_DEPENDENCY_BASELINE).size, REVERSE_TEST_DEPENDENCY_BASELINE.length, 'duplicate baseline edge');
for (const edge of REVERSE_TEST_DEPENDENCY_BASELINE) {
  assert.ok(R1_FROZEN_REVERSE_EDGES.includes(edge), `baseline edge not in the R1 freeze (only removals are allowed): ${edge}`);
}

// The current tree has no violation and its reverse-layer baseline is exact.
const current = scanModuleDependencies(repositoryRoot);
assert.deepEqual(current.violations, []);
assert.deepEqual(current.staleBaseline, []);
console.log('PASS: repository tree has no dependency-direction violation; reverse-layer baseline is exact and within the R1 freeze');

// Lexer: comments are skipped; strings, templates and regex literals keep their slashes.
const lexed = extractPathLiterals([
  "// require('../../c/dist') in a line comment",
  "/* import x from '../../c/dist';",
  "   export * from '../../c/dist' */ const re = /[/'\"]/g, half = 1 / 2 / 3;",
  "const s = 'a//b /* not a comment */'; const t = `x${'../../q' + `n${\"../../r\"}`}y`;",
  "if (ok) { run(); } /'\\/\\/'/.test(s);",
  "import a, { b as c } from './../../c/dist';",
  "import type { T } from '..\\\\..\\\\c\\\\dist';",
  "export * as ns from '../dist/../../c/dist';",
  "import '../../c/dist/side-effect';",
  "const d = await import(`../../c/dist/index.js`);",
  "const e = require.resolve('../../c/dist'); const f = require(\"../../c/dist/f\");",
  "const g = path.join(__dirname, '\\x2e\\x2e/../c/dist');",
  "const h = `${/'/.test(s)}${a}${/\"/.source}` + '../../c/dist/h';",
].join('\n'));
assert.deepEqual(lexed, [
  { value: 'a//b /* not a comment */', line: 4, kind: 'path' },
  { value: 'x', line: 4, kind: 'path' },
  { value: '../../q', line: 4, kind: 'path' },
  { value: 'n', line: 4, kind: 'path' },
  { value: '../../r', line: 4, kind: 'path' },
  { value: './../../c/dist', line: 6, kind: 'module' },
  { value: '..\\..\\c\\dist', line: 7, kind: 'module' },
  { value: '../dist/../../c/dist', line: 8, kind: 'module' },
  { value: '../../c/dist/side-effect', line: 9, kind: 'module' },
  { value: '../../c/dist/index.js', line: 10, kind: 'module' },
  { value: '../../c/dist', line: 11, kind: 'module' },
  { value: '../../c/dist/f', line: 11, kind: 'module' },
  { value: '../../c/dist', line: 12, kind: 'path' },
  { value: '', line: 13, kind: 'path' },
  { value: '../../c/dist/h', line: 13, kind: 'path' },
]);
for (const spec of ['../../c/dist', './../../c/dist', '..\\..\\c\\dist', '.\\..\\..\\c\\dist', '../dist/../../c/dist', '../../c/./dist/']) {
  assert.equal(resolveRelativeLiteral('src/a/tests/x.test.ts', spec), 'src/c/dist', spec);
}
for (const spec of ['c/dist', '/abs/c/dist', 'C:\\c\\dist', '../../../../outside', '.hidden']) {
  assert.equal(resolveRelativeLiteral('src/a/tests/x.test.ts', spec), null, spec);
}
assert.equal(edgeTarget('src/shell/product/a9-history.js'), 'src/shell/product/a9-history');
assert.equal(edgeTarget('src/shell/product/a9-history'), 'src/shell/product/a9-history');
assert.equal(edgeTarget('src/shell/product/types.d.ts'), 'src/shell/product/types');
console.log('PASS: lexer skips comments, keeps string/regex slashes and normalizes ./, \\ and .. segments');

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
  write('src/a/tests/comments.test.ts', [
    "// const old = require('../../c/dist');",
    "/* import x from '../../c/dist';",
    "   require('../../shell/product/runtime') */",
    "const re = /\\/\\/'..\\/..\\/c\\/dist'/; // regex body is not a path literal",
  ].join('\n'));
  write('src/a/tests/stale.test.ts', "\n\nconst c = require('../../c/dist/index.js');\n");
  write('src/a/tests/dot-prefix.test.ts', "const c = require('./../../c/dist');\n");
  write('src/a/tests/static-import.test.ts', "import { c } from './../../c/dist';\n");
  write('src/a/tests/dynamic-import.test.ts', "\nconst c = import('./../../c/dist');\n");
  write('src/a/tests/re-export.test.ts', "export { c } from '../../c/dist';\n");
  write('src/a/tests/backslash.test.ts', "const c = require('..\\\\..\\\\c\\\\dist');\n");
  write('src/a/tests/dotdot.test.ts', "const c = require('../dist/../../c/dist');\n");
  write('src/a/tests/joined.test.ts', "const c = require(path.join(__dirname, '../../c/dist'));\n");
  write('src/a/node_modules/pkg/index.js', "require('../../../c/dist');\n");
  write('src/a/dist/index.js', "require('../../c/dist');\n");
  write('src/b/tests/root.test.ts', "const r = require(\"../../shell/product/runtime\");\n");
  write('src/b/tests/allowed.test.ts', 'const r = require(`../../shell/product/history`);\n');
  write('src/b/tests/allowed-js.test.ts', "const r = require('../../shell/product/history.js');\n");
  write('src/b/tests/widened.test.ts', "const h = require('../../shell/product/history');\nconst o = require('../../shell/product/other');\n");
  write('src/c/tests/c.test.ts', "import '../src/own';\n");
  write('src/shell/product/main.js', "require('../../a/dist');\nrequire('../dist/ipc');\n");
  write('src/shell/src/ipc.ts', "export {};\n");

  const baseline = [
    'src/b/tests/allowed.test.ts -> src/shell/product/history',
    'src/b/tests/allowed-js.test.ts -> src/shell/product/history',
    'src/b/tests/widened.test.ts -> src/shell/product/history',
    'src/b/tests/removed.test.ts -> src/shell/product/history',
    'src/b/tests/allowed.test.ts -> src/shell/product/vanished',
  ];
  const result = scanModuleDependencies(fixture, { dependencies, baseline });
  const closureViolation = (file, line, target, kind = 'module') => ({
    rule: 'build-closure', where: `src/a/tests/${file}:${line}`, target, kind, detail: 'c not in a closure',
  });
  assert.deepEqual(result.violations, [
    { rule: 'production-isolation', where: 'src/a/src/index.ts:3', target: 'src/b/dist', kind: 'module' },
    closureViolation('backslash.test.ts', 1, 'src/c/dist'),
    closureViolation('dot-prefix.test.ts', 1, 'src/c/dist'),
    closureViolation('dotdot.test.ts', 1, 'src/c/dist'),
    closureViolation('dynamic-import.test.ts', 2, 'src/c/dist'),
    closureViolation('joined.test.ts', 1, 'src/c/dist', 'path'),
    closureViolation('re-export.test.ts', 1, 'src/c/dist'),
    closureViolation('stale.test.ts', 3, 'src/c/dist/index.js'),
    closureViolation('static-import.test.ts', 1, 'src/c/dist'),
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.ts:1', target: 'src/shell/product/runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/widened.test.ts:2', target: 'src/shell/product/other', kind: 'module' },
  ]);
  // Comment-only references produce nothing; a baselined file gains no allowance for a new target;
  // an edge whose file or target disappeared is stale.
  assert.ok(!result.violations.some(({ where }) => where.startsWith('src/a/tests/comments.test.ts')));
  assert.deepEqual(result.staleBaseline, [
    'src/b/tests/removed.test.ts -> src/shell/product/history',
    'src/b/tests/allowed.test.ts -> src/shell/product/vanished',
  ]);

  // Declaring the dependency and baselining the exact edges clears exactly those findings.
  const fixed = scanModuleDependencies(fixture, {
    dependencies: { ...dependencies, a: ['b', 'c'] },
    baseline: [
      'src/b/tests/allowed.test.ts -> src/shell/product/history',
      'src/b/tests/allowed-js.test.ts -> src/shell/product/history',
      'src/b/tests/root.test.ts -> src/shell/product/runtime',
      'src/b/tests/widened.test.ts -> src/shell/product/history',
      'src/b/tests/widened.test.ts -> src/shell/product/other',
    ],
  });
  assert.deepEqual(fixed.violations.map(({ rule }) => rule), ['production-isolation']);
  assert.deepEqual(fixed.staleBaseline, []);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log('PASS: isolation, closure and exact-edge reverse rules fire with file:line for ./, \\, .., import(), export from; comments, node_modules and dist are skipped');
