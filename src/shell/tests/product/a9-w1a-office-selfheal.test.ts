import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { createOfficeService } = require('../../product/a9-office-service');
const { createOfficeApprovalAuthority, createOfficeWorkflow } = require('../../product/a9-office-workflow');
const { validateContent } = require('../../product/office-lite-engine');
const realWorkspace = require('../../../workspace/dist');

const ALL_OFFICE_READ_TOOLS = [
  'office_workflow_help',
  'workspace_scan_metadata',
  'document_extract',
  'document_diff',
  'document_search',
  'batch_organize_plan',
  'transfer_plan',
  'transfer_reconcile',
  'transfer_undo_plan',
  'archive_plan',
  'template_inspect',
  'mail_source_list',
  'mail_source_read',
  'mail_extract_plan',
  'excel_reconcile_preview',
  'knowledge_status',
  'knowledge_sync',
  'knowledge_search',
] as const;

const ALL_OFFICE_WRITE_TOOLS = [
  'batch_organize',
  'transfer_execute',
  'transfer_undo',
  'archive_create_zip',
  'template_render_sample',
  'batch_render_templates',
  'presentation_create',
  'html_report_create',
  'mail_extract_attachments',
  'office_install_skills',
  'excel_reconcile_write',
  'knowledge_memory_save',
  'knowledge_memory_supersede',
] as const;

function makeFullWorkflow(containsSensitiveData?: (v: string) => boolean) {
  return createOfficeWorkflow({
    service: {
      planArchive: jest.fn(),
      inspectTemplate: jest.fn(),
      planPresentation: jest.fn(),
      planHtmlReport: jest.fn(),
      listMailSource: jest.fn(),
      planInstallOfficeSkills: jest.fn(),
      planKnowledgeMemory: jest.fn(),
      scanMetadata: jest.fn(),
      planOrganize: jest.fn(),
    },
    identity: () => ({ workspaceId: 'ws-1', conversationId: 'conv-1', turnId: 'turn-1' }),
    authority: { port: { consume: jest.fn() }, run: jest.fn() },
    containsSensitiveData,
    workspaceModule: { OfficeTransferService: class {} },
    transferWorkspaces: { list: () => [] },
    withTransferReservation: jest.fn(),
    archiveAvailable: true,
    templateAvailable: true,
    reportAvailable: true,
    mailAvailable: true,
    documents: { extract: jest.fn(), diff: jest.fn(), search: jest.fn() },
    reconcileExcel: jest.fn(),
    knowledge: { status: jest.fn(), sync: jest.fn(), search: jest.fn() },
  });
}

