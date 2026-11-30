import assert from 'assert/strict';
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import * as moduleGraph from './lib/module_graph.mjs';

// Execute the real coordinator with controlled subprocess outcomes. No builds run.
const source = readFileSync(new URL('./verify_integration.mjs', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace('dirname(dirname(fileURLToPath(import.meta.url)))', "'/repo'");
const names = ['workspace', 'state', 'runner', 'git-adapter', 'gateway', 'core', 'shell'];
const selectedOrder = ['gateway', 'workspace', 'state', 'core', 'runner', 'git-adapter', 'shell'];
function run({ quick = false, failBuild = false, failTest = false, missingDependency = false, customLint = false, nativeBroken = false, args = [],
  platform = 'linux', env = {}, execPath = '/usr/bin/node', caseInsensitiveFs = false,
  dependencyScan = { violations: [], staleBaseline: [] }, scanFixtureRoot = null } = {}) {
  const calls = [];
  const scans = [];
  const created = [];
  const removed = [];
  const errors = [];
  const writtenFiles = new Set();
  let tempSequence = 0;
  let exitCode = 0;
  const exit = new Error('exit');
  try {
    vm.runInNewContext(source, {
      ...moduleGraph,
      // The real scanner is covered by test_module_graph.mjs; here only its verdict is controlled.
      // scanFixtureRoot runs the real scanner on a fixture tree instead of a fixed verdict.
      scanModuleDependencies: (root) => {
        scans.push(root);
        return scanFixtureRoot ? moduleGraph.scanModuleDependencies(scanFixtureRoot) : dependencyScan;
      },
      process: { argv: ['node', 'verify', ...(quick ? ['--quick'] : []), ...args], platform, env, execPath,
        version: 'v22.0.0', versions: { modules: '127' },
        exit(code) { exitCode = code; throw exit; } },
      console: { log() {}, error(message) { errors.push(String(message)); } },
      join: (...parts) => parts.join('/'),
      dirname: (file) => file.slice(0, file.lastIndexOf('/')),
      basename: (file) => file.slice(file.lastIndexOf('/') + 1),
      tmpdir: () => '/system-temp',
      mkdtempSync: (prefix) => {
        const dir = `${prefix}${++tempSequence}`;
        created.push(dir);
        return dir;
      },
      writeFileSync: (file) => { writtenFiles.add(file); },
      unlinkSync: (file) => { writtenFiles.delete(file); },
      rmSync: (target, options) => { removed.push({ target, options }); },
      createRequire: () => () => {
        if (nativeBroken) throw new Error('was compiled against a different Node.js version');
        return class { close() {} };
      },
      existsSync: (file) => {
        if (file.endsWith('/CASE-PROBE')) return caseInsensitiveFs && writtenFiles.has(file.replace(/CASE-PROBE$/, 'case-probe'));
        return !(missingDependency && file === '/repo/src/runner/node_modules');
      },
      readFileSync: (file) => file.endsWith('/package.json')
        ? JSON.stringify({ scripts: { lint: file.includes('/shell/') || customLint ? 'tsc --noEmit && check-js' : 'tsc --noEmit', build: 'build', test: 'test' } })
        : readFileSync(new URL(`../${file.slice('/repo/'.length)}`, import.meta.url), 'utf8'),
      spawnSync: (command, args, options) => {
        calls.push({ name: options.cwd.split('/').pop(), command, args, env: options.env, shell: options.shell });
        if (failBuild && options.cwd.endsWith('/runner') && args[1] === 'build') return { status: 1 };
        if (failTest && options.cwd.endsWith('/runner') && args[0] === 'test') return { status: 1 };
        return { status: 0 };
      },
    });
  } catch (error) { if (error !== exit) throw error; }
  return { calls, exitCode, created, removed, errors, scans };
}
const full = run();
assert.equal(full.exitCode, 0);
assert.equal(full.created.length, 1);
const verifyTempDir = full.created[0];
assert.match(verifyTempDir, /^\/system-temp\/win7-verify-/);
assert.ok(full.calls.every(({ env }) => env.TMPDIR === verifyTempDir && env.TMP === verifyTempDir && env.TEMP === verifyTempDir));
assert.equal(full.removed.length, 1);
assert.equal(full.removed[0].target, verifyTempDir);
assert.equal(full.removed[0].options.recursive, true);
assert.equal(full.removed[0].options.force, true);
const fullTestCalls = full.calls.filter(({ args }) => args[0] === 'test');
assert.ok(fullTestCalls.length > 0);
for (const { args } of fullTestCalls) {
  const cacheIndex = args.indexOf('--cacheDirectory');
  assert.ok(cacheIndex > 1);
  const cacheDir = args[cacheIndex + 1];
  assert.ok(cacheDir.startsWith('/system-temp/'));
  assert.ok(!cacheDir.startsWith(verifyTempDir));
}
const firstTest = full.calls.findIndex(({ args }) => args[0] === 'test');
assert.equal(firstTest, 8);
assert.deepEqual(full.calls.slice(0, firstTest).filter(({ args }) => args[1] === 'build').map(({ name }) => name), names);
assert.deepEqual(full.calls.slice(firstTest).map(({ name }) => name), selectedOrder);
const quick = run({ quick: true });
assert.equal(quick.exitCode, 0);
assert.equal(quick.calls.length, 8);
assert.ok(quick.calls.every(({ args }) => args[0] !== 'test'));
for (const options of [{ failBuild: true }, { missingDependency: true }]) {
  const failed = run(options);
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.calls.every(({ args }) => args[0] !== 'test'));
  assert.equal(failed.created.length, 1);
  assert.equal(failed.removed.length, 0);
  assert.ok(failed.errors.some((line) => line.includes(failed.created[0])));
}
const failedTest = run({ failTest: true });
assert.equal(failedTest.exitCode, 1);
assert.ok(failedTest.calls.some(({ args }) => args[0] === 'test'));
assert.equal(failedTest.created.length, 1);
assert.equal(failedTest.removed.length, 0);
assert.ok(failedTest.errors.some((line) => line.includes(failedTest.created[0])));
console.log('PASS: build-before-test, quick mode, failed build/test and missing dependency barriers');
console.log('PASS: TMPDIR/TMP/TEMP scoped to one run directory, deleted only on success, jest cache kept outside');

const runner = run({ args: ['--module', 'runner', '--test-file', 'tests/actual.test.ts'] });
assert.equal(runner.exitCode, 0);
assert.deepEqual(runner.calls.map(({ name }) => name), ['runner', 'runner']);
assert.ok(runner.calls[1].args.includes('--runTestsByPath'));
const runnerCacheIndex = runner.calls[1].args.indexOf('--cacheDirectory');
assert.ok(runnerCacheIndex > 1);
assert.ok(!runner.calls[1].args[runnerCacheIndex + 1].startsWith(runner.created[0]));
const shell = run({ quick: true, args: ['--module', 'shell'] });
assert.deepEqual(shell.calls.filter(({ args }) => args[1] === 'build').map(({ name }) => name), names);
const daily = run({ args: ['--daily', '--module', 'workspace'] });
assert.ok(daily.calls[1].args.includes('--testPathIgnorePatterns'));
assert.ok(!run({ args: ['--module', 'workspace'] }).calls[1].args.includes('--testPathIgnorePatterns'));
const dailyShell = run({ args: ['--daily', '--module', 'shell'] }).calls.find(({ args }) => args[0] === 'test');
const namePattern = dailyShell.args[dailyShell.args.indexOf('--testNamePattern') + 1];
assert.ok(!new RegExp(namePattern, 'i').test('A9-39 phase 2 fixed secrets contract B2-A37-02 required fields reject absence and wrong types before comparison'));
assert.ok(new RegExp(namePattern, 'i').test('A9-39 phase 2 fixed secrets contract B2-A37-02 requires a typed envelope and matching case identity'));
const shellFile = run({ args: ['--daily', '--module', 'shell', '--test-file', 'tests/actual.test.ts'] }).calls.find(({ args }) => args[0] === 'test');
assert.ok(!shellFile.args.includes('--testNamePattern'));
assert.ok(!run({ args: ['--module', 'shell'] }).calls.some(({ args }) => args.includes('--testNamePattern')));
for (const module of ['state', 'shell']) {
  const broken = run({ nativeBroken: true, args: ['--module', module] });
  assert.equal(broken.exitCode, 1);
  assert.ok(broken.calls.every(({ args }) => args[0] !== 'test'));
}
assert.equal(run({ nativeBroken: true, args: ['--module', 'runner'] }).exitCode, 0);
assert.equal(run({ nativeBroken: true, quick: true }).exitCode, 0);
for (const args of [['--module', 'unknown'], ['--test-file', 'tests/x.test.ts'], ['--module', 'core', '--test-file', '../x.test.ts'], ['--unknown']]) {
  const invalid = run({ args });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.created.length, 0);
}
console.log('PASS: scoped builds, exact test paths, explicit slow exclusions, native ABI barrier and full regression retained');

