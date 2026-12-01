/// <reference path="./better-sqlite3.d.ts" />
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Database from 'better-sqlite3';

const { createA9AgentRuntime } = require('../../product/a9-agent-runtime');
const { startFixture } = require('../../../../scripts/win7-dev/a9-42-office-journey.cjs');
const journey = require('../../../../scripts/win7-dev/journeys/lightweight.cjs');

it('the A9-43 text journey crosses actual Runtime, Gateway, Workspace and SQLite', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a943-runtime-'));
  const workspaceRoot = path.join(root, '中文 workspace');
  const dataRoot = path.join(root, 'data');
  const server = startFixture(() => {}, { deadline: Date.now() + 20_000, versionTools: true });
  let runtime: ReturnType<typeof createA9AgentRuntime> | undefined;
  try {
    fs.mkdirSync(workspaceRoot);
    // The text journey needs fixture files, without decoding them as images.
    journey.seed(workspaceRoot, {
      createFromBitmap: () => ({
        toPNG: () => Buffer.from('fixture image', 'utf8'),
        toJPEG: () => Buffer.from('fixture jpeg', 'utf8'),
      }),
    });
    const url = await server.listen();
    runtime = createA9AgentRuntime({ workspaceRoot, dataRoot, ownerId: 'main-' + process.pid });
    runtime.setMode('full_access');
    await runtime.configureProvider({ baseUrl: url, model: 'a943-text-fixture', skipProbe: true, imageInputEnabled: false });
    const result = await runtime.submitTurn('a943:tools:off');
    assert.ok(['completed', 'completed_with_warnings'].includes(result.result?.outcome),
      JSON.stringify({ result, fixtureErrors: server.state.errors }));
    assert.equal(server.state.errors.length, 0, server.state.errors.join(','));
    assert.equal(server.state.lightweight?.done, true);
    assert.equal(server.state.lightweight.results.length, 6);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, journey.NOTE), 'utf8'), '第一行\n新锚点\n第三行\n');
    const db = new Database(path.join(dataRoot, 'a9-state.db'), { readonly: true });
    try {
      const events = db.prepare('SELECT event_type, payload_json FROM a9_events').all() as { payload_json: string }[];
      assert.ok(events.some(event => event.payload_json.includes('edit')));
      assert.ok(events.some(event => event.payload_json.includes('a943-sample')));
    } finally {
      db.close();
    }
  } finally {
    try {
      await runtime?.shutdown();
    } finally {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}, 30_000);
