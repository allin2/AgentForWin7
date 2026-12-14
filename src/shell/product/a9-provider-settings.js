'use strict';

/**
 * ADR-0414：全应用模型（Provider）设置。
 *
 * 1. 与工作区无关的 Provider 规则（输入校验、已保存配置的读写格式、DPAPI 保险库、已知秘密脱敏、
 *    网关参数、能力探测分类、快照投影）集中在本模块，由工作区 Runtime 与全局设置宿主共用，
 *    同一份 `a9-provider-config.v1.json` 与 `a9-vault-*` 只有一套解释。
 * 2. `createA9ProviderSettingsHost` 是没有活动工作区时的全局设置宿主：只读写数据根下的
 *    Provider 配置与保险库，不打开状态库、不创建或改动任何工作区目录。它与 Runtime 使用同一
 *    `shareProviderState` / `acceptProviderState` 交接格式，之后打开的工作区沿用它的状态。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createDpapiCredentialVault } = require('./credential-vault');
const { describeModelFailure } = require('./a9-runtime-model-failure');
const { validateProviderBaseUrl, redactUrlUserinfo, percentEquivalentRegex } = require('./a9-runtime-redaction');
const { resolveProductSibling } = require('./a9-package-runtime');

const PROVIDER_CONFIG_SCHEMA_VERSION = 1;
const PROVIDER_CONFIG_FILE = 'a9-provider-config.v1.json';
const DEFAULT_CONTEXT_BUDGET_CHARS = 400_000;
const DEFAULT_COMPOSER_MAX_CHARS = 128_000;
// B2/B3：模型上下文窗口（Token）与 Provider 总/空闲超时均为可选 Provider 设置；缺省沿用内置默认。
const CONTEXT_WINDOW_TOKENS_MIN = 8_000;
const CONTEXT_WINDOW_TOKENS_MAX = 2_000_000;
const validContextWindowTokens = (value) => Number.isSafeInteger(value)
  && value >= CONTEXT_WINDOW_TOKENS_MIN && value <= CONTEXT_WINDOW_TOKENS_MAX;

function loadGatewayModule() {
  const candidate = resolveProductSibling('gateway/dist');
  if (!candidate) throw new Error('MODULE_NOT_FOUND:gateway/dist');
  // eslint-disable-next-line global-require
  return require(candidate);
}

function providerTimeoutRangeText(gateway) {
  return `${gateway.PROVIDER_TIMEOUT_MIN_MS / 1000}～${gateway.PROVIDER_TIMEOUT_MAX_MS / 1000} 秒`;
}

function hasSecretMaterial(secrets) {
  return Boolean(secrets) && (
    Boolean(secrets.proxyPassword) ||
    Boolean(secrets.headerValues && Object.keys(secrets.headerValues).length > 0)
  );
}

/** 当前持有的秘密值（API Key、代理密码、Header 值）；与已知秘密一起参与脱敏。 */
function currentSecretValues(memoryApiKey, memorySecrets) {
  return [memoryApiKey, memorySecrets && memorySecrets.proxyPassword,
    ...(memorySecrets && memorySecrets.headerValues ? Object.values(memorySecrets.headerValues) : [])];
}

/**
 * 已知秘密脱敏（拆分自 a9-agent-runtime.js）。只在内存保留本进程见过的旧值，用于切换后继续脱敏；
 * `currentValues` 返回当前持有的秘密。
 */
