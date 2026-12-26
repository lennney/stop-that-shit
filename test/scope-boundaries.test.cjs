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
