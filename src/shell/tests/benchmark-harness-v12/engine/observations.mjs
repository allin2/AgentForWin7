// Decode only actual numbered lines returned by Workspace. Empty slices and
// metadata-only responses may have a file hash, but cannot establish content.
function observedLines(observation) {
  if (observation?.isText !== true || !Number.isSafeInteger(observation.startLine) || observation.startLine < 1 ||
    !Number.isSafeInteger(observation.linesRead) || observation.linesRead < 1 ||
    !Number.isSafeInteger(observation.totalLines) || observation.startLine + observation.linesRead - 1 > observation.totalLines ||
    typeof observation.content !== 'string') return [];
  const page = observation.content.split('\n');
  const byteLimited = observation.truncationReasons?.includes('byte_limit');
  if (byteLimited && page.pop() !== '[preview truncated: byte limit]') return [];
  if (page.length !== observation.linesRead) return [];
  const lines = [];
  for (const [offset, line] of page.entries()) {
    const match = /^(\d+): (.*)$/su.exec(line);
    if (!match || Number(match[1]) !== observation.startLine + offset) return [];
    lines.push({ number: Number(match[1]), text: match[2] });
  }
  return byteLimited ? lines.slice(0, -1) : lines;
}

export function sourceReadLines(observation, args, path, sha256) {
  if (!sha256 || args.path !== path || observation?.path !== path || observation.contentSha256 !== sha256 ||
    observation.outsideWorkspace === true || observation.startLine !== (args.startLine ?? 1) ||
    observation.linesRead > (args.maxLines ?? Infinity)) return [];
  return observedLines(observation);
}

// The harness only sends a query, so the index always starts at zero.
// A folded projection carries pagination facts and no hit envelope.
export function knowledgePage(receipt) {
  const { schemaVersion, total, nextStart, truncated, omitted, data } = receipt ?? {};
  if (schemaVersion !== 1 || !Number.isSafeInteger(total) || total < 0 ||
    truncated !== (nextStart !== null) ||
    (truncated && (!Number.isSafeInteger(nextStart) || nextStart < 1 || nextStart >= total)) ||
    (omitted !== undefined && omitted !== true)) throw new Error('KNOWLEDGE_PAGE_INVALID');
  if (omitted && !Object.hasOwn(receipt, 'data')) return { total, nextStart, hits: null };
  const body = typeof data === 'string' && /^<untrusted_knowledge_data>\n(.*)\n<\/untrusted_knowledge_data>$/su.exec(data)?.[1];
  if (!body) throw new Error('KNOWLEDGE_DATA_INVALID');
  let hits;
  try { hits = JSON.parse(body); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error('KNOWLEDGE_DATA_INVALID');
  }
  if (!Array.isArray(hits) || hits.length !== (nextStart ?? total) || hits.some(hit =>
    typeof hit?.path !== 'string' || !hit.path || typeof hit.fileSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(hit.fileSha256) ||
    typeof hit.text !== 'string' || !hit.text.trim() || hit.location?.kind !== 'line' ||
    !Number.isSafeInteger(hit.location.line) || hit.location.line < 1 ||
    (hit.location.headingPath !== undefined && (!Array.isArray(hit.location.headingPath) ||
      hit.location.headingPath.some(heading => typeof heading !== 'string'))) ||
    (hit.textTruncated !== undefined && hit.textTruncated !== true))) throw new Error('KNOWLEDGE_HITS_INVALID');
  return { total, nextStart, hits };
}
