import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { A9AgentLoop } = require('../../../core/dist');
const workspace = require('../../../workspace/dist');
const { TrustedShellRunner, createTrustedShellLoopAdapter } = require('../../../runner/dist');
const { createOfficeService } = require('../../product/a9-office-service');

describe('PR 20 real command and publication evidence', () => {
  let root: string, office: ReturnType<typeof createOfficeService>;
  // Electron runs Jest directly, without npm's PATH for child test commands.
  const originalPath = process.env.PATH;
  beforeAll(() => {
    process.env.PATH = [path.resolve(__dirname, '../../node_modules/.bin'), originalPath].filter(Boolean).join(path.delimiter);
  });
  afterAll(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-verification-')));
  });
  afterEach(async () => {
    try { await office?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  function project(dir: string, test: string, workspaces?: string[]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ private: true, scripts: { test }, workspaces }), 'utf8');
  }

  async function run(command: string, { publication, cwd = '', target = 'a.ts' }: {
    publication?: 'docx' | 'approval'; cwd?: string; target?: string;
  } = {}) {
    const workspaceService = new workspace.A9WorkspaceService(root);
    office = createOfficeService({ workspaceRoot: root, workspace, workspaceService });
    const runner = createTrustedShellLoopAdapter(new TrustedShellRunner({ logDir: path.join(root, '.agent_recovery', 'logs') }));
    const execute = jest.spyOn(runner, 'execute');
    const audit = jest.fn();
    const calls = [{ id: 'write', name: 'write', arguments: JSON.stringify({ path: target, content: '42' }) }];
    if (publication) calls.push(publication === 'docx'
      ? { id: 'office', name: 'document_write_copy', arguments: JSON.stringify({ path: 'fixture.docx',
        content: JSON.stringify({ schemaVersion: 1, format: 'docx', blocks: [{ type: 'paragraph', text: 'a\r\nb' }] }) }) }
      : { id: 'office', name: 'excel_reconcile_write', arguments: JSON.stringify({ request: '{}' }) });
    calls.push({ id: 'test', name: 'shell', arguments: JSON.stringify({ command, cwd }) });
    const sendStreamRequest = jest.fn().mockResolvedValueOnce({ id: 'batch', content: '', finishReason: 'tool_calls', toolCalls: calls })
      .mockResolvedValue({ id: 'end', content: 'done', finishReason: 'stop' });
    const officeWorkflow = publication === 'approval' ? {
      supportedTools: ['excel_reconcile_write'],
      prepare: jest.fn().mockResolvedValue({ summary: 'reconcile', bindingSha256: 'a'.repeat(64) }),
      execute: jest.fn().mockRejectedValue(Object.assign(new Error('发布前核验失败'), {
        code: 'A9_OFFICE_READBACK_MISMATCH', published: false, artifactCheck: { kind: 'excel_reconcile_write', matched: false },
      })),
    } : undefined;
    const loop = new A9AgentLoop({ workspaceRoot: root, workspaceService, externalChangePort: workspaceService,
      runner, office, officeWorkflow, provider: { sendStreamRequest }, onAuditEvent: audit });
    let result = await loop.runTurn('write and test');
    if (officeWorkflow) {
      expect(result.outcome).toBe('needs_approval');
      const { approvalId, bindingDigest } = result.pendingApproval;
      const decision = { approvalId, bindingDigest, decision: 'approved' };
      result = await loop.resumeAfterApproval(decision);
      await expect(loop.resumeAfterApproval(decision)).rejects.toMatchObject({ code: 'RUNTIME_INPUT_INVALID' });
      expect(officeWorkflow.execute).toHaveBeenCalledTimes(1);
    }
    expect(fs.readFileSync(path.join(root, target), 'utf8')).toBe('42');
    const events = audit.mock.calls.map(([event]) => event);
    const receipts = loop.getConversationHistory().filter((m: any) => m.role === 'tool');
    expect(receipts.map((m: any) => m.toolCallId)).toEqual(calls.map(c => c.id));
    const shell = events.find(e => e.type === 'tool_end' && e.data.callId === 'test')?.data.shell;
    return { result, receipts, events, shell, execute, sendStreamRequest };
  }

  it.each(['docx', 'approval'] as const)('B1 stops at an unpublished mismatch via %s', async publication => {
    project(root, 'node -e "console.log(42)"');
    const { result, events, execute, receipts, sendStreamRequest } = await run('npm test', { publication });
    expect(fs.existsSync(path.join(root, 'fixture.docx'))).toBe(false);
    const fact = { published: false, artifactCheck: { matched: false }, error: { code: 'A9_OFFICE_READBACK_MISMATCH' } };
    expect(JSON.parse(receipts[1].content)).toMatchObject(fact);
    const end = events.find(e => e.type === 'tool_end' && e.data.callId === 'office');
    expect(JSON.parse(end.data.result)).toMatchObject(fact);
    expect({ outcome: result.outcome, verification: result.verification, runs: execute.mock.calls.length,
      requests: sendStreamRequest.mock.calls.length }).toEqual({
      outcome: 'completed_with_warnings', verification: 'unverified', runs: 0, requests: 1,
    });
    expect(result.verificationEvidence).toBeUndefined();
    expect(result.finalMessage).toContain('未发布');
    expect(receipts[2].content).toContain('未执行');
    expect(receipts[2].content).toContain('not_executed');
    expect(events.filter(e => ['tool_start', 'tool_end'].includes(e.type) && e.data.callId === 'test')).toEqual([]);
  });

  it.each(['-n', '--just-prin'])('B2 does not count npm forwarding a Make dry run via %s', async flag => {
    project(root, 'make test');
    fs.writeFileSync(path.join(root, 'Makefile'), 'test:\n\tnode gen.js\n', 'utf8');
    fs.writeFileSync(path.join(root, 'gen.js'), "require('fs').writeFileSync('ran.txt', 'YES'); console.log('GENERATED')", 'utf8');
    const { result, shell, receipts } = await run('npm test -- ' + flag);
    expect(shell).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('node gen.js') });
    expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0, stdout: shell.stdout });
    expect(shell.stdout).not.toContain('GENERATED');
    expect(fs.existsSync(path.join(root, 'ran.txt'))).toBe(false);
    expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
    expect(result.verificationEvidence).toBeUndefined();
  });

  it.each([
    ['B3', 'npm test -- --config other/jest.config.cjs'],
    ['B3', 'jest --runInBand --config other/jest.config.cjs'],
    ['B3', 'make test --direc=other'],
    ['R2-B1', 'jest --runInBand --c other/jest.config.cjs'],
    ['R2-B1', 'jest --runInBand --c=other/jest.config.cjs'],
    ['R2-B1', 'jest -ic=other/jest.config.cjs'],
    ['R2-B1', 'jest --runInBand --root-dir=other'],
    ['R2-B1', 'npm test -- --c=other/jest.config.cjs'],
  ])('%s rejects unrelated project evidence from %s', async (_finding, command) => {
    const child = path.join(root, 'other');
    project(root, 'jest --runInBand');
    fs.mkdirSync(child);
    fs.writeFileSync(path.join(child, 'jest.config.cjs'), 'module.exports = { rootDir: __dirname };', 'utf8');
    for (const dir of [root, child]) {
      const marker = dir === root ? 'tested.txt' : 'other-tested.txt';
      const mark = `require('fs').writeFileSync(__dirname + '/${marker}', 'ok');`;
      fs.writeFileSync(path.join(dir, 'check.test.js'), `test('check', () => { ${mark} });`, 'utf8');
      fs.writeFileSync(path.join(dir, 'check.js'), mark, 'utf8');
      fs.writeFileSync(path.join(dir, 'Makefile'), 'test:\n\tnode check.js\n', 'utf8');
    }
    const { result, shell, receipts } = await run(command);
    expect(shell).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0, stdout: shell.stdout, stderr: shell.stderr });
    expect(fs.readFileSync(path.join(child, 'other-tested.txt'), 'utf8')).toBe('ok');
    expect(fs.existsSync(path.join(root, 'tested.txt'))).toBe(false);
    expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
    expect(result.verificationEvidence).toBeUndefined();
  });

  it.each(['npm test --if-present', 'npm run test --if-present', 'npm run test --if-pres'])(
    'R2-B2 does not count a missing npm script via %s', async command => {
      fs.writeFileSync(path.join(root, 'package.json'), '{"private":true,"scripts":{"test:other":"node check.js"}}', 'utf8');
      fs.writeFileSync(path.join(root, 'check.js'), "require('fs').writeFileSync('tested.txt', 'ran');", 'utf8');
      const { result, shell, receipts } = await run(command);
      expect(shell).toMatchObject({ exitCode: 0, stdout: '' });
      expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0 });
      expect(fs.existsSync(path.join(root, 'tested.txt'))).toBe(false);
      expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
      expect(result.verificationEvidence).toBeUndefined();
    });

  it.each(['--ws', '--ws=true', '-w other'])('R2-B2 rejects npm child-only execution via %s', async flag => {
    const child = path.join(root, 'other');
    project(root, 'node check.js', ['other']);
    project(child, 'node check.js');
    fs.writeFileSync(path.join(root, 'check.js'), [
      "const fs = require('fs'); require('assert').strictEqual(fs.readFileSync('a.ts', 'utf8'), '42');",
      "fs.writeFileSync('tested.txt', 'root'); console.log('ROOT_TEST');",
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(child, 'check.js'), [
      "const fs = require('fs'); require('assert').strictEqual(require('path').basename(process.cwd()), 'other');",
      "require('assert').strictEqual(fs.existsSync('a.ts'), false);",
      "fs.writeFileSync('other-tested.txt', 'other'); console.log('CHILD_TEST');",
    ].join('\n'), 'utf8');
    const { result, shell, receipts } = await run('npm test ' + flag);
    expect(shell).toMatchObject({ exitCode: 0, stdout: expect.stringContaining('CHILD_TEST') });
    expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0, stdout: shell.stdout });
    expect(fs.readFileSync(path.join(child, 'other-tested.txt'), 'utf8')).toBe('other');
    expect(fs.existsSync(path.join(root, 'tested.txt'))).toBe(false);
    expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
    expect(result.verificationEvidence).toBeUndefined();
  });

  it('R2-B2 declines an npm version switch packed into a short option group', async () => {
    project(root, 'node check.js');
    fs.writeFileSync(path.join(root, 'check.js'), "require('fs').writeFileSync('tested.txt', 'ran');", 'utf8');
    const { result, shell, receipts } = await run('npm test -Dv');
    expect(shell).toMatchObject({ exitCode: 0, stdout: expect.stringMatching(/^\d+\.\d+\.\d+\s*$/) });
    expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0, stdout: shell.stdout });
    expect(fs.existsSync(path.join(root, 'tested.txt'))).toBe(false);
    expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
    expect(result.verificationEvidence).toBeUndefined();
  });

  it.each([
    ['-C=other', 'other', '=other'],
    ['-C=other', '=other', '=other'],
    ['-Cother', 'other', 'other'],
    ['-C other', 'other', 'other'],
    ['--directory=other', 'other', 'other'],
    ['--direc==other', '=other', '=other'],
  ])('R2-B3 Make %s with a write under %s executes in %s', async (flag, targetDir, actualDir) => {
    for (const name of ['other', '=other']) {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'Makefile'), 'test:\n\tnode check.js\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'check.js'), [
        `require('assert').strictEqual(require('path').basename(process.cwd()), '${name}');`,
        "const fs = require('fs'); const content = fs.existsSync('b.ts') ? fs.readFileSync('b.ts', 'utf8') : 'missing';",
        `console.log('TEST_CWD ${name} READ ' + content);`,
      ].join('\n'), 'utf8');
    }
    const command = `make ${flag} test`;
    const { result, shell, receipts } = await run(command, { target: `${targetDir}/b.ts` });
    const covered = targetDir === actualDir;
    expect(shell).toMatchObject({ exitCode: 0, stdout: expect.stringContaining(`TEST_CWD ${actualDir} READ ${covered ? '42' : 'missing'}`) });
    expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0, stdout: shell.stdout });
    expect(fs.existsSync(path.join(root, actualDir, 'b.ts'))).toBe(covered);
    expect(result).toMatchObject(covered ? { outcome: 'completed', verification: 'verified' }
      : { outcome: 'completed_with_warnings', verification: 'unverified' });
    expect(result.verificationEvidence).toEqual(covered ? { command, exitCode: 0 } : undefined);
  });

  it.each([
    ['npm -C=other test', 'other', 'other', true],
    ['npm -C==other test', '=other', '=other', true],
    ['npm -C==other test', 'other', '=other', false],
    ['npm -Cother test', 'other', 'root', false],
  ] as const)('R2-B3 %s with a write under %s executes at %s', async (command, targetDir, actualDir, verified) => {
    for (const dir of [root, path.join(root, 'other'), path.join(root, '=other')]) {
      project(dir, 'node check.js');
      fs.writeFileSync(path.join(dir, 'check.js'), [
        `require('assert').strictEqual(process.cwd(), ${JSON.stringify(dir)});`,
        "const fs = require('fs'); const content = fs.existsSync('b.ts') ? fs.readFileSync('b.ts', 'utf8') : 'missing';",
        `console.log('TEST_CWD ${dir === root ? 'root' : path.basename(dir)} READ ' + content);`,
      ].join('\n'), 'utf8');
    }
    const { result, shell, receipts } = await run(command, { target: `${targetDir}/b.ts` });
    expect(shell).toMatchObject({ exitCode: 0, stdout: expect.stringContaining(`TEST_CWD ${actualDir} READ ${verified ? '42' : 'missing'}`) });
    expect(JSON.parse(receipts[1].content)).toMatchObject({ exitCode: 0, stdout: shell.stdout });
    expect(result.verificationEvidence).toEqual(verified ? { command, exitCode: 0 } : undefined);
    expect(result).toMatchObject(verified ? { outcome: 'completed', verification: 'verified' }
      : { outcome: 'completed_with_warnings', verification: 'unverified' });
  });

  it.each(['tests/foo.test.ts', '--runInBand', '-t "case"', '--verbose'])(
    'keeps evidence for npm forwarding plain Jest arguments %s', async args => {
      project(root, 'jest --runInBand');
      fs.mkdirSync(path.join(root, 'tests'));
      fs.writeFileSync(path.join(root, 'tests/foo.test.ts'), [
        "test('case', () => { const fs = require('fs'); expect(fs.readFileSync('a.ts', 'utf8')).toBe('42');",
        "fs.writeFileSync('tested.txt', 'ok'); });",
      ].join('\n'), 'utf8');
      const command = `npm test -- ${args}`;
      const { result, shell } = await run(command);
      expect(shell).toMatchObject({ exitCode: 0 });
      expect(fs.readFileSync(path.join(root, 'tested.txt'), 'utf8')).toBe('ok');
      expect(result).toMatchObject({ outcome: 'completed', verification: 'verified', verificationEvidence: { command, exitCode: 0 } });
    });

  it.each([
    { script: 'test', args: ['--quiet'] },
    { script: 'test', args: ['--reporter=spec'] },
    { script: 'test:local', args: ['--module', 'core'] },
  ])('keeps evidence for npm run $script forwarding $args', async ({ script, args }) => {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, scripts: { [script]: 'node check.js' } }), 'utf8');
    fs.writeFileSync(path.join(root, 'check.js'), [
      `require('assert').deepStrictEqual(process.argv.slice(2), ${JSON.stringify(args)});`,
      "const fs = require('fs'); require('assert').strictEqual(fs.readFileSync('a.ts', 'utf8'), '42');",
      "fs.writeFileSync('tested.txt', 'ok');",
    ].join('\n'), 'utf8');
    const command = `${script === 'test' ? 'npm test' : 'npm run test:local'} -- ${args.join(' ')}`;
    const { result, shell } = await run(command);
    expect(shell).toMatchObject({ exitCode: 0 });
    expect(fs.readFileSync(path.join(root, 'tested.txt'), 'utf8')).toBe('ok');
    expect(result).toMatchObject({ outcome: 'completed', verification: 'verified', verificationEvidence: { command, exitCode: 0 } });
  });

  it.each(['cd', 'cwd', 'root'])('B3 binds npm test to the checked project via %s', async mode => {
    const child = mode !== 'root';
    project(root, 'node check.js');
    fs.writeFileSync(path.join(root, 'check.js'), [
      "const fs = require('fs'); require('assert').strictEqual(fs.readFileSync('a.ts', 'utf8'), '42');",
      "fs.writeFileSync('tested.txt', 'ok'); console.log('ROOT_TEST');",
    ].join('\n'), 'utf8');
    project(path.join(root, 'other'), 'node -e "require(\'assert\').strictEqual(2+2,4);console.log(\'UNRELATED\')"');
    const { result, shell } = await run(mode === 'cd' ? 'cd other && npm test' : 'npm test', { cwd: mode === 'cwd' ? 'other' : '' });
    expect(shell).toMatchObject({ exitCode: 0, stdout: expect.stringContaining(child ? 'UNRELATED' : 'ROOT_TEST') });
    expect(fs.existsSync(path.join(root, 'tested.txt'))).toBe(!child);
    if (child) {
      expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
      expect(result.verificationEvidence).toBeUndefined();
    } else {
      expect(result).toMatchObject({ verification: 'verified', externalChanges: expect.arrayContaining([
        expect.objectContaining({ path: 'tested.txt', recoverable: true }),
      ]) });
    }
  });
});
