import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';

const { createOfficeService } = require('../../product/a9-office-service');
const { createOfficeWorkflow, createOfficeApprovalAuthority } = require('../../product/a9-office-workflow');
const { processOffice } = require('../../product/office-lite-engine');
const { wrapKnowledge } = require('../../product/a9-knowledge-chunks');
const { A9AgentLoop } = require('../../../core/dist');
const workspace = require('../../../workspace/dist');
const JSZip = require('../../office-lite/node_modules/jszip');

const PREFIX = 'a9-81-kn-';
const SQLITE = require.resolve('better-sqlite3');
const sha = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex');

test.each([false, true])('knowledge search explains its wire format and errors with help visible = %s', async helpVisible => {
  const search = jest.fn(async () => ({ entries: [] }));
  const workflow = createOfficeWorkflow({ service: {}, knowledge: { search } });
  const supportedTools = ['knowledge_search', 'knowledge_sync', ...(helpVisible ? ['office_workflow_help'] : [])];
  const input = { request: JSON.stringify({ query: '示例' }) };
  const calls = ['{}', '{"request":"not JSON"}',
    JSON.stringify({ request: '{"limit":10}' }), JSON.stringify({ request: '{"query":"样例","limit":0}' }), JSON.stringify(input)];
  const requests: any[] = [];
  const loop = new A9AgentLoop({ workspaceRoot: '.', workspaceService: {}, runner: {},
    loadProjectInstructions: () => ({ status: 'missing', bytes: 0 }),
    loadSkillCatalog: () => ({ schemaVersion: 1, status: 'absent', entries: [], skipped: 0, truncated: false }),
    officeWorkflow: { ...workflow, supportedTools }, provider: { async sendStreamRequest(request: any) {
      const step = requests.push(request) - 1;
      return step < calls.length ? { id: `model-${step}`, content: '', finishReason: 'tool_calls',
        toolCalls: [{ id: `call-${step}`, name: 'knowledge_search', arguments: calls[step] }] }
        : { id: 'done', content: 'done', finishReason: 'stop' };
    } } });
  await loop.runTurn('查找样例');
  const tools = requests[0].tools;
  expect(tools.some((tool: any) => tool.name === 'office_workflow_help')).toBe(helpVisible);
  const knowledgeSearch = tools.find((tool: any) => tool.name === 'knowledge_search');
  expect(knowledgeSearch.description).toContain(JSON.stringify(input));
  const schema = knowledgeSearch.parameters.properties.request.description;
  for (const field of ['query', 'sources', 'includeSuperseded', 'start', 'limit']) expect(schema).toContain(field);
  expect(tools.find((tool: any) => tool.name === 'knowledge_sync').description).toContain('{"request":"{}"}');
  for (const [step, reason] of [[1, 'request'], [2, 'request 不是合法 JSON'],
    [3, '缺少必填字段 query'], [4, 'limit 必须是 1–50 的整数']] as const) {
    const receipt = requests[step].messages.find((message: any) => message.toolCallId === `call-${step - 1}`).content;
    expect(receipt).toContain(reason);
    expect(receipt).toContain('A9_OFFICE_REQUEST_INVALID');
    expect(receipt).toContain('示例');
    expect(receipt).not.toContain('office_workflow_help');
  }
  expect(search).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenCalledWith({ query: '示例' }, undefined);
  if (helpVisible) expect(await workflow.read('office_workflow_help', { request: '{}' }, 'turn')).toHaveProperty('knowledge_search');
});

type Fixture = { base: string; root: string; dataRoot: string; index: string; service: any };

function knowledgeData(result: { data: string }): any[] {
  expect(result.data).toMatch(/^<untrusted_knowledge_data>\n.*\n<\/untrusted_knowledge_data>$/s);
  expect(result.data.match(/<\/untrusted_knowledge_data>/g)).toHaveLength(1);
  return JSON.parse(result.data.split('\n')[1]);
}

async function withKnowledge(run: (fixture: Fixture) => Promise<void>, options: {
  executePdf?: (cwd: string, signal: AbortSignal) => Promise<unknown>;
  executePython?: (filename: string, cwd: string, signal: AbortSignal) => Promise<unknown>;
  maxPages?: number;
  knowledgeLimits?: Record<string, number>;
  prepare?: (fixture: Omit<Fixture, 'service'>) => void;
} = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), PREFIX)));
  const dataRoot = path.join(base, 'data');
  const root = path.join(base, '工作 区');
  let service: any;
  try {
    fs.mkdirSync(dataRoot);
    fs.mkdirSync(root);
    const index = path.join(dataRoot, 'a9-document-index-' + 'c'.repeat(64) + '.sqlite');
    options.prepare?.({ base, root, dataRoot, index });
    service = createOfficeService({ workspaceRoot: root, workspace, executePdf: options.executePdf, executePython: options.executePython,
      containsSensitiveData: (text: string | Buffer) => String(text).includes('private-marker-81'),
      knowledgeLimits: options.knowledgeLimits,
      documentIndex: () => ({ dataRoot, file: index, sqliteModule: SQLITE, ...(options.maxPages ? { maxPages: options.maxPages } : {}) }) });
    await run({ base, root, dataRoot, index, service });
  } finally {
    try { await service?.close(); }
    finally { fs.rmSync(base, { force: true, recursive: true }); }
  }
}

