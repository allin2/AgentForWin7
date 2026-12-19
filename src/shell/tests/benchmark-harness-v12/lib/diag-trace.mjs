import fs from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const failure = code => new Error('BENCHMARK_DIAG_' + code);
const inside = (parent, child) => {
  const path = relative(parent, child);
  return path === '' || !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
};

// Resolve missing output suffixes against the nearest existing ancestor, so
// a report directory alias cannot hide an overlap with the trace directory.
function canonical(path) {
  try { return fs.realpathSync(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return resolve(canonical(resolve(path, '..')), relative(resolve(path, '..'), path));
  }
}

export function diagnosticDirectory({ enabled, directory, repository, output }) {
  if (!enabled || directory === undefined) return;
  if (!isAbsolute(directory)) throw failure('ABSOLUTE_DIRECTORY_REQUIRED');
  const path = resolve(directory);
  let actual, info;
  try {
    info = fs.lstatSync(path);
    actual = fs.realpathSync(path);
  } catch { throw failure('DIRECTORY_UNAVAILABLE'); }
  if (info.isSymbolicLink() || actual !== path) throw failure('SYMLINK');
  if (!info.isDirectory() || (info.mode & 0o7777) !== 0o700 || info.uid !== process.getuid()) {
    throw failure('DIRECTORY_PERMISSIONS');
  }
  const repo = fs.realpathSync(repository);
  const report = canonical(resolve(output));
  if (inside(repo, actual) || inside(report, actual) || inside(actual, report) ||
    actual.split(sep).includes('outputs')) throw failure('DIRECTORY_OVERLAP');
  return actual;
}

function redact(value, key) {
  if (typeof value === 'string') {
    let text = value;
    if (key) {
      for (const secret of [key, JSON.stringify(key).slice(1, -1), Buffer.from(key).toString('base64'), encodeURIComponent(key)].sort((a, b) => b.length - a.length)) {
        text = text.replaceAll(secret, '<credential>');
      }
    }
    return text
      .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gu, '<credential>')
      .replace(/(?:["']?(?:[\w-]*(?:api[_-]?key|token|secret|password|credential)|(?:proxy-)?authorization)["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|(?:Bearer\s+)?[^\s,;}]+)/giu, '<credential>')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, '<credential>')
      .replace(/\bhttps?:\/\/[^\s"']+/giu, '<url>')
      .replace(/(^|[\s"'(=:\x60：，、（「『])(?:[A-Za-z]:[\\/]|\\\\|\/|~[\\/])[^\s"'\x60<>，。；）]+/gmu, '$1<host-path>');
  }
  if (Array.isArray(value)) return value.map(entry => redact(entry, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([name]) => !/^(?:(?:proxy-)?authorization|headers|env|environment|.*(?:api[_-]?key|password|credential|secret|access[_-]?token))$/iu.test(name))
      .map(([name, entry]) => [redact(name, key), redact(entry, key)]));
  }
  return value;
}

export function openDiagnosticTrace(directory, runId, key) {
  if (!directory) return;
  let fd;
  try {
    fd = fs.openSync(join(directory, runId + '.jsonl'),
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.fchmodSync(fd, 0o600);
  } catch {
    if (fd !== undefined) fs.closeSync(fd);
    throw failure('OPEN_FAILED');
  }
  let failed = false;
  return {
    write(scenario, events) {
      if (failed) return;
      try {
        fs.writeFileSync(fd, JSON.stringify(redact({ scenario, events }, key)) + '\n');
      } catch {
        failed = true;
        console.error('BENCHMARK_DIAG_WRITE_FAILED');
      }
    },
    close() {
      try { fs.closeSync(fd); }
      catch {
        failed = true;
        console.error('BENCHMARK_DIAG_CLOSE_FAILED');
      }
      return !failed;
    },
  };
}
