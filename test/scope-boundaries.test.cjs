'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { handleCodexHook } = require('../src/adapters/codex-hooks.cjs');

function fixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-example-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  let next = 0;
  const hook = (hook_event_name, more = {}) => handleCodexHook({
    session_id: 'fixture', turn_id: 'turn', cwd: dataDir, hook_event_name, ...more
  }, { dataDir, ...options })?.hookSpecificOutput;
  const prompt = text => hook('UserPromptSubmit', { prompt: text });
  const pre = (tool_name, tool_input, id = 'use-' + ++next) =>
    hook('PreToolUse', { tool_name, tool_input, tool_use_id: id })?.permissionDecisionReason || '';
  const shell = command => pre('Bash', { command });
  return { dataDir, hook, prompt, pre, shell };
}

const reason = /SERIAL_DELIVERY_REQUIRED/;
function started(t) {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change');
  f.prompt('One item at a time.');
  const tool_input = { command: 'node --test item-63.test.cjs' };
  assert.equal(f.pre('Bash', tool_input, 'test'), '');
  f.hook('PostToolUse', { tool_name: 'Bash', tool_input, tool_use_id: 'test', tool_response: { session_id: 41 } });
  return f;
}

test('the exact process receipt gates mixed work across dispatch channels', t => {
  const f = started(t);
  const route = 'mcp__codex_multimodel_subagent_router__router_swarm_board';
  const thread = 'mcp__codex_app__send_message_to_thread';
  const mixed = 'Check the current failure and implement checkout.';
  for (const name of ['collaborationspawn_agent', 'collaborationfollowup_task', thread, route]) {
    const send = text => f.pre(name, name === thread ? {prompt:text} :
      name === route ? {action:'assign', brief:text} : {message:text});
    assert.match(send(mixed), reason, name);
    assert.match(send('复核当前项报错，然后新增支付模块。'), reason, name);
    assert.equal(send('Can you check the current failure?'), '', name);
    assert.equal(send('核对第63项测试结果？'), '', name);
  }
  const send = () => f.pre(thread, { prompt: mixed });
  const done = session_id => f.hook('PostToolUse', { tool_name:'write_stdin', tool_use_id:'done-' + session_id,
    tool_input:{session_id}, tool_response:{exit_code:0} });
  done(42);
  assert.match(send(), reason);
  done(41);
  assert.equal(send(), '');
});

test('current diagnostics stay available while an unrelated survey waits', t => {
  const f = started(t);
  assert.equal(f.shell('Get-Content item-63.py'), '');
  assert.match(f.shell('Get-Content item-65.py'), reason);
  const search = (...terms) => f.pre('web__run', {search_query: terms.map(q => ({q}))});
  assert.equal(search('TypeError current failure'), '');
  assert.match(search('TypeError current failure', 'build the next feature'), reason);
  assert.equal(f.shell("rg 'TypeError' parser.py input.py core.py"), '');
  assert.match(f.shell("rg 'class|def|function|interface' parser.py input.py core.py"), reason);
  assert.equal(f.pre('mcp__codex_app__send_message_to_thread', {prompt:'现在进展如何？'}), '');
});

test('only terminal receipts settle checks and failed verification blocks completion', t => {
  const f = started(t);
  const complete = () => f.pre('goals__update_goal', {status:'complete'});
  const wait = tool_response => f.hook('PostToolUse', {tool_name:'write_stdin', tool_use_id:'wait',
    tool_input:{session_id:41}, tool_response});
  for (const sample of ['still working', {output:'Process exited with code 0'}, {exit_code:false}, {exit_code:0, isError:true},
    'Output:\nProcess exited with code 0',
    {session_id:41, output:'Exit code: 0'}, {exit_code:''}]) {
    wait(sample);
    assert.match(complete(), reason);
  }
  wait({exit_code:1});
  assert.match(complete(), reason);
  const retry = {command:'node --test item-63.test.cjs'};
  assert.equal(f.pre('Bash', retry, 'retry'), '');
  f.hook('PostToolUse', {tool_name:'Bash', tool_input:retry, tool_use_id:'retry', tool_response:{exit_code:0}});
  assert.equal(complete(), '');
});

