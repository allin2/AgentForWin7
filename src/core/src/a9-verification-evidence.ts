import * as path from 'path';
import { expandShellHostPayloads } from './git-command-policy';

export type VerificationCommandClass = 'verify' | 'neutral' | 'mutating';

export const NEUTRAL_COMMANDS = [
  'echo', 'printf', 'type', 'cat', 'dir', 'ls', 'pwd', 'cd', 'where', 'which', 'findstr', 'more', 'sort',
  'write-output', 'write-host', 'get-content', 'get-childitem', 'get-location', 'get-item',
  'select-string', 'test-path', 'measure-object', 'gc', 'gci', 'gl', 'gi', 'sls', 'measure',
] as const;
export const READ_ONLY_GIT_COMMANDS = ['status', 'diff', 'log', 'show', 'branch', 'rev-parse', 'ls-files'] as const;
export const DIRECT_VERIFICATION_COMMANDS = [
  'jest', 'vitest', 'mocha', 'pytest', 'py.test', 'tsc', 'eslint', 'msbuild', 'mvn', 'gradle', 'make',
] as const;
export const NPX_VERIFICATION_COMMANDS = ['jest', 'vitest', 'mocha', 'tsc', 'eslint'] as const;

const neutral = new Set<string>(NEUTRAL_COMMANDS);
const readOnlyGit = new Set<string>(READ_ONLY_GIT_COMMANDS);
const directVerify = new Set<string>(DIRECT_VERIFICATION_COMMANDS);
const npxVerify = new Set<string>(NPX_VERIFICATION_COMMANDS);

function splitSegments(command: string, strict = false): { segments: string[]; allAnd: boolean } | undefined {
  const segments: string[] = [];
  let allAnd = true;
  let current = '';
  let quote: string | undefined;
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if (quote) {
      current += char;
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    // A shell may ignore or reinterpret the rest of the line. Never
    // attribute a commented-out step to the fine-grained evidence API.
    if (strict && (char === '#' || char === '^' || char === '$' || char === '(' || char === ')')) return undefined;
    if (char === '|' || char === ';' || char === '&') {
      if (char === '&' && command[i + 1] !== '&') return undefined;
      if (char !== '&') allAnd = false;
      segments.push(current.trim());
      current = '';
      if (command[i + 1] === char) i += 1;
      continue;
    }
    current += char;
  }
  if (quote) return undefined;
  segments.push(current.trim());
  return segments.every(Boolean) ? { segments, allAnd } : undefined;
}

function words(segment: string): string[] | undefined {
  const result: string[] = [];
  const expression = /"([^"]*)"|'([^']*)'|([^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(segment))) result.push(match[1] ?? match[2] ?? match[3]);
  return result.length > 0 ? result : undefined;
}

function executableName(value: string): string {
  return path.win32.basename(path.posix.basename(value)).toLowerCase().replace(/\.exe$/, '').replace(/\.cmd$/, '');
}

function classifySegment(segment: string): VerificationCommandClass {
  const args = words(segment);
  if (!args) return 'mutating';
  const command = executableName(args[0]);
  const rest = args.slice(1).map((arg) => arg.toLowerCase());
  if (rest.length === 1 && ['-v', '--version', '-h', '--help'].includes(rest[0])) return 'neutral';
  if (neutral.has(command)) return 'neutral';
  if (command === 'git') return rest.length > 0 && readOnlyGit.has(rest[0]) ? 'neutral' : 'mutating';
  if (command === 'npm') return rest[0] === 'test' || rest[0] === 't' || (rest[0] === 'run' && rest.length >= 2) ? 'verify' : 'mutating';
  if (command === 'yarn' || command === 'pnpm') return rest[0] === 'test' || (rest[0] === 'run' && rest.length >= 2) ? 'verify' : 'mutating';
  if (command === 'npx') return rest.length > 0 && npxVerify.has(executableName(rest[0])) ? 'verify' : 'mutating';
  if (directVerify.has(command)) return 'verify';
  if (command === 'dotnet') return ['build', 'test'].includes(rest[0]) ? 'verify' : 'mutating';
  if (command === 'cargo') return ['build', 'test', 'check'].includes(rest[0]) ? 'verify' : 'mutating';
  if (command === 'go') return ['build', 'test', 'vet'].includes(rest[0]) ? 'verify' : 'mutating';
  if (['node', 'python', 'python3', 'py'].includes(command)) {
    return rest[0] && !rest[0].startsWith('-') && /\.(?:[cm]?js|py)$/i.test(rest[0]) ? 'verify' : 'mutating';
  }
  return 'mutating';
}

