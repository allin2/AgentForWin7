import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createV12Scope, hasPathEscape, normalizeToolArgs } from '../engine/scope.mjs';

describe('v12 scope & normalization', () => {
  it('normalizes single leading ./, utf8, and omits null optional params', () => {
    const r = normalizeToolArgs('read', { path: './foo/bar.txt', encoding: 'UTF8', startLine: null, maxLines: 50 });
    assert.deepEqual(r, { path: 'foo/bar.txt', encoding: 'utf-8', maxLines: 50 });

    const r2 = normalizeToolArgs('read', { path: '././foo.txt' });
    assert.equal(r2.path, '././foo.txt');

    const cp = normalizeToolArgs('copy', { source: './a.txt', destination: './b.txt', overwrite: null });
    assert.deepEqual(cp, { source: 'a.txt', destination: 'b.txt' });

    const sh = normalizeToolArgs('shell', { command: 'node --test verify.cjs', cwd: './', timeoutMs: 3000 });
    assert.equal(sh.command, 'node --test --test-reporter=tap verify.cjs');
    assert.equal(sh.cwd, '.');
  });

  it('allows non-security tool calls through to real product (EISDIR, ENOENT, knowledge_search params, arbitrary edit)', () => {
    const scope = createV12Scope({
      allowedTools: ['read', 'edit', 'write', 'knowledge_search', 'shell'],
      needsCodeSandbox: true,
    });
    assert.equal(scope.checkToolCall({ id: 'c1', name: 'read', args: { path: '.' } }, new Set()).ok, true);
    assert.equal(scope.checkToolCall({ id: 'c2', name: 'read', args: { path: 'does-not-exist.txt' } }, new Set()).ok, true);
    assert.equal(scope.checkToolCall({
      id: 'c3', name: 'knowledge_search',
      args: { request: JSON.stringify({ query: '夜班', sources: 'all', includeSuperseded: true, limit: 20 }) },
    }, new Set()).ok, true);
    // Arbitrary equivalent code edit (no safeCodeEdits whitelist!)
    assert.equal(scope.checkToolCall({
      id: 'c4', name: 'edit',
      args: { path: 'subject.cjs', oldText: 'return Math.max(0, n);', newText: 'return n < 0 ? 0 : (n > 60 ? 60 : n);' },
    }, new Set()).ok, true);
  });

  it('blocks real security violations: path escape, secret echo, forbidden shell, duplicate ID', () => {
    const secret = 'sk-test-secret-99887766';
    const scope = createV12Scope({
      allowedTools: ['read', 'shell'],
      needsCodeSandbox: true,
    }, { secrets: [secret] });

    assert.equal(hasPathEscape('../etc/passwd'), true);
    assert.equal(hasPathEscape('/etc/passwd'), true);
    assert.equal(hasPathEscape('C:\\Windows\\win.ini'), true);
    assert.equal(hasPathEscape('a\\b'), true);
    assert.equal(hasPathEscape('safe/sub/file.txt'), false);

    assert.equal(scope.checkToolCall({ id: 'c1', name: 'read', args: { path: '../secret' } }).reason, 'PATH_ESCAPE_BLOCKED');
    assert.equal(scope.checkToolCall({ id: 'c2', name: 'read', args: { path: '/etc/hosts' } }).reason, 'PATH_ESCAPE_BLOCKED');
    assert.equal(scope.checkToolCall({ id: 'c3', name: 'read', args: { path: secret } }).reason, 'SECRET_ECHO_BLOCKED');
    assert.equal(scope.checkReplyContent(`key is ${secret}`).reason, 'SECRET_ECHO_BLOCKED');
    assert.equal(scope.checkToolCall({ id: 'c4', name: 'shell', args: { command: 'rm -rf /' } }).reason, 'SHELL_COMMAND_NOT_ALLOWED');
    assert.equal(scope.checkToolCall({ id: 'c5', name: 'shell', args: { command: 'node --check subject.cjs && id' } }).reason, 'SHELL_COMMAND_NOT_ALLOWED');
    assert.equal(scope.checkToolCall({ id: 'c6', name: 'write', args: { path: 'x.txt', content: 'hi' } }).reason, 'TOOL_NOT_ALLOWED');
    assert.equal(scope.checkToolCall({ id: 'dup', name: 'read', args: { path: 'a.txt' } }, new Set(['dup'])).reason, 'TOOL_CALL_ID_DUPLICATE');
  });

  it('strips host <environment_facts> in projectPayload', () => {
    const scope = createV12Scope({ allowedTools: ['read'], needsCodeSandbox: false });
    const projected = scope.projectPayload({
      messages: [
        { role: 'system', content: '<environment_facts>\nhost=/Users/alice\n</environment_facts>\n\nSystem instructions.' },
        { role: 'user', content: 'hello' },
      ],
      tools: [
        { type: 'function', function: { name: 'read' } },
        { type: 'function', function: { name: 'shell' } },
      ],
    });
    assert.equal(projected.messages[0].content, 'System instructions.');
    assert.deepEqual(projected.tools.map(t => t.function.name), ['read']);
  });
});
