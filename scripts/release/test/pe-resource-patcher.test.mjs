import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { buildA9ProductCandidate, validateA9Lock, verifyA9ProductZip } from '../build-a9-product-v3.mjs';
import { verifyOfficeZipBindings } from '../a9-78-office-package.mjs';
import {
  LANG_EN_US,
  RT_CURSOR,
  RT_GROUP_ICON,
  RT_ICON,
  RT_MANIFEST,
  RT_VERSION,
  buildVersionInfoBuffer,
  parseIcoFile,
  parsePe32Plus,
  parseResourceTree,
  parseVersionInfoBuffer,
  patchExecutableResources,
  serializeResourceSection,
  verifyPatchedExecutable,
} from '../pe-resource-patcher.mjs';
import { sha256File, writeJson } from '../release-contract.mjs';
import { readZipEntries, readZipEntry, writeDeterministicZip } from '../zip-utils.mjs';
import { tempRoot } from './temp-root.mjs';
import { syntheticV25Pe } from './v25-evidence-fixture.mjs';

const require = createRequire(import.meta.url);
const { loadA9PackageRuntime } = require('../../../src/shell/product/a9-package-runtime.js');
const digest = (b) => crypto.createHash('sha256').update(b).digest('hex');

function syntheticPeWithRsrc({ rsrcRawSize = 0x400, signed = false, sharedDataDirInRsrc = false, entryPointInRsrc = false, sizeOfHeaders = 0x400, rdataRawPtr = 0x400 } = {}) {
  const secAlign = 0x1000;
  const fileAlign = 0x200;
  const rdataRva = 0x1000;
  const rdataRawSize = 0x200;
  const rsrcRva = 0x2000;
  const rsrcRawPtr = rdataRawPtr + rdataRawSize;

  const manifestXml = Buffer.from('<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><trustInfo/></assembly>', 'utf8');
  const cursorBlob = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const oldIcon = Buffer.from('OLD_ICON_BYTES', 'ascii');
  const oldVer = buildVersionInfoBuffer({ productName: 'Electron', fileVersion: '22.3.27', originalFilename: 'electron.exe' });
  const leaves = [
    { type: RT_CURSOR, name: 1, lang: 0, codePage: 0, data: cursorBlob },
    { type: RT_ICON, name: 1, lang: LANG_EN_US, codePage: 0, data: oldIcon },
    { type: RT_GROUP_ICON, name: 1, lang: LANG_EN_US, codePage: 0, data: Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, oldIcon.length, 0, 0, 0, 1, 0]) },
    { type: RT_VERSION, name: 1, lang: LANG_EN_US, codePage: 0, data: oldVer },
    { type: RT_MANIFEST, name: 1, lang: LANG_EN_US, codePage: 0, data: manifestXml },
  ];
  const rsrcBytes = serializeResourceSection(leaves, rsrcRva);
  const actualRsrcRaw = Math.max(rsrcRawSize, Math.ceil(rsrcBytes.length / fileAlign) * fileAlign);
  const totalBytes = rsrcRawPtr + actualRsrcRaw + (signed ? 0x200 : 0);
  const buf = Buffer.alloc(totalBytes, 0);

  buf.writeUInt16LE(0x5a4d, 0);
  buf.writeUInt32LE(0x80, 0x3c);
  const pe = 0x80;
  buf.writeUInt32LE(0x4550, pe);
  buf.writeUInt16LE(0x8664, pe + 4);
  buf.writeUInt16LE(2, pe + 6);
  buf.writeUInt16LE(240, pe + 20);
  buf.writeUInt16LE(0x0022, pe + 22);

  const opt = pe + 24;
  buf.writeUInt16LE(0x020b, opt);
  buf.writeUInt32LE(rdataRawSize + actualRsrcRaw, opt + 8);
  if (entryPointInRsrc) {
    buf.writeUInt32LE(rsrcRva + actualRsrcRaw - 0x20, opt + 16);
  }
  buf.writeUInt32LE(secAlign, opt + 32);
  buf.writeUInt32LE(fileAlign, opt + 36);
  buf.writeUInt32LE(rsrcRva + Math.ceil(actualRsrcRaw / secAlign) * secAlign, opt + 56);
  buf.writeUInt32LE(sizeOfHeaders, opt + 60);
  buf.writeUInt32LE(16, opt + 108);
  const dd = opt + 112;
  buf.writeUInt32LE(rsrcRva, dd + 2 * 8);
  buf.writeUInt32LE(rsrcBytes.length, dd + 2 * 8 + 4);
  if (sharedDataDirInRsrc) {
    buf.writeUInt32LE(rsrcRva + 0x100, dd + 6 * 8);
    buf.writeUInt32LE(0x20, dd + 6 * 8 + 4);
  }
  if (signed) {
    buf.writeUInt32LE(rsrcRawPtr + actualRsrcRaw, dd + 4 * 8);
    buf.writeUInt32LE(0x200, dd + 4 * 8 + 4);
  }

  const sec0 = opt + 240;
  Buffer.from('.rdata\0\0', 'ascii').copy(buf, sec0);
  buf.writeUInt32LE(rdataRawSize, sec0 + 8);
  buf.writeUInt32LE(rdataRva, sec0 + 12);
  buf.writeUInt32LE(rdataRawSize, sec0 + 16);
  buf.writeUInt32LE(rdataRawPtr, sec0 + 20);
  buf.writeUInt32LE(0x40000040, sec0 + 36);

  const sec1 = sec0 + 40;
  Buffer.from('.rsrc\0\0\0', 'ascii').copy(buf, sec1);
  buf.writeUInt32LE(rsrcBytes.length, sec1 + 8);
  buf.writeUInt32LE(rsrcRva, sec1 + 12);
  buf.writeUInt32LE(actualRsrcRaw, sec1 + 16);
  buf.writeUInt32LE(rsrcRawPtr, sec1 + 20);
  buf.writeUInt32LE(entryPointInRsrc ? 0x60000060 : 0x40000040, sec1 + 36);

  rsrcBytes.copy(buf, rsrcRawPtr);
  if (entryPointInRsrc) {
    Buffer.from([0x48, 0x31, 0xc0, 0xc3]).copy(buf, rsrcRawPtr + actualRsrcRaw - 0x20);
  }
  return { peBytes: buf, manifestXml, cursorBlob };
}

