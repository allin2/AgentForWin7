import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url);
const plan=require('../../release/validation/win7-alpha3/version-plan.cjs');
const fixture=require('./execution-binding-fixture.cjs');
const base=require('../a9-42-office-journey.cjs');
const journey=require('../journeys/lightweight.cjs');
function make(kind = 'WIN7_56_EXECUTION_BINDING'){
  const binding=JSON.parse(fixture.bytes());
  binding.kind = kind;
  const files=Object.fromEntries(plan.STAGES.map(s=>[s.id,
    (s.id==='batch2'?Object.keys(require('../../release/validation/win7-alpha3/controller/execution-tools.cjs').pins()):base.driverClosure(path.basename(s.entry)))
      .map(name=>({path:name,sha256:fixture.sha(name)}))]));
  return plan.create({binding,targetSession:2,runs:Object.fromEntries(plan.STAGES.map(s=>[s.id,crypto.randomUUID()])),files});
}
test('Alpha.11 version plan verifies the new binding across all stages', () => {
  const p = make('WIN7_65_EXECUTION_BINDING');
  assert.equal(plan.verify(p), p);
  const legacyBinding = {
    schema_version: 1, kind: 'WIN7_56_EXECUTION_BINDING', evidence_class: p.evidence_class,
    run_id: p.stages[1].run_id, formal_input_lock_sha256: p.formal_input_lock_sha256,
    approval_registry: p.approval_registry, candidate: p.candidate,
    target: { machine_name: p.target.machine_name, account_sid: p.target.account_sid },
  };
  p.stages[1].execution_binding_sha256 = fixture.sha(JSON.stringify(legacyBinding, null, 2) + '\n');
  assert.throws(() => plan.verify(p), /BINDING_SHA/);
});
test('version plan keeps the exact legacy matrix and requires every new stage in order',()=>{
  const p=make();assert.equal(plan.verify(p),p);assert.equal(p.legacy_cases.length,37);
  assert.equal(p.legacy_cases.flatMap(c=>c.assertions).length,67);
  assert.equal(plan.next(p,[]).id,'batch2');
  for(const mutate of [p=>p.stages.pop(),p=>p.stages[3].coverage.pop(),p=>p.stages.reverse(),
    p=>p.stages[1].run_id=p.stages[0].run_id,p=>p.limits.max_real_model_requests=61]){
    const changed=JSON.parse(JSON.stringify(p));mutate(changed);assert.throws(()=>plan.verify(changed));
  }
  const first=p.stages[0];const report={stage:first.id,run_id:first.run_id,source_commit:p.candidate.source_commit,
    package_sha256:p.candidate.package_sha256,execution_binding_sha256:first.execution_binding_sha256,
    coverage:first.coverage,status:'PASS',postflight:'PASS'};
  assert.equal(plan.next(p,[report]).id,'background-recovery');
  for(const change of [{run_id:crypto.randomUUID()},{postflight:'UNKNOWN'},{status:'HALTED'},{coverage:[]}])
    assert.throws(()=>plan.next(p,[{...report,...change}]));
});
test('the new text journey crosses actual Runtime, Gateway, Workspace and SQLite',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'a943-runtime-'));
  const workspaceRoot=path.join(root,'中文 workspace');fs.mkdirSync(workspaceRoot);
  // Pixel generation is not the behavior under this Node20 text-only test.
  journey.seed(workspaceRoot,{createFromBitmap:()=>({toPNG:()=>Buffer.from('fixture image'),toJPEG:()=>Buffer.from('fixture jpeg')})});
  const server=base.startFixture(()=>{}, {deadline:Date.now()+20000,versionTools:true});
  const url=await server.listen();
  const {createA9AgentRuntime}=require('../../../src/shell/product/a9-agent-runtime.js');
  const runtime=createA9AgentRuntime({workspaceRoot,dataRoot:path.join(root,'data'),ownerId:'main-'+process.pid});
  try{
    runtime.setMode('full_access');
    await runtime.configureProvider({baseUrl:url,model:'a943-text-fixture',skipProbe:true,imageInputEnabled:false});
    const result=await runtime.submitTurn('a943:tools:off');
    assert.ok(['completed','completed_with_warnings'].includes(result.result?.outcome), JSON.stringify({ result, fixtureErrors: server.state.errors }));
    assert.equal(server.state.errors.length,0,server.state.errors.join(','));
    assert.equal(server.state.lightweight?.done,true);
    assert.equal(server.state.lightweight.results.length,6);
    assert.equal(fs.readFileSync(path.join(workspaceRoot,journey.NOTE),'utf8'),'第一行\n新锚点\n第三行\n');
    const Database=require('better-sqlite3');const db=new Database(path.join(root,'data/a9-state.db'),{readonly:true});
    try{
      const events=db.prepare('SELECT event_type,payload_json FROM a9_events').all();
      assert.ok(events.some(e=>e.payload_json.includes('edit')));
      assert.ok(events.some(e=>e.payload_json.includes('a943-sample')));
    }finally{db.close();}
  }finally{await runtime.shutdown();await server.close();}
});


