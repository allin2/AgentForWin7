import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { commands } from '../engine/runtime.mjs';

export const sandboxExecutable = '/usr/bin/sandbox-exec';
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const filter = (kind, value) => '(' + kind + ' ' + JSON.stringify(value) + ')';

export function codeCommandsReaped(row) {
  if (!row.sandboxRemoved || !row.codeSandbox || !row.audit) return false;
  const shell = row.audit.filter(event => event.tool === 'shell');
  return shell.filter(event => event.type === 'tool_start').every(start =>
    shell.some(end => end.type === 'tool_end' && end.callId === start.callId && end.turnId === start.turnId &&
      end.processTreeReaped === true));
}

export function installCodeShell(root, workspace) {
  if (process.platform !== 'darwin') throw new Error('CODE_SANDBOX_PLATFORM_UNAVAILABLE');
  fs.accessSync(sandboxExecutable, fs.constants.X_OK);
  const node = fs.realpathSync(process.execPath);
  const work = fs.realpathSync(workspace);
  const scratch = join(fs.realpathSync(root), 'code-tmp');
  fs.mkdirSync(scratch, { mode: 0o700 });
  const ancestors = [filter('literal', '/')];
  for (let current = dirname(work); current !== '/'; current = dirname(current)) {
    ancestors.push(filter('literal', current));
  }
  const readable = [
    filter('literal', node), filter('literal', '/dev/null'),
    filter('literal', '/dev/urandom'), filter('subpath', '/usr/lib'),
    filter('subpath', '/System/Library'), filter('subpath', work), filter('subpath', scratch),
  ];
  // dyld reads the root directory at launch. Node resolves the absolute entry
  // with lstat over its ancestors. Neither requires reading ancestor contents.
  const rules = [
    '(version 1)', '(deny default)', '(deny network*)', '(allow process-fork)',
    '(allow process-exec ' + filter('literal', node) + ')',
    // Node's uv_os_uname startup needs these names. Process and network sysctls remain denied.
    '(allow sysctl-read (sysctl-name "kern.ostype" "kern.osrelease" "kern.version" "hw.machine" "kern.hostname"))',
    '(allow file-read-metadata ' + ancestors.join(' ') + ')',
    '(allow file-read-data (literal "/"))',
    '(allow file-read* ' + readable.join(' ') + ')',
    '(allow file-write* ' + [work, scratch].map(value => filter('subpath', value)).join(' ') + ')',
  ];
  const profile = join(root, 'code.sb'), shell = join(root, 'code-shell');
  fs.writeFileSync(profile, rules.join('\n') + '\n', { mode: 0o400, flag: 'wx' });
  // Trusted wrapper maps the two literal Runner commands to Node argv.
  // No model-supplied command string reaches a shell or an interpreter option.
  const script = [
    '#!/bin/bash',
    '[[ "$#" == 2 && "$1" == -c ]] || exit 126',
    'case "$2" in',
    shellQuote(commands.build) + ') set -- --check subject.cjs ;;',
    shellQuote(commands.test) + ') set -- --test --test-reporter=tap verify.cjs ;;',
    '*) exit 126 ;;',
    'esac',
    'exec /usr/bin/env -i LANG=en_US.UTF-8 HOME=' + shellQuote(scratch) + ' TMPDIR=' + shellQuote(scratch) +
      ' ' + sandboxExecutable + ' -f ' + shellQuote(profile) + ' ' + shellQuote(node) + ' "$@"',
  ];
  fs.writeFileSync(shell, script.join('\n') + '\n', { mode: 0o500, flag: 'wx' });
  return shell;
}
