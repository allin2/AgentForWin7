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
// a regular expression exactly when the previous token cannot end an expression (see
// endsExpression); statement heads, postfix operators and block ends carry that context.

const IDENTIFIER_START = /[A-Za-z_$\u0080-\uffff]/;
const IDENTIFIER_PART = /[\w$\u0080-\uffff]/;
// ECMAScript LineTerminator: ends `//` comments and regex literals.
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;
// After these keywords an expression starts, so a `/` begins a regular expression.
const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'default', 'do', 'else', 'yield', 'await', 'extends']);
// `<keyword> ( ... )` is a statement head; what follows its `)` is a statement, not an operand.
const STATEMENT_HEAD_KEYWORD = new Set(['if', 'while', 'for', 'with']);
// Of the keywords above, these are followed by a block, not an object literal.
const BLOCK_AFTER_KEYWORD = new Set(['do', 'else']);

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
function endsExpression(token) {
  if (!token) return false;
  switch (token.type) {
    case 'name': return token.member || !REGEX_AFTER_KEYWORD.has(token.value);
    case 'string': case 'number': case 'regex': return true;
    case 'template': case 'templateTail': return !token.open;
    case 'punct':
      if (token.value === ')') return !token.statementHead;
      if (token.value === ']') return true;
      if (token.value === '}') return !token.blockEnd;
      if (token.value === '++' || token.value === '--' || token.value === '!') return token.postfix;
      return false;
    default: return false;
  }
}

/**
 * Tokens: `{ type, value, start }` with type `name`, `punct`, `string`, `template`,
 * `templateTail`, `number` or `regex`. A template token carries its first quasi as `value`
 * (cooked, `null` when an escape has no cooked value) and `raw`, plus `tagged`; `open: true`
 * marks a following `${`. Substitution code is lexed as ordinary tokens; later quasis are
 * `templateTail` tokens and are not path prefixes.
 */
export function tokenize(text) {
  const tokens = [];
  // One entry per open `{`, `${` or `(`: 'block' | 'object' | 'template' | 'statementHead' | 'paren'.
  const braces = [];
  const parens = [];
  let index = 0;
  let newlineBefore = false;
  if (text.startsWith('#!')) {
    const end = text.slice(2).search(LINE_TERMINATOR);
    index = end < 0 ? text.length : end + 2;
  }
  const last = () => tokens[tokens.length - 1];
  const push = (token) => { token.newlineBefore = newlineBefore; newlineBefore = false; tokens.push(token); return token; };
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
      push({ type: 'string', value, start });
      continue;
    }
    if (ch === '`') {
      const tagged = endsExpression(last());
      index += 1;
      const [value, raw, closed] = readQuasi();
      push({ type: 'template', value, raw, tagged, start, open: !closed });
      if (!closed) braces.push('template');
      continue;
    }
    if (ch === '}' && braces[braces.length - 1] === 'template') {
      braces.pop();
      index += 1;
      const [, , closed] = readQuasi();
      push({ type: 'templateTail', value: '`', start, open: !closed });
      if (!closed) braces.push('template');
      continue;
    }
    if (ch === '/' && !endsExpression(last())) {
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
        push({ type: 'regex', value: text.slice(start, index), start });
        continue;
      }
    }
    if (IDENTIFIER_START.test(ch) || ch === '\\') {
      while (index < text.length && (IDENTIFIER_PART.test(text[index]) || text[index] === '\\')) index += 1;
      const previous = last();
      const member = previous?.type === 'punct' && (previous.value === '.' || previous.value === '?.');
      push({ type: 'name', value: text.slice(start, index), start, member });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next ?? ''))) {
      index += 1;
      while (index < text.length && /[\w.]/.test(text[index])) index += 1;
      push({ type: 'number', value: text.slice(start, index), start });
      continue;
    }
    const previous = last();
    if (ch === '(') {
      // `for await (` is a statement head as well.
      const keyword = previous?.type === 'name' && !previous.member
        && (STATEMENT_HEAD_KEYWORD.has(previous.value)
          || (previous.value === 'await' && tokens[tokens.length - 2]?.type === 'name' && tokens[tokens.length - 2].value === 'for'));
      parens.push(keyword ? 'statementHead' : 'paren');
      index += 1;
      push({ type: 'punct', value: '(', start });
      continue;
    }
    if (ch === ')') {
      index += 1;
      push({ type: 'punct', value: ')', start, statementHead: parens.pop() === 'statementHead' });
      continue;
    }
    if (ch === '{') {
      braces.push(blockOpens(tokens) ? 'block' : 'object');
      index += 1;
      push({ type: 'punct', value: '{', start });
      continue;
    }
    if (ch === '}') {
      index += 1;
      push({ type: 'punct', value: '}', start, blockEnd: braces.pop() !== 'object' });
      continue;
    }
    if ((ch === '+' || ch === '-') && next === ch) {
      // Postfix only directly after an operand on the same line (no line terminator before `++`).
      index += 2;
      push({ type: 'punct', value: ch + ch, start, postfix: !newlineBefore && endsExpression(previous) });
      continue;
    }
    if (ch === '!' && next !== '=') {
      // TypeScript non-null assertion `x!` is postfix; logical not is prefix.
      index += 1;
      push({ type: 'punct', value: '!', start, postfix: !newlineBefore && endsExpression(previous) });
      continue;
    }
    const multi = ['...', '!==', '!=', '=>'].find((op) => text.startsWith(op, index));
    if (multi) { index += multi.length; push({ type: 'punct', value: multi, start }); continue; }
    if (ch === '?' && next === '.' && !/[0-9]/.test(text[index + 2] ?? '')) { index += 2; push({ type: 'punct', value: '?.', start }); continue; }
    index += 1;
    push({ type: 'punct', value: ch, start });
  }
  return tokens;
}