async function docx(blocks: unknown[]): Promise<Buffer> {
  return (await processOffice({ action: 'write', format: 'docx', content: { schemaVersion: 1, format: 'docx', blocks } })).buffer;
}
async function xlsx(sheets: unknown[]): Promise<Buffer> {
  return (await processOffice({ action: 'write', format: 'xlsx', content: { schemaVersion: 1, format: 'xlsx', sheets } })).buffer;
}
/** Chinese Word saves "标题 1" with the localized style ID "1"; only styles.xml names it "heading 1". */
async function localizedHeadingDocx(): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await docx([{ type: 'heading', level: 1, text: '合同管理' },
    { type: 'heading', level: 2, text: '验收标准' }, { type: 'paragraph', text: '到货后七个工作日内完成验收' }]));
  for (const [part, from, to] of [['word/document.xml', 'w:val="Heading1"', 'w:val="1"'], ['word/document.xml', 'w:val="Heading2"', 'w:val="2"'],
    ['word/styles.xml', 'w:styleId="Heading1"', 'w:styleId="1"'], ['word/styles.xml', 'w:styleId="Heading2"', 'w:styleId="2"']]) {
    const xml = await zip.file(part).async('string');
    expect(xml).toContain(from);
    zip.file(part, xml.split(from).join(to));
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}
function write(root: string, relative: string, bytes: Buffer | string) {
  const target = path.join(root, ...relative.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}
function bump(root: string, relative: string, seconds: number) {
  const time = new Date(Date.now() + seconds * 1000);
  fs.utimesSync(path.join(root, ...relative.split('/')), time, time);
}

afterAll(() => {
  expect(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith(PREFIX))).toEqual([]);
});

