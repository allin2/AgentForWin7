/**
 * ADR-0414 回归：未打开工作区时也能直接配置并测试模型连接。
 *
 * - 不带作用域的 v9 a9.provider.configure / a9.provider.probe 在没有活动工作区时由全局设置宿主执行，
 *   复用同一份数据根配置文件与 DPAPI 保险库，不创建工作区、不打开状态库、不改动磁盘上的工作区。
 * - 未选工作区时 a9.snapshot.get 仍返回 A9_WORKSPACE_REQUIRED，并附带已保存的全局模型设置。
 * - 之后打开的工作区和“不选目录，直接开始”的对话继承同一配置与测试结果。
 * - 有活动工作区时仍须带作用域；无效 / 过期作用域照旧拒绝；其他需要工作区的 IPC 守卫不放宽。
 */
/// <reference path="./better-sqlite3.d.ts" />
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { rootCertificates } from 'tls';
import Database from 'better-sqlite3';

const { normalizeConversationTitle } = require('../../../state/dist');
const { createA9AgentRuntime } = require('../../product/a9-agent-runtime') as any;
const { createA9WorkspaceRegistry } = require('../../product/a9-workspace-registry') as any;
const { createA9ProductRequestHandler } = require('../../product/a9-product-ipc') as any;
const { createA9ProviderSettingsHost, createProviderVaults } = require('../../product/a9-provider-settings') as any;

const API_KEY = 'sk-unscoped-FIXTURE-0123456789abcdef';
const SECOND_KEY = 'sk-scoped-FIXTURE-fedcba9876543210';
const PROXY_LOGIN = { username: 'fixture-user', password: 'fixture-proxy-secret' };
const TENANT_HEADER = 'fixture-tenant-secret';
const REQUEST_ID = 'fixture-trace-id';
const WORKSPACE_REQUIRED = Object.freeze({ __a9WorkspaceRequired: true, status: 'workspace_required' });

function sse(res: http.ServerResponse, obj: unknown): void {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

type ProbeObservation = { key: 'expected' | 'other' | 'absent'; requestId: boolean; proxyAuthenticated: boolean; status?: number };

/** 只应答本机探针。代理夹具只向预设的回环源站转发指定路径。 */
function startFixtureModel(forwardTo?: string): Promise<{
  baseUrl: string;
  authorizations: Array<string | undefined>;
  headers: Array<string | undefined>;
  observations: ProbeObservation[];
  holdNext: (status?: number) => { started: Promise<void>; release: () => void };
  close: () => Promise<void>;
}> {
  const authorizations: Array<string | undefined> = [];
  const headers: Array<string | undefined> = [];
  const observations: ProbeObservation[] = [];
  let onRequest: (() => Promise<number>) | undefined;
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString('utf8'); });
      req.on('end', async () => {
        authorizations.push(typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined);
        headers.push(req.headers['x-tenant'] as string | undefined);
        const wait = onRequest;
        onRequest = undefined;
        // The same loopback fixture can answer absolute-form HTTP proxy requests.
        const target = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = target.pathname;
        const proxyAuthorization = `Basic ${Buffer.from(`${PROXY_LOGIN.username}:${PROXY_LOGIN.password}`).toString('base64')}`;
        const observation: ProbeObservation = {
          key: req.headers.authorization === `Bearer ${API_KEY}` ? 'expected' : req.headers.authorization ? 'other' : 'absent',
          requestId: req.headers['x-request-id'] === REQUEST_ID,
          proxyAuthenticated: req.headers['proxy-authorization'] === proxyAuthorization,
        };
        observations.push(observation);
        const reply = (status: number, contentType: string) => {
          observation.status = status;
          res.writeHead(status, { 'Content-Type': contentType });
        };
        const requiresOriginKey = pathname.startsWith('/requires-origin-key/');
        if (forwardTo && requiresOriginKey) {
          if (target.origin !== forwardTo || !observation.proxyAuthenticated) {
            reply(target.origin !== forwardTo ? 400 : 407, 'application/json');
            res.end('{}');
            return;
          }
          const headers: http.OutgoingHttpHeaders = { 'Content-Type': 'application/json' };
          if (req.headers.authorization) headers.Authorization = req.headers.authorization;
          const upstream = http.request(forwardTo + pathname, { method: 'POST', headers, agent: false }, source => {
            reply(source.statusCode!, source.headers['content-type'] || 'application/json');
            source.pipe(res);
          });
          upstream.on('error', () => { reply(502, 'application/json'); res.end('{}'); });
          upstream.end(body);
          return;
        }
        const denied = ((pathname.startsWith('/requires-auth/') || requiresOriginKey) && observation.key !== 'expected')
          || (pathname.startsWith('/requires-header/') && req.headers['x-tenant'] !== TENANT_HEADER)
          || (pathname.startsWith('/requires-proxy-auth/') && req.headers['proxy-authorization'] !== proxyAuthorization);
        const incomplete = denied && pathname.startsWith('/requires-auth/incomplete/');
        const status = wait ? await wait() : incomplete ? 200 : denied ? 401 : 200;
        if (status !== 200) {
          reply(status, 'application/json');
          res.end('{"error":{"message":"fixture: credentials rejected"}}');
          return;
        }
        let parsed: any = null;
        try { parsed = JSON.parse(body); } catch (_e) { /* keep */ }
        reply(200, 'text/event-stream');
        if (incomplete) {
          res.end('data: [DONE]\n\n');
          return;
        }
        if (parsed?.model !== 'chat-only' && parsed?.tools?.[0]?.function?.name === 'probe_test_echo') {
          sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'p1', function: { name: 'probe_test_echo', arguments: '{"message":"probe_ok"}' } }] }, finish_reason: 'tool_calls' }] });
        } else {
          sse(res, { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] });
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        authorizations,
        headers,
        observations,
        holdNext(status = 200) {
          let signal!: () => void;
          let release!: () => void;
          const started = new Promise<void>(done => { signal = done; });
          const gate = new Promise<void>(done => { release = done; });
          onRequest = async () => { signal(); await gate; return status; };
          return { started, release };
        },
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

/** 测试用可逆“加密”：只验证经由 safeStorage 落盘而非明文，不代表 DPAPI 安全性。 */
function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) => {
      const text = cipher.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad ciphertext');
      return Buffer.from(text.slice(4), 'base64').toString('utf8');
    },
  };
}

function listAllFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAllFiles(full));
    else out.push(full);
  }
  return out;
}

