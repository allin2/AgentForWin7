type Fields = Record<string, any>;
type Redact = (text: string) => string;

interface ObservationReference {
  path?: string;
  startLine?: number;
  logPaths?: { stdout: string; stderr: string };
  hint?: string;
  executionError?: boolean;
}

const encode = JSON.stringify;
const omittedBlock = '[不可信数据块已省略]';
const marker = '\n…[已省略]…\n';
const fits = (value: unknown, limit: number) => encode(value).length <= limit;

/** Never expose part of a producer's data envelope, even after redaction. */
export function redactObservation(value: any, redact?: Redact): any {
  if (typeof value === 'string') {
    const safe = redact ? redact(value) : value;
    if (/<\/?untrusted_/i.test(value)) {
      const block = /^<(untrusted_[a-z_]+)>\n([^<>]*)\n<\/\1>$/.exec(value);
      if (!block || safe !== value) return omittedBlock;
      // Escaping can hide a credential from a scan of the outer JSON string.
      // Validate decoded strings only. Never re-emit the inner JSON as instructions.
      if (redact && block[1] !== 'untrusted_browser_data' && block[2].includes('\\')) {
        let sensitive = false;
        try {
          JSON.parse(block[2], (key, item) => {
            if (redact(key) !== key || (typeof item === 'string' && redact(item) !== item)) sensitive = true;
            return item;
          });
        } catch { return omittedBlock; }
        if (sensitive) return omittedBlock;
      }
    }
    return safe;
  }
  if (Array.isArray(value)) return value.map(item => redactObservation(item, redact));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactObservation(item, redact)]));
  }
  return value;
}

function longest(count: number, accept: (n: number) => boolean): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const n = Math.ceil((lo + hi) / 2);
    if (accept(n)) lo = n;
    else hi = n - 1;
  }
  return lo;
}

// Quotation marks are already charged in the empty stream skeleton.
function stream(text: string, budget: number): string {
  if (!text || encode(text).length - 2 <= budget) return text;
  const body = budget - (encode(marker).length - 2);
  if (body < 0 || text.includes('<untrusted_')) return '';
  // A single control character may cost six JSON characters. Give the tail
  // two thirds of the encoded budget plus any unused prefix space.
  const headBudget = Math.floor(body / 3);
  const head = safePrefix(text, longest(Math.min(text.length, headBudget),
    n => encode(safePrefix(text, n)).length - 2 <= headBudget));
  const tailBudget = body - (encode(head).length - 2);
  const tail = (n: number) => {
    const start = text.length - n;
    return text.slice(/[\uDC00-\uDFFF]/.test(text[start]) ? start + 1 : start);
  };
  return head + marker + tail(longest(Math.min(text.length, tailBudget), n => encode(tail(n)).length - 2 <= tailBudget));
}

const critical = [
  'status', 'exitCode', 'timedOut', 'residueRisk', 'cancelled', 'cleanupRequired', 'processTreeReaped',
  'code', 'success', 'ok', 'noOp', 'partialSuccess', 'partial', 'rollbackAvailable', 'undoAvailable',
  'changed', 'created', 'replaced', 'deleted', 'moved', 'copied', 'bytesWritten', 'outsideWorkspace',
  'published', 'targetPublished', 'sourceDeleted', 'sourceRemoved', 'zipPublished', 'manifestPublished',
  'recovery', 'checkpointStatus', 'cleanupCode', 'phase', 'ownershipState', 'recoveryStatus',
  'outputProtocolVersion', 'truncated', 'nextStart', 'nextCursor', 'oldestCursor', 'handleId',
];
const details = [
  'residualTemporary', 'residualTemporaries', 'persistenceError', 'transferId',
  'verification', 'verificationSummary', 'rollback', 'recoverableVia', 'permanent',
  'changedCount', 'failedCount', 'skippedCount', 'succeededCount', 'counts',
  'logPaths', 'schemaVersion', 'path', 'relativePath', 'format', 'startLine', 'totalLines', 'truncationReasons', 'encoding',
  'totalEntries', 'totalMatches', 'total', 'start', 'fileSha256', 'contentSha256', 'leftSha256', 'rightSha256',
  'planId', 'planSha256', 'outputSha256', 'checkpointId', 'rawStdoutBytes', 'rawStderrBytes',
  'outputSummary', 'limits', 'limitations', 'destination', 'outputPath', 'archiveSha256', 'manifestSha256', 'durationMs', 'sha256', 'output', 'diffSummary',
];

