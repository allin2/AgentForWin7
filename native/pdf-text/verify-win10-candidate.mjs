import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspectV26Pe } from '../../scripts/release/a9-v26-return-evidence.mjs';

const peProfile = JSON.parse(fs.readFileSync(
  new URL('../helper/build-win10-kit-v25/build-profile.json', import.meta.url)));
const sourceLock = JSON.parse(fs.readFileSync(
  new URL('../../release/win7-product-v3/a9-78-pdfium-source-lock.json', import.meta.url)));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isSha256 = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);
const win = path.win32;
const imageName = 'a9_pdf_text.exe';
const python = 'C:\\Python38\\python.exe';
const buildSteps = ['stage', 'gn-version', 'ninja-version', 'clang-version', 'msvc-version', 'gn',
  'ninja-commands', 'sdk-header-probe', 'ninja', 'pe-headers', 'pe-imports', 'pe-dependents', 'smoke'];

// The shared parser has already validated the PE envelope and section ranges.
function checkPdbLocation(image) {
  const pe = image.readUInt32LE(0x3c);
  const optional = pe + 24;
  const firstSection = optional + image.readUInt16LE(pe + 20);
  const rva = image.readUInt32LE(optional + 112 + 6 * 8);
  const size = image.readUInt32LE(optional + 116 + 6 * 8);
  assert(rva > 0 && size > 0 && size % 28 === 0 && size <= 28 * 32, 'A9_PDF_CANDIDATE_DEBUG_DIRECTORY');
  const offsets = [];
  for (let index = 0; index < image.readUInt16LE(pe + 6); index++) {
    const section = firstSection + index * 40;
    const start = image.readUInt32LE(section + 12);
    if (rva >= start && rva + size <= start + image.readUInt32LE(section + 16)) {
      offsets.push(image.readUInt32LE(section + 20) + rva - start);
    }
  }
  assert.equal(offsets.length, 1, 'A9_PDF_CANDIDATE_DEBUG_RVA');
  const pdbPaths = [];
  const start = offsets[0];
  for (let at = start; at < start + size; at += 28) {
    if (image.readUInt32LE(at + 12) !== 2) continue;
    const length = image.readUInt32LE(at + 16);
    const offset = image.readUInt32LE(at + 24);
    assert(length >= 25 && offset + length <= image.length, 'A9_PDF_CANDIDATE_CODEVIEW_BOUNDS');
    const raw = image.subarray(offset, offset + length);
    assert(raw.subarray(0, 4).equals(Buffer.from('RSDS')), 'A9_PDF_CANDIDATE_CODEVIEW_FORMAT');
    const end = raw.indexOf(0, 24);
    assert(end >= 24, 'A9_PDF_CANDIDATE_CODEVIEW_PATH');
    pdbPaths.push(raw.subarray(24, end).toString('latin1'));
  }
  assert.deepEqual(pdbPaths, [imageName + '.pdb'], 'A9_PDF_CANDIDATE_EMBEDDED_PDB_LOCATION');
  return pdbPaths[0];
}

export function inspectCandidateImage(bytes) {
  const { dlls, apis } = inspectV26Pe(bytes, peProfile);
  assert.deepEqual([...dlls].sort(), ['GDI32.DLL', 'KERNEL32.DLL'], 'A9_PDF_CANDIDATE_IMPORT_DLLS');
  return { pdbPath: checkPdbLocation(bytes), importApis: [...apis].sort() };
}

function verifyToolchain(toolchain, scratch) {
  const tools = sourceLock.buildInputsCandidate.windowsHostTools;
  const llvm = win.join(scratch, 's', 'pdfium', 'third_party', 'llvm-build', 'Release+Asserts');
  const staged = {
    [win.join(scratch, 's', 'tools', 'gn.exe')]: tools.gn.members['gn.exe'],
    [win.join(scratch, 's', 'tools', 'ninja.exe')]: tools.ninja.members['ninja.exe'],
    [win.join(llvm, 'bin', 'clang-cl.exe')]: tools.clang.members['bin/clang-cl.exe'],
    [win.join(llvm, 'bin', 'lld-link.exe')]: tools.clang.members['bin/lld-link.exe'],
  };
  assert.equal(toolchain.sdk, '10.0.19041.0');
  assert.equal(toolchain.msvc, '14.29.30133');
  const installed = { ...toolchain.inputs };
  for (const [file, expected] of Object.entries(staged)) {
    assert.equal(installed[file], expected, 'A9_PDF_CANDIDATE_STAGED_TOOL_HASH:' + win.basename(file));
    delete installed[file];
  }
  assert.deepEqual(Object.keys(installed).map(file => win.basename(file).toLowerCase()).sort(),
    ['cl.exe', 'dumpbin.exe', 'kernel32.lib', 'libucrt.lib', 'python.exe', 'vcvarsall.bat', 'windows.h']);
  assert(Object.keys(installed).every(file => win.isAbsolute(file)));
  assert(Object.values(installed).every(isSha256) && isSha256(installed[python]));
  return installed;
}

