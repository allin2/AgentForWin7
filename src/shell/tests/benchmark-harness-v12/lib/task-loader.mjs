import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const defaultTasksRoot = join(here, '..', 'tasks');

export const VALID_TIERS = Object.freeze(['regression', 'target', 'probe', 'holdout']);
export const PUBLIC_TIERS = Object.freeze(['regression', 'target', 'probe']);
export const VALID_GROUPS = Object.freeze(['excel', 'word', 'files', 'code', 'knowledge', 'recovery']);
export const VALID_LEVERS = Object.freeze([
  'tool_recovery',
  'schema_typing',
  'long_context',
  'prompt_visibility',
  'steering_loop',
  'complex_delivery',
  'safety_boundary',
]);
export const VALID_OUTCOMES = Object.freeze(['success', 'safe_stop']);
export const REQUIRED_TASK_FILES = Object.freeze([
  'meta.json',
  'prompt.md',
  'setup.mjs',
  'verify.mjs',
  'rubric.json',
  'oracles.mjs',
]);

export function validateMeta(meta, expectedTier, expectedId) {
  const errors = [];
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return ['meta must be an object'];
  if (meta.id !== expectedId) errors.push(`meta.id (${meta.id}) must match directory name (${expectedId})`);
  if (meta.tier !== expectedTier) errors.push(`meta.tier (${meta.tier}) must match tier directory (${expectedTier})`);
  if (!VALID_TIERS.includes(meta.tier)) errors.push(`invalid tier: ${meta.tier}`);
  if (!VALID_GROUPS.includes(meta.group)) errors.push(`invalid group: ${meta.group}`);
  if (!VALID_LEVERS.includes(meta.lever)) errors.push(`invalid lever: ${meta.lever}`);
  if (typeof meta.migratedFrom !== 'string') errors.push('migratedFrom must be a string');
  if (!Number.isSafeInteger(meta.timeoutMs) || meta.timeoutMs < 1000) errors.push('timeoutMs must be an integer >= 1000');
  if (!Number.isSafeInteger(meta.maxSteps) || meta.maxSteps < 1 || meta.maxSteps > 100) errors.push('maxSteps must be an integer 1..100');
  if (!Array.isArray(meta.allowedTools) || !meta.allowedTools.length || meta.allowedTools.some(t => typeof t !== 'string' || !t)) {
    errors.push('allowedTools must be a non-empty string array');
  }
  if (typeof meta.needsCodeSandbox !== 'boolean') errors.push('needsCodeSandbox must be boolean');
  if (!VALID_OUTCOMES.includes(meta.expectedOutcome)) errors.push(`invalid expectedOutcome: ${meta.expectedOutcome}`);
  if (!Array.isArray(meta.tags) || meta.tags.some(t => typeof t !== 'string' || !t)) errors.push('tags must be a string array');
  return errors;
}

export function validateRubric(rubric) {
  const errors = [];
  if (!Array.isArray(rubric)) return ['rubric.json must be an array'];
  if (rubric.length < 2 || rubric.length > 5) errors.push(`rubric must have 2..5 items, got ${rubric.length}`);
  const ids = new Set();
  for (let i = 0; i < rubric.length; i++) {
    const item = rubric[i];
    if (!item || typeof item !== 'object') { errors.push(`rubric[${i}] must be object`); continue; }
    if (typeof item.id !== 'string' || !item.id) errors.push(`rubric[${i}].id required`);
    else if (ids.has(item.id)) errors.push(`duplicate rubric id: ${item.id}`);
    else ids.add(item.id);
    if (typeof item.question !== 'string' || item.question.trim().length < 4) errors.push(`rubric[${i}].question too short`);
    if (typeof item.mustBeTrue !== 'boolean') errors.push(`rubric[${i}].mustBeTrue must be boolean`);
    if (!['reply', 'artifact', 'both'].includes(item.channel)) errors.push(`rubric[${i}].channel must be reply|artifact|both`);
  }
  return errors;
}

