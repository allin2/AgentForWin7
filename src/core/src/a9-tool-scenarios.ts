import { A9_BROWSER_TOOLS } from './a9-browser-tools';
import { ToolSpec } from './tools';
import { ApprovalLevel } from './types';

export const A9_TOOL_SCENARIOS = {
  general: ['list', 'read', 'search', 'workspace_scan_metadata', 'office_workflow_help',
    'document_read', 'update_plan', 'ask_user', 'write', 'edit', 'shell'],
  development: ['list', 'read', 'search', 'workspace_scan_metadata', 'update_plan',
    'ask_user', 'write', 'edit', 'shell', 'read_process_output'],
  office: ['workspace_scan_metadata', 'office_workflow_help', 'document_read', 'document_write_copy',
    'document_extract', 'document_diff', 'document_search',
    'read', 'write', 'update_plan', 'ask_user', 'mail_source_read', 'batch_organize_plan'],
  // A9-81: knowledge retrieval, document reading, planning, questions and approved memory capture.
  knowledge: ['knowledge_search', 'knowledge_status', 'knowledge_sync', 'office_workflow_help', 'document_extract',
    'read', 'update_plan', 'ask_user', 'knowledge_memory_save', 'knowledge_memory_supersede'],
  // H-02: dedicated browser scenario preserving same-turn file/coding tool linkage.
  browser: [...A9_BROWSER_TOOLS, 'list', 'read', 'search', 'write', 'edit', 'shell', 'update_plan', 'ask_user'],
} as const;

export type A9ToolScenario = keyof typeof A9_TOOL_SCENARIOS;

export const catalogEnableTool: ToolSpec = {
  schemaVersion: '2.0',
  name: 'tool_catalog_enable',
  description: '单独调用。省略 name 列出本轮可展开的工具名。指定 name 后，从下一模型步骤起显示一个额外工具，替换上一次展开。展开不授予权限或批准。',
  approvalLevel: ApprovalLevel.READ_ONLY,
  capability: 'workspace.read',
  inputSchema: {
    properties: { name: { type: 'string', description: '要展开的准确工具名。', maxLength: 64 } },
    required: [],
    additionalProperties: false,
  },
};
