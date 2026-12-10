import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { tempRoot } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import {
  assertHash,
  copyRuntimeDependencies,
  copyRuntimeJavaScript,
  createFileManifest,
  listPayloadFiles,
  sha256File,
  verifyPackagedJavaScript,
  verifyReleaseZip,
  writeJson,
} from '../release-contract.mjs';
import { createRequire } from 'node:module';
import { writeDeterministicZip } from '../zip-utils.mjs';

const HASH = '0'.repeat(64);

test('hash and forbidden-payload checks fail closed', () => {
  assert.doesNotThrow(() => assertHash('INPUT', HASH, HASH));
  assert.throws(() => assertHash('INPUT', '1'.repeat(64), HASH), /INPUT_SHA256_MISMATCH/);
  const root = tempRoot('a7-forbidden-');
  fs.writeFileSync(path.join(root, 'private.pem'), 'not-a-real-key', 'utf8');
  assert.throws(() => createFileManifest(root, ['private.pem']), /FORBIDDEN_PAYLOAD/);
});

test('release verifier checks the sidecar, every manifest file and native layout', () => {
  const root = tempRoot('a7-contract-');
  const packageName = 'Win7CodingAgent-test-win7-x64';
  const packageRoot = path.join(root, 'stage', packageName);
  const runner = path.join(packageRoot, 'resources', 'native', 'runner', 'spike02_helper.exe');
  const runnerManifest = path.join(packageRoot, 'resources', 'native', 'runner', 'runner-manifest.json');
  const storage = path.join(packageRoot, 'resources', 'native', 'storage', 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
  const runtime = path.join(packageRoot, 'resources', 'app', 'rc-runtime.json');
  fs.mkdirSync(path.dirname(runner), { recursive: true });
  fs.mkdirSync(path.dirname(storage), { recursive: true });
  fs.writeFileSync(runner, 'runner', 'utf8');
  fs.writeFileSync(storage, 'storage', 'utf8');
  fs.writeFileSync(path.join(packageRoot, 'payload.txt'), 'payload', 'utf8');
  writeJson(runnerManifest, {
    schema_version: 1,
    helper: { path: 'spike02_helper.exe', sha256: sha256File(runner) },
    profiles: [{
      id: 'win7-whoami', executable_path: 'C:\\Windows\\System32\\whoami.exe', sha256: HASH,
      risk: 'low', output_encoding: 'cp936', working_directory_roots: ['${RC_RUNNER_WORK_ROOT}'],
      argv_policy: { exact: [[]] },
    }],
    acceptance_action: { profile_id: 'win7-whoami', args: [] },
  });
  writeJson(runtime, {
    schema_version: 1, release_id: 'TEST-RC', version: '0.0.0-test',
    native_layout: 'EXTERNAL_TO_APP_AND_ASAR',
    runner_manifest: '../native/runner/runner-manifest.json',
    runner_manifest_sha256: sha256File(runnerManifest), runner_work_directory: 'runner-work',
    storage_module_root: '../native/storage/node_modules/better-sqlite3',
    storage_native_binding: '../native/storage/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    storage_database: 'state/agent-events-v2.db', storage_profile: 'E22-SQLITE343-LOCAL-SSD',
    unsupported: ['interactive-winpty', 'arbitrary-shell', 'network-drive-storage', 'hdd-performance-claim'],
  });

  const manifest = {
    schema_version: 1,
    release_id: 'TEST-RC',
    version: '0.0.0-test',
    source_commit: '1'.repeat(40),
    required_native: {
      runner_helper: sha256File(runner), better_sqlite3_node: sha256File(storage), electron_abi: 110,
    },
    gates: { developer_package_integrity: 'PASS', win10: 'NOT_PERFORMED', win7: 'NOT_PERFORMED' },
    files: createFileManifest(packageRoot, []),
  };
  writeJson(path.join(packageRoot, 'release-manifest.json'), manifest);
  const zipPath = path.join(root, `${packageName}.zip`);
  writeDeterministicZip(path.join(root, 'stage'), zipPath, 1786464000);
  const sidecarPath = `${zipPath}.sha256`;
  fs.writeFileSync(sidecarPath, `${sha256File(zipPath)}  ${path.basename(zipPath)}\n`, 'ascii');
  const lockPath = path.join(root, 'lock.json');
  writeJson(lockPath, {
    schema_version: 1,
    release_id: manifest.release_id,
    version: manifest.version,
    source_date_epoch: 1786464000,
    runtime_profiles: {
      runner: {
        id: 'win7-whoami', executable_path: 'C:\\Windows\\System32\\whoami.exe',
        executable_sha256: HASH, working_directory_token: '${RC_RUNNER_WORK_ROOT}', argv_exact: [[]],
      },
    },
    inputs: {
      electron: { sha256: HASH, required_entry_sha256: HASH },
      runner: { sha256: HASH, required_entry_sha256: HASH },
      storage: { sha256: HASH, required_entry_sha256: HASH },
    },
  });

  const result = verifyReleaseZip(zipPath, sidecarPath, lockPath);
  assert.equal(result.file_count, 5);
  assert.equal(result.native_file_count, 2);
  assert.equal(result.source_commit, manifest.source_commit);

  fs.writeFileSync(sidecarPath, `${'f'.repeat(64)}  ${path.basename(zipPath)}\n`, 'ascii');
  assert.throws(() => verifyReleaseZip(zipPath, sidecarPath, lockPath), /RC_ZIP_SIDECAR_MISMATCH/);
});

test('copyRuntimeDependencies omits development files and keeps Ajv functional and licensed', (t) => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-runtime-deps-'));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  fs.writeFileSync(path.join(stage, 'package.json'), '{"name":"stage-test","private":true}\n', 'utf8');
  const rows = copyRuntimeDependencies(process.cwd(), stage);
  assert.ok(rows.some((row) => row.name === 'ajv'));
  const files = listPayloadFiles(path.join(stage, 'node_modules'));
  assert.ok(files.length > 0);
  assert.equal(files.some((file) => /\.(?:d\.[cm]?ts|[cm]?ts|[cm]?js\.map|d\.[cm]?ts\.map)$/i.test(file)), false);
  for (const prefix of ['fast-uri/test/', 'fast-uri/benchmark/', 'json-schema-traverse/spec/']) {
    assert.equal(files.some((file) => file.startsWith(prefix)), false, prefix);
  }
  for (const file of ['fast-uri/index.js', 'fast-uri/LICENSE', 'json-schema-traverse/index.js', 'json-schema-traverse/LICENSE']) {
    assert.equal(sha256File(path.join(stage, 'node_modules', file)), sha256File(path.join('src/shell/node_modules', file)));
  }
  const requireFromStage = createRequire(path.join(stage, 'package.json'));
  const Ajv = requireFromStage('ajv');
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile({ type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false });
  assert.equal(validate({ id: 'ok' }), true);
  assert.equal(validate({ id: 123 }), false);
});

