import { ApprovalLevel } from './types';
import type { ToolSpec, ToolInputProperty } from './tools';

export const BROWSER_READ_TOOLS = ['browser_open', 'browser_snapshot', 'browser_text',
  'browser_scroll', 'browser_screenshot', 'browser_close', 'browser_wait'] as const;
export const BROWSER_INTERACTIONS = ['browser_click', 'browser_type', 'browser_select', 'browser_handover'] as const;
export const A9_BROWSER_TOOLS = [...BROWSER_READ_TOOLS, ...BROWSER_INTERACTIONS] as const;

export interface A9PendingHandover {
  schemaVersion: 1;
  handoverId: string;
  callId: string;
  turnId: string;
  reason: string;
  /** Live card only. Never stored in the pending or resolved event. */
  message?: string;
}

export function browserProjection(name: string, args: Record<string, unknown>) {
  if (name === 'browser_open') return {};
  if (name !== 'browser_type') return args;
  const { snapshot, ref, clear, submit } = args;
  return { snapshot, ref, clear, submit, text: '[已隐藏]' };
}

/** Only host facts belong in the ledger, never the page or an input value. */
export function browserReceipt(value: Record<string, any>, failed = false) {
  const ok = !failed && value.ok !== false && !value.error;
  const status = value.status;
  const code = value.error?.code ?? value.code ?? status;
  const mode = value.mode === 'append' || value.mode === 'replace' ? value.mode : undefined;
  const hadExistingValue = mode && typeof value.hadExistingValue === 'boolean' ? value.hadExistingValue : undefined;
  return { ok,
    ...(Number.isSafeInteger(value.navEpoch) ? { navEpoch: value.navEpoch } : {}),
    ...(['ok', 'ready', 'timeout', 'cancelled', 'not_matched', 'failed', 'stale_handle', 'STALE_HANDLE', 'navigated'].includes(status)
      ? { status } : {}),
    ...(typeof code === 'string' && /^A9_BROWSER_[A-Z_]+$/.test(code) ? { error: { code } } : {}),
    ...(mode ? { mode, hadExistingValue } : {}),
    ...(ok && value.matched === true && mode === 'append' && hadExistingValue
      ? { nextStep: '已追加输入。如需覆盖已有内容，请传 clear:true。' } : {}),
  };
}

export type BrowserTool = typeof A9_BROWSER_TOOLS[number];
export function isBrowserTool(name: string): name is BrowserTool {
  return A9_BROWSER_TOOLS.some(tool => name === tool);
}

/** PNG bytes stay out of the serializable observation and the event ledger. */
export interface A9BrowserPort {
  /** In-memory, owner-scoped projection. Never serialized into tool observations. */
  redact?(text: string): string;
  /** Inspect the signed target without focusing it. Remember the proposed text only if protected. */
  prepareType?(args: Record<string, unknown>, signal?: AbortSignal): Promise<boolean>;
  execute(name: BrowserTool, args: Record<string, unknown>, signal?: AbortSignal):
    Promise<{ payload: Record<string, unknown>; png?: Buffer; redact?: (text: string) => string }>;
}

function spec(name: BrowserTool, description: string, properties: Record<string, ToolInputProperty>,
  required: string[] = []): ToolSpec {
  const write = BROWSER_INTERACTIONS.some(tool => tool === name);
  return { name, description, schemaVersion: '2.0', capability: write ? 'browser.interact' : 'browser.read',
    approvalLevel: write ? ApprovalLevel.FULL_ACCESS : ApprovalLevel.READ_ONLY,
    inputSchema: { properties, required, additionalProperties: false } };
}

