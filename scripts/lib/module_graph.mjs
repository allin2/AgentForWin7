// Single source for the seven-module build graph and the dependency-direction rules that guard it.
// Consumers: scripts/verify_integration.mjs, scripts/release/build-a9-product-v3.mjs and their tests.
import { existsSync, readdirSync, readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join, posix, relative, resolve, sep } from 'path';
import { fileURLToPath } from 'url';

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

// Every literal is read from the AST of the TypeScript compiler that the packages already lock
// (~5.3.3, compile-time only): what is a regex, a comment, a template or a module specifier is the
// compiler's decision, never a second reading kept here.
const selfRepositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/**
 * The locked `typescript` module: `options.typescriptModule` when given, else the first installed copy
 * under `options.repositoryRoot` or this repository, else Node's own resolution from this file. Throws
 * `MODULE_GRAPH_TYPESCRIPT_MISSING` when there is none, so the guard never passes without a parser.
 */
function loadTypescript(options = {}) {
  if (options.typescriptModule) return options.typescriptModule;
  const require = createRequire(import.meta.url);
  const roots = new Set([options.repositoryRoot, selfRepositoryRoot].filter(Boolean).map((root) => resolve(root)));
  const candidates = [...roots].flatMap((root) => ['', ...new Set(['runner', ...MODULES].map((name) => join('src', name)))]
    .map((directory) => join(root, directory, 'node_modules', 'typescript')))
    .filter((directory) => existsSync(join(directory, 'package.json')));
  for (const candidate of [...candidates, 'typescript']) {
    try {
      return require(candidate);
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw Object.assign(new Error('MODULE_GRAPH_TYPESCRIPT_MISSING: typescript is not installed, so module dependencies '
    + 'cannot be checked; run `npm ci --prefix src/runner` first'), { code: 'MODULE_GRAPH_TYPESCRIPT_MISSING' });
}

function parseSource(ts, text, options) {
  const fileName = options.fileName ?? (options.typescript ? 'source.ts' : 'source.js');
  const jsx = /\.tsx$/i.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, text, {
    languageVersion: ts.ScriptTarget.Latest,
    // .mjs/.mts are modules without any import/export, so a top-level `await` is a keyword there.
    ...(/\.m[jt]s$/i.test(fileName) ? { setExternalModuleIndicator: (file) => { file.externalModuleIndicator = true; } } : {}),
  }, true, options.typescript ? jsx : ts.ScriptKind.JS);
}

const isWrapperNode = (ts, node) => ts.isParenthesizedExpression(node)
  || ts.isNonNullExpression(node)
  || ts.isAsExpression(node)
  || ts.isSatisfiesExpression(node)
  || ts.isTypeAssertionExpression(node);

const unwrapTransparent = (ts, node) => {
  let current = node;
  while (current && isWrapperNode(ts, current)) current = current.expression;
  return current;
};

const outerExpression = (ts, node) => {
  let current = node;
  while (current.parent && isWrapperNode(ts, current.parent) && current.parent.expression === current) {
    current = current.parent;
  }
  return current;
};

function staticPropertyName(ts, node) {
  const expr = unwrapTransparent(ts, node);
  if (expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr))) return expr.text;
  return null;
}

function isNamedIdentifier(ts, node, name) {
  const expr = unwrapTransparent(ts, node);
  return Boolean(expr && ts.isIdentifier(expr) && expr.text === name);
}

function isStringRawTag(ts, tag) {
  const expr = unwrapTransparent(ts, tag);
  if (!expr) return false;
  if (ts.isPropertyAccessExpression(expr)) {
    return isNamedIdentifier(ts, expr.expression, 'String') && expr.name.text === 'raw';
  }
  if (ts.isElementAccessExpression(expr)) {
    return isNamedIdentifier(ts, expr.expression, 'String') && staticPropertyName(ts, expr.argumentExpression) === 'raw';
  }
  return false;
}