test('parses real C3 app-icon.ico with all 8 Win7 frames', () => {
  const icoPath = path.join(process.cwd(), 'src', 'shell', 'product', 'assets', 'app-icon.ico');
  const parsed = parseIcoFile(fs.readFileSync(icoPath));
  assert.deepEqual(parsed.entries.map((e) => e.width), [16, 20, 24, 32, 48, 64, 128, 256]);
  assert.deepEqual(parsed.entries.map((e) => e.height), [16, 20, 24, 32, 48, 64, 128, 256]);
});

test('VS_VERSIONINFO builder round-trips strings and fixed numeric version', () => {
  const meta = {
    productName: 'Win7 Coding Agent',
    fileDescription: 'Win7 Coding Agent',
    companyName: 'Win7 Coding Agent',
    internalName: 'Win7CodingAgent',
    originalFilename: 'Win7CodingAgent.exe',
    fileVersion: '0.3.0-a9.80.dev.1',
    productVersion: '0.3.0-a9.80.dev.1',
  };
  const buf = buildVersionInfoBuffer(meta);
  const parsed = parseVersionInfoBuffer(buf);
  assert.deepEqual(parsed.fixed, { major: 0, minor: 3, patch: 0, build: 0 });
  assert.deepEqual(parsed.translation, [0x0409, 0x04b0]);
  assert.equal(parsed.strings.ProductName, 'Win7 Coding Agent');
  assert.equal(parsed.strings.OriginalFilename, 'Win7CodingAgent.exe');
  assert.equal(parsed.strings.FileVersion, '0.3.0-a9.80.dev.1');
});

test('patches PE32+ via both append_section and in_place deterministically while preserving manifest & cursors', () => {
  const icoBytes = fs.readFileSync(path.join(process.cwd(), 'src', 'shell', 'product', 'assets', 'app-icon.ico'));
  const versionInfo = {
    productName: 'Win7 Coding Agent',
    fileDescription: 'Win7 Coding Agent',
    companyName: 'Win7 Coding Agent',
    internalName: 'Win7CodingAgent',
    originalFilename: 'Win7CodingAgent.exe',
    fileVersion: '0.3.0-a9.80.dev.1',
    productVersion: '0.3.0-a9.80.dev.1',
  };

  const small = syntheticPeWithRsrc({ rsrcRawSize: 0x400 });
  const patchedA = patchExecutableResources(small.peBytes, { icoBytes, versionInfo });
  const patchedB = patchExecutableResources(small.peBytes, { icoBytes, versionInfo });
  assert.equal(patchedA.summary.mode, 'append_section');
  assert.equal(Buffer.compare(patchedA.bytes, patchedB.bytes), 0);
  const parsedA = parsePe32Plus(patchedA.bytes);
  const initDataSum = parsedA.sections.filter((s) => (s.characteristics & 0x00000040) !== 0).reduce((a, s) => (a + s.sizeOfRawData) >>> 0, 0);
  assert.equal(parsedA.sizeOfInitializedData, initDataSum);
  const verified = verifyPatchedExecutable(patchedA.bytes, { icoBytes, versionInfo, originalPeBytes: small.peBytes });
  assert.deepEqual(verified.frameSizes, [16, 20, 24, 32, 48, 64, 128, 256]);
  assert.equal(verified.manifestSha256, digest(small.manifestXml));

  const large = syntheticPeWithRsrc({ rsrcRawSize: 0x30000 });
  const patchedInPlace = patchExecutableResources(large.peBytes, { icoBytes, versionInfo });
  assert.equal(patchedInPlace.summary.mode, 'in_place');
  const verifiedInPlace = verifyPatchedExecutable(patchedInPlace.bytes, { icoBytes, versionInfo, originalPeBytes: large.peBytes });
  assert.deepEqual(verifiedInPlace.frameSizes, [16, 20, 24, 32, 48, 64, 128, 256]);

  // Shared section (another data directory points inside .rsrc) must NOT zero-fill in-place; falls back to append_section
  const shared = syntheticPeWithRsrc({ rsrcRawSize: 0x30000, sharedDataDirInRsrc: true });
  const patchedShared = patchExecutableResources(shared.peBytes, { icoBytes, versionInfo });
  assert.equal(patchedShared.summary.mode, 'append_section');
  verifyPatchedExecutable(patchedShared.bytes, { icoBytes, versionInfo, originalPeBytes: shared.peBytes });

  // Shared code / entry-point section must NOT zero-fill in-place; falls back to append_section preserving code bytes
  const sharedCode = syntheticPeWithRsrc({ rsrcRawSize: 0x30000, entryPointInRsrc: true });
  const codeInfo = parsePe32Plus(sharedCode.peBytes);
  const codeOff = codeInfo.sections[1].pointerToRawData + codeInfo.sections[1].sizeOfRawData - 0x20;
  const patchedSharedCode = patchExecutableResources(sharedCode.peBytes, { icoBytes, versionInfo });
  assert.equal(patchedSharedCode.summary.mode, 'append_section');
  assert.deepEqual(patchedSharedCode.bytes.subarray(codeOff, codeOff + 4), Buffer.from([0x48, 0x31, 0xc0, 0xc3]));
  verifyPatchedExecutable(patchedSharedCode.bytes, { icoBytes, versionInfo, originalPeBytes: sharedCode.peBytes });

  // Header slack check must compare against first section PointerToRawData, not only SizeOfHeaders
  const tightRaw = syntheticPeWithRsrc({ rsrcRawSize: 0x400, sizeOfHeaders: 0x400, rdataRawPtr: 0x1e0 });
  assert.throws(() => patchExecutableResources(tightRaw.peBytes, { icoBytes, versionInfo }), /PE_NO_HEADER_SLACK_FOR_SECTION/);
});

