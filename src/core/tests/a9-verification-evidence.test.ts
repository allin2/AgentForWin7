import {
  A9AgentLoop, A9ExternalChangePort, A9ModelPort, A9RunnerPort, A9WorkspacePort,
  PermissionMode, evidenceKind,
} from '../src';
import {
  classifyShellCommandForVerification, DIRECT_VERIFICATION_COMMANDS, NEUTRAL_COMMANDS,
  NPX_VERIFICATION_COMMANDS, READ_ONLY_GIT_COMMANDS,
} from '../src/a9-verification-evidence';

type Step = { tool: 'read' | 'edit' | 'shell'; command?: string };

async function runSequence(
  steps: Step[],
  externalReports: Array<{ path: string; kind: 'created' | 'modified'; recoverable: boolean; newHash?: string }[]> = [],
  options: { exitCodes?: number[]; events?: any[]; redactText?: (value: string) => string } = {},
) {
  let request = 0;
  let collection = 0;
  const provider: A9ModelPort = {
    sendStreamRequest: jest.fn().mockImplementation(async () => {
      const next = steps[request++];
      if (!next) return { id: 'final', content: 'Done', finishReason: 'stop' };
      return {
        id: `response-${request}`, content: '', finishReason: 'tool_calls',
        toolCalls: [{ id: `call-${request}`, name: next.tool, arguments: JSON.stringify(next.tool === 'edit'
          ? { path: 'calc.ts', old_text: 'old', new_text: 'new' }
          : next.tool === 'read' ? { path: 'calc.ts' } : { command: next.command }) }],
      };
    }),
  };
  const workspace: A9WorkspacePort = {
    list: jest.fn().mockResolvedValue({ entries: [] }), read: jest.fn().mockResolvedValue({ content: 'old' }),
    search: jest.fn().mockResolvedValue({ matches: [] }), write: jest.fn().mockResolvedValue({ created: true }),
    edit: jest.fn().mockResolvedValue({ replaced: true }), copy: jest.fn().mockResolvedValue({ copied: true }),
    move: jest.fn().mockResolvedValue({ moved: true }), delete: jest.fn().mockResolvedValue({ deleted: true }),
  };
  let execution = 0;
  const runner: A9RunnerPort = { execute: jest.fn().mockImplementation(async () => ({
    status: 'exited', exitCode: options.exitCodes?.[execution++] ?? 0, stdout: 'ok', stderr: '', durationMs: 1, timedOut: false,
  })) };
  const externalChangePort: A9ExternalChangePort = {
    freezeTurnBaseline: jest.fn().mockResolvedValue({}),
    collectExternalChanges: jest.fn().mockImplementation(async () => ({
      changes: externalReports[collection++] || [], unrecoverable: [],
    })),
  };
  const loop = new A9AgentLoop({ workspaceRoot: '/mock/workspace', provider, workspaceService: workspace,
    runner, externalChangePort, permissionMode: PermissionMode.FULL_ACCESS,
    ...(options.events ? { onEvent: (event) => options.events!.push(event) } : {}),
    ...(options.redactText ? { redactText: options.redactText } : {}),
  });
  return loop.runTurn('Fix calc.ts');
}

