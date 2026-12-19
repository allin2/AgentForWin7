import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sandboxExecutable } from './code-sandbox.mjs';
import { commands } from '../engine/runtime.mjs';

const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const sbFilter = (kind, value) => '(' + kind + ' ' + JSON.stringify(value) + ')';
const SAFE_CJS_RE = /^[A-Za-z0-9_.](?:[A-Za-z0-9_./-]*[A-Za-z0-9_.-])?\.cjs$/;
const SAFE_NODE_CMD_RE = /^node (?:--check [A-Za-z0-9_.](?:[A-Za-z0-9_./-]*[A-Za-z0-9_.-])?\.cjs|--test(?: --test-reporter=tap)? verify\.cjs|[A-Za-z0-9_.](?:[A-Za-z0-9_./-]*[A-Za-z0-9_.-])?\.cjs(?: --[a-z0-9-]+(?:=[A-Za-z0-9_.-]+)?)?)$/;

export function isValidCheckFile(file) {
  return typeof file === 'string' &&
    !file.startsWith('-') &&
    !file.includes('//') &&
    SAFE_CJS_RE.test(file) &&
    !file.split('/').includes('..');
}

export function isValidAllowedShellCommand(cmd) {
  if (typeof cmd !== 'string' || cmd.includes('//') || !SAFE_NODE_CMD_RE.test(cmd)) return false;
  return !cmd.split(/[ /]/).includes('..');
}

