import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SqliteDatabase } from './sqlite-event-ledger';

export interface A9StorageDiagnosticsOptions {
  workspaceRoot: string;
  logDir?: string;
}

interface FileUsage {
  /** null when an unreadable or skipped ancestor prevents a determination. */
  exists: boolean | null;
  bytes: number;
}

interface DirectoryUsage extends FileUsage {
  files: number;
  directories: number;
  skippedLinks: number;
}

type Area = 'database' | 'wal' | 'shm' | 'sqlite' | 'recovery' | 'backups' | 'shellLogs';
type Pragma = 'page_count' | 'freelist_count' | 'page_size' | 'synchronous';
type Operation = 'lstat' | 'readdir' | 'type' | Pragma;

interface MeasurementIssue {
  area: Area;
  operation: Operation;
  code: string;
  count: number;
}

const synchronousNames = ['OFF', 'NORMAL', 'FULL', 'EXTRA'] as const;

export interface A9StorageDiagnostics {
  schemaVersion: 1;
  sqlite: {
    database: FileUsage;
    wal: FileUsage;
    shm: FileUsage;
    pageCount: number | null;
    freelistCount: number | null;
    pageSize: number | null;
    reclaimableBytes: number | null;
    synchronous: { value: number | null; name: typeof synchronousNames[number] | null };
  };
  recovery: DirectoryUsage & { manifests: DirectoryUsage; snapshots: DirectoryUsage };
  backups: DirectoryUsage;
  shellLogs: DirectoryUsage;
  issues: MeasurementIssue[];
}

type Report = (operation: Operation, code: string) => void;
type Entry = { exists: boolean | null; stat?: fs.Stats; skippedLink?: true };

function errno(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(code) ? code : 'UNKNOWN';
}

function skipLink(report: Report): Entry {
  report('type', 'REPARSE_POINT');
  return { exists: true, skippedLink: true };
}

function inspectEntry(target: string, report: Report): Entry {
  try {
    const stat = fs.lstatSync(target);
    return stat.isSymbolicLink() ? skipLink(report) : { exists: true, stat };
  } catch (error) {
    const code = errno(error);
    if (code === 'ENOENT') return { exists: false };
    report('lstat', code);
    return { exists: null };
  }
}

function listEntries(directory: string, report: Report): fs.Dirent[] | undefined {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    report('readdir', errno(error));
    return undefined;
  }
}

/** lstat only checks the final component. Inspect each ancestor before using it. */
function inspectPath(target: string, report: Report): Entry & { absolute: string } {
  const absolute = path.resolve(target);
  let current = path.parse(absolute).root;
  let entry = inspectEntry(current, report);
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    if (!entry.stat?.isDirectory()) {
      if (entry.stat) report('type', 'ENOTDIR');
      return { absolute, exists: entry.exists === false || entry.stat ? false : null, skippedLink: entry.skippedLink };
    }
    if (process.platform === 'win32') {
      // Windows scandir marks all reparse entries as links. lstat alone only
      // recognizes symlinks and junctions and can open other tags normally.
      const entries = listEntries(current, report);
      if (!entries) return { absolute, exists: null };
      const match = entries.find(child => child.name === part)
        ?? entries.find(child => child.name.toLowerCase() === part.toLowerCase());
      if (!match) return { absolute, exists: false };
      current = path.join(current, match.name);
      entry = match.isSymbolicLink() ? skipLink(report) : inspectEntry(current, report);
    } else {
      current = path.join(current, part);
      entry = inspectEntry(current, report);
    }
  }
  return { absolute: current, ...entry };
}

function measureFile(target: string, report: Report): FileUsage {
  const entry = inspectPath(target, report);
  if (entry.stat && !entry.stat.isFile()) report('type', 'UNEXPECTED_TYPE');
  return { exists: entry.exists, bytes: entry.stat?.isFile() ? entry.stat.size : 0 };
}

function emptyDirectory(exists: boolean | null): DirectoryUsage {
  return { exists, bytes: 0, files: 0, directories: 0, skippedLinks: 0 };
}