/** Specifier classification for AST literals, plus boolean wrapper `isModuleSpecifier`. */
function classifyModuleSpecifier(ts, node) {
  const { parent } = node;
  if (ts.isImportDeclaration(parent)) {
    if (parent.moduleSpecifier !== node) return null;
    return { tsSyntax: true, typeOnly: Boolean(parent.importClause?.isTypeOnly), dynamicImport: false, staticImportExport: true };
  }
  if (ts.isExportDeclaration(parent)) {
    if (parent.moduleSpecifier !== node) return null;
    return { tsSyntax: true, typeOnly: Boolean(parent.isTypeOnly), dynamicImport: false, staticImportExport: true };
  }
  if (ts.isExternalModuleReference(parent)) {
    return parent.expression === node
      ? { tsSyntax: true, typeOnly: false, dynamicImport: false, staticImportExport: false }
      : null;
  }
  if (ts.isLiteralTypeNode(parent)) {
    return ts.isImportTypeNode(parent.parent) && parent.parent.argument === parent
      ? { tsSyntax: true, typeOnly: true, dynamicImport: false, staticImportExport: false }
      : null;
  }
  // Transparent wrappers (parens, `as`, `satisfies`, `<T>`, `!`) and `String.raw` templates keep the runtime specifier.
  let inner = ts.isTemplateExpression(parent) ? parent : node;
  for (;;) {
    inner = outerExpression(ts, inner);
    if (ts.isTaggedTemplateExpression(inner.parent) && inner.parent.template === inner) {
      if (!isStringRawTag(ts, inner.parent.tag)) return null;
      inner = inner.parent;
      continue;
    }
    break;
  }
  const argument = outerExpression(ts, inner);
  const call = argument.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== argument) return null;
  const callee = unwrapTransparent(ts, call.expression);
  if (!callee) return null;
  const isRequire = (expression) => {
    const base = unwrapTransparent(ts, expression);
    if (!base) return false;
    if (ts.isIdentifier(base) && base.text === 'require') return true;
    if (ts.isPropertyAccessExpression(base)) return isNamedIdentifier(ts, base.expression, 'module') && base.name.text === 'require';
    if (ts.isElementAccessExpression(base)) {
      return isNamedIdentifier(ts, base.expression, 'module') && staticPropertyName(ts, base.argumentExpression) === 'require';
    }
    return false;
  };
  const isResolve = (expression) => {
    const base = unwrapTransparent(ts, expression);
    if (!base) return false;
    if (ts.isPropertyAccessExpression(base)) return isRequire(base.expression) && base.name.text === 'resolve';
    if (ts.isElementAccessExpression(base)) return isRequire(base.expression) && staticPropertyName(ts, base.argumentExpression) === 'resolve';
    return false;
  };
  if (callee.kind === ts.SyntaxKind.ImportKeyword) {
    return { tsSyntax: true, typeOnly: false, dynamicImport: true, staticImportExport: false };
  }
  if (isRequire(callee) || isResolve(callee)) {
    return { tsSyntax: false, typeOnly: false, dynamicImport: false, staticImportExport: false };
  }
  return null;
}

const isModuleSpecifier = (ts, node) => Boolean(classifyModuleSpecifier(ts, node));

/** Reported lines count LF, CRLF and lone CR, as editors do; U+2028/U+2029 end comments but not lines. */
function lineCounter(text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) lineStarts.push(i + 1);
  }
  return (offset) => {
    let low = 0; let high = lineStarts.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (lineStarts[mid] <= offset) low = mid; else high = mid - 1; }
    return low + 1;
  };
}

function literalsOf(ts, sourceFile, literalMeta = null) {
  const lineOf = lineCounter(sourceFile.text);
  const literals = [];
  // An explicit stack: a long concatenation nests thousands of levels deep.
  const pending = [sourceFile];
  while (pending.length) {
    const node = pending.pop();
    const children = [];
    ts.forEachChild(node, (child) => { children.push(child); });
    pending.push(...children.reverse());
    const head = ts.isTemplateHead(node);
    if (!head && !ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) continue;
    const value = node.text ?? node.rawText ?? '';
    const specInfo = classifyModuleSpecifier(ts, node);
    const literal = { value, line: lineOf(node.getStart(sourceFile)), kind: specInfo ? 'module' : 'path' };
    const template = head ? node.parent : node;
    // A tag such as String.raw receives the raw quasi; String.raw returns raw directly (without cooked CRLF/escape folding).
    if (ts.isTaggedTemplateExpression(template.parent) && template.parent.template === template && node.rawText !== undefined) {
      const raw = node.rawText.replace(/\r\n?/g, '\n');
      if (raw !== value) literal.raw = raw;
      if (literalMeta?.rawOnlyLiterals && isStringRawTag(ts, template.parent.tag)) {
        literalMeta.rawOnlyLiterals.add(literal);
      }
    }
    if (specInfo && literalMeta?.specifiers) literalMeta.specifiers.set(literal, specInfo);
    literals.push(literal);
  }
  return literals;
}

