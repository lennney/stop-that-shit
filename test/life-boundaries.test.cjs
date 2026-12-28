'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {handleCodexHook: hook} = require('../src/adapters/codex-hooks.cjs');
const {readState} = require('../src/state.cjs');
const {inspectDelegation} = require('../src/delegation-state.cjs');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-limits-'));
  t.after(() => fs.rmSync(dataDir, {force:true, recursive:true}));
  const session_id = 'test-only';
  function send(hook_event_name, props = {}) {
    return hook({session_id, hook_event_name, turn_id:'t1', cwd:dataDir, ...props}, {dataDir})?.hookSpecificOutput;
  }
  send('UserPromptSubmit',{prompt:'$stop-that-shit guard change'});
  return {
    read: () => readState(session_id, dataDir),
    prompt: (prompt, turn_id='t1') => send('UserPromptSubmit', {prompt, turn_id})?.additionalContext,
    pre: (tool_name, tool_use_id, tool_input, props) => send('PreToolUse', {tool_name, tool_use_id, tool_input, ...props}),
    post: (tool_name, tool_use_id, tool_input, tool_response, props) => send('PostToolUse', {tool_name, tool_use_id, tool_input, tool_response, ...props}),
    denied: (command, props) => send('PreToolUse', {tool_name:'Bash', tool_input:{command}, ...props})?.permissionDecision === 'deny'
  };
}
test('modern task receipts resolve a matching snapshot only, including followups', t => {
  const f = fixture(t);
  const spawn = 'collaborationspawn_agent', list = 'collaborationlist_agents', follow = 'collaborationfollowup_task';
  const task = {task_name:'worker'}, target = {target:'worker'}, name = '/root/worker';
  const stat = () => inspectDelegation(f.read().delegation);
  const reply = status => ({agents:[{agent_name:name,agent_status:status}]});
  f.pre(spawn,'s',task);
  f.post(spawn,'s',task,JSON.stringify({task_name:name}));
  assert.equal(stat().unknownResults,0);
  assert.equal(stat().reservedUpperBound,1);
  f.post(list,'missing',{},reply({completed:'ok'}));
  assert.equal(stat().reservedUpperBound,1);
  for (const status of ['running','errored',{completed:'ok',error:true}]) {
    f.pre(list,'list-'+status,{}); f.post(list,'list-'+status,{},reply(status));
    assert.equal(stat().reservedUpperBound,1);
  }
  f.pre(list,'old',{});
  f.pre(follow,'f',target); f.post(follow,'f',target,'');
  f.post(list,'old',{},reply({completed:'ok'}));
  assert.deepEqual(stat().unresolvedReasons,[]);
  assert.equal(stat().reservedUpperBound,1);
  assert.equal(stat().unknownResults,1);
  f.pre(list,'new',{});
  f.post(list,'new',{},reply({completed:null}));
  assert.deepEqual(stat().unresolvedReasons,[]);
  assert.equal(stat().reservedUpperBound,0);
  assert.equal(Object.keys(f.read().delegation.acceptedActions).length,2);
  f.pre(follow,'f2',target);
  assert.deepEqual(stat().unresolvedReasons,['unversioned_resume']);
  f.post(follow,'f2',target,'');
  assert.equal(stat().reservedUpperBound,1);
  assert.deepEqual(stat().unresolvedReasons,[]);
  f.pre(list,'newer',{}); f.post(list,'newer',{},reply({completed:null}));
  assert.equal(stat().reservedUpperBound,0);
  f.prompt('$stop-that-shit change agents=1');
  assert.notEqual(f.pre(spawn,'s2',task)?.permissionDecision,'deny');
  assert.equal(f.pre(spawn,'s3',{task_name:'more'})?.permissionDecision,'deny');
});

test('ambiguous or absent task receipts cannot retire a reservation', t => {
  const f = fixture(t);
  f.pre('collaborationspawn_agent','s',{task_name:'one'});
  f.post('collaborationspawn_agent','s',{task_name:'one'},{task_name:'/root/other'});
  f.pre('collaborationlist_agents','l',{});
  f.post('collaborationlist_agents','l',{},{agents:[{agent_name:'/root/other',agent_status:{completed:'ok'}}]});
  assert.equal(inspectDelegation(f.read().delegation).reservedUpperBound,1);
  f.pre('collaborationfollowup_task','bad',{target:'one'});
  f.post('collaborationfollowup_task','bad',{target:'one'},'aborted before dispatch');
  assert.deepEqual(inspectDelegation(f.read().delegation).unresolvedReasons,['unversioned_resume']);
  const rules = require('../hooks/codex-hooks.json').hooks;
  for (const name of ['collaborationlist_agents','collaborationfollowup_task','collaborationspawn_agent']) {
    for (const event of ['PreToolUse','PostToolUse']) assert.ok(rules[event].some(x => x.matcher === '*' || new RegExp(x.matcher).test(name)),name);
  }
});