const writeGroups = ['operations', 'outputs', 'installed', 'extracted', 'writes'];

function facts(data: Fields, limit: number, hint?: string): Fields {
  const result: Fields = { omitted: true };
  if (data.error) result.error = { code: data.error.code || 'A9_TOOL_EXECUTION_FAILED',
    ...(data.error.oldestCursor ? { oldestCursor: data.error.oldestCursor } : {}) };
  for (const key of critical) {
    // A folded page contains no entries. Its producer cursor cannot be advanced.
    if (key === 'nextCursor' && Array.isArray(data.entries)) continue;
    const value = data[key];
    if (value === null || (value !== undefined && typeof value !== 'object')) result[key] = value;
  }
  if (data.artifactCheck) {
    const { kind, matched, mismatchReason, identityVerified, sha256Matched, units, noOp } = data.artifactCheck;
    const summary = { kind, matched, mismatchReason, identityVerified, sha256Matched, units, noOp };
    if (fits({ ...result, artifactCheck: summary }, limit)) result.artifactCheck = summary;
    if (data.error?.message) {
      const error = { ...result.error, message: safePrefix(data.error.message, 160) };
      if (fits({ ...result, error }, limit)) result.error = error;
    }
    if (fits({ ...result, artifactCheck: data.artifactCheck }, limit)) result.artifactCheck = data.artifactCheck;
  }
  // A late failed operation must remain visible even when only a prefix of rows fits.
  for (const key of writeGroups) {
    const rows = data[key];
    if (!Array.isArray(rows) || !rows.length) continue;
    const counts: Record<string, number> = {};
    for (const row of rows) {
      const status = row?.status;
      if (['succeeded', 'failed', 'cancelled', 'skipped', 'not_started'].includes(status)) {
        counts[status] = (counts[status] ?? 0) + 1;
      }
      if (row?.recovery === 'unknown') result.recovery = 'unknown';
      if (row?.residualTemporary) result.residueRisk = true;
    }
    if (Object.keys(counts).length) result.operationCounts = counts;
  }
  if (data.residualTemporary || data.residualTemporaries?.length) result.residueRisk = true;
  if (hint) result.hint = hint;
  for (const key of details) {
    if (data[key] !== undefined && fits({ ...result, [key]: data[key] }, limit)) result[key] = data[key];
  }
  return result;
}

function fallback(data: Fields, limit: number): string {
  const code = data.error?.code ?? data.code;
  const failure = { code: typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'A9_OBSERVATION_LIMIT',
    status: data.status, exitCode: data.exitCode, timedOut: data.timedOut, residueRisk: data.residueRisk, omitted: true };
  return [encode(failure), encode({ code: failure.code, omitted: true }), '{"omitted":true}', '"…"', '{}', '0', '']
    .find(s => s.length <= limit) ?? '';
}

/** The cursor offset counts UTF-16 units within a single entry. A following
 * entry proves its predecessor was complete, even if the page began mid-entry. */
