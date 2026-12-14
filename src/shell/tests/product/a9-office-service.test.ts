import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
const { createOfficeService } = require('../../product/a9-office-service');
const realWorkspace = require('../../../workspace/dist');
const { processOffice } = require('../../product/office-lite-engine');

// Real Workers start and stop slowly on a loaded host. These limits only bound a hung case; the product limits
// under test stay in the assertions. The case budget ends first so the phase report is printed before Jest gives up.
const CASE_BUDGET_MS = 25_000;
const CLOSE_GRACE_MS = 2_000;
jest.setTimeout(30_000);

interface MockWorkerTiming { created: number; online?: number; terminating?: number; exited?: number }
const mockWorkerTimings: MockWorkerTiming[] = [];
// Observes the real Worker that the service starts; behavior, resource limits and events are unchanged.
jest.mock('worker_threads', () => {
  const actual = jest.requireActual('worker_threads');
  return {
    ...actual,
    Worker: class extends actual.Worker {
      private readonly timing: MockWorkerTiming = { created: Date.now() };
      constructor(...args: unknown[]) {
        super(...args);
        mockWorkerTimings.push(this.timing);
        this.once('online', () => { this.timing.online = Date.now(); });
        this.once('exit', () => { this.timing.exited = Date.now(); });
      }
      terminate() {
        this.timing.terminating ??= Date.now();
        return super.terminate();
      }
    },
  };
});

type OfficeService = ReturnType<typeof createOfficeService>;
interface CaseClock { own(service: OfficeService): OfficeService; close(service: OfficeService): Promise<void> }

/**
 * Runs one case and prints start, terminate and close durations if it fails or overruns. Each case closes its own
 * service; only after an overrun does the clock close what that hung case still holds, never another case's service.
 */
function timedCase(body: (clock: CaseClock) => Promise<void>): () => Promise<void> {
  return async () => {
    const started = Date.now();
    const firstWorker = mockWorkerTimings.length;
    const open = new Set<OfficeService>();
    const closes: { started: number; finished?: number }[] = [];
    const clock: CaseClock = {
      own(service) { open.add(service); return service; },
      async close(service) {
        open.delete(service);
        const entry: { started: number; finished?: number } = { started: Date.now() };
        closes.push(entry);
        await service.close();
        entry.finished = Date.now();
      },
    };
    const span = (from?: number, to?: number) => from === undefined ? 'not-started'
      : to === undefined ? `unfinished-after-${Date.now() - from}ms` : `${to - from}ms`;
    let budget: NodeJS.Timeout | undefined, grace: NodeJS.Timeout | undefined;
    try {
      await Promise.race([body(clock), new Promise<never>((_resolve, reject) => {
        budget = setTimeout(() => reject(new Error(`OFFICE_TEST_CASE_BUDGET_EXCEEDED: ${CASE_BUDGET_MS}ms`)), CASE_BUDGET_MS);
      })]);
    } catch (error) {
      const pending = Promise.allSettled([...open].map((service) => clock.close(service)));
      await Promise.race([pending, new Promise((resolve) => { grace = setTimeout(resolve, CLOSE_GRACE_MS); })]);
      const workers = mockWorkerTimings.slice(firstWorker).map((timing) =>
        `start=${span(timing.created, timing.online)} terminate=${span(timing.terminating, timing.exited)}`);
      console.error(`OFFICE_TEST_PHASES total=${Date.now() - started}ms workers=[${workers.join('; ')}] close=[${
        closes.map((entry) => span(entry.started, entry.finished)).join(', ')}]`);
      throw error;
    } finally {
      clearTimeout(budget); clearTimeout(grace);
    }
  };
}

