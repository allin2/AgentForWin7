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
// it emits identifiers, punctuators and literal values; everything else is skipped.

const IDENTIFIER_START = /[A-Za-z_$\u0080-￿]/;
const IDENTIFIER_PART = /[\w$\u0080-￿]/;
// After these keywords a `/` starts a regular expression, not a division.
const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await', 'extends']);

function decodeEscape(text, index) {
  // index points at the character after the backslash; returns [decoded, nextIndex].
  const ch = text[index];
  const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
  if (ch in simple) return [simple[ch], index + 1];
  if (ch === '0' && !/[0-9]/.test(text[index + 1] ?? '')) return ['\0', index + 1];
  if (ch === 'x' && /^[0-9a-fA-F]{2}$/.test(text.slice(index + 1, index + 3))) {
    return [String.fromCharCode(parseInt(text.slice(index + 1, index + 3), 16)), index + 3];
  }
  if (ch === 'u') {
    if (text[index + 1] === '{') {
      const end = text.indexOf('}', index + 2);
      const hex = end > 0 ? text.slice(index + 2, end) : '';
      if (/^[0-9a-fA-F]{1,6}$/.test(hex)) return [String.fromCodePoint(parseInt(hex, 16)), end + 1];
    } else if (/^[0-9a-fA-F]{4}$/.test(text.slice(index + 1, index + 5))) {
      return [String.fromCharCode(parseInt(text.slice(index + 1, index + 5), 16)), index + 5];
    }
  }
  if (ch === '\r') return ['', text[index + 1] === '\n' ? index + 2 : index + 1];
  if (ch === '\n' || ch === ' ' || ch === ' ') return ['', index + 1];
  return [ch ?? '', index + 1];
}

/**
 * Tokens: `{ type: 'name' | 'punct' | 'string' | 'template' | 'other', value, start }`.
 * A template token carries its first (cooked) quasi as `value` and `complete: false` when it has
 * substitutions; substitution code is lexed as ordinary tokens after it.
 */
export function tokenize(text) {
  const tokens = [];
  const templateStack = []; // brace depth inside each open `${ ... }`
  let index = text.startsWith('#!') ? text.indexOf('\n') : 0;
  if (index < 0) index = text.length;
  const previousAllowsRegex = () => {
    const last = tokens[tokens.length - 1];
    if (!last) return true;
    if (last.type === 'name') return REGEX_AFTER_KEYWORD.has(last.value);
    if (last.type === 'punct') return ![')', ']'].includes(last.value);
    return Boolean(last.open); // after an open `${` an expression starts; after a literal it is a division
  };
  // Reads one template quasi starting at `index` (just after ` or }); returns [cooked, end, closed].
  const readQuasi = () => {
    let cooked = '';
    while (index < text.length) {
      const ch = text[index];
      if (ch === '`') { index += 1; return [cooked, true]; }
      if (ch === '$' && text[index + 1] === '{') { index += 2; return [cooked, false]; }
      if (ch === '\\') { const [decoded, next] = decodeEscape(text, index + 1); cooked += decoded; index = next; continue; }
      cooked += ch; index += 1;
    }
    return [cooked, true];
  };
  while (index < text.length) {
    const ch = text[index];
    const next = text[index + 1];
    if (/\s/.test(ch)) { index += 1; continue; }
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', index);
      index = end < 0 ? text.length : end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    const start = index;
    if (ch === '\'' || ch === '"') {
      let value = '';
      index += 1;
      while (index < text.length && text[index] !== ch && text[index] !== '\n') {
        if (text[index] === '\\') { const [decoded, after] = decodeEscape(text, index + 1); value += decoded; index = after; continue; }
        value += text[index]; index += 1;
      }
      index += 1;
      tokens.push({ type: 'string', value, start });
      continue;
    }
    if (ch === '`') {
      index += 1;
      const [value, closed] = readQuasi();
      tokens.push({ type: 'template', value, start, complete: closed, open: !closed });
      if (!closed) templateStack.push(0);
      continue;
    }
    if (ch === '}' && templateStack.length && templateStack[templateStack.length - 1] === 0) {
      templateStack.pop();
      index += 1;
      const [, closed] = readQuasi(); // later quasis follow a substitution and are not path prefixes
      tokens.push({ type: 'other', value: '`', start, open: !closed });
      if (!closed) templateStack.push(0);
      continue;
    }
    if (ch === '/' && previousAllowsRegex()) {
      // Regular expression literal; a line break before the closing slash means it was not one.
      let cursor = index + 1;
      let inClass = false;
      let closed = false;
      while (cursor < text.length && text[cursor] !== '\n') {
        const c = text[cursor];
        if (c === '\\') { cursor += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { closed = true; break; }
        cursor += 1;
      }
      if (closed) {
        index = cursor + 1;
        while (index < text.length && IDENTIFIER_PART.test(text[index])) index += 1;
        tokens.push({ type: 'other', value: 'regex', start });
        continue;
      }
    }
    if (IDENTIFIER_START.test(ch) || ch === '\\') {
      while (index < text.length && (IDENTIFIER_PART.test(text[index]) || text[index] === '\\')) index += 1;
      tokens.push({ type: 'name', value: text.slice(start, index), start });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next ?? ''))) {
      index += 1;
      while (index < text.length && /[\w.]/.test(text[index])) index += 1;
      tokens.push({ type: 'other', value: 'number', start });
      continue;
    }
    if (ch === '{' && templateStack.length) templateStack[templateStack.length - 1] += 1;
    if (ch === '}' && templateStack.length) templateStack[templateStack.length - 1] -= 1;
    if (ch === '.' && next === '.' && text[index + 2] === '.') { index += 3; tokens.push({ type: 'punct', value: '...', start }); continue; }
    if (ch === '?' && next === '.' && !/[0-9]/.test(text[index + 2] ?? '')) { index += 2; tokens.push({ type: 'punct', value: '?.', start }); continue; }
    index += 1;
    tokens.push({ type: 'punct', value: ch, start });
  }
  return tokens;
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
 * substitutions contribute their static head only.
 */
export function extractPathLiterals(text) {
  const tokens = tokenize(text);
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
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
    literals.push({ value: token.value, line: lineOf(token.start), kind: moduleSpecifiers.has(i) ? 'module' : 'path' });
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

/** Baseline target form: a module entry without its `.js`/`.ts`/`.cjs`/`.mjs`/`.json` suffix. */
export const edgeTarget = (target) => target.replace(/(?:\.d)?\.(?:[cm]?[jt]s|json)$/, '');

const SOURCE_FILE = /\.(?:ts|js|cjs|mjs)$/;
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
        const target = resolveRelativeLiteral(rel, literal.value);
        if (!target) continue;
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
  const staleBaseline = [...baseline].filter((edge) => !edgesSeen.has(edge));
  return { violations, staleBaseline };
}
