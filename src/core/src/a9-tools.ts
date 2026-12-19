/**
 * @module a9-tools
 * @description A9 Trusted Agent Runtime 工具规格与目录生成
 * @remarks 依据 PRD §3 A9-T01 / ADR-0089 定义统一的简短、稳定工具面
 */

import { browserToolSpecs, A9BrowserPort } from './a9-browser-tools';
import { ApprovalLevel, PermissionMode } from './types';
import { ToolRegistry, ToolSpec } from './tools';

/**
 * 生成 A9 核心工具规格列表
 * @param mode 权限模式（默认 FULL_ACCESS）
 */
export function a9ToolSpecs(mode: PermissionMode = PermissionMode.FULL_ACCESS, options: { browser?: A9BrowserPort; images?: boolean; office?: boolean; python?: boolean } = {}): ToolSpec[] {
  const writeLevel = mode === PermissionMode.FULL_ACCESS
    ? ApprovalLevel.FULL_ACCESS
    : mode === PermissionMode.REVIEW
      ? ApprovalLevel.REVIEW
      : ApprovalLevel.READ_ONLY;

  const readOnlyTools: ToolSpec[] = [
    {
      schemaVersion: '2.0',
      name: 'list',
      description: '列出目录内容，支持递归或单层扫描、条目上限与输出预算控制。',
      approvalLevel: ApprovalLevel.READ_ONLY,
      capability: 'workspace.list',
      inputSchema: {
        properties: {
          path: {
            type: 'string',
            description: '目录路径，留空或 "." 表示当前工作区根目录。',
            default: '',
          },
          recursive: {
            type: 'boolean',
            description: '是否递归列出子目录（默认 false）。',
            default: false,
          },
          maxEntries: {
            type: 'number',
            description: '最大返回条目数。',
            default: 500,
            minimum: 1,
            maximum: 2000,
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'read',
      description: '读取文本文件内容（带行号、范围、编码探测）或识别二进制文件元数据。',
      approvalLevel: ApprovalLevel.READ_ONLY,
      capability: 'workspace.read',
      inputSchema: {
        properties: {
          path: {
            type: 'string',
            description: '文件路径（相对工作区或绝对路径）。',
          },
          startLine: {
            type: 'number',
            description: '起始行号（正整数，从 1 开始）。',
            default: 1,
            minimum: 1,
          },
          maxLines: {
            type: 'number',
            description: '最大行数（正整数）；预览最多 128 KiB，长行截断会标记。',
            default: 200,
            minimum: 1,
            maximum: 2000,
          },
          encoding: {
            type: 'string',
            description: '省略则自动探测 BOM/UTF-8/GBK；无 BOM 的 UTF-16LE 须显式指定；binary 仅返回元数据。',
            enum: ['utf-8', 'gbk', 'utf-16le', 'binary'],
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'search',
      description: '按字面量或正则表达式搜索文本内容或按名称匹配文件。',
      approvalLevel: ApprovalLevel.READ_ONLY,
      capability: 'workspace.search',
      inputSchema: {
        properties: {
          pattern: {
            type: 'string',
            description: '搜索关键词或正则表达式。',
          },
          path: {
            type: 'string',
            description: '搜索起始目录（相对工作区或留空表示根目录）。',
            default: '',
          },
          isRegex: {
            type: 'boolean',
            description: '是否按正则表达式匹配（默认 false）。',
            default: false,
          },
          maxMatches: {
            type: 'number',
            description: '最大匹配数量。',
            default: 200,
            minimum: 1,
            maximum: 1000,
          },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'update_plan',
      description: '更新当前任务的可见多步骤计划。',
      approvalLevel: ApprovalLevel.READ_ONLY,
      capability: 'agent_control.update_plan',
      inputSchema: {
        properties: {
          plan: {
            type: 'string',
            description: '最新多步骤计划文本（Markdown 格式列表）。',
          },
          explanation: {
            type: 'string',
            description: '计划变更原因或当前进展简要说明。',
            default: '',
          },
        },
        required: ['plan'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'ask_user',
      description: '向用户提一个问题并暂停本轮，回答后重新规划。回答只补充信息，不批准文件、命令、Git 或网络操作。',
      approvalLevel: ApprovalLevel.READ_ONLY,
      capability: 'agent_control.ask_user',
      inputSchema: {
        properties: {
          prompt: {
            type: 'string',
            description: '要展示给用户的问题。',
            maxLength: 2000,
          },
          options: {
            type: 'string[]',
            description: '可选回答项；用户仍可自由填写。',
            items: 'string',
            maxItems: 6,
            maxLength: 200,
          },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
    },
  ];

  readOnlyTools.push({
    schemaVersion: '2.0', name: 'read_process_output', description: '读取当前工作区及对话的托管后台输出。游标可重读；过期必须重新取得 oldestCursor。',
    approvalLevel: ApprovalLevel.READ_ONLY, capability: 'workspace.read',
    inputSchema: { properties: { handleId: { type: 'string', description: '产品返回的进程句柄。' }, cursor: { type: 'string', description: '上次返回的不透明游标。' },
      maxBytes: { type: 'number', description: '安全文本 UTF-8 字节预算。', default: 8192, minimum: 1, maximum: 16384 } }, required: ['handleId'], additionalProperties: false },
  });

  if (options.images) readOnlyTools.push({
    schemaVersion: '2.0', name: 'read_image',
    description: '读取工作区内 PNG/JPEG 供当前已启用图片输入的模型查看。单图最多 2 MiB/400 万像素，必要时缩至最长边 1280；每次请求最多 2 张，每轮最多 4 次。',
    approvalLevel: ApprovalLevel.READ_ONLY, capability: 'workspace.read',
    inputSchema: { properties: { path: { type: 'string', description: '工作区内 PNG/JPEG 图片路径。' } },
      required: ['path'], additionalProperties: false },
  });

  if (options.office) {
    for (const name of ['document_inspect', 'document_read']) readOnlyTools.push({
      schemaVersion: '2.0', name,
      description: name === 'document_inspect' ? '检查 DOCX/XLSX 内容能力、单元数、保真限制与修改支持。PDF 和旧二进制格式不支持。' :
        '分页读取 DOCX 段落/标题/表格行或 XLSX 单元格；公式和缓存值分开，不重算。使用 nextStart 续读。',
      approvalLevel: ApprovalLevel.READ_ONLY, capability: 'workspace.read',
      inputSchema: { properties: { path: { type: 'string', description: '工作区内 .docx 或 .xlsx 文件。', maxLength: 4096 },
        ...(name === 'document_read' ? { start: { type: 'number' as const, description: '零起始单元位置。', minimum: 0, default: 0 },
          limit: { type: 'number' as const, description: '单次最多单元数。', minimum: 1, maximum: 200, default: 50 } } : {}) },
      required: ['path'], additionalProperties: false },
    });
    if (mode === PermissionMode.FULL_ACCESS) readOnlyTools.push({
      schemaVersion: '2.0', name: 'document_write_copy', approvalLevel: writeLevel, capability: 'workspace.write',
      description: '创建新 DOCX/XLSX 副本，拒绝覆盖。content 为 JSON：DOCX {schemaVersion:1,format:"docx",blocks:[{type:"paragraph",text}|{type:"heading",level,text}|{type:"table",rows:[[string]]}]}，单元格只接受字符串，数字也写成字符串，如 "17"；XLSX {schemaVersion:1,format:"xlsx",sheets:[{name,rows:[[string|number|boolean|null]]}]}。修改本模块生成的文档须给 sourcePath 与 document_read/inspect 返回的 sha256，并提供完整内容；不保证原版式。',
      inputSchema: { properties: {
        path: { type: 'string', description: '工作区内尚不存在的输出路径，父目录须存在。', maxLength: 4096 },
        content: { type: 'string', description: '结构化 JSON 内容，格式见工具说明。', maxLength: 262144 },
        sourcePath: { type: 'string', description: '可选原件路径，仅允许本模块生成的受支持子集。', maxLength: 4096 },
        sourceSha256: { type: 'string', description: '原件的 SHA-256；与 sourcePath 一起提供。', maxLength: 64 },
      }, required: ['path', 'content'], additionalProperties: false },
    });
  }
  if (options.browser && mode !== PermissionMode.REVIEW) readOnlyTools.push(...browserToolSpecs(mode === PermissionMode.FULL_ACCESS));
  if (mode === PermissionMode.READ_ONLY) {
    return readOnlyTools;
  }

  const mutatingTools: ToolSpec[] = [
    {
      schemaVersion: '2.0',
      name: 'write',
      description: '创建新文件或完整覆写已有文件内容，保持编码与换行。',
      approvalLevel: writeLevel,
      capability: 'workspace.write',
      inputSchema: {
        properties: {
          path: {
            type: 'string',
            description: '目标文件路径。',
          },
          content: {
            type: 'string',
            description: '完整文件内容。',
          },
          encoding: {
            type: 'string',
            description: '文件编码（utf-8, gbk, utf-16le，默认 utf-8）。',
            enum: ['utf-8', 'gbk', 'utf-16le'],
            default: 'utf-8',
          },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'edit',
      description: '精确替换文件中的特定文本块或锚点，生成清晰 Diff 并建立 checkpoint。',
      approvalLevel: writeLevel,
      capability: 'workspace.edit',
      inputSchema: {
        properties: {
          path: {
            type: 'string',
            description: '目标文件路径。',
          },
          oldText: {
            type: 'string',
            description: '待替换的原始文本（必须在文件中唯一存在）。',
          },
          newText: {
            type: 'string',
            description: '替换后的新文本。',
          },
        },
        required: ['path', 'oldText', 'newText'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'copy',
      description: '复制文件或目录到目标路径。',
      approvalLevel: writeLevel,
      capability: 'workspace.manage',
      inputSchema: {
        properties: {
          source: {
            type: 'string',
            description: '源文件或目录路径。',
          },
          destination: {
            type: 'string',
            description: '目标文件或目录路径。',
          },
          overwrite: {
            type: 'boolean',
            description: '目标已存在时是否覆盖（默认 false）。',
            default: false,
          },
        },
        required: ['source', 'destination'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'move',
      description: '移动或重命名文件或目录。',
      approvalLevel: writeLevel,
      capability: 'workspace.manage',
      inputSchema: {
        properties: {
          source: {
            type: 'string',
            description: '源文件或目录路径。',
          },
          destination: {
            type: 'string',
            description: '目标文件或目录路径。',
          },
          overwrite: {
            type: 'boolean',
            description: '目标已存在时是否覆盖（默认 false）。',
            default: false,
          },
        },
        required: ['source', 'destination'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'delete',
      description: '删除文件或目录（默认移至恢复区/回收站，设置 permanent 为 true 时彻底删除）。',
      approvalLevel: writeLevel,
      capability: 'workspace.manage',
      inputSchema: {
        properties: {
          path: {
            type: 'string',
            description: '待删除的文件或目录路径。',
          },
          recursive: {
            type: 'boolean',
            description: '是否递归删除非空目录（默认 false）。',
            default: false,
          },
          permanent: {
            type: 'boolean',
            description: '是否永久删除而不放入恢复区（默认 false；永久删除将触发确认）。',
            default: false,
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      schemaVersion: '2.0',
      name: 'shell',
      description: '通过当前批准的命令行执行命令、脚本、测试或构建。先查看本轮环境说明。',
      approvalLevel: writeLevel,
      capability: 'shell.exec',
      inputSchema: {
        properties: {
          command: {
            type: 'string',
            description: '完整命令字符串（支持管道、重定向、参数与多行脚本）。',
          },
          cwd: {
            type: 'string',
            description: '执行工作目录（留空表示当前工作区根目录）。',
            default: '',
          },
          timeoutMs: {
            type: 'number',
            description: '可选命令软超时（毫秒）。',
            minimum: 1000,
            maximum: 3600000,
          },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  ];

  mutatingTools.push({
    schemaVersion: '2.0', name: 'start_process', description: '通过批准的 Shell 启动托管后台进程，最多三个；不提供任意 PID 操作。后台启动和输出不构成验证成功。',
    approvalLevel: writeLevel, capability: 'shell.exec',
    inputSchema: { properties: { command: { type: 'string', description: '完整非空命令。' }, cwd: { type: 'string', description: '工作目录，省略为当前工作区。', default: '' } }, required: ['command'], additionalProperties: false },
  }, {
    schemaVersion: '2.0', name: 'stop_process', description: '停止当前工作区及对话的托管进程，必须取得实际清理证明。',
    approvalLevel: writeLevel, capability: 'shell.exec',
    inputSchema: { properties: { handleId: { type: 'string', description: '产品返回的进程句柄。' } }, required: ['handleId'], additionalProperties: false },
  });
  if (mode === PermissionMode.FULL_ACCESS && options.python) mutatingTools.push({
    schemaVersion: '2.0', name: 'run_python', capability: 'shell.exec', approvalLevel: ApprovalLevel.FULL_ACCESS,
    description: '批准准确脚本后，用随包 CPython 3.8.10 短命执行一次。UTF-8 输出，无交互输入，以当前用户权限运行。',
    inputSchema: { properties: {
      script: { type: 'string', description: '完整 UTF-8 Python 源码。', maxLength: 32768 },
      cwd: { type: 'string', description: '工作目录，省略为工作区根目录。', default: '' },
      timeoutMs: { type: 'number', description: '可选终止期限（毫秒）。', minimum: 1000, maximum: 3600000 },
    }, required: ['script'], additionalProperties: false },
  });
  return [...readOnlyTools, ...mutatingTools];
}

/**
 * 注册 A9 工具规格到 ToolRegistry
 */
export function registerA9Tools(registry: ToolRegistry, mode: PermissionMode = PermissionMode.FULL_ACCESS): void {
  for (const spec of a9ToolSpecs(mode)) {
    registry.register(spec);
  }
}

/**
 * 已知参数别名（snake_case → 规范 camelCase）。别名只做名称级映射，
 * `timeout_seconds` 额外换算为毫秒；映射后仍未知字段由 ToolRegistry 按
 * additionalProperties:false 拒绝。
 */
const TOOL_ARG_ALIASES: Readonly<Record<string, Record<string, string>>> = {
  list: { max_entries: 'maxEntries' },
  read: { start_line: 'startLine', max_lines: 'maxLines' },
  search: { is_regex: 'isRegex', max_matches: 'maxMatches' },
  edit: { old_text: 'oldText', new_text: 'newText' },
  copy: { src: 'source', dest: 'destination' },
  move: { src: 'source', dest: 'destination' },
  shell: {},
  run_python: {},
  read_process_output: { handle_id: 'handleId', max_bytes: 'maxBytes' },
  stop_process: { handle_id: 'handleId' },
  document_write_copy: { source_path: 'sourcePath', source_sha256: 'sourceSha256' },
  update_plan: {},
};

const ENCODING_ALIASES: Readonly<Record<string, string>> = {
  'utf-8': 'utf-8',
  utf8: 'utf-8',
  utf_8: 'utf-8',
  'utf-16le': 'utf-16le',
  utf16le: 'utf-16le',
  utf_16le: 'utf-16le',
  gbk: 'gbk',
  binary: 'binary',
};

let cachedOptionalKeys: Map<string, ReadonlySet<string>> | undefined;

function optionalKeysForTool(toolName: string, spec?: ToolSpec): ReadonlySet<string> {
  if (spec) {
    const required = new Set(spec.inputSchema.required);
    return new Set(Object.keys(spec.inputSchema.properties).filter(key => !required.has(key)));
  }
  if (!cachedOptionalKeys) {
    cachedOptionalKeys = new Map();
    const specs = [
      ...a9ToolSpecs(PermissionMode.FULL_ACCESS, { office: true, python: true, images: true }),
      ...browserToolSpecs(true),
    ];
    for (const item of specs) {
      const required = new Set(item.inputSchema.required);
      cachedOptionalKeys.set(
        item.name,
        new Set(Object.keys(item.inputSchema.properties).filter(key => !required.has(key))),
      );
    }
  }
  return cachedOptionalKeys.get(toolName) ?? new Set();
}

/**
 * 将模型提交的工具参数按别名表、编码与可选 null 规则规范化。返回规范化后的
 * 参数副本；未经别名覆盖的未知字段保持原样，交由 ToolRegistry 的
 * additionalProperties:false 校验拒绝；必填字段的 null 保留以触发校验失败。
 */
export function normalizeToolCallArgs(
  toolName: string,
  args: Record<string, unknown>,
  spec?: ToolSpec,
): Record<string, unknown> {
  const aliases = TOOL_ARG_ALIASES[toolName];
  const optionalKeys = optionalKeysForTool(toolName, spec);
  const hasExplicitKey = (key: string) => Object.prototype.hasOwnProperty.call(args, key);
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === 'timeout_seconds' && (toolName === 'shell' || toolName === 'run_python')) {
      if (hasExplicitKey('timeoutMs')) continue;
      if (value === null && optionalKeys.has('timeoutMs')) continue;
      if (typeof value === 'number' && Number.isFinite(value)) {
        normalized.timeoutMs = value * 1000;
        continue;
      }
    }
    const mapped = aliases?.[key];
    if (mapped && hasExplicitKey(mapped)) {
      continue;
    }
    const targetKey = mapped ?? key;
    if (value === null && optionalKeys.has(targetKey)) {
      continue;
    }
    if (targetKey === 'encoding' && typeof value === 'string' && (toolName === 'read' || toolName === 'write')) {
      const canonical = ENCODING_ALIASES[value.trim().toLowerCase()];
      normalized[targetKey] = canonical ?? value;
      continue;
    }
    normalized[targetKey] = value;
  }
  return normalized;
}
