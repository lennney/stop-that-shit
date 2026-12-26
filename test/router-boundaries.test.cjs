'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { handleCodexHook } = require('../src/adapters/codex-hooks.cjs');

function fixture(t) {
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'sts-watch-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 let n=0;
 const hook=(hook_event_name,extra={})=>handleCodexHook({cwd,hook_event_name,session_id:'main',turn_id:'t1',...extra},{dataDir:cwd,optimized:true})?.hookSpecificOutput;
 hook('SessionStart',{source:'startup'});
 hook('UserPromptSubmit',{prompt:'$stop-that-shit guard change'});
 const pre=(tool_name,tool_input,extra={})=>hook('PreToolUse',{tool_name,tool_input,tool_use_id:'call'+ ++n,...extra})?.permissionDecision==='deny';
 return {cwd,pre,hook};
}
test('only a registered writer with a matching active lease may edit',t=>{
 const {cwd,pre}=fixture(t);
 const digest=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
 const prev=process.env.STS_CODEX_ROUTER_STATE;
 process.env.STS_CODEX_ROUTER_STATE=cwd;
 t.after(()=>{if(prev)process.env.STS_CODEX_ROUTER_STATE=prev;else delete process.env.STS_CODEX_ROUTER_STATE;});
 const child={agent_id:'agent-a',agent_type:'worker'};
 const row={slot:'worker',task_name:'workstream_case_worker',model:'test',owner:digest('main'),child_thread_id:'agent-a',status:'completed',task_nonce:'a1',workspace:cwd};
 const save=()=>fs.writeFileSync(path.join(cwd,'native-tasks.json'),JSON.stringify({version:1,tasks:{'agent-a':row}}));
 const write=()=>pre('Bash',{command:"$p='demo'; New-Item -ItemType Directory -Path $p"},child);
 assert(!write());save();assert(write());
 delete process.env.STS_CODEX_ROUTER_STATE;
 assert(!write());
 process.env.STS_CODEX_ROUTER_STATE=cwd;
 assert(pre('apply_patch','*** Begin Patch\n*** Add File: a.txt\n+OK\n*** End Patch',child));
 assert(!pre('Bash',{command:"rg 'mkdir' .; Get-Content readme.txt"},child));
 assert(!pre('Bash',{command:'mkdir demo'}));
 row.status='running';save();assert(write());
 const workspace=process.platform==='win32'?fs.realpathSync.native(cwd).toLowerCase():fs.realpathSync.native(cwd);
 fs.mkdirSync(path.join(cwd,'native-leases'));
 const lease={version:2,state:'active',owner:row.owner,workspace,task_nonce:'a1',child_thread_id:'agent-a'};
 const set=extra=>fs.writeFileSync(path.join(cwd,'native-leases',digest(workspace)+'.json'),JSON.stringify({...lease,...extra}));
 for (const mismatch of [{state:'reserved'},{task_nonce:'b1'},{child_thread_id:'other'},{owner:'other'},{workspace:'elsewhere'}]) {set(mismatch);assert(write());}
 set({});assert(!write());row.status='completed';save();assert(write());
});
test('local-only board scope gates explicit sends and preserves normal UI actions',t=>{
 const {cwd,hook}=fixture(t);
 const digest=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
 const row={slot:'computer-use',task_name:'workstream_case_computer_use',model:'test',owner:digest('main'),child_thread_id:'child',task_nonce:'a',workspace:cwd};
 fs.writeFileSync(path.join(cwd,'native-tasks.json'),JSON.stringify({version:1,tasks:{child:row}}));
 const workspace=process.platform==='win32'?cwd.toLowerCase():cwd;
 fs.mkdirSync(path.join(cwd,'swarm'));
 const binding=digest(JSON.stringify(['child','a','test','computer-use',null]));
 const save=(state,scope='Local-only. No sending or saving.')=>fs.writeFileSync(path.join(cwd,'swarm',digest(row.owner+'\nworkspace/'+workspace)+'.json'),JSON.stringify({version:1,tasks:[{ownerKey:binding,state,assignee:row.task_name,scope}]}));
 const prev=process.env.STS_CODEX_ROUTER_STATE;
 process.env.STS_CODEX_ROUTER_STATE=cwd;
 t.after(()=>{if(prev)process.env.STS_CODEX_ROUTER_STATE=prev;else delete process.env.STS_CODEX_ROUTER_STATE;});
 let id = 0;
 const denied = steps => hook('PreToolUse', {
   agent_id: 'child', agent_type: 'worker', tool_name: 'mcp__cua_driver__run_steps',
   tool_input: {steps}, tool_use_id: 'step-' + ++id
 })?.permissionDecisionReason?.includes('ROUTER_DESKTOP_SCOPE') || false;
 save('working');
 assert(denied([{click:{name:'发送'}}]));assert(denied([{tool:'click',args:{name:'Save'}}]));
 assert(!denied([{click:{name:'Send settings'}},{click:{x:4,y:5}},{set_value:{name:'Name',value:'Send'}}]));
 save('working','Background only. No typing. No scrolling.');
 assert(denied([{tool:'activate_window'}]));
 assert(denied([{scroll:{}}]));
 assert(denied([{type_text:{text:'example'}}]));
 assert(!denied([{click:{name:'Help', delivery_mode:'background'}}]));
 save('verified');assert(!denied([{click:{name:'Send'}}]));
});

test('review sees explicit delegated writes, including follow-ups and board changes', t => {
  const { pre, hook } = fixture(t);
  const board = 'mcp__codex_multimodel_subagent_router__router_swarm_board';
  hook('UserPromptSubmit', {prompt:'$stop-that-shit guard review'});
  assert(!pre(board, {action:'read'}));
  assert(pre(board, {action:'assign', brief:'Inspect', writes:['src/a.js']}));
  for (const name of ['spawn_agent', 'collaborationspawn_agent', 'collaborationfollowup_task', 'followup_task', 'send_input']) {
    const call = message => pre(name, {message, target:'child', task_name:'reviewer'});
    for (const msg of ['Implement a new payment module.', 'Check the failure and implement checkout.', '请新增支付模块', 'Check logs. Then edit file.txt.']) assert(call(msg), msg);
    for (const msg of ['Check the current failure.', 'Do not edit files. Check the error.', 'Inspect how to implement this.', '检查当前问题，不要修改文件']) assert(!call(msg), msg);
  }
  hook('UserPromptSubmit', {prompt:'$stop-that-shit guard change agents=0'});
  assert(pre('spawn_agent',{message:'Implement checkout.'}));
  assert(pre('collaborationfollowup_task',{message:'Check the current failure.'}));
});

test('parent progress and shell diagnostics remain usable without allowing edits', t => {
  const { pre, hook } = fixture(t);
  hook('UserPromptSubmit', {prompt:'$stop-that-shit guard review'});
  const send = (message,target='/root') => pre('collaborationsend_message',{target,message});
  assert(!send('The requested verification passed.'));
  assert(!send('Tests passed.', '..'));
  assert(send('Tests passed. Push the changes.'));
  assert(send('Tests passed.', 'peer'));
  const shell = command => pre('Bash',{command});
  assert(shell("$p='a'; Set-Content -Path $p -Value 1"));
  assert(shell("$p='a'; [IO.File]::WriteAllText($p, 'x')"));
  assert(!shell("$p='a'; Get-Content -Path $p"));
  assert(!shell("rg 'Set-Content|Remove-Item' src"));
});