test('copyRuntimeDependencies rejects symlinked package root before reading metadata', () => {
  const fakeRoot = tempRoot('a7-symlink-root-');
  const external = path.join(fakeRoot, 'external-ajv');
  fs.mkdirSync(external, { recursive: true });
  fs.writeFileSync(path.join(external, 'package.json'), '{"name":"ajv","version":"8.0.0","license":"MIT"}\n', 'utf8');
  const nm = path.join(fakeRoot, 'src', 'shell', 'node_modules');
  fs.mkdirSync(nm, { recursive: true });
  fs.symlinkSync(external, path.join(nm, 'ajv'));
  const stage = tempRoot('a7-symlink-stage-');
  assert.throws(() => copyRuntimeDependencies(fakeRoot, stage), /SOURCE_SYMLINK_PROHIBITED/);
});

test('verifyPackagedJavaScript exercises packaged Ajv compilation and rejects a broken Ajv closure', () => {
  const stage = tempRoot('a7-verify-js-');
  fs.writeFileSync(path.join(stage, 'package.json'), '{"name":"stage-verify","private":true}\n', 'utf8');
  copyRuntimeJavaScript(path.join(process.cwd(), 'src/shell/dist'), path.join(stage, 'dist'));
  for (const mod of ['core', 'gateway', 'runner', 'state', 'workspace']) {
    copyRuntimeJavaScript(path.join(process.cwd(), 'src', mod, 'dist'), path.join(stage, mod, 'dist'));
  }
  copyRuntimeDependencies(process.cwd(), stage);
  assert.doesNotThrow(() => verifyPackagedJavaScript(stage));

  // Deleting an internal Ajv compile file must fail closed on a fresh appRoot (distinct path bypasses require.cache)
  const broken = tempRoot('a7-verify-js-broken-');
  fs.writeFileSync(path.join(broken, 'package.json'), '{"name":"stage-broken","private":true}\n', 'utf8');
  copyRuntimeJavaScript(path.join(process.cwd(), 'src/shell/dist'), path.join(broken, 'dist'));
  for (const mod of ['core', 'gateway', 'runner', 'state', 'workspace']) {
    copyRuntimeJavaScript(path.join(process.cwd(), 'src', mod, 'dist'), path.join(broken, mod, 'dist'));
  }
  copyRuntimeDependencies(process.cwd(), broken);
  fs.unlinkSync(path.join(broken, 'node_modules', 'ajv', 'dist', 'compile', 'validate', 'index.js'));
  assert.throws(() => verifyPackagedJavaScript(broken), /PACKAGED_MODULE_LOAD_FAILED:\.\/dist\/ipc\/schema\.js/);
});
