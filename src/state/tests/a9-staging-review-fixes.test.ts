/// <reference path="./better-sqlite3.d.ts" />
/**
 * Staging independent-review P2 regressions (task index: box/staging-review-fixes).
 *
 * Real better-sqlite3, real State manager. Each case fails on c6ce8d68 and passes with the fix:
 * - a rebind over unparseable metadata (allowed by ADR-0347) must keep the damaged text instead of destroying it;
 * - a directory rename must select and update rows with the same platform path contract as its checks;
 * - a lock renewal blocked by another writer must not claim success.
 *
 * The workspace-lock PID-reuse limitation (P1) is documented in ADR-0362 and pinned here only as the
 * unchanged fail-closed contract; no takeover behaviour is added.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';
import { A9PersistenceManager, SqliteDatabase } from '../src';

describe('staging review P2 regressions', () => {
  let root: string;
  let manager: A9PersistenceManager;
  const open = () => {
    const outcome = A9PersistenceManager.open({ dataRoot: root, databasePath: path.join(root, 'state.db'),
      openDatabase: (file, options) => new Database(file, options) as unknown as SqliteDatabase });
    if (outcome.status !== 'ready') throw new Error(outcome.status);
    return outcome.manager;
  };
  const row = (id: string) => manager.db.prepare('SELECT workspace_path, metadata_json, updated_at FROM a9_sessions WHERE session_id = ?').get(id) as
    { workspace_path: string; metadata_json: string; updated_at: string };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'w7sr-'));
    manager = open();
  });
  afterEach(() => { try { manager.db.close(); } finally { fs.rmSync(root, { recursive: true, force: true }); } });

  describe('rebind never destroys damaged metadata (ADR-0347 keeps the rebind possible)', () => {
    it('rebinds an unparseable row, keeps the damaged text verbatim as a backup and reports it', () => {
      manager.createConversation('s', '/ws-a');
      manager.createConversation('keep', '/ws-a');
      const damaged = '{"modeOverride":{"version":1,"mode":"read_only"';
      manager.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(damaged, 's');

      manager.changeWorkdir('s', '/ws-a', '/ws-b', false);

      const stored = JSON.parse(row('s').metadata_json);
      expect(row('s').workspace_path).toBe('/ws-b');
      // The old (c6ce8d68) rebind wrote {workdir, binding} only and the damaged text was gone for good.
      expect(stored._damagedMetadataBackup).toEqual({ version: 1, capturedAt: expect.any(String), truncated: false, raw: damaged });
      expect(stored.workdir).toMatchObject({ version: 1, origin: 'linked', previousWorkspace: '/ws-a' });
      expect(manager.getDiagnostics().some(item => item.code === 'A9_CONVERSATION_METADATA_PRESERVED' && item.rowId === 's')).toBe(true);
      // The backup stays out of public metadata reads and is carried through later healthy writes and rebinds.
      expect(manager.getConversationMetadata('s')).not.toHaveProperty('_damagedMetadataBackup');
      manager.mergeConversationMetadata('s', { keep: 'yes' });
      manager.changeWorkdir('s', '/ws-b', '/ws-c', false);
      expect(JSON.parse(row('s').metadata_json)._damagedMetadataBackup.raw).toBe(damaged);
      // A neighbouring healthy conversation is untouched.
      expect(JSON.parse(row('keep').metadata_json)).not.toHaveProperty('_damagedMetadataBackup');
    });

    it('bounds the UTF-8 backup without splitting a surrogate pair', () => {
      manager.createConversation('s', '/ws-a');
      const prefix = '{"x":"' + '界'.repeat(2728);
      const damaged = prefix + '😀' + 'a'.repeat(8192);
      manager.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run(damaged, 's');
      manager.changeWorkdir('s', '/ws-a', '/ws-b', false);
      const backup = JSON.parse(row('s').metadata_json)._damagedMetadataBackup;
      expect(backup.truncated).toBe(true);
      expect(Buffer.byteLength(backup.raw, 'utf8')).toBe(8190);
      expect(backup.raw).toBe(prefix);
    });

    it('still rebinds healthy metadata, keeps unrelated settings and adds no backup', () => {
      manager.createConversation('s', '/ws-a');
      manager.mergeConversationMetadata('s', { keep: 'yes' });
      manager.changeWorkdir('s', '/ws-a', '/ws-b', false);
      expect(row('s').workspace_path).toBe('/ws-b');
      const stored = JSON.parse(row('s').metadata_json);
      expect(stored).toMatchObject({ keep: 'yes', workdir: { origin: 'linked' } });
      expect(stored).not.toHaveProperty('_damagedMetadataBackup');
    });

    // ADR-0411：对话自己的权限模式只适用于原工作区；改名是同一个目录，保留。
    it.each(['full_access', 'read_only'] as const)('a rebind drops the conversation\'s own %s mode in the same transaction; a rename keeps it', (mode) => {
      manager.createConversation('s', '/ws-a');
      manager.mergeConversationMetadata('s', { keep: 'yes' });
      manager.setConversationModeOverride('s', '/ws-a', mode);
      manager.changeWorkdir('s', '/ws-a', '/ws-b', false);
      expect(JSON.parse(row('s').metadata_json)).not.toHaveProperty('modeOverride');
      expect(JSON.parse(row('s').metadata_json)).toMatchObject({ keep: 'yes' });
      expect(manager.listConversations('/ws-b').find(item => item.sessionId === 's')).not.toHaveProperty('modeOverride');

      manager.createConversation('r', '/ws-c');
      manager.setConversationModeOverride('r', '/ws-c', mode);
      manager.changeWorkdir('r', '/ws-c', '/ws-c-renamed', true);
      expect(JSON.parse(row('r').metadata_json)).toMatchObject({ modeOverride: { version: 1, mode } });
    });

    it('a refused rebind keeps the conversation\'s own mode', () => {
      manager.createConversation('s', '/ws-a');
      manager.setConversationModeOverride('s', '/ws-a', 'full_access');
      manager.db.prepare("INSERT INTO a9_workspace_locks (workspace_path, owner_id, acquired_at, heartbeat_at) VALUES ('/ws-b', 'other', 'now', 'now')").run();
      expect(() => manager.changeWorkdir('s', '/ws-a', '/ws-b', false)).toThrow(expect.objectContaining({ code: 'A9_WORKSPACE_LOCKED' }));
      expect(JSON.parse(row('s').metadata_json)).toMatchObject({ modeOverride: { version: 1, mode: 'full_access' } });
      expect(row('s').workspace_path).toBe('/ws-a');
    });

    it('a directory rename still refuses a moved conversation with damaged metadata (fail-closed)', () => {
      manager.createConversation('s', '/ws-a');
      manager.db.prepare('UPDATE a9_sessions SET metadata_json = ? WHERE session_id = ?').run('{broken', 's');
      expect(() => manager.changeWorkdir('s', '/ws-a', '/ws-renamed', true))
        .toThrow(expect.objectContaining({ code: 'A9_CONVERSATION_METADATA_CORRUPT' }));
      expect(row('s')).toMatchObject({ workspace_path: '/ws-a', metadata_json: '{broken' });
    });
  });

  describe('rename uses the platform path contract for checks, selection and updates', () => {
    it('moves a Windows-style row stored with different letter case than the requested source', () => {
      manager.createConversation('s', 'C:\\Users\\Me\\Default');
      manager.setWorkspaceMode('C:\\Users\\Me\\Default', 'read_only');
      const source = 'c:\\users\\me\\default';
      const target = 'c:\\users\\me\\renamed';

      manager.changeWorkdir('s', source, target, true);

      expect(row('s').workspace_path).toBe(target);
      expect(manager.db.prepare('SELECT workspace_path FROM a9_workspaces').all()).toEqual([{ workspace_path: target }]);
      expect(manager.db.prepare('SELECT workspace_path FROM a9_workspace_conversation_state').all()).toEqual([{ workspace_path: target }]);
    });

    it('refuses a rename while a differently spelled lock row of the same Windows path is held', () => {
      manager.createConversation('s', 'C:\\Users\\Me\\Default');
      expect(manager.acquireWorkspaceLock('C:\\Users\\Me\\Default', 'main-1').acquired).toBe(true);
      expect(() => manager.changeWorkdir('s', 'c:\\users\\me\\default', 'c:\\users\\me\\renamed', true))
        .toThrow(expect.objectContaining({ code: 'A9_WORKSPACE_LOCKED' }));
      expect(row('s').workspace_path).toBe('C:\\Users\\Me\\Default');
    });

    it('refuses a rename while a differently spelled conversation is running', () => {
      const source = 'C:\\Users\\Me\\Default';
      manager.createConversation('s', source);
      manager.upsertTask('t', 's', 'active');
      expect(() => manager.changeWorkdir('s', source.toLowerCase(), 'c:\\users\\me\\renamed', true))
        .toThrow(expect.objectContaining({ code: 'A9_CONVERSATION_BUSY' }));
      expect(row('s').workspace_path).toBe(source);
    });

    it('refuses to choose between conflicting settings rows for one Windows path', () => {
      const source = 'C:\\Users\\Me\\Default';
      const alias = source.toLowerCase();
      manager.createConversation('s', source);
      manager.setWorkspaceMode(source, 'read_only');
      manager.setWorkspaceMode(alias, 'full_access');
      const settings = manager.db.prepare('SELECT * FROM a9_workspaces ORDER BY workspace_path');
      const before = settings.all();
      expect(before).toHaveLength(2);
      expect(() => manager.changeWorkdir('s', source, 'c:\\users\\me\\renamed', true))
        .toThrow(expect.objectContaining({ code: 'A9_WORKDIR_SOURCE_AMBIGUOUS' }));
      expect(settings.all()).toEqual(before);
      expect(row('s').workspace_path).toBe(source);
    });

    it('reserves a differently cased Windows target but treats POSIX paths as case-sensitive', () => {
      manager.createConversation('s', 'C:\\Users\\Me\\Default');
      manager.createConversation('other', 'C:\\Users\\Me\\Taken');
      expect(() => manager.changeWorkdir('s', 'C:\\Users\\Me\\Default', 'c:\\users\\me\\TAKEN', true))
        .toThrow(expect.objectContaining({ code: 'A9_WORKDIR_NAME_CONFLICT' }));

      manager.createConversation('p', '/w/Foo');
      manager.changeWorkdir('p', '/w/Foo', '/w/foo', true);
      expect(row('p').workspace_path).toBe('/w/foo');
    });
  });

  describe('lock renewal does not claim success while another writer blocks it', () => {
    it('reports A9_WORKSPACE_LOCK_RENEW_BUSY without touching the heartbeat, then renews once the writer is gone', () => {
      expect(manager.acquireWorkspaceLock('/ws', 'main-1').acquired).toBe(true);
      const heartbeat = () => (manager.db.prepare('SELECT heartbeat_at FROM a9_workspace_locks WHERE workspace_path = ?').get('/ws') as any).heartbeat_at;
      const before = heartbeat();
      const other = open();
      try {
        manager.db.exec('PRAGMA busy_timeout = 1');
        other.db.exec('BEGIN IMMEDIATE');
        const later = new Date(Date.parse(before) + 60_000);
        let failure: any;
        try { manager.renewWorkspaceLock('/ws', 'main-1', later); } catch (error) { failure = error; }
        expect(failure).toMatchObject({ code: 'A9_WORKSPACE_LOCK_RENEW_BUSY', retryable: true });
        expect(failure.sqliteCode).toMatch(/^SQLITE_BUSY/);
      } finally {
        try { other.db.exec('ROLLBACK'); } catch (_error) { /* already closed */ }
        other.db.close();
      }
      expect(heartbeat()).toBe(before);
      expect(manager.renewWorkspaceLock('/ws', 'main-1', new Date(Date.parse(before) + 60_000))).toBe(true);
      expect(manager.renewWorkspaceLock('/ws', 'main-other', new Date())).toBe(false);
    });
  });

  describe('P1 contract kept: a holder whose PID is alive is never displaced', () => {
    it('refuses takeover of an expired lock while the probe reports alive and takes over only on false/undefined', () => {
      expect(manager.acquireWorkspaceLock('/ws', 'main-1').acquired).toBe(true);
      const stale = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const refused = manager.acquireWorkspaceLock('/ws', 'main-2', { holderIsAlive: () => true, now: stale });
      expect(refused).toMatchObject({ acquired: false, holder: 'main-1' });
      // The refusal is marked as "alive but expired" so it can be reported; a fresh alive holder is not.
      expect(refused.staleAliveHolder?.heartbeatAgeMs).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000 - 1000);
      expect(manager.acquireWorkspaceLock('/ws', 'main-2', { holderIsAlive: () => true }).staleAliveHolder).toBeUndefined();
      expect(manager.acquireWorkspaceLock('/ws', 'main-2', { holderIsAlive: () => false, now: stale }))
        .toMatchObject({ acquired: true, holder: 'main-2' });
    });
  });
});
