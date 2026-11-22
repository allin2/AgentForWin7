/**
 * @module a9-persistence
 * @description A9 SQLite 状态、迁移、Checkpoint、审批、后台进程事实、事件、
 * 中断恢复、保留策略与单写锁 (PRD §8 A9-ST02~ST04 / ADR-0089)
 *
 * 合同：
 * - 打开流程 fail-closed：未知 schema 拒绝覆盖；损坏库进入受限诊断模式；
 * - A8 白名单迁移（只读导入工作区与非敏感设置），迁移前备份；
 * - 重启只把活动任务标记为 interrupted，绝不自动重放模型/Shell/Git/审批；
 * - 日志默认保留 90 天并受空间上限约束；
 * - 同一工作区单写锁（跨窗口/多实例）。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { SqliteDatabase } from './sqlite-event-ledger';

export const A9_SCHEMA_VERSION = 4 as const;
export const A9_DEFAULT_RETENTION_DAYS = 90;
export const A9_MAX_ACTIVE_CONVERSATIONS = 16;

export type A9PermissionModeValue = 'full_access' | 'review' | 'read_only';
export type A9ConversationStateValue = 'active' | 'archived';
export type A9ConversationActivityValue = 'idle' | 'running' | 'waiting_approval' | 'waiting_input' | 'interrupted';
export type A9ConversationTitleSource = 'auto' | 'manual' | 'legacy';

export interface A9ConversationInbox {
  version: 1;
  settledAt: string | null;
  activeSince: string | null;
  lastVisitedAt: string | null;
}

/** ADR-0347: one pending reminder per conversation, stored under metadata_json.reminder (version 1). */
export interface A9ConversationReminder {
  version: 1;
  id: string;
  dueAt: string;
  createdAt: string;
  status: 'pending' | 'due';
  firedAt: string | null;
  notifiedAt: string | null;
}

export interface A9ReminderRecord {
  sessionId: string;
  workspacePath: string;
  title: string;
  reminder: A9ConversationReminder;
}

export const A9_REMINDER_MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
export const A9_REMINDER_LIST_LIMIT = 512;

export interface A9PersistenceDiagnostic {
  code: string;
  detail: string;
  count?: number;
  table?: string;
  rowId?: string;
}

const MAX_PERSISTENCE_DIAGNOSTICS = 32;

const UNRESOLVED_QUESTION_EVENT = `e.event_type = 'question_pending'
  AND NOT EXISTS (SELECT 1 FROM a9_events r WHERE r.session_id = e.session_id
    AND r.event_type = 'question_resolved'
    AND json_extract(r.payload_json, '$.questionId') = json_extract(e.payload_json, '$.questionId')
    AND json_extract(r.payload_json, '$.revision') = json_extract(e.payload_json, '$.revision'))`;

class PersistenceDiagnosticBuffer {
  private readonly entries: A9PersistenceDiagnostic[] = [];

  add(entry: A9PersistenceDiagnostic): void {
    const existing = this.entries.find((item) => item.code === entry.code);
    if (existing && entry.code === 'A9_PERSISTED_JSON_INVALID') {
      existing.count = Math.min(100_000, (existing.count ?? 0) + 1);
      return;
    }
    // Reminder diagnostics are raised again on every scheduler scan: keep one entry per code (and per row for invalid records).
    if (entry.code === 'A9_REMINDER_LIST_TRUNCATED' && existing) return;
    if (entry.code === 'A9_REMINDER_INVALID' && this.entries.some((item) => item.code === entry.code && item.rowId === entry.rowId)) return;
    if (this.entries.length >= MAX_PERSISTENCE_DIAGNOSTICS) return;
    this.entries.push({ ...entry });
  }

  snapshot(): A9PersistenceDiagnostic[] { return this.entries.map((entry) => ({ ...entry })); }
}

interface SafeParseContext {
  buffer: PersistenceDiagnosticBuffer;
  table: string;
  rowId: string | number;
}

function a9PersistenceError(code: string, message: string): Error & { code: string } {
  const error = new Error(`${code}: ${message}`) as Error & { code: string };
  error.code = code;
  return error;
}

export interface A9ConversationRecord {
  sessionId: string;
  workspacePath: string;
  title: string;
  titleSource: A9ConversationTitleSource;
  state: A9ConversationStateValue;
  activity: A9ConversationActivityValue;
  createdAt: string;
  updatedAt: string;
  lastActivatedAt: string;
  modeOverride?: 'full_access' | 'read_only';
}

export interface A9OpenOptions {
  databasePath: string;
  /** A8 的真实物理库；只读打开，绝不 attach 或写回。 */
  a8DatabasePath?: string;
  /** 打开函数由宿主注入（生产为 Electron ABI 的 better-sqlite3，测试为真实 adapter）。 */
  openDatabase: (databasePath: string, options?: { readonly?: boolean }) => SqliteDatabase;
  dataRoot: string;
  retentionDays?: number;
}

export type A9OpenOutcome =
  | { status: 'ready'; manager: A9PersistenceManager; backupPath?: string; backupSha256?: string; importedA8Workspaces: number; diagnostics?: A9PersistenceDiagnostic[] }
  | { status: 'schema_refused'; reason: string; foundVersion?: number }
  | { status: 'diagnostics'; error: string; hint: string };

export type A9SchemaV4Profile = 'canonical' | 'win7_19_legacy';

interface A9EventRow {
  id?: number;
  session_id: string;
  turn_id: string | null;
  kind: 'model' | 'tool';
  event_type: string;
  payload_json: string;
  created_at: string;
}

export interface A9TaskContinueInput {
  conversationId: string;
  taskId: string;
  interruptedTurnId: string;
  recoveryRevision: string;
}
export interface A9TaskRecovery extends A9TaskContinueInput {
  originalGoal: string;
  confirmedSteps: string[];
  changedPaths: string[];
  verification: string;
  unknownResults: Array<{ toolName: string; callId: string; status: 'result_unknown'; paths: string[] }>;
  answeredQuestion?: {
    questionId: string;
    revision: number;
    prompt: string;
    answer: string;
  };
}

export interface A9PendingQuestionFact {
  schemaVersion: 1;
  questionId: string;
  revision: number;
  workspace: string;
  conversationId: string;
  taskId: string;
  turnId: string;
  callId: string;
  prompt: string;
  options: string[];
  recovered: boolean;
}

export interface A9QuestionReplyFact {
  conversationId: string;
  questionId: string;
  revision: number;
  decision: 'answered' | 'cancelled';
  answer?: string;
}

export interface A9QuestionResolution extends A9QuestionReplyFact {
  schemaVersion: 1;
  workspace: string;
  taskId: string;
  turnId: string;
  resolvedAt: string;
  duplicate: boolean;
}

export class A9PersistenceManager {
  private readonly diagnosticBuffer = new PersistenceDiagnosticBuffer();

  private constructor(
    readonly db: SqliteDatabase,
    private readonly databasePath: string,
    private readonly retentionDays: number,
  ) {}

  getDiagnostics(): A9PersistenceDiagnostic[] { return this.diagnosticBuffer.snapshot(); }

  addDiagnostic(diagnostic: A9PersistenceDiagnostic): void { this.diagnosticBuffer.add(diagnostic); }

  /**
   * 打开/迁移 A9 数据库。任何失败都返回结构化结果，不覆盖旧库。
   */
  static open(options: A9OpenOptions): A9OpenOutcome {
    let externalA8Db: SqliteDatabase | undefined;
    if (options.a8DatabasePath
      && path.resolve(options.a8DatabasePath) !== path.resolve(options.databasePath)
      && !fs.existsSync(options.a8DatabasePath)) {
      return {
        status: 'diagnostics',
        error: 'Explicit A8 database does not exist',
        hint: '显式 A8 物理库路径不存在；为避免静默漏迁移，产品进入受限诊断模式。',
      };
    }
    if (options.a8DatabasePath
      && path.resolve(options.a8DatabasePath) !== path.resolve(options.databasePath)
      && fs.existsSync(options.a8DatabasePath)) {
      try {
        externalA8Db = options.openDatabase(options.a8DatabasePath, { readonly: true });
        if (!a8TablesPresentStrict(externalA8Db)) {
          externalA8Db.close();
          return {
            status: 'diagnostics',
            error: 'Explicit A8 database does not contain the required a8_workspaces table',
            hint: '显式 A8 物理库身份不匹配；为避免静默漏迁移，产品进入受限诊断模式。',
          };
        }
      } catch (err) {
        try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
        return {
          status: 'diagnostics',
          error: err instanceof Error ? err.message : String(err),
          hint: 'A8 物理数据库无法只读探测；为避免静默漏迁移，产品进入受限诊断模式。',
        };
      }
    }
    // 现有数据库必须先用只读连接探测。尤其是未来 schema，不能在拒绝前切换
    // journal_mode、创建 WAL/SHM sidecar，或触发任何其他写入。
    if (fs.existsSync(options.databasePath)) {
      let probeDb: SqliteDatabase | undefined;
      try {
        probeDb = options.openDatabase(options.databasePath, { readonly: true });
        const probedVersion = readSchemaVersion(probeDb);
        if (probedVersion === A9_SCHEMA_VERSION) classifyA9SchemaV4(probeDb);
        if (probedVersion === undefined && a9BusinessTablesPresent(probeDb)) {
          try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
          return {
            status: 'diagnostics',
            error: 'A9 schema metadata is missing while A9 business tables already exist',
            hint: '数据库缺少有效 a9_meta，拒绝把未知/损坏结构标记为当前版本；原始文件保持未修改。',
          };
        }
        if (probedVersion !== undefined && probedVersion > A9_SCHEMA_VERSION) {
          try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
          return {
            status: 'schema_refused',
            reason: `数据库 schema 版本 ${probedVersion} 高于本应用支持的 ${A9_SCHEMA_VERSION}；拒绝覆盖，请使用更新版本的应用打开。`,
            foundVersion: probedVersion,
          };
        }
      } catch (err) {
        try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
        return {
          status: 'diagnostics',
          error: err instanceof Error ? err.message : String(err),
          hint: 'schema 探测失败，数据库可能损坏；进入受限诊断模式。',
        };
      } finally {
        try { probeDb?.close(); } catch (_closeError) { /* best effort */ }
      }
    }

    let db: SqliteDatabase;
    try {
      db = options.openDatabase(options.databasePath);
    } catch (err) {
      try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
      return {
        status: 'diagnostics',
        error: err instanceof Error ? err.message : String(err),
        hint: '数据库无法打开（可能已损坏或被占用）。产品进入受限诊断模式；原始文件保持未修改。',
      };
    }

    // 写连接打开后再次检查，避免只读探测与迁移之间数据库被替换。
    let existingVersion: number | undefined;
    let existingSchemaProfile: A9SchemaV4Profile | undefined;
    try {
      existingVersion = readSchemaVersion(db);
      if (existingVersion === A9_SCHEMA_VERSION) existingSchemaProfile = classifyA9SchemaV4(db);
      if (existingVersion === undefined && a9BusinessTablesPresent(db)) {
        throw new Error('A9 schema metadata is missing while A9 business tables already exist');
      }
    } catch (err) {
      try { db.close(); } catch (_closeError) { /* best effort */ }
      try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
      return {
        status: 'diagnostics',
        error: err instanceof Error ? err.message : String(err),
        hint: 'schema 探测失败，数据库可能损坏；进入受限诊断模式。',
      };
    }

    if (existingVersion !== undefined && existingVersion > A9_SCHEMA_VERSION) {
      try { db.close(); } catch (_closeError) { /* best effort */ }
      try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
      return {
        status: 'schema_refused',
        reason: `数据库 schema 版本 ${existingVersion} 高于本应用支持的 ${A9_SCHEMA_VERSION}；拒绝覆盖，请使用更新版本的应用打开。`,
        foundVersion: existingVersion,
      };
    }

    // 迁移前备份（只针对旧 A9 schema 或 A8 导入；当前 schema 重开无需重复备份）。
    let backupPath: string | undefined;
    let backupSha256: string | undefined;
    let backupDataVersion: number | undefined;
    let embeddedA8Data = false;
    try {
      embeddedA8Data = a8TablesPresent(db);
    } catch (err) {
      try { db.close(); } catch (_closeError) { /* best effort */ }
      try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
      return {
        status: 'diagnostics',
        error: err instanceof Error ? err.message : 'A9_SQLITE_PROBE_FAILED: A8 table probe failed',
        hint: 'A8 表探测失败（锁定、损坏或权限不足）；产品进入受限诊断模式。',
      };
    }
    const hasA8Data = embeddedA8Data || Boolean(externalA8Db);
    const requiresMigrationBackup = embeddedA8Data
      || (existingVersion !== undefined && existingVersion < A9_SCHEMA_VERSION)
      || existingSchemaProfile === 'win7_19_legacy';
    if (requiresMigrationBackup && fs.existsSync(options.databasePath)) {
      try {
        const dataVersionBefore = readDataVersion(db);
        const backup = backupDatabase(db, options.dataRoot, options.openDatabase);
        backupPath = backup.path;
        backupSha256 = backup.sha256;
        backupDataVersion = readDataVersion(db);
        if (backupDataVersion !== dataVersionBefore) {
          throw new Error('A9_SCHEMA_CONCURRENT_MODIFICATION: 数据库在迁移备份期间被其他连接修改。');
        }
      } catch (err) {
        try { db.close(); } catch (_closeError) { /* best effort */ }
        try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
        return {
          status: 'diagnostics',
          error: err instanceof Error ? err.message : String(err),
          hint: '迁移前备份无法创建；原数据库未执行 schema 迁移。产品进入受限诊断模式。',
        };
      }
    }

    const manager = new A9PersistenceManager(db, options.databasePath, options.retentionDays ?? A9_DEFAULT_RETENTION_DAYS);
    let importedA8Workspaces = 0;
    try {
      const initializeSchema = db.transaction(() => {
        if (existingSchemaProfile === 'win7_19_legacy') {
          if (backupDataVersion === undefined || readDataVersion(db) !== backupDataVersion) {
            throw new Error('A9_SCHEMA_CONCURRENT_MODIFICATION: 数据库在迁移备份后被其他连接修改。');
          }
          if (classifyA9SchemaV4(db) !== 'win7_19_legacy') {
            throw new Error('A9_SCHEMA_CONCURRENT_MODIFICATION: WIN7-19 schema v4 指纹在迁移前发生变化。');
          }
        }
        manager.migrateSchema(existingVersion, existingSchemaProfile);
        manager.createSchema();
        assertA9CurrentSchema(db);
        if (hasA8Data) importedA8Workspaces = manager.importA8Whitelist(externalA8Db ?? db);
      });
      initializeSchema();
    } catch (err) {
      try { db.close(); } catch (_closeError) { /* best effort */ }
      try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }
      return {
        status: 'diagnostics',
        error: err instanceof Error ? err.message : String(err),
        hint: 'A9 schema 迁移失败；已回滚且迁移前备份保持可用。产品进入受限诊断模式，禁止继续执行任务。',
      };
    }

    // 只有 schema 创建/迁移和 A8 白名单导入整体成功后才切换 WAL；失败路径
    // 不应仅因 journal mode 预写而改变原库身份。
    const openDiagnostics: A9PersistenceDiagnostic[] = [];
    try {
      const actual = String(db.pragma('journal_mode = WAL', { simple: true })).toLowerCase();
      if (actual !== 'wal') {
        openDiagnostics.push({
          code: 'A9_SQLITE_WAL_UNAVAILABLE',
          detail: `WAL request failed; actual journal mode=${actual || 'unknown'}`,
        });
      }
    } catch (_err) {
      let actual = 'unknown';
      try { actual = String(db.pragma('journal_mode', { simple: true })).toLowerCase() || 'unknown'; } catch (_probeError) { /* keep unknown */ }
      openDiagnostics.push({
        code: 'A9_SQLITE_WAL_UNAVAILABLE',
        detail: `WAL request failed; actual journal mode=${actual}`,
      });
    }
    for (const diagnostic of openDiagnostics) manager.addDiagnostic(diagnostic);

    try { externalA8Db?.close(); } catch (_closeError) { /* best effort */ }