export function classifyShellCommandForVerification(command: string): VerificationCommandClass {
  const payload = expandShellHostPayloads(command);
  if (payload === undefined) return 'mutating';
  const segments = splitSegments(payload);
  if (!segments) return 'mutating';
  const classes = segments.segments.map(classifySegment);
  if (classes.includes('mutating')) return 'mutating';
  if (classes.includes('verify') && !segments.allAnd) return 'mutating';
  return classes.includes('verify') ? 'verify' : 'neutral';
}

export type EvidenceKind = 'test' | 'build' | 'lint_or_check' | 'generic_script' | 'none';

function scriptKind(script: string): EvidenceKind {
  if (/^test(?::[\w.-]+)*$/.test(script)) return 'test';
  if (/^(?:build|compile)(?::[\w.-]+)*$/.test(script)) return 'build';
  if (/^(?:(?:lint|check|typecheck|type-check|verify)(?::[\w.-]+)*|docs:check)$/.test(script)) return 'lint_or_check';
  return 'generic_script';
}

// Match option names only. Jest/yargs and Vitest accept both dashed and
// camelCase names. An explicit selector or skip mode cannot establish scope.
const blockedLongOptions = new Set([
  'h', 'help', 'version', 'dryrun', 'listtests', 'collectonly', 'co', 'setuponly', 'setupplan',
  'clearcache', 'showconfig', 'listfilesonly', 'filesonly', 'init', 'ifpresent', 'printconfig', 'inspectconfig', 'envinfo',
  'fixtures', 'funcargs', 'fixturespertest', 'markers', 'traceconfig', 'listinterfaces', 'listreporters',
  'norun', 'passwithnotests', 'passonfailingtestsuite', 'passonnopatterns', 'noerroronunmatchedpattern', 'standalone', 'mergereports',
  'config', 'configfile', 'project', 'projects', 'projectdir', 'root', 'rootdir', 'roots', 'manifestpath',
  'selectprojects', 'ignoreprojects', 'tsconfig', 'package', 'opts', 'nodeoption', 'confcutdir', 'overrideini', 'pyargs',
  'dir', 'directory', 'prefix', 'cwd', 'ws', 'workspace', 'workspaces', 'workspaceroot', 'filter', 'filterprod',
  'iwr', 'includeworkspaceroot', 'toplevel', 'binariesonly',
]);
const makeCommands = new Set(['make', 'gmake', 'mingw32-make']);
const makeAuxiliaryOptions = ['--just-print', '--dry-run', '--recon', '--question', '--touch', '--print-data-base',
  '--ignore-errors', '--old-file', '--assume-old', '--new-file', '--assume-new', '--what-if', '--eval', '--include-dir', '--help', '--version'];
const makeScopeOptions = ['--directory', '--file', '--makefile', '--NeXT-option'];
const makeShortOptions = /^-([bBdehikLmnpqrRsStvw]*)([CEfIjlNoW]|$)/;
const packageManagers = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const npmAuxiliaryOptions = new Set(['--usage', '--versions', '-usage', '-help', '-version', '-versions', '-dry-run']);
const npmScopeOptions = ['prefix', 'workspace', 'workspaces', 'ws', 'include-workspace-root', 'iwr', 'if-present', 'userconfig', 'globalconfig'];
const npmBlockedCluster = /^[?ABCDEFHLOPRSTVWacdfghlmnpqrsvwy]*[?CwHhVv][?ABCDEFHLOPRSTVWacdfghlmnpqrsvwy]*$/;
const pnpmScopeOptions = ['dir', 'recursive', 'filter', 'filter-prod', 'workspace-root', 'include-workspace-root',
  'if-present', 'parallel', 'resume-from'];
