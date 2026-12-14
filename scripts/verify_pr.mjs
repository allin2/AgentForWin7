import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate as yieldIO } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { snapshot, sha256, git, gitEnvironment, safe, identity, regular, blob, localText } from './lib/pr_git.mjs';
import { plan, aliasOnly, documentConsumers, yieldTest } from './lib/pr_plan.mjs';
import { runProcess } from './lib/verify_process.mjs';
import { MODULES, extractPathLiterals } from './lib/module_graph.mjs';
import { commandsFor, releaseNotPerformed } from './verify_project.mjs';

const root = fs.realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));
const runtime = { electron: '22.3.27', node: '16.17.1', modules: '110' };
const utc = () => new Date().toISOString();
function requireFact(ok, code) { if (!ok) throw new Error(code); }
const codeOf = error => /^[A-Z][A-Z0-9_-]+$/.test(error.message) ? error.message : 'INPUT_OR_IO_INVALID';
const display = values => JSON.stringify(values.map(safe));

function* consumerSources() {
  const listing = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'scripts/release/*', 'src/*/tests/*']);
  for (const file of listing.split('\0')) {
    if (!/^(?:scripts\/release\/.+\.[cm]?js|src\/[^/]+\/tests\/.+\.(?:ts|[cm]?js))$/.test(file)) continue;
    const text = localText(root, file);
    if (text !== null) yield [file, text];
  }
}

function options(args) {
  const seen = new Set(), peers = [];
  const result = { peers, execute: false };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    requireFact(flag === '--peer' || !seen.has(flag), 'DUPLICATE_OPTION');
    seen.add(flag);
    if (flag === '--execute') result.execute = true;
    else if (flag === '--plan-only' || flag === '--json') continue;
    else {
      requireFact(['--peer', '--base', '--evidence-dir'].includes(flag), 'OPTION_INVALID');
      const value = args[++i];
      requireFact(value && !value.startsWith('-'), 'VALUE_REQUIRED');
      if (flag === '--peer') peers.push(value);
      else result[flag === '--base' ? 'base' : 'dir'] = value;
    }
  }
  requireFact(result.execute ? !seen.has('--plan-only') : !result.dir, 'MODE_INVALID');
  return result;
}

function unique(stdout, prefix) {
  const lines = stdout.split(/\r?\n/).filter(line => line.startsWith(prefix));
  requireFact(lines.length === 1, 'SUMMARY_MISSING_OR_DUPLICATE');
  return JSON.parse(lines[0].slice(prefix.length));
}
function environment(summary) {
  requireFact(summary.environment?.node === process.version && summary.environment.platform === process.platform,
    'HOST_MISMATCH');
}
const count = n => Number.isSafeInteger(n) && n >= 0;
function validateGroup(step, stdout) {
  const summary = unique(stdout, '[verify-project-summary] ');
  environment(summary);
  const group = summary.groups[0];
  requireFact(summary.schema_version === 1 && equal(summary.scope, [step.id]) && summary.status === 'PASS'
    && summary.groups.length === 1 && group.group === step.id && group.status === 'PASS'
    && group.commands === commandsFor(step.id).length, 'GROUP_INVALID');
  step.count_source = 'node:test';
  step.counts = Object.fromEntries(['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(key => {
    const rows = stdout.split(/\r?\n/).filter(row => row.startsWith('# ' + key + ' '));
    requireFact(rows.length === 1 && /^# \w+ \d+$/.test(rows[0]), 'TAP_INVALID');
    return [key, Number(rows[0].split(' ')[2])];
  }));
  const c = step.counts;
  requireFact(Object.values(c).every(count) && c.tests && c.pass + c.skipped === c.tests
    && !c.fail && !c.cancelled && !c.todo, 'TAP_COUNTS_INVALID');
  if (step.id === 'release') {
    const skips = releaseNotPerformed(stdout);
    requireFact(equal(group.test_counts, c) && equal(group.not_performed ?? [], skips)
      && skips.length === c.skipped && skips.every(s => s.category !== 'UNCLASSIFIED'), 'RELEASE_CONTRACT_INVALID');
    step.excluded_checks = skips;
  } else requireFact(c.pass && !c.skipped, 'TOOLS_SKIPPED');
}

