import assert from 'assert/strict';
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import * as moduleGraph from './lib/module_graph.mjs';

// Execute the real coordinator with controlled subprocess outcomes. No builds run.
const source = readFileSync(new URL('./verify_integration.mjs', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace('dirname(dirname(fileURLToPath(import.meta.url)))', "'/repo'");
const names = ['workspace', 'state', 'runner', 'git-adapter', 'gateway', 'core', 'shell'];
const selectedOrder = ['gateway', 'workspace', 'state', 'core', 'runner', 'git-adapter', 'shell'];
const electronVersions = { electron: '22.3.27', node: '16.17.1', modules: '110' };
const shellSources = {
  'tests/no-native.test.ts': "// import Database from 'better-sqlite3';\nconst fixture = 'better-sqlite3';",
  'tests/sqlite.test.ts': "import Database from 'better-sqlite3';",
  'tests/worker.test.ts': "const sqliteModule = require.resolve('better-sqlite3');",
};
function run({ quick = false, failBuild = false, failTest = false, missingDependency = false, scriptOverrides = {}, nativeBroken = false, args = [],
  platform = 'linux', env = {}, execPath = '/usr/bin/node', caseInsensitiveFs = false,
  dependencyScan = { violations: [] }, securityScan = { checkedFiles: 1, violations: [] }, scanFixtureRoot = null, electronMissing = false,
  packageElectronVersion = '22.3.27', probe = { status: 0, stdout: JSON.stringify(electronVersions) },
  shellDiscovery = { status: 0, stdout: JSON.stringify(Object.keys(shellSources).map((file) => '/repo/src/shell/' + file)) },
} = {}) {
  const calls = [];
  const scans = [];
  const created = [];
  const removed = [];
  const errors = [];
  const logs = [];
  const writtenFiles = new Set();
  let tempSequence = 0;
  let cleanup;
  const exit = new Error('exit');
  const mockProcess = {
    argv: ['node', 'verify', ...(quick ? ['--quick'] : []), ...args], platform, env, execPath,
    version: 'v22.0.0', versions: { modules: '127' }, exitCode: 0,
    once(event, listener) { assert.equal(event, 'exit'); cleanup = listener; },
    exit(code) { this.exitCode = code; throw exit; },
  };
  try {
    vm.runInNewContext(source, {
      ...moduleGraph,
      // The real scanner is covered by test_module_graph.mjs; here only its verdict is controlled.
      // scanFixtureRoot runs the real scanner on a fixture tree instead of a fixed verdict.
      scanModuleDependencies: (root) => {
        scans.push(root);
        return scanFixtureRoot ? moduleGraph.scanModuleDependencies(scanFixtureRoot) : dependencyScan;
      },
      scanSecurityGuards: () => securityScan,
      process: mockProcess,
      console: { log(message) { logs.push(String(message)); }, error(message) { errors.push(String(message)); } },
      join: (...parts) => parts.join('/'),
      dirname: (file) => file.slice(0, file.lastIndexOf('/')),
      basename: (file) => file.slice(file.lastIndexOf('/') + 1),
      relative, sep,
      tmpdir: () => '/system-temp',
      mkdtempSync: (prefix) => {
        const dir = `${prefix}${++tempSequence}`;
        created.push(dir);
        return dir;
      },
      writeFileSync: (file) => { writtenFiles.add(file); },
      unlinkSync: (file) => { writtenFiles.delete(file); },
      rmSync: (target, options) => { removed.push({ target, options }); },
      createRequire: () => () => {
        if (nativeBroken) throw new Error('was compiled against a different Node.js version');
        return class { close() {} };
      },
      existsSync: (file) => {
        if (file.endsWith('/CASE-PROBE')) return caseInsensitiveFs && writtenFiles.has(file.replace(/CASE-PROBE$/, 'case-probe'));
        if (electronMissing && file.startsWith('/repo/node_modules/electron/')) return false;
        return !(missingDependency && file === '/repo/src/runner/node_modules');
      },
      readFileSync(file) {
        if (file === '/repo/node_modules/electron/package.json') {
          return JSON.stringify({ version: packageElectronVersion });
        }
        if (file.endsWith('/package.json')) {
          const [, , , name] = file.split('/');
          const { scripts } = JSON.parse(readFileSync(new URL(`../src/${name}/package.json`, import.meta.url), 'utf8'));
          return JSON.stringify({ scripts: { ...scripts, ...scriptOverrides[name] } });
        }
        return shellSources[file.replace('/repo/src/shell/', '')]
          ?? readFileSync(new URL(`../${file.slice('/repo/'.length)}`, import.meta.url), 'utf8');
      },
      spawnSync: (command, args, options) => {
        calls.push({ name: options.cwd.split('/').pop(), command, args, env: options.env, shell: options.shell });
        if (args[0] === '-p') return probe;
        if (args.includes('--listTests')) return shellDiscovery;
        if (failBuild && options.cwd.endsWith('/runner') && args[1] === 'build') return { status: 1 };
        if (failTest && options.cwd.endsWith('/runner') && args[0] === 'test') return { status: 1 };
        return { status: 0 };
      },
    });
  } catch (error) { if (error !== exit) throw error; }
  finally { cleanup?.(); }
  return { calls, exitCode: mockProcess.exitCode, created, removed, errors, logs, scans };
}
const full = run();
assert.equal(full.exitCode, 0);
assert.equal(full.created.length, 1);
const verifyTempDir = full.created[0];
assert.match(verifyTempDir, /^\/system-temp\/win7-verify-/);
assert.ok(full.calls.every(({ env }) => env.TMPDIR === verifyTempDir && env.TMP === verifyTempDir && env.TEMP === verifyTempDir));
assert.equal(full.removed.length, 1);
assert.equal(full.removed[0].target, verifyTempDir);
assert.equal(full.removed[0].options.recursive, true);
assert.equal(full.removed[0].options.force, true);
const fullTestCalls = full.calls.filter(({ args }) => args[0] === 'test');
assert.ok(fullTestCalls.length > 0);
for (const { args } of fullTestCalls) {
  const cacheIndex = args.indexOf('--cacheDirectory');
  assert.ok(cacheIndex > 1);
  const cacheDir = args[cacheIndex + 1];
  assert.ok(cacheDir.startsWith('/system-temp/'));
  assert.ok(!cacheDir.startsWith(verifyTempDir));
}
const firstTest = full.calls.findIndex(({ args }) => args[0] === 'test');
assert.equal(firstTest, names.length);
assert.deepEqual(full.calls.slice(0, firstTest).filter(({ args }) => args[1] === 'build').map(({ name }) => name), names);
assert.deepEqual(full.calls.slice(firstTest).map(({ name }) => name), selectedOrder);
const quick = run({ quick: true });
assert.equal(quick.exitCode, 0);
assert.equal(quick.calls.length, names.length);
assert.ok(quick.calls.every(({ args }) => args[0] !== 'test'));
for (const options of [{ failBuild: true }, { missingDependency: true }]) {
  const failed = run(options);
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.calls.every(({ args }) => args[0] !== 'test'));
  assert.equal(failed.created.length, 1);
  assert.deepEqual(failed.removed.map(item => item.target), failed.created);
}
const failedTest = run({ failTest: true });
assert.equal(failedTest.exitCode, 1);
assert.ok(failedTest.calls.some(({ args }) => args[0] === 'test'));
assert.equal(failedTest.created.length, 1);
assert.deepEqual(failedTest.removed.map(item => item.target), failedTest.created);
console.log('PASS: build-before-test, quick mode, failed build/test and missing dependency barriers');
console.log('PASS: TMPDIR/TMP/TEMP scoped to one run directory, deleted on success or failure, Jest cache kept outside');

const runner = run({ args: ['--module', 'runner', '--test-file', 'tests/actual.test.ts'] });
assert.equal(runner.exitCode, 0);
assert.deepEqual(runner.calls.map(({ name }) => name), ['runner', 'runner']);
assert.ok(runner.calls[1].args.includes('--runTestsByPath'));
const runnerCacheIndex = runner.calls[1].args.indexOf('--cacheDirectory');
assert.ok(runnerCacheIndex > 1);
assert.ok(!runner.calls[1].args[runnerCacheIndex + 1].startsWith(runner.created[0]));
const shell = run({ quick: true, args: ['--module', 'shell'] });
assert.deepEqual(shell.calls.filter(({ args }) => args[1] === 'build').map(({ name }) => name), names);
const daily = run({ args: ['--daily', '--module', 'workspace'] });
assert.ok(daily.calls[1].args.includes('--testPathIgnorePatterns'));
assert.ok(!run({ args: ['--module', 'workspace'] }).calls[1].args.includes('--testPathIgnorePatterns'));
const dailyShell = run({ args: ['--daily', '--module', 'shell'] }).calls.find(({ args }) => args[0] === 'test');
const namePattern = dailyShell.args[dailyShell.args.indexOf('--testNamePattern') + 1];
assert.ok(!new RegExp(namePattern, 'i').test('A9-39 phase 2 fixed secrets contract B2-A37-02 required fields reject absence and wrong types before comparison'));
assert.ok(new RegExp(namePattern, 'i').test('A9-39 phase 2 fixed secrets contract B2-A37-02 requires a typed envelope and matching case identity'));
const shellFile = run({ args: ['--daily', '--module', 'shell', '--test-file', 'tests/actual.test.ts'] }).calls.find(({ args }) => args[0] === 'test');
assert.ok(!shellFile.args.includes('--testNamePattern'));
assert.ok(!run({ args: ['--module', 'shell'] }).calls.some(({ args }) => args.includes('--testNamePattern')));
for (const module of ['state', 'shell']) {
  const broken = run({ nativeBroken: true, args: ['--module', module] });
  assert.equal(broken.exitCode, 1);
  assert.ok(broken.calls.every(({ args }) => args[0] !== 'test'));
}
const gatewayWithoutSqlite = run({ nativeBroken: true, args: ['--module', 'gateway'] });
assert.equal(gatewayWithoutSqlite.exitCode, 0);
assert.deepEqual(gatewayWithoutSqlite.calls.filter(({ args }) => args[0] === 'test').map(({ name }) => name), ['gateway']);
assert.equal(run({ nativeBroken: true, args: ['--module', 'runner'] }).exitCode, 0);
assert.equal(run({ nativeBroken: true, quick: true }).exitCode, 0);
for (const args of [['--module', 'unknown'], ['--test-file', 'tests/x.test.ts'], ['--module', 'core', '--test-file', '../x.test.ts'],
  ['--unknown'], ['--runtime'], ['--runtime', 'node'], ['--runtime', 'electron-node', '--runtime', 'electron-node'],
  ['--quick', '--runtime', 'electron-node']]) {
  const invalid = run({ args });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.created.length, 0);
}

