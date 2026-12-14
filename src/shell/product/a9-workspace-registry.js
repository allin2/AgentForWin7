'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { reserveWorkdir, validateWorkdirName, pathOccupied, verifyWorkdir } = require('./a9-default-workdir');

function failure(code, message) { return Object.assign(new Error(message), { code }); }
// A9-72: identity checks must not project a conversation's history page.
function activeConversationIdOf(runtime) {
  return typeof runtime.getActiveConversationId === 'function'
    ? runtime.getActiveConversationId() : runtime.getSnapshot({ conversationPage: true }).activeConversationId;
}
function pathKey(value) { return process.platform === 'win32' ? value.toLowerCase() : value; }
function workspaceId(value) { return crypto.createHash('sha256').update(pathKey(value), 'utf8').digest('hex'); }
// Windows persistence keys workspaces by a lowercased path; reopening from that key
// must show the on-disk casing again. Only the casing is taken from the native
// realpath, so subst drives and short names keep their existing identity.
function displayCasing(resolved, platform = process.platform, nativeRealpath = fs.realpathSync.native) {
  if (platform !== 'win32' || typeof nativeRealpath !== 'function') return resolved;
  try {
    const native = nativeRealpath(resolved);
    return typeof native === 'string' && native.toLowerCase() === resolved.toLowerCase() ? native : resolved;
  } catch (_error) { return resolved; }
}
function contains(parent, child) {
  const relative = path.relative(pathKey(parent), pathKey(child));
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

// Resolve both normal repositories and linked worktrees. Unknown metadata must
// not silently make two writers appear independent.
function gitIdentity(workspace) {
  let directory = workspace;
  for (;;) {
    const marker = path.join(directory, '.git');
    let stat;
    try {
      stat = fs.statSync(marker);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat) {
      let gitDirectory = marker;
      if (stat.isFile()) {
        if (stat.size > 4096) throw failure('A9_WORKSPACE_GIT_INVALID', 'Git 工作区指针过大。');
        const match = /^gitdir: (.+)\s*$/.exec(fs.readFileSync(marker, 'utf8').trim());
        if (!match) throw failure('A9_WORKSPACE_GIT_INVALID', 'Git 工作区指针无效。');
        gitDirectory = path.resolve(directory, match[1]);
      } else if (!stat.isDirectory()) throw failure('A9_WORKSPACE_GIT_INVALID', 'Git 元数据类型无效。');
      gitDirectory = fs.realpathSync(gitDirectory);
      const common = path.join(gitDirectory, 'commondir');
      try {
        const commonStat = fs.statSync(common);
        if (!commonStat.isFile() || commonStat.size > 4096) throw failure('A9_WORKSPACE_GIT_INVALID', 'Git 共享目录指针无效。');
        gitDirectory = fs.realpathSync(path.resolve(gitDirectory, fs.readFileSync(common, 'utf8').trim()));
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      return pathKey(gitDirectory);
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function createA9WorkspaceRegistry(options) {
  const config = options || {};
  const entries = new Map();
  let activeId = null;
  let selectionClosed = false;
  let persistenceOutcome = null;
  // The holder of the newest Provider facts: a workspace Runtime, or the global settings host when
  // the Provider was configured or probed without an active workspace (ADR-0414).
  let providerSource = null;
  let providerHost = null;
  let providerChanging = false;
  let scopedProbeRevision = 0;
  let closingAll = false;
  const closing = new Set();
  const transferReservations = new Set();
  const accounting = { maxConcurrentRequests: 3, activeRequests: 0, requests: 0, usageReports: 0, missingUsageReports: 0,
    reportedTokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } };

  let defaultRoot = null;
  let creatingDefault = false;
  let persistenceReadyReported = false;
  // A9-72: the reminder scheduler starts only once the state database is really open, so a launch
  // without any workspace still creates no state file (F1).
  function reportPersistenceReady() {
    if (persistenceReadyReported || !persistenceOutcome || persistenceOutcome.status !== 'ready' || !config.onPersistenceReady) return;
    persistenceReadyReported = true;
    setImmediate(() => {
      try { config.onPersistenceReady(); }
      catch (error) { if (config.onDiagnostic) config.onDiagnostic({ code: 'A9_PERSISTENCE_READY_HOOK_FAILED', detail: String(error && error.code || error && error.message || 'unknown').slice(0, 120) }); }
    });
  }
  function initializePersistence() {
    if (!persistenceOutcome && config.openPersistence) persistenceOutcome = config.openPersistence();
    reportPersistenceReady();
  }
  function manager() {
    initializePersistence();
    if (!persistenceOutcome || persistenceOutcome.status !== 'ready') throw failure('A9_PERSISTENCE_UNAVAILABLE', '对话状态库不可用。');
    return persistenceOutcome.manager;
  }
  const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  function getDefaultRoot() {
    if (!defaultRoot) {
      const documents = fs.realpathSync(config.getDocumentsPath());
      const requested = path.join(documents, 'Win7CodingAgent');
      try { fs.mkdirSync(requested); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      defaultRoot = displayCasing(fs.realpathSync(requested));
    }
    return defaultRoot;
  }
  function autoWorkdir(workspace) {
    return persistenceOutcome && persistenceOutcome.status === 'ready'
      && persistenceOutcome.manager.getWorkspaceWorkdir && persistenceOutcome.manager.getWorkspaceWorkdir(canonical(workspace));
  }

  function assertExecutionAllowed() {
    if (providerChanging || closingAll) throw failure('A9_APPLICATION_BUSY', '全应用配置或退出正在进行，请稍后重试。');
  }

  function wrapProvider(provider) {
    return new Proxy(provider, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        if (!['sendStreamRequest', 'sendRequest'].includes(property)) return value.bind(receiver);
        return async (...args) => {
          if (accounting.activeRequests >= accounting.maxConcurrentRequests) {
            throw failure('A9_MODEL_CONCURRENCY_LIMIT', '已有三个模型请求在执行，请稍后重试；队列将暂停。');
          }
          accounting.activeRequests += 1;
          accounting.requests += 1;
          try {
            const result = await value.apply(target, args);
            const usage = result && result.usage;
            if (result.usageReported === true && usage && ['promptTokens', 'completionTokens', 'totalTokens'].every(key => Number.isFinite(usage[key]) && usage[key] >= 0)) {
              accounting.usageReports += 1;
              for (const key of Object.keys(accounting.reportedTokens)) accounting.reportedTokens[key] += usage[key];
            } else accounting.missingUsageReports += 1;
            return result;
          } catch (error) { accounting.missingUsageReports += 1; throw error; }
          finally { accounting.activeRequests -= 1; }
        };
      },
    });
  }

  function identity(workspace, initialWorkdir) {
    const workdir = initialWorkdir || autoWorkdir(workspace);
    if (workdir && workdir.origin === 'auto') {
      const root = getDefaultRoot();
      const reserved = path.join(root, path.basename(workspace));
      if (pathKey(path.resolve(workspace)) !== pathKey(reserved)) throw failure('A9_WORKDIR_IDENTITY_CHANGED', '预留路径不在默认根目录下。');
      verifyWorkdir(root, reserved);
      return { workspaceId: workspaceId(reserved), workspaceRoot: reserved, git: gitIdentity(reserved), defaultWorkdirRoot: root };
    }
    const resolved = displayCasing(fs.realpathSync(workspace));
    if (!fs.statSync(resolved).isDirectory()) throw failure('A9_WORKSPACE_INVALID', '工作区必须是目录。');
    return { workspaceId: workspaceId(resolved), workspaceRoot: resolved, git: gitIdentity(resolved) };
  }

  function admit(workspace, initialWorkdir, replacingId) {
    const next = identity(workspace, initialWorkdir);
    if (closingAll || providerChanging || closing.has(next.workspaceId)) throw failure('A9_APPLICATION_BUSY', '工作区或全应用配置正在关闭或变更。');
    if (!entries.has(next.workspaceId) && !replacingId && entries.size >= 8) throw failure('A9_WORKSPACE_LIMIT', '最多同时打开八个工作区，请先关闭一个。');
    for (const entry of entries.values()) {
      if (entry.workspaceId === next.workspaceId || entry.workspaceId === replacingId) continue;
      if (contains(entry.workspaceRoot, next.workspaceRoot) || contains(next.workspaceRoot, entry.workspaceRoot)
        || (next.git && gitIdentity(entry.workspaceRoot) === next.git)) {
        throw failure('A9_WORKSPACE_OVERLAP', '该目录与已打开工作区重叠或共享 Git 元数据，请先关闭相关工作区。');
      }
    }
    return next;
  }

  function transferPort(ownerId, ownerConversationId) {
    function resolve(id) {
      const entry = entries.get(id);
      if (!entry || closing.has(id) || closingAll || providerChanging || !entry.runtime.getTransferWorkspace) return undefined;
      assertRuntimeAvailable(entry.runtime);
      if (admit(entry.workspaceRoot).workspaceId !== id) throw failure('A9_TRANSFER_REGISTRATION_CHANGED', '转移工作区身份已变化。');
      const value = entry.runtime.getTransferWorkspace(id === ownerId ? { sourceConversationId: ownerConversationId } : {});
      if (value.workspaceId !== id) throw failure('A9_TRANSFER_REGISTRATION_CHANGED', '转移工作区身份不一致。');
      return value;
    }
    return { resolve, list: () => Array.from(entries.values()).map(entry => ({ workspaceId: entry.workspaceId, workspaceRoot: entry.workspaceRoot })), revalidate(value) {
      const current = resolve(value.workspaceId);
      if (!current || current.workspaceRoot !== value.workspaceRoot || current.checkpoint !== value.checkpoint) {
        throw failure('A9_TRANSFER_REGISTRATION_CHANGED', '转移工作区已关闭或被替换。');
      }
    } };
  }
  async function withTransferReservation(ownerId, ownerConversationId, ids, operation) {
    if (!Array.isArray(ids) || ids.length !== 2 || new Set(ids).size !== 2 || !ids.includes(ownerId) ||
        ids.some(id => transferReservations.has(id))) throw failure('A9_TRANSFER_BUSY', '转移工作区正在使用。');
    const port = transferPort(ownerId, ownerConversationId);
    if (ids.some(id => !port.resolve(id))) throw failure('A9_TRANSFER_UNREGISTERED', '请先打开源和目标两个工作区。');
    ids.forEach(id => transferReservations.add(id));
    try { return await operation(); } finally { ids.forEach(id => transferReservations.delete(id)); }
  }

  function open(workspace, initialWorkdir) {
    initializePersistence();
    const next = admit(workspace, initialWorkdir);
    let entry = entries.get(next.workspaceId);
    if (!entry) {
      const runtime = config.createRuntime(next.workspaceRoot, {
        ...(next.defaultWorkdirRoot ? { defaultWorkdirRoot: next.defaultWorkdirRoot } : {}),
        ...(initialWorkdir ? { initialWorkdir } : {}),
        openPersistence: (values, open) => {
          if (!persistenceOutcome) persistenceOutcome = open(values);
          reportPersistenceReady();
          return persistenceOutcome;
        },
        wrapProvider,
        assertExecutionAllowed: () => {
          assertExecutionAllowed();
          if (transferReservations.has(next.workspaceId)) throw failure('A9_TRANSFER_BUSY', '文件配对转移正在执行。');
        },
        isTransferReserved: () => transferReservations.has(next.workspaceId),
        transferWorkspaces: conversationId => transferPort(next.workspaceId, conversationId),
        withTransferReservation: (conversationId, ids, operation) => withTransferReservation(next.workspaceId, conversationId, ids, operation),
        isProviderConfiguring: () => providerChanging,
        onSnapshotChanged: (change) => {
          if (typeof config.onSnapshotChanged === 'function') config.onSnapshotChanged({ ...change, workspaceId: next.workspaceId });
        },
      });
      entry = { ...next, runtime };
      if (providerSource && runtime.status === 'ready' && runtime.acceptProviderState) providerSource.shareProviderState(runtime.acceptProviderState);
      else if (runtime.status === 'ready' && runtime.shareProviderState) providerSource = runtime;
      entries.set(next.workspaceId, entry);
    }
    return entry;
  }

  function activate(workspace) {
    const entry = open(workspace);
    if (config.onActivate) config.onActivate(entry.workspaceRoot);
    activeId = entry.workspaceId;
    selectionClosed = false;
    return entry;
  }

  function getComposerMaxChars() {
    const providerMax = providerSource && typeof providerSource.getComposerMaxChars === 'function'
      ? providerSource.getComposerMaxChars()
      : providerSource && typeof providerSource.getSnapshot === 'function'
        ? providerSource.getSnapshot({ conversationPage: true })?.provider?.composerMaxChars
        : undefined;
    if (Number.isSafeInteger(providerMax) && providerMax >= 1_000 && providerMax <= 1_000_000) return providerMax;
    if (typeof config.getDataRoot === 'function') {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(config.getDataRoot(), 'a9-provider-config.v1.json'), 'utf8'));
        if (doc && Number.isSafeInteger(doc.composerMaxChars) && doc.composerMaxChars >= 1_000 && doc.composerMaxChars <= 1_000_000) {
          return doc.composerMaxChars;
        }
      } catch (_error) { /* Fall back to default when unconfigured or unreadable. */ }
    }
    return 128_000;
  }

  /**
   * ADR-0410：完全访问按工作区路径保存（宿主经 config.autoApprove 接入同一设置文件）。默认目录可以改名、
   * 关联到别处，空出的路径之后可能被新对话重新使用，所以标记要跟着目录走，不能留在旧路径上。
   */
  function clearAutoApproveOrFail(workspaceRoot, outcome) {
    if (!config.autoApprove) return;
    try { config.autoApprove.set(config.autoApprove.scopeFor(workspaceRoot), false); }
    catch (error) {
      throw failure('A9_AUTO_APPROVE_SAVE_FAILED', `${outcome}：无法清除该目录上残留的完全访问（${error && error.code || 'unknown'}）。`);
    }
  }
  function reportAutoApprove(code, step, error) {
    const entry = { code, detail: `${step}:${String(error && error.code || error && error.message || 'unknown').slice(0, 120)}` };
    if (typeof config.autoApprove.diagnostic === 'function') config.autoApprove.diagnostic(entry);
    else process.emitWarning(`${entry.code}: ${entry.detail}`, { code: entry.code });
  }
  function readWorkdirIdentity(workspace, allowMissing = false) {
    function directoryKey(directory) {
      const stat = fs.lstatSync(directory, { bigint: true, throwIfNoEntry: false });
      if (!stat) return null;
      if (!stat.isDirectory() || !stat.ino || canonical(fs.realpathSync(directory)) !== canonical(directory)) {
        throw failure('A9_WORKDIR_IDENTITY_CHANGED', '目录身份无法确认。');
      }
      return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    }
    try {
      const parent = directoryKey(path.dirname(workspace));
      const directory = directoryKey(workspace);
      return parent && (directory || allowMissing) ? { parent, directory } : null;
    } catch (_error) {
      // 源目录无法确认时仍可用关联恢复路径。失败回滚时不得恢复它的授权。
      return null;
    }
  }
  function hasWorkdirIdentity(workspace, expected) {
    if (!expected) return false;
    const current = readWorkdirIdentity(workspace, expected.directory === null);
    return current !== null && current.parent === expected.parent && current.directory === expected.directory;
  }
  /**
   * 改名或关联之前，先清除会随旧位置留下的完全访问；清除失败就不改名、不关联。
   * - 改名：清除新名字上残留的标记和旧路径的标记，改名完成后再把原来的选择写到新路径。
   * - 关联：离开默认目录时清除它的标记；离开普通工作区时不动，那里的其他对话不受影响。
   *   同时清除这个对话自己的完全访问；对话自己的权限模式在同一数据库事务里清除（ADR-0411），关联后沿用目标工作区的设置。
   * 逐项记录已经清除的标记，改名或关联没有完成时由调用方核对后放回。
   */
  function clearAutoApproveBeforeMove(operation, info, target, conversationId, cleared) {
    if (!config.autoApprove) return;
    const store = config.autoApprove;
    function clear(scope, kind) {
      const enabled = store.enabled(scope) === true;
      store.set(scope, false);
      if (enabled) cleared.push({ scope, kind });
    }
    try {
      if (operation === 'rename') clear(store.scopeFor(target), 'target');
      if (operation === 'rename' || info.origin === 'auto') clear(store.scopeFor(info.path), 'workspace');
      if (operation === 'link') clear(store.conversationScopeFor(conversationId), 'conversation');
    } catch (error) {
      const outcome = operation === 'rename' ? '目录没有改名' : '没有关联到新目录';
      throw failure('A9_AUTO_APPROVE_SAVE_FAILED', `${outcome}：无法清除完全访问（${error && error.code || 'unknown'}）。`);
    }
  }
  /** 仅向身份与绑定仍成立的位置放回完全访问。放回失败时保留请求审批并写诊断。 */
  function restoreAutoApprove(cleared, canRestore) {
    for (const { scope, kind } of cleared) {
      try {
        if (!canRestore(kind)) throw failure('A9_WORKDIR_IDENTITY_CHANGED', '目录身份或对话绑定无法确认。');
        config.autoApprove.set(scope, true);
      }
      catch (error) { reportAutoApprove('A9_AUTO_APPROVE_RESTORE_FAILED', 'restore', error); }
    }
  }
  /** 改名已经完成：原来开启的完全访问写到新路径。写入失败时新目录停在请求审批，并写诊断。 */
  function grantRenamedAutoApprove(cleared, target) {
    if (!cleared.some(item => item.kind === 'workspace')) return;
    try { config.autoApprove.set(config.autoApprove.scopeFor(target), true); }
    catch (error) { reportAutoApprove('A9_AUTO_APPROVE_CARRY_FAILED', 'write', error); }
  }

  function startDefaultConversation(prompt, mode) {
    assertExecutionAllowed();
    if (creatingDefault) throw failure('A9_WORKSPACE_SELECTION_BUSY', '正在创建默认目录对话。');
    creatingDefault = true;
    try {
      const store = manager();
      const root = getDefaultRoot();
      const workspace = reserveWorkdir(root, prompt, config.now ? config.now() : new Date(),
        config.normalizeConversationTitle, store.listReservedWorkspacePaths());
      // 新默认目录对话一律从请求审批开始：同名路径可能留着已改名或已删除对话的完全访问。清除失败就不创建。
      clearAutoApproveOrFail(workspace, '新对话没有创建');
      const entry = open(workspace, { version: 1, origin: 'auto', createdAt: null });
      if (config.onActivate) config.onActivate(entry.workspaceRoot);
      activeId = entry.workspaceId;
      selectionClosed = false;
      const conversationId = activeConversationIdOf(entry.runtime);
      if (mode !== undefined) entry.runtime.setMode(mode);
      return { runtime: entry.runtime, scope: { workspaceId: entry.workspaceId, conversationId }, workdir: entry.runtime.getWorkdirInfo() };
    } finally { creatingDefault = false; }
  }

  function assertWorkdirIdle(entry, conversationId, target) {
    const leave = entry.runtime.canLeaveWorkspace();
    if (!leave.allowed) throw failure('A9_CONVERSATION_BUSY', leave.reason);
    manager().assertWorkdirChangeAllowed(conversationId, canonical(entry.workspaceRoot), target && canonical(target));
  }
  async function changeWorkdir(scope, operation, value) {
    assertExecutionAllowed();
    const runtime = operation === 'link' ? resolveWorkdirLinkScope(scope) : resolve(scope);
    const entry = entries.get(scope.workspaceId);
    const info = runtime.getWorkdirInfo({ verifyIdentity: operation !== 'link' });
    if (operation === 'rename' && info.origin !== 'auto') throw failure('A9_WORKDIR_NOT_AUTO', '仅默认目录支持重命名。');
    assertWorkdirIdle(entry, scope.conversationId);
    const sourceIdentity = readWorkdirIdentity(info.path, info.origin === 'auto' && !info.created && !info.createdAt);
    // Block target-bound requests across picker/shutdown awaits.
    closing.add(entry.workspaceId);
    let targetEntry = null;
    let closed = false;
    let renamed = false;
    let committed = false;
    let identityChanged = false;
    let target;
    let targetIdentity;
    const clearedAutoApprove = [];
    try {
      if (operation === 'rename') {
        if (!info.created) throw failure('A9_WORKDIR_NOT_CREATED', '工作目录尚未创建。');
        const name = validateWorkdirName(value);
        if (pathOccupied(path.dirname(info.path), name, manager().listReservedWorkspacePaths())) {
          throw failure('A9_WORKDIR_NAME_CONFLICT', '目录名已存在或被预留。');
        }
        target = path.join(path.dirname(info.path), name);
        targetIdentity = readWorkdirIdentity(target, true);
      } else {
        const chosen = await value();
        if (!chosen) return { ok: false, cancelled: true };
        if (!fs.statSync(chosen).isDirectory()) throw failure('A9_WORKSPACE_INVALID', '关联目标必须是已存在目录。');
        target = identity(chosen).workspaceRoot;
      }
      assertWorkdirIdle(entry, scope.conversationId, target);
      clearAutoApproveBeforeMove(operation, info, target, scope.conversationId, clearedAutoApprove);
      const next = admit(target, operation === 'rename' ? { origin: 'auto' } : undefined, entry.workspaceId);
      targetEntry = entries.get(next.workspaceId);
      if (targetEntry && targetEntry !== entry) assertWorkdirIdle(targetEntry, activeConversationIdOf(targetEntry.runtime));
      const cleanup = await runtime.shutdown({ cancelPending: true });
      if (cleanup && ((cleanup.unresolved || []).length || (cleanup.leftToSystem || []).length)) throw failure('A9_WORKSPACE_CLEANUP_UNCONFIRMED', '工作区关闭未确认。');
      entries.delete(entry.workspaceId); closed = true;
      if (targetEntry && targetEntry !== entry) {
        const cleanupTarget = await targetEntry.runtime.shutdown({ cancelPending: true });
        if (cleanupTarget && ((cleanupTarget.unresolved || []).length || (cleanupTarget.leftToSystem || []).length)) throw failure('A9_WORKSPACE_CLEANUP_UNCONFIRMED', '目标工作区关闭未确认。');
        entries.delete(targetEntry.workspaceId);
      }
      // Recheck physical identity after closing and before moving any bytes.
      if (operation === 'rename') {
        verifyWorkdir(getDefaultRoot(), info.path);
        if (sourceIdentity && !hasWorkdirIdentity(info.path, sourceIdentity)) {
          throw failure('A9_WORKDIR_IDENTITY_CHANGED', '工作目录在关闭期间身份已变化。');
        }
        if (pathOccupied(path.dirname(target), path.basename(target), manager().listReservedWorkspacePaths())) {
          throw failure('A9_WORKDIR_NAME_CONFLICT', '目录名在关闭期间已被占用。');
        }
        fs.renameSync(info.path, target); renamed = true;
      } else if (identity(target).workspaceId !== next.workspaceId) {
        throw failure('A9_WORKDIR_IDENTITY_CHANGED', '关联目标在关闭期间身份已变化。');
      }
      try { manager().changeWorkdir(scope.conversationId, canonical(info.path), canonical(target), operation === 'rename'); }
      catch (error) {
        if (renamed) {
          try { fs.renameSync(target, info.path); renamed = false; }
          catch (_rollback) { throw failure('A9_WORKDIR_ROLLBACK_FAILED', '数据库更新失败且磁盘回滚未确认，请保留现场。'); }
        }
        throw error;
      }
      committed = true;
      if (operation === 'rename') grantRenamedAutoApprove(clearedAutoApprove, target);
      closing.delete(entry.workspaceId);
      const opened = activate(target);
      opened.runtime.activateConversation(scope.conversationId);
      return { ok: true, scope: { workspaceId: opened.workspaceId, conversationId: scope.conversationId }, workdir: opened.runtime.getWorkdirInfo() };
    } catch (error) {
      identityChanged = error?.code === 'A9_WORKDIR_IDENTITY_CHANGED';
      throw error;
    } finally {
      closing.delete(entry.workspaceId);
      if (!committed) restoreAutoApprove(clearedAutoApprove, (kind) => {
        if (renamed) return false;
        if (kind === 'target') {
          // 目标标记原来属于空出的名字。若名字已被别的工作区占用，不向它恢复标记。
          return targetIdentity?.directory === null && hasWorkdirIdentity(target, targetIdentity)
            && !pathOccupied(path.dirname(target), path.basename(target), manager().listReservedWorkspacePaths());
        }
        if (identityChanged || !hasWorkdirIdentity(info.path, sourceIdentity)) return false;
        const store = manager();
        if (store.getActiveConversationId(canonical(info.path)) !== scope.conversationId) return false;
        const workdir = store.getConversationMetadata(scope.conversationId).workdir;
        return workdir?.version === 1 && workdir.origin === info.origin;
      });
      if (closed && !committed && !renamed) {
        const restored = activate(info.path);
        restored.runtime.activateConversation(scope.conversationId);
        if (targetEntry && targetEntry !== entry && !entries.has(targetEntry.workspaceId)) open(targetEntry.workspaceRoot);
      }
    }
  }

  // Persisted (lowercased on Windows) path -> display casing, resolved once per path.
  const displayRoots = new Map();
  function directory() {
    initializePersistence();
    const paths = new Map();
    if (persistenceOutcome && persistenceOutcome.status === 'ready') {
      for (const workspace of persistenceOutcome.manager.listWorkspacePaths()) {
        if (!displayRoots.has(workspace)) displayRoots.set(workspace, displayCasing(workspace));
        paths.set(workspaceId(workspace), displayRoots.get(workspace));
      }
    }
    for (const entry of entries.values()) paths.set(entry.workspaceId, entry.workspaceRoot);
    const liveStatuses = ['running', 'cancelling', 'needs_approval', 'needs_input'];
    const liveStatus = (activity) => activity === 'waiting_approval' ? 'needs_approval'
      : activity === 'waiting_input' ? 'needs_input' : activity;
    return Array.from(paths, ([id, workspace]) => {
      const entry = entries.get(id);
      // A9-72: the left column reads bounded summaries only. Runtimes without a summary
      // (restricted or fake) keep the previous full-snapshot path.
      const snapshot = entry && (typeof entry.runtime.getDirectorySummary === 'function'
        ? entry.runtime.getDirectorySummary() : entry.runtime.getSnapshot({ conversationPage: true }));
      // A closed entry has no runtime. Expose the persisted identity without
      // opening it or asserting that the directory has been created on disk.
      const workdir = snapshot?.workdir || (!entry && autoWorkdir(workspace)?.origin === 'auto' ? { origin: 'auto' } : null);
      const activeList = snapshot ? (snapshot.conversations || []).filter(item => item.state === 'active') : [];
      const liveItem = activeList.find(item => liveStatuses.includes(liveStatus(item.activity)));
      const status = snapshot
        ? (liveStatuses.includes(snapshot.agentStatus)
          ? snapshot.agentStatus
          : liveItem ? liveStatus(liveItem.activity) : snapshot.agentStatus || snapshot.status)
        : 'closed';
      return { workspaceId: id, workspaceRoot: workspace, displayName: path.basename(workspace),
        ...(workdir ? { workdir } : {}),
        opened: Boolean(entry), active: id === activeId,
        status,
        activeConversationId: snapshot && snapshot.activeConversationId,
        canSwitch: snapshot ? Boolean(snapshot.conversationControls?.canActivate ?? snapshot.conversationControls?.canSwitch) : true,
        ...(snapshot && snapshot.writeSlot ? { writeSlot: snapshot.writeSlot } : {}),
        // Bounded summaries for the cross-workspace inbox; full facts stay behind scoped requests.
        conversations: activeList.slice(0, 32)
          .map(item => ({ sessionId: item.sessionId, title: item.title,
            activity: item.sessionId === snapshot.activeConversationId ? snapshot.agentStatus || item.activity : item.activity,
            updatedAt: item.updatedAt,
            settledAt: item.settledAt, lastVisitedAt: item.lastVisitedAt,
            lastCompletedAt: item.lastCompletedAt, lastActivityAt: item.lastActivityAt,
            hasDraft: item.hasDraft === true,
            ...(item.reminder ? { reminder: item.reminder } : {}),
            ...(item.attentionKey ? { attentionKey: item.attentionKey } : {}),
            ...(item.effectiveMode ? { effectiveMode: item.effectiveMode } : {}),
            ...(item.holdsWriteSlot ? { holdsWriteSlot: true } : {}) })),
      };
    });
  }

  // A9-74 (ADR-0358): reminders live in the shared state database, so they are found even when
  // the conversation's workspace is not resident (for example after a restart).
  function reminderRecords() {
    initializePersistence();
    if (!persistenceOutcome || persistenceOutcome.status !== 'ready') return [];
    return persistenceOutcome.manager.listConversationReminders();
  }
  function displayRootOf(workspace) {
    if (!displayRoots.has(workspace)) displayRoots.set(workspace, displayCasing(workspace));
    return displayRoots.get(workspace);
  }
  /** Due, unacknowledged reminders from every workspace, newest first and bounded. */
  function dueReminders() {
    return reminderRecords().filter(item => item.reminder.status === 'due')
      .sort((a, b) => String(b.reminder.firedAt).localeCompare(String(a.reminder.firedAt))).slice(0, 50)
      .map(item => {
        const root = displayRootOf(item.workspacePath);
        return { workspaceId: workspaceId(item.workspacePath), workspaceRoot: root, displayName: path.basename(root),
          sessionId: item.sessionId, title: item.title,
          reminder: { id: item.reminder.id, dueAt: item.reminder.dueAt, firedAt: item.reminder.firedAt } };
      });
  }
  function describeWorkspace(workspacePath) {
    return { workspaceId: workspaceId(workspacePath), displayName: path.basename(displayRootOf(workspacePath)) };
  }
  function markReminderDue(sessionId, reminderId, now) { return manager().markConversationReminderDue(sessionId, reminderId, now); }
  function markReminderNotified(sessionId, reminderId, now) { return manager().markConversationReminderNotified(sessionId, reminderId, now); }

  function resolve(scope) {
    const entry = entries.get(scope && scope.workspaceId);
    if (!entry || entry.workspaceId !== activeId || closing.has(entry.workspaceId) || closingAll) {
      throw failure('A9_SCOPE_STALE', '工作区查看目标已变化，请刷新后重试。');
    }
    // Revalidate aliases and shared Git identity before any scoped operation.
    if (admit(entry.workspaceRoot).workspaceId !== entry.workspaceId) throw failure('A9_SCOPE_STALE', '工作区目录身份已变化。');
    if (activeConversationIdOf(entry.runtime) !== scope.conversationId) throw failure('A9_SCOPE_STALE', '对话目标已变化，请刷新后重试。');
    return entry.runtime;
  }

  // Main-only readiness boundary: the captured runtime must still be resident
  // and available, even for restricted or workdir recovery scopes.
  function assertRuntimeAvailable(runtime) {
    const entry = Array.from(entries.values()).find(item => item.runtime === runtime);
    if (!entry || closing.has(entry.workspaceId) || closingAll) throw failure('A9_SCOPE_STALE', '工作区正在关闭或已被替换。');
    assertExecutionAllowed();
  }

  // Linking authorizes a new native-picker target and retains the source bytes.
  // It must remain available when the old root is absent or substituted. Only
  // this recovery action skips source filesystem identity; scope stays bound.
  function resolveWorkdirLinkScope(scope) {
    const entry = entries.get(scope && scope.workspaceId);
    if (!entry || entry.workspaceId !== activeId || closing.has(entry.workspaceId) || closingAll
      || !entry.runtime.getWorkdirConversationId || entry.runtime.getWorkdirConversationId() !== scope.conversationId) {
      throw failure('A9_SCOPE_STALE', '工作区或对话目标已变化，请刷新后重试。');
    }
    return entry.runtime;
  }

  // ADR-0406: the read-only a9.conversation.browse may name any resident workspace, so
  // a second pane can follow a background conversation without activating it. The
  // scope must still be that workspace's active conversation; the Runtime then checks
  // that the browsed target belongs to its canonical workspace. Nothing else uses this.
  function resolveBrowseScope(scope) {
    const entry = entries.get(scope && scope.workspaceId);
    if (entry && entry.workspaceId === activeId) return resolve(scope);
    if (!entry || closing.has(entry.workspaceId) || closingAll) {
      throw failure('A9_SCOPE_STALE', '工作区未驻留或正在关闭，请刷新后重试。');
    }
    let current;
    try { current = admit(entry.workspaceRoot); }
    catch (_error) { throw failure('A9_SCOPE_STALE', '工作区目录身份复核未通过，请刷新后重试。'); }
    if (current.workspaceId !== entry.workspaceId) throw failure('A9_SCOPE_STALE', '工作区目录身份已变化。');
    if (activeConversationIdOf(entry.runtime) !== scope.conversationId) throw failure('A9_SCOPE_STALE', '对话目标已变化，请刷新后重试。');
    return entry.runtime;
  }

  // ADR-0322: inbox timestamps may target any conversation in a resident workspace.
  function resolveInboxScope(scope) {
    const entry = entries.get(scope && scope.workspaceId);
    if (!entry || closing.has(entry.workspaceId) || closingAll) {
      throw failure('A9_SCOPE_STALE', '工作区未驻留或正在关闭，请刷新后重试。');
    }
    let current;
    try { current = admit(entry.workspaceRoot); }
    catch (_error) { throw failure('A9_SCOPE_STALE', '工作区目录身份复核未通过，请刷新后重试。'); }
    if (current.workspaceId !== entry.workspaceId) throw failure('A9_SCOPE_STALE', '工作区目录身份已变化。');
    return entry.runtime;
  }

  function assertProviderReconfigureAllowed() {
    if (transferReservations.size) throw failure('A9_TRANSFER_BUSY', '文件转移完成或停止后才能更改模型配置。');
    assertExecutionAllowed();
    if (Array.from(entries.values()).some(entry => entry.runtime.canLeaveWorkspace && !entry.runtime.canLeaveWorkspace().allowed)
      || (persistenceOutcome?.status === 'ready' && persistenceOutcome.manager.listPendingQuestionConversationIds().length)) {
      throw failure('A9_PROVIDER_RECONFIGURE_BUSY', '请先处理所有工作区的待答问询，并完成或停止任务、队列及后台进程，再修改全应用模型配置。');
    }
  }

  /** The global settings host mirrors the newest Provider facts so they survive closing every workspace. */
  function mirrorProviderState(source) {
    if (providerHost && source && source !== providerHost && source.status === 'ready' && source.shareProviderState) {
      source.shareProviderState(providerHost.acceptProviderState);
    }
  }

  async function configureProvider(runtime, values) {
    assertProviderReconfigureAllowed();
    providerChanging = true;
    try { return await runtime.configureProvider(values); }
    finally {
      // Even a failed probe may have saved a new fail-closed configuration.
      if (runtime.status === 'ready' && runtime.shareProviderState) {
        providerSource = runtime;
        for (const entry of entries.values()) if (entry.runtime !== runtime && entry.runtime.status === 'ready' && entry.runtime.acceptProviderState) runtime.shareProviderState(entry.runtime.acceptProviderState);
        mirrorProviderState(runtime);
      }
      providerChanging = false;
    }
  }

  /** A scoped manual probe updates only its Runtime; it then holds the newest probe result. */
  async function probeProvider(runtime) {
    const revision = ++scopedProbeRevision;
    const result = await runtime.probeProvider();
    if (revision === scopedProbeRevision && runtime.status === 'ready' && runtime.shareProviderState && entries.get(activeId)?.runtime === runtime) {
      providerSource = runtime;
      mirrorProviderState(runtime);
    }
    return result;
  }

  // ADR-0414: Provider settings are application-wide. Without an active workspace they are read, saved
  // and probed through the global settings host, which never opens the state database or a workspace.
  // While a workspace is active the request must carry that workspace's scope (ADR-0319 unchanged).
  function globalProviderHost() {
    if (!providerHost) {
      if (typeof config.createProviderHost !== 'function') throw failure('A9_PROVIDER_SETTINGS_UNAVAILABLE', '全局模型设置不可用。');
      providerHost = config.createProviderHost({ wrapProvider, isProviderConfiguring: () => providerChanging });
      mirrorProviderState(providerSource);
      if (!providerSource && providerHost.hasProviderState()) providerSource = providerHost;
    }
    return providerHost;
  }
  function assertNoActiveWorkspace() {
    if (entries.has(activeId)) {
      throw failure('A9_SCOPE_REQUIRED', '已打开工作区：请在该工作区的设置中修改或测试模型连接。');
    }
  }
  async function configureProviderUnscoped(values) {
    assertNoActiveWorkspace();
    assertProviderReconfigureAllowed();
    const host = globalProviderHost();
    providerChanging = true;
    try { return await host.configureProvider(values); }
    finally {
      // Resident Runtimes (none is active here) take the saved settings the same way siblings do.
      if (host.hasProviderState()) {
        providerSource = host;
        for (const entry of entries.values()) if (entry.runtime.status === 'ready' && entry.runtime.acceptProviderState) host.shareProviderState(entry.runtime.acceptProviderState);
      }
      providerChanging = false;
    }
  }
  async function probeProviderUnscoped() {
    assertNoActiveWorkspace();
    assertExecutionAllowed();
    const host = globalProviderHost();
    const revision = scopedProbeRevision;
    return host.probeProvider({
      isCurrent: () => revision === scopedProbeRevision,
      onProbed: probe => {
        providerSource = host;
        // A workspace can open while the global request is on the wire. Share only
        // the measurement so its loaded conversations and queues stay intact.
        for (const { runtime } of entries.values()) {
          if (runtime.status === 'ready') runtime.acceptProviderState?.({ providerProbe: probe }, { probeOnly: true });
        }
      },
    });
  }
  /** Read-only: the saved global settings, key storage state and latest probe; creates no file. */
  function providerSnapshot() {
    return globalProviderHost().getProviderSnapshot();
  }

  async function close(id, shutdownOptions) {
    const entry = entries.get(id);
    if (!entry || closing.has(id) || providerChanging || transferReservations.has(id)) throw failure('A9_WORKSPACE_UNAVAILABLE', '工作区未打开或正在处理其他操作。');
    closing.add(id);
    try {
      const result = await entry.runtime.shutdown({ ...shutdownOptions, cancelPending: true });
      // A Runtime that still holds its workspace lock never loses its entry, even if it
      // reported nothing unresolved (ADR-0346).
      const lockKept = typeof entry.runtime.isWorkspaceLockReleased === 'function' && !entry.runtime.isWorkspaceLockReleased();
      if (lockKept || (result && ((result.unresolved || []).length || (shutdownOptions?.stopManaged !== false && (result.leftToSystem || []).length)))) {
        throw failure('A9_WORKSPACE_CLEANUP_UNCONFIRMED', '工作区清理尚未确认，已保留入口和诊断。');
      }
      entries.delete(id);
      if (activeId === id) activeId = entries.keys().next().value || null;
      selectionClosed = !activeId;
      return { ok: true, activeWorkspaceId: activeId };
    } finally { closing.delete(id); }
  }

  async function shutdown(options) {
    if (providerChanging) throw failure('A9_APPLICATION_BUSY', '模型配置仍在验证，请完成后再退出。');
    closingAll = true;
    try {
      const runtimes = Array.from(entries.values(), entry => entry.runtime);
      const results = await Promise.allSettled(runtimes.map(runtime => runtime.shutdown({ ...options, cancelPending: true })));
      const summary = { unresolved: [], leftToSystem: [], stopped: [] };
      results.forEach((result, index) => {
        if (result.status === 'rejected') summary.unresolved.push(`workspace ${index + 1}: shutdown failed`);
        else {
          for (const key of Object.keys(summary)) summary[key].push(...(result.value && result.value[key] || []));
          const runtime = runtimes[index];
          if (typeof runtime.isWorkspaceLockReleased === 'function' && !runtime.isWorkspaceLockReleased()
            && !(result.value && (result.value.unresolved || []).length)) summary.unresolved.push(`workspace ${index + 1}: workspace lock remains held`);
        }
      });
      return summary;
    } finally { closingAll = false; }
  }

  return { reminderRecords, dueReminders, describeWorkspace, markReminderDue, markReminderNotified,
    admit, open, activate, startDefaultConversation, getComposerMaxChars, changeWorkdir, resolve, resolveWorkdirLinkScope, resolveInboxScope, resolveBrowseScope, assertRuntimeAvailable, directory, configureProvider, close, shutdown,
    probeProvider, configureProviderUnscoped, probeProviderUnscoped, providerSnapshot,
    getActive: () => entries.get(activeId) || null,
    getById: id => entries.get(id) || null,
    get size() { return entries.size; },
    get selectionClosed() { return selectionClosed; },
    accounting: () => ({ ...accounting, reportedTokens: accounting.usageReports ? { ...accounting.reportedTokens } : null }),
  };
}

module.exports = { createA9WorkspaceRegistry, workspaceId, displayCasing, activeConversationIdOf };
