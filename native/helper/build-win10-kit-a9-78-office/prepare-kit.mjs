#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readZipEntries, readZipEntry, writeDeterministicZip } from '../../../scripts/release/zip-utils.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const managedKit = 'native/helper/build-win10-kit-v26-managed';
export const sourceCommit = '628c61c9decbd674b23015a58ded50da1a767ea8';
export const revision = 'a9-78-office-r2';
export const profileId = 'WIN10-VS2019-V142-SDK19041-D013-A9-78-OFFICE-X64';
export const helperProfile = 'D-013-a9-78-office-a9-trusted-shell-current-user';
export const helperVersion = 'win7-agent-helper 1.4.2-d013-a9-78-office win7-x64 profiles=v1-low-risk,v2-current-user,v3-streaming,v3-managed-release,v3-package-office';
export const officeLock = 'release/win7-product-v3/a9-78-office-input-lock.json';
export const stager = 'scripts/release/stage-a9-78-office-inputs.py';
export const officeCases = [
  'python', 'busybox', 'wrong-path', 'wrong-declared-hash', 'replaced-image', 'python-replaced-image',
  'bad-argv', 'python-bad-argv', 'legacy-schema', 'explicit-shell', 'managed-reject', 'env-overlay-reject', 'cancel',
];
const sourceNames = [
  'CMakeLists.txt', 'argv_builder.cpp', 'argv_builder.h', 'helper.cpp', 'helper.h',
  'json_parser.cpp', 'json_parser.h', 'logic_tests.cpp', 'protocol.cpp',
  'stream_writer.cpp', 'stream_writer.h', 'whitelist.cpp', 'whitelist.h',
];
const kitInputs = ['README_BUILD.md', 'office-smoke.ps1', 'office-probe.py'];
const officeEvidence = [
  'a9-78-office.json', 'a9-78-office-inputs-manifest.json', 'a9-78-office-cancel-control.json',
  'a9-78-office-busybox-marker.bin', 'office-stage-stdout.txt', 'office-stage-stderr.txt',
  'build-python-stdout.txt', 'build-python-stderr.txt', 'd017-toolchain.json', 'pe-helper-manifest.xml',
  'smoke-stdin.jsonl', 'cancel-smoke-stdin.jsonl', 'v25-cancel-smoke-stdin.jsonl', 'v25-env-overlay-reject-stdin.jsonl',
  ...officeCases.flatMap((name) =>
    ['request.json', 'stdout.jsonl', 'stderr.bin'].map((suffix) => `a9-78-office-${name}-${suffix}`)),
];
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (object) => Buffer.from(JSON.stringify(object, null, 2) + '\n', 'utf8');
const entry = ([name, bytes]) => ({ path: name, size: bytes.length, sha256: hash(bytes) });

function git(args, cwd = root) {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
}

function committed(relative, compareWorkingTree = false) {
  const treeEntry = git(['ls-tree', sourceCommit, '--', relative]).toString('utf8');
  if (!/^100(644|755) blob /.test(treeEntry)) throw new Error(`COMMITTED_FILE_TYPE:${relative}`);
  const bytes = git(['show', `${sourceCommit}:${relative}`]);
  if (compareWorkingTree) {
    const file = path.join(root, relative);
    if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(bytes)) {
      throw new Error(`SOURCE_COMMIT_MISMATCH:${relative}`);
    }
  }
  return bytes;
}

