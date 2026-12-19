'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Load and verify the A9 package-only runtime descriptor.
 *
 * Source/developer launches have no a9-runtime.json and return null. A packaged
 * launch fails closed when its descriptor, manifest binding, native SQLite or
 * D-013 helper differs from the immutable release manifest.
 */
function loadA9PackageRuntime(options) {
  const config = options || {};
  const productRoot = path.resolve(config.productRoot || __dirname);
  const applicationRoot = path.resolve(productRoot, '..');
  const descriptorPath = path.join(applicationRoot, 'a9-runtime.json');
  if (!fs.existsSync(descriptorPath)) return null;

  const descriptor = readJson(descriptorPath, 'A9_PACKAGE_RUNTIME');
  const releaseRoot = fs.realpathSync(path.resolve(applicationRoot, '..', '..'));
  const manifestPath = path.join(releaseRoot, 'release-manifest.json');
  const manifest = readJson(manifestPath, 'A9_PACKAGE_MANIFEST');
  validateDescriptor(descriptor, manifest);
  if (descriptor.browser !== undefined || manifest.layout?.browser !== undefined) {
    const profile = readJson(path.join(applicationRoot, 'package.json'), 'A9_PACKAGE_PROFILE').runtime_profile;
    if (descriptor.browser !== 'INTRANET_BUILTIN_INTERACTIVE_V1' || manifest.layout?.browser !== descriptor.browser
        || profile?.browser !== descriptor.browser) throw new Error('A9_PACKAGE_BROWSER_PROFILE_INVALID');
  }

  const storageRoot = resolveReleasePath(applicationRoot, descriptor.storage_module_root, releaseRoot);
  const storageBinding = resolveReleasePath(applicationRoot, descriptor.storage_native_binding, releaseRoot);
  const runnerHelper = resolveReleasePath(applicationRoot, descriptor.runner_helper, releaseRoot);
  assertHash('A9_PACKAGE_STORAGE_BINDING', storageBinding, manifest.required_native.better_sqlite3_node);
  assertHash('A9_PACKAGE_RUNNER_HELPER', runnerHelper, manifest.required_native.runner_helper);
  const office = officeIdentity(descriptor.lock_id);
  const packagedOffice = office
    ? loadPackagedOffice(applicationRoot, releaseRoot, manifest.required_native, office) : undefined;

  const argv = Array.isArray(config.argv) ? config.argv : process.argv;
  const env = config.env || process.env;
  const platform = config.platform || process.platform;
  const portable = argv.includes('--portable') || env.WIN7AGENT_PORTABLE === '1';
  let userDataPath = null;
  if (portable) {
    userDataPath = path.join(releaseRoot, 'portable-data');
  } else if (platform === 'win32') {
    if (!env.LOCALAPPDATA || !path.win32.isAbsolute(env.LOCALAPPDATA)) {
      throw new Error('A9_PACKAGE_LOCALAPPDATA_REQUIRED');
    }
    userDataPath = path.win32.join(env.LOCALAPPDATA, 'Win7CodingAgent');
  }
  if (userDataPath && config.app && typeof config.app.setPath === 'function') {
    const ensureDirectory = config.ensureDirectory || ((directory) => fs.mkdirSync(directory, { recursive: true }));
    ensureDirectory(userDataPath);
    config.app.setPath('userData', userDataPath);
  }

  return Object.freeze({
    schemaVersion: 1,
    releaseId: descriptor.release_id,
    browser: descriptor.browser,
    version: descriptor.version,
    releaseRoot,
    applicationRoot,
    manifestPath,
    storageRoot,
    storageBinding,
    runnerHelper,
    runnerHelperProfile: descriptor.runner_helper_profile,
    runnerHelperProtocol: descriptor.runner_helper_protocol,
    ...(packagedOffice ? { packagedOffice } : {}),
    portable,
    userDataPath,
  });
}