describe('A9-26 verification hypotheses before repair', () => {
  it('R1-01 H1 edit → Write-Output is unverified', async () => {
    const result = await runSequence([{ tool: 'edit' }, { tool: 'shell', command: "Write-Output 'smoke-verified'" }]);
    expect(result.verification).toBe('unverified');
  });

  it.each(['git status', 'git diff', 'git log', 'node -v', 'npm -v', 'python --version'])(
    'R1-01 H2 edit → %s is unverified', async (command) => {
      const result = await runSequence([{ tool: 'edit' }, { tool: 'shell', command }]);
      expect(result.verification).toBe('unverified');
    },
  );

  it('R1-01 H3 edit → npm test → type x remains verified with the same baseline change', async () => {
    const same = [{ path: 'calc.ts', kind: 'modified' as const, recoverable: true }];
    const result = await runSequence([
      { tool: 'edit' }, { tool: 'shell', command: 'npm test' }, { tool: 'shell', command: 'type calc.ts' },
    ], [same, same]);
    expect(result.verification).toBe('verified');
  });

  it('R1-01 H4 未复现 shell generates a file → npm test remains verified', async () => {
    const result = await runSequence([
      { tool: 'shell', command: 'node gen.js' }, { tool: 'shell', command: 'npm test' },
    ], [
      [{ path: 'generated.js', kind: 'created', recoverable: true }],
      [{ path: 'generated.js', kind: 'created', recoverable: true }],
    ]);
    expect(result.verification).toBe('verified');
  });

  it.each(NEUTRAL_COMMANDS)('R1-02 neutral table: %s', (command) => {
    expect(classifyShellCommandForVerification(command)).toBe('neutral');
  });
  it.each(READ_ONLY_GIT_COMMANDS)('R1-02 read-only git table: %s', (command) => {
    expect(classifyShellCommandForVerification(`git ${command}`)).toBe('neutral');
  });
  it.each(DIRECT_VERIFICATION_COMMANDS)('R1-02 verification table: %s', (command) => {
    expect(classifyShellCommandForVerification(command)).toBe('verify');
  });
  it.each(NPX_VERIFICATION_COMMANDS)('R1-02 npx verification table: %s', (command) => {
    expect(classifyShellCommandForVerification(`npx ${command}`)).toBe('verify');
  });

  it.each([
    ['npm test', 'verify'], ['npm run build', 'verify'], ['npm t', 'verify'],
    ['yarn test', 'verify'], ['yarn run lint', 'verify'], ['pnpm test', 'verify'], ['pnpm run check', 'verify'],
    ['dotnet build', 'verify'], ['dotnet test', 'verify'], ['cargo build', 'verify'], ['cargo test', 'verify'],
    ['cargo check', 'verify'], ['go build', 'verify'], ['go test', 'verify'], ['go vet', 'verify'],
    ['node gen.js', 'verify'], ['python test.py', 'verify'], ['py test.py', 'verify'],
    ['npm -v', 'neutral'], ['node --version', 'neutral'], ['python --help', 'neutral'],
    ['rm x', 'mutating'], ['npm install', 'mutating'], ['git add x', 'mutating'],
    ['echo ok | npm test', 'mutating'], ['echo ok | rm x', 'mutating'],
  ] as const)('R1-02 classify %s as %s', (command, expected) => {
    expect(classifyShellCommandForVerification(command)).toBe(expected);
  });

  it('R1-03 verify after edit records redacted evidence, then a new shell change invalidates it', async () => {
    const events: any[] = [];
    const result = await runSequence([
      { tool: 'edit' }, { tool: 'shell', command: 'npm test' }, { tool: 'shell', command: 'copy file.txt copied.txt' },
    ], [], { events });
    expect(result.verification).toBe('unverified');
    expect(events.find((event) => event.type === 'turn_completed').data.verificationEvidence).toBeUndefined();
    const verifiedEvents: any[] = [];
    const verified = await runSequence([{ tool: 'edit' }, { tool: 'shell', command: 'npm test' }], [], {
      events: verifiedEvents, redactText: () => 'npm ***',
    });
    expect(verified.verificationEvidence).toEqual({ command: 'npm ***', exitCode: 0 });
    expect(verifiedEvents.find((event) => event.type === 'turn_completed').data.verificationEvidence)
      .toEqual({ command: 'npm ***', exitCode: 0 });
  });

  it('R1-03 failed verification leaves a mutated turn unverified', async () => {
    const result = await runSequence([{ tool: 'edit' }, { tool: 'shell', command: 'npm test' }], [], { exitCodes: [1] });
    expect(result.verification).toBe('unverified');
    expect(result.verificationEvidence).toBeUndefined();
  });

  it('R1-03 a changed hash after verification invalidates it; a test-generated file is verified by that test', async () => {
    const changed = await runSequence([
      { tool: 'edit' }, { tool: 'shell', command: 'npm test' }, { tool: 'shell', command: 'type calc.ts' },
    ], [
      [{ path: 'calc.ts', kind: 'modified', recoverable: true, newHash: 'a' }],
      [{ path: 'calc.ts', kind: 'modified', recoverable: true, newHash: 'b' }],
    ]);
    expect(changed.verification).toBe('unverified');
    const generated = await runSequence([{ tool: 'edit' }, { tool: 'shell', command: 'npm test' }], [
      [{ path: 'report.txt', kind: 'created', recoverable: true, newHash: 'report-hash' }],
    ]);
    expect(generated.verification).toBe('verified');
  });

  it.each([
    'powershell -Command "Write-Output ok"', 'cmd /c "echo ok"',
  ])('R1-04 shell host neutral payload %s', (command) => {
    expect(classifyShellCommandForVerification(command)).toBe('neutral');
  });
  it.each([
    'powershell -Command "npm test"', 'cmd /c "npm test"',
  ])('R1-04 shell host verification payload %s', (command) => {
    expect(classifyShellCommandForVerification(command)).toBe('verify');
  });
  it('R1-04 opaque host payload is mutating', () => {
    expect(classifyShellCommandForVerification('powershell -Command')).toBe('mutating');
  });

  it('R1-05 W41 read → edit → Write-Output replay is unverified', async () => {
    const result = await runSequence([
      { tool: 'read' }, { tool: 'edit' }, { tool: 'shell', command: "Write-Output 'smoke-verified'" },
    ]);
    expect(result.verification).toBe('unverified');
  });

  it('A5-1 a mutating-class command without file changes has no observed side effect', async () => {
    const result = await runSequence([{ tool: 'shell', command: 'node -e "console.log(1)"' }]);
    expect(result.outcome).toBe('completed');
    expect(result.verification).toBe('not_applicable');
    expect(result.verificationEvidence).toBeUndefined();
  });

  it.each([
    ['npm test || echo ok', 'mutating'],
    ['npm test; echo done', 'mutating'],
    ['npm test | findstr PASS', 'mutating'],
    ['npm test || exit 0', 'mutating'],
    ['npm run build && npm test', 'verify'],
    ['cd sub && npm test', 'verify'],
    ['npm test && echo done', 'verify'],
    ['git log | findstr x', 'neutral'],
  ] as const)('B1 compound exit status: %s → %s', (command, expected) => {
    expect(classifyShellCommandForVerification(command)).toBe(expected);
  });

  it('B1 edit then masked failing test with overall exit 0 remains unverified', async () => {
    const result = await runSequence([
      { tool: 'edit' }, { tool: 'shell', command: 'npm test || echo ok' },
    ], [], { exitCodes: [0] });
    expect(result.outcome).toBe('completed_with_warnings');
    expect(result.verification).toBe('unverified');
    expect(result.verificationEvidence).toBeUndefined();
  });

  it('A5-1 an observed external file change makes a mutating-class command unverified', async () => {
    const result = await runSequence([{ tool: 'shell', command: 'node -e "writeFile()"' }], [
      [{ path: 'generated.txt', kind: 'created', recoverable: true, newHash: 'new' }],
    ]);
    expect(result.outcome).toBe('completed_with_warnings');
    expect(result.verification).toBe('unverified');
    expect(result.verificationEvidence).toBeUndefined();
  });

  it('A5-1 Git worktree mutation remains a side effect without an external file report', async () => {
    const result = await runSequence([{ tool: 'shell', command: 'git add calc.ts' }]);
    expect(result.outcome).toBe('completed_with_warnings');
    expect(result.verification).toBe('unverified');
    expect(result.verificationEvidence).toBeUndefined();
  });
});

