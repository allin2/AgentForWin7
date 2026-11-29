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
// is inside an async function or a generator; and which `:` is a label, a `case` clause, a
// ternary branch, an object property or a type annotation. The reference is TypeScript's
// `createSourceFile`; scripts/test_module_graph.mjs checks the cases one by one.

const IDENTIFIER_START = /[A-Za-z_$\u0080-\uffff]/;
const IDENTIFIER_PART = /[\w$\u0080-\uffff]/;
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
// Inside a type, a `{` after these opens a type literal; after anything else it opens a body.
const TYPE_PREFIX_PUNCT = new Set([':', '|', '&', '=', '<', ',', '(', '[', '=>', '?', '{']);
const TYPE_PREFIX_NAME = new Set(['keyof', 'typeof', 'readonly', 'extends', 'is', 'infer', 'unique']);
// A line that starts with one of these continues the type of the previous line; any other line
// break after a complete type ends it (automatic semicolon insertion, as in TypeScript).
const TYPE_CONTINUATION = /^(?:[|&.?:=,;{}\])>]|(?:extends|is)(?![\w$\u0080-\uffff]))/;
// On a new line these names still continue an expression; any other name starts a statement.
const EXPRESSION_CONTINUATION_NAME = /^(?:in|instanceof|as|satisfies)(?![\w$\u0080-\uffff])/;
// Function context of class bodies (field initializers are outside async/generator context).
const PLAIN_FUNCTION = Object.freeze({ await: false, yield: false });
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
 * name, never a keyword).
 *
 * As in TypeScript, `await` is a keyword at the top level only when the file is a module (it has
 * a top-level `import`/`export` or uses `import.meta`); such a file is lexed a second time.
 * `options.typescript` selects TypeScript expression syntax: `f<T>` takes type arguments, so a `/`
 * after their `>` divides (JavaScript compares, so it starts a regex); `x as A<B>` does in both.
 */
export function tokenize(text, options = {}) {
  const typescript = options.typescript === true;
  const script = lex(text, false, typescript);
  return script.reparseTopLevelAwait ? lex(text, true, typescript).tokens : script.tokens;
}

