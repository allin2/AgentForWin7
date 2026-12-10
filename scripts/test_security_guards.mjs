import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_CHILD_PROCESS_FILES, scanSecurityGuards } from './lib/security_guards.mjs';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const created = [];

function sandbox(files) {
  const root = mkdtempSync(join(tmpdir(), 'win7-sec-guards-'));
  created.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    if (Buffer.isBuffer(content)) writeFileSync(abs, content);
    else writeFileSync(abs, content, 'utf8');
  }
  return root;
}

try {
  // 1. Real repository passes with 0 violations.
  const real = scanSecurityGuards(repositoryRoot);
  assert.ok(real.checkedFiles >= 200, `expected >= 200 checked files, got ${real.checkedFiles}`);
  assert.deepEqual(real.violations, [], `real repo violations: ${JSON.stringify(real.violations, null, 2)}`);

  // 2. process-sink: blocks child_process outside allowlist, allows allowlisted files & comments/strings.
  {
    const root = sandbox({
      'src/core/src/evil.ts': "import { exec } from 'child_process';\nexport const x = exec;\n",
      'src/workspace/src/evil2.ts': "const cp = require('node:child_process');\nexport default cp;\n",
      'src/core/src/safe.ts': "// import { exec } from 'child_process';\nexport const msg = 'child_process';\n",
      [ALLOWED_CHILD_PROCESS_FILES[0]]: "import { spawn } from 'child_process';\nexport const s = spawn;\n",
    });
    const { violations } = scanSecurityGuards(root);
    const proc = violations.filter((v) => v.rule === 'process-sink');
    assert.equal(proc.length, 2, JSON.stringify(proc));
    assert.ok(proc.some((v) => v.where === 'src/core/src/evil.ts:1'));
    assert.ok(proc.some((v) => v.where === 'src/workspace/src/evil2.ts:1'));
  }

  // 3. renderer-isolation: blocks Node/Electron imports in renderer, external HTML scripts, and insecure webPreferences.
  {
    const root = sandbox({
      'src/shell/product/renderer/app.js': "const fs = require('fs');\nconst el = require('electron');\nconst ok = require('./local-helper');\n",
      'src/shell/product/renderer/index.html': '<!doctype html>\n<script src="https://cdn.example/app.js"></script>\n<script src="./local.js"></script>\n',
      'src/shell/product/main.js': 'const opts = { webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, webSecurity: false } };\n',
      'src/shell/product/safe-main.js': 'const opts = { webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } };\n',
    });
    const { violations } = scanSecurityGuards(root);
    const iso = violations.filter((v) => v.rule === 'renderer-isolation');
    assert.equal(iso.length, 7, JSON.stringify(iso));
    assert.ok(iso.some((v) => v.where === 'src/shell/product/renderer/app.js:1'));
    assert.ok(iso.some((v) => v.where === 'src/shell/product/renderer/app.js:2'));
    assert.ok(iso.some((v) => v.where === 'src/shell/product/renderer/index.html:2'));
    assert.ok(iso.filter((v) => v.where.startsWith('src/shell/product/main.js:')).length === 4);
  }

  // 4. tls-verify: blocks rejectUnauthorized: false and process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0', allows read/warning.
  {
    const root = sandbox({
      'src/gateway/src/bad-tls.ts': "export const cfg = { rejectUnauthorized: false };\nprocess.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';\n",
      'src/gateway/src/good-tls.ts': "export const cfg = { rejectUnauthorized: true };\nif (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') console.warn('warn');\n",
    });
    const { violations } = scanSecurityGuards(root);
    const tls = violations.filter((v) => v.rule === 'tls-verify');
    assert.equal(tls.length, 2, JSON.stringify(tls));
    assert.ok(tls.some((v) => v.where === 'src/gateway/src/bad-tls.ts:1'));
    assert.ok(tls.some((v) => v.where === 'src/gateway/src/bad-tls.ts:2'));
  }

  // 5. node16-compat: blocks Node 17+/18+/20+ APIs in Node-side prod code, allows renderer fetch() & comments & object.fetch().
  {
    const root = sandbox({
      'src/core/src/bad-runtime.ts': [
        'export const a = structuredClone({ k: 1 });',
        'export const b = fetch("https://example.invalid");',
        'export const c = [3, 1, 2].toSorted();',
        'export const d = [1, 2].findLast((x) => x > 0);',
        'export const e = Object.groupBy([], () => "k");',
        'export const f = Promise.withResolvers();',
      ].join('\n') + '\n',
      'src/core/src/good-runtime.ts': [
        '// structuredClone() in comment is ignored',
        'export const a = client.fetch("ok");',
        'export const b = [3, 1, 2].slice().sort();',
      ].join('\n') + '\n',
      'src/shell/product/renderer/net.js': 'export function probe() { return fetch("./local.json"); }\n',
    });
    const { violations } = scanSecurityGuards(root);
    const compat = violations.filter((v) => v.rule === 'node16-compat');
    assert.equal(compat.length, 6, JSON.stringify(compat));
    for (let line = 1; line <= 6; line += 1) {
      assert.ok(compat.some((v) => v.where === `src/core/src/bad-runtime.ts:${line}`), `missing line ${line}`);
    }
  }

  // 6. encoding-eol: blocks UTF-8 BOM and CRLF in production sources and scripts.
  {
    const root = sandbox({
      'src/core/src/bom.ts': Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('export const a = 1;\n')]),
      'src/core/src/crlf.ts': Buffer.from('export const a = 1;\r\n'),
      'scripts/helper.mjs': Buffer.from('export const ok = true;\r\n'),
      'src/core/src/clean.ts': Buffer.from('export const ok = true;\n'),
    });
    const { violations } = scanSecurityGuards(root);
    const enc = violations.filter((v) => v.rule === 'encoding-eol');
    assert.equal(enc.length, 3, JSON.stringify(enc));
    assert.ok(enc.some((v) => v.where === 'src/core/src/bom.ts:1' && /BOM/.test(v.detail)));
    assert.ok(enc.some((v) => v.where === 'src/core/src/crlf.ts:1' && /CRLF/.test(v.detail)));
    assert.ok(enc.some((v) => v.where === 'scripts/helper.mjs:1' && /CRLF/.test(v.detail)));
  }

  console.log(`PASS: security_guards checked ${real.checkedFiles} repo files (0 violations) and caught all 20 injected counterexamples`);
} finally {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
}