describe('evidenceKind (independent of legacy verification eligibility)', () => {
  const cases = {
    test: [
      'jest --testNamePattern "case #1 && #2"', "pytest -k 'abc#def'", 'echo "#" && npm test',
      'go test -v ./...', 'go test -run TestList', 'jest --runInBand', 'tsc --noEmit && jest',
      'jest', 'vitest run', 'pytest', 'mocha', 'go test ./...', 'cargo test', 'npm test', 'npm run test',
      'npm run test:unit:ci', 'pnpm test', 'yarn run test', 'npx jest', 'dotnet test', 'python -m pytest', 'node --test',
      '"C:\\Program Files\\Node\\npm.CMD" RUN "TEST:unit"', 'cd "space && dir" && npm test && echo ok',
      'mvn test', 'make test', 'node gen.js && jest --testNamePattern "a ; b"', 'npm run build && npm test',
    ],
    build: ['tsc', 'tsc --noEmit false', 'npm run build', 'npm run compile', 'vite build', 'npx vite build',
      'cargo build', 'dotnet build', 'go build', 'MSBuild.exe', 'gradle build', 'mvn compile', 'npm test && npm run build'],
    lint_or_check: ['eslint .', 'tsc --noEmit', 'npx tsc --NOEMIT', 'npm run lint', 'npm run typecheck',
      'npm run docs:check', 'npm run verify:tools', 'cargo check', 'go vet', 'npm run test && npm run lint'],
    generic_script: ['npm run foo', 'npm run custom', 'node gen.js', 'python script.py', 'py test.py',
      'node "jest.js"', 'npm run pretest', 'npm run build-fake', 'npm run verifyLater', 'npm run "test && fake"',
      'npm run custom -- test', 'node gen.js --test', 'npm test && node gen.js', 'npm run test:'],
    none: [
      'echo safe # && npm test', '# npm test', 'echo safe # skipped && tsc', 'npm test # && echo skipped',
      'echo safe ^&& npm test', 'echo $(echo skipped) && npm test',
      'go test -list .', 'go test -list=TestFoo', 'go test --list .', 'go test ./... --list=.',
      'go test -test.list=.', 'go test --test.list .', 'go test "-list=Test.*"',
      'jest --clearCache', 'jest --clearCache=true', 'npx JEST --CLEARCACHE=true', 'jest --clear-cache',
      'npm test -- --clearCache=true', 'npm test -- --listTests=true', 'npm test -- --fixtures',
      'tsc -?', 'tsc -h', 'tsc -v', 'tsc --all', 'npx tsc -?',
      'tsc -? --pretty', 'tsc --all=true', 'tsc -h=true', 'npx tsc -v=true',
      'jest --listTests=true', 'npx JEST --LIST-TESTS=true', 'jest "--listTests=true"',
      'pytest --setup-only', 'pytest --setup-only=true', 'python -m pytest --collect-only=true',
      'pytest --co', 'pytest --setup-plan', 'pytest --collectonly', 'npm test -- --dry-run=true',
      'tsc --init', 'tsc --init=true', 'npx tsc --showConfig', 'tsc --showConfig=true',
      'tsc --version', 'tsc --version=true', 'tsc --help', 'tsc --help=all', 'tsc --listFilesOnly',
      'tsc -v --pretty', 'tsc --build --dry', 'npm run build && jest --listTests=true',
      '', 'git status', 'npm install', 'echo "npm test"', 'echo test', 'fake-jest', 'pytest.py',
      'npx jest-fake', 'npx @other/jest', 'vitest list', 'npm test --if-present', 'tsc --showConfig', 'tsc --version', 'npm run', 'jest --help', 'npm test ; echo ok', 'npm test || true',
      'npm test | cat', 'npm test && rm x', 'npm test &&', 'npm run "test"-fake', 'npm run "test',
      'npm test\nnode gen.js', 'npm run "not test" ; npm test', 'npm test > log', 'jest --listTests'],
  };
  for (const [kind, commands] of Object.entries(cases)) {
    it.each(commands)(kind + ' for %s', command => expect(evidenceKind(command)).toBe(kind));
  }
});