// Octal escapes and numbers are legal sloppy-mode JavaScript and change no other token.
const OCTAL_DIAGNOSTICS = new Set([1121, 1487, 1488, 1489]);

/**
 * First place where the compiler may read other tokens than the engine runs, or null: a syntax error
 * (recovery may skip tokens, and JavaScript the engine accepts may be an error here), or `a <!--b`,
 * which the compiler compares and a script comments out (Annex B). Such a file fails the guard.
 */
function unreadableAt(ts, sourceFile, typescript) {
  const error = sourceFile.parseDiagnostics.find(({ code }) => !OCTAL_DIAGNOSTICS.has(code));
  if (error) return { offset: error.start, target: `TS${error.code}` };
  if (typescript) return null; // the compiler emits `a < !--b`
  for (let at = sourceFile.text.indexOf('<!--'); at >= 0; at = sourceFile.text.indexOf('<!--', at + 4)) {
    let node = sourceFile;
    for (let child = node; child; child = ts.forEachChild(node, (c) => (c.getStart(sourceFile) <= at && at < c.end ? c : undefined))) node = child;
    if (node.kind === ts.SyntaxKind.LessThanToken) return { offset: at, target: '<!--' };
  }
  return null;
}

/**
 * Path literals of one source file, in source order. `kind: 'module'` marks the specifier of
 * `import ... from`, `import '...'`, `export ... from`, `import x = require(...)`, `import(...)`,
 * `require(...)` or `require.resolve(...)`; every other string or template head is `kind: 'path'`
 * (for example `path.join(__dirname, '../../state/dist')`). A template literal with substitutions
 * contributes its static head only; a tagged one also carries `raw` when its raw text differs.
 * `options.typescript` selects TypeScript syntax, otherwise JavaScript; `options.fileName` refines it.
 */
export function extractPathLiterals(text, options = {}) {
  const ts = loadTypescript(options);
  return literalsOf(ts, parseSource(ts, text, options));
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

// Every suffix tsc compiles under the packages' `include: ["src/**/*"]` (.ts/.tsx/.mts/.cts and their
// .d.* forms) plus the JavaScript that Node, Jest helpers and the composition root load.
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.git']);

function listSourceFiles(directory, fs) {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SOURCE_FILE.test(entry.name)) files.push(full);
    }
  };
  walk(directory);
  return files.sort();
}

const CJS_CONDITIONS = new Set(['node', 'node-addons', 'require', 'default']);
// Node and Jest never match the bundler-only `module` condition.
const ESM_CONDITIONS = new Set(['node', 'node-addons', 'import', 'default']);
const TS_CJS_CONDITIONS = new Set(['types', 'node', 'require', 'default']);
const TS_ESM_CONDITIONS = new Set(['types', 'node', 'import', 'default']);

const isValidExportsTarget = (value) => typeof value === 'string' && value.startsWith('./')
  && !value.slice(2).split(/[\\/]/).some((seg) => seg === '.' || seg === '..' || seg.toLowerCase() === 'node_modules');

