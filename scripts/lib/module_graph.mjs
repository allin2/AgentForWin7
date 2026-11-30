// Single source for the seven-module build graph and the dependency-direction rules that guard it.
// Consumers: scripts/verify_integration.mjs (selection, build closure, design guard) and its tests.
import { readdirSync, readFileSync } from 'fs';
import { join, posix, relative, sep } from 'path';

/** Selection and reporting order of `npm run test:local` modules. */
export const MODULES = Object.freeze(['gateway', 'workspace', 'state', 'core', 'runner', 'git-adapter', 'shell']);

/**
 * Modules whose compiled `dist` a module's sources, tests or composition root load. The build
 * closure of a selected module is the transitive closure of this map.
 */
export const MODULE_DEPENDENCIES = Object.freeze({
  gateway: Object.freeze(['core', 'workspace', 'runner']),
  workspace: Object.freeze([]),
  state: Object.freeze([]),
  core: Object.freeze(['gateway', 'workspace', 'state', 'runner', 'git-adapter']),
  runner: Object.freeze([]),
  'git-adapter': Object.freeze(['runner']),
  shell: Object.freeze(['core', 'gateway', 'workspace', 'state', 'runner', 'git-adapter']),
});

/** Runtime cycle core/gateway has no compile-time dist dependency; shared outputs build first. */
export const BUILD_ORDER = Object.freeze(['workspace', 'state', 'runner', 'git-adapter', 'gateway', 'core', 'shell']);

/** The only production code allowed to load sibling modules (Electron main-process composition root). */
export const COMPOSITION_ROOT = 'src/shell/product';

/**
 * Existing edges from lower-module tests into the shell composition root, as
 * `<source file> -> <target without extension>`. Frozen baseline (ledger G-09): removing an edge is
 * welcome, any other edge fails the guard, and scripts/test_module_graph.mjs fails if an edge is added
 * here beyond the R1 freeze.
 */
export const REVERSE_TEST_DEPENDENCY_BASELINE = Object.freeze([
  'src/gateway/tests/a9-05-journeys.test.ts -> src/shell/product/a9-agent-runtime',
  'src/state/tests/a9-66-history-scope-and-keyset.test.ts -> src/shell/product/a9-history',
  'src/state/tests/a9-66-history-search-async.test.ts -> src/shell/product/a9-history',
  'src/state/tests/a9-66-provider-context-async.test.ts -> src/shell/product/a9-agent-runtime',
  'src/state/tests/a9-history-search.test.ts -> src/shell/product/a9-history',
]);

export function buildClosure(selected, dependencies = MODULE_DEPENDENCIES) {
  const closure = new Set(selected);
  const visit = (name) => {
    for (const dep of dependencies[name]) {
      if (!closure.has(dep)) { closure.add(dep); visit(dep); }
    }
  };
  selected.forEach(visit);
  return closure;
}

// ---------------------------------------------------------------------------------------------
// Lexer: string, template, regex and comment aware. It only has to tell code from literals, so
// it emits identifiers, punctuators and literal values; everything else is skipped. A `/` starts
// a regular expression when the previous token cannot end an expression (its `endsExpr` flag) or
// when it stands where only a type can continue (a type is never continued by `/`). The flags
// come from a nesting stack that knows, per `{`/`(`/`[`/`${`, whether it is a block, an object
// literal, a class body, a type literal, a statement head or a parameter list; whether the code
// is inside an async function, a generator or a class `static {}` block; and which `:` is a label,
// a `case` clause, a ternary branch, an object property or a type annotation. A line break ends a complete type
// annotation, a bodyless signature or a concise arrow body when the next token cannot continue it
// (automatic semicolon insertion), and any other complete statement, so a `{` there opens a block;
// `x as T` / `x satisfies T` lex `T` as a type that ends at the first token that cannot continue it.
// What only later text can tell (`c ? (x): T => a : b`, top-level `await`) is lexed again. The
// reference is TypeScript's `createSourceFile`;
// scripts/test_module_graph.mjs checks the cases one by one.

// Non-ASCII characters of a name: all but the white space and line terminators TypeScript scans.
const WHITE_SPACE = /[\s\u0085\u200b]/;
const NON_ASCII = '\\u0080-\\u0084\\u0086-\\u009f\\u00a1-\\u167f\\u1681-\\u1fff\\u200c-\\u2027\\u202a-\\u202e'
  + '\\u2030-\\u205e\\u2060-\\u2fff\\u3001-\\ufefe\\uff00-\\uffff';
const IDENTIFIER_START = new RegExp(`[A-Za-z_$${NON_ASCII}]`);
const IDENTIFIER_PART = new RegExp(`[\\w$${NON_ASCII}]`);
const WORD_END = `(?![\\w$${NON_ASCII}])`;
// ECMAScript LineTerminator: ends `//` comments and regex literals.
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;
// Reserved words after which an expression or a new statement starts, so a `/` begins a regex.
// The contextual `of`, `await` and `yield` are keywords only in a `for (...)` head, an async
// function and a generator respectively (see tokenize); elsewhere they are identifiers.
const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'void',
  'throw', 'case', 'default', 'do', 'else', 'extends', 'break', 'continue', 'debugger']);
