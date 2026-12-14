import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { OfficeBatchIdentity } from '../../src/a9-office-batch';
import type { KnowledgeMemoryApprovalBinding } from '../../src/a9-knowledge-memory';

const {
  A9WorkspaceService, KNOWLEDGE_MANIFEST_PATH, KNOWLEDGE_DEFAULT_IGNORE_PATTERNS,
  knowledgeMemoryPath, parseKnowledgeMemory, serializeKnowledgeMemory, parseKnowledgeManifest,
} = require('../../dist') as typeof import('../../src');

const identity = (turnId: string): OfficeBatchIdentity => ({ workspaceId: 'ws-81', conversationId: 'conv-81', turnId });
const roots: string[] = [];
const NOW = new Date('2026-12-11T08:00:00.000Z');

function workspace(options: { approve?: (id: string, binding: KnowledgeMemoryApprovalBinding) => boolean } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-81 知识 记忆-')));
  roots.push(root);
  const bindings: KnowledgeMemoryApprovalBinding[] = [];
  const service = new A9WorkspaceService(root, {
    containsSensitiveData: (value: string | Buffer) => String(value).includes('SECRET-TOKEN-81'),
    knowledgeMemoryApproval: {
      async consume(id: string, binding: KnowledgeMemoryApprovalBinding) {
        bindings.push(binding);
        if (options.approve ? !options.approve(id, binding) : id !== 'ui-approved') {
          throw Object.assign(new Error('denied'), { code: 'UI_DENIED' });
        }
        return { status: 'approved' as const, bindingSha256: binding.bindingSha256 };
      },
    },
  });
  return { root, service, bindings };
}

async function save(service: any, turnId: string, input: Record<string, unknown>) {
  const plan = await service.planKnowledgeMemory(identity(turnId), { action: 'save', ...input }, { now: NOW });
  const binding = await service.prepareKnowledgeMemory(plan.planId, identity(turnId));
  const result = await service.executeKnowledgeMemory({ planId: plan.planId, identity: identity(turnId), approvalId: 'ui-approved' });
  return { plan, binding, result };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
afterAll(() => {
  const leftovers = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('a9-81 知识 记忆-'));
  expect(leftovers).toEqual([]);
});

describe('A9-81 knowledge memory format', () => {
  it('blocks unapproved structured writes via canonical and redirected knowledge paths', async () => {
    const { root, service } = workspace();
    const saved = await save(service, 'original', { title: '规则', content: '原文' });
    const target = saved.plan.memory.path;
    const before = fs.readFileSync(path.join(root, target));
    fs.writeFileSync(path.join(root, 'other'), '改写');
    fs.symlinkSync(path.join(root, '.knowledge'), path.join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    await service.read(target);
    for (const action of [
      () => service.write(target, '替换'), () => service.edit(target, '原文', '替换'),
      () => service.write('alias/memories/new.md', '绕过'), () => service.write('.knowledge/wiki/card.md', '绕过'),
      () => service.move(target, 'removed'), () => service.move('other', '.knowledge/memories/new.md'),
      () => service.copy('other', '.knowledge/wiki/copy.md'), () => service.delete('.knowledge', { recursive: true }),
      () => service.writeDocumentCopy('.knowledge/new.xlsx', Buffer.from('x'), { turnId: 'other' }),
    ]) await expect(action()).rejects.toMatchObject({ code: 'KNOWLEDGE_PROTECTED_PATH' });
    expect(fs.readFileSync(path.join(root, target))).toEqual(before);
  });

  it('serializes JSON-scalar frontmatter that round-trips and tolerates BOM/CRLF', () => {
    const doc = {
      schemaVersion: 1 as const, id: 'mem-20261211-a1b2c3d4', title: '付款审批规则', status: 'active' as const, sourceType: 'conversation_memory' as const,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), tags: ['财务', '审批'], body: '金额 ≥ 5 万元需总经理签字。\n第二段',
    };
    const text = serializeKnowledgeMemory(doc);
    expect(text.startsWith('---\n')).toBe(true);
    expect(text).toContain('\nid: "mem-20261211-a1b2c3d4"\n');
    const parsed = parseKnowledgeMemory(text);
    expect(parsed).toMatchObject({ id: doc.id, title: doc.title, status: 'active', tags: ['财务', '审批'], body: doc.body });
    const crlf = '\ufeff' + text.replace(/\n/g, '\r\n');
    expect(parseKnowledgeMemory(Buffer.from(crlf, 'utf8'))).toMatchObject({ id: doc.id, body: doc.body });
    expect(knowledgeMemoryPath(doc.id)).toBe('.knowledge/memories/20261211-a1b2c3d4.md');
  });

  it('rejects malformed memory files, unknown keys and invalid ids', () => {
    expect(() => parseKnowledgeMemory('no frontmatter')).toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MEMORY_FORMAT_INVALID' }));
    expect(() => parseKnowledgeMemory('---\nid: "mem-20261211-a1b2c3d4"\nevil: "x"\n---\nbody'))
      .toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MEMORY_FORMAT_INVALID' }));
    expect(() => parseKnowledgeMemory(Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe])))
      .toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MEMORY_FORMAT_INVALID' }));
    expect(() => knowledgeMemoryPath('../../etc/passwd')).toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MEMORY_ID_INVALID' }));
  });

  it('parses manifests with defaults and rejects invalid external sources', () => {
    const manifest = parseKnowledgeManifest(JSON.stringify({ schemaVersion: 1, externalReadOnlySources: [] }));
    expect(manifest.ignorePatterns).toEqual([...KNOWLEDGE_DEFAULT_IGNORE_PATTERNS]);
    expect(() => parseKnowledgeManifest('{"schemaVersion":2}')).toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MANIFEST_INVALID' }));
    expect(() => parseKnowledgeManifest('{"schemaVersion":1,"externalReadOnlySources":"C:\\\\"}'))
      .toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MANIFEST_INVALID' }));
    expect(() => parseKnowledgeManifest('not json')).toThrow(expect.objectContaining({ code: 'KNOWLEDGE_MANIFEST_INVALID' }));
  });
});