function pageCursor(data: Fields, shown: number): string | undefined {
  if (shown === data.entries.length) return data.nextCursor;
  if (!shown || typeof data.nextCursor !== 'string') return undefined;
  const match = /^([a-f0-9]{32})\.([1-9]\d*)\.(\d+)$/.exec(data.nextCursor);
  const next = data.entries[shown]?.seq;
  if (!match || !Number.isSafeInteger(next) || next < 2 || data.entries[shown - 1]?.seq !== next - 1 ||
      !Number.isSafeInteger(Number(match[2])) || Number(match[2]) < next || !Number.isSafeInteger(Number(match[3])) ||
      (data.oldestCursor !== undefined && (typeof data.oldestCursor !== 'string' ||
        !data.oldestCursor.startsWith(match[1] + '.')))) return undefined;
  return match[1] + '.' + next + '.0';
}

export function safePrefix(text: string, limit: number): string {
  const end = limit > 0 && limit < text.length && /[\uDC00-\uDFFF]/.test(text[limit]) ? limit - 1 : limit;
  return text.slice(0, end);
}

function shellPreview(data: Fields, limit: number): string {
  const out = typeof data.stdout === 'string' ? data.stdout : '';
  const err = typeof data.stderr === 'string' ? data.stderr : '';
  const result: Fields = { omitted: true };
  for (const key of ['exitCode', 'timedOut', 'residueRisk']) {
    const value = data[key];
    if (key === 'exitCode' ? value === null || Number.isSafeInteger(value) : typeof value === 'boolean') {
      if (fits({ ...result, [key]: value }, limit)) result[key] = value;
    }
  }
  if (!fits(result, limit)) return fallback(data, limit);
  if (fits({ ...result, stderr: '' }, limit)) result.stderr = '';
  const errSize = encode(err).length - 2;
  const outSize = encode(out).length - 2;
  // Charge the two stream keys before deciding how much optional metadata fits.
  // In a very small preview keep a short stderr intact ahead of the stdout key.
  const errorTail = Math.min(errSize, 32);
  if (fits({ ...result, stdout: '' }, limit - errorTail)) result.stdout = '';
  const detailLimit = limit - Math.min(errSize, 128) - Math.min(outSize, 32);
  // Charge optional metadata only after reserving space for both diagnostics.
  for (const key of ['status', 'cancelled', 'processTreeReaped', 'outputProtocolVersion', 'truncated',
    'error', 'logPaths', 'rawStdoutBytes', 'rawStderrBytes', 'outputSummary', 'durationMs']) {
    if (data[key] !== undefined && fits({ ...result, [key]: data[key] }, detailLimit)) result[key] = data[key];
  }
  const available = limit - encode(result).length;
  const share = 'stdout' in result
    ? Math.max(Math.ceil(available / 2), available - outSize, Math.min(available, errorTail))
    : available;
  if ('stderr' in result) result.stderr = stream(err, share);
  if ('stdout' in result) result.stdout = stream(out, limit - encode(result).length);
  return encode(result);
}

function preview(tool: string, data: Fields, base: Fields, limit: number): string {
  if (!fits(base, limit)) return fallback(data, limit);
  if (tool === 'read' && typeof data.content === 'string' && !data.content.includes('<untrusted_')) {
    const lines = data.content.split('\n');
    // The producer's byte cap can leave a partial final line followed by a notice.
    if (data.truncationReasons?.includes('byte_limit')) lines.splice(-2);
    const page = (count: number) => ({ ...base, content: lines.slice(0, count).join('\n'), linesRead: count,
      ...(count && Number.isSafeInteger(data.startLine) ? { endLine: data.startLine + count - 1 } : { hint: base.hint ?? '请缩小读取范围' }) });
    const count = longest(lines.length, n => fits(page(n), limit));
    if (fits(page(count), limit)) return encode(page(count));
  }
  for (const key of ['units', 'entries', 'matches', 'items', 'results', 'changes', 'failures', ...writeGroups]) {
    const items = data[key];
    if (!Array.isArray(items) || !items.length) continue;
    const page = (n: number) => {
      const result: Fields = { ...base, [key]: items.slice(0, n), shown: n };
      if (key === 'units' && Number.isSafeInteger(items[n]?.index)) result.nextStart = items[n].index;
      if (key === 'entries' && tool === 'read_process_output') {
        result.nextCursor = pageCursor(data, n);
        if (!result.nextCursor && !base.hint) result.hint = '请从原游标减小 maxBytes 重读';
      } else if (n < items.length && ['list', 'search'].includes(tool) && !base.hint) {
        result.hint = '预览不完整，请缩小查询范围';
      }
      return result;
    };
    const count = longest(items.length, n => fits(page(n), limit));
    if (!count && key === 'units') {
      const unit = { index: items[0].index, type: items[0].type, contentTruncated: true, message: '单元超过模型预览预算，内容已省略。' };
      const omitted = { ...base, units: [unit], nextStart: items[1]?.index ?? data.nextStart };
      if (fits(omitted, limit)) return encode(omitted);
    }
    if (fits(page(count), limit)) return encode(page(count));
  }
  if (typeof data.data === 'string' && fits({ ...base, data: data.data }, limit)) return encode({ ...base, data: data.data });
  return encode(base);
}