    manager.markInterruptionsOnRestart();
    return {
      status: 'ready',
      manager,
      ...(backupPath ? { backupPath, backupSha256 } : {}),
      importedA8Workspaces,
      ...(openDiagnostics.length > 0 ? { diagnostics: manager.getDiagnostics() } : {}),
    };
  }

  private createSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS a9_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        schema_version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_workspaces (
        workspace_path TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        permission_mode TEXT NOT NULL CHECK (permission_mode IN ('full_access','review','read_only')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_sessions (
        session_id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '新对话',
        title_source TEXT NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto','manual','legacy')),
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_activated_at TEXT NOT NULL,
        draft_ciphertext TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_a9_sessions_workspace ON a9_sessions (workspace_path, state, last_activated_at);

      CREATE TABLE IF NOT EXISTS a9_workspace_conversation_state (
        workspace_path TEXT PRIMARY KEY,
        active_session_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_tasks (
        task_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active','completed','failed','cancelled','interrupted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_turns (
        turn_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active','completed','completed_with_warnings','blocked','failed','cancelled','interrupted')),
        outcome_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_runs (
        run_id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active','completed','failed','cancelled','interrupted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_checkpoints (
        turn_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_a9_checkpoints_session ON a9_checkpoints (session_id, created_at);

      CREATE TABLE IF NOT EXISTS a9_approvals (
        approval_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn_id TEXT,
        tool_name TEXT NOT NULL,
        binding_json TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('pending','approved','denied','interrupted')),
        decided_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS a9_managed_processes (
        handle_id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        pid INTEGER,
        command TEXT NOT NULL,
        cwd TEXT NOT NULL,
        started_at TEXT NOT NULL,
        last_probe_status TEXT,
        pid_reuse_possible INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS a9_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        turn_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('model','tool')),
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_a9_events_session ON a9_events (session_id, id);

      CREATE TABLE IF NOT EXISTS a9_workspace_locks (
        workspace_path TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL
      );
    `);

    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT schema_version FROM a9_meta WHERE id = 1').get() as any;
    if (!existing) {
      this.db.prepare('INSERT INTO a9_meta (id, schema_version, created_at, updated_at) VALUES (1, ?, ?, ?)')
        .run(A9_SCHEMA_VERSION, now, now);
    } else if (existing.schema_version < A9_SCHEMA_VERSION) {
      this.db.prepare('UPDATE a9_meta SET schema_version = ?, updated_at = ? WHERE id = 1')
        .run(A9_SCHEMA_VERSION, now);
    }
  }

  /** A9 v3 增加 failed Turn；v4 引入对话目录、活动对话和草稿密文。 */
  private migrateSchema(existingVersion: number | undefined, existingProfile?: A9SchemaV4Profile): void {
    if (existingVersion === A9_SCHEMA_VERSION && existingProfile === 'win7_19_legacy') {
      this.repairWin719SchemaV4();
      return;
    }
    if (existingVersion === undefined || existingVersion >= A9_SCHEMA_VERSION) return;
    let version = existingVersion;
    if (version < 3 && tablePresent(this.db, 'a9_turns')) {
      const turnIndexSql = (this.db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'a9_turns' AND sql IS NOT NULL",
      ).all() as any[])
        .map((row) => row.sql)
        .filter((sql): sql is string => typeof sql === 'string' && sql.length > 0);
      this.db.exec(`
          ALTER TABLE a9_turns RENAME TO a9_turns_pre_v3;
          CREATE TABLE a9_turns (
            turn_id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('active','completed','completed_with_warnings','blocked','failed','cancelled','interrupted')),
            outcome_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO a9_turns (turn_id, task_id, session_id, status, outcome_json, created_at, updated_at)
          SELECT turn_id, task_id, session_id, status, outcome_json, created_at, updated_at
          FROM a9_turns_pre_v3;
          DROP TABLE a9_turns_pre_v3;
      `);
      for (const indexSql of turnIndexSql) this.db.exec(indexSql);
      this.db.prepare('UPDATE a9_meta SET schema_version = 3, updated_at = ? WHERE id = 1')
        .run(new Date().toISOString());
      version = 3;
    }
    if (version >= 4) return;

    const now = new Date().toISOString();
    if (tablePresent(this.db, 'a9_sessions')) {
      const sessionColumnRows = this.db.prepare('PRAGMA table_info(a9_sessions)').all() as any[];
      const sessionColumnNames = sessionColumnRows.map((row) => row.name);
      const expectedLegacyColumns = ['session_id', 'workspace_path', 'created_at', 'updated_at', 'metadata_json'];
      if (sessionColumnNames.length !== expectedLegacyColumns.length
        || sessionColumnNames.some((name, index) => name !== expectedLegacyColumns[index])) {
        throw new Error('A9 legacy schema has unexpected a9_sessions columns');
      }
      const sessionColumns = new Set(sessionColumnNames);
      const sessionIndexSql = (this.db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'a9_sessions' AND sql IS NOT NULL",
      ).all() as any[])
        .map((row) => row.sql)
        .filter((sql): sql is string => typeof sql === 'string' && sql.length > 0);
      const metadataExpression = sessionColumns.has('metadata_json') ? "COALESCE(metadata_json, '{}')" : "'{}'";
      this.db.exec(`
          ALTER TABLE a9_sessions RENAME TO a9_sessions_pre_v4;
          CREATE TABLE a9_sessions (
            session_id TEXT PRIMARY KEY,
            workspace_path TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '新对话',
            title_source TEXT NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto','manual','legacy')),
            state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_activated_at TEXT NOT NULL,
            draft_ciphertext TEXT,
            metadata_json TEXT NOT NULL DEFAULT '{}'
          );
          INSERT INTO a9_sessions
            (session_id, workspace_path, title, title_source, state, created_at, updated_at, last_activated_at, draft_ciphertext, metadata_json)
          SELECT session_id, workspace_path, '历史对话', 'legacy', 'active', created_at, updated_at,
            COALESCE(updated_at, created_at, '${now}'), NULL, ${metadataExpression}
          FROM a9_sessions_pre_v4;
          DROP TABLE a9_sessions_pre_v4;
      `);
      for (const indexSql of sessionIndexSql) this.db.exec(indexSql);
    } else {
      this.db.exec(`
          CREATE TABLE a9_sessions (
            session_id TEXT PRIMARY KEY,
            workspace_path TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '新对话',
            title_source TEXT NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto','manual','legacy')),
            state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_activated_at TEXT NOT NULL,
            draft_ciphertext TEXT,
            metadata_json TEXT NOT NULL DEFAULT '{}'
          );
      `);
    }
    this.db.exec(`
        DROP INDEX IF EXISTS idx_a9_sessions_workspace;
        CREATE INDEX idx_a9_sessions_workspace ON a9_sessions (workspace_path, state, last_activated_at);
        CREATE TABLE IF NOT EXISTS a9_workspace_conversation_state (
          workspace_path TEXT PRIMARY KEY,
          active_session_id TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
    `);
    if (tablePresent(this.db, 'a9_approvals')) {
      this.db.exec(`
          ALTER TABLE a9_approvals RENAME TO a9_approvals_pre_v4;
          CREATE TABLE a9_approvals (
            approval_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            turn_id TEXT,
            tool_name TEXT NOT NULL,
            binding_json TEXT NOT NULL,
            decision TEXT NOT NULL CHECK (decision IN ('pending','approved','denied','interrupted')),
            decided_at TEXT,
            created_at TEXT NOT NULL
          );
          INSERT INTO a9_approvals
          SELECT approval_id, session_id, turn_id, tool_name, binding_json, decision, decided_at, created_at
          FROM a9_approvals_pre_v4;
          DROP TABLE a9_approvals_pre_v4;
      `);
    }
    this.db.prepare('UPDATE a9_meta SET schema_version = 4, updated_at = ? WHERE id = 1').run(now);
  }

  private repairWin719SchemaV4(): void {
    const now = new Date().toISOString();
    this.db.exec(`
      DROP INDEX idx_a9_sessions_workspace;
      ALTER TABLE a9_sessions RENAME TO a9_sessions_win7_19_v4;
      CREATE TABLE a9_sessions (
        session_id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '新对话',
        title_source TEXT NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto','manual','legacy')),
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_activated_at TEXT NOT NULL,
        draft_ciphertext TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );
    `);
    this.db.prepare(`
      INSERT INTO a9_sessions
        (session_id, workspace_path, title, title_source, state, created_at, updated_at,
         last_activated_at, draft_ciphertext, metadata_json)
      SELECT session_id, workspace_path, title, title_source, state, created_at, updated_at,
        COALESCE(last_activated_at, updated_at, created_at, ?), draft_ciphertext, metadata_json
      FROM a9_sessions_win7_19_v4
    `).run(now);
    this.db.exec(`
      DROP TABLE a9_sessions_win7_19_v4;
      CREATE INDEX idx_a9_sessions_workspace
        ON a9_sessions (workspace_path, state, last_activated_at);
    `);
  }

  /**
   * A8 白名单迁移：只读导入工作区列表与非敏感设置；凭据、活动任务、Review
   * 提案一律不迁移（A9-ST03）。
   */
  private importA8Whitelist(db: SqliteDatabase): number {
    assertA8WorkspaceSchema(db);
    const workspaces = db.prepare('SELECT schema_version, canonical_path, comparison_key FROM a8_workspaces').all() as any[];
    let imported = 0;
    const importAll = this.db.transaction(() => {
      const now = new Date().toISOString();
      const seenComparisonKeys = new Set<string>();
      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO a9_workspaces (workspace_path, display_name, permission_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const row of workspaces) {
        const canonicalPath = row.canonical_path;
        if (Number(row.schema_version) !== 1
          || typeof canonicalPath !== 'string' || canonicalPath.length === 0
          || (!path.isAbsolute(canonicalPath) && !path.win32.isAbsolute(canonicalPath))
          || row.comparison_key !== canonicalPath.toLocaleLowerCase('en-US').replace(/\\/g, '/')) {
          throw new Error('A8 workspace row invariants are invalid');
        }
        const windowsIdentity = row.comparison_key.toLocaleLowerCase('en-US').replace(/\\/g, '/');
        if (seenComparisonKeys.has(windowsIdentity)) {
          throw new Error('A8 workspace rows contain a duplicate Windows comparison identity');
        }
        seenComparisonKeys.add(windowsIdentity);
        // A8 工作区未选择过 A9 模式：不设默认 Full Access，交由首次选择流程。
        insert.run(canonicalPath, displayNameFor(canonicalPath), 'review', now, now);
        imported += 1;
      }
    });
    importAll();
    return imported;
  }

  // ---------------------------------------------------------------------
  // 工作区与模式（fail-closed：无默认 Full Access）
  // ---------------------------------------------------------------------

  getWorkspaceMode(workspacePath: string): A9PermissionModeValue | undefined {
    const row = this.db.prepare('SELECT permission_mode FROM a9_workspaces WHERE workspace_path = ?').get(workspacePath) as any;
    if (!row) return undefined;
    const mode = row.permission_mode;
    if (mode === 'full_access' || mode === 'review' || mode === 'read_only') return mode;
    return undefined;
  }

  setWorkspaceMode(workspacePath: string, mode: A9PermissionModeValue): void {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT workspace_path FROM a9_workspaces WHERE workspace_path = ?').get(workspacePath);
    if (existing) {
      this.db.prepare('UPDATE a9_workspaces SET permission_mode = ?, updated_at = ? WHERE workspace_path = ?').run(mode, now, workspacePath);
    } else {
      this.db.prepare(
        'INSERT INTO a9_workspaces (workspace_path, display_name, permission_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ).run(workspacePath, displayNameFor(workspacePath), mode, now, now);
    }
  }

  // ---------------------------------------------------------------------
  // 会话 / 任务 / Turn / Run
  // ---------------------------------------------------------------------

  saveSession(sessionId: string, workspacePath: string, metadata: Record<string, unknown> = {}): void {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT session_id FROM a9_sessions WHERE session_id = ?').get(sessionId);
    if (existing) {
      this.db.prepare('UPDATE a9_sessions SET workspace_path = ?, updated_at = ?, metadata_json = ? WHERE session_id = ?')
        .run(workspacePath, now, JSON.stringify({ ...this.getConversationMetadata(sessionId), ...metadata }), sessionId);
    } else {
      this.db.prepare(`
        INSERT INTO a9_sessions
          (session_id, workspace_path, title, title_source, state, created_at, updated_at, last_activated_at, draft_ciphertext, metadata_json)
        VALUES (?, ?, '新对话', 'auto', 'active', ?, ?, ?, NULL, ?)
      `).run(sessionId, workspacePath, now, now, now, JSON.stringify(metadata));
    }
  }

  /**
   * 首次开启 v4 时确定性保留旧的“工作区派生 Session”；无旧事实时创建新对话。
   */
  ensureActiveConversation(workspacePath: string, legacySessionId: string, newSessionId: string): A9ConversationRecord {
    const active = this.db.prepare(`
      SELECT s.session_id FROM a9_workspace_conversation_state w
      JOIN a9_sessions s ON s.session_id = w.active_session_id
      WHERE w.workspace_path = ? AND s.workspace_path = ? AND s.state = 'active'
    `).get(workspacePath, workspacePath) as any;
    if (active?.session_id) return this.activateConversation(workspacePath, active.session_id);

    if (this.sessionHasFacts(legacySessionId)) {
      this.saveSession(legacySessionId, workspacePath, { migratedFromWorkspaceSession: true });
      this.db.prepare(`
        UPDATE a9_sessions
        SET title = '历史对话', title_source = 'legacy', updated_at = ?
        WHERE session_id = ?
      `).run(new Date().toISOString(), legacySessionId);
      return this.activateConversation(workspacePath, legacySessionId);
    }
    const mostRecent = this.db.prepare(`
      SELECT session_id FROM a9_sessions
      WHERE workspace_path = ? AND state = 'active'
      ORDER BY last_activated_at DESC, created_at DESC LIMIT 1
    `).get(workspacePath) as any;
    if (mostRecent?.session_id) return this.activateConversation(workspacePath, mostRecent.session_id);
    return this.createConversation(newSessionId, workspacePath);
  }

  createConversation(
    sessionId: string,
    workspacePath: string,
    options?: { modeOverride?: 'full_access' | 'read_only' },
  ): A9ConversationRecord {
    const activeCount = (this.db.prepare(`
      SELECT COUNT(*) AS n FROM a9_sessions WHERE workspace_path = ? AND state = 'active'
    `).get(workspacePath) as any)?.n ?? 0;
    if (Number(activeCount) >= A9_MAX_ACTIVE_CONVERSATIONS) {
      throw a9PersistenceError('A9_CONVERSATION_LIMIT', `每个工作区最多 ${A9_MAX_ACTIVE_CONVERSATIONS} 个未归档对话。`);
    }
    const modeOverride = options?.modeOverride;
    if (modeOverride !== undefined && modeOverride !== 'full_access' && modeOverride !== 'read_only') {
      throw a9PersistenceError('A9_CONVERSATION_MODE_INVALID', '对话权限模式无效。');
    }
    const metadataJson = modeOverride
      ? JSON.stringify({ modeOverride: { version: 1, mode: modeOverride } })
      : '{}';
    const now = new Date().toISOString();
    const create = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO a9_sessions
          (session_id, workspace_path, title, title_source, state, created_at, updated_at, last_activated_at, draft_ciphertext, metadata_json)
        VALUES (?, ?, '新对话', 'auto', 'active', ?, ?, ?, NULL, ?)
      `).run(sessionId, workspacePath, now, now, now, metadataJson);
      this.setActiveConversation(workspacePath, sessionId, now);
    });
    create();
    return this.requireConversation(sessionId);
  }

  activateConversation(workspacePath: string, sessionId: string): A9ConversationRecord {
    const row = this.requireConversation(sessionId);
    if (row.workspacePath !== workspacePath || row.state !== 'active') {
      throw a9PersistenceError('A9_CONVERSATION_NOT_ACTIVE', '对话不属于当前工作区或已归档。');
    }
    const now = new Date().toISOString();
    const activate = this.db.transaction(() => {
      this.db.prepare('UPDATE a9_sessions SET last_activated_at = ?, updated_at = ? WHERE session_id = ?')
        .run(now, now, sessionId);
      this.setActiveConversation(workspacePath, sessionId, now);
    });
    activate();
    return this.requireConversation(sessionId);
  }

  renameConversation(sessionId: string, title: string, workspacePath: string): A9ConversationRecord {
    if (typeof title !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(title)) {
      throw a9PersistenceError('A9_CONVERSATION_TITLE_INVALID', '对话名称不能为空或包含控制字符。');
    }
    const normalized = normalizeConversationTitle(title, 80);
    if (!normalized) throw a9PersistenceError('A9_CONVERSATION_TITLE_INVALID', '对话名称不能为空或包含控制字符。');
    const conversation = this.requireConversation(sessionId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)) {
      throw a9PersistenceError('A9_CONVERSATION_WORKSPACE_MISMATCH', '对话不属于当前工作区。');
    }
    this.db.prepare(`
      UPDATE a9_sessions SET title = ?, title_source = 'manual', updated_at = ? WHERE session_id = ?
    `).run(normalized, new Date().toISOString(), sessionId);
    return this.requireConversation(sessionId);
  }

  maybeSetAutomaticTitle(sessionId: string, title: string): A9ConversationRecord {
    const normalized = normalizeConversationTitle(title, 40) || '新对话';
    this.requireConversation(sessionId);
    this.db.prepare(`
      UPDATE a9_sessions SET title = ?, updated_at = ?
      WHERE session_id = ? AND title_source = 'auto' AND title = '新对话'
    `).run(normalized, new Date().toISOString(), sessionId);
    return this.requireConversation(sessionId);
  }

  archiveConversation(sessionId: string, fallbackSessionId?: string): A9ConversationRecord | null {
    const row = this.requireConversation(sessionId);
    if (this.getActiveConversationId(row.workspacePath) !== sessionId) {
      throw a9PersistenceError('A9_CONVERSATION_NOT_CURRENT', '只能归档当前对话。');
    }
    const archive = this.db.transaction(() => {
      const now = new Date().toISOString();
      this.db.prepare("UPDATE a9_sessions SET state = 'archived', updated_at = ? WHERE session_id = ?")
        .run(now, sessionId);
      this.dropConversationReminderKey(sessionId);
      const next = this.db.prepare(`
        SELECT session_id FROM a9_sessions
        WHERE workspace_path = ? AND state = 'active' AND session_id <> ?
        ORDER BY last_activated_at DESC, created_at DESC LIMIT 1
      `).get(row.workspacePath, sessionId) as any;
      if (next?.session_id) {
        this.setActiveConversation(row.workspacePath, next.session_id, now);
        return this.requireConversation(next.session_id);
      }
      if (fallbackSessionId) {
        this.db.prepare(`
          INSERT INTO a9_sessions
            (session_id, workspace_path, title, title_source, state, created_at, updated_at, last_activated_at, draft_ciphertext, metadata_json)
          VALUES (?, ?, '新对话', 'auto', 'active', ?, ?, ?, NULL, '{}')
        `).run(fallbackSessionId, row.workspacePath, now, now, now);
        this.setActiveConversation(row.workspacePath, fallbackSessionId, now);
        return this.requireConversation(fallbackSessionId);
      }
      this.db.prepare('DELETE FROM a9_workspace_conversation_state WHERE workspace_path = ?').run(row.workspacePath);
      return null;
    });
    return archive();
  }

  restoreConversation(sessionId: string, workspacePath: string): A9ConversationRecord {
    const row = this.requireConversation(sessionId);
    if (!sameWorkspacePath(row.workspacePath, workspacePath)) {
      throw a9PersistenceError('A9_CONVERSATION_WORKSPACE_MISMATCH', '对话不属于当前工作区。');
    }
    const activeCount = (this.db.prepare(`
      SELECT COUNT(*) AS n FROM a9_sessions WHERE workspace_path = ? AND state = 'active'
    `).get(row.workspacePath) as any)?.n ?? 0;
    if (row.state === 'archived' && Number(activeCount) >= A9_MAX_ACTIVE_CONVERSATIONS) {
      throw a9PersistenceError('A9_CONVERSATION_LIMIT', `每个工作区最多 ${A9_MAX_ACTIVE_CONVERSATIONS} 个未归档对话。`);
    }
    const now = new Date().toISOString();
    const restore = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE a9_sessions SET state = 'active', last_activated_at = ?, updated_at = ? WHERE session_id = ?
      `).run(now, now, sessionId);
      this.setActiveConversation(row.workspacePath, sessionId, now);
    });
    restore();
    return this.requireConversation(sessionId);
  }

  /** Bounded directory; does not open runtimes or restore execution. */
  listWorkspacePaths(): string[] {
    return (this.db.prepare('SELECT workspace_path, MAX(updated_at) AS recent FROM a9_sessions GROUP BY workspace_path ORDER BY recent DESC LIMIT 64').all() as any[])
      .map(row => row.workspace_path);
  }

  /** All reservations, including archived sessions and mode-only workspaces. */
  listReservedWorkspacePaths(): string[] {
    return (this.db.prepare('SELECT workspace_path FROM a9_workspaces UNION SELECT workspace_path FROM a9_sessions').all() as any[])
      .map(row => row.workspace_path);
  }

  getWorkspaceWorkdir(workspacePath: string): Record<string, unknown> | null {
    for (const item of this.listConversations(workspacePath)) {
      const workdir = this.getConversationMetadata(item.sessionId).workdir as any;
      if (workdir?.version === 1 && workdir.origin === 'auto') return workdir;
    }
    return null;
  }

  assertWorkdirChangeAllowed(sessionId: string, source: string, target?: string): void {
    const record = this.requireConversation(sessionId);
    if (!sameWorkspacePath(record.workspacePath, source)) {
      throw a9PersistenceError('A9_CONVERSATION_WORKSPACE_MISMATCH', '对话不属于当前工作区。');
    }
    if (this.listConversations(source).some(item => ['running', 'waiting_approval', 'waiting_input'].includes(item.activity))
      || this.listManagedProcesses(source).some(item => item.cleanupRequired || ['starting', 'running', 'running_unknown', 'identity_mismatch'].includes(item.lastProbeStatus || ''))) {
      throw a9PersistenceError('A9_CONVERSATION_BUSY', '请先结束任务及托管进程。');
    }
    if (target && !sameWorkspacePath(source, target)
      && this.listConversations(target).filter(item => item.state === 'active').length >= A9_MAX_ACTIVE_CONVERSATIONS) {
      throw a9PersistenceError('A9_CONVERSATION_LIMIT', '目标工作区未归档对话已达上限。');
    }
  }

  /** Caller has closed both affected runtimes. Never rewrite historical facts. */
  changeWorkdir(sessionId: string, source: string, target: string, rename: boolean): void {
    this.db.transaction(() => {
      this.assertWorkdirChangeAllowed(sessionId, source, target);
      if (this.db.prepare('SELECT 1 FROM a9_workspace_locks WHERE workspace_path IN (?, ?) LIMIT 1').get(source, target)) {
        throw a9PersistenceError('A9_WORKSPACE_LOCKED', '路径更新要求先关闭 Runtime。');
      }
      const now = new Date().toISOString();
      if (rename) {
        if (this.listReservedWorkspacePaths().some(value => value.toLowerCase() === target.toLowerCase())) {
          throw a9PersistenceError('A9_WORKDIR_NAME_CONFLICT', '目录名已被预留。');
        }
        this.db.prepare('UPDATE a9_workspaces SET workspace_path = ?, display_name = ?, updated_at = ? WHERE workspace_path = ?')
          .run(target, displayNameFor(target), now, source);
        this.db.prepare('UPDATE a9_sessions SET workspace_path = ?, updated_at = ? WHERE workspace_path = ?').run(target, now, source);
        this.db.prepare('UPDATE a9_workspace_conversation_state SET workspace_path = ?, updated_at = ? WHERE workspace_path = ?').run(target, now, source);
      } else {
        this.saveSession(sessionId, target, { workdir: { version: 1, origin: 'linked', createdAt: null } });
        const remaining = this.listConversations(source).find(item => item.state === 'active');
        if (remaining) this.setActiveConversation(source, remaining.sessionId, now);
        else this.db.prepare('DELETE FROM a9_workspace_conversation_state WHERE workspace_path = ?').run(source);
        this.setActiveConversation(target, sessionId, now);
        // saveSession merges all unrelated metadata; no history is migrated.
      }
    })();
  }

  listConversations(workspacePath: string): A9ConversationRecord[] {
    return (this.db.prepare(`
      SELECT s.*,
        CASE
          WHEN EXISTS (SELECT 1 FROM a9_approvals a WHERE a.session_id = s.session_id AND a.decision = 'pending') THEN 'waiting_approval'
          WHEN EXISTS (SELECT 1 FROM a9_events e WHERE e.session_id = s.session_id AND ${UNRESOLVED_QUESTION_EVENT}) THEN 'waiting_input'
          WHEN EXISTS (SELECT 1 FROM a9_tasks t WHERE t.session_id = s.session_id AND t.status = 'active') THEN 'running'
          WHEN EXISTS (SELECT 1 FROM a9_tasks t WHERE t.session_id = s.session_id AND t.status = 'interrupted') THEN 'interrupted'
          ELSE 'idle'
        END AS activity
      FROM a9_sessions s WHERE s.workspace_path = ?
      ORDER BY CASE WHEN s.state = 'active' THEN 0 ELSE 1 END,
        s.last_activated_at DESC, s.updated_at DESC
    `).all(workspacePath) as any[]).map(conversationFromRow);
  }

  getActiveConversationId(workspacePath: string): string | null {
    const row = this.db.prepare(`
      SELECT s.session_id FROM a9_workspace_conversation_state w
      JOIN a9_sessions s ON s.session_id = w.active_session_id
      WHERE w.workspace_path = ? AND s.workspace_path = ? AND s.state = 'active'
    `).get(workspacePath, workspacePath) as any;
    return typeof row?.session_id === 'string' ? row.session_id : null;
  }

  setConversationDraftCiphertext(sessionId: string, ciphertext: string | null): void {
    this.requireConversation(sessionId);
    this.db.prepare('UPDATE a9_sessions SET draft_ciphertext = ?, updated_at = ? WHERE session_id = ?')
      .run(ciphertext, new Date().toISOString(), sessionId);
  }

  getConversationDraftCiphertext(sessionId: string): string | null {
    const row = this.db.prepare('SELECT draft_ciphertext FROM a9_sessions WHERE session_id = ?').get(sessionId) as any;
    if (!row) throw a9PersistenceError('A9_CONVERSATION_NOT_FOUND', '未找到对话。');
    return typeof row.draft_ciphertext === 'string' ? row.draft_ciphertext : null;
  }

  getConversationMetadata(sessionId: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT metadata_json FROM a9_sessions WHERE session_id = ?').get(sessionId) as any;
    if (!row) throw a9PersistenceError('A9_CONVERSATION_NOT_FOUND', '未找到对话。');
    return safeParse(typeof row.metadata_json === 'string' ? row.metadata_json : '{}', { buffer: this.diagnosticBuffer, table: 'a9_sessions', rowId: sessionId });
  }

  mergeConversationMetadata(sessionId: string, patch: Record<string, unknown>): void {
    const metadata = { ...this.getConversationMetadata(sessionId), ...patch };
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ?, updated_at = ? WHERE session_id = ?')
      .run(JSON.stringify(metadata), new Date().toISOString(), sessionId);
  }

  getConversationModeOverride(sessionId: string): 'full_access' | 'read_only' | null {
    return parseConversationModeOverride(this.getConversationMetadata(sessionId).modeOverride);
  }

  setConversationModeOverride(
    sessionId: string,
    workspacePath: string,
    mode: 'full_access' | 'read_only' | null,
  ): 'full_access' | 'read_only' | null {
    const conversation = this.requireConversation(sessionId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)) {
      throw a9PersistenceError('A9_CONVERSATION_WORKSPACE_MISMATCH', '对话不属于当前工作区。');
    }
    if (mode !== null && mode !== 'full_access' && mode !== 'read_only') {
      throw a9PersistenceError('A9_CONVERSATION_MODE_INVALID', '对话权限模式必须是 full_access、read_only 或 null。');
    }
    const metadata = { ...this.getConversationMetadata(sessionId) };
    if (mode === null) delete metadata.modeOverride;
    else metadata.modeOverride = { version: 1, mode };
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ?, updated_at = ? WHERE session_id = ?')
      .run(JSON.stringify(metadata), new Date().toISOString(), sessionId);
    return mode;
  }

  getConversationInbox(sessionId: string): A9ConversationInbox {
    return parseConversationInbox(this.getConversationMetadata(sessionId).inbox);
  }

  /** Inbox timestamps never change the conversation's sorting timestamp. */
  mergeConversationInbox(sessionId: string, workspacePath: string,
    patch: Partial<Omit<A9ConversationInbox, 'version'>>): A9ConversationInbox {
    const conversation = this.requireConversation(sessionId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)) {
      throw a9PersistenceError('A9_CONVERSATION_WORKSPACE_MISMATCH', '对话不属于当前工作区。');
    }
    if (conversation.state === 'archived') {
      throw a9PersistenceError('A9_CONVERSATION_ARCHIVED', '已归档对话不能修改收件箱状态。');
    }
    const metadata = this.getConversationMetadata(sessionId);
    const previous = metadata.inbox;
    const inbox = { ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}),
      ...parseConversationInbox(previous), ...patch, version: 1 };
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?')
      .run(JSON.stringify({ ...metadata, inbox }), sessionId);
    return parseConversationInbox(inbox);
  }

  getConversationReminder(sessionId: string): A9ConversationReminder | null {
    return this.parseReminderOf(sessionId, this.getConversationMetadata(sessionId).reminder);
  }

  /**
   * Sets or replaces the single pending reminder. The new id invalidates every earlier
   * timer, toast and balloon that carries the old id. updated_at is not touched.
   */
  setConversationReminder(sessionId: string, workspacePath: string, dueAt: string,
    now: string = new Date().toISOString()): A9ConversationReminder {
    const conversation = this.requireReminderTarget(sessionId, workspacePath);
    if (typeof dueAt !== 'string' || !isIsoTimestamp(dueAt)) {
      throw a9PersistenceError('A9_REMINDER_TIME_INVALID', '提醒时间格式无效。');
    }
    const delta = Date.parse(dueAt) - Date.parse(now);
    if (delta <= 0) throw a9PersistenceError('A9_REMINDER_TIME_PAST', '提醒时间必须晚于当前时间。');
    if (delta > A9_REMINDER_MAX_AHEAD_MS) throw a9PersistenceError('A9_REMINDER_TIME_INVALID', '提醒时间最多设为未来 366 天。');
    const reminder: A9ConversationReminder = { version: 1, id: crypto.randomUUID(), dueAt: new Date(dueAt).toISOString(),
      createdAt: now, status: 'pending', firedAt: null, notifiedAt: null };
    this.writeReminder(conversation.sessionId, reminder);
    return reminder;
  }

  /** Cancel, wake and acknowledge all drop the record; a stale id never touches a newer reminder. */
  clearConversationReminder(sessionId: string, workspacePath: string, reminderId: string,
    reason: 'cancel' | 'wake' | 'ack', now: string = new Date().toISOString()): A9ConversationReminder {
    this.requireReminderTarget(sessionId, workspacePath);
    const current = this.getConversationReminder(sessionId);
    if (!current || current.id !== reminderId) {
      throw a9PersistenceError('A9_REMINDER_STALE', '提醒已变化或已失效，请刷新后重试。');
    }
    if (reason === 'ack' && current.status !== 'due') {
      throw a9PersistenceError('A9_REMINDER_NOT_DUE', '提醒尚未到期。');
    }
    const metadata = { ...this.getConversationMetadata(sessionId) };
    delete metadata.reminder;
    if (reason === 'wake') {
      const previous = metadata.inbox;
      metadata.inbox = { ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}),
        ...parseConversationInbox(previous), settledAt: null, activeSince: now, version: 1 };
    }
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(JSON.stringify(metadata), sessionId);
    return current;
  }

  /**
   * Persists the due transition before any notification is attempted. Returns null when the
   * reminder was changed, cancelled or woken in the meantime, so a stale timer never notifies.
   */
  markConversationReminderDue(sessionId: string, reminderId: string,
    now: string = new Date().toISOString()): A9ConversationReminder | null {
    const current = this.getConversationReminder(sessionId);
    if (!current || current.id !== reminderId || current.status !== 'pending' || Date.parse(current.dueAt) > Date.parse(now)) return null;
    const metadata = { ...this.getConversationMetadata(sessionId) };
    const due: A9ConversationReminder = { ...current, status: 'due', firedAt: now };
    const previous = metadata.inbox;
    // A due conversation leaves the 稍后提醒 folder, is no longer manually settled and counts as fresh activity.
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(JSON.stringify({ ...metadata, reminder: due,
      inbox: { ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}),
        ...parseConversationInbox(previous), settledAt: null, activeSince: now, version: 1 } }), sessionId);
    return due;
  }

  markConversationReminderNotified(sessionId: string, reminderId: string,
    now: string = new Date().toISOString()): boolean {
    const current = this.getConversationReminder(sessionId);
    if (!current || current.id !== reminderId || current.status !== 'due' || current.notifiedAt) return false;
    const metadata = this.getConversationMetadata(sessionId);
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?')
      .run(JSON.stringify({ ...metadata, reminder: { ...current, notifiedAt: now } }), sessionId);
    return true;
  }

  /**
   * Bounded scan of every active conversation that carries a reminder, in any workspace. Records are ordered by due
   * time, so the reminders closest to firing are always kept; if more than the limit exist, the rest are not read and
   * a structured diagnostic (A9_REMINDER_LIST_TRUNCATED) is added to the persistence diagnostics shown in the UI.
   */
  listConversationReminders(): A9ReminderRecord[] {
    const rows = this.db.prepare(`
      SELECT session_id, workspace_path, title, metadata_json FROM a9_sessions
      WHERE state = 'active'
        AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.reminder.version') END = 1
      ORDER BY json_extract(metadata_json, '$.reminder.dueAt'), session_id LIMIT ?
    `).all(A9_REMINDER_LIST_LIMIT + 1) as any[];
    if (rows.length > A9_REMINDER_LIST_LIMIT) {
      rows.length = A9_REMINDER_LIST_LIMIT;
      this.diagnosticBuffer.add({ code: 'A9_REMINDER_LIST_TRUNCATED',
        detail: `More than ${A9_REMINDER_LIST_LIMIT} reminders exist; only the earliest ${A9_REMINDER_LIST_LIMIT} are scheduled.`,
        count: 1, table: 'a9_sessions', rowId: '' });
    }
    const out: A9ReminderRecord[] = [];
    for (const row of rows) {
      const metadata = safeParse(String(row.metadata_json), { buffer: this.diagnosticBuffer, table: 'a9_sessions', rowId: row.session_id });
      const reminder = this.parseReminderOf(row.session_id, metadata.reminder);
      if (reminder) out.push({ sessionId: row.session_id, workspacePath: row.workspace_path, title: row.title, reminder });
    }
    return out;
  }

  /** Identity of the item that currently needs the user, so a notification fires once per new item. */
  getConversationAttentionKey(sessionId: string): string | null {
    const approval = this.db.prepare(`SELECT approval_id FROM a9_approvals WHERE session_id = ? AND decision = 'pending'
      ORDER BY created_at DESC, approval_id DESC LIMIT 1`).get(sessionId) as any;
    if (approval && typeof approval.approval_id === 'string') return `approval:${approval.approval_id}`;
    const question = this.db.prepare(`SELECT MAX(e.id) AS id FROM a9_events e WHERE e.session_id = ? AND ${UNRESOLVED_QUESTION_EVENT}`)
      .get(sessionId) as any;
    return question && question.id !== null && question.id !== undefined ? `question:${question.id}` : null;
  }

  private requireReminderTarget(sessionId: string, workspacePath: string): A9ConversationRecord {
    const conversation = this.requireConversation(sessionId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)) {
      throw a9PersistenceError('A9_CONVERSATION_WORKSPACE_MISMATCH', '对话不属于当前工作区。');
    }
    if (conversation.state === 'archived') {
      throw a9PersistenceError('A9_CONVERSATION_ARCHIVED', '已归档对话不能设置提醒。');
    }
    return conversation;
  }

  private writeReminder(sessionId: string, reminder: A9ConversationReminder): void {
    const metadata = this.getConversationMetadata(sessionId);
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?')
      .run(JSON.stringify({ ...metadata, reminder }), sessionId);
  }

  private dropConversationReminderKey(sessionId: string): void {
    const metadata = { ...this.getConversationMetadata(sessionId) };
    if (!('reminder' in metadata)) return;
    delete metadata.reminder;
    this.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(JSON.stringify(metadata), sessionId);
  }

  private parseReminderOf(sessionId: string, value: unknown): A9ConversationReminder | null {
    if (value === undefined || value === null) return null;
    const parsed = parseConversationReminder(value);
    if (!parsed) {
      this.diagnosticBuffer.add({ code: 'A9_REMINDER_INVALID', detail: 'Persisted reminder is invalid and is ignored.',
        count: 1, table: 'a9_sessions', rowId: sessionId });
    }
    return parsed;
  }

  getConversationInboxSummary(sessionId: string): {
    settledAt: string | null; lastVisitedAt: string | null; lastCompletedAt: string | null; lastActivityAt: string;
  } {
    const inbox = this.getConversationInbox(sessionId);
    const row = this.db.prepare(`
      SELECT s.created_at,
        (SELECT MAX(updated_at) FROM a9_runs WHERE session_id = s.session_id AND status = 'completed') AS completed_at,
        (SELECT MAX(created_at) FROM a9_runs WHERE session_id = s.session_id) AS started_at,
        (SELECT MAX(updated_at) FROM a9_runs WHERE session_id = s.session_id AND status <> 'active') AS ended_at,
        (SELECT MAX(created_at) FROM a9_approvals WHERE session_id = s.session_id AND decision = 'pending') AS approval_at,
        (SELECT MAX(created_at) FROM a9_events WHERE session_id = s.session_id
          AND event_type IN ('approval_required', 'question_pending')) AS pending_at
      FROM a9_sessions s WHERE s.session_id = ?
    `).get(sessionId) as any;
    const activity = [row.started_at, row.ended_at, row.approval_at, row.pending_at,
      inbox.activeSince, inbox.lastVisitedAt].filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)));
    activity.sort((left, right) => Date.parse(right) - Date.parse(left));
    return { settledAt: inbox.settledAt, lastVisitedAt: inbox.lastVisitedAt,
      lastCompletedAt: row.completed_at || null, lastActivityAt: activity[0] || row.created_at };
  }

  private requireConversation(sessionId: string): A9ConversationRecord {
    const row = this.db.prepare(`
      SELECT s.*,
        CASE
          WHEN EXISTS (SELECT 1 FROM a9_approvals a WHERE a.session_id = s.session_id AND a.decision = 'pending') THEN 'waiting_approval'
          WHEN EXISTS (SELECT 1 FROM a9_events e WHERE e.session_id = s.session_id AND ${UNRESOLVED_QUESTION_EVENT}) THEN 'waiting_input'
          WHEN EXISTS (SELECT 1 FROM a9_tasks t WHERE t.session_id = s.session_id AND t.status = 'active') THEN 'running'
          WHEN EXISTS (SELECT 1 FROM a9_tasks t WHERE t.session_id = s.session_id AND t.status = 'interrupted') THEN 'interrupted'
          ELSE 'idle'
        END AS activity
      FROM a9_sessions s WHERE s.session_id = ?
    `).get(sessionId) as any;
    if (!row) throw a9PersistenceError('A9_CONVERSATION_NOT_FOUND', '未找到对话。');
    return conversationFromRow(row);
  }

  private setActiveConversation(workspacePath: string, sessionId: string, now: string): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO a9_workspace_conversation_state (workspace_path, active_session_id, updated_at)
      VALUES (?, ?, ?)
    `).run(workspacePath, sessionId, now);
  }

  private sessionHasFacts(sessionId: string): boolean {
    for (const table of ['a9_tasks', 'a9_turns', 'a9_runs', 'a9_checkpoints', 'a9_approvals', 'a9_events']) {
      const row = this.db.prepare(`SELECT 1 AS present FROM ${table} WHERE session_id = ? LIMIT 1`).get(sessionId);
      if (row) return true;
    }
    return false;
  }

  upsertTask(taskId: string, sessionId: string, status: 'active' | 'completed' | 'failed' | 'cancelled' | 'interrupted'): void {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT task_id FROM a9_tasks WHERE task_id = ?').get(taskId);
    if (existing) {
      this.db.prepare('UPDATE a9_tasks SET status = ?, updated_at = ? WHERE task_id = ?').run(status, now, taskId);
    } else {
      this.db.prepare('INSERT INTO a9_tasks (task_id, session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(taskId, sessionId, status, now, now);
    }
  }

  upsertTurn(
    turnId: string,
    taskId: string,
    sessionId: string,
    status: 'active' | 'completed' | 'completed_with_warnings' | 'blocked' | 'failed' | 'cancelled' | 'interrupted',
    outcome: Record<string, unknown> = {},
  ): void {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT turn_id FROM a9_turns WHERE turn_id = ?').get(turnId);
    if (existing) {
      this.db.prepare('UPDATE a9_turns SET status = ?, outcome_json = ?, updated_at = ? WHERE turn_id = ?')
        .run(status, JSON.stringify(outcome), now, turnId);
    } else {
      this.db.prepare('INSERT INTO a9_turns (turn_id, task_id, session_id, status, outcome_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(turnId, taskId, sessionId, status, JSON.stringify(outcome), now, now);
    }
  }

  upsertRun(runId: string, turnId: string, sessionId: string, status: 'active' | 'completed' | 'failed' | 'cancelled' | 'interrupted'): void {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT run_id FROM a9_runs WHERE run_id = ?').get(runId);
    if (existing) {
      this.db.prepare('UPDATE a9_runs SET status = ?, updated_at = ? WHERE run_id = ?').run(status, now, runId);
    } else {
      this.db.prepare('INSERT INTO a9_runs (run_id, turn_id, session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(runId, turnId, sessionId, status, now, now);
    }
  }

  /**
   * 重启恢复：把所有 active 任务/Turn/Run 标记为 interrupted，返回事实清单。
   * 只记录事实，不自动重放任何模型、Shell、Git 或审批动作。
   */
  markInterruptionsOnRestart(): Array<{ kind: 'task' | 'turn' | 'run'; id: string }> {
    const now = new Date().toISOString();
    const interrupted: Array<{ kind: 'task' | 'turn' | 'run'; id: string }> = [];
    const tasks = this.db.prepare("SELECT task_id FROM a9_tasks WHERE status = 'active'").all() as any[];
    for (const row of tasks) {
      this.db.prepare('UPDATE a9_tasks SET status = ?, updated_at = ? WHERE task_id = ?').run('interrupted', now, row.task_id);
      interrupted.push({ kind: 'task', id: row.task_id });
    }
    const turns = this.db.prepare("SELECT turn_id FROM a9_turns WHERE status = 'active'").all() as any[];
    for (const row of turns) {
      this.db.prepare('UPDATE a9_turns SET status = ?, updated_at = ? WHERE turn_id = ?').run('interrupted', now, row.turn_id);
      interrupted.push({ kind: 'turn', id: row.turn_id });
    }
    const runs = this.db.prepare("SELECT run_id FROM a9_runs WHERE status = 'active'").all() as any[];
    for (const row of runs) {
      this.db.prepare('UPDATE a9_runs SET status = ?, updated_at = ? WHERE run_id = ?').run('interrupted', now, row.run_id);
      interrupted.push({ kind: 'run', id: row.run_id });
    }
    // 重启前的审批不得重放。保留历史行，但终态标记为 interrupted。
    this.db.prepare(`
      UPDATE a9_approvals SET decision = 'interrupted', decided_at = ? WHERE decision = 'pending'
    `).run(now);
    return interrupted;
  }

  /** A9-32: derive recovery from durable lifecycle/tool facts, never assistant prose. */
  getTaskRecovery(workspacePath: string, sessionId: string, taskId: string): A9TaskRecovery | null {
    const conversation = this.requireConversation(sessionId);
    const active = this.db.prepare('SELECT active_session_id FROM a9_workspace_conversation_state WHERE workspace_path = ?').get(workspacePath) as any;
    if (conversation.workspacePath !== workspacePath || conversation.state !== 'active' || active?.active_session_id !== sessionId) {
      throw a9PersistenceError('A9_CONTINUE_IDENTITY_MISMATCH', '继续仅允许当前工作区的活动对话。');
    }
    const task = this.db.prepare('SELECT * FROM a9_tasks WHERE task_id = ? AND session_id = ?').get(taskId, sessionId) as any;
    if (!task) throw a9PersistenceError('A9_CONTINUE_IDENTITY_MISMATCH', '任务不属于当前对话。');
    const turn = this.db.prepare('SELECT * FROM a9_turns WHERE task_id = ? AND session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(taskId, sessionId) as any;
    if (!turn || turn.status !== 'interrupted' || task.status !== 'interrupted') return null;
    const rows = this.db.prepare("SELECT e.id, e.turn_id, e.event_type, e.payload_json FROM a9_events e JOIN a9_turns t ON t.turn_id = e.turn_id WHERE e.session_id = ? AND t.task_id = ? AND e.event_type IN ('tool_start','tool_end','external.changes') ORDER BY e.id LIMIT 1001").all(sessionId, taskId) as any[];
    if (rows.length > 1000) throw a9PersistenceError('A9_RECOVERY_FACTS_LIMIT', '恢复事实超出有界窗口，禁止省略未知结果后继续。');
    const started = new Map<string, any>();
    const confirmedSteps: string[] = [];
    const changes: string[] = [];
    const sideEffects = new Set(['write','edit','copy','move','delete','shell','start_process','stop_process']);
    for (const row of rows) {
      const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as any;
      const data = payload.data || payload;
      if (row.event_type === 'tool_start' && typeof data.callId === 'string') started.set(`${row.turn_id}:${data.callId}`, data);
      if (row.event_type === 'tool_end' && typeof data.callId === 'string') {
        const key = `${row.turn_id}:${data.callId}`;
        // A side effect that ended with unconfirmed process-tree cleanup may still change files: keep it unknown.
        if (!(data.residueRisk === true && sideEffects.has(started.get(key)?.toolName))) started.delete(key);
        // Record only audited completion identity/status. Raw output/commands are not authorization.
        confirmedSteps.push(`${String(data.toolName || 'tool').slice(0, 40)}: ${data.error || data.residueRisk || /"error"\s*:/.test(String(data.result || '')) ? 'result_unknown' : 'recorded'}`);
      }
      if (row.event_type === 'external.changes' && Array.isArray(data.changes)) {
        for (const change of data.changes) if (typeof change.path === 'string') changes.push(change.path.slice(0, 512));
      }
    }
    const unknownResults = [...started.values()].filter((data) => sideEffects.has(data.toolName)).map((data) => ({
      toolName: String(data.toolName), callId: String(data.callId), status: 'result_unknown' as const,
      paths: ['path','source','destination'].map((key) => data.args?.[key]).filter((value) => typeof value === 'string').map((value: string) => value.slice(0, 512)),
    }));
    const request = this.db.prepare("SELECT id, payload_json FROM a9_events WHERE session_id = ? AND event_type = 'conversation.request' AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.interruptedTurnId') IS NULL AND json_extract(payload_json, '$.taskId') = ? ORDER BY id LIMIT 1").get(sessionId, taskId) as any;
    const checkpoint = this.db.prepare('SELECT payload_json FROM a9_checkpoints WHERE session_id = ? AND turn_id = ?').get(sessionId, turn.turn_id) as any;
    const checkpointPayload = checkpoint ? safeParse(checkpoint.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_checkpoints', rowId: turn.turn_id }) as any : {};
    if (Array.isArray(checkpointPayload.externalChanges)) {
      for (const change of checkpointPayload.externalChanges) if (typeof change.path === 'string') changes.push(change.path.slice(0, 512));
    }
    const requestPayload = request ? safeParse(request.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: request.id }) as any : {};
    const originalGoal = typeof requestPayload.requestPrompt === 'string' ? requestPayload.requestPrompt.slice(0, 2000) : '';
    if (!originalGoal) throw a9PersistenceError('A9_RECOVERY_GOAL_UNAVAILABLE', '原用户目标不可核验，请输入新的任务要求。');
    const answeredQuestionRow = this.db.prepare(`SELECT id, payload_json FROM a9_events e WHERE e.session_id = ?
      AND e.event_type = 'question_pending'
      AND EXISTS (SELECT 1 FROM a9_events r WHERE r.session_id = e.session_id
        AND r.event_type = 'question_resolved'
        AND json_extract(r.payload_json, '$.questionId') = json_extract(e.payload_json, '$.questionId')
        AND json_extract(r.payload_json, '$.revision') = json_extract(e.payload_json, '$.revision')
        AND json_extract(r.payload_json, '$.decision') = 'answered')
      ORDER BY e.id DESC LIMIT 1`).get(sessionId) as any;
    const answeredQuestionPayload = answeredQuestionRow ? safeParse(answeredQuestionRow.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: answeredQuestionRow.id }) as any : null;
    const answerRow = answeredQuestionPayload ? this.db.prepare(`SELECT id, payload_json FROM a9_events WHERE session_id = ?
      AND event_type = 'question_resolved'
      AND json_extract(payload_json, '$.questionId') = ?
      AND json_extract(payload_json, '$.revision') = ?
      AND json_extract(payload_json, '$.decision') = 'answered'
      ORDER BY id DESC LIMIT 1`).get(sessionId, answeredQuestionPayload.questionId, answeredQuestionPayload.revision) as any : null;
    const answerPayload = answerRow ? safeParse(answerRow.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: answerRow.id }) as any : null;
    const recoveryRevision = crypto.createHash('sha256').update(JSON.stringify({ workspacePath, sessionId, task, turn, rows, checkpoint }), 'utf8').digest('hex');
    return { conversationId: sessionId, taskId, interruptedTurnId: turn.turn_id, recoveryRevision, originalGoal,
      confirmedSteps: confirmedSteps.slice(-12), changedPaths: [...new Set(changes)].slice(-12),
      verification: checkpointPayload.verification === 'verified' ? 'historical_verified' : 'not_verified', unknownResults,
      ...(answeredQuestionPayload && typeof answerPayload?.answer === 'string'
        ? { answeredQuestion: {
          questionId: answeredQuestionPayload.questionId,
          revision: answeredQuestionPayload.revision,
          prompt: answeredQuestionPayload.prompt,
          answer: answerPayload.answer,
        } }
        : {}) };
  }

  listTaskRecoveries(workspacePath: string, sessionId: string): A9TaskRecovery[] {
    const rows = this.db.prepare("SELECT task_id FROM a9_tasks WHERE session_id = ? AND status = 'interrupted' ORDER BY updated_at DESC LIMIT 20").all(sessionId) as any[];
    return rows.map((row) => this.getTaskRecovery(workspacePath, sessionId, row.task_id)).filter((fact): fact is A9TaskRecovery => fact !== null);
  }

  findTaskContinuation(workspacePath: string, input: A9TaskContinueInput): { turnId: string; taskId: string; duplicate: boolean } | null {
    const owner = this.db.prepare('SELECT s.workspace_path, t.session_id FROM a9_tasks t JOIN a9_sessions s ON s.session_id = t.session_id WHERE t.task_id = ?').get(input.taskId) as any;
    const conversation = this.requireConversation(input.conversationId);
    const active = this.db.prepare('SELECT active_session_id FROM a9_workspace_conversation_state WHERE workspace_path = ?').get(workspacePath) as any;
    if (!owner || owner.workspace_path !== workspacePath || owner.session_id !== input.conversationId || conversation.state !== 'active' || active?.active_session_id !== input.conversationId) {
      throw a9PersistenceError('A9_CONTINUE_IDENTITY_MISMATCH', '继续身份不匹配。');
    }
    const row = this.db.prepare(`SELECT turn_id FROM a9_events WHERE session_id = ? AND event_type = 'task_continue_requested'
      AND json_extract(payload_json, '$.schemaVersion') = 1 AND json_extract(payload_json, '$.taskId') = ?
      AND json_extract(payload_json, '$.interruptedTurnId') = ? AND json_extract(payload_json, '$.recoveryRevision') = ? LIMIT 1`)
      .get(input.conversationId, input.taskId, input.interruptedTurnId, input.recoveryRevision) as any;
    // Event retention must not erase a committed key while its Turn still exists.
    const durable = row || this.db.prepare(`SELECT turn_id FROM a9_turns WHERE session_id = ? AND task_id = ?
      AND ((json_extract(outcome_json, '$.interruptedTurnId') = ? AND json_extract(outcome_json, '$.recoveryRevision') = ?)
        OR (json_extract(outcome_json, '$.continuation.interruptedTurnId') = ? AND json_extract(outcome_json, '$.continuation.recoveryRevision') = ?))
      ORDER BY created_at LIMIT 1`).get(input.conversationId, input.taskId, input.interruptedTurnId, input.recoveryRevision, input.interruptedTurnId, input.recoveryRevision) as any;
    return durable ? { turnId: durable.turn_id, taskId: input.taskId, duplicate: true } : null;
  }

  /** The workspace writer owns this transaction; intent, new Turn and request commit together. */
  requestTaskContinuation(workspacePath: string, input: A9TaskContinueInput, turnId: string, requestPrompt: string): { turnId: string; taskId: string; duplicate: boolean } {
    return this.db.transaction(() => {
      const duplicate = this.findTaskContinuation(workspacePath, input);
      if (duplicate) return duplicate;
      const fact = this.getTaskRecovery(workspacePath, input.conversationId, input.taskId);
      if (!fact || fact.interruptedTurnId !== input.interruptedTurnId || fact.recoveryRevision !== input.recoveryRevision) {
        throw a9PersistenceError('A9_CONTINUE_REVISION_MISMATCH', '恢复事实已变化，请刷新中断卡。');
      }
      const busy = this.db.prepare(`SELECT 1 FROM a9_tasks WHERE session_id = ? AND status = 'active'
        UNION ALL SELECT 1 FROM a9_approvals WHERE session_id = ? AND decision = 'pending' LIMIT 1`).get(input.conversationId, input.conversationId);
      if (busy) throw a9PersistenceError('A9_TURN_ALREADY_ACTIVE', '当前对话仍有活动任务或待审批。');
      this.upsertTurn(turnId, input.taskId, input.conversationId, 'active', { schemaVersion: 1, interruptedTurnId: input.interruptedTurnId, recoveryRevision: input.recoveryRevision });
      this.upsertRun(`run-${turnId}`, turnId, input.conversationId, 'active');
      this.upsertTask(input.taskId, input.conversationId, 'active');
      this.recordModelEvent(input.conversationId, turnId, 'task_continue_requested', { schemaVersion: 1, ...input, continuationTurnId: turnId });
      return { turnId, taskId: input.taskId, duplicate: false };
    })();
  }

  listInterruptions(sessionId?: string): Array<{ kind: 'task' | 'turn' | 'run'; id: string; sessionId: string }> {
    const result: Array<{ kind: 'task' | 'turn' | 'run'; id: string; sessionId: string }> = [];
    const suffix = sessionId ? ' AND session_id = ?' : '';
    const args = sessionId ? [sessionId] : [];
    for (const row of this.db.prepare(`SELECT task_id, session_id FROM a9_tasks WHERE status = 'interrupted'${suffix}`).all(...args) as any[]) {
      result.push({ kind: 'task', id: row.task_id, sessionId: row.session_id });
    }
    for (const row of this.db.prepare(`SELECT turn_id, session_id FROM a9_turns WHERE status = 'interrupted'${suffix}`).all(...args) as any[]) {
      result.push({ kind: 'turn', id: row.turn_id, sessionId: row.session_id });
    }
    for (const row of this.db.prepare(`SELECT run_id, session_id FROM a9_runs WHERE status = 'interrupted'${suffix}`).all(...args) as any[]) {
      result.push({ kind: 'run', id: row.run_id, sessionId: row.session_id });
    }
    return result;
  }

  // ---------------------------------------------------------------------
  // Checkpoint / 审批 / 后台进程事实
  // ---------------------------------------------------------------------

  saveCheckpoint(checkpoint: { turnId: string; sessionId: string; payload: Record<string, unknown> }): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT OR REPLACE INTO a9_checkpoints (turn_id, session_id, created_at, payload_json)
      VALUES (?, ?, ?, ?)
    `).run(checkpoint.turnId, checkpoint.sessionId, now, JSON.stringify(checkpoint.payload));
  }

  getCheckpoint(turnId: string): { turnId: string; sessionId: string; createdAt: string; payload: Record<string, unknown> } | null {
    const row = this.db.prepare('SELECT * FROM a9_checkpoints WHERE turn_id = ?').get(turnId) as any;
    if (!row) return null;
    return {
      turnId: row.turn_id,
      sessionId: row.session_id,
      createdAt: row.created_at,
      payload: safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_checkpoints', rowId: row.turn_id }),
    };
  }

  listCheckpoints(sessionId: string): Array<{ turnId: string; createdAt: string }> {
    return (this.db.prepare('SELECT turn_id, created_at FROM a9_checkpoints WHERE session_id = ? ORDER BY created_at ASC, turn_id ASC').all(sessionId) as any[])
      .map((r) => ({ turnId: r.turn_id, createdAt: r.created_at }));
  }

  listRecentCheckpoints(sessionId: string, limit: number): { checkpoints: Array<{ turnId: string; createdAt: string }>; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) AS total FROM a9_checkpoints WHERE session_id = ?').get(sessionId) as { total: number }).total;
    const rows = this.db.prepare(`
      SELECT turn_id, created_at FROM a9_checkpoints WHERE session_id = ?
      ORDER BY created_at DESC, turn_id DESC LIMIT ?
    `).all(sessionId, limit) as Array<{ turn_id: string; created_at: string }>;
    return { checkpoints: rows.reverse().map((row) => ({ turnId: row.turn_id, createdAt: row.created_at })), total };
  }

  listCheckpointPage(sessionId: string, options: { before?: { createdAt: string; turnId: string }; limit: number }): {
    checkpoints: Array<{ turnId: string; createdAt: string }>;
    total: number;
    hasMore: boolean;
    nextBefore: { createdAt: string; turnId: string } | null;
  } {
    const total = (this.db.prepare('SELECT COUNT(*) AS total FROM a9_checkpoints WHERE session_id = ?').get(sessionId) as { total: number }).total;
    const beforeClause = options.before
      ? 'AND (created_at < ? OR (created_at = ? AND turn_id < ?))' : '';
    const args: Array<string | number> = [sessionId];
    if (options.before) args.push(options.before.createdAt, options.before.createdAt, options.before.turnId);
    args.push(options.limit + 1);
    const rows = this.db.prepare(`
      SELECT turn_id, created_at FROM a9_checkpoints WHERE session_id = ? ${beforeClause}
      ORDER BY created_at DESC, turn_id DESC LIMIT ?
    `).all(...args) as Array<{ turn_id: string; created_at: string }>;
    const hasMore = rows.length > options.limit;
    if (hasMore) rows.pop();
    const oldest = rows[rows.length - 1];
    return {
      checkpoints: rows.reverse().map((row) => ({ turnId: row.turn_id, createdAt: row.created_at })),
      total,
      hasMore,
      nextBefore: hasMore && oldest ? { createdAt: oldest.created_at, turnId: oldest.turn_id } : null,
    };
  }

  /**
   * Reconcile durable workspace checkpoint manifests after a crash. Only an
   * interrupted Turn already bound to the same workspace may gain the missing
   * SQLite projection; completed/foreign/unknown Turns are ignored. The
   * workspace manifest remains the source of file-level undo facts.
   */
  /**
   * Turns of this workspace that a restart marked interrupted before their final
   * checkpoint row was written. Startup recovery reads only these manifests
   * instead of loading the whole checkpoint history (A9-21 M1).
   */
  findInterruptedWorkspaceTurnsNeedingCheckpoint(workspacePath: string): string[] {
    const rows = this.db.prepare(`
      SELECT t.turn_id
      FROM a9_turns t
      JOIN a9_sessions s ON s.session_id = t.session_id
      LEFT JOIN a9_checkpoints c ON c.turn_id = t.turn_id
      WHERE t.status = 'interrupted'
        AND s.workspace_path = ?
        AND c.turn_id IS NULL
      ORDER BY t.created_at ASC, t.turn_id ASC
    `).all(workspacePath) as Array<{ turn_id: string }>;
    return rows.map((row) => row.turn_id);
  }

  reconcileInterruptedWorkspaceCheckpoints(workspacePath: string, turnIds: string[]): string[] {
    const candidates = Array.from(new Set(turnIds.filter((turnId) => typeof turnId === 'string' && turnId.length > 0)));
    const recovered: string[] = [];
    const reconcile = this.db.transaction(() => {
      const find = this.db.prepare(`
        SELECT t.turn_id, t.session_id
        FROM a9_turns t
        JOIN a9_sessions s ON s.session_id = t.session_id
        LEFT JOIN a9_checkpoints c ON c.turn_id = t.turn_id
        WHERE t.turn_id = ? AND t.status = 'interrupted'
          AND s.workspace_path = ? AND c.turn_id IS NULL
      `);
      const insert = this.db.prepare(`
        INSERT INTO a9_checkpoints (turn_id, session_id, created_at, payload_json)
        VALUES (?, ?, ?, ?)
      `);
      for (const turnId of candidates) {
        const row = find.get(turnId, workspacePath) as any;
        if (!row) continue;
        const now = new Date().toISOString();
        insert.run(turnId, row.session_id, now, JSON.stringify({
          schemaVersion: 1,
          outcome: 'interrupted',
          verification: 'not_applicable',
          finalMessage: 'Turn interrupted before its final SQLite checkpoint was committed. Workspace undo facts were recovered from the durable manifest.',
          toolCallsExecuted: 0,
          externalChanges: [],
          recoveredFromWorkspaceManifest: true,
        }));
        recovered.push(turnId);
      }
    });
    reconcile();
    return recovered;
  }

  /**
   * Rebuilds the local conversation surface from persisted facts. This is a
   * read-only projection: callers may render it after restart, but must never
   * replay the prompt, model request, tools, approvals, or side effects.
   */
  listConversationFacts(sessionId: string, limit?: number): Array<{
    taskId: string;
    turnId: string | null;
    requestPrompt: string;
    outcome: string;
    verification: string;
    finalMessage: string;
    createdAt: string;
    updatedAt: string;
    providerContextGeneration?: number;
  }> {
    const cappedLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(Math.floor(limit as number), 1000))
      : undefined;
    const taskRows = this.db.prepare(
      'SELECT task_id, status, created_at, updated_at FROM a9_tasks WHERE session_id = ?',
    ).all(sessionId) as any[];
    const tasks = new Map(taskRows.map((row) => [row.task_id, row]));
    const requestRows = this.db.prepare(`
      SELECT id, payload_json, created_at FROM a9_events
      WHERE session_id = ? AND kind = 'model' AND event_type = 'conversation.request' AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.interruptedTurnId') IS NULL
      ORDER BY id DESC${cappedLimit ? ' LIMIT ?' : ''}
    `).all(...(cappedLimit ? [sessionId, cappedLimit] : [sessionId])) as any[];
    const checkpointRows = this.db.prepare(`
      SELECT c.turn_id, c.created_at, c.payload_json, t.task_id, t.status, t.outcome_json AS turn_payload
      FROM a9_checkpoints c
      LEFT JOIN a9_turns t ON t.turn_id = c.turn_id
      WHERE c.session_id = ?
      ORDER BY c.created_at DESC, c.turn_id DESC${cappedLimit ? ' LIMIT ?' : ''}
    `).all(...(cappedLimit ? [sessionId, cappedLimit] : [sessionId])) as any[];

    const facts = new Map<string, any>();
    for (const row of requestRows.reverse()) {
      const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as any;
      if (!payload.taskId || typeof payload.requestPrompt !== 'string') continue;
      const task = tasks.get(payload.taskId);
      facts.set(payload.taskId, {
        taskId: payload.taskId,
        turnId: null,
        requestPrompt: payload.requestPrompt,
        outcome: task?.status === 'interrupted' ? 'interrupted' : task?.status || 'running',
        verification: 'not_applicable',
        finalMessage: '',
        createdAt: row.created_at,
        updatedAt: task?.updated_at || row.created_at,
      });
    }
    for (const row of checkpointRows.reverse()) {
      const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_checkpoints', rowId: row.turn_id }) as any;
      const taskId = row.task_id || `legacy:${row.turn_id}`;
      const existing = facts.get(taskId);
      facts.set(taskId, {
        taskId,
        turnId: row.turn_id,
        requestPrompt: existing?.requestPrompt || (!this.isContinuationTurn(row.turn_payload, row.turn_id) && typeof payload.requestPrompt === 'string' ? payload.requestPrompt : ''),
        outcome: payload.outcome || row.status || 'completed',
        verification: payload.verification || 'not_applicable',
        finalMessage: typeof payload.finalMessage === 'string' ? payload.finalMessage : '',
        createdAt: existing?.createdAt || row.created_at,
        updatedAt: row.created_at,
        ...(Number.isSafeInteger(payload.providerContextGeneration)
          ? { providerContextGeneration: payload.providerContextGeneration }
          : {}),
      });
    }
    const sorted = Array.from(facts.values())
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return cappedLimit ? sorted.slice(-cappedLimit) : sorted;
  }

  /**
   * A9-66 F-007: bounded, cooperative counterpart of listConversationFacts for
   * provider-context restoration. It reproduces the synchronous method's
   * merge exactly (request events by ascending id, then checkpoints by
   * ascending created_at/turn_id; later rows replace earlier facts of the same
   * task; ties keep first-insertion order; the same localeCompare ordering) but
   * reads the session in bounded SQL statements (existing-key pages over
   * a9_events, keyset pages over a9_checkpoints) and yields to the event loop
   * with setImmediate between statements. No statement returns more than
   * `batchRows` payload rows. SQLite metadata scans/sorts are not constant work.
   *
   * Instead of a fully sorted list it returns what restoration consumes: the
   * newest `maxRecent` complete rounds of the requested provider generation (in
   * ascending order) plus the exact complete and visible round counts, so
   * includedRounds/includedChars/omittedRounds/visibleRounds can be computed
   * identically to buildPersistedTextContext(listConversationFacts(...)).
   * The merge retains row references and ordering/completeness metadata per
   * task, not historical prompt/reply strings. Only the selected recent rows
   * are materialized. Metadata still scales with retained tasks/requests;
   * payload memory is one bounded row batch plus the selected recent rounds.
   */
  async scanConversationFactsAsync(sessionId: string, options: {
    providerContextGeneration: number; maxRecent?: number; batchRows?: number;
    signal?: { readonly aborted: boolean };
  }): Promise<{
    visibleRounds: number; completeRounds: number;
    recent: ReturnType<A9PersistenceManager['listConversationFacts']>;
  }> {
    const batchRows = options.batchRows ?? 256;
    const maxRecent = options.maxRecent ?? 20;
    if (!Number.isSafeInteger(batchRows) || batchRows < 1 || batchRows > 4096
        || !Number.isSafeInteger(maxRecent) || maxRecent < 1 || maxRecent > 1000) {
      throw a9PersistenceError('A9_PAYLOAD_INVALID', 'Invalid conversation scan batch');
    }
    const assertOpen = () => {
      if (options.signal?.aborted) throw a9PersistenceError('A9_CONTEXT_RESTORE_CANCELLED', 'Conversation context scan cancelled');
      if ((this.db as unknown as { open?: boolean }).open === false) {
        throw a9PersistenceError('A9_CONTEXT_RESTORE_INTERRUPTED', 'Database closed during conversation context scan');
      }
    };
    const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
    assertOpen();
    const facts = new Map<string, any>();
    const requestStatement = this.db.prepare(`
      SELECT id, created_at, CASE WHEN kind = 'model' AND event_type = 'conversation.request'
        AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.interruptedTurnId') IS NULL
        THEN payload_json END AS payload_json FROM a9_events
      WHERE session_id = ? AND id > ? AND id <= ?
      ORDER BY id ASC LIMIT ?
    `);
    const bounds = this.db.prepare('SELECT MIN(id) AS lo, MAX(id) AS hi FROM a9_events WHERE session_id = ?').get(sessionId) as any;
    if (bounds && typeof bounds.lo === 'number' && typeof bounds.hi === 'number') {
      let low = bounds.lo - 1;
      while (low < bounds.hi) {
        assertOpen();
        const rows = requestStatement.all(sessionId, low, bounds.hi, batchRows) as any[];
        for (const row of rows) {
          if (row.payload_json === null) continue;
          const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as any;
          if (!payload.taskId || typeof payload.requestPrompt !== 'string') continue;
          facts.set(payload.taskId, {
            taskId: payload.taskId,
            turnId: null,
            promptRef: payload.requestPrompt.length ? { eventId: row.id } : undefined,
            hasFinal: false,
            createdAt: row.created_at,
          });
        }
        if (rows.length) low = rows[rows.length - 1].id;
        await yieldTurn();
        if (rows.length < batchRows) break;
      }
    }
    const checkpointFirst = this.db.prepare(`
      SELECT c.turn_id, c.created_at, c.payload_json, t.task_id, t.status, t.outcome_json AS turn_payload
      FROM a9_checkpoints c
      LEFT JOIN a9_turns t ON t.turn_id = c.turn_id
      WHERE c.session_id = ?
      ORDER BY c.created_at ASC, c.turn_id ASC LIMIT ?`);
    const checkpointNext = this.db.prepare(`
      SELECT c.turn_id, c.created_at, c.payload_json, t.task_id, t.status, t.outcome_json AS turn_payload
      FROM a9_checkpoints c
      LEFT JOIN a9_turns t ON t.turn_id = c.turn_id
      WHERE c.session_id = ? AND (c.created_at > ? OR (c.created_at = ? AND c.turn_id > ?))
      ORDER BY c.created_at ASC, c.turn_id ASC LIMIT ?`);
    let cursor: { createdAt: string; turnId: string } | undefined;
    for (;;) {
      assertOpen();
      const rows = (cursor
        ? checkpointNext.all(sessionId, cursor.createdAt, cursor.createdAt, cursor.turnId, batchRows)
        : checkpointFirst.all(sessionId, batchRows)) as any[];
      for (const row of rows) {
        const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_checkpoints', rowId: row.turn_id }) as any;
        const taskId = row.task_id || `legacy:${row.turn_id}`;
        const existing = facts.get(taskId);
        facts.set(taskId, {
          taskId,
          turnId: row.turn_id,
          promptRef: existing?.promptRef || (!this.isContinuationTurn(row.turn_payload, row.turn_id)
            && typeof payload.requestPrompt === 'string' && payload.requestPrompt.length
            ? { turnId: row.turn_id } : undefined),
          hasFinal: typeof payload.finalMessage === 'string' && payload.finalMessage.length > 0,
          createdAt: existing?.createdAt || row.created_at,
          ...(Number.isSafeInteger(payload.providerContextGeneration)
            ? { providerContextGeneration: payload.providerContextGeneration }
            : {}),
        });
      }
      if (rows.length < batchRows) break;
      const last = rows[rows.length - 1];
      cursor = { createdAt: last.created_at, turnId: last.turn_id };
      await yieldTurn();
    }
    // Selection without a whole-history sort: the newest `maxRecent` complete
    // rounds under the synchronous order (createdAt localeCompare, then first
    // insertion order, as a stable sort would give).
    let completeRounds = 0;
    let recent: Array<{ fact: any; seq: number }> = [];
    let seq = 0;
    let processed = 0;
    const after = (a: { fact: any; seq: number }, b: { fact: any; seq: number }): boolean => {
      const order = String(a.fact.createdAt).localeCompare(String(b.fact.createdAt));
      return order !== 0 ? order > 0 : a.seq > b.seq;
    };
    for (const fact of facts.values()) {
      const entry = { fact, seq: seq += 1 };
      const generation = Number.isSafeInteger(fact.providerContextGeneration) ? fact.providerContextGeneration : 0;
      if (generation === options.providerContextGeneration
          && fact.promptRef && fact.hasFinal) {
        completeRounds += 1;
        let index = recent.length;
        while (index > 0 && after(recent[index - 1], entry)) index -= 1;
        recent.splice(index, 0, entry);
        if (recent.length > maxRecent) recent.shift();
      }
      processed += 1;
      if (processed % batchRows === 0) { await yieldTurn(); assertOpen(); }
    }
    assertOpen();
    const requestPayload = this.db.prepare('SELECT payload_json FROM a9_events WHERE session_id = ? AND id = ?');
    const checkpointPayload = this.db.prepare(`
      SELECT c.payload_json, c.created_at, t.status FROM a9_checkpoints c
      LEFT JOIN a9_turns t ON t.turn_id = c.turn_id WHERE c.session_id = ? AND c.turn_id = ?`);
    const selected: ReturnType<A9PersistenceManager['listConversationFacts']> = [];
    for (const { fact } of recent) {
      assertOpen();
      const row = checkpointPayload.get(sessionId, fact.turnId) as any;
      const promptRow = fact.promptRef.eventId !== undefined
        ? requestPayload.get(sessionId, fact.promptRef.eventId) as any
        : checkpointPayload.get(sessionId, fact.promptRef.turnId) as any;
      if (!row || !promptRow) throw a9PersistenceError('A9_CONTEXT_RESTORE_INTERRUPTED', 'Conversation rows changed during context scan');
      const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_checkpoints', rowId: fact.turnId }) as any;
      const prompt = safeParse(promptRow.payload_json, { buffer: this.diagnosticBuffer,
        table: fact.promptRef.eventId !== undefined ? 'a9_events' : 'a9_checkpoints',
        rowId: fact.promptRef.eventId ?? fact.promptRef.turnId }) as any;
      selected.push({ taskId: fact.taskId, turnId: fact.turnId,
        requestPrompt: typeof prompt.requestPrompt === 'string' ? prompt.requestPrompt : '',
        outcome: payload.outcome || row.status || 'completed', verification: payload.verification || 'not_applicable',
        finalMessage: typeof payload.finalMessage === 'string' ? payload.finalMessage : '',
        createdAt: fact.createdAt, updatedAt: row.created_at,
        ...(Number.isSafeInteger(fact.providerContextGeneration) ? { providerContextGeneration: fact.providerContextGeneration } : {}) });
      if (selected.length % batchRows === 0) await yieldTurn();
    }
    assertOpen();
    return { visibleRounds: facts.size, completeRounds, recent: selected };
  }

  /** A9-17: UI-only keyset paging. Only selected payloads cross into JS;
   * SQL still scans/sorts session metadata, so database work is not constant.
   * modern Provider restoration uses scanConversationFactsAsync; the full
   * synchronous listConversationFacts API remains for legacy callers. */
  listConversationFactPage(sessionId: string, options: {
    limit?: number; before?: { createdAt: string; taskId: string };
  } = {}): { facts: ReturnType<A9PersistenceManager['listConversationFacts']>;
    hasMore: boolean; nextBefore: { createdAt: string; taskId: string } | null } {
    const limit = options.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        (options.before && (typeof options.before.createdAt !== 'string' ||
          typeof options.before.taskId !== 'string' || !options.before.taskId))) {
      throw new Error('A9_CONVERSATION_PAGE_INVALID');
    }
    const before = options.before;
    const rows = this.db.prepare(`
      WITH requests AS (
        SELECT id, created_at,
          json_extract(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.taskId') AS task_id
        FROM a9_events WHERE session_id = ? AND kind = 'model' AND event_type = 'conversation.request' AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.interruptedTurnId') IS NULL
          AND json_type(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.requestPrompt') = 'text'
      ), latest_requests AS (
        SELECT task_id, MAX(id) AS request_id FROM requests
        WHERE typeof(task_id) = 'text' AND task_id <> '' GROUP BY task_id
      ), checkpoints AS (
        SELECT c.turn_id, c.created_at, COALESCE(t.task_id, 'legacy:' || c.turn_id) AS task_id,
          ROW_NUMBER() OVER (PARTITION BY COALESCE(t.task_id, 'legacy:' || c.turn_id)
            ORDER BY c.created_at DESC, c.turn_id DESC) AS ordinal
        FROM a9_checkpoints c LEFT JOIN a9_turns t ON t.turn_id = c.turn_id WHERE c.session_id = ?
      ), keys AS (
        SELECT task_id FROM latest_requests UNION SELECT task_id FROM checkpoints
      ), candidates AS (
        SELECT k.task_id, r.request_id, c.turn_id, COALESCE(e.created_at, c.created_at) AS created_at
        FROM keys k LEFT JOIN latest_requests r ON r.task_id = k.task_id
        LEFT JOIN a9_events e ON e.id = r.request_id
        LEFT JOIN checkpoints c ON c.task_id = k.task_id AND c.ordinal = 1
      ), page AS (
        SELECT * FROM candidates
        ${before ? 'WHERE created_at < ? OR (created_at = ? AND task_id < ?)' : ''}
        ORDER BY created_at DESC, task_id DESC LIMIT ?
      )
      SELECT p.*, e.payload_json AS request_payload, c.payload_json AS checkpoint_payload,
        c.created_at AS checkpoint_at, t.status AS task_status, t.updated_at AS task_updated,
        tr.status AS turn_status, tr.outcome_json AS turn_payload
      FROM page p LEFT JOIN a9_events e ON e.id = p.request_id
      LEFT JOIN a9_checkpoints c ON c.turn_id = p.turn_id AND c.session_id = ?
      LEFT JOIN a9_tasks t ON t.task_id = p.task_id AND t.session_id = ?
      LEFT JOIN a9_turns tr ON tr.turn_id = p.turn_id
      ORDER BY p.created_at DESC, p.task_id DESC
    `).all(sessionId, sessionId, ...(before ? [before.createdAt, before.createdAt, before.taskId] : []),
      limit + 1, sessionId, sessionId) as any[];
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    const last = selected[selected.length - 1];
    const facts = selected.reverse().map((row) => {
      const request = safeParse(row.request_payload || '{}', { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.request_id }) as any;
      const checkpoint = safeParse(row.checkpoint_payload || '{}', { buffer: this.diagnosticBuffer, table: 'a9_checkpoints', rowId: row.turn_id }) as any;
      return {
        taskId: row.task_id, turnId: row.turn_id || null,
        requestPrompt: (typeof request.requestPrompt === 'string' && request.requestPrompt)
          || (!this.isContinuationTurn(row.turn_payload, row.turn_id) && typeof checkpoint.requestPrompt === 'string' ? checkpoint.requestPrompt : ''),
        outcome: row.turn_id ? checkpoint.outcome || row.turn_status || 'completed' : row.task_status || 'running',
        verification: row.turn_id ? checkpoint.verification || 'not_applicable' : 'not_applicable',
        finalMessage: typeof checkpoint.finalMessage === 'string' ? checkpoint.finalMessage : '',
        createdAt: row.created_at, updatedAt: row.checkpoint_at || row.task_updated || row.created_at,
        ...(Number.isSafeInteger(checkpoint.providerContextGeneration)
          ? { providerContextGeneration: checkpoint.providerContextGeneration } : {}),
      };
    });
    return { facts, hasMore, nextBefore: hasMore && last ? { createdAt: last.created_at, taskId: last.task_id } : null };
  }

  /** ADR-0326: SQL filters and pages redacted visible text; no history arrays or writes.
   * The host projector must select visible fields BEFORE applying its secret filter. */
  private historyProjection(project: (payload: string, type: string) => string): void {
    const db = this.db as SqliteDatabase & { function?: (name: string, fn: (...args: any[]) => string) => void };
    if (!db.function) throw a9PersistenceError('A9_HISTORY_SQL_UNAVAILABLE', 'SQLite scalar functions unavailable');
    db.function('a9_history_visible', (payload: string, type: string) => project(payload, type));
  }

  private historyCandidates(): string {
    return `WITH candidates AS (
      SELECT e.session_id AS conversationId, c.title, c.state AS conversationState,
        'event' AS source, CAST(e.id AS TEXT) AS id, e.turn_id AS turnId,
        COALESCE(t.task_id, json_extract(CASE WHEN json_valid(e.payload_json) THEN e.payload_json ELSE '{}' END, '$.taskId')) AS taskId,
        e.created_at AS createdAt, e.event_type AS kind,
        a9_history_visible(e.payload_json, e.event_type) AS text
      FROM a9_events e JOIN a9_sessions c ON c.session_id=e.session_id
      LEFT JOIN a9_turns t ON t.turn_id=e.turn_id AND t.session_id=e.session_id
      WHERE c.workspace_path=? AND e.event_type IN ('conversation.request','tool_start','tool_output','tool_end','turn_failed')
      UNION ALL
      SELECT p.session_id, c.title, c.state, 'checkpoint', p.turn_id, p.turn_id, t.task_id,
        p.created_at, 'reply', a9_history_visible(p.payload_json,
          CASE WHEN EXISTS (SELECT 1 FROM a9_events e WHERE e.session_id=p.session_id
            AND e.event_type='conversation.request' AND json_extract(CASE WHEN json_valid(e.payload_json)
            THEN e.payload_json ELSE '{}' END, '$.taskId')=t.task_id) THEN 'reply' ELSE 'retained_reply' END)
      FROM a9_checkpoints p JOIN a9_sessions c ON c.session_id=p.session_id
      LEFT JOIN a9_turns t ON t.turn_id=p.turn_id AND t.session_id=p.session_id WHERE c.workspace_path=?
    )`;
  }

  private validateHistorySearch(workspace: string, input: { query: string; limit?: number;
    before?: { createdAt: string; source: string; id: string } }): void {
    const limit = input.limit ?? 20, before = input.before;
    if (typeof workspace !== 'string' || !workspace || typeof input.query !== 'string' || !input.query.trim()
      || input.query.length > 256 || /[\u0000-\u001f]/.test(input.query) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50
      || (before && (typeof before.createdAt !== 'string' || before.createdAt.length > 64
        || !['event', 'checkpoint'].includes(before.source) || typeof before.id !== 'string' || !before.id || before.id.length > 256))) {
      throw a9PersistenceError('A9_PAYLOAD_INVALID', 'Invalid history search');
    }
  }

  /** Legacy synchronous search: one statement over the whole retained history. */
  searchRetainedHistory(workspace: string, input: { query: string; limit?: number;
    before?: { createdAt: string; source: string; id: string } }, project: (payload: string, type: string) => string): any {
    this.validateHistorySearch(workspace, input);
    const limit = input.limit ?? 20, before = input.before;
    this.historyProjection(project);
    const rows = this.db.prepare(`${this.historyCandidates()}
      SELECT conversationId,title,conversationState,source,id,turnId,taskId,createdAt,kind,
        substr(text, max(1,instr(text,?)-100), 420) AS snippet
      FROM candidates WHERE instr(text,?)>0
      ${before ? 'AND (createdAt,source,id)<(?,?,?)' : ''}
      ORDER BY createdAt DESC,source DESC,id DESC LIMIT ?`).all(workspace, workspace, input.query, input.query,
      ...(before ? [before.createdAt, before.source, before.id] : []), limit + 1) as any[];
    const results = rows.slice(0, limit), last = results[results.length - 1];
    return { results, hasMore: rows.length > limit, nextBefore: rows.length > limit && last
      ? { createdAt: last.createdAt, source: last.source, id: last.id } : null };
  }

  /**
   * A9-66 F-008: same candidates, filter, order and cursor as
   * searchRetainedHistory, but scanned in bounded primary-key windows with a
   * real event-loop turn (setImmediate) between SQL statements. Every retained
   * row within the initial MAX(id)/MAX(turn_id) key bounds is examined;
   * there is no scan budget, so no matching history is silently skipped.
   * Only the best limit+1 result payloads are retained; request identifiers
   * still scale with retained requests and are released when this call ends.
   */
  async searchRetainedHistoryAsync(workspace: string, input: { query: string; limit?: number;
    before?: { createdAt: string; source: string; id: string } }, project: (payload: string, type: string) => string,
  options: { batchRows?: number; signal?: { readonly aborted: boolean } } = {}): Promise<any> {
    this.validateHistorySearch(workspace, input);
    const limit = input.limit ?? 20, before = input.before;
    const batchRows = options.batchRows ?? 256;
    if (!Number.isSafeInteger(batchRows) || batchRows < 1 || batchRows > 4096) {
      throw a9PersistenceError('A9_PAYLOAD_INVALID', 'Invalid history search batch');
    }
    const assertOpen = () => {
      if (options.signal?.aborted) throw a9PersistenceError('A9_HISTORY_SEARCH_CANCELLED', 'History search cancelled');
      if ((this.db as unknown as { open?: boolean }).open === false) {
        throw a9PersistenceError('A9_HISTORY_SEARCH_INTERRUPTED', 'History database closed during search');
      }
    };
    assertOpen();
    this.historyProjection(project);
    const beforeFilter = before ? 'AND (createdAt,source,id)<(?,?,?)' : '';
    const beforeArgs = before ? [before.createdAt, before.source, before.id] : [];
    const select = `SELECT conversationId,title,conversationState,source,id,turnId,taskId,createdAt,kind,
        substr(text, max(1,instr(text,?)-100), 420) AS snippet`;
    const eventBatchSql = `${select} FROM (
      SELECT e.session_id AS conversationId, c.title, c.state AS conversationState,
        'event' AS source, CAST(e.id AS TEXT) AS id, e.turn_id AS turnId,
        COALESCE(t.task_id, json_extract(CASE WHEN json_valid(e.payload_json) THEN e.payload_json ELSE '{}' END, '$.taskId')) AS taskId,
        e.created_at AS createdAt, e.event_type AS kind,
        a9_history_visible(e.payload_json, e.event_type) AS text
      FROM a9_events e JOIN a9_sessions c ON c.session_id=e.session_id
      LEFT JOIN a9_turns t ON t.turn_id=e.turn_id AND t.session_id=e.session_id
      WHERE c.workspace_path=? AND e.event_type IN ('conversation.request','tool_start','tool_output','tool_end','turn_failed')
        AND e.id > ? AND e.id <= ?
    ) WHERE instr(text,?)>0 ${beforeFilter}`;
    // The legacy statement evaluates a per-row EXISTS over every request event
    // of the session. Here the same (session, text taskId) facts are collected
    // once, in bounded windows, and looked up through a token-keyed function so
    // concurrent searches never share state.
    const requestedTasks = new Set<string>();
    const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    this.historyRequestSets.set(token, requestedTasks);
    try {
      return await this.searchRetainedHistoryWindows(workspace, input, limit, batchRows, assertOpen,
        select, beforeFilter, beforeArgs, eventBatchSql, token, requestedTasks, project);
    } finally {
      this.historyRequestSets.delete(token);
    }
  }

  private readonly historyRequestSets = new Map<string, Set<string>>();

  private async searchRetainedHistoryWindows(workspace: string, input: { query: string }, limit: number,
    batchRows: number, assertOpen: () => void, select: string, beforeFilter: string, beforeArgs: string[],
    eventBatchSql: string, token: string, requestedTasks: Set<string>,
    project: (payload: string, type: string) => string): Promise<any> {
    const db = this.db as SqliteDatabase & { function: (name: string, fn: (...args: any[]) => number) => void };
    db.function('a9_history_task_requested', (searchToken: string, sessionId: string, taskId: unknown) =>
      typeof taskId === 'string' && this.historyRequestSets.get(searchToken)?.has(`${sessionId}\u0000${taskId}`) ? 1 : 0);
    const eventBatch = this.db.prepare(eventBatchSql);
    const requestBatch = this.db.prepare(`SELECT e.session_id AS sessionId,
        json_extract(CASE WHEN json_valid(e.payload_json) THEN e.payload_json ELSE '{}' END, '$.taskId') AS taskId
      FROM a9_events e JOIN a9_sessions c ON c.session_id=e.session_id
      WHERE c.workspace_path=? AND e.event_type='conversation.request' AND e.id > ? AND e.id <= ?`);
    const checkpointBatch = this.db.prepare(`${select} FROM (
      SELECT p.session_id AS conversationId, c.title, c.state AS conversationState, 'checkpoint' AS source,
        p.turn_id AS id, p.turn_id AS turnId, t.task_id AS taskId,
        p.created_at AS createdAt, 'reply' AS kind, a9_history_visible(p.payload_json,
          CASE WHEN a9_history_task_requested('${token}', p.session_id, t.task_id) THEN 'reply' ELSE 'retained_reply' END) AS text
      FROM a9_checkpoints p JOIN a9_sessions c ON c.session_id=p.session_id
      LEFT JOIN a9_turns t ON t.turn_id=p.turn_id AND t.session_id=p.session_id
      WHERE c.workspace_path=? AND (? IS NULL OR p.turn_id > ?) AND p.turn_id <= ?
    ) WHERE instr(text,?)>0 ${beforeFilter}`);
    const maxEvent = Number((this.db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM a9_events').get() as any).m);
    const maxCheckpoint = (this.db.prepare('SELECT MAX(turn_id) AS m FROM a9_checkpoints').get() as any).m as string | null;
    // SQLite orders TEXT with BINARY collation, i.e. UTF-8 byte order.
    const key = (row: any) => [row.createdAt, row.source, row.id].map((v) => Buffer.from(String(v), 'utf8'));
    const compareDesc = (a: any, b: any) => {
      const ka = key(a), kb = key(b);
      for (let i = 0; i < 3; i += 1) {
        const order = Buffer.compare(kb[i], ka[i]);
        if (order !== 0) return order;
      }
      return 0;
    };
    let best: any[] = [];
    const offer = (rows: any[]) => {
      if (!rows.length) return;
      best = best.concat(rows).sort(compareDesc).slice(0, limit + 1);
    };
    // Advance by existing keys, so retention gaps do not turn a small database
    // into a scan of its historical numeric identifier space.
    const eventKeys = this.db.prepare('SELECT id AS key FROM a9_events WHERE id > ? AND id <= ? ORDER BY id LIMIT ?');
    const checkpointKeys = this.db.prepare('SELECT turn_id AS key FROM a9_checkpoints WHERE (? IS NULL OR turn_id > ?) AND turn_id <= ? ORDER BY turn_id LIMIT ?');
    const nextUpper = (keys: { all: (...args: any[]) => unknown[] }, low: number, max: number): number | null => {
      const rows = keys.all(low, max, batchRows) as Array<{ key: number }>;
      return rows.length ? rows[rows.length - 1].key : null;
    };
    const scan = async (statement: { all: (...args: any[]) => unknown[] }, max: number,
      keys: { all: (...args: any[]) => unknown[] }) => {
      let low = 0;
      for (;;) {
        assertOpen();
        const upper = nextUpper(keys, low, max);
        if (upper === null) break;
        // SQL functions belong to the connection. Restore this call's projector
        // immediately before each synchronous statement, after every yield.
        this.historyProjection(project);
        offer(statement.all(input.query, workspace, low, upper, input.query, ...beforeArgs) as any[]);
        low = upper;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };
    let low = 0;
    for (;;) {
      assertOpen();
      const upper = nextUpper(eventKeys, low, maxEvent);
      if (upper === null) break;
      for (const row of requestBatch.all(workspace, low, upper) as any[]) {
        if (typeof row.taskId === 'string') requestedTasks.add(`${row.sessionId}\u0000${row.taskId}`);
      }
      low = upper;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await scan(eventBatch, maxEvent, eventKeys);
    // turn_id survives INSERT OR REPLACE, whereas SQLite allocates a fresh
    // rowid. Scan stable logical keys so a not-yet-seen replacement is retained.
    let checkpointLow: string | null = null;
    while (maxCheckpoint !== null) {
      assertOpen();
      const keys = checkpointKeys.all(checkpointLow, checkpointLow, maxCheckpoint, batchRows) as Array<{ key: string }>;
      if (!keys.length) break;
      const upper = keys[keys.length - 1].key;
      this.historyProjection(project);
      offer(checkpointBatch.all(input.query, workspace, checkpointLow, checkpointLow, upper, input.query, ...beforeArgs) as any[]);
      checkpointLow = upper;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assertOpen();
    const results = best.slice(0, limit), last = results[results.length - 1];
    return { results, hasMore: best.length > limit, nextBefore: best.length > limit && last
      ? { createdAt: last.createdAt, source: last.source, id: last.id } : null };
  }

  locateRetainedHistory(workspace: string, input: { conversationId: string; source: string; id: string; query?: string },
    project: (payload: string, type: string) => string): any {
    this.historyProjection(project);
    // Direct identity lookups. Never walk previous conversation/event pages.
    const checkpoint = input.source === 'checkpoint';
    const sql = checkpoint ? `SELECT p.session_id AS conversationId, c.title,
        p.turn_id AS turnId, t.task_id AS taskId, p.created_at AS createdAt, 'reply' AS kind,
        a9_history_visible(p.payload_json,'retained_reply') AS text
      FROM a9_checkpoints p JOIN a9_sessions c ON c.session_id=p.session_id
      LEFT JOIN a9_turns t ON t.turn_id=p.turn_id AND t.session_id=p.session_id
      WHERE c.workspace_path=? AND p.session_id=? AND p.turn_id=?`
      : `SELECT e.session_id AS conversationId,c.title,e.turn_id AS turnId,
        COALESCE(t.task_id,json_extract(CASE WHEN json_valid(e.payload_json) THEN e.payload_json ELSE '{}' END,'$.taskId')) AS taskId,
        e.created_at AS createdAt,e.event_type AS kind,a9_history_visible(e.payload_json,e.event_type) AS text
      FROM a9_events e JOIN a9_sessions c ON c.session_id=e.session_id
      LEFT JOIN a9_turns t ON t.turn_id=e.turn_id AND t.session_id=e.session_id
      WHERE c.workspace_path=? AND e.session_id=? AND e.id=?
        AND e.event_type IN ('conversation.request','tool_start','tool_output','tool_end','turn_failed')`;
    // SQL bounds the returned text even if the retained source itself is large.
    const bounded = this.db.prepare(`SELECT conversationId,title,turnId,taskId,createdAt,kind,
      substr(text,max(1,instr(text,?)-200),24000) AS text,
      max(1,instr(text,?)-200) AS textOffset,length(text) AS textLength
      FROM (${sql})`);
    return bounded.get(input.query || '', input.query || '', workspace, input.conversationId, input.id) || null;
  }

  getTurnDeliveryFacts(conversationId: string, turnId: string): any {
    const turn = this.db.prepare(`SELECT t.task_id AS taskId,t.turn_id AS turnId,t.status,
      t.outcome_json AS outcomeJson,c.payload_json AS checkpointJson
      FROM a9_turns t LEFT JOIN a9_checkpoints c ON c.turn_id=t.turn_id AND c.session_id=t.session_id
      WHERE t.session_id=? AND t.turn_id=?`).get(conversationId, turnId) as any;
    if (!turn) return null;
    const events = this.db.prepare(`SELECT e.id,e.event_type AS eventType,e.payload_json AS payloadJson,
      (SELECT s.payload_json FROM a9_events s WHERE s.session_id=e.session_id AND s.turn_id=e.turn_id
        AND s.event_type='tool_start' AND json_extract(CASE WHEN json_valid(s.payload_json) THEN s.payload_json ELSE '{}' END,'$.data.callId')=
          json_extract(CASE WHEN json_valid(e.payload_json) THEN e.payload_json ELSE '{}' END,'$.data.callId') ORDER BY s.id DESC LIMIT 1) AS startJson
      FROM a9_events e WHERE e.session_id=? AND e.turn_id=?
      AND e.event_type IN ('tool_end','turn_completed','turn_failed') ORDER BY e.id DESC LIMIT 101`).all(conversationId, turnId);
    return { ...turn, events: events.slice(0, 100), auditTruncated: events.length > 100 };
  }

  private isContinuationTurn(payloadJson: string | undefined, turnId: string): boolean {
    const payload = safeParse(payloadJson || '{}', { buffer: this.diagnosticBuffer, table: 'a9_turns', rowId: turnId }) as any;
    return typeof payload.interruptedTurnId === 'string' || typeof payload.continuation?.interruptedTurnId === 'string';
  }

  hasConversationFacts(sessionId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM a9_events WHERE session_id = ? AND kind = 'model'
      AND event_type = 'conversation.request' AND json_extract(CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END, '$.interruptedTurnId') IS NULL LIMIT 1`).get(sessionId) ||
      this.db.prepare('SELECT 1 FROM a9_checkpoints WHERE session_id = ? LIMIT 1').get(sessionId));
  }

  recordApproval(approval: {
    approvalId: string;
    sessionId: string;
    turnId?: string;
    toolName: string;
    binding: Record<string, unknown>;
    decision: 'pending' | 'approved' | 'denied' | 'interrupted';
  }): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO a9_approvals (approval_id, session_id, turn_id, tool_name, binding_json, decision, decided_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      approval.approvalId,
      approval.sessionId,
      approval.turnId ?? null,
      approval.toolName,
      JSON.stringify(approval.binding),
      approval.decision,
      approval.decision === 'pending' ? null : new Date().toISOString(),
      new Date().toISOString(),
    );
  }

  /** Persist one versioned question fact before the UI may display it. */
  recordQuestionPending(workspacePath: string, question: A9PendingQuestionFact): { eventId: number } {
    const conversation = this.requireConversation(question.conversationId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)
      || question.schemaVersion !== 1
      || question.revision !== 1
      || !question.questionId || question.questionId.length > 256
      || typeof question.prompt !== 'string' || !question.prompt.trim() || question.prompt.length > 2000
      || !Array.isArray(question.options) || question.options.length > 6
      || question.options.some((option) => typeof option !== 'string' || !option.trim() || option.length > 200)
      || !question.taskId || question.taskId.length > 256
      || !question.turnId || question.turnId.length > 256
      || !question.callId || question.callId.length > 256
      || question.workspace !== workspacePath) {
      throw a9PersistenceError('A9_QUESTION_FACT_INVALID', '问询事实身份或边界无效。');
    }
    return this.db.transaction(() => {
      const duplicate = this.db.prepare(`SELECT id FROM a9_events WHERE session_id = ?
        AND event_type = 'question_pending'
        AND json_extract(payload_json, '$.questionId') = ?
        AND json_extract(payload_json, '$.revision') = ? LIMIT 1`)
        .get(question.conversationId, question.questionId, question.revision) as any;
      if (duplicate) {
        const stored = safeParse((this.db.prepare('SELECT id, payload_json FROM a9_events WHERE id = ?').get(duplicate.id) as any)?.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: duplicate.id });
        if (JSON.stringify(stored) !== JSON.stringify(question)) {
          throw a9PersistenceError('A9_QUESTION_FACT_CONFLICT', '同一问题身份出现不同事实。');
        }
        return { eventId: Number(duplicate.id) };
      }
      const pending = this.db.prepare(`SELECT id FROM a9_events WHERE session_id = ?
        AND event_type = 'question_pending'
        AND NOT EXISTS (SELECT 1 FROM a9_events r WHERE r.session_id = a9_events.session_id
          AND r.event_type = 'question_resolved'
          AND json_extract(r.payload_json, '$.questionId') = json_extract(a9_events.payload_json, '$.questionId')
          AND json_extract(r.payload_json, '$.revision') = json_extract(a9_events.payload_json, '$.revision'))
        LIMIT 1`).get(question.conversationId);
      if (pending) throw a9PersistenceError('A9_QUESTION_ALREADY_PENDING', '当前对话已有未解决问询。');
      return this.insertEvent(question.conversationId, question.turnId, 'tool', 'question_pending', {
        ...question,
      });
    })();
  }

  /** Unanswered facts in the local database, including conversations with no resident Runtime. */
  listPendingQuestionConversationIds(workspacePath?: string): string[] {
    const workspaceFilter = workspacePath === undefined ? '' : 's.workspace_path = ? AND';
    const statement = this.db.prepare(`
      SELECT s.session_id FROM a9_sessions s
      WHERE ${workspaceFilter} EXISTS (
        SELECT 1 FROM a9_events e WHERE e.session_id = s.session_id AND ${UNRESOLVED_QUESTION_EVENT}
      )
    `);
    const rows = (workspacePath === undefined ? statement.all() : statement.all(workspacePath)) as Array<{ session_id: string }>;
    return rows.map(row => row.session_id);
  }

  getPendingQuestion(workspacePath: string, sessionId: string): A9PendingQuestionFact | null {
    const conversation = this.requireConversation(sessionId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)) return null;
    const row = this.db.prepare(`SELECT id, payload_json FROM a9_events e WHERE e.session_id = ?
      AND ${UNRESOLVED_QUESTION_EVENT}
      ORDER BY e.id DESC LIMIT 1`).get(sessionId) as any;
    if (!row) return null;
    const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as any;
    if (!payload || payload.schemaVersion !== 1 || typeof payload.questionId !== 'string'
      || !Number.isSafeInteger(payload.revision) || !Array.isArray(payload.options)
      || typeof payload.prompt !== 'string') {
      throw a9PersistenceError('A9_QUESTION_FACT_CORRUPT', '持久化问询事实损坏。');
    }
    return {
      schemaVersion: 1,
      questionId: payload.questionId,
      revision: payload.revision,
      workspace: payload.workspace,
      conversationId: payload.conversationId,
      taskId: payload.taskId,
      turnId: payload.turnId,
      callId: payload.callId,
      prompt: payload.prompt,
      options: payload.options,
      recovered: payload.recovered === true,
    };
  }

  /**
   * Atomically commit the answer/cancel fact. Repeating the exact same reply
   * returns the original resolution without another event or side effect.
   */
  resolveQuestion(workspacePath: string, input: A9QuestionReplyFact): A9QuestionResolution {
    const conversation = this.requireConversation(input.conversationId);
    if (!sameWorkspacePath(conversation.workspacePath, workspacePath)
      || !input.questionId || input.questionId.length > 256
      || !Number.isSafeInteger(input.revision) || input.revision < 1
      || (input.decision !== 'answered' && input.decision !== 'cancelled')
      || (input.decision === 'answered'
        && (typeof input.answer !== 'string' || !input.answer.trim() || input.answer.length > 2048))
      || (input.decision === 'cancelled' && input.answer !== undefined)) {
      throw a9PersistenceError('A9_QUESTION_REPLY_INVALID', '问询回复无效。');
    }
    return this.db.transaction(() => {
      const pendingRow = this.db.prepare(`SELECT id, payload_json FROM a9_events e WHERE e.session_id = ?
        AND e.event_type = 'question_pending'
        AND json_extract(e.payload_json, '$.questionId') = ?
        AND json_extract(e.payload_json, '$.revision') = ?
        AND NOT EXISTS (SELECT 1 FROM a9_events r WHERE r.session_id = e.session_id
          AND r.event_type = 'question_resolved'
          AND json_extract(r.payload_json, '$.questionId') = json_extract(e.payload_json, '$.questionId')
          AND json_extract(r.payload_json, '$.revision') = json_extract(e.payload_json, '$.revision'))
        ORDER BY e.id DESC LIMIT 1`).get(input.conversationId, input.questionId, input.revision) as any;
      if (!pendingRow) {
        const existingRow = this.db.prepare(`SELECT id, payload_json FROM a9_events WHERE session_id = ?
          AND event_type = 'question_resolved'
          AND json_extract(payload_json, '$.questionId') = ?
          AND json_extract(payload_json, '$.revision') = ?
          ORDER BY id DESC LIMIT 1`).get(input.conversationId, input.questionId, input.revision) as any;
        if (!existingRow) throw a9PersistenceError('A9_QUESTION_STALE', '问询不存在、已变化或不属于当前对话。');
        const existing = safeParse(existingRow.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: existingRow.id }) as any;
        if (existing.decision !== input.decision || existing.answer !== input.answer) {
          throw a9PersistenceError('A9_QUESTION_REPLY_CONFLICT', '同一问题已用不同回答解决。');
        }
        return { ...existing, duplicate: true } as A9QuestionResolution;
      }
      const pending = safeParse(pendingRow.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: pendingRow.id }) as any;
      if (pending.conversationId !== input.conversationId || pending.workspace !== workspacePath) {
        throw a9PersistenceError('A9_QUESTION_IDENTITY_MISMATCH', '问询不属于当前工作区或对话。');
      }
      const resolvedAt = new Date().toISOString();
      const resolution: A9QuestionResolution = {
        schemaVersion: 1,
        conversationId: input.conversationId,
        questionId: input.questionId,
        revision: input.revision,
        decision: input.decision,
        ...(input.decision === 'answered' ? { answer: input.answer } : {}),
        workspace: workspacePath,
        taskId: pending.taskId,
        turnId: pending.turnId,
        resolvedAt,
        duplicate: false,
      };
      this.insertEvent(input.conversationId, pending.turnId, 'tool', 'question_resolved', { ...resolution });
      return resolution;
    })();
  }

  recordManagedProcess(fact: {
    handleId: string;
    workspacePath: string;
    pid?: number;
    command: string;
    cwd: string;
    startedAt: string;
    lastProbeStatus?: string;
    pidReusePossible?: boolean;
    cleanupRequired?: boolean;
  }): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO a9_managed_processes
        (handle_id, workspace_path, pid, command, cwd, started_at, last_probe_status, pid_reuse_possible)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      fact.handleId,
      fact.workspacePath,
      fact.pid ?? null,
      fact.command,
      fact.cwd,
      fact.startedAt,
      fact.cleanupRequired === true ? 'cleanup_required' : fact.lastProbeStatus ?? null,
      fact.pidReusePossible ? 1 : 0,
    );
  }

  /** Versioned owner/release events plus legacy fact update share one SQLite transaction. */
  recordManagedOwnership(fact: Parameters<A9PersistenceManager['recordManagedProcess']>[0], ownership: {
    schemaVersion: 1; owner: { workspace: string; conversationId: string; taskId: string; turnId: string; toolCallId: string };
    requestId: string; ownershipState: 'owned' | 'release_intent' | 'released' | 'release_unknown'; releaseId?: string;
    recoveryStatus?: 'running_unknown' | 'identity_mismatch' | 'exited';
  }): void {
    const owner = ownership.owner;
    if (ownership.schemaVersion !== 1 || !owner || Object.values(owner).some((v) => typeof v !== 'string' || !v.trim())
      || !ownership.requestId || !fact.handleId || !['owned', 'release_intent', 'released', 'release_unknown'].includes(ownership.ownershipState)
      || (ownership.ownershipState !== 'owned' && !/^[a-zA-Z0-9_-]{1,128}$/.test(ownership.releaseId ?? ''))) throw new Error('A9_MANAGED_OWNERSHIP_INVALID');
    this.db.transaction(() => {
      const origin = this.db.prepare(`SELECT s.workspace_path, s.state FROM a9_sessions s JOIN a9_tasks t ON t.session_id=s.session_id
        JOIN a9_turns tr ON tr.task_id=t.task_id AND tr.session_id=s.session_id
        WHERE s.session_id=? AND t.task_id=? AND tr.turn_id=?`).get(owner.conversationId, owner.taskId, owner.turnId) as any;
      const canonical = process.platform === 'win32' ? path.win32.resolve(fact.workspacePath.replace(/\//g, '\\')).toLowerCase() : path.posix.resolve(fact.workspacePath.replace(/\\/g, '/'));
      if (!origin || !sameWorkspacePath(origin.workspace_path, fact.workspacePath) || owner.workspace !== canonical || origin.state !== 'active') throw new Error('A9_MANAGED_OWNER_MISMATCH');
      const previous = this.getManagedOwnership(fact.handleId);
      if (previous && (JSON.stringify(previous.owner) !== JSON.stringify(owner) || previous.requestId !== ownership.requestId)) throw new Error('A9_MANAGED_OWNER_IMMUTABLE');
      if (previous?.ownershipState === 'released' && ownership.ownershipState !== 'released') throw new Error('A9_MANAGED_RELEASE_TERMINAL');
      if (ownership.ownershipState === 'released' && !['release_intent', 'released'].includes(previous?.ownershipState ?? '')) throw new Error('A9_MANAGED_RELEASE_INTENT_MISSING');
      // An owned live process needs future cleanup; this is not a failed-cleanup status.
      // Keep the legacy residual representation for every uncertain/terminal failure.
      const storedFact = ownership.ownershipState === 'owned' && ['starting', 'running'].includes(fact.lastProbeStatus ?? '')
        ? { ...fact, cleanupRequired: false } : fact;
      if (previous && JSON.stringify(previous) === JSON.stringify(ownership)) { this.recordManagedProcess(storedFact); return; }
      this.recordManagedProcess(storedFact);
      this.insertEvent(owner.conversationId, owner.turnId, 'tool', 'managed_process_ownership', { handleId: fact.handleId, ...ownership });
    })();
  }

  getManagedOwnership(handleId: string): {
    schemaVersion: 1; owner: { workspace: string; conversationId: string; taskId: string; turnId: string; toolCallId: string };
    requestId: string; ownershipState: 'owned' | 'release_intent' | 'released' | 'release_unknown'; releaseId?: string;
    recoveryStatus?: 'running_unknown' | 'identity_mismatch' | 'exited';
  } | undefined {
    const row = this.db.prepare("SELECT id, payload_json FROM a9_events WHERE event_type='managed_process_ownership' AND json_extract(payload_json, '$.handleId')=? ORDER BY id DESC LIMIT 1").get(handleId) as any;
    if (!row) return undefined;
    const payload = safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as any;
    if (!payload || payload.schemaVersion !== 1 || !payload.owner) throw new Error('A9_MANAGED_OWNERSHIP_CORRUPT');
    const { handleId: _handleId, ...ownership } = payload; return ownership;
  }

  /** 摘要绑定原始行和完整归属；刷新相同事实不推进 revision。 */
  getManagedProcessRecoveryIdentity(handleId: string) {
    const row = this.db.prepare('SELECT * FROM a9_managed_processes WHERE handle_id=?').get(handleId) as any;
    if (!row) throw a9PersistenceError('A9_MANAGED_HANDLE_UNKNOWN', '恢复事实不存在');
    const ownership = this.getManagedOwnership(handleId);
    const owner = ownership?.owner;
    if (!owner || !['workspace', 'conversationId', 'taskId', 'turnId', 'toolCallId'].every((key) =>
      typeof owner[key as keyof typeof owner] === 'string' && owner[key as keyof typeof owner].trim())
      || !ownership.requestId || ownership.ownershipState !== 'owned') throw a9PersistenceError('A9_MANAGED_OWNERSHIP_UNCONFIRMED', '归属未确认');
    const origin = this.db.prepare(`SELECT s.workspace_path, s.state FROM a9_sessions s JOIN a9_tasks t ON t.session_id=s.session_id
      JOIN a9_turns tr ON tr.task_id=t.task_id AND tr.session_id=s.session_id
      WHERE s.session_id=? AND t.task_id=? AND tr.turn_id=?`).get(owner.conversationId, owner.taskId, owner.turnId) as any;
    if (!origin || origin.state !== 'active' || !sameWorkspacePath(origin.workspace_path, owner.workspace)
      || !sameWorkspacePath(row.workspace_path, owner.workspace)) throw a9PersistenceError('A9_MANAGED_HANDLE_WRONG_OWNER', '原归属不完整或工作区不符');
    return { owner, requestId: ownership.requestId, pid: row.pid as number, startedAt: row.started_at as string,
      lastProbeStatus: row.last_probe_status as string,
      recoveryRevision: crypto.createHash('sha256').update(JSON.stringify({ row, ownership }), 'utf8').digest('hex') };
  }

  getManagedProcessDisposition(handleId: string): (Record<string, any> & { eventId: number }) | undefined {
    const row = this.db.prepare("SELECT id, payload_json FROM a9_events WHERE event_type='managed_process_disposition' AND json_extract(payload_json, '$.handleId')=? ORDER BY id DESC LIMIT 1").get(handleId) as any;
    if (!row) return undefined;
    return { ...(safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as Record<string, any>), eventId: Number(row.id) };
  }

  /** 必需事件与处置状态原子提交；不变更 ownership 或声明清理成功。 */
  dismissRecoveredManagedProcess(input: {
    workspace: string; conversationId: string; lockOwnerId: string; handleId: string; recoveryRevision: string;
    identity?: { owner: Record<string, string>; requestId?: string; pid?: number; startedAt: string };
    pidProbe?: { pid: number; status: string; checkedAt: string };
  }) {
    return this.db.transaction(() => {
      const lock = this.db.prepare('SELECT owner_id FROM a9_workspace_locks WHERE workspace_path=?').get(input.workspace) as any;
      if (lock?.owner_id !== input.lockOwnerId) throw a9PersistenceError('A9_WORKSPACE_LOCKED', '当前窗口未持有工作区锁');
      const current = this.getManagedProcessRecoveryIdentity(input.handleId);
      if (current.owner.workspace !== input.workspace || current.owner.conversationId !== input.conversationId) throw a9PersistenceError('A9_MANAGED_HANDLE_WRONG_OWNER', '仅允许当前工作区及对话');
      const previous = this.getManagedProcessDisposition(input.handleId);
      if (previous) {
        if (previous.recoveryRevision !== input.recoveryRevision || current.lastProbeStatus !== 'user_dismissed'
          || JSON.stringify(previous.owner) !== JSON.stringify(current.owner) || previous.requestId !== current.requestId
          || previous.pidProbe?.pid !== current.pid || previous.startedAt !== current.startedAt) throw a9PersistenceError('A9_MANAGED_RECOVERY_STALE', '处置身份已变化');
        return previous;
      }
      if (current.recoveryRevision !== input.recoveryRevision) throw a9PersistenceError('A9_MANAGED_RECOVERY_STALE', '恢复事实已变化');
      if (current.lastProbeStatus !== 'cleanup_required') throw a9PersistenceError('A9_MANAGED_NOT_RECOVERED_CLEANUP', '不是待处置恢复事实');
      const identity = input.identity;
      if (!identity || JSON.stringify(identity.owner) !== JSON.stringify(current.owner) || identity.requestId !== current.requestId
        || identity.pid !== current.pid || identity.startedAt !== current.startedAt) throw a9PersistenceError('A9_MANAGED_RECOVERY_STALE', '内存与持久化身份不符');
      if (!Number.isSafeInteger(current.pid) || current.pid <= 0 || input.pidProbe?.pid !== current.pid
        || input.pidProbe.status !== 'absent' || !Number.isFinite(Date.parse(input.pidProbe.checkedAt))) throw a9PersistenceError('A9_MANAGED_PID_PROBE_UNKNOWN', '缺少 PID 不存在的探测事实');
      const disposition = { schemaVersion: 1, disposition: 'user_attested_after_restart', owner: current.owner,
        handleId: input.handleId, requestId: current.requestId, startedAt: current.startedAt, recoveryRevision: input.recoveryRevision,
        disposedAt: new Date().toISOString(), pidProbe: input.pidProbe };
      this.db.prepare("UPDATE a9_managed_processes SET last_probe_status='user_dismissed' WHERE handle_id=?").run(input.handleId);
      const event = this.recordToolEvent(current.owner.conversationId, current.owner.turnId, 'managed_process_disposition', disposition);
      return { ...disposition, ...event };
    })();
  }

  listManagedProcesses(workspacePath: string): Array<{
    handleId: string; pid: number | null; command: string; cwd: string;
    startedAt: string; lastProbeStatus: string | null; pidReusePossible: boolean; cleanupRequired: boolean;
  }> {
    // Legacy facts retain the selected display path. Windows spelling changes must
    // not hide cleanup/recovery facts; compare path keys before loading their rows.
    const workspaceKeys = process.platform === 'win32'
      ? (this.db.prepare('SELECT DISTINCT workspace_path FROM a9_managed_processes').all() as Array<{ workspace_path: string }>)
        .filter((row) => sameWorkspacePath(row.workspace_path, workspacePath)).map((row) => row.workspace_path)
      : [workspacePath];
    const query = this.db.prepare('SELECT * FROM a9_managed_processes WHERE workspace_path = ?');
    return workspaceKeys.flatMap((key) => query.all(key) as any[]).map((r) => ({
      handleId: r.handle_id,
      pid: r.pid,
      command: r.command,
      cwd: r.cwd,
      startedAt: r.started_at,
      lastProbeStatus: r.last_probe_status,
      pidReusePossible: r.pid_reuse_possible === 1,
      cleanupRequired: r.last_probe_status === 'cleanup_required'
        || (['starting', 'running'].includes(r.last_probe_status) && this.getManagedOwnership(r.handle_id)?.ownershipState === 'owned'),
    }));
  }

  // ---------------------------------------------------------------------
  // 事件与保留策略
  // ---------------------------------------------------------------------

  recordModelEvent(sessionId: string, turnId: string | null, eventType: string, payload: Record<string, unknown>): { eventId: number } {
    return this.insertEvent(sessionId, turnId, 'model', eventType, payload);
  }

  recordToolEvent(sessionId: string, turnId: string | null, eventType: string, payload: Record<string, unknown>): { eventId: number } {
    if (eventType === 'tool_output') {
      const d = payload.data as Record<string, unknown> | undefined;
      if (!d || d.schemaVersion !== 1 || d.conversationId !== sessionId || d.turnId !== turnId
        || typeof d.taskId !== 'string' || !d.taskId || typeof d.toolCallId !== 'string' || !d.toolCallId
        || typeof d.requestId !== 'string' || !d.requestId || !['stdout', 'stderr'].includes(String(d.stream))
        || typeof d.text !== 'string' || Buffer.byteLength(d.text) > 64 * 1024
        || !Number.isSafeInteger(d.outputSeq) || Number(d.outputSeq) < 1
        || !Number.isSafeInteger(d.sourceSeqThrough) || Number(d.sourceSeqThrough) < 0
        || !Number.isSafeInteger(d.rawBytesRead) || Number(d.rawBytesRead) < 0 || typeof d.truncated !== 'boolean') {
        throw new Error('A9_OUTPUT_EVENT_INVALID');
      }
      // The runtime is the unique writer; transaction binds sequence checks and insertion.
      return this.db.transaction(() => {
        const row = this.db.prepare("SELECT id, payload_json FROM a9_events WHERE session_id = ? AND turn_id = ? AND event_type = 'tool_output' AND json_extract(payload_json, '$.data.toolCallId') = ? ORDER BY id DESC LIMIT 1").get(sessionId, turnId, d.toolCallId) as { id: number; payload_json: string } | undefined;
        const previous = row ? (safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as any)?.data : undefined;
        if (Number(d.outputSeq) !== Number(previous?.outputSeq ?? 0) + 1 || (previous && (previous.requestId !== d.requestId || previous.taskId !== d.taskId))) throw new Error('A9_OUTPUT_EVENT_SEQUENCE');
        return this.insertEvent(sessionId, turnId, 'tool', eventType, payload);
      })();
    }
    return this.insertEvent(sessionId, turnId, 'tool', eventType, payload);
  }

  private insertEvent(sessionId: string, turnId: string | null, kind: 'model' | 'tool', eventType: string, payload: Record<string, unknown>): { eventId: number } {
    const info = this.db.prepare(`
      INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(sessionId, turnId, kind, eventType, JSON.stringify(payload), new Date().toISOString());
    return { eventId: Number(info.lastInsertRowid) };
  }

  /**
   * ADR-0114：按会话有界查询事件（id 升序）。eventId 即 a9_events 行 id
   * （AUTOINCREMENT），跨重启稳定，供 UI 过程回看与游标分页（beforeEventId）。
   * limit 夹紧 [1,1000]；返回过滤集中最新的 limit 条（升序输出）——无游标时即
   * 会话尾部窗口，带游标时为紧邻游标之前的上一页。payload_json 解析失败返回 null。
   */
  listSessionEvents(
    sessionId: string,
    options: { turnId?: string; beforeEventId?: number; limit?: number } = {},
  ): Array<{
    eventId: number;
    turnId: string | null;
    kind: string;
    eventType: string;
    payload: Record<string, unknown> | null;
    createdAt: string;
  }> {
    const limit = Math.max(1, Math.min(Math.floor(options.limit ?? 200), 1000));
    const clauses = ['session_id = ?'];
    const params: Array<string | number> = [sessionId];
    if (options.turnId !== undefined) {
      clauses.push('turn_id = ?');
      params.push(options.turnId);
    }
    if (options.beforeEventId !== undefined && Number.isFinite(options.beforeEventId)) {
      clauses.push('id < ?');
      params.push(Math.floor(options.beforeEventId));
    }
    const rows = this.db.prepare(`
      SELECT id, turn_id, kind, event_type, payload_json, created_at FROM a9_events
      WHERE ${clauses.join(' AND ')}
      ORDER BY id DESC
      LIMIT ?
    `).all(...params, limit) as any[];
    return rows.reverse().map((row) => {
      return {
        eventId: Number(row.id),
        turnId: row.turn_id ?? null,
        kind: row.kind,
        eventType: row.event_type,
        payload: safeParse(row.payload_json, { buffer: this.diagnosticBuffer, table: 'a9_events', rowId: row.id }) as Record<string, unknown> | null,
        createdAt: row.created_at,
      };
    });
  }

  /**
   * 保留策略：删除超过保留期的已结束事件；活动 checkpoint 与审批不删。
   */
  enforceRetention(now: Date = new Date()): { purgedEvents: number } {
    const cutoff = new Date(now.getTime() - this.retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const info = this.db.prepare('DELETE FROM a9_events WHERE created_at < ?').run(cutoff);
    return { purgedEvents: Number(info.changes ?? 0) };
  }

  countEvents(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM a9_events').get() as any).n;
  }

  // ---------------------------------------------------------------------
  // 单写锁（同一工作区）
  // ---------------------------------------------------------------------

  acquireWorkspaceLock(
    workspacePath: string,
    ownerId: string,
    options: { holderIsAlive?: (holderId: string) => boolean | undefined; now?: Date } = {},
  ): { acquired: boolean; holder?: string; acquiredAt?: string } {
    const now = options.now ?? new Date();
    const nowIso = now.toISOString();
    const acquire = this.db.transaction(() => {
      const row = this.db.prepare('SELECT owner_id, heartbeat_at FROM a9_workspace_locks WHERE workspace_path = ?').get(workspacePath) as any;
      if (!row) {
        this.db.prepare(`
          INSERT INTO a9_workspace_locks (workspace_path, owner_id, acquired_at, heartbeat_at)
          VALUES (?, ?, ?, ?)
        `).run(workspacePath, ownerId, nowIso, nowIso);
        return { acquired: true, holder: ownerId, acquiredAt: nowIso };
      }
      if (row.owner_id === ownerId) {
        this.db.prepare('UPDATE a9_workspace_locks SET heartbeat_at = ? WHERE workspace_path = ? AND owner_id = ?')
          .run(nowIso, workspacePath, ownerId);
        return { acquired: true, holder: ownerId, acquiredAt: row.heartbeat_at as string };
      }

      const heartbeat = new Date(row.heartbeat_at as string);
      const heartbeatAge = now.getTime() - heartbeat.getTime();
      const expired = !Number.isFinite(heartbeat.getTime()) || heartbeatAge >= 15 * 60 * 1000;
      // Immediate takeover is allowed only when the caller can positively prove
      // the exact recorded owner is dead. Unknown/permission-denied results are
      // represented by undefined and remain fail-closed until normal expiry.
      const holderAlive = typeof options.holderIsAlive === 'function'
        ? options.holderIsAlive(String(row.owner_id))
        : undefined;
      if (!expired && holderAlive !== false) {
        return { acquired: false, holder: row.owner_id as string, acquiredAt: row.heartbeat_at as string };
      }

      const replaced = this.db.prepare(`
        UPDATE a9_workspace_locks
        SET owner_id = ?, acquired_at = ?, heartbeat_at = ?
        WHERE workspace_path = ? AND owner_id = ? AND heartbeat_at = ?
      `).run(ownerId, nowIso, nowIso, workspacePath, row.owner_id, row.heartbeat_at);
      if (Number(replaced.changes ?? 0) === 1) {
        return { acquired: true, holder: ownerId, acquiredAt: nowIso };
      }
      const current = this.db.prepare('SELECT owner_id, heartbeat_at FROM a9_workspace_locks WHERE workspace_path = ?').get(workspacePath) as any;
      return {
        acquired: false,
        ...(current ? { holder: current.owner_id as string, acquiredAt: current.heartbeat_at as string } : {}),
      };
    });
    return acquire();
  }

  releaseWorkspaceLock(workspacePath: string, ownerId: string): void {
    this.db.prepare('DELETE FROM a9_workspace_locks WHERE workspace_path = ? AND owner_id = ?').run(workspacePath, ownerId);
  }
}

// -----------------------------------------------------------------------------
// helpers
// -----------------------------------------------------------------------------

function a8TablesPresent(db: SqliteDatabase): boolean {
  try {
    const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='a8_workspaces'").get();
    return Boolean(row);
  } catch (_err) {
    throw a9PersistenceError('A9_SQLITE_PROBE_FAILED', 'A8 table probe failed');
  }
}

function a9BusinessTablesPresent(db: SqliteDatabase): boolean {
  const row = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'a9_%' AND name <> 'a9_meta' LIMIT 1",
  ).get();
  return Boolean(row);
}

function classifyA9SchemaV4(db: SqliteDatabase): A9SchemaV4Profile {
  try {
    assertA9CurrentSchema(db, 'canonical');
    return 'canonical';
  } catch (canonicalError) {
    try {
      assertA9CurrentSchema(db, 'win7_19_legacy');
      return 'win7_19_legacy';
    } catch (_legacyError) {
      throw canonicalError;
    }
  }
}

/** Read-only exact profile inspection used by the packaged WIN7-21 evidence verifier. */
export function inspectA9SchemaV4Profile(db: SqliteDatabase): A9SchemaV4Profile {
  return classifyA9SchemaV4(db);
}

function assertA9CurrentSchema(db: SqliteDatabase, profile: A9SchemaV4Profile = 'canonical'): void {
  const quickCheck = db.prepare('PRAGMA quick_check').all() as any[];
  if (quickCheck.length !== 1 || Object.values(quickCheck[0] ?? {}).length !== 1
    || Object.values(quickCheck[0] ?? {})[0] !== 'ok') {
    throw new Error(`A9 schema v4 ${profile} profile failed SQLite quick_check`);
  }
  // Normalize only spelling/formatting noise, then pin every CREATE TABLE
  // contract. This rejects extra CHECK/COLLATE/FOREIGN KEY/UNIQUE/generated
  // clauses that PRAGMA table_info cannot fully describe.
  const expectedTableSignatures: Record<string, string> = {
    a9_approvals: '75e7f06f504e20b5ed99058e402df27111b949b02ce45ce134362a1fc2af31d8',
    a9_checkpoints: 'b1749c7a64617a79e10135787ea3bc188860db1226a68cc22615b1fdd732e5ed',
    a9_events: '2b98925a1c0f4a530d22b413717cd2b0376b0659e8b9e9daebdaf24fce4205fc',
    a9_managed_processes: 'ba196e756b7f88f7eff4d3f12794f2188b7ebf2f24314d366bb60ace5bdaadcd',
    a9_meta: 'ffbb428eb68b53f007b53cb9b6472a6890a8d7acfc63c8aa45e74ed5fb77c02b',
    a9_runs: 'de0969dc3c1521c7e7d9141b95fadf6e39ad004a0f6b1409c4a28ebed5606fce',
    a9_sessions: profile === 'canonical'
      ? '100f6f987ef676263c8cff5b4987c97bb44c267228c96669c0b4999006ec9f6c'
      : '19af696cd314930ef840219a4dd6db66e461ee9cdbc97cdf7325bd29a44a1de7',
    a9_tasks: '36945b33ae1f4420c2e3dce9ac072c9fe3eff4dfd1cb2a32128fec43faefdbfc',
    a9_turns: '60893760fe967f9d3df5ae7c1f321201198c0c08981ce7d7ea4bd6e928962b8f',
    a9_workspace_conversation_state: '9e1678683ce9281ff7b1458a95c018dd529f20d32c22de8da0ef71ce19d65ece',
    a9_workspace_locks: '2e22a2a25cec2b7d0430eec57802d257645b5aee5389aa0a12e6c71097fa4a5e',
    a9_workspaces: '5dfe37cf02091737a2ec47132d61128a17a88e3e2ff8d8048c852f1f5d02ace6',
  };
  const required: Record<string, string[]> = {
    a9_meta: ['id', 'schema_version', 'created_at', 'updated_at'],
    a9_workspaces: ['workspace_path', 'display_name', 'permission_mode', 'created_at', 'updated_at'],
    a9_sessions: ['session_id', 'workspace_path', 'title', 'title_source', 'state', 'created_at', 'updated_at', 'last_activated_at', 'draft_ciphertext', 'metadata_json'],
    a9_workspace_conversation_state: ['workspace_path', 'active_session_id', 'updated_at'],
    a9_tasks: ['task_id', 'session_id', 'status', 'created_at', 'updated_at'],
    a9_turns: ['turn_id', 'task_id', 'session_id', 'status', 'outcome_json', 'created_at', 'updated_at'],
    a9_runs: ['run_id', 'turn_id', 'session_id', 'status', 'created_at', 'updated_at'],
    a9_checkpoints: ['turn_id', 'session_id', 'created_at', 'payload_json'],
    a9_approvals: ['approval_id', 'session_id', 'turn_id', 'tool_name', 'binding_json', 'decision', 'decided_at', 'created_at'],
    a9_managed_processes: ['handle_id', 'workspace_path', 'pid', 'command', 'cwd', 'started_at', 'last_probe_status', 'pid_reuse_possible'],
    a9_events: ['id', 'session_id', 'turn_id', 'kind', 'event_type', 'payload_json', 'created_at'],
    a9_workspace_locks: ['workspace_path', 'owner_id', 'acquired_at', 'heartbeat_at'],
  };
  for (const [table, columns] of Object.entries(required)) {
    if (!tablePresent(db, table)) throw new Error(`A9 schema v4 is missing table ${table}`);
    const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all() as any[];
    const present = new Set(tableInfo.map((row) => row.name)
      .filter((name): name is string => typeof name === 'string'));
    const missing = columns.filter((column) => !present.has(column));
    if (missing.length > 0) throw new Error(`A9 schema v4 table ${table} is missing columns: ${missing.join(', ')}`);
  }

  const primaryKeys: Record<string, string> = {
    a9_meta: 'id',
    a9_workspaces: 'workspace_path',
    a9_sessions: 'session_id',
    a9_workspace_conversation_state: 'workspace_path',
    a9_tasks: 'task_id',
    a9_turns: 'turn_id',
    a9_runs: 'run_id',
    a9_checkpoints: 'turn_id',
    a9_approvals: 'approval_id',
    a9_managed_processes: 'handle_id',
    a9_events: 'id',
    a9_workspace_locks: 'workspace_path',
  };
  for (const [table, column] of Object.entries(primaryKeys)) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all() as any[];
    if (!info.some((row) => row.name === column && Number(row.pk) > 0)) {
      throw new Error(`A9 schema v4 table ${table} is missing primary key on ${column}`);
    }
    if (db.prepare(`SELECT 1 AS invalid FROM ${table} WHERE ${column} IS NULL LIMIT 1`).get()) {
      throw new Error(`A9 schema v4 table ${table} contains a null primary identity`);
    }
  }

  const integerColumns = new Set(['a9_meta.id', 'a9_meta.schema_version', 'a9_managed_processes.pid',
    'a9_managed_processes.pid_reuse_possible', 'a9_events.id']);
  const nullableColumns = new Set(['a9_sessions.draft_ciphertext', 'a9_approvals.turn_id', 'a9_approvals.decided_at',
    'a9_managed_processes.pid', 'a9_managed_processes.last_probe_status', 'a9_events.turn_id']);
  if (profile === 'win7_19_legacy') nullableColumns.add('a9_sessions.last_activated_at');
  for (const [table, columns] of Object.entries(required)) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all() as any[];
    for (const column of columns) {
      const row = info.find((item) => item.name === column);
      const identity = `${table}.${column}`;
      const expectedType = integerColumns.has(identity) ? 'INTEGER' : 'TEXT';
      if (String(row?.type ?? '').toUpperCase() !== expectedType) {
        throw new Error(`A9 schema v4 column ${identity} has the wrong type`);
      }
      if (!nullableColumns.has(identity) && primaryKeys[table] !== column && Number(row?.notnull) !== 1) {
        throw new Error(`A9 schema v4 column ${identity} must be NOT NULL`);
      }
    }
  }

  const defaults: Record<string, string> = {
    'a9_sessions.title': "'新对话'",
    'a9_sessions.title_source': profile === 'win7_19_legacy' ? "'legacy'" : "'auto'",
    'a9_sessions.state': "'active'",
    'a9_sessions.metadata_json': "'{}'",
    'a9_turns.outcome_json': "'{}'",
    'a9_managed_processes.pid_reuse_possible': '0',
  };
  for (const [identity, expected] of Object.entries(defaults)) {
    const [table, column] = identity.split('.');
    const row = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).find((item) => item.name === column);
    if (String(row?.dflt_value ?? '') !== expected) {
      throw new Error(`A9 schema v4 column ${identity} has the wrong default`);
    }
  }

  // 两个受支持的 v4 profile 都必须精确匹配整套 A9 表和列合同。
  // WIN7-19 的 v4 来自对 v3 表执行 ALTER TABLE，追加列顺序也是该
  // 历史 profile 身份的一部分；不要把其他“近似 v4”带入修复路径。
  const profileColumns: Record<string, string[]> = profile === 'win7_19_legacy' ? { ...required, a9_sessions: [
      'session_id', 'workspace_path', 'created_at', 'updated_at', 'metadata_json',
      'title', 'title_source', 'state', 'last_activated_at', 'draft_ciphertext',
    ] } : required;
  const actualTables = (db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'a9_%' ORDER BY name",
  ).all() as any[]).map((row) => row.name);
  const expectedTables = Object.keys(profileColumns).sort();
  if (actualTables.length !== expectedTables.length
    || actualTables.some((name, index) => name !== expectedTables[index])) {
    throw new Error(`A9 schema v4 ${profile} profile has unexpected A9 tables`);
  }
  for (const [table, signature] of Object.entries(expectedTableSignatures)) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as any;
    const normalized = String(row?.sql ?? '').toLowerCase()
      .replace(/if\s+not\s+exists/g, '').replace(/[\s"`\[\];]+/g, '');
    const actual = crypto.createHash('sha256').update(normalized).digest('hex');
    if (actual !== signature) {
      throw new Error(`A9 schema v4 ${profile} profile has unexpected ${table} table contract`);
    }
  }
  for (const [table, expectedColumns] of Object.entries(profileColumns)) {
    const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all() as any[];
    const actualColumns = tableInfo.map((row) => row.name);
    if (actualColumns.length !== expectedColumns.length
      || actualColumns.some((name, index) => name !== expectedColumns[index])) {
      throw new Error(`A9 schema v4 ${profile} profile has unexpected ${table} columns`);
    }
    for (const row of tableInfo) {
      const identity = `${table}.${String(row.name)}`;
      const expectedNotNull = primaryKeys[table] === row.name || nullableColumns.has(identity) ? 0 : 1;
      const expectedDefault = Object.prototype.hasOwnProperty.call(defaults, identity) ? defaults[identity] : null;
      if (Number(row.pk) !== (primaryKeys[table] === row.name ? 1 : 0)
        || Number(row.notnull) !== expectedNotNull
        || (row.dflt_value ?? null) !== expectedDefault) {
        throw new Error(`A9 schema v4 ${profile} profile has unexpected ${identity} contract`);
      }
    }
  }

  const requiredChecks: Record<string, string[]> = {
    a9_meta: ['check(id=1)'],
    a9_workspaces: ["check(permission_modein('full_access','review','read_only'))"],
    a9_sessions: ["check(title_sourcein('auto','manual','legacy'))", "check(statein('active','archived'))"],
    a9_tasks: ["check(statusin('active','completed','failed','cancelled','interrupted'))"],
    a9_turns: ["check(statusin('active','completed','completed_with_warnings','blocked','failed','cancelled','interrupted'))"],
    a9_runs: ["check(statusin('active','completed','failed','cancelled','interrupted'))"],
    a9_approvals: ["check(decisionin('pending','approved','denied','interrupted'))"],
    a9_events: ["check(kindin('model','tool'))"],
  };
  for (const [table, fragments] of Object.entries(requiredChecks)) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as any;
    const normalized = String(row?.sql ?? '').toLowerCase().replace(/[\s\"`\[\]]+/g, '');
    for (const fragment of fragments) {
      if (!normalized.includes(fragment)) throw new Error(`A9 schema v4 table ${table} is missing required CHECK constraint`);
    }
  }

  const indexes: Record<string, { table: string; columns: string[] }> = {
    idx_a9_sessions_workspace: { table: 'a9_sessions', columns: ['workspace_path', 'state', 'last_activated_at'] },
    idx_a9_checkpoints_session: { table: 'a9_checkpoints', columns: ['session_id', 'created_at'] },
    idx_a9_events_session: { table: 'a9_events', columns: ['session_id', 'id'] },
  };
  for (const [index, contract] of Object.entries(indexes)) {
    const indexRow = (db.prepare(`PRAGMA index_list(${contract.table})`).all() as any[])
      .find((row) => row.name === index);
    if (!indexRow || Number(indexRow.unique) !== 0 || Number(indexRow.partial) !== 0) {
      throw new Error(`A9 schema v4 is missing compatible index ${index}`);
    }
    const columns = (db.prepare(`PRAGMA index_info(${index})`).all() as any[])
      .sort((left, right) => Number(left.seqno) - Number(right.seqno)).map((row) => row.name);
    if (columns.length !== contract.columns.length || columns.some((column, i) => column !== contract.columns[i])) {
      throw new Error(`A9 schema v4 index ${index} has the wrong columns`);
    }
    const keyColumns = (db.prepare(`PRAGMA index_xinfo(${index})`).all() as any[])
      .filter((row) => Number(row.key) === 1)
      .sort((left, right) => Number(left.seqno) - Number(right.seqno));
    if (keyColumns.length !== contract.columns.length || keyColumns.some((row, i) =>
      row.name !== contract.columns[i] || String(row.coll).toUpperCase() !== 'BINARY' || Number(row.desc) !== 0)) {
      throw new Error(`A9 schema v4 index ${index} has an incompatible key contract`);
    }
  }
  const explicitIndexes = (db.prepare(`
    SELECT name, tbl_name FROM sqlite_master
    WHERE type='index' AND sql IS NOT NULL AND tbl_name LIKE 'a9_%'
    ORDER BY name
  `).all() as any[]);
  const expectedIndexes = Object.keys(indexes).sort();
  if (profile === 'win7_19_legacy') {
    const names = explicitIndexes.map((row) => row.name);
    if (names.length !== expectedIndexes.length
      || names.some((name, index) => name !== expectedIndexes[index])) {
      throw new Error(`A9 schema v4 ${profile} profile has unexpected explicit indexes`);
    }
  } else {
    // Historical v1/v2 migrations preserve caller-created read indexes. Keep
    // only the behavior-neutral subset: non-unique, non-partial, named columns,
    // BINARY collation and ascending order. Constraints/expressions still fail.
    for (const index of explicitIndexes.filter((row) => !expectedIndexes.includes(row.name))) {
      const listed = (db.prepare(`PRAGMA index_list(${index.tbl_name})`).all() as any[])
        .find((row) => row.name === index.name);
      const keys = (db.prepare(`PRAGMA index_xinfo(${index.name})`).all() as any[])
        .filter((row) => Number(row.key) === 1);
      if (!listed || Number(listed.unique) !== 0 || Number(listed.partial) !== 0 || keys.length === 0
        || keys.some((row) => typeof row.name !== 'string'
          || String(row.coll).toUpperCase() !== 'BINARY' || Number(row.desc) !== 0)) {
        throw new Error(`A9 schema v4 canonical profile has unsafe explicit index ${index.name}`);
      }
    }
  }
  const triggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name LIKE 'a9_%' LIMIT 1",
  ).get();
  if (triggers) throw new Error(`A9 schema v4 ${profile} profile has unexpected triggers`);
  const eventSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='a9_events'").get() as any;
  if (!/\bid\s+integer\s+primary\s+key\s+autoincrement\b/i.test(String(eventSql?.sql ?? ''))) {
    throw new Error('A9 schema v4 a9_events.id must be AUTOINCREMENT');
  }
}

