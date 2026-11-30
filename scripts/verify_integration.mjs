import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { BUILD_ORDER, MODULES, MODULE_DEPENDENCIES, buildClosure, scanModuleDependencies } from './lib/module_graph.mjs';

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const quick = args.includes('--quick');
const daily = args.includes('--daily');
const requested = [];
const testFiles = [];
for (let index = 0; index < args.length; index++) {
  const flag = args[index];
  if (flag === '--quick' || flag === '--daily') continue;
  if (flag === '--module' && args[index + 1]) requested.push(args[++index]);
  else if (flag === '--test-file' && args[index + 1]) testFiles.push(args[++index]);
  else { console.error('VERIFY_ARGUMENT_INVALID'); process.exit(1); }
}
const npmExecutable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// Node 18.20.2+/20.12.2+ refuses to spawn npm.cmd without a shell (CVE-2024-27980, EINVAL), and a
// shell would reinterpret the regex and path arguments. On Windows run npm's JavaScript entry with
// this Node instead; npm itself still runs package scripts through cmd.exe.
const npmCommand = resolveNpmCommand();

// Module list, dist dependency map and build order live in scripts/lib/module_graph.mjs; the
// design guard below checks that sibling references stay inside that map.
const allModules = MODULES;
if (requested.some((name) => !allModules.includes(name)) || (testFiles.length && requested.length !== 1)
  || (quick && testFiles.length) || testFiles.some((name) => !/^tests\/[^\\]*\.test\.ts$/.test(name)
    || name.split('/').includes('..') || !existsSync(join(repositoryRoot, 'src', requested[0], name)))) {
  console.error('VERIFY_SELECTION_INVALID'); process.exit(1);
}
// Route every child fixture into one run-scoped directory. Jest keeps its transform cache outside
// that directory so a passing run can delete the fixtures without recompiling on the next run.
const temporaryRoot = tmpdir();
const verifyTempDir = mkdtempSync(join(temporaryRoot, 'win7-verify-'));
const jestCacheDir = join(temporaryRoot, 'win7-agent-jest-cache');
const childEnv = {
  ...process.env,
  CI: '1',
  TMPDIR: verifyTempDir,
  TMP: verifyTempDir,
  TEMP: verifyTempDir,
};
const selected = requested.length ? [...new Set(requested)] : allModules;
// Sibling imports include compiled dist: build the selected consumer's dependency closure.
const closure = buildClosure(selected, MODULE_DEPENDENCIES);
const modules = BUILD_ORDER.filter((name) => closure.has(name));
const started = Date.now();
const timings = [];
// Daily set omits checks that ordinary product changes cannot affect; npm test and --test-file runs keep them.
const dailyExcluded = {
  // 6000 real files for baseline scan yield; run when scanning, sharding or external-change collection changes.
  workspace: { paths: ['tests/unit/a9-19-baseline-yield.test.ts'] },
  // Exhaustive per-row field mutations of the A9-39 acceptance evaluator (about 90 s); run when that driver or its fixtures change.
  shell: { names: ['required fields reject absence and wrong types before comparison'] },
};
// Windows path rules fold case. This workspace test sees the folded duplicate only when fixtures sit on a
// case-insensitive filesystem, so the daily set omits it on Linux; npm test and --test-file keep it.
const caseSensitiveFileSystem = (() => {
  const probe = join(verifyTempDir, 'case-probe');
  writeFileSync(probe, '');
  try { return !existsSync(join(verifyTempDir, 'CASE-PROBE')); } finally { unlinkSync(probe); }
})();
const platformExcluded = caseSensitiveFileSystem
  ? { workspace: ['normalizes Windows separators and rejects case-folded duplicates and sensitive paths'] }
  : {};
// SQLite tests load the root better-sqlite3 build; another Node ABI fails them for reasons unrelated to the change.
const sqliteConsumers = ['gateway', 'state', 'shell'];

let failures = 0;

runDesignGuards();

