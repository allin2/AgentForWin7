'use strict';

/**
 * A9-83 / ADR-0410 完全访问：按作用范围（工作区或对话）记录自动批准，默认请求审批。
 * 标记保存在 A9 数据目录，不写入工作区，Agent 不能经工作区文件开启。
 * 文件缺失、损坏或版本不符时一律按请求审批处理，并保留诊断码供宿主写入诊断日志；
 * ADR-0408 的应用级设置（schemaVersion 1）作废。
 */

const fs = require('fs');
const path = require('path');

const AUTO_APPROVE_SCHEMA_VERSION = 2;
const AUTO_APPROVE_FILE = 'a9-auto-approve.json';
const MAX_SCOPES = 512;
const MAX_AUDIT_ENTRIES = 50;
const SCOPE_KEY = /^(?:workspace|conversation):[0-9a-f]{64}$/;

function payloadInvalid() {
  return Object.assign(new Error('A9_PAYLOAD_INVALID'), { code: 'A9_PAYLOAD_INVALID' });
}

function emptyDocument() {
  return { schemaVersion: AUTO_APPROVE_SCHEMA_VERSION, scopes: {}, auditTrail: [] };
}

function createAutoApproveStore(options) {
  const dataRoot = options && options.dataRoot;
  if (typeof dataRoot !== 'string' || !path.isAbsolute(dataRoot)) throw Object.assign(new Error('A9_AUTO_APPROVE_STORE_INVALID'), { code: 'A9_AUTO_APPROVE_STORE_INVALID' });
  const now = options.now || (() => new Date().toISOString());
  const file = path.join(dataRoot, AUTO_APPROVE_FILE);
  let diagnostic = null;
  let current = load();

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') diagnostic = 'A9_AUTO_APPROVE_UNREADABLE';
      return emptyDocument();
    }
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (_error) {
      diagnostic = 'A9_AUTO_APPROVE_UNPARSABLE';
      return emptyDocument();
    }
    if (doc && doc.schemaVersion === 1) {
      diagnostic = 'A9_AUTO_APPROVE_V1_RETIRED';
      return emptyDocument();
    }
    const scopes = doc && doc.schemaVersion === AUTO_APPROVE_SCHEMA_VERSION && doc.scopes
      && typeof doc.scopes === 'object' && !Array.isArray(doc.scopes) ? doc.scopes : null;
    if (!scopes || !Array.isArray(doc.auditTrail)) {
      diagnostic = 'A9_AUTO_APPROVE_SCHEMA_MISMATCH';
      return emptyDocument();
    }
    const kept = {};
    for (const [scope, changedAt] of Object.entries(scopes)) {
      if (SCOPE_KEY.test(scope) && (typeof changedAt === 'string' || typeof changedAt === 'number')) kept[scope] = changedAt;
      else diagnostic = 'A9_AUTO_APPROVE_SCOPE_INVALID';
    }
    const keys = Object.keys(kept);
    for (const scope of keys.slice(0, Math.max(0, keys.length - MAX_SCOPES))) delete kept[scope];
    return { schemaVersion: AUTO_APPROVE_SCHEMA_VERSION, scopes: kept, auditTrail: doc.auditTrail.slice(-MAX_AUDIT_ENTRIES) };
  }

  function enabled(scope) {
    return typeof scope === 'string' && Object.prototype.hasOwnProperty.call(current.scopes, scope);
  }

  function set(scope, value) {
    if (typeof scope !== 'string' || !SCOPE_KEY.test(scope) || typeof value !== 'boolean') throw payloadInvalid();
    if (enabled(scope) === value) return { enabled: value, unchanged: true };
    const changedAt = now();
    const scopes = { ...current.scopes };
    delete scopes[scope];
    if (value) scopes[scope] = changedAt;
    // 超出上限时最早开启的范围回到请求审批：只会收紧，不会意外放宽。
    const keys = Object.keys(scopes);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_SCOPES))) delete scopes[stale];
    const next = {
      schemaVersion: AUTO_APPROVE_SCHEMA_VERSION,
      scopes,
      auditTrail: [...current.auditTrail, { changedAt, scope, enabled: value }].slice(-MAX_AUDIT_ENTRIES),
    };
    fs.mkdirSync(dataRoot, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
    current = next;
    diagnostic = null;
    return { enabled: value };
  }

  return {
    enabled,
    set,
    size: () => Object.keys(current.scopes).length,
    diagnostic: () => diagnostic,
  };
}

module.exports = { AUTO_APPROVE_FILE, AUTO_APPROVE_SCHEMA_VERSION, MAX_AUTO_APPROVE_SCOPES: MAX_SCOPES, createAutoApproveStore };