function isNative(file) {
  const source = localText(root, 'src/shell/' + file);
  return source && extractPathLiterals(source, { repositoryRoot: root, fileName: file, typescript: true })
    .some(p => p.kind === 'module' && /^better-sqlite3(?:\/|$)/.test(p.value));
}
// Exclusions are part of the verification contract. A known reason alone
// cannot authorize skipping another test or an entire module.
function validateExclusions(step, checks) {
  const expected = [];
  if (step.reason === 'daily' && !step.files.length) {
    if (step.selected.includes('workspace')) {
      expected.push({ module: 'workspace', check: yieldTest, status: 'NOT_PERFORMED', reason: 'DAILY_SLOW' });
      if (checks.some(c => c.reason === 'CASE_SENSITIVE_FILESYSTEM')) {
        expected.push({ module: 'workspace', status: 'NOT_PERFORMED', reason: 'CASE_SENSITIVE_FILESYSTEM',
          check: 'normalizes Windows separators and rejects case-folded duplicates and sensitive paths' });
      }
    }
    if (step.selected.includes('shell')) {
      expected.push({ module: 'shell', status: 'NOT_PERFORMED', reason: 'DAILY_SLOW',
        check: 'required fields reject absence and wrong types before comparison' });
    }
  }
  requireFact(equal(checks, expected), 'EXCLUSION_INVALID');
}

export function validateIntegration(step, stdout, native = isNative) {
  const s = unique(stdout, '[verify-timing] ');
  environment(s);
  requireFact(equal(step.selected, s.selected) && equal(step.build_modules, s.build_modules)
    && Array.isArray(s.timings) && Array.isArray(s.excluded_checks), 'SCOPE_INVALID');
  const skips = s.not_performed ?? [];
  if (step.electron) {
    requireFact(equal(s.test_runtime, runtime) && Array.isArray(s.not_performed), 'ELECTRON_IDENTITY_INVALID');
    step.runtime = s.test_runtime;
    requireFact(skips.every(skip => skip.status === 'NOT_PERFORMED' && skip.reason === 'NATIVE_ABI_MISMATCH_BETTER_SQLITE3'
      && step.selected.includes(skip.module) && (skip.module === 'state' || (skip.module === 'shell'
        && /^tests\/[^\\]+\.test\.ts$/.test(skip.file) && !skip.file.split('/').includes('..') && native(skip.file)))
      && (!step.files.length || step.files.includes(skip.file))), 'NATIVE_SKIP_INVALID');
    requireFact(new Set(skips.map(x => x.module + '/' + x.file)).size === skips.length, 'DUPLICATE_SKIP');
  } else requireFact(!s.test_runtime && !skips.length, 'UNEXPECTED_RUNTIME');
  const expected = step.reason === 'quick' ? [] : step.selected.filter(m => {
    const omitted = skips.filter(x => x.module === m);
    if (step.electron && m === 'state') {
      requireFact(equal(omitted.map(x => x.file), step.files.length ? step.files : [undefined]), 'STATE_SKIP_INVALID');
      return false;
    }
    return !(step.files.length && omitted.length === step.files.length);
  });
  const builds = [], tests = [];
  for (const t of s.timings) {
    requireFact(t.status === 0 && count(t.elapsed_ms), 'TIMING_INVALID');
    if (t.phase === 'build') {
      requireFact(!tests.length && ['run lint', 'run build'].includes(t.command), 'BUILD_ORDER_INVALID');
      if (t.command === 'run build') builds.push(t.module);
    } else {
      requireFact(t.phase === 'test' && (step.electron ? /^electron-node jest(?: \([1-9]\d* suites\))?$/.test(t.command)
        : t.command.startsWith('test -- --runInBand ') && (step.files.length
          ? t.command.endsWith('--runTestsByPath ' + step.files.join(' '))
          : !t.command.includes('--runTestsByPath'))), 'TEST_COMMAND_INVALID');
      tests.push(t.module);
    }
  }
  requireFact(equal(builds, step.build_modules) && equal(expected, tests)
    && (!step.electron || equal(s.passed_test_modules, tests)), 'COMMANDS_MISSING');
  validateExclusions(step, s.excluded_checks);
  step.excluded_checks = [...s.excluded_checks, ...skips];
  step.timings = s.timings.map(({ phase, module, elapsed_ms, status }) => ({ phase, module, elapsed_ms, status }));
  step.tested = tests;
  if (step.electron && !tests.length) {
    requireFact(skips.length, 'NO_TESTS');
    step.status = 'NOT_PERFORMED';
    step.not_performed_reason = 'NATIVE_ABI_MISMATCH_BETTER_SQLITE3';
  }
}
export function validateAudit(stdout) {
  const { surface, totals, tools } = JSON.parse(stdout);
  requireFact(equal(surface, { mode: 'full', office: true, images: true }) && Array.isArray(tools)
    && tools.length && tools.length === totals.toolCount && totals.totalTokens > 0
    && tools.filter(t => t.flags.length).length === totals.flaggedCount, 'AUDIT_INVALID');
  for (const key of ['totalTokens', 'descriptionTokens', 'propertyDescriptionTokens', 'enumTokens', 'schemaOverheadTokens', 'paramCount']) {
    requireFact(tools.every(t => count(t[key])) && tools.reduce((n, t) => n + t[key], 0) === totals[key], 'AUDIT_TOTAL_INVALID');
  }
  return { surface, totals };
}

