'use strict';

/**
 * A9-83 / ADR-0407 输入框附件：宿主暂存、落入工作区与正文清单。
 *
 * - Renderer 只交来用户给它的文件内容；系统对话框返回的路径由宿主读取。宿主从不按 Renderer 给的路径读文件。
 * - 暂存放在 A9 数据目录下，发送时才复制进 `<工作区>/附件/<YYYY-MM-DD>/`，不覆盖已有文件。
 * - 正文清单是固定格式的尾段，随请求正文保存；界面按同一格式解析（见 a9-workbench.js）。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const MAX_STAGED_ATTACHMENTS = 100;
const MAX_NAME_CHARS = 120;
const ATTACHMENT_DIR = '附件';
const NOTE_HEADER = '[附件] 以下文件已保存到工作区，需要时用读取工具打开：';
const BLOCKED_EXTENSIONS = new Set(['.exe', '.dll', '.msi', '.msp', '.scr', '.com', '.cpl', '.lnk', '.pif', '.sys', '.ocx', '.drv']);
const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const KIND_EXTENSIONS = Object.freeze({
  image: ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'],
  table: ['.xlsx', '.xls', '.xlsm', '.csv', '.et'],
  document: ['.docx', '.doc', '.wps', '.rtf', '.txt', '.md', '.odt'],
  pdf: ['.pdf'],
  slides: ['.pptx', '.ppt', '.dps'],
  archive: ['.zip', '.7z', '.rar', '.tar', '.gz'],
  code: ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.h', '.cpp', '.cs', '.go', '.rs', '.rb', '.php',
    '.sh', '.bat', '.cmd', '.ps1', '.sql', '.json', '.xml', '.yml', '.yaml', '.toml', '.ini', '.html', '.css', '.vue', '.log'],
});
const KIND_LABELS = Object.freeze({
  image: '图片', table: '表格', document: '文档', pdf: 'PDF', slides: '演示文稿', archive: '压缩包', code: '代码', file: '文件',
});
// 模型只能读工作区里的 PNG/JPEG（ADR-0301）；其余图片格式按普通文件交给 Agent。
const MODEL_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg']);

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

/** 只保留文件名本身：去掉目录、控制字符与 Windows 不允许的字符，避开设备名，长度不超过 120 个字符。 */
function sanitizeAttachmentName(raw) {
  let name = String(raw == null ? '' : raw).split(/[\\/]/).pop() || '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[<>:"|?*]/g, '_').trim().replace(/[. ]+$/, '');
  if (!name || name === '.' || name === '..') throw fail('A9_ATTACHMENT_NAME_INVALID', '文件名无效。');
  if (RESERVED_NAMES.test(name)) name = `_${name}`;
  const chars = Array.from(name);
  if (chars.length > MAX_NAME_CHARS) {
    const ext = path.extname(name);
    const keep = ext && Array.from(ext).length <= 16 ? ext : '';
    name = chars.slice(0, MAX_NAME_CHARS - Array.from(keep).length).join('').replace(/[. ]+$/, '') + keep;
  }
  return name;
}

function attachmentKind(name) {
  const ext = path.extname(String(name)).toLowerCase();
  for (const [kind, extensions] of Object.entries(KIND_EXTENSIONS)) {
    if (extensions.includes(ext)) return kind;
  }
  return 'file';
}

function checkAttachmentName(name) {
  if (BLOCKED_EXTENSIONS.has(path.extname(name).toLowerCase())) {
    throw fail('A9_ATTACHMENT_TYPE_BLOCKED', '可执行程序、安装包和快捷方式不能作为附件。');
  }
}

function checkAttachmentSize(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw fail('A9_ATTACHMENT_EMPTY', '文件是空的。');
  if (bytes > MAX_ATTACHMENT_BYTES) throw fail('A9_ATTACHMENT_TOO_LARGE', '单个附件不能超过 20 MB。');
}

function formatAttachmentBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function publicView(entry) {
  return { id: entry.id, name: entry.name, bytes: entry.bytes, kind: entry.kind };
}