// Iterative Node PACKAGE_TARGET_RESOLVE per condition set: declaration order, explicit null blocks enclosing object,
// unmatched inner condition backtracks, array fallback advances on null/undefined/invalid target. An exhausted array
// blocks the enclosing object as null does, unless every item was merely unmatched; an empty one always blocks.
function resolveConditionValue(root, conditions) {
  const stack = [];
  const visiting = new Set();
  const enter = (value) => {
    if (typeof value === 'string') return { done: true, value };
    // Node rejects every other non-object target, so it blocks like null instead of falling through.
    if (!value || typeof value !== 'object') return { done: true, value: null };
    if (visiting.has(value)) return { done: true, value: undefined };
    visiting.add(value);
    if (Array.isArray(value)) stack.push({ kind: 'array', ref: value, items: value, idx: 0, blocked: value.length === 0 });
    else stack.push({ kind: 'object', ref: value, entries: Object.entries(value), idx: 0 });
    return { done: false };
  };
  let pending = enter(root);
  for (;;) {
    if (pending.done) {
      const resolved = pending.value;
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.kind === 'object') {
          if (resolved !== undefined) {
            visiting.delete(top.ref);
            stack.pop();
            continue;
          }
          pending = null;
          break;
        }
        if (isValidExportsTarget(resolved)) {
          visiting.delete(top.ref);
          stack.pop();
          continue;
        }
        if (resolved !== undefined) top.blocked = true;
        pending = null;
        break;
      }
      if (pending !== null) return resolved;
    }
    const top = stack[stack.length - 1];
    if (top.kind === 'object') {
      while (top.idx < top.entries.length && !conditions.has(top.entries[top.idx][0])) top.idx += 1;
      if (top.idx < top.entries.length) {
        const child = top.entries[top.idx][1];
        top.idx += 1;
        pending = enter(child);
      } else {
        visiting.delete(top.ref);
        stack.pop();
        pending = { done: true, value: undefined };
      }
    } else if (top.idx < top.items.length) {
      const child = top.items[top.idx];
      top.idx += 1;
      pending = enter(child);
    } else {
      const out = top.blocked ? null : undefined;
      visiting.delete(top.ref);
      stack.pop();
      pending = { done: true, value: out };
    }
  }
}

function collectConditionTargets(value, conditionSets) {
  const seen = new Set();
  for (const conditions of conditionSets) {
    const resolved = resolveConditionValue(value, conditions);
    if (isValidExportsTarget(resolved)) seen.add(resolved);
  }
  return [...seen];
}

function resolveExportsTargets(exportsField, subpath, conditionSets) {
  if (!exportsField) return [];
  const key = subpath ? `./${subpath}` : '.';
  const isSubpathMap = typeof exportsField === 'object' && !Array.isArray(exportsField)
    && Object.keys(exportsField).some((entry) => entry === '.' || entry.startsWith('./'));
  if (!isSubpathMap) return subpath ? [] : collectConditionTargets(exportsField, conditionSets);
  const entries = Object.entries(exportsField);
  const exact = entries.find(([pattern]) => pattern === key);
  if (exact) return collectConditionTargets(exact[1], conditionSets);
  const wildcard = entries
    .filter(([pattern]) => pattern.startsWith('./') && pattern.includes('*') && pattern.indexOf('*') === pattern.lastIndexOf('*'))
    .map(([pattern, target]) => {
      const star = pattern.indexOf('*');
      return { prefix: pattern.slice(0, star), suffix: pattern.slice(star + 1), target };
    })
    // Node pattern match requires at least one captured character (> prefix.length + suffix.length).
    .filter(({ prefix, suffix }) => key.length > prefix.length + suffix.length
      && key.startsWith(prefix) && key.endsWith(suffix))
    .sort((a, b) => b.prefix.length - a.prefix.length || b.suffix.length - a.suffix.length)[0];
  if (!wildcard) return [];
  const matched = key.slice(wildcard.prefix.length, key.length - wildcard.suffix.length);
  return collectConditionTargets(wildcard.target, conditionSets)
    .map((target) => target.replace(/\*/g, () => matched));
}

function readWorkspacePackages(repositoryRoot, modules, fs, packageNames) {
  const packages = new Map();
  const byModule = new Map();
  const register = (name, moduleName, manifest = null) => {
    if (typeof name !== 'string' || !name) return;
    const record = { name, moduleName, manifest };
    packages.set(name.toLowerCase(), record);
    if (manifest || !byModule.has(moduleName)) byModule.set(moduleName, record);
  };
  for (const moduleName of modules) register(`@win7-agent/${moduleName}`, moduleName, null);
  for (const moduleName of modules) {
    const moduleRoot = join(repositoryRoot, 'src', moduleName);
    const manifestEntry = fs.readdirSync(moduleRoot, { withFileTypes: true })
      .find((entry) => !entry.isDirectory() && entry.name.toLowerCase() === 'package.json');
    if (!manifestEntry) continue;
    const manifest = JSON.parse(fs.readFileSync(join(moduleRoot, manifestEntry.name), 'utf8'));
    register(manifest.name || `@win7-agent/${moduleName}`, moduleName, manifest);
  }
  if (packageNames) {
    for (const [name, moduleName] of Object.entries(packageNames)) register(name, moduleName, null);
  }
  return { byName: packages, byModule };
}

function normalizeRelativeToBase(base, subpath) {
  const target = posix.normalize(posix.join(base, subpath)).replace(/\/+$/, '');
  return target.startsWith('../') ? null : target;
}

