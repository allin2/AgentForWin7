import * as fs from 'fs';
import * as path from 'path';

// ADR-0401：工具结果先给人话摘要，原始输出折叠在“详情”里。
const renderers = require('../../product/renderer/a9-card-renderers.js');
const { toolSummaryText } = renderers;
// 事件里的结果与运行时一致：JSON.stringify(payload, null, 2) 后截到 1000 字符。
const asEvent = (payload: unknown) => JSON.stringify(payload, null, 2).slice(0, 1000);

describe('ADR-0401 tool result summaries', () => {
  it('summarises Office reads even when the event result is truncated mid-JSON', () => {
    const result = asEvent({ schemaVersion: 1, format: 'docx', unitCount: 2, canModify: true, fidelity: 'content_only',
      warnings: ['仅核对内容结构。'], units: [{ index: 0, type: 'paragraph', text: '正文'.repeat(800) }] });
    expect(() => JSON.parse(result)).toThrow();
    expect(toolSummaryText({ toolName: 'document_read', result })).toBe('Word 文档 · 2 个段落或表格行 · 只含文字内容，不含版式');
    expect(toolSummaryText({ toolName: 'document_inspect', result: asEvent({ format: 'xlsx', unitCount: 12, fidelity: 'content_only', warnings: [] }) }))
      .toBe('Excel 表格 · 12 个单元格 · 只含文字内容，不含版式');
  });

  it('summarises workspace reads, listings, searches and writes from their leading fields', () => {
    expect(toolSummaryText({ toolName: 'read', result: asEvent({ path: 'a.ts', isText: true, encoding: 'utf-8', startLine: 1, linesRead: 40, totalLines: 40, content: 'x'.repeat(3000) }) }))
      .toBe('读取全部 40 行');
    expect(toolSummaryText({ toolName: 'read', result: asEvent({ path: 'a.ts', isText: true, startLine: 201, linesRead: 200, totalLines: 950, content: '' }) }))
      .toBe('读取第 201–400 行，共 950 行');
    expect(toolSummaryText({ toolName: 'read', result: asEvent({ path: 'a.bin', isText: false, encoding: 'binary', startLine: 1, linesRead: 0, totalLines: 0, content: '' }) }))
      .toBe('二进制文件，只读取了文件信息');
    expect(toolSummaryText({ toolName: 'list', result: asEvent({ path: '.', totalEntries: 3, truncated: false, entries: [{ type: 'directory' }, { type: 'file' }, { type: 'file' }] }) }))
      .toBe('共 3 项（1 个文件夹、2 个文件）');
    expect(toolSummaryText({ toolName: 'search', result: asEvent({ pattern: 'x', totalMatches: 0, truncated: false, filesScanned: 12 }) }))
      .toBe('没有找到匹配 · 查找了 12 个文件');
    expect(toolSummaryText({ toolName: 'write', result: asEvent({ path: 'a', bytesWritten: 2345, created: true }) })).toBe('新建文件 · 2.3 KB');
    expect(toolSummaryText({ toolName: 'edit', result: asEvent({ path: 'a', replaced: true, noOp: true }) })).toBe('内容没有变化');
    expect(toolSummaryText({ toolName: 'delete', result: asEvent({ path: 'a', deleted: true, permanent: false }) })).toBe('已删除，可从回收位置恢复');
  });

  it('puts errors and command results first and never invents a summary', () => {
    expect(toolSummaryText({ toolName: 'read', result: JSON.stringify({ error: { code: 'ENOENT', message: '文件不存在：a.ts\n详细' } }) }))
      .toBe('文件不存在：a.ts');
    const longError = `{"error":{"code":"X","message":"${'很长的错误 '.repeat(200)}"}}`.slice(0, 1000);
    expect(toolSummaryText({ toolName: 'read', result: longError })).toMatch(/^很长的错误 .*…$/);
    expect(toolSummaryText({ toolName: 'shell', shell: { exitCode: 1, stdout: 'a\nb\n', stderr: 'boom\n' } }))
      .toBe('命令失败，退出码 1 · 输出 2 行 · 错误输出 1 行');
    expect(toolSummaryText({ toolName: 'shell', shell: { exitCode: 0, stdout: '', stderr: '' } })).toBe('命令已完成 · 没有输出');
    expect(toolSummaryText({ toolName: 'archive_create_zip', result: asEvent({ ok: true }) })).toBe('');
    expect(toolSummaryText({ toolName: 'read', result: 'plain text' })).toBe('');
    expect(toolSummaryText({ toolName: 'read', cancelled: true })).toBe('');
  });

  it('renders the summary visibly and keeps the raw output collapsed under 详情 (open for failed commands)', () => {
    const script = fs.readFileSync(path.join(__dirname, '../../product/renderer/a9-workbench.js'), 'utf8');
    const source = script.slice(script.indexOf('  function appendToolResult('), script.indexOf('  function appendEventNode('));
    class Node {
      children: Node[] = []; className = ''; textContent = ''; open = false;
      constructor(readonly tagName: string) {}
      appendChild(child: Node) { this.children.push(child); return child; }
    }
    const context: any = { document: { createElement: (tag: string) => new Node(tag) }, toolSummaryText, toolEndStatus: renderers.toolEndStatus };
    require('vm').runInNewContext(`${source};this.append = appendToolResult;`, context);
    const ok = new Node('li');
    const raw = asEvent({ path: 'a.ts', isText: true, startLine: 1, linesRead: 3, totalLines: 3, content: '1\n2\n3' });
    context.append(ok, { toolName: 'read', result: raw }, raw);
    expect(ok.children.map((child) => child.className)).toEqual(['activity-summary', 'activity-raw']);
    expect(ok.children[0].textContent).toBe('读取全部 3 行');
    expect(ok.children[1].tagName).toBe('details');
    expect(ok.children[1].open).toBe(false);
    expect(ok.children[1].children[0].textContent).toBe('详情');
    expect(ok.children[1].children[1].textContent).toBe(raw);
    const failed = new Node('li');
    context.append(failed, { toolName: 'shell', shell: { exitCode: 2, stdout: '', stderr: 'boom' } }, '[stderr]\nboom');
    expect(failed.children[1].open).toBe(true);
  });
});