const STREAMING_PROFILE = 'D-013-v26-a9-trusted-shell-current-user';
const MANAGED_PROFILE = 'D-013-v26-managed-a9-trusted-shell-current-user';
const OFFICE_IDENTITIES = Object.freeze({
  'A9-78-DEVELOPER-INPUTS-D013-OFFICE': Object.freeze({
    profile: 'D-013-a9-78-office-a9-trusted-shell-current-user', version: '0.3.0-a9.78.dev.1', pdf: false,
  }),
  'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF': Object.freeze({
    profile: 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user', version: '0.3.0-a9.78.dev.2', pdf: true,
  }),
  'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF-R2': Object.freeze({
    profile: 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user', version: '0.3.0-a9.78.dev.3', pdf: true, candidateSource: true,
  }),
  'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF-R3': Object.freeze({
    profile: 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user', version: '0.3.0-a9.78.dev.4', pdf: true, candidateSource: true,
  }),
  'A9-80-DEVELOPER-INPUTS-D013-OFFICE-PDF-R2': Object.freeze({
    profile: 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user', version: '0.3.0-a9.80.dev.1',
    releaseId: 'WIN7-CODING-AGENT-A9-80-DEV', status: 'A9_80_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE',
    pdf: true, candidateSource: true,
  }),
  'A9-80-DEVELOPER-INPUTS-D013-OFFICE-PDF-R3': Object.freeze({
    profile: 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user', version: '0.3.0-a9.80.dev.2',
    releaseId: 'WIN7-CODING-AGENT-A9-80-DEV', status: 'A9_80_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE',
    pdf: true, candidateSource: true,
  }),
});
const officeIdentity = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(OFFICE_IDENTITIES, id)
  ? OFFICE_IDENTITIES[id] : null;