function measureDirectory(target: string, report: Report, subtrees?: Map<string, DirectoryUsage>): DirectoryUsage {
  const root = inspectPath(target, report);
  const usage = emptyDirectory(root.exists);
  if (root.skippedLink) usage.skippedLinks++;
  if (!root.stat?.isDirectory()) {
    if (root.stat) report('type', 'UNEXPECTED_TYPE');
    for (const subtree of subtrees?.values() ?? []) subtree.exists = root.exists === false ? false : null;
    return usage;
  }

  usage.directories = 1;
  const pending: Array<{ directory: string; identity: fs.Stats; subtree?: DirectoryUsage }> = [
    { directory: root.absolute, identity: root.stat },
  ];
  while (pending.length) {
    const { directory, identity, subtree } = pending.pop()!;
    const current = inspectEntry(directory, report);
    const stable = current.stat?.isDirectory() && current.stat.dev === identity.dev && current.stat.ino === identity.ino;
    if (!stable) report('type', 'DIRECTORY_CHANGED');
    if (current.skippedLink) {
      usage.skippedLinks++;
      if (subtree) subtree.skippedLinks++;
    }
    const entries = stable ? listEntries(directory, report) : undefined;
    const atRoot = directory === root.absolute;
    if (atRoot) {
      for (const child of subtrees?.values() ?? []) child.exists = entries ? false : null;
    }
    for (const child of entries ?? []) {
      const fullPath = path.join(directory, child.name);
      const section = atRoot
        ? subtrees?.get(process.platform === 'win32' ? child.name.toLowerCase() : child.name) : subtree;
      const entry = child.isSymbolicLink() ? skipLink(report) : inspectEntry(fullPath, report);
      if (atRoot && section) section.exists = entry.exists;
      if (entry.skippedLink) {
        usage.skippedLinks++;
        if (section) section.skippedLinks++;
      } else if (entry.stat?.isDirectory()) {
        usage.directories++;
        if (section) section.directories++;
        pending.push({ directory: fullPath, identity: entry.stat, subtree: section });
      } else if (entry.stat?.isFile()) {
        usage.files++;
        usage.bytes += entry.stat.size;
        if (atRoot && section) report('type', 'UNEXPECTED_TYPE');
        else if (section) {
          section.files++;
          section.bytes += entry.stat.size;
        }
      } else if (entry.stat) {
        report('type', 'UNEXPECTED_TYPE');
      }
    }
  }
  return usage;
}

export function measureStorageDiagnostics(
  db: SqliteDatabase, databasePath: string, dataRoot: string, options: A9StorageDiagnosticsOptions,
): A9StorageDiagnostics {
  const issues: MeasurementIssue[] = [];
  const report = (area: Area): Report => (operation, code) => {
    const issue = issues.find(item => item.area === area && item.operation === operation && item.code === code);
    if (issue) issue.count++;
    else issues.push({ area, operation, code, count: 1 });
  };
  const reportSqlite = report('sqlite');
  function pragma(name: Pragma): number | null {
    try {
      const value = db.pragma(name, { simple: true });
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
      reportSqlite(name, 'INVALID_PRAGMA_VALUE');
    } catch (error) {
      reportSqlite(name, errno(error));
    }
    return null;
  }

  const pageCount = pragma('page_count');
  const freelistCount = pragma('freelist_count');
  const pageSize = pragma('page_size');
  const synchronous = pragma('synchronous');
  const databaseFile = (area: 'database' | 'wal' | 'shm', suffix = ''): FileUsage =>
    databasePath === ':memory:' ? { exists: false, bytes: 0 } : measureFile(databasePath + suffix, report(area));

  const manifests = emptyDirectory(false);
  const snapshots = emptyDirectory(false);
  const recovery = measureDirectory(path.join(options.workspaceRoot, '.agent_recovery'), report('recovery'),
    new Map([['checkpoints', manifests], ['snapshots', snapshots]]));
  return {
    schemaVersion: 1,
    sqlite: {
      database: databaseFile('database'),
      wal: databaseFile('wal', '-wal'),
      shm: databaseFile('shm', '-shm'),
      pageCount,
      freelistCount,
      pageSize,
      reclaimableBytes: freelistCount === null || pageSize === null ? null : freelistCount * pageSize,
      synchronous: { value: synchronous, name: synchronous === null ? null : synchronousNames[synchronous] ?? null },
    },
    recovery: { ...recovery, manifests, snapshots },
    backups: measureDirectory(path.join(dataRoot, 'backups'), report('backups')),
    shellLogs: measureDirectory(options.logDir ?? path.join(os.tmpdir(), 'win7-agent-shell-logs'), report('shellLogs')),
    issues,
  };
}