function a8TablesPresentStrict(db: SqliteDatabase): boolean {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='a8_workspaces'").get();
  if (!row) return false;
  assertA8WorkspaceSchema(db);
  return true;
}

function assertA8WorkspaceSchema(db: SqliteDatabase): void {
  const info = db.prepare('PRAGMA table_info(a8_workspaces)').all() as any[];
  const columns = info.map((row) => row.name)
    .filter((name): name is string => typeof name === 'string');
  const required = [
    'workspace_id', 'schema_version', 'canonical_path', 'comparison_key',
    'display_name', 'created_at', 'last_opened_at', 'archived_at',
  ];
  const missing = required.filter((name) => !columns.includes(name));
  if (missing.length > 0) {
    throw new Error(`A8 workspace schema mismatch; missing columns: ${missing.join(', ')}`);
  }
  const expected: Record<string, { type: 'TEXT' | 'INTEGER'; notnull: boolean; primary?: boolean }> = {
    workspace_id: { type: 'TEXT', notnull: false, primary: true },
    schema_version: { type: 'INTEGER', notnull: true },
    canonical_path: { type: 'TEXT', notnull: true },
    comparison_key: { type: 'TEXT', notnull: true },
    display_name: { type: 'TEXT', notnull: true },
    created_at: { type: 'TEXT', notnull: true },
    last_opened_at: { type: 'TEXT', notnull: false },
    archived_at: { type: 'TEXT', notnull: false },
  };
  for (const [name, contract] of Object.entries(expected)) {
    const row = info.find((item) => item.name === name);
    if (String(row?.type ?? '').toUpperCase() !== contract.type
      || Boolean(Number(row?.notnull)) !== contract.notnull
      || Boolean(Number(row?.pk)) !== Boolean(contract.primary)) {
      throw new Error(`A8 workspace schema mismatch; invalid column contract: ${name}`);
    }
  }
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='a8_workspaces'").get() as any;
  const normalizedSql = String(tableSql?.sql ?? '').toLowerCase().replace(/[\s"`\[\]]+/g, '');
  if (!normalizedSql.includes('check(schema_version=1)')) {
    throw new Error('A8 workspace schema mismatch; schema_version CHECK is missing');
  }
  const uniqueComparisonKey = (db.prepare('PRAGMA index_list(a8_workspaces)').all() as any[]).some((index) => {
    if (Number(index.unique) !== 1 || Number(index.partial) !== 0) return false;
    const names = (db.prepare(`PRAGMA index_info(${String(index.name)})`).all() as any[])
      .sort((left, right) => Number(left.seqno) - Number(right.seqno))
      .map((row) => row.name);
    return names.length === 1 && names[0] === 'comparison_key';
  });
  if (!uniqueComparisonKey) throw new Error('A8 workspace schema mismatch; comparison_key UNIQUE is missing');
}

function tablePresent(db: SqliteDatabase, tableName: string): boolean {
  try {
    const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(tableName);
    return Boolean(row);
  } catch (_err) {
    return false;
  }
}

function readSchemaVersion(db: SqliteDatabase): number | undefined {
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='a9_meta'",
  ).get() as unknown;
  if (!table) return undefined;
  const rows = db.prepare('SELECT id, schema_version FROM a9_meta').all() as any[];
  if (rows.length !== 1 || rows[0]?.id !== 1 || !Number.isInteger(rows[0]?.schema_version) || rows[0].schema_version < 1) {
    throw new Error('A9_SCHEMA_INVALID: a9_meta 必须且只能包含 id=1 的正整数 schema_version。');
  }
  return rows[0].schema_version;
}

function readDataVersion(db: SqliteDatabase): number {
  const value = Number(db.pragma('data_version', { simple: true }));
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('A9_SCHEMA_DATA_VERSION_INVALID: 无法读取 SQLite data_version。');
  }
  return value;
}

