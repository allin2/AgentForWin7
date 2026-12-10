// AST-backed static guards converting prose security, isolation, runtime compatibility,
// and encoding/EOL rules from AGENTS.md §5 & docs/SECURITY.md §4-§5 into executable checks.
// Consumers: scripts/verify_integration.mjs, scripts/test_security_guards.mjs.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULES, extractPathLiterals } from './module_graph.mjs';

const selfRepositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/**
 * Only these production files under src/ are allowed to import/require child_process.
 * Business logic, Core, Gateway, Workspace, State and Desktop Shell/Renderer must go
 * through Runner / TrustedShellRunner / GitRunnerPort instead of spawning directly.
 */
export const ALLOWED_CHILD_PROCESS_FILES = Object.freeze([
  'src/runner/src/background-process-manager.ts',
  'src/runner/src/native-transport.ts',
  'src/runner/src/process-cleanup.ts',
  'src/runner/src/shell-detection.ts',
  'src/runner/src/trusted-shell-runner.ts',
  'src/git-adapter/src/trusted-projection.ts',
]);

const ALLOWED_CHILD_PROCESS_SET = new Set(ALLOWED_CHILD_PROCESS_FILES);

const RENDERER_FORBIDDEN_MODULES = new Set([
  'child_process', 'cluster', 'crypto', 'dgram', 'dns', 'electron', 'fs', 'fs/promises',
  'http', 'http2', 'https', 'module', 'net', 'os', 'path', 'perf_hooks', 'process',
  'readline', 'repl', 'tls', 'v8', 'vm', 'worker_threads',
]);

const INSECURE_WEB_PREFERENCES = new Map([
  ['nodeIntegration', true],
  ['nodeIntegrationInWorker', true],
  ['nodeIntegrationInSubFrames', true],
  ['contextIsolation', false],
  ['sandbox', false],
  ['webSecurity', false],
  ['allowRunningInsecureContent', true],
  ['experimentalFeatures', true],
]);

// APIs added after Node 16.17.1 (bundled Electron 22.3.27) that pass on dev Node 20.17.0
// but crash on Win7 packaged runtime.
const FORBIDDEN_NODE16_GLOBALS = new Set(['structuredClone', 'fetch']);
const FORBIDDEN_NODE16_METHODS = new Set(['toSorted', 'toReversed', 'toSpliced', 'findLast', 'findLastIndex']);
const FORBIDDEN_NODE16_STATIC = new Map([
  ['Object', new Set(['groupBy'])],
  ['Promise', new Set(['withResolvers'])],
  ['Map', new Set(['groupBy'])],
]);

const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]s|tsx|jsx)$/i;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'tests', 'test', 'coverage']);

function loadTypescript(options = {}) {
  if (options.typescriptModule) return options.typescriptModule;
  const require = createRequire(import.meta.url);
  const roots = new Set([options.repositoryRoot, selfRepositoryRoot].filter(Boolean).map((r) => resolve(r)));
  const candidates = [...roots].flatMap((root) => ['', ...new Set(['runner', ...MODULES].map((m) => join('src', m)))]
    .map((dir) => join(root, dir, 'node_modules', 'typescript')))
    .filter((dir) => existsSync(join(dir, 'package.json')));
  for (const candidate of [...candidates, 'typescript']) {
    try {
      return require(candidate);
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw Object.assign(new Error('SECURITY_GUARDS_TYPESCRIPT_MISSING: typescript is not installed; run `npm ci --prefix src/runner` first'), {
    code: 'MODULE_GRAPH_TYPESCRIPT_MISSING',
  });
}

function walkFiles(dir, out, skipDirNames = SKIP_DIRS) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (skipDirNames.has(entry.name)) continue;
      walkFiles(join(dir, entry.name), out, skipDirNames);
    } else if (entry.isFile()) {
      out.push(join(dir, entry.name));
    }
  }
}

function toPosix(root, file) {
  return relative(root, file).split(sep).join('/');
}

function lineNumberAt(sourceFile, pos) {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function unwrap(ts, node) {
  let cur = node;
  while (cur && (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur)
    || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur) || ts.isTypeAssertionExpression(cur))) {
    cur = cur.expression;
  }
  return cur;
}

function propKeyName(ts, nameNode) {
  if (!nameNode) return null;
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.text;
  }
  if (ts.isComputedPropertyName(nameNode)) {
    const inner = unwrap(ts, nameNode.expression);
    if (inner && (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner))) return inner.text;
  }
  return null;
}