describe('ADR-0414: application-wide Provider settings without a workspace', () => {
  let root: string;
  let dataRoot: string;
  let documents: string;
  let workspace: string;
  let databases: any[];
  let registries: any[];
  let fixture: Awaited<ReturnType<typeof startFixtureModel>>;
  let proxyFixture: Awaited<ReturnType<typeof startFixtureModel>>;

  beforeAll(async () => {
    fixture = await startFixtureModel();
    proxyFixture = await startFixtureModel(fixture.baseUrl);
  });
  afterAll(async () => { await Promise.all([fixture.close(), proxyFixture.close()]); });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-provider-unscoped-')));
    dataRoot = path.join(root, 'data');
    documents = path.join(root, '我的 文档');
    workspace = path.join(root, '本地 项目');
    fs.mkdirSync(documents);
    fs.mkdirSync(workspace);
    // 让工作区有自己的 Git 身份，避免临时目录祖先中的 .git 让夹具重叠。
    fs.mkdirSync(path.join(workspace, '.git'));
    fs.writeFileSync(path.join(workspace, 'note.txt'), 'keep\n', 'utf8');
    databases = [];
    registries = [];
    fixture.authorizations.length = 0;
    fixture.headers.length = 0;
    fixture.observations.length = 0;
    proxyFixture.authorizations.length = 0;
    proxyFixture.headers.length = 0;
    proxyFixture.observations.length = 0;
  });

  afterEach(async () => {
    try {
      for (const registry of registries) {
        try { await registry.shutdown(); } catch (_error) { /* 继续清理 */ }
      }
    } finally {
      try { for (const db of databases) if (db.open) db.close(); }
      finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  });

  function make() {
    const safeStorage = fakeSafeStorage();
    const registry = createA9WorkspaceRegistry({
      getDocumentsPath: () => documents,
      getDataRoot: () => dataRoot,
      normalizeConversationTitle,
      createProviderHost: (hostOptions: any) => createA9ProviderSettingsHost({
        ...hostOptions, dataRoot, safeStorage, vaultPlatform: 'win32',
      }),
      createRuntime: (workspaceRoot: string, host: any) => createA9AgentRuntime({
        ...host, workspaceRoot, dataRoot, ownerId: `unscoped-${process.pid}`,
        safeStorage, vaultPlatform: 'win32',
        openDatabase: (file: string, flags: any) => { const db = new Database(file, flags); databases.push(db); return db; },
      }),
    });
    registries.push(registry);
    const handler = createA9ProductRequestHandler({
      workspaceRegistry: registry,
      chooseWorkspace: async () => workspace,
      isValidRendererSender: () => true,
      // 与 main.js 一致：未确认工作区时返回结构化哨兵。
      getA9Runtime: () => registry.getActive()?.runtime || WORKSPACE_REQUIRED,
    });
    const call = (action: string, payload: any = {}, scope?: any, schemaVersion = 9) =>
      handler({}, { schemaVersion, action, payload, ...(scope === undefined ? {} : { scope }) });
    const scope = () => {
      const entry = registry.getActive();
      return { workspaceId: entry.workspaceId, conversationId: entry.runtime.getSnapshot({ conversationPage: true }).activeConversationId };
    };
    return { registry, call, scope };
  }

  const configureValues = () => ({ baseUrl: fixture.baseUrl, model: 'fixture-model', apiKey: API_KEY, rememberApiKey: true });

  describe.each([false, true])('credential recovery saves (scoped=%s)', scoped => {
    const apiKeyFile = () => path.join(dataRoot, 'a9-vault-apikey', 'credentials', 'credentials.v1.json');
    const secretsFile = () => path.join(dataRoot, 'a9-vault-secrets', 'credentials', 'credentials.v1.json');
    const vaults = () => createProviderVaults({ dataRoot, safeStorage: fakeSafeStorage(), vaultPlatform: 'win32' });
    const projectProvider = async (client: ReturnType<typeof make>) => {
      const response = await client.call('a9.snapshot.get', {}, scoped ? client.scope() : undefined);
      return (scoped ? response.snapshot : response).provider;
    };
    async function cold(saved: ReturnType<typeof configureValues>, corruptSecrets = false) {
      const first = make();
      expect(await first.call('a9.provider.configure', saved)).toMatchObject({ ok: true, probe: { classification: 'tool_calling' } });
      await first.registry.shutdown();
      if (corruptSecrets) fs.writeFileSync(secretsFile(), 'fixture-corrupt-vault\n', 'utf8');
      else vaults().apiKeyVault.saveApiKey(SECOND_KEY);
      return reopen();
    }
    async function reopen() {
      const client = make();
      if (scoped) expect(await client.call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
      return client;
    }
    const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

    it.each([
      { edit: 'ordinary header', corruptSecrets: false, status: 401 },
      { edit: 'authenticated proxy', corruptSecrets: false, status: 401 },
      { edit: 'ordinary header', corruptSecrets: true, status: 401 },
      { edit: 'authenticated proxy', corruptSecrets: true, status: 401 },
      { edit: 'ordinary header', corruptSecrets: false, status: 403 },
      { edit: 'denied proxy', corruptSecrets: false, status: 407 },
      { edit: 'ordinary header', corruptSecrets: false, status: 200 },
    ])('preserves recovery for $edit (corrupt secrets=$corruptSecrets, HTTP $status)', async ({ edit, corruptSecrets, status }) => {
      const viaProxy = edit !== 'ordinary header';
      const endpoint = viaProxy ? '/requires-origin-key' : status === 200 ? '/requires-auth/incomplete' : '/requires-auth';
      const saved = { ...configureValues(), baseUrl: fixture.baseUrl + endpoint };
      const client = await cold(saved, corruptSecrets);
      const scope = scoped ? client.scope() : undefined;
      const broken = await projectProvider(client);
      const code = corruptSecrets ? 'CREDENTIAL_STORE_CORRUPT' : 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED';
      const oldKey = corruptSecrets ? API_KEY : SECOND_KEY;
      expect(broken).toMatchObject({ diagnostics: { code }, apiKey: { available: false, remembered: true }, probe: { classification: 'unavailable' } });
      expect(vaults().apiKeyVault.loadApiKey() === oldKey).toBe(true);

      const otherDir = path.join(root, '旁路 工作区');
      fs.mkdirSync(path.join(otherDir, '.git'), { recursive: true });
      const resident = client.registry.open(otherDir).runtime;
      const recoveryState = ({ probe, ...rest }: any) => ({ ...rest, probe: probe?.classification });
      const hashes = () => Object.fromEntries(Object.entries({
        config: path.join(dataRoot, 'a9-provider-config.v1.json'), apiKey: apiKeyFile(), secrets: secretsFile(),
      }).map(([slot, file]) => [slot, fs.existsSync(file) ? sha(file) : null]));
      const before = hashes();
      const priorOrigin = fixture.observations.length;
      const priorProxy = proxyFixture.observations.length;
      const proxy = { host: '127.0.0.1', port: Number(new URL(proxyFixture.baseUrl).port), ...PROXY_LOGIN };
      const values = {
        baseUrl: saved.baseUrl, model: saved.model, rememberApiKey: true, quickModels: [], imageInputEnabled: false,
        contextBudgetChars: 400000, composerMaxChars: 128000,
        ...(viaProxy ? { proxy: { ...proxy, ...(status === 407 ? { password: 'fixture-rejected-proxy-secret' } : {}) } }
          : { customHeaders: { 'X-Request-ID': REQUEST_ID } }),
      };
      const hold = ((!viaProxy && !corruptSecrets && status === 401) || status === 403) ? fixture.holdNext(status) : null;
      const attempt = client.call('a9.provider.configure', values, scope);
      if (hold) {
        try {
          await Promise.race([hold.started, attempt.then(() => { throw new Error('probe did not reach the held origin'); })]);
          expect(hashes()).toEqual(before);
          expect(await client.call('a9.provider.configure', saved, scope)).toMatchObject({ ok: false, error: { code: 'A9_APPLICATION_BUSY' } });
          expect(hashes()).toEqual(before);
        } finally {
          hold.release();
          await attempt;
        }
      }
      const reply = await attempt;
      const origin = fixture.observations.slice(priorOrigin);
      const proxyResponses = proxyFixture.observations.slice(priorProxy);
      const after = hashes();
      const live = await projectProvider(client);
      const mirrored = client.registry.providerSnapshot();
      const residentState = resident.getSnapshot().provider;
      await client.registry.shutdown();

      const restarted = await reopen();
      const restored = await projectProvider(restarted);
      const afterReopen = hashes();
      const oldKeyReadable = afterReopen.apiKey !== null && vaults().apiKeyVault.loadApiKey() === oldKey;
      const beforeManual = fixture.observations.length + proxyFixture.observations.length;
      const manual = await restarted.call('a9.provider.probe', {}, scoped ? restarted.scope() : undefined);
      const manualRequests = fixture.observations.length + proxyFixture.observations.length - beforeManual;
      const beforeRepair = fixture.observations.length;
      const repair = await restarted.call('a9.provider.configure', { ...saved, ...(viaProxy ? { proxy } : {}) }, scoped ? restarted.scope() : undefined);
      const repairRequests = fixture.observations.slice(beforeRepair);
      await restarted.registry.shutdown();
      const healthy = await projectProvider(await reopen());

      const message = reply.error?.message || '';
      const replyReason = status === 200 ? /截断|中断|finish_reason/i.test(message) : new RegExp(`(?:HTTP|status) ${status}`).test(message);
      const matchesRecovery = (value: any) => JSON.stringify(recoveryState(value)) === JSON.stringify(recoveryState(broken));
      const result = {
        reply: { ok: reply.ok, error: reply.error?.code ?? null, probe: reply.probe?.classification ?? null, replyReason,
          recoveryDetail: message.includes(broken.diagnostics.detail), leakedInput: [REQUEST_ID, PROXY_LOGIN.password, API_KEY, SECOND_KEY].some(secret => message.includes(secret)) },
        origin, proxy: proxyResponses, after, afterReopen, oldKeyReadable,
        live: { unchanged: matchesRecovery(live), diagnosis: live.diagnostics?.code ?? null, probe: live.probe?.classification },
        mirrored: matchesRecovery(mirrored), resident: matchesRecovery(residentState),
        reopened: { unchanged: matchesRecovery(restored), diagnosis: restored.diagnostics?.code ?? null, remembered: restored.apiKey.remembered },
        manual: { ok: manual.ok, code: manual.error?.code ?? null, requests: manualRequests },
        repair: { ok: repair.ok, probe: repair.probe?.classification, requests: repairRequests,
          reopened: healthy.probe?.classification, remembered: healthy.apiKey.remembered, diagnosis: healthy.diagnostics?.code ?? null },
      };
      if (process.env.A9_PROVIDER_RECOVERY_EVIDENCE === '1') {
        process.stdout.write(`[a9-recovery] ${JSON.stringify({ scoped, edit, corruptSecrets, status, before, ...result })}\n`);
      }
      expect(result).toEqual({
        reply: { ok: false, error: code, probe: null, replyReason: true, recoveryDetail: true, leakedInput: false },
        origin: status === 407 ? [] : [{ status, key: 'absent', requestId: !viaProxy, proxyAuthenticated: false }],
        proxy: viaProxy ? [{ status, key: 'absent', requestId: false, proxyAuthenticated: status !== 407 }] : [],
        after: before, afterReopen: before, oldKeyReadable: true,
        live: { unchanged: true, diagnosis: code, probe: 'unavailable' }, mirrored: true, resident: true,
        reopened: { unchanged: true, diagnosis: code, remembered: true }, manual: { ok: false, code, requests: 0 },
        repair: { ok: true, probe: 'tool_calling', requests: [{ status: 200, key: 'expected', requestId: false, proxyAuthenticated: false }],
          reopened: 'tool_calling', remembered: true, diagnosis: null },
      });
    });

    it.each(['change proxy', 'remove proxy', 'uncheck remember', 'omit remember', 'blank key', 'password without user', 'empty headers'])(
      'rejects %s and preserves the saved credentials and recovery diagnosis', async edit => {
        const proxy = { host: '127.0.0.1', port: Number(new URL(fixture.baseUrl).port) };
        const newProxy = { ...proxy, port: Number(new URL(proxyFixture.baseUrl).port) };
        const saved = { ...configureValues(), baseUrl: fixture.baseUrl + '/requires-auth', proxy };
        const client = await cold(saved);
        const broken = await projectProvider(client);
        const code = 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED';
        expect(broken).toMatchObject({ diagnostics: { code }, proxy, apiKey: { available: false, remembered: true } });
        const configFile = path.join(dataRoot, 'a9-provider-config.v1.json');
        const slots = ['a9-vault-apikey', 'a9-vault-secrets'].map(dir => listAllFiles(path.join(dataRoot, dir))[0]);
        const before = [configFile, ...slots].map(sha);
        const values: Record<string, unknown> = {
          baseUrl: saved.baseUrl, model: saved.model, rememberApiKey: true, quickModels: [],
          imageInputEnabled: false, contextBudgetChars: 400000, composerMaxChars: 128000,
        };
        if (edit === 'change proxy') values.proxy = newProxy;
        if (edit === 'remove proxy') values.proxy = null;
        if (edit === 'uncheck remember') values.rememberApiKey = false;
        if (edit === 'omit remember') { delete values.rememberApiKey; values.proxy = newProxy; }
        if (edit === 'blank key') Object.assign(values, { apiKey: '   ', proxy: newProxy });
        if (edit === 'password without user') values.proxy = { ...newProxy, password: 'fixture-ignored-proxy-password' };
        if (edit === 'empty headers') values.customHeaders = {};

        fixture.authorizations.length = 0;
        const reply = await client.call('a9.provider.configure', values, scoped ? client.scope() : undefined);
        const live = await projectProvider(client);
        await client.registry.shutdown();
        const restarted = await reopen();
        const restored = await projectProvider(restarted);
        // Emit only facts about the request and the on-disk bytes if an assertion fails.
        expect({
          saved: reply.ok, error: reply.error?.code ?? null, returnedProbe: reply.probe?.classification ?? null,
          requests: fixture.authorizations.length + proxyFixture.authorizations.length,
          withoutAuthorization: [...fixture.authorizations, ...proxyFixture.authorizations].filter(value => !value).length,
          intact: [configFile, ...slots].map((file, index) => fs.existsSync(file) && sha(file) === before[index]),
          liveDiagnosis: live.diagnostics?.code ?? null,
          reopenedDiagnosis: restored.diagnostics?.code ?? null, reopenedProbe: restored.probe?.classification ?? null,
          reopenedRemembered: restored.apiKey.remembered,
        }).toEqual({
          saved: false, error: code, returnedProbe: null, requests: 0, withoutAuthorization: 0,
          intact: [true, true, true], liveDiagnosis: code, reopenedDiagnosis: code, reopenedProbe: 'unavailable',
          reopenedRemembered: true,
        });
        expect(await restarted.call('a9.provider.configure', { ...values, apiKey: API_KEY }, scoped ? restarted.scope() : undefined))
          .toMatchObject({ ok: true, probe: { classification: 'tool_calling' } });
        expect((await projectProvider(restarted)).diagnostics).toBeUndefined();
        expect([...fixture.authorizations, ...proxyFixture.authorizations].map(value => value === `Bearer ${API_KEY}`)).toEqual([true]);
      },
    );

    it.each([null, ''])('allows explicit IPC key removal (%j) on a keyless endpoint after a binding failure', async apiKey => {
      const saved = configureValues();
      const client = await cold(saved);
      expect((await projectProvider(client)).diagnostics.code).toBe('A9_PROVIDER_CREDENTIAL_BINDING_FAILED');
      fixture.authorizations.length = 0;
      expect(await client.call('a9.provider.configure', { ...saved, apiKey }, scoped ? client.scope() : undefined))
        .toMatchObject({ ok: true, keyRemembered: false, probe: { classification: 'tool_calling' } });
      expect(fixture.authorizations.map(Boolean)).toEqual([false]);
      for (const dir of ['a9-vault-apikey', 'a9-vault-secrets']) expect(listAllFiles(path.join(dataRoot, dir))).toEqual([]);
      await client.registry.shutdown();
      expect(await projectProvider(await reopen())).toMatchObject({ apiKey: { available: false, remembered: false }, probe: { classification: 'tool_calling' } });
    });

    it('keeps a healthy key in memory when the user unchecks remember', async () => {
      const saved = { ...configureValues(), baseUrl: fixture.baseUrl + '/requires-auth' };
      const first = make();
      expect(await first.call('a9.provider.configure', saved)).toMatchObject({ ok: true, keyRemembered: true });
      await first.registry.shutdown();
      const client = await reopen();
      const { apiKey: _omitted, ...values } = saved;
      fixture.authorizations.length = 0;
      expect(await client.call('a9.provider.configure', { ...values, rememberApiKey: false }, scoped ? client.scope() : undefined))
        .toMatchObject({ ok: true, keyRemembered: false, probe: { classification: 'tool_calling' } });
      expect(fixture.authorizations.map(value => value === `Bearer ${API_KEY}`)).toEqual([true]);
      expect(await projectProvider(client)).toMatchObject({ apiKey: { available: true, remembered: false, source: 'memory' } });
    });

    it.each(['header', 'proxy-auth', 'chat-only'])('repairs a %s credential without entering an API key', async kind => {
      const proxy = { host: '127.0.0.1', port: Number(new URL(proxyFixture.baseUrl).port), ...PROXY_LOGIN };
      const chatOnly = kind === 'chat-only';
      const classification = chatOnly ? 'chat_only' : 'tool_calling';
      const replacement = kind === 'proxy-auth' ? { proxy } : { customHeaders: { 'X-Tenant': TENANT_HEADER } };
      const saved = { ...configureValues(), baseUrl: `${fixture.baseUrl}/requires-${chatOnly ? 'header' : kind}`, ...replacement, apiKey: '' };
      const client = await cold(saved);
      expect((await projectProvider(client)).diagnostics.code).toBe('A9_PROVIDER_CREDENTIAL_BINDING_FAILED');
      const { apiKey: _omitted, ...values } = saved;
      expect(await client.call('a9.provider.configure', { ...values, ...(chatOnly ? { model: 'chat-only' } : {}) }, scoped ? client.scope() : undefined))
        .toMatchObject({ ok: true, keyRemembered: true, probe: { classification } });
      await client.registry.shutdown();
      const restored = await projectProvider(await reopen());
      expect(restored).toMatchObject({ apiKey: { available: false, remembered: true, source: 'dpapi' }, probe: { classification } });
      expect(restored.diagnostics).toBeUndefined();
    });
  });

  it.each([false, true])('R1 credential recovery: invalidates saved probe after a binding mismatch (scoped=%s)', async scoped => {
    const first = make();
    const saved = { ...configureValues(), baseUrl: fixture.baseUrl + '/requires-auth' };
    expect(await first.call('a9.provider.configure', saved)).toMatchObject({ probe: { classification: 'tool_calling' } });
    await first.registry.shutdown();
    const { createProviderVaults } = require('../../product/a9-provider-settings');
    const vault = createProviderVaults({ dataRoot, safeStorage: fakeSafeStorage(), vaultPlatform: 'win32' }).apiKeyVault;
    vault.saveApiKey(SECOND_KEY);
    const cold = make();
    if (scoped) expect(await cold.call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
    const scope = scoped ? cold.scope() : undefined;
    const readProvider = async () => {
      const response = await cold.call('a9.snapshot.get', {}, scope);
      return (scoped ? response.snapshot : response).provider;
    };
    const broken = await readProvider();
    expect(broken).toMatchObject({
      configured: true, baseUrl: saved.baseUrl, model: saved.model,
      apiKey: { available: false, remembered: true },
      diagnostics: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED' },
      probe: { classification: 'unavailable' },
    });
    expect(JSON.stringify(broken)).not.toContain(SECOND_KEY);
    expect(await cold.call('a9.provider.probe', {}, scope)).toMatchObject({
      ok: false, error: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED' },
    });
    const { apiKey: _missing, ...blankSave } = saved;
    expect(await cold.call('a9.provider.configure', blankSave, scope)).toMatchObject({
      ok: false, error: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED' },
    });
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`]);
    expect(vault.loadApiKey()).toBe(SECOND_KEY);

    expect(await cold.call('a9.provider.configure', saved, scope)).toMatchObject({ probe: { classification: 'tool_calling' } });
    expect(await cold.call('a9.provider.probe', {}, scope)).toMatchObject({ ok: true, probe: { hasToolCalling: true } });
    const repaired = await readProvider();
    expect(repaired).toMatchObject({ apiKey: { available: true, remembered: true }, probe: { classification: 'tool_calling' } });
    expect(repaired).not.toHaveProperty('diagnostics');
    await cold.registry.shutdown();
    expect((await make().call('a9.snapshot.get')).provider).toMatchObject({
      apiKey: { available: true, remembered: true }, probe: { classification: 'tool_calling' },
    });
    expect(fixture.authorizations).toEqual(Array(3).fill(`Bearer ${API_KEY}`));
  });

  it('R1 credential recovery: a saved keyless endpoint stays ready after restart', async () => {
    const first = make();
    expect(await first.call('a9.provider.configure', { baseUrl: fixture.baseUrl, model: 'fixture-model' }))
      .toMatchObject({ ok: true, probe: { classification: 'tool_calling' } });
    await first.registry.shutdown();
    const { call } = make();
    const { provider } = await call('a9.snapshot.get');
    expect(provider).toMatchObject({ apiKey: { available: false, remembered: false }, probe: { classification: 'tool_calling' } });
    expect(provider).not.toHaveProperty('diagnostics');
    expect(await call('a9.provider.probe')).toMatchObject({ ok: true, probe: { hasToolCalling: true } });
    expect(fixture.authorizations).toEqual([undefined, undefined]);
  });

  it.each([401, 200])('R1 state handoff: an unscoped probe completing after activation reaches the active Runtime (HTTP %s)', async status => {
    const { call, scope, registry } = make();
    const initial = fixture.holdNext(status === 200 ? 401 : 200);
    const configure = call('a9.provider.configure', configureValues());
    try { await initial.started; } finally { initial.release(); }
    expect(await configure).toMatchObject({ ok: true, probe: { classification: status === 200 ? 'unavailable' : 'tool_calling' } });
    const gate = fixture.holdNext(status);
    const pending = call('a9.provider.probe');
    try {
      await gate.started;
      expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
    } finally { gate.release(); }
    expect(await pending).toMatchObject({ ok: true, probe: { ok: status === 200 } });
    const global = registry.providerSnapshot().probe;
    expect(global.classification).toBe(status === 200 ? 'tool_calling' : 'unavailable');
    expect((await call('a9.snapshot.get', {}, scope())).snapshot.provider.probe).toEqual(global);
  });

  it('R1 state handoff: an old unscoped result cannot overtake a newer scoped probe after switching workspaces', async () => {
    const { call, scope, registry } = make();
    expect(await call('a9.provider.configure', configureValues())).toMatchObject({ ok: true });
    const gate = fixture.holdNext(401);
    const old = call('a9.provider.probe');
    let newer: Promise<any> | undefined;
    try {
      await gate.started;
      expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
      const firstScope = scope();
      const another = path.join(root, '另一个 项目');
      fs.mkdirSync(path.join(another, '.git'), { recursive: true });
      const otherId = registry.open(another).workspaceId;
      expect(await call('a9.workspace.activate', { workspaceId: otherId })).toMatchObject({ ok: true });
      const latest = fixture.holdNext();
      newer = call('a9.provider.probe', {}, scope());
      try {
        await latest.started;
        gate.release();
        expect(await old).toMatchObject({ ok: false, error: { code: 'A9_PROVIDER_PROBE_STALE' } });
        expect(registry.providerSnapshot().probe.classification).toBe('tool_calling');
        expect((await call('a9.snapshot.get', {}, scope())).snapshot.provider.probe.classification).toBe('tool_calling');
        expect(registry.getById(firstScope.workspaceId).runtime.getSnapshot().provider.probe.classification).toBe('tool_calling');
      } finally { latest.release(); }
    } finally {
      gate.release();
      await Promise.all([old, newer]);
    }
    expect(await newer).toMatchObject({ ok: true, probe: { ok: true, hasToolCalling: true } });
  });

  it('R1 state handoff: discards an old global receipt during a same-model credential replacement', async () => {
    const { call, scope, registry } = make();
    expect(await call('a9.provider.configure', configureValues())).toMatchObject({ ok: true });
    const gate = fixture.holdNext(401);
    const old = call('a9.provider.probe');
    let replacement: Promise<any> | undefined;
    try {
      await gate.started;
      expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
      const next = fixture.holdNext();
      replacement = call('a9.provider.configure', { ...configureValues(), apiKey: SECOND_KEY }, scope());
      try {
        await next.started;
        gate.release();
        expect(await old).toMatchObject({ ok: false, error: { code: 'A9_PROVIDER_PROBE_STALE' } });
        expect(registry.providerSnapshot().probe.classification).toBe('tool_calling');
      } finally { next.release(); }
    } finally {
      gate.release();
      await Promise.all([old, replacement]);
    }
    expect(await replacement).toMatchObject({ ok: true, probe: { classification: 'tool_calling' } });
    expect((await call('a9.snapshot.get', {}, scope())).snapshot.provider.probe).toEqual(registry.providerSnapshot().probe);
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`, `Bearer ${API_KEY}`, `Bearer ${SECOND_KEY}`]);
  });

  it.each([false, true])('B1: a rejected JSON rename cannot send the next tenant’s key or header after restart (scoped=%s)', async scoped => {
    const first = make();
    const file = path.join(dataRoot, 'a9-provider-config.v1.json');
    const initial = { ...configureValues(), customHeaders: { 'X-Tenant': 'tenant-a-secret' } };
    expect(await first.call('a9.provider.configure', initial)).toMatchObject({ ok: true, keyRemembered: true });
    const original = fs.readFileSync(file);
    if (scoped) first.registry.activate(workspace);
    const mutableFs: typeof fs = require('fs');
    const rename = mutableFs.renameSync;
    const injected = jest.spyOn(mutableFs, 'renameSync').mockImplementation((from, to) => {
      if (to === file) throw Object.assign(new Error('fixture: config rename denied'), { code: 'EACCES' });
      rename(from, to);
    });
    try {
      const response = await first.call('a9.provider.configure', {
        ...initial, baseUrl: fixture.baseUrl + '/tenant-b', apiKey: SECOND_KEY, customHeaders: { 'X-Tenant': 'tenant-b-secret' },
      }, scoped ? first.scope() : undefined);
      expect(response).toMatchObject({ ok: false, error: { code: 'EACCES' } });
      expect(injected).toHaveBeenCalledWith(expect.any(String), file);
    } finally { injected.mockRestore(); }
    expect(fs.readFileSync(file)).toEqual(original);
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`, `Bearer ${SECOND_KEY}`]);
    expect(fixture.headers).toEqual(['tenant-a-secret', 'tenant-b-secret']);
    const live = await first.call('a9.snapshot.get', {}, scoped ? first.scope() : undefined);
    expect((scoped ? live.snapshot : live).provider.baseUrl).toBe(fixture.baseUrl);
    await first.registry.shutdown();
    fixture.authorizations.length = fixture.headers.length = 0;
    const cold = make();
    expect((await cold.call('a9.snapshot.get')).provider).toMatchObject({
      baseUrl: fixture.baseUrl, diagnostics: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED' },
    });
    expect(await cold.call('a9.provider.probe')).toMatchObject({ ok: false, error: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED' } });
    expect(fixture.authorizations).toEqual([]);
    expect(fixture.headers).toEqual([]);
    await cold.registry.shutdown();
    // 另建注册表直接打开工作区，单独覆盖 Runtime 的冷启动路径。
    const coldRuntime = make().registry.activate(workspace).runtime;
    expect(coldRuntime.getSnapshot().provider.apiKey.available).toBe(false);
    expect(coldRuntime.getSnapshot().provider.customHeaderValuesAvailable).toBe(false);
  });

  it('B1: restores original v1 credentials, binds them on save, and rejects an independently replaced API key', async () => {
    const file = path.join(dataRoot, 'a9-provider-config.v1.json');
    const { createProviderVaults } = require('../../product/a9-provider-settings');
    const vaults = createProviderVaults({ dataRoot, safeStorage: fakeSafeStorage(), vaultPlatform: 'win32' });
    vaults.apiKeyVault.saveApiKey(API_KEY);
    vaults.secretsVault.saveApiKey(JSON.stringify({ headerValues: { 'X-Tenant': 'legacy-tenant' } }));
    fs.writeFileSync(file, JSON.stringify({
      schemaVersion: 1, baseUrl: fixture.baseUrl, model: 'original', customHeaderNames: ['X-Tenant'], keyRemembered: true,
    }), 'utf8');
    const first = make();
    expect(await first.call('a9.provider.probe')).toMatchObject({ ok: true, probe: { ok: true } });
    expect(await first.call('a9.provider.configure', { baseUrl: fixture.baseUrl, model: 'next' }))
      .toMatchObject({ ok: true, keyRemembered: true });
    await first.registry.shutdown();
    expect(await make().call('a9.provider.probe')).toMatchObject({ ok: true, probe: { ok: true } });
    vaults.apiKeyVault.saveApiKey(SECOND_KEY);
    const mixed = make();
    expect(await mixed.call('a9.provider.probe')).toMatchObject({ ok: false, error: { code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED' } });
    expect(fixture.authorizations).toEqual(Array(3).fill(`Bearer ${API_KEY}`));
    expect(fixture.headers).toEqual(Array(3).fill('legacy-tenant'));
  });

  it('B2: a delayed unscoped tool probe cannot reclassify the chat-only model after close and reopen', async () => {
    const { call, scope, registry } = make();
    expect(await call('a9.provider.configure', configureValues())).toMatchObject({ probe: { classification: 'tool_calling' } });
    const gate = fixture.holdNext();
    const old = call('a9.provider.probe');
    try {
      await gate.started;
      expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
      expect(await call('a9.provider.configure', { ...configureValues(), model: 'chat-only' }, scope()))
        .toMatchObject({ ok: true, probe: { classification: 'chat_only' } });
    } finally { gate.release(); }
    const reply = await old;
    const expected = { model: 'chat-only', probe: { classification: 'chat_only' } };
    expect(await call('a9.workspace.close', { workspaceId: scope().workspaceId, confirmed: true })).toMatchObject({ ok: true });
    const closed = (await call('a9.snapshot.get')).provider;
    expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
    expect(registry.getActive().runtime.getSnapshot().provider).toMatchObject(expected);
    expect(closed).toMatchObject(expected);
    expect(reply).toMatchObject({ ok: false, error: { code: 'A9_PROVIDER_PROBE_STALE' } });
  });

  it.each([false, true])('B3: invalid CA is rejected before changing the saved endpoint or credentials (scoped=%s)', async scoped => {
    const { registry, call, scope } = make();
    expect(await call('a9.provider.configure', configureValues())).toMatchObject({ ok: true });
    if (scoped) registry.activate(workspace);
    const configFile = path.join(dataRoot, 'a9-provider-config.v1.json');
    const before = fs.readFileSync(configFile);
    const invalid = await call('a9.provider.configure', {
      ...configureValues(), baseUrl: 'https://127.0.0.1:9', caBundle: path.join(root, '缺失 CA.pem'), apiKey: SECOND_KEY,
    }, scoped ? scope() : undefined);
    expect(invalid).toMatchObject({ ok: false, error: { code: '103' } });
    expect(fs.readFileSync(configFile)).toEqual(before);
    if (!scoped) expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
    expect(registry.getActive().runtime.getSnapshot().provider).toMatchObject({ baseUrl: fixture.baseUrl, probe: { classification: 'tool_calling' } });
    fixture.authorizations.length = 0;
    expect(await call('a9.provider.probe', {}, scope())).toMatchObject({ ok: true, probe: { ok: true } });
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`]);
  });

  it('B3: a missing saved CA keeps TLS blocked but permits workspace activation and repair', async () => {
    const first = make();
    const caBundle = path.join(root, '测试 CA.pem');
    fs.writeFileSync(caBundle, rootCertificates[0], 'utf8');
    expect(await first.call('a9.provider.configure', { ...configureValues(), caBundle }))
      .toMatchObject({ ok: true, probe: { classification: 'tool_calling' } });
    await first.registry.shutdown();
    fs.unlinkSync(caBundle);
    const { registry, call, scope } = make();
    fixture.authorizations.length = 0;
    expect((await call('a9.snapshot.get')).provider).toMatchObject({
      caBundle, diagnostics: { code: '103', detail: expect.stringMatching(/CA/) }, probe: { classification: 'unavailable' },
    });
    expect(await call('a9.provider.probe')).toMatchObject({ ok: false, error: { code: '103' } });
    expect(await call('a9.workspace.activate', { chooseDirectory: true })).toMatchObject({ ok: true });
    const provider = registry.getActive().runtime.getSnapshot().provider;
    expect(provider).toMatchObject({ caBundle, diagnostics: { code: '103', detail: expect.stringMatching(/CA/) }, probe: { classification: 'unavailable' } });
    expect(await call('a9.provider.probe', {}, scope())).toMatchObject({ ok: false, error: { code: '103' } });
    expect(fixture.authorizations).toEqual([]);
    expect(await call('a9.provider.configure', { baseUrl: fixture.baseUrl, model: 'fixture-model', caBundle: null }, scope()))
      .toMatchObject({ ok: true, probe: { classification: 'tool_calling' } });
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`]);
  });

  it('configures and probes without a workspace, persisting only the global config and encrypted key', async () => {
    const { registry, call } = make();

    const configured = await call('a9.provider.configure', configureValues());
    expect(configured).toMatchObject({ ok: true, baseUrl: fixture.baseUrl, model: 'fixture-model', keyRemembered: true });
    expect(configured.probe.classification).not.toBe('unavailable');
    expect(JSON.stringify(configured)).not.toContain(API_KEY);
    expect(fixture.authorizations).toContain(`Bearer ${API_KEY}`);

    const probed = await call('a9.provider.probe', {});
    expect(probed).toMatchObject({ ok: true, probe: { ok: true, hasToolCalling: true } });
    expect(JSON.stringify(probed)).not.toContain(API_KEY);

    // 没有假工作区、没有状态库、没有默认目录；文档目录与已有工作区保持原样。
    expect(registry.size).toBe(0);
    expect(registry.getActive()).toBeNull();
    expect(fs.existsSync(path.join(dataRoot, 'a9-state.db'))).toBe(false);
    expect(fs.readdirSync(documents)).toEqual([]);
    expect(fs.readdirSync(workspace).sort()).toEqual(['.git', 'note.txt']);
    expect(databases).toHaveLength(0);

    const doc = JSON.parse(fs.readFileSync(path.join(dataRoot, 'a9-provider-config.v1.json'), 'utf8'));
    expect(doc).toMatchObject({ schemaVersion: 1, baseUrl: fixture.baseUrl, model: 'fixture-model', keyRemembered: true });
    const files = listAllFiles(dataRoot);
    expect(files.some(file => path.relative(dataRoot, file).split(path.sep)[0] === 'a9-vault-apikey')).toBe(true);
    for (const file of files) expect(fs.readFileSync(file).toString('utf8')).not.toContain(API_KEY);
    const vaultRecord = JSON.parse(fs.readFileSync(files.find(file => path.relative(dataRoot, file).split(path.sep)[0] === 'a9-vault-apikey')!, 'utf8'));
    expect(fakeSafeStorage().decryptString(Buffer.from(vaultRecord.ciphertext, 'base64'))).toBe(API_KEY);

    const snapshot = await call('a9.snapshot.get', {});
    expect(snapshot.ok).toBe(false);
    expect(snapshot.error.code).toBe('A9_WORKSPACE_REQUIRED');
    expect(snapshot.provider).toMatchObject({
      configured: true, baseUrl: fixture.baseUrl, model: 'fixture-model',
      apiKey: { remembered: true, available: true, source: 'dpapi' },
      probe: { classification: configured.probe.classification },
    });
    expect(JSON.stringify(snapshot)).not.toContain(API_KEY);
  });

  it('restores the saved global settings after restart without opening a workspace', async () => {
    const first = make();
    expect((await first.call('a9.provider.configure', configureValues())).ok).toBe(true);
    await first.registry.shutdown();

    const second = make();
    const snapshot = await second.call('a9.snapshot.get', {});
    expect(snapshot.error.code).toBe('A9_WORKSPACE_REQUIRED');
    expect(snapshot.provider).toMatchObject({ configured: true, model: 'fixture-model', apiKey: { remembered: true, available: true } });
    fixture.authorizations.length = 0;
    expect(await second.call('a9.provider.probe', {})).toMatchObject({ ok: true, probe: { ok: true } });
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`]);
    expect(fs.existsSync(path.join(dataRoot, 'a9-state.db'))).toBe(false);
  });

  it('hands the saved settings and latest probe to a later workspace and to a default-directory conversation', async () => {
    const { registry, call, scope } = make();
    const configured = await call('a9.provider.configure', configureValues());
    expect(configured.ok).toBe(true);

    registry.activate(workspace);
    const opened = await call('a9.snapshot.get', {}, scope());
    expect(opened.snapshot.provider).toMatchObject({
      configured: true, baseUrl: fixture.baseUrl, model: 'fixture-model',
      apiKey: { remembered: true, available: true },
      probe: { classification: configured.probe.classification },
    });
    // 继承的密钥可直接用于该工作区的测试连接。
    fixture.authorizations.length = 0;
    expect(await call('a9.provider.probe', {}, scope())).toMatchObject({ ok: true, probe: { ok: true } });
    expect(fixture.authorizations).toEqual([`Bearer ${API_KEY}`]);

    const started = registry.startDefaultConversation('不选目录直接开始');
    expect(started.runtime.getSnapshot({ conversationPage: true }).provider).toMatchObject({
      configured: true, model: 'fixture-model', apiKey: { available: true },
      probe: { classification: configured.probe.classification },
    });
  });

  it('keeps the scoped path while a workspace is active and mirrors scoped changes back to the global settings', async () => {
    const { registry, call, scope } = make();
    expect((await call('a9.provider.configure', configureValues())).ok).toBe(true);
    const configFile = path.join(dataRoot, 'a9-provider-config.v1.json');
    const globalDocKeys = Object.keys(JSON.parse(fs.readFileSync(configFile, 'utf8'))).sort();
    const entry = registry.activate(workspace);

    for (const action of ['a9.provider.configure', 'a9.provider.probe']) {
      const response = await call(action, action.endsWith('configure') ? configureValues() : {});
      expect(response.ok).toBe(false);
      expect(response.error.code).toBe('A9_SCOPE_REQUIRED');
      expect(await call(action, { badField: true })).toMatchObject({ ok: false, error: { code: 'A9_SCOPE_REQUIRED' } });
    }
    const invalid = await call('a9.provider.configure', configureValues(), { workspaceId: 'not-a-workspace', conversationId: 'c' });
    expect(invalid.error.code).toBe('A9_SCOPE_INVALID');
    const stale = await call('a9.provider.probe', {}, { workspaceId: 'a'.repeat(64), conversationId: scope().conversationId });
    expect(stale.error.code).toBe('A9_SCOPE_STALE');
    const staleConversation = await call('a9.provider.probe', {}, { workspaceId: entry.workspaceId, conversationId: 'gone-conversation' });
    expect(staleConversation.error.code).toBe('A9_SCOPE_STALE');

    const scoped = await call('a9.provider.configure', { baseUrl: fixture.baseUrl, model: 'scoped-model', apiKey: SECOND_KEY, rememberApiKey: true }, scope());
    expect(scoped).toMatchObject({ ok: true, model: 'scoped-model', keyRemembered: true });
    // 全局设置宿主与工作区 Runtime 写出同一组配置字段。
    expect(Object.keys(JSON.parse(fs.readFileSync(configFile, 'utf8'))).sort()).toEqual(globalDocKeys);
    expect(await call('a9.workspace.close', { workspaceId: entry.workspaceId, confirmed: true })).toMatchObject({ ok: true });
    expect(registry.getActive()).toBeNull();

    const snapshot = await call('a9.snapshot.get', {});
    expect(snapshot.error.code).toBe('A9_WORKSPACE_REQUIRED');
    expect(snapshot.provider).toMatchObject({ configured: true, model: 'scoped-model', apiKey: { remembered: true, available: true } });
    expect(JSON.stringify(snapshot)).not.toContain(SECOND_KEY);
    fixture.authorizations.length = 0;
    expect(await call('a9.provider.probe', {})).toMatchObject({ ok: true });
    expect(fixture.authorizations).toEqual([`Bearer ${SECOND_KEY}`]);
  });

  it('does not relax any other workspace-scoped IPC guard', async () => {
    const { registry, call } = make();
    const scopedOnly: Array<[string, any]> = [
      ['a9.attachment.stage', { paths: [path.join(workspace, 'note.txt')] }],
      ['a9.attachment.choose', {}],
      ['a9.office.installSkills', {}],
      ['a9.history.search', { query: 'note' }],
      ['a9.approval.select', { approvalId: 'a', option: 'deny' }],
      ['a9.workspace.browse', { relativePath: '' }],
      ['a9.workspace.read', { relativePath: 'note.txt' }],
      ['a9.workdir.get', {}],
      ['a9.shell.configure', { kind: 'automatic' }],
    ];
    const expectRefused = async () => {
      for (const [action, payload] of scopedOnly) {
        const response = await call(action, payload);
        expect({ action, code: response.error?.code }).toEqual({ action, code: 'A9_SCOPE_REQUIRED' });
      }
    };
    await expectRefused();
    registry.activate(workspace);
    await expectRefused();
    expect(fs.readdirSync(workspace).sort()).toEqual(['.git', 'note.txt']);
  });

  it('validates unscoped Provider payloads and keeps older schema versions scoped', async () => {
    const { call } = make();
    expect((await call('a9.provider.probe', {})).error.code).toBe('A9_PROVIDER_UNCONFIGURED');
    expect((await call('a9.provider.configure', { ...configureValues(), workspaceRoot: 'x' })).error.code).toBe('A9_PAYLOAD_INVALID');
    expect((await call('a9.provider.configure', { quickSwitch: true, baseUrl: fixture.baseUrl, model: 'm', apiKey: API_KEY })).error.code).toBe('A9_PAYLOAD_INVALID');
    expect((await call('a9.provider.probe', { force: true })).error.code).toBe('A9_PAYLOAD_INVALID');
    for (const version of [7, 8]) {
      const response = await call('a9.provider.configure', configureValues(), undefined, version);
      expect(response.error.code).toBe('A9_SCOPE_REQUIRED');
    }
    expect(fs.existsSync(path.join(dataRoot, 'a9-provider-config.v1.json'))).toBe(false);
    expect(fixture.authorizations).toEqual([]);
  });
});

describe('ADR-0414: preload sends Provider settings as v9 without a scope', () => {
  it('uses schema v9 for unscoped configure and probe', async () => {
    jest.resetModules();
    const invoke = jest.fn(async () => ({ ok: true }));
    let exposed: Record<string, any> | undefined;
    jest.doMock('electron', () => ({
      contextBridge: { exposeInMainWorld: (_name: string, value: Record<string, any>) => { exposed = value; } },
      ipcRenderer: { invoke, on: jest.fn(), removeListener: jest.fn(), send: jest.fn() },
    }), { virtual: true });
    const originalArgv = process.argv;
    process.argv = ['electron', 'main.js'];
    try { require('../../product/preload'); }
    finally { process.argv = originalArgv; }
    const values = { baseUrl: 'https://example.test/v1', model: 'm' };
    await exposed!.a9.configureProvider(values);
    await exposed!.a9.probeProvider();
    expect(invoke).toHaveBeenCalledWith('product:a9-request', { schemaVersion: 9, action: 'a9.provider.configure', payload: values });
    expect(invoke).toHaveBeenCalledWith('product:a9-request', { schemaVersion: 9, action: 'a9.provider.probe', payload: {} });
    jest.dontMock('electron');
  });
});
