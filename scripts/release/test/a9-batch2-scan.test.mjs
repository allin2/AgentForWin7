import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import fixtures from '../../../release/win7-product-v3/a9-batch2-fixtures.cjs';
import smoke from '../../../release/win7-product-v3/a9-batch2-smoke.cjs';

function evidenceRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-batch2-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('p10 scans a clean driver executable without searching all its bytes for every fixture encoding', (t) => {
  const root = evidenceRoot(t);
  const driver = path.join(root, 'driver-electron');
  fs.mkdirSync(driver);
  const binary = Buffer.alloc(1024 * 1024, 0x2e);
  fs.writeFileSync(path.join(driver, 'electron.exe'), binary);

  // Count the real byte searches over the executable. The latency of the host does not affect the assertion.
  const originalIncludes = Buffer.prototype.includes;
  let binarySearches = 0;
  let scan;
  try {
    Buffer.prototype.includes = function (needle, ...args) {
      if (this.length === binary.length && Buffer.isBuffer(needle)) binarySearches += 1;
      return originalIncludes.call(this, needle, ...args);
    };
    scan = smoke.scanRun(root, fixtures.testOnlySecret());
  } finally {
    Buffer.prototype.includes = originalIncludes;
  }

  assert.equal(scan.files_scanned, 1);
  assert.deepEqual(scan.findings, []);
  assert.equal(scan.positive_control_detected, true);
  assert.equal(scan.phase2_controls_detected, true);
  assert.ok(scan.phase2_positive_controls.length > 256);
  assert.ok(binarySearches < 64, `clean executable required ${binarySearches} full-byte searches`);
});

test('p10 rejects exact encoded literals after a shared prefix in binary evidence', (t) => {
  const root = evidenceRoot(t);
  const password = fixtures.secretCredentials().password;
  const expected = [
    ['utf8.exe', 'utf8', 'configured-secret-literal'],
    ['latin1.sqlite', 'latin1', 'configured-secret-literal'],
    ['unaligned.dll', 'utf16le', 'phase2-utf16-secret'],
  ];
  for (const [file, encoding] of expected) {
    const literal = Buffer.from(password, encoding);
    const decoy = Buffer.concat([literal.subarray(0, 8), Buffer.from([0xff])]);
    fs.writeFileSync(path.join(root, `prefix-${file}`), decoy);
    // The match ends at EOF and starts at an odd byte offset even for UTF-16LE.
    fs.writeFileSync(path.join(root, file), Buffer.concat([decoy, Buffer.alloc(1024 * 1024, 0x2e), literal]));
  }

  const scan = smoke.scanRun(root, fixtures.testOnlySecret());
  assert.equal(scan.files_scanned, expected.length * 2);
  assert.equal(scan.positive_control_detected, true);
  assert.equal(scan.phase2_controls_detected, true);
  assert.deepEqual(scan.findings.sort((a, b) => a.file.localeCompare(b.file)), expected
    .map(([file, , hit]) => ({ file, hits: [hit] })).sort((a, b) => a.file.localeCompare(b.file)));
});