const pnpmBlockedCluster = /^[?CDEFHLOPSdfghilpqrsvw]*[?CFrwHhv][?CDEFHLOPSdfghilpqrsvw]*$/;
const pythonCommands = new Set(['python', 'python3', 'py']);
const tscAuxiliaryOptions = new Set(['?', 'all', 'dry', 'clean']);
const vitestAuxiliaryCommands = new Set(['list', 'init']);

// Stop at any value-taking option before looking for another short switch.
// In particular -v means verbosity in pytest and Cargo, and version in Jest.
const blockedShortOptions = new Map<string, RegExp>([
  ['jest', /^-(?:[biou]*[chv]|-[chv]$)/],
  ['vitest', /^-(?:[uhw]*[cp]|[uhw]*[rv]$|-[cprv]$)/],
  ['mocha', /^-(?:[cn]|V$|-[nV]$)/],
  ['pytest', /^-[lqsvx]*[coV]/],
  ['eslint', /^-(?:q*c|v$|-[cv]$)/],
  ['tsc', /^--?[hpv]$/i],
  ['cargo', /^-[qv]*[CpV]/],
]);

function optionFlag(arg: string): string {
  return arg.split('=', 1)[0];
}

function longOptionPrefix(flag: string, options: readonly string[]): boolean {
  return flag.startsWith('--') && flag.length > 2 && options.some(option => option.startsWith(flag));
}

function noptOptionBlocksEvidence(flag: string, settings: readonly string[], cluster: RegExp): boolean {
  if (!flag.startsWith('-')) return false;
  const name = flag.replace(/^-+/, '');
  const setting = name.replace(/^(?:no-)+/i, '');
  // nopt expands unique prefixes and clusters such as -sw and -Dv.
  // Ambiguous forms also give no scope when the installed version is unknown.
  return name.startsWith('C') || cluster.test(name) ||
    (setting.length > 1 && settings.some(option => option.startsWith(setting)));
}

// GNU getopt_long accepts abbreviations. Reject even ambiguous prefixes when
// the downstream version is unknown. --verbose and --quiet are not prefixes.
function makeOptionsBlockEvidence(flag: string, forwarded = false): boolean {
  if (longOptionPrefix(flag, makeAuxiliaryOptions)) return true;
  const short = makeShortOptions.exec(flag);
  if (!short) return false;
  if (/[hinqtv]/.test(short[1]) || /[EIoW]/.test(short[2])) return true;
  // On its own Make -p also executes recipes. A forwarded -p, -C or -f
  // could select a different project, directory or Makefile.
  return forwarded && (short[1].includes('p') || /[Cf]/.test(short[2]));
}

function runnerOptionsBlockEvidence(tool: string | undefined, verb: string | undefined, arg: string): boolean {
  const flag = optionFlag(arg);
  const possibleTsc = !tool || tool === 'tsc';
  if (flag.startsWith('--') || (possibleTsc && flag.startsWith('-'))) {
    const name = flag.replace(/-/g, '').toLowerCase();
    if (blockedLongOptions.has(name) || (possibleTsc && tscAuxiliaryOptions.has(name))) return true;
  }
  if (flag === '-h' || (possibleTsc && arg.startsWith('@'))) return true;
  // Direct Cargo receives libtest options after --. Forwarded scripts may
  // use a runner that parses either spelling of an option.
  if ((!tool || tool === 'cargo') && /^--(?:list|all|exclude)$/.test(flag)) return true;
  if (!tool || tool === 'go') {
    const name = /^--?(?:test\.)?(.+)$/.exec(flag.toLowerCase())?.[1];
    if (name === 'h' || name === 'help' || name === 'n' || ((!tool || verb === 'test') && (name === 'c' || name === 'list'))) return true;
  }
  if (tool) return blockedShortOptions.get(tool)?.test(flag) === true;
  return [...blockedShortOptions.values()].some(pattern => pattern.test(flag));
}