function createProviderSecretRedactor(options) {
  const currentValues = options && typeof options.currentValues === 'function' ? options.currentValues : () => [];
  const knownSecrets = new Set();  // 仅内存；保留本进程见过的旧值用于切换后继续脱敏。
  let generation = 0;
  // A9-38：代理 Basic 认证发送 base64(用户名:密码)，其编码不含密码单值的任何编码变体。
  // 仅内存保留本进程见过的组合，与 knownSecrets 同生命周期；不写盘。
  const knownBasicCredentials = new Set();

  function rememberSecret(value) {
    if (typeof value === 'string' && value.length > 0 && !knownSecrets.has(value)) {
      knownSecrets.add(value);
      generation += 1;
    }
  }

  function rememberBasicCredential(username, password) {
    if (typeof username === 'string' && username.length > 0 && typeof password === 'string' && password.length > 0) {
      const composite = `${username}:${password}`;
      if (!knownBasicCredentials.has(composite)) {
        knownBasicCredentials.add(composite);
        generation += 1;
      }
    }
  }

  function knownSecretValues() {
    return Array.from(new Set([...currentValues(), ...knownSecrets]));
  }

  // Composites first: a single value's encoding must not split a longer composite match.
  function knownSecretMaterial() {
    return [...knownBasicCredentials, ...knownSecretValues()];
  }

  // 网关以 btoa 生成代理头：组合含 U+0080～U+00FF 且无更高码位时，头部是 Latin-1 字节的 base64。
  function latin1CompositeBase64(composite) {
    if (!/[\u0080-ÿ]/.test(composite) || /[^\u0000-ÿ]/.test(composite)) return null;
    return Buffer.from(composite, 'latin1').toString('base64');
  }

  // Shell 环境覆盖与 Runner 只按 UTF-8 计算编码，Latin-1 组合以去 padding 的原文形式交给它们匹配。
  function environmentSensitiveValues() {
    const values = [...knownBasicCredentials, ...knownSecrets];
    for (const composite of knownBasicCredentials) {
      const latin1 = latin1CompositeBase64(composite);
      if (latin1) {
        const unpadded = latin1.replace(/=+$/g, '');
        values.push(unpadded, unpadded.replace(/\+/g, '-').replace(/\//g, '_'));
      }
    }
    return values;
  }

  function redactKnownSecrets(text) {
    let out = String(text);
    const secrets = knownSecretMaterial();
    for (const secret of secrets) {
      if (typeof secret !== 'string' || secret.length === 0) continue;
      const base64Forms = [Buffer.from(secret, 'utf8').toString('base64')];
      const latin1 = knownBasicCredentials.has(secret) ? latin1CompositeBase64(secret) : null;
      if (latin1) base64Forms.push(latin1);
      const percent = encodeURIComponent(secret);
      const baseEncodings = base64Forms.flatMap((base64) => {
        const base64url = base64.replace(/\+/g, '-').replace(/\//g, '_');
        return [base64, base64.replace(/=+$/g, ''), base64url, base64url.replace(/=+$/g, '')];
      });
      const encodedBaseVariants = baseEncodings.flatMap((value) => {
        const encoded = encodeURIComponent(value);
        return [encoded, encoded.toLowerCase(), encoded.toUpperCase(), encoded.replace(/%20/gi, '+')];
      });
      const variants = [secret, ...baseEncodings, percent, percent.toLowerCase(), percent.toUpperCase(),
        percent.replace(/%20/gi, '+'), percent.toLowerCase().replace(/%20/g, '+'),
        percent.toUpperCase().replace(/%20/g, '+'), ...encodedBaseVariants];
      for (const variant of variants) {
        if (variant && variant !== '***redacted***') out = out.split(variant).join('***redacted***');
      }
      // Percent-escape hex digits are case-insensitive and form encoding may
      // spell spaces as '+'. Match those equivalent encodings without making
      // the unescaped secret itself case-insensitive.
      for (const source of [secret, ...baseEncodings]) {
        try { out = out.replace(percentEquivalentRegex(source), '***redacted***'); } catch (_err) { /* exact variants already applied */ }
      }
    }
    return out;
  }

  function redactSecrets(text) {
    let out = redactKnownSecrets(text);
    out = redactUrlUserinfo(out);
    // A9-38：Basic、NTLM 等单令牌方案连同凭据整体替换；方案名按 RFC 7235 token（首字符同为 tchar），
    // 方案名后只跨空格/制表符，不吞下一行。
    out = out.replace(/(authorization\s*[:=]\s*)(?:bearer\s+|[a-z0-9!#$%&'*+.^_`|~-]+[ \t]+(?=[^\s,;]))?[^\s,;]+/gi, '$1***redacted***');
    return out;
  }

  function decodedTexts(value) {
    const decoded = [value.toString('utf8'), value.toString('utf16le')];
    try { decoded.push(new TextDecoder('gbk', { fatal: true }).decode(value)); } catch (_err) { /* binary/unsupported */ }
    return decoded;
  }

  // Checkpoints preserve original bytes. Projection heuristics also redact code
  // variables and documentation examples, so only known credential values can
  // prove a secret here. Keep the conservative heuristics on logs/projections.
  function containsKnownSecretData(value) {
    if (!Buffer.isBuffer(value)) {
      const text = String(value);
      return redactKnownSecrets(text) !== text;
    }
    return decodedTexts(value).some((text) => redactKnownSecrets(text) !== text);
  }

  // Project instructions are sent to the Provider, so retain the conservative
  // pre-A9-37 gate, including decoding and unregistered credential heuristics.
  function containsSensitiveData(value) {
    if (!Buffer.isBuffer(value)) {
      const text = String(value);
      return redactSecrets(text) !== text;
    }
    return decodedTexts(value).some((text) => redactSecrets(text) !== text);
  }

  return {
    rememberSecret,
    rememberBasicCredential,
    knownSecretMaterial,
    environmentSensitiveValues,
    redactKnownSecrets,
    redactSecrets,
    containsKnownSecretData,
    containsSensitiveData,
    generation: () => generation,
    /** 外部替换了 Provider 状态：令依赖旧秘密集合的异步结果失效。 */
    invalidate() { generation += 1; },
    exportKnown: () => ({ knownSecrets: Array.from(knownSecrets), knownBasicCredentials: Array.from(knownBasicCredentials) }),
    importKnown(value) {
      (value && value.knownSecrets || []).forEach(secret => knownSecrets.add(secret));
      (value && value.knownBasicCredentials || []).forEach(secret => knownBasicCredentials.add(secret));
    },
  };
}

// ----- DPAPI 保险库（DPAPI 不可用时降级为仅内存：vault 构造抛错 → 返回 null，不另造明文凭据文件） -----
function createProviderVault(dataRoot, slot, safeStorage, platform) {
  try {
    return createDpapiCredentialVault({
      safeStorage,
      // vaultPlatform 仅供开发/测试用 fake safeStorage 验证 DPAPI 合同；
      // 生产路径保持 process.platform（真实 DPAPI 仅 Windows）。
      platform: platform || process.platform,
      userDataPath: path.join(dataRoot, slot),
    });
  } catch (_err) {
    return null;
  }
}

function createProviderVaults(options) {
  return {
    apiKeyVault: createProviderVault(options.dataRoot, 'a9-vault-apikey', options.safeStorage, options.vaultPlatform),
    secretsVault: createProviderVault(options.dataRoot, 'a9-vault-secrets', options.safeStorage, options.vaultPlatform),
  };
}

// 绑定值只存入 DPAPI 加密的 Header/代理槽。API Key 槽沿用原始密钥格式。
// 同一提交的端点、代理或任一凭据被替换时，整组秘密均不得附加到请求。
function credentialBinding(providerConfig, apiKey, secrets) {
  const { credentialCommitId, baseUrl, proxy, customHeaderNames } = providerConfig;
  return crypto.createHash('sha256').update(JSON.stringify([
    credentialCommitId, baseUrl, proxy || null, customHeaderNames, apiKey || null,
    secrets?.headerValues || {}, secrets?.proxyPassword || null,
  ]), 'utf8').digest('hex');
}

function loadPersistedProviderSecrets(vaults, providerConfig, previousDiagnostics = null) {
  const empty = { apiKey: null, secrets: null, diagnostics: previousDiagnostics };
  if (!providerConfig.keyRemembered) return empty;
  const { apiKeyVault, secretsVault } = vaults;
  try {
    const apiKey = apiKeyVault?.getStatus().saved ? apiKeyVault.loadApiKey() : null;
    const secrets = secretsVault?.getStatus().saved ? JSON.parse(secretsVault.loadApiKey()) : null;
    // 升级前的 v1 配置和旧保险库都没有绑定。新旧混用（含首次升级时提交中断）一律拒绝。
    if (providerConfig.credentialCommitId !== undefined || secrets?.credentialBinding !== undefined) {
      if (typeof providerConfig.credentialCommitId !== 'string' || !/^[a-f0-9]{32}$/.test(providerConfig.credentialCommitId)
        || secrets?.credentialBinding !== credentialBinding(providerConfig, apiKey, secrets)) {
        return { ...empty, diagnostics: {
          code: 'A9_PROVIDER_CREDENTIAL_BINDING_FAILED',
          detail: '模型设置与已保存的凭据不匹配。请核对地址，重新输入密钥和请求头后保存。',
        } };
      }
    }
    return { apiKey, secrets, diagnostics: previousDiagnostics };
  } catch (error) {
    // JSON 解析异常可能带有解密后的原文。
    return { ...empty, diagnostics: {
      code: error.code || 'A9_PROVIDER_SECRET_LOAD_FAILED', detail: '无法恢复已保存的模型凭据，请重新输入后保存。',
    } };
  }
}

function credentialRecoveryDiagnostic({ providerConfig, memoryApiKey, memorySecrets, providerDiagnostics }) {
  if (!providerConfig.keyRemembered || memoryApiKey || hasSecretMaterial(memorySecrets)) return null;
  return providerDiagnostics || {
    code: 'A9_PROVIDER_KEY_NOT_RESTORED',
    detail: '无法恢复已保存的模型凭据，请重新输入后保存。',
  };
}

/** 先写含绑定的秘密槽，再写 API Key。中断时，旧版配置也不能读到未绑定的新 Key。 */
function saveProviderSecrets(vaults, next) {
  const { providerConfig, memoryApiKey, memorySecrets } = next;
  const memory = { apiKeySource: memoryApiKey || hasSecretMaterial(memorySecrets) ? 'memory' : 'none', diagnostics: null };
  if (!providerConfig.credentialCommitId) return memory;
  const { apiKeyVault, secretsVault } = vaults;
  if (!secretsVault || (memoryApiKey && !apiKeyVault)) {
    return { ...memory, diagnostics: { code: 'A9_PROVIDER_DPAPI_UNAVAILABLE', detail: '当前环境无 DPAPI，凭据仅保存在进程内存。' } };
  }
  const boundSecrets = { ...memorySecrets, credentialBinding: credentialBinding(providerConfig, memoryApiKey, memorySecrets) };
  try {
    secretsVault.saveApiKey(JSON.stringify(boundSecrets));
    if (memoryApiKey) apiKeyVault.saveApiKey(memoryApiKey);
  } catch (error) {
    return { ...memory, diagnostics: { code: error.code || 'A9_PROVIDER_SECRET_SAVE_FAILED', detail: '凭据保存失败，仅保存在进程内存。' } };
  }
  const failure = persistedSecretsReadFailure(vaults, memoryApiKey, boundSecrets);
  if (failure) return { ...memory, diagnostics: { code: 'A9_PROVIDER_SECRET_VERIFY_FAILED', detail: failure } };
  return { apiKeySource: 'dpapi', diagnostics: null };
}

/**
 * 清除 DPAPI 保存的凭据（API Key 与 Header/代理秘密两个保险库）。两个保险库都会尝试清除；
 * 任一失败则抛出 A9_PROVIDER_CREDENTIAL_CLEAR_FAILED（`error.providerDiagnostics` 为脱敏诊断），
 * 绝不静默吞掉（H-P2-18）。
 */
function clearStoredProviderCredentials(vaults, reason, redactSecrets) {
  const failures = [];
  for (const [name, vault] of [['apiKey', vaults.apiKeyVault], ['secrets', vaults.secretsVault]]) {
    if (!vault) continue;
    try {
      vault.clearApiKey();
    } catch (err) {
      failures.push({
        vault: name,
        code: err && err.code ? String(err.code) : 'UNKNOWN',
        detail: redactSecrets(String(err && err.message ? err.message : err)).slice(0, 200),
      });
    }
  }
  if (failures.length === 0) return;
  const summary = failures.map((item) => `${item.vault}:${item.code}`).join(', ');
  const error = new Error(`A9_PROVIDER_CREDENTIAL_CLEAR_FAILED: 无法清除已保存的凭据（${summary}）；配置未应用。`);
  error.code = 'A9_PROVIDER_CREDENTIAL_CLEAR_FAILED';
  error.diagnostics = failures;
  error.providerDiagnostics = {
    code: 'A9_PROVIDER_CREDENTIAL_CLEAR_FAILED',
    detail: `${reason}；清除失败：${summary}。已保存的凭据可能仍在磁盘上，请关闭占用凭据文件的程序后重试。`,
  };
  throw error;
}

/** F4：验证 DPAPI 秘密已持久化且当前可读取（不返回明文）。返回 null 表示可读，否则返回失败说明。 */
function persistedSecretsReadFailure(vaults, apiKey, secrets) {
  try {
    if (vaults.apiKeyVault && apiKey && vaults.apiKeyVault.loadApiKey() !== apiKey) return '内容不一致';
    if (vaults.secretsVault && secrets) {
      // Read and parse separately: never copy exception messages or secret bytes.
      const text = vaults.secretsVault.loadApiKey();
      let loaded;
      try { loaded = JSON.parse(text); }
      catch (_error) { return '内容不是合法 JSON'; }
      if (JSON.stringify(loaded) !== JSON.stringify(secrets)) return '内容不一致';
    }
    return null;
  } catch (_error) { return '读取失败'; }
}

// ----- 已保存的非秘密配置 -----
function normalizeQuickModels(model, choices) {
  if (choices === undefined) return undefined;
  if (!Array.isArray(choices) || choices.length > 8 ||
    choices.some(value => typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value))) {
    throw Object.assign(new Error('A9_PROVIDER_QUICK_MODELS_INVALID: 填写最多 8 个有效的模型 ID。'), { code: 'A9_PROVIDER_QUICK_MODELS_INVALID' });
  }
  const result = Array.from(new Set([model.trim(), ...choices.map(value => value.trim())]));
  if (result.length > 8 || result.some(value => value.length > 256 || /[\x00-\x1f\x7f]/.test(value))) {
    throw Object.assign(new Error('A9_PROVIDER_QUICK_MODELS_INVALID: 填写最多 8 个有效的模型 ID。'), { code: 'A9_PROVIDER_QUICK_MODELS_INVALID' });
  }
  return result;
}

/**
 * 读取并校验已保存的 Provider 非秘密配置。返回 `{ doc, diagnostics, contextBudgetDiagnostics }`；
 * 无效时 `doc` 为 null 并给出脱敏诊断（fail-closed，不删除证据）。
 * `fileSystem` 默认为 Node `fs`；Runtime 传入自己的 `fs`，使在 VM 中替换文件系统的测试夹具继续生效。
 */
function readProviderConfigDocument(filePath, gateway, redactSecrets, fileSystem = fs) {
  let diagnostics = null;
  let contextBudgetDiagnostics = null;
  try {
    if (!fileSystem.existsSync(filePath)) return { doc: null, diagnostics, contextBudgetDiagnostics };
    const doc = JSON.parse(fileSystem.readFileSync(filePath, 'utf8'));
    if (!doc || doc.schemaVersion !== PROVIDER_CONFIG_SCHEMA_VERSION) {
      diagnostics = { code: 'A9_PROVIDER_CONFIG_SCHEMA_MISMATCH', detail: `schemaVersion=${doc && doc.schemaVersion}` };
      return { doc: null, diagnostics, contextBudgetDiagnostics };
    }
    if (doc.allowInsecureTLS === true) {
      const error = new Error('A9_PROVIDER_INSECURE_TLS_FORBIDDEN: TLS certificate verification cannot be disabled');
      error.code = 'A9_PROVIDER_INSECURE_TLS_FORBIDDEN';
      throw error;
    }
    doc.baseUrl = validateProviderBaseUrl(doc.baseUrl);
    if (doc.imageInputEnabled !== undefined && typeof doc.imageInputEnabled !== 'boolean') {
      throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: imageInputEnabled'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    }
    if (typeof doc.model !== 'string' || doc.model.trim().length === 0 ||
        !Array.isArray(doc.customHeaderNames || []) ||
        (doc.customHeaderNames || []).some((name) => typeof name !== 'string' || !name.trim() || /[\r\n]/.test(name)) ||
        (doc.caBundle !== undefined && typeof doc.caBundle !== 'string')) {
      throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: 已保存的 Provider 非秘密字段无效'), {
        code: 'A9_PROVIDER_CONFIG_INVALID',
      });
    }
    doc.quickModels = normalizeQuickModels(doc.model, doc.quickModels);
    if (doc.proxy !== undefined) {
      const proxy = doc.proxy;
      if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy) ||
          typeof proxy.host !== 'string' || !proxy.host.trim() ||
          !Number.isSafeInteger(Number(proxy.port)) || Number(proxy.port) < 1 || Number(proxy.port) > 65535 ||
          (proxy.protocol !== undefined && typeof proxy.protocol !== 'string') ||
          (proxy.username !== undefined && typeof proxy.username !== 'string')) {
        throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: 已保存的 proxy 非秘密字段无效'), {
          code: 'A9_PROVIDER_CONFIG_INVALID',
        });
      }
      // Never carry unknown persisted keys (for example a plaintext password)
      // into Provider state or the Renderer snapshot.
      doc.proxy = {
        host: proxy.host.trim(),
        port: Number(proxy.port),
        ...(proxy.protocol ? { protocol: proxy.protocol } : {}),
        ...(proxy.username !== undefined ? { username: proxy.username } : {}),
      };
    }
    if (doc.contextBudgetChars !== undefined && (!Number.isSafeInteger(doc.contextBudgetChars)
      || doc.contextBudgetChars < 16_000 || doc.contextBudgetChars > 1_000_000)) {
      contextBudgetDiagnostics = { code: 'A9_CONTEXT_BUDGET_INVALID', detail: `已保存的上下文预算无效，使用默认 ${DEFAULT_CONTEXT_BUDGET_CHARS} 字符` };
      doc.contextBudgetChars = DEFAULT_CONTEXT_BUDGET_CHARS;
    }
    if (doc.composerMaxChars !== undefined && (!Number.isSafeInteger(doc.composerMaxChars)
      || doc.composerMaxChars < 1_000 || doc.composerMaxChars > 1_000_000)) doc.composerMaxChars = DEFAULT_COMPOSER_MAX_CHARS;
    // 已保存的可选设置无效时回到内置默认并留下诊断，不阻止启动（它们不影响凭据或 endpoint 边界）。
    for (const [key, valid, label] of [
      ['contextWindowTokens', validContextWindowTokens, `${CONTEXT_WINDOW_TOKENS_MIN}～${CONTEXT_WINDOW_TOKENS_MAX} Token`],
      ['requestTimeoutMs', gateway.isValidProviderTimeoutMs, providerTimeoutRangeText(gateway)],
      ['idleTimeoutMs', gateway.isValidProviderTimeoutMs, providerTimeoutRangeText(gateway)],
    ]) {
      if (doc[key] !== undefined && !valid(doc[key])) {
        diagnostics = diagnostics || {
          code: 'A9_PROVIDER_SETTING_INVALID', detail: `已保存的 ${key} 无效（应为 ${label}），已使用默认值`,
        };
        delete doc[key];
      }
    }
    if (doc.thinkingEnabled !== undefined && typeof doc.thinkingEnabled !== 'boolean') throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: thinkingEnabled'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    if (doc.reasoningEffort !== undefined && !['low', 'medium', 'high'].includes(doc.reasoningEffort)) throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: reasoningEffort'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    return { doc, diagnostics, contextBudgetDiagnostics };
  } catch (err) {
    return {
      doc: null,
      diagnostics: {
        code: err && err.code ? err.code : 'A9_PROVIDER_CONFIG_UNPARSABLE',
        detail: redactSecrets(err && err.message ? err.message : String(err)),
      },
      contextBudgetDiagnostics,
    };
  }
}

