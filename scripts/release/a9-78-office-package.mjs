import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertHash, loadJson, sha256Bytes, sha256File } from './release-contract.mjs';

export const officeDeveloperLockId = 'A9-78-DEVELOPER-INPUTS-D013-OFFICE';
const lockBase = 'release/win7-product-v3';
const developmentLock = `${lockBase}/a9-78-dev-input-lock.json`;
const officeInputLock = `${lockBase}/a9-78-office-input-lock.json`;
const excelScript = 'office-runtime/python/a9_excel_reconcile.py';
const manifestName = 'a9-office-inputs-manifest.json';

export function verifyOfficeDeveloperInputs(root, lockPath, lock, git) {
  if (!fs.readFileSync(lockPath).equals(Buffer.from(git(root, ['show', `HEAD:${developmentLock}`])))) {
    throw new Error('A9_78_COMMITTED_DEVELOPER_LOCK_REQUIRED');
  }
  const runner = lock.inputs.runner_return_zip;
  const checkedSources = ['CMakeLists.txt', 'argv_builder.cpp', 'argv_builder.h', 'helper.cpp', 'helper.h',
    'json_parser.cpp', 'json_parser.h', 'logic_tests.cpp', 'protocol.cpp', 'stream_writer.cpp', 'stream_writer.h',
    'whitelist.cpp', 'whitelist.h'].map((file) => `native/helper/${file}`);
  try {
    git(root, ['merge-base', '--is-ancestor', runner.source_commit, 'HEAD']);
    git(root, ['diff', '--quiet', runner.source_commit, 'HEAD', '--', ...checkedSources]);
  } catch {
    throw new Error('A9_78_LOCKED_HELPER_SOURCE_MISMATCH');
  }
  assertHash('A9_78_OFFICE_INPUT_LOCK', sha256File(path.join(root, officeInputLock)), lock.office.input_lock_sha256);
  assertHash('A9_78_EXCEL_SCRIPT', sha256File(path.join(root, 'src/shell', excelScript)), lock.office.excel_script_sha256);
}

export function stageOfficeDeveloperInputs(root, stage, nativeRoot, appRoot, lock, artifacts) {
  if (!artifacts) throw new Error('A9_78_OFFICE_ARTIFACTS_REQUIRED');
  const output = path.join(nativeRoot, 'office');
  execFileSync('python3', [path.join(root, 'scripts/release/stage-a9-78-office-inputs.py'),
    '--artifacts', path.resolve(artifacts), '--output', output, '--windows-layout']);
  assertHash('A9_78_OFFICE_MANIFEST', sha256File(path.join(output, manifestName)), lock.office.manifest_sha256);
  const inputPath = path.join(root, officeInputLock);
  fs.copyFileSync(inputPath, path.join(stage, path.basename(officeInputLock)), fs.constants.COPYFILE_EXCL);
  const script = path.join(appRoot, excelScript);
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(path.join(root, 'src/shell', excelScript), script, fs.constants.COPYFILE_EXCL);
  assertHash('A9_78_EXCEL_SCRIPT', sha256File(script), lock.office.excel_script_sha256);
  return loadJson(inputPath);
}

export function verifyOfficeZipBindings(lock, manifest, read) {
  const { office } = lock;
  if (manifest.source_dirty !== false || !/^[a-f0-9]{40}$/.test(manifest.source_commit) ||
      manifest.external_acceptance_eligible !== false || 'candidate' in manifest || 'release_authority' in manifest ||
      manifest.required_native?.office_manifest !== office.manifest_sha256 ||
      manifest.required_native?.office_excel_script !== office.excel_script_sha256 ||
      !isDeepStrictEqual(manifest.required_native?.office_python, office.python) ||
      !isDeepStrictEqual(manifest.required_native?.office_busybox, office.busybox) ||
      manifest.required_native?.runner_helper !== lock.inputs.runner_return_zip.required_entry_sha256 ||
      manifest.required_native?.runner_helper_profile !== lock.inputs.runner_return_zip.profile ||
      manifest.required_native?.runner_helper_protocol !== 3 ||
      manifest.required_native?.better_sqlite3_node !== lock.inputs.storage_return_zip.required_entry_sha256 ||
      manifest.required_native?.electron_abi !== lock.inputs.storage_return_zip.electron_abi ||
      manifest.gates?.win10 !== 'NOT_PERFORMED' || manifest.gates?.win7 !== 'NOT_PERFORMED') {
    throw new Error('A9_78_OFFICE_ZIP_BINDING_INVALID');
  }
  for (const [name, input] of Object.entries(lock.inputs)) {
    if (manifest.locked_inputs?.[name]?.sha256 !== input.sha256) throw new Error(`A9_78_OFFICE_ZIP_ARCHIVE_MISMATCH:${name}`);
  }
  const officeRoot = 'resources/native/office/';
  const embeddedLock = path.basename(developmentLock);
  const lockBytes = read(embeddedLock);
  if (!isDeepStrictEqual(JSON.parse(lockBytes.toString('utf8')), lock)) throw new Error('A9_78_OFFICE_ZIP_DEVELOPER_LOCK_MISMATCH');
  const pins = [
    [embeddedLock, manifest.development_inputs?.native_input_lock_sha256],
    [path.basename(officeInputLock), office.input_lock_sha256],
    [lock.inputs.electron_zip.required_entry, lock.inputs.electron_zip.required_entry_sha256],
    [officeRoot + manifestName, office.manifest_sha256],
    [`resources/app/${excelScript}`, office.excel_script_sha256],
    ['resources/native/runner/spike02_helper.exe', lock.inputs.runner_return_zip.required_entry_sha256],
    ['resources/native/storage/' + lock.inputs.storage_return_zip.required_entry.replace('output/runtime/', ''),
      lock.inputs.storage_return_zip.required_entry_sha256],
  ];
  const payload = new Map(manifest.files.map((file) => [file.path, file]));
  assertHash('A9_78_OFFICE_ZIP_DEVELOPER_LOCK', sha256Bytes(lockBytes), manifest.development_inputs?.native_input_lock_sha256);
  for (const [relative, hash] of pins) {
    if (payload.get(relative)?.sha256 !== hash) throw new Error(`A9_78_OFFICE_ZIP_PIN_MISMATCH:${relative}`);
  }
  const expected = JSON.parse(read(officeRoot + manifestName).toString('utf8'));
  if (expected.inputLockSha256 !== office.input_lock_sha256 || !Array.isArray(expected.files)) {
    throw new Error('A9_78_OFFICE_ZIP_INPUT_LOCK_MISMATCH');
  }
  const closure = new Set([officeRoot + manifestName]);
  for (const file of expected.files) {
    const relative = officeRoot + file.path;
    if (closure.has(relative)) throw new Error(`A9_78_OFFICE_ZIP_DUPLICATE_FILE:${relative}`);
    const actual = payload.get(relative);
    if (actual?.sha256 !== file.sha256 || actual?.size !== file.bytes) {
      throw new Error(`A9_78_OFFICE_ZIP_PIN_MISMATCH:${relative}`);
    }
    closure.add(relative);
  }
  for (const relative of payload.keys()) {
    if (relative.startsWith(officeRoot) && !closure.has(relative)) {
      throw new Error(`A9_78_OFFICE_ZIP_UNEXPECTED_FILE:${relative}`);
    }
  }
}