describe('Office Worker lifecycle', () => {
  let directory: string, script: string;
  const directories: string[] = [];
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-office-worker-'));
    directories.push(directory);
    script = path.join(directory, 'pending.js');
    fs.writeFileSync(script, "const {parentPort}=require('worker_threads');parentPort.postMessage({ok:true,result:{units:[]}});setInterval(()=>{},1000);", 'utf8');
  });
  afterEach(() => {
    for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });
  const make = (timeoutMs = 3000): OfficeService => createOfficeService({ workspaceRoot: directory, timeoutMs, workerPath: script,
    workspace: { officePath: () => ({}), readOfficeFile: async () => ({ path: 'file.docx', sha256: 'a'.repeat(64), bytes: 2, buffer: Buffer.from('PK') }) },
    workspaceService: { writeDocumentCopy: jest.fn() },
  });
  it('waits for exit after a message, terminates on timeout and can start another operation', timedCase(async (clock) => {
    const service = clock.own(make(50));
    try {
      await expect(service.read({ path: 'file.docx' })).rejects.toHaveProperty('code', 'A9_OFFICE_TIMEOUT');
      await expect(service.read({ path: 'file.docx' })).rejects.toHaveProperty('code', 'A9_OFFICE_TIMEOUT');
    } finally { await clock.close(service); }
  }));
  it('cancels and closes an actual worker before reporting completion', timedCase(async (clock) => {
    const service = clock.own(make()); const signal = new AbortController();
    try {
      const pending = service.read({ path: 'file.docx' }, signal.signal);
      const rejected = expect(pending).rejects.toHaveProperty('code', 'A9_OFFICE_CANCELLED');
      await new Promise(resolve => setImmediate(resolve)); signal.abort();
      await rejected;
    } finally { await clock.close(service); }
  }));
  it('shutdown rejects in-flight work and all future calls', timedCase(async (clock) => {
    const service = clock.own(make());
    try {
      const pending = service.inspect({ path: 'file.docx' });
      const rejected = expect(pending).rejects.toHaveProperty('code', 'A9_OFFICE_CLOSED');
      await new Promise(resolve => setImmediate(resolve)); await clock.close(service); await rejected;
      await expect(service.inspect({ path: 'file.docx' })).rejects.toHaveProperty('code', 'A9_OFFICE_CLOSED');
    } finally { await clock.close(service); }
  }));
  it('rejects unsupported formats and malformed content without starting a worker', timedCase(async (clock) => {
    const service = clock.own(make());
    const workersBefore = mockWorkerTimings.length;
    try {
      await expect(service.inspect({ path: 'scan.pdf' })).rejects.toHaveProperty('code', 'A9_OFFICE_FORMAT_UNSUPPORTED');
      await expect(service.writeCopy({ path: 'a.docx', content: 'not JSON' }, 't')).rejects.toHaveProperty('code', 'A9_OFFICE_CONTENT_INVALID');
      expect(mockWorkerTimings.length).toBe(workersBefore);
    } finally { await clock.close(service); }
  }));

  it('binds a rewrite to source hash, retains the original, refuses ordinary/changed sources and existing outputs', timedCase(async (clock) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-rewrite-'));
    directories.push(root);
    const workspaceService = new realWorkspace.A9WorkspaceService(root);
    const content = { schemaVersion: 1, format: 'docx', blocks: [{ type: 'paragraph', text: 'original' }] };
    const bytes = (await processOffice({ action: 'write', format: 'docx', content })).buffer;
    fs.writeFileSync(path.join(root, 'source.docx'), bytes);
    const file = await realWorkspace.readOfficeFile(root, 'source.docx');
    const args = { path: 'copy.docx', sourcePath: 'source.docx', sourceSha256: file.sha256,
      content: JSON.stringify({ ...content, blocks: [{ type: 'paragraph', text: 'changed' }] }) };
    const service = clock.own(createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService }));
    try {
      const written = await service.writeCopy(args, 'rewrite'); expect(written.sourceSha256).toBe(file.sha256);
      expect(fs.readFileSync(path.join(root, 'source.docx'))).toEqual(bytes);
      expect((await service.read({ path: 'copy.docx' })).units[0].text).toBe('changed');
      await expect(service.writeCopy(args, 'again')).rejects.toHaveProperty('code', 'A9_OFFICE_TARGET_EXISTS_OR_LINK');
      await expect(service.writeCopy({ ...args, path: 'drift.docx', sourceSha256: '0'.repeat(64) }, 'drift')).rejects.toHaveProperty('code', 'A9_OFFICE_CHANGED');
      const JSZip = require('../../office-lite/node_modules/jszip'); const zip = await JSZip.loadAsync(bytes); zip.remove('office-lite.json');
      fs.writeFileSync(path.join(root, 'ordinary.docx'), await zip.generateAsync({ type: 'nodebuffer' }));
      const plain = await realWorkspace.readOfficeFile(root, 'ordinary.docx');
      await expect(service.writeCopy({ ...args, path: 'unsupported.docx', sourcePath: 'ordinary.docx', sourceSha256: plain.sha256 }, 'plain'))
        .rejects.toHaveProperty('code', 'A9_OFFICE_MODIFY_UNSUPPORTED');
      expect(fs.existsSync(path.join(root, 'unsupported.docx'))).toBe(false);
    } finally { await clock.close(service); }
  }));
});