function verifyOutput(step, result) {
  const { stdout, stderr } = result;
  if (step.selected) {
    validateIntegration(step, stdout);
    const logs = stderr + '\n' + stdout;
    requireFact(!/^Tests:\s+0 total|^No tests found/m.test(logs), 'ZERO_TESTS');
    requireFact(!/^Test Suites:.*\b[1-9]\d* skipped\b/m.test(logs), 'SUITE_SKIPPED');
  } else if (step.id === 'tools' || step.id === 'release') validateGroup(step, stdout);
  else if (step.id === 'docs') {
    const docs = JSON.parse(stdout);
    requireFact(docs.ok === true && count(docs.checked_files) && docs.checked_files > 0, 'DOCS_INVALID');
    step.count_source = 'docs';
    step.counts = { files: docs.checked_files };
  } else if (step.id === 'audit') step.estimate = validateAudit(stdout);
  else if (['audit-test', 'context'].includes(step.id)) {
    const match = stdout.trim().match(/^(audit_tool_tokens|context_project): ([1-9]\d*) tests passed$/m);
    requireFact(match && match[1] === (step.id === 'context' ? 'context_project' : 'audit_tool_tokens'), 'SELF_TEST_INCOMPLETE');
    step.count_source = match[1];
    step.counts = { pass: Number(match[2]) };
  }
}

function digest(path) {
  requireFact(regular(root, path), 'INPUT_MISSING_OR_LINKED');
  return sha256(fs.readFileSync(join(root, path)));
}
function fingerprints() {
  const paths = git(root, ['ls-files', '-z', '--', 'scripts/*.mjs', 'scripts/lib/*.cjs', '*package-lock.json', 'package.json', '.nvmrc']);
  return Object.fromEntries(paths.split('\0').filter(p => p && fs.existsSync(join(root, p))).map(p => [p, digest(p)]));
}
function checkInputs(report) {
  requireFact(localText(root, '.nvmrc')?.trim() === '20.17.0' && process.versions.node === '20.17.0'
    && process.versions.modules === '115', 'NODE_OR_ABI_INVALID');
  for (const { paths, status } of report.sources.committed) {
    for (const path of paths) {
      if (/(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|[^/]+\.lock|pnpm-lock\.yaml)$/.test(path)) {
        requireFact(path.endsWith('package-lock.json'), 'DEPENDENCY_LOCK_REVIEW_REQUIRED');
        const installed = JSON.parse(localText(root, join(dirname(path), 'node_modules/.package-lock.json')));
        const lock = JSON.parse(localText(root, path));
        for (const [key, spec] of Object.entries(lock.packages)) {
          if (!key.startsWith('node_modules/') || spec.link) continue;
          const actual = installed.packages[key];
          if (!actual && spec.optional) continue;
          requireFact(actual?.version === spec.version && actual?.integrity === spec.integrity
            && JSON.parse(localText(root, join(dirname(path), key, 'package.json')))?.version === spec.version, 'LOCK_MISMATCH');
        }
      }
    }
    if (/^[DR]/.test(status) && /^src\/[^/]+\/src\/.*\.ts$/.test(paths[0])) {
      const output = paths[0].replace('/src/', '/dist/').replace(/\.ts$/, '.js');
      requireFact(!fs.existsSync(join(root, output)), 'STALE_DIST_AFTER_DELETE');
    }
  }
}
export function inspectBuild(base, modules) {
  const files = {};
  for (const m of modules) {
    const directory = join(base, 'src', m);
    const output = 'src/' + m + '/dist/index.js';
    requireFact(regular(base, output), 'DIST_MISSING_OR_LINKED');
    for (const parent of [base, ...MODULES.map(n => join(base, 'src', n))]) {
      const link = join(parent, 'node_modules/@win7-agent', m);
      if (fs.existsSync(link)) requireFact(fs.realpathSync(link) === directory, 'CROSS_WORKTREE_DIST');
    }
    files[output] = sha256(fs.readFileSync(join(base, output)));
  }
  return files;
}