function verifyBuild(directory, receipt) {
  const read = name => fs.readFileSync(path.join(directory, name));
  const json = name => JSON.parse(read(name));
  const image = read(imageName);
  const digest = sha256(image);
  assert.deepEqual(json('artifact.json'), { name: imageName, bytes: image.length, sha256: digest });
  const checks = inspectCandidateImage(image);
  assert.deepEqual(json('input.json'), { zipSha256: receipt.kitSha256, membersVerified: receipt.members,
    upstream: sourceLock.upstream.commit });
  const identity = json('identity.json');
  assert.equal(identity.host, 'WIN-2JQ66JE4HTQ');
  assert.equal(identity.session, 2);
  assert.equal(identity.elevated, false);
  assert.deepEqual(identity.integrity, ['S-1-16-8192']);
  assert.match(identity.account, /"S-1-5-21-3031939772-989444280-3099258187-1005"$/);
  const scratch = json('scratch.json').path;
  assert(win.isAbsolute(scratch) && win.basename(scratch).startsWith('a9pdf-candidate-'));
  const installedTools = verifyToolchain(json('toolchain.json'), scratch);
  const crt = json('compile-crt.json');
  assert.equal(crt.switch, '/MT');
  assert(Number.isSafeInteger(crt.clangClCommands) && crt.clangClCommands > 0);
  const diagnostic = json('diagnostic-link.json');
  assert.equal(diagnostic.canonicalSha256, digest);
  assert.equal(diagnostic.verboseLinkExitCode, 0);
  assert(isSha256(diagnostic.diagnosticSha256) && diagnostic.diagnosticSha256 !== digest);
  const { command, cwd } = json('verbose-link-command.json');
  assert.equal(cwd, win.join(scratch, 's', 'pdfium', 'out', 'a9'));
  assert(command.includes('/OUT:./a9_pdf_text-diagnostic.exe '));
  assert(command.includes('/PDB:./a9_pdf_text-diagnostic.exe.pdb'));
  const response = read('a9_pdf_text.exe.rsp').toString('ascii').toLowerCase();
  for (const flag of ['/pdbaltpath:%_pdb%', '/manifest:embed', '/manifestuac:no', 'as_invoker.manifest',
    'compatibility.manifest']) assert(response.includes(flag), flag);
  const logs = read('status.txt').toString('utf8').trimEnd().split(/\r?\n/);
  assert.deepEqual(logs, ['SESSION_BOUND', ...buildSteps.map(step => step + ' exit=0'),
    'WIN10_PDF_BUILD_AND_SMOKE_COMPLETE']);
  const smoke = json('smoke-command.json');
  assert(win.isAbsolute(smoke.cwd));
  const savedImage = win.join(smoke.cwd, imageName);
  assert.deepEqual(smoke.argv, [python, '-I', '-B', '-X', 'utf8',
    win.join(scratch, 'kit', 'extractor', 'smoke.py'), savedImage]);
  const dumpbin = Object.keys(installedTools).find(file => win.basename(file).toLowerCase() === 'dumpbin.exe');
  for (const mode of ['headers', 'imports', 'dependents']) {
    assert.deepEqual(json(`pe-${mode}-command.json`), { cwd: smoke.cwd, argv: [dumpbin, '/' + mode, savedImage] });
    assert(read(`pe-${mode}.out`).toString('utf8').includes('Dump of file ' + savedImage));
  }
  assert.equal(read('smoke.out').toString('utf8').trim(), 'PDF text CLI: 1 healthy and 6 rejection cases passed');
  assert.equal(read('smoke.err').length, 0);
  return { digest, checks, scratch, outputRoot: smoke.cwd, installedTools };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [receiptPath, buildA, buildB] = process.argv.slice(2);
  assert(receiptPath && buildA && buildB && path.resolve(buildA) !== path.resolve(buildB),
    'usage: verify-win10-candidate.mjs <prepared.json> <build-a> <build-b>');
  const receipt = JSON.parse(fs.readFileSync(receiptPath));
  assert.equal(receipt.status, 'CANDIDATE_BUILD_INPUTS_ONLY');
  assert(isSha256(receipt.kitSha256) && Number.isSafeInteger(receipt.members) && receipt.members > 0);
  const first = verifyBuild(buildA, receipt);
  const second = verifyBuild(buildB, receipt);
  for (const field of ['scratch', 'outputRoot']) {
    assert.notEqual(win.normalize(first[field]).toLowerCase(), win.normalize(second[field]).toLowerCase(),
      'A9_PDF_CANDIDATE_REUSED_ROOT:' + field);
  }
  assert.deepEqual(first.installedTools, second.installedTools);
  assert.equal(first.digest, second.digest, 'A9_PDF_CANDIDATE_BUILD_BYTES_DIFFER');
  console.log(JSON.stringify({ status: 'WIN10_CANDIDATE_PDF_BUILDS_VERIFIED', sha256: first.digest,
    pdbPath: first.checks.pdbPath, importApis: first.checks.importApis.length, win7Execution: 'NOT_PERFORMED' }, null, 2));
}