// `<keyword> ( ... )` is a statement head; what follows its `)` is a statement, not an operand.
const STATEMENT_HEAD_KEYWORD = new Set(['if', 'while', 'for', 'with']);
// Of the keywords above, these end or precede a statement: a `{` after them opens a block, and a
// line break after them ends the statement (`break`/`continue`/`debugger` take no operand).
const BLOCK_AFTER_KEYWORD = new Set(['do', 'else', 'break', 'continue', 'debugger']);
// `{` after `let`/`const`/`var` is a destructuring pattern; `for (const of of x)` binds `of`.
const DECLARATION_KEYWORD = new Set(['let', 'const', 'var']);
// `<word> Name` at the start of a statement declares and has a body after its heritage or dotted name.
const DECLARATION_HEAD = new Set(['interface', 'namespace', 'module']);
// Inside a type, a `{` after these opens a type literal; after anything else it opens a body.
const TYPE_PREFIX_PUNCT = new Set([':', '|', '&', '=', '<', ',', '(', '[', '=>', '?', '{']);
const TYPE_PREFIX_NAME = new Set(['keyof', 'typeof', 'readonly', 'extends', 'is', 'infer', 'unique', 'new', 'abstract']);
// A line that starts with one of these continues the type of the previous line; any other line
// break after a complete type ends it (automatic semicolon insertion, as in TypeScript).
const TYPE_CONTINUATION = new RegExp(`^(?:[|&?:=,;{}\\])>]|\\.(?![0-9])|(?:extends|is)${WORD_END})`);
// On a new line these names still continue an expression; any other name starts a statement.
const EXPRESSION_CONTINUATION_NAME = new RegExp(`^(?:in|instanceof|as|satisfies)${WORD_END}`);
// On a new line after a complete expression these tokens continue it: binary, ternary and
// assignment operators, `.`/`?.`, a call, an index, a tagged template. Anything else (`{`, prefix
// `!`, `++`/`--`, a literal, a name) is a new statement by automatic semicolon insertion.
const EXPRESSION_CONTINUATION_PUNCT = /^(?:\+(?!\+)|-(?!-)|[*/%=<>&|^?:,([`]|\.(?![0-9])|!=)/;
// After a complete type in `x as T` / `x satisfies T`, these continue the type: a qualified name, a
// single `|`/`&` and a function type arrow on any line; an array or indexed type and `extends` only
// on the same line (as in TypeScript); type arguments only on the same line and only after a name
// that takes them (see asTypeArgumentsAhead); the `?`/`:` of a conditional type are paired with its
// `extends` separately. Any other token (`||`, `&&`, `??`, `==`, `<=`, an unpaired `?` or `:`, `,`,
// `)`) ends the type.
const AS_TYPE_CONTINUATION = /^(?:\.(?![.0-9])|=>|[|&](?![|&=]))/;
const EXTENDS_AHEAD = new RegExp(`^extends${WORD_END}`);
// Type keywords that never take type arguments: after them `<`, `<<` and `<=` compare or shift.
const NON_GENERIC_TYPE_NAME = new Set(['any', 'unknown', 'string', 'number', 'bigint', 'symbol', 'boolean',
  'undefined', 'never', 'object', 'void', 'null', 'this', 'true', 'false']);
// Function context of class bodies (field initializers are outside async/generator context).
const PLAIN_FUNCTION = Object.freeze({ await: false, yield: false });
// A class `static { ... }` block: `await` is reserved there (ES2022), `yield` is not.
const STATIC_BLOCK = Object.freeze({ await: true, yield: false });
// Reserved words: never a parameter or binding name (`this` may be a parameter). `await`, `yield`,
// `let`, `static` and the other contextual or strict-mode words are names in a type.
const RESERVED_WORD = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in',
  'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void',
  'while', 'with']);
// Of the reserved words, these stand in a type.
const TYPE_WORD = new Set(['extends', 'false', 'import', 'in', 'new', 'null', 'this', 'true', 'typeof', 'void']);
// Words TypeScript skips as modifiers of a function type's first parameter.
const PARAMETER_MODIFIER = new Set(['abstract', 'accessor', 'async', 'declare', 'export', 'in', 'out', 'override',
  'private', 'protected', 'public', 'readonly', 'static']);
const OBJECT_METHOD_MODIFIER = new Set(['async', 'get', 'set']);

/**
 * Decodes one escape; `index` points at the character after the backslash. Returns
 * `[decoded, nextIndex]`, with `decoded === null` for an escape that has no cooked value (legal
 * only in tagged templates, a syntax error elsewhere). Never throws.
 */
function decodeEscape(text, index, template) {
  const ch = text[index];
  if (ch === undefined) return ['', index];
  const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
  if (ch in simple) return [simple[ch], index + 1];
  if (ch === '\r') return ['', text[index + 1] === '\n' ? index + 2 : index + 1];
  if (ch === '\n' || ch === '\u2028' || ch === '\u2029') return ['', index + 1];
  if (ch === '0' && !/[0-9]/.test(text[index + 1] ?? '')) return ['\0', index + 1];
  if (/[0-9]/.test(ch)) {
    if (template) return [null, index + 1];
    if (ch === '8' || ch === '9') return [ch, index + 1];
    const octal = text.slice(index).match(/^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/)[0]; // legacy octal (sloppy mode)
    return [String.fromCharCode(parseInt(octal, 8)), index + octal.length];
  }
  if (ch === 'x') {
    const hex = text.slice(index + 1, index + 3);
    return /^[0-9a-fA-F]{2}$/.test(hex) ? [String.fromCharCode(parseInt(hex, 16)), index + 3] : [null, index + 1];
  }
  if (ch === 'u') {
    if (text[index + 1] === '{') {
      const match = text.slice(index + 2).match(/^([0-9a-fA-F]+)\}/);
      const code = match ? parseInt(match[1], 16) : NaN;
      return code <= 0x10ffff ? [String.fromCodePoint(code), index + 3 + match[1].length] : [null, index + 1];
    }
    const hex = text.slice(index + 1, index + 5);
    return /^[0-9a-fA-F]{4}$/.test(hex) ? [String.fromCharCode(parseInt(hex, 16)), index + 5] : [null, index + 1];
  }
  return [ch, index + 1];
}

/** True when `token` can end an expression, so a following `/` divides and a template is tagged. */
const endsExpression = (token) => Boolean(token && token.endsExpr);

/**
 * Tokens: `{ type, value, start }` with type `name`, `punct`, `string`, `template`,
 * `templateTail`, `number` or `regex`, plus `endsExpr` (a following `/` divides) and
 * `newlineBefore`. A template token carries its first quasi as `value` (cooked, `null` when an
 * escape has no cooked value) and `raw`, plus `tagged`; `open: true` marks a following `${`.
 * Substitution code is lexed as ordinary tokens; later quasis are `templateTail` tokens and are
 * not path prefixes. `)` carries `statementHead`, `}` carries `blockEnd`, `:` carries `colon`
 * (`statement` | `ternary` | `property` | `type`), names carry `member` (a property or private
 * name, never a keyword) and `declares` (`let`/`const`/`var` of a declaration); `binding` marks the
 * last token of a name or pattern that a declaration binds.
 *
 * As in TypeScript, `await` is a keyword at the top level only when the file is a module (it has
 * a top-level `import`/`export` or uses `import.meta`); such a file is lexed a second time.
 * `options.typescript` selects TypeScript expression syntax: `f<T>` takes type arguments, so a `/`
 * after their `>` divides (JavaScript compares, so it starts a regex); `x as A<B>` does in both.
 */
export function tokenize(text, options = {}) {
  const typescript = options.typescript === true;
  // What only later text decides, by offset: whether a `:` in the true branch of a ternary starts an
  // arrow's return type, and whether a `(` around an `await`/`yield` opens the parameters of an arrow.
  const script = lex(text, false, typescript, new Map());
  if (!script.topLevelAwait || (script.complete && !script.module)) return script.tokens;
  // As a script a top-level `await /'/` may hide the `import`/`export`; the script reading then ends in
  // an open string or bracket, and the module reading is asked too.
  const module = lex(text, true, typescript, new Map());
  return (script.module || module.module ? module : script).tokens;
}

/** Lexes again with each decision found until none is left. */
function lex(text, topLevelAwait, typescript, decided) {
  for (let rounds = 1; ; rounds++) {
    const result = lexOnce(text, topLevelAwait, typescript, decided);
    if (result.tokens) return result;
    // What was decided after this offset belongs to its other reading (TypeScript speculates alike); the
    // bound keeps deeply nested candidates from repeating without end.
    if (rounds < 500) decided = new Map([...decided].filter(([offset]) => offset < result.undecided));
    decided.set(result.undecided, result.as);
  }
}

function lexOnce(text, topLevelAwait, typescript, decided) {
  const tokens = [];
  const topFunction = Object.freeze({ await: topLevelAwait, yield: false });
  // Nesting entries: kind 'top' | 'block' | 'class' | 'object' | 'type' | 'template' | 'paren' |
  // 'statementHead' | 'bracket'. Each keeps the state of the clause being lexed at its level.
  const root = { kind: 'top', fn: topFunction, ternary: 0 };
  const stack = [root];
  let index = 0;
  let newlineBefore = false;
  let sawTopLevelAwait = false;
  let complete = true;
  // An arrow return type that was tried (see `decided`) and whose ternary ended without its `:`.
  let untried = null;
  if (text.startsWith('#!')) {
    const end = text.slice(2).search(LINE_TERMINATOR);
    index = end < 0 ? text.length : end + 2;
  }
  const last = () => tokens[tokens.length - 1];
  const back = (offset) => tokens[tokens.length - offset];
  const top = () => stack[stack.length - 1];
  const fnOf = (entry) => entry.concise ?? entry.fn;
  const inType = (entry) => entry.kind === 'type' || Boolean(entry.typeMode) || entry.typeChild === true;
  const open = (kind, fn, extra = {}) => {
    const entry = { kind, fn, ternary: 0, ...extra };
    stack.push(entry);
    return entry;
  };
  const close = () => {
    if (top().arrowTry) untried = top().arrowTry;
    return stack.length > 1 ? stack.pop() : { kind: 'unmatched', fn: topFunction, ternary: 0 };
  };
  const push = (token) => {
    token.newlineBefore = newlineBefore;
    newlineBefore = false;
    tokens.push(token);
    return token;
  };
  // A statement starts after a statement boundary, or on a new line after a complete expression
  // (automatic semicolon insertion before a token that cannot continue it).
  const startsStatement = (previous, token) => !previous || previous.boundary === true
    || (token.newlineBefore && previous.endsExpr === true);
  // `function`/`class` after a boundary (or `export`/`default`/`declare`/`abstract`) declares;
  // after an operator, `(`, `,`, `=`, `return` and the like it is an expression.
  // A complete expression before it (decorator, or a line break and ASI) also leaves a declaration.
  const declarationPosition = (previous) => !previous || previous.boundary === true || previous.endsExpr === true
    || (previous.type === 'name' && !previous.member
      && ['export', 'default', 'declare', 'abstract'].includes(previous.value));
  // `let`/`const`/`var` that starts a declaration; `x as const`, `<const>x` and `let` as a name do not.
  const declares = (previous, token, entry) => (token.value === 'let'
    ? startsStatement(previous, token) || (entry.forHead && isPunct(previous, '('))
      || ((isName(previous, 'export') || isName(previous, 'declare')) && !previous.member)
    : !previous?.typeOperator && !isPunct(previous, '<'));
  // Index of the `<` that opens the type arguments closed by the `>` at `at`, or -1.
  const typeArgumentsStart = (at) => {
    let depth = 0;
    for (let i = at; i >= 0 && at - i < 256; i--) {
      if (isPunct(tokens[i], '>')) depth += 1;
      else if (isPunct(tokens[i], '<') && --depth === 0) return i;
    }
    return -1;
  };
  // Method parameter list `(` in an object literal or class body: `[async] [*] key(`, with
  // optional type parameters, after the opening brace, a separator or a modifier.
  const methodInfo = (entry) => {
    let key = tokens.length - 1;
    if (isPunct(tokens[key], '>')) key = typeArgumentsStart(key) - 1;
    // Optional method `m?()` / `m?<T>()`; its `?` is no ternary.
    const optional = isPunct(tokens[key], '?');
    if (optional) key -= 1;
    const keyToken = tokens[key];
    if (!keyToken || !(keyToken.type === 'name' || keyToken.type === 'string' || keyToken.type === 'number'
      || isPunct(keyToken, ']'))) return null;
    if (keyToken.type === 'name' && keyToken.member && !keyToken.value.startsWith('#')) return null;
    let before = key - 1;
    if (isPunct(keyToken, ']')) {
      // Computed key `[expr]`: continue before its `[`.
      let depth = 0;
      for (let i = key; i >= 0; i--) {
        if (isPunct(tokens[i], ']')) depth += 1;
        else if (isPunct(tokens[i], '[') && --depth === 0) { before = i - 1; break; }
      }
    }
    let generator = false;
    if (isPunct(tokens[before], '*')) { generator = true; before -= 1; }
    const asyncToken = tokens[before];
    const isAsync = asyncToken?.type === 'name' && !asyncToken.member && asyncToken.value === 'async'
      && !tokens[before + 1].newlineBefore;
    const separator = tokens[isAsync ? before - 1 : before];
    const start = tokens[isAsync ? before : before + 1];
    const separated = !separator || start.newlineBefore
      || (separator.type === 'punct' && ['{', ',', ';', '}', ')'].includes(separator.value))
      || (separator.type === 'name' && !separator.member && separator.endsExpr
        && (entry.kind === 'class' || OBJECT_METHOD_MODIFIER.has(separator.value)));
    return separated ? { await: isAsync, yield: generator, expression: false, optional, method: true } : null;
  };
  // Reads one template quasi starting at `index` (just after ` or }); returns [cooked, raw, closed].
  const readQuasi = () => {
    let cooked = '';
    let raw = '';
    while (index < text.length) {
      const ch = text[index];
      if (ch === '`') { index += 1; return [cooked, raw, true]; }
      if (ch === '$' && text[index + 1] === '{') { index += 2; return [cooked, raw, false]; }
      if (ch === '\\') {
        const [decoded, next] = decodeEscape(text, index + 1, true);
        cooked = cooked === null || decoded === null ? null : cooked + decoded;
        raw += text.slice(index, next).replace(/\r\n?/g, '\n');
        index = next;
        continue;
      }
      // Template line terminators normalize CRLF and CR to LF in both cooked and raw values.
      const piece = ch === '\r' ? '\n' : ch;
      index += ch === '\r' && text[index + 1] === '\n' ? 2 : 1;
      if (cooked !== null) cooked += piece;
      raw += piece;
    }
    return [cooked, raw, true];
  };
  while (index < text.length) {
    if (untried) return { undecided: untried.start, as: false };
    const ch = text[index];
    const next = text[index + 1];
    if (WHITE_SPACE.test(ch)) { if (LINE_TERMINATOR.test(ch)) newlineBefore = true; index += 1; continue; }
    if (ch === '/' && next === '/') {
      const end = text.slice(index).search(LINE_TERMINATOR);
      index = end < 0 ? text.length : index + end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      const stop = end < 0 ? text.length : end + 2;
      if (LINE_TERMINATOR.test(text.slice(index, stop))) newlineBefore = true;
      index = stop;
      continue;
    }
    const start = index;
    const entry = top();
    const previous = last();
    // The token after `=>` is either a block body or the first token of a concise body.
    let arrowBody = null;
    if (entry.pendingArrow) {
      if (ch === '{') arrowBody = entry.pendingArrow;
      else entry.concise = entry.pendingArrow;
      entry.pendingArrow = null;
    }
    // `{ function: 1 }`, `{ class: 1 }`, `class C { function\nm() {} }`: a property name, no function or class.
    if (previous?.type === 'name' && !previous.member && (previous.value === 'function' || previous.value === 'class')
      && (':,=;!?}'.includes(ch) || (newlineBefore && entry.kind === 'class' && !'(<'.includes(ch)
        && declarationPosition(back(2))))) {
      entry.pendingFunction = null;
      entry.pendingClass = null;
    }
    // Set when a line break ended the statement before this token, so a `/` starts a regex; and
    // when an `x as T` type ended before it, so a `/` divides even after `void` or a type keyword.
    let statementEnded = false;
    let asTypeEnded = false;
    // Type parameters of a function type (`as <T>\n() =>`, `let f: new <T>\n() =>`, a return type
    // `(): <T>\n() =>`) continue at `(` across a line break; `A<T>\n(` is a type reference that ends.
    const functionTypeContinues = Boolean(entry.typeMode) && Boolean(previous) && endsType(previous)
      && ch === '(' && typeParametersEnd(tokens, typeArgumentsStart);
    // `x as T` ends its type at the first token that cannot continue a type, on the same line or
    // after a line break. A conditional type's `?` needs an open `extends`, its `:` an open `?`.
    // The `(` of `import('x')` continues it.
    if (entry.typeMode === 'as' && previous && !previous.typeOperator && endsType(previous)
      && !(ch === '(' && isName(previous, 'import') && !previous.member)) {
      const rest = text.slice(index, index + 8);
      const sameLine = !newlineBefore;
      if (entry.typeAngles) {
        // Inside `<...>` a line break after a complete type is followed by a token that continues it;
        // anything else (`x as Foo < 10\nconst s = ...`, a syntax error) ends the type and its `<`.
        if (newlineBefore && !TYPE_CONTINUATION.test(rest) && !functionTypeContinues
          && !(isName(previous, 'const') && !previous.member && (isPunct(back(2), '<') || isPunct(back(2), ',')))) {
          entry.typeMode = null;
          entry.typeAngles = 0;
          asTypeEnded = true;
        }
      } else if (sameLine && EXTENDS_AHEAD.test(rest)) entry.asExtends += 1;
      else if (ch === '?' && next !== '.' && next !== '?' && entry.asExtends > 0) { entry.asExtends -= 1; entry.asQuestions += 1; }
      else if (ch === ':' && entry.asQuestions > 0) entry.asQuestions -= 1;
      else if (!AS_TYPE_CONTINUATION.test(rest) && !(sameLine && (ch === '[' || EXTENDS_AHEAD.test(rest)))
        && !(sameLine && ch === '<' && asTypeArgumentsAhead(tokens, rest)) && !functionTypeContinues) {
        entry.typeMode = null;
        asTypeEnded = true;
      }
      // The ended type ends an expression (`x as void`): a `/` divides, `class` after ASI declares.
      if (asTypeEnded) previous.endsExpr = true;
    }
    if (newlineBefore && previous) {
      const rest = text.slice(index, index + 12);
      // `return`, `throw` and a generator's `yield` take no operand from the next line: a statement starts.
      if (previous.type === 'name' && !previous.member && (entry.kind === 'block' || entry.kind === 'top')
        && (previous.value === 'return' || previous.value === 'throw' || (previous.value === 'yield' && !previous.endsExpr))) {
        previous.boundary = true;
      }
      // `f<T>` is complete before a line break unless `(`, a template or `<`/`>`/`+`/`-` follows.
      if (!inType(entry) && isPunct(previous, '>') && !'(`<>'.includes(ch) && !/^(?:\+(?!\+)|-(?!-))/.test(rest)
        && closesTypeArguments(tokens, typeArgumentsStart, typescript)) previous.endsExpr = true;
      // `let a`, `var a = 1, { b }`: a binding without an initializer ends its declaration.
      if ((previous.binding || (previous.declares && previous.value !== 'let')) && !entry.forHead
        && '/`<'.includes(ch)) statementEnded = true;
      // After `let a,` only a name or a pattern binds.
      if (entry.bindingAt === tokens.length && !previous.declares && !IDENTIFIER_START.test(ch) && !'[{\\'.includes(ch)) {
        entry.bindings = false;
      }
      // `declare module 'x'`, `export as namespace N` without a body.
      if (entry.pendingDeclaration && previous.endsExpr && !EXTENDS_AHEAD.test(rest)
        && !(entry.pendingDeclaration === 'interface' ? '{.,<' : '{.').includes(ch)) {
        entry.pendingDeclaration = null;
        statementEnded = true;
      }
      // A line break after a complete type ends it unless the next line continues the type. An
      // annotation (`let x: T`, `type A = T`, a return type) then ends its declaration; `x as T`
      // only ends the type and the expression goes on (`x as T\n/ 2` divides).
      if (entry.typeMode && entry.typeMode !== 'as' && endsType(previous) && !TYPE_CONTINUATION.test(rest)
        && !functionTypeContinues) {
        statementEnded = true;
        // The declaration ended here, also after a type keyword such as `void`: `function`/`class`
        // on the next line declare and `{` opens a block.
        previous.boundary = true;
        if (entry.typeMode === 'return') entry.pendingBody = null;
        entry.typeMode = null;
      }
      // A signature without a body (`declare function g()`, an overload, an abstract method)
      // ends at a line break unless a body or a return type follows.
      if (entry.pendingBody && previous.fnParams && ch !== '{' && ch !== ':') {
        entry.pendingBody = null;
        statementEnded = true;
      }
      // A line break after a complete expression ends its statement, and with it a concise arrow body,
      // a declaration list and an open ternary, unless the next token continues the expression
      // (automatic semicolon insertion, as in TypeScript) or a function or class head is still open.
      // A block-bodied arrow is no operand: only `,` or the `:` of a ternary goes on after its `}`.
      const ended = previous.endsExpr ? !EXPRESSION_CONTINUATION_PUNCT.test(rest) && !EXPRESSION_CONTINUATION_NAME.test(rest)
        && !(entry.angles && previous.type === 'name' && !previous.member && TYPE_PREFIX_NAME.has(previous.value))
        : previous.boundary && previous.value !== ':' && !',:'.includes(ch);
      if (ended && !previous.declares && !'})]'.includes(ch)
        && !entry.pendingFunction && !entry.pendingBody && !entry.pendingClass && !entry.decorated && !entry.typeMode) {
        if (entry.arrowTry) return { undecided: entry.arrowTry.start, as: false };
        entry.concise = null;
        entry.bindings = false;
        entry.arrowColon = null;
        entry.exportValue = false;
      }
    }
    // Annotation types are never continued by `/`, so a `/` in them starts a regex; an `as` type
    // ends before an operator, so a `/` after it divides.
    const typeContext = inType(entry);
    const slashInType = entry.kind === 'type' || entry.typeChild === true || (Boolean(entry.typeMode) && entry.typeMode !== 'as');
    if (ch === '\'' || ch === '"') {
      // U+2028/U+2029 are legal inside string literals (ES2019); only CR and LF end an unterminated one.
      let value = '';
      index += 1;
      while (index < text.length && text[index] !== ch && text[index] !== '\n' && text[index] !== '\r') {
        if (text[index] === '\\') {
          const [decoded, after] = decodeEscape(text, index + 1, false);
          value += decoded ?? text[index + 1];
          index = after;
          continue;
        }
        value += text[index]; index += 1;
      }
      if (text[index] === ch) index += 1;
      else complete = false;
      // `import '...'`, `... from '...'`: the module specifier ends the declaration.
      const specifier = previous?.type === 'name' && !previous.member && (previous.value === 'from' || previous.value === 'import');
      if (isName(previous, 'module') && !previous.member && declarationPosition(back(2))) entry.pendingDeclaration = 'module';
      push({ type: 'string', value, start, endsExpr: !specifier, boundary: specifier });
      continue;
    }
    if (ch === '`') {
      const tagged = endsExpression(previous) && !statementEnded;
      index += 1;
      const [value, raw, closed] = readQuasi();
      push({ type: 'template', value, raw, tagged, start, open: !closed, endsExpr: closed });
      if (!closed) open('template', fnOf(entry));
      continue;
    }
    if (ch === '}' && entry.kind === 'template') {
      close();
      index += 1;
      const [, , closed] = readQuasi();
      push({ type: 'templateTail', value: '`', start, open: !closed, endsExpr: closed });
      if (!closed) open('template', fnOf(top()));
      continue;
    }
    if (ch === '/' && (slashInType || statementEnded || (!endsExpression(previous) && !asTypeEnded
      && !(isPunct(previous, '>') && closesTypeArguments(tokens, typeArgumentsStart, typescript))))) {
      // Regular expression literal; a line terminator before the closing slash means it was not one.
      let cursor = index + 1;
      let inClass = false;
      let closed = false;
      while (cursor < text.length && !LINE_TERMINATOR.test(text[cursor])) {
        const c = text[cursor];
        if (c === '\\') {
          if (LINE_TERMINATOR.test(text[cursor + 1] ?? '\n')) break;
          cursor += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { closed = true; break; }
        cursor += 1;
      }
      if (closed) {
        index = cursor + 1;
        while (index < text.length && IDENTIFIER_PART.test(text[index])) index += 1;
        if (entry.typeMode) entry.typeMode = null;
        push({ type: 'regex', value: text.slice(start, index), start, endsExpr: true });
        continue;
      }
    }
    // Identifiers, keywords and private names (`#x`, never a keyword).
    if (IDENTIFIER_START.test(ch) || ch === '\\' || (ch === '#' && IDENTIFIER_START.test(next ?? ''))) {
      index += 1;
      while (index < text.length && (IDENTIFIER_PART.test(text[index]) || text[index] === '\\')) index += 1;
      const value = text.slice(start, index);
      const member = ch === '#' || isPunct(previous, '.') || isPunct(previous, '?.');
      const token = { type: 'name', value, start, member, endsExpr: true, boundary: false, newlineBefore,
        inAsType: entry.typeMode === 'as', typeQuery: previous?.type === 'name' && !previous.member
          && (previous.value === 'typeof' || (value === 'new' && ['keyof', 'readonly', 'unique'].includes(previous.value))),
        binding: entry.bindingAt === tokens.length && !RESERVED_WORD.has(value) };
      // TypeScript reads `await`/`yield` before a word on the same line as an operator in any function.
      // `yield` only where an assignment expression starts (`a / yield as T` has an operand).
      const operator = isName(previous, 'await') ? !isPunct(back(2), '++') && !isPunct(back(2), '--')
        : isName(previous, 'yield') && (previous.newlineBefore || !back(2) || back(2).boundary || back(2).type === 'name'
          || [...'(,=:?[{})', '=>'].includes(back(2).value));
      if (operator && !previous.member && !previous.binding && !newlineBefore) previous.endsExpr = false;
      // `await`/`yield` in what may be parameters of an arrow: read them as such first, as TypeScript does.
      if (!member && (value === 'await' || value === 'yield')) {
        const paren = stack.find((item) => item.kind === 'paren' && item.params && item.fn === fnOf(entry)
          && item.fn[value] !== item.params[value] && !decided.has(item.start));
        if (paren && arrowParametersStart(tokens, paren.openAt)) return { undecided: paren.start, as: true };
      }
      if (!member) {
        const statementLevel = entry.kind === 'block' || entry.kind === 'top';
        const label = (isName(previous, 'break') || isName(previous, 'continue')) && !previous.member && !newlineBefore;
        if (REGEX_AFTER_KEYWORD.has(value)) {
          token.endsExpr = false;
          token.boundary = BLOCK_AFTER_KEYWORD.has(value);
        } else if (label) {
          // `break label` / `continue label` end the statement like a bare `break`.
          token.endsExpr = false;
          token.boundary = true;
        } else if (token.binding) {
          token.endsExpr = true;
        } else if (value === 'from' && isPunct(previous, '}')
          && (isName(tokens[previous.openAt - 1], 'export') || isName(tokens[previous.openAt - 1], 'import'))) {
          token.endsExpr = false; // `export { a } from` waits for its specifier
        } else if (value === 'of') {
          token.endsExpr = !(entry.forHead && (endsExpression(previous) || (isName(previous, 'yield') && newlineBefore))
            && !previous.declares);
        } else if (value === 'await') {
          token.endsExpr = !fnOf(entry).await && !(entry.exportValue && !entry.concise);
          if (fnOf(entry) === topFunction) sawTopLevelAwait = true;
        } else if (value === 'yield') {
          token.endsExpr = !fnOf(entry).yield;
        } else if ((value === 'as' || value === 'satisfies') && !newlineBefore
          && !(isName(previous, 'async') && /^\s*=>/.test(text.slice(index, index + 16)))
          && !(isName(previous, 'export') && !previous.member) && (endsExpression(previous)
          || (isPunct(previous, '>') && closesTypeArguments(tokens, typeArgumentsStart, typescript)))) {
          // `f<T> as U`; an ended `x as void` type (see above) also ends an operand: `x as void as U`.
          token.endsExpr = false;
          token.typeOperator = true;
          if (!entry.typeMode) { entry.typeMode = 'as'; entry.typeAngles = 0; entry.asExtends = 0; entry.asQuestions = 0; }
        }
        if (DECLARATION_KEYWORD.has(value) && !token.binding && !label && declares(previous, token, entry)) {
          token.declares = true;
          entry.bindings = true;
          entry.bindingAt = tokens.length + 1;
        }
        // `interface I`, `namespace N`, `module M` on one line declare; the body follows their heritage or path.
        if (!newlineBefore && previous?.type === 'name' && !previous.member && !RESERVED_WORD.has(value)
          && !previous.binding && DECLARATION_HEAD.has(previous.value) && declarationPosition(back(2))) {
          entry.pendingDeclaration = previous.value;
        }
        if (value === 'case' && statementLevel) entry.caseOpen = true;
        if (value === 'default' && statementLevel && !isName(previous, 'export')) entry.caseOpen = true;
        // `do ... while (a)` ends a statement, `while (a)` starts one.
        if (value === 'do') entry.dos = (entry.dos ?? 0) + 1;
        if (value === 'while' && entry.dos > 0 && !isName(previous, 'do') && !isName(previous, 'else')
          && !previous?.statementHead) {
          token.doWhile = true;
          entry.dos -= 1;
        }
        if (value === 'function') {
          const isAsync = isName(previous, 'async') && !previous.member && !newlineBefore;
          const before = isAsync ? back(2) : previous;
          const expression = !declarationPosition(before);
          entry.pendingFunction = { await: isAsync, yield: false, expression };
        }
        if (value === 'class') {
          // `class A extends class {} {`: the outer class waits for its body.
          // `@d class {}` is what the token before its first decorator makes it.
          const before = entry.decorated ? entry.decorated.before : previous;
          entry.pendingClass = { expression: !declarationPosition(before), outer: entry.pendingClass ?? null };
          entry.pendingBody = null;
          entry.decorated = null;
        }
        // TypeScript parses the value of `export default`/`export =` with `await` as a keyword.
        if (value === 'default' && isName(previous, 'export') && !previous.member) entry.exportValue = true;
        // Only a whole statement makes a module, not the body of `if (a)`, `else` or a label.
        if (value === 'import' || value === 'export') {
          token.atTop = entry === root && !isName(previous, 'else') && !isName(previous, 'do') && previous?.colon !== 'statement'
            && !(previous?.statementHead && !tokens[previous.openAt - 1].doWhile);
        }
      }
      push(token);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next ?? ''))) {
      index += 1;
      while (index < text.length && /[\w.]/.test(text[index])) index += 1;
      push({ type: 'number', value: text.slice(start, index), start, endsExpr: true });
      continue;
    }
    if (ch === '(') {
      // `if (`, `while (`, `for (`, `for await (`, `with (` open a statement head.
      const keyword = previous?.type === 'name' && !previous.member
        && (STATEMENT_HEAD_KEYWORD.has(previous.value)
          || (previous.value === 'await' && isName(back(2), 'for') && !back(2).member));
      const paren = { forHead: keyword && (previous.value === 'for' || previous.value === 'await') };
      // `a = class extends (b) {}` in a class body: the `(` is no method's; `class() {}` is a method.
      const name = isPunct(previous, '>') ? typeArgumentsStart(tokens.length - 1) - 1 : tokens.length - 1;
      const heritageAhead = Boolean(entry.pendingClass) && !isName(tokens[name], 'class');
      if (entry.pendingFunction && functionParametersAhead(tokens, typeArgumentsStart)) {
        paren.fnInfo = entry.pendingFunction;
        entry.pendingFunction = null;
        // `{ *function() {} }` is a generator method.
        if (isName(previous, 'function') && isPunct(back(2), '*') && (entry.kind === 'object' || entry.kind === 'class')
          && (['{', ',', ';', '}'].includes(back(3)?.value) || isName(back(3), 'async') || isName(back(3), 'static'))) {
          paren.fnInfo = methodInfo(entry);
        }
      } else if ((entry.kind === 'object' || entry.kind === 'class') && !typeContext && !heritageAhead) {
        // Inside a type (`m(): abstract new <T>() => void {`) a `(` never starts a method.
        paren.fnInfo = methodInfo(entry);
        if (paren.fnInfo?.optional) entry.ternary = Math.max(0, entry.ternary - 1);
      }
      // `async (` and, with type parameters, `async <T>(` start the parameters of an async arrow.
      // Only a line break between `async` and what follows it (`(` or `<`) cancels the async arrow.
      // JavaScript files read `<T>` as JSX, so there only `<T,`, `<T =` and `<T extends U` are type
      // parameters (TypeScript's JSX disambiguation).
      let asyncAt = tokens.length - 1;
      let afterAsync = newlineBefore;
      if (isPunct(previous, '>')) {
        const angle = typeArgumentsStart(asyncAt);
        // An optional `const` modifier precedes the first type parameter (`async <const T,>(`).
        const first = isName(tokens[angle + 1], 'const') && !tokens[angle + 1].member ? angle + 2 : angle + 1;
        const name = tokens[first];
        const after = tokens[first + 1];
        const typeParameters = angle > 0 && (typescript || (name?.type === 'name' && (isPunct(after, ',') || isPunct(after, '=')
          || (isName(after, 'extends') && !['=', '>', '/'].includes(tokens[first + 2]?.value)))));
        asyncAt = typeParameters ? angle - 1 : -1;
        afterAsync = typeParameters && tokens[angle].newlineBefore;
      }
      const asyncToken = tokens[asyncAt];
      paren.asyncPrefix = isName(asyncToken, 'async') && !asyncToken.member && !afterAsync;
      if (typeContext) paren.typeChild = true;
      paren.openAt = tokens.length;
      // Parameters are lexed in the context of their own function.
      if (!keyword && !paren.fnInfo && !typeContext && (!endsExpression(previous) || paren.asyncPrefix)) {
        paren.params = { await: paren.asyncPrefix, yield: false };
        paren.start = start;
      }
      open(keyword ? 'statementHead' : 'paren', paren.fnInfo ?? ((decided.get(start) && paren.params) || fnOf(entry)), paren);
      index += 1;
      push({ type: 'punct', value: '(', start, endsExpr: false });
      continue;
    }
    if (ch === ')') {
      const closed = close();
      // A `(` read as an arrow's (see `await`) that no arrow follows.
      if (closed.start !== undefined && decided.get(closed.start)
        && !/^\s*(?:=>|:)/.test(text.slice(index + 1, index + 65))) return { undecided: closed.start, as: false };
      const statementHead = closed.kind === 'statementHead';
      index += 1;
      const token = push({ type: 'punct', value: ')', start, statementHead, endsExpr: !statementHead, boundary: statementHead,
        fnParams: Boolean(closed.fnInfo), openAt: closed.openAt });
      const parent = top();
      if (closed.fnInfo) parent.pendingBody = closed.fnInfo;
      if (closed.fnInfo?.method) parent.pendingClass = null;
      // A parenthesized type keeps the enclosing parameter list for `async (x): (T) =>`; it marks
      // whether it can be the parameter list of a function type (TypeScript's lookahead).
      if (closed.typeChild) token.functionTypeParams = functionTypeParameters(tokens, closed.openAt);
      else parent.lastClose = { asyncPrefix: closed.asyncPrefix === true, at: tokens.length - 1 };
      continue;
    }
    if (ch === '[') {
      open('bracket', fnOf(entry), { typeChild: typeContext, openAt: tokens.length });
      index += 1;
      push({ type: 'punct', value: '[', start, endsExpr: false });
      continue;
    }
    if (ch === ']') {
      const closed = close();
      index += 1;
      push({ type: 'punct', value: ']', start, endsExpr: true, binding: top().bindingAt === closed.openAt });
      continue;
    }
    if (ch === '{') {
      let kind = arrowBody ? 'block' : braceKind(entry, previous, tokens, newlineBefore);
      // `class C extends o.Base {`, `... extends a[k] {`, `... implements c.D {`: the class body; also
      // `interface I extends o.A {` and `namespace A.B {`.
      if (!arrowBody && kind !== 'type' && (entry.pendingClass || entry.pendingDeclaration)
        && opensClassBody(previous)) kind = 'block';
      let fn = fnOf(entry);
      if (kind === 'block') {
        // A namespace body is no top-level `await` context.
        if (fn === topFunction && ['namespace', 'module'].includes(entry.pendingDeclaration)) fn = PLAIN_FUNCTION;
        entry.pendingDeclaration = null;
      }
      let expressionBody = false;
      // A block-bodied arrow is never a generator; a concise body keeps the enclosing `yield` context.
      if (arrowBody) fn = { await: arrowBody.await, yield: false };
      else if (kind === 'block' && entry.pendingBody) {
        fn = entry.pendingBody;
        expressionBody = entry.pendingBody.expression;
        entry.pendingBody = null;
      } else if (kind === 'block' && entry.pendingClass) {
        kind = 'class';
        fn = PLAIN_FUNCTION;
        expressionBody = entry.pendingClass.expression;
        entry.pendingClass = entry.pendingClass.outer;
      } else if (kind === 'block' && entry.kind === 'class' && isName(previous, 'static') && !previous.member) {
        fn = STATIC_BLOCK;
      } else if (kind === 'block' && isName(back(2), 'enum') && !back(2).member) fn = PLAIN_FUNCTION;
      open(kind, fn, { expressionBody, openAt: tokens.length });
      index += 1;
      push({ type: 'punct', value: '{', start, endsExpr: false, boundary: kind === 'block' || kind === 'class' });
      continue;
    }
    if (ch === '}') {
      const closed = close();
      // After an object literal, a type literal or a function/class expression the expression
      // continues; after a statement block, a declaration body or an arrow body a statement starts.
      const endsExpr = closed.kind === 'object' || closed.kind === 'type' || closed.expressionBody === true;
      index += 1;
      push({ type: 'punct', value: '}', start, blockEnd: !endsExpr, endsExpr, boundary: !endsExpr,
        binding: top().bindingAt === closed.openAt, openAt: closed.openAt });
      if (!endsExpr) top().exportValue = false;
      continue;
    }
    if ((ch === '+' || ch === '-') && next === ch) {
      // Postfix only directly after an operand on the same line (no line terminator before `++`).
      index += 2;
      const postfix = !newlineBefore && endsExpression(previous);
      push({ type: 'punct', value: ch + ch, start, postfix, endsExpr: postfix });
      continue;
    }
    if (ch === '!' && next !== '=') {
      // TypeScript non-null assertion `x!` is postfix; logical not is prefix.
      index += 1;
      const postfix = !newlineBefore && endsExpression(previous);
      push({ type: 'punct', value: '!', start, postfix, endsExpr: postfix, afterAsType: asTypeEnded });
      continue;
    }
    if (ch === ';' || ch === ',') {
      // Ends the clause at this level: ternaries, type annotations and concise arrow bodies. A `,`
      // between type arguments of a type, or in an open function or class head, ends nothing.
      const separatesTypes = ch === ',' && ((entry.typeMode && entry.typeAngles > 0) || entry.pendingClass || entry.pendingFunction);
      if (!separatesTypes) {
        // In `f<A, B>(x)` or `<T, U>() => x` the state before the `,` returns at the closing `>` (see there).
        const { ternary, concise, arrowColon, arrowTry } = entry;
        if (ch === ';') entry.commas = null;
        else if (entry.angles) (entry.commas ??= []).push({ at: tokens.length, ternary, concise, arrowColon, arrowTry });
        if (arrowTry && !(ch === ',' && entry.angles)) return { undecided: arrowTry.start, as: false };
        if (arrowTry) entry.arrowTry = { start: arrowTry.start, ternary: -1 };
        entry.ternary = 0;
        entry.concise = null;
        entry.arrowColon = null;
      }
      if (ch === ';' || !entry.typeAngles) { entry.typeMode = null; entry.typeAngles = 0; entry.lastClose = null; }
      if (ch === ';') {
        entry.angles = false;
        entry.exportValue = false;
        entry.decorated = null;
        entry.bindings = false;
        entry.pendingDeclaration = null;
        entry.pendingFunction = null;
        entry.pendingBody = null;
        entry.pendingClass = null;
      }
      index += 1;
      const statementSeparator = ch === ';' && entry.kind !== 'paren' && entry.kind !== 'statementHead';
      if (entry.bindings && !entry.typeAngles) entry.bindingAt = tokens.length + 1;
      push({ type: 'punct', value: ch, start, endsExpr: false, boundary: statementSeparator });
      continue;
    }
    if (ch === ':') {
      // Classify the colon: ternary branch, `case`/`default` clause or label, object property, or
      // type annotation (declarations, parameters, return types, class fields, type members).
      let colon;
      // `c ? (x): T => a : b`: TypeScript takes `(x): T => a` as an arrow when another `:` follows it.
      // Whether the first `:` starts a return type is tried at its `=>` (see there).
      const returnType = decided.get(start);
      if (returnType) entry.arrowTry = { start, ternary: entry.ternary };
      else if (entry.arrowTry && entry.ternary === entry.arrowTry.ternary
        && !(isPunct(previous, ')') && previous.fnParams)) entry.arrowTry = null;
      // Only a parenthesis that is no call can hold parameters. A ternary or conditional type after the
      // `:` keeps the candidate, the `:` of an enclosing ternary drops it. `case (x): T => a:` alike.
      const head = isPunct(previous, ')') ? tokens[previous.openAt - 1] : null;
      if (isPunct(previous, ')') && returnType === undefined && !previous.fnParams && (entry.ternary > 0 || entry.caseOpen)
        && (!endsExpression(head) || (isName(head, 'async') && !head.member))) {
        entry.arrowColon = { at: tokens.length, start, ternary: entry.ternary - 1 };
      } else if (entry.arrowColon && !returnType && entry.ternary <= entry.arrowColon.ternary) entry.arrowColon = null;
      if (entry.ternary > 0 && !returnType && !(isPunct(previous, ')') && previous.fnParams)) {
        entry.ternary -= 1;
        colon = 'ternary';
        // The `:` of a ternary that encloses a concise arrow body ends that body (`c ? () => a : b`).
        while (entry.concise && entry.ternary < entry.concise.ternary) entry.concise = entry.concise.outer;
      }
      else if (returnType || (isPunct(previous, ')') && previous.fnParams)) colon = 'type';
      else if (entry.kind === 'block' || entry.kind === 'top') {
        if (entry.caseOpen) { entry.caseOpen = false; colon = 'statement'; }
        else if (previous?.type === 'name' && !previous.member
          && (startsStatement(back(2), previous) || (isName(back(2), 'declare') && !back(2).member))
          && !back(2)?.declares) colon = 'statement';
        else colon = 'type';
      } else if (entry.kind === 'object') colon = isPunct(previous, ')') ? 'type' : 'property';
      else if (entry.kind === 'template') colon = 'property';
      else colon = 'type';
      if (colon === 'type' && !entry.typeMode && entry.kind !== 'type') {
        entry.typeMode = isPunct(previous, ')') ? 'return' : 'colon';
        entry.typeAngles = 0;
      }
      index += 1;
      push({ type: 'punct', value: ':', start, colon, endsExpr: false, boundary: colon === 'statement' });
      continue;
    }
    const multi = ['...', '===', '!==', '==', '!=', '=>', '??=', '??'].find((op) => text.startsWith(op, index));
    if (multi) {
      if (multi === '=>') {
        // `f<new () => A>(x)` in a class body: the `(` was no method's.
        if (isPunct(previous, ')') && previous.fnParams) entry.pendingBody = null;
        // The text between a ternary's `:` after `)` and this arrow may be the return type of `c ? (x): T => a`:
        // lex again with that reading, which is dropped when no `:` follows the arrow's body.
        if (entry.arrowColon && entry.arrowColon.at < tokens.length - 1 && (!inType(entry) || entry.typeMode === 'as')
          && !(isPunct(previous, ')') && functionTypeParameters(tokens, previous.openAt))) {
          return { undecided: entry.arrowColon.start, as: true };
        }
        // An arrow ends a return type annotation, unless it is the arrow of a function type in that
        // return type (`m(): () => void {`); its body is lexed in the arrow's function context.
        const endsReturnType = entry.typeMode === 'return' && !(isPunct(previous, ')') && previous.functionTypeParams);
        if (endsReturnType) entry.typeMode = null;
        if (!inType(entry)) {
          const params = entry.lastClose;
          // `async (x) =>`, `async x =>`, or `async (x): T =>` when this arrow ends that return type.
          const isAsync = (isPunct(previous, ')') && params?.at === tokens.length - 1 && params.asyncPrefix)
            || (previous?.type === 'name' && !previous.member && isName(back(2), 'async') && !back(2).member && !previous.newlineBefore)
            || (endsReturnType && params?.asyncPrefix === true && isPunct(tokens[params.at + 1], ':'));
          entry.lastClose = null;
          // As in TypeScript, an arrow keeps the enclosing generator context for `yield`.
          entry.pendingArrow = { await: isAsync, yield: fnOf(entry).yield, at: tokens.length, ternary: entry.ternary,
            outer: entry.concise ?? null };
        }
      }
      index += multi.length;
      push({ type: 'punct', value: multi, start, endsExpr: false });
      continue;
    }
    if (ch === '?' && next === '.' && !/[0-9]/.test(text[index + 2] ?? '')) {
      index += 2;
      push({ type: 'punct', value: '?.', start, endsExpr: false });
      continue;
    }
    if (ch === '?') {
      // `a?: T`, `(a?) =>`, `a?, b`, `a? = 1`: optional marker; otherwise a ternary that a later `:` closes.
      let peek = index + 1;
      while (peek < text.length && /\s/.test(text[peek])) peek += 1;
      if (!':),='.includes(text[peek] ?? ')')) entry.ternary += 1;
      index += 1;
      push({ type: 'punct', value: '?', start, endsExpr: false });
      continue;
    }
    if (ch === '=') {
      // An initializer ends a type annotation; `type Name<...> =` starts a type, and so does
      // `import Name =` (an entity name or `require('...')` that a line break ends).
      if (!entry.typeAngles) { entry.typeMode = null; entry.lastClose = null; }
      if (isName(previous, 'export') && !previous.member) entry.exportValue = true;
      // `case (x): y = ...`: a statement, no return type.
      if (entry.arrowColon?.ternary === -1) entry.arrowColon = null;
      if (typeAliasAhead(tokens, startsStatement, typeArgumentsStart)) { entry.typeMode = 'alias'; entry.typeAngles = 0; }
      index += 1;
      push({ type: 'punct', value: '=', start, endsExpr: false });
      continue;
    }
    // `function*` declares a generator.
    if (ch === '*' && isName(previous, 'function') && !previous.member && entry.pendingFunction) entry.pendingFunction.yield = true;
    // Type argument depth inside a type annotation (`Map<K, V>`).
    if (entry.typeMode && (ch === '<' || ch === '>')) entry.typeAngles = Math.max(0, (entry.typeAngles ?? 0) + (ch === '<' ? 1 : -1));
    index += 1;
    // A `<` right after an ended `x as T` type (`x as A\n<B>`, `x as number < 1`) compares, and one that
    // starts a statement (`let x: A\n<B>y`) asserts; neither opens type arguments of an operand. The `!`
    // of `x as A!` belongs to the type.
    push({ type: 'punct', value: ch, start, endsExpr: false, noTypeArguments: asTypeEnded || statementEnded
      || (isPunct(previous, '!') && previous.afterAsType) });
    // A decorator of a class (not of a class member); see `class` above.
    if (ch === '@' && !(entry.kind === 'class' && (previous?.boundary || endsExpression(previous)))) {
      entry.decorated ??= { before: previous };
    }
    if (ch === '<') entry.angles = true;
    if (ch === '>' && entry.angles && (entry.commas || entry.concise)) {
      const open = typeArgumentsStart(tokens.length - 1);
      const comma = entry.commas?.findIndex(({ at }) => at > open) ?? -1;
      // Type arguments of an expression, type parameters or a type assertion end here.
      const operand = endsExpression(tokens[open - 1]) && !isName(tokens[open - 1], 'async')
        && !entry.pendingClass && !entry.pendingFunction && entry.kind !== 'class';
      const types = typescript || Boolean(entry.commas?.[comma]?.arrowColon);
      if (open >= 0 && (operand ? typeArgumentsFollow(text, index) && closesTypeArguments(tokens, typeArgumentsStart, types)
        : types || entry.pendingClass || entry.pendingFunction || entry.kind === 'class'
          || /^\s*\(/.test(text.slice(index, index + 64)))) {
        // What a `,` between them ended goes on (`c ? f<A, B>(x) : y`, `async () => f<A, B>(await x)`).
        if (comma >= 0) {
          const { ternary, concise, arrowColon, arrowTry } = entry.commas[comma];
          Object.assign(entry, { ternary, concise, arrowColon, arrowTry });
          entry.commas.length = comma;
        }
        // An arrow between them (`f<() => void>(`, `class C<T = () => void> {`) was a function type.
        while (entry.concise && isPunct(tokens[entry.concise.at - 1], ')') && angleOpensBefore(tokens, entry.concise.at)) {
          entry.concise = entry.concise.outer;
        }
      }
    }
  }
  untried ??= stack.find((entry) => entry.arrowTry)?.arrowTry ?? stack.find((entry) => decided.get(entry.start));
  if (untried) return { undecided: untried.start, as: false };
  // TypeScript reparses top-level `await` as a keyword when the file is a module.
  let module = false;
  for (let i = 0; i < tokens.length && !module; i++) {
    const token = tokens[i];
    if (token.type !== 'name' || token.member) continue;
    const following = tokens[i + 1];
    if (token.value === 'import' && isPunct(following, '.') && isName(tokens[i + 2], 'meta')) module = true;
    // `export as namespace N` and `import a = N.b` make no module.
    else if (token.atTop && token.value === 'export' && !isName(following, 'as')) module = true;
    else if (token.atTop && token.value === 'import' && !isPunct(following, '(') && !isPunct(following, '.')) {
      const equals = isPunct(tokens[i + 2], '=') ? i + 2 : i + 3;
      module = !isPunct(tokens[equals], '=') || isPunct(tokens[equals + 2], '(');
    }
  }
  return { tokens, module, topLevelAwait: sawTopLevelAwait, complete: complete && stack.length === 1 };
}

/**
 * Whether the `>` that ends `tokens` closes type arguments of an expression (`f<T>`, `x as A<B>`):
 * an operand before the `<`, and only type syntax between (names, literals, template literal
 * types, `.`, `,`, balanced brackets with `:`/`?` inside them, single `|`/`&`, `=>`, nested `<...>`,
 * conditional types `A extends B ? C : D`, rest elements `...T`, negative literals `-1` and mapped
 * type modifiers `-?`/`+readonly`). TypeScript then reads a following `/` as division.
 */
function closesTypeArguments(tokens, typeArgumentsStart, typescript, close = tokens.length - 1) {
  const open = typeArgumentsStart(close);
  if (open < 1 || tokens[open].noTypeArguments) return false;
  const before = tokens[open - 1];
  // `f<A><B>` compares, but `f<A> <<T>() => B>` (a `<<` token) takes type arguments twice.
  const shift = isPunct(before, '>') && isPunct(tokens[open + 1], '<') && tokens[open + 1].start === tokens[open].start + 1;
  if (!endsExpression(before) && !(shift && closesTypeArguments(tokens, typeArgumentsStart, typescript, open - 1))) return false;
  // `a++`/`a--` is no member expression, so `a++ < B > c` compares. Any other operand takes type
  // arguments, also a literal and `x!`.
  if (isPunct(before, '++') || isPunct(before, '--')) return false;
  // In an `as` type, `number`, `void` and the other keyword types take no type arguments.
  if (before.inAsType && before.type === 'name' && !before.member && NON_GENERIC_TYPE_NAME.has(before.value)) return false;
  // JavaScript has no type arguments in expressions, except after a (TypeScript-only) `as`/`satisfies`.
  if (!typescript && !tokens[open - 2]?.typeOperator) return false;
  // Open brackets between the `<` and the `>`; mapped type modifiers only stand inside `{ ... }`.
  const brackets = [];
  let depth = 0;
  // Outside brackets, `?` and `:` only belong to a conditional type `A extends B ? C : D`: each `?`
  // needs an open `extends`, each `:` an open `?`. A comparison `a < b ? c : d > e` has neither.
  let openExtends = 0;
  let openQuestions = 0;
  for (let i = open + 1; i < close; i++) {
    const token = tokens[i];
    if (token.type === 'name') {
      if (token.member) continue;
      if (RESERVED_WORD.has(token.value) && !TYPE_WORD.has(token.value)) return false;
      // Outside brackets a word follows another type only as `extends` or `is`; `a < b, c as d >` compares.
      if (depth === 0 && i > open + 1 && endsType(tokens[i - 1]) && tokens[i - 1].value !== 'asserts'
        && tokens[i - 1].type !== 'template' && tokens[i - 1].type !== 'templateTail'
        && token.value !== 'extends' && token.value !== 'is') return false;
      if (depth === 0 && token.value === 'extends') openExtends += 1;
      continue;
    }
    if (token.type === 'string' || token.type === 'number' || token.type === 'template' || token.type === 'templateTail') continue;
    if (token.type !== 'punct') return false;
    if (token.value === '-' || token.value === '+') {
      // `-1` where a type starts; `-?`, `+?`, `-readonly`, `+readonly` in a mapped type.
      const following = tokens[i + 1];
      const before = tokens[i - 1];
      const literal = token.value === '-' && following?.type === 'number' && i + 1 < close
        && (before.type === 'punct' ? !')]}>'.includes(before.value)
          : before.open === true || (before.type === 'name' && !before.member && TYPE_PREFIX_NAME.has(before.value)));
      // `{ +readonly [K in T]-?: U }`: `readonly` right after the `{`, `?` right after the key's `]`.
      const modifier = ['{', 'mapped'].includes(brackets[brackets.length - 1])
        && ((isPunct(following, '?') && isPunct(before, ']'))
          || (isName(following, 'readonly') && !following.member && isPunct(before, '{')));
      if (!literal && !modifier) return false;
      continue;
    }
    if ('([{'.includes(token.value)) {
      depth += 1;
      // `{ [K in T]: U, }` is an object literal: a mapped type has no `,`.
      if (token.value === '[' && isName(tokens[i + 2], 'in') && brackets[brackets.length - 1] === '{'
        && !isPunct(tokens[i - 1], ',')) brackets[brackets.length - 1] = 'mapped';
      brackets.push(token.value);
    }
    else if (')]}'.includes(token.value)) { brackets.pop(); if (--depth < 0) return false; }
    else if (token.value === ';') { if (depth === 0) return false; }
    else if (token.value === ',' && brackets[brackets.length - 1] === 'mapped') return false;
    else if (token.value === '?' && depth === 0) { if (openExtends === 0) return false; openExtends -= 1; openQuestions += 1; }
    else if (token.value === ':' && depth === 0) { if (openQuestions === 0) return false; openQuestions -= 1; }
    else if (!['.', ',', '|', '&', '<', '>', '=>', '?', ':', '...'].includes(token.value)) return false;
    else if (token.value === '<' && !endsType(tokens[i - 1])) {
      // Type parameters of a function type: `a << b >> c` shifts.
      let end = i;
      for (let angles = 0; end < close; end++) {
        if (isPunct(tokens[end], '<')) angles += 1;
        else if (isPunct(tokens[end], '>') && --angles === 0) break;
      }
      if (!isPunct(tokens[end + 1], '(')) return false;
    }
    if ((token.value === '|' || token.value === '&') && isPunct(tokens[i - 1], token.value)) return false;
  }
  return depth === 0 && openQuestions === 0;
}

/**
 * Whether the `<` at the start of `rest` opens type arguments of the type that ends `tokens` in
 * `x as T`, as TypeScript decides: only after a type reference or type query name (not after a
 * keyword type such as `number` or `void`, a literal, `)`, `]`, `}` or `>`), never for `<=`/`<<=`,
 * and `<<` only after a type reference (TypeScript rescans `<<` there, not after `typeof x`).
 */
function asTypeArgumentsAhead(tokens, rest) {
  if (/^<<?=/.test(rest)) return false;
  let at = tokens.length - 1;
  const name = tokens[at];
  if (isPunct(name, ')') && isName(tokens[name.openAt - 1], 'import')) return true; // import('x')<T>
  if (name?.type !== 'name' || (!name.member && NON_GENERIC_TYPE_NAME.has(name.value))) return false;
  if (!rest.startsWith('<<')) return true;
  while (tokens[at]?.type === 'name' && tokens[at].member && isPunct(tokens[at - 1], '.')) at -= 2;
  return !(isName(tokens[at - 1], 'typeof') && !tokens[at - 1].member);
}

/** Whether TypeScript keeps `f<T>` as type arguments before the token that starts at or after `text[index]`. */
function typeArgumentsFollow(text, index) {
  if (/^(?:>|=(?!>))/.test(text.slice(index, index + 2))) return false;
  const [space] = text.slice(index, index + 512).match(/^(?:\s|\/\*[^]*?\*\/|\/\/[^\n\r\u2028\u2029]*)*/);
  const rest = text.slice(index + space.length, index + space.length + 16);
  if (/^[(`]/.test(rest)) return true;
  if (/^(?:<(?![<=])|>|\+(?![+=])|-(?![-=]))/.test(rest)) return false;
  if (LINE_TERMINATOR.test(space)
    || /^(?:!=|\.(?![0-9]))/.test(rest) || EXPRESSION_CONTINUATION_NAME.test(rest)) return true;
  return !IDENTIFIER_PART.test(rest.charAt(0)) && !/^(?:['"[{!~+\-@#\\]|\.[0-9])/.test(rest);
}

/** Whether the `>` that ends `tokens` closes a `<` at the same bracket depth before `tokens[at]`. */
function angleOpensBefore(tokens, at) {
  let brackets = 0;
  let angles = 0;
  for (let i = tokens.length - 1; i >= 0 && tokens.length - i < 256; i--) {
    const token = tokens[i];
    if (token.type !== 'punct') continue;
    if (')]}'.includes(token.value)) brackets += 1;
    else if ('([{'.includes(token.value)) { if (--brackets < 0) return false; }
    else if (brackets === 0 && token.value === '>') angles += 1;
    else if (brackets === 0 && token.value === '<' && --angles === 0) return i < at;
    else if (brackets === 0 && token.value === ';') return false;
  }
  return false;
}

/** Whether a `(` after `tokens` opens the parameters of `function [*] [name] [<T>]`, not a type in `<T = () => A>`. */
function functionParametersAhead(tokens, typeArgumentsStart) {
  let at = tokens.length - 1;
  if (isPunct(tokens[at], '>')) at = typeArgumentsStart(at) - 1;
  const head = (token) => isPunct(token, '*') || (isName(token, 'function') && !token.member);
  return head(tokens[at]) || (tokens[at]?.type === 'name' && head(tokens[at - 1]));
}

/** Whether the `(` at `tokens[open]` and the two tokens after it can start arrow parameters, as TypeScript looks ahead. */
function arrowParametersStart(tokens, open) {
  const first = tokens[open + 1];
  if (isPunct(first, '[') || isPunct(first, '{') || isPunct(first, '...')) return true;
  return (isBindingName(first) || isName(first, 'this')) && [':', ',', '?', '='].some((value) => isPunct(tokens[open + 2], value));
}

/** Whether `tokens` ends with the `>` of type parameters that start a function type (`as <T>(`). */
function typeParametersEnd(tokens, typeArgumentsStart) {
  const close = tokens.length - 1;
  if (!isPunct(tokens[close], '>')) return false;
  const open = typeArgumentsStart(close);
  const before = tokens[open - 1];
  return open > 0 && (before.typeOperator === true || !endsType(before));
}

/**
 * Whether the parenthesized type whose `(` is `tokens[open]` (and whose `)` ends `tokens`) can be the
 * parameter list of a function type, as TypeScript's lookahead decides before a `=>`: `()`, `(...`, or
 * a first parameter (optional modifiers, then a name that is not reserved, `this` or a binding
 * pattern) followed by `:`, `,`, `?`, `=` or the `)`. `(void)`, `(Promise<void>)` and `({ a: A[] })` are
 * parenthesized types. After `new` or type parameters the list always holds parameters.
 */
function functionTypeParameters(tokens, open) {
  const before = tokens[open - 1];
  if (isPunct(before, '>') || (isName(before, 'new') && !before.member)) return true;
  let at = open + 1;
  if (isPunct(tokens[at], ')') || isPunct(tokens[at], '...')) return true;
  while (parameterModifier(tokens, at)) at += 1;
  const first = tokens[at];
  if (isPunct(first, '[') || isPunct(first, '{')) at = bindingPatternEnd(tokens, at);
  else if (!isBindingName(first) && !(isName(first, 'this') && !first.member)) return false;
  const after = tokens[at + 1];
  return at > 0 && after?.type === 'punct' && [':', ',', '?', '=', ')'].includes(after.value);
}

const isBindingName = (token) => token?.type === 'name' && !token.member && !RESERVED_WORD.has(token.value);

/** Whether `tokens[at]` is a modifier of the parameter that follows it (`(readonly x: T) => void`). */
function parameterModifier(tokens, at) {
  const token = tokens[at];
  const following = tokens[at + 1];
  if (token?.type !== 'name' || token.member || !PARAMETER_MODIFIER.has(token.value) || !following) return false;
  if (following.newlineBefore && token.value !== 'static' && token.value !== 'export') return false;
  if (following.type === 'punct') return following.value === '[' || (following.value === '{' && token.value !== 'export');
  return (following.type === 'name' && !following.member) || following.type === 'string' || following.type === 'number';
}

/** Index of the token that closes the binding pattern opened by `tokens[at]`, or -1 when it is none. */
function bindingPatternEnd(tokens, at) {
  const object = isPunct(tokens[at], '{');
  const closer = object ? '}' : ']';
  let i = at + 1;
  while (i < tokens.length && !isPunct(tokens[i], closer)) {
    if (!object && isPunct(tokens[i], ',')) { i += 1; continue; }
    if (isPunct(tokens[i], '...')) i += 1;
    let named = isBindingName(tokens[i]);
    if (object) {
      // `name`, or a property name (any word, literal or computed) with `: target`.
      const key = tokens[i];
      if (isPunct(key, '[')) {
        // `[k: string]` is an index signature, no computed name.
        if (isPunct(tokens[i + 2], ':')) return -1;
        i = balancedEnd(tokens, i);
      }
      else if (!((key?.type === 'name' && !key.member) || key?.type === 'string' || key?.type === 'number')) return -1;
      if (i < 0) return -1;
      if (isPunct(tokens[i + 1], ':')) { i += 2; named = isBindingName(tokens[i]); } else if (!named) return -1;
    }
    if (!named) {
      if (!isPunct(tokens[i], '[') && !isPunct(tokens[i], '{')) return -1;
      i = bindingPatternEnd(tokens, i);
      if (i < 0) return -1;
    }
    i += 1;
    if (isPunct(tokens[i], '=')) {
      // The initializer is any expression: skip to the `,` or the closer at this level.
      for (i += 1; i < tokens.length && !isPunct(tokens[i], ',') && !isPunct(tokens[i], closer); i += 1) {
        if (['(', '[', '{'].some((value) => isPunct(tokens[i], value))) i = balancedEnd(tokens, i);
        if (i < 0) return -1;
      }
    }
    if (isPunct(tokens[i], ',')) i += 1;
    else if (!isPunct(tokens[i], closer)) return -1;
  }
  return i < tokens.length ? i : -1;
}

/** Index of the bracket that closes the one at `tokens[at]`, or -1. */
function balancedEnd(tokens, at) {
  let depth = 0;
  for (let i = at; i < tokens.length; i++) {
    if (tokens[i].type !== 'punct') continue;
    if ('([{'.includes(tokens[i].value)) depth += 1;
    else if (')]}'.includes(tokens[i].value) && --depth === 0) return i;
  }
  return -1;
}

/** Whether a `{` after `previous` can open the body of a pending class (after its name or heritage). */
function opensClassBody(previous) {
  if (!previous) return false;
  if (previous.type === 'name') return previous.member || !['extends', 'implements'].includes(previous.value);
  return endsExpression(previous) || isPunct(previous, '>');
}

/** Whether `token` can end a type, so that a line break after it may end the type annotation. */
function endsType(token) {
  if (token.type === 'name') return token.member || token.typeQuery || !TYPE_PREFIX_NAME.has(token.value);
  if (token.type === 'punct') return [')', ']', '}', '>'].includes(token.value) || (token.value === '!' && token.postfix);
  return token.type !== 'regex';
}

/**
 * Kind of a `{` after `previous` at `entry`: 'block' (statement, function or class body),
 * 'object' (object literal or destructuring pattern) or 'type' (type literal). Decides what
 * follows the matching `}`: a statement (regex) after a block, an operator (division) otherwise.
 */
function braceKind(entry, previous, tokens, newlineBefore) {
  if (entry.kind === 'type' || entry.typeChild || entry.typeMode) {
    if (!previous || (previous.type === 'punct' && TYPE_PREFIX_PUNCT.has(previous.value))
      || (previous.type === 'name' && !previous.member && !previous.typeQuery
        && (TYPE_PREFIX_NAME.has(previous.value) || previous.typeOperator))) return 'type';
    if (entry.kind === 'type' || entry.typeChild) return 'type';
    entry.typeMode = null; // a body after a return type: `function f(): T[] {`
    return 'block';
  }
  if (!previous || previous.boundary) return 'block';
  // On a new line after a complete expression a `{` opens a block statement (automatic semicolon
  // insertion); `const\n{ a } = o` destructures, but `x as const\n{` is complete.
  if (newlineBefore && endsExpression(previous) && !previous.declares) return 'block';
  if (previous.type === 'name') {
    if (previous.member) return 'object';
    if (previous.typeOperator) return 'type';
    if (previous.declares || !previous.endsExpr) return 'object';
    return 'block';
  }
  if (previous.type === 'punct') {
    if (previous.value === ':') return previous.colon === 'statement' ? 'block' : 'object';
    // `a > {` compares with an object; a declaration body after `>` is found by its pending head.
    return [')', '=>', ';', '{', '}'].includes(previous.value) ? 'block' : 'object';
  }
  // `declare module 'x' {` and `import 'x'\n{` open blocks.
  const before = tokens[tokens.length - 2];
  if (previous.type === 'string' && before?.type === 'name' && !before.member
    && (before.value === 'module' || before.value === 'namespace')) return 'block';
  return 'object';
}

/**
 * Whether the tokens before an `=` are `type Name`/`type Name<...>` at the start of a statement or
 * `import Name`/`import type Name` (TypeScript import-equals declaration).
 */
function typeAliasAhead(tokens, startsStatement, typeArgumentsStart) {
  let name = tokens.length - 1;
  if (isPunct(tokens[name], '>')) name = typeArgumentsStart(name) - 1;
  const nameToken = tokens[name];
  const typeToken = tokens[name - 1];
  if (!nameToken || nameToken.type !== 'name' || nameToken.member || nameToken.newlineBefore) return false;
  if (isName(typeToken, 'import') && !typeToken.member) return true;
  if (!isName(typeToken, 'type') || typeToken.member) return false;
  const before = tokens[name - 2];
  return startsStatement(before, typeToken) || (before?.type === 'name' && !before.member
    && (PARAMETER_MODIFIER.has(before.value) || before.value === 'import'));
}

const isLiteral = (token) => token && (token.type === 'string' || token.type === 'template');
const isName = (token, value) => token && token.type === 'name' && token.value === value;
const isPunct = (token, value) => token && token.type === 'punct' && token.value === value;
// Tokens allowed between `import`/`export` and `from` in a declaration's clause.
const CLAUSE_PUNCT = new Set(['{', '}', ',', '*']);

/**
 * Path literals of one source file. `kind: 'module'` marks the specifier of `import ... from`,
 * `import '...'`, `export ... from`, `import(...)`, `require(...)` or `require.resolve(...)`;
 * every other string or template head is `kind: 'path'` (for example
 * `path.join(__dirname, '../../state/dist')`). Comments are skipped; template literals with
 * substitutions contribute their static head only. A tagged template also carries `raw` when its
 * raw quasi differs (for `String.raw`); an escape without a cooked value falls back to the raw text.
 */
export function extractPathLiterals(text, options = {}) {
  const tokens = tokenize(text, options);
  // Reported lines count LF, CRLF and lone CR, as editors do; U+2028/U+2029 end comments but not lines.
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) lineStarts.push(i + 1);
  }
  const lineOf = (offset) => {
    let low = 0; let high = lineStarts.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (lineStarts[mid] <= offset) low = mid; else high = mid - 1; }
    return low + 1;
  };
  const moduleSpecifiers = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const afterMember = isPunct(tokens[i - 1], '.') || isPunct(tokens[i - 1], '?.');
    if (isName(token, 'import') && !afterMember) {
      if (isLiteral(tokens[i + 1])) moduleSpecifiers.add(i + 1); // import 'x'
      else if (isPunct(tokens[i + 1], '(') && isLiteral(tokens[i + 2])) moduleSpecifiers.add(i + 2); // import('x')
    } else if (isName(token, 'require') && !afterMember) {
      if (isPunct(tokens[i + 1], '(') && isLiteral(tokens[i + 2])) moduleSpecifiers.add(i + 2);
      else if (isPunct(tokens[i + 1], '.') && isName(tokens[i + 2], 'resolve') && isPunct(tokens[i + 3], '(')
        && isLiteral(tokens[i + 4])) moduleSpecifiers.add(i + 4);
    } else if (isName(token, 'from') && isLiteral(tokens[i + 1])) {
      for (let back = i - 1; back >= 0; back--) {
        const previous = tokens[back];
        if (isName(previous, 'import') || isName(previous, 'export')) { moduleSpecifiers.add(i + 1); break; }
        if (previous.type === 'name' || (previous.type === 'punct' && CLAUSE_PUNCT.has(previous.value))) continue;
        break;
      }
    }
  }
  const literals = [];
  tokens.forEach((token, i) => {
    if (!isLiteral(token)) return;
    const value = token.value ?? token.raw;
    const literal = { value, line: lineOf(token.start), kind: moduleSpecifiers.has(i) ? 'module' : 'path' };
    // A tag such as String.raw receives the raw quasi, so a tagged template is checked in both forms.
    if (token.type === 'template' && token.tagged && token.raw !== value) literal.raw = token.raw;
    literals.push(literal);
  });
  return literals;
}

/**
 * Repository-relative POSIX target of a relative literal in `fileRel`, or null when the literal is
 * not relative. Backslashes are separators (Windows), `.` segments fold and `..` resolves with
 * posix semantics, so `./../../x`, `..\\..\\x` and `../dist/../../x` all reach the same target.
 */
export function resolveRelativeLiteral(fileRel, value) {
  const spec = value.replace(/\\/g, '/');
  if (!/^\.\.?(?:\/|$)/.test(spec)) return null;
  const target = posix.normalize(posix.join(posix.dirname(fileRel), spec)).replace(/\/+$/, '');
  return target.startsWith('../') ? null : target;
}

/** Baseline target form: a module entry without its `.js`/`.ts`/`.cjs`/`.mts`/`.tsx`/`.d.ts`/`.json` suffix. */
export const edgeTarget = (target) => target.replace(/(?:\.d)?\.(?:[cm]?[jt]s|[jt]sx|json)$/, '');

// Every suffix tsc compiles under the packages' `include: ["src/**/*"]` (.ts/.tsx/.mts/.cts and their
// .d.* forms) plus the JavaScript that Node, Jest helpers and the composition root load.
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.git']);

function listSourceFiles(directory, fs) {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SOURCE_FILE.test(entry.name)) files.push(full);
    }
  };
  walk(directory);
  return files.sort();
}

/**
 * Static scan of relative path literals that leave a module (see extractPathLiterals). Rules:
 * 1. `src/<m>/src/**` never references another module (packages compose only through the root).
 * 2. A reference to `src/<s>/dist` from module m requires s in m's build closure, otherwise
 *    `--module m` would test a stale or missing sibling build.
 * 3. A lower module referencing the composition root must be an exact baseline edge
 *    (`<file> -> <target>`); a baseline edge no longer present in the source is reported stale.
 * `.ts`/`.tsx`/`.mts`/`.cts` sources are lexed with TypeScript expression syntax (see tokenize).
 * Limits: paths assembled at run time (path.join of single segments, substitutions) are not seen.
 * JSX is not lexed (no package tsconfig sets `jsx`, so a .tsx source cannot contain it), and Annex B
 * HTML-like comments (`<!--`) are read as code, which can only add findings, never hide one. The
 * lexer is a reduced model of TypeScript's parser: scripts/test_module_graph.mjs pins it to
 * `createSourceFile` on the reviewed counterexamples, not on every possible program.
 */
export function scanModuleDependencies(repositoryRoot, options = {}) {
  const fs = options.fs ?? { readdirSync, readFileSync };
  const dependencies = options.dependencies ?? MODULE_DEPENDENCIES;
  const baseline = new Set(options.baseline ?? REVERSE_TEST_DEPENDENCY_BASELINE);
  const modules = Object.keys(dependencies);
  const violations = [];
  const edgesSeen = new Set();
  for (const moduleName of modules) {
    const moduleRoot = join(repositoryRoot, 'src', moduleName);
    const closure = buildClosure([moduleName], dependencies);
    for (const file of listSourceFiles(moduleRoot, fs)) {
      const rel = relative(repositoryRoot, file).split(sep).join('/');
      const production = rel.startsWith(`src/${moduleName}/src/`);
      const typescript = /\.(?:[cm]?ts|tsx)$/.test(file);
      for (const literal of extractPathLiterals(fs.readFileSync(file, 'utf8'), { typescript })) {
        const targets = new Set([literal.value, literal.raw].filter((value) => typeof value === 'string')
          .map((value) => resolveRelativeLiteral(rel, value)).filter(Boolean));
        for (const target of targets) {
          const parts = target.split('/');
          if (parts[0] !== 'src' || !modules.includes(parts[1]) || parts[1] === moduleName) continue;
          const sibling = parts[1];
          const where = `${rel}:${literal.line}`;
          const finding = { where, target, kind: literal.kind };
          if (production) {
            violations.push({ rule: 'production-isolation', ...finding });
          } else if (parts[2] === 'dist' && !closure.has(sibling)) {
            violations.push({ rule: 'build-closure', ...finding, detail: `${sibling} not in ${moduleName} closure` });
          }
          if (`${parts.slice(0, 3).join('/')}` === COMPOSITION_ROOT) {
            const edge = `${rel} -> ${edgeTarget(target)}`;
            edgesSeen.add(edge);
            if (!baseline.has(edge)) violations.push({ rule: 'reverse-layer', ...finding });
          }
        }
      }
    }
  }
  const staleBaseline = [...baseline].filter((edge) => !edgesSeen.has(edge));
  return { violations, staleBaseline };
}