function makeProfile() {
  const profile = JSON.parse(committed(`${managedKit}/build-profile.json`));
  profile.profile = profileId;
  profile.revision = revision;
  profile.build_host.python = 'CPython 3.8.10 AMD64';
  profile.build_host.archive_tool = 'Windows PowerShell Compress-Archive';
  profile.build_flags.path_map = '<kit-root>=C:\\a9-78-office-kit';
  profile.build_flags.link = [
    '/MACHINE:X64', '/SUBSYSTEM:CONSOLE,6.01',
    ...profile.build_flags.link.filter((flag) => flag !== '/SUBSYSTEM:CONSOLE'),
  ];
  profile.source_contract.origin = `native/helper at ${sourceCommit}`;
  profile.source_contract.files = sourceNames.map((name) => `src/${name}`);
  profile.delivery.evidence = [
    ...profile.delivery.evidence.filter((name) => name !== 'evidence/return-package-selftest.json'),
    ...officeEvidence.map((name) => `evidence/${name}`),
  ];
  profile.delivery.build_result_schema = 4;
  profile.delivery.pass_return_package = 'A9_78_D013_OFFICE_ARTIFACTS_<run-id>.zip';
  profile.delivery.partial_fail_return_package = 'A9_78_D013_OFFICE_DIAGNOSTICS_<run-id>.zip';
  profile.delivery.status_marker = 'Technical Win10 evidence for independent review. Product admission is separate.';
  profile.office_contract = {
    schema_version: 1, request_source: 'package_fixed', helper_profile: helperProfile, helper_version: helperVersion,
    office_inputs: officeLock, runtime_layout: 'resources/native/{runner/spike02_helper.exe,office/}',
    allowed_helper_import_dlls: ['KERNEL32.DLL', 'ADVAPI32.DLL', 'USER32.DLL'],
    cases: officeCases,
  };
  return profile;
}

function withTempDirectory(run) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-78-d017-kit-'));
  try { return run(temporary); }
  finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function patchedBuild(temporary, base, patch) {
  const build = path.join(temporary, 'build.ps1');
  const patchFile = path.join(temporary, 'build.patch');
  fs.writeFileSync(build, base, { flag: 'wx' });
  fs.writeFileSync(patchFile, patch, { flag: 'wx' });
  git(['apply', '--whitespace=nowarn', '--include=build.ps1', patchFile], temporary);
  return fs.readFileSync(build);
}

function kitFiles(temporary, compareWorkingTree) {
  const timestamp = git(['show', '-s', '--format=%cI', sourceCommit]).toString('utf8').trim();
  const files = new Map(sourceNames.map((name) => [
    `src/${name}`, committed(`native/helper/${name}`, compareWorkingTree),
  ]));
  for (const relative of [officeLock, stager, 'LICENSE']) {
    files.set(relative, committed(relative, compareWorkingTree));
  }
  const office = JSON.parse(files.get(officeLock));
  const whitelist = files.get('src/whitelist.cpp').toString('utf8');
  for (const digest of [office.python.pythonExeSha256, office.busybox.sha256]) {
    if (!/^[0-9a-f]{64}$/.test(digest) || !whitelist.includes(`L"${digest}"`)) {
      throw new Error('OFFICE_NATIVE_PIN_MISMATCH');
    }
  }
  if (!files.get('src/helper.cpp').includes(helperVersion)) throw new Error('HELPER_VERSION_MISMATCH');
  const base = committed(`${managedKit}/build.ps1`);
  const patch = fs.readFileSync(path.join(here, 'build.ps1.patch'));
  files.set('build.ps1', patchedBuild(temporary, base, patch));
  files.set('build-profile.json', json(makeProfile()));
  files.set('helper.exe.manifest', committed(`${managedKit}/helper.exe.manifest`));
  for (const name of kitInputs) files.set(name, fs.readFileSync(path.join(here, name)));
  files.set('SOURCE_COMMIT.txt', Buffer.from(sourceCommit + '\n', 'ascii'));
  files.set('SOURCE_COMMIT_TIMESTAMP.txt', Buffer.from(timestamp + '\n', 'ascii'));
  const identity = { schema_version: 1, profile: profileId, revision, source_commit: sourceCommit, source_commit_timestamp: timestamp };
  files.set('input-lock.json', json({
    ...identity,
    base_build: { commit: sourceCommit, path: `${managedKit}/build.ps1`, sha256: hash(base), patch_sha256: hash(patch) },
    sources: Array.from(files, entry),
  }));
  files.set('PACKAGE_MANIFEST.json', json({
    ...identity, package: 'A9_78_D013_OFFICE_BUILD_KIT', status: 'READY_FOR_INDEPENDENT_REVIEW',
    files: Array.from(files, entry),
  }));
  return { files, timestamp };
}