/**
 * 暂存区：添加时写入 `<stagingRoot>/<随机 id>/<文件名>`，记下添加时的工作区；
 * 发送时由 take 取出、materialize 复制进工作区后 release 删除。启动时 reset 清空。
 */
function createAttachmentStore(options) {
  const stagingRoot = options && options.stagingRoot;
  if (typeof stagingRoot !== 'string' || !path.isAbsolute(stagingRoot)) throw fail('A9_ATTACHMENT_STORE_INVALID');
  const entries = new Map();

  function reset() {
    entries.clear();
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }

  function admit(rawName, workspaceId) {
    if (typeof workspaceId !== 'string' || !workspaceId) throw fail('A9_SCOPE_REQUIRED');
    if (entries.size >= MAX_STAGED_ATTACHMENTS) throw fail('A9_ATTACHMENT_STAGING_FULL', '待发送的附件太多，请先发送或移除一些。');
    const name = sanitizeAttachmentName(rawName);
    checkAttachmentName(name);
    const id = crypto.randomBytes(16).toString('hex');
    const dir = path.join(stagingRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    return { id, name, dir, file: path.join(dir, name), workspaceId };
  }

  function record(slot, bytes) {
    const entry = { id: slot.id, name: slot.name, bytes, kind: attachmentKind(slot.name), file: slot.file, workspaceId: slot.workspaceId };
    entries.set(entry.id, entry);
    return publicView(entry);
  }

  /** 系统文件对话框返回的路径：只接受普通文件（不跟随链接），复制后按副本复核大小。 */
  function stagePath(sourcePath, workspaceId) {
    if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath)) throw fail('A9_ATTACHMENT_NOT_FILE', '只能添加文件。');
    const stat = fs.lstatSync(sourcePath);
    if (!stat.isFile()) throw fail('A9_ATTACHMENT_NOT_FILE', '只能添加文件，不能添加文件夹或链接。');
    checkAttachmentSize(stat.size);
    const slot = admit(path.basename(sourcePath), workspaceId);
    try {
      fs.copyFileSync(sourcePath, slot.file, fs.constants.COPYFILE_EXCL);
      const copied = fs.statSync(slot.file).size;
      checkAttachmentSize(copied);
      return record(slot, copied);
    } catch (error) {
      fs.rmSync(slot.dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** 粘贴或拖入：Renderer 交来的内容（不含本机路径）。 */
  function stageBytes(rawName, data, workspaceId) {
    if (!ArrayBuffer.isView(data)) throw fail('A9_PAYLOAD_INVALID');
    checkAttachmentSize(data.byteLength);
    const slot = admit(rawName, workspaceId);
    try {
      fs.writeFileSync(slot.file, Buffer.from(data.buffer, data.byteOffset, data.byteLength), { flag: 'wx' });
      return record(slot, data.byteLength);
    } catch (error) {
      fs.rmSync(slot.dir, { recursive: true, force: true });
      throw error;
    }
  }

  function discard(id) {
    const entry = entries.get(id);
    if (!entry) return false;
    fs.rmSync(path.dirname(entry.file), { recursive: true, force: true });
    entries.delete(id);
    return true;
  }

  /** 发送前取出：全部存在且属于同一工作区才返回，任何一项不符都不动暂存。 */
  function take(ids, workspaceId) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_ATTACHMENTS_PER_MESSAGE || new Set(ids).size !== ids.length) {
      throw fail('A9_PAYLOAD_INVALID');
    }
    return ids.map((id) => {
      const entry = entries.get(id);
      if (!entry || !fs.existsSync(entry.file)) throw fail('A9_ATTACHMENT_EXPIRED', '附件已失效，请重新添加。');
      if (entry.workspaceId !== workspaceId) throw fail('A9_ATTACHMENT_SCOPE_MISMATCH', '附件是在其他工作区添加的，请在当前工作区重新添加。');
      return { ...entry };
    });
  }

  function release(ids) {
    for (const id of ids) discard(id);
  }

  return { reset, stagePath, stageBytes, discard, take, release, size: () => entries.size };
}