function backupDatabase(
  db: SqliteDatabase,
  dataRoot: string,
  openDatabase: A9OpenOptions['openDatabase'],
): { path: string; sha256: string } {
  const backupDir = path.join(dataRoot, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let suffix = 0;
  let backupPath: string;
  do {
    const uniqueSuffix = suffix === 0 ? '' : `-${suffix}`;
    backupPath = path.join(backupDir, `pre-a9-${stamp}-${process.pid}${uniqueSuffix}.db`);
    suffix += 1;
  } while (fs.existsSync(backupPath));

  try {
    // VACUUM INTO 由 SQLite 生成事务一致的独立数据库；它会读取已提交的 WAL
    // 页面，且不依赖 checkpoint 能否取得排他锁。
    db.prepare('VACUUM INTO ?').run(backupPath);
    const bytes = fs.readFileSync(backupPath);
    if (bytes.length < 16 || bytes.subarray(0, 16).toString('ascii') !== 'SQLite format 3\u0000') {
      throw new Error('迁移备份可读性检查失败：不是有效 SQLite 文件头。');
    }
    let validationDb: SqliteDatabase | undefined;
    try {
      validationDb = openDatabase(backupPath, { readonly: true });
      if (String(validationDb.pragma('quick_check', { simple: true })).toLowerCase() !== 'ok') {
        throw new Error('迁移备份可读性检查失败：SQLite quick_check 未通过。');
      }
    } finally {
      try { validationDb?.close(); } catch (_closeError) { /* best effort */ }
    }
    return {
      path: backupPath,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (err) {
    // 不把不完整快照暴露为可恢复备份。
    try { fs.rmSync(backupPath, { force: true }); } catch (_cleanupError) { /* best effort */ }
    throw err;
  }
}

function displayNameFor(workspacePath: string): string {
  const base = workspacePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? workspacePath;
  return base.length > 0 ? base : workspacePath;
}

function sameWorkspacePath(left: string, right: string): boolean {
  // win32.isAbsolute('/w') is true too. A POSIX root alone is not a drive/UNC
  // path and must not make POSIX conversation ownership case-insensitive.
  const looksWindows = process.platform === 'win32' || [left, right].some((value) =>
    path.win32.isAbsolute(value) && path.win32.parse(value).root.length > 1);
  if (looksWindows) {
    return path.win32.normalize(left).replace(/[\\/]+$/, '').toLowerCase()
      === path.win32.normalize(right).replace(/[\\/]+$/, '').toLowerCase();
  }
  return path.resolve(left) === path.resolve(right);
}

function parseConversationModeOverride(value: unknown): 'full_access' | 'read_only' | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (entry.version !== 1) return null;
  if (entry.mode === 'full_access' || entry.mode === 'read_only') return entry.mode;
  return null;
}

function conversationFromRow(row: any): A9ConversationRecord {
  let modeOverride: 'full_access' | 'read_only' | null = null;
  if (typeof row.metadata_json === 'string' && row.metadata_json !== '{}') {
    try {
      const parsed = JSON.parse(row.metadata_json);
      if (parsed && typeof parsed === 'object') modeOverride = parseConversationModeOverride((parsed as any).modeOverride);
    } catch (_err) { /* corrupt JSON diagnostics handled by getConversationMetadata */ }
  }
  return {
    sessionId: row.session_id,
    workspacePath: row.workspace_path,
    title: row.title,
    titleSource: row.title_source,
    state: row.state,
    activity: row.activity || 'idle',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActivatedAt: row.last_activated_at,
    ...(modeOverride ? { modeOverride } : {}),
  };
}

export function normalizeConversationTitle(value: string, maxLength: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value));
}