const custom = run({ customLint: true, args: ['--module', 'runner'] });
assert.deepEqual(custom.calls.map(({ args }) => args[1]), ['lint', 'build', '--']);
console.log('PASS: non-duplicate lint is preserved regardless of module directory');

// Windows: never spawn npm.cmd without a shell (EINVAL since CVE-2024-27980); run npm-cli.js with this Node.
assert.deepEqual(run({ args: ['--module', 'runner'] }).calls.map(({ command, args }) => [command, args[0]]), [['npm', 'run'], ['npm', 'test']]);
const windowsNode = 'C:/node/node.exe';
const fromNpmRun = run({ platform: 'win32', execPath: windowsNode, env: { npm_execpath: 'C:/npm/bin/npm-cli.js' }, args: ['--module', 'runner'] });
assert.equal(fromNpmRun.exitCode, 0);
assert.deepEqual(fromNpmRun.calls.map(({ command, args, shell }) => [command, args[0], args[1], shell]),
  [[windowsNode, 'C:/npm/bin/npm-cli.js', 'run', false], [windowsNode, 'C:/npm/bin/npm-cli.js', 'test', false]]);
for (const env of [{}, { npm_execpath: 'C:/yarn/bin/yarn.js' }]) {
  const direct = run({ platform: 'win32', execPath: windowsNode, env, args: ['--module', 'runner'] });
  assert.equal(direct.exitCode, 0);
  assert.ok(direct.calls.every(({ command, args }) => command === windowsNode && args[0] === 'C:/node/node_modules/npm/bin/npm-cli.js'));
}
assert.ok(run({ args: ['--daily', '--module', 'workspace'], caseInsensitiveFs: false }).calls.find(({ args }) => args[0] === 'test').args.includes('--testNamePattern'));
assert.ok(!run({ args: ['--daily', '--module', 'workspace'], caseInsensitiveFs: true }).calls.find(({ args }) => args[0] === 'test').args.includes('--testNamePattern'));
console.log('PASS: Windows runs npm-cli.js with the current Node and preserves case-sensitive skip behavior');