function booleanLiteral(ts, node) {
  const inner = unwrap(ts, node);
  if (!inner) return null;
  if (inner.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (inner.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

function isProcessEnvTlsDisable(ts, node) {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const lhs = unwrap(ts, node.left);
  if (!lhs) return false;
  let targetProp = null;
  let envExpr = null;
  if (ts.isPropertyAccessExpression(lhs)) {
    targetProp = lhs.name.text;
    envExpr = unwrap(ts, lhs.expression);
  } else if (ts.isElementAccessExpression(lhs)) {
    const arg = unwrap(ts, lhs.argumentExpression);
    if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
      targetProp = arg.text;
      envExpr = unwrap(ts, lhs.expression);
    }
  }
  if (targetProp !== 'NODE_TLS_REJECT_UNAUTHORIZED' || !envExpr) return false;
  if (ts.isPropertyAccessExpression(envExpr) && envExpr.name.text === 'env') {
    const rootExpr = unwrap(ts, envExpr.expression);
    if (rootExpr && ts.isIdentifier(rootExpr) && rootExpr.text === 'process') {
      const rhs = unwrap(ts, node.right);
      if (!rhs) return true;
      if (ts.isStringLiteral(rhs) || ts.isNoSubstitutionTemplateLiteral(rhs)) return rhs.text === '0';
      if (ts.isNumericLiteral(rhs)) return rhs.text === '0';
      if (rhs.kind === ts.SyntaxKind.FalseKeyword) return true;
    }
  }
  return false;
}

function isExternalUrl(value) {
  return /^(?:https?:|\/\/)/i.test(String(value || '').trim());
}

/**
 * Scan repository production code and scripts for enforceable security, isolation,
 * Win7/Node-16 runtime compatibility, and UTF-8 no-BOM / LF encoding rules.
 */
export function scanSecurityGuards(repositoryRoot, options = {}) {
  const ts = loadTypescript({ ...options, repositoryRoot });
  const violations = [];

  const prodCodeFiles = [];
  const srcRoot = join(repositoryRoot, 'src');
  if (existsSync(srcRoot)) {
    const rawFiles = [];
    walkFiles(srcRoot, rawFiles);
    for (const file of rawFiles) {
      const rel = toPosix(repositoryRoot, file);
      if (/^src\/[^/]+\/scripts\//.test(rel)) continue;
      if (/\.test\.[cm]?[jt]sx?$/i.test(rel)) continue;
      if (SOURCE_EXTENSIONS.test(rel)) prodCodeFiles.push({ file, rel });
    }
  }

  // Also check UTF-8 no-BOM / LF on top-level scripts/*.{mjs,cjs,js} and renderer HTML/CSS.
  const extraEncodingFiles = [];
  const rendererDir = join(repositoryRoot, 'src', 'shell', 'product', 'renderer');
  const rendererAssets = [];
  walkFiles(rendererDir, rendererAssets);
  for (const file of rendererAssets) {
    const rel = toPosix(repositoryRoot, file);
    if (/\.(?:html|css)$/i.test(rel)) extraEncodingFiles.push({ file, rel });
  }
  const scriptsDir = join(repositoryRoot, 'scripts');
  if (existsSync(scriptsDir)) {
    for (const entry of readdirSync(scriptsDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.(?:mjs|cjs|js)$/i.test(entry.name)) {
        const file = join(scriptsDir, entry.name);
        extraEncodingFiles.push({ file, rel: toPosix(repositoryRoot, file) });
      }
    }
    const libDir = join(scriptsDir, 'lib');
    if (existsSync(libDir)) {
      for (const entry of readdirSync(libDir, { withFileTypes: true })) {
        if (entry.isFile() && /\.(?:mjs|cjs|js)$/i.test(entry.name)) {
          const file = join(libDir, entry.name);
          extraEncodingFiles.push({ file, rel: toPosix(repositoryRoot, file) });
        }
      }
    }
  }

  // 1. Encoding/EOL guard (UTF-8 no BOM, LF only) on production sources and scripts.
  for (const { file, rel } of [...prodCodeFiles, ...extraEncodingFiles]) {
    const buf = readFileSync(file);
    if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
      violations.push({ rule: 'encoding-eol', where: `${rel}:1`, detail: 'UTF-8 BOM is forbidden in source files' });
    }
    if (buf.includes(0x0D)) {
      violations.push({ rule: 'encoding-eol', where: `${rel}:1`, detail: 'CR/CRLF line endings are forbidden in source files (use LF)' });
    }
  }

  // 2. Renderer HTML external asset guard (no external http(s) script/link/iframe).
  for (const { file, rel } of extraEncodingFiles) {
    if (!rel.startsWith('src/shell/product/renderer/') || !rel.endsWith('.html')) continue;
    const html = readFileSync(file, 'utf8');
    const lines = html.split('\n');
    lines.forEach((line, idx) => {
      for (const match of line.matchAll(/<(?:script|link|iframe)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
        if (isExternalUrl(match[1])) {
          violations.push({
            rule: 'renderer-isolation',
            where: `${rel}:${idx + 1}`,
            detail: `Renderer HTML must not load external asset: ${match[1]}`,
          });
        }
      }
    });
  }

  // 3. AST-based guards on every production JS/TS file under src/.
  for (const { file, rel } of prodCodeFiles) {
    const text = readFileSync(file, 'utf8');
    const isTs = /\.(?:[cm]?ts|tsx)$/i.test(rel);
    const isRenderer = rel.startsWith('src/shell/product/renderer/');
    const isShellProduct = rel.startsWith('src/shell/product/');

    // 3a. Module specifier checks via locked TypeScript AST (reuses module_graph extractor).
    const literals = extractPathLiterals(text, { repositoryRoot, fileName: rel, typescript: isTs, typescriptModule: ts });
    for (const lit of literals) {
      if (lit.kind !== 'module') continue;
      const spec = lit.value;
      const normalized = spec.startsWith('node:') ? spec.slice(5) : spec;
      if (normalized === 'child_process' && !ALLOWED_CHILD_PROCESS_SET.has(rel)) {
        violations.push({
          rule: 'process-sink',
          where: `${rel}:${lit.line}`,
          detail: `direct child_process import "${spec}" outside approved Runner/Git-projection files`,
        });
      }
      if (isRenderer && (spec.startsWith('node:') || RENDERER_FORBIDDEN_MODULES.has(normalized))) {
        violations.push({
          rule: 'renderer-isolation',
          where: `${rel}:${lit.line}`,
          detail: `Renderer must not import/require Node or Electron module "${spec}"`,
        });
      }
    }

    // 3b. AST node checks: BrowserWindow webPreferences, TLS verify, Node 16 runtime compatibility.
    const jsx = /\.tsx$/i.test(rel) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, isTs ? jsx : ts.ScriptKind.JS);

    const visit = (node) => {
      // Property assignments: rejectUnauthorized: false, insecure Electron webPreferences
      if (ts.isPropertyAssignment(node)) {
        const key = propKeyName(ts, node.name);
        const boolVal = booleanLiteral(ts, node.initializer);
        if (key === 'rejectUnauthorized' && boolVal === false) {
          violations.push({
            rule: 'tls-verify',
            where: `${rel}:${lineNumberAt(sf, node.getStart(sf))}`,
            detail: 'rejectUnauthorized: false is forbidden (TLS verification must remain enabled)',
          });
        }
        if (isShellProduct && key !== null && INSECURE_WEB_PREFERENCES.has(key) && boolVal === INSECURE_WEB_PREFERENCES.get(key)) {
          violations.push({
            rule: 'renderer-isolation',
            where: `${rel}:${lineNumberAt(sf, node.getStart(sf))}`,
            detail: `insecure Electron webPreference "${key}: ${boolVal}" is forbidden`,
          });
        }
      }

      // Direct process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
      if (isProcessEnvTlsDisable(ts, node)) {
        violations.push({
          rule: 'tls-verify',
          where: `${rel}:${lineNumberAt(sf, node.getStart(sf))}`,
          detail: 'setting process.env.NODE_TLS_REJECT_UNAUTHORIZED=0 is forbidden',
        });
      }

      // Node 16.17.1 compatibility (Node-side production code only; renderer runs in Chromium 108)
      if (!isRenderer && ts.isCallExpression(node)) {
        const callee = unwrap(ts, node.expression);
        if (callee && ts.isIdentifier(callee) && FORBIDDEN_NODE16_GLOBALS.has(callee.text)) {
          violations.push({
            rule: 'node16-compat',
            where: `${rel}:${lineNumberAt(sf, node.getStart(sf))}`,
            detail: `global ${callee.text}() is unavailable in packaged Electron 22 / Node 16.17.1`,
          });
        } else if (callee && ts.isPropertyAccessExpression(callee)) {
          const method = callee.name.text;
          const obj = unwrap(ts, callee.expression);
          if (obj && ts.isIdentifier(obj) && FORBIDDEN_NODE16_STATIC.get(obj.text)?.has(method)) {
            violations.push({
              rule: 'node16-compat',
              where: `${rel}:${lineNumberAt(sf, node.getStart(sf))}`,
              detail: `${obj.text}.${method}() is unavailable in packaged Electron 22 / Node 16.17.1`,
            });
          } else if (FORBIDDEN_NODE16_METHODS.has(method)) {
            violations.push({
              rule: 'node16-compat',
              where: `${rel}:${lineNumberAt(sf, node.getStart(sf))}`,
              detail: `.${method}() (ES2023) is unavailable in packaged Electron 22 / Node 16.17.1`,
            });
          }
        }
      }

      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  return { checkedFiles: prodCodeFiles.length + extraEncodingFiles.length, violations };
}