describe('A9 W1-A: office path compatibility and field-level self-healing errors', () => {
  let root: string;
  let workspaceService: any;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-w1a-office-'));
    workspaceService = new realWorkspace.A9WorkspaceService(root);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function reportWorkflow() {
    const authority = createOfficeApprovalAuthority();
    const service = new realWorkspace.A9WorkspaceService(root, {
      officeReportApproval: authority.port,
      officeReportWorker: { createLayoutsPresentation: jest.fn(), fillTemplatePresentation: jest.fn(), close: jest.fn() },
    });
    return createOfficeWorkflow({
      service,
      identity: () => ({ workspaceId: 'ws-1', conversationId: 'conv-1', turnId: 'turn-1' }),
      authority,
      reportAvailable: true,
    });
  }

  function htmlRequest(fields: Record<string, unknown>) {
    return { request: JSON.stringify({ outputPath: 'index.html', title: 'fixture', sources: ['fixture.txt'], ...fields }) };
  }

  it.each([
    [{ kpis: 'wrong' }, 'kpis', 'REPORT_HTML_INVALID'],
    [{ kpis: ['wrong'] }, 'kpis[0]', 'REPORT_HTML_INVALID'],
    [{ charts: [{ kind: 'bar', series: 'wrong' }] }, 'charts[0].series', 'REPORT_HTML_INVALID'],
    [{ charts: [{ kind: 'bar', series: [{ label: '点', value: 'wrong' }] }] }, 'charts[0].series[0].value', 'REPORT_HTML_INVALID'],
    [{ tables: [{ headers: ['列'], rows: ['wrong'] }] }, 'tables[0].rows[0]', 'REPORT_HTML_INVALID'],
    [{ notes: { value: 'wrong' } }, 'notes', 'REPORT_HTML_INVALID'],
    [{ notes: [{ value: 'wrong' }] }, 'notes[0]', 'REPORT_TEXT_INVALID'],
    [{ sections: 'wrong' }, 'sections', 'A9_OFFICE_REQUEST_INVALID'],
  ])('identifies invalid HTML report field %# without quoting request values', async (fields, field, code) => {
    const error = await reportWorkflow().prepare('html_report_create', htmlRequest(fields), 'turn-1').catch((err: Error) => err);
    expect(error).toMatchObject({ code, message: expect.stringContaining(field) });
    expect(error.message).toContain('最小合法调用示例');
    expect(error.message).not.toContain('wrong');
  });

  it('replays the HTML error receipt example and generates a previewable report through approval', async () => {
    const workflow = reportWorkflow();
    await expect(workflow.prepare('html_report_create', htmlRequest({ notes: [] }), 'turn-1'))
      .rejects.toMatchObject({ code: 'REPORT_HTML_EMPTY' });
    const error = await workflow.prepare('html_report_create', htmlRequest({ kpis: 'wrong' }), 'turn-1').catch((err: Error) => err);
    const args = JSON.parse(error.message.split('最小合法调用示例：')[1]);
    const { bindingSha256 } = await workflow.prepare('html_report_create', args, 'turn-1');
    const result = await workflow.execute('html_report_create', args, 'turn-1', { approvalId: 'test-approval', bindingSha256 });
    expect(result).toMatchObject({ code: 'REPORT_HTML_OK', published: true, previewBaseline: 'chromium_108_restricted' });
    expect(fs.readFileSync(path.join(root, result.outputPath), 'utf8')).toContain('摘要');
  });

  it('replays the presentation error receipt example through the real report planner', async () => {
    const workflow = reportWorkflow();
    const error = await workflow.prepare('presentation_create', { request: '{}' }, 'turn-1').catch((err: Error) => err);
    const args = JSON.parse(error.message.split('最小合法调用示例：')[1]);
    await expect(workflow.prepare('presentation_create', args, 'turn-1')).resolves.toMatchObject({
      bindingSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('allows valid leading ./ relative paths and rejects traversal, absolute, and dot-segment paths', async () => {
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'report.txt'), 'hello', 'utf8');
    fs.writeFileSync(path.join(root, 'sub', 'note.txt'), 'world', 'utf8');
    fs.writeFileSync(path.join(root, '中文 报告.txt'), '内容', 'utf8');

    const service = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService });
    try {
      const r1 = await service.extractDocument({ path: './report.txt' });
      expect(r1.path).toBe('report.txt');
      const r2 = await service.extractDocument({ path: '././sub/note.txt' });
      expect(r2.path).toBe('sub/note.txt');
      const r3 = await service.extractDocument({ path: './中文 报告.txt' });
      expect(r3.path).toBe('中文 报告.txt');

      for (const bad of [
        '../secret.txt',
        './../secret.txt',
        'sub/../note.txt',
        'sub/./note.txt',
        './',
        '.',
        '/etc/passwd',
        'C:\\Windows\\win.ini',
        './.git/config',
        './.agent_recovery/x.txt',
        './sub//note.txt',
      ]) {
        await expect(service.extractDocument({ path: bad })).rejects.toMatchObject({
          code: 'A9_OFFICE_PATH_INVALID',
        });
      }
    } finally {
      await service.close();
    }
  });

  it('returns field-level errors and minimal examples for document_write_copy without echoing user text', async () => {
    const secret = 'SECRET_USER_CELL_VALUE_42';
    const service = createOfficeService({ workspaceRoot: root, workspace: realWorkspace, workspaceService });
    try {
      await expect(service.writeCopy({ path: 'out.docx', content: 'not json' }, 't1'))
        .rejects.toThrow(/A9_OFFICE_CONTENT_INVALID.*不是合法 JSON.*最小合法 content 示例/);

      let docxErr: any;
      try {
        await service.writeCopy({
          path: 'out.docx',
          content: JSON.stringify({
            schemaVersion: 1,
            format: 'docx',
            blocks: [{ type: 'table', rows: [[secret, 'ok'], [17, 'ok']] }],
          }),
        }, 't1');
      } catch (e) { docxErr = e; }
      expect(docxErr.code).toBe('A9_OFFICE_TEXT_LIMIT_OR_INVALID');
      expect(docxErr.message).toContain('blocks[0].rows[1][0]');
      expect(docxErr.message).toContain('字符串');
      expect(docxErr.message).not.toContain(secret);

      let xlsxErr: any;
      try {
        await service.writeCopy({
          path: 'out.xlsx',
          content: JSON.stringify({
            schemaVersion: 1,
            format: 'xlsx',
            sheets: [{ name: 'Bad:SecretSheet', rows: [['ok']] }],
          }),
        }, 't1');
      } catch (e) { xlsxErr = e; }
      expect(xlsxErr.code).toBe('A9_OFFICE_CONTENT_INVALID');
      expect(xlsxErr.message).toContain('sheets[0].name');
      expect(xlsxErr.message).not.toContain('Bad:SecretSheet');

      await expect(service.writeCopy({
        path: 'out.xlsx',
        content: JSON.stringify({
          schemaVersion: 1,
          format: 'xlsx',
          sheets: [{ name: 'S1', rows: [['ok', { nested: true }]] }],
        }),
      }, 't1')).rejects.toThrow(/sheets\[0\]\.rows\[0\]\[1\]/);

      await expect(service.writeCopy({
        path: 'out.docx',
        content: JSON.stringify({ schemaVersion: 1, format: 'docx', blocks: [] }),
        sourceSha256: 'a'.repeat(64),
      }, 't1')).rejects.toThrow(/A9_OFFICE_SOURCE_INVALID.*sourcePath/);

      await expect(service.writeCopy({
        path: 'out.docx',
        content: JSON.stringify({ schemaVersion: 1, format: 'docx', blocks: [] }),
        sourcePath: 'in.docx',
        sourceSha256: 'not-a-sha',
      }, 't1')).rejects.toThrow(/A9_OFFICE_SOURCE_INVALID.*sourceSha256/);
    } finally {
      await service.close();
    }

    expect(() => validateContent({
      schemaVersion: 1,
      format: 'docx',
      blocks: [{ type: 'heading', level: 9, text: 'hi' }],
    }, 'docx')).toThrow(/blocks\[0\]\.level/);

    expect(() => validateContent({
      schemaVersion: 1,
      format: 'xlsx',
      sheets: [{ name: 'Data', rows: [] }, { name: 'data', rows: [] }],
    }, 'xlsx')).toThrow(/sheets\[1\]\.name/);
  });

  it('covers all 31 officeWorkflow tools with minimal legal examples and field-level diagnostics', async () => {
    const workflow = makeFullWorkflow(v => v.includes('SECRET_LEAK'));
    const allTools = [...ALL_OFFICE_READ_TOOLS, ...ALL_OFFICE_WRITE_TOOLS];
    expect(allTools).toHaveLength(31);
    expect(workflow.supportedTools.slice().sort()).toEqual(allTools.slice().sort());

    for (const tool of allTools) {
      const invoke = (args: any) => (ALL_OFFICE_READ_TOOLS as readonly string[]).includes(tool)
        ? workflow.read(tool, args, 't1')
        : workflow.prepare(tool, args, 't1');

      let err: any;
      try {
        await invoke({ request: '{bad json' });
      } catch (e) { err = e; }
      expect(err).toBeDefined();
      expect(err.code).toBe('A9_OFFICE_REQUEST_INVALID');
      expect(err.message).toContain('request 不是合法 JSON');
      expect(err.message).toContain('最小合法调用示例');
      expect(err.message).not.toContain('office_workflow_help');
    }

    const validSource = (role: string) => ({ role, path: `${role}.xlsx`, sheets: ['S1'], keyColumn: 'id', amountColumn: 'amt' });
    await expect(workflow.read('excel_reconcile_preview', {
      request: JSON.stringify({ sources: [validSource('A'), validSource('Z'), validSource('C')] }),
    }, 't1')).rejects.toThrow(/A9_EXCEL_REQUEST_INVALID.*sources\[1\]\.role/);

    await expect(workflow.read('batch_organize_plan', {
      request: JSON.stringify({ actions: [{ kind: 'move' }] }),
    }, 't1')).rejects.toThrow(/A9_OFFICE_REQUEST_INVALID.*actions\[0\]\.source/);

    await expect(workflow.read('document_search', {
      request: JSON.stringify({ paths: ['a.docx'], query: 'ok', limit: 999 }),
    }, 't1')).rejects.toThrow(/A9_OFFICE_REQUEST_INVALID.*limit/);

    await expect(workflow.prepare('presentation_create', {
      request: JSON.stringify({ outputPath: 'out.pptx' }),
    }, 't1')).rejects.toThrow(/A9_OFFICE_REQUEST_INVALID.*mode/);

    let secretErr: any;
    try {
      await workflow.read('document_extract', {
        request: JSON.stringify({ path: 'SECRET_LEAK.docx' }),
      }, 't1');
    } catch (e) { secretErr = e; }
    expect(secretErr.code).toBe('A9_OFFICE_REQUEST_INVALID');
    expect(secretErr.message).toContain('path 含敏感信息');
    expect(secretErr.message).not.toContain('SECRET_LEAK');

    let scanErr: any;
    try {
      await workflow.read('workspace_scan_metadata', {
        request: JSON.stringify({ maxFiles: 'wrong' }),
      }, 't1');
    } catch (e) { scanErr = e; }
    expect(scanErr?.code).toBe('BATCH_LIMIT_INVALID');
    expect(scanErr?.message).toContain('maxFiles');
    expect(scanErr?.message).toContain('最小合法调用示例');

    let actionErr: any;
    try {
      await workflow.read('batch_organize_plan', {
        request: JSON.stringify({ actions: [{ kind: 'wrong', source: 'fixture.txt' }] }),
      }, 't1');
    } catch (e) { actionErr = e; }
    expect(actionErr?.code).toBe('BATCH_ACTION_INVALID');
    expect(actionErr?.message).toContain('actions[0].kind');
    expect(actionErr?.message).toContain('最小合法调用示例');

    let tplErr: any;
    try {
      await workflow.prepare('template_render_sample', { request: '{bad' }, 't1');
    } catch (e) { tplErr = e; }
    expect(tplErr?.message).not.toContain('<64-hex>');
    expect(tplErr?.message).toContain('0'.repeat(64));

    let excelWriteErr: any;
    try {
      await workflow.prepare('excel_reconcile_write', { request: '{bad' }, 't1');
    } catch (e) { excelWriteErr = e; }
    expect(excelWriteErr?.message).not.toContain('<64-hex>');
    expect(excelWriteErr?.message).toContain('0'.repeat(64));

    const wfWithBareService = createOfficeWorkflow({
      service: {
        scanMetadata: jest.fn(async () => { throw Object.assign(new Error('BATCH_PATH_INVALID'), { code: 'BATCH_PATH_INVALID' }); }),
        planOrganize: jest.fn(async () => { throw Object.assign(new Error('BATCH_ACTION_CONFLICT'), { code: 'BATCH_ACTION_CONFLICT' }); }),
      },
      identity: () => ({ workspaceId: 'ws-1', conversationId: 'conv-1', turnId: 'turn-1' }),
      authority: { port: { consume: jest.fn() }, run: jest.fn() },
    });
    let downstreamErr: any;
    try {
      await wfWithBareService.read('workspace_scan_metadata', { request: '{}' }, 't1');
    } catch (e) { downstreamErr = e; }
    expect(downstreamErr?.code).toBe('BATCH_PATH_INVALID');
    expect(downstreamErr?.message).toContain('path');
    expect(downstreamErr?.message).toContain('最小合法调用示例');

    // Real workflow counterexamples for ARCHIVE_*, REPORT_*, TEMPLATE_*
    fs.writeFileSync(path.join(root, 'fixture.txt'), 'hello', 'utf8');
    fs.writeFileSync(path.join(root, 'out.zip'), 'existing', 'utf8');
    const tplPath = path.join(root, 't.docx');
    fs.writeFileSync(tplPath, 'stub-docx', 'utf8');
    const tplSha = require('crypto').createHash('sha256').update(fs.readFileSync(tplPath)).digest('hex');

    const realService = new realWorkspace.A9WorkspaceService(root, {
      officeArchiveWorker: { createZip: jest.fn(), close: jest.fn() },
      officeReportWorker: { createLayoutsPresentation: jest.fn(), fillTemplatePresentation: jest.fn(), close: jest.fn() },
      officeTemplateWorker: { inspectTemplate: jest.fn(), renderBatch: jest.fn(), close: jest.fn() },
      officeTemplateSamples: new Map(),
    });
    const realWorkflow = createOfficeWorkflow({
      service: realService,
      identity: () => ({ workspaceId: 'ws-1', conversationId: 'conv-1', turnId: 'turn-1' }),
      authority: { port: { consume: jest.fn() }, run: jest.fn() },
      archiveAvailable: true,
      reportAvailable: true,
      templateAvailable: true,
    });

    // 1. ARCHIVE_TARGET_EXISTS
    let arcErr: any;
    try {
      await realWorkflow.read('archive_plan', {
        request: JSON.stringify({ sources: ['fixture.txt'], destination: 'out.zip' }),
      }, 't1');
    } catch (e) { arcErr = e; }
    expect(arcErr?.code).toBe('ARCHIVE_TARGET_EXISTS');
    expect(arcErr?.message).toMatch(/destination/);
    expect(arcErr?.message).toContain('最小合法调用示例');

    // 2. REPORT_LAYOUT_UNSUPPORTED
    let layoutErr: any;
    try {
      await realWorkflow.prepare('presentation_create', {
        request: JSON.stringify({
          mode: 'layouts',
          outputPath: 'deck.pptx',
          title: 'Deck',
          slides: [{ layout: 'SECRET_BAD_LAYOUT', title: 'Cover', sources: ['fixture.txt'] }],
        }),
      }, 't1');
    } catch (e) { layoutErr = e; }
    expect(layoutErr?.code).toBe('REPORT_LAYOUT_UNSUPPORTED');
    expect(layoutErr?.message).toMatch(/slides\[0\]\.layout/);
    expect(layoutErr?.message).toContain('cover');
    expect(layoutErr?.message).toContain('最小合法调用示例');
    expect(layoutErr?.message).not.toContain('SECRET_BAD_LAYOUT');

    // 3. REPORT_SLIDE_INVALID (toc items passed as string)
    let slideErr: any;
    try {
      await realWorkflow.prepare('presentation_create', {
        request: JSON.stringify({
          mode: 'layouts',
          outputPath: 'deck.pptx',
          title: 'Deck',
          slides: [{ layout: 'toc', title: 'TOC', items: 'SECRET_NOT_ARRAY', sources: ['fixture.txt'] }],
        }),
      }, 't1');
    } catch (e) { slideErr = e; }
    expect(slideErr?.code).toBe('REPORT_SLIDE_INVALID');
    expect(slideErr?.message).toMatch(/slides\[0\]\.items/);
    expect(slideErr?.message).toContain('最小合法调用示例');
    expect(slideErr?.message).not.toContain('SECRET_NOT_ARRAY');

    // 4. TEMPLATE_OUTPUT_RULE_INVALID (bad filenamePattern extension)
    let ruleErr: any;
    try {
      await realWorkflow.prepare('template_render_sample', {
        request: JSON.stringify({
          templatePath: 't.docx',
          templateSha256: tplSha,
          mapping: { name: 'name' },
          normalRecord: { name: 'Alice' },
          boundaryRecord: { name: 'AliceLong' },
          normalOutputPath: 'n.docx',
          boundaryOutputPath: 'b.docx',
          outputRule: { directory: 'out', filenamePattern: 'SECRET_BAD_{index}.txt' },
          viewerEnvironment: 'Word',
          records: [{ name: 'Alice' }],
        }),
      }, 't1');
    } catch (e) { ruleErr = e; }
    expect(ruleErr?.code).toBe('TEMPLATE_OUTPUT_RULE_INVALID');
    expect(ruleErr?.message).toMatch(/outputRule\.filenamePattern/);
    expect(ruleErr?.message).toContain('.docx');
    expect(ruleErr?.message).toContain('最小合法调用示例');
    expect(ruleErr?.message).not.toContain('SECRET_BAD_');
  });
});