assert.deepEqual(full.scans, ['/repo']);
assert.deepEqual(quick.scans, ['/repo']);
for (const dependencyScan of [
  { violations: [{ rule: 'build-closure', where: 'src/runner/tests/x.test.ts:3', target: 'src/state/dist' }], staleBaseline: [] },
  { violations: [], staleBaseline: ['src/state/tests/gone.test.ts'] },
]) {
  for (const quickMode of [false, true]) {
    const guarded = run({ quick: quickMode, dependencyScan });
    assert.equal(guarded.exitCode, 1);
    assert.ok(guarded.calls.every(({ args }) => args[1] !== 'build' && args[0] !== 'test'));
    assert.ok(guarded.errors.some((line) => line.includes('模块依赖方向') && (line.includes('src/runner/tests/x.test.ts:3') || line.includes('gone.test.ts'))));
  }
}
console.log('PASS: dependency-direction guard runs before any build and fails on new violations or stale baseline entries');

// Real scanner, real coordinator: a fixture repository whose runner test references state/dist
// (runner's closure is runner only). `npm run build` is `verify_integration.mjs --quick`.
const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = mkdtempSync(join(tmpdir(), 'verify-dependency-guard-'));
try {
  for (const file of ['scripts/verify_integration.mjs', 'scripts/lib/module_graph.mjs', 'src/core/src/state-machine.ts',
    'src/core/src/runtime.ts', 'src/core/src/loop-control.ts', 'src/core/src/policy.ts', 'src/workspace/src/apply.ts',
    'src/runner/src/runner.ts', 'src/git-adapter/src/adapter.ts',
    // The real reverse-layer baseline applies to the fixture, so its source files come along.
    ...moduleGraph.REVERSE_TEST_DEPENDENCY_BASELINE.map((edge) => edge.split(' -> ')[0])]) {
    mkdirSync(dirname(join(fixture, file)), { recursive: true });
    copyFileSync(join(repositoryRoot, file), join(fixture, file));
  }
  for (const name of moduleGraph.MODULES) mkdirSync(join(fixture, 'src', name), { recursive: true });
  mkdirSync(join(fixture, 'src/runner/node_modules'), { recursive: true });
  mkdirSync(join(fixture, 'src/runner/tests'), { recursive: true });
  writeFileSync(join(fixture, 'src/runner/package.json'),
    JSON.stringify({ name: 'fixture-runner', private: true, scripts: { build: "node -e \"require('fs').writeFileSync('built.marker', '1')\"" } }));
  const fixtureTemp = join(fixture, 'tmp');
  mkdirSync(fixtureTemp);
  const marker = join(fixture, 'src/runner/built.marker');
  const verify = (testSource, file = 'src/runner/tests/x.test.ts') => {
    rmSync(marker, { force: true });
    writeFileSync(join(fixture, file), testSource);
    const result = spawnSync(process.execPath, [join(fixture, 'scripts/verify_integration.mjs'), '--quick', '--module', 'runner'], {
      encoding: 'utf8', env: { ...process.env, TMPDIR: fixtureTemp, TMP: fixtureTemp, TEMP: fixtureTemp },
    });
    return { status: result.status, stderr: result.stderr, built: existsSync(marker) };
  };

  // Third-round review counterexamples (P2-1, P2-2). `state` stands for a sibling outside runner's
  // closure; `blocked` sources must fail before the build with this line, `built` ones must build.
  const stateRef = "require('../../state/dist')";
  const division = `/ Number(${stateRef}.n) / 2`;
  const regexThenRef = `/'/.test(s); ${stateRef};`;
  const pathLikeRegex = "/'..\\/..\\/state\\/dist'/.test(s);";
  const semicolonFree = ["import './local'", "import x from './local'", "export * from './local'", 'type T = { a: number }',
    'type T = A', 'interface I { a: number }', 'declare const x: number', 'for (;;) { break', 'for (;;) { continue', 'debugger',
    'a: for (;;) { break a', 'a: for (;;) { continue a'];
  // The jump statements sit in a loop body that closes after the probe line.
  const closing = (statement) => (statement.includes('for (;;) {') ? ' }' : '');
  const thirdRoundBlocked = [
    [`const o = {\n  a: { valueOf: () => 1 } ${division}\n};\n`, 2],
    [`const r = c ?\n  a\n  : { valueOf: () => 1 } ${division};\n`, 3],
    [`switch (x) { case a ? b : { valueOf: () => 1 } ${division}: break; }\n`, 1],
    [`if (a) b(); else outer: { break outer; }\n${regexThenRef}\n`, 2],
    [`const of = 10;\nconst r = of / 2; const s = ${stateRef}.n / 2;\n`, 2],
    [`function f(await: number) { return await ${division}; }\n`, 1],
    [`function f(yield: number) { return yield ${division}; }\n`, 1],
    [`class A { #return = 1; m() { return this.#return ${division}; } }\n`, 1],
    [`declare const o: any;\no.for\nawait (x) ${division};\n`, 3],
    [`declare const f: any;\nconst r = f<number> ${division};\n`, 2],
    ...semicolonFree.map((statement) => [`${statement}\n${regexThenRef}${closing(statement)}\n`, 2]),
  ];
  const thirdRoundBuilt = [
    `if (a) b(); else outer: { break outer; }\n${pathLikeRegex}\nexport {};\n`,
    ...semicolonFree.map((statement) => `${statement}\n${pathLikeRegex}${closing(statement)}\nexport {};\n`),
  ];
  // Fourth-round review (P2-1..P2-5): type ASI, class heritage, async contexts, concise-body ASI,
  // bodyless signatures, `as`/`satisfies` types and conditional type arguments.
  const grouped = `(1 ${division})`;
  const fourthRoundBlocked = [
    [`let x: number\n${grouped};\n`, 2],
    [`let x: number\n[1 ${division}];\n`, 2],
    [`type T = A\n${grouped};\n`, 2],
    [`type T = { a: number }\n${grouped};\n`, 2],
    [`declare const x: { a: number }\n${grouped};\n`, 2],
    [`let x: number\n({ a: 1 ${division} });\n`, 2],
    [`class A { x: number\n[a ${division}] = 1; }\n`, 2],
    [`class C extends o.Base { m() {} }\n${regexThenRef}\n`, 2],
    [`export default class extends o.Base { m() {} }\n${regexThenRef}\n`, 2],
    [`class C extends a.B<T> implements c.D { m() {} }\n${regexThenRef}\n`, 2],
    [`async function g() { class A extends ns.Base { x = await ${division}; } }\n`, 1],
    [`const f = async <T>() => { await ${regexThenRef} };\n`, 1],
    [`const f = async <T extends Foo>() => { await ${regexThenRef} };\n`, 1],
    [`const f = async (x: any): (Promise<void>) => { await ${regexThenRef} };\n`, 1],
    [`class A { async m?() { await ${regexThenRef} } }\n`, 1],
    [`class A { async *m?() { await ${regexThenRef} } }\n`, 1],
    [`async function outer() { const f = (x: number) => x\n{ await ${regexThenRef} } }\n`, 2],
    [`const f = async () => await 1\n!await ${division};\n`, 2],
    [`const o = { async a(): () => void { await ${regexThenRef} } };\n`, 1],
    [`const o = { *g(): () => void { yield ${regexThenRef} } };\n`, 1],
    [`declare function g()\n${regexThenRef}\n`, 2],
    [`declare function g<T>(x: T)\n${regexThenRef}\n`, 2],
    [`const z = x as () => { a: number } ${division};\n`, 1],
    [`const z = x satisfies () => { a: number } ${division};\n`, 1],
    [`const z = x as number\n${grouped};\n`, 2],
    [`const r = f<A extends B ? C : D> ${division};\n`, 1],
    [`const r = x as A<B extends C ? D : E> ${division};\n`, 1],
  ];
  const fourthRoundBuilt = [
    `class C extends o.Base { m() {} }\n${pathLikeRegex}\nexport {};\n`,
    `declare function g()\n${pathLikeRegex}\nexport {};\n`,
    `declare const a: number, b: number, c: number, d: number;\nconst r = a < b ? c : d > ${pathLikeRegex}\nexport {};\n`,
  ];
  // Fifth-round review (P2-1..P2-4, class static blocks): multi-line `as`/`satisfies` types, stale async
  // parameter lists, arrows inside `<...>`, remaining type syntax and `static {}` blocks.
  const pathLikeRegexEmpty = "/'..\\/..\\/state\\/dist'/.test('')";
  const fifthRoundBlocked = [
    ...['as', 'satisfies'].flatMap((op) => [
      ...['||', '&&', '??', '==', '===', '!=', '!=='].map((bin) => [`const z = x ${op} number\n${bin} ${grouped};\n`, 2]),
      [`const z = x ${op} number\n? ${grouped} : 0;\n`, 2],
      [`const z = cond ? x ${op} number\n: ${grouped};\n`, 2],
      [`const z = cond ? x ${op} A extends B\n  ? C\n  : D : ${grouped};\n`, 3],
      [`x ${op} abstract new () => { a: number } ${division};\n`, 1],
      [`x ${op} <T>() => { a: number } ${division};\n`, 1],
      [`x ${op} new <T>() => { a: number } ${division};\n`, 1],
    ]),
    [`const z = cond ? x as A extends B\n  ? C\n  : D : [1 ${division}];\n`, 3],
    [`const f = async (x: any): Promise<void> => {};\nconst g = y => await ${division};\n`, 2],
    [`const f = async (x: any): Promise<void> => {};\nconst g = y => await ${pathLikeRegex}\n`, 2],
    [`const f = cond ? async(x) : 1;\nconst g = y => await ${division};\n`, 2],
    [`const f = cond ? async(x) : 1;\nconst g = y => await ${pathLikeRegex}\n`, 2],
    [`const f = async <T>\n() => { await ${regexThenRef} };\n`, 2],
    [`async function g() { f<() => void>(await /'/.test(''), ${stateRef}); }\n`, 1],
    [`async function g() { class C<T = () => void> {} await ${regexThenRef} }\n`, 1],
    [`f<[number, ...string[]]> ${division};\n`, 1],
    [`f<\`a\${string}b\`> ${division};\n`, 1],
    [`f<{ [K in keyof T]-?: T[K] }> ${division};\n`, 1],
    [`f<{ +readonly [K in keyof T]: T[K] }> ${division};\n`, 1],
    [`f<1 | -1> ${division};\n`, 1],
    [`class C { static { await ${regexThenRef} } }\n`, 1],
  ];
  const fifthRoundBuilt = [
    `const f = async <T>\n() => { await ${pathLikeRegexEmpty}; };\nexport {};\n`,
    `async function g() { f<() => void>(await ${pathLikeRegexEmpty}); }\nexport {};\n`,
    `async function g() { class C<T = () => void> {} await ${pathLikeRegexEmpty}; }\nexport {};\n`,
    `async function g() { class C<T> extends B<() => void> {} await ${pathLikeRegexEmpty}; }\nexport {};\n`,
    `class C { static { await ${pathLikeRegex} } }\nexport {};\n`,
    `declare const a: number, b: number, c: number;\nconst r = a < b - c > ${pathLikeRegex}\nexport {};\n`,
  ];
  // The same lexer runs on JavaScript tests (`.js` lexes `f<T>` as a comparison).
  const fifthRoundBlockedJs = [
    [`const f = cond ? async(x) : 1;\nconst g = y => await ${division};\n`, 2],
    [`const f = cond ? async(x) : 1;\nconst g = y => await ${pathLikeRegex}\n`, 2],
    [`class C { static { await ${regexThenRef} } }\n`, 1],
  ];
  const fifthRoundBuiltJs = [`class C { static { await ${pathLikeRegex} } }\n`];
  // Sixth-round review (P2-1..P2-3 and edge items): `<`/`<=`/`<<` after an `as` type, chained assertions
  // after `f<T>` or `as void`, generic function types across a line break, declarations after `as void`.
  const sixthRoundBlocked = [
    ...['<=', '<', '<<'].map((cmp) => [`declare const x: number;\nconst r = x as number ${cmp} ${grouped};\n`, 2]),
    [`declare const x: number;\nconst r = x satisfies number <= ${grouped};\n`, 2],
    [`declare const x: number;\nconst r = x as number < 10\nconst s = ${grouped};\n`, 3],
    [`declare const x: number;\nconst r = x as abstract new () => { a: number } < ${grouped};\n`, 2],
    // A syntax error (TypeScript opens type arguments at `Foo <`) still reports the next line.
    [`declare const x: number;\nconst r = x as Foo < 10\nconst s = ${grouped};\n`, 3],
    [`const r = f<[number, ...string[]]> as () => { a: number } ${division};\n`, 1],
    [`const r = f<number> satisfies () => { a: number } ${division};\n`, 1],
    [`const z = x as () => void as () => { a: number } ${division};\n`, 1],
    [`const z = x as void satisfies { a: number } ${division};\n`, 1],
    [`const z = x as <T>\n() => { a: number } ${division};\n`, 2],
    [`const z = x as new <T>\n() => { a: number } ${division};\n`, 2],
    [`const z = x as abstract new <T>\n() => { a: number } ${division};\n`, 2],
    [`const z = x satisfies <T extends Foo>\n() => { a: number } ${division};\n`, 2],
    [`const z = x as void\nclass C { m() {} }\n${regexThenRef}\n`, 3],
  ];
  const sixthRoundBuilt = [
    `declare const x: number, s: string;\nconst z = x as number < B >\n${pathLikeRegex}\nexport {};\n`,
    `declare const x: number, s: string;\nconst z = x as void\nclass C { m() {} }\n${pathLikeRegex}\nexport {};\n`,
    `declare const a: number, x: number, readonly: number, s: string;\nconst z = a < (x + readonly) > ${pathLikeRegex}\nexport {};\n`,
  ];
  // Seventh-round review (P2-1 and edge item): `<T>\n(`, `new <T>\n(`, `abstract new <T>\n(` in annotations,
  // aliases, bodyless and async/generator/method return types; mapped modifiers inside `a < {...} >`.
  const seventhRoundForms = [
    ...['<T>', 'new <T>', 'abstract new <T>'].flatMap((g) => [
      [`let f: ${g}\n() => number\nPROBE\n`, 3],
      [`type F = ${g}\n() => number\nPROBE\n`, 3],
      [`declare function g(): ${g}\n() => number\nPROBE\n`, 3],
    ]),
    ...['<T>', 'new <T>', 'abstract new <T>'].flatMap((g) => [
      [`const o = { async m(): ${g}\n() => void { await PROBE } };\n`, 2],
      [`const f = async (): ${g}\n() => void => { await PROBE };\n`, 2],
      [`function* g(): ${g}\n() => void { yield PROBE }\n`, 2],
    ]),
    [`class C { async *m(): abstract new <T>\n() => void { yield PROBE } }\n`, 2],
    [`const o = { async m(): (<T>\n() => void) { await PROBE } };\n`, 2],
    [`function g(): void\nfunction g(): any { return 0 }\nPROBE\n`, 3],
    [`declare const a: number, readonly: number, s: string;\nconst z = a < { x: 1 + readonly } > PROBE\n`, 2],
  ];
  const seventhRoundBlocked = seventhRoundForms.map(([form, line]) => [form.replace('PROBE', regexThenRef), line]);
  const seventhRoundBuilt = seventhRoundForms.map(([form]) => `${form.replace('PROBE', pathLikeRegex)}export {};\n`);
  // Eighth-round review (P2-1..P2-3 and neighbouring forms): parenthesized return types, comparisons after
  // postfix `++`/`--`, and statements that end at a line break before `{` or `/`.
  const blockStatement = '{ const q = 1; }';
  const eighthRoundDivisions = ['void', 'null', 'true', 'false'].flatMap((word) => [
    [`const f = async (x: any): (${word}) => { await 1 ${division}; };\n`, 1],
    [`const f = async (x: any): (${word}) => { await ${regexThenRef} };\n`, 1],
  ]).concat([
    ['(x) => void', 1], ['(this: Foo) => void', 1], ['(type) => void', 1], ['({ a: A[] })', 1], ['([A, B[]])', 1],
  ].map(([type, line]) => [`const f = async (x: any): ${type} => { await 1 ${division}; };\n`, line]), [
    [`function f() { return { a: 1 } ${division}; }\n`, 1],
    [`function* g() { yield { a: 1 } ${division}; }\n`, 1],
    [`const x = { a: 1 } ${division};\n`, 1],
    [`const x = cond ? a :\n{ a: 1 } ${division};\n`, 2],
    [`export default\n{ a: 1 } ${division};\n`, 2],
    [`const x = a > { b: 1 } ${division};\n`, 1],
    [`const x = c ? new Map<A, B>() : 1 ${division};\n`, 1],
    [`const x = c ? (x): T => a : 1 ${division};\n`, 1],
  ]);
  const eighthRoundForms = [
    ...['++', '--'].map((op) => [`a${op} < B > PROBE\n`, 1]),
    ...['o.a', 'o?.a', 'const x = 1', 'const x = `t`', 'const x = /r/', 'arr[0]', 'n++', 'export default 1', 'const f = () => o.a']
      .map((head) => [`${head}\n${blockStatement}\nPROBE\n`, 3]),
    ...['return', 'yield'].map((word) => [`function* g() { ${word}\n${blockStatement}\nPROBE }\n`, 3]),
    [`class C { x = 1\nstatic { } }\nPROBE\n`, 3],
    [`l: for (;;) { break l\n${blockStatement}\nPROBE }\n`, 3],
    [`let a\nPROBE\n`, 2],
    [`function f() { return${String.fromCharCode(0x2028)}PROBE }\n`, 1],
    [`const k = typeof${String.fromCharCode(0xa0)}PROBE\n`, 1],
    [`class A extends class {} { async m() { await PROBE } }\n`, 1],
  ];
  const eighthRoundFormsTs = [
    ...['a!', 'x as void', 'x as const', 'const x = f<T>'].map((head) => [`${head}\n${blockStatement}\nPROBE\n`, 3]),
    ['interface I extends o.A { a: 1 }\nPROBE\n', 2],
    ['namespace A.B {}\nPROBE\n', 2],
  ];
  const blockedForm = ([form, line]) => [form.replace('PROBE', regexThenRef), line];
  const builtForm = ([form]) => `${form.replace('PROBE', pathLikeRegex)}`;
  const eighthRoundBlocked = [...eighthRoundDivisions, ...[...eighthRoundForms, ...eighthRoundFormsTs].map(blockedForm)];
  const eighthRoundBuilt = [...eighthRoundForms, ...eighthRoundFormsTs].map(builtForm);
  const eighthRoundBlockedJs = eighthRoundForms.map(blockedForm);
  const eighthRoundBuiltJs = eighthRoundForms.map(builtForm);
  const sixthRoundBlockedJs = [[`const f = async <const T,>(x) => await ${regexThenRef}\n`, 1]];
  const sixthRoundBuiltJs = [`const f = async <const T,>(x) => await ${pathLikeRegex}\n`];

  const commentOnly = verify("// const old = require('../../state/dist');\n/* import { x } from '../../state/dist'; */\nexport {};\n");
  assert.equal(commentOnly.status, 0, commentOnly.stderr);
  assert.equal(commentOnly.built, true);
  for (const [source, line] of [
    ["\nconst s = require('./../../state/dist');\n", 2],
    ["import { s } from './../../state/dist';\n", 1],
    ["\n\nconst s = import('../../state/dist');\n", 3],
    ["export { s } from '../../state/dist';\n", 1],
    ["const s = require('..\\\\..\\\\state\\\\dist');\n", 1],
    ["const s = require('../dist/../../state/dist/index.js');\n", 1],
    // Second-round review: a division after postfix ++/-- or a TS non-null assertion, and a line
    // comment ended by U+2028, previously hid the reference and the stale state/dist was loaded.
    ["let n = 1;\nconst s = n++ / Number(require('../../state/dist').n) / 2;\n", 2],
    ["let n = 1;\nconst s = n-- / Number(require('../../state/dist').n) / 2;\n", 2],
    ["declare const n: number;\nconst s = n! / Number(require('../../state/dist').n) / 2;\n", 2],
    [`// note${String.fromCharCode(0x2028)}const s = require('../../state/dist');\n`, 1],
    // Third-round review: the reference was hidden inside a misread regex and the stale build ran.
    ...thirdRoundBlocked,
    // Fourth-round review: the same failure through type ASI, class heritage, async and `as` contexts.
    ...fourthRoundBlocked,
    // Fifth-round review: multi-line `as` types, stale async parameter lists, `<...>` arrows, type syntax, static blocks.
    ...fifthRoundBlocked,
    // Sixth-round review: comparisons after `as` types, chained assertions, `<T>\n() =>`, declarations after `as void`.
    ...sixthRoundBlocked,
    // Seventh-round review: generic function types across a line break outside `as`, mapped modifier positions.
    ...seventhRoundBlocked,
    // Eighth-round review: parenthesized return types, comparisons after `++`/`--`, statements that end at a line break.
    ...eighthRoundBlocked,
  ]) {
    const blocked = verify(source);
    assert.equal(blocked.status, 1, source);
    assert.equal(blocked.built, false, `build ran before the guard failed: ${source}`);
    assert.ok(blocked.stderr.includes(`build-closure src/runner/tests/x.test.ts:${line} -> src/state/dist`), blocked.stderr);
  }

  // A regex after a statement head and legal tagged-template escapes are not references and do not
  // crash the scanner (previously exit 1 from a false positive or a RangeError).
  for (const source of ["if (process.env.X) /'..\\/..\\/state\\/dist'/.test('');\nexport {};\n",
    "while (Date.now() < 0) /'..\\/..\\/state\\/dist'/.test('');\nexport {};\n",
    'const tag = (s: TemplateStringsArray) => s.raw;\nexport const t = [tag`\\unicode`, tag`\\x1`, tag`\\u{110000}`];\n',
    ...thirdRoundBuilt, ...fourthRoundBuilt, ...fifthRoundBuilt, ...sixthRoundBuilt, ...seventhRoundBuilt,
    ...eighthRoundBuilt]) {
    const built = verify(source);
    assert.equal(built.status, 0, `${source}\n${built.stderr}`);
    assert.equal(built.built, true);
  }
  // .cts/.mts sources compile (to .cjs/.mjs) under runner's tsconfig, so they are production code.
  writeFileSync(join(fixture, 'src/runner/tests/x.test.ts'), 'export {};\n');
  const jsTest = 'src/runner/tests/y.test.js';
  for (const [source, line] of [...fifthRoundBlockedJs, ...sixthRoundBlockedJs, ...eighthRoundBlockedJs]) {
    const blocked = verify(source, jsTest);
    assert.equal(blocked.status, 1, source);
    assert.equal(blocked.built, false, `build ran before the guard failed: ${source}`);
    assert.ok(blocked.stderr.includes(`build-closure ${jsTest}:${line} -> src/state/dist`), blocked.stderr);
  }
  for (const source of [...fifthRoundBuiltJs, ...sixthRoundBuiltJs, ...eighthRoundBuiltJs]) {
    const built = verify(source, jsTest);
    assert.equal(built.status, 0, `${source}\n${built.stderr}`);
    assert.equal(built.built, true);
  }
  rmSync(join(fixture, jsTest));
  for (const file of ['src/runner/src/x.cts', 'src/runner/src/x.mts']) {
    const blocked = verify("const s = require('../../state/dist');\n", file);
    assert.equal(blocked.status, 1, file);
    assert.equal(blocked.built, false, file);
    assert.ok(blocked.stderr.includes(`production-isolation ${file}:1 -> src/state/dist`), blocked.stderr);
    rmSync(join(fixture, file));
  }

  // The same verdicts inside the coordinator's controlled run: no build or test command is issued.
  writeFileSync(join(fixture, 'src/runner/tests/x.test.ts'), "const s = require('./../../state/dist');\n");
  const guarded = run({ scanFixtureRoot: fixture, args: ['--module', 'runner'] });
  assert.equal(guarded.exitCode, 1);
  assert.deepEqual(guarded.calls, []);
  writeFileSync(join(fixture, 'src/runner/tests/x.test.ts'), "// require('./../../state/dist')\nexport {};\n");
  assert.equal(run({ scanFixtureRoot: fixture, args: ['--module', 'runner'] }).exitCode, 0);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log('PASS: real scanner blocks ./, \\, .., import(), export-from, postfix/non-null division, U+2028-comment and .cts/.mts references before the build; comment-only, statement-head regex and tagged-template sources build');
console.log('PASS: real scanner follows object/ternary/case/label nesting, contextual of/await/yield, private names and semicolon-free declarations/jumps (third-round counterexamples)');
console.log('PASS: real scanner follows type ASI, class heritage, async generic/optional/parenthesized-return contexts, concise-body ASI, bodyless signatures, as/satisfies and conditional type arguments (fourth-round counterexamples)');
console.log('PASS: real scanner follows multi-line as/satisfies types, per-arrow async parameter lists, arrows inside type parameters, abstract/generic function types, rest/template/negative/mapped type arguments and class static blocks in .ts and .js (fifth-round counterexamples)');
console.log('PASS: real scanner follows comparisons after as/satisfies types, chained assertions after f<T> and as void, generic function types across line breaks, declarations after as void and JS async <const T,> (sixth-round counterexamples)');
console.log('PASS: real scanner follows generic function types across line breaks in annotations, aliases and async/generator/method return types, declarations after a void annotation and mapped modifier positions (seventh-round counterexamples)');
console.log('PASS: real scanner follows parenthesized reserved-word/object/tuple return types, comparisons after postfix ++/--, statements that end at a line break before { or /, heritage bodies, type-argument commas and ternary arrow return types in .ts and .js (eighth-round counterexamples)');
