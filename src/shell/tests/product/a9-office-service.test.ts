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
