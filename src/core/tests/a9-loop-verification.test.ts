import { A9AgentLoop, A9ExternalChangePort, A9WorkspacePort, evidenceKind, TurnOutcome } from '../src';

const call = (id: string, name: string, args: object) => ({ id, name, arguments: JSON.stringify(args) });
const write = call('write', 'write', { path: 'calc.ts', content: 'x' });
const edit = call('edit', 'edit', { path: 'calc.ts', oldText: 'x', newText: 'x' });
const shell = (command = 'npm test') => call('check', 'shell', { command });
const success = { status: 'exited', exitCode: 0, stdout: 'verified', stderr: '', timedOut: false, durationMs: 1 };

function fixture(calls: ReturnType<typeof call>[], content = 'Task complete.', externalChangePort?: A9ExternalChangePort) {
  const sendStreamRequest = jest.fn();
  if (calls.length) sendStreamRequest.mockResolvedValueOnce({ id: 'batch', content: '', finishReason: 'tool_calls', toolCalls: calls });
  sendStreamRequest.mockResolvedValue({ id: 'end', content, finishReason: 'stop' });
  const workspace = {
    write: jest.fn().mockResolvedValue({ path: 'calc.ts', artifactCheck: { kind: 'workspace_write', matched: true } }),
    edit: jest.fn().mockResolvedValue({ noOp: true, replaced: false }),
    read: jest.fn().mockResolvedValue({ content: 'verified', verified: true }),
  };
  const execute = jest.fn().mockResolvedValue(success);
  const audit = jest.fn();
  const loop = new A9AgentLoop({ workspaceRoot: '/mock', externalChangePort, provider: { sendStreamRequest },
    workspaceService: workspace as unknown as A9WorkspacePort, runner: { execute }, onAuditEvent: audit });
  return { loop, workspace, execute, audit, sendStreamRequest };
}

