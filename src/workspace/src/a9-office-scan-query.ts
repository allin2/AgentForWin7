import * as path from 'path';
import type { OfficeMetadata } from './a9-office-batch';

export interface OfficeScanQueryOptions {
  glob?: string;
  extensions?: string[];
  minSizeBytes?: number;
  maxSizeBytes?: number;
  minMtimeMs?: number;
  maxMtimeMs?: number;
  sortBy?: 'name' | 'size' | 'mtime';
  sortDirection?: 'asc' | 'desc';
  topN?: number;
  summaryOnly?: boolean;
  groupBy?: 'extension' | 'directory';
}

export interface OfficeScanGroup { key: string; files: number; totalBytes: number; }
export interface OfficeScanSummary {
  matchedFiles: number;
  totalBytes: number;
  groups?: OfficeScanGroup[];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Match wildcards within a segment with bounded backtracking to the last star.
function matchSegment(pattern: string, value: string): boolean {
  const letters = Array.from(value);
  const tokens = Array.from(pattern);
  let input = 0, token = 0, star = -1, restart = 0;
  while (input < letters.length) {
    if (tokens[token] === '*') {
      star = token++;
      restart = input;
    } else if (tokens[token] === '?' || tokens[token] === letters[input]) {
      token++;
      input++;
    } else if (star >= 0) {
      token = star + 1;
      input = ++restart;
    } else {
      return false;
    }
  }
  while (tokens[token] === '*') token++;
  return token === tokens.length;
}

function globMatcher(glob: string): (name: string) => boolean {
  const segments = glob.split('/');
  return name => {
    const parts = (process.platform === 'win32' ? name.toLowerCase() : name).split('/');
    let reachable = new Array<boolean>(parts.length + 1).fill(false);
    reachable[0] = true;
    for (const segment of segments) {
      const next = new Array<boolean>(parts.length + 1).fill(false);
      for (let index = 0; index <= parts.length; index++) {
        if (segment === '**') next[index] = reachable[index] || (index > 0 && next[index - 1]);
        else if (index > 0 && reachable[index - 1]) next[index] = matchSegment(segment, parts[index - 1]);
      }
      reachable = next;
    }
    return reachable[parts.length];
  };
}

export function createOfficeScanQuery(options: OfficeScanQueryOptions, maxTopN: number, fail: (code: string) => never) {
  const { glob, extensions, minSizeBytes, maxSizeBytes, minMtimeMs, maxMtimeMs, sortBy, sortDirection, topN, summaryOnly, groupBy } = options;
  if ([glob, extensions, minSizeBytes, maxSizeBytes, minMtimeMs, maxMtimeMs, sortBy, sortDirection, topN, summaryOnly, groupBy].every(x => x === undefined)) return undefined;
  if (glob !== undefined && (typeof glob !== 'string' || glob.length > 240 || /[\\:\x00-\x1f<>|]/.test(glob) ||
      glob.split('/').some(segment => !segment || segment === '.' || segment === '..'))) fail('BATCH_SCAN_GLOB_INVALID');
  if (extensions !== undefined && (!Array.isArray(extensions) || !extensions.length || extensions.length > 32 ||
      extensions.some(ext => typeof ext !== 'string' || !/^\.?[a-z0-9_-]{1,24}$/i.test(ext)))) fail('BATCH_SCAN_EXTENSIONS_INVALID');
  if ([minSizeBytes, maxSizeBytes, topN].some(value => value !== undefined && !Number.isSafeInteger(value)) ||
      [minMtimeMs, maxMtimeMs].some(value => value !== undefined && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) ||
      (minSizeBytes ?? 0) < 0 || (maxSizeBytes ?? Infinity) < (minSizeBytes ?? 0) ||
      (maxMtimeMs ?? Infinity) < (minMtimeMs ?? -Infinity) ||
      (topN !== undefined && (topN < 1 || topN > maxTopN)) ||
      (sortBy !== undefined && !['name', 'size', 'mtime'].includes(sortBy)) ||
      (sortDirection !== undefined && !['asc', 'desc'].includes(sortDirection)) ||
      (summaryOnly !== undefined && typeof summaryOnly !== 'boolean') ||
      (groupBy !== undefined && !['extension', 'directory'].includes(groupBy))) fail('BATCH_SCAN_QUERY_INVALID');

  const extensionSet = extensions && new Set(extensions.map(ext => (ext.startsWith('.') ? ext : '.' + ext).toLowerCase()));
  const matchesGlob = glob && globMatcher(process.platform === 'win32' ? glob.toLowerCase() : glob);
  const compare = (a: OfficeMetadata, b: OfficeMetadata): number => {
    const order = sortBy === 'size' ? a.sizeBytes - b.sizeBytes :
      sortBy === 'mtime' ? a.mtimeMs - b.mtimeMs :
      compareText(path.posix.basename(a.path), path.posix.basename(b.path));
    return order * (sortDirection === 'desc' ? -1 : 1) || compareText(a.path, b.path);
  };
  const matches = (entry: OfficeMetadata): boolean => entry.type === 'file' &&
    (!extensionSet || extensionSet.has(entry.extension)) && (!matchesGlob || matchesGlob(entry.path)) &&
    entry.sizeBytes >= (minSizeBytes ?? 0) && entry.sizeBytes <= (maxSizeBytes ?? Infinity) &&
    entry.mtimeMs >= (minMtimeMs ?? -Infinity) && entry.mtimeMs <= (maxMtimeMs ?? Infinity);
  const summarize = (entries: OfficeMetadata[]): OfficeScanSummary => {
    const summary: OfficeScanSummary = { matchedFiles: entries.length, totalBytes: 0 };
    const groups = new Map<string, OfficeScanGroup>();
    for (const entry of entries) {
      summary.totalBytes += entry.sizeBytes;
      if (!Number.isSafeInteger(summary.totalBytes)) fail('BATCH_SCAN_SIZE_OVERFLOW');
      if (!groupBy) continue;
      const key = groupBy === 'extension' ? entry.extension : (entry.path.includes('/') ? entry.path.split('/')[0] : '.');
      const group = groups.get(key) ?? { key, files: 0, totalBytes: 0 };
      group.files++;
      group.totalBytes += entry.sizeBytes;
      groups.set(key, group);
    }
    if (groupBy) summary.groups = Array.from(groups.values()).sort((a, b) => compareText(a.key, b.key));
    return summary;
  };
  return { matches, compare, summarize, topN, summaryOnly };
}