export function browserToolSpecs(interactive = false): ToolSpec[] {
  const snapshot: ToolInputProperty = { type: 'string', description: '当前快照 s_*', maxLength: 64 };
  const ref: ToolInputProperty = { type: 'string', description: '快照节点 r_*', maxLength: 64 };
  const page: Record<string, ToolInputProperty> = {
    frame: { type: 'string', description: '帧 f_*，默认主帧', maxLength: 64 },
    cursor: { type: 'string', description: '上一页返回的 c_*，续读同一结果', maxLength: 64 },
    limit: { type: 'number', description: '单页正文上限（UTF-16 码元）', minimum: 128, maximum: 8192 },
  };
  return [
    spec('browser_open', '打开或刷新 HTTP(S) 页面，复用登录态。随后获取快照。', {
      url: { type: 'string', description: '完整 HTTP 或 HTTPS 地址' },
    }, ['url']),
    spec('browser_snapshot', '读取主帧结构、节点和帧列表。切换子帧只传 {"frame":"f_..."}，不要传 snapshot。' +
      '切帧或导航后使用新快照的 snapshot 和 ref。遇到 A9_BROWSER_STALE_HANDLE 时重取快照，' +
      '遇到 A9_BROWSER_OPEN_REQUIRED 时先调用 browser_open。', page),
    spec('browser_text', '按段读取正文。必须传最新 snapshot，读取子帧全文时还要传该快照的 frame。' +
      'A9_BROWSER_SENSITIVE_SCAN_LIMIT 表示已拒绝返回正文，请改由用户查看。', { snapshot, ref, ...page }, ['snapshot']),
    spec('browser_scroll', '滚动视口或指定容器，随后重新获取快照。', { snapshot, ref,
      direction: { type: 'string', description: '纵向方向', enum: ['up', 'down'] },
      pixels: { type: 'number', description: '滚动 CSS 像素，默认 600', minimum: 1, maximum: 10000 },
    }, ['snapshot', 'direction']),
    spec('browser_screenshot', '仅用于视觉核对，依赖模型支持图片输入。读取文本、查找按钮或确认表单值优先用 ' +
      'browser_snapshot / browser_text。遇到阻塞时避免重复截图。', { snapshot }, ['snapshot']),
    spec('browser_close', '关闭浏览器，保留登录态。', {}),
    spec('browser_wait', '等待稳定、导航、可见或消失。后两者必须带 snapshot 和 ref。', {
      until: { type: 'string', description: '等待条件', enum: ['stable', 'navigation', 'visible', 'gone'] },
      timeoutMs: { type: 'number', description: '超时毫秒，默认 4000', minimum: 1, maximum: 10000 }, snapshot, ref,
    }, ['until']),
    ...(interactive ? [
      spec('browser_click', '单击目标一次，随后重新获取快照。', { snapshot, ref }, ['snapshot', 'ref']),
      spec('browser_type', '聚焦并输入。clear 默认 false，追加内容。重新填写或替换已有内容时务必传 clear:true。' +
        '遇到 A9_BROWSER_NOT_EDITABLE 时核对可编辑控件的 ref。登录与验证优先交给用户。', { snapshot, ref,
        text: { type: 'string', description: '输入内容', maxLength: 16384 },
        clear: { type: 'boolean', description: 'false 追加，true 替换', default: false },
        submit: { type: 'boolean', description: '按回车提交', default: false },
      }, ['snapshot', 'ref', 'text']),
      spec('browser_select', '选择原生单选框的一项。若目标不匹配，核对最新快照的控件 ref 和选项 option。', { snapshot, ref,
        option: { type: 'string', description: '该节点的选项引用 o_*', maxLength: 64 },
      }, ['snapshot', 'ref', 'option']),
      spec('browser_handover', '暂停并请用户操作当前页面。用户点击「继续」后，原调用随即返回最新快照。' +
        '用其中的 snapshot 和 ref 直接读取或操作，无需立即调用 browser_snapshot。', {
        reason: { type: 'string', description: '接管原因', enum: ['login', 'qr', 'sso', 'captcha', 'manual'] },
        message: { type: 'string', description: '操作提示，不包含凭据', maxLength: 300 },
      }, ['reason']),
    ] : []),
  ];
}