function explicitTscBuildTarget(arg: string, index: number, args: string[]): boolean {
  const flag = optionFlag(arg);
  return /^--?(?:b|build)$/i.test(flag) && (arg !== flag || args.slice(index + 1).some(value => !value.startsWith('-')));
}

// Package scripts can forward flags even without an explicit --. Reuse the
// runner checks and account for short switches whose meaning is ambiguous.
function scriptAuxiliary(arg: string, index: number, args: string[]): boolean {
  const flag = optionFlag(arg);
  const normalized = flag.toLowerCase();
  const next = args[index + 1];
  if (normalized === '-verbose') return false;
  if (runnerOptionsBlockEvidence(undefined, undefined, arg)) return true;
  if (flag === '-t' && (arg.startsWith('-t=') || (next && !next.startsWith('-')))) return false;
  return makeOptionsBlockEvidence(flag, true) || longOptionPrefix(flag, makeScopeOptions) ||
    npmAuxiliaryOptions.has(normalized) || noptOptionBlocksEvidence(flag, npmScopeOptions, npmBlockedCluster) ||
    noptOptionBlocksEvidence(flag, pnpmScopeOptions, pnpmBlockedCluster) || /^-[FHV]/.test(flag) ||
    explicitTscBuildTarget(arg, index, args);
}

function segmentKind(command: string, rawArgs: string[]): EvidenceKind | 'neutral' {
  if (command === 'npx') {
    command = rawArgs.shift()?.toLowerCase() ?? ''; // A scoped package such as @other/jest isn't the jest executable.
    if (!npxVerify.has(command) && command !== 'vite') return 'none';
  }
  const args = rawArgs.map(arg => arg.toLowerCase());
  const [verb, name] = args;
  const python = pythonCommands.has(command);
  const tool = command === 'py.test' || (python && verb === '-m' && name === 'pytest') ? 'pytest' : command;
  const packageManager = packageManagers.has(command);
  if (packageManager && rawArgs.some(scriptAuxiliary)) return 'none';
  if (!packageManager && !makeCommands.has(tool) && rawArgs.some(arg => runnerOptionsBlockEvidence(tool, verb, arg))) return 'none';
  if (args.length === 1 && verb === '-v' && tool !== 'pytest') return 'none';
  if (neutral.has(command) || (command === 'git' && readOnlyGit.has(verb))) return 'neutral';

  if (packageManager) {
    const offset = verb === 'run' ? 2 : 1;
    const firstScriptArg = args[offset] === '--' ? args[offset + 1] : args[offset];
    if (vitestAuxiliaryCommands.has(firstScriptArg)) return 'none';
    if (verb === 'test' || (command === 'npm' && verb === 't')) return 'test';
    if (verb === 'run' && name && !name.startsWith('-')) return scriptKind(name);
    return 'none';
  }
  if (command === 'vitest' && vitestAuxiliaryCommands.has(verb)) return 'none';
  if (['jest', 'vitest', 'mocha', 'pytest'].includes(tool)) return 'test';
  if (makeCommands.has(command) || command === 'mvn' || command === 'gradle') {
    if (verb === 'test' || verb === 'build') return verb;
    if (verb === 'compile') return 'build';
    if (verb === 'check') return 'lint_or_check';
  }
  if (command === 'tsc') {
    if (rawArgs.some(explicitTscBuildTarget)) return 'none';
    return args.includes('--noemit') && args[args.indexOf('--noemit') + 1] !== 'false' ? 'lint_or_check' : 'build';
  }
  if (command === 'eslint') return 'lint_or_check';
  if (command === 'msbuild' || (command === 'vite' && verb === 'build')) return 'build';
  if (['go', 'cargo', 'dotnet'].includes(command)) {
    if (verb === 'test' || verb === 'build') return verb;
    if ((command === 'go' && verb === 'vet') || (command === 'cargo' && verb === 'check')) return 'lint_or_check';
  }
  if (command === 'node' && verb === '--test') return 'test';
  if ((command === 'node' || python) && verb && !verb.startsWith('-')) return 'generic_script';
  return 'none';
}

