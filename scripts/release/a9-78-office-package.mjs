import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { verifyPatchedExecutable } from './pe-resource-patcher.mjs';
import { assertHash, loadJson, sha256Bytes, sha256File } from './release-contract.mjs';

export const officeDeveloperLockId = 'A9-78-DEVELOPER-INPUTS-D013-OFFICE';
export const officePdfDeveloperLockId = 'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF';
export const officePdfR2DeveloperLockId = 'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF-R2';
export const officePdfR3DeveloperLockId = 'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF-R3';
export const a980IconDeveloperLockId = 'A9-80-DEVELOPER-INPUTS-D013-OFFICE-PDF-R2';
export const a980IconR3DeveloperLockId = 'A9-80-DEVELOPER-INPUTS-D013-OFFICE-PDF-R3';
const lockBase = 'release/win7-product-v3';
const officeInputLock = `${lockBase}/a9-78-office-input-lock.json`;
const pdfSourceLock = `${lockBase}/a9-78-pdfium-source-lock.json`;
const pdfCandidateSourceLock = `${lockBase}/a9-78-pdfium-candidate-source-lock.json`;
const developmentLocks = new Map([
  [officeDeveloperLockId, 'a9-78-dev-input-lock.json'],
  [officePdfDeveloperLockId, 'a9-78-pdf-dev-input-lock.json'],
  [officePdfR2DeveloperLockId, 'a9-78-pdf-r2-dev-input-lock.json'],
  [officePdfR3DeveloperLockId, 'a9-78-pdf-r3-dev-input-lock.json'],
  [a980IconDeveloperLockId, 'a9-80-dev-input-lock.json'],
  [a980IconR3DeveloperLockId, 'a9-80-r3-dev-input-lock.json'],
]);
const excelScript = 'office-runtime/python/a9_excel_reconcile.py';
const manifestName = 'a9-office-inputs-manifest.json';
const pdfExe = 'a9_pdf_text.exe';
const pdfManifest = 'notices-manifest.json';
const digestPattern = /^[a-f0-9]{64}$/;
const checkedSources = ['CMakeLists.txt', 'argv_builder.cpp', 'argv_builder.h', 'helper.cpp', 'helper.h',
  'json_parser.cpp', 'json_parser.h', 'logic_tests.cpp', 'protocol.cpp', 'stream_writer.cpp', 'stream_writer.h',
  'whitelist.cpp', 'whitelist.h'].map((file) => `native/helper/${file}`);

export function isOfficeDeveloperLock(lockId) {
  return developmentLocks.has(lockId);
}

function developmentLock(lock) {
  return developmentLocks.get(lock.lock_id);
}

export function validateOfficePdfPin(pdf, candidateSource) {
  return pdf?.version === 'text-v1' && Number.isSafeInteger(pdf.bytes) && pdf.bytes > 0 && pdf.bytes <= 4 * 1024 * 1024 &&
    [pdf.sha256, pdf.notices_manifest_sha256, pdf.source_lock_sha256].every((hash) => digestPattern.test(hash || '')) &&
    (candidateSource ? digestPattern.test(pdf.candidate_source_lock_sha256 || '') : pdf.candidate_source_lock_sha256 === undefined);
}

function pdfSourcePins(pdf) {
  return [[pdfSourceLock, pdf.source_lock_sha256],
    ...(pdf.candidate_source_lock_sha256 === undefined ? [] : [[pdfCandidateSourceLock, pdf.candidate_source_lock_sha256]])];
}

