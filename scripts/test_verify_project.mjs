import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, commandsFor, selectGroups, verifyGroups, releaseNotPerformed } from './verify_project.mjs';

assert.deepEqual(selectGroups([]), GROUPS);
assert.deepEqual(selectGroups(['--group', 'release', '--group', 'docs']), ['docs', 'release']);
for (const args of [['--group'], ['--quick'], ['--group', 'unknown'], ['--all', '--group', 'docs'],
  ['--group', 'docs', '--group', 'docs']]) assert.throws(() => selectGroups(args));
const calls = [];
const tap = '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
const success = verifyGroups(GROUPS, { log() {}, run: (_command, args) => {
  calls.push(args); return { status: 0, stdout: tap };
} });
assert.equal(success.status, 'PASS');
assert.equal(calls.filter((args) => args[0].endsWith('/verify_integration.mjs')).length, 1);
assert.ok(!calls.some((args) => args.includes('--quick')));
assert.deepEqual(success.groups.map((result) => result.status), ['PASS', 'PASS', 'PASS', 'PASS']);
assert.ok(calls[calls.length - 1].includes('--test'));
for (const stdout of ['', tap + '# tests 2\n', tap.replace('# fail 0\n', ''), tap + '# todo 0\n', tap.replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1'),
  tap.replace('# tests 1', '# tests 0'), tap.replace('# pass 1', '# pass 0').replace('# todo 0', '# todo 1')]) {
  const result = verifyGroups(['release'], { log() {}, run: () => ({ status: 0, stdout }) });
  assert.equal(result.status, 'FAIL');
}
for (const outcome of [{ status: 7 }, { status: null, signal: 'SIGTERM' }, { error: new Error('missing') }]) {
  let count = 0;
  const failed = verifyGroups(GROUPS, { log() {}, run() { count += 1; return outcome; } });
  assert.equal(count, 1);
  assert.equal(failed.status, 'FAIL');
  assert.deepEqual(failed.groups.map((result) => result.status), ['FAIL', 'NOT_PERFORMED', 'NOT_PERFORMED', 'NOT_PERFORMED']);
}
const historicalName = 'historical replay: native PS proof body comparison';
const historicalReason = 'NOT_PERFORMED: set A9_WIN10_ARCHIVE_ROOT to a hash-verified archive restore';
const historicalSkip = `ok 1 - ${historicalName} # SKIP ${historicalReason}\n`;
assert.equal(releaseNotPerformed(historicalSkip, { archiveRoot: '' })[0].category, 'HISTORICAL_ARCHIVE_UNAVAILABLE');
assert.equal(releaseNotPerformed(historicalSkip, { archiveRoot: '/restored' })[0].category, 'UNCLASSIFIED');
assert.equal(releaseNotPerformed(historicalSkip + historicalSkip, { archiveRoot: '' })[1].category, 'UNCLASSIFIED');
assert.equal(releaseNotPerformed(historicalSkip.replace('native PS proof body comparison', 'new rule'), { archiveRoot: '' })[0].category, 'UNCLASSIFIED');
assert.equal(releaseNotPerformed(historicalSkip.replace(historicalReason, 'different reason'), { archiveRoot: '' })[0].category, 'UNCLASSIFIED');
const platformSkip = 'ok 1 - Windows host gate rejects contradictory and unsupported runtime/registry facts # SKIP Windows PowerShell 5.1 NOT_PERFORMED\n';
assert.equal(releaseNotPerformed(platformSkip, { platform: 'darwin' })[0].category, 'TARGET_PLATFORM_UNAVAILABLE');
assert.equal(releaseNotPerformed(platformSkip, { platform: 'win32' })[0].category, 'UNCLASSIFIED');
const rcSkip = 'ok 1 - RC0708 candidate zip layout matches the scratch-rename extraction contract # SKIP candidate zip not built locally\n';
const skippedCounts = tap.replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1');
const applicable = verifyGroups(['release'], { log() {}, run: () => ({ status: 0, stdout: rcSkip + skippedCounts }) });
assert.equal(applicable.status, 'PASS');
assert.equal(applicable.groups[0].test_counts.pass, 0);
assert.equal(applicable.groups[0].not_performed[0].status, 'NOT_PERFORMED');
for (const stdout of [rcSkip + skippedCounts.replace('# skipped 1', '# skipped 0'),
  rcSkip + skippedCounts.replace('# tests 1', '# tests 2').replace('# todo 0', '# todo 1')]) {
  assert.equal(verifyGroups(['release'], { log() {}, run: () => ({ status: 0, stdout }) }).status, 'FAIL');
}
const root = mkdtempSync(join(tmpdir(), 'verify-project-中文 空格-'));
try {
  const directory = join(root, 'scripts', 'release', 'test');
  mkdirSync(directory, { recursive: true });
  assert.throws(() => commandsFor('release', root), /VERIFY_RELEASE_TESTS_MISSING/);
  writeFileSync(join(directory, 'z.test.mjs'), '', 'utf8');
  writeFileSync(join(directory, 'a.test.mjs'), '', 'utf8');
  writeFileSync(join(directory, 'fixture.mjs'), '', 'utf8');
  const commands = commandsFor('release', root);
  assert.deepEqual(commands[0][1], ['--test', join(directory, 'a.test.mjs'), join(directory, 'z.test.mjs')]);
  const unavailable = verifyGroups(['release'], { root: join(root, 'absent'), log() {} });
  assert.equal(unavailable.status, 'FAIL');
  // Real subprocesses prove exit-code and failed-launch propagation without running product builds.
  for (const command of [[process.execPath, ['-e', 'process.exit(9)']], [join(root, 'missing-node'), []]]) {
    const result = verifyGroups(['docs', 'product'], {
      log() {}, commands: () => [command], run: (executable, args, options) =>
        spawnSync(executable, args, { ...options, stdio: 'pipe' }),
    });
    assert.equal(result.status, 'FAIL');
    assert.equal(result.groups[1].status, 'NOT_PERFORMED');
  }
  const skipped = join(directory, 'skipped.test.mjs');
  writeFileSync(skipped, "import test from 'node:test';\ntest('missing required runtime', { skip: true }, () => {});\n", 'utf8');
  mkdirSync(join(root, 'scripts/lib'));
  for (const file of ['verify_project.mjs', 'lib/verify_process.mjs']) {
    copyFileSync(new URL('./' + file, import.meta.url), join(root, 'scripts', file));
  }
  const runCli = () => spawnSync(process.execPath, [realpathSync(join(root, 'scripts/verify_project.mjs')), '--group', 'release'], {
    cwd: root, encoding: 'utf8', timeout: 15000,
  });
  const failedCli = runCli();
  assert.equal(failedCli.status, 1);
  assert.equal(failedCli.stdout.match(/^\[verify-project-summary\]/gm)?.length, 1);
  assert.match(failedCli.stderr, /release start/);
  writeFileSync(skipped, "import test from 'node:test'; test('ran', () => {});\n");
  const passedCli = runCli();
  assert.equal(passedCli.status, 0, passedCli.stdout);
  assert.equal(passedCli.stdout.match(/^# tests /gm)?.length, 1);
  assert.equal(passedCli.stdout.match(/^\[verify-project-summary\]/gm)?.length, 1);
  writeFileSync(skipped, "import test from 'node:test';\ntest('missing required runtime', { skip: true }, () => {});\n", 'utf8');
  const partial = verifyGroups(['release'], {
    log() {}, commands: () => [[process.execPath, ['--test', skipped]]],
  });
  assert.equal(partial.status, 'FAIL');
  assert.equal(partial.groups[0].reason, 'RELEASE_TESTS_NOT_PERFORMED');
  assert.equal(partial.groups[0].test_counts.skipped, 1);
} finally { rmSync(root, { recursive: true, force: true }); }
const cli = fileURLToPath(new URL('./verify_project.mjs', import.meta.url));
const list = spawnSync(process.execPath, [cli, '--list'], { encoding: 'utf8' });
assert.equal(list.status, 0);
assert.deepEqual(JSON.parse(list.stdout).groups, GROUPS);
assert.equal(spawnSync(process.execPath, [cli, '--group', 'unknown'], { encoding: 'utf8' }).status, 1);
console.log('PASS: groups, real CLI, release discovery, single build, failure and downstream barriers');

// Default CI runs the tools group on push and pull_request, including the module-graph contract tests.
const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const packageScripts = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).scripts;
assert.equal(packageScripts['verify:tools'], 'node scripts/verify_project.mjs --group tools');
assert.ok(commandsFor('tools').some(([, args]) => args[0].endsWith('test_verify_pr.mjs')));
assert.ok(commandsFor('tools').some(([, args]) => args[0].endsWith('test_module_graph.mjs')));
assert.deepEqual(commandsFor('tools').filter(([, args]) => args[0] === '--test'), [
  [process.execPath, ['--test', ...[
    'release/validation/win7-alpha3/test/authority.test.mjs',
    'release/validation/win7-alpha3/test/deny-set.test.mjs',
    'release/validation/win7-alpha3/controller/test/controller.test.cjs',
    'win7-dev/test/channel.test.mjs',
    'win7-dev/test/a9-43-version.test.mjs',
    'win7-dev/test/a9-44-identity.test.mjs',
  ].map(file => join(repositoryRoot, 'scripts', file))]],
]);
const workflow = readFileSync(join(repositoryRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
assert.match(workflow, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n/m);
const jobs = workflow.slice(workflow.indexOf('\njobs:\n')).split(/\n(?= {2}[\w-]+:\n)/).slice(1);
const toolJobs = jobs.filter((job) => /^ {6}- (?:name: .+\n {8})?run: npm run verify:tools$/m.test(job));
assert.equal(toolJobs.length, 1, 'exactly one CI job runs npm run verify:tools');
const macos = jobs.find((job) => /^ {4}runs-on: macos-15$/m.test(job));
assert.match(macos, /run: npm run test:local\n {6}- name: [^\n]+\n(?: {8}#[^\n]*\n)* {8}run: node scripts\/verify_integration\.mjs --daily --runtime electron-node/);
// The tools group needs Node, git and the typescript locked in src/runner; every step runs
// unconditionally, only that lock file is installed and no lifecycle script runs.
assert.doesNotMatch(toolJobs[0], /^\s+(?:- )?(?:if|continue-on-error|permissions|env):/m);
assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
const installStep = 'npm ci --prefix src/runner --no-audit --no-fund --ignore-scripts';
const runSteps = [...toolJobs[0].matchAll(/^ {6}(?:- | {2})run: (.*)$/gm)].map(([, command]) => command);
assert.deepEqual(runSteps, ['node scripts/check_docs.mjs', installStep, 'npm run verify:tools']);
assert.deepEqual(toolJobs[0].match(/\bnpm (?:ci|install|i|exec)\b|\bnpx\b/g), ['npm ci']);
assert.match(toolJobs[0], /^ {10}node-version-file: \.nvmrc\n {10}cache: npm\n {10}cache-dependency-path: src\/runner\/package-lock\.json\n/m);
const runnerLock = JSON.parse(readFileSync(join(repositoryRoot, 'src', 'runner', 'package-lock.json'), 'utf8'));
const lockedTypescript = runnerLock.packages['node_modules/typescript'];
assert.match(lockedTypescript.version, /^5\.3\.\d+$/);
assert.match(lockedTypescript.integrity, /^sha512-/);
console.log('PASS: default CI runs verify:tools (module graph checks included) with only the locked src/runner packages and no lifecycle script');
