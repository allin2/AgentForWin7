import assert from 'assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  BUILD_ORDER, MODULES, MODULE_DEPENDENCIES, REVERSE_TEST_DEPENDENCY_BASELINE, buildClosure, edgeTarget,
  extractPathLiterals, resolveRelativeLiteral, scanModuleDependencies, tokenize,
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
for (const suffix of ['.cts', '.mts', '.cjs', '.mjs', '.tsx', '.jsx', '.d.cts', '.d.mts', '.json']) {
  assert.equal(edgeTarget(`src/shell/product/a9-history${suffix}`), 'src/shell/product/a9-history', suffix);
}
console.log('PASS: lexer skips comments, keeps string/regex slashes and normalizes ./, \\ and .. segments');

// Second-round review: `/` context, line terminators and template escapes. Each source lists the
// literal values a real parser (TypeScript createSourceFile) reports, in order.
const ref = "require('../../c/dist')";
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const divisionAndRegexCases = [
  // A `/` after a postfix operator or a TS non-null assertion divides.
  [`let n = 1; const r = n++ / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`let n = 1; const r = n-- / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const r = n! / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const r = o.a!.b! / Number(${ref}.n) / 2;`, ['../../c/dist']],
  // Prefix `!`, including a `!` after a line break (never a non-null assertion), leaves a regex.
  [`const r = !/'/.test(s); const t = ${ref};`, ['../../c/dist']],
  [`const r = 'a' in o / Number(${ref}.n);`, ['a', '../../c/dist']],
  [`a\n!/'/.test(s); const t = ${ref};`, ['../../c/dist']],
  [`const r = a != /'/.test(s); const t = ${ref};`, ['../../c/dist']],
  // After a statement head `)` a regex starts; after a call, index or grouping `)` a division.
  ["if (process.env.X) /'..\\/..\\/c\\/dist'/.test(s);", []],
  [`while (x) /'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`for (;;) /'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`for (const x of y) /'/.test(x);\nconst t = ${ref};`, ['../../c/dist']],
  [`async function f() { for await (const x of y) /'/.test(x); }\nconst t = ${ref};`, ['../../c/dist']],
  [`with (o) /'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`const r = f(x) / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const r = (function () { return 1; })() / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const r = a[0] / Number(${ref}.n) / 2; const q = 10 / Number(${ref}.n);`, ['../../c/dist', '../../c/dist']],
  [`const r = 'x'.length / Number(${ref}.n); const q = \`x\`.length / Number(${ref}.n);`, ['x', '../../c/dist', 'x', '../../c/dist']],
  [`const r = /a/g / Number(${ref}.n) / 2;`, ['../../c/dist']],
  // Keywords that start an expression; the same names as properties divide.
  ...[
    "if (a) b(); else /'/.test(s);", "function f() { return /'/.source; }", "function f() { throw /'/.source; }",
    "async function f() { await /'/.source; }", "function* f() { yield /'/.source; }", "const k = typeof /'/;",
    "switch (x) { case /'/.source: break; }", "do /'/.test(s); while (0);", "void /'/.source;", "delete /'/.x;",
    "for (const x of /'/.exec(s)) {}", "const k = a in /'/;", "const k = a instanceof /'/.constructor;",
    "export default /'/;",
  ].map((statement) => [`${statement}\nconst t = ${ref};`, ['../../c/dist']]),
  [`const r = o.return / Number(${ref}.n) / 2; const q = o.typeof / Number(${ref}.n) / 2;`, ['../../c/dist', '../../c/dist']],
  // Regex bodies: character classes and escaped slashes or quotes.
  [`const r = /[/'\\]]/g; const q = /\\/'/; const z = /[\\/]'/; const t = ${ref};`, ['../../c/dist']],
  // Block ends start a statement (regex); object literal ends continue an expression (division).
  [`function f() {}\n/'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`const f = () => {}\n/'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`class A {}\n/'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`outer: { break outer; }\n/'/.test(s);\nconst t = ${ref};`, ['../../c/dist']],
  [`switch (x) { case 1: { a(); }\n/'/.test(s); }\nconst t = ${ref};`, ['../../c/dist']],
  [`const r = c ? a : {n: 1} / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const o = { a: {n: 1} / Number(${ref}.n) / 2 };`, ['../../c/dist']],
  [`const s = \`a\${\`b\${ {x: 1}.x / Number(${ref}.n) }c\`}d\`;`, ['a', 'b', '../../c/dist']],
  // Every ECMAScript line terminator ends a line comment; U+2028 stays inside a string literal.
  [`// note${LS}const t = ${ref};`, ['../../c/dist']],
  [`// note${PS}const t = ${ref};`, ['../../c/dist']],
  [`// note\rconst t = ${ref};`, ['../../c/dist']],
  [`#!/usr/bin/env node${LS}const t = ${ref};`, ['../../c/dist']],
  [`const a = 'x${LS}y'; const t = ${ref};`, [`x${LS}y`, '../../c/dist']],
  // Escapes without a cooked value are legal in tagged templates; they never throw.
  ...['\\unicode', '\\x1', '\\u{110000}', '\\u{', '\\1'].map((escape) =>
    [`const a = tag\`${escape}\`; const t = ${ref};`, [escape, '../../c/dist']]),
  // Legacy octal escapes in sloppy-mode strings decode like the engine does.
  ["const p = '\\56\\56/\\56\\56/c/dist';", ['../../c/dist']],
];
for (const [source, values] of divisionAndRegexCases) {
  assert.deepEqual(extractPathLiterals(source).map(({ value }) => value), values, source);
}
// The `}` of an object literal nested in an object literal or a ternary continues the expression.
for (const source of ['const o = { a: {n: 1} / 2 };', 'const r = c ?\n  a\n  : {n: 1} / 2;']) {
  const closers = tokenize(source).filter(({ value }) => value === '}');
  assert.equal(closers[0].blockEnd, false, source);
}

// Third-round review: nesting context of `{` and `:`, contextual keywords, private names and
// statements that end without a semicolon. Expected values are TypeScript createSourceFile's.
const reRef = "/'..\\/..\\/c\\/dist'/.test(s);"; // a regex whose body looks like a path: no literal
const reThen = `/'/.test(s); const t = ${ref};`; // a regex containing a quote, then a real reference
const object = `{ valueOf: () => 1 } / Number(${ref}.n) / 2`;
const thirdRoundCases = [
  // P2-1: object literals inside object literals, line-broken ternaries and `case` ternaries divide.
  [`const o = {\n  a: ${object}\n};`, ['../../c/dist']],
  [`const r = c ?\n  a\n  : ${object};`, ['../../c/dist']],
  [`switch (x) { case a ? b : ${object}: break; }`, ['../../c/dist']],
  [`const o = { a: b ? { c: 1 } : ${object} };`, ['../../c/dist']],
  // P2-1: a label after `else`/`do`/`)`/a clause opens a block; a regex starts after its `}`.
  [`if (a) b(); else outer: { break outer; }\n${reThen}`, ['../../c/dist']],
  [`if (a) b(); else outer: { break outer; }\n${reRef}`, []],
  [`if (a) outer: { break outer; }\n${reRef}`, []],
  [`do outer: { break outer; } while (0)\n${reRef}`, []],
  [`switch (x) { case 1: outer: { break outer; } }\n${reRef}`, []],
  // P2-2: `of`, `await` and `yield` are identifiers outside a for head, an async function and a generator.
  [`const of = 10;\nconst r = of / 2; const s = ${ref}.n / 2;`, ['../../c/dist']],
  [`for (const of of of) {}\nconst t = ${ref};`, ['../../c/dist']],
  [`for (const x of /'/.exec(s)) {}\nconst t = ${ref};`, ['../../c/dist']],
  [`function f(await) { return await / Number(${ref}.n) / 2; }`, ['../../c/dist']],
  [`var await = 1; await / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`function f(yield) { return yield / Number(${ref}.n) / 2; }`, ['../../c/dist']],
  [`function* g() { function h() { yield / Number(${ref}.n) / 2; } }`, ['../../c/dist']],
  [`async function g() { const f = () => await / Number(${ref}.n) / 2; }`, ['../../c/dist']],
  [`async function g() { class B { x = await / Number(${ref}.n) / 2; } }`, ['../../c/dist']],
  [`const f = async (x) => await ${reThen}`, ['../../c/dist']],
  [`const f = async x => await ${reThen}`, ['../../c/dist']],
  [`const f = async (x): Promise<void> => await ${reThen}`, ['../../c/dist']],
  [`class A { async [k]() { await ${reThen} } }`, ['../../c/dist']],
  [`const o = { async *g() { yield /'/.source; await ${reThen} } };`, ['../../c/dist']],
  // Top-level `await` is a keyword only in a module (import/export/import.meta), as TypeScript reparses it.
  [`await / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`export {};\nawait ${reThen}`, ['../../c/dist']],
  // P2-2: private names are never keywords; `.for` is a property, so `await (` is a call.
  [`class A { #return = 1; m() { return this.#return / Number(${ref}.n) / 2; } }`, ['../../c/dist']],
  [`o.for\nawait (x) / Number(${ref}.n) / 2;`, ['../../c/dist']],
  // P2-2: declarations and jump statements end at a line break; the next line's `/` starts a regex.
  ...[
    "import './local'", "import x from './local'", "export * from './local'", "export { a } from './local'",
    'import x = N.y', "import x = require('./local')", 'type T = { a: number }', 'type T = A', 'type T<X> = X[]',
    'type F = (a: number) => void', 'interface I { a: number }', 'declare const x: number', 'let x: number',
    'let x: Map<string, number>', 'function f(): number', 'function f(): number[] {}', 'export default function () {}',
    'for (;;) { break', 'for (;;) { continue', 'debugger', 'a: for (;;) { break a', 'a: for (;;) { continue a',
  ].flatMap((statement) => {
    const close = statement.includes('{ break') || statement.includes('{ continue') ? ' }' : '';
    const local = statement.includes("'./local'") ? ['./local'] : [];
    return [[`${statement}\n${reThen}${close}`, [...local, '../../c/dist']], [`${statement}\n${reRef}${close}`, local]];
  }),
  // A type annotation ends at `=`, `,`, `=>` or a body; a function or class expression's `}` divides.
  [`let x: Map<string, number> = a / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const f = (x): number => x / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`let x = y as { a: number } / Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const f = function () {}\n/ Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const A = class {}\n/ Number(${ref}.n) / 2;`, ['../../c/dist']],
  [`const { a: b } = o\n/ Number(${ref}.n) / 2;`, ['../../c/dist']],
];
for (const [source, values] of thirdRoundCases) {
  assert.deepEqual(extractPathLiterals(source).map(({ value }) => value), values, source);
}
// TypeScript type arguments in an expression (`f<T>`, `x as A<B>`) end an operand, so `/` divides;
// JavaScript has no `f<T>` and compares. scanModuleDependencies picks the mode from the file suffix.
const typeArgumentCases = [
  [`const r = f<number> / Number(${ref}.n) / 2;`, true, ['../../c/dist']],
  [`const r = x as Map<A, B<C>> / Number(${ref}.n) / 2;`, false, ['../../c/dist']],
  [`const r = a < b > ${reThen}`, false, ['../../c/dist']],
  [`const r = a < b && c > ${reThen}`, true, ['../../c/dist']],
  [`if (a < b) c > ${reThen}`, true, ['../../c/dist']],
  [`let\nx: number\n${reRef}`, true, []],
];
for (const [source, typescript, values] of typeArgumentCases) {
  assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, source);
}

// Fourth-round review (Gemini 4 Hydrogen xhigh): type ASI, class heritage, async arrows and methods,
// concise-body ASI and remaining TypeScript forms. `[source, typescript, values]`; values are
// TypeScript createSourceFile's. `div` and `D` divide when the reference is visible.
const div = `1 / Number(${ref}.n) / 2`;
const D = `/ Number(${ref}.n) / 2`;
const fourthRoundCases = [
  // P2-1: a line break after a complete annotation type ends the declaration; a `(`/`[` on the next line is an expression.
  [`let x: number\n(${div});`, true, ['../../c/dist']],
  [`let x: number\n[${div}];`, true, ['../../c/dist']],
  [`type T = A\n(${div});`, true, ['../../c/dist']],
  [`type T = { a: number }\n(${div});`, true, ['../../c/dist']],
  [`declare const x: { a: number }\n(${div});`, true, ['../../c/dist']],
  [`let x: number\n({ a: ${div} });`, true, ['../../c/dist']],
  [`class A { x: number\n[a ${D}] = 1; }`, true, ['../../c/dist']],
  [`let x: Map<K, V>\n(${div});`, true, ['../../c/dist']],
  [`type T = A[]\n[${div}];`, true, ['../../c/dist']],
  [`let x: number\n${reRef}`, true, []],
  // P2-2: a class body after a dotted, indexed or generic heritage clause, or `implements`, is a class body.
  [`class C extends o.Base { m() {} }\n${reThen}`, true, ['../../c/dist']],
  [`class C extends o.Base { m() {} }\n${reRef}`, true, []],
  [`export default class extends o.Base { m() {} }\n${reThen}`, true, ['../../c/dist']],
  [`async function g() { class A extends ns.Base { x = await ${D}; } }`, true, ['../../c/dist']],
  [`class C implements o.Iface { m() {} }\n${reThen}`, true, ['../../c/dist']],
  [`class C extends a.B<T> implements c.D { m() {} }\n${reThen}`, true, ['../../c/dist']],
  [`class C extends o[k] { m() {} }\n${reRef}`, true, []],
  [`class C<T extends { a: number }> extends o.B {}\n${reThen}`, true, ['../../c/dist']],
  [`const K = class extends o.Base {}\n${D};`, true, ['../../c/dist']],
  // P2-3: async context of generic async arrows, parenthesized return types and optional methods.
  [`const f = async <T>() => { await ${reThen} };`, true, ['../../c/dist']],
  [`const f = async <T extends Foo>() => { await ${reThen} };`, true, ['../../c/dist']],
  [`const f = async (x: any): (Promise<void>) => { await ${reThen} };`, true, ['../../c/dist']],
  [`class A { async m?() { await ${reThen} } }`, true, ['../../c/dist']],
  [`class A { async *m?() { yield /'/.source; await ${reThen} } }`, true, ['../../c/dist']],
  [`class A { async [k]?() { await ${reThen} } }`, true, ['../../c/dist']],
  [`class A { async #m() { await ${reThen} } }`, true, ['../../c/dist']],
  [`class A { async m?<T>() { await ${reThen} } }`, true, ['../../c/dist']],
  [`const o = { a: c ? d : e, async m?() { await ${reThen} } };`, true, ['../../c/dist']],
  // P2-4: a concise arrow body ends at a line break before `{`/`!`; a function type in a return type keeps the body.
  [`async function outer() { const f = (x: number) => x\n{ await ${reThen} } }`, true, ['../../c/dist']],
  [`const f = async () => await 1\n!await ${D};`, true, ['../../c/dist']],
  [`async function outer() { const f = () => 1\n!await ${reThen} }`, true, ['../../c/dist']],
  [`const f = async () => await 1\n+ await ${reThen}`, true, ['../../c/dist']],
  [`const o = { async a(): () => void { await ${reThen} } };`, true, ['../../c/dist']],
  [`const o = { *g(): () => void { yield ${reThen} } };`, true, ['../../c/dist']],
  [`function f(): () => void {}\n${reRef}`, true, []],
  // P2-5: bodyless signatures end at a line break; `as`/`satisfies` types; conditional types in type arguments.
  [`const f = async (x): (a: string) => void => { await ${reThen} };`, true, ['../../c/dist']],
  [`declare function g()\n${reThen}`, true, ['../../c/dist']],
  [`declare function g()\n${reRef}`, true, []],
  [`declare function g<T>(x: T)\n${reThen}`, true, ['../../c/dist']],
  [`export declare function g()\n${reRef}`, true, []],
  [`function g(a: string)\nfunction g(a) {}\n${reRef}`, true, []],
  [`const z = x as () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x satisfies () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as new () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as () => void ${D};`, true, ['../../c/dist']],
  [`const z = x as () => void\n${D};`, true, ['../../c/dist']],
  [`const z = x as number\n(${div});`, true, ['../../c/dist']],
  [`const z = x as const\n(${div});`, true, ['../../c/dist']],
  [`const z = c ? x as T : (${div});`, true, ['../../c/dist']],
  [`const z = x as T || (${div});`, true, ['../../c/dist']],
  [`const r = f<A extends B ? C : D> ${D};`, true, ['../../c/dist']],
  [`const r = x as A<B extends C ? D : E> ${D};`, true, ['../../c/dist']],
  [`const r = x as A extends B ? C : D ${D};`, true, ['../../c/dist']],
  [`const r = a < b ? c : d > ${reThen}`, true, ['../../c/dist']],
  [`const r = a < b ? c : d > ${reThen}`, false, ['../../c/dist']],
];
for (const [source, typescript, values] of fourthRoundCases) {
  assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, source);
}
// Fifth-round review (Gemini 4 Hydrogen xhigh): `as`/`satisfies` types after a line break, stale
// async parameter lists, arrows inside `<...>`, remaining type syntax and class static blocks.
// `[source, typescript, values]`; values are TypeScript createSourceFile's (no syntax errors).
const reDiv = "/'..\\/..\\/c\\/dist'/ 2;"; // a division whose middle operand is a path string
const fifthRoundCases = [
  // P2-1: after a line break `||`, `&&`, `??`, `==`, `!=`, an unpaired `?`/`:` end the `as` type; `?`/`:` of its conditional type continue it.
  [`const z = x as number\n|| (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n&& (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n?? (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n== (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n=== (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n!= (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n!== (${div});`, true, ['../../c/dist']],
  [`const z = x as number\n? (${div}) : 0;`, true, ['../../c/dist']],
  [`const z = cond ? x as number\n: (${div});`, true, ['../../c/dist']],
  [`const z = cond ? x as A extends B\n  ? C\n  : D : (${div});`, true, ['../../c/dist']],
  [`const z = cond ? x as A extends B\n  ? C\n  : D : [${div}];`, true, ['../../c/dist']],
  [`const z = x satisfies number\n|| (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n&& (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n?? (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n== (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n=== (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n!= (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n!== (${div});`, true, ['../../c/dist']],
  [`const z = x satisfies number\n? (${div}) : 0;`, true, ['../../c/dist']],
  [`const z = cond ? x satisfies number\n: (${div});`, true, ['../../c/dist']],
  [`const z = cond ? x satisfies A extends B\n  ? C\n  : D : (${div});`, true, ['../../c/dist']],
  [`const z = cond ? x satisfies A extends B\n  ? C\n  : D : [${div}];`, true, ['../../c/dist']],
  [`const z = x as A extends B\n  ? C\n  : D\n${D};`, true, ['../../c/dist']],
  [`const z = x as number\n| string ${D};`, true, ['../../c/dist']],
  [`const z = x as A\n.B ${D};`, true, ['../../c/dist']],
  [`const z = x as A\n<B>\n${reRef}`, true, []],
  // P2-2: an arrow after an earlier `async (...)` (another statement or a ternary) is not async.
  [`const f = async (x: any): Promise<void> => {};\nconst g = y => await ${D};`, true, ['../../c/dist']],
  [`const f = async (x: any): Promise<void> => {};\nconst g = y => await ${reDiv}`, true, ['../../c/dist']],
  [`const f = cond ? async(x) : 1;\nconst g = y => await ${D};`, true, ['../../c/dist']],
  [`const f = cond ? async(x) : 1;\nconst g = y => await ${D};`, false, ['../../c/dist']],
  [`const f = cond ? async(x) : 1;\nconst g = y => await ${reDiv}`, true, ['../../c/dist']],
  [`const f = cond ? async(x) : 1;\nconst g = y => await ${reDiv}`, false, ['../../c/dist']],
  [`const f = async (x): void => 1, g = y => await ${D};`, true, ['../../c/dist']],
  [`async(x)\nconst g = y => await ${D};`, false, ['../../c/dist']],
  [`const f = async (x: any): Promise<void> => {}\nconst g = y => await ${D};`, true, ['../../c/dist']],
  [`const f = async (x): T => await ${reThen}`, true, ['../../c/dist']],
  [`const f = async (x): () => void => await ${reThen}`, true, ['../../c/dist']],
  // P2-3: a line break after `async <T>` keeps the async arrow; `=>` inside `<...>` or a ternary branch does not leak its body.
  [`const f = async <T>\n() => { await ${reRef} };`, true, []],
  [`const f = async <T>\n() => { await ${reThen} };`, true, ['../../c/dist']],
  [`async function g() { f<() => void>(await /'..\\/..\\/c\\/dist'/.test(s)); }`, true, []],
  [`async function g() { f<() => void>(await /'/.test(s), ${ref}); }`, true, ['../../c/dist']],
  [`async function g() { class C<T = () => void> {} await ${reRef} }`, true, []],
  [`async function g() { class C<T = () => void> {} await ${reThen} }`, true, ['../../c/dist']],
  [`async function g() { class C<T = () => void> {} await ${reThen} }`, false, ['../../c/dist']],
  [`const f = async <T = () => void>\n() => { await ${reRef} };`, true, []],
  [`async function g() { class C<T> extends B<() => void> {} await ${reRef} }`, true, []],
  [`async function g() { function h<T extends () => void>() {} await ${reRef} }`, true, []],
  [`async function g() { function h<T extends () => void>() {} await ${reThen} }`, false, ['../../c/dist']],
  [`async function* g<T>() { await ${reThen} yield ${reThen} }`, true, ['../../c/dist', '../../c/dist']],
  [`async function g() { const h = c ? () => 1 : await ${reRef} }`, true, []],
  [`async function g() { const h = c ? () => 1 : await ${reRef} }`, false, []],
  [`const f = async <T,>(x) => await ${reThen}`, false, ['../../c/dist']],
  [`const f = async <T extends U>(x) => await ${reThen}`, false, ['../../c/dist']],
  // P2-4: `abstract new`, generic function types, rest, template literal, negative literal and mapped-modifier type arguments; comparisons stay comparisons.
  [`x as abstract new () => { a: number } ${D};`, true, ['../../c/dist']],
  [`x as abstract new <T>() => { a: number } ${D};`, true, ['../../c/dist']],
  [`x as <T>() => { a: number } ${D};`, true, ['../../c/dist']],
  [`x as new <T>() => { a: number } ${D};`, true, ['../../c/dist']],
  [`x satisfies abstract new () => { a: number } ${D};`, true, ['../../c/dist']],
  [`x satisfies abstract new <T>() => { a: number } ${D};`, true, ['../../c/dist']],
  [`x satisfies <T>() => { a: number } ${D};`, true, ['../../c/dist']],
  [`x satisfies new <T>() => { a: number } ${D};`, true, ['../../c/dist']],
  [`x as readonly string[] ${D};`, true, ['../../c/dist']],
  [`x as unique symbol ${D};`, true, ['../../c/dist']],
  [`x as typeof import('./x') ${D};`, true, ['./x', '../../c/dist']],
  [`f<[number, ...string[]]> ${D};`, true, ['../../c/dist']],
  [`f<\`a\${string}b\`> ${D};`, true, ['a', '../../c/dist']],
  [`f<{ [K in keyof T]-?: T[K] }> ${D};`, true, ['../../c/dist']],
  [`f<{ +readonly [K in keyof T]: T[K] }> ${D};`, true, ['../../c/dist']],
  [`f<{ -readonly [K in keyof T]+?: T[K] }> ${D};`, true, ['../../c/dist']],
  [`f<1 | -1> ${D};`, true, ['../../c/dist']],
  [`f<typeof Foo> ${D};`, true, ['../../c/dist']],
  [`f<import('./x').T> ${D};`, true, ['./x', '../../c/dist']],
  [`f<<T>() => T> ${D};`, true, ['../../c/dist']],
  [`const r = a < b - c > ${reThen}`, true, ['../../c/dist']],
  [`const r = a < b - c > ${reThen}`, false, ['../../c/dist']],
  [`const r = a < b - 1 > ${reThen}`, true, ['../../c/dist']],
  [`const r = a < \`x\` > ${reThen}`, false, ['x', '../../c/dist']],
  [`class C { static { await ${reRef} } }`, true, []],
  // Class `static { ... }` blocks reserve `await` (ES2022, TypeScript); nested functions and field initializers do not.
  [`class C { static { await ${reRef} } }`, false, []],
  [`class C { static { await ${reThen} } }`, false, ['../../c/dist']],
  [`class C { static\n{ await ${reRef} } }`, false, []],
  [`class C { static { function h() { await ${D}; } } }`, false, ['../../c/dist']],
  [`class C { static { class D { x = await ${D}; } } }`, false, ['../../c/dist']],
  [`class C { static x = await ${D}; }`, true, ['../../c/dist']],
  [`class C { static m() { return await ${D}; } }`, false, ['../../c/dist']],
  [`async function g() { class C { static { await ${reRef} } } }`, true, []],
];
for (const [source, typescript, values] of fifthRoundCases) {
  assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, source);
}
// Sixth-round review (Gemini 4 Hydrogen xhigh): `<`/`<=`/`<<` after an `as` type, chained assertions
// after `f<T>` or `as void`, generic function types across a line break, and edge items.
// `[source, typescript, values]`; values are TypeScript createSourceFile's (no syntax errors).
const sixthRoundCases = [
  // P2-1: `<=` never, and `<`/`<<` only after a name that takes type arguments, continue an `as` type.
  [`const r = x as number <= (${div});`, true, ['../../c/dist']],
  [`const r = x as number < (${div});`, true, ['../../c/dist']],
  [`const r = x as number << (${div});`, true, ['../../c/dist']],
  [`const r = x satisfies number <= (${div});`, true, ['../../c/dist']],
  [`const r = x as number < 10\nconst s = (${div});`, true, ['../../c/dist']],
  [`const r = x as number < 10\n(${div});`, true, ['../../c/dist']],
  [`const z = x as number < B >\n${reRef}`, true, []],
  [`const z = x as number < B > ${reRef}`, true, []],
  [`const r = x as abstract new () => { a: number } < (${div});`, true, ['../../c/dist']],
  [`const r = x as void < (${div});`, true, ['../../c/dist']],
  [`const r = x as this < (${div});`, true, ['../../c/dist']],
  [`const r = x as Foo <= (${div});`, true, ['../../c/dist']],
  [`const r = x as A.B <= 10\nconst s = (${div});`, true, ['../../c/dist']],
  [`const r = x as typeof y << (${div});`, true, ['../../c/dist']],
  [`const r = x as A<B> < (${div});`, true, ['../../c/dist']],
  [`const r = x as Foo<<T>() => T> ${D};`, true, ['../../c/dist']],
  [`const r = x as A.B<C> ${D};`, true, ['../../c/dist']],
  // P2-2: type arguments `f<T>` and an ended `as void` / function type end the operand of a chained `as`/`satisfies`.
  [`const r = f<[number, ...string[]]> as () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const r = f<number> satisfies () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as () => void as () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as void satisfies { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as any as () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as unknown satisfies { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = f<T>() as () => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = f<T> as const;\n${reRef}`, true, []],
  [`const z = (f<T> as const, ${div});`, true, ['../../c/dist']],
  // P2-3: the `(` after the type parameters of a function type continues the type across a line break.
  [`const z = x as <T>\n() => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as new <T>\n() => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as abstract new <T>\n() => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x satisfies <T>\n() => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as <T extends Foo>\n() => { a: number } ${D};`, true, ['../../c/dist']],
  [`const z = x as A<T>\n(${div});`, true, ['../../c/dist']],
  // Edge items: mapped modifiers only inside `{ ... }`; `class`/`function` after `as void` and ASI declare; JS `async <const T,>(`.
  [`const z = a < (x + readonly) > ${reRef}`, true, []],
  [`const z = a < (x + readonly) > ${reThen}`, true, ['../../c/dist']],
  [`const z = x as void\nclass C { m() {} }\n${reRef}`, true, []],
  [`const z = x as void\nclass C { m() {} }\n${reThen}`, true, ['../../c/dist']],
  [`const z = x as void\nfunction h() {}\n${reThen}`, true, ['../../c/dist']],
  [`const f = async <const T,>(x) => await ${reThen}`, false, ['../../c/dist']],
  [`const f = async <const T,>(x) => await ${reRef}`, false, []],
  [`const f = async <const T>(x) => await ${reThen}`, true, ['../../c/dist']],
];
for (const [source, typescript, values] of sixthRoundCases) {
  assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, source);
}
// A syntax error (`x as Foo < 10` opens type arguments in TypeScript) does not let `<` swallow the next line.
assert.deepEqual(extractPathLiterals(`const r = x as Foo < 10\nconst s = (${div});`, { typescript: true }).map(({ value }) => value),
  ['../../c/dist']);
// Seventh-round review (Gemini 4 Hydrogen xhigh): generic function types across a line break in
// annotations, aliases and return types, and mapped modifiers inside `a < {...} >`.
// `[source, typescript, values]`; values are TypeScript createSourceFile's (no syntax errors).
const genericFunctionTypes = ['<T>', 'new <T>', 'abstract new <T>'];
const seventhRoundCases = [
  // P2-1: `<T>\n(` continues the type in `let f:`, `type F =` and a bodyless return type; the next line is a statement.
  ...genericFunctionTypes.flatMap((g) => ['let f: ', 'type F = ', 'declare function g(): '].flatMap((head) => [
    [`${head}${g}\n() => number\n${reThen}`, true, ['../../c/dist']],
    [`${head}${g}\n() => number\n${reRef}`, true, []],
  ])),
  // P2-1: async, generator and method return types keep their body context after `<T>\n()`.
  ...genericFunctionTypes.flatMap((g) => [
    [`const o = { async m(): ${g}\n() => void { await ${reThen} } };`, true, ['../../c/dist']],
    [`const o = { async m(): ${g}\n() => void { await ${reRef} } };`, true, []],
    [`const f = async (): ${g}\n() => void => { await ${reThen} };`, true, ['../../c/dist']],
    [`const f = async (): ${g}\n() => void => { await ${reRef} };`, true, []],
    [`function* g(): ${g}\n() => void { yield ${reThen} }`, true, ['../../c/dist']],
    [`function* g(): ${g}\n() => void { yield ${reRef} }`, true, []],
    [`class C { async *m(): ${g}\n() => void { yield ${reThen} } }`, true, ['../../c/dist']],
    [`class C { async *m(): ${g}\n() => void { yield ${reRef} } }`, true, []],
    [`const o = { async m(): (${g}\n() => void) { await ${reThen} } };`, true, ['../../c/dist']],
  ]),
  [`class C { async m(): <T, U extends <V>\n() => V>\n() => void { await ${reThen} } }`, true, ['../../c/dist']],
  [`class C { async m(): abstract new () => void { await ${reThen} } }`, true, ['../../c/dist']],
  // `A<T>\n(` is a type reference followed by an expression statement.
  [`let x: A<T>\n(${div});`, true, ['../../c/dist']],
  [`type F = A<T>\n(${div});`, true, ['../../c/dist']],
  // A line break that ends an annotation after `void` ends the declaration: `function` on the next line declares.
  [`function g(): void\nfunction g(): any { return 0 }\n${reThen}`, true, ['../../c/dist']],
  [`function g(): void\nfunction g(): any { return 0 }\n${reRef}`, true, []],
  [`let f: void\n{ ${reThen} }`, true, ['../../c/dist']],
  // Edge item: `readonly` is a mapped modifier only right after `{`, `?` only right after `]`.
  [`const z = a < { x: 1 + readonly } > ${reThen}`, true, ['../../c/dist']],
  [`const z = a < { x: 1 + readonly } > ${reRef}`, true, []],
  [`const z = a < { x: 1, y: b - readonly } > ${reRef}`, true, []],
  [`const z = f<{ +readonly [K in keyof T]-?: T[K] }> ${D};`, true, ['../../c/dist']],
  [`const z = f<{ -readonly [K in keyof T]+?: T[K] }> ${D};`, true, ['../../c/dist']],
];
for (const [source, typescript, values] of seventhRoundCases) {
  assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, source);
}
// Eighth-round review (Gemini 4 Hydrogen xhigh): parenthesized return types, comparisons after
// postfix `++`/`--` and `{` blocks after a line break, with the neighbouring forms found by the same
// differential. `[source, typescript, values]`; values are TypeScript createSourceFile's (no syntax errors).
const reservedWords = ['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum',
  'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with'];
const wordTypes = reservedWords.filter((word) => !['import', 'new', 'typeof'].includes(word)); // TypeScript reads the others as a type name
const block = '{ const q = 1; }';
const nextStatement = (head) => [[`${head}\n${block}\n${reThen}`, ['../../c/dist']], [`${head}\n${block}\n${reRef}`, []]];
const both = (cases) => cases.flatMap(([source, values]) => [[source, true, values], [source, false, values]]);
const inTs = (cases) => cases.map(([source, values]) => [source, true, values]);
const eighthRoundCases = [
  // P2-1: a reserved word, or an object/tuple type that is no binding pattern, is a parenthesized return type.
  ...wordTypes.flatMap((word) => [
    [`const f = async (x: any): (${word}) => { await ${div}; };`, true, ['../../c/dist']],
    [`const f = async (x: any): (${word}) => { await ${reThen} };`, true, ['../../c/dist']],
    [`const f = async (x: any): (${word}) => { await ${reRef} };`, true, []],
  ]),
  ...['(this: Foo) => void', '(type) => void', '(x) => void', '(x: T) => void', '(x?) => void', '(x, y) => void', '(await) => void',
    '(static) => void', '(readonly x: T) => void', '(public x) => void', '({ a }) => void', '({ a: b, ...c }: T) => void',
    '([a = 1, , ...b]) => void', '(...a) => void', '() => void', 'new (private x: T) => void', '(this) => void',
    '({ a: A[] })', '({ a: void })', '({ a?: A })', '({ m(): A })', '({ readonly a: A })', '({ [k: string]: A })', '({ a: b } | C)',
    '([A, B[]])', '([...A[]])', '([a: A])', '(readonly A[])', '(typeof x)', '(A | B)', "('l')"].flatMap((type) => [
    [`const f = async (x: any): ${type} => { await ${div}; };`, true, [...(type === "('l')" ? ['l'] : []), '../../c/dist']],
    [`const o = { async m(): ${type} { await ${reRef} } };`, true, type === "('l')" ? ['l'] : []],
  ]),
  // P2-2: `a++ < B > c` compares; any other operand takes type arguments in TypeScript.
  ...['++', '--'].flatMap((op) => both([
    [`a${op} < B > ${reThen}`, ['../../c/dist']], [`a${op} < B > ${reRef}`, []], [`const z = o.a[0]${op} < B >\n${reRef}`, []],
  ])),
  ...['a', 'a!', '1', "'s'", '`t`', '/r/g', '(a)', '[1]', 'f()', 'this', 'null', 'new C', 'a?.b', 'import.meta'].flatMap((operand) => {
    const s = { "'s'": ['s'], '`t`': ['t'] }[operand] ?? [];
    return [[`z = ${operand} < B > ${D};`, true, [...s, '../../c/dist']], [`z = ${operand} < B > ${reRef}`, false, s]];
  }),
  [`z = a < b, c as D > ${reRef}`, true, []],
  [`const z = a < { [K in A]: B, } > ${reRef}`, true, []],
  [`const z = f<\`a\${-1}b\`> ${D};`, true, ['a', '../../c/dist']],
  // P2-3: after a complete expression a `{` on a new line opens a block, also after a restricted production.
  ...both(['o.a', 'o?.a', 'this.x', 'const x = 1', "const x = 's'", 'const x = `t`', 'const x = `a${b}c`', 'const x = /r/', 'const x = a[0]',
    'arr[0]', 'n++', 'n--', 'tag`t`', 'const x = {}', 'const x = f()', 'export default 1', 'export default o.a', 'const f = () => 1',
    'const f = () => o.a', 'const x = c ? a : 1', 'const x = new o.C', 'const x = -1', 'const x = typeof o.a', 'throw o.a', 'import.meta',
    'class C { x = 1\nstatic { } }', 'l: for (;;) { break l', 'l: for (;;) { continue l'].flatMap((head) => {
    const values = { "const x = 's'": ['s'], 'const x = `t`': ['t'], 'const x = `a${b}c`': ['a'], 'tag`t`': ['t'] }[head] ?? [];
    const close = head.startsWith('l: ') ? ' }' : '';
    return nextStatement(head).map(([source, found]) => [source + close, [...values, ...found]]);
  })),
  ...both([
    [`function f() { return\n${block}\n${reThen} }`, ['../../c/dist']], [`function f() { return\n${block}\n${reRef} }`, []],
    [`function* g() { yield\n${block}\n${reThen} }`, ['../../c/dist']], [`function* g() { yield\n${block}\n${reRef} }`, []],
    [`function f() { return\nfunction h() {}\n${reThen} }`, ['../../c/dist']], [`function f() { return\nfoo: ${div}; }`, ['../../c/dist']],
    [`function* g() { yield\nclass H {}\n${reThen} }`, ['../../c/dist']],
    // An operand or a declaration still waits for its `{`.
    [`function f() { return { a: 1 } ${D} }`, ['../../c/dist']], [`function* g() { yield { a: 1 } ${D} }`, ['../../c/dist']],
    [`function* g() { yield* { a: 1 } ${D} }`, ['../../c/dist']], [`const x = { a: 1 } ${D}`, ['../../c/dist']],
    [`const x =\n{ a: 1 } ${D}`, ['../../c/dist']], [`const x = cond ? a :\n{ a: 1 } ${D}`, ['../../c/dist']],
    [`const x = cond ?\n{ a: 1 } ${D} : 0`, ['../../c/dist']], [`export default\n{ a: 1 } ${D}`, ['../../c/dist']],
    [`f(a,\n{ a: 1 } ${D})`, ['../../c/dist']], [`const x = a ||\n{ a: 1 } ${D}`, ['../../c/dist']],
    [`const\n{ a } = o ${D}`, ['../../c/dist']], [`async function f() { await\n{ a: 1 } ${D} }`, ['../../c/dist']],
    [`const f = () =>\n{ ${reThen} }`, ['../../c/dist']], [`class C extends o.B\n{ m() {} }\n${reThen}`, ['../../c/dist']],
    // A relational operand is an object; it is no body after `>`.
    [`const x = a > { b: 1 } ${D}`, ['../../c/dist']], [`const x = a >> { b: 1 } ${D}`, ['../../c/dist']],
    [`const x = a >\n{ b: 1 } ${D}`, ['../../c/dist']],
    // A binding without an initializer ends its declaration at the line break.
    ...['let a', 'var a, b', 'let a = 1, b', 'let a = f(), b', 'let a = () => {}, b', 'let { a }', 'var [a]'].flatMap((head) => [
      [`${head}\n${reThen}`, ['../../c/dist']], [`${head}\n${reRef}`, []],
    ]),
    [`for (let { a }\nof b) ${reThen}`, ['../../c/dist']], [`for (var [a] of /'/.exec(s)) ${reThen}`, ['../../c/dist']],
    [`let a = 1\nf(), b\n${D}`, ['../../c/dist']], [`let a = b\n${D}`, ['../../c/dist']],
    // Heritage and property names.
    [`class A extends class {} { async m() { await ${reThen} } }\n${reThen}`, ['../../c/dist', '../../c/dist']],
    [`class A extends function () {} { async m() { await ${reThen} } }`, ['../../c/dist']],
    [`class A extends {} {}\n${reThen}`, ['../../c/dist']], [`class A extends f\`t\` {}\n${reThen}`, ['t', '../../c/dist']],
    [`const x = { function: 1, async m() { await ${reThen} } } ${D}`, ['../../c/dist', '../../c/dist']],
    [`const x = { *function() { yield ${reThen} } } ${D}`, ['../../c/dist', '../../c/dist']],
    [`const x = c ? function () {} : { a: 1 } ${D}`, ['../../c/dist']],
    [`class H { a = class extends (b) { async m() { await ${reThen} } } ${D} }`, ['../../c/dist', '../../c/dist']],
    // Unicode line terminators and spaces end a word (`return<LS>/re/`, `typeof<NBSP>/re/`).
    ...[LS, PS].flatMap((eol) => [[`function f() { return${eol}${reThen} }`, ['../../c/dist']], [`o.a${eol}${block}${eol}${reRef}`, []]]),
    ...['\u00a0', '\u3000', '\ufeff'].map((space) => [`const k = typeof${space}${reThen}`, ['../../c/dist']]),
    // An `export` after a do-while makes a module.
    [`do { } while (a)\nexport {};\nawait ${reThen}`, ['../../c/dist']],
    [`const f = async () => c ? () => 1 : await /'/.test(s), t = ${ref};`, ['../../c/dist']],
  ]),
  ...inTs([
    ...['a!', 'x as void', 'x as const', 'x as A.B', 'x as A[]', "x as 'l'", 'x satisfies o.A', 'const x = f<T>', 'f<A.B>', 'x as A<B>'].flatMap((head) =>
      nextStatement(head).map(([source, found]) => [source, head.includes("'l'") ? ['l', ...found] : found])),
    [`const x = f<T>\nfunction h() {}\n${reThen}`, ['../../c/dist']], [`const x = new C<T>\nclass H {}\n${reRef}`, []],
    [`f<T>\ntype Q = A\n${reThen}`, ['../../c/dist']], [`f<T>\nfoo: ${div};`, ['../../c/dist']], [`x as const\nfoo: ${div};`, ['../../c/dist']],
    ...['interface I extends o.A { a: 1 }', 'interface I extends A<B>, o.C { a: 1 }', 'interface I<T> { a: 1 }', 'namespace A.B {}', 'declare module A.B {}',
      "declare module 'x'", 'export as namespace X', 'class A extends B! {}', 'declare let a', 'declare var a, b', 'let a: A, b'].flatMap((head) => {
      const values = head.includes("'x'") ? ['x'] : [];
      return [[`${head}\n${reThen}`, [...values, '../../c/dist']], [`${head}\n${reRef}`, values]];
    }),
    [`let a: A\n<B>${reRef}`, []], [`type Q = true\n.5 ${D}`, ['../../c/dist']], [`function f(): typeof abstract { ${reThen} }`, ['../../c/dist']],
    // `,` between type arguments ends neither a ternary nor an arrow body; so does a function type's `=>`.
    [`const x = c ? new Map<A, B>() : ${div};`, ['../../c/dist']], [`const x = c ? f<A, B>(y) : { a: 1 } ${D};`, ['../../c/dist']],
    [`const x = c ? class<T, U> implements I, J {} : ${div};`, ['../../c/dist']],
    [`const f = async () => g<A, () => B>(await /'/.test(s)) || ${ref};`, ['../../c/dist']],
    [`const f = async () => g<() => B>(await /'/.test(s)) || ${ref};`, ['../../c/dist']],
    [`async function g() { f(a < b, () => c > await ${D}); }`, ['../../c/dist']],
    [`const x = function <T = () => void>(a: T) {} ${D};`, ['../../c/dist']],
    [`const x = @dec class {} ${D};`, ['../../c/dist']], [`@dec class A {}\n${reThen}`, ['../../c/dist']],
    // TypeScript takes `(x): T => a` in the true branch of a ternary as an arrow when a `:` follows its body.
    [`const x = c ? async (x): Promise<void> => { await ${reThen} } : y;`, ['../../c/dist']],
    [`const x = c ? (x): T => a : ${div};`, ['../../c/dist']], [`const x = c ? (x): A extends B ? C : D => a : { a: 1 } ${D};`, ['../../c/dist']],
    [`const x = c ? (x) : y => ${div};`, ['../../c/dist']], [`const x = c ? (x) : y => a\nfoo: ${div};`, ['../../c/dist']],
    [`const x = { k: c ? (x) : y => a, l: ${div} };`, ['../../c/dist']],
    [`switch (z) { case (x): T => a: ${reThen} }`, ['../../c/dist']],
    [`const x = new C<A> <<T>() => A>\n${D};`, ['../../c/dist']],
  ]),
];
for (const [source, typescript, values] of eighthRoundCases) {
  assert.deepEqual(extractPathLiterals(source, { typescript }).map(({ value }) => value), values, source);
}
// Tagged templates keep the raw quasi (String.raw), so a backslash path is still checked.
assert.deepEqual(extractPathLiterals('const p = String.raw`..\\..\\c\\dist`;'),
  [{ value: '....cdist', raw: '..\\..\\c\\dist', line: 1, kind: 'path' }]);
assert.equal(resolveRelativeLiteral('src/a/tests/x.test.ts', '..\\..\\c\\dist'), 'src/c/dist');
// Reported lines count LF, CRLF and lone CR.
assert.deepEqual(extractPathLiterals(`a;\r\nb;\rc;\n${ref}`).map(({ line }) => line), [4]);
// Never throws: deterministic fuzz over the characters that switch lexer state.
let seed = 7;
const alphabet = ['/', '\\', '`', '${', '}', '{', '(', ')', "'", '"', '!', '++', 'x', 'if', '\n', '\r', LS, '*', 'u{', '1', ' ',
  '?', ':', '=>', '=', ',', ';', '[', ']', '<', '>', '#x', '.', 'async ', 'function ', 'class ', 'type ', 'case ', 'of ', 'for ', 'await ', 'yield ', 'export ',
  'as ', 'satisfies ', 'extends ', 'implements ', 'declare ', 'void ', 'let x: ', 'static ', 'abstract ', '-', '...', '||', '\n?', '\n:',
  '<=', '<<', 'number ', 'const ', 'new ', '+', 'type F = ', '(): ', 'readonly ', '(x)', '? (a): ', '=> ', '--', 'return ', 'interface ', 'module ', '@',
  'var ', 'this'];
for (let round = 0; round < 3000; round++) {
  let text = '';
  for (let length = 0; length < 24; length++) { seed = (seed * 1103515245 + 12345) % 2147483648; text += alphabet[seed % alphabet.length]; }
  assert.doesNotThrow(() => extractPathLiterals(text), JSON.stringify(text));
}
console.log('PASS: lexer separates regex from division after postfix ++/--, non-null !, statement heads, keywords and blocks; all line terminators; tagged template escapes never throw');
console.log('PASS: lexer follows object/ternary/case/label nesting, contextual of/await/yield, private names and semicolon-free declarations and jumps like TypeScript');
console.log('PASS: lexer follows type ASI, class heritage bodies, async generic/optional/parenthesized-return contexts, concise-body ASI, bodyless signatures, as/satisfies types and conditional type arguments like TypeScript (fourth-round counterexamples)');
console.log('PASS: lexer follows multi-line as/satisfies types, per-arrow async parameter lists, arrows inside type parameters and ternaries, abstract/generic function types, rest/template/negative/mapped type arguments and class static blocks like TypeScript (fifth-round counterexamples)');
console.log('PASS: lexer follows comparisons and shifts after as/satisfies types, chained assertions after f<T> and as void, generic function types across line breaks, mapped modifiers, declarations after as void and JS async <const T,> like TypeScript (sixth-round counterexamples)');
console.log('PASS: lexer follows generic function types across line breaks in annotations, aliases and async/generator/method return types, declarations after a void annotation and mapped modifier positions like TypeScript (seventh-round counterexamples)');
console.log('PASS: lexer follows parenthesized reserved-word/object/tuple return types, comparisons after postfix ++/--, blocks and declarations after a line break, bindings without initializer, heritage bodies, type-argument commas and ternary arrow return types like TypeScript (eighth-round counterexamples)');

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
  // Second-round lexer counterexamples at scan level.
  write('src/a/tests/postfix.cts', "let n = 1;\nconst r = n++ / Number(require('../../c/dist').n) / 2;\n");
  write('src/a/tests/non-null.test.ts', "const r = n! / Number(require('../../c/dist').n) / 2;\n");
  write('src/a/tests/line-separator.test.ts', `// note${LS}const c = require('../../c/dist');\n`);
  write('src/a/tests/raw.test.ts', 'const c = require(String.raw`..\\..\\c\\dist`);\n');
  write('src/a/tests/statement-head.test.ts', "if (process.env.X) /'..\\/..\\/c\\/dist'/.test(s);\n");
  write('src/b/tests/root.test.mts', "import r from '../../shell/product/history.cjs';\nimport o from '../../shell/product/other.mjs';\n");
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
    'src/b/tests/root.test.mts -> src/shell/product/history',
  ];
  const result = scanModuleDependencies(fixture, { dependencies, baseline });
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
    closureViolation('raw.test.ts', 1, 'src/c/dist', 'path'),
    closureViolation('re-export.test.ts', 1, 'src/c/dist'),
    closureViolation('stale.test.ts', 3, 'src/c/dist/index.js'),
    closureViolation('static-import.test.ts', 1, 'src/c/dist'),
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.mts:2', target: 'src/shell/product/other.mjs', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/root.test.ts:1', target: 'src/shell/product/runtime', kind: 'module' },
    { rule: 'reverse-layer', where: 'src/b/tests/widened.test.ts:2', target: 'src/shell/product/other', kind: 'module' },
  ]);
  // A regex after a statement head is not a path literal.
  assert.ok(!result.violations.some(({ where }) => where.startsWith('src/a/tests/statement-head.test.ts')));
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
      'src/b/tests/root.test.mts -> src/shell/product/history',
      'src/b/tests/root.test.mts -> src/shell/product/other',
      'src/b/tests/root.test.ts -> src/shell/product/runtime',
      'src/b/tests/widened.test.ts -> src/shell/product/history',
      'src/b/tests/widened.test.ts -> src/shell/product/other',
    ],
  });
  assert.deepEqual(fixed.violations.map(({ rule }) => rule), Array(5).fill('production-isolation'));
  assert.deepEqual(fixed.staleBaseline, []);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log('PASS: isolation, closure and exact-edge reverse rules fire with file:line for ./, \\, .., import(), export from, String.raw and .cts/.mts/.tsx sources; comments, node_modules and dist are skipped');