function directoryEntryFields(manifest) {
  const fields = [manifest?.main, manifest?.types, manifest?.typings]
    .filter((entry) => typeof entry === 'string' && entry);
  return fields.length ? fields : ['index.js'];
}

function exportsConditionSetsFor(fileRel, typescript, specInfo) {
  const { tsSyntax = false, typeOnly = false, dynamicImport = false, staticImportExport = false } = specInfo ?? {};
  // `require()`, `require.resolve()` and `import x = require()` resolve as CJS in every file, `.mjs`/`.mts` included.
  const importSyntax = dynamicImport || staticImportExport || typeOnly;
  const isEsm = importSyntax && (dynamicImport || /\.m[jt]s$/i.test(fileRel) || !typescript);
  const tsConditions = isEsm ? TS_ESM_CONDITIONS : TS_CJS_CONDITIONS;
  if (typeOnly) return [tsConditions];
  // Under `module: commonjs` (every package here, ts-jest too) tsc emits `import()` and `.mts` imports as `require()`.
  const runtime = isEsm ? [ESM_CONDITIONS, ...(typescript ? [CJS_CONDITIONS] : [])] : [CJS_CONDITIONS];
  return typescript && tsSyntax ? [...runtime, tsConditions] : runtime;
}

function resolvePackageSubpath(pkg, subpath, { includeNodeModulesBase = true, conditionSets = [CJS_CONDITIONS], isTypeContext = false } = {}) {
  const { name, moduleName, manifest } = pkg;
  const results = [];
  const addTarget = (relTarget) => {
    const clean = relTarget.replace(/\\/g, '/').replace(/^\.\//, '');
    const fromSrc = normalizeRelativeToBase(posix.join('src', moduleName), clean);
    if (fromSrc) results.push(fromSrc);
    if (includeNodeModulesBase) {
      const fromLink = normalizeRelativeToBase(posix.join('node_modules', name), clean);
      if (fromLink) results.push(fromLink);
    }
  };
  // Top-level `exports: null` or omitted `exports` means Node resolves `main` and file subpaths normally.
  if (manifest?.exports != null) {
    for (const target of resolveExportsTargets(manifest.exports, subpath, conditionSets)) addTarget(target);
    if (!subpath && isTypeContext) {
      for (const typeEntry of [manifest?.types, manifest?.typings]) {
        if (typeof typeEntry === 'string' && typeEntry) addTarget(typeEntry);
      }
    }
  } else if (!subpath) {
    const entryFields = [manifest?.main, manifest?.module, manifest?.types, manifest?.typings]
      .filter((entry) => typeof entry === 'string' && entry);
    for (const entry of (entryFields.length ? entryFields : ['index.js'])) addTarget(entry);
  } else {
    addTarget(subpath);
  }
  return results;
}

function matchWorkspacePackageName(spec, packages) {
  const normalized = spec.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const lower = normalized.toLowerCase();
  for (const [pkgLower, pkg] of packages.byName) {
    if (lower !== pkgLower && !lower.startsWith(`${pkgLower}/`)) continue;
    return { pkg, subpath: lower === pkgLower ? '' : normalized.slice(pkgLower.length + 1) };
  }
  return null;
}

function resolveWorkspacePackage(spec, packages, options) {
  const match = matchWorkspacePackageName(spec, packages);
  return match ? resolvePackageSubpath(match.pkg, match.subpath, options) : [];
}

function matchTrailingWorkspacePackage(stack, packages) {
  if (stack.length >= 2 && stack[stack.length - 2].toLowerCase() === 'node_modules') {
    const pkg = packages.byName.get(stack[stack.length - 1].toLowerCase());
    if (pkg) return pkg;
  }
  if (stack.length >= 3 && stack[stack.length - 3].toLowerCase() === 'node_modules' && stack[stack.length - 2].startsWith('@')) {
    const pkg = packages.byName.get(`${stack[stack.length - 2]}/${stack[stack.length - 1]}`.toLowerCase());
    if (pkg) return pkg;
  }
  return null;
}

function resolveRelativeTargets(fileRel, value, packages) {
  const spec = value.replace(/\\/g, '/');
  if (!/^\.\.?(?:\/|$)/.test(spec)) return [];
  const start = posix.dirname(fileRel).split('/').filter((segment) => segment && segment !== '.');
  const incoming = spec.split('/');
  const out = [];
  const walk = (stack, segments, index) => {
    const current = [...stack];
    for (let i = index; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (current.length === 0) return;
        current.pop();
        continue;
      }
      current.push(seg);
      // Explicit relative paths follow the filesystem link to `src/<module>`, never `exports`.
      const pkg = matchTrailingWorkspacePackage(current, packages);
      if (pkg) walk(['src', pkg.moduleName], segments, i + 1);
    }
    if (current.length) out.push(current.join('/'));
  };
  walk(start, incoming, 0);
  return out;
}

