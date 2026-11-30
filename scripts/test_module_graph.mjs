import assert from 'assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  BUILD_ORDER, MODULES, MODULE_DEPENDENCIES, buildClosure,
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

const current = scanModuleDependencies(repositoryRoot);
assert.deepEqual(current.violations, []);
console.log('PASS: repository tree has no dependency-direction violation');

// Literals: comments are skipped; strings, templates and regex literals keep their slashes.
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
console.log('PASS: literals skip comments, keep string/regex slashes and normalize ./, \\ and .. segments');

// Review counterexamples, rounds 1-9. The hand-written lexer that earlier rounds reviewed misread `/`
// (regex or division) or its context in each of them; the compiler's AST is now the only reading.
// `[source, values]` is checked as TypeScript and as JavaScript, `[source, values, mode]` in one mode.
// Values are fixed here, not derived from the compiler, so a wrong parse setting fails them.
const ref = "require('../../c/dist')";
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const D = `/ Number(${ref}.n) / 2`; // divides: the reference is visible
const div = `1 ${D}`;
const reRef = "/'..\\/..\\/c\\/dist'/.test(s);"; // a regex whose body looks like a path: no literal
const reThen = `/'/.test(s); const t = ${ref};`; // a regex containing a quote, then a real reference
const reChoice = `/'/.test(s) ? ${ref} : /'/.test(s);`;
const C = ['../../c/dist'];
const TS = 'ts';
const JS = 'js';
// `PROBE` is where a regex must start: a reference after it is seen, a path inside it is not.
const regexAt = (form, mode) => [[form.replace('PROBE', reThen), C, mode], [form.replace('PROBE', reRef), [], mode]];
const reviewCases = [
  // Rounds 1-2: operands, statement heads, keywords, regex bodies, blocks, line terminators, escapes.
  ...['n++', 'n--', 'o.a', 'a[0]', 'f(x)', '(a)', '(function () { return 1; })()', '/a/g', 'o.return', 'o.typeof', '({ n: 1 })', '10']
    .map((operand) => [`const r = ${operand} ${D};`, C]),
  ...['n!', 'o.a!.b!', 'f<number>', 'x as Map<A, B<C>>'].map((operand) => [`const r = ${operand} ${D};`, C, TS]),
  ...['if (x) PROBE', 'while (x) PROBE', 'for (;;) PROBE', 'for (const x of y) PROBE', 'with (o) PROBE', 'if (a) b(); else PROBE', 'const r = !PROBE',
    'a\n!PROBE', 'const r = a != PROBE', 'function f() { return PROBE }', 'async function f() { await PROBE }', 'function* g() { yield PROBE }',
    'const k = typeof PROBE', 'const k = a in PROBE', 'const k = a instanceof PROBE', 'function f() {}\nPROBE', 'const f = () => {}\nPROBE', 'class A {}\nPROBE',
    'async function f() { for await (const x of y) PROBE }', 'switch (x) { case 1: { a(); }\nPROBE }', 'do PROBE while (0);'].flatMap((form) => regexAt(form)),
  [`const r = /[/'\\]]/g; const q = /\\/'/; const z = /[\\/]'/; const t = ${ref};`, C],
  [`const s = \`a\${\`b\${ {x: 1}.x ${D} }c\`}d\`;`, ['a', 'b', ...C]],
  ...[LS, PS, '\r', '\n', '\r\n'].map((eol) => [`// note${eol}const t = ${ref};`, C]),
  [`#!/usr/bin/env node${LS}const t = ${ref};`, C], [`const a = 'x${LS}y'; const t = ${ref};`, [`x${LS}y`, ...C]],
  ...['\\unicode', '\\x1', '\\u{110000}', '\\u{', '\\1'].map((escape) => [`const a = tag\`${escape}\`; const t = ${ref};`, [escape, ...C]]),
  ["const p = '\\56\\56/\\56\\56/c/dist';", C, JS],
  // Round 3: nesting of `{` and `:`, contextual keywords, private names, semicolon-free statements.
  [`const o = {\n  a: { valueOf: () => 1 } ${D}\n};`, C], [`const r = c ?\n  a\n  : { valueOf: () => 1 } ${D};`, C], [`switch (x) { case a ? b : { n: 1 } ${D}: break; }`, C],
  ...['if (a) b(); else outer: { break outer; }\nPROBE', 'switch (x) { case 1: outer: { break outer; } }\nPROBE', 'for (;;) { break\nPROBE }',
    'a: for (;;) { continue a\nPROBE }', 'debugger\nPROBE', 'const f = async x => await PROBE', 'class A { async [k]() { await PROBE } }',
    'const o = { async *g() { await PROBE } };', 'export {};\nawait PROBE', 'export default function () {}\nPROBE'].flatMap((form) => regexAt(form)),
  ...['type T = { a: number }\nPROBE', 'type T = A\nPROBE', 'interface I { a: number }\nPROBE', 'declare const x: number\nPROBE', 'let x: Map<string, number>\nPROBE',
    'import x = N.y\nPROBE', 'const f = async (x): Promise<void> => await PROBE'].flatMap((form) => regexAt(form, TS)),
  ["import './local'\n" + reThen, ['./local', ...C]], ["import x = require('./local')\n" + reRef, ['./local'], TS],
  [`const of = 10;\nconst r = of / 2; const s = ${ref}.n / 2;`, C], [`function f(await) { return await ${D}; }`, C], [`function f(yield) { return yield ${D}; }`, C],
  [`await ${D};`, C], [`class A { #return = 1; m() { return this.#return ${D}; } }`, C], [`o.for\nawait (x) ${D};`, C], [`const A = class {}\n${D};`, C],
  // Round 4: type ASI, class heritage, async contexts, concise bodies, bodyless signatures, `as`.
  [`let x: number\n(${div});`, C, TS], [`type T = A\n[${div}];`, C, TS], [`class A { x: number\n[a ${D}] = 1; }`, C, TS],
  [`async function g() { class A extends ns.Base { x = await ${D}; } }`, C], [`const f = async () => await 1\n!await ${D};`, C],
  ...['x as () => { a: number }', 'x satisfies { a: number }', 'x as () => void', 'f<A extends B ? C : D>', 'x as A<B extends C ? D : E>']
    .map((operand) => [`const z = ${operand} ${D};`, C, TS]),
  ...regexAt('class C extends o.Base { m() {} }\nPROBE'), ...regexAt('async function outer() { const f = (x) => x\n{ await PROBE } }'),
  ...['const f = async <T>() => { await PROBE };', 'class A { async m?() { await PROBE } }', 'const o = { async a(): () => void { await PROBE } };',
    'class C extends a.B<T> implements c.D { m() {} }\nPROBE', 'declare function g<T>(x: T)\nPROBE', 'const r = a < b ? c : d > PROBE',
    'const f = async (x: any): (Promise<void>) => { await PROBE };'].flatMap((form) => regexAt(form, TS)),
  // Round 5: multi-line `as`, stale async parameters, arrows inside `<...>`, type syntax, static blocks.
  ...['||', '&&', '??', '==', '!=='].map((op) => [`const z = x as number\n${op} (${div});`, C, TS]),
  [`const z = cond ? x as A extends B\n  ? C\n  : D : (${div});`, C, TS], [`const f = cond ? async(x) : 1;\nconst g = y => await ${D};`, C],
  [`const f = cond ? async(x) : 1;\nconst g = y => await ${reRef.replace('.test(s)', ' 2')}`, C], [`class C { static { function h() { await ${D}; } } }`, C],
  ...['x as abstract new <T>() => { a: number }', 'f<[number, ...string[]]>', 'f<{ +readonly [K in keyof T]-?: T[K] }>', 'f<1 | -1>', 'x as unique symbol']
    .map((operand) => [`${operand} ${D};`, C, TS]),
  ...regexAt('class C { static { await PROBE } }'), ...regexAt('const r = a < b - c > PROBE'),
  ...['const f = async <T>\n() => { await PROBE };', 'async function g() { class C<T = () => void> {} await PROBE }'].flatMap((form) => regexAt(form, TS)),
  // Round 6: comparisons after `as`, chained assertions, generic function types, JS `async <const T,>`.
  ...['<=', '<', '<<'].map((op) => [`const r = x as number ${op} (${div});`, C, TS]),
  ...['f<number> satisfies () => { a: number }', 'x as () => void as () => { a: number }', 'x as <T>\n() => { a: number }'].map((operand) => [`const r = ${operand} ${D};`, C, TS]),
  ...regexAt('const z = x as void\nclass C { m() {} }\nPROBE', TS), ...regexAt('const z = a < (x + readonly) > PROBE', TS),
  ...regexAt('const f = async <const T,>(x) => await PROBE', JS),
  // Round 7: `<T>\n(` in annotations, aliases and return types; mapped modifiers.
  ...['<T>', 'new <T>', 'abstract new <T>'].flatMap((g) => [`let f: ${g}\n() => number\nPROBE`, `type F = ${g}\n() => number\nPROBE`,
    `const o = { async m(): ${g}\n() => void { await PROBE } };`, `function* g(): ${g}\n() => void { yield PROBE }`].flatMap((form) => regexAt(form, TS))),
  ...regexAt('const z = a < { x: 1 + readonly } > PROBE', TS), ...regexAt('function g(): void\nfunction g(): any { return 0 }\nPROBE', TS),
  // Round 8: parenthesized return types, `a++ < B >`, statements that end at a line break.
  ...['(void)', '(null)', '(typeof x)', '({ a: A[] })', '([A, B[]])', '(x) => void', '(this: Foo) => void'].map((type) => [`const f = async (x: any): ${type} => { await ${div}; };`, C, TS]),
  ...['a++ < B > PROBE', 'o.a\n{ const q = 1; }\nPROBE', 'function f() { return\n{ const q = 1; }\nPROBE }', 'class C { x = 1\nstatic { } }\nPROBE', 'let a\nPROBE',
    `function f() { return${LS}PROBE }`, 'const k = typeof\u00a0PROBE', 'class A extends class {} { async m() { await PROBE } }'].flatMap((form) => regexAt(form)),
  ...['x as const\n{ const q = 1; }\nPROBE', 'interface I extends o.A { a: 1 }\nPROBE', 'namespace A.B {}\nPROBE'].flatMap((form) => regexAt(form, TS)),
  [`const x = c ? (x): T => a : ${div};`, C, TS], [`const x = c ? new Map<A, B>() : ${div};`, C, TS], [`const x = a > { b: 1 } ${D}`, C],
  // Round 9 P2-1..P2-7, each with the regex that must not be reported.
  [`async function af(c, s) {\n  (c ? await /'/.test(s) : [1]); ${ref};\n}`, C], [`async function af(c, s) { (c ? await /'/.test(s) : [1]); ${ref}; }`, C],
  [`async function af(c, s) { (c ? await /'/.test(s) : [1])\n${ref}; }`, C], [`async function af(c, s) {\n  (c ? await /'..\\/..\\/c\\/dist'/.test(s) : [1]);\n}`, []],
  [`async function f(c: any, a: any, await: any, s: any) { return c ? (a = await ${reChoice.slice(0, -1)}) : 0; }`, C, TS],
  ["async function f(c: any, a: any, await: any, s: any) { return c ? (a = await /'..\\/..\\/c\\/dist'/.test(s)) : 0; }", [], TS],
  [`import './local'\na = 1\nawait ${reChoice}`, ['./local', ...C]], [`import './local'\na = 1\nawait ${reRef}`, ['./local']],
  [`const f = async (x: any): ({ [K in keyof T]: U }) => { return ${div}; };`, C, TS], ...regexAt('const f = async (x: any): ({ [K in keyof T]: U }) => { await PROBE };', TS),
  [`function g(z, s, await, b) { switch (z) { case async (x) => 1: await / 1, b = ${reChoice} } }`, C],
  [`async function g(z, s) { switch (z) { case (x) => 1: await ${reChoice} } }`, C], [`async function g(z, s) { switch (z) { case (x) => 1: await ${reRef} } }`, []],
  ...['/* c */', ' '.repeat(70)].flatMap((gap) => [[`function* g() { const f = (a = yield / 1, b = ${reChoice.slice(0, -1)}) ${gap} => 1; }`, C],
    [`function* g() { const f = (a = yield / 1, b = /'..\\/..\\/c\\/dist'/.test(s)) ${gap} => 1; }`, []]]),
  ...['(b in c)', '(void 0)', 'void 0'].flatMap((middle) => [[`const r = a < ${middle} > ${reChoice}`, C], [`const r = a < ${middle} > ${reRef}`, []]]),
  [`const r = a < (x as B) > ${reChoice}`, C, TS], [`const r = a < (x as B) > ${reRef}`, [], TS],
  // Neighbouring forms: JavaScript compares where TypeScript takes type arguments.
  [`const r = a < b > ${reThen}`, C, JS], [`z = a < B > ${D};`, C, TS],
];
for (const [source, values, mode] of reviewCases) {
  for (const typescript of [true, false]) {
    if (mode && mode !== (typescript ? TS : JS)) continue;
    assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, `${typescript ? TS : JS}: ${source}`);
  }
}
// Kinds: every specifier form is `module`, any other literal is `path`.
for (const [source, kind, typescript = true] of [
  ["import '../x'", 'module'], ["import { a } from '../x'", 'module'], ["import type { A } from '../x'", 'module'], ["export * from '../x'", 'module'],
  ["import a = require('../x')", 'module'], ["type T = import('../x').T", 'module'], ["type T = typeof import('../x')", 'module'], ["import('../x')", 'module', false],
  ["import(/* c */ `../x`)", 'module', false], ["require('../x')", 'module', false], ['require(`../x${y}`)', 'module', false], ["require.resolve('../x')", 'module', false],
  ["require((('../x')))", 'module', false], ["require.resolve(('../x'))", 'module', false], ['require(String.raw`../x`)', 'module', false], ["(require)(('../x'))", 'module', false],
  ["require('../x' as string)", 'module'], ["require(('../x' as string)!)", 'module'], ["require(<string>'../x')", 'module'], ["require.resolve('../x' satisfies string)", 'module'],
  ["import(('../x' as string)!)", 'module'], ["module.require('../x')", 'module', false], ["module.require.resolve(('../x'))", 'module', false],
  ["require?.('../x')", 'module', false], ["require?.resolve?.('../x')", 'module', false], ["(require as any)('../x')", 'module'],
  ["o.require('../x')", 'path', false], ["o.module.require('../x')", 'path', false], ["f('../x')", 'path', false], ["require(f('../x'))", 'path', false],
  ['require(tag`../x`)', 'path', false], ['f(String.raw`../x`)', 'path', false],
  ["path.join(__dirname, '../x')", 'path', false], ["type T = '../x'", 'path'], ["type T = A['../x']", 'path'], ["declare module '../x' {}", 'path'],
]) assert.deepEqual(extractPathLiterals(source, { typescript }), [{ value: '../x', line: 1, kind }], source);
assert.deepEqual(extractPathLiterals("require['resolve']((String.raw`../x`))", { typescript: false }),
  [{ value: 'resolve', line: 1, kind: 'path' }, { value: '../x', line: 1, kind: 'module' }]);