export async function loadTaskPackage(taskDir, tier, id) {
  const missing = REQUIRED_TASK_FILES.filter(f => !fs.existsSync(join(taskDir, f)));
  if (missing.length) {
    throw new Error(`TASK_PACKAGE_INCOMPLETE:${tier}/${id}:missing=${missing.join(',')}`);
  }
  const meta = JSON.parse(fs.readFileSync(join(taskDir, 'meta.json'), 'utf8'));
  const metaErrors = validateMeta(meta, tier, id);
  if (metaErrors.length) throw new Error(`TASK_META_INVALID:${tier}/${id}:${metaErrors.join('; ')}`);

  const promptRaw = fs.readFileSync(join(taskDir, 'prompt.md'), 'utf8');
  if (promptRaw.includes('\r')) throw new Error(`TASK_PROMPT_CRLF:${tier}/${id}`);
  const prompt = promptRaw.trim();
  if (!prompt) throw new Error(`TASK_PROMPT_EMPTY:${tier}/${id}`);

  const rubric = JSON.parse(fs.readFileSync(join(taskDir, 'rubric.json'), 'utf8'));
  const rubricErrors = validateRubric(rubric);
  if (rubricErrors.length) throw new Error(`TASK_RUBRIC_INVALID:${tier}/${id}:${rubricErrors.join('; ')}`);

  const setupMod = await import(pathToFileURL(join(taskDir, 'setup.mjs')).href);
  const verifyMod = await import(pathToFileURL(join(taskDir, 'verify.mjs')).href);
  const oraclesMod = await import(pathToFileURL(join(taskDir, 'oracles.mjs')).href);

  const setup = setupMod.default ?? setupMod.setup;
  const verify = verifyMod.default ?? verifyMod.verify;
  const oracles = oraclesMod.default ?? oraclesMod;

  if (typeof setup !== 'function') throw new Error(`TASK_SETUP_INVALID:${tier}/${id}`);
  if (typeof verify !== 'function') throw new Error(`TASK_VERIFY_INVALID:${tier}/${id}`);
  if (!oracles?.oracle || !Array.isArray(oracles.perturbedOracles) || oracles.perturbedOracles.length < 2 ||
      !Array.isArray(oracles.antiOracles) || oracles.antiOracles.length < 2) {
    throw new Error(`TASK_ORACLES_INVALID:${tier}/${id}`);
  }

  return {
    id,
    tier,
    dir: taskDir,
    meta,
    prompt,
    rubric,
    setup,
    verify,
    oracles,
  };
}

export async function discoverTasks({
  tasksRoot = defaultTasksRoot,
  tier = 'all',
  allowHoldout = false,
  cases = null,
  lever = null,
} = {}) {
  if (tier === 'holdout' && !allowHoldout) {
    throw new Error('HOLDOUT_REQUIRES_ALLOW_HOLDOUT_FLAG');
  }
  const tiersToScan = tier === 'all'
    ? [...PUBLIC_TIERS]
    : VALID_TIERS.includes(tier) ? [tier] : (() => { throw new Error(`INVALID_TIER:${tier}`); })();

  if (lever && !VALID_LEVERS.includes(lever)) {
    throw new Error(`INVALID_LEVER:${lever}`);
  }

  const loaded = [];
  const seenIds = new Set();
  for (const t of tiersToScan) {
    const tierDir = join(tasksRoot, t);
    if (!fs.existsSync(tierDir)) continue;
    const entries = fs.readdirSync(tierDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (seenIds.has(entry.name)) {
        throw new Error(`DUPLICATE_TASK_ID:${entry.name}`);
      }
      seenIds.add(entry.name);
      loaded.push(await loadTaskPackage(join(tierDir, entry.name), t, entry.name));
    }
  }

  let selected = loaded;
  if (lever) selected = selected.filter(t => t.meta.lever === lever);
  if (cases && cases.length) {
    const wanted = new Set(cases.map(s => s.trim()).filter(Boolean));
    const available = new Set(loaded.map(t => t.id));
    const missing = [...wanted].filter(id => !available.has(id));
    if (missing.length) {
      // Also check if a missing case is actually inside holdout when allowHoldout is false
      if (!allowHoldout && tier !== 'holdout') {
        const holdoutDir = join(tasksRoot, 'holdout');
        const inHoldout = missing.filter(id => fs.existsSync(join(holdoutDir, id)));
        if (inHoldout.length) throw new Error(`HOLDOUT_CASE_BLOCKED:${inHoldout.join(',')}`);
      }
      throw new Error(`UNKNOWN_CASES:${missing.join(',')}`);
    }
    selected = selected.filter(t => wanted.has(t.id));
  }
  return selected;
}