describe('Office publication checks', () => {
  let root: string, workspaceService: any, office: OfficeService;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-checked-')));
    workspaceService = new realWorkspace.A9WorkspaceService(root);
  });
  afterEach(async () => {
    try { await office?.close(); }
    finally { fs.rmSync(root, { force: true, recursive: true }); }
  });

  function tamperAfterCheckpoint() {
    const manager = workspaceService.getCheckpointManager();
    const post = manager.recordPostMutation.bind(manager);
    return jest.spyOn(manager, 'recordPostMutation').mockImplementation((...args: any[]) => {
      post(...args);
      fs.writeFileSync(path.join(root, args[1]), 'other content');
    });
  }

  it.each(['docx', 'xlsx'])('rejects altered published %s bytes despite successful semantic read-back', async format => {
    office = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService });
    const data = format === 'docx' ? { blocks: [{ type: 'paragraph', text: '内容' }] } :
      { sheets: [{ name: '数据', rows: [[12, null]] }] };
    const post = tamperAfterCheckpoint();
    const result = await office.writeCopy({ path: 'copy.' + format,
      content: JSON.stringify({ schemaVersion: 1, format, ...data }) }, 'copy');
    expect(post).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ created: true, artifactCheck: { kind: 'document_write_copy', matched: false,
      units: 1, sha256Matched: false, limitation: expect.stringContaining('sha256_mismatch') } });
    expect(workspaceService.getCheckpointManager().undoTurn('copy').drifted).toHaveLength(1);
  });

  it('keeps semantic read-back rejection explicit before publication', async () => {
    office = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService });
    // DOCX XML normalizes CRLF to LF, which fails the exact semantic comparison.
    const content = JSON.stringify({ schemaVersion: 1, format: 'docx', blocks: [{ type: 'paragraph', text: 'a\r\nb' }] });
    await expect(office.writeCopy({ path: 'mismatch.docx', content }, 'no-copy')).rejects.toMatchObject({
      code: 'A9_OFFICE_READBACK_MISMATCH', published: false, artifactCheck: {
        kind: 'document_write_copy', matched: false, limitation: expect.stringContaining('不一致'),
      },
    });
    expect(fs.existsSync(path.join(root, 'mismatch.docx'))).toBe(false);
  });

  it('refuses to promote a partial worker response even when the published bytes match', async () => {
    const workerPath = path.join(root, 'partial.js');
    fs.writeFileSync(workerPath, `require('worker_threads').parentPort.postMessage({ok:true,result:{
      schemaVersion:1,format:'docx',fidelity:'content_only',partial:true,unitCount:1,buffer:Buffer.from('fixture')
    }});`, 'utf8');
    office = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService, workerPath });
    const result = await office.writeCopy({ path: 'partial.docx', content: '{}' }, 'partial');
    expect(result.artifactCheck).toMatchObject({ matched: false, sha256Matched: true, limitation: expect.stringContaining('不完整') });
  });

  // Exercise the real job-file protocol, host checks, authority and checkpoint.
  // Only the packaged Python process is replaced with deterministic fixture bytes.
  async function reconciliation(onRender?: () => void) {
    const { createOfficeWorkflow, createOfficeApprovalAuthority } = require('../../product/a9-office-workflow');
    const sha = (bytes: Buffer) => require('crypto').createHash('sha256').update(bytes).digest('hex');
    const sources = ['A', 'B', 'C'].map(role => ({ path: role + '.xlsx', role, sheets: ['sheet'], keyColumn: 'K', amountColumn: 'V' }));
    sources.forEach(source => fs.writeFileSync(path.join(root, source.path), source.role));
    const output = 'out/result.xlsx';
    fs.mkdirSync(path.join(root, 'out'));
    const bytes = Buffer.from('fixture output');
    const planSha256 = 'a'.repeat(64);
    office = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService,
      async executePython(_script: string, cwd: string) {
        const { action } = JSON.parse(fs.readFileSync(path.join(cwd, 'request.json'), 'utf8'));
        const summary = action === 'preview' ? { sample: [], sources: sources.map((source, i) => ({
          label: source.path, sha256: sha(fs.readFileSync(path.join(cwd, i + '.workbook'))),
        })) } : { outputSha256: sha(bytes) };
        if (action === 'render') {
          fs.writeFileSync(path.join(cwd, 'result.xlsx'), bytes);
          onRender?.();
        }
        fs.writeFileSync(path.join(cwd, 'result.json'), JSON.stringify({ schemaVersion: 1, planSha256, ...summary }));
        return { status: 'exited', exitCode: 0, processTreeReaped: true };
      },
    });
    const authority = createOfficeApprovalAuthority();
    const consume = jest.spyOn(authority.port, 'consume');
    const workflow = createOfficeWorkflow({ authority, service: workspaceService, identity: (turnId: string) => ({ turnId }),
      reconcileExcel: (input: any, signal: AbortSignal, publish: any) => office.reconcileExcel(input, signal,
        publish ? (result: any) => publish(result, () => realWorkspace.officePath(root, output, true)) : undefined),
    });
    const form = { request: JSON.stringify({ sources, planSha256, output }) };
    const tool = 'excel_reconcile_write';
    const { bindingSha256 } = await workflow.prepare(tool, form, 'turn');
    const grant = { approvalId: 'approved', bindingSha256 };
    return { workflow, form, execute: () => workflow.execute(tool, form, 'turn', grant), consume, bytes, target: path.join(root, output) };
  }

  it.each(['document_write_copy', 'excel_reconcile_write', 'checkpoint_failure'])(
    'settles the real mixed Workspace and Office loop for %s', async scenario => {
      const { A9AgentLoop } = require('../../../core/dist');
      const doc = scenario === 'document_write_copy';
      const fixture = doc ? undefined : await reconciliation();
      if (doc) office = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService });
      const form = fixture?.form ?? { path: 'copy.docx', content: JSON.stringify({
        schemaVersion: 1, format: 'docx', blocks: [{ type: 'paragraph', text: '内容' }],
      }) };
      const name = doc ? scenario : 'excel_reconcile_write';
      const sendStreamRequest = jest.fn().mockResolvedValueOnce({
        id: 'batch', content: '', finishReason: 'tool_calls', toolCalls: [
          { id: 'code', name: 'write', arguments: JSON.stringify({ path: 'code.js', content: '1' }) },
          { id: 'office', name, arguments: JSON.stringify(form) },
          { id: 'test', name: 'shell', arguments: JSON.stringify({ command: 'npm test' }) },
        ],
      }).mockResolvedValue({ id: 'end', content: 'done', finishReason: 'stop' });
      const execute = jest.fn().mockResolvedValue({ status: 'exited', exitCode: 0, timedOut: false, stdout: 'ok', stderr: '', durationMs: 1 });
      const loop = new A9AgentLoop({ workspaceRoot: root, workspaceService, externalChangePort: workspaceService, office, officeWorkflow: fixture?.workflow,
        provider: { sendStreamRequest }, runner: { execute }, autoApprove: () => true });
      let result = await loop.runTurn('write and test');
      const failed = scenario === 'checkpoint_failure';
      if (fixture) {
        expect(result.outcome).toBe('needs_approval');
        if (failed) jest.spyOn(workspaceService.getCheckpointManager(), 'recordPostMutation').mockImplementationOnce(() => {
          throw new Error('injected failure');
        });
        const { approvalId, bindingDigest } = result.pendingApproval;
        result = await loop.resumeAfterApproval({ approvalId, bindingDigest, decision: 'approved' });
        if (failed) await expect(loop.resumeAfterApproval({ approvalId, bindingDigest, decision: 'approved' }))
          .rejects.toMatchObject({ code: 'RUNTIME_INPUT_INVALID' });
        expect(fixture.consume).toHaveBeenCalledTimes(1);
        expect(fs.readFileSync(fixture.target)).toEqual(fixture.bytes);
      }
      expect(fs.readFileSync(path.join(root, 'code.js'), 'utf8')).toBe('1');
      expect(execute).toHaveBeenCalledTimes(failed ? 0 : 1);
      expect(result).toMatchObject({ outcome: 'completed_with_warnings', verification: 'unverified' });
      expect(result.verificationEvidence).toBeUndefined();
      const tools = loop.getConversationHistory().filter((m: any) => m.role === 'tool');
      expect(tools.map((m: any) => m.toolCallId)).toEqual(['code', 'office', 'test']);
      expect(JSON.parse(tools[1].content)).toMatchObject({ artifactCheck: {
        kind: name, matched: !failed, limitation: expect.stringContaining('不证明'),
      } });
      if (failed) {
        expect(JSON.parse(tools[1].content).published).toBe(true);
        expect(tools[2].content).toContain('未执行');
        expect(sendStreamRequest).toHaveBeenCalledTimes(1);
      }
    });

  it('binds preview, fresh sources and final output, consumes once and preserves undo', async () => {
    const fixture = await reconciliation();
    const written = await fixture.execute();
    expect(fixture.consume).toHaveBeenCalledTimes(1);
    expect(written.artifactCheck).toMatchObject({ kind: 'excel_reconcile_write', matched: true, sha256Matched: true,
      limitation: expect.stringMatching(/预览绑定.*源文件未变.*发布字节.*不证明业务列选择正确.*公式重算.*WPS 版式/) });
    expect(fs.readFileSync(fixture.target)).toEqual(fixture.bytes);
    expect(new realWorkspace.A9WorkspaceService(root).getCheckpointManager().undoTurn('turn').errors).toEqual([]);
    expect(fs.existsSync(fixture.target)).toBe(false);
  });

  it('does not trust the temporary render hash after final publication changes', async () => {
    const fixture = await reconciliation();
    tamperAfterCheckpoint();
    expect(await fixture.execute()).toMatchObject({ created: true, artifactCheck: { matched: false, sha256Matched: false } });
    expect(fixture.consume).toHaveBeenCalledTimes(1);
  });

  it('retains the Office check and published flag on checkpoint rejection', async () => {
    const fixture = await reconciliation();
    jest.spyOn(workspaceService.getCheckpointManager(), 'recordPostMutation').mockImplementationOnce(() => {
      throw new Error('injected failure');
    });
    await expect(fixture.execute()).rejects.toMatchObject({ published: true, artifactCheck: {
      kind: 'excel_reconcile_write', matched: false, sha256Matched: true, limitation: expect.stringContaining('checkpoint_failed'),
    } });
    expect(fixture.consume).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(fixture.target)).toEqual(fixture.bytes);
  });

  it('reports drift during publication without losing the published reconciliation', async () => {
    const fixture = await reconciliation();
    const manager = workspaceService.getCheckpointManager();
    const post = manager.recordPostMutation.bind(manager);
    jest.spyOn(manager, 'recordPostMutation').mockImplementationOnce((...args: any[]) => {
      post(...args);
      fs.appendFileSync(path.join(root, 'B.xlsx'), 'changed');
    });
    expect(await fixture.execute()).toMatchObject({ created: true, artifactCheck: {
      matched: false, sha256Matched: true, limitation: expect.stringContaining('发布后无法确认源文件'),
    } });
    expect(fixture.consume).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(fixture.target)).toEqual(fixture.bytes);
  });

  it('rejects source drift during render before consuming approval', async () => {
    const fixture = await reconciliation(() => fs.appendFileSync(path.join(root, 'A.xlsx'), 'changed'));
    await expect(fixture.execute()).rejects.toHaveProperty('code', 'A9_EXCEL_PREVIEW_CHANGED');
    expect(fixture.consume).not.toHaveBeenCalled();
    expect(fs.existsSync(fixture.target)).toBe(false);
  });

  it.each(['parent', 'target', 'source'])('blocks %s replacement during approval consumption', async change => {
    const fixture = await reconciliation();
    const consume = fixture.consume.getMockImplementation()!;
    fixture.consume.mockImplementationOnce(async (...args) => {
      const result = await consume(...args);
      if (change === 'target') fs.writeFileSync(fixture.target, 'other');
      if (change === 'source') fs.appendFileSync(path.join(root, 'A.xlsx'), 'changed');
      if (change === 'parent') {
        fs.renameSync(path.join(root, 'out'), path.join(root, 'moved'));
        fs.mkdirSync(path.join(root, 'out'));
      }
      return result;
    });
    await expect(fixture.execute()).rejects.toHaveProperty('code', change === 'parent' ? 'A9_OFFICE_APPROVAL_STALE' :
      change === 'source' ? 'A9_EXCEL_PREVIEW_CHANGED' : 'A9_OFFICE_TARGET_EXISTS_OR_LINK');
    expect(fixture.consume).toHaveBeenCalledTimes(1);
    if (change === 'target') expect(fs.readFileSync(fixture.target, 'utf8')).toBe('other');
    else expect(fs.existsSync(fixture.target)).toBe(false);
  });
});
