'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { readState, sessionKey, statePath } = require('../src/state.cjs');
const { handleCodexHook } = require('../src/adapters/codex-hooks.cjs');
const { handleClaudeHook } = require('../src/adapters/claude-hooks.cjs');

function fixture(t, host) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-prompt-routes-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const sessionId = 'same-host-session';
  const handle = host === 'codex' ? handleCodexHook : handleClaudeHook;
  const invoke = input => handle({ session_id: sessionId, cwd: dataDir, ...input }, { dataDir });
  const input = (id, prompt, fields) => ({
    hook_event_name: 'UserPromptSubmit', [host === 'codex' ? 'turn_id' : 'prompt_id']: id, prompt, ...fields
  });
  const submit = (id, text, fields) => invoke(input(id, '$stop-that-shit ' + text, fields));
  const tool = (tool_name, tool_use_id, tool_input = {}, extra = {}) => invoke({
    hook_event_name: 'PreToolUse', tool_name, tool_use_id, tool_input, ...extra
  });
  const post = (tool_name, tool_use_id, tool_response, tool_input = {}) => invoke({
    hook_event_name: 'PostToolUse', tool_name, tool_use_id, tool_input, tool_response
  });
  const child = '14443449-1c87-4185-9596-0e6d85c34fe2';
  const start = () => {
    const cmd = host === 'codex' ? 'spawn_agent' : 'Agent';
    assert.equal(tool(cmd, 'delegated', { prompt: 'check one file', subagent_type: 'Explore' }), null);
    post(cmd, 'delegated', { agent_id: child, status: 'async_launched' });
  };
  const current = () => readState(sessionId, dataDir);
  const processPrompt = (id, text) => {
    const hook = host === 'codex' ? 'codex-plugin/hooks/stop-that-shit.cjs' : 'hooks/stop-that-shit-claude.cjs';
    const out = spawnSync(process.execPath, [path.join(__dirname, '..', hook)], {
      cwd: dataDir, windowsHide: true, encoding: 'utf8', timeout: 10000,
      input: JSON.stringify({ ...input(id, text), session_id: sessionId, cwd: dataDir }),
      env: { ...process.env, PLUGIN_DATA: dataDir, CLAUDE_PLUGIN_DATA: dataDir, STS_RUNTIME_DATA: dataDir }
    });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout ? JSON.parse(out.stdout).hookSpecificOutput.additionalContext : '';
  };
  const stateBytes = () => fs.readFileSync(statePath(sessionId, dataDir));
  const changes = () => fs.readFileSync(path.join(dataDir,'runtime','mode-changes',sessionKey(sessionId)+'.jsonl'),'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);
  return { submit, current, invoke, tool, post, start, child, processPrompt, stateBytes, changes };
}

for (const initial of ['change', 'new change']) {
  for (const correction of ['review', 'new review']) {
    test('Codex steering in one turn enforces ' + correction + ' after ' + initial, t => {
      const { current, submit, tool, changes, stateBytes } = fixture(t, 'codex');
      const id = 'same-private-turn';
      const first = initial + ' -- first private task';
      const second = correction + ' -- private correction';
      submit(id, first);
      const before = current().contract.taskId;
      const write = name => tool('Write', name, { file_path: 'test.txt', content: 'text' });
      assert.equal(write('allowed'), null);
      submit(id, second);
      const after = current().contract.taskId;
      assert.equal(current().contract.mode, 'review');
      if (correction === 'new review') assert.ok(after && before !== after);
      else assert.equal(after, before);
      const count = changes().length;
      submit(id, first);
      submit(id, second);
      assert.equal(write('denied').hookSpecificOutput.permissionDecision, 'deny');
      assert.equal(current().contract.taskId, after);
      assert.equal(changes().length, count);
      assert.doesNotMatch(stateBytes().toString(), /same-private-turn|first private task|private correction/);
      submit('deliberate-next-turn', first);
      assert.equal(write('allowed-again'), null);
    });
  }
}

for (const instruction of ['review', 'new review']) {
  test('repeated Codex ' + instruction + ' can still stop a write within one turn', t => {
    const { current, submit, tool, changes, stateBytes } = fixture(t, 'codex');
    const id = 'private-steer-turn';
    submit(id, instruction);
    const task = current().contract.taskId;
    submit(id, 'change');
    const write = key => tool('Write', key, { file_path: 'test.txt', content: 'text' });
    assert.equal(write('allowed'), null);
    const count = changes().length;
    const response = submit(id, instruction);
    assert.equal(current().contract.mode, 'review');
    assert.equal(write('blocked').hookSpecificOutput.permissionDecision, 'deny');
    assert.match(response.hookSpecificOutput.additionalContext, /tighter limits/);
    submit(id, 'change');
    submit(id, instruction);
    assert.equal(current().contract.taskId, task);
    assert.equal(current().contract.mode, 'review');
    assert.equal(changes().length, count + 1);
    assert.equal(changes().at(-1).newTask, false);
    assert.doesNotMatch(stateBytes().toString(), /private-steer-turn/);
    submit('next-turn', 'change');
    submit(id, instruction);
    assert.equal(write('allowed-again'), null);
    assert.equal(current().contract.taskId, task);
  });
}