describe('A9-81 KnowledgeMemoryService write chain', () => {
  it('saves a memory with target-bound approval, manifest, checkpoint review and undo', async () => {
    const { root, service, bindings } = workspace();
    const { plan, binding, result } = await save(service, 'turn-save', { title: '付款审批规则', content: '金额 ≥ 5 万元需总经理签字。', tags: ['财务'] });
    expect(plan.purpose).toBe('knowledge_memory_save');
    expect(plan.approvalRequired).toBe(true);
    expect(plan.memory.path).toMatch(/^\.knowledge\/memories\/20261211-[0-9a-f]{8}\.md$/);
    expect(plan.writes.map((write: any) => [write.path, write.kind])).toEqual([[plan.memory.path, 'create'], [KNOWLEDGE_MANIFEST_PATH, 'create']]);
    expect(binding.bindingSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bindings).toHaveLength(1);
    expect(bindings[0].bindingSha256).toBe(binding.bindingSha256);
    expect(bindings[0].writes).toEqual(binding.writes);
    expect(result).toMatchObject({ status: 'completed', code: 'KNOWLEDGE_MEMORY_OK', recovery: 'recorded', checkpointStatus: 'recorded' });

    const stored = parseKnowledgeMemory(fs.readFileSync(path.join(root, plan.memory.path)));
    expect(stored).toMatchObject({ id: plan.memory.id, status: 'active', sourceType: 'conversation_memory', tags: ['财务'] });
    const manifest = parseKnowledgeManifest(fs.readFileSync(path.join(root, KNOWLEDGE_MANIFEST_PATH)));
    expect(manifest).toMatchObject({ schemaVersion: 1, externalReadOnlySources: [] });
    expect(fs.readdirSync(path.join(root, '.knowledge/memories')).filter(name => name.endsWith('.tmp'))).toEqual([]);

    const checkpoints = service.getCheckpointManager();
    expect(checkpoints.getTurnReview('turn-save')!.files.map(file => file.path).sort())
      .toEqual([KNOWLEDGE_MANIFEST_PATH, plan.memory.path].sort());
    // A plan can only be consumed once.
    await expect(service.executeKnowledgeMemory({ planId: plan.planId, identity: identity('turn-save'), approvalId: 'ui-approved' }))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_PLAN_CONSUMED' });

    const undo = checkpoints.undoTurn('turn-save');
    expect(undo.errors).toEqual([]);
    expect(fs.existsSync(path.join(root, plan.memory.path))).toBe(false);
    expect(fs.existsSync(path.join(root, KNOWLEDGE_MANIFEST_PATH))).toBe(false);
  });

  it('supersedes an active memory and restores it through checkpoint undo', async () => {
    const { root, service } = workspace();
    const first = await save(service, 'turn-a', { title: '报销上限', content: '差旅报销上限 300 元/天。' });
    const oldPath = path.join(root, first.plan.memory.path);
    const before = fs.readFileSync(oldPath);
    const manifestBefore = fs.readFileSync(path.join(root, KNOWLEDGE_MANIFEST_PATH));

    const replaced = await save(service, 'turn-b', { title: '报销上限（新）', content: '差旅报销上限 400 元/天。', supersedes: first.plan.memory.id });
    expect(replaced.result.status).toBe('completed');
    expect(replaced.plan.writes.map((write: any) => write.kind)).toEqual(['create', 'modify', 'modify']);
    expect(replaced.plan.memory.supersedes).toBe(first.plan.memory.id);
    const oldDoc = parseKnowledgeMemory(fs.readFileSync(oldPath));
    expect(oldDoc).toMatchObject({ status: 'superseded', supersededBy: replaced.plan.memory.id });
    expect(parseKnowledgeMemory(fs.readFileSync(path.join(root, replaced.plan.memory.path)))).toMatchObject({
      status: 'active', supersedes: first.plan.memory.id,
    });

    // A superseded memory cannot be superseded again.
    await expect(service.planKnowledgeMemory(identity('turn-c'), { action: 'supersede', id: first.plan.memory.id, reason: '重复' }, { now: NOW }))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_MEMORY_NOT_ACTIVE' });

    const undo = service.getCheckpointManager().undoTurn('turn-b');
    expect(undo.errors).toEqual([]);
    expect(fs.readFileSync(oldPath)).toEqual(before);
    expect(fs.readFileSync(path.join(root, KNOWLEDGE_MANIFEST_PATH))).toEqual(manifestBefore);
    expect(fs.existsSync(path.join(root, replaced.plan.memory.path))).toBe(false);

    const supersede = await service.planKnowledgeMemory(identity('turn-d'), { action: 'supersede', id: first.plan.memory.id, reason: '政策已废止' }, { now: NOW });
    expect(supersede.purpose).toBe('knowledge_memory_supersede');
    await service.prepareKnowledgeMemory(supersede.planId, identity('turn-d'));
    const done = await service.executeKnowledgeMemory({ planId: supersede.planId, identity: identity('turn-d'), approvalId: 'ui-approved' });
    expect(done.status).toBe('completed');
    expect(parseKnowledgeMemory(fs.readFileSync(oldPath))).toMatchObject({ status: 'superseded', supersededReason: '政策已废止' });
  });

  it('refuses rejected approvals, changed targets, sensitive content and identity mismatches without writing', async () => {
    const { root, service } = workspace({ approve: () => false });
    const plan = await service.planKnowledgeMemory(identity('turn-x'), { action: 'save', title: 'T', content: 'C' }, { now: NOW });
    await service.prepareKnowledgeMemory(plan.planId, identity('turn-x'));
    const denied = await service.executeKnowledgeMemory({ planId: plan.planId, identity: identity('turn-x'), approvalId: 'ui-approved' });
    expect(denied).toMatchObject({ status: 'failed', code: 'UI_DENIED' });
    expect(fs.existsSync(path.join(root, '.knowledge'))).toBe(false);

    await expect(service.planKnowledgeMemory(identity('turn-y'), { action: 'save', title: 'T', content: 'key SECRET-TOKEN-81' }, { now: NOW }))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_MEMORY_SENSITIVE_DATA' });
    await expect(service.planKnowledgeMemory(identity('turn-y'), { action: 'save', title: 'T', content: 'C', extra: 1 } as any, { now: NOW }))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_INPUT_INVALID' });
    const other = await service.planKnowledgeMemory(identity('turn-z'), { action: 'save', title: 'T', content: 'C' }, { now: NOW });
    await expect(service.prepareKnowledgeMemory(other.planId, identity('turn-other')))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_IDENTITY_MISMATCH' });

    const ok = workspace();
    const target = await ok.service.planKnowledgeMemory(identity('turn-t'), { action: 'save', title: 'T', content: 'C' }, { now: NOW });
    await ok.service.prepareKnowledgeMemory(target.planId, identity('turn-t'));
    fs.mkdirSync(path.join(ok.root, '.knowledge'), { recursive: true });
    fs.writeFileSync(path.join(ok.root, KNOWLEDGE_MANIFEST_PATH), JSON.stringify({ schemaVersion: 1, externalReadOnlySources: [] }));
    const changed = await ok.service.executeKnowledgeMemory({ planId: target.planId, identity: identity('turn-t'), approvalId: 'ui-approved' });
    expect(changed).toMatchObject({ status: 'failed', code: 'KNOWLEDGE_TARGET_EXISTS' });
    expect(fs.existsSync(path.join(ok.root, target.memory.path))).toBe(false);
  });

  it('refuses symlinked .knowledge directories and invalid manifests', async () => {
    const { root, service } = workspace();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a9-81 知识 记忆-outside-')));
    roots.push(outside);
    fs.symlinkSync(outside, path.join(root, '.knowledge'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(service.planKnowledgeMemory(identity('turn-l'), { action: 'save', title: 'T', content: 'C' }, { now: NOW }))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_PATH_REDIRECTED' });
    expect(fs.readdirSync(outside)).toEqual([]);

    const second = workspace();
    fs.mkdirSync(path.join(second.root, '.knowledge'), { recursive: true });
    fs.writeFileSync(path.join(second.root, KNOWLEDGE_MANIFEST_PATH), '{"schemaVersion":9}');
    await expect(second.service.planKnowledgeMemory(identity('turn-m'), { action: 'save', title: 'T', content: 'C' }, { now: NOW }))
      .rejects.toMatchObject({ code: 'KNOWLEDGE_MANIFEST_INVALID' });
  });
});
