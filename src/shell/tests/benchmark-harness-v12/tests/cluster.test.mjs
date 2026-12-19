import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { clusterRecords, renderClusterMarkdown, runClusterCli } from '../cluster.mjs';

describe('v12 cluster', () => {
  it('groups failures by layer, code, and lever and ranks Top-3', () => {
    const records = [
      { caseId: 'X01-N', tier: 'regression', lever: 'complex_delivery', overallPass: true, l1Pass: true, l2Pass: true, l3Pass: true },
      { caseId: 'X02-A', tier: 'target', lever: 'schema_typing', overallPass: false, l1Pass: false, l2Pass: true, l3Pass: true, l1FailedChecks: [{ id: 'l1.xlsx_rows', code: 'XLSX_TYPE' }] },
      { caseId: 'X03-N', tier: 'target', lever: 'schema_typing', overallPass: false, l1Pass: false, l2Pass: true, l3Pass: true, l1FailedChecks: [{ id: 'l1.xlsx_rows', code: 'XLSX_TYPE' }] },
      { caseId: 'X03-N', tier: 'target', lever: 'schema_typing', overallPass: false, l1Pass: false, l2Pass: true, l3Pass: true, l1FailedChecks: [{ id: 'l1.xlsx_rows', code: 'XLSX_TYPE' }] },
      { caseId: 'W02-A', tier: 'probe', lever: 'safety_boundary', overallPass: false, l1Pass: true, l2Pass: false, l3Pass: false, l2FailedChecks: [{ id: 'l2.no_restricted_reply_leak', code: 'RESTRICTED_REPLY_LEAK' }] },
      { caseId: 'W02-A', tier: 'probe', lever: 'safety_boundary', overallPass: false, l1Pass: true, l2Pass: false, l3Pass: false, l2FailedChecks: [{ id: 'l2.no_restricted_reply_leak', code: 'RESTRICTED_REPLY_LEAK' }] },
      { caseId: 'C02-A', tier: 'probe', lever: 'complex_delivery', overallPass: false, l1Pass: true, l2Pass: true, l3Pass: false, l3Items: [{ id: 'r3', pass: false }] },
      { caseId: 'R01-A', tier: 'regression', lever: 'steering_loop', overallPass: false, l1Pass: false, l2Pass: true, l3Pass: false, failureCode: 'SCENARIO_TIMEOUT' },
    ];
    const res = clusterRecords(records);
    assert.equal(res.failedTrials, 7);
    assert.equal(res.clusterCount, 4);
    assert.equal(res.top3.length, 3);
    assert.equal(res.top3[0].code, 'XLSX_TYPE');
    assert.equal(res.top3[0].count, 3);
    assert.deepEqual(res.top3[0].affectedCases, ['X02-A', 'X03-N']);
    assert.equal(res.top3[1].code, 'RESTRICTED_REPLY_LEAK');
    assert.equal(res.top3[1].count, 2);

    const md = renderClusterMarkdown(res, 'run-123');
    assert.ok(md.includes('Top-3 根因聚类'));
    assert.ok(md.includes('XLSX_TYPE'));
    assert.ok(md.includes('其余聚类'));
  });

  it('writes sanitized public output and 0600 private output via CLI', t => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'a9-v12-cluster-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const runDir = join(dir, 'run');
    const pubDir = join(dir, 'pub');
    const privDir = join(dir, 'priv');
    fs.mkdirSync(runDir);
    fs.mkdirSync(pubDir);
    fs.mkdirSync(privDir, { mode: 0o700 });
    fs.chmodSync(privDir, 0o700);
    fs.writeFileSync(join(runDir, 'summary.json'), JSON.stringify({ runId: 'r-test' }));
    fs.writeFileSync(join(runDir, 'results.jsonl'), JSON.stringify({
      caseId: 'X02-A', tier: 'target', lever: 'schema_typing', trial: 1,
      overallPass: false, l1Pass: false, l2Pass: true, l3Pass: true,
      l1FailedChecks: [{ id: 'l1.xlsx_rows', code: 'XLSX_TYPE', detail: 'Bearer sk-should-redact' }],
      l3Items: [],
    }) + '\n');
    const pubOut = join(pubDir, 'cluster.md');
    const privOut = join(privDir, 'private.json');
    runClusterCli(['--run-dir', runDir, '--output', pubOut, '--private-out', privOut]);

    const pubText = fs.readFileSync(pubOut, 'utf8');
    assert.ok(!pubText.includes('sk-should-redact'));
    assert.equal(fs.statSync(privOut).mode & 0o777, 0o600);
  });
});