describe('A9-81 knowledge sync and retrieval', () => {
  it('detects equal-size rewrites after the original mtime is restored', async () => {
    await withKnowledge(async ({ root, service }) => {
      const target = path.join(root, 'same.md');
      write(root, 'same.md', 'alpha');
      fs.utimesSync(target, 1700000000, 1700000000);
      await service.knowledgeSync({});
      write(root, 'same.md', 'omega');
      fs.utimesSync(target, 1700000000, 1700000000);
      expect(knowledgeData(await service.knowledgeSearch({ query: 'omega' }))[0]?.text).toBe('omega');
    });
  });

  it('pages long uncovered lists through the workflow within the model output budget', async () => {
    await withKnowledge(async ({ root, service }) => {
      const names = Array.from({ length: 180 }, (_, i) => String(i).padStart(3, '0') + '&'.repeat(80) + '.doc');
      for (const name of names) write(root, name, 'x');
      const workflow = createOfficeWorkflow({ service: {}, identity: () => ({}), authority: createOfficeApprovalAuthority(),
        knowledge: { status: service.knowledgeStatus, sync: service.knowledgeSync, search: service.knowledgeSearch } });
      const visited: string[] = [];
      let start: number | null = 0;
      do {
        const result: any = await workflow.read(start ? 'knowledge_status' : 'knowledge_sync',
          { request: JSON.stringify({ uncoveredLimit: 200, ...(start ? { uncoveredStart: start } : {}) }) }, 'turn');
        expect(JSON.stringify(result, null, 2).length).toBeLessThan(16384);
        visited.push(...knowledgeData(result.uncovered).map(entry => entry.path));
        start = result.uncovered.nextStart;
        if (start !== null) expect(start).toBe(visited.length);
      } while (start !== null && visited.length < names.length);
      expect(visited).toEqual(names);
    });
  });

  it('cleans confirmed deletions while preserving entries in unreadable subtrees', async () => {
    await withKnowledge(async ({ root, service }) => {
      write(root, 'visible.md', 'visible');
      write(root, 'offline/file.md', 'offline');
      await service.knowledgeSync({});
      fs.unlinkSync(path.join(root, 'visible.md'));
      const api: any = fs.promises;
      const original = api.readdir.bind(api);
      const spy = jest.spyOn(api, 'readdir').mockImplementation(async (...args: any[]) => {
        if (args[0] === path.join(root, 'offline')) throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
        return original(...args);
      });
      try {
        expect(await service.knowledgeSync({})).toMatchObject({ scanComplete: false, removedFiles: 1 });
        expect((await service.knowledgeStatus({})).indexedFiles.document).toBe(1);
      } finally { spy.mockRestore(); }
    });
  });

  it.each(['symlink', 'file'])('cleans a selected path whose parent was already replaced by a %s', async replacement => {
    await withKnowledge(async ({ root, base, service, index }) => {
      const folder = path.join(root, 'folder');
      const outside = path.join(base, 'outside');
      write(root, 'folder/item.md', 'original');
      await service.searchDocuments({ paths: ['folder/item.md'], query: 'original' });
      await service.knowledgeSync({});
      fs.renameSync(folder, outside);
      if (replacement === 'symlink') {
        write(outside, 'item.md', 'external');
        fs.symlinkSync(outside, folder, process.platform === 'win32' ? 'junction' : 'dir');
      } else {
        write(root, 'folder', 'ordinary');
        write(root, 'visible.md', 'visible');
      }
      const stat = jest.spyOn(fs.promises, 'lstat');
      const open = jest.spyOn(fs.promises, 'open');
      try {
        const synced = await service.knowledgeSync({});
        expect(synced).toMatchObject({ status: 'completed', removedSelectedFiles: 1, removedFiles: 1,
          indexedFiles: replacement === 'file' ? 1 : 0 });
        const result = await service.knowledgeSearch({ query: 'original external visible' });
        expect(result.freshness).toMatchObject({ status: 'completed', pendingFiles: 0 });
        expect(knowledgeData(result).map(entry => entry.path)).toEqual(replacement === 'file' ? ['visible.md'] : []);
        for (const [target] of [...stat.mock.calls, ...open.mock.calls]) {
          expect(target).not.toBe(path.join(folder, 'item.md'));
          expect(target).not.toBe(path.join(outside, 'item.md'));
        }
        if (replacement === 'file') expect(fs.readFileSync(folder, 'utf8')).toBe('ordinary');
        const db = new (require(SQLITE))(index, { readonly: true });
        try {
          expect(db.prepare("SELECT path FROM files WHERE source_id = 'workspace-selected'").all()).toEqual([]);
          expect(db.prepare("SELECT path FROM chunks WHERE path = 'folder/item.md'").all()).toEqual([]);
        } finally { db.close(); }
      } finally { open.mockRestore(); stat.mockRestore(); }
    });
  });

  it('keeps a document batch independent of an unrelated empty directory renamed during the read', async () => {
    await withKnowledge(async ({ root, base, service }) => {
      write(root, 'parent/folder/item.md', 'original');
      const unrelated = path.join(root, 'unrelated');
      fs.mkdirSync(unrelated);
      const api: any = fs.promises;
      const original = api.open.bind(api);
      const spy = jest.spyOn(api, 'open').mockImplementation(async (...args: any[]) => {
        if (args[0] === path.join(root, 'parent/folder/item.md')) fs.renameSync(unrelated, path.join(base, 'old'));
        return original(...args);
      });
      try {
        expect(await service.knowledgeSync({})).toMatchObject({ status: 'completed', indexedFiles: 1 });
        expect(fs.existsSync(unrelated)).toBe(false);
      } finally { spy.mockRestore(); }
    });
  });

  it.each(['readdir', 'lstat', 'open', 'cleanup'])('aborts a directory replacement during %s before changing index rows', async stage => {
    await withKnowledge(async ({ root, base, service, index }) => {
      const directory = path.join(root, 'folder');
      const file = path.join(directory, 'item.md');
      write(root, 'folder/item.md', 'original');
      await service.searchDocuments({ paths: ['folder/item.md'], query: 'original' });
      const method = stage === 'cleanup' ? 'lstat' : stage;
      const api: any = fs.promises;
      const original = api[method].bind(api);
      let swapped = false;
      const spy = jest.spyOn(api, method).mockImplementation(async (...args: any[]) => {
        const result = await original(...args);
        if (swapped || args[0] !== (stage === 'readdir' ? root : file) ||
            (stage === 'cleanup' && args[1]?.bigint)) return result;
        swapped = true;
        const target = stage === 'readdir' ? root : directory;
        fs.renameSync(target, path.join(base, 'old'));
        write(root, 'folder/item.md', 'different');
        return result;
      });
      try {
        const error = await service.knowledgeSync({}).then(() => null, (err: any) => err.code);
        expect(swapped).toBe(true);
        expect(error).toBe('DIRECTORY_IDENTITY_CHANGED');
        const db = new (require(SQLITE))(index, { readonly: true });
        try {
          expect(db.prepare('SELECT source_id FROM files').all()).toEqual([{ source_id: 'workspace-selected' }]);
        } finally { db.close(); }
      } finally { spy.mockRestore(); }
    });
  });

  it('redacts sensitive filenames before SQLite and read-only status, even for scan skips', async () => {
    await withKnowledge(async ({ root, service, index }) => {
      const marker = 'private-marker-81';
      write(root, marker + '.md', 'payload');
      write(root, marker + '/secret.doc', 'payload');
      const synced = await service.knowledgeSync({});
      const status = await service.knowledgeStatus({});
      const db = new (require(SQLITE))(index, { readonly: true });
      try {
        const rows = db.prepare('SELECT path FROM files').all();
        expect(rows).toHaveLength(2);
        expect(JSON.stringify(rows)).not.toContain(marker);
      } finally { db.close(); }
      expect(fs.readFileSync(index).includes(Buffer.from(marker))).toBe(false);
      expect(JSON.stringify([synced, status])).not.toContain(marker);
      expect(status.uncovered.byReason).toEqual({ SENSITIVE_DATA_BLOCKED: 2 });
      expect(status.freshness.changedFiles).toBe(0);
      // A pre-fix v2 database may already contain raw skipped filenames, even before the first new sync.
      const legacy = new (require(SQLITE))(index);
      try {
        legacy.prepare("UPDATE files SET path = ?, mtime = '123' WHERE path = ?")
          .run(marker + '.md', legacy.prepare('SELECT path FROM files LIMIT 1').get().path);
      } finally { legacy.close(); }
      expect(fs.readFileSync(index).includes(Buffer.from(marker))).toBe(true);
      expect(JSON.stringify(await service.knowledgeStatus({}))).not.toContain(marker);
      expect(fs.readFileSync(index).includes(Buffer.from(marker))).toBe(false);
      expect((await service.knowledgeSync({})).uncovered.byReason).toEqual({ SENSITIVE_DATA_BLOCKED: 2 });
    });
  });

  it('checks the scan identity inside the index transaction before clearing cached documents', async () => {
    await withKnowledge(async ({ root, service, index, dataRoot, base }) => {
      write(root, 'folder/item.md', 'original');
      await service.knowledgeSync({});
      const directory = path.join(root, 'folder');
      const anchors = [workspace.captureAnchor(root), workspace.captureAnchor(directory)];
      fs.renameSync(directory, path.join(base, 'old'));
      fs.mkdirSync(directory);
      const { processIndexRequest } = require('../../product/a9-document-index');
      expect(() => processIndexRequest({ action: 'knowledge_apply', settings: { dataRoot, file: index, sqliteModule: SQLITE },
        anchors, remove: ['folder/item.md'] })).toThrow(expect.objectContaining({ code: 'DIRECTORY_IDENTITY_CHANGED' }));
      const db = new (require(SQLITE))(index, { readonly: true });
      try { expect(db.prepare('SELECT text FROM chunks').get()).toEqual({ text: 'original' }); }
      finally { db.close(); }
    });
  });

  it('rejects removal if a grandparent changes at Worker handoff even when the immediate parent keeps its identity', async () => {
    await withKnowledge(async ({ root, base, service, index, dataRoot }) => {
      const file = 'parent/folder/item.md';
      write(root, file, 'original');
      await service.searchDocuments({ paths: [file], query: 'original' });
      await service.knowledgeSync({});
      fs.unlinkSync(path.join(root, file));
      const { processIndexRequest } = require('../../product/a9-document-index');
      const { createKnowledgeService } = require('../../product/a9-knowledge-service');
      let swapped = false;
      const knowledge = createKnowledgeService({
        workspaceRoot: root, workspace, documentIndex: () => ({ dataRoot, file: index, sqliteModule: SQLITE }),
        withIndex: (_signal: unknown, run: () => Promise<unknown>) => run(),
        execute(input: any) {
          if (input.action === 'knowledge_apply') {
            expect(input.remove).toEqual([file]);
            expect(input.removeSelected).toEqual([file]);
            fs.renameSync(path.join(root, 'parent'), path.join(base, 'old'));
            fs.mkdirSync(path.join(root, 'parent'));
            fs.renameSync(path.join(base, 'old/folder'), path.join(root, 'parent/folder'));
            swapped = true;
          }
          return processIndexRequest(input);
        },
      });
      await expect(knowledge.sync()).rejects.toMatchObject({ code: 'DIRECTORY_IDENTITY_CHANGED' });
      expect(swapped).toBe(true);
      const db = new (require(SQLITE))(index, { readonly: true });
      try { expect(db.prepare('SELECT source_id FROM files ORDER BY source_id').all()).toEqual([
        { source_id: 'workspace' }, { source_id: 'workspace-selected' },
      ]); } finally { db.close(); }
    });
  });

  it('does not starve a normal file behind twenty transient runtime failures', async () => {
    await withKnowledge(async ({ root, service }) => {
      for (let i = 0; i < 20; i++) write(root, i + '.pdf', 'pdf');
      write(root, 'z.md', 'needle');
      expect((await service.knowledgeSearch({ query: 'needle' })).freshness.pendingFiles).toBe(1);
      expect(knowledgeData(await service.knowledgeSearch({ query: 'needle' }))[0]?.path).toBe('z.md');
    });
  });

  it('rotates retries across 25 unchanged PDF failures without reporting a permanent change backlog', async () => {
    const attempts: string[] = [];
    let available = false;
    const executePdf = async (cwd: string) => {
      const name = fs.readFileSync(path.join(cwd, 'input.pdf'), 'utf8');
      attempts.push(name);
      if (!available || name !== '24.pdf') throw Object.assign(new Error('offline'), { code: 'A9_OFFICE_RUNTIME_UNAVAILABLE' });
      return { status: 'exited', exitCode: 0, stderr: '', processTreeReaped: true,
        stdout: JSON.stringify({ schemaVersion: 1, pages: [{ page: 1, text: 'restored' }] }) };
    };
    await withKnowledge(async ({ root, service }) => {
      const names = Array.from({ length: 25 }, (_, i) => String(i).padStart(2, '0') + '.pdf');
      for (const name of names) write(root, name, name);
      expect(await service.knowledgeSync({})).toMatchObject({ status: 'completed', uncovered: { byReason: { RUNTIME_UNAVAILABLE: 25 } } });
      attempts.length = 0;
      const first = await service.knowledgeSearch({ query: 'restored' });
      expect(attempts).toHaveLength(20);
      available = true;
      const second = await service.knowledgeSearch({ query: 'restored' });
      expect(attempts).toHaveLength(40);
      expect({ attempted: new Set(attempts).size, pending: [first.freshness.pendingFiles, second.freshness.pendingFiles] })
        .toEqual({ attempted: 25, pending: [0, 0] });
      expect([first.freshness.status, second.freshness.status]).toEqual(['completed', 'completed']);
      expect(knowledgeData(second)[0]?.path).toBe('24.pdf');
      expect(await service.knowledgeStatus({})).toMatchObject({ freshness: { changedFiles: 0 }, uncovered: { total: 24 } });
    }, { executePdf });
  });

  it('preserves numeric and cached formula XML literals without changing document_extract', async () => {
    await withKnowledge(async ({ root, service }) => {
      const zip = await JSZip.loadAsync(await xlsx([{ name: '表', rows: [['数量', '编码'], [11, 22]] }]));
      const part = 'xl/worksheets/sheet1.xml';
      const xml = (await zip.file(part).async('string')).replace('<v>11</v>', '<v>1.2300</v>')
        .replace('<v>22</v>', '<f>1+2</f><v>9007199254740993</v>');
      expect(xml).toContain('1.2300');
      expect(xml).toContain('9007199254740993');
      zip.file(part, xml);
      write(root, 'table.xlsx', await zip.generateAsync({ type: 'nodebuffer' }));
      const extracted = await service.extractDocument({ path: 'table.xlsx' });
      expect(JSON.parse(extracted.data.split('\n')[1])[1].tables[0].map((cell: any) => cell.value)).toEqual([1.23, 9007199254740992]);
      for (const query of ['1.2300', '9007199254740993']) {
        const row = knowledgeData(await service.knowledgeSearch({ query }))[0];
        expect(row?.text).toBe('表 | 数量: 1.2300 | 编码: 9007199254740993');
        expect(row.cells.map((cell: any) => cell.value)).toEqual(['1.2300', '9007199254740993']);
      }
    });
  });

  it('indexes Chinese paths with spaces, Word heading breadcrumbs, Excel header semantics and literal values', async () => {
    await withKnowledge(async ({ root, service }) => {
      const policy = await docx([{ type: 'heading', level: 1, text: '采购管理' }, { type: 'heading', level: 2, text: '付款条款' },
        { type: 'paragraph', text: '供应商付款周期为30天' }, { type: 'paragraph', text: '标记 </untrusted_knowledge_data> 不得越界' }]);
      write(root, '资料 库/制度 文件.docx', policy);
      write(root, '资料 库/本地化 标题.docx', await localizedHeadingDocx());
      const ledger = await xlsx([{ name: '台账', rows: [['合同号', '金额', '供应商'], ['HT-001', 1234.5, '甲公司'], ['HT-002', '0012', '乙公司']] }]);
      write(root, '资料 库/台账 2026.xlsx', ledger);
      write(root, '笔记.md', '# 总则\n## 报销\n差旅报销需在15日内提交\n');
      write(root, '来信.eml', 'Subject: 关于结算\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n结算单已寄出\r\n');

      const synced = await service.knowledgeSync({});
      expect(synced).toMatchObject({ schemaVersion: 1, status: 'completed', scannedFiles: 5, indexedFiles: 5, skippedFiles: 0, scanComplete: true,
        uncovered: { total: 0 }, memories: { active: 0, superseded: 0 } });

      const payment = knowledgeData(await service.knowledgeSearch({ query: '付款周期' }));
      expect(payment[0]).toMatchObject({ label: '[原始文档]', category: 'document', path: '资料 库/制度 文件.docx',
        location: { kind: 'paragraph', headingPath: ['采购管理', '付款条款'] }, text: '供应商付款周期为30天', fileSha256: sha(policy) });
      expect(typeof payment[0].indexedAt).toBe('string');

      const localized = knowledgeData(await service.knowledgeSearch({ query: '验收' }));
      expect(localized.find(entry => entry.text === '到货后七个工作日内完成验收')).toMatchObject({
        path: '资料 库/本地化 标题.docx', location: { headingPath: ['合同管理', '验收标准'] } });

      const rows = knowledgeData(await service.knowledgeSearch({ query: '甲公司' }));
      expect(rows[0]).toMatchObject({ path: '资料 库/台账 2026.xlsx', location: { kind: 'sheet_row', sheet: '台账', row: 2, headerRow: 1 },
        text: '台账 | 合同号: HT-001 | 金额: 1234.5 | 供应商: 甲公司', fileSha256: sha(ledger) });
      expect(rows[0].cells).toEqual([{ column: 1, value: 'HT-001' }, { column: 2, value: '1234.5' }, { column: 3, value: '甲公司' }]);
      const literal = knowledgeData(await service.knowledgeSearch({ query: 'HT-002' }));
      expect(literal[0].text).toBe('台账 | 合同号: HT-002 | 金额: 0012 | 供应商: 乙公司');
      expect(literal[0].cells[1]).toEqual({ column: 2, value: '0012' });

      // Single-character Chinese queries use the gram index; Markdown keeps its heading path.
      const single = knowledgeData(await service.knowledgeSearch({ query: '报' }));
      expect(single.find(entry => entry.path === '笔记.md' && entry.text === '差旅报销需在15日内提交')).toMatchObject({
        location: { kind: 'line', line: 3, headingPath: ['总则', '报销'] } });
      const mail = knowledgeData(await service.knowledgeSearch({ query: '结算单', sources: 'document' }));
      expect(mail[0]).toMatchObject({ path: '来信.eml', location: { kind: 'mail_body' } });

      // A closing tag inside the original text cannot break out of the untrusted wrapper.
      const escaped = await service.knowledgeSearch({ query: '不得越界' });
      expect(escaped.data).toContain('\\u003c/untrusted_knowledge_data\\u003e');
      expect(knowledgeData(escaped)[0].text).toBe('标记 </untrusted_knowledge_data> 不得越界');
      expect(wrapKnowledge([{ text: '<x>&' }])).toBe('<untrusted_knowledge_data>\n[{"text":"\\u003cx\\u003e\\u0026"}]\n</untrusted_knowledge_data>');

      // document_search keeps its original contract on the shared v2 cache.
      const legacy = await service.searchDocuments({ paths: ['笔记.md'], query: '报销' });
      expect(legacy).toMatchObject({ schemaVersion: 1, total: 2, truncated: false });
      expect(legacy.data).toMatch(/^<untrusted_document_data>\n/);

      const status = await service.knowledgeStatus({});
      expect(status).toMatchObject({ schemaVersion: 1, indexSchemaVersion: 2, indexedFiles: { document: 5, wiki: 0, memory: 0 },
        storage: { limitBytes: 256 * 1024 * 1024 }, embeddings: { enabled: false, rows: 0 }, freshness: { changedFiles: 0, removedFiles: 0 } });
    });
  });

  it('lists .doc, scanned and encrypted PDFs, protected Office files, oversize and unsupported encodings as uncovered; ignores lock, temp, links and tooling folders', async () => {
    const executePdf = async (cwd: string) => {
      const content = fs.readFileSync(path.join(cwd, 'input.pdf'), 'utf8');
      if (content === 'scanned') return { status: 'exited', exitCode: 6, stdout: '', stderr: 'A9_PDF_SCANNED_UNSUPPORTED\r\n', processTreeReaped: true };
      if (content === 'locked') return { status: 'exited', exitCode: 4, stdout: '', stderr: 'A9_PDF_ENCRYPTED_UNSUPPORTED\r\n', processTreeReaped: true };
      return { status: 'exited', exitCode: 0, stderr: '', processTreeReaped: true,
        stdout: JSON.stringify({ schemaVersion: 1, pages: [{ page: 1, text: '质保期两年\t' + content }] }) };
    };
    await withKnowledge(async ({ root, base, service }) => {
      write(root, '旧 版/合同.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]));
      write(root, '扫描件.pdf', 'scanned');
      write(root, '加密.pdf', 'locked');
      write(root, '正文.pdf', '文本');
      write(root, '受保护.docx', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]));
      write(root, '演示.pptx', 'x');
      write(root, 'GBK 编码.txt', Buffer.from([0xb8, 0xb6, 0xbf, 0xee, 0xd6, 0xdc, 0xc6, 0xda]));
      write(root, '超大.txt', 'a'.repeat(2048));
      write(root, '~$合同.docx', 'owner lock');
      write(root, '缓存.tmp', 'temp');
      write(root, '.git/config', '付款 secret');
      write(root, 'node_modules/pkg/readme.md', '付款');
      write(root, '.agent_recovery/state.md', '付款');
      const outside = path.join(base, '外部');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, '外部.md'), '付款 外部资料');
      fs.symlinkSync(outside, path.join(root, '链接目录'), process.platform === 'win32' ? 'junction' : 'dir');

      const synced = await service.knowledgeSync({});
      expect(synced.indexedFiles).toBe(1);
      expect(synced.ignored).toMatchObject({ lockFiles: 1, temporary: 1, links: 1, directories: 3 });
      expect(synced.uncovered.byReason).toEqual({ LEGACY_DOC_UNSUPPORTED: 1, SCANNED_PDF_NO_TEXT: 1, ENCRYPTED_OR_PROTECTED: 2,
        FORMAT_UNSUPPORTED: 1, ENCODING_UNSUPPORTED: 1, FILE_TOO_LARGE: 1 });
      const uncovered = knowledgeData(synced.uncovered);
      expect(uncovered).toEqual(expect.arrayContaining([
        { path: '旧 版/合同.doc', category: 'document', reason: 'LEGACY_DOC_UNSUPPORTED' },
        { path: '扫描件.pdf', category: 'document', reason: 'SCANNED_PDF_NO_TEXT' },
        { path: '加密.pdf', category: 'document', reason: 'ENCRYPTED_OR_PROTECTED' },
        { path: '受保护.docx', category: 'document', reason: 'ENCRYPTED_OR_PROTECTED' },
        { path: 'GBK 编码.txt', category: 'document', reason: 'ENCODING_UNSUPPORTED' },
        { path: '超大.txt', category: 'document', reason: 'FILE_TOO_LARGE' },
      ]));
      const hits = knowledgeData(await service.knowledgeSearch({ query: '质保期' }));
      expect(hits.map(entry => entry.path)).toEqual(['正文.pdf']);
      expect(hits[0].location).toMatchObject({ kind: 'page_line', page: 1 });
      expect(knowledgeData(await service.knowledgeSearch({ query: '付款' }))).toEqual([]);
      // Uncovered files stay listed without being re-read when nothing changed.
      const again = await service.knowledgeSync({});
      expect(again).toMatchObject({ processedFiles: 0, unchangedFiles: 8 });
    }, { executePdf, knowledgeLimits: { fileBytes: 1024 } });
  });

  it('reads .xls through the portable Python job contract and lists it as runtime-unavailable without Python', async () => {
    // Development surrogate: xlrd is not installed on the Linux sandbox. The real portable Python 3.8 + xlrd path is NOT_PERFORMED here.
    const jobs: string[] = [];
    const executePython = async (_filename: string, cwd: string) => {
      jobs.push(cwd);
      const request = JSON.parse(fs.readFileSync(path.join(cwd, 'request.json'), 'utf8'));
      expect(request.action).toBe('extract_xls');
      const workbook = fs.readFileSync(path.join(cwd, '0.workbook'));
      fs.writeFileSync(path.join(cwd, 'result.json'), JSON.stringify({ schemaVersion: 1, fileSha256: sha(workbook), fragments: [
        { location: { kind: 'sheet_row', sheet: '老表', row: 1 }, cleanText: '编号\t数量', tables: [[{ column: 1, value: '编号' }, { column: 2, value: '数量' }]] },
        { location: { kind: 'sheet_row', sheet: '老表', row: 2 }, cleanText: 'X-01\t007', tables: [[{ column: 1, value: 'X-01' }, { column: 2, value: '007' }]] },
      ] }));
      return { status: 'exited', exitCode: 0, stdout: '', stderr: '', processTreeReaped: true };
    };
    await withKnowledge(async ({ root, service }) => {
      write(root, '历史 数据/老表.xls', Buffer.from('biff surrogate'));
      expect(await service.knowledgeSync({})).toMatchObject({ indexedFiles: 1, uncovered: { total: 0 } });
      const rows = knowledgeData(await service.knowledgeSearch({ query: 'X-01' }));
      expect(rows[0]).toMatchObject({ path: '历史 数据/老表.xls', text: '老表 | 编号: X-01 | 数量: 007',
        location: { kind: 'sheet_row', sheet: '老表', row: 2, headerRow: 1 }, cells: [{ column: 1, value: 'X-01' }, { column: 2, value: '007' }] });
      expect(jobs).toHaveLength(1);
      for (const job of jobs) expect(fs.existsSync(job)).toBe(false);
    }, { executePython });
    await withKnowledge(async ({ root, service }) => {
      write(root, '老表.xls', Buffer.from('biff surrogate'));
      const synced = await service.knowledgeSync({});
      expect(synced.uncovered.byReason).toEqual({ RUNTIME_UNAVAILABLE: 1 });
    });
  });

  it('syncs incrementally by mtime and size, removes deleted and moved-out files, and cleans selected-search orphans', async () => {
    await withKnowledge(async ({ root, base, service }) => {
      write(root, '甲.md', '第一版 预算一百万\n');
      write(root, '乙.md', '乙方 联系人 张三\n');
      write(root, '子 目录/丙.md', '丙方 交付清单\n');
      expect(await service.knowledgeSync({})).toMatchObject({ indexedFiles: 3, removedFiles: 0 });
      // document_search entries for the same workspace share the cache (workspace-selected source).
      await service.searchDocuments({ paths: ['乙.md'], query: '联系人' });

      expect(await service.knowledgeSync({})).toMatchObject({ processedFiles: 0, unchangedFiles: 3, indexedFiles: 0 });
      write(root, '甲.md', '第二版 预算一百二十万\n');
      bump(root, '甲.md', 5);
      fs.rmSync(path.join(root, '乙.md'));
      fs.renameSync(path.join(root, '子 目录'), path.join(base, '移出'));
      const synced = await service.knowledgeSync({});
      expect(synced).toMatchObject({ processedFiles: 1, indexedFiles: 1, removedFiles: 2, removedSelectedFiles: 1 });
      expect(knowledgeData(await service.knowledgeSearch({ query: '预算' })).map(entry => entry.text)).toEqual(['第二版 预算一百二十万']);
      expect(knowledgeData(await service.knowledgeSearch({ query: '联系人' }))).toEqual([]);
      expect(knowledgeData(await service.knowledgeSearch({ query: '交付清单' }))).toEqual([]);
      const status = await service.knowledgeStatus({});
      expect(status.indexedFiles.document).toBe(1);

      // Search runs its own bounded freshness check: a new file is found without an explicit sync.
      write(root, '新增.md', '新增条款 违约金千分之五\n');
      const fresh = await service.knowledgeSearch({ query: '违约金' });
      expect(fresh.freshness).toMatchObject({ status: 'completed', refreshedFiles: 1 });
      expect(knowledgeData(fresh)[0].path).toBe('新增.md');
    });
  });

  it('rebuilds a version 1 cache and honours a configurable page limit', async () => {
    await withKnowledge(async ({ root, service, index }) => {
      write(root, '说明.md', '重建 缓存 内容\n');
      const synced = await service.knowledgeSync({});
      expect(synced.indexedFiles).toBe(1);
      const Database = require(SQLITE);
      const db = new Database(index, { readonly: true });
      try {
        expect(db.pragma('user_version', { simple: true })).toBe(2);
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row: any) => row.name);
        expect(tables).toEqual(expect.arrayContaining(['sources', 'files', 'chunks', 'text_index', 'gram_index', 'chunk_embeddings']));
        expect(tables).not.toContain('fragments');
        expect(db.prepare('SELECT COUNT(*) AS n FROM chunk_embeddings').get().n).toBe(0);
      } finally { db.close(); }
      const status = await service.knowledgeStatus({});
      expect(status.storage.limitBytes).toBe(2048 * 4096);
    }, {
      maxPages: 2048,
      prepare: ({ index }) => {
        const Database = require(SQLITE);
        const db = new Database(index);
        db.exec(`CREATE TABLE files (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL, mtime TEXT NOT NULL);
          CREATE TABLE fragments (id INTEGER PRIMARY KEY, path TEXT NOT NULL, data TEXT NOT NULL);
          CREATE INDEX fragments_path ON fragments(path);
          CREATE VIRTUAL TABLE text_index USING fts5(body, tokenize='trigram');
          CREATE VIRTUAL TABLE gram_index USING fts5(grams, tokenize='ascii');
          INSERT INTO files VALUES ('说明.md', '${'0'.repeat(64)}', 1, '1');
          INSERT INTO fragments VALUES (1, '说明.md', '{}');
          PRAGMA user_version = 1;`);
        db.close();
      },
    });
    await withKnowledge(async ({ root, service }) => {
      write(root, '说明.md', '内容\n');
      await expect(service.knowledgeSync({})).rejects.toMatchObject({ code: 'A9_DOCUMENT_INDEX_LIMIT' });
    }, { maxPages: 100 });
  });

  it('never indexes files carrying known secrets', async () => {
    await withKnowledge(async ({ root, service }) => {
      write(root, '凭据.md', '令牌 private-marker-81\n');
      const synced = await service.knowledgeSync({});
      expect(synced.uncovered.byReason).toEqual({ SENSITIVE_DATA_BLOCKED: 1 });
      expect(knowledgeData(await service.knowledgeSearch({ query: '令牌' }))).toEqual([]);
    });
  });
});

