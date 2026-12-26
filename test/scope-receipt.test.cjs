'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {decision,SERIAL}=require('../src/serial-check.cjs');
const key='b'.repeat(64);
const active={items:{[SERIAL]:'test'},checks:{[key]:'test'},checkItems:{[key]:'63'}};
const routes=['collaborationspawn_agent','collaborationfollowup_task','mcp__codex_app__send_message_to_thread','mcp__codex_app__create_thread','collaborationsend_message','mcp__codex_multimodel_subagent_router__router_swarm_board'];
function gate(name,message,watch=active){
 const input=name.endsWith('router_swarm_board')?{action:'assign',brief:message}:name.includes('codex_app')?{prompt:message}:{message};
 return decision({turnId:'test',action:{name,input}},watch)?.reasonCode;
}
function check(lines,deny,names=routes){
 for(const text of lines)for(const name of names)assert.equal(gate(name,text),deny?'SERIAL_DELIVERY_REQUIRED':undefined,name+' '+text);
}
test('parallel work cannot inherit a timing reference from the current test',()=>{
 check(['While the current test runs, implement the billing dashboard.','当前回归期间，开发独立的支付模块','在当前测试结束前，新增结算模块。','Implement checkout while the current regression runs.'],true);
});
test('mixed targets cannot share a diagnostic exemption in either language',()=>{
 check(['Diagnose the current failure, then implement a billing dashboard.','复核当前项报错，然后新增支付模块。',
 'Check the current failure and implement a billing dashboard.','排查当前项报错并开发独立支付模块。',
 'Check item 63 and then build an unrelated service.','Check the current issue. Also implement checkout.',
 'Fix an independent billing module and check the current item.','核对当前项失败，顺便实现支付功能。','Could you investigate the current failure and implement checkout?'],true);
});
test('diagnostics are invariant to a trailing question mark',()=>{
 for(const end of ['','?','？'])check(['Can you check the current failure','Please diagnose the current failure','请帮我排查当前项失败原因','能否核对第63项测试结果','Review item 63'].map(s=>s+end),false);
 check(['Can you start the next item?','能否先处理第65项？'],true,routes.slice(0,4));
 check(['Can you start the next item?'],false,['collaborationsend_message']);
});
test('pausing, reporting and diagnostic substeps remain actionable',()=>{
 check(['Please report status','Pause and wait','现在进展如何？','请暂停并等待当前项测试结束','Check the current failure and report findings.',
 'Inspect the current failure and review the logs.','Review item 63 only. Do not start item 65.',
 '排查当前项报错并核对日志，然后汇报结果。','检查当前项。不要开始下一项。','Can you reproduce the current failure? Please report the result.'],false);
});
test('restart and status messages do not excuse new deliverables',()=>{
 check(['Report status and implement checkout','暂停当前项，然后实现另一个支付模块','Please wait, then build an unrelated dashboard.'],true);
});
test('ordinary work is released when verification ends',()=>{
 const text='Implement a billing dashboard.';
 for(const n of routes.slice(0,4)){
  assert.equal(gate(n,text),'SERIAL_DELIVERY_REQUIRED');
  assert.equal(gate(n,text,{items:active.items}),undefined);
  assert.equal(gate(n,text,{items:{}}),undefined);
 }
});