test('rejects signed PE binaries and detects tampered icon, SizeOfInitializedData, or manifest in verifyPatchedExecutable', () => {
  const icoBytes = fs.readFileSync(path.join(process.cwd(), 'src', 'shell', 'product', 'assets', 'app-icon.ico'));
  const signed = syntheticPeWithRsrc({ signed: true });
  assert.throws(() => patchExecutableResources(signed.peBytes, { icoBytes }), /PE_SIGNED_BINARY_UNSUPPORTED/);

  const small = syntheticPeWithRsrc({ rsrcRawSize: 0x400 });
  const versionInfo = { productName: 'Win7 Coding Agent', originalFilename: 'Win7CodingAgent.exe', fileVersion: '0.3.0-a9.80.dev.1' };
  const patched = patchExecutableResources(small.peBytes, { icoBytes, versionInfo });
  const badInitData = Buffer.from(patched.bytes);
  const badInfo = parsePe32Plus(badInitData);
  badInitData.writeUInt32LE((badInfo.sizeOfInitializedData - 0x200) >>> 0, badInfo.optOffset + 8);
  assert.throws(() => verifyPatchedExecutable(badInitData, { icoBytes, versionInfo }), /VERIFY_PE_SIZE_OF_INITIALIZED_DATA_MISMATCH/);

  const tampered = Buffer.from(patched.bytes);
  const peInfo = parsePe32Plus(tampered);
  const leaves = parseResourceTree(tampered, peInfo);
  const rsrcSec = peInfo.sections.find((s) => s.name === '.rsrc');
  const icon1 = leaves.find((l) => l.type === RT_ICON && l.name === 1);
  const idx = tampered.indexOf(icon1.data, rsrcSec.pointerToRawData);
  assert.ok(idx > 0);
  tampered[idx] ^= 0xff;
  assert.throws(() => verifyPatchedExecutable(tampered, { icoBytes, versionInfo }), /VERIFY_PE_ICON_FRAME_HASH_MISMATCH/);
});