test('same-turn repeats keep tighter file, dependency, hash and delegation limits', t => {
  const { current, submit, tool } = fixture(t, 'codex');
  const first = 'new change files=src/** agents=0 deps=allow hash=deny';
  submit('t', first);
  const task = current().contract.taskId;
  submit('t', 'change lock files=src/one.txt|other.txt agents=3 deps=deny hash=allow');
  submit('t', first);
  assert.deepEqual(current().contract, {
    taskId: task, mode: 'change', source: 'directive', level: 'lock',
    allowedPaths: ['src/one.txt'], agentBudget: 0, dependencyPolicy: 'deny', hashPolicy: 'deny'
  });
  assert.equal(tool('Write', 'allow', { file_path: 'src/one.txt', content: 'x' }), null);
  assert.equal(tool('Write', 'deny', { file_path: 'other.txt', content: 'x' }).hookSpecificOutput.permissionDecision, 'deny');
});

test('a repeated Codex switch cannot override a refusal or change policy during delegated work', t => {
  const { current, submit, start, post, child } = fixture(t, 'codex');
  submit('t', 'new review');
  submit('t', 'change agents=2');
  start();
  const currentTask = current().contract;
  assert.match(submit('t', 'new review').hookSpecificOutput.additionalContext, /Delegated work/);
  assert.deepEqual(current().contract, currentTask);
  assert.match(submit('t', 'new answer').hookSpecificOutput.additionalContext, /delegated work/);
  post('wait_agent', 'matched', { timed_out: false, status: { [child]: { completed: 'done' } } }, { targets: [child] });
  assert.match(submit('t', 'new answer').hookSpecificOutput.additionalContext, /previously refused/);
  assert.deepEqual(current().contract, currentTask);
});