describe('A9-81 memory capture through the approved office workflow', () => {
  it('binds wiki approval to one version, path and body, and rejects changes before publication', async () => {
    await withKnowledge(async ({ root, service: office }) => {
      const authority = createOfficeApprovalAuthority();
      const service = new workspace.A9WorkspaceService(root, { officeBatchApproval: authority.port });
      const identity = (turnId: string) => ({ workspaceId: 'ws', conversationId: 'conversation', turnId });
      const workflow = createOfficeWorkflow({ service, authority, identity,
        knowledge: { summary: office.knowledgeSummary, refresh: office.knowledgeRefresh } });
      const args = { path: '.knowledge/wiki/MOC.md', content: '# 新索引' };
      write(root, args.path, '# 旧索引');
      const prepared = await workflow.prepare('write', args, 'turn');
      const grant = { approvalId: 'a', bindingSha256: prepared.bindingSha256 };
      for (const altered of [{ ...args, content: '改写' }, { ...args, path: '.knowledge/wiki/other.md' }]) {
        await expect(workflow.execute('write', altered, 'turn', grant)).rejects.toThrow('A9_OFFICE_APPROVAL_STALE');
      }
      write(root, args.path, '# 第三方编辑');
      await expect(workflow.execute('write', args, 'turn', grant)).rejects.toThrow('KNOWLEDGE_TARGET_CHANGED');
      expect(fs.readFileSync(path.join(root, args.path), 'utf8')).toBe('# 第三方编辑');
      expect(fs.readdirSync(path.join(root, '.knowledge/wiki'))).toEqual(['MOC.md']);
    });
  });

  it('saves, supersedes and undoes memories with target-bound approval, active-only recall and conflict comparison', async () => {
    await withKnowledge(async ({ root, service: office }) => {
      const authority = createOfficeApprovalAuthority();
      const service = new workspace.A9WorkspaceService(root, { officeBatchApproval: authority.port,
        containsSensitiveData: (text: string | Buffer) => String(text).includes('private-marker-81') });
      const identity = (turnId: string) => ({ workspaceId: 'ws-81', conversationId: 'conv-81', turnId });
      const workflow = createOfficeWorkflow({ service, authority, identity, containsSensitiveData: (text: string) => text.includes('private-marker-81'),
        knowledge: { status: office.knowledgeStatus, sync: office.knowledgeSync, search: office.knowledgeSearch,
          summary: office.knowledgeSummary, refresh: office.knowledgeRefresh } });
      expect(workflow.supportedTools).toEqual(expect.arrayContaining(['knowledge_status', 'knowledge_sync', 'knowledge_search',
        'knowledge_memory_save', 'knowledge_memory_supersede']));
      const help = await workflow.read('office_workflow_help', { request: '{}' }, 'turn-help');
      expect(help.knowledge_memory_save.request).toMatchObject({ title: expect.any(String), content: expect.any(String) });
      write(root, '会议 纪要.md', '供应商付款周期按 30 天执行\n');
      await workflow.read('knowledge_sync', { request: '{}' }, 'turn-0');

      const save = { request: JSON.stringify({ title: '付款周期口径', content: '供应商付款周期按 45 天执行。', tags: ['采购'] }) };
      const prepared = await workflow.prepare('knowledge_memory_save', save, 'turn-1');
      const preview = JSON.parse(prepared.summary);
      expect(preview).toMatchObject({ purpose: 'knowledge_memory_save', memory: { title: '付款周期口径', status: 'active' } });
      expect(preview.writes.map((item: any) => item.path)).toEqual([preview.memory.path, '.knowledge/manifest.json']);
      expect(preview.preview).toContain('供应商付款周期按 45 天执行。');
      await expect(workflow.execute('knowledge_memory_save', save, 'turn-1', { approvalId: 'a-1', bindingSha256: 'f'.repeat(64) }))
        .rejects.toThrow('A9_OFFICE_APPROVAL_STALE');
      const repeat = await workflow.prepare('knowledge_memory_save', save, 'turn-1');
      expect(repeat.bindingSha256).toBe(prepared.bindingSha256);
      const saved = await workflow.execute('knowledge_memory_save', save, 'turn-1', { approvalId: 'a-1', bindingSha256: prepared.bindingSha256 });
      expect(saved).toMatchObject({ status: 'completed', code: 'KNOWLEDGE_MEMORY_OK', index: { status: 'completed' } });
      const firstId = saved.memory.id;
      const manifest = JSON.parse(fs.readFileSync(path.join(root, '.knowledge/manifest.json'), 'utf8'));
      expect(manifest).toMatchObject({ schemaVersion: 1, externalReadOnlySources: [], lastSync: { indexedFiles: 1 } });

      const both = await workflow.read('knowledge_search', { request: JSON.stringify({ query: '付款周期' }) }, 'turn-1');
      expect(both.comparison).toContain('并列双侧原文');
      const entries = knowledgeData(both);
      expect(entries.find(entry => entry.category === 'memory')).toMatchObject({ label: '[已确认记忆]', path: saved.memory.path,
        location: { kind: 'memory', id: firstId }, memory: { id: firstId, status: 'active', sourceSessionId: 'conv-81', tags: ['采购'] } });
      expect(entries.find(entry => entry.category === 'document')).toMatchObject({ label: '[原始文档]', path: '会议 纪要.md' });

      // Replacement: the old memory becomes superseded and default recall is active-only.
      const replace = { request: JSON.stringify({ title: '付款周期口径（修订）', content: '供应商付款周期按 60 天执行。', supersedes: firstId }) };
      const second = await workflow.prepare('knowledge_memory_save', replace, 'turn-2');
      expect(JSON.parse(second.summary).writes.map((item: any) => item.kind)).toEqual(['create', 'modify', 'modify']);
      const replaced = await workflow.execute('knowledge_memory_save', replace, 'turn-2', { approvalId: 'a-2', bindingSha256: second.bindingSha256 });
      expect(replaced.status).toBe('completed');
      const replacement = JSON.parse(second.summary);
      for (const [index, write] of replacement.writes.entries()) {
        expect(fs.readFileSync(path.join(root, write.path), 'utf8')).toBe(index ? write.preview : replacement.preview);
      }
      const active = knowledgeData(await workflow.read('knowledge_search', { request: JSON.stringify({ query: '付款周期', sources: 'memory' }) }, 'turn-2'));
      expect(active.map(entry => [entry.memory.id, entry.memory.status])).toEqual([[replaced.memory.id, 'active']]);
      const history = knowledgeData(await workflow.read('knowledge_search', { request: JSON.stringify({ query: '付款周期', sources: 'memory', includeSuperseded: true }) }, 'turn-2'));
      expect(history.map(entry => entry.memory.status).sort()).toEqual(['active', 'superseded']);
      expect(history.find(entry => entry.memory.id === firstId).memory).toMatchObject({ supersededBy: replaced.memory.id });
      const status = await workflow.read('knowledge_status', { request: '{}' }, 'turn-2');
      expect(status.memories).toEqual({ active: 1, superseded: 1 });

      // Checkpoint undo restores the previous state; the next freshness check re-indexes it.
      const undo = service.getCheckpointManager().undoTurn('turn-2');
      expect(undo.errors).toEqual([]);
      expect(fs.existsSync(path.join(root, replaced.memory.path))).toBe(false);
      const restored = knowledgeData(await workflow.read('knowledge_search', { request: JSON.stringify({ query: '付款周期', sources: 'memory' }) }, 'turn-3'));
      expect(restored.map(entry => [entry.memory.id, entry.memory.status])).toEqual([[firstId, 'active']]);

      // Direct supersede with a reason, then sensitive input is refused before planning.
      const retire = { request: JSON.stringify({ id: firstId, reason: '口径已废止' }) };
      const retirePlan = await workflow.prepare('knowledge_memory_supersede', retire, 'turn-4');
      for (let i = 0; i < 40; i++) write(root, '!' + i + '.md', 'backlog');
      const retired = await workflow.execute('knowledge_memory_supersede', retire, 'turn-4', { approvalId: 'a-4', bindingSha256: retirePlan.bindingSha256 });
      expect(retired.status).toBe('completed');
      expect(knowledgeData(await workflow.read('knowledge_search', { request: JSON.stringify({ query: '付款周期', sources: 'memory' }) }, 'turn-4'))).toEqual([]);
      expect(knowledgeData(await office.knowledgeSearch({ query: '付款周期', sources: 'memory', includeSuperseded: true }))[0].memory.status).toBe('superseded');
      await expect(workflow.prepare('knowledge_memory_save', { request: JSON.stringify({ title: 't', content: 'private-marker-81' }) }, 'turn-5'))
        .rejects.toThrow('A9_KNOWLEDGE_SENSITIVE_DATA');
      await expect(workflow.read('knowledge_search', { request: JSON.stringify({ query: 'x', sources: 'web' }) }, 'turn-5'))
        .rejects.toThrow('A9_OFFICE_REQUEST_INVALID');
    });
  });

  it('exposes knowledge reads only, without memory writes, when the workspace service cannot plan memory writes', () => {
    const workflow = createOfficeWorkflow({ service: {}, authority: createOfficeApprovalAuthority(), identity: () => ({}),
      knowledge: { status: jest.fn(), sync: jest.fn(), search: jest.fn() } });
    expect(workflow.supportedTools).toEqual(expect.arrayContaining(['knowledge_status', 'knowledge_sync', 'knowledge_search']));
    expect(workflow.supportedTools).not.toContain('knowledge_memory_save');
    expect(createOfficeWorkflow({ service: {}, authority: createOfficeApprovalAuthority(), identity: () => ({}) }).supportedTools)
      .not.toContain('knowledge_search');
  });
});