function owned(path) {
  const { dev, ino } = fs.lstatSync(path);
  return () => {
    const now = fs.lstatSync(path);
    requireFact(now.dev === dev && now.ino === ino && !now.isSymbolicLink(), 'OWNERSHIP_LOST');
  };
}
function checkedParent(parent) {
  const local = relative(root, parent);
  const outside = local.startsWith('..' + sep) || local === '..';
  if (!outside) requireFact(!/(^|[\\/])(?:\.git|\.acceptance|candidates?|frozen|historical|release)(?:[\\/]|$)/i.test(local), 'PROTECTED_PARENT');
  if (outside) requireFact(!root.startsWith(parent + sep) && parent !== dirname(parent), 'PARENT_NOT_INDEPENDENT');
  let path = parent;
  while (true) {
    const stat = fs.lstatSync(path, { throwIfNoEntry: false });
    if (stat) {
      requireFact(stat.isDirectory() && !stat.isSymbolicLink(), 'EVIDENCE_LINK_OR_FILE');
      if (outside || (path !== root && path.startsWith(root + sep))) {
        requireFact(!fs.existsSync(join(path, '.git')), 'OTHER_WORKTREE');
      }
    }
    if (path === dirname(path)) break;
    path = dirname(path);
  }
  if (!outside) {
    requireFact(local.startsWith('outputs' + sep) && !git(root, ['ls-files', '-z', '--', local])
      && git(root, ['check-ignore', '-q', '--', local + '/pr-evidence.json'], true) !== null, 'PARENT_NOT_IGNORED');
  }
  return parent;
}
function lockRun(id) {
  const directory = checkedParent(join(root, 'outputs/verify-pr'));
  fs.mkdirSync(directory, { recursive: true });
  const marker = join(directory, '.running');
  try { fs.writeFileSync(marker, id, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('RUN_LOCKED');
    throw error;
  }
  const check = owned(marker);
  return () => {
    check();
    requireFact(fs.readFileSync(marker, 'utf8') === id, 'LOCK_CHANGED');
    fs.unlinkSync(marker);
  };
}
function tempEnv(dir) {
  // Integration fixtures push/pull their disposable local bare repositories.
  const env = { ...gitEnvironment(), GIT_ALLOW_PROTOCOL: 'file' };
  for (const key of Object.keys(env)) if (/^(TMPDIR|TEMP|TMP)$/i.test(key)) delete env[key];
  // /usr/bin/git is an xcrun shim on macOS. Invoke the active toolchain
  // directly so the shim does not leave xcrun_db in every isolated step.
  if (process.platform === 'darwin') {
    const bin = resolve(git(root, ['--exec-path']).trim(), '../../bin');
    if (fs.existsSync(join(bin, 'git'))) env.PATH = bin + ':' + env.PATH;
  }
  return { ...env, TMPDIR: dir, TMP: dir, TEMP: dir };
}
function inventory(dir, allowCache) {
  return fs.readdirSync(dir, { withFileTypes: true }).map(entry => ({
    name: safe(entry.name), type: entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : 'file',
    managed: allowCache && entry.name === 'win7-agent-jest-cache' && entry.isDirectory(),
  }));
}
function recordFailure(report, reason, code = 1) {
  report.first_error ??= reason;
  report.status = 'FAIL';
  report.exit_code ||= code;
}
async function dispatchSignals() {
  // A single setImmediate can run in this turn's check phase, before the next
  // poll has delivered a signal received while JS was in a synchronous call.
  await yieldIO();
  await yieldIO();
}

async function execute(report) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'win7-pr-'));
  const cleanup = report.cleanup = { root: basename(dir), removed: false };
  let check;
  try {
    check = owned(dir);
    for (const [i, step] of report.commands.entries()) {
      // Deliver signals queued during synchronous checks/cleanup before dispatch.
      await dispatchSignals();
      if (report.first_error) { step.not_performed_reason = 'PREVIOUS_FAILURE'; continue; }
      const work = join(dir, String(i));
      const start = Date.now();
      step.started_utc = utc();
      step.status = 'PASS';
      try {
        check();
        fs.mkdirSync(work);
        const checkWork = owned(work);
        if (step.id === 'release') {
          for (const [path, hash] of Object.entries(inspectBuild(root, MODULES))) {
            requireFact(report.outputs[path] === hash, 'DIST_DRIFT');
          }
        }
        if (['context', 'audit-test', 'audit'].includes(step.id)) {
          for (const file of step.id === 'context' ? ['token-estimator.js'] : ['a9-tools.js', 'a9-office-tools.js']) {
            const path = 'src/core/dist/' + file;
            requireFact(report.outputs[path] === digest(path), 'CORE_DIST_DRIFT');
          }
        }
        const [file, ...args] = step.argv;
        const result = await runProcess(file === 'node' ? process.execPath : file, args, {
          label: step.id, cwd: root, env: tempEnv(work),
          onLine(stream, line, update) {
            if (stream !== 'stdout') return;
            const stage = line.match(/^\[verify\] (design-guards|gateway|workspace|state|core|runner|git-adapter|shell): (npm run build|npm test|electron-node jest)?/);
            if (stage) update(stage.slice(1).join(' '));
          },
        });
        Object.assign(step, { exit_code: result.status, signal: result.signal, tree: result.tree,
          longest_silence_ms: result.longest_silence_ms });
        if (result.cancelled) {
          report.signal = result.cancelled;
          recordFailure(report, 'CANCELLED', result.cancelled === 'SIGINT' ? 130 : 143);
        }
        if (result.error || result.status !== 0 || result.signal) {
          // Keep bounded failure identifiers, never raw child output or absolute paths.
          const failures = (result.stdout + '\n' + result.stderr).split(/\r?\n/).filter(line =>
            /^(?:FAIL |not ok |\[verify\] [\w-]+ 失败|VERIFY_[A-Z_]+|error TS\d+)/.test(line));
          step.failures = failures.slice(0, 6).map(safe);
          throw new Error(result.error || 'CHILD_FAILED');
        }
        verifyOutput(step, result);
        if (step.build_modules) {
          Object.assign(report.outputs, inspectBuild(root, step.build_modules));
          if (step.build_modules.includes('core')) {
            for (const file of ['token-estimator.js', 'a9-tools.js', 'a9-office-tools.js']) {
              const path = 'src/core/dist/' + file;
              report.outputs[path] = digest(path);
            }
          }
        }
        check();
        checkWork();
      } catch (error) {
        step.status = 'FAIL';
        step.diagnostic = codeOf(error);
        recordFailure(report, step.id + '/' + step.diagnostic);
      } finally {
        step.elapsed_ms = Date.now() - start;
        check();
        if (fs.lstatSync(work).isDirectory()) step.residue = inventory(work, Boolean(step.selected));
        else step.residue = [{ type: 'invalid' }];
        if (step.residue.some(r => !r.managed) || fs.readdirSync(dir).some(n => n !== String(i))) {
          step.status = 'FAIL';
          recordFailure(report, step.id + '/UNEXPECTED_RESIDUE');
        }
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
        step.cleaned = !fs.existsSync(work);
        requireFact(step.cleaned, 'STEP_CLEANUP_FAILED');
      }
    }
  } finally {
    check();
    cleanup.residue = inventory(dir, false);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    cleanup.removed = !fs.existsSync(dir);
    requireFact(cleanup.removed && !cleanup.residue.length, 'ROOT_CLEANUP_FAILED');
  }
}