/** 已校验的保存文档 → 内存中的非秘密配置。 */
function providerConfigFromDocument(doc) {
  return {
    baseUrl: doc.baseUrl,
    model: doc.model,
    quickModels: doc.quickModels,
    imageInputEnabled: doc.imageInputEnabled === true,
    customHeaderNames: doc.customHeaderNames || [],
    contextBudgetChars: doc.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS,
    composerMaxChars: doc.composerMaxChars ?? DEFAULT_COMPOSER_MAX_CHARS,
    ...(doc.contextWindowTokens !== undefined ? { contextWindowTokens: doc.contextWindowTokens } : {}),
    ...(doc.requestTimeoutMs !== undefined ? { requestTimeoutMs: doc.requestTimeoutMs } : {}),
    ...(doc.idleTimeoutMs !== undefined ? { idleTimeoutMs: doc.idleTimeoutMs } : {}),
    ...(doc.thinkingEnabled !== undefined ? { thinkingEnabled: doc.thinkingEnabled } : {}),
    ...(doc.reasoningEffort ? { reasoningEffort: doc.reasoningEffort } : {}),
    ...(doc.caBundle ? { caBundle: doc.caBundle } : {}),
    ...(doc.proxy ? { proxy: doc.proxy } : {}),
    keyRemembered: doc.keyRemembered === true,
    ...(doc.credentialCommitId !== undefined ? { credentialCommitId: doc.credentialCommitId } : {}),
  };
}

