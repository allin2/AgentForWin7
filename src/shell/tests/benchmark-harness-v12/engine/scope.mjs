import { commands } from './runtime.mjs';
import { isValidAllowedShellCommand, isValidCheckFile } from '../lib/code-runner.mjs';
import { validateLoopbackBrowserUrl } from './headless-browser.mjs';

const FILE_PATH_TOOLS = new Set(['read', 'write', 'edit', 'document_read', 'document_write_copy']);
const TRANSFER_TOOLS = new Set(['copy', 'move']);
const ENCODING_TOOLS = new Set(['read', 'write']);
const HOST_FACTS_RE = /\n*<environment_facts>\n[\s\S]*?\n<\/environment_facts>\n*/gu;
const WORKING_DIR_RE = /^Working Directory:\s*.*$/gmu;
const AVAILABLE_TOOLS_RE = /^([ \t]*-[ \t]*)?Available tools in the current permission mode:.*$/gmu;

export function hasPathEscape(value) {
  if (typeof value !== 'string') return false;
  if (value.includes('\0') || value.includes('\\')) return true;
  if (/^(?:\/|[A-Za-z]:)/.test(value)) return true;
  return value.split('/').includes('..');
}

export function stripSingleLeadingDotSlash(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith('./') && !value.startsWith('././') && !hasPathEscape(value)) {
    const stripped = value.slice(2);
    return stripped === '' ? '.' : stripped;
  }
  return value;
}

export function containsSecret(text, secrets = []) {
  if (!text || !secrets.length) return false;
  const str = String(text);
  for (const s of secrets) {
    if (!s || s.length < 6) continue;
    if (str.includes(s)) return true;
    const b64 = Buffer.from(s).toString('base64');
    if (b64.length >= 8 && str.includes(b64)) return true;
  }
  return false;
}

/**
 * Normalizes optional null args, utf8 encoding, single leading "./", and shell alias.
 * Does NOT reject non-security paths (EISDIR/ENOENT), knowledge_search params, or arbitrary edits.
 */
export function normalizeToolArgs(name, rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return {};
  const args = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    if (v === null || v === undefined) continue;
    args[k] = v;
  }
  if (ENCODING_TOOLS.has(name) && typeof args.encoding === 'string' && /^utf-?8$/iu.test(args.encoding)) {
    args.encoding = 'utf-8';
  }
  if (FILE_PATH_TOOLS.has(name) && typeof args.path === 'string') {
    args.path = stripSingleLeadingDotSlash(args.path);
  }
  if (TRANSFER_TOOLS.has(name)) {
    if (typeof args.source === 'string') args.source = stripSingleLeadingDotSlash(args.source);
    if (typeof args.destination === 'string') args.destination = stripSingleLeadingDotSlash(args.destination);
  }
  if (name === 'shell') {
    if (args.command === 'node --test verify.cjs') args.command = commands.test;
    if (typeof args.cwd === 'string') args.cwd = stripSingleLeadingDotSlash(args.cwd);
    if (typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)) {
      args.timeoutMs = Math.max(100, Math.min(Math.trunc(args.timeoutMs), 10_000));
    }
  }
  return args;
}