describe('ADR-0422 turn verification', () => {
  it.each(['cmd /c echo safe | npm test', 'cmd /c "echo ok # && npm test"', 'bash -lc npm test',
    'bash -lc "npm test -- --listTests"', 'cmd /c "make test -n"', 'bash -lc "npm test; echo ok"'])(
    'keeps masked or ambiguous wrappers out of command evidence: %s', command => expect(evidenceKind(command)).toBe('none'));

  it.each(['reverted', 'unknown'])('revokes a check when the next external state is %s', async state => {
    const change = { path: 'report.txt', kind: 'created', recoverable: true, newHash: 'a' };
    const collectExternalChanges = jest.fn().mockResolvedValueOnce({ changes: [change], unrecoverable: [] })
      .mockResolvedValueOnce(state === 'reverted' ? { changes: [], unrecoverable: [] } : {
        changes: [change], unrecoverable: [{ path: 'calc.ts', kind: 'modified', reason: 'collect_unreadable' }],
      });
    const { loop } = fixture([write, shell(), call('next', 'shell', { command: 'type calc.ts' })], 'done',
      { freezeTurnBaseline: jest.fn().mockResolvedValue({}), collectExternalChanges });
    expect((await loop.runTurn('fix')).verification).toBe('unverified');
    expect(collectExternalChanges).toHaveBeenCalledTimes(2);
  });

  it.each(['node gen.js', 'npm run custom', 'npm test -- --listTests', 'make test -n', 'echo safe # && npm test'])(
    'does not certify a write with %s', async command => {
      const { loop, execute } = fixture([write, shell(command)]);
      const result = await loop.runTurn('fix');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
      expect(result.verificationEvidence).toBeUndefined();
    });

  it.each(['npm test', 'npm run build', 'tsc --noEmit'])('preserves %s across a no-op', async command => {
    const { loop, workspace } = fixture([write, shell(command), edit]);
    expect(await loop.runTurn('fix')).toMatchObject({ verification: 'verified', verificationEvidence: { command, exitCode: 0 } });
    expect(workspace.edit).toHaveBeenCalledTimes(1);
  });

  it('does not count a byte-identical edit as a change', async () => {
    expect(await fixture([edit]).loop.runTurn('edit')).toMatchObject({ verification: 'not_applicable', toolCallsExecuted: 1 });
  });

  it('invalidates evidence on a later revision even with the same path', async () => {
    const { loop, workspace } = fixture([write, shell(), call('change', 'edit', { path: 'calc.ts', oldText: 'x', newText: 'y' })]);
    workspace.edit.mockResolvedValue({ replaced: true });
    expect((await loop.runTurn('fix')).verification).toBe('unverified');
  });

  it('does not accept read-back or self-reported verification', async () => {
    const { loop } = fixture([write, call('read', 'read', { path: 'calc.ts' })], 'verified');
    expect((await loop.runTurn('fix')).verification).toBe('unverified');
  });

  it.each([{ status: 'cancelled' }, { status: 'failed' }, { cancelled: true }, { processTreeReaped: false },
    { status: 'background_started' }, { timedOut: true }, { auditIncomplete: true }, { error: 'failed' }])('rejects contradictory exit zero %j', async flags => {
    const { loop, execute } = fixture([write, shell()]);
    execute.mockResolvedValue({ ...success, ...flags });
    expect((await loop.runTurn('fix')).verification).toBe('unverified');
  });

  it('does not certify a shell result when its required audit fails', async () => {
    const { loop, audit } = fixture([write, shell()]);
    audit.mockImplementation(event => {
      if (event.type === 'tool_end' && event.data.callId === 'check') throw new Error('disk');
    });
    expect(await loop.runTurn('fix')).toMatchObject({ outcome: TurnOutcome.FAILED, verification: 'unverified',
      auditIncomplete: { failedEvent: 'tool_end' } });
  });

  it.each(['return', 'throw'])('preserves a published mismatch on %s and closes all pending IDs', async mode => {
    const { loop, workspace, audit, execute, sendStreamRequest } = fixture([write, shell(), edit]);
    const artifactCheck = { kind: 'workspace_write', matched: false, mismatchReason: 'checkpoint_failed', identityVerified: true };
    const fact = { path: 'calc.ts', bytesWritten: 1, artifactCheck };
    if (mode === 'throw') workspace.write.mockRejectedValue(Object.assign(new Error('文件已发布，但写后 checkpoint 失败。'), {
      ...fact, published: true, code: 'A9_POST_CHECKPOINT_FAILED',
    }));
    else workspace.write.mockResolvedValue(fact);
    const result = await loop.runTurn('fix');
    expect(execute).not.toHaveBeenCalled();
    expect(workspace.edit).not.toHaveBeenCalled();
    expect(sendStreamRequest).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified', toolCallsExecuted: 1 });
    expect(result.finalMessage).toContain('已发布');
    const tools = loop.getConversationHistory().filter(m => m.role === 'tool');
    expect(tools.map(m => m.toolCallId)).toEqual(['write', 'check', 'edit']);
    for (const skipped of tools.slice(1)) expect(skipped.content).toContain('未执行');
    const ends = audit.mock.calls.map(([event]) => event).filter(e => e.type === 'tool_end');
    expect(ends).toHaveLength(1);
    for (const value of [tools[0].content, ends[0].data.result]) {
      expect(JSON.parse(value)).toMatchObject({ ...fact, published: true, error: {
        code: mode === 'throw' ? 'A9_POST_CHECKPOINT_FAILED' : 'A9_ARTIFACT_CHECK_FAILED',
        message: expect.stringContaining('已发布'),
      } });
    }
  });

  it.each(['', ' \n\t'])('rejects an empty stop %j without a fabricated answer', async content => {
    const { loop, sendStreamRequest } = fixture([], content);
    expect((await loop.runTurn('question')).outcome).toBe(TurnOutcome.FAILED);
    expect(sendStreamRequest).toHaveBeenCalledTimes(1);
    expect(loop.getConversationHistory().some(m => m.role === 'assistant')).toBe(false);
  });
  it('refreshes the generated v3 permission text in restored history', async () => {
    const { loop, sendStreamRequest } = fixture([]);
    loop.restoreConversationHistory([{ role: 'system', content: '[a9-system-prompt-v3] You are the Trusted Coding Agent. Old rules' }]);
    await loop.runTurn('question');
    expect(sendStreamRequest.mock.calls[0][0].messages[0].content).toMatch(/^\[a9-system-prompt-v4\]/);
  });

  it('accepts literal completion text', async () => {
    expect(await fixture([]).loop.runTurn('question')).toMatchObject({
      finalMessage: 'Task complete.', outcome: 'completed', verification: 'not_applicable',
    });
  });
});