function literalDirectory(value: string | undefined): value is string {
  return !!value && !/^[-~]/.test(value) && !/[$!%*?\x60{}\[\]]/.test(value) && !/^[a-z]:(?![\\/])/i.test(value);
}

function makeArgs(args: string[]) {
  const directories: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') return { directories, rest: [...rest, ...args.slice(i)] };
    const flag = optionFlag(arg);
    if (makeOptionsBlockEvidence(flag) || /^(?:GNUMAKEFLAGS|MAKEFLAGS|MAKEFILES|MFLAGS)$/.test(flag)) return;
    const [short, , switchName] = makeShortOptions.exec(arg) ?? [];
    const valueOption = /[CfN]/.test(switchName ?? '') ? short : undefined;
    if (!valueOption && !longOptionPrefix(flag, makeScopeOptions)) {
      rest.push(arg);
      continue;
    }
    const option = valueOption ?? flag;
    // GNU getopt keeps the whole attached value of -C/-f. Only its long
    // options use '=' as a separator, so -C=child and --directory=child differ.
    const value = arg === option ? args[++i] : arg.slice(option.length + (valueOption ? 0 : 1));
    if (!literalDirectory(value)) return;
    if (switchName === 'C' || '--directory'.startsWith(flag)) directories.push(value);
    if ((switchName === 'f' || longOptionPrefix(flag, ['--file', '--makefile'])) && /[\\/:]/.test(value)) return;
  }
  return { directories, rest };
}

function packageArgs(command: string, args: string[]) {
  const directories: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (/^-{2,}$/.test(arg)) return { directories, rest: [...rest, ...args.slice(i)] };
    const flag = optionFlag(arg);
    // npm and pnpm split -C=value before expanding the shorthand. Glued
    // -Cvalue is not a directory option in their parsers.
    const directory = command === 'npm' ? /^-+(?:C|prefix?)$/.test(flag)
      : command === 'pnpm' ? flag === '-C' || flag === '--C' || flag === '--dir' : flag === '--cwd';
    if (!directory) {
      if ((command === 'npm' && noptOptionBlocksEvidence(flag, npmScopeOptions, npmBlockedCluster)) ||
        (command === 'pnpm' && (noptOptionBlocksEvidence(flag, pnpmScopeOptions, pnpmBlockedCluster) || /^-+F/.test(flag))) ||
        (command === 'yarn' && /^-[BT]$/.test(flag))) return;
      rest.push(arg);
      continue;
    }
    // pnpm run forwards arguments after the script name. Only bind Yarn or
    // Bun's cwd before the command, where it is an unambiguous manager flag.
    if (directories.length || (command === 'pnpm' && rest[0] === 'run' && rest.length > 1) ||
      ((command === 'yarn' || command === 'bun') && rest.length)) return;
    const value = arg === flag ? args[++i] : arg.slice(flag.length + 1);
    if (!literalDirectory(value)) return;
    directories.push(value);
  }
  return { directories, rest };
}