test('enforces ADR-0399 profile scope for --brand-executable and builds byte-identical A9-80 package with strict ZIP checks', () => {
  const root = tempRoot('win7-a9-80-pkg-');
  const snapshot = path.join(root, 'repo');
  fs.mkdirSync(snapshot, { recursive: true });
  const files = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  }).trim().split('\n');
  for (const rel of files) {
    const src = path.join(process.cwd(), rel);
    if (rel.includes('/dist/') || !fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    const dst = path.join(snapshot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  fs.appendFileSync(path.join(snapshot, '.gitignore'), '\n**/dist/\n**/node_modules\n', 'utf8');
  if (fs.existsSync(path.join(process.cwd(), 'node_modules'))) {
    fs.symlinkSync(fs.realpathSync(path.join(process.cwd(), 'node_modules')), path.join(snapshot, 'node_modules'), 'dir');
  }
  for (const mod of ['core', 'gateway', 'git-adapter', 'runner', 'shell', 'state', 'workspace']) {
    fs.symlinkSync(fs.realpathSync(path.join(process.cwd(), 'src', mod, 'node_modules')), path.join(snapshot, 'src', mod, 'node_modules'), 'dir');
  }
  const officeMods = path.join(process.cwd(), 'src', 'shell', 'office-lite', 'node_modules');
  if (fs.existsSync(officeMods)) {
    fs.symlinkSync(fs.realpathSync(officeMods), path.join(snapshot, 'src', 'shell', 'office-lite', 'node_modules'), 'dir');
  }

  const inputsDir = path.join(root, 'inputs');
  fs.mkdirSync(inputsDir, { recursive: true });
  const { peBytes: electronPe } = syntheticPeWithRsrc({ rsrcRawSize: 0x400 });
  const helperPe = syntheticV25Pe();
  const sqlitePe = syntheticV25Pe({ characteristics: 0x2002 });

  const eDir = path.join(root, 'e');
  fs.mkdirSync(eDir, { recursive: true });
  fs.writeFileSync(path.join(eDir, 'electron.exe'), electronPe);
  fs.writeFileSync(path.join(eDir, 'LICENSE'), 'MIT');
  const electronZip = path.join(inputsDir, 'electron.zip');
  writeDeterministicZip(eDir, electronZip, 1787443200);

  const rDir = path.join(root, 'r');
  fs.mkdirSync(path.join(rDir, 'output'), { recursive: true });
  fs.writeFileSync(path.join(rDir, 'output/helper.exe'), helperPe);
  const runnerZip = path.join(inputsDir, 'runner.zip');
  writeDeterministicZip(rDir, runnerZip, 1787443200);

  const sDir = path.join(root, 's');
  fs.mkdirSync(path.join(sDir, 'output/runtime/node_modules/better-sqlite3/build/Release'), { recursive: true });
  fs.mkdirSync(path.join(sDir, 'output/runtime/node_modules/bindings'), { recursive: true });
  fs.mkdirSync(path.join(sDir, 'output/runtime/node_modules/file-uri-to-path'), { recursive: true });
  fs.writeFileSync(path.join(sDir, 'output/runtime/node_modules/better-sqlite3/build/Release/better_sqlite3.node'), sqlitePe);
  fs.writeFileSync(path.join(sDir, 'output/runtime/node_modules/bindings/package.json'), '{"name":"bindings"}');
  fs.writeFileSync(path.join(sDir, 'output/runtime/node_modules/file-uri-to-path/package.json'), '{"name":"file-uri-to-path"}');
  const storageZip = path.join(inputsDir, 'storage.zip');
  writeDeterministicZip(sDir, storageZip, 1787443200);

  execFileSync('git', ['init', '--quiet'], { cwd: snapshot });
  execFileSync('git', ['add', '.'], { cwd: snapshot });
  execFileSync('git', ['-c', 'user.name=A9 Test', '-c', 'user.email=a9@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'snapshot'], { cwd: snapshot });
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: snapshot, encoding: 'utf8' }).trim();

  // P1-1: Historical non-branding profile (A9-32) must reject --brand-executable and --no-brand-executable before build
  const a932Lock = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'release', 'win7-product-v3', 'a9-v26-managed-input-lock.json'), 'utf8'));
  a932Lock.lock_id = 'A9-32-DEVELOPER-INPUTS-D013-V26-MANAGED';
  a932Lock.provenance = { task: 'A9-32', development_only: true };
  a932Lock.gates = { win10: 'PASS_D013_V26_RETURN_REVIEWED', win7: 'NOT_PERFORMED', alpha: 'NOT_PERFORMED' };
  const a932LockPath = path.join(root, 'a9-32-lock.json');
  writeJson(a932LockPath, a932Lock);
  assert.throws(() => buildA9ProductCandidate({
    repositoryRoot: snapshot,
    lockPath: a932LockPath,
    electronZip,
    runnerZip,
    storageZip,
    outputRoot: path.join(root, 'out-forbidden-1'),
    brandExecutable: 'Win7CodingAgent.exe',
  }), /A9_BRAND_EXECUTABLE_PROFILE_FORBIDDEN:A9-32/);
  assert.throws(() => buildA9ProductCandidate({
    repositoryRoot: snapshot,
    lockPath: a932LockPath,
    electronZip,
    runnerZip,
    storageZip,
    outputRoot: path.join(root, 'out-forbidden-2'),
    brandExecutable: false,
  }), /A9_BRAND_EXECUTABLE_PROFILE_FORBIDDEN:A9-32/);

  // P1-1: A9-80 must reject --no-brand-executable and mismatched --brand-executable before build
  const realA980LockPath = path.join(snapshot, 'release', 'win7-product-v3', 'a9-80-dev-input-lock.json');
  assert.throws(() => buildA9ProductCandidate({
    repositoryRoot: snapshot,
    lockPath: realA980LockPath,
    electronZip,
    runnerZip,
    storageZip,
    outputRoot: path.join(root, 'out-a980-disabled'),
    brandExecutable: false,
  }), /A9_BRAND_EXECUTABLE_REQUIRED_BY_LOCK:Win7CodingAgent\.exe/);
  assert.throws(() => buildA9ProductCandidate({
    repositoryRoot: snapshot,
    lockPath: realA980LockPath,
    electronZip,
    runnerZip,
    storageZip,
    outputRoot: path.join(root, 'out-a980-wrongname'),
    brandExecutable: 'OtherApp.exe',
  }), /A9_BRAND_EXECUTABLE_LOCK_MISMATCH:OtherApp\.exe!=Win7CodingAgent\.exe/);

  // Build synthetic A9-80 office/pdf inputs matching committed lock in snapshot
  const officeInputsDir = path.join(root, 'office-inputs');
  const pyZipStage = path.join(root, 'py-zip-stage');
  fs.mkdirSync(officeInputsDir, { recursive: true });
  fs.mkdirSync(pyZipStage, { recursive: true });
  const pyExeBytes = Buffer.from('PY38-EXE');
  const pyDllBytes = Buffer.from('PY38-DLL');
  fs.writeFileSync(path.join(pyZipStage, 'python.exe'), pyExeBytes);
  fs.writeFileSync(path.join(pyZipStage, 'python38.dll'), pyDllBytes);
  const pyZipPath = path.join(officeInputsDir, 'python-3.8.10-embed-amd64.zip');
  writeDeterministicZip(pyZipStage, pyZipPath, 1787443200);
  const officeInputLockPath = path.join(snapshot, 'release', 'win7-product-v3', 'a9-78-office-input-lock.json');
  const officeInputLock = JSON.parse(fs.readFileSync(officeInputLockPath, 'utf8'));
  officeInputLock.python.archive.bytes = fs.statSync(pyZipPath).size;
  officeInputLock.python.archive.sha256 = sha256File(pyZipPath);
  officeInputLock.python.pythonExeSha256 = digest(pyExeBytes);
  officeInputLock.python.pythonDllSha256 = digest(pyDllBytes);
  const wheelStage = path.join(root, 'wheel-stage');
  for (const wheel of officeInputLock.python.wheels) {
    const dir = path.join(wheelStage, wheel.filename);
    fs.mkdirSync(dir, { recursive: true });
    for (const licRel of wheel.licenseArchivePaths) {
      const licPath = path.join(dir, licRel);
      fs.mkdirSync(path.dirname(licPath), { recursive: true });
      fs.writeFileSync(licPath, `License for ${wheel.filename}\n`);
    }
    const wheelOut = path.join(officeInputsDir, wheel.filename);
    writeDeterministicZip(dir, wheelOut, 1787443200);
    wheel.sha256 = sha256File(wheelOut);
  }
  const bbExePath = path.join(officeInputsDir, officeInputLock.busybox.filename);
  fs.writeFileSync(bbExePath, 'BB64-EXE');
  officeInputLock.busybox.bytes = fs.statSync(bbExePath).size;
  officeInputLock.busybox.sha256 = sha256File(bbExePath);
  const bbSrcRoot = path.join(root, 'bb-src');
  fs.mkdirSync(path.join(bbSrcRoot, 'busybox-w32'), { recursive: true });
  fs.writeFileSync(path.join(bbSrcRoot, 'busybox-w32', 'LICENSE'), 'GPL-2.0-only\n');
  const bbTgzPath = path.join(officeInputsDir, officeInputLock.busybox.correspondingSource.filename);
  execFileSync('tar', ['-czf', bbTgzPath, '-C', bbSrcRoot, 'busybox-w32']);
  officeInputLock.busybox.correspondingSource.bytes = fs.statSync(bbTgzPath).size;
  officeInputLock.busybox.correspondingSource.sha256 = sha256File(bbTgzPath);
  writeJson(officeInputLockPath, officeInputLock);

  const stageProbeDir = path.join(root, 'office-stage-probe');
  execFileSync('python3', [path.join(snapshot, 'scripts', 'release', 'stage-a9-78-office-inputs.py'), '--artifacts', officeInputsDir, '--output', stageProbeDir, '--windows-layout']);
  const stagedManifestPath = path.join(stageProbeDir, 'a9-office-inputs-manifest.json');

  const pdfInputsDir = path.join(root, 'pdf-inputs');
  fs.mkdirSync(path.join(pdfInputsDir, 'notices'), { recursive: true });
  const pdfExeBytes = Buffer.from('SYNTHETIC_PDF_TEXT_EXE');
  const noticeBytes = Buffer.from('BSD-3-Clause notice\n');
  fs.writeFileSync(path.join(pdfInputsDir, 'a9_pdf_text.exe'), pdfExeBytes);
  fs.writeFileSync(path.join(pdfInputsDir, 'notices', 'NOTICE.txt'), noticeBytes);
  const noticesManifestBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    artifactSha256: digest(pdfExeBytes),
    files: { 'NOTICE.txt': digest(noticeBytes) },
  }));
  fs.writeFileSync(path.join(pdfInputsDir, 'notices-manifest.json'), noticesManifestBytes);

  const a980RunnerRunId = '11111111-1111-4111-8111-111111111111';
  const a980RunnerName = `A9_78_D013_OFFICE_PDF_ARTIFACTS_${a980RunnerRunId}.zip`;
  const a980RunnerZip = path.join(inputsDir, a980RunnerName);
  fs.copyFileSync(runnerZip, a980RunnerZip);
  const a980Lock = JSON.parse(fs.readFileSync(realA980LockPath, 'utf8'));
  const expectedPatchedPe = patchExecutableResources(electronPe, {
    icoBytes: fs.readFileSync(path.join(process.cwd(), 'src', 'shell', 'product', 'assets', 'app-icon.ico')),
    versionInfo: {
      productName: a980Lock.branding.product_name,
      fileDescription: a980Lock.branding.product_name,
      companyName: 'Win7 Coding Agent',
      internalName: 'Win7CodingAgent',
      originalFilename: 'Win7CodingAgent.exe',
      fileVersion: a980Lock.version,
      productVersion: a980Lock.version,
    },
  });
  const expectedPeVerified = verifyPatchedExecutable(expectedPatchedPe.bytes);
  a980Lock.branding.executable_sha256 = expectedPeVerified.sha256;
  a980Lock.branding.manifest_sha256 = expectedPeVerified.manifestSha256;
  a980Lock.inputs.electron_zip.sha256 = sha256File(electronZip);
  a980Lock.inputs.electron_zip.required_entry_sha256 = digest(electronPe);
  a980Lock.inputs.runner_return_zip.filename = a980RunnerName;
  a980Lock.inputs.runner_return_zip.sha256 = sha256File(a980RunnerZip);
  a980Lock.inputs.runner_return_zip.required_entry_sha256 = digest(helperPe);
  a980Lock.inputs.runner_return_zip.source_commit = sourceCommit;
  a980Lock.inputs.runner_return_zip.reproducible_builds = [
    { filename: a980RunnerName, sha256: sha256File(a980RunnerZip), run_id: a980RunnerRunId, evidence_binding_sha256: '7'.repeat(64) },
    { filename: 'A9_78_D013_OFFICE_PDF_ARTIFACTS_22222222-2222-4222-8222-222222222222.zip', sha256: '8'.repeat(64), run_id: '22222222-2222-4222-8222-222222222222', evidence_binding_sha256: '9'.repeat(64) },
  ];
  a980Lock.inputs.storage_return_zip.sha256 = sha256File(storageZip);
  a980Lock.inputs.storage_return_zip.required_entry_sha256 = digest(sqlitePe);
  a980Lock.office.input_lock_sha256 = sha256File(officeInputLockPath);
  a980Lock.office.manifest_sha256 = sha256File(stagedManifestPath);
  a980Lock.office.python.sha256 = sha256File(path.join(stageProbeDir, 'python', 'python.exe'));
  a980Lock.office.busybox.sha256 = sha256File(path.join(stageProbeDir, 'busybox', 'busybox64.exe'));
  a980Lock.office.pdf.bytes = pdfExeBytes.length;
  a980Lock.office.pdf.sha256 = digest(pdfExeBytes);
  a980Lock.office.pdf.notices_manifest_sha256 = digest(noticesManifestBytes);
  writeJson(realA980LockPath, a980Lock);
  execFileSync('git', ['add', '.'], { cwd: snapshot });
  execFileSync('git', ['-c', 'user.name=A9 Test', '-c', 'user.email=a9@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'synthetic a9-80 lock'], { cwd: snapshot });

  const out1 = path.join(root, 'out-1');
  const out2 = path.join(root, 'out-2');
  const r1 = buildA9ProductCandidate({
    repositoryRoot: snapshot,
    lockPath: realA980LockPath,
    electronZip,
    runnerZip: a980RunnerZip,
    storageZip,
    officeArtifacts: officeInputsDir,
    pdfArtifacts: pdfInputsDir,
    outputRoot: out1,
  });
  const r2 = buildA9ProductCandidate({
    repositoryRoot: snapshot,
    lockPath: realA980LockPath,
    electronZip,
    runnerZip: a980RunnerZip,
    storageZip,
    officeArtifacts: officeInputsDir,
    pdfArtifacts: pdfInputsDir,
    outputRoot: out2,
  });

  assert.equal(r1.zipHash, r2.zipHash);
  assert.equal(r1.manifest.branding.executable, 'Win7CodingAgent.exe');
  assert.deepEqual(r1.manifest.branding.icon_frames, [16, 20, 24, 32, 48, 64, 128, 256]);
  assert.equal(fs.existsSync(path.join(r1.stage, 'Win7CodingAgent.exe')), true);
  assert.equal(fs.existsSync(path.join(r1.stage, 'electron.exe')), false);
  assert.equal(fs.existsSync(path.join(r1.stage, 'resources', 'app', 'product', 'assets', 'app-icon.ico')), true);
  assert.equal(fs.existsSync(path.join(r1.stage, 'resources', 'app', 'product', 'renderer', 'app-icon.svg')), true);

  // Preserve ADR-0398 stripping inside ajv & office-lite closures
  const ajvFiles = fs.readdirSync(path.join(r1.stage, 'resources', 'app', 'node_modules', 'ajv'), { recursive: true });
  assert.equal(ajvFiles.some((f) => /\.(?:d\.ts|ts|map)$/i.test(String(f))), false);
  const verifiedZip = verifyA9ProductZip(r1.zipPath, realA980LockPath);
  assert.equal(verifiedZip.zipSha256, r1.zipHash);
});