/** 内存配置 → 保存文档（版本化；只含非秘密字段与已验证的 keyRemembered、探测分类）。 */
function providerConfigDocument(providerConfig, probe) {
  return {
    schemaVersion: PROVIDER_CONFIG_SCHEMA_VERSION,
    baseUrl: providerConfig.baseUrl,
    model: providerConfig.model,
    ...(providerConfig.quickModels ? { quickModels: providerConfig.quickModels } : {}),
    customHeaderNames: providerConfig.customHeaderNames,
    imageInputEnabled: providerConfig.imageInputEnabled,
    contextBudgetChars: providerConfig.contextBudgetChars,
    composerMaxChars: providerConfig.composerMaxChars,
    ...(providerConfig.contextWindowTokens !== undefined ? { contextWindowTokens: providerConfig.contextWindowTokens } : {}),
    ...(providerConfig.requestTimeoutMs !== undefined ? { requestTimeoutMs: providerConfig.requestTimeoutMs } : {}),
    ...(providerConfig.idleTimeoutMs !== undefined ? { idleTimeoutMs: providerConfig.idleTimeoutMs } : {}),
    ...(providerConfig.thinkingEnabled !== undefined ? { thinkingEnabled: providerConfig.thinkingEnabled } : {}),
    ...(providerConfig.reasoningEffort ? { reasoningEffort: providerConfig.reasoningEffort } : {}),
    ...(providerConfig.caBundle ? { caBundle: providerConfig.caBundle } : {}),
    ...(providerConfig.proxy ? { proxy: providerConfig.proxy } : {}),
    // F4：keyRemembered=true 仅表示秘密（API Key 或 Header/代理密码）已成功经 DPAPI
    // 持久化且当前可读取；仅内存（memory）在返回值与快照中都显示未记住。
    keyRemembered: providerConfig.keyRemembered === true,
    ...(providerConfig.credentialCommitId ? { credentialCommitId: providerConfig.credentialCommitId } : {}),
    probe,
    updatedAt: new Date().toISOString(),
  };
}

/** 原子写入（临时文件 + fsync + rename，0600）；`fileSystem` 同上。 */
function writeConfigDocument(filePath, doc, fileSystem = fs) {
  const content = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  const temporary = `${filePath}.tmp-${crypto.randomBytes(8).toString('hex')}`;
  fileSystem.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fileSystem.openSync(temporary, 'wx', 0o600);
  let writeComplete = false;
  try {
    try {
      let offset = 0;
      while (offset < content.length) {
        const written = fileSystem.writeSync(fd, content, offset, content.length - offset, null);
        if (written === 0) throw new Error('Configuration temporary write made no progress');
        offset += written;
      }
      fileSystem.fsyncSync(fd);
      writeComplete = true;
    } finally {
      try {
        fileSystem.closeSync(fd);
      } catch (error) {
        if (writeComplete) throw error;
        const code = 'A9_CONFIG_TEMP_CLOSE_FAILED';
        const errno = error && typeof error.code === 'string' ? error.code : 'UNKNOWN';
        process.emitWarning(`${code}: ${errno}`, { type: 'A9CleanupWarning', code });
      }
    }
    fileSystem.renameSync(temporary, filePath);
  } catch (error) {
    try {
      fileSystem.unlinkSync(temporary);
    } catch (cleanupError) {
      const errno = cleanupError && typeof cleanupError.code === 'string' ? cleanupError.code : 'UNKNOWN';
      if (errno !== 'ENOENT') {
        const code = 'A9_CONFIG_TEMP_CLEANUP_FAILED';
        error.cleanupFailure = { code, operation: 'config.remove_temporary_file', errno };
        process.emitWarning(`${code}: ${errno}`, { type: 'A9CleanupWarning', code });
      }
    }
    throw error;
  }
}

// ----- 配置输入校验（两步：先校验 endpoint 与模型身份，调用方清理旧诊断后再校验其余设置） -----
/**
 * `current` 为 `{ providerConfig, memoryApiKey, memorySecrets }`；`containsSensitiveData` 检查快捷模型 ID 是否含凭据。
 */
function resolveProviderEndpoint(values, current, containsSensitiveData) {
  const providerConfig = current.providerConfig;
  const validatedBaseUrl = validateProviderBaseUrl(values.baseUrl);
  if (values.allowInsecureTLS === true) {
    const error = new Error('A9_PROVIDER_INSECURE_TLS_FORBIDDEN: TLS certificate verification cannot be disabled');
    error.code = 'A9_PROVIDER_INSECURE_TLS_FORBIDDEN';
    throw error;
  }
  if (typeof values.model !== 'string' || values.model.trim().length === 0) {
    throw new Error('A9_PROVIDER_CONFIG_INVALID: model 必须是手工填写的模型 ID');
  }
  if (values.quickSwitch === true && (Object.keys(values).some(key => !['quickSwitch', 'baseUrl', 'model'].includes(key)) ||
    providerConfig?.baseUrl !== validatedBaseUrl || !providerConfig?.quickModels?.includes(values.model))) {
    throw Object.assign(new Error('A9_PROVIDER_QUICK_MODEL_UNAVAILABLE: 快捷模型或服务地址已变化，请刷新后重试。'), { code: 'A9_PROVIDER_QUICK_MODEL_UNAVAILABLE' });
  }
  const keepQuickModels = providerConfig?.baseUrl === validatedBaseUrl && providerConfig.quickModels?.includes(values.model.trim());
  const quickModels = normalizeQuickModels(values.model, values.quickModels !== undefined ? values.quickModels
    : keepQuickModels ? providerConfig.quickModels : undefined);
  if (quickModels?.some(value => containsSensitiveData(value) || value === values.apiKey)) {
    throw Object.assign(new Error('A9_PROVIDER_QUICK_MODELS_INVALID: 模型 ID 不能包含凭据。'), { code: 'A9_PROVIDER_QUICK_MODELS_INVALID' });
  }
  return { validatedBaseUrl, quickModels };
}