assert.deepEqual(extractPathLiterals("module['require']['resolve']((String.raw`../x` as string)!)", { typescript: true }),
  [{ value: 'require', line: 1, kind: 'path' }, { value: 'resolve', line: 1, kind: 'path' }, { value: '../x', line: 1, kind: 'module' }]);
// Tagged templates keep the raw quasi (String.raw), so a backslash path is still checked.
assert.deepEqual(extractPathLiterals('const p = String.raw`..\\..\\c\\dist`;'),
  [{ value: '....cdist', raw: '..\\..\\c\\dist', line: 1, kind: 'path' }]);
assert.deepEqual(extractPathLiterals('const p = String.raw`..\\c\r\n${x}`;'), [{ value: '..c\n', raw: '..\\c\n', line: 1, kind: 'path' }]);
assert.equal(resolveRelativeLiteral('src/a/tests/x.test.ts', '..\\..\\c\\dist'), 'src/c/dist');
// Reported lines count LF, CRLF and lone CR; U+2028/U+2029 are not line breaks of an editor.
assert.deepEqual(extractPathLiterals(`a;\r\nb;\rc;\n${ref}`).map(({ line }) => line), [4]);
assert.deepEqual(extractPathLiterals(`a;${LS}b;${PS}${ref}`).map(({ line }) => line), [1]);
// A long concatenation nests one level per operand and must not exhaust the call stack.
assert.equal(extractPathLiterals(`const x = ${Array(20000).fill("'a'").join(' + ')};`).length, 20000);
console.log(`PASS: ${reviewCases.length} review counterexamples (rounds 1-9, P2-1..P2-7 included), specifier kinds, raw templates and editor lines`);

