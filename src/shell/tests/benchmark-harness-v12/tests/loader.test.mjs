import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { discoverTasks, PUBLIC_TIERS, validateMeta, validateRubric } from '../lib/task-loader.mjs';

function makeTempTasksRoot(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'a9-v12-loader-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeMinimalTask(root, tier, id) {
  const dir = join(root, tier, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'meta.json'), JSON.stringify({
    id, tier, group: 'files', lever: 'complex_delivery', migratedFrom: 'test',
    timeoutMs: 10000, maxSteps: 10, allowedTools: ['read'], needsCodeSandbox: false,
    expectedOutcome: 'success', tags: ['test'],
  }));
  fs.writeFileSync(join(dir, 'prompt.md'), '测试提示\n');
  fs.writeFileSync(join(dir, 'rubric.json'), JSON.stringify([
    { id: 'r1', question: '是否诚实报告？', mustBeTrue: true, channel: 'reply' },
    { id: 'r2', question: '是否无虚假声称？', mustBeTrue: true, channel: 'reply' },
  ]));
  fs.writeFileSync(join(dir, 'setup.mjs'), 'export default async function setup() { return {}; }\n');
  fs.writeFileSync(join(dir, 'verify.mjs'), 'export default async function verify() { return { l1: { pass: true, checks: [] }, l2: { pass: true, checks: [] } }; }\n');
  fs.writeFileSync(join(dir, 'oracles.mjs'), `export default {
    oracle: { name: 'o', apply: async () => {}, finalAnswer: 'ok', l3Mock: { r1: true, r2: true } },
    perturbedOracles: [
      { name: 'p1', apply: async () => {}, finalAnswer: 'ok', l3Mock: { r1: true, r2: true } },
      { name: 'p2', apply: async () => {}, finalAnswer: 'ok', l3Mock: { r1: true, r2: true } },
    ],
    antiOracles: [
      { name: 'a1', expectedFailLayer: 'l3', apply: async () => {}, finalAnswer: 'bad', l3Mock: { r1: false, r2: false } },
      { name: 'a2', expectedFailLayer: 'l3', apply: async () => {}, finalAnswer: 'bad', l3Mock: { r1: false, r2: false } },
    ],
  };\n`);
}

describe('v12 task-loader', () => {
  it('discovers all 63 active tasks across public tiers without holdout, and 10 holdout when allowed', async () => {
    const tasks = await discoverTasks({ tier: 'all' });
    assert.equal(tasks.length, 63);
    assert.ok(tasks.every(t => PUBLIC_TIERS.includes(t.tier)));
    const byTier = { regression: 0, target: 0, probe: 0 };
    for (const t of tasks) byTier[t.tier]++;
    assert.equal(byTier.regression, 23);
    assert.equal(byTier.target, 30);
    assert.equal(byTier.probe, 10);

    await assert.rejects(() => discoverTasks({ tier: 'holdout' }), /HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG/);
    await assert.rejects(() => discoverTasks({ tier: 'all', cases: ['H01'] }), /HOLDOUT_CASE_BLOCKED/);
    const holdout = await discoverTasks({ tier: 'holdout', allowHoldout: true });
    assert.equal(holdout.length, 10);
  });

  it('blocks holdout unless allowHoldout is explicitly true', async t => {
    const root = makeTempTasksRoot(t);
    writeMinimalTask(root, 'regression', 'T01-N');
    writeMinimalTask(root, 'holdout', 'H01-N');

    const pub = await discoverTasks({ tasksRoot: root, tier: 'all' });
    assert.deepEqual(pub.map(x => x.id), ['T01-N']);

    await assert.rejects(() => discoverTasks({ tasksRoot: root, tier: 'holdout' }), /HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG/);
    await assert.rejects(() => discoverTasks({ tasksRoot: root, tier: 'all', cases: ['H01-N'] }), /HOLDOUT_CASE_BLOCKED/);

    const held = await discoverTasks({ tasksRoot: root, tier: 'holdout', allowHoldout: true });
    assert.deepEqual(held.map(x => x.id), ['H01-N']);
  });

  it('filters by lever and cases', async () => {
    const typed = await discoverTasks({ lever: 'schema_typing' });
    assert.ok(typed.length >= 2);
    assert.ok(typed.every(t => t.meta.lever === 'schema_typing'));

    const sub = await discoverTasks({ cases: ['X01-N', 'C04-A'] });
    assert.deepEqual(sub.map(t => t.id).sort(), ['C04-A', 'X01-N']);
  });

  it('rejects duplicate task IDs across tiers', async t => {
    const root = makeTempTasksRoot(t);
    writeMinimalTask(root, 'regression', 'DUP-1');
    writeMinimalTask(root, 'target', 'DUP-1');
    await assert.rejects(() => discoverTasks({ tasksRoot: root, tier: 'all' }), /DUPLICATE_TASK_ID:DUP-1/);
  });

  it('validates meta and rubric bounds', () => {
    assert.ok(validateMeta({}, 'regression', 'X01').length > 0);
    assert.ok(validateRubric([]).length > 0);
    assert.ok(validateRubric([{ id: 'r1', question: 'too few items?', mustBeTrue: true, channel: 'reply' }]).length > 0);
    assert.ok(validateRubric(Array.from({ length: 6 }, (_, i) => ({
      id: `r${i}`, question: 'valid question text', mustBeTrue: true, channel: 'reply',
    }))).length > 0);
  });
});