function parseConversationReminder(value: unknown): A9ConversationReminder | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (item.version !== 1 || typeof item.id !== 'string' || !item.id || item.id.length > 80) return null;
  if (!isIsoTimestamp(item.dueAt) || !isIsoTimestamp(item.createdAt)) return null;
  if (item.status !== 'pending' && item.status !== 'due') return null;
  for (const key of ['firedAt', 'notifiedAt']) {
    if (item[key] !== null && item[key] !== undefined && !isIsoTimestamp(item[key])) return null;
  }
  if (item.status === 'pending' && item.firedAt) return null;
  return { version: 1, id: item.id, dueAt: item.dueAt as string, createdAt: item.createdAt as string,
    status: item.status, firedAt: (item.firedAt as string | null | undefined) ?? null,
    notifiedAt: (item.notifiedAt as string | null | undefined) ?? null };
}

function parseConversationInbox(value: unknown): A9ConversationInbox {
  const empty: A9ConversationInbox = { version: 1, settledAt: null, activeSince: null, lastVisitedAt: null };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return empty;
  const inbox = value as Record<string, unknown>;
  if (inbox.version !== 1) return empty;
  for (const key of ['settledAt', 'activeSince', 'lastVisitedAt']) {
    const time = inbox[key];
    if (time !== undefined && time !== null && (typeof time !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(time)
      || !Number.isFinite(Date.parse(time)))) return empty;
  }
  return { version: 1, settledAt: inbox.settledAt as string ?? null,
    activeSince: inbox.activeSince as string ?? null, lastVisitedAt: inbox.lastVisitedAt as string ?? null };
}

function safeParse(text: string, context?: SafeParseContext): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
    if (context) {
      context.buffer.add({
        code: 'A9_PERSISTED_JSON_INVALID',
        detail: 'Persisted JSON is not an object; empty object returned for compatibility.',
        count: 1,
        table: context.table,
        rowId: String(context.rowId),
      });
    }
    return {};
  } catch (_err) {
    if (context) {
      context.buffer.add({
        code: 'A9_PERSISTED_JSON_INVALID',
        detail: 'Persisted JSON is invalid; empty object returned for compatibility.',
        count: 1,
        table: context.table,
        rowId: String(context.rowId),
      });
    }
    return {};
  }
}