const withElectron = ['--runtime', 'electron-node'];
const electron = run({ args: ['--daily', ...withElectron], nativeBroken: true,
  env: { NODE_OPTIONS: '--import ./host-only.mjs', node_options: '--host-only', OTHER: 'keep' } });
const testCommands = result => result.calls.filter(({ args }) => args[0]?.endsWith('/run_jest_electron_node.cjs') && !args.includes('--listTests'));
const timing = result => JSON.parse(result.logs.find(line => line.startsWith('[verify-timing] ')).slice('[verify-timing] '.length));
assert.equal(electron.exitCode, 0);
const electronTests = testCommands(electron);
assert.deepEqual(electronTests.map(({ name }) => name), ['gateway', 'workspace', 'core', 'runner', 'git-adapter', 'shell']);
const launchers = electron.calls.filter(({ command }) => command === '/repo/node_modules/electron/dist/electron');
assert.equal(launchers.length, 8, 'runtime probe, Jest discovery, six test commands');
assert.ok(launchers.every(({ env, shell }) => env.ELECTRON_RUN_AS_NODE === '1' && env.WIN7_VERIFY_HOST_NODE === '/usr/bin/node'
  && !Object.keys(env).some(key => key.toUpperCase() === 'NODE_OPTIONS') && env.OTHER === 'keep' && shell === false));