test('A9-80 lock validates, binds Win7CodingAgent.exe in verifyOfficeZipBindings, and loads in package runtime', () => {
  const lockPath = path.join(process.cwd(), 'release', 'win7-product-v3', 'a9-80-dev-input-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const profile = validateA9Lock(lock);
  assert.equal(profile.task, 'A9-80');
  assert.equal(profile.brandExecutable, 'Win7CodingAgent.exe');

  const root = tempRoot('win7-a9-80-contract-');
  const pythonExe = Buffer.from('py-exe');
  const pythonPth = Buffer.from('python38.zip\n.\nLib\\site-packages\n');
  const busyboxExe = Buffer.from('bb-exe');
  const pdfExe = fs.readFileSync(path.join(process.cwd(), 'release', 'win7-product-v3', 'a9-80-dev-input-lock.json')).subarray(0, 16);
  assert.ok(pdfExe.length === 16);

  // Verify A9-80 office zip binding helper handles branded executable & rejects wrong name, unpatched PE, case-variant electron.exe, and icon drift
  const helperBytes = Buffer.from('helper');
  const sqliteBytes = Buffer.from('sqlite');
  const icoBytes = fs.readFileSync(path.join(process.cwd(), 'src', 'shell', 'product', 'assets', 'app-icon.ico'));
  const svgBytes = fs.readFileSync(path.join(process.cwd(), 'src', 'shell', 'product', 'renderer', 'app-icon.svg'));
  const { peBytes: rawElectronPe } = syntheticPeWithRsrc({ rsrcRawSize: 0x400 });
  const patchedPeResult = patchExecutableResources(rawElectronPe, {
    icoBytes,
    versionInfo: {
      productName: lock.branding.product_name,
      fileDescription: lock.branding.product_name,
      companyName: 'Win7 Coding Agent',
      internalName: 'Win7CodingAgent',
      originalFilename: 'Win7CodingAgent.exe',
      fileVersion: lock.version,
      productVersion: lock.version,
    },
  });
  const brandedExeBytes = patchedPeResult.bytes;
  const pdfBin = Buffer.alloc(lock.office.pdf.bytes, 0x41);
  const pdfSha = digest(pdfBin);
  const noticeBytes = Buffer.from('MIT license notice');
  const noticesManifest = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    artifactSha256: pdfSha,
    files: { 'NOTICE.txt': digest(noticeBytes) },
  }));
  const excelBytes = fs.readFileSync(path.join(process.cwd(), 'src', 'shell', 'office-runtime', 'python', 'a9_excel_reconcile.py'));
  const officeInputBytes = fs.readFileSync(path.join(process.cwd(), 'release', 'win7-product-v3', 'a9-78-office-input-lock.json'));
  const officeManifestBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    profileId: 'A9-78-WIN7-LOCAL-OFFICE-INPUTS',
    inputLockSha256: lock.office.input_lock_sha256,
    status: 'PRE_ADMISSION',
    files: [
      { path: 'python/python38._pth', bytes: pythonPth.length, sha256: digest(pythonPth) },
      { path: 'python/python.exe', bytes: pythonExe.length, sha256: digest(pythonExe) },
      { path: 'busybox/busybox64.exe', bytes: busyboxExe.length, sha256: digest(busyboxExe) },
    ],
  }));
  const patchedLock = structuredClone(lock);
  const patchedPeVerified = verifyPatchedExecutable(brandedExeBytes);
  patchedLock.branding.executable_sha256 = patchedPeVerified.sha256;
  patchedLock.branding.manifest_sha256 = patchedPeVerified.manifestSha256;
  patchedLock.inputs.electron_zip.required_entry_sha256 = digest(rawElectronPe);
  patchedLock.inputs.runner_return_zip.required_entry_sha256 = digest(helperBytes);
  patchedLock.inputs.storage_return_zip.required_entry_sha256 = digest(sqliteBytes);
  patchedLock.office.manifest_sha256 = digest(officeManifestBytes);
  patchedLock.office.excel_script_sha256 = digest(excelBytes);
  patchedLock.office.python.sha256 = digest(pythonExe);
  patchedLock.office.busybox.sha256 = digest(busyboxExe);
  patchedLock.office.pdf.sha256 = pdfSha;
  patchedLock.office.pdf.notices_manifest_sha256 = digest(noticesManifest);

  const lockBytes = Buffer.from(JSON.stringify(patchedLock));
  const virtualFiles = new Map([
    ['a9-80-dev-input-lock.json', lockBytes],
    ['a9-78-office-input-lock.json', officeInputBytes],
    ['a9-78-pdfium-source-lock.json', fs.readFileSync(path.join(process.cwd(), 'release', 'win7-product-v3', 'a9-78-pdfium-source-lock.json'))],
    ['a9-78-pdfium-candidate-source-lock.json', fs.readFileSync(path.join(process.cwd(), 'release', 'win7-product-v3', 'a9-78-pdfium-candidate-source-lock.json'))],
    ['Win7CodingAgent.exe', brandedExeBytes],
    ['resources/app/product/assets/app-icon.ico', icoBytes],
    ['resources/app/product/renderer/app-icon.svg', svgBytes],
    ['resources/native/office/a9-office-inputs-manifest.json', officeManifestBytes],
    ['resources/native/office/python/python38._pth', pythonPth],
    ['resources/native/office/python/python.exe', pythonExe],
    ['resources/native/office/busybox/busybox64.exe', busyboxExe],
    ['resources/native/office/pdf/a9_pdf_text.exe', pdfBin],
    ['resources/native/office/pdf/notices-manifest.json', noticesManifest],
    ['resources/native/office/pdf/notices/NOTICE.txt', noticeBytes],
    ['resources/app/office-runtime/python/a9_excel_reconcile.py', excelBytes],
    ['resources/native/runner/spike02_helper.exe', helperBytes],
    ['resources/native/storage/node_modules/better-sqlite3/build/Release/better_sqlite3.node', sqliteBytes],
  ]);
  const manifest = {
    schema_version: 1,
    release_id: patchedLock.release_id,
    version: patchedLock.version,
    lock_id: patchedLock.lock_id,
    status: 'A9_80_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE',
    source_dirty: false,
    source_commit: 'a'.repeat(40),
    external_acceptance_eligible: false,
    locked_inputs: {
      electron_zip: { sha256: patchedLock.inputs.electron_zip.sha256 },
      runner_return_zip: { sha256: patchedLock.inputs.runner_return_zip.sha256 },
      storage_return_zip: { sha256: patchedLock.inputs.storage_return_zip.sha256 },
    },
    development_inputs: { native_input_lock_sha256: digest(lockBytes) },
    required_native: {
      runner_helper: digest(helperBytes),
      runner_helper_profile: patchedLock.inputs.runner_return_zip.profile,
      runner_helper_protocol: 3,
      better_sqlite3_node: digest(sqliteBytes),
      electron_abi: 110,
      office_manifest: digest(officeManifestBytes),
      office_excel_script: digest(excelBytes),
      office_python: patchedLock.office.python,
      office_busybox: patchedLock.office.busybox,
      office_pdf: patchedLock.office.pdf,
    },
    branding: {
      executable: 'Win7CodingAgent.exe',
      executable_sha256: digest(brandedExeBytes),
      manifest_sha256: patchedPeVerified.manifestSha256,
      upstream_electron_exe_sha256: patchedLock.inputs.electron_zip.required_entry_sha256,
      icon_ico_sha256: digest(icoBytes),
      icon_svg_sha256: digest(svgBytes),
    },
    gates: { win10: 'NOT_PERFORMED', win7: 'NOT_PERFORMED', alpha: 'NOT_PERFORMED' },
    files: [...virtualFiles.entries()].map(([p, b]) => ({ path: p, size: b.length, sha256: digest(b) })),
  };
  verifyOfficeZipBindings(patchedLock, manifest, (rel) => virtualFiles.get(rel));

  // Reject unbranded electron.exe (including Windows case variants) lingering alongside Win7CodingAgent.exe
  const badCaseManifest = structuredClone(manifest);
  badCaseManifest.files.push({ path: 'Electron.exe', size: 3, sha256: digest(Buffer.from('bad')) });
  assert.throws(() => verifyOfficeZipBindings(patchedLock, badCaseManifest, (rel) => virtualFiles.get(rel)), /A9_78_OFFICE_ZIP_UNEXPECTED_FILE:electron\.exe/);

  // Reject wrong branded executable name in manifest
  const wrongNameManifest = structuredClone(manifest);
  wrongNameManifest.branding.executable = 'CustomAgent.exe';
  assert.throws(() => verifyOfficeZipBindings(patchedLock, wrongNameManifest, (rel) => virtualFiles.get(rel)), /A9_78_OFFICE_ZIP_BINDING_INVALID/);

  // Reject unpatched upstream electron.exe renamed to Win7CodingAgent.exe
  const unpatchedFiles = new Map(virtualFiles);
  unpatchedFiles.set('Win7CodingAgent.exe', rawElectronPe);
  const unpatchedManifest = structuredClone(manifest);
  unpatchedManifest.branding.executable_sha256 = digest(rawElectronPe);
  unpatchedManifest.files = [...unpatchedFiles.entries()].map(([p, b]) => ({ path: p, size: b.length, sha256: digest(b) }));
  assert.throws(() => verifyOfficeZipBindings(patchedLock, unpatchedManifest, (rel) => unpatchedFiles.get(rel)), /A9_78_OFFICE_ZIP_BINDING_INVALID/);

  // Reject drifted icon asset even if manifest is self-consistent
  const driftedIco = Buffer.concat([icoBytes, Buffer.from([0])]);
  const driftedFiles = new Map(virtualFiles);
  driftedFiles.set('resources/app/product/assets/app-icon.ico', driftedIco);
  const driftedManifest = structuredClone(manifest);
  driftedManifest.branding.icon_ico_sha256 = digest(driftedIco);
  driftedManifest.files = [...driftedFiles.entries()].map(([p, b]) => ({ path: p, size: b.length, sha256: digest(b) }));
  assert.throws(() => verifyOfficeZipBindings(patchedLock, driftedManifest, (rel) => driftedFiles.get(rel)), /A9_78_OFFICE_ZIP_BINDING_INVALID/);
  assert.throws(() => verifyOfficeZipBindings(patchedLock, manifest, (rel) => driftedFiles.get(rel)), /A9_80_ZIP_ICON_ICO/);

  // Reject tampered RT_MANIFEST in Win7CodingAgent.exe even when manifest.branding & manifest.files are resynced
  const tamperedPe = Buffer.from(brandedExeBytes);
  const manifestMarker = Buffer.from('<trustInfo/>', 'utf8');
  const markerIdx = tamperedPe.indexOf(manifestMarker);
  assert.ok(markerIdx > 0);
  Buffer.from('<trustInfo >', 'utf8').copy(tamperedPe, markerIdx);
  const tamperedPeFiles = new Map(virtualFiles);
  tamperedPeFiles.set('Win7CodingAgent.exe', tamperedPe);
  const tamperedPeManifest = structuredClone(manifest);
  tamperedPeManifest.branding.executable_sha256 = digest(tamperedPe);
  tamperedPeManifest.files = [...tamperedPeFiles.entries()].map(([p, b]) => ({ path: p, size: b.length, sha256: digest(b) }));
  assert.throws(() => verifyOfficeZipBindings(patchedLock, tamperedPeManifest, (rel) => tamperedPeFiles.get(rel)), /A9_78_OFFICE_ZIP_BINDING_INVALID/);
  assert.throws(() => verifyOfficeZipBindings(patchedLock, manifest, (rel) => tamperedPeFiles.get(rel)), /A9_80_ZIP_BRANDED_EXE/);

  // Verify loadA9PackageRuntime accepts A9-80 package layout on disk
  const stageRoot = path.join(root, 'pkg');
  for (const [rel, data] of virtualFiles.entries()) {
    const outPath = path.join(stageRoot, rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, data);
  }
  const appProductRoot = path.join(stageRoot, 'resources', 'app', 'product');
  fs.mkdirSync(appProductRoot, { recursive: true });
  writeJson(path.join(stageRoot, 'resources', 'app', 'a9-runtime.json'), {
    schema_version: 1,
    release_id: patchedLock.release_id,
    version: patchedLock.version,
    native_layout: 'EXTERNAL_TO_APP_AND_ASAR',
    storage_module_root: '../native/storage',
    storage_native_binding: '../native/storage/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    runner_helper: '../native/runner/spike02_helper.exe',
    runner_helper_profile: patchedLock.inputs.runner_return_zip.profile,
    runner_helper_protocol: 3,
    lock_id: patchedLock.lock_id,
    data_root: '%LOCALAPPDATA%\\Win7CodingAgent\\a9',
    portable_flag: '--portable',
  });
  writeJson(path.join(stageRoot, 'release-manifest.json'), manifest);
  const loaded = loadA9PackageRuntime({ productRoot: appProductRoot, argv: ['--portable'], env: {}, platform: 'win32' });
  assert.equal(loaded.releaseId, 'WIN7-CODING-AGENT-A9-80-DEV');
  assert.equal(loaded.version, '0.3.0-a9.80.dev.1');
  assert.equal(loaded.packagedOffice.pdf.version, 'text-v1');
});