function expandDirectoryTarget(target, moduleByLower, packages) {
  const parts = target.split('/');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'src') return [target];
  const sibling = moduleByLower.get(parts[1].toLowerCase());
  if (!sibling) return [target];
  const pkg = packages.byModule.get(sibling);
  if (!pkg?.manifest) return [target];
  const expanded = [target];
  for (const entry of directoryEntryFields(pkg.manifest)) {
    const clean = entry.replace(/\\/g, '/').replace(/^\.\//, '');
    const resolved = normalizeRelativeToBase(posix.join('src', sibling), clean);
    if (resolved) expanded.push(resolved);
  }
  return expanded;
}

const TS_COMPILER_EXTENSIONS = new Set(['.ts', '.tsx', '.d.ts', '.mts', '.d.mts', '.cts', '.d.cts']);
const JS_COMPILER_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs']);

function createTsResolver(repositoryRoot, packages, modules, fs, ts) {
  const repoAbs = resolve(repositoryRoot);
  const repoPosix = repoAbs.split(sep).join('/').replace(/\/+$/, '');
  const repoPosixLower = repoPosix.toLowerCase();
  const dirCache = new Map();
  const readDirMap = (absDir) => {
    const key = absDir;
    if (dirCache.has(key)) return dirCache.get(key);
    let entries = null;
    try {
      const list = fs.readdirSync(absDir, { withFileTypes: true });
      const byLower = new Map();
      for (const entry of list) {
        byLower.set(entry.name.toLowerCase(), { name: entry.name, isDir: entry.isDirectory() });
      }
      entries = byLower;
    } catch {
      entries = null;
    }
    dirCache.set(key, entries);
    return entries;
  };
  const scopePrefixes = new Set([...packages.byName.keys()]
    .filter((name) => name.startsWith('@') && name.includes('/'))
    .map((name) => name.slice(0, name.indexOf('/'))));

  const mapVirtual = (rawPath) => {
    const norm = posix.normalize(rawPath.replace(/\\/g, '/')).replace(/\/+$/, '');
    const normLower = norm.toLowerCase();
    if (normLower !== repoPosixLower && !normLower.startsWith(`${repoPosixLower}/`)) return null;
    const rel = normLower === repoPosixLower ? '' : norm.slice(repoPosix.length + 1);
    const segs = rel ? rel.split('/') : [];
    for (let i = 0; i < segs.length; i++) {
      if (segs[i].toLowerCase() !== 'node_modules') continue;
      if (i + 1 < segs.length) {
        const one = segs[i + 1].toLowerCase();
        if (one.startsWith('@') && i + 2 < segs.length) {
          const pkg = packages.byName.get(`${one}/${segs[i + 2].toLowerCase()}`);
          if (pkg) {
            return { virtual: false, prefixSegs: segs.slice(0, i), relSegs: ['src', pkg.moduleName, ...segs.slice(i + 3)] };
          }
        } else {
          const pkg = packages.byName.get(one);
          if (pkg) {
            return { virtual: false, prefixSegs: segs.slice(0, i), relSegs: ['src', pkg.moduleName, ...segs.slice(i + 2)] };
          }
        }
        if (i + 2 === segs.length && one.startsWith('@') && scopePrefixes.has(one)) {
          return { virtual: true, prefixSegs: segs.slice(0, i) };
        }
      } else {
        return { virtual: true, prefixSegs: segs.slice(0, i) };
      }
    }
    return { virtual: false, prefixSegs: null, relSegs: segs };
  };

  const walkSegs = (segs, wantDir) => {
    if (segs.length === 0) return wantDir === false ? null : repoAbs;
    let cur = repoAbs;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (!seg || seg === '.') continue;
      const entries = readDirMap(cur);
      const hit = entries?.get(seg.toLowerCase());
      if (!hit) return null;
      const isLast = i === segs.length - 1;
      if (!isLast && !hit.isDir) return null;
      if (isLast && wantDir !== null && hit.isDir !== wantDir) return null;
      cur = join(cur, hit.name);
    }
    return cur;
  };

  const resolveFs = (rawPath, wantDir) => {
    const mapped = mapVirtual(rawPath);
    if (!mapped) return null;
    if (mapped.virtual) {
      if (wantDir === false) return null;
      const prefixDisk = walkSegs(mapped.prefixSegs, true);
      return prefixDisk ? rawPath : null;
    }
    return walkSegs(mapped.relSegs, wantDir);
  };

  const host = {
    useCaseSensitiveFileNames: () => false,
    fileExists: (f) => Boolean(resolveFs(f, false)),
    directoryExists: (d) => Boolean(resolveFs(d, true)),
    readFile: (f) => {
      const disk = resolveFs(f, false);
      if (!disk) return undefined;
      try { return fs.readFileSync(disk, 'utf8'); } catch { return undefined; }
    },
    realpath: (p) => {
      const mapped = mapVirtual(p);
      if (!mapped || mapped.virtual) return p;
      const disk = walkSegs(mapped.relSegs, null);
      if (disk) return disk;
      return mapped.relSegs.length ? join(repoAbs, ...mapped.relSegs) : repoAbs;
    },
    getDirectories: () => [],
  };

  const fallbackOptions = { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10, resolveJsonModule: true };
  const moduleStates = new Map();
  const canonicalName = (f) => f.replace(/\\/g, '/').toLowerCase();
  for (const moduleName of modules) {
    let compilerOptions = fallbackOptions;
    const tsconfigDisk = resolveFs(join(repoAbs, 'src', moduleName, 'tsconfig.json'), false);
    if (tsconfigDisk) {
      try {
        const parsed = ts.readConfigFile(tsconfigDisk, () => fs.readFileSync(tsconfigDisk, 'utf8'));
        if (!parsed.error && parsed.config) {
          const converted = ts.convertCompilerOptionsFromJson(parsed.config.compilerOptions ?? {}, join(repoAbs, 'src', moduleName));
          if (!converted.errors?.length) compilerOptions = converted.options;
        }
      } catch {
        compilerOptions = fallbackOptions;
      }
    }
    const cache = ts.createModuleResolutionCache(repoAbs, canonicalName, compilerOptions);
    moduleStates.set(moduleName, { compilerOptions, cache });
  }

  const isExtensionLoaded = (ext, options) => TS_COMPILER_EXTENSIONS.has(ext)
    || (Boolean(options.resolveJsonModule) && ext === '.json')
    || (Boolean(options.allowJs) && JS_COMPILER_EXTENSIONS.has(ext));

  return (moduleName, fileRel, spec) => {
    const state = moduleStates.get(moduleName);
    if (!state) return null;
    const containing = join(repoAbs, fileRel);
    const { resolvedModule } = ts.resolveModuleName(spec, containing, state.compilerOptions, host, state.cache);
    if (!resolvedModule || !isExtensionLoaded(resolvedModule.extension, state.compilerOptions)) return null;
    const mapped = mapVirtual(resolvedModule.resolvedFileName);
    if (mapped && !mapped.virtual && mapped.relSegs.length) return mapped.relSegs.join('/');
    return null;
  };
}

