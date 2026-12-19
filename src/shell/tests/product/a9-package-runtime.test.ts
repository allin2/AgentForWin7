import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { loadA9PackageRuntime } = require('../../product/a9-package-runtime') as any;

function digest(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function fixture(): { productRoot: string; releaseRoot: string; cleanup: () => void } {
  const releaseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-package-runtime-'));
  const appRoot = path.join(releaseRoot, 'resources', 'app');
  const productRoot = path.join(appRoot, 'product');
  const storageRoot = path.join(releaseRoot, 'resources', 'native', 'storage');
  const binding = path.join(storageRoot, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
  const helper = path.join(releaseRoot, 'resources', 'native', 'runner', 'spike02_helper.exe');
  fs.mkdirSync(productRoot, { recursive: true });
  fs.mkdirSync(path.dirname(binding), { recursive: true });
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  fs.writeFileSync(binding, 'sqlite-fixture');
  fs.writeFileSync(helper, 'runner-fixture');
  fs.writeFileSync(path.join(appRoot, 'a9-runtime.json'), `${JSON.stringify({
    schema_version: 1,
    release_id: 'A9-TEST',
    version: '0.3.0-alpha.1',
    native_layout: 'EXTERNAL_TO_APP_AND_ASAR',
    storage_module_root: '../native/storage',
    storage_native_binding: '../native/storage/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    runner_helper: '../native/runner/spike02_helper.exe',
    runner_helper_profile: 'D-013-v25-a9-trusted-shell-current-user',
    runner_helper_protocol: 2,
    data_root: '%LOCALAPPDATA%\\Win7CodingAgent\\a9',
    portable_flag: '--portable',
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(releaseRoot, 'release-manifest.json'), `${JSON.stringify({
    schema_version: 1,
    release_id: 'A9-TEST',
    version: '0.3.0-alpha.1',
    status: 'DEVELOPER_PACKAGE_CANDIDATE_NOT_WIN10_OR_WIN7_PASS',
    required_native: {
      runner_helper: digest('runner-fixture'),
      runner_helper_profile: 'D-013-v25-a9-trusted-shell-current-user',
      runner_helper_protocol: 2,
      better_sqlite3_node: digest('sqlite-fixture'),
      electron_abi: 110,
    },
    files: [],
    gates: { win10: 'NOT_PERFORMED', win7: 'NOT_PERFORMED' },
  }, null, 2)}\n`);
  return { productRoot, releaseRoot, cleanup: () => fs.rmSync(releaseRoot, { recursive: true, force: true }) };
}

describe('A9 v3 package runtime', () => {
  it('production main injects Electron safeStorage into the A9 runtime', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', '..', 'product', 'main.js'), 'utf8');
    expect(main).toMatch(/createA9AgentRuntime\(\{[\s\S]*?safeStorage,[\s\S]*?electronSqliteRoot/);
    expect(main).toContain("fs.existsSync(path.join(app.getPath('userData'), 'state', 'agent-events-v2.db'))");
    expect(main).toContain("? { a8DatabasePath: path.join(app.getPath('userData'), 'state', 'agent-events-v2.db') }");
  });

  it('is inert for source launches without a package descriptor', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-source-runtime-'));
    try { expect(loadA9PackageRuntime({ productRoot: root })).toBeNull(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('binds the native closure and documented LOCALAPPDATA root', () => {
    const env = fixture();
    let selected = '';
    const runtime = loadA9PackageRuntime({
      productRoot: env.productRoot,
      app: { setPath: (_name: string, value: string) => { selected = value; } },
      argv: ['electron.exe'],
      env: { LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local' },
      platform: 'win32',
      ensureDirectory: () => undefined,
    });
    expect(runtime.storageRoot).toContain(path.join('resources', 'native', 'storage'));
    expect(runtime.portable).toBe(false);
    expect(runtime.runnerHelperProfile).toBe('D-013-v25-a9-trusted-shell-current-user');
    expect(runtime.runnerHelperProtocol).toBe(2);
    expect(selected).toBe('C:\\Users\\Tester\\AppData\\Local\\Win7CodingAgent');
    env.cleanup();
  });

  it('uses package-adjacent state only after explicit portable selection', () => {
    const env = fixture();
    let selected = '';
    const runtime = loadA9PackageRuntime({
      productRoot: env.productRoot,
      app: { setPath: (_name: string, value: string) => { selected = value; } },
      argv: ['electron.exe', '--portable'],
      env: {},
      platform: 'win32',
      ensureDirectory: () => undefined,
    });
    expect(runtime.portable).toBe(true);
    expect(selected).toBe(path.join(fs.realpathSync(env.releaseRoot), 'portable-data'));
    env.cleanup();
  });

  it('fails closed when a native input is tampered', () => {
    const env = fixture();
    fs.writeFileSync(path.join(env.releaseRoot, 'resources', 'native', 'runner', 'spike02_helper.exe'), 'changed');
    expect(() => loadA9PackageRuntime({ productRoot: env.productRoot, argv: [], env: {}, platform: 'test' }))
      .toThrow('A9_PACKAGE_RUNNER_HELPER_SHA256_MISMATCH');
    env.cleanup();
  });
});

describe('A9-78 packaged Office binding', () => {
  it('loads the pinned Office profile and rejects changed offline paths or an unbound profile', () => {
    const env = fixture();
    try {
      const app = path.dirname(env.productRoot);
      const descriptorPath = path.join(app, 'a9-runtime.json');
      const releasePath = path.join(env.releaseRoot, 'release-manifest.json');
      const descriptor = JSON.parse(fs.readFileSync(descriptorPath, 'utf8'));
      const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
      const write = (root: string, name: string, value: string) => {
        const target = path.join(root, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, value);
        return target;
      };
      const office = path.join(env.releaseRoot, 'resources/native/office');
      const files = { 'python/python.exe': 'python', 'busybox/busybox64.exe': 'busybox', 'python/python38._pth': 'paths' };
      for (const [name, value] of Object.entries(files)) write(office, name, value);
      const inventory = JSON.stringify({ schemaVersion: 1, profileId: 'A9-78-WIN7-LOCAL-OFFICE-INPUTS', status: 'PRE_ADMISSION',
        files: Object.entries(files).map(([name, value]) => ({ path: name, sha256: digest(value) })) });
      write(office, 'a9-office-inputs-manifest.json', inventory);
      write(app, 'office-runtime/python/a9_excel_reconcile.py', 'excel');
      Object.assign(descriptor, { lock_id: 'A9-78-DEVELOPER-INPUTS-D013-OFFICE', release_id: 'WIN7-CODING-AGENT-A9-78-DEV',
        version: '0.3.0-a9.78.dev.1', runner_helper_profile: 'D-013-a9-78-office-a9-trusted-shell-current-user', runner_helper_protocol: 3 });
      Object.assign(release, { lock_id: descriptor.lock_id, release_id: descriptor.release_id, version: descriptor.version,
        status: 'A9_78_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE', external_acceptance_eligible: false });
      Object.assign(release.required_native, { runner_helper_profile: descriptor.runner_helper_profile, runner_helper_protocol: 3,
        office_manifest: digest(inventory), office_excel_script: digest('excel'),
        office_python: { sha256: digest('python'), version: '3.8.10' }, office_busybox: { sha256: digest('busybox'), version: 'locked' } });
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      fs.writeFileSync(releasePath, JSON.stringify(release));
      const load = () => loadA9PackageRuntime({ productRoot: env.productRoot, argv: [], env: {}, platform: 'test' });
      expect(load().packagedOffice.python).toEqual({ path: fs.realpathSync(path.join(office, 'python/python.exe')),
        sha256: digest('python'), version: '3.8.10' });
      expect(load().packagedOffice.pdf).toBeUndefined();
      write(office, 'python/python38._pth', 'changed');
      expect(load).toThrow('A9_PACKAGE_OFFICE_PYTHON_PATHS_SHA256_MISMATCH');
      write(office, 'python/python38._pth', 'paths');
      const pdfExe = write(office, 'pdf/a9_pdf_text.exe', 'pdf');
      const notices = write(office, 'pdf/notices-manifest.json', 'notices');
      write(env.releaseRoot, 'a9-78-pdfium-source-lock.json', 'source');
      release.required_native.office_pdf = {
        version: 'text-v1', bytes: 3, sha256: digest('pdf'),
        notices_manifest_sha256: digest('notices'), source_lock_sha256: digest('source'),
      };
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load).toThrow('A9_PACKAGE_PDF_PROFILE_MISMATCH');
      Object.assign(descriptor, { lock_id: 'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF', version: '0.3.0-a9.78.dev.2',
        runner_helper_profile: 'D-013-a9-78-office-pdf-a9-trusted-shell-current-user' });
      Object.assign(release, { lock_id: descriptor.lock_id, version: descriptor.version });
      release.required_native.runner_helper_profile = descriptor.runner_helper_profile;
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load().packagedOffice.pdf).toEqual({ path: fs.realpathSync(pdfExe), sha256: digest('pdf'), version: 'text-v1' });
      fs.writeFileSync(pdfExe, 'bad');
      expect(load).toThrow('A9_PACKAGE_PDF_SHA256_MISMATCH');
      fs.writeFileSync(pdfExe, 'pdf');
      fs.writeFileSync(notices, 'changed');
      expect(load).toThrow('A9_PACKAGE_PDF_NOTICES_SHA256_MISMATCH');
      fs.writeFileSync(notices, 'notices');
      Object.assign(descriptor, { lock_id: 'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF-R2', version: '0.3.0-a9.78.dev.3' });
      Object.assign(release, { lock_id: descriptor.lock_id, version: descriptor.version });
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      const candidateSource = write(env.releaseRoot, 'a9-78-pdfium-candidate-source-lock.json', 'candidate source');
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load).toThrow('A9_PACKAGE_PDF_CANDIDATE_SOURCE_SHA256_MISMATCH');
      release.required_native.office_pdf.candidate_source_lock_sha256 = digest('candidate source');
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load().packagedOffice.pdf.sha256).toBe(digest('pdf'));
      fs.writeFileSync(candidateSource, 'changed');
      expect(load).toThrow('A9_PACKAGE_PDF_CANDIDATE_SOURCE_SHA256_MISMATCH');
      fs.writeFileSync(candidateSource, 'candidate source');
      Object.assign(descriptor, { lock_id: 'A9-78-DEVELOPER-INPUTS-D013-OFFICE-PDF-R3', version: '0.3.0-a9.78.dev.4' });
      Object.assign(release, { lock_id: descriptor.lock_id, version: descriptor.version });
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load().packagedOffice.pdf.sha256).toBe(digest('pdf'));
      Object.assign(descriptor, { lock_id: 'A9-80-DEVELOPER-INPUTS-D013-OFFICE-PDF-R3',
        release_id: 'WIN7-CODING-AGENT-A9-80-DEV', version: '0.3.0-a9.80.dev.2' });
      Object.assign(release, { lock_id: descriptor.lock_id, release_id: 'WIN7-CODING-AGENT-A9-80-DEV',
        version: descriptor.version, status: 'A9_80_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE' });
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load().packagedOffice.pdf.sha256).toBe(digest('pdf'));
      release.version = descriptor.version = '0.3.0-a9.80.dev.1';
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      fs.writeFileSync(releasePath, JSON.stringify(release));
      expect(load).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
      delete descriptor.lock_id;
      fs.writeFileSync(descriptorPath, JSON.stringify(descriptor));
      expect(load).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    } finally { env.cleanup(); }
  });
});


describe('A9-30 v26 package binding', () => {
  function v26() {
    const env = fixture();
    const descriptorPath = path.join(env.productRoot, '..', 'a9-runtime.json');
    const manifestPath = path.join(env.releaseRoot, 'release-manifest.json');
    const descriptor = JSON.parse(fs.readFileSync(descriptorPath, 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    descriptor.version = manifest.version = '0.3.0-alpha.2';
    descriptor.runner_helper_profile = manifest.required_native.runner_helper_profile = 'D-013-v26-a9-trusted-shell-current-user';
    descriptor.runner_helper_protocol = manifest.required_native.runner_helper_protocol = 3;
    manifest.status = 'A9_30_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE';
    manifest.external_acceptance_eligible = false;
    const save = () => { fs.writeFileSync(descriptorPath, JSON.stringify(descriptor)); fs.writeFileSync(manifestPath, JSON.stringify(manifest)); };
    save(); return { ...env, descriptor, manifest, save };
  }
  it('accepts only matching v26/protocol3/Alpha2 descriptor and hash-bound native closure', () => {
    const env = v26();
    try { expect(loadA9PackageRuntime({ productRoot: env.productRoot, platform: 'linux' })).toMatchObject({ runnerHelperProtocol: 3, runnerHelperProfile: 'D-013-v26-a9-trusted-shell-current-user' }); }
    finally { env.cleanup(); }
  });
  it.each(['protocol', 'profile', 'version', 'hash'])('rejects mismatched v26 %s without fallback', (field) => {
    const env = v26();
    try {
      if (field === 'protocol') env.descriptor.runner_helper_protocol = 2;
      if (field === 'profile') env.manifest.required_native.runner_helper_profile = 'D-013-v25-a9-trusted-shell-current-user';
      if (field === 'version') env.descriptor.version = env.manifest.version = '0.3.0-alpha.1';
      if (field === 'hash') env.manifest.required_native.runner_helper = 'a'.repeat(64);
      env.save(); expect(() => loadA9PackageRuntime({ productRoot: env.productRoot, platform: 'linux' })).toThrow();
    } finally { env.cleanup(); }
  });
  it.each(['historical_status', 'acceptance', 'authority', 'win10', 'win7'])('rejects promoted or historical v26 %s', (field) => {
    const env = v26();
    try {
      if (field === 'historical_status') env.manifest.status = 'DEVELOPER_PACKAGE_CANDIDATE_NOT_WIN10_OR_WIN7_PASS';
      if (field === 'acceptance') env.manifest.external_acceptance_eligible = true;
      if (field === 'authority') env.manifest.release_authority = {};
      if (field === 'win10') env.manifest.gates.win10 = 'PASS';
      if (field === 'win7') env.manifest.gates.win7 = 'PASS';
      env.save();
      expect(() => loadA9PackageRuntime({ productRoot: env.productRoot, platform: 'linux' })).toThrow('A9_PACKAGE_RELEASE_MANIFEST_INVALID');
    } finally { env.cleanup(); }
  });
});

describe('A9-31 managed package binding', () => {
  it('requires a distinct managed status and profile while refusing streaming status and formal authority', () => {
    const env = fixture();
    const descriptorFile = path.join(env.productRoot, '..', 'a9-runtime.json'), manifestFile = path.join(env.releaseRoot, 'release-manifest.json');
    const descriptor = JSON.parse(fs.readFileSync(descriptorFile, 'utf8')), manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    descriptor.version = manifest.version = '0.3.0-alpha.2'; descriptor.runner_helper_protocol = manifest.required_native.runner_helper_protocol = 3;
    descriptor.runner_helper_profile = manifest.required_native.runner_helper_profile = 'D-013-v26-managed-a9-trusted-shell-current-user';
    manifest.status = 'A9_31_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE'; manifest.external_acceptance_eligible = false;
    const save = () => { fs.writeFileSync(descriptorFile, JSON.stringify(descriptor)); fs.writeFileSync(manifestFile, JSON.stringify(manifest)); };
    try { save(); expect(loadA9PackageRuntime({ productRoot: env.productRoot, platform: 'linux' }).runnerHelperProfile).toBe(descriptor.runner_helper_profile);
      manifest.status = 'A9_30_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE'; save(); expect(() => loadA9PackageRuntime({ productRoot: env.productRoot, platform: 'linux' })).toThrow('MANIFEST_INVALID');
      manifest.status = 'A9_31_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE'; manifest.release_authority = {}; save(); expect(() => loadA9PackageRuntime({ productRoot: env.productRoot, platform: 'linux' })).toThrow('MANIFEST_INVALID');
    } finally { env.cleanup(); }
  });
});

describe('A9-32 developer and A9-43 alpha.3 batch-2 package binding', () => {
  const MANAGED = 'D-013-v26-managed-a9-trusted-shell-current-user';
  const A9_32 = 'A9-32-DEVELOPER-INPUTS-D013-V26-MANAGED';
  const BATCH2 = 'A9-BATCH2-INPUTS-D013-V26-MANAGED';
  const AUTHORITY = { formal_input_lock_sha256: 'b'.repeat(64), approval_registry_commit: 'c'.repeat(40), approval_registry_sha256: 'd'.repeat(64) };

  function managed(kind: 'a9-32' | 'batch2' | 'alpha4' | 'alpha5' | 'alpha6' | 'alpha7' | 'alpha8' | 'alpha9' | 'alpha10' | 'alpha11' | 'alpha8-dev' | 'a9-31') {
    const env = fixture();
    const descriptorFile = path.join(env.productRoot, '..', 'a9-runtime.json');
    const manifestFile = path.join(env.releaseRoot, 'release-manifest.json');
    const descriptor = JSON.parse(fs.readFileSync(descriptorFile, 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    descriptor.version = manifest.version = '0.3.0-alpha.2';
    descriptor.runner_helper_protocol = manifest.required_native.runner_helper_protocol = 3;
    descriptor.runner_helper_profile = manifest.required_native.runner_helper_profile = MANAGED;
    if (kind === 'a9-31') {
      manifest.status = 'A9_31_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE';
      manifest.external_acceptance_eligible = false;
    } else if (kind === 'alpha8-dev') {
      descriptor.lock_id = manifest.lock_id = 'A9-ALPHA8-DEVELOPER-INPUTS-D013-V26-MANAGED';
      descriptor.version = manifest.version = '0.3.0-alpha.8';
      descriptor.release_id = manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA8';
      manifest.status = 'A9_59_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE';
      manifest.external_acceptance_eligible = false;
    } else if (kind === 'a9-32') {
      descriptor.lock_id = manifest.lock_id = A9_32;
      manifest.status = 'A9_32_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE';
      manifest.external_acceptance_eligible = false;
    } else {
      const lockFile = kind === 'batch2' ? 'a9-batch2-input-lock.json' : `a9-${kind}-input-lock.json`;
      const lock = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../release/win7-product-v3', lockFile), 'utf8'));
      descriptor.version = manifest.version = lock.version;
      descriptor.release_id = manifest.release_id = lock.release_id;
      descriptor.lock_id = manifest.lock_id = lock.lock_id;
      descriptor.candidate = manifest.candidate = lock.provenance.candidate;
      manifest.candidate_tentative = true;
      manifest.status = 'DEVELOPER_PACKAGE_CANDIDATE_NOT_WIN10_OR_WIN7_PASS';
      manifest.external_acceptance_eligible = true;
      manifest.release_authority = { ...AUTHORITY };
    }
    const save = () => { fs.writeFileSync(descriptorFile, JSON.stringify(descriptor)); fs.writeFileSync(manifestFile, JSON.stringify(manifest)); };
    save();
    return { ...env, descriptor, manifest, save };
  }
  const load = (productRoot: string) => loadA9PackageRuntime({ productRoot, platform: 'linux' });

  it('accepts alpha.8 development identity and refuses stale versions, formal claims and unmanaged inputs', () => {
    const env = managed('alpha8-dev');
    try {
      expect(load(env.productRoot)).toMatchObject({ version: '0.3.0-alpha.8', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA8', runnerHelperProtocol: 3, runnerHelperProfile: MANAGED });
    } finally { env.cleanup(); }
    for (const mutate of [
      (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.2'; },
      (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA7'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = A9_32; },
      (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-61'; },
      (e: any) => { e.manifest.release_authority = { ...AUTHORITY }; },
      (e: any) => { e.manifest.external_acceptance_eligible = true; },
      (e: any) => { e.descriptor.runner_helper_profile = e.manifest.required_native.runner_helper_profile = 'D-013-v26-a9-trusted-shell-current-user'; },
    ]) {
      const crossed = managed('alpha8-dev');
      try { mutate(crossed); crossed.save(); expect(() => load(crossed.productRoot)).toThrow(/A9_PACKAGE_/); }
      finally { crossed.cleanup(); }
    }
  });

  it('accepts the A9-32 developer package and the formal batch-2 package, each only with its own identity', () => {
    const dev = managed('a9-32');
    const formal = managed('batch2');
    try {
      expect(load(dev.productRoot)).toMatchObject({ runnerHelperProtocol: 3, runnerHelperProfile: MANAGED });
      expect(load(formal.productRoot)).toMatchObject({ version: '0.3.0-alpha.3', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA3', runnerHelperProtocol: 3, runnerHelperProfile: MANAGED });
      expect(formal.descriptor.candidate).toBe('WIN7-56');
    } finally { dev.cleanup(); formal.cleanup(); }
  });

  it('A9-44 accepts the alpha.4 formal package only with its own lock, release and candidate', () => {
    const alpha4 = managed('alpha4');
    try {
      expect(load(alpha4.productRoot)).toMatchObject({ version: '0.3.0-alpha.4', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA4', runnerHelperProtocol: 3, runnerHelperProfile: MANAGED });
      expect(alpha4.descriptor.candidate).toBe('WIN7-57');
    } finally { alpha4.cleanup(); }
    for (const mutate of [
      (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-56'; },
      (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA3'; },
      (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.3'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = BATCH2; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = 'constructor'; },
    ]) {
      const env = managed('alpha4');
      try { mutate(env); env.save(); expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID'); } finally { env.cleanup(); }
    }
    const crossed = managed('batch2');
    try { crossed.descriptor.candidate = crossed.manifest.candidate = 'WIN7-57'; crossed.save(); expect(() => load(crossed.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID'); } finally { crossed.cleanup(); }
  });

  it('A9-48 accepts alpha.5 and rejects crossed alpha.4 identity fields', () => {
    const alpha5 = managed('alpha5');
    try {
      expect(load(alpha5.productRoot)).toMatchObject({ version: '0.3.0-alpha.5', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA5' });
      expect(alpha5.descriptor.candidate).toBe('WIN7-58');
    } finally { alpha5.cleanup(); }
    for (const mutate of [
      (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-57'; },
      (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.4'; },
      (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA4'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = 'A9-ALPHA4-INPUTS-D013-V26-MANAGED'; },
    ]) {
      const env = managed('alpha5');
      try { mutate(env); env.save(); expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID'); }
      finally { env.cleanup(); }
    }
  });

  it('A9-76 starts alpha.11 and rejects the alpha.10 candidate identity', () => {
    const env = managed('alpha11');
    try {
      expect(load(env.productRoot)).toMatchObject({
        version: '0.3.0-alpha.11', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA11',
        runnerHelperProfile: MANAGED, runnerHelperProtocol: 3,
      });
      expect(env.descriptor.candidate).toBe('WIN7-65');
      env.descriptor.candidate = env.manifest.candidate = 'WIN7-64';
      env.save();
      expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    } finally { env.cleanup(); }
  });

  it('A9-73 starts with the alpha.10 release input lock and rejects the retired candidate number', () => {
    const env = managed('alpha10');
    try {
      expect(load(env.productRoot)).toMatchObject({
        version: '0.3.0-alpha.10', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA10',
        runnerHelperProfile: MANAGED, runnerHelperProtocol: 3,
      });
      expect(env.descriptor.candidate).toBe('WIN7-64');
      env.descriptor.candidate = env.manifest.candidate = 'WIN7-63';
      env.save();
      expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    } finally { env.cleanup(); }
  });

  it('A9-72 starts with the alpha.9 release input lock', () => {
    const env = managed('alpha9');
    try {
      expect(load(env.productRoot)).toMatchObject({
        version: '0.3.0-alpha.9', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA9',
        runnerHelperProfile: MANAGED, runnerHelperProtocol: 3,
      });
      expect(env.descriptor.candidate).toBe('WIN7-63');
    } finally { env.cleanup(); }
  });

  it.each([
    ['another candidate', 'candidate', 'WIN7-62'],
    ['another release', 'release_id', 'WIN7-CODING-AGENT-A9-ALPHA8'],
    ['another version', 'version', '0.3.0-alpha.8'],
    ['an unknown lock', 'lock_id', 'A9-ALPHA90-INPUTS-D013-V26-MANAGED'],
  ])('A9-72 rejects alpha.9 with %s on both sides', (_label, field, value) => {
    const env = managed('alpha9');
    try {
      env.descriptor[field] = env.manifest[field] = value;
      env.save();
      expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    } finally { env.cleanup(); }
  });

  it('A9-69 accepts alpha.8 release identity and rejects crossed alpha.7 or developer identity fields', () => {
    const alpha8 = managed('alpha8');
    try {
      expect(load(alpha8.productRoot)).toMatchObject({ version: '0.3.0-alpha.8', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA8' });
      expect(alpha8.descriptor.candidate).toBe('WIN7-62');
    } finally { alpha8.cleanup(); }
    for (const mutate of [
      (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-60'; },
      (e: any) => { delete e.descriptor.candidate; delete e.manifest.candidate; },
      (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.7'; },
      (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA7'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = 'A9-ALPHA7-INPUTS-D013-V26-MANAGED'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = 'A9-ALPHA8-DEVELOPER-INPUTS-D013-V26-MANAGED'; },
    ]) {
      const env = managed('alpha8');
      try { mutate(env); env.save(); expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID'); }
      finally { env.cleanup(); }
    }
  });

  it('A9-53 accepts alpha.7 and rejects crossed alpha.6 identity fields', () => {
    const alpha7 = managed('alpha7');
    try {
      expect(load(alpha7.productRoot)).toMatchObject({ version: '0.3.0-alpha.7', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA7' });
      expect(alpha7.descriptor.candidate).toBe('WIN7-60');
    } finally { alpha7.cleanup(); }
    for (const mutate of [
      (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-59'; },
      (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.6'; },
      (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA6'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = 'A9-ALPHA6-INPUTS-D013-V26-MANAGED'; },
    ]) {
      const env = managed('alpha7');
      try { mutate(env); env.save(); expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID'); }
      finally { env.cleanup(); }
    }
  });

  it('A9-51 accepts alpha.6 and rejects crossed alpha.5 identity fields', () => {
    const alpha6 = managed('alpha6');
    try {
      expect(load(alpha6.productRoot)).toMatchObject({ version: '0.3.0-alpha.6', releaseId: 'WIN7-CODING-AGENT-A9-ALPHA6' });
      expect(alpha6.descriptor.candidate).toBe('WIN7-59');
    } finally { alpha6.cleanup(); }
    for (const mutate of [
      (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-58'; },
      (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.5'; },
      (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA5'; },
      (e: any) => { e.descriptor.lock_id = e.manifest.lock_id = 'A9-ALPHA5-INPUTS-D013-V26-MANAGED'; },
    ]) {
      const env = managed('alpha6');
      try { mutate(env); env.save(); expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID'); }
      finally { env.cleanup(); }
    }
  });

  it('keeps the unstamped A9-31 managed contract byte-compatible', () => {
    const env = managed('a9-31');
    try { expect(load(env.productRoot).runnerHelperProfile).toBe(MANAGED); } finally { env.cleanup(); }
  });

  it.each([
    ['a9-32 descriptor with the A9-31 status', 'a9-32', (e: any) => { e.manifest.status = 'A9_31_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE'; }],
    ['a9-32 manifest promoted to acceptance', 'a9-32', (e: any) => { e.manifest.external_acceptance_eligible = true; }],
    ['a9-32 manifest with release authority', 'a9-32', (e: any) => { e.manifest.release_authority = { ...AUTHORITY }; }],
    ['a9-32 manifest with another lock id', 'a9-32', (e: any) => { e.manifest.lock_id = BATCH2; }],
    ['a9-32 descriptor with a candidate', 'a9-32', (e: any) => { e.descriptor.candidate = 'WIN7-43'; }],
    ['a9-31 descriptor stamped with a lock id', 'a9-31', (e: any) => { e.descriptor.lock_id = A9_32; e.manifest.lock_id = A9_32; }],
    ['a9-31 manifest stamped with a lock id', 'a9-31', (e: any) => { e.manifest.lock_id = A9_32; }],
    ['a9-31 descriptor with a candidate', 'a9-31', (e: any) => { e.descriptor.candidate = 'WIN7-43'; }],
    ['batch2 manifest with a developer status', 'batch2', (e: any) => { e.manifest.status = 'A9_32_DEVELOPER_CHECK_NOT_WIN7_CANDIDATE'; }],
    ['batch2 manifest without release authority', 'batch2', (e: any) => { delete e.manifest.release_authority; }],
    ['batch2 manifest with a malformed authority hash', 'batch2', (e: any) => { e.manifest.release_authority.formal_input_lock_sha256 = 'short'; }],
    ['batch2 manifest with a malformed registry commit', 'batch2', (e: any) => { e.manifest.release_authority.approval_registry_commit = 'c'.repeat(39); }],
    ['batch2 manifest with another candidate', 'batch2', (e: any) => { e.manifest.candidate = 'WIN7-44'; }],
    ['batch2 manifest with another lock id', 'batch2', (e: any) => { e.manifest.lock_id = A9_32; }],
    ['batch2 manifest without a lock id', 'batch2', (e: any) => { delete e.manifest.lock_id; }],
    ['batch2 manifest without candidate_tentative', 'batch2', (e: any) => { delete e.manifest.candidate_tentative; }],
    ['batch2 manifest without the acceptance flag', 'batch2', (e: any) => { delete e.manifest.external_acceptance_eligible; }],
    ['batch2 manifest claiming a Win7 pass', 'batch2', (e: any) => { e.manifest.gates = { win10: 'NOT_PERFORMED', win7: 'PASS' }; }],
  ])('rejects %s', (_label, kind, mutate) => {
    const env = managed(kind as 'a9-32' | 'batch2' | 'a9-31');
    try {
      (mutate as (e: unknown) => void)(env);
      env.save();
      expect(() => load(env.productRoot)).toThrow(/A9_PACKAGE_(RELEASE_MANIFEST|RUNTIME_CONFIG)_INVALID/);
    } finally { env.cleanup(); }
  });

  it.each([
    ['unknown lock id', (e: any) => { e.descriptor.lock_id = 'A9-OTHER-INPUTS'; }],
    ['batch2 lock with the non-managed v26 helper profile', (e: any) => { e.descriptor.runner_helper_profile = e.manifest.required_native.runner_helper_profile = 'D-013-v26-a9-trusted-shell-current-user'; }],
    ['batch2 lock on protocol 2', (e: any) => { e.descriptor.runner_helper_protocol = 2; e.manifest.required_native.runner_helper_protocol = 2; }],
    ['batch2 lock without a candidate', (e: any) => { delete e.descriptor.candidate; }],
    ['batch2 lock with a malformed candidate', (e: any) => { e.descriptor.candidate = 'WIN7-4'; e.manifest.candidate = 'WIN7-4'; }],
    ['batch2 lock on the retired alpha.2 version', (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.2'; }],
    ['batch2 lock on an unapproved future version', (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.4'; }],
    ['batch2 lock with the retired release identity', (e: any) => { e.descriptor.release_id = e.manifest.release_id = 'WIN7-CODING-AGENT-A9-ALPHA2'; }],
    ['batch2 lock with the retired candidate on both sides', (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-55'; }],
    ['batch2 lock with an unapproved candidate on both sides', (e: any) => { e.descriptor.candidate = e.manifest.candidate = 'WIN7-57'; }],
    ['batch2 lock on the alpha.1 version', (e: any) => { e.descriptor.version = e.manifest.version = '0.3.0-alpha.1'; }],
  ])('rejects a descriptor with %s', (_label, mutate) => {
    const env = managed('batch2');
    try {
      (mutate as (e: unknown) => void)(env);
      env.save();
      expect(() => load(env.productRoot)).toThrow(/A9_PACKAGE_(RELEASE_MANIFEST|RUNTIME_CONFIG)_INVALID/);
    } finally { env.cleanup(); }
  });

  it.each(['a9-31', 'a9-32'])('rejects alpha.3 on the historical %s developer contract', (kind) => {
    const env = managed(kind as 'a9-31' | 'a9-32');
    try {
      env.descriptor.version = env.manifest.version = '0.3.0-alpha.3';
      env.save();
      expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNTIME_CONFIG_INVALID');
    } finally { env.cleanup(); }
  });

  it('still verifies the native hashes of a formal batch-2 package', () => {
    const env = managed('batch2');
    try {
      fs.writeFileSync(path.join(env.releaseRoot, 'resources', 'native', 'runner', 'spike02_helper.exe'), 'changed');
      expect(() => load(env.productRoot)).toThrow('A9_PACKAGE_RUNNER_HELPER_SHA256_MISMATCH');
    } finally { env.cleanup(); }
  });
});