function lex(text, topLevelAwait, typescript) {
  const tokens = [];
  const topFunction = Object.freeze({ await: topLevelAwait, yield: false });
  // Nesting entries: kind 'top' | 'block' | 'class' | 'object' | 'type' | 'template' | 'paren' |
  // 'statementHead' | 'bracket'. Each keeps the state of the clause being lexed at its level.
  const root = { kind: 'top', fn: topFunction, ternary: 0 };
  const stack = [root];
  let index = 0;
  let newlineBefore = false;
  let sawTopLevelAwait = false;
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
  const close = () => (stack.length > 1 ? stack.pop() : { kind: 'unmatched', fn: topFunction, ternary: 0 });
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
    return separated ? { await: isAsync, yield: generator, expression: false } : null;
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
    const ch = text[index];
    const next = text[index + 1];
    if (/\s/.test(ch)) { if (LINE_TERMINATOR.test(ch)) newlineBefore = true; index += 1; continue; }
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
    const typeContext = inType(entry);
    if (newlineBefore && previous) {
      const rest = text.slice(index, index + 12);
      // A line break after a complete type ends it unless the next line continues the type.
      if (entry.typeMode && endsType(previous) && !TYPE_CONTINUATION.test(rest)) entry.typeMode = null;
      // A line break after a complete concise arrow body ends it before a new statement.
      if (entry.concise && previous.endsExpr && (IDENTIFIER_START.test(ch) || ch === '\\')
        && !EXPRESSION_CONTINUATION_NAME.test(rest)) entry.concise = null;
    }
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
      // `import '...'`, `... from '...'`: the module specifier ends the declaration.
      const specifier = previous?.type === 'name' && !previous.member && (previous.value === 'from' || previous.value === 'import');
      push({ type: 'string', value, start, endsExpr: !specifier, boundary: specifier });
      continue;
    }
    if (ch === '`') {
      const tagged = endsExpression(previous);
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
    if (ch === '/' && (typeContext || (!endsExpression(previous)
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
      const token = { type: 'name', value, start, member, endsExpr: true, boundary: false, newlineBefore };
      if (!member) {
        const statementLevel = entry.kind === 'block' || entry.kind === 'top';
        if (REGEX_AFTER_KEYWORD.has(value)) {
          token.endsExpr = false;
          token.boundary = BLOCK_AFTER_KEYWORD.has(value);
        } else if (value === 'of') {
          token.endsExpr = !(entry.forHead && endsExpression(previous)
            && !(previous.type === 'name' && !previous.member && DECLARATION_KEYWORD.has(previous.value)));
        } else if (value === 'await') {
          token.endsExpr = !fnOf(entry).await;
          if (fnOf(entry) === topFunction) sawTopLevelAwait = true;
        } else if (value === 'yield') {
          token.endsExpr = !fnOf(entry).yield;
        } else if ((value === 'as' || value === 'satisfies') && endsExpression(previous) && !newlineBefore) {
          token.endsExpr = false;
          token.typeOperator = true;
        } else if ((isName(previous, 'break') || isName(previous, 'continue')) && !previous.member && !newlineBefore) {
          // `break label` / `continue label` end the statement like a bare `break`.
          token.endsExpr = false;
          token.boundary = true;
        }
        if (value === 'case' && statementLevel) entry.caseOpen = true;
        if (value === 'default' && statementLevel && !isName(previous, 'export')) entry.caseOpen = true;
        if (value === 'function') {
          const isAsync = isName(previous, 'async') && !previous.member && !newlineBefore;
          const before = isAsync ? back(2) : previous;
          const expression = !declarationPosition(before);
          entry.pendingFunction = { await: isAsync, yield: false, expression };
        }
        if (value === 'class') {
          entry.pendingClass = { expression: !declarationPosition(previous) };
          entry.pendingBody = null;
        }
        if (value === 'import' || value === 'export') token.atTop = entry === root;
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
      if (entry.pendingFunction) { paren.fnInfo = entry.pendingFunction; entry.pendingFunction = null; }
      else if (entry.kind === 'object' || entry.kind === 'class') paren.fnInfo = methodInfo(entry);
      paren.asyncPrefix = isName(previous, 'async') && !previous.member && !newlineBefore;
      if (typeContext) paren.typeChild = true;
      open(keyword ? 'statementHead' : 'paren', fnOf(entry), paren);
      index += 1;
      push({ type: 'punct', value: '(', start, endsExpr: false });
      continue;
    }
    if (ch === ')') {
      const closed = close();
      const statementHead = closed.kind === 'statementHead';
      index += 1;
      push({ type: 'punct', value: ')', start, statementHead, endsExpr: !statementHead, boundary: statementHead });
      const parent = top();
      if (closed.fnInfo) { parent.pendingBody = closed.fnInfo; parent.pendingClass = null; }
      parent.lastClose = { asyncPrefix: closed.asyncPrefix === true, at: tokens.length - 1 };
      continue;
    }
    if (ch === '[') {
      open('bracket', fnOf(entry), typeContext ? { typeChild: true } : {});
      index += 1;
      push({ type: 'punct', value: '[', start, endsExpr: false });
      continue;
    }
    if (ch === ']') {
      close();
      index += 1;
      push({ type: 'punct', value: ']', start, endsExpr: true });
      continue;
    }
    if (ch === '{') {
      let kind = arrowBody ? 'block' : braceKind(entry, previous, tokens);
      let fn = fnOf(entry);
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
        entry.pendingClass = null;
      }
      open(kind, fn, { expressionBody });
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
      push({ type: 'punct', value: '}', start, blockEnd: !endsExpr, endsExpr, boundary: !endsExpr });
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
      push({ type: 'punct', value: '!', start, postfix, endsExpr: postfix });
      continue;
    }
    if (ch === ';' || ch === ',') {
      // Ends the clause at this level: ternaries, type annotations and concise arrow bodies. A `,`
      // between type arguments (`Map<K, V>`) stays inside the type.
      entry.ternary = 0;
      if (ch === ';' || !entry.typeAngles) entry.typeMode = null;
      entry.concise = null;
      if (ch === ';') { entry.pendingFunction = null; entry.pendingBody = null; entry.pendingClass = null; }
      index += 1;
      const statementSeparator = ch === ';' && entry.kind !== 'paren' && entry.kind !== 'statementHead';
      push({ type: 'punct', value: ch, start, endsExpr: false, boundary: statementSeparator });
      continue;
    }
    if (ch === ':') {
      // Classify the colon: ternary branch, `case`/`default` clause or label, object property, or
      // type annotation (declarations, parameters, return types, class fields, type members).
      let colon;
      if (entry.ternary > 0) { entry.ternary -= 1; colon = 'ternary'; }
      else if (entry.kind === 'block' || entry.kind === 'top') {
        if (entry.caseOpen) { entry.caseOpen = false; colon = 'statement'; }
        else if (previous?.type === 'name' && !previous.member && startsStatement(back(2), previous)
          && !(back(2)?.type === 'name' && !back(2).member && DECLARATION_KEYWORD.has(back(2).value))) colon = 'statement';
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
        // An arrow ends a return type annotation; its body is lexed in the arrow's function context.
        if (entry.typeMode === 'return') entry.typeMode = null;
        if (!inType(entry)) {
          const params = entry.lastClose;
          const isAsync = (isPunct(previous, ')') && params?.at === tokens.length - 1 && params.asyncPrefix)
            || (previous?.type === 'name' && !previous.member && isName(back(2), 'async') && !back(2).member && !previous.newlineBefore)
            || (params?.asyncPrefix === true && isPunct(tokens[params.at + 1], ':'));
          // As in TypeScript, an arrow keeps the enclosing generator context for `yield`.
          entry.pendingArrow = { await: isAsync, yield: fnOf(entry).yield };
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
      if (!entry.typeAngles) entry.typeMode = null;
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
    push({ type: 'punct', value: ch, start, endsExpr: false });
  }
  // TypeScript reparses top-level `await` as a keyword when the file is a module.
  let module = false;
  for (let i = 0; i < tokens.length && !module; i++) {
    const token = tokens[i];
    if (token.type !== 'name' || token.member) continue;
    const following = tokens[i + 1];
    if (token.value === 'import' && isPunct(following, '.') && isName(tokens[i + 2], 'meta')) module = true;
    else if (token.atTop && token.value === 'export') module = true;
    else if (token.atTop && token.value === 'import' && !isPunct(following, '(') && !isPunct(following, '.')) module = true;
  }
  return { tokens, reparseTopLevelAwait: !topLevelAwait && sawTopLevelAwait && module };
}

/**
 * Whether the `>` that ends `tokens` closes type arguments of an expression (`f<T>`, `x as A<B>`):
 * an operand before the `<`, and only type syntax between (names, literals, `.`, `,`, balanced
 * brackets with `:`/`?` inside them, single `|`/`&`, `=>`, nested `<...>`). TypeScript then reads
 * a following `/` as division.
 */
function closesTypeArguments(tokens, typeArgumentsStart, typescript) {
  const close = tokens.length - 1;
  const open = typeArgumentsStart(close);
  if (open < 1 || open === close - 1 || !endsExpression(tokens[open - 1])) return false;
  // JavaScript has no type arguments in expressions, except after a (TypeScript-only) `as`/`satisfies`.
  if (!typescript && !tokens[open - 2]?.typeOperator) return false;
  let depth = 0;
  for (let i = open + 1; i < close; i++) {
    const token = tokens[i];
    if (token.type === 'name' || token.type === 'string' || token.type === 'number') continue;
    if (token.type !== 'punct') return false;
    if ('([{'.includes(token.value)) depth += 1;
    else if (')]}'.includes(token.value)) { if (--depth < 0) return false; }
    else if ([':', '?', ';'].includes(token.value)) { if (depth === 0) return false; }
    else if (!['.', ',', '|', '&', '<', '>', '=>'].includes(token.value)) return false;
    if ((token.value === '|' || token.value === '&') && isPunct(tokens[i - 1], token.value)) return false;
  }
  return depth === 0;
}

/** Whether `token` can end a type, so that a line break after it may end the type annotation. */
function endsType(token) {
  if (token.type === 'name') return token.member || !TYPE_PREFIX_NAME.has(token.value);
  if (token.type === 'punct') return [')', ']', '}', '>'].includes(token.value);
  return token.type !== 'regex';
}

/**
 * Kind of a `{` after `previous` at `entry`: 'block' (statement, function or class body),
 * 'object' (object literal or destructuring pattern) or 'type' (type literal). Decides what
 * follows the matching `}`: a statement (regex) after a block, an operator (division) otherwise.
 */
function braceKind(entry, previous, tokens) {
  if (entry.kind === 'type' || entry.typeChild || entry.typeMode) {
    if (!previous || (previous.type === 'punct' && TYPE_PREFIX_PUNCT.has(previous.value))
      || (previous.type === 'name' && !previous.member && (TYPE_PREFIX_NAME.has(previous.value) || previous.typeOperator))) return 'type';
    if (entry.kind === 'type' || entry.typeChild) return 'type';
    entry.typeMode = null; // a body after a return type: `function f(): T[] {`
    return 'block';
  }
  if (!previous) return 'block';
  if (previous.type === 'name') {
    if (previous.member) return 'object';
    if (previous.typeOperator) return 'type';
    if (previous.boundary) return 'block';
    if (DECLARATION_KEYWORD.has(previous.value) || !previous.endsExpr) return 'object';
    return 'block';
  }
  if (previous.type === 'punct') {
    if (previous.value === ':') return previous.colon === 'statement' ? 'block' : 'object';
    return [')', '=>', ';', '{', '}', '>'].includes(previous.value) ? 'block' : 'object';
  }
  // `declare module 'x' {` and `import 'x'\n{` open blocks.
  const before = tokens[tokens.length - 2];
  if (previous.boundary || (previous.type === 'string' && before?.type === 'name' && !before.member
    && (before.value === 'module' || before.value === 'namespace'))) return 'block';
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
    && ['export', 'declare', 'import'].includes(before.value));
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
