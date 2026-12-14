import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseDecisions, changedAccepted, adrImmutableBody } from './adr_sections.mjs';

export const sha256 = data => createHash('sha256').update(data).digest('hex');
export const defaultBase = 'refs/remotes/staging/main';
const limit = 16 * 1024 * 1024;
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const decode = data => new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(data);
const fail = code => { throw new Error(code); };
export const gitPrefix = ['--no-pager', '--no-optional-locks', '--no-replace-objects',
  '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'diff.ignoreSubmodules=none'];
export const offline = { GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' };
const diffFlags = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=none'];
export const checkArgs = (m, h) => [...gitPrefix, 'diff', '--check', ...diffFlags, m, h, '--'];

// Repository-scoped variables exported by Git hooks must not follow a cwd switch
// into another worktree (or a verification fixture). Keep user/system config.
export function gitEnvironment() {
  const env = { ...process.env, ...offline };
  for (const key of Object.keys(env)) {
    if (/^GIT_(?:DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|INTERNAL_SUPER_PREFIX|SHALLOW_FILE|GRAFT_FILE|REPLACE_REF_BASE|NAMESPACE|CONFIG(?:_PARAMETERS|_COUNT|_(?:KEY|VALUE)_\d+)?)$/i.test(key)) delete env[key];
  }
  return env;
}

export function safe(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/authorization\s*[:=].*|https?:\/\/\S+|(?:token|password|secret|api_?key)\s*[:=]\s*\S+|(?:\/Users\/|\/home\/|[A-Za-z]:\\)\S+/gi, '[redacted]')
    .slice(0, 240);
}

export function git(root, args, optional = false) {
  const result = spawnSync('git', [...gitPrefix, ...args], {
    cwd: root, shell: false, env: gitEnvironment(), maxBuffer: limit,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.signal) fail('GIT_IO_FAILED');
  if (optional && result.status === 1) return null;
  if (result.status !== 0) fail('GIT_' + args[0].toUpperCase() + '_FAILED');
  return decode(result.stdout);
}

function oid(value) {
  if (!oidPattern.test(value)) fail('GIT_OID_INVALID');
  return value;
}
function verify(root, ref) {
  const id = oid(git(root, ['rev-parse', '--verify', '--end-of-options', ref]).trim());
  if (git(root, ['cat-file', '-t', id]).trim() !== 'commit') fail('COMMIT_REQUIRED');
  return id;
}
export function resolveRef(root, input) {
  if (oidPattern.test(input)) {
    if (verify(root, input) !== input) fail('OID_MISMATCH');
    return { input, ref: null, oid: input };
  }
  if (!input || input.startsWith('-') || /[\s~^:?*[\]\\]|@{|\.{2}|\/\//.test(input)) fail('REF_INVALID');
  const candidates = input.startsWith('refs/') ? [input]
    : ['refs/heads/' + input, 'refs/remotes/' + input, 'refs/tags/' + input];
  const found = candidates.filter(ref => git(root, ['show-ref', '--verify', '--quiet', '--', ref], true) !== null);
  if (found.length !== 1 || !/^refs\/(heads|remotes)\//.test(found[0])) fail('REF_MISSING_OR_AMBIGUOUS');
  return { input, ref: found[0], oid: verify(root, found[0]) };
}

function ancestor(root, b, h) {
  return oid(git(root, ['merge-base', '--all', b, h]).trim());
}
function fields(value) {
  if (!value) return [];
  if (!value.endsWith('\0')) fail('GIT_TRUNCATED');
  return value.slice(0, -1).split('\0');
}
export function parseDiff(value) {
  const tokens = fields(value);
  const changes = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];
    if (!/^(?:[AMDT]|[RC](?:0\d\d|100))$/.test(status)) fail('GIT_STATUS_INVALID');
    const paths = [tokens[i++]];
    if (/^[RC]/.test(status)) paths.push(tokens[i++]);
    if (!paths[0] || (status.length > 1 && !paths[1])) fail('GIT_PATH_MISSING');
    changes.push({ status, paths });
  }
  return changes;
}
const diff = (root, ...range) => parseDiff(git(root, ['diff', '--name-status', '-z', '--find-renames',
  ...diffFlags, ...range, '--']));
export const pathsOf = changes => [...new Set(changes.flatMap(change => change.paths))].sort();
function dirty(root, head) {
  if (git(root, ['ls-files', '-u', '-z'])) fail('INDEX_UNMERGED');
  const untracked = fields(git(root, ['ls-files', '--others', '--exclude-standard', '-z']));
  if (untracked.includes('')) fail('UNTRACKED_INVALID');
  return { cached: diff(root, '--cached', head), unstaged: diff(root),
    untracked: untracked.map(path => ({ status: 'A', paths: [path] })) };
}
export function identity(root, input = defaultBase) {
  if (git(root, ['rev-parse', '--is-shallow-repository']).trim() !== 'false'
    || git(root, ['config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$'], true) !== null) {
    fail('GIT_HISTORY_INCOMPLETE');
  }
  if (realpathSync(git(root, ['rev-parse', '--show-toplevel']).slice(0, -1)) !== realpathSync(root)) fail('ROOT_MISMATCH');
  const base = resolveRef(root, input);
  const head = verify(root, 'HEAD');
  const tree = oid(git(root, ['rev-parse', '--verify', '--end-of-options', head + '^{tree}']).trim());
  const branch = git(root, ['symbolic-ref', '-q', 'HEAD'], true)?.trim() ?? null;
  const changes = dirty(root, head);
  return { head, tree, branch, base, clean: !Object.values(changes).some(rows => rows.length), changes };
}

export function blob(root, tree, path) {
  const entries = tree ? git(root, ['ls-tree', '-z', tree, '--', path])
    : git(root, ['ls-files', '--stage', '-z', '--', path]);
  if (!entries) return null;
  if (!/^100(?:644|755) /.test(entries)) fail('BLOB_NOT_REGULAR');
  return git(root, ['cat-file', 'blob', (tree ?? '') + ':' + path]);
}
export function regular(root, path) {
  const file = join(root, path);
  return existsSync(file) && lstatSync(file).isFile() && realpathSync(file) === join(realpathSync(root), path);
}
export function localText(root, path) {
  const file = join(root, path);
  if (!existsSync(file)) return null;
  if (!regular(root, path) || lstatSync(file).size > limit) fail('LOCAL_INPUT_UNSAFE');
  return decode(readFileSync(file));
}
const docs = ['docs/DECISIONS.md', 'docs/DECISIONS_INDEX.md'];
function readDocs(read) {
  const [body, index] = docs.map(read);
  const parsed = parseDecisions(body ?? '', index);
  if (body === null) parsed.failures.push({ kind: 'adr', reason: 'BODY_MISSING' });
  return parsed;
}
function definitions(previous, current) {
  const added = [];
  for (const [id, section] of current.sections) {
    if (!previous.sections.has(id)) added.push({ id: 'ADR-' + id,
      title: safe(section.split('\n', 1)[0]).slice(0, 140), sha256: sha256(adrImmutableBody(section)) });
  }
  return added;
}
function discover(root, peers, excluded, warnings) {
  if (peers.length) return peers.map(input => resolveRef(root, input));
  const rows = [];
  try {
    const remote = git(root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/remotes/staging/']);
    for (const line of remote.split('\n').filter(Boolean)) {
      const [ref, id, symbolic] = line.split('\0');
      if (symbolic) excluded.push({ ref, reason: 'SYMBOLIC' });
      else rows.push({ ref, oid: oid(id) });
    }
  } catch { warnings.push({ reason: 'STAGING_REFS_UNKNOWN', level: 'UNKNOWN' }); }
  try {
    const list = git(root, ['worktree', 'list', '--porcelain', '-z']);
    for (const block of list.split('\0\0').filter(Boolean)) {
      const parts = block.split('\0');
      const path = parts[0].slice('worktree '.length);
      const ref = parts.find(p => p.startsWith('branch '))?.slice(7) ?? 'detached-' + sha256(path).slice(0, 8);
      if (parts.some(p => /^(bare|prunable)/.test(p)) || !existsSync(path)) {
        excluded.push({ ref, reason: 'INACTIVE_WORKTREE' });
      } else if (realpathSync(path) !== realpathSync(root)) {
        rows.push({ ref, path, oid: oid(parts.find(p => p.startsWith('HEAD '))?.slice(5)) });
      }
    }
  } catch { warnings.push({ reason: 'WORKTREES_UNKNOWN', level: 'UNKNOWN' }); }
  return rows;
}

export function snapshot(root, input, peers = []) {
  const { changes, ...before } = identity(root, input);
  const { head, base } = before;
  const b = base.oid;
  const m = ancestor(root, b, head);
  const sources = { committed: diff(root, m, head), ...changes };
  const cache = new Map();
  function at(id) {
    if (!cache.has(id)) cache.set(id, readDocs(path => blob(root, id, path)));
    return cache.get(id);
  }
  const errors = [], warnings = [], excluded = [], scans = [], conflicts = [];
  function scan(ref, id, from, delta, layers, current = false) {
    const paths = pathsOf(Object.values(delta).flat());
    const additions = [];
    for (const [layer, parsed] of layers) {
      const issues = [...parsed.failures, ...changedAccepted(at(from).sections, parsed.sections)
        .map(number => ({ kind: 'adr-immutability', reason: 'Accepted ADR-' + number + ' changed' }))];
      for (const issue of issues) (current ? errors : warnings).push({ ref, layer, level: 'HIGH', ...issue });
      for (const item of definitions(at(from), parsed)) {
        if (!additions.some(a => a.id === item.id && a.sha256 === item.sha256)) additions.push({ ...item, layer });
      }
    }
    const row = { ref, oid: id, from, aliases: [], paths, additions,
      sources: Object.fromEntries(Object.entries(delta).map(([key, records]) => [key, pathsOf(records)])) };
    scans.push(row);
    return row;
  }
  function overlays(path, delta) {
    const layers = [];
    if (pathsOf(delta.cached).some(p => docs.includes(p))) layers.push(['index', readDocs(p => blob(path, null, p))]);
    if (pathsOf([...delta.unstaged, ...delta.untracked]).some(p => docs.includes(p))) {
      layers.push(['working', readDocs(p => localText(path, p))]);
    }
    return layers;
  }
  const currentLayers = overlays(root, changes);
  const current = scan('HEAD', head, m, sources, [['commit', at(head)], ...currentLayers], true);
  if (current.paths.includes('AGENTS.md') && !current.additions.length) errors.push({ reason: 'AGENTS_REQUIRES_NEW_ADR' });
  for (const [layer, parsed] of currentLayers) {
    for (const id of changedAccepted(at(head).sections, parsed.sections)) {
      if (!at(m).sections.has(id)) errors.push({ layer, reason: 'Accepted ADR-' + id + ' differs from HEAD' });
    }
  }
  const workingPaths = pathsOf(Object.values(changes).flat());
  const tips = new Map([[head, current]]);
  const advances = new Map();
  function advance(from) {
    if (from === b || advances.has(from)) return;
    advances.set(from, scan('base', b, from, { committed: diff(root, from, b) }, [['commit', at(b)]]));
  }
  advance(m);
  for (const { ref, input: alias, oid: id, path } of discover(root, peers, excluded, warnings)) {
    const name = ref ?? alias;
    try {
      if (path && (verify(path, 'HEAD') !== id
        || realpathSync(git(path, ['rev-parse', '--show-toplevel']).slice(0, -1)) !== realpathSync(path))) fail('PEER_MOVED');
      const overlay = path ? dirty(path, id) : {};
      const hasDirty = Object.values(overlay).some(rows => rows.length);
      const from = ancestor(root, b, id);
      const distance = Number(git(root, ['rev-list', '--first-parent', '--count', from + '..' + b]).trim());
      if (!Number.isSafeInteger(distance)) fail('DISTANCE_INVALID');
      const reason = id === b ? 'BASE' : id === head ? 'HEAD' : from === id ? 'MERGED'
        : !peers.length && distance > 32 ? 'STALE' : null;
      if (reason) excluded.push({ ref: name, oid: id, from, distance, reason });
      else if (tips.has(id)) tips.get(id).aliases.push(name);
      else {
        const tip = scan(name, id, from, { committed: diff(root, from, id) }, [['commit', at(id)]]);
        tip.distance = distance;
        tips.set(id, tip);
        advance(from);
      }
      if (hasDirty) scan(name + ' (dirty)', id, id, overlay, overlays(path, overlay));
    } catch {
      if (peers.length) fail('PEER_UNREADABLE');
      warnings.push({ ref: name, oid: id, reason: 'PEER_UNREADABLE', level: 'UNKNOWN' });
    }
  }
  for (const [i, left] of scans.entries()) {
    for (const right of scans.slice(i + 1)) {
      // Never compare a commit to its own overlay. Independent edits in
      // two worktrees at that commit still need to be compared to each other.
      const sameTip = left.oid === right.oid;
      if (sameTip && (!right.ref.endsWith(' (dirty)') || (left !== current && !left.ref.endsWith(' (dirty)')))) continue;
      const baseline = [left, right].find(s => s.ref === 'base');
      const other = left === baseline ? right : left;
      if (baseline && advances.get(other.from) !== baseline) continue;
      const paths = (sameTip && left === current ? workingPaths : left.paths).filter(p => right.paths.includes(p));
      const collisions = left.additions.flatMap(a => right.additions
        .filter(c => c.id === a.id && c.sha256 !== a.sha256)
        .map(c => ({ id: a.id, left: a, right: c })));
      if (!paths.length && !collisions.length) continue;
      const conflict = { left: left.ref, right: right.ref, paths, collisions,
        level: collisions.length ? 'HIGH' : 'WARNING', mergeable: 'UNKNOWN' };
      conflicts.push(conflict);
      if (baseline && other === current && collisions.length) errors.push({ reason: 'BASE_ADR_COLLISION' });
    }
  }
  return { before, merge_base: m, sources, sources_sha256: sha256(JSON.stringify(sources)),
    remote_freshness: 'UNKNOWN', policy: peers.length ? 'explicit' : 'staging + worktrees (first-parent <= 32)',
    scans, excluded, conflicts, errors, warnings };
}