assert.ok(electron.calls.filter(({ args }) => args[0] === 'run')
  .every(({ command, env }) => command === 'npm' && env.ELECTRON_RUN_AS_NODE === undefined && env.NODE_OPTIONS));
const shellElectronTest = electronTests.find(({ name }) => name === 'shell');
assert.ok(shellElectronTest.args.includes('--testNamePattern'));
assert.deepEqual(Array.from(shellElectronTest.args.slice(shellElectronTest.args.indexOf('--runTestsByPath') + 1)), ['tests/no-native.test.ts']);
const reason = 'NATIVE_ABI_MISMATCH_BETTER_SQLITE3';
assert.deepEqual(timing(daily).timings.map(t => t.phase), ['build', 'test']);
assert.deepEqual(timing(daily).excluded_checks.map(c => c.reason), ['DAILY_SLOW', 'CASE_SENSITIVE_FILESYSTEM']);
assert.deepEqual(timing(run({ args: ['--module', 'workspace'] })).excluded_checks, []);
assert.deepEqual(timing(electron).test_runtime, electronVersions);
assert.deepEqual(timing(electron).passed_test_modules, electronTests.map(({ name }) => name));
assert.deepEqual(timing(electron).not_performed, [
  { module: 'state', status: 'NOT_PERFORMED', reason },
  { module: 'shell', file: 'tests/sqlite.test.ts', status: 'NOT_PERFORMED', reason },
  { module: 'shell', file: 'tests/worker.test.ts', status: 'NOT_PERFORMED', reason },
]);
assert.equal(electron.logs.filter(line => line.includes(reason) && line.startsWith('[verify] NOT_PERFORMED')).length, 3);

const nativeFile = run({ args: [...withElectron, '--module', 'shell', '--test-file', 'tests/sqlite.test.ts'] });
assert.equal(nativeFile.exitCode, 0);
assert.deepEqual(timing(nativeFile).passed_test_modules, []);
assert.deepEqual(timing(nativeFile).not_performed, [
  { module: 'shell', file: 'tests/sqlite.test.ts', status: 'NOT_PERFORMED', reason },
]);
assert.equal(testCommands(nativeFile).length, 0);
assert.equal(nativeFile.calls.some(({ args }) => args.includes('--listTests')), false);