function localDate(now) {
  const date = new Date(now);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 逐级进入或创建目录：已存在的必须是真目录（不是链接或联接），实际路径不能离开工作区。 */
function ensureInsideDirectory(rootReal, base, segment, platform) {
  const target = path.join(base, segment);
  let stat = null;
  try { stat = fs.lstatSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw fail('A9_ATTACHMENT_TARGET_UNSAFE', '工作区里的“附件”目录不是普通文件夹，已停止写入。');
  if (!stat) fs.mkdirSync(target);
  const real = fs.realpathSync(target);
  const compare = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  if (!compare(real).startsWith(compare(rootReal + path.sep))) throw fail('A9_ATTACHMENT_TARGET_UNSAFE', '附件目录不在工作区内，已停止写入。');
  return target;
}

function splitName(name) {
  const ext = path.extname(name);
  return ext && ext !== name ? [name.slice(0, -ext.length), ext] : [name, ''];
}

/** 复制进 `<工作区>/附件/<日期>/`：同名加序号，从不覆盖；中途失败时撤回本次已复制的文件。 */
function materializeAttachments(workspaceRoot, entries, options = {}) {
  const platform = options.platform || process.platform;
  const rootReal = fs.realpathSync(workspaceRoot);
  const date = localDate(options.now === undefined ? Date.now() : options.now);
  const base = ensureInsideDirectory(rootReal, ensureInsideDirectory(rootReal, workspaceRoot, ATTACHMENT_DIR, platform), date, platform);
  const written = [];
  try {
    return entries.map((entry) => {
      const [stem, ext] = splitName(entry.name);
      for (let index = 1; index <= 999; index += 1) {
        const finalName = index === 1 ? entry.name : `${stem} (${index})${ext}`;
        const target = path.join(base, finalName);
        if (platform === 'win32' && target.length > 259) throw fail('A9_ATTACHMENT_PATH_TOO_LONG', '工作区路径太深，附件路径超出 Windows 限制。');
        try {
          fs.copyFileSync(entry.file, target, fs.constants.COPYFILE_EXCL);
        } catch (error) {
          if (error.code === 'EEXIST') continue;
          throw error;
        }
        written.push(target);
        return { name: finalName, path: `${ATTACHMENT_DIR}/${date}/${finalName}`, bytes: entry.bytes, kind: entry.kind,
          modelImage: MODEL_IMAGE_EXTENSIONS.has(ext.toLowerCase()) };
      }
      throw fail('A9_ATTACHMENT_NAME_EXHAUSTED', '同名附件过多。');
    });
  } catch (error) {
    for (const file of written) fs.rmSync(file, { force: true });
    throw error;
  }
}

/** 撤回 materializeAttachments 写入的文件（发送在写入之后被拒时用）。 */
function removeMaterializedAttachments(workspaceRoot, items) {
  for (const item of items) fs.rmSync(path.join(workspaceRoot, ...item.path.split('/')), { force: true });
}

function buildAttachmentNote(items) {
  return [NOTE_HEADER, ...items.map((item) => `- ${item.path}（${KIND_LABELS[item.kind] || KIND_LABELS.file}，${formatAttachmentBytes(item.bytes)}）`)].join('\n');
}

function composeAttachmentPrompt(prompt, items) {
  const text = String(prompt || '').trim();
  const note = buildAttachmentNote(items);
  return text ? `${text}\n\n${note}` : note;
}

module.exports = {
  ATTACHMENT_DIR,
  BLOCKED_EXTENSIONS,
  KIND_LABELS,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  NOTE_HEADER,
  attachmentKind,
  buildAttachmentNote,
  composeAttachmentPrompt,
  createAttachmentStore,
  formatAttachmentBytes,
  materializeAttachments,
  removeMaterializedAttachments,
  sanitizeAttachmentName,
};