export function validateOfficePdfRunner(runner, lockId) {
  const builds = runner?.reproducible_builds;
  if (!(runner?.review?.status === 'PASS' && typeof runner.review.reviewer === 'string' &&
      runner.review.reviewer.length > 0 && digestPattern.test(runner.review.return_report_sha256 || '') &&
      Array.isArray(builds) && builds.length === 2 &&
      builds.every((build) => digestPattern.test(build?.sha256 || '') &&
        digestPattern.test(build.evidence_binding_sha256 || '')) &&
      builds[0].sha256 !== builds[1].sha256 &&
      builds[0].filename === runner.filename && builds[0].sha256 === runner.sha256)) return false;

  if (Object.hasOwn(runner, 'public_source_snapshot')) {
    const snapshot = runner.public_source_snapshot;
    const files = snapshot?.files_sha256;
    return [officePdfR3DeveloperLockId, a980IconR3DeveloperLockId].includes(lockId) &&
      runner.build_kit?.revision === 'a9-78-office-pdf-r3' &&
      !Object.hasOwn(runner, 'source_commit') && !Object.hasOwn(runner.review, 'verifier_commit') &&
      snapshot?.schema_version === 1 && typeof files === 'object' && files !== null &&
      Object.keys(files).length === checkedSources.length &&
      checkedSources.every((file) => digestPattern.test(files[file] || '')) &&
      digestPattern.test(runner.review.historical_verifier_sha256 || '') &&
      runner.review.independent_review === 'NOT_PERFORMED' &&
      builds.every((build) => !Object.hasOwn(build, 'run_id') && digestPattern.test(build.run_id_sha256 || '') &&
        build.filename === `A9_78_D013_OFFICE_PDF_ARTIFACTS_${build.sha256}.zip`) &&
      builds[0].run_id_sha256 !== builds[1].run_id_sha256;
  }
  return /^[a-f0-9]{40}$/.test(runner.review.verifier_commit || '') &&
    builds.every((build) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(build.run_id || '') &&
      build.filename === `A9_78_D013_OFFICE_PDF_ARTIFACTS_${build.run_id}.zip`) &&
    builds[0].run_id !== builds[1].run_id;
}

function pdfNoticeFiles(bytes, pdf) {
  assertHash('A9_78_PDF_NOTICES_MANIFEST', sha256Bytes(bytes), pdf.notices_manifest_sha256);
  const inventory = JSON.parse(bytes.toString('utf8'));
  if (inventory.schemaVersion !== 1 || inventory.artifactSha256 !== pdf.sha256 ||
      !inventory.files || typeof inventory.files !== 'object' || Array.isArray(inventory.files)) {
    throw new Error('A9_78_PDF_NOTICES_INVALID');
  }
  const notices = Object.entries(inventory.files);
  if (notices.length === 0 || new Set(notices.map(([name]) => name.toLowerCase())).size !== notices.length ||
      notices.some(([name, digest]) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*\.txt$/.test(name) || !digestPattern.test(digest))) {
    throw new Error('A9_78_PDF_NOTICES_INVALID');
  }
  return notices;
}

export function verifyOfficeDeveloperInputs(root, lockPath, lock, git) {
  const lockBytes = fs.readFileSync(lockPath);
  if (!lockBytes.equals(Buffer.from(git(root, ['--no-replace-objects', 'show', `HEAD:${lockBase}/${developmentLock(lock)}`]))) ||
      !isDeepStrictEqual(lock, JSON.parse(lockBytes.toString('utf8')))) {
    throw new Error('A9_78_COMMITTED_DEVELOPER_LOCK_REQUIRED');
  }
  const runner = lock.inputs.runner_return_zip;
  try {
    if (Object.hasOwn(runner, 'public_source_snapshot')) {
      if (!validateOfficePdfRunner(runner, lock.lock_id)) throw new Error('A9_78_PUBLIC_SOURCE_SNAPSHOT_INVALID');
      const entries = git(root, ['--no-replace-objects', 'ls-tree', '-r', 'HEAD', '--', ...checkedSources]);
      const regularFiles = entries.trimEnd().split('\n')
        .filter((entry) => entry.startsWith('100644 blob ')).map((entry) => entry.split('\t')[1]);
      if (regularFiles.length !== checkedSources.length) throw new Error('A9_78_PUBLIC_SOURCE_FILE_SET');
      for (const file of checkedSources) {
        const expected = runner.public_source_snapshot.files_sha256[file];
        const committed = git(root, ['--no-replace-objects', 'show', `HEAD:${file}`], null);
        const working = path.join(root, file);
        if (!fs.lstatSync(working).isFile()) throw new Error('A9_78_PUBLIC_SOURCE_FILE_TYPE');
        assertHash(file, sha256Bytes(committed), expected);
        assertHash(file, sha256File(working), expected);
      }
    } else {
      git(root, ['merge-base', '--is-ancestor', runner.source_commit, 'HEAD']);
      git(root, ['diff', '--quiet', runner.source_commit, 'HEAD', '--', ...checkedSources]);
    }
  } catch {
    throw new Error('A9_78_LOCKED_HELPER_SOURCE_MISMATCH');
  }
  assertHash('A9_78_OFFICE_INPUT_LOCK', sha256File(path.join(root, officeInputLock)), lock.office.input_lock_sha256);
  assertHash('A9_78_EXCEL_SCRIPT', sha256File(path.join(root, 'src/shell', excelScript)), lock.office.excel_script_sha256);
  if (lock.office.pdf) {
    for (const [file, digest] of pdfSourcePins(lock.office.pdf)) {
      assertHash(`A9_78_PDF_SOURCE_LOCK:${path.basename(file)}`, sha256File(path.join(root, file)), digest);
    }
  }
}