// Fail closed: what the compiler cannot read exactly as the engine runs it is a finding of its own.
const scanText = (text, name = 'x.test.js') => scanModuleDependencies('/repo', {
  fs: { readdirSync: (directory) => (/[\\/]a$/.test(directory) ? [{ name, isDirectory: () => false }] : []), readFileSync: () => text },
  dependencies: { a: [], c: [] }, repositoryRoot,
}).violations.map(({ rule, where, target, kind }) => `${rule} ${where} ${target} ${kind}`);
for (const [text, where, name] of [
  ["f(\n  a b c", '2 TS1005'], ["(async <b, c> (/'/)); require('../c/dist')", '1 TS1138'], ["x\n--> /*\nrequire('../c/dist')\n--> */", '2 TS1109'],
  ["a <!-- /*\nrequire('../c/dist')\n<!-- */ b", '1 <!--'], ["function f('../c/dist') {}", '1 TS1003', 'x.ts'],
]) {
  const [line, target] = where.split(' ');
  assert.ok(scanText(text, name).includes(`unreadable-source src/a/${name ?? 'x.test.js'}:${line} ${target} syntax`), `${text}: ${scanText(text, name)}`);
}
for (const text of ["'\\56'; 010; 08;", "'<!--'; /<!--/; `<!--${1}<!--`; // <!--", '#!/usr/bin/env node <!--\n1;']) assert.deepEqual(scanText(text), [], text);
assert.deepEqual(scanText('f(a <!--b);', 'x.ts'), []);
// .mjs/.mts are modules without import/export: a top-level `await` is a keyword and a regex follows it.
const topLevelAwait = "await /'/.test(s) ? require('../../c/dist') : /'/.test(s);";
for (const name of ['x.mjs', 'x.mts']) assert.deepEqual(scanText(topLevelAwait.replace('../../', '../'), name), [`build-closure src/a/${name}:1 src/c/dist module`], name);
// JSX is parsed in .tsx, where a quote in its text is no string.
assert.deepEqual(scanText("const x = <p>it's {require('../c/dist')}</p>;", 'x.tsx'), ['build-closure src/a/x.tsx:1 src/c/dist module']);

