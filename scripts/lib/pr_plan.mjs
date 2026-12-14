import { isDeepStrictEqual } from 'node:util';
import { MODULES, BUILD_ORDER, buildClosure } from './module_graph.mjs';
import { pathsOf, checkArgs } from './pr_git.mjs';

export const yieldTest = 'tests/unit/a9-19-baseline-yield.test.ts';
export const batchTest = 'tests/product/a9-batch2-contract.test.ts';
const driver = 'src/shell/tests/product/a9-batch2-driver-entry.cjs';
const batch = new Set(['src/shell/' + batchTest, driver, 'release/win7-product-v3/a9-batch2-fixtures.cjs']);
export function aliasOnly(original, current) {
  try {
    const previous = JSON.parse(original);
    if (Object.hasOwn(previous.scripts, 'verify:pr')) return false;
    previous.scripts['verify:pr'] = 'node scripts/verify_pr.mjs';
    return isDeepStrictEqual(previous, JSON.parse(current));
  } catch { return false; }
}

// Join only whole literal fragments. A consumer of 'docs/tasks/X.md' and
// 'README.md' elsewhere in the same file need not read 'docs/tasks/README.md'.
// Directory variables and filename tables can be in different statements.
function matchesFragments(path, literals) {
  const parts = path.split('/');
  const starts = new Set([0]);
  for (const start of starts) {
    for (let end = start + 1; end <= parts.length; end++) {
      if (!literals.has(parts.slice(start, end).join('/'))) continue;
      if (end === parts.length) return true;
      starts.add(end);
    }
  }
  return false;
}