/**
 * Whether a `{` after `previous` opens a block (statement, function or class body) rather than
 * an object literal. Only matters for the `}` that closes it: a `/` after a block starts a regex.
 */
function blockOpens(tokens) {
  const previous = tokens[tokens.length - 1];
  if (!previous) return true;
  if (previous.type === 'name') return previous.member ? false : (!REGEX_AFTER_KEYWORD.has(previous.value) || BLOCK_AFTER_KEYWORD.has(previous.value));
  if (previous.type !== 'punct') return false;
  if (previous.value === ':') return statementColon(tokens, tokens.length - 1);
  return [')', '=>', ';', '{', '}', '>'].includes(previous.value);
}

const isStatementBoundary = (token, after) => !token || after?.newlineBefore
  || (token.type === 'punct' && (token.value === ';' || token.value === '{' || token.value === '}'
    || (token.value === ')' && token.statementHead)));

/** Whether the `:` at `colon` ends a label (`name:`) or a `case ...:`/`default:` clause. */
function statementColon(tokens, colon) {
  const before = tokens[colon - 1];
  if (before?.type === 'name' && !before.member && isStatementBoundary(tokens[colon - 2], before)) return true;
  for (let back = colon - 1; back >= 0; back--) {
    const token = tokens[back];
    if (token.type === 'name' && !token.member && (token.value === 'case' || token.value === 'default')) {
      return isStatementBoundary(tokens[back - 1], token);
    }
    if (isStatementBoundary(tokens[back - 1], token)) return false;
  }
  return false;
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
export function extractPathLiterals(text) {
  const tokens = tokenize(text);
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
 * Limits: paths assembled at run time (path.join of single segments, substitutions) are not seen.
 * JSX is not lexed (no package tsconfig sets `jsx`, so a .tsx source cannot contain it), and Annex B
 * HTML-like comments (`<!--`) are read as code, which can only add findings, never hide one.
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
      for (const literal of extractPathLiterals(fs.readFileSync(file, 'utf8'))) {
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