function commandComplete(step) {
  if (!step.started_utc || step.exit_code !== 0 || step.signal || !step.tree?.closed || !step.cleaned) return false;
  if (step.status === 'PASS') return true;
  // A targeted Electron command can legitimately consist entirely of native exclusions.
  return step.electron && step.status === 'NOT_PERFORMED' && step.excluded_checks.length > 0
    && step.not_performed_reason === 'NATIVE_ABI_MISMATCH_BETTER_SQLITE3';
}

function markdown(report, hash) {
  const escape = s => safe(s).replace(/[^\p{L}\p{N} /.-]/gu, c => '&#' + c.codePointAt(0) + ';');
  const started = report.commands.filter(c => c.started_utc).length;
  const exclusions = report.commands.reduce((sum, c) => sum + c.excluded_checks.length, 0);
  const lines = ['# 开发机 ' + report.status + ' · ' + report.before.head, '',
    '本轮计划应执行 ' + report.commands.length + ' 条命令，实际启动 ' + started + ' 条，排除 ' + exclusions + ' 项。',
    '结论限所选开发机检查。排除项逐项记为 NOT_PERFORMED。未统计的 Jest 用例数为 UNKNOWN。', '', '## 检查'];
  for (const step of [...report.commands, ...report.omitted]) {
    lines.push('- ' + escape([step.status, step.id, step.not_performed_reason ?? step.reason,
      ...(step.argv ?? [])].join(' ')));
    if (step.selected) {
      const expected = step.reason === 'quick' ? [] : step.selected;
      const actual = step.tested ? step.tested.join(', ') || '无' : 'UNKNOWN';
      lines.push('  - 计划测试模块 ' + escape(expected.join(', ') || '无') + '，实际测试模块 ' + escape(actual));
    }
    if (step.counts?.tests) lines.push('  - TAP 共 ' + step.counts.tests + ' 项，通过 ' + step.counts.pass
      + ' 项，跳过 ' + step.counts.skipped + ' 项。');
    for (const skip of step.excluded_checks ?? []) {
      const subject = [skip.name ?? skip.module, skip.check ?? skip.file].filter(Boolean).map(escape).join(' ');
      lines.push('  - NOT_PERFORMED ' + subject + ' — ' + escape(skip.reason));
    }
  }
  lines.push('', '## 离线协同风险', '', '远端新鲜度 UNKNOWN');
  for (const c of report.conflicts) {
    lines.push('- ' + escape(c.level + ' ' + c.left + ' / ' + c.right));
    for (const p of c.paths) lines.push('  - ' + escape(p));
    for (const item of c.collisions) lines.push('  - ' + escape(item.id + ' ' + item.left.title + ' / ' + item.right.title));
  }
  for (const warning of [...report.errors, ...report.warnings, ...report.gaps]) lines.push('- ' + escape(warning.reason));
  lines.push('', '首错 ' + escape(report.first_error ?? '无'), '', 'pr-evidence.json SHA-256 ' + hash, '');
  return lines.join('\n');
}
export async function publish(parent, report, write = fs.writeFileSync) {
  const signal = report.signal;
  const base = checkedParent(join(parent, report.before.head));
  fs.mkdirSync(base, { recursive: true });
  const target = join(base, report.run_id);
  const stage = fs.mkdtempSync(join(base, '.staging-'));
  const check = owned(stage);
  try {
    const json = Buffer.from(JSON.stringify(report, null, 2) + '\n');
    const jsonHash = sha256(json);
    const md = Buffer.from(markdown(JSON.parse(json), jsonHash));
    for (const [name, data] of [['pr-evidence.json', json], ['pr-evidence.md', md]]) {
      const path = join(stage, name);
      write(path, data, { flag: 'wx', mode: 0o600 });
      requireFact(fs.readFileSync(path).equals(data), 'EVIDENCE_READBACK_FAILED');
    }
    // Never rename a staged PASS after cancellation during a synchronous write.
    await dispatchSignals();
    requireFact(report.signal === signal, 'CANCELLED');
    checkedParent(base);
    check();
    requireFact(!fs.lstatSync(target, { throwIfNoEntry: false }), 'RUN_ALREADY_EXISTS');
    fs.renameSync(stage, target);
    return { directory: relative(root, target).startsWith('..') ? report.before.head + '/' + report.run_id : relative(root, target),
      json_sha256: jsonHash, markdown_sha256: sha256(md) };
  } catch (error) {
    check();
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

async function main(args) {
  const start = Date.now();
  const report = { schema_version: 1, planner_version: 1, run_id: randomUUID(), started_utc: utc(),
    mode: args.includes('--execute') ? 'execute' : 'plan-only', evidence_level: 'development_machine',
    host: { node: process.version, abi: process.versions.modules, platform: process.platform, arch: process.arch },
    electron: { expected: runtime, actual: null }, status: 'NOT_PERFORMED', first_error: null, exit_code: 0,
    after: null, cleanup: null, outputs: {} };
  const cancel = signal => {
    if (report.signal) return;
    report.signal = signal;
    recordFailure(report, 'CANCELLED');
    report.exit_code = signal === 'SIGINT' ? 130 : 143;
  };
  const signals = report.mode === 'execute' ? ['SIGINT', 'SIGTERM'] : [];
  for (const signal of signals) process.on(signal, cancel);
  try {
    return await verify(args, report, start);
  } finally {
    for (const signal of signals) process.off(signal, cancel);
  }
}

async function verify(args, report, start) {
  let receipt, parent, unlock;
  try {
    const opts = options(args);
    if (opts.execute) console.error('[verify-pr] offline preflight');
    Object.assign(report, snapshot(root, opts.base, opts.peers));
    const { before, sources, merge_base } = report;
    const manifest = 'package.json';
    const changed = Object.entries(sources).filter(([, rows]) => rows.some(r => r.paths.includes(manifest)));
    const docs = report.scans[0].paths.filter(p => p.startsWith('docs/'));
    const consumers = docs.length ? documentConsumers(docs, consumerSources()) : new Map();
    const alias = changed.length > 0 && changed.every(([layer]) => {
      const content = layer === 'committed' ? blob(root, before.head, manifest)
        : layer === 'cached' ? blob(root, null, manifest) : localText(root, manifest);
      return aliasOnly(blob(root, merge_base, manifest), content);
    });
    Object.assign(report, plan(report, { alias, consumers, ordinary: p => regular(root, p) }));
    report.inputs = fingerprints();
    if (opts.execute) {
      requireFact(before.clean && sources.committed.length, 'CLEAN_NONEMPTY_DIFF_REQUIRED');
      parent = checkedParent(resolve(root, opts.dir ?? 'outputs/verify-pr'));
      unlock = lockRun(report.run_id);
      checkInputs(report);
      await dispatchSignals();
      if (report.gaps.length) recordFailure(report, report.gaps[0].reason);
    }
    if (report.errors.length) recordFailure(report, report.errors[0].reason);
    if (opts.execute && !report.first_error) {
      const { changes, ...now } = identity(root, opts.base);
      requireFact(equal(now, before), 'PREFLIGHT_DRIFT');
      try { await execute(report); }
      catch (error) { recordFailure(report, codeOf(error)); }
      try {
        const { changes: dirty, ...after } = identity(root, opts.base);
        report.after = after;
        if (!equal(before, after) || !equal(report.inputs, fingerprints())) recordFailure(report, 'WORKTREE_DRIFT');
      } catch { recordFailure(report, 'POSTFLIGHT_UNVERIFIED'); }
      report.electron.actual = report.commands.find(c => c.runtime)?.runtime ?? null;
      if (!report.first_error && !report.commands.every(commandComplete)) {
        recordFailure(report, 'REQUIRED_STEP_INCOMPLETE');
      }
      if (!report.first_error) report.status = 'PASS';
    }
  } catch (error) { recordFailure(report, codeOf(error), 2); }
  try {
    report.finished_utc = utc();
    report.elapsed_ms = Date.now() - start;
    for (const step of report.commands ?? []) {
      if (!step.started_utc) step.not_performed_reason = report.first_error ? 'PREVIOUS_FAILURE' : 'PLAN_ONLY';
    }
    if (parent && unlock) {
      try { receipt = await publish(parent, report); }
      catch (error) {
        if (error.message !== 'CANCELLED') throw error;
        // The interrupted staging directory was discarded. Publish the failure only.
        receipt = await publish(parent, report);
      }
    }
  } catch {
    recordFailure(report, 'EVIDENCE_PUBLICATION_FAILED');
    if (!report.signal) report.exit_code = 2;
  } finally {
    if (unlock) {
      try { unlock(); } catch { recordFailure(report, 'LOCK_RELEASE_FAILED'); }
    }
  }
  if (args.includes('--json')) console.log(JSON.stringify({ ...report, receipt }));
  else {
    console.log('[verify-pr]', report.status, report.before?.head, 'remote_freshness=UNKNOWN');
    for (const c of report.conflicts ?? []) console.log(c.level, safe(c.left), safe(c.right),
      c.paths.length, 'paths', ...c.collisions.map(a => a.id), display(c.paths));
    for (const entry of [...report.warnings ?? [], ...report.gaps ?? []]) console.log(safe(entry.reason), safe(entry.path ?? entry.ref));
    for (const step of report.commands ?? []) console.log(step.status, step.reason, display(step.argv), display(step.paths));
    if (report.first_error) console.error(safe(report.first_error));
    if (receipt) console.log(JSON.stringify(receipt));
  }
  return report.exit_code;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