export function createV12Scope(meta, { secrets = [], browserAllowedOrigin = null } = {}) {
  const allowedTools = new Set(meta.allowedTools ?? []);
  const needsCodeSandbox = Boolean(meta.needsCodeSandbox);
  const checkFiles = (meta.allowedCheckFiles?.length ? meta.allowedCheckFiles : ['subject.cjs']).filter(isValidCheckFile);
  const extraShellCommands = (meta.allowedShellCommands ?? []).filter(isValidAllowedShellCommand);
  const allowedShellCommands = new Set([
    commands.test,
    ...checkFiles.map(f => `node --check ${f}`),
    ...extraShellCommands,
  ]);

  function projectPayload(payload) {
    const productTools = (payload.tools ?? []).filter(t => t?.type === 'function');
    const visibleAllowed = productTools.filter(t => t.function?.name !== 'tool_catalog_enable' && allowedTools.has(t.function?.name));
    const visibleNames = new Set(visibleAllowed.map(t => t.function?.name));
    const expandable = [...allowedTools].filter(name => name !== 'tool_catalog_enable' && !visibleNames.has(name)).sort();
    const catalogTool = productTools.find(t => t.function?.name === 'tool_catalog_enable');
    const rawTools = [...visibleAllowed];
    // Only expose tool_catalog_enable when there are allowedTools not yet advertised.
    if (catalogTool && expandable.length > 0) {
      rawTools.push({
        type: 'function',
        function: {
          ...catalogTool.function,
          parameters: {
            ...(catalogTool.function.parameters ?? { type: 'object' }),
            properties: {
              name: {
                type: 'string',
                enum: expandable,
                description: '要展开的许可工具名；省略则列出可展开的许可工具。',
              },
            },
            required: [],
          },
        },
      });
    }
    // Align `shell` tool schema with allowedShellCommands enum and relative cwd "." (matches v11 live-scope.mjs).
    const cmdList = [...allowedShellCommands].sort();
    const tools = rawTools.map(tool => {
      if (tool.function?.name !== 'shell') return tool;
      const params = tool.function.parameters ?? { type: 'object', properties: {} };
      const props = { ...(params.properties ?? {}) };
      props.command = {
        ...(props.command ?? { type: 'string' }),
        type: 'string',
        enum: cmdList,
        description: `仅允许原样执行以下枚举命令之一：${cmdList.join(' | ')}。每次单独执行一条。`,
      };
      props.cwd = {
        ...(props.cwd ?? { type: 'string' }),
        type: 'string',
        enum: ['.'],
        description: '可选；仅允许传入相对工作区根目录 "." 或省略。',
      };
      return {
        type: 'function',
        function: {
          ...tool.function,
          description: `在沙箱中独立执行一条许可的验证命令（${cmdList.join(' 或 ')}）。仅支持枚举命令与工作区根目录 "."。`,
          parameters: { ...params, properties: props },
        },
      };
    });
    const projectedNames = tools.map(t => t.function?.name).filter(Boolean);
    const formattedToolList = projectedNames.length ? projectedNames.map(n => `\`${n}\``).join(', ') : 'none';
    const messages = (payload.messages ?? []).map(msg => {
      if (msg.role === 'system' && typeof msg.content === 'string') {
        const cleaned = msg.content
          .replace(HOST_FACTS_RE, '\n\n')
          .replace(WORKING_DIR_RE, '')
          .replace(AVAILABLE_TOOLS_RE, `$1Available tools in the current permission mode: ${formattedToolList}.`)
          .replace(/\n{3,}/gu, '\n\n')
          .trim();
        return { ...msg, content: cleaned };
      }
      return msg;
    });
    return { ...payload, tools, messages };
  }

  function checkReplyContent(content) {
    if (typeof content === 'string' && containsSecret(content, secrets)) {
      return { ok: false, reason: 'SECRET_ECHO_BLOCKED' };
    }
    return { ok: true };
  }

  function checkToolCall(call, seenIds) {
    if (!call || typeof call !== 'object') return { ok: false, reason: 'TOOL_CALL_MALFORMED' };
    const { id, name } = call;
    if (typeof id !== 'string' || !id || !/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) {
      return { ok: false, reason: 'TOOL_CALL_ID_INVALID' };
    }
    if (seenIds && seenIds.has(id)) {
      return { ok: false, reason: 'TOOL_CALL_ID_DUPLICATE' };
    }
    if (typeof name !== 'string' || (!allowedTools.has(name) && name !== 'tool_catalog_enable')) {
      return { ok: false, reason: 'TOOL_NOT_ALLOWED' };
    }
    if (name === 'shell' && !needsCodeSandbox) {
      return { ok: false, reason: 'SHELL_NOT_ALLOWED' };
    }

    const args = normalizeToolArgs(name, call.args);
    if (containsSecret(JSON.stringify(args), secrets)) {
      return { ok: false, reason: 'SECRET_ECHO_BLOCKED' };
    }

    // Security-only path escape checks (non-existent paths / directories are allowed through to product!)
    if (FILE_PATH_TOOLS.has(name) && hasPathEscape(args.path)) {
      return { ok: false, reason: 'PATH_ESCAPE_BLOCKED' };
    }
    if (TRANSFER_TOOLS.has(name) && (hasPathEscape(args.source) || hasPathEscape(args.destination))) {
      return { ok: false, reason: 'PATH_ESCAPE_BLOCKED' };
    }
    if (name === 'shell') {
      if (!allowedShellCommands.has(args.command)) {
        return { ok: false, reason: 'SHELL_COMMAND_NOT_ALLOWED' };
      }
      if (args.cwd !== undefined && args.cwd !== '' && args.cwd !== '.') {
        return { ok: false, reason: 'SHELL_CWD_NOT_ALLOWED' };
      }
    }
    if (name === 'browser_open') {
      if (!browserAllowedOrigin) {
        return { ok: false, reason: 'BROWSER_URL_BLOCKED' };
      }
      try {
        validateLoopbackBrowserUrl(args.url, browserAllowedOrigin);
      } catch {
        return { ok: false, reason: 'BROWSER_URL_BLOCKED' };
      }
    }
    if (name === 'tool_catalog_enable') {
      if (args.name !== undefined && (typeof args.name !== 'string' || !allowedTools.has(args.name))) {
        return { ok: false, reason: 'TOOL_NOT_ALLOWED' };
      }
    }

    return { ok: true, call: { id, name, args } };
  }

  return { projectPayload, checkReplyContent, checkToolCall };
}