for (const [options, failure] of [
  [{ electronMissing: true }, 'VERIFY_ELECTRON_RUNTIME_MISSING'],
  [{ packageElectronVersion: '23.0.0' }, 'VERIFY_ELECTRON_PACKAGE_VERSION_MISMATCH'],
  [{ probe: { status: 1, stderr: 'bad option' } }, 'VERIFY_ELECTRON_NODE_PROBE_FAILED'],
  [{ probe: { status: 0, stdout: 'not JSON' } }, 'VERIFY_ELECTRON_NODE_IDENTITY_INVALID'],
  [{ probe: { status: 0, stdout: JSON.stringify({ electron: '22.3.27' }) } }, 'VERIFY_ELECTRON_NODE_VERSION_MISMATCH'],
  [{ probe: { status: 0, stdout: JSON.stringify({ ...electronVersions, node: '20.17.0' }) } }, 'VERIFY_ELECTRON_NODE_VERSION_MISMATCH'],
  [{ probe: { status: 0, stdout: JSON.stringify({ ...electronVersions, node: '16.20.2' }) } }, 'VERIFY_ELECTRON_NODE_VERSION_MISMATCH'],
  [{ probe: { status: 0, stdout: JSON.stringify({ ...electronVersions, modules: '115' }) } }, 'VERIFY_ELECTRON_NODE_VERSION_MISMATCH'],
]) {
  const failed = run({ ...options, args: withElectron });
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.errors.some(line => line.includes(failure)));
  assert.equal(failed.calls.some(({ args }) => args[0] === 'run'), false);
  assert.equal(testCommands(failed).length, 0);
}
const discoveryFailed = run({ args: [...withElectron, '--module', 'shell'], shellDiscovery: { status: 1 } });
assert.equal(discoveryFailed.exitCode, 1);
assert.equal(testCommands(discoveryFailed).length, 0);
assert.ok(discoveryFailed.errors.some(line => line.includes('VERIFY_SHELL_TEST_DISCOVERY_FAILED')));
const discoveryOutside = run({ args: [...withElectron, '--module', 'shell'], shellDiscovery: {
  status: 0, stdout: JSON.stringify(['/repo/src/state/tests/incorrect.test.ts']),
} });
assert.equal(discoveryOutside.exitCode, 1);
assert.ok(discoveryOutside.errors.some(line => line.includes('VERIFY_SHELL_TEST_PATH_INVALID')));
console.log('PASS: scoped builds, exact test paths, explicit slow exclusions, native ABI barrier and full regression retained');

for (const scripts of [
  { lint: 'tsc --noEmit && check-js' },
  { build: 'build-without-typecheck' },
  { prelint: 'check-inputs' },
  { postlint: 'check-results' },
]) {
  const custom = run({ scriptOverrides: { runner: scripts }, args: ['--module', 'runner'] });
  assert.deepEqual(custom.calls.map(({ args }) => args[1]), ['lint', 'build', '--']);
}
console.log('PASS: exact duplicate checks run once; custom scripts, lint hooks and unknown builds keep lint');

// Windows: never spawn npm.cmd without a shell (EINVAL since CVE-2024-27980); run npm-cli.js with this Node.
assert.deepEqual(run({ args: ['--module', 'runner'] }).calls.map(({ command, args }) => [command, args[0]]), [['npm', 'run'], ['npm', 'test']]);
const windowsNode = 'C:/node/node.exe';
const fromNpmRun = run({ platform: 'win32', execPath: windowsNode, env: { npm_execpath: 'C:/npm/bin/npm-cli.js' }, args: ['--module', 'runner'] });
assert.equal(fromNpmRun.exitCode, 0);
assert.deepEqual(fromNpmRun.calls.map(({ command, args, shell }) => [command, args[0], args[1], shell]),
  [[windowsNode, 'C:/npm/bin/npm-cli.js', 'run', false], [windowsNode, 'C:/npm/bin/npm-cli.js', 'test', false]]);
for (const env of [{}, { npm_execpath: 'C:/yarn/bin/yarn.js' }]) {
  const direct = run({ platform: 'win32', execPath: windowsNode, env, args: ['--module', 'runner'] });
  assert.equal(direct.exitCode, 0);
  assert.ok(direct.calls.every(({ command, args }) => command === windowsNode && args[0] === 'C:/node/node_modules/npm/bin/npm-cli.js'));
}
assert.ok(run({ args: ['--daily', '--module', 'workspace'], caseInsensitiveFs: false }).calls.find(({ args }) => args[0] === 'test').args.includes('--testNamePattern'));
assert.ok(!run({ args: ['--daily', '--module', 'workspace'], caseInsensitiveFs: true }).calls.find(({ args }) => args[0] === 'test').args.includes('--testNamePattern'));
console.log('PASS: Windows runs npm-cli.js with the current Node and preserves case-sensitive skip behavior');