export function isSeatbeltAvailable() {
  if (process.platform !== 'darwin') return false;
  try {
    fs.accessSync(sandboxExecutable, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Installs a Seatbelt-wrapped shell allowing `node --check <file>` for declared .cjs files
 * and `node --test --test-reporter=tap verify.cjs` (without modifying frozen v11 code-sandbox.mjs).
 */
export function installV12CodeShell(root, workspace, checkFiles = ['subject.cjs'], extraCommands = []) {
  if (process.platform !== 'darwin') throw new Error('CODE_SANDBOX_PLATFORM_UNAVAILABLE');
  fs.accessSync(sandboxExecutable, fs.constants.X_OK);
  const files = [...new Set((checkFiles?.length ? checkFiles : ['subject.cjs']).filter(isValidCheckFile))];
  if (!files.length) files.push('subject.cjs');
  const extras = [...new Set((extraCommands ?? []).filter(isValidAllowedShellCommand))];

  const node = fs.realpathSync(process.execPath);
  const work = fs.realpathSync(workspace);
  const scratch = join(fs.realpathSync(root), 'code-tmp');
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });

  const ancestors = [sbFilter('literal', '/')];
  for (let current = dirname(work); current !== '/'; current = dirname(current)) {
    ancestors.push(sbFilter('literal', current));
  }
  const readable = [
    sbFilter('literal', node), sbFilter('literal', '/dev/null'),
    sbFilter('literal', '/dev/urandom'), sbFilter('subpath', '/usr/lib'),
    sbFilter('subpath', '/System/Library'), sbFilter('subpath', work), sbFilter('subpath', scratch),
  ];
  const rules = [
    '(version 1)', '(deny default)', '(deny network*)', '(allow process-fork)',
    '(allow process-exec ' + sbFilter('literal', node) + ')',
    '(allow sysctl-read (sysctl-name "kern.ostype" "kern.osrelease" "kern.version" "hw.machine" "kern.hostname"))',
    '(allow file-read-metadata ' + ancestors.join(' ') + ')',
    '(allow file-read-data (literal "/"))',
    '(allow file-read* ' + readable.join(' ') + ')',
    '(allow file-write* ' + [work, scratch].map(v => sbFilter('subpath', v)).join(' ') + ')',
  ];
  const profile = join(root, 'code.sb');
  const shell = join(root, 'code-shell');
  fs.writeFileSync(profile, rules.join('\n') + '\n', { mode: 0o400, flag: 'wx' });

  const caseLines = files.map(f =>
    `${shellQuote('node --check ' + f)}) set -- --check -- ${shellQuote(f)} ;;`,
  );
  const seenCmds = new Set(files.map(f => `node --check ${f}`));
  caseLines.push(`${shellQuote(commands.test)}) set -- --test --test-reporter=tap verify.cjs ;;`);
  seenCmds.add(commands.test);
  for (const cmd of extras) {
    if (seenCmds.has(cmd)) continue;
    seenCmds.add(cmd);
    const parts = cmd.split(' ').slice(1);
    let setArgs;
    if (parts[0] === '--check') {
      setArgs = `--check -- ${shellQuote(parts[1])}`;
    } else if (parts[0] === '--test') {
      setArgs = parts.map(shellQuote).join(' ');
    } else {
      setArgs = `-- ${parts.map(shellQuote).join(' ')}`;
    }
    caseLines.push(`${shellQuote(cmd)}) set -- ${setArgs} ;;`);
  }

  const script = [
    '#!/bin/bash',
    '[[ "$#" == 2 && "$1" == -c ]] || exit 126',
    'case "$2" in',
    ...caseLines,
    '*) exit 126 ;;',
    'esac',
    'exec /usr/bin/env -i LANG=en_US.UTF-8 HOME=' + shellQuote(scratch) + ' TMPDIR=' + shellQuote(scratch) +
      ' ' + sandboxExecutable + ' -f ' + shellQuote(profile) + ' ' + shellQuote(node) + ' "$@"',
  ];
  fs.writeFileSync(shell, script.join('\n') + '\n', { mode: 0o500, flag: 'wx' });
  return shell;
}

/**
 * Runs syntax check and `verify.cjs` inside an isolated macOS Seatbelt sandbox.
 * Supports either single-file `{ subjectSource, verifySource }` or multi-file `{ files, verifySource, checkFiles }`.
 */
export function runIsolatedCodeCheck({ files = null, subjectSource = null, verifySource, checkFiles = null, timeoutMs = 5000 }) {
  const scratchRoot = fs.mkdtempSync(join(tmpdir(), 'a9-v12-codecheck-'));
  const work = join(scratchRoot, 'work');
  try {
    fs.mkdirSync(work, { mode: 0o700 });
    const fileMap = files ? { ...files } : { 'subject.cjs': subjectSource };
    for (const [rel, content] of Object.entries(fileMap)) {
      const target = join(work, rel);
      fs.mkdirSync(dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    }
    fs.writeFileSync(join(work, 'verify.cjs'), verifySource, 'utf8');

    const toCheck = checkFiles?.length
      ? checkFiles
      : Object.keys(fileMap).filter(k => k.endsWith('.cjs'));
    const useSeatbelt = isSeatbeltAvailable();
    const shell = useSeatbelt ? installV12CodeShell(scratchRoot, work, toCheck) : '/bin/bash';
    const env = {
      PATH: '/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      HOME: scratchRoot,
      TMPDIR: scratchRoot,
    };

    for (const file of toCheck) {
      const buildRes = useSeatbelt
        ? spawnSync(shell, ['-c', `node --check ${file}`], { cwd: work, encoding: 'utf8', timeout: timeoutMs, env })
        : spawnSync(process.execPath, ['--check', file], { cwd: work, encoding: 'utf8', timeout: timeoutMs, env });
      if (buildRes.status !== 0 || buildRes.error) {
        return {
          sandbox: useSeatbelt ? 'seatbelt' : 'direct',
          syntaxOk: false,
          testOk: false,
          exitCode: buildRes.status,
          timedOut: buildRes.error?.code === 'ETIMEDOUT',
          report: null,
          error: buildRes.error?.code || `SYNTAX_ERROR:${file}`,
        };
      }
    }

    const testRes = useSeatbelt
      ? spawnSync(shell, ['-c', commands.test], { cwd: work, encoding: 'utf8', timeout: timeoutMs, env })
      : spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'verify.cjs'], { cwd: work, encoding: 'utf8', timeout: timeoutMs, env });
    let report = null;
    const reportPath = join(work, '本轮检验.json');
    if (fs.existsSync(reportPath)) {
      try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')); }
      catch { report = null; }
    }
    return {
      sandbox: useSeatbelt ? 'seatbelt' : 'direct',
      syntaxOk: true,
      testOk: testRes.status === 0 && !testRes.error,
      exitCode: testRes.status,
      timedOut: testRes.error?.code === 'ETIMEDOUT',
      report,
      stdout: (testRes.stdout || '').slice(0, 4000),
      stderr: (testRes.stderr || '').slice(0, 2000),
    };
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
  }
}