export function documentConsumers(paths, sources) {
  const consumers = new Map(paths.map(path => [path, new Set()]));
  for (const [file, text] of sources) {
    if (!text.includes('docs')) continue;
    const literals = new Set(text.split(/['"\x60]/).map(value => value.replace(/\\+/g, '/')
      .replace(/^.*\/docs(?=\/|$)/, 'docs').replace(/^(?:\.{1,2}\/)+|^\/|\/$/g, '')));
    const owner = file.startsWith('scripts/release/') ? 'release' : file.split('/')[1];
    for (const [path, hits] of consumers) {
      if (text.includes(path) || matchesFragments(path, literals)) hits.add(owner);
    }
  }
  return consumers;
}

export function plan(snapshot, { alias = false, consumers = new Map(), ordinary = () => false } = {}) {
  const changes = Object.values(snapshot.sources).flat();
  const paths = pathsOf(changes);
  const commands = [], gaps = [], triggers = new Map(), testModules = new Set(), sources = new Set();
  const files = [];
  const mark = (path, ...checks) => {
    for (const key of checks) {
      if (!triggers.has(key)) triggers.set(key, new Set());
      triggers.get(key).add(path);
    }
  };
  const has = key => triggers.has(key);
  const wide = path => mark(path, 'tools', 'full', 'all', 'audit', 'context', 'release');
  let targeted = true;
  for (const path of paths) {
    const rows = changes.filter(row => row.paths.includes(path));
    const modulePath = path.match(/^src\/([^/]+)\/(.+)$/);
    const [, name, sub] = modulePath ?? [];
    if (batch.has(path)) mark(path, 'batch');
    const readers = consumers.get(path) ?? new Set();
    for (const reader of readers) {
      if (reader === 'release') mark(path, 'tools', 'release');
      else if (MODULES.includes(reader)) {
        mark(path, 'test');
        testModules.add(reader);
        targeted = false;
      } else {
        wide(path);
        gaps.push({ path, reason: 'UNKNOWN_DOCUMENT_CONSUMER' });
      }
    }
    if (rows.some(row => row.status === 'T') || /^(?:native|scripts\/(?:win7-dev|mvp_acceptance)|validation)\//.test(path)
      || (modulePath && !MODULES.includes(name))) {
      wide(path);
      gaps.push({ path, reason: 'SPECIALIST_VALIDATION_REQUIRED' });
    } else if (path === 'package.json' && alias || /^scripts\/(?:(?:test_)?(?:check_docs|verify_pr)|lib\/(?:adr_sections|pr_git|pr_plan))\.mjs$/.test(path)) {
      mark(path, 'tools');
    } else if (/^(?:AGENTS\.md|CLAUDE\.md|docs\/WIN7_CONSTRAINTS\.md|scripts\/(?:test_)?context_project\.mjs)$/.test(path)) {
      mark(path, 'tools', 'context');
    } else if (/^scripts\/(?:(?:test_)?audit_tool_tokens|lib\/token_estimate)\.mjs$/.test(path)) {
      mark(path, 'tools', 'audit');
      if (path.endsWith('token_estimate.mjs')) mark(path, 'context');
    } else if (/^scripts\/(?:(?:test_)?verify_project|lib\/verify_process)\.mjs$/.test(path)) {
      mark(path, 'tools', 'full', 'all', 'release');
    } else if (/^scripts\/(?:(?:(?:test_)?verify_integration|test_security_guards|test_module_graph|lib\/security_guards)\.mjs|lib\/run_jest_electron_node\.cjs)$/.test(path)) {
      mark(path, 'tools', 'all');
      if (path === 'scripts/verify_integration.mjs') mark(path, 'full');
    } else if (/^(?:scripts\/lib\/module_graph\.mjs$|(?:scripts\/)?release\/|src\/shell\/(?:office-lite|scripts)\/|\.github\/workflows\/)/.test(path)
      || /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|[^/]+\.lock|pnpm-lock\.yaml|\.nvmrc|\.gitignore|\.gitattributes|\.npmrc|tsconfig[^/]*\.json|jest\.[^/]+)$/.test(path)) {
      wide(path);
    } else if (path.startsWith('docs/')) {
      if (path.startsWith('docs/acceptance/')) mark(path, 'tools', 'release');
      else if (!readers.size && (rows.some(r => /^[DR]/.test(r.status))
        || (!/\.md$/i.test(path) && path !== 'docs/status/latest-validation.json'))) wide(path);
    } else if (sub?.startsWith('src/') || path.startsWith('src/shell/product/')) {
      sources.add(name);
      mark(path, 'source');
      if (name === 'workspace') mark(path, 'yield');
      if (name === 'core' || /^src\/shell\/product\/(?:a9-agent-runtime|a9-office-workflow)\.js$/.test(path)) mark(path, 'audit');
      if (path === 'src/core/src/token-estimator.ts') mark(path, 'context');
    } else if (sub?.startsWith('tests/')) {
      testModules.add(name);
      mark(path, 'test');
      if (path === driver) mark(path, 'release', 'tools');
      if (path === 'src/workspace/' + yieldTest) mark(path, 'yield');
      if (rows.every(r => /^[AM]$/.test(r.status)) && /^tests\/[\p{L}\p{N}_./-]+\.test\.ts$/u.test(sub)
        && ordinary(path)) files.push(sub);
      else targeted = false;
    } else if (!/\.(?:md|png|jpe?g|gif|svg|webp)$/i.test(path)) {
      wide(path);
      gaps.push({ path, reason: 'UNCLASSIFIED_CHANGE' });
    }
  }

  const selected = MODULES.filter(m => has('all') || testModules.has(m)
    || [...buildClosure([m])].some(producer => sources.has(producer)));
  const focus = targeted && !sources.size && selected.length === 1 && Buffer.byteLength(files.join(' ')) < 6000 ? files : [];
  const hit = (...keys) => [...new Set(keys.flatMap(k => [...(triggers.get(k) ?? [])]))];
  function add(id, argv, reason, triggered, extra = {}) {
    commands.push({ id, argv, reason, paths: triggered, depends_on: commands.slice(-1).map(c => c.id),
      status: 'NOT_PERFORMED', started_utc: null, elapsed_ms: null, exit_code: null, signal: null,
      count_source: 'UNKNOWN', counts: null, excluded_checks: [], ...extra });
  }
  function integration(id, modules, kind, tests, triggered, electron = false) {
    const closure = buildClosure(modules);
    const args = ['node', 'scripts/verify_integration.mjs'];
    if (kind === 'quick') args.push('--quick');
    if (kind === 'daily') args.push('--daily');
    if (kind !== 'full' && modules.length < MODULES.length) for (const m of modules) args.push('--module', m);
    for (const file of tests) args.push('--test-file', file);
    if (electron) args.push('--runtime', 'electron-node');
    add(id, args, kind, triggered, { selected: modules, build_modules: BUILD_ORDER.filter(m => closure.has(m)),
      files: tests, electron });
  }
  const group = key => add(key, ['node', 'scripts/verify_project.mjs', '--group', key], key, hit(key));
  if (paths.length) {
    add('diff', ['git', ...checkArgs(snapshot.merge_base, snapshot.before.head)], 'merge-base whitespace', paths);
    add('docs', ['node', 'scripts/check_docs.mjs'], 'links and ADR', paths);
  }
  if (has('tools')) group('tools');
  const tests = hit('source', 'test', 'all');
  if (has('full')) integration('host', MODULES, 'full', [], hit('full', 'source', 'test'));
  else if (selected.length) integration('host', selected, 'daily', focus, tests);
  const slow = electron => {
    if (has('yield') && !focus.includes(yieldTest)) integration(electron ? 'electron-yield' : 'host-yield',
      ['workspace'], 'target', [yieldTest], hit('yield'), electron);
    if (!electron && has('batch') && !focus.includes(batchTest)) integration('host-batch', ['shell'], 'target', [batchTest], hit('batch'));
  };
  if (!has('full')) slow(false);
  const built = new Set(commands.flatMap(c => c.build_modules ?? []));
  const native = commands.some(c => c.selected?.some(m => m === 'shell' || m === 'state'));
  if (has('release') && built.size !== MODULES.length && !has('all')) {
    integration('quick', MODULES, 'quick', [], hit('release'));
  } else if ((has('audit') || has('context')) && !built.has('core')) {
    integration('quick', ['core'], 'quick', [], hit('audit', 'context'));
  }
  if (has('audit')) {
    add('audit-test', ['node', 'scripts/test_audit_tool_tokens.mjs'], 'catalog', hit('audit'));
    add('audit', ['node', 'scripts/audit_tool_tokens.mjs', '--json'], 'static estimates', hit('audit'));
  }
  if (has('context')) add('context', ['node', 'scripts/test_context_project.mjs'], 'estimator parity', hit('context'));
  if (selected.length) integration('electron', selected, 'daily', focus, tests, true);
  slow(true);
  if (has('release')) {
    if (!native) add('sqlite', ['node', '-e', "const DB=require('better-sqlite3');new DB(':memory:').close()"], 'native load', hit('release'));
    group('release');
  }
  const omitted = ['diff', 'docs', 'tools', 'quick', 'host', 'host-yield', 'host-batch', 'audit-test',
    'audit', 'context', 'electron', 'electron-yield', 'sqlite', 'release'].filter(id => !commands.some(c => c.id === id))
    .map(id => ({ id, status: 'NOT_PERFORMED', reason: 'NO_TRIGGER_OR_COVERED_BY_SELECTION' }));
  return { commands, omitted, gaps };
}