describe('evidenceKind auxiliary modes', () => {
  const javascriptTestOptions = [
    '--listTests', '--showConfig', '--clearCache', '--init', '--collect-only', '--dry-run',
    '--help', '-h', '--version', '-v',
  ];
  const optionsByCommand = {
    'go test': ['c', 'list', 'h', 'help', 'n'].flatMap(flag =>
      ['-', '--', '-test.', '--test.'].map(prefix => prefix + flag)),
    pytest: [
      '--fixtures', '--fixtures-per-test', '--markers', '--co', '--collect-only', '--setup-only',
      '--setup-plan', '--trace-config', '--version', '--help', '-h', '-V',
    ],
    jest: javascriptTestOptions,
    vitest: javascriptTestOptions,
    mocha: ['--list-interfaces', '--list-reporters', '--dry-run', '--help', '-h', '--version', '-V'],
    'cargo test': ['--no-run', '--list', '--help', '-h', '--version', '-V'],
    tsc: ['-?', '-h', '-v', '--help', '--version', '--init', '--showConfig', '--all', '--listFilesOnly'],
    eslint: ['--print-config', '--init', '--help', '-h', '--version', '-v'],
  };

  it.each([
    ...Object.entries(optionsByCommand).flatMap(([command, options]) => options.flatMap(option =>
      [`${command} ${option}`, `${command} ${option}=true`])),
    'vitest list', 'npx vitest list', 'vitest list --filesOnly',
    'npx jest --version -c config.json', 'npx vitest -v=true', 'npx mocha --list-reporters',
    'npx tsc --listFilesOnly', 'npx eslint -v=1',
    'py.test --fixtures-per-test', 'python -m pytest --fixtures', 'python3 -m pytest -V',
    'py -m pytest --trace-config=true',
    'go test ./pkg -test.n=true', 'go build -n ./...', 'go vet -n ./...',
    'cargo test -p pkg -- --list', 'npm test && pytest --markers',
  ])('returns none for %s', command => expect(evidenceKind(command)).toBe('none'));

  it.each([
    'go test -v ./...', 'go test -test.v=true ./...', 'pytest -v', 'py.test -v tests',
    'python -m pytest -v tests', 'cargo test -v', 'mocha --reporter spec',
    'jest --runTestsByPath sample.test.js', 'vitest run --coverage',
  ])('keeps test evidence for %s', command => expect(evidenceKind(command)).toBe('test'));
});