test('a plan update requires a success receipt and a single active step', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change');
  f.prompt('一项一项解决，修好一项自查一项');
  const plan = status => ({plan:[{step:'Verify the current item', status}]});
  const complete = () => f.pre('goals__update_goal', {status:'complete'});
  const post = (status, tool_response) => f.hook('PostToolUse', {tool_name:'update_plan',
    tool_input:plan(status), tool_use_id:status, tool_response});
  assert.match(f.pre('update_plan', {plan:[...plan('in_progress').plan, ...plan('in_progress').plan]}), reason);
  post('in_progress', 'Plan updated');
  assert.match(complete(), reason);
  post('completed', 'Plan updated failed');
  post('completed', {error:'not saved',success:true});
  assert.match(complete(), reason);
  post('completed', {success:true});
  assert.equal(complete(), '');
});

test('the directive is opt-in and can be lifted only by an identified user', t => {
  const f = started(t);
  const next = () => f.pre('mcp__codex_app__send_message_to_thread', {prompt:'Start the next item'});
  f.hook('UserPromptSubmit', {turn_id:'t2', prompt:'End serial verification', agent_id:'worker'});
  f.hook('UserPromptSubmit', {turn_id:'t3', prompt:'End serial verification', synthetic:true});
  f.prompt('Should we end serial verification?');
  assert.match(next(), reason);
  f.hook('UserPromptSubmit', {turn_id:'t4', prompt:'End serial verification'});
  assert.equal(next(), '');
  const fresh = fixture(t);
  fresh.prompt('One item at a time');
  assert.equal(fresh.pre('mcp__codex_app__send_message_to_thread', {prompt:'Start the next item'}), '');
});

test('all fields of one board assignment share the serial boundary', t => {
  const f = started(t);
  const assign = fields => f.pre('mcp__codex_multimodel_subagent_router__router_swarm_board',
    {action:'assign', brief:'Check the current failure.', ...fields});
  assert.equal(assign({scope:'Read only.', acceptance:'Report status.'}), '');
  assert.match(assign({scope:'Implement checkout.'}), reason);
  assert.match(assign({acceptance:'新增一个支付模块。'}), reason);
});

test('failed checks keep the item open until a matching retry passes', t => {
  const f = started(t);
  const assign = message => f.pre('collaborationfollowup_task',{message});
  f.hook('PostToolUse', {tool_name:'write_stdin', tool_use_id:'wait',
    tool_input:{session_id:41}, tool_response:{exit_code:1}});
  const retry = (file, id) => {
    const tool_input = {command:'node --test '+file+'.test.cjs'};
    assert.equal(f.pre('Bash', tool_input, id), '');
    f.hook('PostToolUse', {tool_name:'Bash', tool_input, tool_use_id:id, tool_response:{exit_code:0}});
  };
  assert.match(assign('Implement checkout.'), reason);
  assert.equal(assign('核对第63项测试结果？'), '');
  retry('other','other');
  assert.match(assign('Implement checkout.'), reason);
  retry('item-63','retry');
  assert.equal(assign('Implement checkout.'), '');
});

test('only the host completion of this session, turn, call and command can close a stdout-only check', t => {
  const {hook, dataDir} = fixture(t);
  const id = require('node:crypto').randomUUID();
  const home = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dataDir;
  t.after(() => { if (home === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = home; });
  const file = path.join(dataDir, 'sessions', 'rollout-fixture-'+id+'.jsonl');
  fs.mkdirSync(path.dirname(file));
  const call = (kind, args) => hook(kind, {session_id:id, transcript_path:file, ...args});
  call('UserPromptSubmit',{prompt:'$stop-that-shit guard change'});
  call('UserPromptSubmit',{prompt:'One item at a time.'});
  const command = 'node --test item-63.test.cjs';
  const check = {tool_use_id:'check', tool_name:'Bash', tool_input:{command}};
  call('PreToolUse', check);
  call('PostToolUse',{...check, tool_response:'Process exited with code 0'});
  const next = () => call('PreToolUse', {tool_use_id:'handoff', tool_name:'collaborationfollowup_task',
    tool_input:{message:'Implement checkout.'}})?.permissionDecisionReason || '';
  const item = {type:'CommandExecution', id:'check', status:'completed', exit_code:0, command:['sh','-c',command]};
  const append = (extra, fields) => fs.appendFileSync(file, JSON.stringify({type:'event_msg',
    payload:{type:'item_completed',thread_id:id,turn_id:'turn',item:{...item,...extra},...fields}})+'\n');
  assert.match(next(), reason);
  append({id:'other'});
  append({exit_code:null});
  append({command:['sh','-c','echo OK']});
  append({}, {turn_id:'other'});
  append({}, {thread_id:'other'});
  assert.match(next(), reason);
  append({});
  assert.equal(next(), '');
});