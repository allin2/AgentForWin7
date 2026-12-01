'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;
const FILE_NAME = 'active-workspace.v1.json';
const MAX_FILE_BYTES = 32 * 1024;

function createActiveWorkspaceStore(options) {
  const config = options || {};
  const dataRoot = typeof config.dataRoot === 'string' ? path.resolve(config.dataRoot) : '';
  if (!dataRoot) {
    throw storeError('A9_ACTIVE_WORKSPACE_STORE_PATH_INVALID', '活动工作区存储目录不可用。');
  }
  const filePath = path.join(dataRoot, FILE_NAME);

  function load() {
    if (!fs.existsSync(filePath)) return null;
    let stat;
    let serialized;
    try {
      stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_FILE_BYTES) throw new Error('invalid-size-or-type');
      serialized = fs.readFileSync(filePath, 'utf8');
    } catch (_error) {
      throw storeError('A9_ACTIVE_WORKSPACE_STORE_CORRUPT', '活动工作区记录不可读或大小异常。');
    }

    let record;
    try { record = JSON.parse(serialized); } catch (_error) { record = null; }
    const keys = record && typeof record === 'object' && !Array.isArray(record)
      ? Object.keys(record).sort()
      : [];
    if (!record || keys.join(',') !== 'schemaVersion,workspacePath' ||
        record.schemaVersion !== SCHEMA_VERSION || typeof record.workspacePath !== 'string' ||
        !path.isAbsolute(record.workspacePath) || record.workspacePath.includes('\0')) {
      throw storeError('A9_ACTIVE_WORKSPACE_STORE_CORRUPT', '活动工作区记录 schema 不兼容或已损坏。');
    }
    return Object.freeze({
      schemaVersion: SCHEMA_VERSION,
      workspacePath: record.workspacePath,
    });
  }

  function save(workspacePath) {
    if (typeof workspacePath !== 'string' || !path.isAbsolute(workspacePath) || workspacePath.includes('\0')) {
      throw storeError('A9_ACTIVE_WORKSPACE_PATH_INVALID', '活动工作区必须是规范化绝对路径。');
    }
    try {
      const current = load();
      if (current && current.workspacePath === workspacePath) return current;
    } catch (_error) {
      // An explicit, valid user selection is allowed to replace a corrupt pointer.
    }

    const record = { schemaVersion: SCHEMA_VERSION, workspacePath };
    const serialized = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
    if (serialized.length > MAX_FILE_BYTES) {
      throw storeError('A9_ACTIVE_WORKSPACE_STORE_TOO_LARGE', '活动工作区记录超过大小上限。');
    }
    fs.mkdirSync(dataRoot, { recursive: true });
    const temporaryPath = path.join(dataRoot, `${FILE_NAME}.${crypto.randomBytes(8).toString('hex')}.tmp`);
    let ownsTemporary = false;
    try {
      const fd = fs.openSync(temporaryPath, 'wx', 0o600);
      ownsTemporary = true;
      let writeComplete = false;
      try {
        let offset = 0;
        while (offset < serialized.length) {
          const written = fs.writeSync(fd, serialized, offset, serialized.length - offset, null);
          if (written === 0) throw new Error('Active workspace temporary write made no progress');
          offset += written;
        }
        fs.fsyncSync(fd);
        writeComplete = true;
      } finally {
        try {
          fs.closeSync(fd);
        } catch (error) {
          if (writeComplete) throw error;
          const code = 'A9_ACTIVE_WORKSPACE_TEMP_CLOSE_FAILED';
          const errno = error && typeof error.code === 'string' ? error.code : 'UNKNOWN';
          process.emitWarning(`${code}: ${errno}`, { type: 'A9CleanupWarning', code });
        }
      }
      fs.renameSync(temporaryPath, filePath);
    } catch (_error) {
      let cleanupFailure = null;
      try {
        if (ownsTemporary) fs.unlinkSync(temporaryPath);
      } catch (cleanupError) {
        // 残留临时文件不影响主错误，但必须可见：附在抛出的错误上并发出带码 warning。
        const errno = cleanupError && typeof cleanupError.code === 'string' ? cleanupError.code : 'UNKNOWN';
        if (errno !== 'ENOENT') {
          cleanupFailure = { code: 'A9_ACTIVE_WORKSPACE_TEMP_CLEANUP_FAILED', operation: 'active_workspace.remove_temporary_file', errno };
          process.emitWarning(`${cleanupFailure.code}: ${errno}`, { type: 'A9CleanupWarning', code: cleanupFailure.code });
        }
      }
      throw Object.assign(storeError('A9_ACTIVE_WORKSPACE_STORE_WRITE_FAILED', '无法原子保存活动工作区记录。'),
        cleanupFailure ? { cleanupFailure } : {});
    }
    return load();
  }

  return Object.freeze({ filePath, load, save });
}

function storeError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.recommendedAction = '保留当前记录用于诊断，然后重新选择一个存在且可读取的工作区。';
  return error;
}

module.exports = { createActiveWorkspaceStore, FILE_NAME, SCHEMA_VERSION };