export function stageOfficeDeveloperInputs(root, stage, nativeRoot, appRoot, lock, artifacts, pdfArtifacts) {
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
  if (lock.office.pdf) stagePdfDeveloperInputs(root, stage, output, lock.office.pdf, pdfArtifacts);
  return loadJson(inputPath);
}

function stagePdfDeveloperInputs(root, stage, officeRoot, pdf, artifacts) {
  if (!artifacts) throw new Error('A9_78_PDF_ARTIFACTS_REQUIRED');
  const source = path.resolve(artifacts);
  const notices = path.join(source, 'notices');
  if (![source, notices].every((directory) => fs.lstatSync(directory).isDirectory())) {
    throw new Error('A9_78_PDF_ARTIFACT_DIRECTORY_INVALID');
  }
  function read(relative) {
    const file = path.join(source, relative);
    if (!fs.lstatSync(file).isFile()) throw new Error(`A9_78_PDF_ARTIFACT_INVALID:${relative}`);
    return fs.readFileSync(file);
  }
  const executable = read(pdfExe);
  if (executable.length !== pdf.bytes) throw new Error('A9_78_PDF_EXECUTABLE_SIZE');
  assertHash('A9_78_PDF_EXECUTABLE', sha256Bytes(executable), pdf.sha256);
  const inventory = read(pdfManifest);
  const noticeFiles = pdfNoticeFiles(inventory, pdf);
  if (!isDeepStrictEqual(fs.readdirSync(notices).sort(), noticeFiles.map(([name]) => name).sort())) {
    throw new Error('A9_78_PDF_NOTICES_FILE_SET');
  }
  const destination = path.join(officeRoot, 'pdf');
  fs.mkdirSync(path.join(destination, 'notices'), { recursive: true });
  fs.writeFileSync(path.join(destination, pdfExe), executable, { flag: 'wx' });
  fs.writeFileSync(path.join(destination, pdfManifest), inventory, { flag: 'wx' });
  for (const [name, digest] of noticeFiles) {
    const relative = `notices/${name}`;
    const bytes = read(relative);
    assertHash(`A9_78_PDF_NOTICE:${name}`, sha256Bytes(bytes), digest);
    fs.writeFileSync(path.join(destination, relative), bytes, { flag: 'wx' });
  }
  for (const [file] of pdfSourcePins(pdf)) {
    fs.copyFileSync(path.join(root, file), path.join(stage, path.basename(file)), fs.constants.COPYFILE_EXCL);
  }
}

