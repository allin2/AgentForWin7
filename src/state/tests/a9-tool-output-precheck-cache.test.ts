/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';
import { A9PersistenceManager } from '../src/a9-persistence';
import { inspectA9SchemaV4Profile } from '../src/a9-persistence';
import { SqliteDatabase } from '../src';

const openReal = (file: string, options?: { readonly?: boolean }): SqliteDatabase =>
  new Database(file, options?.readonly ? { readonly: true } : {}) as unknown as SqliteDatabase;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function setupManager(prefix = 'a9-tool-output-cache-'): { manager: A9PersistenceManager; dbPath: string; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  const dbPath = path.join(root, 'a9.db');
  const opened = A9PersistenceManager.open({ databasePath: dbPath, openDatabase: openReal, dataRoot: root });
  if (opened.status !== 'ready') throw new Error(`open failed: ${opened.status}`);
  const manager = opened.manager;
  manager.createConversation('s1', '/ws');
  manager.upsertTask('t1', 's1', 'active');
  manager.upsertTurn('turn1', 't1', 's1', 'active');
  return { manager, dbPath, root };
}

function outputPayload(toolCallId: string, outputSeq: number, overrides: Record<string, unknown> = {}, taskId = 't1') {
  return {
    data: {
      schemaVersion: 1, conversationId: 's1', taskId, turnId: 'turn1', toolCallId,
      requestId: `req-${toolCallId}`, stream: 'stdout', outputSeq, sourceSeqThrough: outputSeq,
      text: 'tick\n', rawBytesRead: 5, truncated: false, ...overrides,
    },
  };
}

function record(manager: A9PersistenceManager, toolCallId: string, outputSeq: number, overrides: Record<string, unknown> = {}) {
  return manager.recordToolEvent('s1', 'turn1', 'tool_output', outputPayload(toolCallId, outputSeq, overrides));
}

function reopen(dbPath: string, root: string): A9PersistenceManager {
  const opened = A9PersistenceManager.open({ databasePath: dbPath, openDatabase: openReal, dataRoot: root });
  if (opened.status !== 'ready') throw new Error(`reopen failed: ${opened.status}`);
  return opened.manager;
}