test('repeated Codex steering limits the child without editing its parent', t => {
  const { current, submit, child, tool } = fixture(t, 'codex');
  const fields = { agent_id: child };
  submit('root', 'new change');
  const before = current().contract;
  for (const input of ['review guard', 'change off', 'review guard']) submit('c', input, fields);
  const write = { file_path: 'test.txt', content: 'x' };
  assert.equal(tool('Write', 'child', write, fields).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(tool('Write', 'root', write), null);
  assert.deepEqual(current().contract, before);
});

test('a new Codex steering instruction can explicitly permit work or tighten it with natural language', t => {
  const { current, invoke, submit } = fixture(t, 'codex');
  submit('same', 'review agents=0');
  submit('same', 'change');
  assert.equal(current().contract.mode, 'change');
  invoke({ hook_event_name: 'UserPromptSubmit', turn_id: 'same', prompt: 'Review only.' });
  assert.equal(current().contract.mode, 'review');
  assert.equal(current().contract.agentBudget, 0);
  submit('same', 'change -- deliberately different');
  assert.equal(current().contract.mode, 'change');
  invoke({ hook_event_name: 'UserPromptSubmit', turn_id: 'same', prompt: 'Review only.' });
  assert.equal(current().contract.mode, 'review');
});

for (const host of ['codex','claude']) {
  test(host + ' cannot restore old write permissions by resending a prior ordinary prompt', t => {
    const { current, processPrompt, changes } = fixture(t, host);
    processPrompt('old', '$stop-that-shit change');
    processPrompt('reset', '$stop-that-shit new review');
    processPrompt('old', '$stop-that-shit change');
    assert.equal(current().contract.mode, 'review');
    assert.equal(changes().length, 2);
    processPrompt('new', '$stop-that-shit change');
    assert.equal(current().contract.mode, 'change');
  });

  test(host + ' processes one verified delivery once even across hook processes', t => {
    const { current, submit, processPrompt, changes } = fixture(t, host);
    const text = host === 'codex' ? '$stop-that-shit new change' : '/stop-that-shit:stop-that-shit new change';
    assert.match(processPrompt('a', text), /Started a new task/);
    const initial = current().contract.taskId;
    assert.ok(initial);
    submit('b', 'review');
    processPrompt('a', text);
    assert.equal(current().contract.taskId, initial);
    assert.equal(current().contract.mode, 'review');
    processPrompt('c', text);
    assert.notEqual(current().contract.taskId, initial);
    assert.equal(changes().filter(x => x.newTask).length, 2);
  });

  test(host + ' rejects synthetic and unidentified switches without changing root permissions', t => {
    const { submit, stateBytes, current } = fixture(t, host);
    submit('first', 'review');
    const original = stateBytes();
    for (const fields of [{ agent_id: 'child' }, { source: 'system' }, { synthetic: true }, { agent_id: ' ' },
      { prompt: ['$stop-that-shit new change'] }, host === 'codex' ? { agent_type: 'worker' } : { agent_id: 4 }]) {
      submit('another', 'new change', fields);
      assert.deepEqual(stateBytes(), original);
    }
    submit(undefined, 'new change');
    assert.deepEqual(stateBytes(), original);
    assert.equal(current().contract.mode, 'review');
  });

  for (const prior of ['review', 'change']) {
    test(host + ' preserves ' + prior + ' until the delegated call actually joins', t => {
      const { submit, tool, start, post, invoke, current, child } = fixture(t, host);
      const target = prior === 'change' ? 'new review' : 'new change';
      submit('prior', 'new ' + prior + ' agents=2');
      start();
      if (host === 'codex') {
        post('wait_agent','wrong',{ timed_out: false, status: { [child]: { completed: 'done' } } },{ targets: ['other'] });
      } else {
        invoke({ hook_event_name:'SubagentStop', agent_id:child });
        post('Agent', 'other', { status: 'completed' });
      }
      const initial = current();
      assert.ok(Object.keys(initial.delegation.reservations).length);
      const failed = submit('blocked', target);
      assert.match(failed.hookSpecificOutput.additionalContext, /delegated work/);
      assert.equal(failed.decision, undefined);
      assert.deepEqual(current().contract, initial.contract);
      const write = tool('Write','write',{file_path:'sample.txt',content:'x'});
      if(prior === 'change') assert.equal(write,null);
      else assert.equal(write.hookSpecificOutput.permissionDecision,'deny');
      if (host === 'codex') {
        post('wait_agent','matched',{ timed_out:false, status:{ [child]:{completed:'done'} } },{targets:[child]});
      } else {
        post('Agent','delegated',{ status:'completed',agentId:child });
      }
      submit('blocked', target);
      assert.equal(current().contract.taskId,initial.contract.taskId);
      submit('retry', target);
      assert.notEqual(current().contract.taskId,initial.contract.taskId);
    });
  }

  test(host + ' returns both queries in the same scope without touching permissions', t => {
    const { processPrompt, tool, stateBytes, current } = fixture(t, host);
    processPrompt('one', '$stop-that-shit new review -- private prompt');
    const denied = tool('Write', 'one-write',{file_path:'private.txt',content:'private body'});
    const id = /evt_[a-f0-9-]{36}/.exec(denied.hookSpecificOutput.permissionDecisionReason)[0];
    const snapshot = stateBytes();
    for (const [message, command] of [['first','timeline'],['second','explain latest']]) {
      const text = processPrompt(message, (host === 'claude' ? '/stop-that-shit:stop-that-shit ' : '$stop-that-shit ') + command);
      assert.ok(text.includes(id), text);
      assert.doesNotMatch(text, /private prompt|private\.txt|private body/);
      assert.ok(!text.includes(current().contract.taskId));
      assert.deepEqual(stateBytes(), snapshot);
    }
  });

  test(host + ' keeps root history out of a child or an unverified prompt', t => {
    const { submit, tool } = fixture(t, host);
    submit('first', 'new review');
    const denied = tool('Write','attempt',{file_path:'private.txt',content:'x'});
    const id = /evt_[a-f0-9-]{36}/.exec(denied.hookSpecificOutput.permissionDecisionReason)[0];
    for (const name of ['explain latest','timeline']) {
      assert.ok(submit('root', name).hookSpecificOutput.additionalContext.includes(id));
      assert.ok(!submit('nested', name, { agent_id:'child' }).hookSpecificOutput.additionalContext.includes(id));
      assert.equal(submit('system', name, { source:'system' }), null);
      assert.equal(submit(undefined, name), null);
    }
  });
}

test('Claude pairs slash submit and expansion by prompt ID and preserves sibling commands', t => {
  const { submit, current, invoke, changes } = fixture(t, 'claude');
  // Claude's --agent also sets agent_type for the main user session.
  submit('a','new change',{prompt:'/stop-that-shit:stop-that-shit new change',agent_type:'custom'});
  const first = current().contract.taskId;
  assert.ok(first);
  const expansion = {
    hook_event_name:'UserPromptExpansion', expansion_type:'slash_command',
    command_name:'stop-that-shit:stop-that-shit', prompt_id:'a', command_args:'new change'
  };
  invoke(expansion);
  assert.equal(changes().length,1);
  assert.equal(current().contract.taskId,first);
  assert.equal(invoke({ ...expansion, command_name:'stop-that-shit:stss', prompt_id:'b' }),null);
  submit('c','new review',{prompt:'    /stop-that-shit:stop-that-shit new review'});
  assert.equal(current().contract.taskId,first);
  invoke({ ...expansion, prompt_id:'d' });
  assert.notEqual(current().contract.taskId,first);
});
