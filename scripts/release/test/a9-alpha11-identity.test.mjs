import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { validateA9Lock, packageApplicationName } from '../build-a9-product-v3.mjs';
import { alpha4Lock, loadLock, assembleSuite, verifyHistoricalNativeInputs } from './a9-candidate-suite-fixture.mjs';

const lock = loadLock('a9-alpha11-input-lock.json');
const alpha11Source = '4a523ac5ed24e0bbbed7146c311312f2cb7bcf88';

test('alpha.11 binds WIN7-65 while preserving the approved native inputs', (t) => {
  const profile = validateA9Lock(lock);
  assert.equal(profile.task, 'A9-76');
  assert.equal(profile.candidate, 'WIN7-65');
  assert.equal(profile.version, '0.3.0-alpha.11');
  assert.equal(profile.sourceLockFile, 'a9-alpha11-input-lock.json');
  assert.equal(profile.lockFile, 'a9-batch2-input-lock.json');
  assert.equal(profile.kitFile, 'A9_BATCH2_VALIDATION_KIT.json');
  assert.equal(packageApplicationName(profile), 'win7-coding-agent-a9-alpha11');
  assert.deepEqual(lock.inputs, alpha4Lock.inputs);
  assert.deepEqual(lock.runtime_profiles, alpha4Lock.runtime_profiles);
  verifyHistoricalNativeInputs(t, lock, alpha11Source);
});

test('alpha.11 assembles the actual suite with its identity and unchanged acceptance cases', (t) => {
  const suite = assembleSuite(t, lock);
  const previous = assembleSuite(t, alpha4Lock);
  assert.equal(suite.fixtures.CONTRACT.candidate, 'WIN7-65');
  assert.equal(suite.fixtures.CONTRACT.version, '0.3.0-alpha.11');
  assert.equal(suite.fixtures.CONTRACT.task, 'A9-76');
  for (const field of ['CASES', 'PHASES', 'CHAIN_STEPS', 'LIMITS', 'GATES', 'KNOWN_LIMITS']) {
    assert.deepEqual(suite.fixtures[field], previous.fixtures[field], field);
  }
  assert.equal(suite.kit.kit_id, 'A9-76-WIN7-65-BATCH2-1');
});

test('assembled WIN7-65 cleanup is bound to the ordinary Session 1, with Session 2 reserved for the previous profile', (t) => {
  const current = assembleSuite(t, lock);
  const previous = assembleSuite(t, alpha4Lock);
  const runId = '01234567-89ab-4cde-8f01-23456789abcd';
  const runRoot = 'C:\\A9-DEV\\run\\01234567\\e';
  const candidateRoot = 'C:\\A9-DEV\\run\\01234567\\p';
  const sid = 'S-1-5-21-1708701742-428676696-1831205153-1001';
  const runtime = { electronPath: path.win32.join(runRoot, 'driver-electron', 'electron.exe') };
  const childPid = process.pid + 1;

  function fixture(suite, requestSession, observedSession, childSession = observedSession) {
    const smoke = suite.load(suite.profile.smokeScript);
    const attemptDir = fs.mkdtempSync(path.join(suite.root, 'cleanup-'));
    const image = path.win32.join(candidateRoot, 'electron.exe');
    const ctx = { runId, runRoot, candidateRoot, attemptDir,
      request: { candidate: suite.fixtures.CONTRACT.candidate, target: { account_sid: sid, machine_name: 'DCCS-CHAIZL-PC', session_id: requestSession },
        expires_at: new Date(Date.now() + 60000).toISOString(), evidence_root: runRoot, candidate_root: candidateRoot,
        bindings: { source_commit: '0'.repeat(39) + '1' } } };
    const terminated = [];
    const identities = new Map([
      [process.pid, { pid: process.pid, parent: 90, session: observedSession, name: 'electron.exe',
        image: runtime.electronPath, created: '20261126160000.000000+000', sid }],
      [childPid, { pid: childPid, parent: process.pid, session: childSession, name: 'electron.exe',
        image, created: '20261126160001.000000+000', sid }],
    ]);
    const scope = smoke.createCleanupScope(ctx, runtime, 'release_exit', {
      hostname: () => 'DCCS-CHAIZL-PC',
      exec(operation) {
        if (operation === 'whoami_groups') return { status: 0, stdout: 'S-1-16-8192' };
        if (operation === 'wmic_process_commands') {
          return { status: 0, stdout: [...identities.keys()].map(pid => `CommandLine=\r\nProcessId=${pid}\r\n\r\n`).join('') };
        }
        assert.equal(operation, 'wmic_processes');
        const rows = [...identities.values()].map(i => ['box', i.created, i.image, i.name, i.parent, i.pid, i.session].join(','));
        return { status: 0, stdout: ['Node,CreationDate,ExecutablePath,Name,ParentProcessId,ProcessId,SessionId', ...rows].join('\r\n') };
      },
      owner(pid, expected) {
        const identity = identities.get(pid);
        assert.ok(identity);
        if (!expected) return { status: 'FACTS', identity };
        assert.deepEqual(identity, expected);
        terminated.push(pid);
        identities.delete(pid);
        return { status: 'TERMINATED', identity };
      },
    });
    return { scope, terminated };
  }

  for (const [suite, session, forbiddenSession] of [[current, 1, 2], [previous, 2, 1]]) {
    const valid = fixture(suite, session, session);
    valid.scope.admit();
    valid.scope.bind(process.pid);
    valid.scope.terminate(childPid, false);
    assert.deepEqual(valid.terminated, [childPid]);
    const wrongRequest = fixture(suite, forbiddenSession, forbiddenSession);
    assert.throws(() => wrongRequest.scope.admit(), /CLEANUP_AUTHORITY_MISMATCH/);
    const wrongObservation = fixture(suite, session, forbiddenSession);
    assert.throws(() => wrongObservation.scope.admit(), /CLEANUP_RUNTIME_IDENTITY_UNKNOWN/);
    assert.throws(() => wrongObservation.scope.bind(process.pid), /CLEANUP_DRIVER_NOT_BOUND/);
    const wrongDescendant = fixture(suite, session, session, forbiddenSession);
    wrongDescendant.scope.bind(process.pid);
    assert.throws(() => wrongDescendant.scope.terminate(process.pid, true), /CLEANUP_TARGET_NOT_AUTHORIZED/);
    for (const entry of [wrongRequest, wrongObservation, wrongDescendant]) assert.deepEqual(entry.terminated, []);
  }
});