function commandEvidence(command: string): { kind: EvidenceKind; directories: string[] } | undefined {
  if (/[\r\n`<>]/.test(command)) return;
  // Only unwrap one complete command. The policy helper joins separated
  // segments with && and would erase the distinction between pipes and checks.
  const text = command.trim();
  const cmd = /^cmd(?:\.exe)?\s+(?:\/d\s+)?(?:\/s\s+)?\/c\s+(?:"([^"]+)"|([^"']+))$/i.exec(text);
  const bash = /^bash(?:\.exe)?\s+-l?c\s+(?:"([^"]+)"|'([^']+)')$/.exec(text);
  const payload = cmd ?? bash;
  const chain = splitSegments(payload ? payload[1] ?? payload[2] : text, true);
  if (!chain?.allAnd) return;
  const changes: string[] = [];
  let evidence: { kind: EvidenceKind; directories: string[] } | undefined;
  for (const segment of chain.segments) {
    // A quoted prefix joined to a suffix is one shell word, not two arguments.
    if (!/^(?:(?:"[^"]*"|'[^']*'|[^\s"']+)(?:\s+|$))+$/.test(segment)) return;
    const [first, ...args] = words(segment)!;
    const tool = executableName(first);
    if (tool === 'cd' || tool === 'pushd') {
      if (args[0] === '--' || (tool === 'cd' && args[0]?.toLowerCase() === '/d')) args.shift();
      if (args.length !== 1 || !literalDirectory(args[0])) return;
      changes.push(args[0]);
      continue;
    }
    const scoped = makeCommands.has(tool) ? makeArgs(args)
      : packageManagers.has(tool) ? packageArgs(tool, args) : { rest: args, directories: [] };
    if (!scoped) return;
    const kind = segmentKind(tool, scoped.rest);
    if (kind === 'none') return;
    // Directory switches persist, package/Make switches affect this step only.
    if (kind !== 'neutral') evidence = { kind, directories: [...changes, ...scoped.directories] };
  }
  return evidence;
}

/** Intent only. The loop also checks success and resolves the scope against the workspace. */
export function evidenceKind(command: string): EvidenceKind {
  return commandEvidence(command)?.kind ?? 'none';
}

interface TargetRevision {
  revision: number;
  office: boolean;
  artifactCheck?: { kind: string; matched: boolean };
  checkedRevision?: number;
}

/** One instance per turn, retained across approval suspension. A command can
 * cover code and its own checkpointed outputs, never Office semantics. */
export class TurnVerification {
  private readonly targets = new Map<string, TargetRevision>();
  private command?: { command: string; exitCode: number };

  get changed(): boolean { return this.targets.size > 0; }

  change(key: string, office = false, artifactCheck?: TargetRevision['artifactCheck']): void {
    const previous = this.targets.get(key);
    this.targets.set(key, { revision: (previous?.revision ?? 0) + 1,
      office: office || previous?.office === true, artifactCheck });
  }

  invalidate(): void {
    this.command = undefined;
    for (const target of this.targets.values()) target.checkedRevision = undefined;
  }

  recordShell(command: string, succeeded: boolean, resolveScope: (directories: string[]) => string | undefined,
    redact?: (text: string) => string): void {
    const check = commandEvidence(command);
    if (!check && classifyShellCommandForVerification(command) === 'neutral') return;
    const scope = check && resolveScope(check.directories);
    if (!succeeded || scope === undefined || !check || check.kind === 'none' || check.kind === 'generic_script') {
      this.invalidate();
      return;
    }
    const prefix = 'path:' + scope;
    let covered = false;
    for (const [key, target] of this.targets) {
      if (target.office || target.artifactCheck?.matched === false) continue;
      if (key !== prefix && !key.startsWith(scope ? prefix + '/' : prefix)) continue;
      target.checkedRevision = target.revision;
      covered = true;
    }
    if (covered) this.command = { command: (redact ? redact(command) : command).slice(0, 200), exitCode: 0 };
  }

  get evidence(): { command: string; exitCode: number } | undefined {
    if (!this.command) return undefined;
    for (const target of this.targets.values()) {
      if (target.checkedRevision !== target.revision) return undefined;
    }
    return this.command;
  }
}