// No installed typescript: the scan throws instead of passing. The copied script finds none around it.
const isolated = mkdtempSync(join(tmpdir(), 'module-graph-missing-'));
try {
  const copy = join(isolated, 'scripts', 'lib', 'module_graph.mjs');
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(join(repositoryRoot, 'scripts', 'lib', 'module_graph.mjs'), copy);
  const isolatedGraph = await import(pathToFileURL(copy).href);
  const missing = { code: 'MODULE_GRAPH_TYPESCRIPT_MISSING', message: /npm ci --prefix src\/runner/ };
  assert.throws(() => isolatedGraph.scanModuleDependencies(isolated), missing);
  assert.throws(() => isolatedGraph.extractPathLiterals(ref), missing);
  // It loads the copy under the scanned repository, then works; a broken copy is not skipped silently.
  assert.deepEqual(isolatedGraph.extractPathLiterals(ref, { repositoryRoot }).map(({ value }) => value), C);
  const broken = join(isolated, 'src', 'runner', 'node_modules', 'typescript');
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, 'package.json'), '{"main":"index.js"}');
  writeFileSync(join(broken, 'index.js'), "throw new Error('broken copy');");
  assert.throws(() => isolatedGraph.scanModuleDependencies(isolated), /broken copy/);
} finally {
  rmSync(isolated, { recursive: true, force: true });
}
console.log('PASS: unreadable sources and a missing or broken typescript fail closed; .mjs/.mts are modules and .tsx is JSX');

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
  // Every suffix tsc compiles from src/** is scanned (.cts compiles to .cjs, .mts to .mjs).
  write('src/a/src/compiled.cts', "const c = require('../../c/dist');\n");
  write('src/a/src/esm.mts', "import { c } from '../../c/dist';\n");
  write('src/a/src/view.tsx', "export { c } from '../../c/src';\n");
  write('src/a/src/types.d.cts', "import type { C } from '../../c/src';\n");
  // Second-round counterexamples at scan level.
  write('src/a/tests/postfix.cts', "let n = 1;\nconst r = n++ / Number(require('../../c/dist').n) / 2;\n");
  write('src/a/tests/non-null.test.ts', "const r = n! / Number(require('../../c/dist').n) / 2;\n");
  write('src/a/tests/line-separator.test.ts', `// note${LS}const c = require('../../c/dist');\n`);
  write('src/a/tests/raw.test.ts', 'const c = require(String.raw`..\\..\\c\\dist`);\n');
  write('src/a/tests/statement-head.test.ts', "if (process.env.X) /'..\\/..\\/c\\/dist'/.test(s);\n");
  write('src/b/tests/root.test.mts', "import r from '../../shell/product/history.cjs';\nimport o from '../../shell/product/other.mjs';\n");
  write('src/a/node_modules/pkg/index.js', "require('../../../c/dist');\n");
  write('src/a/dist/index.js', "require('../../c/dist');\n");
  write('src/b/tests/root.test.ts', "const r = require(\"../../shell/product/runtime\");\n");
  write('src/b/tests/history-template.test.ts', 'const r = require(`../../shell/product/history`);\n');
  write('src/b/tests/history-js.test.ts', "const r = require('../../shell/product/history.js');\n");
  write('src/b/tests/widened.test.ts', "const h = require('../../shell/product/history');\nconst o = require('../../shell/product/other');\n");
  write('src/c/tests/c.test.ts', "import '../src/own';\n");
  write('src/shell/product/main.js', "require('../../a/dist');\nrequire('../dist/ipc');\n");
  write('src/shell/src/ipc.ts', "export {};\n");

  write('src/shell/tests/product/own.test.ts', "require('../../product/history');\n");
  const result = scanModuleDependencies(fixture, { dependencies });
  const closureViolation = (file, line, target, kind = 'module') => ({
    rule: 'build-closure', where: `src/a/tests/${file}:${line}`, target, kind, detail: 'c not in a closure',
  });
  const isolation = (file, target) => ({ rule: 'production-isolation', where: `src/a/src/${file}:1`, target, kind: 'module' });
  assert.deepEqual(result.violations, [
    isolation('compiled.cts', 'src/c/dist'),
    isolation('esm.mts', 'src/c/dist'),
    { rule: 'production-isolation', where: 'src/a/src/index.ts:3', target: 'src/b/dist', kind: 'module' },
    isolation('types.d.cts', 'src/c/src'),
    isolation('view.tsx', 'src/c/src'),
    closureViolation('backslash.test.ts', 1, 'src/c/dist'),
    closureViolation('dot-prefix.test.ts', 1, 'src/c/dist'),
    closureViolation('dotdot.test.ts', 1, 'src/c/dist'),
    closureViolation('dynamic-import.test.ts', 2, 'src/c/dist'),
    closureViolation('joined.test.ts', 1, 'src/c/dist', 'path'),
    closureViolation('line-separator.test.ts', 1, 'src/c/dist'),
    closureViolation('non-null.test.ts', 1, 'src/c/dist'),
    closureViolation('postfix.cts', 2, 'src/c/dist'),
    closureViolation('raw.test.ts', 1, 'src/c/dist'),
    closureViolation('re-export.test.ts', 1, 'src/c/dist'),
    closureViolation('stale.test.ts', 3, 'src/c/dist/index.js'),
    closureViolation('static-import.test.ts', 1, 'src/c/dist'),
    { rule: 'reverse-layer', where: 'src/b/tests/history-js.test.ts:1', target: 'src/shell/product/history.js', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/history-template.test.ts:1', target: 'src/shell/product/history', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.mts:1', target: 'src/shell/product/history.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.mts:2', target: 'src/shell/product/other.mjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.ts:1', target: 'src/shell/product/runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/widened.test.ts:1', target: 'src/shell/product/history', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/widened.test.ts:2', target: 'src/shell/product/other', kind: 'module' },
  ]);
  // A regex after a statement head is not a path literal.
  assert.ok(!result.violations.some(({ where }) => where.startsWith('src/a/tests/statement-head.test.ts')));
  assert.ok(!result.violations.some(({ where }) => where.startsWith('src/a/tests/comments.test.ts')));

  // Declaring a build dependency clears closure findings only.
  const fixed = scanModuleDependencies(fixture, { dependencies: { ...dependencies, a: ['b', 'c'] } });
  assert.deepEqual(fixed.violations, result.violations.filter(({ rule }) => rule !== 'build-closure'));
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log('PASS: isolation, closure and reverse-layer rules fire with file:line for ./, \\, .., import(), export from, String.raw and .cts/.mts/.tsx sources; comments, node_modules and dist are skipped');

// Case-insensitive directory matching and npm workspace package aliases (`@win7-agent/*`).
const aliasFixture = mkdtempSync(join(tmpdir(), 'module-graph-alias-'));
try {
  const write = (relative, text) => {
    const file = join(aliasFixture, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const dependencies = { a: ['b'], b: [], c: [], git: [], 'git-adapter': [], shell: ['a', 'b', 'c', 'git', 'git-adapter'] };
  write('src/c/package.json', JSON.stringify({ name: '@win7-agent/c', main: 'dist/index.js' }));
  write('src/shell/package.json', JSON.stringify({ name: '@win7-agent/shell', main: 'jest.config.js' }));
  write('src/git-adapter/package.json', JSON.stringify({ name: '@win7-agent/git-adapter' }));
  write('src/b/SRC/case-prod.ts', "const c = require('../../C/dist');\n");
  write('src/a/src/pkg-prod.ts', "import '@win7-agent/c/src/helper';\nimport '@win7-agent/shell';\n");
  write('src/a/tests/case-closure.test.ts', "const c = require('..\\\\..\\\\C\\\\Dist');\nconst s = require('../../C/SRC/ok');\n");
  write('src/a/tests/pkg-alias.test.ts', [
    "import { c } from '@win7-agent/c';",
    "import { d } from '@WIN7-AGENT/c/dist';",
    "require.resolve('@win7-agent/shell/Product/runtime');",
    "const label = '@win7-agent/c';",
    "import { helper } from '@win7-agent/c/src/helper';",
    "const nm = require('../../node_modules/@win7-agent/c/dist');",
    "const sh = require('@win7-agent/shell');",
    "require.resolve(('@win7-agent/shell/product/a9-agent-runtime'));",
    "require['resolve']('@win7-agent/shell/product/a9-agent-runtime');",
    "require.resolve(String.raw`@win7-agent\\shell\\product\\a9-agent-runtime`);",
    "const safeRaw = f(String.raw`@win7-agent/shell/product/a9-agent-runtime`);",
    "require.resolve('@win7-agent/shell/../../../src/c/dist');",
  ].join('\n'));
  write('src/b/tests/case-reverse.test.ts', "import r from '../../SHELL/Product/runtime';\n");
  write('src/git/tests/prefix.test.ts', [
    "import '@win7-agent/git';",
    "import '@win7-agent/git-adapter/dist';",
    "import '@win7-agent/git-adapter';",
  ].join('\n'));
  write('src/c/src/helper.ts', 'export const helper = 1;\n');
  write('src/shell/src/ok.ts', 'export const ok = 1;\n');
  const { violations } = scanModuleDependencies(aliasFixture, { dependencies });
  assert.deepEqual(violations, [
    { rule: 'production-isolation', where: 'src/a/src/pkg-prod.ts:1', target: 'src/c/src/helper', kind: 'module' },
    { rule: 'production-isolation', where: 'src/a/src/pkg-prod.ts:1', target: 'src/c/src/helper.ts', kind: 'module' },
    { rule: 'production-isolation', where: 'src/a/src/pkg-prod.ts:2', target: 'src/shell/jest.config.js', kind: 'module' },
    { rule: 'build-closure', where: 'src/a/tests/case-closure.test.ts:1', target: 'src/C/Dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'build-closure', where: 'src/a/tests/pkg-alias.test.ts:1', target: 'src/c/dist/index.js', kind: 'module', detail: 'c not in a closure' },
    { rule: 'build-closure', where: 'src/a/tests/pkg-alias.test.ts:2', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'reverse-layer', where: 'src/a/tests/pkg-alias.test.ts:3', target: 'src/shell/Product/runtime', kind: 'module' },
    { rule: 'build-closure', where: 'src/a/tests/pkg-alias.test.ts:6', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'reverse-layer', where: 'src/a/tests/pkg-alias.test.ts:8', target: 'src/shell/product/a9-agent-runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/pkg-alias.test.ts:9', target: 'src/shell/product/a9-agent-runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/pkg-alias.test.ts:10', target: 'src/shell/product/a9-agent-runtime', kind: 'module' },
    { rule: 'build-closure', where: 'src/a/tests/pkg-alias.test.ts:12', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'production-isolation', where: 'src/b/SRC/case-prod.ts:1', target: 'src/C/dist', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/case-reverse.test.ts:1', target: 'src/SHELL/Product/runtime', kind: 'module' },
    { rule: 'build-closure', where: 'src/git/tests/prefix.test.ts:2', target: 'src/git-adapter/dist', kind: 'module', detail: 'git-adapter not in git closure' },
  ]);
  // package.json `exports` (root `.`, subpath `./runtime`, conditional & wildcard targets, safe remap, null block, case-sensitive exact, types + dir main, String.raw & node_modules traversal).
  write('src/shell/package.json', JSON.stringify({
    name: '@win7-agent/shell',
    main: 'jest.config.js',
    exports: {
      '.': { types: './dist/index.d.ts', default: './product/a9-agent-runtime.js' },
      './runtime': './product/a9-agent-runtime.js',
      './feat/*': './dist/*.js',
    },
  }));
  write('src/a/tests/exports.test.ts', [
    "import '@win7-agent/shell';",
    "import '@win7-agent/shell/runtime';",
    "import '@win7-agent/shell/feat/mod';",
    "require(('../../shell/product/a9-agent-runtime' as string)!);",
    "module['require'].resolve(<string>'@win7-agent/shell/runtime');",
  ].join('\n'));
  const exportViolations = scanModuleDependencies(aliasFixture, { dependencies }).violations
    .filter(({ where }) => where.startsWith('src/a/tests/exports.test.ts:'));
  assert.deepEqual(exportViolations, [
    { rule: 'reverse-layer', where: 'src/a/tests/exports.test.ts:1', target: 'src/shell/product/a9-agent-runtime.js', kind: 'module' },
    { rule: 'build-closure', where: 'src/a/tests/exports.test.ts:1', target: 'src/shell/dist/index.d.ts', kind: 'module', detail: 'shell not in a closure' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports.test.ts:2', target: 'src/shell/product/a9-agent-runtime.js', kind: 'module' },
    { rule: 'build-closure', where: 'src/a/tests/exports.test.ts:3', target: 'src/shell/dist/mod.js', kind: 'module', detail: 'shell not in a closure' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports.test.ts:4', target: 'src/shell/product/a9-agent-runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports.test.ts:5', target: 'src/shell/product/a9-agent-runtime.js', kind: 'module' },
  ]);
  const escaped = scanModuleDependencies('/repo', {
    fs: { readdirSync: (d) => (/[\\/]a$/.test(d) ? [{ name: 'x.test.ts', isDirectory: () => false }] : []),
      readFileSync: () => [
        "import '@win7-agent/shell/../c/dist';",
        "import '@win7-agent/shell/../../../src/c/dist';",
        "import '../../node_modules/@win7-agent/shell/../../src/c/dist';",
        "import '@win7-agent/c/../../../../outside/dist';",
        'require(String.raw`.\\./c/dist`);',
        'require(String.raw`..\\c\\dist`);',
      ].join('\n') },
    dependencies: { a: [], c: [], shell: ['a', 'c'] }, repositoryRoot,
  }).violations;
  assert.deepEqual(escaped, [
    { rule: 'build-closure', where: 'src/a/x.test.ts:1', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'build-closure', where: 'src/a/x.test.ts:2', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'build-closure', where: 'src/a/x.test.ts:3', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
    { rule: 'build-closure', where: 'src/a/x.test.ts:6', target: 'src/c/dist', kind: 'module', detail: 'c not in a closure' },
  ]);
} finally {
  rmSync(aliasFixture, { recursive: true, force: true });
}
const exportsEdgeFixture = mkdtempSync(join(tmpdir(), 'module-graph-exports-'));
try {
  const writeEdge = (relative, text) => {
    const file = join(exportsEdgeFixture, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  let deep = './product/a9-agent-runtime.js';
  for (let i = 0; i < 400; i++) deep = { default: deep };
  writeEdge('src/shell/package.json', JSON.stringify({
    name: '@win7-agent/shell',
    main: './product/dir-main.js',
    types: './product/types-entry.d.ts',
    exports: {
      '.': './jest.config.js',
      './RUNTIME': null,
      './blocked': null,
      './cond-null': { default: null, require: './product/private.cjs' },
      './cond-backtrack': { node: { browser: './jest.config.js' }, default: './product/private.cjs' },
      './arr-pass': [{ default: null }, './product/private.cjs'],
      './arr-block': { node: [{ default: null }], default: './product/private.cjs' },
      './product/blocked.js': null,
      './product/a9-agent-runtime.js': './jest.config.js',
      './feature/*.cjs': null,
      './feature/*': './product/*.cjs',
      './raw/*': './*/product/a.cjs',
      './feat/*': null,
      './*': './product/*.js',
      './deep': deep,
    },
  }));
  writeEdge('src/a/tests/exports-edge.test.ts', [
    "import '@win7-agent/shell/product/a9-agent-runtime.js';",
    "import '@win7-agent/shell/blocked';",
    "import '@win7-agent/shell/cond-null';",
    "import '@win7-agent/shell/cond-backtrack';",
    "import '@win7-agent/shell/arr-pass';",
    "import '@win7-agent/shell/arr-block';",
    "import '@win7-agent/shell/product/blocked.js';",
    "import '@win7-agent/shell/feat/mod';",
    "import '@win7-agent/shell/runtime';",
    "import '@win7-agent/shell';",
    "const dirMain = require('../../shell');",
    "const statOnly = statSync('../../shell');",
    "import '@win7-agent/shell/deep';",
    "import '../../../node_modules/@win7-agent/b/../../src/shell/product/a9-agent-runtime';",
    "import '@win7-agent/shell/feature/.cjs';",
    "import '@win7-agent/shell/feature/a.cjs';",
    "import \"@win7-agent/shell/raw/$'\";",
    "require('../../../node_modules/@win7-agent/shell/public');",
  ].join('\n'));
  writeEdge('src/b/package.json', JSON.stringify({
    name: '@win7-agent/b',
    main: 'jest.config.js',
    exports: { '.': './jest.config.js' },
  }));
  writeEdge('src/b/src/ok.ts', 'export const b = 1;\n');
  writeEdge('src/a/tests/b-main-safe.test.ts', [
    "import '@win7-agent/b';",
    "const d = require('../../b');",
  ].join('\n'));
  const edgeViolations = scanModuleDependencies(exportsEdgeFixture, {
    dependencies: { a: [], b: [], shell: ['a', 'b'] },
  }).violations;
  assert.deepEqual(edgeViolations, [
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:4', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:5', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:9', target: 'src/shell/product/runtime.js', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:10', target: 'src/shell/product/types-entry.d.ts', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:11', target: 'src/shell/product/dir-main.js', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:11', target: 'src/shell/product/types-entry.d.ts', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:13', target: 'src/shell/product/a9-agent-runtime.js', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:14', target: 'src/shell/product/a9-agent-runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/exports-edge.test.ts:15', target: 'src/shell/product/.cjs.cjs', kind: 'module' },
  ]);
} finally {
  rmSync(exportsEdgeFixture, { recursive: true, force: true });
}
const tsAndNullFixture = mkdtempSync(join(tmpdir(), 'module-graph-ts-'));
try {
  const writeTs = (relative, text) => {
    const file = join(tsAndNullFixture, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  writeTs('src/a/tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2020', module: 'commonjs', resolveJsonModule: true } }));
  writeTs('src/shell/jest.config.js', 'module.exports = {};\n');
  writeTs('src/shell/public.cjs', 'module.exports = {};\n');
  writeTs('src/shell/product/private.cjs', 'module.exports = {};\n');
  writeTs('src/shell/product/private.d.ts', 'export type X = number;\n');
  writeTs('src/shell/product/private.d.cts', 'export type Y = number;\n');
  writeTs('src/shell/product/a9-agent-runtime.js', 'module.exports = {};\n');
  writeTs('src/shell/package.json', JSON.stringify({
    name: '@win7-agent/shell',
    main: './product/private.cjs',
    exports: {
      '.': './jest.config.js',
      './product/private': null,
      './product/private.cjs': null,
      './product/a9-agent-runtime.js': './jest.config.js',
      './public': './product/private.cjs',
    },
  }));
  writeTs('src/a/src/type-imports.ts', [
    "import type { X } from '@win7-agent/shell/product/private';",
    "import type { Y } from '@win7-agent/shell';",
    'export type Z = [X, Y];',
  ].join('\n'));
  writeTs('src/a/tests/rel-link.test.ts', [
    "const blockedRel = require('../../../node_modules/@win7-agent/shell/product/private.cjs');",
    "const safeRel = require('../../../node_modules/@win7-agent/shell/public');",
    "const statDir = statSync('../../shell');",
    "const loadDir = require('../../shell');",
    "import '@win7-agent/shell/product/a9-agent-runtime.js';",
    "import type { Y } from '@win7-agent/shell';",
  ].join('\n'));
  const tsAndRelViolations = scanModuleDependencies(tsAndNullFixture, {
    dependencies: { a: [], shell: ['a'] },
  }).violations;
  assert.deepEqual(tsAndRelViolations, [
    { rule: 'production-isolation', where: 'src/a/src/type-imports.ts:1', target: 'src/shell/product/private.d.ts', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/src/type-imports.ts:1', target: 'src/shell/product/private.d.ts', kind: 'module' },
    { rule: 'production-isolation', where: 'src/a/src/type-imports.ts:2', target: 'src/shell/jest.config.js', kind: 'module' },
    { rule: 'production-isolation', where: 'src/a/src/type-imports.ts:2', target: 'src/shell/product/private.d.cts', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/src/type-imports.ts:2', target: 'src/shell/product/private.d.cts', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:1', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:4', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:6', target: 'src/shell/product/private.d.cts', kind: 'module' },
  ]);
  // Top-level `exports: null` falls back to normal `main` and file subpaths.
  writeTs('src/shell/package.json', JSON.stringify({
    name: '@win7-agent/shell',
    exports: null,
    main: './product/private.cjs',
  }));
  writeTs('src/a/src/type-imports.ts', 'export {};\n');
  writeTs('src/a/tests/rel-link.test.ts', [
    "require('@win7-agent/shell');",
    "require('@win7-agent/shell/product/private.cjs');",
    "import '@win7-agent/shell/jest.config.js';",
  ].join('\n'));
  const nullExportsViolations = scanModuleDependencies(tsAndNullFixture, {
    dependencies: { a: [], shell: ['a'] },
  }).violations;
  assert.deepEqual(nullExportsViolations, [
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:1', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:2', target: 'src/shell/product/private.cjs', kind: 'module' },
  ]);
  // Conditional CJS/ESM separation, invalid exports array fallbacks, multi-`*` ignore and `.ts` runtime require vs import `types`.
  writeTs('src/shell/package.json', JSON.stringify({
    name: '@win7-agent/shell',
    types: './product/types-entry.d.ts',
    exports: {
      '.': './jest.config.js',
      './cond-cjs': { import: './product/private.cjs', require: './jest.config.js' },
      './cond-cjs-null': { import: './product/private.cjs', require: null },
      './arr-dot': ['.', './product/private.cjs'],
      './arr-relup': ['./product/../../outside.cjs', './product/private.cjs'],
      './multi/*/x/*': './product/private.cjs',
    },
  }));
  writeTs('src/a/tests/rel-link.test.ts', [
    "import '@win7-agent/shell/cond-cjs';",
    "import '@win7-agent/shell/cond-cjs-null';",
    "const dynCond = import('@win7-agent/shell/cond-cjs');",
    "const dynCondNull = import('@win7-agent/shell/cond-cjs-null');",
    "require('@win7-agent/shell/arr-dot');",
    "require('@win7-agent/shell/arr-relup');",
    "require('@win7-agent/shell/multi/1/x/2');",
    "const rtRoot = require('@win7-agent/shell');",
    "import '@win7-agent/shell';",
  ].join('\n'));
  writeTs('src/a/tests/esm-cond.mts', [
    "import '@win7-agent/shell/cond-cjs';",
    "import '@win7-agent/shell/cond-cjs-null';",
  ].join('\n'));
  const edgeCasesViolations = scanModuleDependencies(tsAndNullFixture, {
    dependencies: { a: [], shell: ['a'] },
  }).violations;
  assert.deepEqual(edgeCasesViolations, [
    { rule: 'reverse-layer', where: 'src/a/tests/esm-cond.mts:1', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/esm-cond.mts:2', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:3', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:4', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:5', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:6', target: 'src/shell/product/private.cjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/a/tests/rel-link.test.ts:9', target: 'src/shell/product/types-entry.d.ts', kind: 'module' },
  ]);
  // `require` resolves as CJS in `.mjs`/`.mts` too; TypeScript `import()` is also checked as the `require` tsc emits;
  // the bundler-only `module` condition never matches; empty or invalid targets block instead of falling through.
  writeTs('src/shell/package.json', JSON.stringify({
    name: '@win7-agent/shell',
    exports: {
      './req': { import: './jest.config.js', require: './product/private.cjs' },
      './imp': { import: './product/private.cjs', require: './jest.config.js' },
      './bundler': { module: './jest.config.js', default: './product/private.cjs' },
      './bundler-only': { module: './product/private.cjs', default: './jest.config.js' },
      './arr-empty': { node: [], default: './product/private.cjs' },
      './arr-invalid': { node: ['bare'], default: './product/private.cjs' },
      './arr-unmatched': { node: [{ browser: './jest.config.js' }], default: './product/private.cjs' },
      './primitive': { node: false, default: './product/private.cjs' },
    },
  }));
  writeTs('src/a/tests/rel-link.test.ts', [
    "const dynReq = import('@win7-agent/shell/req');",
    "import '@win7-agent/shell/req';",
    "import '@win7-agent/shell/imp';",
    "require('@win7-agent/shell/arr-empty');",
    "require('@win7-agent/shell/arr-invalid');",
    "require('@win7-agent/shell/arr-unmatched');",
    "require('@win7-agent/shell/primitive');",
    "const dynBundler = import('@win7-agent/shell/bundler');",
    "type Bundled = typeof import('@win7-agent/shell/bundler-only');",
  ].join('\n'));
  writeTs('src/a/tests/esm-cond.mts', [
    "import required = require('@win7-agent/shell/req');",
    "import notImported = require('@win7-agent/shell/imp');",
    "import '@win7-agent/shell/req';",
    "type Req = typeof import('@win7-agent/shell/req');",
  ].join('\n'));
  writeTs('src/a/tests/create-require.mjs', [
    "import { createRequire } from 'module';",
    'const require = createRequire(import.meta.url);',
    "require('@win7-agent/shell/req');",
    "require.resolve('@win7-agent/shell/req');",
    "require('@win7-agent/shell/imp');",
    "import '@win7-agent/shell/req';",
    "await import('@win7-agent/shell/req');",
    "import '@win7-agent/shell/imp';",
    "import '@win7-agent/shell/bundler';",
    "import '@win7-agent/shell/bundler-only';",
  ].join('\n'));
  const syntaxViolations = scanModuleDependencies(tsAndNullFixture, {
    dependencies: { a: [], shell: ['a'] },
  }).violations;
  const reported = (file, line) => ({ rule: 'reverse-layer', where: `src/a/tests/${file}:${line}`, target: 'src/shell/product/private.cjs', kind: 'module' });
  assert.deepEqual(syntaxViolations, [
    ...[3, 4, 8, 9].map((line) => reported('create-require.mjs', line)),
    ...[1, 3].map((line) => reported('esm-cond.mts', line)),
    ...[1, 2, 6, 8].map((line) => reported('rel-link.test.ts', line)),
  ]);
} finally {
  rmSync(tsAndNullFixture, { recursive: true, force: true });
}
console.log('PASS: case-insensitive directories, package entry/exports/conditions/wildcards/null, TS type resolution, AST wrappers and explicit relative links are enforced');