function targetsOfLiteral(rel, moduleName, literal, packages, moduleByLower, options = {}) {
  const { rawOnly = false, typescript = false, specInfo = null, resolveTsTarget = null } = options;
  const targets = new Set();
  const conditionSets = exportsConditionSetsFor(rel, typescript, specInfo);
  const candidates = rawOnly ? [literal.raw ?? literal.value] : [literal.value, literal.raw];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const normSpec = raw.replace(/\\/g, '/');
    const isRel = /^\.\.?(?:\/|$)/.test(normSpec);
    if (isRel) {
      for (const target of resolveRelativeTargets(rel, raw, packages)) {
        if (literal.kind === 'module') {
          for (const expanded of expandDirectoryTarget(target, moduleByLower, packages)) targets.add(expanded);
        } else {
          targets.add(target);
        }
      }
    } else if (literal.kind === 'module') {
      for (const aliased of resolveWorkspacePackage(raw, packages, { conditionSets, isTypeContext: Boolean(typescript && specInfo?.tsSyntax) })) {
        targets.add(aliased);
      }
    }
    if (typescript && specInfo?.tsSyntax && resolveTsTarget && (isRel || matchWorkspacePackageName(normSpec, packages))) {
      const tsTarget = resolveTsTarget(moduleName, rel, normSpec);
      if (tsTarget) targets.add(tsTarget);
    }
  }
  return targets;
}