// Product tests load sibling dist outputs; finish every build before any test.
for (const phase of quick ? ['build'] : ['build', 'test']) {
  if (phase === 'test') checkNativeTestDependencies();
  if (phase === 'test' && failures > 0) {
    console.error('[verify] 编译/静态门或测试前置检查失败，跳过全部测试。');
    break;
  }
  for (const moduleName of phase === 'test' ? selected : modules) {
    if (phase === 'build' && failures > 0) break;
    const moduleDir = join(repositoryRoot, 'src', moduleName);
    const packagePath = join(moduleDir, 'package.json');
    if (!existsSync(packagePath)) {
      reportFailure(moduleName, 'package.json 不存在；整合分支可能缺少权威源码');
      continue;
    }
    if (!existsSync(join(moduleDir, 'node_modules'))) {
      reportFailure(
        moduleName,
        `依赖未安装；先执行 ${npmExecutable} ci --prefix src/${moduleName}`,
      );
      continue;
    }

    const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
    const commands = [];
    // Only the exact duplicate type check is covered by build; retain every other lint command.
    if (phase === 'build' && packageJson.scripts?.lint
      && (packageJson.scripts.lint.trim() !== 'tsc --noEmit' || !packageJson.scripts?.build)) {
      commands.push(['run', 'lint']);
    }
    if (phase === 'build' && packageJson.scripts?.build) commands.push(['run', 'build']);
    if (phase === 'test' && packageJson.scripts?.test) {
      const testArgs = ['test', '--', '--runInBand', '--cacheDirectory', jestCacheDir];
      if (testFiles.length) testArgs.push('--runTestsByPath', ...testFiles);
      else if (daily && (dailyExcluded[moduleName] || platformExcluded[moduleName])) {
        const { paths = [], names: slowNames = [] } = dailyExcluded[moduleName] ?? {};
        const platformNames = platformExcluded[moduleName] ?? [];
        const names = [...slowNames, ...platformNames];
        if (paths.length) testArgs.push('--testPathIgnorePatterns', ...paths);
        if (names.length) {
          const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
          testArgs.push('--testNamePattern', `^(?!.*(?:${escaped.join('|')}))`);
        }
        if (paths.length || slowNames.length) {
          console.log(`[verify] NOT_PERFORMED daily slow checks (${moduleName}): ${[...paths, ...slowNames].join(', ')}`);
        }
        if (platformNames.length) {
          console.log(`[verify] NOT_PERFORMED case-insensitive filesystem checks (${moduleName}): ${platformNames.join(', ')}`);
        }
      }
      commands.push(testArgs);
    }

    for (const args of commands) {
      console.log(`\n[verify] ${moduleName}: npm ${args.join(' ')}`);
      const commandStarted = Date.now();
      const result = spawnSync(npmCommand.file, [...npmCommand.prefix, ...args], {
        cwd: moduleDir,
        stdio: 'inherit',
        shell: false,
        env: childEnv,
      });
      timings.push({ module: moduleName, command: args.join(' '), elapsed_ms: Date.now() - commandStarted, status: result.status });
      if (result.error || result.signal) {
        reportFailure(moduleName, result.error?.message || `signal ${result.signal}`);
        break;
      }
      if (result.status !== 0) {
        reportFailure(moduleName, `命令退出码 ${String(result.status)}`);
        break;
      }
    }
  }
}

console.log(`[verify-timing] ${JSON.stringify({ environment: { platform: process.platform, node: process.version }, selected, build_modules: modules, elapsed_ms: Date.now() - started, timings })}`);
if (failures > 0) {
  console.error(`\n[verify] 失败：${failures} 个模块未通过。请从上方第一个失败命令开始处理。`);
  console.error(`[verify] 本次运行的临时夹具保留在：${verifyTempDir}`);
  process.exit(1);
}

try {
  rmSync(verifyTempDir, { recursive: true, force: true });
} catch (error) {
  console.error(`[verify] 临时夹具目录删除失败：${verifyTempDir}；${String(error && error.message).slice(0, 400)}`);
  process.exit(1);
}

console.log(`\n[verify] 通过：${selected.length} 个模块完成${quick ? '编译/静态' : '编译/静态/测试'}验证。`);
console.log('[verify] 此结果不等于 Win7 实机验收通过。');

