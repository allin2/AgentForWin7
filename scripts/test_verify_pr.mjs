import assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { runProcess } from './lib/verify_process.mjs';
import { parseDiff, snapshot, sha256 } from './lib/pr_git.mjs';
import { plan, aliasOnly, yieldTest, batchTest } from './lib/pr_plan.mjs';
import { publish, inspectBuild, validateIntegration, validateAudit } from './verify_pr.mjs';

const temp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'win7-pr-test-')));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_CEILING_DIRECTORIES: temp,
  TMP: temp, TEMP: temp, TMPDIR: temp };
const put = (root, path, text) => {
  fs.mkdirSync(dirname(join(root, path)), { recursive: true });
  fs.writeFileSync(join(root, path), text, 'utf8');
};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
  ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function commit(root, ...files) {
  git(root, 'add', '--', ...files);
  git(root, 'commit', '-qm', 'fixture');
  return git(root, 'rev-parse', 'HEAD');
}
const base = 'refs/remotes/staging/main';
const decisions = 'docs/DECISIONS.md', index = 'docs/DECISIONS_INDEX.md';
function define(root, body, status = 'Accepted') {
  put(root, decisions, '## ADR-0414 Shared title\n- Status: ' + status + '\n\n' + body + '\n');
  put(root, index, '| ADR-0414 | Shared title | ' + status + ' |\n');
}
function fixture(name) {
  const root = join(temp, name);
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'current');
  put(root, '.gitignore', 'outputs/\n');
  put(root, '.nvmrc', '20.17.0\n');
  put(root, decisions, '# ADR\n');
  put(root, index, '# Index\n');
  put(root, 'README.md', 'old\n');
  for (const file of ['verify_pr.mjs', 'verify_project.mjs', 'lib/pr_git.mjs', 'lib/pr_plan.mjs',
    'lib/verify_process.mjs', 'lib/adr_sections.mjs', 'lib/module_graph.mjs']) {
    put(root, 'scripts/' + file, fs.readFileSync(new URL('./' + file, import.meta.url)));
  }
  // Small controllable consumer behind the real Git, CLI, pipeline and evidence writer.
  put(root, 'scripts/check_docs.mjs', [
    "import fs from 'node:fs'; import { execFileSync } from 'node:child_process';",
    "const {MODE,TMPDIR,TEMP,TMP}=process.env; if(TMPDIR!==TEMP || TEMP!==TMP) process.exit(5);",
    "const run=(...args)=>execFileSync('git',args);",
    "if(MODE==='dirty') fs.writeFileSync('new.md','x');",
    "if(MODE==='move') run('update-ref','refs/remotes/staging/main','HEAD');",
    "if(MODE==='head') run('switch','-q','--detach','HEAD^');",
    "if(MODE==='sibling') fs.mkdirSync(TMP+'/../sibling');",
    "if(MODE==='sensitive'){console.error('FAIL api_key=privateA apikey=privateB Authorization: Bearer privateC');console.error('FAIL bad\\x7f\\x80\\x9f\\u202e\\u2066\\u200e');process.exit(1);}",
    "if(MODE==='leak') fs.mkdirSync(TMP+'/unmanaged');",
    "if(MODE==='escape') fs.symlinkSync('..', TMP+'/win7-agent-jest-cache','dir');",
    "if(MODE==='wait'){fs.writeFileSync('outputs/ready','yes');setInterval(()=>{},1000);}",
    "console.error('Authorization: secret-value\\x1b[31m');",
    "if(MODE==='fail') process.exit(7);",
    "console.log(JSON.stringify({ok:true,checked_files:2}));",
  ].join('\n'));
  put(root, 'scripts/verify_integration.mjs', [
    "import fs from 'node:fs';",
    "if(process.argv.includes('--runtime')) fs.writeFileSync('outputs/consumer','1');",
    "if(process.env.MODE==='build') process.exit(8);",
    "if(process.env.MODE==='skippedSuite') console.error('Test Suites: 1 skipped, 1 passed, 2 total');",
    "const skip={status:'NOT_PERFORMED',module:'runner',reason:'DAILY_SLOW',check:'required test'};",
    "if(process.env.MODE==='fakeCache') fs.symlinkSync('..',process.env.TMP+'/win7-agent-jest-cache','dir');",
    "else fs.mkdirSync(process.env.TMP+'/win7-agent-jest-cache');",
    "fs.mkdirSync('src/runner/dist',{recursive:true}); fs.writeFileSync('src/runner/dist/index.js','ok');",
    "const electron=process.argv.includes('--runtime');",
    "const focus=process.argv.includes('--test-file') || process.env.MODE==='narrow';",
    "const command=electron?'electron-node jest':'test -- --runInBand --cacheDirectory tmp'+(focus?' --runTestsByPath tests/a.test.ts':'');",
    "console.log('[verify-timing] '+JSON.stringify({selected:['runner'],build_modules:['runner'],",
    "environment:{platform:process.platform,node:process.version},excluded_checks:process.env.MODE==='unexpected'?[skip]:[],",
    "timings:[{phase:'build',command:'run build',module:'runner',elapsed_ms:1,status:0},",
    "{phase:'test',command,module:'runner',elapsed_ms:1,status:0}].slice(0,process.env.MODE==='missing'?1:2),",
    "...(electron?{test_runtime:{electron:'22.3.27',node:'16.17.1',modules:'110'},passed_test_modules:['runner'],not_performed:[]}: {})}));",
  ].join('\n'));
  put(root, '.gitignore', 'outputs/\ndist/\n');
  const initial = commit(root, 'scripts', 'docs', '.gitignore', '.nvmrc', 'README.md');
  git(root, 'update-ref', base, initial);
  return root;
}
function cli(root, args = [], status = 0, mode = '', extraEnv = {}) {
  const result = spawnSync(process.execPath, ['scripts/verify_pr.mjs', '--json', ...args], {
    cwd: root, env: { ...env, MODE: mode, ...extraEnv }, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, status, result.stderr + result.stdout.slice(0, 600));
  assert.doesNotMatch(result.stdout + result.stderr, /secret-value|\x1b/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.exit_code, status);
  if (status) assert.notEqual(report.status, 'PASS');
  if (report.cleanup) {
    assert.equal(report.cleanup.removed, true);
    assert.ok(!fs.existsSync(join(temp, report.cleanup.root)));
  }
  return report;
}
const exec = ['--execute'];
const change = root => { put(root, 'README.md', 'new\n'); return commit(root, 'README.md'); };
function baseline() {
  const root = fixture('base');
  const original = git(root, 'rev-parse', 'HEAD');
  git(root, 'update-ref', 'refs/remotes/origin/main', original);
  git(root, 'config', 'branch.current.remote', 'origin');
  git(root, 'config', 'branch.current.merge', 'refs/heads/main');
  const id = change(root);
  git(root, 'update-ref', base, id);
  assert.equal(cli(root).commands.length, 0);
  assert.deepEqual(cli(root, ['--base', 'origin/main']).scans[0].paths, ['README.md']);
  for (const args of [exec, ['--base', '--help'], ['--base', 'abc..def'], ['--peer', 'missing'], ['--base', 'missing'],
    ['--base', id, '--base', id], ['--json'], ['--plan-only', '--execute'], ['--evidence-dir', 'outputs/x'],
    ['--base', git(root, 'rev-parse', 'HEAD^{tree}')]]) cli(root, args, 2);
  const tree = git(root, 'rev-parse', 'HEAD^{tree}');
  const make = (...parents) => git(root, 'commit-tree', tree, '-m', 'test', ...parents.flatMap(p => ['-p', p]));
  cli(root, ['--base', make()], 2);
  const other = make(original);
  git(root, 'update-ref', 'HEAD', make(id, other));
  cli(root, ['--base', make(other, id)], 2);
  put(root, '.git/shallow', id + '\n');
  cli(root, [], 2);
  assert.ok(!fs.existsSync(join(root, 'outputs')));
  for (const invalid of ['A\0missing', 'R100\0one\0', 'U\0path\0', 'M\0\0']) assert.throws(() => parseDiff(invalid));
  assert.deepEqual(parseDiff('C090\0a\0b\0T\0X\0').map(c => c.paths), [['a', 'b'], ['X']]);
}

function differences() {
  const dirty = fixture('nonempty-dirty');
  change(dirty);
  put(dirty, 'pending.md', 'untracked');
  const rejected = cli(dirty, exec, 2);
  assert.equal(rejected.sources.committed.length, 1);
  assert.equal(rejected.first_error, 'CLEAN_NONEMPTY_DIFF_REQUIRED');
  const root = fixture('diff');
  const path = 'src/core/tests/a.test.ts';
  put(root, path, 'original\n');
  git(root, 'update-ref', base, commit(root, path));
  const moved = 'src/runner/tests/A.test.ts';
  fs.mkdirSync(dirname(join(root, moved)), { recursive: true });
  git(root, 'mv', path, moved);
  put(root, 'README.md', 'staged\n');
  git(root, 'add', 'README.md');
  put(root, 'README.md', 'old\n');
  put(root, '中文 \n\t.md', 'a');
  put(root, 'outputs/ignored', 'b');
  const s = cli(root);
  assert.deepEqual(s.sources.cached.find(c => c.status === 'R100').paths, [path, moved]);
  assert.deepEqual(s.sources.unstaged[0].paths, ['README.md']);
  assert.deepEqual(s.sources.untracked[0].paths, ['中文 \n\t.md']);
  assert.deepEqual(s.commands.find(c => c.id === 'host').selected, ['core', 'runner']);
  cli(root, exec, 2);
  git(root, 'mv', moved, moved + '.temp');
  git(root, 'mv', moved + '.temp', path.replace('a.test', 'A.test'));
  assert.deepEqual(cli(root).sources.cached.find(c => c.status === 'R100').paths, [path, path.replace('a.test', 'A.test')]);
  fs.unlinkSync(join(root, 'README.md'));
  assert.equal(cli(root).sources.unstaged[0].status, 'D');
  for (const mode of ['dirty', 'move', 'head']) {
    const repo = fixture(mode);
    change(repo);
    const drift = cli(repo, exec, 1, mode);
    assert.equal(drift.first_error, 'WORKTREE_DRIFT', JSON.stringify(drift.commands));
  }
}

function conflicts() {
  const root = fixture('peers');
  const initial = git(root, 'rev-parse', 'HEAD');
  const peer = (name, body) => {
    git(root, 'switch', '-qc', name, initial);
    define(root, body);
    const id = commit(root, decisions, index);
    git(root, 'update-ref', 'refs/remotes/staging/' + name, id);
    return id;
  };
  const a = peer('one', 'alpha'), b = peer('two', 'beta');
  git(root, 'update-ref', 'refs/remotes/staging/alias', a);
  git(root, 'switch', '-q', 'current');
  const refs = () => [git(root, 'show-ref'), git(root, 'status', '--porcelain')];
  const before = refs();
  const s = cli(root);
  assert.deepEqual(refs(), before);
  assert.equal(s.scans.length, 3);
  assert.equal(s.conflicts.length, 1);
  assert.deepEqual(s.conflicts[0].collisions.map(c => c.id), ['ADR-0414']);
  assert.deepEqual(cli(root, ['--peer', a, '--peer', a]).conflicts, []);
  const wt = join(temp, 'dirty peer');
  git(root, 'worktree', 'add', '-q', '--detach', wt, initial);
  define(wt, 'gamma');
  git(wt, 'add', decisions, index);
  assert.ok(cli(root).scans.some(row => row.additions[0]?.layer === 'index'));
  put(root, 'shared.md', 'current change');
  put(wt, 'shared.md', 'parallel change');
  assert.ok(cli(root).conflicts.some(c => c.left === 'HEAD' && c.paths.includes('shared.md')));
  const peerTree = join(temp, 'dirty tip');
  git(root, 'worktree', 'add', '-q', '--detach', peerTree, a);
  put(peerTree, decisions, '## ADR-0414 Shared title\n- Status: Accepted\n\nalpha\n\n');
  const paired = cli(root);
  const overlay = paired.scans.find(row => row.oid === a && row.ref.endsWith(' (dirty)'));
  const peerTip = paired.scans.find(row => row.oid === a && row !== overlay);
  assert.ok(overlay.paths.includes(decisions) && peerTip.paths.includes(decisions));
  const pairs = paired.conflicts.filter(c => [c.left, c.right].includes(overlay.ref));
  assert.ok(pairs.length > 0, 'other peers must still see this overlay');
  assert.ok(!pairs.some(c => [c.left, c.right].includes(peerTip.ref)), 'peer must not conflict with itself');
  git(root, 'switch', '-q', 'one');
  assert.equal(cli(root, ['--base', b], 1).first_error, 'BASE_ADR_COLLISION');
  git(root, 'update-ref', base, a);
  define(root, 'alpha', 'Superseded');
  put(root, 'note.md', 'ADR-0414\n');
  commit(root, decisions, index, 'note.md');
  assert.deepEqual(cli(root, ['--peer', b]).scans[0].additions, []);
  define(root, 'modified');
  commit(root, decisions, index);
  assert.match(cli(root, [], 1).first_error, /Accepted ADR-0414/);
  git(root, 'switch', '-q', 'current');
  let tip = initial;
  for (let i = 0; i < 33; i++) tip = git(root, 'commit-tree', 'HEAD^{tree}', '-m', String(i), '-p', tip);
  git(root, 'update-ref', base, tip);
  assert.ok(snapshot(root).excluded.some(r => r.reason === 'STALE'));
  assert.ok(cli(root, ['--peer', a]).scans.some(r => r.oid === a));
}

function documentConsumers() {
  const root = fixture('docs-consumers');
  const contract = 'docs/prds/A8_03_SYSTEM_PROMPT_CONTRACT.md';
  const html = 'docs/reports/2026-09/a9-16-ui-evidence/win7-35-capacity-repair/probe/index.html';
  const jpeg = 'docs/reports/2026-08/a8_03_renderer_static_1280x720.jpg';
  const consumers = ['scripts/release/build-a8-product-v2.mjs', 'src/shell/tests/product/a9-workbench-contract.test.ts',
    'src/workspace/tests/unit/a9-42-image.test.ts', 'src/shell/tests/product/a9-42-electron-modules.cjs'];
  for (const path of [contract, html, jpeg, ...consumers]) put(root, path, fs.readFileSync(new URL('../' + path, import.meta.url)));
  put(root, 'README.md', '[contract](' + contract + ')\n');
  put(root, 'scripts/release/another/nested.js', "path.resolve(root, 'docs', 'test', 'fragment.md')");
  put(root, 'src/runner/tests/sub/probe.mjs', "path.join(base, 'docs', 'test', 'fragment.md')");
  put(root, 'scripts/release/test/fixture.mjs', "const task = 'docs/tasks/TEST_ONLY.md'; path.join(gitWorkRepo, 'README.md');");
  put(root, 'docs/tasks/README.md', 'text\n');
  put(root, 'docs/tasks/plain.md', 'text\n');
  git(root, 'update-ref', base, commit(root, 'scripts', 'src', 'docs', 'README.md'));
  const check = () => {
    const r = cli(root);
    return r.commands.slice(2).map(c => c.id + (c.selected ? '/' + c.selected.join(',') : ''));
  };
  const advance = (...paths) => git(root, 'update-ref', base, commit(root, ...paths));
  git(root, 'mv', contract, 'docs/prds/renamed.md');
  put(root, 'README.md', '[contract](docs/prds/renamed.md)\n');
  const moved = cli(root);
  assert.ok(moved.sources.cached.some(c => c.status === 'R100'));
  const release = moved.commands.filter(c => c.paths.includes(contract)).map(c => c.id);
  advance('docs', 'README.md');
  const source = fs.readFileSync(join(root, html), 'utf8');
  assert.match(source, /id="conversation-list"/);
  put(root, html, source.replace('id="conversation-list"', 'id="changed"'));
  const probe = check();
  advance(html);
  put(root, jpeg, 'invalid jpeg');
  const image = check();
  assert.deepEqual({ contract: release.filter(id => ['tools', 'release'].includes(id)), probe, image }, {
    contract: ['tools', 'release'], probe: ['host/shell', 'electron/shell'],
    image: ['host/workspace,shell', 'electron/workspace,shell'],
  });
  advance(jpeg);
  put(root, 'docs/prds/A8_00_PRODUCT_ARCHITECTURE_AND_DATA_CONTRACT.md', 'changed');
  assert.ok(check().includes('release'), 'directory and file from distinct A8 tables');
  advance('docs');
  put(root, 'docs/test/fragment.md', 'x');
  const both = check();
  assert.ok(both.includes('release') && both.includes('host/runner') && both.includes('electron/runner'));
  advance('docs');
  put(root, 'docs/tasks/README.md', 'index update');
  put(root, 'docs/tasks/plain.md', 'normal update');
  assert.deepEqual(check(), []);
  fs.unlinkSync(join(root, 'docs/tasks/plain.md'));
  assert.ok(check().includes('release'));
  advance('docs');
  for (const ext of ['html', 'jpg', 'json', 'svg']) {
    const path = 'docs/test/unclassified.' + ext;
    put(root, path, 'unknown');
    assert.ok(check().includes('release'));
    fs.unlinkSync(join(root, path));
  }
}

function routes() {
  const route = (paths, status = 'M', options = {}) => plan({ sources: { committed: paths.map(path => ({ status, paths: [path] })) },
    before: { head: 'HEAD' }, merge_base: 'M' }, { ordinary: () => true, consumers: new Map([['docs/tasks/input.md', new Set(['release'])]]), ...options });
  const ids = (...paths) => route(paths).commands.map(c => c.id).slice(2);
  const host = (...paths) => route(paths).commands.find(c => c.id === 'host');
  for (const [m, names] of Object.entries({
    runner: 'gateway core runner git-adapter shell', core: 'gateway core shell', gateway: 'gateway core shell',
    workspace: 'gateway workspace core shell', state: 'gateway state core shell',
    'git-adapter': 'gateway core git-adapter shell', shell: 'shell',
  })) assert.deepEqual(host('src/' + m + '/src/a.ts').selected, names.split(' '));
  const first = 'src/runner/tests/a.test.ts', second = 'src/runner/tests/b.test.ts';
  assert.deepEqual(host(first, second).files, ['tests/a.test.ts', 'tests/b.test.ts']);
  assert.deepEqual(host(first).build_modules, ['runner']);
  assert.deepEqual(host(first, 'src/core/src/x.ts').selected, ['gateway', 'core', 'runner', 'shell']);
  assert.deepEqual(host(first, 'src/core/src/x.ts').files, []);
  assert.deepEqual(host('src/runner/tests/a$1.test.ts').files, []);
  assert.deepEqual(route([first], 'D').commands[2].files, []);
  assert.deepEqual(ids('src/workspace/src/a.ts'), ['host', 'host-yield', 'electron', 'electron-yield']);
  assert.deepEqual(ids('src/workspace/' + yieldTest), ['host', 'electron']);
  assert.deepEqual(ids('src/shell/' + batchTest), ['host', 'electron']);
  assert.ok(ids('src/shell/tests/product/a9-batch2-driver-entry.cjs').includes('release'));
  assert.deepEqual(ids('docs/tasks/input.md'), ['tools', 'quick', 'sqlite', 'release']);
  assert.deepEqual(ids('docs/tasks/README.md'), []);
  assert.deepEqual(ids('scripts/lib/token_estimate.mjs'), ['tools', 'quick', 'audit-test', 'audit', 'context']);
  assert.deepEqual(ids('src/core/src/token-estimator.ts'), ['host', 'audit-test', 'audit', 'context', 'electron']);
  assert.deepEqual(ids('scripts/verify_project.mjs'), ['tools', 'host', 'electron', 'release']);
  assert.deepEqual(ids('scripts/verify_pr.mjs'), ['tools']);
  const wide = ['tools', 'host', 'audit-test', 'audit', 'context', 'electron', 'release'];
  for (const path of ['package.json', 'scripts/lib/module_graph.mjs', 'release/x.md', '.nvmrc',
    'src/shell/product/package.json', '.github/workflows/ci.yml', 'scripts/unknown.mjs']) assert.deepEqual(ids(path), wide);
  assert.equal(route(['native/x']).gaps.length, 1);
  const manifest = { scripts: { 'verify:pr': 'node scripts/verify_pr.mjs' } };
  assert.ok(aliasOnly('{"scripts":{}}', JSON.stringify(manifest)));
  assert.ok(!aliasOnly('{"scripts":{}}', JSON.stringify({ ...manifest, name: 'other' })));
}

function completeness() {
  const root = fixture('required-coverage');
  put(root, 'src/runner/tests/helper.ts', 'change\n');
  commit(root, 'src/runner/tests/helper.ts');
  const clean = cli(root, exec);
  assert.deepEqual(clean.commands.map(c => c.status), ['PASS', 'PASS', 'PASS', 'PASS']);
  for (const [mode, reason] of [['missing', 'COMMANDS_MISSING'], ['unexpected', 'EXCLUSION_INVALID'],
    ['skippedSuite', 'SUITE_SKIPPED'], ['narrow', 'TEST_COMMAND_INVALID']]) {
    const r = cli(root, exec, 1, mode);
    assert.equal(r.first_error, 'host/' + reason);
    const host = r.commands.find(c => c.id === 'host');
    assert.equal(host.exit_code, 0, 'reject incomplete summaries even if the process succeeded');
    assert.equal(host.status, 'FAIL');
    assert.equal(r.commands.at(-1).status, 'NOT_PERFORMED');
    const dir = join(root, r.receipt.directory);
    assert.equal(JSON.parse(fs.readFileSync(join(dir, 'pr-evidence.json'))).status, 'FAIL');
    assert.match(fs.readFileSync(join(dir, 'pr-evidence.md'), 'utf8'), /^# 开发机 FAIL/);
  }
}

function execution() {
  const root = fixture('execution');
  put(root, 'src/runner/tests/a.test.ts', 'a\n');
  commit(root, 'src/runner/tests/a.test.ts');
  for (const mode of ['fail', 'build']) {
    const report = cli(root, exec, 1, mode);
    assert.equal(report.commands.at(-1).status, 'NOT_PERFORMED');
    assert.ok(!fs.existsSync(join(root, 'outputs/consumer')));
  }
  const fake = cli(root, exec, 1, 'fakeCache');
  assert.equal(fake.first_error, 'host/UNEXPECTED_RESIDUE');
  assert.deepEqual(fake.commands.find(c => c.id === 'host').residue,
    [{ name: 'win7-agent-jest-cache', type: 'link', managed: false }]);
  const good = cli(root, exec);
  assert.ok(good.commands.at(-1).residue[0].managed);
  assert.ok(fs.existsSync(join(root, 'outputs/consumer')));
  assert.throws(() => inspectBuild(root, ['core']));
  fs.mkdirSync(join(root, 'src/core'), { recursive: true });
  fs.symlinkSync(join(root, 'src/runner/dist'), join(root, 'src/core/dist'), 'dir');
  assert.throws(() => inspectBuild(root, ['core']));
  const step = { selected: ['shell'], files: [batchTest], electron: true, build_modules: ['shell'] };
  const s = { environment: { node: process.version, platform: process.platform }, selected: ['shell'], build_modules: ['shell'],
    timings: [{ module: 'shell', phase: 'build', command: 'run build', status: 0, elapsed_ms: 1 }],
    test_runtime: { electron: '22.3.27', node: '16.17.1', modules: '110' }, excluded_checks: [],
    passed_test_modules: [], not_performed: [{ module: 'shell', file: batchTest, status: 'NOT_PERFORMED', reason: 'NATIVE_ABI_MISMATCH_BETTER_SQLITE3' }] };
  const line = obj => '[verify-timing] ' + JSON.stringify(obj);
  validateIntegration(step, line(s), () => true);
  assert.equal(step.status, 'NOT_PERFORMED');
  for (const patch of [{ timings: [] }, { not_performed: [] }, { test_runtime: { ...s.test_runtime, node: '16.17.2' } },
    { test_runtime: { ...s.test_runtime, modules: '115' } }]) {
    assert.throws(() => validateIntegration(step, line({ ...s, ...patch }), () => true));
  }
  assert.throws(() => validateIntegration(step, line(s) + '\n' + line(s)));
  assert.throws(() => validateIntegration(step, line(s), () => false));
  const tool = { flags: ['large'], totalTokens: 42, descriptionTokens: 2, propertyDescriptionTokens: 0,
    enumTokens: 0, schemaOverheadTokens: 40, paramCount: 0 };
  const audit = { surface: { mode: 'full', office: true, images: true }, tools: [tool], totals: { ...tool, toolCount: 1, flaggedCount: 1 } };
  assert.equal(validateAudit(JSON.stringify(audit)).totals.flaggedCount, 1);
  audit.totals.totalTokens++;
  assert.throws(() => validateAudit(JSON.stringify(audit)));
  const dist = join(temp, 'catalog');
  put(dist, 'a9-tools.js', "exports.a9ToolSpecs=()=>[{name:'fixture',description:'test',parameters:{type:'object',properties:{}}}];");
  const auditCli = (...args) => spawnSync(process.execPath, ['scripts/audit_tool_tokens.mjs', '--dist', dist, '--no-office', ...args],
    { cwd: dirname(dirname(fileURLToPath(import.meta.url))), env }).status;
  assert.equal(auditCli('--max-total', '1'), 1);
  assert.equal(auditCli('--max-total', 'bad'), 2);
}

async function streaming() {
  const lines = [], progress = [];
  const run = (source, options) => runProcess(process.execPath, ['-e', source], {
    cwd: temp, env, label: 'fixture', progress: value => progress.push(value), ...options,
  });
  const result = await run("const b=Buffer.from('中文\\r\\ntail');process.stdout.write(b.subarray(0,2));"
    + "setTimeout(()=>process.stdout.write(b.subarray(2)),20);console.error('# tests 42');"
    + "const t=setInterval(()=>{if(require('fs').existsSync('go'))clearInterval(t)},10);setTimeout(()=>process.exit(9),3000).unref()",
  { heartbeat: 20, onLine: (stream, line) => {
    if (stream === 'stdout') lines.push(line);
    if (line === '中文') put(temp, 'go', 'x');
  } });
  assert.equal(result.status, 0);
  assert.deepEqual(lines, ['中文', 'tail']);
  assert.ok(progress.some(line => line.includes('running')));
  assert.doesNotMatch(result.stdout, /tests 42/);
  assert.equal((await run("console.error('x'.repeat(5000))", { maxBuffer: 100 })).error, 'OUTPUT_LIMIT');
  assert.equal((await run("process.kill(process.pid,'SIGTERM')")).signal, 'SIGTERM');
  assert.equal((await runProcess(join(temp, 'absent'), [], { progress() {} })).error, 'SUBPROCESS_START_FAILED');
  if (process.platform !== 'win32') {
    const orphan = await run("require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},6000)'],{stdio:'ignore'}).unref()");
    assert.equal(orphan.error, 'DESCENDANT_SURVIVED');
    assert.ok(orphan.tree.closed);
  }
}

async function cleanup() {
  const root = fixture('cache'), second = fixture('leak');
  change(root); change(second);
  put(temp, 'sentinel', 'keep');
  const start = (cwd, mode) => {
    const child = spawn(process.execPath, ['scripts/verify_pr.mjs', '--json', '--execute'], { cwd,
      env: { ...env, MODE: mode }, stdio: ['ignore', 'pipe', 'ignore'] });
    let data = '';
    child.stdout.on('data', chunk => { data += chunk; });
    return { child, done: once(child, 'close').then(([status]) => ({ status, report: JSON.parse(data) })) };
  };
  const [one, two] = await Promise.all([start(root, '').done, start(second, 'leak').done]);
  assert.equal(one.status, 0);
  assert.equal(two.status, 1);
  assert.match(two.report.first_error, /RESIDUE/);
  for (const r of [one, two]) assert.ok(!fs.existsSync(join(temp, r.report.cleanup.root)));
  assert.equal(fs.readFileSync(join(temp, 'sentinel'), 'utf8'), 'keep');
  assert.equal(cli(root, exec, 1, 'escape').commands[1].residue[0].type, 'link');
  const sibling = cli(root, exec, 1, 'sibling');
  assert.equal(sibling.first_error, 'docs/UNEXPECTED_RESIDUE');
  assert.deepEqual(sibling.commands[1].residue, []);
  assert.equal(sibling.cleanup.residue[0].name, 'sibling');
  const pending = start(root, 'wait');
  try {
    for (let i = 0; i < 400 && !fs.existsSync(join(root, 'outputs/ready')); i++) await delay(25);
    assert.ok(fs.existsSync(join(root, 'outputs/ready')));
    assert.equal(cli(root, exec, 2).first_error, 'RUN_LOCKED');
  } finally { pending.child.kill('SIGTERM'); }
  const cancelled = await pending.done;
  assert.equal(cancelled.status, 143);
  assert.equal(cancelled.report.signal, 'SIGTERM');
  assert.ok(cancelled.report.cleanup.removed);
}

function hookEnvironment() {
  const root = fixture('hook'), other = fixture('other');
  const head = change(root);
  const gitDir = join(other, '.git');
  const vars = { GIT_DIR: gitDir, GIT_WORK_TREE: other, GIT_COMMON_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, 'index'),
    GIT_OBJECT_DIRECTORY: join(gitDir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDir, 'objects') };
  const r = cli(root, exec, 0, '', vars);
  assert.equal(r.before.head, head);
  assert.deepEqual(r.scans[0].paths, ['README.md']);
  assert.equal(r.commands[0].status, 'PASS');
}

function redaction() {
  const root = fixture('redaction');
  const controls = '\x7f\x80\x9f\u202a\u202e\u2066\u2069\u200e\u200f';
  const title = 'api_key=privateA apikey=privateB ' + controls + ' Authorization: Bearer privateC';
  put(root, decisions, '## ADR-0414 ' + title + '\n- Status: Accepted\n');
  put(root, index, '| ADR-0414 | ' + title + ' | Accepted |\n');
  commit(root, decisions, index);
  const r = cli(root, exec, 1, 'sensitive');
  const failures = r.commands[1].failures;
  assert.equal(failures.length, 2);
  const display = [r.scans[0].additions[0].title, ...failures].join(' ');
  assert.match(display, /redacted/);
  assert.doesNotMatch(display, /private[A-C]|[\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200e\u200f]/);
  put(root, 'unsafe' + controls + '.md', 'test');
  const text = execFileSync(process.execPath, ['scripts/verify_pr.mjs'], { cwd: root, env, encoding: 'utf8' });
  assert.match(text, /unsafe/);
  assert.doesNotMatch(text, /[\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200e\u200f]/);
}

function signalWindows() {
  const root = fixture('signals');
  change(root);
  // Interrupt real synchronous boundaries, including when there is no child to observe the signal.
  put(temp, 'hook.cjs', [
    "const fs=require('node:fs');let sent=false;",
    "for(const op of ['readFileSync','writeFileSync','rmSync']){const original=fs[op];",
    "fs[op]=function(path,...args){const result=original.call(fs,path,...args);",
    "if(!sent && fs.existsSync('outputs/verify-pr/.running') && typeof path==='string' && path.endsWith(process.env.MODE)){",
    "sent=true;process.kill(process.pid,'SIGINT');}return result}}",
  ].join('\n'));
  for (const phase of ['.nvmrc', '/0', 'pr-evidence.md']) {
    const child = spawnSync(process.execPath, ['--require', join(temp, 'hook.cjs'), 'scripts/verify_pr.mjs', '--execute', '--json'],
      { cwd: root, env: { ...env, MODE: phase }, encoding: 'utf8', timeout: 30000 });
    assert.ok(!fs.existsSync(join(root, 'outputs/verify-pr/.running')), phase);
    assert.equal(child.status, 130, phase + ' ' + child.stderr + child.stdout.slice(0, 500));
    const r = JSON.parse(child.stdout);
    assert.equal(r.signal, 'SIGINT');
    assert.equal(r.status, 'FAIL');
    assert.equal(r.first_error, 'CANCELLED');
    if (phase === '.nvmrc') assert.ok(r.commands.every(c => !c.started_utc));
    if (phase === '/0') {
      assert.equal(r.commands[0].status, 'PASS');
      assert.equal(r.commands[1].status, 'NOT_PERFORMED');
    }
    if (phase === 'pr-evidence.md') assert.ok(r.receipt && r.commands.every(c => c.status === 'PASS'));
    if (r.cleanup) assert.ok(r.cleanup.removed && !fs.existsSync(join(temp, r.cleanup.root)));
    const evidence = join(root, 'outputs/verify-pr', r.before.head);
    if (fs.existsSync(evidence)) {
      assert.ok(!fs.readdirSync(evidence).some(name => name.startsWith('.staging-')));
      if (r.receipt) assert.equal(JSON.parse(fs.readFileSync(join(root, r.receipt.directory, 'pr-evidence.json'))).status, 'FAIL');
    }
  }
}

function parentBoundary() {
  const root = fixture('release/frozen/checkout');
  change(root);
  assert.equal(cli(root, exec).status, 'PASS');
  assert.equal(cli(root, [...exec, '--evidence-dir', 'outputs/candidates/x'], 2).first_error, 'PROTECTED_PARENT');
}

async function evidence() {
  const root = fixture('evidence');
  change(root);
  const planned = cli(root);
  assert.equal(planned.status, 'NOT_PERFORMED');
  assert.ok(!fs.existsSync(join(root, 'outputs')));
  const a = cli(root, exec), b = cli(root, exec);
  assert.notEqual(a.run_id, b.run_id);
  const { receipt, ...data } = a;
  const folder = join(root, receipt.directory);
  const json = fs.readFileSync(join(folder, 'pr-evidence.json'));
  const md = fs.readFileSync(join(folder, 'pr-evidence.md'), 'utf8');
  assert.deepEqual(JSON.parse(json), data);
  assert.equal(sha256(json), receipt.json_sha256);
  assert.equal(sha256(md), receipt.markdown_sha256);
  assert.ok(md.includes(receipt.json_sha256) && md.startsWith('# 开发机 PASS'));
  assert.equal(git(root, 'status', '--porcelain'), '');
  cli(root, [...exec, '--evidence-dir', 'docs'], 2);
  fs.symlinkSync(temp, join(root, 'outputs/link'), 'dir');
  cli(root, [...exec, '--evidence-dir', 'outputs/link'], 2);
  assert.equal(cli(root, [...exec, '--evidence-dir', 'outputs/link/new'], 2).first_error, 'EVIDENCE_LINK_OR_FILE');
  assert.ok(!fs.existsSync(join(temp, 'new')));
  const visible = fixture('nonignored');
  put(visible, '.gitignore', 'outputs/verify-pr/\n');
  git(visible, 'update-ref', base, commit(visible, '.gitignore'));
  change(visible);
  assert.equal(cli(visible, [...exec, '--evidence-dir', 'outputs/not-ignored'], 2).first_error, 'PARENT_NOT_IGNORED');
  assert.ok(!fs.existsSync(join(visible, 'outputs/not-ignored')));
  cli(root, [...exec, '--evidence-dir', 'outputs/' + 'x'.repeat(256)], 2);
  const other = join(temp, 'external');
  // Keep the name and full reason independently readable even for a long archive replay.
  const name = 'historical replay: actual immutable R3 returns bind inherited build validator separately from current tools through the real factory and CLI';
  const reason = 'NOT_PERFORMED: set A9_WIN10_ARCHIVE_ROOT to a hash-verified archive restore';
  const example = structuredClone(data);
  example.commands[1].excluded_checks = [{ name, reason, status: 'NOT_PERFORMED' }];
  const preview = join(temp, 'preview');
  await publish(preview, example);
  const readable = fs.readFileSync(join(preview, example.before.head, example.run_id, 'pr-evidence.md'), 'utf8')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
  assert.ok(readable.includes(name) && readable.includes(reason));
  assert.match(readable, /应执行 2 .*实际启动 2 .*排除 1/);
  await assert.rejects(() => publish(other, data, (path, bytes, options) => {
    if (path.endsWith('.md')) throw new Error('INTERRUPTED');
    fs.writeFileSync(path, bytes, options);
  }), /INTERRUPTED/);
  assert.deepEqual(fs.readdirSync(join(other, data.before.head)), []);
}

try {
  for (const test of [documentConsumers, baseline, differences, conflicts, routes, execution, completeness, streaming, cleanup, evidence, hookEnvironment, redaction, signalWindows, parentBoundary]) {
    await test();
    console.log('PASS verify:pr ' + test.name);
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  assert.ok(!fs.existsSync(temp));
}