const officeProfiles = Object.values(OFFICE_IDENTITIES).map((identity) => identity.profile);
const A9_32_LOCK_ID = 'A9-32-DEVELOPER-INPUTS-D013-V26-MANAGED';
const ALPHA8_DEV_LOCK_ID = 'A9-ALPHA8-DEVELOPER-INPUTS-D013-V26-MANAGED';
// Formal batch-2 locks and the exact release identity each one may carry (alpha.3 WIN7-56, alpha.4 WIN7-57).
const FORMAL_IDENTITIES = Object.freeze({
  'A9-ALPHA11-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.11', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA11', candidate: 'WIN7-65' }),
  'A9-ALPHA10-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.10', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA10', candidate: 'WIN7-64' }),
  'A9-ALPHA9-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.9', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA9', candidate: 'WIN7-63' }),
  'A9-ALPHA8-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.8', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA8', candidate: 'WIN7-62' }),
  'A9-ALPHA7-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.7', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA7', candidate: 'WIN7-60' }),
  'A9-ALPHA6-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.6', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA6', candidate: 'WIN7-59' }),
  'A9-BATCH2-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.3', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA3', candidate: 'WIN7-56' }),
  'A9-ALPHA4-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.4', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA4', candidate: 'WIN7-57' }),
  'A9-ALPHA5-INPUTS-D013-V26-MANAGED': Object.freeze({ version: '0.3.0-alpha.5', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA5', candidate: 'WIN7-58' }),
});
const formalIdentity = (lockId) => (typeof lockId === 'string' && Object.prototype.hasOwnProperty.call(FORMAL_IDENTITIES, lockId) ? FORMAL_IDENTITIES[lockId] : null);
const HISTORICAL_STATUS = 'DEVELOPER_PACKAGE_CANDIDATE_NOT_WIN10_OR_WIN7_PASS';

/**
 * Select the manifest contract for a descriptor.
 *
 * v25/protocol 2 keeps its historical contract. Protocol 3 is a developer package unless the
 * descriptor names the formal batch-2 lock. Developer descriptors never carry a candidate, and
 * A9-30/A9-31 descriptors never carry a lock identity, so a stamped package cannot pass as an
 * earlier developer package. A formal batch-2 package must use the managed helper profile.
 */
function manifestContract(descriptor) {
  if (descriptor.runner_helper_protocol !== 3) {
    return { kind: 'HISTORICAL', status: HISTORICAL_STATUS, version: '0.3.0-alpha.1' };
  }
  const managed = descriptor.runner_helper_profile === MANAGED_PROFILE;
  const lockId = descriptor.lock_id;
  const hasCandidate = Object.prototype.hasOwnProperty.call(descriptor, 'candidate');
  const office = officeIdentity(lockId);
  if (office || officeProfiles.includes(descriptor.runner_helper_profile)) {
    const expectedReleaseId = office?.releaseId || 'WIN7-CODING-AGENT-A9-78-DEV';
    const expectedStatus = office?.status || 'A9_78_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE';
    if (!office || descriptor.runner_helper_profile !== office.profile || hasCandidate ||
        descriptor.release_id !== expectedReleaseId) throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    return { kind: 'DEVELOPER', version: office.version, status: expectedStatus, lockId };
  }
  if (lockId === undefined) {
    if (hasCandidate) throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    return { kind: 'DEVELOPER', version: '0.3.0-alpha.2', status: managed ? 'A9_31_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE' : 'A9_30_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE', lockId: undefined };
  }
  if (!managed || (lockId !== A9_32_LOCK_ID && lockId !== ALPHA8_DEV_LOCK_ID && !formalIdentity(lockId))) throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
  if (lockId === ALPHA8_DEV_LOCK_ID) {
    if (hasCandidate || descriptor.release_id !== 'WIN7-CODING-AGENT-A9-ALPHA8') throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    return { kind: 'DEVELOPER', version: '0.3.0-alpha.8', status: 'A9_59_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE', lockId };
  }
  if (lockId === A9_32_LOCK_ID) {
    if (hasCandidate) throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    return { kind: 'DEVELOPER', version: '0.3.0-alpha.2', status: 'A9_32_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE', lockId };
  }
  const identity = formalIdentity(lockId);
  if (descriptor.candidate !== identity.candidate || descriptor.release_id !== identity.releaseId) {
    throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
  }
  return { kind: 'FORMAL_BATCH2', status: HISTORICAL_STATUS, lockId, version: identity.version, candidate: identity.candidate };
}

function validateDescriptor(descriptor, manifest) {
  if (!descriptor || descriptor.schema_version !== 1 || descriptor.release_id !== manifest.release_id ||
      descriptor.version !== manifest.version || descriptor.native_layout !== 'EXTERNAL_TO_APP_AND_ASAR' ||
      descriptor.storage_module_root !== '../native/storage' ||
      descriptor.storage_native_binding !== '../native/storage/node_modules/better-sqlite3/build/Release/better_sqlite3.node' ||
      descriptor.runner_helper !== '../native/runner/spike02_helper.exe' ||
      !((descriptor.runner_helper_profile === 'D-013-v25-a9-trusted-shell-current-user' && descriptor.runner_helper_protocol === 2 && descriptor.version === '0.3.0-alpha.1') ||
        ([STREAMING_PROFILE, MANAGED_PROFILE, ...officeProfiles].includes(descriptor.runner_helper_profile) && descriptor.runner_helper_protocol === 3)) ||
      descriptor.data_root !== '%LOCALAPPDATA%\\Win7CodingAgent\\a9' || descriptor.portable_flag !== '--portable') {
    throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
  }
  const contract = manifestContract(descriptor);
  if (descriptor.version !== contract.version) throw new Error('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
  const streaming = descriptor.runner_helper_protocol === 3;
  if (!manifest || manifest.schema_version !== 1 || manifest.status !== contract.status ||
      manifest.version !== contract.version || !manifest.required_native || !Array.isArray(manifest.files) ||
      manifest.required_native.runner_helper_profile !== descriptor.runner_helper_profile ||
      manifest.required_native.runner_helper_protocol !== descriptor.runner_helper_protocol ||
      manifest.gates?.win10 !== 'NOT_PERFORMED' || manifest.gates?.win7 !== 'NOT_PERFORMED' ||
      !manifestIdentityMatches(contract, manifest, streaming)) {
    throw new Error('A9_PACKAGE_RELEASE_MANIFEST_INVALID');
  }
}

function manifestIdentityMatches(contract, manifest, streaming) {
  const has = (key) => Object.prototype.hasOwnProperty.call(manifest, key);
  if (!streaming) return true;
  if (contract.kind === 'DEVELOPER') {
    // 开发包：无 authority、不可作外部验收；A9-30/31 manifest 不带锁身份，A9-32 带自身锁身份且不带候选。
    return manifest.external_acceptance_eligible === false && !has('release_authority') && !has('candidate') &&
      (contract.lockId === undefined ? !has('lock_id') : manifest.lock_id === contract.lockId);
  }
  // 正式 batch2：锁身份、候选号一致，并携带候选内 authority 绑定；是否外部验收合格由干净源码决定。
  const authority = manifest.release_authority;
  return manifest.lock_id === contract.lockId && manifest.candidate === contract.candidate &&
    typeof manifest.candidate_tentative === 'boolean' && typeof manifest.external_acceptance_eligible === 'boolean' &&
    Boolean(authority) && /^[a-f0-9]{64}$/.test(authority.formal_input_lock_sha256 || '') &&
    /^[a-f0-9]{40}$/.test(authority.approval_registry_commit || '') && /^[a-f0-9]{64}$/.test(authority.approval_registry_sha256 || '');
}

function resolveReleasePath(root, relativePath, releaseRoot) {
  const resolved = fs.realpathSync(path.resolve(root, relativePath));
  const relative = path.relative(releaseRoot, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`A9_PACKAGE_PATH_ESCAPE:${relativePath}`);
  }
  return resolved;
}

function loadPackagedOffice(applicationRoot, releaseRoot, pins, identity) {
  function fixedPath(relative) {
    const actual = resolveReleasePath(applicationRoot, relative, releaseRoot);
    if (path.relative(actual, path.resolve(releaseRoot, 'resources', 'app', relative)) !== '') {
      throw new Error(`A9_PACKAGE_OFFICE_PATH_MISMATCH:${relative}`);
    }
    return actual;
  }

  const manifestPath = fixedPath('../native/office/a9-office-inputs-manifest.json');
  const manifestBytes = fs.readFileSync(manifestPath);
  assertBytesHash('A9_PACKAGE_OFFICE_MANIFEST', manifestBytes, pins.office_manifest);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.schemaVersion !== 1 || manifest.profileId !== 'A9-78-WIN7-LOCAL-OFFICE-INPUTS' ||
      manifest.status !== 'PRE_ADMISSION' || !Array.isArray(manifest.files)) throw new Error('A9_PACKAGE_OFFICE_MANIFEST_INVALID');
  assertHash('A9_PACKAGE_OFFICE_EXCEL_SCRIPT', fixedPath('office-runtime/python/a9_excel_reconcile.py'), pins.office_excel_script);
  const inputs = new Map(manifest.files.map((file) => [file.path, file.sha256]));
  assertHash('A9_PACKAGE_OFFICE_PYTHON_PATHS', fixedPath('../native/office/python/python38._pth'), inputs.get('python/python38._pth'));
  const programs = {};
  for (const [name, relative] of [['python', 'python/python.exe'], ['busybox', 'busybox/busybox64.exe']]) {
    const pin = pins[`office_${name}`];
    if (!pin || typeof pin.version !== 'string' || !pin.version || pin.sha256 !== inputs.get(relative)) {
      throw new Error('A9_PACKAGE_OFFICE_PROGRAM_PIN_INVALID');
    }
    const executable = fixedPath(`../native/office/${relative}`);
    assertHash('A9_PACKAGE_OFFICE_PROGRAM', executable, pin.sha256);
    programs[name] = Object.freeze({ path: executable, sha256: pin.sha256, version: pin.version });
  }
  if (identity.pdf) {
    const pdf = pins.office_pdf;
    if (pdf?.version !== 'text-v1' || !Number.isSafeInteger(pdf.bytes) || pdf.bytes < 1 || pdf.bytes > 4 * 1024 * 1024 ||
        ![pdf.sha256, pdf.notices_manifest_sha256, pdf.source_lock_sha256].every((digest) => /^[a-f0-9]{64}$/.test(digest || ''))) {
      throw new Error('A9_PACKAGE_PDF_PIN_INVALID');
    }
    const executable = fixedPath('../native/office/pdf/a9_pdf_text.exe');
    if (fs.statSync(executable).size !== pdf.bytes) throw new Error('A9_PACKAGE_PDF_SIZE_MISMATCH');
    assertHash('A9_PACKAGE_PDF', executable, pdf.sha256);
    assertHash('A9_PACKAGE_PDF_NOTICES', fixedPath('../native/office/pdf/notices-manifest.json'), pdf.notices_manifest_sha256);
    assertHash('A9_PACKAGE_PDF_SOURCE', fixedPath('../../a9-78-pdfium-source-lock.json'), pdf.source_lock_sha256);
    if (identity.candidateSource) {
      assertHash('A9_PACKAGE_PDF_CANDIDATE_SOURCE', fixedPath('../../a9-78-pdfium-candidate-source-lock.json'), pdf.candidate_source_lock_sha256);
    } else if (Object.prototype.hasOwnProperty.call(pdf, 'candidate_source_lock_sha256')) {
      throw new Error('A9_PACKAGE_PDF_PIN_INVALID');
    }
    programs.pdf = Object.freeze({ path: executable, sha256: pdf.sha256, version: pdf.version });
  } else if (Object.prototype.hasOwnProperty.call(pins, 'office_pdf')) {
    throw new Error('A9_PACKAGE_PDF_PROFILE_MISMATCH');
  }
  return Object.freeze(programs);
}

function readJson(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`${label}_UNREADABLE:${error && error.message ? error.message : String(error)}`);
  }
}

function assertHash(label, filePath, expected) {
  assertBytesHash(label, fs.readFileSync(filePath), expected);
}

function assertBytesHash(label, bytes, expected) {
  const actual = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(expected || '') || actual !== expected) throw new Error(`${label}_SHA256_MISMATCH`);
}

/**
 * Locate a sibling runtime module (`core/dist`, `state/dist`, ...) next to the product root.
 * Source tree: src/shell/product -> src/<module>. Package: resources/app/product -> resources/app/<module>.
 * Returns the absolute path or null; callers keep their own not-found error text.
 */
function resolveProductSibling(relativeName, productRoot = __dirname) {
  const candidates = [
    path.join(productRoot, '../../', relativeName),
    path.join(productRoot, '../', relativeName),
  ];
  return candidates.find((item) => fs.existsSync(item)) || null;
}

module.exports = { loadA9PackageRuntime, resolveProductSibling };