/**
 * Static scan of relative path literals and workspace package specifiers that leave a module
 * (see extractPathLiterals). Rules:
 * 1. `src/<m>/src/**` never references another module (packages compose only through the root).
 * 2. A reference to `src/<s>/dist` from module m requires s in m's build closure, otherwise
 *    `--module m` would test a stale or missing sibling build.
 * 3. Only Shell may reference the composition root.
 * 4. A file the compiler cannot read unambiguously is reported (`unreadable-source`, see unreadableAt).
 * Directory checks are case-insensitive for Windows/macOS compatibility; `.ts`/`.tsx`/`.mts`/`.cts`
 * sources are parsed as TypeScript, the others as JavaScript.
 * Limits: paths assembled at run time (path.join of single segments, substitutions) are not seen.
 * Throws `MODULE_GRAPH_TYPESCRIPT_MISSING` when no installed typescript is found (see loadTypescript).
 */
export function scanModuleDependencies(repositoryRoot, options = {}) {
  const fs = options.fs ?? { readdirSync, readFileSync };
  const ts = loadTypescript({ repositoryRoot, ...options });
  const dependencies = options.dependencies ?? MODULE_DEPENDENCIES;
  const modules = Object.keys(dependencies);
  const moduleByLower = new Map(modules.map((name) => [name.toLowerCase(), name]));
  const packages = readWorkspacePackages(repositoryRoot, modules, fs, options.packageNames);
  const resolveTsTarget = createTsResolver(repositoryRoot, packages, modules, fs, ts);
  const compositionRootLower = COMPOSITION_ROOT.toLowerCase();
  const violations = [];
  for (const moduleName of modules) {
    const moduleRoot = join(repositoryRoot, 'src', moduleName);
    const closure = buildClosure([moduleName], dependencies);
    for (const file of listSourceFiles(moduleRoot, fs)) {
      const rel = relative(repositoryRoot, file).split(sep).join('/');
      const production = rel.toLowerCase().startsWith(`src/${moduleName.toLowerCase()}/src/`);
      const typescript = /\.(?:[cm]?ts|tsx)$/.test(file);
      const sourceFile = parseSource(ts, fs.readFileSync(file, 'utf8'), { typescript, fileName: file });
      const unreadable = unreadableAt(ts, sourceFile, typescript);
      if (unreadable) {
        const where = `${rel}:${lineCounter(sourceFile.text)(unreadable.offset)}`;
        violations.push({ rule: 'unreadable-source', where, target: unreadable.target, kind: 'syntax' });
      }
      const literalMeta = { rawOnlyLiterals: new WeakSet(), specifiers: new WeakMap() };
      for (const literal of literalsOf(ts, sourceFile, literalMeta)) {
        const targets = targetsOfLiteral(rel, moduleName, literal, packages, moduleByLower, {
          rawOnly: literalMeta.rawOnlyLiterals.has(literal),
          typescript,
          specInfo: literalMeta.specifiers.get(literal) ?? null,
          resolveTsTarget,
        });
        for (const target of targets) {
          const parts = target.split('/');
          const lowerParts = parts.map((segment) => segment.toLowerCase());
          const sibling = lowerParts[0] === 'src' ? moduleByLower.get(lowerParts[1]) : undefined;
          if (!sibling || sibling === moduleName) continue;
          const where = `${rel}:${literal.line}`;
          const finding = { where, target, kind: literal.kind };
          if (production) {
            violations.push({ rule: 'production-isolation', ...finding });
          } else if (lowerParts[2] === 'dist' && !closure.has(sibling)) {
            violations.push({ rule: 'build-closure', ...finding, detail: `${sibling} not in ${moduleName} closure` });
          }
          if (lowerParts.slice(0, 3).join('/') === compositionRootLower) {
            violations.push({ rule: 'reverse-layer', ...finding });
          }
        }
      }
    }
  }
  return { violations };
}