describe('evidenceKind Make and package manager options', () => {
  const make = ['make', 'gmake', 'mingw32-make'];
  const makeOptions = [
    '-n', '--just-print', '--dry-run', '--recon', '-q', '--question', '-v', '--version',
    '-h', '--help', '-sn', '-nq', '-np', '-pq', '-t', '--touch',
  ];
  const managers = ['npm', 'pnpm', 'yarn'];
  const managerOptions = ['-v', '--version', '-h', '--help', '--dry-run', '-vs', '-sh', '-rhv'];
  const forwardedAuxiliaryOptions = [
    '--clearCache', '--listTests', '--fixtures', '--fixtures-per-test', '--markers', '--co',
    '--collect-only', '--setup-only', '--setup-plan', '--showConfig', '--dry-run', '--help',
    '--version', '--list', '--no-run', '--list-reporters', '--list-interfaces',
  ];

  it.each([
    ...make.flatMap(command => makeOptions.flatMap(flag => [`${command} test ${flag}`, `${command} test ${flag}=true`])),
    ...managers.flatMap(command => [
      ...managerOptions.flatMap(flag => [`${command} test ${flag}`, `${command} run build ${flag}=true`]),
      `${command} --version test`, `${command} help test`,
      `${command} test -- --version`, `${command} test -- --help`, `${command} test -- --dry-run`, `${command} test -- -vs`,
    ]),
    ...forwardedAuxiliaryOptions.flatMap(flag => [`npm run test -- ${flag}`, `npm run test -- ${flag}=true`]),
    'pnpm test -- --listTests', 'yarn test -- --fixtures',
    'make -sn test', 'make test -p -q', 'make test --print-data-base --just-print', 'make build -n',
    '"C:\\Tools for Windows\\mingw32-make.EXE" test -sn', 'npm test -v --silent',
    'npm test --versions', 'npm test --usage', 'npm test -version', 'npm test -?', 'npm test --help -- --verbose',
    'npm test && make test --recon',
  ])('returns none for %s', command => expect(evidenceKind(command)).toBe('none'));

  it.each([
    ...make.flatMap(command => [`${command} test`, `${command} test -p`, `${command} test -- -n`]),
    ...managers.flatMap(command => ['--runInBand', '--watchAll=false', '-t foo'].map(flag =>
      `${command} test -- ${flag}`)),
    'make test -sfMakefile-with-version', 'make test -N foo', 'npm test --silent',
    'npm test -verbose', 'npm run test', 'pnpm test', 'yarn test help',
  ])('keeps test evidence for %s', command => expect(evidenceKind(command)).toBe('test'));
});
