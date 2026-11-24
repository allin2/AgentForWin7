jest.mock('child_process', () => {
  const real = jest.requireActual('child_process');
  return {
    ...real,
    // Only the product's bare 'wmic'/'taskkill' helper names are redirected, to
    // fake helper scripts run by this Node binary (cross-platform, no /bin/sh).
    execFile: (file: string, args: string[], ...rest: any[]) => {
      const script = file === 'wmic' ? (globalThis as any).__a9Wmic : file === 'taskkill' ? (globalThis as any).__a9Taskkill : undefined;
      return script ? real.execFile(process.execPath, [script, ...args], ...rest) : real.execFile(file, args, ...rest);
    },
  };
});

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { killWindowsProcessTree } from '../src/process-cleanup';
import * as cleanup from '../src/process-cleanup';

// The second argument shortens only internal helper deadlines in this harness.
const runCleanup: (pid: number, timeoutMs?: number) => ReturnType<typeof killWindowsProcessTree> = killWindowsProcessTree;

/** Fake helper that records its own PID and never exits. */
const hangingHelper = (pidFile: string) =>
  `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`;
/** Fake taskkill: kills the /PID argument (TerminateProcess on Windows) and exits 0. */
const killingTaskkill = `const args = process.argv.slice(2);\nconst at = args.indexOf('/PID');\nif (at >= 0) { try { process.kill(Number(args[at + 1]), 'SIGKILL'); } catch (_error) { /* already gone */ } }\n`;
/** Long-lived target process that works on every platform. */
const spawnTarget = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });

describe('A9-63 process cleanup deadlines', () => {
  it('defaults internal helper deadlines to ten seconds pending Win7 calibration', () => {
    expect((cleanup as any).DEFAULT_INTERNAL_CLEANUP_COMMAND_TIMEOUT_MS).toBe(10_000);
  });

  it('times out a non-exiting WMIC helper and leaves no helper process', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-63-runner-'));
    const wmic = path.join(root, 'wmic.js');
    const taskkill = path.join(root, 'taskkill.js');
    const helperPidFile = path.join(root, 'wmic.pid');
    fs.writeFileSync(wmic, hangingHelper(helperPidFile));
    fs.writeFileSync(taskkill, killingTaskkill);
    const target = spawnTarget();
    try {
      (globalThis as any).__a9Wmic = wmic;
      (globalThis as any).__a9Taskkill = taskkill;
      const started = Date.now();
      const result = await runCleanup(target.pid!, 750);
      expect(Date.now() - started).toBeLessThan(1900);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/wmic timed out|unable to prove cleanup/i);
      const helperPid = Number(fs.readFileSync(helperPidFile, 'utf8'));
      expect(() => process.kill(helperPid, 0)).toThrow();
      expect(() => process.kill(target.pid!, 0)).toThrow();
    } finally {
      const closed = new Promise<void>((resolve) => target.once('close', () => resolve()));
      if (target.exitCode === null && target.signalCode === null) { target.kill('SIGKILL'); await closed; }
      delete (globalThis as any).__a9Wmic;
      delete (globalThis as any).__a9Taskkill;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 10000);

  it('times out a non-exiting taskkill helper and leaves no helper process', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-63-runner-'));
    const wmic = path.join(root, 'wmic.js');
    const taskkill = path.join(root, 'taskkill.js');
    const helperPidFile = path.join(root, 'taskkill.pid');
    fs.writeFileSync(wmic, 'process.exitCode = 0;\n');
    fs.writeFileSync(taskkill, hangingHelper(helperPidFile));
    const target = spawnTarget();
    try {
      (globalThis as any).__a9Wmic = wmic;
      (globalThis as any).__a9Taskkill = taskkill;
      const started = Date.now();
      const result = await runCleanup(target.pid!, 750);
      expect(Date.now() - started).toBeLessThan(1900);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/taskkill timed out|unable to prove cleanup/i);
      const helperPid = Number(fs.readFileSync(helperPidFile, 'utf8'));
      expect(() => process.kill(helperPid, 0)).toThrow();
    } finally {
      const closed = new Promise<void>((resolve) => target.once('close', () => resolve()));
      if (target.exitCode === null && target.signalCode === null) { target.kill('SIGKILL'); await closed; }
      delete (globalThis as any).__a9Wmic;
      delete (globalThis as any).__a9Taskkill;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 10000);
});