describe('A9 tool_output precheck cache and index', () => {
  it('invalidates the warm cache when another connection commits a write (data_version)', () => {
    const { manager, dbPath } = setupManager();
    const external = new Database(dbPath);
    try {
      const first = record(manager, 'call-a', 1);
      const second = record(manager, 'call-a', 2);
      expect(second.eventId).toBeGreaterThan(first.eventId);
      const stored = (external.prepare('SELECT payload_json FROM a9_events WHERE id = ?').get(second.eventId) as any).payload_json;
      const payload = JSON.parse(stored);
      payload.data.outputSeq = 5;
      external.prepare('UPDATE a9_events SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), second.eventId);
      // Cache previously held latest seq=2; external change makes latest stored seq=5.
      expect(() => record(manager, 'call-a', 3)).toThrow('A9_OUTPUT_EVENT_SEQUENCE');
      expect(record(manager, 'call-a', 6).eventId).toBeGreaterThan(second.eventId);
      external.prepare('DELETE FROM a9_events').run();
      // External delete removes every prior call-a row; seq=1 is valid again.
      expect(record(manager, 'call-a', 1).eventId).toBeGreaterThan(second.eventId);
    } finally {
      external.close();
      manager.db.close();
    }
  });

  it('does not pollute the cache on FAIL, IGNORE, or an outer transaction rollback', () => {
    const { manager } = setupManager();
    try {
      record(manager, 'call-a', 1);
      expect(record(manager, 'call-b', 1).eventId).toBeGreaterThan(0);
      // Nested successful write in an outer transaction that rolls back must not leak.
      expect(() => manager.db.transaction(() => {
        record(manager, 'call-b', 2);
        throw new Error('fixture rollback');
      })()).toThrow('fixture rollback');
      expect(record(manager, 'call-b', 2).eventId).toBeGreaterThan(0);

      for (const mode of ['FAIL', 'IGNORE'] as const) {
        const trigger = `a9_test_${mode.toLowerCase()}_tool_output`;
        const action = mode === 'FAIL' ? "SELECT RAISE(FAIL, 'fixture fail');" : 'SELECT RAISE(IGNORE);';
        manager.db.exec(`
          CREATE TRIGGER ${trigger} BEFORE INSERT ON a9_events
          WHEN NEW.event_type = 'tool_output' AND NEW.payload_json LIKE '%call-${mode.toLowerCase()}%'
          BEGIN ${action} END;
        `);
        try {
          expect(() => record(manager, `call-${mode.toLowerCase()}`, 1)).toThrow();
        } finally {
          manager.db.exec(`DROP TRIGGER ${trigger}`);
        }
        // Failed insert must not have been remembered as previous.
        expect(record(manager, `call-${mode.toLowerCase()}`, 1).eventId).toBeGreaterThan(0);
      }
    } finally { manager.db.close(); }
  });

  it('stays consistent after same-connection UPDATE, DELETE and retention pruning', () => {
    const { manager } = setupManager();
    try {
      const seeded = record(manager, 'call-u', 1);
      manager.db.prepare('UPDATE a9_events SET payload_json = ? WHERE id = ?')
        .run(JSON.stringify(outputPayload('call-u', 4)), seeded.eventId);
      expect(() => record(manager, 'call-u', 2)).toThrow('A9_OUTPUT_EVENT_SEQUENCE');
      expect(record(manager, 'call-u', 5).eventId).toBeGreaterThan(0);
      manager.db.prepare('DELETE FROM a9_events WHERE id = ?').run(seeded.eventId);
      // Deleting the earlier row leaves seq=5 as latest; seq=6 is next.
      expect(record(manager, 'call-u', 6).eventId).toBeGreaterThan(0);
      manager.db.prepare("DELETE FROM a9_events WHERE event_type = 'tool_output' AND payload_json LIKE '%call-u%'").run();
      expect(record(manager, 'call-u', 1).eventId).toBeGreaterThan(0);

      // Same-connection direct INSERT is detected without an INSERT trigger via
      // the cached per-turn MAX(id) watermark.
      record(manager, 'call-insert', 1);
      manager.db.prepare(`INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run('s1', 'turn1', 'tool', 'tool_output',
        JSON.stringify(outputPayload('call-insert', 2)), new Date().toISOString());
      expect(() => record(manager, 'call-insert', 2)).toThrow('A9_OUTPUT_EVENT_SEQUENCE');
      expect(record(manager, 'call-insert', 3).eventId).toBeGreaterThan(0);

      // Retention purge is a same-connection DELETE and must invalidate cached keys.
      manager.upsertTask('t2', 's1', 'completed');
      manager.upsertTurn('turn2', 't2', 's1', 'completed');
      const pruned = manager.recordToolEvent('s2', 'turn2', 'tool_output', {
        data: { ...outputPayload('call-prune', 1).data, conversationId: 's2', taskId: 't2', turnId: 'turn2' },
      });
      manager.saveSession('s2', '/ws');
      const old = '2000-01-01T00:00:00.000Z';
      manager.db.prepare('UPDATE a9_events SET session_id = ?, created_at = ? WHERE id = ?').run('s2', old, pruned.eventId);
      const retained = manager.enforceRetention(new Date('2026-12-15T00:00:00.000Z'));
      expect(retained.purgedEvents).toBeGreaterThan(0);
      const again = manager.recordToolEvent('s2', 'turn2', 'tool_output', {
        data: { ...outputPayload('call-prune', 1).data, conversationId: 's2', taskId: 't2', turnId: 'turn2' },
      });
      expect(again.eventId).toBeGreaterThan(pruned.eventId);
    } finally { manager.db.close(); }
  });

  it('ignores damaged JSON and rejects wrong fields exactly as before', () => {
    const { manager } = setupManager();
    try {
      const insert = manager.db.prepare(`INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`);
      // Malformed and wrong-type tool_output rows never match the precheck query.
      insert.run('s1', 'turn1', 'tool', 'tool_output', '{not-json', new Date().toISOString());
      insert.run('s1', 'turn1', 'tool', 'tool_output', JSON.stringify({ data: { toolCallId: 17 } }), new Date().toISOString());
      insert.run('s1', 'turn1', 'tool', 'tool_output', JSON.stringify({ data: { toolCallId: null } }), new Date().toISOString());
      expect(record(manager, 'call-clean', 1).eventId).toBeGreaterThan(0);
      // Valid prior row with missing fields still rejects the next chunk.
      insert.run('s1', 'turn1', 'tool', 'tool_output', JSON.stringify({ data: { toolCallId: 'call-wrong' } }), new Date().toISOString());
      expect(() => record(manager, 'call-wrong', 1)).toThrow('A9_OUTPUT_EVENT_SEQUENCE');
      // Malformed row after a valid row is ignored by both the direct query and cache.
      expect(record(manager, 'call-seq', 1).eventId).toBeGreaterThan(0);
      insert.run('s1', 'turn1', 'tool', 'tool_output', '{broken', new Date().toISOString());
      expect(record(manager, 'call-seq', 2).eventId).toBeGreaterThan(0);
      // Wrong-field rejection leaves the cache untouched.
      expect(() => record(manager, 'call-reject', 1, { outputSeq: 0 })).toThrow('A9_OUTPUT_EVENT_INVALID');
      expect(record(manager, 'call-reject', 1).eventId).toBeGreaterThan(0);
    } finally { manager.db.close(); }
  });

  it('restores multiple interleaved toolCallIds and isolates turns after reopen', () => {
    const { manager, dbPath, root } = setupManager();
    try {
      record(manager, 'call-a', 1);
      record(manager, 'call-b', 1);
      record(manager, 'call-a', 2);
      manager.upsertTurn('turn-other', 't1', 's1', 'active');
      const other = manager.recordToolEvent('s1', 'turn-other', 'tool_output', {
        data: { ...outputPayload('call-a', 1).data, turnId: 'turn-other' },
      });
      expect(other.eventId).toBeGreaterThan(0);
      manager.db.close();
      const restored = reopen(dbPath, root);
      try {
        expect(() => record(restored, 'call-a', 2)).toThrow('A9_OUTPUT_EVENT_SEQUENCE');
        expect(record(restored, 'call-a', 3).eventId).toBeGreaterThan(0);
        expect(record(restored, 'call-b', 2).eventId).toBeGreaterThan(0);
        expect(restored.recordToolEvent('s1', 'turn-other', 'tool_output', {
          data: { ...outputPayload('call-a', 2).data, turnId: 'turn-other' },
        }).eventId).toBeGreaterThan(other.eventId);
        expect(inspectA9SchemaV4Profile(restored.db)).toBe('canonical');
      } finally { restored.db.close(); }
    } finally {
      try { if ((manager.db as any).open) manager.db.close(); } catch (_error) { /* already closed */ }
    }
  });

  it('matches direct precheck semantics across malformed and wrong-type stored payloads', () => {
    const { manager } = setupManager();
    try {
      const insertRaw = manager.db.prepare(`INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`);
      const seed = (callId: string, payloadJson: string) => {
        insertRaw.run('s1', 'turn1', 'tool', 'tool_output', payloadJson, '2026-12-15T00:00:00.000Z');
      };
      const outcome = (fn: () => unknown): string => {
        try { fn(); return 'ok'; } catch (error) { return `err:${(error as Error).message}`; }
      };
      const variants: Array<{ name: string; stored: (callId: string) => unknown; nextSeq: number; next?: Record<string, unknown>; extra?: (callId: string) => void }> = [
        { name: 'matching object', stored: (id) => outputPayload(id, 1).data, nextSeq: 2 },
        { name: 'wrong requestId', stored: (id) => ({ ...outputPayload(id, 1).data, requestId: 'other' }), nextSeq: 2 },
        { name: 'string outputSeq', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: '1' }), nextSeq: 2 },
        { name: 'array outputSeq [1]', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: [1] }), nextSeq: 2 },
        { name: 'array outputSeq []', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: [] }), nextSeq: 1 },
        { name: 'object outputSeq', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: {} }), nextSeq: 1 },
        { name: 'null outputSeq', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: null }), nextSeq: 1 },
        { name: 'false outputSeq', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: false }), nextSeq: 1 },
        { name: 'true outputSeq', stored: (id) => ({ ...outputPayload(id, 1).data, outputSeq: true }), nextSeq: 2 },
        { name: 'numeric requestId', stored: (id) => ({ ...outputPayload(id, 1).data, requestId: 5 }), nextSeq: 2 },
        { name: 'null requestId', stored: (id) => ({ ...outputPayload(id, 1).data, requestId: null }), nextSeq: 2 },
        { name: 'missing taskId', stored: (id) => { const data = outputPayload(id, 1).data as any; delete data.taskId; return data; }, nextSeq: 2 },
        { name: 'empty object data', stored: (id) => ({ toolCallId: id }), nextSeq: 1 },
        { name: 'null data', stored: () => null, nextSeq: 1 },
        { name: 'array data', stored: () => [], nextSeq: 1 },
        { name: 'string data', stored: () => 'text', nextSeq: 1 },
        { name: 'malformed JSON', stored: () => null, nextSeq: 1, extra: () => {} },
        { name: 'numeric toolCallId', stored: (id) => ({ ...outputPayload(id, 1).data, toolCallId: 17 }), nextSeq: 1 },
        { name: 'latest malformed ignored', stored: (id) => outputPayload(id, 1).data, nextSeq: 2,
          extra: (id) => seed(id, '{broken') },
        { name: 'latest missing requestId overrides', stored: (id) => outputPayload(id, 1).data, nextSeq: 2,
          extra: (id) => seed(id, JSON.stringify({ data: { toolCallId: id, outputSeq: 1 } })) },
      ];
      variants.forEach((variant, index) => {
        const cacheId = `cache-${index}`;
        const directId = `direct-${index}`;
        for (const id of [cacheId, directId]) {
          if (variant.name === 'malformed JSON') seed(id, '{not-json');
          else seed(id, JSON.stringify({ data: variant.stored(id) }));
          variant.extra?.(id);
        }
        const cached = outcome(() => record(manager, cacheId, variant.nextSeq, variant.next));
        let direct = '';
        try {
          manager.db.transaction(() => {
            direct = outcome(() => record(manager, directId, variant.nextSeq, variant.next));
            throw new Error('rollback-fixture');
          })();
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'rollback-fixture') throw error;
        }
        expect({ name: variant.name, outcome: cached }).toEqual({ name: variant.name, outcome: direct });
      });
    } finally { manager.db.close(); }
  });

  it('keeps warm first-chunk precheck far below an uncached 10,000-event reload', () => {
    const { manager } = setupManager();
    try {
      // Warm the cache infrastructure, then bulk-fill the turn to 10,000 rows.
      record(manager, 'seed-0', 1);
      const insert = manager.db.prepare(`INSERT INTO a9_events (session_id, turn_id, kind, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`);
      const bulk = manager.db.transaction(() => {
        for (let i = 1; i < 10_000; i++) {
          insert.run('s1', 'turn1', 'tool', 'tool_output', JSON.stringify(outputPayload(`seed-${i}`, 1)), '2026-12-15T00:00:00.000Z');
        }
      });
      bulk();
      expect(manager.countEvents()).toBeGreaterThanOrEqual(10_000);

      // First call after direct bulk writes triggers one fresh per-turn load.
      const coldStart = process.hrtime.bigint();
      record(manager, 'call-bench-cold', 1);
      const coldReloadMs = Number(process.hrtime.bigint() - coldStart) / 1e6;

      const samples: number[] = [];
      for (let i = 0; i < 7; i++) {
        const started = process.hrtime.bigint();
        record(manager, `call-bench-${i}`, 1);
        samples.push(Number(process.hrtime.bigint() - started) / 1e6);
      }
      samples.sort((a, b) => a - b);
      const warmMedianMs = samples[Math.floor(samples.length / 2)];
      // Keep the benchmark numbers visible without asserting a brittle absolute
      // millisecond cap that flakes on loaded CI machines.
      console.log('[a9-tool-output-precheck-cache-bench]', JSON.stringify({
        events: manager.countEvents(),
        coldReloadMs: +coldReloadMs.toFixed(3),
        warmMedianMs: +warmMedianMs.toFixed(3),
        warmMinMs: +samples[0].toFixed(3),
        warmMaxMs: +samples[samples.length - 1].toFixed(3),
      }));
      expect(coldReloadMs).toBeGreaterThan(0);
      expect(warmMedianMs).toBeLessThan(Math.max(10, coldReloadMs / 10));
    } finally { manager.db.close(); }
  }, 30_000);
});
