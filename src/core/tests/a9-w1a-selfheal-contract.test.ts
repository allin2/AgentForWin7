import {
  A9AgentLoop,
  A9ModelPort,
  A9WorkspacePort,
  PermissionMode,
  a9ToolSpecs,
  normalizeToolCallArgs,
} from '../src';

describe('A9 W1-A: first-error expected guidance and argument normalization', () => {
  function makeWorkspace(): A9WorkspacePort {
    return {
      list: jest.fn().mockResolvedValue({ totalEntries: 0, entries: [] }),
      read: jest.fn().mockResolvedValue({ content: '1: ok', totalLines: 1 }),
      search: jest.fn().mockResolvedValue({ totalMatches: 0, matches: [] }),
      write: jest.fn(),
      edit: jest.fn(),
      copy: jest.fn(),
      move: jest.fn(),
      delete: jest.fn(),
    };
  }

  async function runSingleInvalid(name: string, args: Record<string, unknown>) {
    let step = 0;
    const provider: A9ModelPort = {
      sendStreamRequest: jest.fn().mockImplementation(async () => {
        step += 1;
        if (step === 1) {
          return {
            id: 'r1',
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: 'tc-1', name, arguments: JSON.stringify(args) }],
          };
        }
        return { id: 'r2', content: 'done', finishReason: 'stop' };
      }),
    };
    const workspace = makeWorkspace();
    const loop = new A9AgentLoop({
      workspaceRoot: '/ws',
      provider,
      workspaceService: workspace,
      runner: { execute: jest.fn() },
      permissionMode: PermissionMode.FULL_ACCESS,
    });
    await loop.runTurn('test');
    const receipt = loop.getConversationHistory().find(m => m.role === 'tool' && m.toolCallId === 'tc-1')!.content;
    return { receipt, workspace };
  }

  it('returns expected (with enum/range) and allowedKeys on the FIRST validation error within 512 chars', async () => {
    const { receipt, workspace } = await runSingleInvalid('read', { path: 'a.txt', encoding: 'latin1' });
    expect(workspace.read).not.toHaveBeenCalled();
    expect(receipt.length).toBeLessThanOrEqual(512);
    const parsed = JSON.parse(receipt);
    expect(parsed.error).toBe('validation failed');
    expect(parsed.reason).toBe('enum');
    expect(parsed.field).toBe('encoding');
    expect(parsed.expected[0]).toEqual({
      field: 'encoding',
      type: 'string',
      enum: ['utf-8', 'gbk', 'utf-16le', 'binary'],
    });
    expect(parsed.allowedKeys).toEqual(['path', 'startLine', 'maxLines', 'encoding']);
  });

  it('does not echo unknown field names or sensitive values on the first validation error', async () => {
    const { receipt } = await runSingleInvalid('write', {
      path: 'a.txt',
      content: 'hi',
      apiKey: 'sk-super-secret-value-123',
    });
    expect(receipt).not.toContain('apiKey');
    expect(receipt).not.toContain('sk-super-secret-value-123');
    const parsed = JSON.parse(receipt);
    expect(parsed.reason).toBe('unknown');
    expect(parsed.field).toBe('');
    expect(parsed.allowedKeys).toEqual(['path', 'content', 'encoding']);
  });

  it('strips optional null values while retaining required and unknown null values', () => {
    expect(normalizeToolCallArgs('read', { path: 'a.txt', startLine: null, max_lines: null, encoding: null }))
      .toEqual({ path: 'a.txt' });
    expect(normalizeToolCallArgs('read', { path: null, startLine: null }))
      .toEqual({ path: null });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', bogus: null }))
      .toEqual({ path: 'a.txt', bogus: null });
    expect(normalizeToolCallArgs('run_python', { script: 'print(1)', timeout_seconds: null, cwd: null }))
      .toEqual({ script: 'print(1)' });
    expect(normalizeToolCallArgs('shell', { command: null }))
      .toEqual({ command: null });
    expect(normalizeToolCallArgs('knowledge_search', { request: null }))
      .toEqual({ request: null });
  });

  it('normalizes encoding variants on read and write', () => {
    expect(normalizeToolCallArgs('read', { path: 'a.txt', encoding: 'UTF8' })).toEqual({ path: 'a.txt', encoding: 'utf-8' });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', encoding: ' UTF-8 ' })).toEqual({ path: 'a.txt', encoding: 'utf-8' });
    expect(normalizeToolCallArgs('write', { path: 'a.txt', content: 'x', encoding: 'utf_8' })).toEqual({ path: 'a.txt', content: 'x', encoding: 'utf-8' });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', encoding: 'UTF16LE' })).toEqual({ path: 'a.txt', encoding: 'utf-16le' });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', encoding: 'GBK' })).toEqual({ path: 'a.txt', encoding: 'gbk' });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', encoding: 'BINARY' })).toEqual({ path: 'a.txt', encoding: 'binary' });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', encoding: 'latin1' })).toEqual({ path: 'a.txt', encoding: 'latin1' });
  });

  it('maps common aliases for run_python, process tools, document_write_copy, copy, and move', () => {
    expect(normalizeToolCallArgs('run_python', { script: '1+1', timeout_seconds: 12 }))
      .toEqual({ script: '1+1', timeoutMs: 12000 });
    expect(normalizeToolCallArgs('run_python', { script: '1+1', timeout_seconds: 12, timeoutMs: 5000 }))
      .toEqual({ script: '1+1', timeoutMs: 5000 });
    expect(normalizeToolCallArgs('read_process_output', { handle_id: 'h1', max_bytes: 1024 }))
      .toEqual({ handleId: 'h1', maxBytes: 1024 });
    expect(normalizeToolCallArgs('stop_process', { handle_id: 'h1' }))
      .toEqual({ handleId: 'h1' });
    expect(normalizeToolCallArgs('document_write_copy', {
      path: 'out.docx',
      content: '{}',
      source_path: 'in.docx',
      source_sha256: 'a'.repeat(64),
    })).toEqual({
      path: 'out.docx',
      content: '{}',
      sourcePath: 'in.docx',
      sourceSha256: 'a'.repeat(64),
    });
    expect(normalizeToolCallArgs('copy', { src: 'a', dest: 'b' })).toEqual({ source: 'a', destination: 'b' });
    expect(normalizeToolCallArgs('move', { src: 'a', dest: 'b', source: 'canonical' }))
      .toEqual({ source: 'canonical', destination: 'b' });
  });

  it('removes hardcoded workspace_scan_metadata reference from shell tool description', () => {
    const shell = a9ToolSpecs(PermissionMode.FULL_ACCESS).find(spec => spec.name === 'shell')!;
    expect(shell.description).not.toContain('workspace_scan_metadata');
  });

  it('never lets an alias shadow an explicitly present canonical key regardless of key order (including null, false, 0, "")', () => {
    expect(normalizeToolCallArgs('copy', { source: null, src: 'alias.txt', destination: 'dest.txt' }))
      .toEqual({ source: null, destination: 'dest.txt' });
    expect(normalizeToolCallArgs('copy', { src: 'alias.txt', source: null, destination: 'dest.txt' }))
      .toEqual({ source: null, destination: 'dest.txt' });

    expect(normalizeToolCallArgs('copy', { source: '', src: 'alias.txt', destination: 'dest.txt' }))
      .toEqual({ source: '', destination: 'dest.txt' });
    expect(normalizeToolCallArgs('copy', { src: 'alias.txt', source: '', destination: 'dest.txt' }))
      .toEqual({ source: '', destination: 'dest.txt' });

    expect(normalizeToolCallArgs('search', { pattern: 'x', isRegex: false, is_regex: true }))
      .toEqual({ pattern: 'x', isRegex: false });
    expect(normalizeToolCallArgs('search', { pattern: 'x', is_regex: true, isRegex: false }))
      .toEqual({ pattern: 'x', isRegex: false });

    expect(normalizeToolCallArgs('shell', { command: 'ls', timeoutMs: 0, timeout_seconds: 10 }))
      .toEqual({ command: 'ls', timeoutMs: 0 });
    expect(normalizeToolCallArgs('shell', { command: 'ls', timeout_seconds: 10, timeoutMs: 0 }))
      .toEqual({ command: 'ls', timeoutMs: 0 });

    expect(normalizeToolCallArgs('read', { path: 'a.txt', startLine: null, start_line: 5 }))
      .toEqual({ path: 'a.txt' });
    expect(normalizeToolCallArgs('read', { path: 'a.txt', start_line: 5, startLine: null }))
      .toEqual({ path: 'a.txt' });
  });
});
