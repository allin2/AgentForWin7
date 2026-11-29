/**
 * Office host kernel contract (architecture governance batch B2).
 *
 * The kernel owns rules that six Office hosts previously copied: identity shape, canonical JSON,
 * deep freeze, regular-file / absent-target checks and the descriptor-verified bounded hash.
 * Callers keep their own error codes through rejection callbacks; the second block proves the
 * public service still reports each module's own code.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IoGuard, captureAnchor } from '../../src/directory-identity';
import {
  assertAbsent, deepFreeze, hashOfficeFile, lstatRegularFile, officeCanonicalJson, officeIdentityKey, officeSha256,
} from '../../src/a9-office-kernel';
import { A9WorkspaceService, OfficeBatchIdentity } from '../../src';

// The real module object: namespace imports are not configurable, so spies attach here.
const nodeFs: typeof fs = require('fs');
const roots: string[] = [];
afterEach(() => {
  jest.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function tempRoot(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-office-kernel-')));
  roots.push(root);
  return root;
}
class Rejected extends Error {
  constructor(readonly code: string) { super(code); }
}
const reject = (code: string) => (): never => { throw new Rejected(code); };
const guardFor = (root: string) => new IoGuard([captureAnchor(root)]);
const identity: OfficeBatchIdentity = { workspaceId: 'ws-kernel', conversationId: 'conv-kernel', turnId: 'turn-kernel' };

describe('office kernel rules', () => {
  it('canonical JSON sorts nested object keys, keeps array order and drops undefined members', () => {
    const a = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined }, e: 'x' };
    const b = { e: 'x', a: { d: [3, { y: 2, z: 1 }] }, b: 1 };
    expect(officeCanonicalJson(a)).toBe('{"a":{"d":[3,{"y":2,"z":1}]},"b":1,"e":"x"}');
    expect(officeCanonicalJson(b)).toBe(officeCanonicalJson(a));
    expect(officeSha256(officeCanonicalJson(a))).toBe(crypto.createHash('sha256').update(officeCanonicalJson(b)).digest('hex'));
  });

  it('deep freeze freezes nested objects and arrays in place', () => {
    const value = deepFreeze({ list: [{ x: 1 }], nested: { y: 2 } });
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.list)).toBe(true);
    expect(Object.isFrozen(value.list[0])).toBe(true);
    expect(Object.isFrozen(value.nested)).toBe(true);
  });

  it('identity keys accept exactly the three bounded ids and reject every other shape through the callback', () => {
    expect(officeIdentityKey(identity, reject('BAD'))).toBe('["ws-kernel","conv-kernel","turn-kernel"]');
    const invalid: unknown[] = [
      null,
      { workspaceId: 'w', conversationId: 'c' },
      { ...identity, extra: 'x' },
      { ...identity, turnId: '' },
      { ...identity, turnId: 'a'.repeat(129) },
      { ...identity, turnId: 'has space' },
      { ...identity, turnId: '中文' },
      { ...identity, turnId: 7 },
    ];
    for (const value of invalid) {
      expect(() => officeIdentityKey(value as OfficeBatchIdentity, reject('BAD'))).toThrow(new Rejected('BAD'));
    }
    expect(officeIdentityKey({ ...identity, turnId: 'a'.repeat(128) }, reject('BAD'))).toContain('a'.repeat(128));
  });

  it('regular-file check rejects directories and links instead of following them', () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, '中文 文件.txt');
    fs.writeFileSync(file, 'bytes');
    fs.mkdirSync(path.join(root, 'dir'));
    fs.symlinkSync(file, path.join(root, 'link.txt'));
    expect(lstatRegularFile(file, guard, reject('NOT_REGULAR')).size).toBe(5);
    expect(() => lstatRegularFile(path.join(root, 'dir'), guard, reject('NOT_REGULAR'))).toThrow(new Rejected('NOT_REGULAR'));
    expect(() => lstatRegularFile(path.join(root, 'link.txt'), guard, reject('NOT_REGULAR'))).toThrow(new Rejected('NOT_REGULAR'));
  });

  it('absent check passes only on ENOENT; existing targets reject and other lstat failures propagate', () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, 'exists.txt');
    fs.writeFileSync(file, 'x');
    expect(() => assertAbsent(path.join(root, 'missing.txt'), guard, reject('EXISTS'))).not.toThrow();
    expect(() => assertAbsent(file, guard, reject('EXISTS'))).toThrow(new Rejected('EXISTS'));
    expect(() => assertAbsent(path.join(file, 'child'), guard, reject('EXISTS'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }));
  });

  function hooks(guard: IoGuard, onCancelledCheck?: () => void) {
    return {
      statRegular: (target: string) => lstatRegularFile(target, guard, reject('NOT_REGULAR')),
      cancelled: () => onCancelledCheck?.(),
      rejectByteLimit: reject('BYTE_LIMIT'),
      rejectDrift: reject('DRIFT'),
    };
  }

  it('hashes through a verified descriptor and returns the stat identity', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, 'big.bin');
    const bytes = crypto.randomBytes(200 * 1024);
    fs.writeFileSync(file, bytes);
    const result = await hashOfficeFile(file, guard, bytes.length, hooks(guard));
    const stat = fs.lstatSync(file);
    expect(result.sha256).toBe(crypto.createHash('sha256').update(bytes).digest('hex'));
    expect(result.identity).toEqual({ dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
  });

  it('rejects files over the byte limit before opening them', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(10));
    const open = jest.spyOn(nodeFs, 'openSync');
    await expect(hashOfficeFile(file, guard, 9, hooks(guard))).rejects.toEqual(new Rejected('BYTE_LIMIT'));
    expect(open).not.toHaveBeenCalled();
  });

  it('rejects a source that grows while it is being read', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, 'grow.bin');
    fs.writeFileSync(file, Buffer.alloc(150 * 1024, 1));
    let checks = 0;
    const grow = () => { if (++checks === 3) fs.appendFileSync(file, 'late writer'); };
    await expect(hashOfficeFile(file, guard, 1024 * 1024, hooks(guard, grow))).rejects.toEqual(new Rejected('DRIFT'));
  });

  it('rejects when the path resolves to another file after the read even though the descriptor is unchanged', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, 'source.bin');
    const other = path.join(root, 'other.bin');
    fs.writeFileSync(file, Buffer.alloc(150 * 1024, 3));
    fs.writeFileSync(other, Buffer.alloc(150 * 1024, 3));
    // The descriptor stays on the original inode; only the final path lookup sees a different file.
    let lookups = 0;
    const base = hooks(guard);
    const statRegular = (target: string) => base.statRegular(++lookups === 2 ? other : target);
    await expect(hashOfficeFile(file, guard, 1024 * 1024, { ...base, statRegular })).rejects.toEqual(new Rejected('DRIFT'));
    expect(lookups).toBe(2);
  });

  it('propagates the caller cancellation and closes the descriptor', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const file = path.join(root, 'cancel.bin');
    fs.writeFileSync(file, Buffer.alloc(150 * 1024, 2));
    const close = jest.spyOn(nodeFs, 'closeSync');
    let checks = 0;
    const cancel = () => { if (++checks === 2) throw new Rejected('CANCELLED'); };
    await expect(hashOfficeFile(file, guard, 1024 * 1024, hooks(guard, cancel))).rejects.toEqual(new Rejected('CANCELLED'));
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('Office services keep their own error codes on the shared kernel', () => {
  const approval = {
    async consume(_id: string, binding: { bindingSha256: string }) {
      return { status: 'approved' as const, bindingSha256: binding.bindingSha256 };
    },
  };
  const badIdentity = { ...identity, extra: 'x' } as unknown as OfficeBatchIdentity;

  it('archive: invalid identity and existing destination', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    fs.writeFileSync(path.join(root, 'existing.zip'), 'zip');
    const service = new A9WorkspaceService(root, { officeArchiveApproval: approval as never });
    await expect(service.planArchive(identity, { sources: ['a.txt'], destination: 'existing.zip' }))
      .rejects.toMatchObject({ code: 'ARCHIVE_TARGET_EXISTS' });
    const plan = await service.planArchive(identity, { sources: ['a.txt'], destination: 'out.zip' });
    await expect(service.executeArchive({ planId: plan.planId, identity: badIdentity, approvalId: 'ui-authorized' }))
      .rejects.toMatchObject({ code: 'ARCHIVE_IDENTITY_INVALID' });
  });

  it('batch: invalid identity and existing destination', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    fs.writeFileSync(path.join(root, 'src.txt'), 'a');
    fs.writeFileSync(path.join(root, 'taken.txt'), 'b');
    const service = new A9WorkspaceService(root, { officeBatchApproval: approval as never });
    await expect(service.planOrganize(identity, [{ kind: 'move', source: 'src.txt', destination: 'taken.txt' }]))
      .rejects.toMatchObject({ code: 'BATCH_TARGET_EXISTS' });
    const plan = await service.planOrganize(identity, [{ kind: 'move', source: 'src.txt', destination: 'moved.txt' }]);
    await expect(service.executeOrganize({
      planId: plan.planId, identity: badIdentity, selectedActionIds: plan.actions.map(a => a.actionId), approvalId: 'ui-authorized',
    })).rejects.toMatchObject({ code: 'BATCH_IDENTITY_INVALID' });
  });

  it('skills: invalid identity at plan and execute', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const service = new A9WorkspaceService(root, { officeSkillsApproval: approval as never });
    await expect(service.planInstallOfficeSkills(badIdentity)).rejects.toMatchObject({ code: 'SKILLS_IDENTITY_INVALID' });
    const plan = await service.planInstallOfficeSkills(identity);
    await expect(service.executeInstallOfficeSkills({ planId: plan.planId, identity: badIdentity, approvalId: 'ui-authorized' }))
      .rejects.toMatchObject({ code: 'SKILLS_IDENTITY_INVALID' });
  });

  it('mail: invalid identity at execute', async () => {
    const root = tempRoot();
    const guard = guardFor(root);
    const service = new A9WorkspaceService(root, { officeMailApproval: approval as never });
    const plan = await service.planMailExtract(identity, { source: 'mock', messageId: 'mock-msg-002', destinationDir: '邮件附件' });
    await expect(service.executeMailExtract({ planId: plan.planId, identity: badIdentity, approvalId: 'ui-authorized' }))
      .rejects.toMatchObject({ code: 'MAIL_IDENTITY_INVALID' });
  });
});