export function verifyOfficeZipBindings(lock, manifest, read) {
  const { office } = lock;
  if (manifest.source_dirty !== false || !/^[a-f0-9]{40}$/.test(manifest.source_commit) ||
      manifest.external_acceptance_eligible !== false || 'candidate' in manifest || 'release_authority' in manifest ||
      manifest.required_native?.office_manifest !== office.manifest_sha256 ||
      manifest.required_native?.office_excel_script !== office.excel_script_sha256 ||
      !isDeepStrictEqual(manifest.required_native?.office_python, office.python) ||
      !isDeepStrictEqual(manifest.required_native?.office_busybox, office.busybox) ||
      !isDeepStrictEqual(manifest.required_native?.office_pdf, office.pdf) ||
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
  const embeddedLock = developmentLock(lock);
  const lockBytes = read(embeddedLock);
  if (!isDeepStrictEqual(JSON.parse(lockBytes.toString('utf8')), lock)) throw new Error('A9_78_OFFICE_ZIP_DEVELOPER_LOCK_MISMATCH');
  const payload = new Map(manifest.files.map((file) => [file.path, file]));
  const upstreamEntry = lock.inputs.electron_zip.required_entry;
  const upstreamSha = lock.inputs.electron_zip.required_entry_sha256;
  let electronBinaryPath = upstreamEntry;
  let electronBinarySha = upstreamSha;
  const brandingPins = [];
  if (lock.branding) {
    const lockedExe = lock.branding.executable;
    const lockedExeSha = lock.branding.executable_sha256;
    const lockedManifestSha = lock.branding.manifest_sha256;
    if (!manifest.branding ||
        manifest.branding.executable !== lockedExe ||
        manifest.branding.upstream_electron_exe_sha256 !== upstreamSha ||
        !digestPattern.test(lockedExeSha || '') ||
        !digestPattern.test(lockedManifestSha || '') ||
        manifest.branding.executable_sha256 !== lockedExeSha ||
        manifest.branding.manifest_sha256 !== lockedManifestSha ||
        lockedExeSha === upstreamSha ||
        manifest.branding.icon_ico_sha256 !== lock.branding.icon_asset_sha256 ||
        manifest.branding.icon_svg_sha256 !== lock.branding.renderer_icon_asset_sha256) {
      throw new Error('A9_78_OFFICE_ZIP_BINDING_INVALID');
    }
    if (lockedExe.toLowerCase() !== upstreamEntry.toLowerCase() &&
        manifest.files.some((file) => file.path.toLowerCase() === upstreamEntry.toLowerCase())) {
      throw new Error(`A9_78_OFFICE_ZIP_UNEXPECTED_FILE:${upstreamEntry}`);
    }
    electronBinaryPath = lockedExe;
    electronBinarySha = lockedExeSha;
    const icoRel = 'resources/app/product/assets/app-icon.ico';
    const svgRel = 'resources/app/product/renderer/app-icon.svg';
    brandingPins.push([icoRel, lock.branding.icon_asset_sha256], [svgRel, lock.branding.renderer_icon_asset_sha256]);
    const packagedIcoBytes = read(icoRel);
    const packagedSvgBytes = read(svgRel);
    assertHash('A9_80_ZIP_ICON_ICO', sha256Bytes(packagedIcoBytes), lock.branding.icon_asset_sha256);
    assertHash('A9_80_ZIP_ICON_SVG', sha256Bytes(packagedSvgBytes), lock.branding.renderer_icon_asset_sha256);
    const packagedExeBytes = read(lockedExe);
    assertHash('A9_80_ZIP_BRANDED_EXE', sha256Bytes(packagedExeBytes), lockedExeSha);
    if (sha256Bytes(packagedExeBytes) === upstreamSha) {
      throw new Error('A9_80_ZIP_UNPATCHED_ELECTRON_EXE');
    }
    verifyPatchedExecutable(packagedExeBytes, {
      icoBytes: packagedIcoBytes,
      manifestSha256: lockedManifestSha,
      versionInfo: {
        productName: lock.branding.product_name,
        fileDescription: lock.branding.product_name,
        companyName: 'Win7 Coding Agent',
        internalName: path.basename(lockedExe, '.exe'),
        originalFilename: lockedExe,
        fileVersion: lock.version,
        productVersion: lock.version,
      },
    });
  } else if (manifest.branding !== undefined) {
    throw new Error('A9_78_OFFICE_ZIP_BINDING_INVALID');
  }
  const pins = [
    [embeddedLock, manifest.development_inputs?.native_input_lock_sha256],
    [path.basename(officeInputLock), office.input_lock_sha256],
    [electronBinaryPath, electronBinarySha],
    ...brandingPins,
    [officeRoot + manifestName, office.manifest_sha256],
    [`resources/app/${excelScript}`, office.excel_script_sha256],
    ['resources/native/runner/spike02_helper.exe', lock.inputs.runner_return_zip.required_entry_sha256],
    ['resources/native/storage/' + lock.inputs.storage_return_zip.required_entry.replace('output/runtime/', ''),
      lock.inputs.storage_return_zip.required_entry_sha256],
  ];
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
  if (office.pdf) {
    const pdfRoot = officeRoot + 'pdf/';
    const executable = pdfRoot + pdfExe;
    const inventory = pdfRoot + pdfManifest;
    if (payload.get(executable)?.size !== office.pdf.bytes ||
        payload.get(executable)?.sha256 !== office.pdf.sha256 ||
        pdfSourcePins(office.pdf).some(([file, digest]) => payload.get(path.basename(file))?.sha256 !== digest)) {
      throw new Error('A9_78_PDF_ZIP_BINDING_INVALID');
    }
    const pdfEntries = [[executable, office.pdf.sha256], [inventory, office.pdf.notices_manifest_sha256],
      ...pdfNoticeFiles(read(inventory), office.pdf).map(([name, digest]) => [pdfRoot + 'notices/' + name, digest])];
    for (const [relative, digest] of pdfEntries) {
      if (closure.has(relative) || payload.get(relative)?.sha256 !== digest) {
        throw new Error(`A9_78_PDF_ZIP_PIN_MISMATCH:${relative}`);
      }
      closure.add(relative);
    }
  }
  for (const relative of payload.keys()) {
    if (relative.toLowerCase().startsWith(officeRoot) && !closure.has(relative)) {
      throw new Error(`A9_78_OFFICE_ZIP_UNEXPECTED_FILE:${relative}`);
    }
  }
}