function resolveProviderSettings(values, current, endpoint, gateway) {
  const { providerConfig, memoryApiKey, memorySecrets } = current;
  const { validatedBaseUrl } = endpoint;
  const previousBaseUrl = providerConfig ? providerConfig.baseUrl : null;
  const baseUrlChanged = previousBaseUrl !== validatedBaseUrl;
  const sameImageModel = !baseUrlChanged && providerConfig && providerConfig.model === values.model.trim();
  if (values.imageInputEnabled !== undefined && typeof values.imageInputEnabled !== 'boolean') {
    throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: imageInputEnabled'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
  }
  const imageInputEnabled = values.imageInputEnabled !== undefined ? values.imageInputEnabled === true
    : Boolean(sameImageModel && providerConfig.imageInputEnabled);
  const hasInput = (key) => Object.prototype.hasOwnProperty.call(values, key);
  if (hasInput('rememberApiKey') && typeof values.rememberApiKey !== 'boolean') {
    const error = new Error('A9_PROVIDER_CONFIG_INVALID: rememberApiKey 必须是 boolean');
    error.code = 'A9_PROVIDER_CONFIG_INVALID';
    throw error;
  }
  const remember = hasInput('rememberApiKey')
    ? values.rememberApiKey === true
    : Boolean(providerConfig && providerConfig.keyRemembered === true);

  let nextApiKey = baseUrlChanged ? null : memoryApiKey;
  if (hasInput('apiKey')) {
    if (values.apiKey === null || values.apiKey === '') nextApiKey = null;
    else if (typeof values.apiKey === 'string') nextApiKey = values.apiKey;
    else {
      const error = new Error('A9_PROVIDER_CONFIG_INVALID: apiKey 必须是 string、null 或省略');
      error.code = 'A9_PROVIDER_CONFIG_INVALID';
      throw error;
    }
  }
  const previousHeaderNames = providerConfig && Array.isArray(providerConfig.customHeaderNames)
    ? providerConfig.customHeaderNames
    : [];
  const previousHeaderValues = memorySecrets && memorySecrets.headerValues
    ? memorySecrets.headerValues
    : {};
  let customHeaderNames = [];
  const headerValues = {};
  if (!hasInput('customHeaders')) {
    if (!baseUrlChanged) {
      customHeaderNames = previousHeaderNames.slice();
      for (const name of customHeaderNames) {
        if (typeof previousHeaderValues[name] !== 'string' || previousHeaderValues[name].length === 0) {
          const error = new Error('A9_PROVIDER_SECRET_REQUIRED: 已保存 Header 值不可用；请重新输入或显式清除 Header');
          error.code = 'A9_PROVIDER_SECRET_REQUIRED';
          throw error;
        }
        headerValues[name] = previousHeaderValues[name];
      }
    }
  } else {
    if (!values.customHeaders || typeof values.customHeaders !== 'object' || Array.isArray(values.customHeaders)) {
      const error = new Error('A9_PROVIDER_CONFIG_INVALID: customHeaders 必须是对象；空对象表示清除');
      error.code = 'A9_PROVIDER_CONFIG_INVALID';
      throw error;
    }
    customHeaderNames = Object.keys(values.customHeaders);
    for (const name of customHeaderNames) {
      if (!name.trim() || /[\r\n]/.test(name)) {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: Header 名称不能为空或包含换行');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
      const supplied = values.customHeaders[name];
      if (supplied === null) {
        if (baseUrlChanged || !previousHeaderNames.includes(name)
          || typeof previousHeaderValues[name] !== 'string' || previousHeaderValues[name].length === 0) {
          const error = new Error('A9_PROVIDER_SECRET_REQUIRED: Header 值未提供或已不可用；名称变化后必须重新输入');
          error.code = 'A9_PROVIDER_SECRET_REQUIRED';
          throw error;
        }
        headerValues[name] = previousHeaderValues[name];
      } else if (typeof supplied === 'string' && supplied.length > 0) {
        headerValues[name] = supplied;
      } else {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: Header 值必须是非空 string；null 仅可保留同 endpoint 的既有值');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
    }
  }

  let caBundle = providerConfig && providerConfig.caBundle ? providerConfig.caBundle : undefined;
  if (hasInput('caBundle')) {
    if (values.caBundle === null || values.caBundle === '') caBundle = undefined;
    else if (typeof values.caBundle === 'string') caBundle = values.caBundle;
    else {
      const error = new Error('A9_PROVIDER_CONFIG_INVALID: caBundle 必须是 string、null 或省略');
      error.code = 'A9_PROVIDER_CONFIG_INVALID';
      throw error;
    }
  }

  const previousProxy = providerConfig && providerConfig.proxy ? providerConfig.proxy : null;
  const previousProxyPassword = memorySecrets && typeof memorySecrets.proxyPassword === 'string'
    ? memorySecrets.proxyPassword
    : null;
  let proxyConfig = previousProxy ? { ...previousProxy } : null;
  let proxyPassword = baseUrlChanged ? null : previousProxyPassword;
  if (hasInput('proxy')) {
    if (values.proxy === null) {
      proxyConfig = null;
      proxyPassword = null;
    } else if (!values.proxy || typeof values.proxy !== 'object' || Array.isArray(values.proxy)) {
      const error = new Error('A9_PROVIDER_CONFIG_INVALID: proxy 必须是对象、null 或省略');
      error.code = 'A9_PROVIDER_CONFIG_INVALID';
      throw error;
    } else {
      const proxyInput = values.proxy;
      const host = typeof proxyInput.host === 'string' ? proxyInput.host.trim() : '';
      const port = Number(proxyInput.port);
      if (!host || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
        const error = new Error('A9_PROVIDER_CONFIG_INVALID: proxy host/port 无效');
        error.code = 'A9_PROVIDER_CONFIG_INVALID';
        throw error;
      }
      proxyConfig = {
        host,
        port,
        ...(proxyInput.protocol ? { protocol: String(proxyInput.protocol) } : {}),
        ...(proxyInput.username !== undefined ? { username: String(proxyInput.username) } : {}),
      };
      const sameProxy = !baseUrlChanged && previousProxy
        && previousProxy.host === proxyConfig.host
        && Number(previousProxy.port) === proxyConfig.port
        && String(previousProxy.protocol || '') === String(proxyConfig.protocol || '')
        && String(previousProxy.username || '') === String(proxyConfig.username || '');
      if (Object.prototype.hasOwnProperty.call(proxyInput, 'password')) {
        if (proxyInput.password === null || proxyInput.password === '') proxyPassword = null;
        else if (typeof proxyInput.password === 'string') proxyPassword = proxyInput.password;
        else {
          const error = new Error('A9_PROVIDER_CONFIG_INVALID: proxy password 必须是 string、null 或省略');
          error.code = 'A9_PROVIDER_CONFIG_INVALID';
          throw error;
        }
      } else {
        proxyPassword = sameProxy ? previousProxyPassword : null;
      }
    }
  }

  // 上下文预算：保留旧值或默认，除非显式提供新值。
  let contextBudgetChars = providerConfig?.contextBudgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS;
  if (hasInput('contextBudgetChars')) {
    const budgetValue = values.contextBudgetChars;
    if (!Number.isSafeInteger(budgetValue) || budgetValue < 16_000 || budgetValue > 1_000_000) {
      const error = new Error('A9_PROVIDER_CONFIG_INVALID: contextBudgetChars 必须是 16000～1000000 的整数');
      error.code = 'A9_PROVIDER_CONFIG_INVALID';
      throw error;
    }
    contextBudgetChars = budgetValue;
  }
  let composerMaxChars = providerConfig?.composerMaxChars ?? DEFAULT_COMPOSER_MAX_CHARS;
  if (hasInput('composerMaxChars')) {
    const value = values.composerMaxChars;
    if (!Number.isSafeInteger(value) || value < 1_000 || value > 1_000_000) throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: composerMaxChars 必须是 1000～1000000 的整数'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    composerMaxChars = value;
  }
  // B2/B3：null 表示恢复默认；省略表示保留当前值。
  const optionalSetting = (key, valid, rangeText, currentValue) => {
    if (!hasInput(key)) return currentValue;
    if (values[key] === null) return undefined;
    if (!valid(values[key])) {
      throw Object.assign(new Error(`A9_PROVIDER_CONFIG_INVALID: ${key} 必须是 ${rangeText} 的整数，或 null 恢复默认`), { code: 'A9_PROVIDER_CONFIG_INVALID' });
    }
    return values[key];
  };
  const timeoutRange = `${gateway.PROVIDER_TIMEOUT_MIN_MS}～${gateway.PROVIDER_TIMEOUT_MAX_MS} 毫秒（${providerTimeoutRangeText(gateway)}）`;
  const contextWindowTokens = optionalSetting('contextWindowTokens', validContextWindowTokens,
    `${CONTEXT_WINDOW_TOKENS_MIN}～${CONTEXT_WINDOW_TOKENS_MAX}`, providerConfig?.contextWindowTokens);
  const requestTimeoutMs = optionalSetting('requestTimeoutMs', gateway.isValidProviderTimeoutMs, timeoutRange, providerConfig?.requestTimeoutMs);
  const idleTimeoutMs = optionalSetting('idleTimeoutMs', gateway.isValidProviderTimeoutMs, timeoutRange, providerConfig?.idleTimeoutMs);
  let thinkingEnabled = providerConfig?.thinkingEnabled;
  if (hasInput('thinkingEnabled')) {
    if (values.thinkingEnabled === null) thinkingEnabled = undefined;
    else if (typeof values.thinkingEnabled === 'boolean') thinkingEnabled = values.thinkingEnabled;
    else throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: thinkingEnabled 必须是 boolean 或 null'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
  }
  let reasoningEffort = providerConfig?.reasoningEffort;
  if (hasInput('reasoningEffort')) {
    if (values.reasoningEffort === null) reasoningEffort = undefined;
    else if (['low', 'medium', 'high'].includes(values.reasoningEffort)) reasoningEffort = values.reasoningEffort;
    else throw Object.assign(new Error('A9_PROVIDER_CONFIG_INVALID: reasoningEffort 必须是 low/medium/high 或 null'), { code: 'A9_PROVIDER_CONFIG_INVALID' });
  }
  // A blank drawer omits apiKey. A Header or proxy password can be tried, but the
  // model service must accept the request before we discard unreadable credentials.
  const removesKey = hasInput('apiKey') && (values.apiKey === null || values.apiKey === '');
  const recoveryToVerify = providerConfig && !baseUrlChanged && !removesKey && !nextApiKey?.trim()
    ? credentialRecoveryDiagnostic(current) : null;
  if (recoveryToVerify) {
    const replacement = Object.values(headerValues).some(value => value.trim())
      || (proxyConfig?.username?.trim() && proxyPassword?.trim());
    if (!replacement) throw Object.assign(new Error(recoveryToVerify.detail), { code: recoveryToVerify.code });
    nextApiKey = null;
  }
  return {
    validatedBaseUrl, previousBaseUrl, baseUrlChanged, quickModels: endpoint.quickModels, imageInputEnabled, remember,
    nextApiKey, customHeaderNames, headerValues, caBundle, proxyConfig, proxyPassword,
    contextBudgetChars, composerMaxChars, contextWindowTokens, requestTimeoutMs, idleTimeoutMs, thinkingEnabled, reasoningEffort,
    recoveryToVerify,
  };
}

/** 新秘密先登记再检查文档声明为非秘密的字段；包含已知秘密时拒绝，而不是保存已脱敏但无效的 endpoint 或模型身份。 */
function assertNonSecretProviderFields(values, settings, redactSecrets) {
  const { validatedBaseUrl, customHeaderNames, proxyConfig, caBundle } = settings;
  const nonSecretFields = [validatedBaseUrl, String(values.model), ...customHeaderNames,
    proxyConfig && proxyConfig.host, proxyConfig && proxyConfig.protocol, proxyConfig && proxyConfig.username,
    caBundle].filter((value) => value !== null && value !== undefined).map(String);
  if (nonSecretFields.some((value) => redactSecrets(value) !== value)) {
    const error = new Error('A9_PROVIDER_CONFIG_CONTAINS_SECRET: Base URL/model/Header 名称/代理/CA 字段不得包含已知秘密');
    error.code = 'A9_PROVIDER_CONFIG_CONTAINS_SECRET';
    throw error;
  }
}

/** 已校验的设置 → 内存中的非秘密配置（keyRemembered 在秘密保存并回读后由调用方写入）。 */
function providerConfigFromSettings(values, settings) {
  return {
    baseUrl: settings.validatedBaseUrl,
    model: values.model.trim(),
    quickModels: settings.quickModels,
    imageInputEnabled: settings.imageInputEnabled,
    customHeaderNames: settings.customHeaderNames,
    contextBudgetChars: settings.contextBudgetChars,
    composerMaxChars: settings.composerMaxChars,
    ...(settings.contextWindowTokens !== undefined ? { contextWindowTokens: settings.contextWindowTokens } : {}),
    ...(settings.requestTimeoutMs !== undefined ? { requestTimeoutMs: settings.requestTimeoutMs } : {}),
    ...(settings.idleTimeoutMs !== undefined ? { idleTimeoutMs: settings.idleTimeoutMs } : {}),
    ...(settings.thinkingEnabled !== undefined ? { thinkingEnabled: settings.thinkingEnabled } : {}),
    ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
    ...(settings.caBundle ? { caBundle: settings.caBundle } : {}),
    ...(settings.proxyConfig ? { proxy: settings.proxyConfig } : {}),
  };
}

function prepareProviderState(values, settings) {
  const providerConfig = providerConfigFromSettings(values, settings);
  const memoryApiKey = settings.nextApiKey;
  const memorySecrets = { headerValues: settings.headerValues, ...(settings.proxyPassword ? { proxyPassword: settings.proxyPassword } : {}) };
  if (settings.remember && (memoryApiKey || hasSecretMaterial(memorySecrets))) {
    providerConfig.credentialCommitId = crypto.randomBytes(16).toString('hex');
  }
  return { providerConfig, memoryApiKey, memorySecrets };
}

/** 需要清除时先确认旧凭据可删除，再变更对话边界和配置。 */
function clearReplacedCredentials(vaults, settings, redactSecrets) {
  if (settings.previousBaseUrl && settings.baseUrlChanged) {
    clearStoredProviderCredentials(vaults, 'Base URL 已变化，旧 endpoint 的凭据必须清除', redactSecrets);
  } else if (!settings.remember) {
    clearStoredProviderCredentials(vaults, '用户未选择记住凭据', redactSecrets);
  } else if (!settings.nextApiKey && (vaults.apiKeyVault?.getStatus().saved || !hasSecretMaterial(settings))) {
    clearStoredProviderCredentials(vaults, '新配置已移除凭据', redactSecrets);
  }
}

/** 保险库写入、回读与 JSON 提交之间没有异步切换。只有提交成功才向调用者发布新状态。 */
function commitProviderState(filePath, vaults, next, probe, fileSystem = fs) {
  const saved = saveProviderSecrets(vaults, next);
  next.providerConfig.keyRemembered = saved.apiKeySource === 'dpapi';
  writeConfigDocument(filePath, providerConfigDocument(next.providerConfig, probe), fileSystem);
  return saved;
}

// ----- 网关与能力探测 -----
/** OpenAI-compatible Provider 构造参数。TLS 证书与主机名验证始终开启；探测用短超时与低重试。 */
function providerGatewayOptions(providerConfig, memoryApiKey, memorySecrets, probeMode) {
  const headerValues = (memorySecrets && memorySecrets.headerValues) || {};
  const headers = {};
  for (const name of providerConfig.customHeaderNames || []) {
    if (typeof headerValues[name] === 'string' && headerValues[name]) headers[name] = headerValues[name];
  }
  const proxy = providerConfig.proxy
    ? {
      host: providerConfig.proxy.host,
      port: providerConfig.proxy.port,
      ...(providerConfig.proxy.protocol ? { protocol: providerConfig.proxy.protocol } : {}),
      ...(providerConfig.proxy.username ? { auth: { username: providerConfig.proxy.username, password: (memorySecrets && memorySecrets.proxyPassword) || '' } } : {}),
    }
    : undefined;
  return {
    baseUrl: providerConfig.baseUrl,
    model: providerConfig.model,
    ...(memoryApiKey ? { apiKey: memoryApiKey } : {}),
    ...(Object.keys(headers).length > 0 ? { customHeaders: headers } : {}),
    ...(providerConfig.caBundle ? { tlsConfig: { caBundle: providerConfig.caBundle, verifyCertificate: true } } : {}),
    ...(providerConfig.thinkingEnabled !== undefined ? { thinkingEnabled: providerConfig.thinkingEnabled } : {}),
    ...(providerConfig.reasoningEffort ? { reasoningEffort: providerConfig.reasoningEffort } : {}),
    ...(proxy ? { proxyConfig: proxy } : {}),
    // B3：正式请求使用用户配置的总/空闲超时（60～1800 秒）；缺省保持网关默认 300 秒 / 120 秒。
    ...(!probeMode && providerConfig.requestTimeoutMs ? { totalTimeoutMs: providerConfig.requestTimeoutMs } : {}),
    ...(!probeMode && providerConfig.idleTimeoutMs ? { noDataTimeoutMs: providerConfig.idleTimeoutMs } : {}),
    ...(probeMode ? {
      // 探测使用短超时/低重试：不可达服务快速分类，不阻塞保存流程。
      timeoutMs: 5_000,
      totalTimeoutMs: 45_000,
      noDataTimeoutMs: 30_000,
      retryConfig: { maxRetries: 1, initialDelayMs: 200, maxDelayMs: 500, backoffMultiplier: 2 },
    } : {}),
  };
}

function buildProviderInstance(gateway, config, state, probeMode) {
  const diagnostic = credentialRecoveryDiagnostic(state);
  if (diagnostic) throw Object.assign(new Error(diagnostic.detail), { code: diagnostic.code });
  const { providerConfig, memoryApiKey, memorySecrets } = state;
  const instance = new gateway.OpenAICompatibleProvider(providerGatewayOptions(providerConfig, memoryApiKey, memorySecrets, probeMode));
  return config.wrapProvider ? config.wrapProvider(instance) : instance;
}

async function probeForSave(gateway, config, next, { skipProbe, redactSecrets, recoveryToVerify }) {
  // 构造时的 CA 等配置错误必须拒绝保存。skipProbe 只跳过请求。
  const instance = buildProviderInstance(gateway, config, next, true);
  const probe = skipProbe
    ? { classification: 'skipped', checkedAt: new Date().toISOString(), note: '显式跳过（仅测试注入）' }
    : (await probeProviderCapability(instance, redactSecrets)).classification;
  if (recoveryToVerify && probe.classification !== 'tool_calling' && probe.classification !== 'chat_only') {
    const reason = probe.guidance?.title || probe.error || '未执行连接测试';
    throw Object.assign(new Error(`连接测试未能确认替代凭据（${reason}）。${recoveryToVerify.detail}`), { code: recoveryToVerify.code });
  }
  return probe;
}

/** B3：探测失败时附带中文“原因 + 下一步”；原始错误仍保留在 error 字段（经脱敏）。 */
function withFailureGuidance(result) {
  const guidance = result.error ? describeModelFailure(result.error) : null;
  return guidance ? { ...result, guidance } : result;
}

/**
 * 最小真实 Tool Calling 探测（网关 probeCapability，max_tokens 1024）。返回原始结果（可能为 null）
 * 与 tool_calling / chat_only / unavailable 分类；错误文本一律脱敏。
 */
async function probeProviderCapability(instance, redactSecrets) {
  try {
    const probe = await instance.probeCapability();
    return {
      result: probe,
      classification: withFailureGuidance({
        classification: probe.ok && probe.hasToolCalling ? 'tool_calling' : probe.ok ? 'chat_only' : 'unavailable',
        checkedAt: new Date().toISOString(),
        latencyMs: probe.latencyMs,
        hasStreaming: probe.hasStreaming,
        ...(probe.error ? { error: redactSecrets(probe.error) } : {}),
      }),
    };
  } catch (err) {
    return {
      result: null,
      classification: withFailureGuidance({ classification: 'unavailable', checkedAt: new Date().toISOString(), error: redactSecrets(err.message) }),
    };
  }
}

function assertCurrentProbe(startedRevision, currentRevision, configuring) {
  if (configuring || startedRevision !== currentRevision) {
    throw Object.assign(new Error('模型设置已更新，请重新测试连接。'), { code: 'A9_PROVIDER_PROBE_STALE' });
  }
}

function probeReply(probed, redactSecrets) {
  return redactProjection(probed.result || {
    ok: false, hasToolCalling: false, hasStreaming: false, error: probed.classification.error,
  }, redactSecrets);
}

/** 只在恢复已保存设置时降级为可编辑的失败状态。保存新配置的构造错误直接交给 IPC。 */
function restoreProviderInstance(gateway, config, state) {
  const credentials = credentialRecoveryDiagnostic(state);
  if (credentials) return unavailableProvider(credentials);
  try {
    return { instance: buildProviderInstance(gateway, config, state, false) };
  } catch (error) {
    if (!state.providerConfig.caBundle || error.code !== gateway.ErrorCode.TLS_VERIFY_FAILED) throw error;
    return unavailableProvider({
      code: String(error.code),
      detail: '无法读取自定义 CA 证书。请在「高级连接参数 › 企业网络」中修正证书路径后保存。',
    });
  }
}

function unavailableProvider(diagnostics) {
  return {
    instance: null,
    diagnostics,
    probe: { classification: 'unavailable', checkedAt: new Date().toISOString(), error: diagnostics.detail },
  };
}

const SENSITIVE_FIELD = /(?:authorization|api[-_]?key|password|secret|access[-_]?token|refresh[-_]?token)/i;
/** 投影给 Renderer 的值：敏感字段名整体替换，字符串经已知秘密与凭据形态脱敏。 */
function redactProjection(value, redactSecrets, key, seen) {
  if (value === null || value === undefined) return value;
  if (SENSITIVE_FIELD.test(String(key || ''))) return '***redacted***';
  if (typeof value === 'string') return redactSecrets(value);
  if (typeof value !== 'object') return value;
  const visited = seen || new WeakSet();
  if (visited.has(value)) return '[Circular]';
  visited.add(value);
  if (Array.isArray(value)) return value.map((item) => redactProjection(item, redactSecrets, '', visited));
  const output = {};
  for (const [field, item] of Object.entries(value)) {
    output[field] = redactProjection(item, redactSecrets, field, visited);
  }
  return output;
}

/** 快照中的 `provider` 投影：不含任何秘密值，只报告是否可用与保存方式。 */
function providerSnapshotProjection(state) {
  const { providerConfig, memoryApiKey, memorySecrets, providerProbe, providerDiagnostics, apiKeySource,
    vaultAvailable, imageInputSupported } = state;
  if (!providerConfig) {
    return { configured: false, note: '正式产品使用真实 OpenAI-compatible Provider；Replay 仅测试入口', ...(providerDiagnostics ? { diagnostics: providerDiagnostics } : {}) };
  }
  return {
    configured: true,
    baseUrl: providerConfig.baseUrl,
    model: providerConfig.model,
    ...(providerConfig.quickModels ? { quickModels: providerConfig.quickModels.slice() } : {}),
    contextBudgetChars: providerConfig.contextBudgetChars,
    composerMaxChars: providerConfig.composerMaxChars,
    ...(providerConfig.contextWindowTokens !== undefined ? { contextWindowTokens: providerConfig.contextWindowTokens } : {}),
    ...(providerConfig.requestTimeoutMs !== undefined ? { requestTimeoutMs: providerConfig.requestTimeoutMs } : {}),
    ...(providerConfig.idleTimeoutMs !== undefined ? { idleTimeoutMs: providerConfig.idleTimeoutMs } : {}),
    ...(providerConfig.thinkingEnabled !== undefined ? { thinkingEnabled: providerConfig.thinkingEnabled } : {}),
    ...(providerConfig.reasoningEffort ? { reasoningEffort: providerConfig.reasoningEffort } : {}),
    imageInputEnabled: providerConfig.imageInputEnabled === true,
    imageInputAvailable: providerConfig.imageInputEnabled === true && Boolean(imageInputSupported),
    imageInputEvidence: 'user_declared_not_probed',
    customHeaderNames: (providerConfig.customHeaderNames || []).slice(),
    customHeaderValuesAvailable: (providerConfig.customHeaderNames || []).every((name) =>
      Boolean(memorySecrets && memorySecrets.headerValues && memorySecrets.headerValues[name])),
    ...(providerConfig.caBundle ? { caBundle: providerConfig.caBundle } : {}),
    ...(providerConfig.proxy ? {
      proxy: {
        ...providerConfig.proxy,
        passwordAvailable: Boolean(memorySecrets && memorySecrets.proxyPassword),
      },
    } : {}),
    probe: providerProbe,
    apiKey: {
      // remembered 是已保存配置的标记，available 是当前是否取得 API Key。
      remembered: providerConfig.keyRemembered === true,
      source: apiKeySource,
      available: Boolean(memoryApiKey),
      ...(apiKeySource === 'memory' ? { note: '未记住：仅保存在进程内存（DPAPI 不可用或未启用）' } : {}),
      vaultAvailable: Boolean(vaultAvailable),
    },
    ...(providerDiagnostics ? { diagnostics: providerDiagnostics } : {}),
  };
}

/**
 * 没有活动工作区时的全应用 Provider 设置宿主（ADR-0414）。
 *
 * - 读取与写入同一份数据根 Provider 配置与 DPAPI 保险库；不打开状态库、不建工作区、不改工作区目录。
 * - 配置与探测使用与 Runtime 相同的校验、TLS/代理/CA/Header 网关参数和 1024 Token 探测。
 * - `shareProviderState` / `acceptProviderState` 与 Runtime 同格式，供注册表把状态交给之后打开的工作区。
 */
function createA9ProviderSettingsHost(options) {
  const config = options || {};
  const dataRoot = config.dataRoot;
  if (typeof dataRoot !== 'string' || !dataRoot) {
    throw Object.assign(new Error('A9_PROVIDER_SETTINGS_CONFIG_INVALID: dataRoot is required'), { code: 'A9_PROVIDER_SETTINGS_CONFIG_INVALID' });
  }
  let gatewayModule = config.modules && config.modules.gateway ? config.modules.gateway : null;
  const gateway = () => {
    if (!gatewayModule) gatewayModule = loadGatewayModule();
    return gatewayModule;
  };
  const providerConfigPath = path.join(dataRoot, PROVIDER_CONFIG_FILE);
  const vaults = createProviderVaults({ dataRoot, safeStorage: config.safeStorage, vaultPlatform: config.vaultPlatform });

  let providerConfig = null;
  let memoryApiKey = null;
  let memorySecrets = null;
  let providerProbe = null;
  let providerDiagnostics = null;
  let apiKeySource = 'none';
  let providerRevision = 0;
  let configuring = false;
  let probing = false;
  const secrets = createProviderSecretRedactor({ currentValues: () => currentSecretValues(memoryApiKey, memorySecrets) });
  const { redactSecrets } = secrets;

  (function restoreProviderConfig() {
    const loaded = readProviderConfigDocument(providerConfigPath, gateway(), redactSecrets);
    providerDiagnostics = loaded.diagnostics;
    if (!loaded.doc) return;
    providerConfig = providerConfigFromDocument(loaded.doc);
    providerProbe = loaded.doc.probe || null;
    const restored = loadPersistedProviderSecrets(vaults, providerConfig, providerDiagnostics);
    providerDiagnostics = restored.diagnostics;
    memoryApiKey = restored.apiKey;
    memorySecrets = restored.secrets;
    secrets.rememberSecret(memoryApiKey);
    if (memorySecrets) {
      secrets.rememberSecret(memorySecrets.proxyPassword);
      secrets.rememberBasicCredential(providerConfig.proxy && providerConfig.proxy.username, memorySecrets.proxyPassword);
      Object.values(memorySecrets.headerValues || {}).forEach(secrets.rememberSecret);
    }
    const restoredSecret = Boolean(memoryApiKey) || hasSecretMaterial(memorySecrets);
    apiKeySource = restoredSecret ? 'dpapi' : 'none';
    if (providerConfig.caBundle || (providerConfig.keyRemembered && !restoredSecret)) {
      const checked = restoreProviderInstance(gateway(), config, { providerConfig, memoryApiKey, memorySecrets, providerDiagnostics });
      if (!checked.instance) {
        providerDiagnostics = checked.diagnostics;
        providerProbe = checked.probe;
      }
    }
  }());

  function busy() {
    return Object.assign(new Error('A9_PROVIDER_RECONFIGURE_BUSY: Provider 配置正在验证，不能并发覆盖'), { code: 'A9_PROVIDER_RECONFIGURE_BUSY' });
  }

  async function configureProvider(input) {
    if (configuring || probing) throw busy();
    configuring = true;
    try {
      await Promise.resolve();
      const values = input || {};
      const current = { providerConfig, memoryApiKey, memorySecrets, providerDiagnostics };
      const endpoint = resolveProviderEndpoint(values, current, secrets.containsSensitiveData);
      const settings = resolveProviderSettings(values, current, endpoint, gateway());
      secrets.rememberSecret(settings.nextApiKey);
      secrets.rememberSecret(settings.proxyPassword);
      secrets.rememberBasicCredential(settings.proxyConfig && settings.proxyConfig.username, settings.proxyPassword);
      Object.values(settings.headerValues).forEach(secrets.rememberSecret);
      assertNonSecretProviderFields(values, settings, redactSecrets);
      const next = prepareProviderState(values, settings);
      const probe = await probeForSave(gateway(), config, next, {
        skipProbe: values.skipProbe === true, redactSecrets, recoveryToVerify: settings.recoveryToVerify,
      });
      let saved;
      try {
        clearReplacedCredentials(vaults, settings, redactSecrets);
        saved = commitProviderState(providerConfigPath, vaults, next, probe);
      } catch (error) {
        if (error.providerDiagnostics) providerDiagnostics = error.providerDiagnostics;
        throw error;
      }
      providerRevision += 1;
      ({ providerConfig, memoryApiKey, memorySecrets } = next);
      providerProbe = probe;
      providerDiagnostics = saved.diagnostics;
      apiKeySource = saved.apiKeySource;
      const keyRemembered = providerConfig.keyRemembered;
      if (typeof config.onConfigured === 'function') {
        try { config.onConfigured({ classification: providerProbe.classification, keyRemembered }); }
        catch (_error) { /* 审计记录失败不改变已保存的配置；宿主自己的诊断日志负责报告。 */ }
      }
      return { ok: true, baseUrl: providerConfig.baseUrl, model: providerConfig.model, probe: providerProbe, keyRemembered };
    } finally {
      configuring = false;
    }
  }

  /** 手动测试连接：一次真实探测，返回脱敏后的探测结果并更新最近分类（与 Runtime 相同，只在内存）。 */
  async function probeProvider({ isCurrent, onProbed } = {}) {
    if (!providerConfig) throw Object.assign(new Error('A9_PROVIDER_UNCONFIGURED'), { code: 'A9_PROVIDER_UNCONFIGURED' });
    if (configuring || probing) throw busy();
    probing = true;
    try {
      const revision = providerRevision;
      const instance = buildProviderInstance(gateway(), config, { providerConfig, memoryApiKey, memorySecrets, providerDiagnostics }, true);
      const probed = await probeProviderCapability(instance, redactSecrets);
      assertCurrentProbe(revision, providerRevision, config.isProviderConfiguring?.() || (isCurrent && !isCurrent()));
      providerProbe = probed.classification;
      if (providerDiagnostics && providerDiagnostics.code === String(gateway().ErrorCode.TLS_VERIFY_FAILED)) providerDiagnostics = null;
      onProbed?.(providerProbe);
      return probeReply(probed, redactSecrets);
    } finally {
      probing = false;
    }
  }

  function getProviderSnapshot() {
    return providerSnapshotProjection({ providerConfig, memoryApiKey, memorySecrets, providerProbe, providerDiagnostics, apiKeySource,
      vaultAvailable: Boolean(vaults.apiKeyVault), imageInputSupported: Boolean(config.nativeImage) });
  }

  return {
    status: 'ready',
    configureProvider,
    probeProvider,
    getProviderSnapshot,
    hasProviderState: () => Boolean(providerConfig),
    isBusy: () => configuring || probing,
    getComposerMaxChars: () => providerConfig ? providerConfig.composerMaxChars : undefined,
    // Main-only state transfer, same shape as the workspace Runtime.
    shareProviderState: accept => accept({ providerConfig, memoryApiKey, memorySecrets, providerProbe, providerDiagnostics, apiKeySource,
      ...secrets.exportKnown() }),
    acceptProviderState: value => {
      providerRevision += 1;
      secrets.invalidate();
      providerConfig = value.providerConfig ? JSON.parse(JSON.stringify(value.providerConfig)) : null;
      memoryApiKey = value.memoryApiKey;
      memorySecrets = value.memorySecrets ? JSON.parse(JSON.stringify(value.memorySecrets)) : null;
      providerProbe = value.providerProbe ? { ...value.providerProbe } : null;
      providerDiagnostics = value.providerDiagnostics ? { ...value.providerDiagnostics } : null;
      apiKeySource = value.apiKeySource;
      secrets.importKnown(value);
    },
  };
}

module.exports = {
  PROVIDER_CONFIG_SCHEMA_VERSION,
  PROVIDER_CONFIG_FILE,
  DEFAULT_CONTEXT_BUDGET_CHARS,
  DEFAULT_COMPOSER_MAX_CHARS,
  CONTEXT_WINDOW_TOKENS_MIN,
  CONTEXT_WINDOW_TOKENS_MAX,
  validContextWindowTokens,
  providerTimeoutRangeText,
  hasSecretMaterial,
  currentSecretValues,
  createProviderSecretRedactor,
  createProviderVaults,
  loadPersistedProviderSecrets,
  prepareProviderState,
  clearReplacedCredentials,
  commitProviderState,
  persistedSecretsReadFailure,
  normalizeQuickModels,
  readProviderConfigDocument,
  providerConfigFromDocument,
  providerConfigDocument,
  writeConfigDocument,
  resolveProviderEndpoint,
  resolveProviderSettings,
  assertNonSecretProviderFields,
  providerConfigFromSettings,
  providerGatewayOptions,
  buildProviderInstance,
  restoreProviderInstance,
  probeForSave,
  assertCurrentProbe,
  probeReply,
  withFailureGuidance,
  probeProviderCapability,
  redactProjection,
  providerSnapshotProjection,
  createA9ProviderSettingsHost,
};