test('image continuation keeps the latest textual control prompt and does not route a later Office prompt backwards', () => {
 const journey=require('../journeys/lightweight.cjs');
 const state={lightweight:{kind:'on',next:1,index:1,pending:{id:'image-1'},results:[],done:false}};
 const parsed={tools:[{function:{name:'read_image'}}],messages:[{role:'user',content:'a943:tools:off'},
  {role:'user',content:'a943:tools:on'},{role:'tool',tool_call_id:'image-1',content:JSON.stringify({outputWidth:1280})},
  {role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}]};
 const response=journey.step(state,parsed);assert.equal(response.tool_calls[0].function.name,'read_image');
 assert.equal(JSON.parse(response.tool_calls[0].function.arguments).path,journey.JPEG);
 assert.equal(state.lightweight.results.length,1);
 assert.equal(journey.step(state,{...parsed,messages:[...parsed.messages,{role:'user',content:'a942:office:new'}]}),null);
 const bad={lightweight:{kind:'on',next:1,index:1,pending:{id:'different'},results:[],done:false}};
 assert.throws(()=>journey.step(bad,parsed),/TOOLS_RESULT_BINDING/);
});

test('follow-on win7-dev drivers bind scope on every a9 action and verify real late-reply error codes', async () => {
 const win7DevDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
 const driverPaths = [
  'a9-3440-trial.cjs',
  'journeys/lightweight.cjs',
  'a9-42-office-journey.cjs',
  'a9-42-real-model-trial.cjs',
 ];
 for (const rel of driverPaths) {
  const src = fs.readFileSync(path.join(win7DevDir, rel), 'utf8');
  const refs = [...src.matchAll(/window\.win7Agent\.a9(?:\.[A-Za-z0-9_]+|\[[^\]]+\]|\b)/g)].map(m => m[0]);
  const allowed = new Set([
   'window.win7Agent.a9',
   'window.win7Agent.a9.snapshot',
   'window.win7Agent.a9.forScope',
   'window.win7Agent.a9.activateWorkspace',
  ]);
  const unexpected = refs.filter(r => !allowed.has(r));
  assert.deepEqual(unexpected, [], `${rel} has unscoped a9 refs: ${unexpected.join(', ')}`);
 }
 const officeSrc = fs.readFileSync(path.join(win7DevDir, 'a9-42-office-journey.cjs'), 'utf8');
 assert.match(officeSrc, /CANCEL_LATE_REPLY_NO_REDISPATCH[\s\S]*A9_QUESTION_REPLY_CONFLICT[\s\S]*A9_QUESTION_STALE/);

 const productDir = path.resolve(win7DevDir, '../../src/shell/product');
 const { createA9ProductRequestHandler } = require(path.join(productDir, 'a9-product-ipc.js'));
 const { createA9WorkspaceRegistry } = require(path.join(productDir, 'a9-workspace-registry.js'));
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-followon-scope-'));
 try {
  const activeConversationId = 'conv-active';
  const calls = [];
  const runtime = {
   status: 'ready',
   getSnapshot: () => ({ status: 'ready', agentStatus: 'idle', activeConversationId }),
   activateConversation: async (id) => { calls.push(['activate', id]); return { ok: true }; },
   renameConversation: async (id, title) => { calls.push(['rename', id, title]); return { ok: true }; },
   answerQuestion: async () => { throw Object.assign(new Error('问询已变化，请刷新后重试。'), { code: 'A9_QUESTION_STALE' }); },
  };
  const registry = createA9WorkspaceRegistry({ createRuntime: () => runtime });
  registry.open(root);
  registry.activate(root);
  const handler = createA9ProductRequestHandler({ workspaceRegistry: registry, isValidRendererSender: () => true });
  const window = {};
  const invoke = (_channel, request) => handler({}, request);
  vm.runInNewContext(fs.readFileSync(path.join(productDir, 'preload.js'), 'utf8'), {
   require: () => ({
    ipcRenderer: { invoke },
    contextBridge: { exposeInMainWorld: (name, value) => { window[name] = value; } },
   }),
   process: { argv: [] }, setTimeout, setInterval, clearTimeout, clearInterval,
  });

  const snap = (await window.win7Agent.a9.snapshot()).snapshot;
  assert.equal((await window.win7Agent.a9.activateConversation('conv-old')).error.code, 'A9_SCOPE_REQUIRED');
  assert.equal((await window.win7Agent.a9.renameConversation(activeConversationId, journey.TITLE)).error.code, 'A9_SCOPE_REQUIRED');
  assert.equal((await window.win7Agent.a9.replyQuestion(activeConversationId, 'q-1', 1, 'answered', 'ok')).error.code, 'A9_SCOPE_REQUIRED');
  assert.deepEqual(calls, []);

  assert.equal((await window.win7Agent.a9.forScope(snap.scope).activateConversation('conv-old')).ok, true);
  assert.equal((await window.win7Agent.a9.forScope(snap.scope).renameConversation(activeConversationId, journey.TITLE)).ok, true);
  const staleReply = await window.win7Agent.a9.forScope(snap.scope).replyQuestion(activeConversationId, 'q-1', 1, 'answered', 'ok');
  assert.equal(staleReply.ok, false);
  assert.equal(staleReply.error.code, 'A9_QUESTION_STALE');
  assert.deepEqual(calls, [['activate', 'conv-old'], ['rename', activeConversationId, journey.TITLE]]);
 } finally {
  fs.rmSync(root, { recursive: true, force: true });
 }
});