function runDesignGuards() {
  console.log('[verify] design-guards: Agent 安全闭环静态门');
  const guards = [
    {
      name: '完成态必须经过 Verification Gate',
      file: 'src/core/src/state-machine.ts',
      includes: [
        "['execution_complete', AgentState.VERIFYING]",
        "['verification_passed', AgentState.COMPLETED]",
      ],
    },
    {
      name: 'Agent Loop 必须把工具结果送回下一模型 Step 并提供预算收尾',
      file: 'src/core/src/runtime.ts',
      includes: [
        'while (true)',
        'messages.push({',
        "role: 'tool'",
        'callModelWithRetry(',
        'requestFinalSummary(',
      ],
    },
    {
      name: 'Turn 必须穷举六类结局和四维预算',
      file: 'src/core/src/loop-control.ts',
      includes: [
        "COMPLETED = 'completed'",
        "NEEDS_APPROVAL = 'needs_approval'",
        "BUDGET_EXCEEDED = 'budget_exceeded'",
        "CANCELLED = 'cancelled'",
        "STUCK = 'stuck'",
        "FAILED = 'failed'",
        'maxSteps',
        'maxTokens',
        'maxWallMs',
        'maxToolCalls',
      ],
    },
    {
      name: '能力令牌必须绑定具体 ToolCall',
      file: 'src/core/src/policy.ts',
      includes: [
        'bindCapabilityToToolCall(toolCall)',
        '能力令牌与工具请求、预览或工作区基线不匹配',
      ],
    },
    {
      name: 'Workspace 写入点必须消费审批记录',
      file: 'src/workspace/src/apply.ts',
      includes: ['approvalLedger.validateAndConsume(', 'workspaceRoot'],
    },
    {
      name: 'Runner 执行点必须消费审批记录',
      file: 'src/runner/src/runner.ts',
      includes: ['approvalLedger.validateAndConsume(', 'APPROVAL_REQUIRED'],
    },
    {
      name: 'Git Adapter 只能通过注入 Runner 执行',
      file: 'src/git-adapter/src/adapter.ts',
      includes: ['GitRunnerPort', 'this.runner.execute('],
      excludes: [
        /from\s+['"]child_process['"]/,
        /require\(\s*['"]child_process['"]\s*\)/,
        /import\(\s*['"]child_process['"]\s*\)/,
      ],
    },
  ];

  for (const guard of guards) {
    const absolutePath = join(repositoryRoot, guard.file);
    if (!existsSync(absolutePath)) {
      reportFailure('design-guards', `${guard.name}: ${guard.file} 不存在`);
      continue;
    }
    const source = readFileSync(absolutePath, 'utf8');
    const missing = (guard.includes ?? []).filter((value) => !source.includes(value));
    const forbidden = (guard.excludes ?? []).filter((pattern) => pattern.test(source));
    if (missing.length > 0 || forbidden.length > 0) {
      reportFailure(
        'design-guards',
        `${guard.name}: 缺少 ${missing.join(', ') || '无'}；命中禁用模式 ${forbidden.join(', ') || '无'}`,
      );
      continue;
    }
    console.log(`[verify] design-guards 通过：${guard.name}`);
  }

  const dependencyGuard = '模块依赖方向与构建闭包（scripts/lib/module_graph.mjs）';
  let scan;
  try {
    scan = scanModuleDependencies(repositoryRoot);
  } catch (error) {
    if (error?.code !== 'MODULE_GRAPH_TYPESCRIPT_MISSING') throw error;
    reportFailure('design-guards', `${dependencyGuard}: ${error.message}`);
    return;
  }
  const { violations, staleBaseline } = scan;
  if (violations.length > 0 || staleBaseline.length > 0) {
    const details = violations.slice(0, 10).map((item) => `${item.rule} ${item.where} -> ${item.target}（${item.kind}）`);
    if (staleBaseline.length > 0) details.push(`基线已无对应引用，请删除：${staleBaseline.join(', ')}`);
    reportFailure('design-guards', `${dependencyGuard}: ${details.join('；')}`);
  } else {
    console.log(`[verify] design-guards 通过：${dependencyGuard}`);
  }
}

function checkNativeTestDependencies() {
  if (!selected.some((name) => sqliteConsumers.includes(name))) return;
  try {
    const Database = createRequire(join(repositoryRoot, 'package.json'))('better-sqlite3');
    new Database(':memory:').close();
  } catch (error) {
    reportFailure('native-deps', `Node ${process.version}（ABI ${process.versions.modules}）无法加载 better-sqlite3：`
      + `${String(error && error.message).replace(/\s+/g, ' ').slice(0, 400)}。按 .nvmrc 切换 Node（nvm use）后重跑；这不是产品测试失败。`);
  }
}

function resolveNpmCommand() {
  if (process.platform !== 'win32') return { file: npmExecutable, prefix: [] };
  const candidates = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const cli = candidates.find((candidate) => candidate && basename(candidate).toLowerCase() === 'npm-cli.js' && existsSync(candidate));
  return cli ? { file: process.execPath, prefix: [cli] } : { file: npmExecutable, prefix: [] };
}

function reportFailure(moduleName, reason) {
  failures += 1;
  console.error(`[verify] ${moduleName} 失败：${reason}`);
}