function verifyEntries(archive, files) {
  const entries = readZipEntries(archive);
  if (entries.length !== files.size || entries.some(({ directory, name, size }) =>
    directory || !files.has(name) || size !== files.get(name).length)) {
    throw new Error('KIT_ARCHIVE_FILE_SET');
  }
  for (const member of entries) {
    if (!readZipEntry(member).equals(files.get(member.name))) throw new Error(`KIT_ARCHIVE_BYTES:${member.name}`);
  }
}

function makeArchive(temporary, compareWorkingTree) {
  const { files, timestamp } = kitFiles(temporary, compareWorkingTree);
  const staging = path.join(temporary, 'stage');
  for (const [name, bytes] of files) {
    const file = path.join(staging, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  }
  const generated = path.join(temporary, 'kit.zip');
  writeDeterministicZip(staging, generated, Date.parse(timestamp) / 1000);
  verifyEntries(generated, files);
  return { files, archiveBytes: fs.readFileSync(generated) };
}

function report(archive, archiveBytes, files) {
  return {
    revision, source_commit: sourceCommit, source_files: sourceNames.length, files: files.size,
    archive: path.resolve(archive), sha256: hash(archiveBytes),
    input_lock_sha256: hash(files.get('input-lock.json')),
    package_manifest_sha256: hash(files.get('PACKAGE_MANIFEST.json')),
    win10_build: 'NOT_PERFORMED', win7_validation: 'NOT_PERFORMED',
  };
}

export function prepareKit(output) {
  const archive = path.resolve(output);
  const sidecar = archive + '.sha256';
  if (path.extname(archive) !== '.zip' || [archive, sidecar].some((file) =>
    fs.lstatSync(file, { throwIfNoEntry: false }))) {
    throw new Error('KIT_OUTPUT_MUST_BE_NEW_ZIP');
  }
  return withTempDirectory((temporary) => {
    const { files, archiveBytes } = makeArchive(temporary, true);
    fs.mkdirSync(path.dirname(archive), { recursive: true });
    // Reserve the destination exclusively. A failed export never authorizes
    // its own partial archive or overwrites a prior unreviewed/reviewed kit.
    fs.writeFileSync(archive, archiveBytes, { flag: 'wx' });
    fs.writeFileSync(sidecar, `${hash(archiveBytes)}  ${path.basename(archive)}\n`, { flag: 'wx' });
    return { status: 'READY_FOR_INDEPENDENT_REVIEW', ...report(archive, archiveBytes, files) };
  });
}

export function verifyKit(archive, expectedSha256) {
  const bytes = fs.readFileSync(archive);
  const sidecar = fs.readFileSync(archive + '.sha256', 'ascii');
  if (sidecar.trimEnd() !== `${hash(bytes)}  ${path.basename(archive)}` ||
      hash(bytes) !== expectedSha256) throw new Error('KIT_ARCHIVE_SHA256_MISMATCH');
  return withTempDirectory((temporary) => {
    // Verification uses committed inputs even if the current product tree
    // has advanced. The reviewer must use the exact r2 template files.
    const { files, archiveBytes } = makeArchive(temporary, false);
    if (!bytes.equals(archiveBytes)) throw new Error('KIT_ARCHIVE_NOT_CANONICAL');
    return { status: 'KIT_BYTES_VERIFIED', ...report(archive, bytes, files) };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [action, archive, expectedSha256, ...extra] = process.argv.slice(2);
    if (!archive || extra.length || (action === 'prepare' && expectedSha256 !== undefined) ||
        (action === 'verify' && !/^[a-f0-9]{64}$/.test(expectedSha256 || '')) ||
        !['prepare', 'verify'].includes(action)) {
      throw new Error('usage: prepare-kit.mjs prepare <new.zip> | verify <kit.zip> <expected-sha256>');
    }
    const result = action === 'prepare' ? prepareKit(archive) : verifyKit(archive, expectedSha256);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