assert.deepEqual(full.scans, ['/repo']);
assert.deepEqual(quick.scans, ['/repo']);
for (const dependencyScan of [
  { violations: [{ rule: 'build-closure', where: 'src/runner/tests/x.test.ts:3', target: 'src/state/dist' }] },
  { violations: [{ rule: 'reverse-layer', where: 'src/gateway/tests/x.test.ts:1', target: 'src/shell/product/a9-agent-runtime' }] },
]) {
  for (const quickMode of [false, true]) {
    const guarded = run({ quick: quickMode, dependencyScan });
    assert.equal(guarded.exitCode, 1);
    assert.ok(guarded.calls.every(({ args }) => args[1] !== 'build' && args[0] !== 'test'));
    assert.ok(guarded.errors.some((line) => line.includes('模块依赖方向') && line.includes(dependencyScan.violations[0].where)));
  }
}
console.log('PASS: dependency-direction guard runs before any build and fails on closure and reverse-layer violations');

// Real scanner, real coordinator: a fixture repository whose runner test references state/dist
// (runner's closure is runner only). `npm run build` is `verify_integration.mjs --quick`.
const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
// The docs CI job installs only src/runner, so the real probe is applicable
// when this checkout has installed the locked Electron package.
const electronPackage = join(repositoryRoot, 'node_modules', 'electron');
if (existsSync(join(electronPackage, 'package.json'))) {
  const launcher = process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron'
    : process.platform === 'win32' ? 'electron.exe' : 'electron';
  const fixture = 'if (structuredClone({ answer: 42 }).answer !== 42) process.exit(1);';
  const host = spawnSync(process.execPath, ['-e', fixture], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(host.status, 0, host.stderr);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'NODE_OPTIONS') delete env[key];
  const electronBinary = join(electronPackage, 'dist', launcher);
  const identity = spawnSync(electronBinary, ['-p', 'JSON.stringify(process.versions)'], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(identity.status, 0, identity.stderr || identity.error?.message);
  const actual = JSON.parse(identity.stdout);
  for (const [key, value] of Object.entries(electronVersions)) assert.equal(actual[key], value);
  const incompatible = spawnSync(electronBinary, ['-e', fixture], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(incompatible.status, 1, incompatible.stderr);
  assert.match(incompatible.stderr, /ReferenceError: structuredClone is not defined/);
  console.log(`PASS: structuredClone succeeds on Node ${process.versions.node} and is unavailable on Electron ${actual.electron} / Node ${actual.node}`);
  const cache = mkdtempSync(join(tmpdir(), 'win7-jest-probe-'));
  try {
    const discovery = spawnSync(electronBinary, [join(repositoryRoot, 'scripts', 'lib', 'run_jest_electron_node.cjs'),
      '--cacheDirectory', join(cache, 'win7-agent-jest-cache'), '--listTests', '--json', '--runInBand'], { cwd: join(repositoryRoot, 'src', 'workspace'), env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(discovery.status, 0, discovery.stderr || discovery.signal || discovery.error?.message);
    assert.ok(JSON.parse(discovery.stdout).some(file => file.endsWith('atomic.test.ts')));
  } finally { rmSync(cache, { recursive: true, force: true }); }
  console.log('PASS: Electron Node lists Workspace suites and exits cleanly');
} else {
  console.log('NOT_PERFORMED: structuredClone Electron counterexample requires the locally installed Electron 22.3.27');
}
let blockedCount = 0;
let builtCount = 0;
const fixture = mkdtempSync(join(tmpdir(), 'verify-dependency-guard-'));
try {
  for (const file of ['scripts/verify_integration.mjs', 'scripts/lib/module_graph.mjs', 'scripts/lib/security_guards.mjs', 'src/core/src/state-machine.ts',
    'src/core/src/runtime.ts', 'src/core/src/loop-control.ts', 'src/core/src/policy.ts', 'src/workspace/src/apply.ts',
    'src/runner/src/runner.ts', 'src/git-adapter/src/adapter.ts']) {
    mkdirSync(dirname(join(fixture, file)), { recursive: true });
    copyFileSync(join(repositoryRoot, file), join(fixture, file));
  }
  for (const name of moduleGraph.MODULES) mkdirSync(join(fixture, 'src', name), { recursive: true });
  mkdirSync(join(fixture, 'src/runner/node_modules'), { recursive: true });
  // The guard parses with the locked typescript; link the installed copy ('junction' needs no privilege on Windows).
  const typescriptLink = join(fixture, 'src/runner/node_modules/typescript');
  const linkTypescript = () => symlinkSync(join(repositoryRoot, 'src/runner/node_modules/typescript'), typescriptLink, 'junction');
  linkTypescript();
  mkdirSync(join(fixture, 'src/runner/tests'), { recursive: true });
  writeFileSync(join(fixture, 'src/runner/package.json'),
    JSON.stringify({ name: 'fixture-runner', private: true, scripts: { build: "node -e \"require('fs').writeFileSync('built.marker', '1')\"" } }));
  const fixtureTemp = join(fixture, 'tmp');
  mkdirSync(fixtureTemp);
  const marker = join(fixture, 'src/runner/built.marker');
  const verify = (testSource, file = 'src/runner/tests/x.test.ts') => {
    rmSync(marker, { force: true });
    writeFileSync(join(fixture, file), testSource);
    const result = spawnSync(process.execPath, [join(fixture, 'scripts/verify_integration.mjs'), '--quick', '--module', 'runner'], {
      encoding: 'utf8', env: { ...process.env, TMPDIR: fixtureTemp, TMP: fixtureTemp, TEMP: fixtureTemp },
    });
    assert.deepEqual(readdirSync(fixtureTemp), [], 'coordinator left a run directory behind');
    return { status: result.status, stderr: result.stderr, built: existsSync(marker) };
  };

  // End-to-end proof that the guard stops before the build (or lets it run) per kind of source; every
  // syntax counterexample itself is checked in memory by test_module_graph.mjs. `state` is a sibling
  // outside runner's closure.
  const stateRef = "require('../../state/dist')";
  const choice = `/'/.test(s) ? ${stateRef} : /'/.test(s)`;
  const pathLikeRegex = "/'..\\/..\\/state\\/dist'/.test(s)";
  const LS = String.fromCharCode(0x2028);
  const testTs = 'src/runner/tests/x.test.ts';
  const testJs = 'src/runner/tests/y.test.js';
  const blockedCases = [
    ["import { s } from './../../state/dist';\n", 1], ["\n\nconst s = import('../../state/dist');\n", 3], ["export { s } from '../../state/dist';\n", 1],
    ["const s = require('..\\\\..\\\\state\\\\dist');\n", 1],
    // Rounds 2, 6 and 8: division and a comment ended by U+2028, a syntax error, a block after a line break.
    [`let n = 1; // note${LS}const s = n++ / Number(${stateRef}.n) / 2;\n`, 1], [`const r = x as Foo < 10\nconst s = (1 / Number(${stateRef}.n) / 2);\n`, 2],
    [`o.a\n{ const q = 1; }\n/'/.test(s); ${stateRef};\n`, 3],
    // Round 9 (P2-1..P2-7).
    [`async function af(c, s) {\n  (c ? await /'/.test(s) : [1]); ${stateRef};\n}\n`, 2],
    [`async function f(c: any, a: any, await: any, s: any) {\n  return c ? (a = await ${choice}) : 0;\n}\n`, 2],
    [`import './local'\na = 1\nawait ${choice};\n`, 3],
    [`const f = async (x: any): ({ [K in keyof T]: U }) => {\n  return 1 / Number(${stateRef}.n) / 2;\n};\n`, 2],
    [`function g(z, s, await, b) {\n  switch (z) { case async (x) => 1: await / 1, b = ${choice}; }\n}\n`, 2],
    [`function* g() {\n  const f = (a = yield / 1, b = ${choice}) /* c */ => 1;\n}\n`, 2],
    [`const r = a < (b in c) > ${choice};\n`, 1],
    [`async function g(z, s) { switch (z) { case (x) => 1: await ${choice}; } }\n`, 1, testJs],
  ];
  for (const [source, line, file = testTs] of blockedCases) {
    const blocked = verify(source, file);
    rmSync(join(fixture, file));
    assert.equal(blocked.status, 1, source);
    assert.equal(blocked.built, false, `build ran before the guard failed: ${source}`);
    assert.ok(blocked.stderr.includes(`build-closure ${file}:${line} -> src/state/dist`), blocked.stderr);
    blockedCount += 1;
  }
  const builtCases = [
    ["// const old = require('../../state/dist');\n/* import { x } from '../../state/dist'; */\nexport {};\n"],
    ["if (process.env.X) /'..\\/..\\/state\\/dist'/.test('');\nexport {};\n"],
    ['const tag = (s: TemplateStringsArray) => s.raw;\nexport const t = [tag`\\unicode`, tag`\\x1`, tag`\\u{110000}`];\n'],
    [`async function f(c: any, a: any, await: any, s: any) {\n  return c ? (a = await ${pathLikeRegex}) : 0;\n}\n`],
    [`const r = a < (b in c) > ${pathLikeRegex};\n`],
    [`async function g(z, s) { switch (z) { case (x) => 1: await ${pathLikeRegex}; } }\n`, testJs],
  ];
  for (const [source, file = testTs] of builtCases) {
    const built = verify(source, file);
    rmSync(join(fixture, file));
    assert.equal(built.status, 0, `${source}\n${built.stderr}`);
    assert.equal(built.built, true);
    builtCount += 1;
  }
  // Every suffix tsc compiles under runner's tsconfig is production code.
  for (const file of ['src/runner/src/x.cts', 'src/runner/src/x.mts']) {
    const blocked = verify("const s = require('../../state/dist');\n", file);
    rmSync(join(fixture, file));
    assert.equal(blocked.status, 1, file);
    assert.equal(blocked.built, false, file);
    assert.ok(blocked.stderr.includes(`production-isolation ${file}:1 -> src/state/dist`), blocked.stderr);
  }
  // Test all five previously exempt edges through the real build entry point.
  const formerExceptions = [
    ['src/gateway/tests/a9-05-journeys.test.ts', 'a9-agent-runtime'],
    ['src/state/tests/a9-66-history-scope-and-keyset.test.ts', 'a9-history'],
    ['src/state/tests/a9-66-history-search-async.test.ts', 'a9-history'],
    ['src/state/tests/a9-66-provider-context-async.test.ts', 'a9-agent-runtime'],
    ['src/state/tests/a9-history-search.test.ts', 'a9-history'],
  ];
  for (const [file, entry] of formerExceptions) {
    mkdirSync(dirname(join(fixture, file)), { recursive: true });
    writeFileSync(join(fixture, file), "require('../../shell/product/" + entry + "');\n");
  }
  const reverseBlocked = verify('export {};\n');
  assert.equal(reverseBlocked.status, 1);
  assert.equal(reverseBlocked.built, false);
  for (const [file, entry] of formerExceptions) {
    assert.ok(reverseBlocked.stderr.includes('reverse-layer ' + file + ':1 -> src/shell/product/' + entry), reverseBlocked.stderr);
    rmSync(join(fixture, file));
  }
  console.log('PASS: the real build guard rejects all five formerly exempt reverse references');

  copyFileSync(join(repositoryRoot, 'src/shell/package.json'), join(fixture, 'src/shell/package.json'));
  const guardVariants = [
    ["const s = require('..\\\\..\\\\STATE\\\\Dist');\n", testTs, 'build-closure src/runner/tests/x.test.ts:1 -> src/STATE/Dist'],
    ["const r = require('../../Shell/Product/a9-agent-runtime');\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/Shell/Product/a9-agent-runtime'],
    ["import '@win7-agent/state/dist';\n", testTs, 'build-closure src/runner/tests/x.test.ts:1 -> src/state/dist'],
    ["const r = require.resolve(('@win7-agent/shell/product/a9-agent-runtime'));\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/a9-agent-runtime'],
    ["const r = require['resolve']('@win7-agent/shell/product/a9-agent-runtime');\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/a9-agent-runtime'],
    ["const r = require.resolve(String.raw`@win7-agent\\shell\\product\\a9-agent-runtime`);\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/a9-agent-runtime'],
    ["const r = require(('@win7-agent/shell/product/a9-agent-runtime' as string)!);\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/a9-agent-runtime'],
    ["const r = module['require']('@win7-agent/shell/product/a9-agent-runtime');\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/a9-agent-runtime'],
    ["const s = require.resolve('@win7-agent/shell/../../../src/state/dist');\n", testTs, 'build-closure src/runner/tests/x.test.ts:1 -> src/state/dist'],
    ["const s = require.resolve('../../../node_modules/@win7-agent/shell/../../src/state/dist');\n", testTs, 'build-closure src/runner/tests/x.test.ts:1 -> src/state/dist'],
    ["import '@win7-agent/state/src/a9-persistence';\n", 'src/runner/src/x.mts', 'production-isolation src/runner/src/x.mts:1 -> src/state/src/a9-persistence'],
  ];
  for (const [source, file, expected] of guardVariants) {
    const blocked = verify(source, file);
    rmSync(join(fixture, file));
    assert.equal(blocked.status, 1, source);
    assert.equal(blocked.built, false, `build ran before the guard failed: ${source}`);
    assert.ok(blocked.stderr.includes(expected), blocked.stderr);
  }
  for (const safeSource of [
    "const note = '@win7-agent/state/dist';\nconst raw = f(String.raw`@win7-agent/shell/product/a9-agent-runtime`);\nexport { note, raw };\n",
    "const cfg = require('@win7-agent/shell');\nexport { cfg };\n",
  ]) {
    const allowed = verify(safeSource, testTs);
    rmSync(join(fixture, testTs));
    assert.equal(allowed.status, 0, `${safeSource}\n${allowed.stderr}`);
    assert.equal(allowed.built, true);
  }
  writeFileSync(join(fixture, 'src/shell/package.json'), JSON.stringify({
    name: '@win7-agent/shell',
    main: './product/private.cjs',
    exports: {
      '.': './jest.config.js',
      './blocked': null,
      './cond-null': { default: null, require: './product/private.cjs' },
      './product/a9-agent-runtime.js': './jest.config.js',
      './product/private': null,
      './product/private.cjs': null,
      './public': './product/private.cjs',
      './req': { module: './jest.config.js', import: './jest.config.js', require: './product/private.cjs' },
      './feature/*.cjs': null,
      './feature/*': './product/*.cjs',
      './raw/*': './*/product/a.cjs',
      './feat/*': null,
      './*': './product/*.js',
    },
  }));
  mkdirSync(join(fixture, 'src/shell/product'), { recursive: true });
  writeFileSync(join(fixture, 'src/shell/product/private.d.ts'), 'export type X = number;\n');
  writeFileSync(join(fixture, 'src/shell/product/private.d.cts'), 'export type Y = number;\n');
  const remappedSafe = verify([
    "import '@win7-agent/shell/product/a9-agent-runtime.js';",
    "import '@win7-agent/shell/blocked';",
    "import '@win7-agent/shell/cond-null';",
    "import '@win7-agent/shell/feat/mod';",
    "import \"@win7-agent/shell/raw/$'\";",
    "require('../../../node_modules/@win7-agent/shell/public');",
    "const stat = (p: string) => p; stat('../../shell');",
  ].join('\n') + '\n', testTs);
  rmSync(join(fixture, testTs));
  assert.equal(remappedSafe.status, 0, remappedSafe.stderr);
  assert.equal(remappedSafe.built, true);
  for (const [source, file, expected] of [
    ["import '@win7-agent/shell/runtime';\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/runtime.js'],
    ["import '@win7-agent/shell/feature/.cjs';\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/.cjs.cjs'],
    ["require('../../../node_modules/@win7-agent/shell/product/private.cjs');\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/private.cjs'],
    ["import type { X } from '@win7-agent/shell/product/private';\nexport type Z = X;\n", 'src/runner/src/x.mts', 'production-isolation src/runner/src/x.mts:1 -> src/shell/product/private.d.ts'],
    ["import type { Y } from '@win7-agent/shell';\nexport type Z = Y;\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/private.d.cts'],
    ["export const r = import('@win7-agent/shell/req');\n", testTs, 'reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/private.cjs'],
    ["import { createRequire } from 'module';\ncreateRequire(import.meta.url);\nrequire('@win7-agent/shell/req');\n", 'src/runner/tests/x.mjs', 'reverse-layer src/runner/tests/x.mjs:3 -> src/shell/product/private.cjs'],
  ]) {
    const blocked = verify(source, file);
    rmSync(join(fixture, file));
    assert.equal(blocked.status, 1, source);
    assert.equal(blocked.built, false, source);
    assert.ok(blocked.stderr.includes(expected), blocked.stderr);
  }
  rmSync(join(fixture, 'src/shell/product/private.d.ts'));
  rmSync(join(fixture, 'src/shell/product/private.d.cts'));
  writeFileSync(join(fixture, 'src/shell/package.json'), JSON.stringify({
    name: '@win7-agent/shell',
    exports: null,
    main: './product/private.cjs',
  }));
  for (const spec of ['@win7-agent/shell', '@win7-agent/shell/product/private.cjs']) {
    const blockedNull = verify(`require('${spec}');\n`, testTs);
    rmSync(join(fixture, testTs));
    assert.equal(blockedNull.status, 1, spec);
    assert.equal(blockedNull.built, false, spec);
    assert.ok(blockedNull.stderr.includes('reverse-layer src/runner/tests/x.test.ts:1 -> src/shell/product/private.cjs'), blockedNull.stderr);
  }
  copyFileSync(join(repositoryRoot, 'src/shell/package.json'), join(fixture, 'src/shell/package.json'));
  console.log('PASS: the real build guard enforces case variants, AST wrappers, exports/conditions/wildcards/null, TS type entry and relative links before the build');

  // Without an installed typescript nothing is checked, so nothing is built.
  rmSync(typescriptLink);
  const unchecked = verify('export {};\n');
  linkTypescript();
  assert.equal(unchecked.status, 1);
  assert.equal(unchecked.built, false);
  assert.match(unchecked.stderr, /design-guards 失败：.*MODULE_GRAPH_TYPESCRIPT_MISSING.*npm ci --prefix src\/runner/);
  assert.equal(existsSync(join(repositoryRoot, 'src/runner/node_modules/typescript/package.json')), true);

  // The same verdicts inside the coordinator's controlled run: no build or test command is issued.
  writeFileSync(join(fixture, 'src/runner/tests/x.test.ts'), "const s = require('./../../state/dist');\n");
  const guarded = run({ scanFixtureRoot: fixture, args: ['--module', 'runner'] });
  assert.equal(guarded.exitCode, 1);
  assert.deepEqual(guarded.calls, []);
  writeFileSync(join(fixture, 'src/runner/tests/x.test.ts'), "// require('./../../state/dist')\nexport {};\n");
  assert.equal(run({ scanFixtureRoot: fixture, args: ['--module', 'runner'] }).exitCode, 0);

  // Security guard failure also blocks before any build or test command runs.
  const secBlocked = run({
    args: ['--module', 'runner'],
    securityScan: { checkedFiles: 1, violations: [{ rule: 'tls-verify', where: 'src/gateway/src/x.ts:1', detail: 'rejectUnauthorized: false' }] },
  });
  assert.equal(secBlocked.exitCode, 1);
  assert.deepEqual(secBlocked.calls, []);
  assert.ok(secBlocked.errors.some((line) => line.includes('[tls-verify] src/gateway/src/x.ts:1')));
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
console.log(`PASS: real guard blocks ${blockedCount} references before the build and lets ${builtCount} comment, regex and template look-alikes build (round 9 P2-1..P2-7 included)`);
console.log('PASS: .cts/.mts are production code; a missing typescript fails the guard before the build');