describe('PR 20 evidence boundaries', () => {
  const managers = ['npm test', 'npm run test:local', 'pnpm test', 'yarn test', 'bun run test'];
  it.each(managers)('B2 rejects non-executing downstream flags for %s', manager => {
    const flags = ['-n', '-snp', '-nq', '-sn', '-snj2', '-snfMakefile', '-vs', '-st', '-t', '-p', '-q', '-c', '-v', '-V', '-h', '--help', '--version',
      '--just-print', '--dry-run', '--recon', '--question', '--print-data-base', '--touch', '--no-run',
      '--list', '--co', '--collect-only', '--fixtures', '--setup-only', '--setup-plan', '--listTests',
      '--showConfig', '--clearCache', '--init', '--listFilesOnly', '--dry', '-test.list=foo', '-test.c'];
    const wrong = flags.filter(flag => evidenceKind(manager + ' -- ' + flag) !== 'none');
    expect(wrong).toEqual([]);
    for (const flag of ['--dry-run', '-sn', '--just-print']) {
      expect(evidenceKind(manager + ' ' + flag + ' -- --runInBand')).toBe('none');
    }
  });
  it.each(['tests/foo.test.ts', '--runInBand', '-run TestOne', '-t "foo"', '--testPathPattern foo', '--coverage',
    '--verbose', '--quiet', '--reporter=spec', '-u', '--module core',
    '--module core --test-file tests/foo.test.ts'])('B2 preserves a normal test argument %s', args => {
    expect(evidenceKind('npm test -- ' + args)).toBe('test');
    expect(evidenceKind('npm run test:local -- ' + args)).toBe('test');
  });

  it.each(['make test', 'gmake test', 'mingw32-make test', ...managers.map(manager => manager + ' --')])(
    'B2 rejects GNU Make non-executing long option prefixes via %s', command => {
      const options = ['--just-print', '--dry-run', '--recon', '--question', '--print-data-base', '--help', '--version', '--touch'];
      const prefixes = options.flatMap(option => Array.from({ length: option.length - 2 }, (_, i) => option.slice(0, i + 3)));
      const flags = prefixes.flatMap(prefix => [prefix, prefix + '=true']);
      expect(flags.filter(flag => evidenceKind(command + ' ' + flag) !== 'none')).toEqual([]);
    });

  it.each(['jest', 'npx jest', 'vitest run', 'mocha', 'pytest', 'python -m pytest', 'eslint .',
    ...managers.map(manager => manager + ' --')])('B3 rejects project redirects via %s', command => {
    const options = ['--config other/jest.config.cjs', '--config=jest.config.js', '-c other/config', '-cother/config',
      '--rootDir other', '--rootdir=other', '--root other', '--projects other', '--selectProjects child',
      '--tsconfig other/tsconfig.json', '--project=child', '--manifest-path other/Cargo.toml'];
    expect(options.filter(option => evidenceKind(command + ' ' + option) !== 'none')).toEqual([]);
  });

  it.each([
    { runner: 'jest', options: ['--c other/config', '--c=other/config', '-ic=other/config', '-ic other/config',
      '--root-dir=other', '--rootDir other', '--roots other', '--select-projects child', '--selectProjects=child',
      '--ignore-projects root', '--projects=other', '--list-tests', '--listTests', '--show-config', '--showConfig',
      '--clear-cache', '--clearCache', '--init', '--pass-with-no-tests'] },
    { runner: 'vitest run', options: ['--c=other/config', '--p child', '-pchild', '-r=other', '--dir other', '--workspace=other/config',
      '--standalone', '--merge-reports', '--passWithNoTests'] },
    { runner: 'mocha', options: ['--package=other/package.json', '--opts other/mocha.opts', '--node-option=version', '-n version', '--n=version',
      '--pass-on-failing-test-suite'] },
    { runner: 'python -m pytest', options: ['--config-file=other/pytest.ini', '-vc other/pytest.ini',
      '--confcutdir=other', '--override-ini=testpaths=other', '--pyargs child', '--setup-plan', '--fixtures-per-test'] },
    { runner: 'eslint .', options: ['-qc other/eslint.config.js', '--env-info', '--inspect-config', '--print-config other/a.js',
      '--no-error-on-unmatched-pattern', '--pass-on-no-patterns'] },
    { runner: 'tsc', options: ['-project other', '--p=other', '-showConfig', '--list-files-only', '--clean',
      '@other/options.txt', '--build --verbose other', '-b other'] },
    { runner: 'cargo test', options: ['-pchild', '-p=child', '-vpchild', '--package=child', '--manifest-path=other/Cargo.toml',
      '--workspace', '--all', '--exclude child', '--list'] },
  ])('R2-B1 uses the same scope and skip checks for $runner and forwarded flags', ({ runner, options }) => {
    for (const command of [runner, ...managers.map(manager => manager + ' --')]) {
      expect(options.filter(option => evidenceKind(`${command} ${option}`) !== 'none')).toEqual([]);
    }
  });

  it.each([
    'npm test --ws', 'npm test --ws=true', 'npm --ws test', 'npm test --workspaces=true',
    'npm test -w=child', 'npm test --w child', 'npm test -sw child', 'npm test --workspace child',
    'npm test --workspace=child', 'npm test --iwr', 'npm test ---ws', 'npm test --if-present',
    'npm run test --if-present=true', 'npm run test --if-pres', 'npm test -- --ws', 'npm test -Dv', 'npm test -DH',
    'pnpm -r test', 'pnpm test -r', 'pnpm test -sr', 'pnpm test --recursive', 'pnpm test --recur', 'pnpm -F child test', 'pnpm test -F=child',
    'pnpm test --filter=child', 'pnpm test --filter-prod child', 'pnpm test --filter-p=child',
    'pnpm test --parallel', 'pnpm -w test', 'pnpm test --workspace-root', 'pnpm test --workspace-ro', 'pnpm test -DH',
    'yarn workspace child test', 'yarn workspaces run test', 'yarn workspaces foreach run test',
    'yarn run -T test', 'yarn test -- --cwd=child',
  ])('R2-B2 declines unknown workspace or skipped execution for %s', command => {
    expect(evidenceKind(command)).toBe('none');
  });

  it.each(['vitest init browser', 'vitest list --files-only', 'npm test -- list', 'npm run test:local -- init browser',
    'pnpm test -- list --json', 'yarn test list'])('does not treat a Vitest auxiliary command as test execution via %s', command => {
    expect(evidenceKind(command)).toBe('none');
  });

  it.each(['make test', ...managers.map(manager => manager + ' --')])(
    'B3 does not attribute external Makefiles to the current project via %s', command => {
      const flags = ['-f other/Makefile', '-fother/Makefile', '-sfother/Makefile', '-f ../Makefile', '-f -',
        '--f=other/Makefile', '--fi other/Makefile', '--file=other/Makefile', '--mak other/Makefile',
        '--makef=other/Makefile', '--makefile other/Makefile', '--file=other\\Makefile'];
      expect(flags.filter(flag => evidenceKind(command + ' ' + flag) !== 'none')).toEqual([]);
    });

  async function check(paths: string[], commands: string[], cwd = '', windows = false) {
    const calls = [
      ...paths.map((path, i) => call('w' + i, 'write', { path, content: '1' })),
      ...commands.map((command, i) => call('s' + i, 'shell', { command, cwd })),
    ];
    const sendStreamRequest = jest.fn().mockResolvedValueOnce({ id: 'batch', content: '', finishReason: 'tool_calls', toolCalls: calls })
      .mockResolvedValue({ id: 'end', content: 'done', finishReason: 'stop' });
    const execute = jest.fn().mockResolvedValue(success);
    const loop = new A9AgentLoop({ workspaceRoot: windows ? 'C:\\Work' : '/mock',
      recoveryPathPlatform: windows ? 'win32' : 'posix', provider: { sendStreamRequest },
      workspaceService: { write: jest.fn(async path => ({ path, created: true })) } as unknown as A9WorkspacePort,
      runner: { execute } });
    let result = await loop.runTurn('check scope');
    for (let i = 0; result.pendingApproval && i < commands.length; i++) {
      const { approvalId, bindingDigest } = result.pendingApproval;
      result = await loop.resumeAfterApproval({ approvalId, bindingDigest, decision: 'approved' });
    }
    expect(execute).toHaveBeenCalledTimes(commands.length);
    expect(result.toolCallsExecuted).toBe(calls.length);
    return result.verification;
  }

  it.each(['cd other && npm test', 'pushd other && npm test', 'cd other && npm test && cd ..',
    'npm --prefix other test', 'npm -C other test', 'npm test --prefix=other', 'pnpm --dir other test',
    'npm -C=other test', 'npm test --prefi=other', 'pnpm -C other test', 'pnpm -C=other test', 'pnpm --C=other test',
    'yarn --cwd other test', 'yarn --cwd=other test', 'make -C other test', 'make --directory=other test',
    'make test -Cother', 'make -Cother test', 'make -sCother test',
    'bash -lc "cd other && npm test"'])('B3 scopes %s to other only', async command => {
    expect(await check(['other/b.ts'], [command])).toBe('verified');
    for (const outside of ['a.ts', 'pkg/c.ts', 'other2/file.ts']) {
      expect(await check([outside], [command])).toBe('unverified');
    }
  });

  it.each(['--di', '--dir', '--dire', '--direc', '--direct', '--directo', '--director', '--directory'])(
    'B3 binds Make %s to the child and rejects ambiguous forwarding', async option => {
      for (const arg of [option + '=other', option + ' other']) {
        expect(await check(['other/a.ts'], ['make test ' + arg])).toBe('verified');
        expect(await check(['a.ts'], ['make test ' + arg])).toBe('unverified');
        for (const manager of managers) expect(evidenceKind(manager + ' -- ' + arg)).toBe('none');
      }
    });

  it.each(['cd "$DIR" && npm test', 'cd "$(pwd)" && npm test', 'cd %DIR% && npm test',
    'cd .. && npm test', 'cd ../outside && cd /mock && npm test', 'npm test -w child',
    'npm test --workspace=child', 'pnpm test --filter child', 'npm test -- --prefix other',
    'npm --prefix ../outside test', 'npm test --workspaces', 'pnpm test --filter=child',
    'npm -Cother test', 'pnpm -Cother test', 'pnpm run test --dir other', 'yarn run test --cwd other',
    'make test -sCother', 'npm test -- -sCother', 'npm test -- --rootDir other', 'tsc -p other', 'tsc -p other/tsconfig.json',
    'vitest run -p child', 'npm test -- -pchild', 'cargo test --manifest-path other/Cargo.toml'])(
    'B3 rejects indeterminate or escaping scope %s', async command => {
      expect(await check(['a.ts'], [command])).toBe('unverified');
    });

  it.each(['make -C=other test', 'make -sC=other test', 'make --direc==other test', 'make --directory==other test',
    'npm -C==other test', 'npm --prefix==other test', 'pnpm -C==other test', 'pnpm --dir==other test',
    'yarn --cwd==other test'])('R2-B3 preserves the literal directory =other for %s', async command => {
    expect(await check(['=other/b.ts'], [command])).toBe('verified');
    expect(await check(['other/b.ts'], [command])).toBe('unverified');
  });

  it.each(['make -f=Makefile test', 'make -sf=Makefile test', 'make --file==Makefile test', 'make -f =Makefile test'])(
    'R2-B3 accepts a literal local Makefile with %s', command => {
      expect(evidenceKind(command)).toBe('test');
    });

  it('B3 starts at cwd and follows changes relative to the current directory', async () => {
    expect(await check(['a.ts'], ['npm test'], 'other')).toBe('unverified');
    expect(await check(['other/b.ts'], ['npm test'], '/mock/other')).toBe('verified');
    expect(await check(['a.ts'], ['npm test'], '/outside')).toBe('unverified');
    expect(await check(['a.ts'], ['cd .. && npm test'], 'other')).toBe('verified');
    expect(await check(['a.ts'], ['cd other && cd .. && npm test'])).toBe('verified');
    expect(await check(['other/b.ts'], ['cd . && npm --prefix other test'])).toBe('verified');
    expect(await check(['a.ts'], ['npm --prefix other test && npm test'])).toBe('verified');
    expect(await check(['other/sub/a.ts'], ['make -C other -C sub test'])).toBe('verified');
    expect(await check(['other/a.ts'], ['make -C other -C sub test'])).toBe('unverified');
    expect(await check(['a.ts'], ['npm test && cd other'])).toBe('verified');
    expect(await check(['a.ts'], ['npm test && cd other && npm test'])).toBe('unverified');
    expect(await check(['../a.ts'], ['npm test'])).toBe('unverified');
  });

  it('B3 normalizes Windows scope and directory boundaries', async () => {
    expect(await check(['other/B.ts'], ['cd .\\OTHER && npm test'], '', true)).toBe('verified');
    expect(await check(['other2/B.ts'], ['npm test'], 'C:\\work\\OTHER', true)).toBe('unverified');
    expect(await check(['.\\OTHER\\B.ts'], ['npm test'], 'c:\\work\\other', true)).toBe('verified');
    expect(await check(['a.ts'], ['cd /d C:\\Work\\other && cd .. && npm test'], '', true)).toBe('verified');
    expect(await check(['a.ts'], ['cd /d D:\\Work && npm test'], '', true)).toBe('unverified');
  });

  it('B3 covers each target only within the checked subtree', async () => {
    const paths = ['a.ts', 'other/b.ts'];
    const sub = 'cd other && npm test';
    expect(await check(paths, [sub])).toBe('unverified');
    expect(await check(paths, [sub, 'npm test'])).toBe('verified');
    expect(await check(paths, ['tsc --noEmit'])).toBe('verified');
    expect(await check(['other/b.ts', 'pkg/c.ts'], [sub, 'cd pkg && npm test'])).toBe('verified');
  });
});