test('duplicate task paths do not let a single list result retire two calls', t => {
  const f = fixture(t);
  const spawn = 'collaborationspawn_agent', list = 'collaborationlist_agents';
  const task = { task_name: 'worker' };
  for (const id of ['one', 'two']) {
    f.pre(spawn, id, task);
    f.post(spawn, id, task, { task_name: '/root/worker' });
  }
  f.pre(list, 'list', {});
  f.post(list, 'list', {}, { agents: [{ agent_name: '/root/worker', agent_status: { completed: null } }] });
  assert.equal(inspectDelegation(f.read().delegation).reservedUpperBound, 2);
});

test('a child marker without an ID cannot turn a list reply into root evidence', t => {
  const f = fixture(t);
  const spawn = 'collaborationspawn_agent', list = 'collaborationlist_agents';
  const task = { task_name: 'worker' };
  const result = { agents: [{ agent_name: '/root/worker', agent_status: { completed: null } }] };
  const reserved = () => inspectDelegation(f.read().delegation).reservedUpperBound;
  f.pre(spawn, 'spawn', task);
  f.post(spawn, 'spawn', task, { task_name: '/root/worker' });
  f.pre(list, 'probe', {});
  for (const marker of [{ agent_type: 'worker' }, { agent_id: '' }, { agentId: 'child' }]) {
    f.post(list, 'probe', {}, result, marker);
    assert.equal(reserved(), 1);
  }
  f.post(list, 'probe', {}, { agents: [...result.agents, ...result.agents] });
  assert.equal(reserved(), 1);
  f.post(list, 'probe', {}, result);
  assert.equal(reserved(), 0);
});

test('finite reuse consumes a fresh slot only after a matched terminal receipt', t => {
  const f = fixture(t);
  const spawn = 'collaborationspawn_agent', follow = 'collaborationfollowup_task', list = 'collaborationlist_agents';
  const task = { task_name: 'worker' };
  const target = { target: '/root/worker', message: 'Check the current failure.' };
  const done = { agents: [{ agent_name: '/root/worker', agent_status: { completed: null } }] };
  const reserved = () => inspectDelegation(f.read().delegation).reservedUpperBound;
  const denied = (name, id, input) => f.pre(name, id, input)?.permissionDecision === 'deny';
  f.prompt('$stop-that-shit guard change agents=1', 'bounded');
  assert.equal(denied(spawn, 's', task), false);
  f.post(spawn, 's', task, {task_name: '/root/worker'});
  assert.equal(denied(follow, 'early', target), true);
  f.pre(list, 'first', {});
  f.post(list, 'first', {}, done);
  assert.equal(reserved(), 0);
  assert.equal(denied(follow, 'other', {target: 'another'}), true);
  for (const id of ['f1', 'f2']) {
    const input = id === 'f1' ? target : {...target, target: 'worker'};
    assert.equal(denied(follow, id, input), false);
    assert.equal(reserved(), 1);
    assert.equal(denied(spawn, 'over-' + id, {task_name:'extra'}), true);
    f.post(follow, id, { target: 'other' }, '');
    f.pre(list, 'wrong-' + id, {});
    f.post(list, 'wrong-' + id, {}, { agents: [{agent_name:'/root/other', agent_status:{completed:null}}] });
    assert.equal(reserved(), 1);
    f.post(follow, id, input, '');
    f.post(list, 'first', {}, done);
    assert.equal(reserved(), 1);
    assert.equal(denied(follow, 'dup-' + id, input), true);
    f.pre(list, 'list-' + id, {});
    f.post(list, 'list-' + id, {}, done);
    assert.equal(reserved(), 0);
  }
  f.prompt('$stop-that-shit guard change agents=0', 'none');
  assert.equal(denied(follow, 'zero', target), true);
});