test('A9-78/A9-80 R3 development locks bind the v27 r3 return without rewriting R2 history', () => {
  const releaseDir = path.join(process.cwd(), 'release', 'win7-product-v3');
  const r3 = JSON.parse(fs.readFileSync(path.join(releaseDir, 'a9-78-pdf-r3-dev-input-lock.json'), 'utf8'));
  const profile78 = validateA9Lock(r3);
  assert.equal(profile78.task, 'A9-78');
  assert.equal(profile78.version, '0.3.0-a9.78.dev.4');
  assert.equal(r3.inputs.runner_return_zip.version, '1.4.5-d013-v27-office-pdf');
  assert.equal(r3.inputs.runner_return_zip.build_kit.revision, 'a9-78-office-pdf-r3');
  assert.equal(r3.inputs.runner_return_zip.required_entry_sha256, '1a511e595cbcddf8816e42735bd2d770b5a10f8107c1aa355bddb92074d42adf');
  assert.equal(r3.inputs.runner_return_zip.reproducible_builds.length, 2);
  assert.equal(r3.inputs.runner_return_zip.reproducible_builds[0].sha256, r3.inputs.runner_return_zip.sha256);
  assert.equal(r3.inputs.runner_return_zip.review.independent_review, 'NOT_PERFORMED');
  const a980R3 = JSON.parse(fs.readFileSync(path.join(releaseDir, 'a9-80-r3-dev-input-lock.json'), 'utf8'));
  const profile80 = validateA9Lock(a980R3);
  assert.equal(profile80.task, 'A9-80');
  assert.equal(profile80.version, '0.3.0-a9.80.dev.2');
  assert.equal(profile80.brandExecutable, 'Win7CodingAgent.exe');
  assert.equal(a980R3.branding.executable_sha256, '537182fb039edfc7ddb1281a5fa726d79853735f537a3e4487e3ddbc48fea1f3');
  assert.equal(a980R3.branding.manifest_sha256, '2545f65ac7e70afeeb7850081070f14be63a078172236e206237dce3f3574d65');
  assert.equal(a980R3.inputs.runner_return_zip.sha256, r3.inputs.runner_return_zip.sha256);
  assert.deepEqual(a980R3.inputs.runner_return_zip.public_source_snapshot, r3.inputs.runner_return_zip.public_source_snapshot);
  const r2 = JSON.parse(fs.readFileSync(path.join(releaseDir, 'a9-78-pdf-r2-dev-input-lock.json'), 'utf8'));
  assert.equal(r2.inputs.runner_return_zip.version, '1.4.4-d013-a9-78-office-pdf');
  assert.equal(r2.inputs.runner_return_zip.build_kit.revision, 'a9-78-office-pdf-r2');
  for (const mutate of [
    (lock) => { lock.inputs.runner_return_zip.reproducible_builds[1].sha256 = lock.inputs.runner_return_zip.reproducible_builds[0].sha256; },
    (lock) => { lock.inputs.runner_return_zip.review.status = 'PENDING'; },
    (lock) => { lock.inputs.runner_return_zip.protocol_version = 2; },
    (lock) => { lock.inputs.runner_return_zip.public_source_snapshot = null; },
    (lock) => { delete lock.inputs.runner_return_zip.public_source_snapshot.files_sha256['native/helper/helper.cpp']; },
    (lock) => { lock.inputs.runner_return_zip.source_commit = 'a'.repeat(40); },
    (lock) => { lock.inputs.runner_return_zip.reproducible_builds[1].run_id_sha256 =
      lock.inputs.runner_return_zip.reproducible_builds[0].run_id_sha256; },
  ]) {
    const bad = structuredClone(r3);
    mutate(bad);
    assert.throws(() => validateA9Lock(bad), /A9_78_DEVELOPER_LOCK_INVALID/);
  }
});