/** The audit cap is independent of both the model budget and the shell event streams. */
export function auditSummary(safe: Fields | string, executionError: boolean): string {
  const full = typeof safe === 'string' ? safe : JSON.stringify(safe ?? null, null, executionError ? 0 : 2);
  if (full.length <= 1000) return full;
  const data = typeof safe === 'object' ? safe : {};
  const summary = facts(data, 1000);
  return fits(summary, 1000) ? encode(summary) : fallback(data, 1000);
}

export function projectObservation(tool: string, payload: unknown, reference: ObservationReference = {},
  maxChars = 16_384, redact?: Redact): { content: string; foldedFact: string; truncated: boolean } {
  const safe = redactObservation(payload, redact);
  const ref = redactObservation(reference, redact);
  const data = { path: ref.path, startLine: ref.startLine, logPaths: ref.logPaths,
    ...(safe && typeof safe === 'object' ? safe : {}) };
  const full = typeof safe === 'string' ? safe : encode(safe ?? null);
  const foldedLimit = Math.min(maxChars, 512);
  if (tool.startsWith('browser_') && !data.error) {
    const limit = Math.min(8192, maxChars);
    // A page title may only travel in the host's untrusted data envelope.
    const { data: block, title: _title, ...metadata } = safe;
    const foldedFact = safePrefix(encode({ tool, snapshot: metadata.snapshot, cursor: metadata.cursor }), foldedLimit);
    const header = encode({ ...metadata, hint: ref.hint });
    const text = block ? header + '\n' + block : header;
    if (text.length <= limit) return { content: text, foldedFact, truncated: block === omittedBlock };
    // Never cut an envelope or silently skip part of a page.
    const retry = encode({ truncated: true, hint: '请减小 limit 重读本页' });
    return { content: safePrefix(retry, limit), foldedFact, truncated: true };
  }
  const shell = (tool === 'shell' || tool === 'run_python') && (!data.error || typeof data.stderr === 'string');
  if (shell && typeof data.status === 'string' && data.status.length > 64) {
    data.status = data.status.includes('<untrusted_') ? omittedBlock : safePrefix(data.status, 63) + '…';
  }
  const folded = facts(data, foldedLimit, ref.hint);
  const foldedFact = fits(folded, foldedLimit) ? encode(folded) : fallback(data, foldedLimit);
  if (!ref.hint && full.length <= maxChars) return { content: full, foldedFact, truncated: full.includes(omittedBlock) };
  if (ref.hint && safe && typeof safe === 'object') {
    const hinted = encode({ ...safe, hint: ref.hint });
    if (hinted.length <= maxChars) return { content: hinted, foldedFact, truncated: false };
  }
  const content = shell ? shellPreview(data, maxChars) : preview(tool, data, facts(data, maxChars, ref.hint), maxChars);
  return { content: content.length <= maxChars ? content : fallback(data, maxChars), foldedFact, truncated: true };
}
