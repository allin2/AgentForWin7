// Single source for the seven-module build graph and the dependency-direction rules that guard it.
// Consumers: scripts/verify_integration.mjs (selection, build closure, design guard) and its tests.
import { readdirSync, readFileSync } from 'fs';
import { dirname, join, relative, resolve, sep } from 'path';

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
 * Existing tests of lower modules that load the shell composition root. Frozen baseline: removing
 * an entry is welcome, adding one fails the guard (ledger G-09).
 */
export const REVERSE_TEST_DEPENDENCY_BASELINE = Object.freeze([
  'src/gateway/tests/a9-05-journeys.test.ts',
  'src/state/tests/a9-66-history-scope-and-keyset.test.ts',
  'src/state/tests/a9-66-history-search-async.test.ts',
  'src/state/tests/a9-66-provider-context-async.test.ts',
  'src/state/tests/a9-history-search.test.ts',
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

const SOURCE_FILE = /\.(?:ts|js|cjs|mjs)$/;
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.git']);
const RELATIVE_LITERAL = /(['"`])((?:\.\.\/)+[^'"`\n]*)\1/g;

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
 * Static scan of relative path literals that leave a module. Rules:
 * 1. `src/<m>/src/**` never references another module (packages compose only through the root).
 * 2. A reference to `src/<s>/dist` from module m requires s in m's build closure, otherwise
 *    `--module m` would test a stale or missing sibling build.
 * 3. A lower module referencing the composition root must be in the frozen baseline.
 * Limits: literals assembled at run time (path.join of single segments) are not seen.
 */
export function scanModuleDependencies(repositoryRoot, options = {}) {
  const fs = options.fs ?? { readdirSync, readFileSync };
  const dependencies = options.dependencies ?? MODULE_DEPENDENCIES;
  const baseline = new Set(options.baseline ?? REVERSE_TEST_DEPENDENCY_BASELINE);
  const modules = Object.keys(dependencies);
  const violations = [];
  const reverseSeen = new Set();
  for (const moduleName of modules) {
    const moduleRoot = join(repositoryRoot, 'src', moduleName);
    const closure = buildClosure([moduleName], dependencies);
    for (const file of listSourceFiles(moduleRoot, fs)) {
      const rel = relative(repositoryRoot, file).split(sep).join('/');
      const production = rel.startsWith(`src/${moduleName}/src/`);
      const text = fs.readFileSync(file, 'utf8');
      for (const match of text.matchAll(RELATIVE_LITERAL)) {
        const target = relative(repositoryRoot, resolve(dirname(file), match[2])).split(sep).join('/');
        const parts = target.split('/');
        if (parts[0] !== 'src' || !modules.includes(parts[1]) || parts[1] === moduleName) continue;
        const sibling = parts[1];
        const where = `${rel}:${text.slice(0, match.index).split('\n').length}`;
        if (production) {
          violations.push({ rule: 'production-isolation', where, target });
        } else if (parts[2] === 'dist' && !closure.has(sibling)) {
          violations.push({ rule: 'build-closure', where, target, detail: `${sibling} not in ${moduleName} closure` });
        }
        if (sibling === 'shell' && `src/${parts.slice(1, 3).join('/')}` === COMPOSITION_ROOT) {
          reverseSeen.add(rel);
          if (!baseline.has(rel)) violations.push({ rule: 'reverse-layer', where, target });
        }
      }
    }
  }
  const staleBaseline = [...baseline].filter((rel) => !reverseSeen.has(rel));
  return { violations, staleBaseline };
}
