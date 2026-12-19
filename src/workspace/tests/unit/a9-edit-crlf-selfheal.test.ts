import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { A9WorkspaceService } from '../../src';

describe('A9 W1-A: CRLF edit fidelity and self-healing diagnostics', () => {
  let tempDir: string;
  let service: A9WorkspaceService;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-w1a-edit-'));
    service = new A9WorkspaceService(tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('matches LF oldText against CRLF file and preserves CRLF bytes on write-back', async () => {
    const filePath = path.join(tempDir, 'win7.ts');
    const original = 'const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n';
    fs.writeFileSync(filePath, Buffer.from(original, 'utf8'));

    const readRes = await service.read('win7.ts');
    expect(readRes.content).toContain('1: const a = 1;\n2: const b = 2;');

    const editRes = await service.edit('win7.ts', 'const a = 1;\nconst b = 2;', 'const a = 10;\nconst b = 20;');
    expect(editRes.replaced).toBe(true);
    expect(editRes.eol).toBe('crlf');

    const after = fs.readFileSync(filePath).toString('utf8');
    expect(after).toBe('const a = 10;\r\nconst b = 20;\r\nconst c = 3;\r\n');
  });

  it('preserves UTF-8 BOM and CRLF when editing with LF anchor', async () => {
    const filePath = path.join(tempDir, 'bom.txt');
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    fs.writeFileSync(filePath, Buffer.concat([bom, Buffer.from('alpha\r\nbeta\r\n', 'utf8')]));

    await service.read('bom.txt');
    await service.edit('bom.txt', 'alpha\nbeta', 'alpha\ngamma');

    const raw = fs.readFileSync(filePath);
    expect(raw.subarray(0, 3).equals(bom)).toBe(true);
    expect(raw.subarray(3).toString('utf8')).toBe('alpha\r\ngamma\r\n');
  });

  it('matches CRLF oldText against LF file and preserves LF bytes', async () => {
    const filePath = path.join(tempDir, 'unix.ts');
    fs.writeFileSync(filePath, 'line1\nline2\nline3\n', 'utf8');

    await service.read('unix.ts');
    const res = await service.edit('unix.ts', 'line1\r\nline2', 'line1\r\nLINE2');
    expect(res.eol).toBe('lf');
    expect(fs.readFileSync(filePath, 'utf8')).toBe('line1\nLINE2\nline3\n');
  });

  it('treats LF-only replacement matching CRLF content as noOp without rewriting bytes', async () => {
    const filePath = path.join(tempDir, 'noop.txt');
    const original = Buffer.from('x\r\ny\r\n', 'utf8');
    fs.writeFileSync(filePath, original);

    await service.read('noop.txt');
    const res = await service.edit('noop.txt', 'x\ny', 'x\ny');
    expect(res.noOp).toBe(true);
    expect(res.replaced).toBe(false);
    expect(fs.readFileSync(filePath)).toEqual(original);
  });

  it('includes closest snippet on mismatch and hints when read N: line prefixes were copied', async () => {
    const filePath = path.join(tempDir, 'app.ts');
    fs.writeFileSync(filePath, 'function hello() {\n  return "world";\n}\n', 'utf8');
    await service.read('app.ts');

    await expect(service.edit('app.ts', '  return "wrld";', '  return "ok";'))
      .rejects.toThrow(/未在 app\.ts 中找到匹配的 oldText.*最接近的片段起始于第 2 行/);

    await expect(service.edit('app.ts', '1: function hello() {\n2:   return "world";', 'function hi() {'))
      .rejects.toThrow(/行号前缀.*最接近的片段起始于第 1 行/);
  });

  it('omits closest snippet when file contains sensitive feedback data', async () => {
    const secret = 'TOP_SECRET_TOKEN_998877';
    const sensitiveService = new A9WorkspaceService(tempDir, {
      containsSensitiveFeedbackData: (value) => value.toString().includes(secret),
    });
    const filePath = path.join(tempDir, 'cfg.txt');
    fs.writeFileSync(filePath, `token=${secret}\n`, 'utf8');
    await sensitiveService.read('cfg.txt');

    let message = '';
    try {
      await sensitiveService.edit('cfg.txt', 'token=wrong', 'token=new');
    } catch (err: any) {
      message = err.message;
    }
    expect(message).toContain('未在 cfg.txt 中找到匹配的 oldText');
    expect(message).not.toContain(secret);
    expect(message).not.toContain('最接近的片段');
  });

  it('reports total count and first 5 line numbers when multiple matches occur (including CRLF)', async () => {
    const filePath = path.join(tempDir, 'dup.txt');
    const lines = Array.from({ length: 12 }, (_, i) => (i % 2 === 1 ? 'target' : `keep-${i}`));
    fs.writeFileSync(filePath, lines.join('\r\n') + '\r\n', 'utf8');
    await service.read('dup.txt');

    await expect(service.edit('dup.txt', 'target', 'done'))
      .rejects.toThrow(/共 6 处，前 5 个匹配行号：2, 4, 6, 8, 10/);
  });

  it('rejects empty oldText cleanly', async () => {
    const filePath = path.join(tempDir, 'empty-anchor.txt');
    fs.writeFileSync(filePath, 'abc\n', 'utf8');
    await service.read('empty-anchor.txt');

    await expect(service.edit('empty-anchor.txt', '', 'x'))
      .rejects.toThrow(/oldText 不能为空/);
  });

  it('detects both CRLF and LF occurrences as ambiguous instead of replacing only the literal match', async () => {
    const filePath = path.join(tempDir, 'mixed-dup.txt');
    const original = 'alpha\r\nbeta\nalpha\nbeta';
    fs.writeFileSync(filePath, Buffer.from(original, 'utf8'));
    await service.read('mixed-dup.txt');

    await expect(service.edit('mixed-dup.txt', 'alpha\nbeta', 'done'))
      .rejects.toThrow(/共 2 处，前 2 个匹配行号：1, 3/);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(original);
  });

  it('does not split a CRLF pair when oldText starts with leading LF', async () => {
    const filePath = path.join(tempDir, 'leading-lf.txt');
    fs.writeFileSync(filePath, Buffer.from('left\r\nold\r\nend', 'utf8'));
    await service.read('leading-lf.txt');

    await service.edit('leading-lf.txt', '\nold', 'new');
    const after = fs.readFileSync(filePath, 'utf8');
    expect(after).toBe('leftnew\r\nend');
    expect(after).not.toContain('\rnew');
  });

  it('preserves mixed line endings and emoji byte-for-byte without rewriting untouched regions', async () => {
    const filePath = path.join(tempDir, 'mixed-emoji.txt');
    fs.writeFileSync(filePath, Buffer.from('头\n甲😀\r\n乙\n尾\n终', 'utf8'));
    await service.read('mixed-emoji.txt');

    const res = await service.edit('mixed-emoji.txt', '甲😀\n乙', '甲😀\n改');
    expect(res.replaced).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('头\n甲😀\r\n改\n尾\n终');
  });

  it('does not emit a line-number prefix hint when stripping the prefix does not match the file', async () => {
    const filePath = path.join(tempDir, 'yaml-like.txt');
    fs.writeFileSync(filePath, '1: food\n', 'utf8');
    await service.read('yaml-like.txt');

    let message = '';
    try {
      await service.edit('yaml-like.txt', '1: fooz', '1: bar');
    } catch (err: any) {
      message = err.message;
    }
    expect(message).toContain('未在 yaml-like.txt 中找到匹配的 oldText');
    expect(message).not.toContain('行号前缀');
  });

  it('skips closestSnippet gracefully when file exceeds line-count cap', async () => {
    const filePath = path.join(tempDir, 'many-lines.txt');
    fs.writeFileSync(filePath, 'x\n'.repeat(5000), 'utf8');
    await service.read('many-lines.txt');

    let message = '';
    try {
      await service.edit('many-lines.txt', 'nonexistent-anchor', 'y');
    } catch (err: any) {
      message = err.message;
    }
    expect(message).toContain('未在 many-lines.txt 中找到匹配的 oldText');
    expect(message).not.toContain('最接近的片段');
  });

  it('preserves untouched prefix/suffix line endings inside a mixed-EOL replacement span', async () => {
    const filePath = path.join(tempDir, 'mixed-span.txt');
    fs.writeFileSync(filePath, Buffer.from('a\r\nb\nc\nd', 'utf8'));
    await service.read('mixed-span.txt');

    const res = await service.edit('mixed-span.txt', 'a\nb\nc\nd', 'a\nb\nC\nd');
    expect(res.replaced).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('a\r\nb\nC\nd');
  });

  it.each(['replace-last', 'keep-1'])('preserves mixed line endings when an oversized edit starts with %s', async (firstLine) => {
    const filePath = path.join(tempDir, 'large-span.txt');
    const middle = Array.from({ length: 999 }, (_, i) => `keep-${i}${i === 0 ? '\n' : '\r\n'}`).join('');
    const original = `replace-first\r\n${middle}replace-last\r\n`;
    const expected = `${firstLine}\r\n${middle}changed-last\r\n`;
    fs.writeFileSync(filePath, original, 'utf8');
    await service.read('large-span.txt');

    const result = await service.edit('large-span.txt', original.replace(/\r\n/g, '\n'), expected.replace(/\r\n/g, '\n'));
    expect(result.replaced).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(expected);
  });

  it('preserves mixed line endings across nearby insertions and deletions in an oversized edit', async () => {
    const filePath = path.join(tempDir, 'shifted-span.txt');
    const middle = Array.from({ length: 1000 }, (_, i) => `keep-${i}${i % 500 === 0 ? '\n' : '\r\n'}`);
    const left = middle.slice(0, 500).join('');
    const right = middle.slice(500).join('');
    const original = `first\r\n${left}remove\r\n${right}last\r\n`;
    const expected = `FIRST\r\ninsert\r\n${left}${right}LAST\r\n`;
    fs.writeFileSync(filePath, original, 'utf8');
    await service.read('shifted-span.txt');

    const result = await service.edit('shifted-span.txt', original.replace(/\r\n/g, '\n'), expected.replace(/\r\n/g, '\n'));
    expect(result.replaced).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(expected);
  });

  it.each([
    ['expanding a CRLF line', 'head\r\nconst a = 1;\r\ntail\r\n', 'const a = 1;', 'const a = 1;\nconst b = 2;', 'head\r\nconst a = 1;\r\nconst b = 2;\r\ntail\r\n'],
    ['expanding an emoji line at EOF', '头\r\n甲😀', '甲😀', '甲😀\n乙', '头\r\n甲😀\r\n乙'],
    ['changing separated lines inside a mixed-EOL span', 'a\r\nb\nc\r\nd\n', 'a\nb\nc\nd', 'A\nb\nc\nD', 'A\r\nb\nc\r\nD\n'],
    ['expanding a file with no existing line endings', 'alpha', 'alpha', 'alpha\nbeta', 'alpha\nbeta'],
    ['removing a retained line ending within the matched span', 'top\r\none\ntwo\r\nend\n', 'one\ntwo\n', 'one', 'top\r\noneend\n'],
    ['explicitly adding CRLF to an LF anchor', 'first\nsecond\nlast', 'first\nsecond', 'first\r\nsecond', 'first\r\nsecond\nlast'],
  ])('respects replacement separators when %s', async (_label, original, oldText, newText, expected) => {
    const filePath = path.join(tempDir, 'edit.txt');
    fs.writeFileSync(filePath, original, 'utf8');
    await service.read('edit.txt');

    const result = await service.edit('edit.txt', oldText, newText);
    expect(result.replaced).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(expected);
  });

  it('treats identical LF oldText/newText on a mixed-EOL file as noOp without rewriting bytes', async () => {
    const filePath = path.join(tempDir, 'mixed-noop.txt');
    const original = Buffer.from('a\r\nb\nc', 'utf8');
    fs.writeFileSync(filePath, original);
    await service.read('mixed-noop.txt');

    const res = await service.edit('mixed-noop.txt', 'a\nb\nc', 'a\nb\nc');
    expect(res.noOp).toBe(true);
    expect(res.replaced).toBe(false);
    expect(fs.readFileSync(filePath)).toEqual(original);
  });
});
