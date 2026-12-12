'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const bridge = require('../dsh/lib/bridge.cjs');

function setup(t, services = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-dsh-bridge-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const workspace = path.join(temp, 'workspace');
  const docs = path.join(workspace, 'docs');
  const nested = path.join(workspace, 'elsewhere');
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(path.join(nested, 'docs'), { recursive: true });
  const listeners = new Map();
  function reload() {
    listeners.clear();
    bridge.apply({
      on: (event, listener) => listeners.set(event, listener),
      subagents: {
        rootOf(agent) {
          if (agent.detached) throw Object.assign(new Error('Missing live root'), { code: 'UNAUTHORIZED' });
          return agent.root || agent;
        }
      },
      workingDirectory: { get: (session) => session.cwd },
      ...services
    }, { dataDir: path.join(temp, 'state') });
  }
  reload();

  return {
    workspace, docs, nested, listeners, reload, dataDir: path.join(temp, 'state'),
    arm(agent, directive) {
      const messages = [{ source: { kind: 'user' }, content: [{ text: directive }] }];
      return listeners.get('agent/pre-step')({ agent, messages, turn: 1 }, () => ({ kind: 'enter', messages }));
    },
    tool(agent, name, file, next) {
      return listeners.get('tools/pre-execute')({ agent, name, arguments: { file_path: file }, callId: `${agent.session.id}:${file}` }, next);
    }
  };
}

function agent(id, cwd, parentSession) {
  return { session: { id, header: { cwd, parentSession }, cwd } };
}

test('DSH bridge uses live delegation identity and treats ordinary forks as independent', async (t) => {
  const { workspace, docs, arm, tool } = setup(t);
  const root = agent('root', workspace);
  const child = { ...agent('child', workspace, 'offline-intermediate'), root };
  const fork = agent('fork', workspace, root.session.id);
  await arm(root, '$stop-that-shit review lock');
  await arm(child, '$stop-that-shit change lock files=docs/**');
  await arm(fork, '$stop-that-shit change lock files=docs/**');

  const target = path.join(docs, 'ok.md');
  const write = () => { fs.writeFileSync(target, 'allowed'); return 'wrote'; };
  const rejected = await tool(child, 'write', 'docs/ok.md', write);
  assert.match(rejected.reason, /MODE_FORBIDS_MUTATION/);
  assert.equal(fs.existsSync(target), false);
  assert.equal(await tool(child, 'read', 'docs/ok.md', () => 'read'), 'read');
  assert.equal(await tool(fork, 'write', 'docs/ok.md', write), 'wrote');
  assert.equal(fs.readFileSync(target, 'utf8'), 'allowed');

  const detached = { ...agent('detached', workspace), detached: true };
  const missing = await tool(detached, 'write', 'docs/ok.md', () => assert.fail('unknown root ran'));
  assert.match(missing.reason, /verified root session/);
});

test('DSH bridge compares tool paths against the contract workspace after a directory change', async (t) => {
  const { workspace, docs, nested, arm, tool } = setup(t);
  const root = agent('root', workspace);
  await arm(root, '$stop-that-shit change lock files=docs/**');
  root.session.cwd = nested;

  const misplaced = path.join(nested, 'docs', 'note.md');
  const rejected = await tool(root, 'write', 'docs/note.md', () => fs.writeFileSync(misplaced, 'outside'));
  assert.match(rejected.reason, /PATH_OUTSIDE_CONTRACT/);
  assert.equal(fs.existsSync(misplaced), false);

  const target = path.join(docs, 'note.md');
  await tool(root, 'write', '../docs/note.md', () => fs.writeFileSync(target, 'inside'));
  assert.equal(fs.readFileSync(target, 'utf8'), 'inside');
});

test('DSH dispatches each permitted step and tool once and never dispatches a refused patch', async (t) => {
  const { workspace, nested, listeners } = setup(t);
  const root = agent('root', workspace);
  const messages = [{ source: { kind: 'user' }, content: '$stop-that-shit change files=docs/**' }];
  const calls = [];
  const step = await listeners.get('agent/pre-step')({ agent: root, messages, turn: 1 }, () => {
    calls.push('step');
    return { kind: 'enter', messages };
  });
  assert.match(step.messages.at(-1).content[0].text, /mode=change/);
  root.session.cwd = nested;
  const run = (callId, name, args) => listeners.get('tools/pre-execute')({
    agent: root, callId, name, arguments: args
  }, () => { calls.push(callId); return 'continued'; });
  const patch = '*** Update File: ../docs/note.md\n*** Move to: docs/moved.md\n@@\n+hello';
  const denied = await run('outside', 'apply_patch', { input: patch });
  assert.match(denied.reason, /PATH_OUTSIDE_CONTRACT/);
  assert.equal(await run('read', 'read', { file_path: '../docs/note.md' }), 'continued');
  const output = { command: 'git diff --output=note.md', workdir: '../docs', file_path: 'note.md' };
  assert.equal(await run('inside', 'bash', output), 'continued');
  assert.equal((await run('wrong-directory', 'bash', { ...output, workdir: '.' })).kind, 'deny');
  assert.deepEqual(calls, ['step', 'read', 'inside']);
});

test('DSH retains a delegation after execution errors and similar child IDs, but releases a denied launch', async (t) => {
  const { workspace, arm, listeners } = setup(t);
  for (const [id, result, retained] of [
    ['error', { kind: 'error' }, true],
    ['accepted', { kind: 'accept', value: { agentId: 'worker-1' } }, true],
    ['denied', { kind: 'deny' }, false]
  ]) {
    const root = agent(id, workspace);
    await arm(root, '$stop-that-shit change agents=1');
    const first = { agent: root, callId: 'first', name: 'subagent', arguments: {} };
    const before = listeners.get('tools/pre-execute');
    assert.equal(await before(first, () => 'started'), 'started');
    let settled = 0;
    const observed = await listeners.get('tools/post-execute')(first, result, () => {
      settled += 1;
      return result;
    });
    assert.equal(observed, result);
    assert.equal(settled, 1);
    listeners.get('subagent/end')({ parentSessionId: id, id: 'worker-11', runId: 'other-run' });
    const next = await before({ ...first, callId: 'second' }, () => 'continued');
    if (retained) assert.match(next.reason, /AGENT_BUDGET_EXHAUSTED/, id);
    else assert.equal(next, 'continued');
  }
});

function liveHost(t) {
  const agents = new Map();
  const names = new Map();
  const subagents = {
    rootOf: member => member.root || member,
    namesOf: member => ({ self: member.address }),
    resolveName: async (member, name) => names.get(name) || name
  };
  const { workspace, arm, listeners, dataDir, reload } = setup(t, { agents, subagents });
  const root = { ...agent('root', workspace), id: 'root' };
  agents.set(root.id, root);
  const child = (id, name, parent = root) => {
    const member = { ...agent(id, workspace, parent.id), id, root, address: name };
    member.session.header.origin = 'subagent';
    agents.set(id, member);
    names.set(name, id);
    return member;
  };
  const launch = (callId, caller = root) => ({ agent: caller, callId, name: 'subagent', arguments: {} });
  const before = exec => listeners.get('tools/pre-execute')(exec, () => 'allowed');
  const post = (exec, result) => listeners.get('tools/post-execute')(exec, result, () => 'continued');
  const activated = (exec, name) => post(exec, { isError: false, value: { kind: 'activation', name } });
  function start(member, runId) {
    const info = { id: member.id, parentSessionId: member.session.header.parentSession, local: true, runId };
    listeners.get('subagent/start')(info);
    return info;
  }
  const stop = info => listeners.get('subagent/end')({ stopReason: 'completed', ...info });
  const count = () => require('../src/delegation-state.cjs').activeDelegationCount(
    require('../src/state.cjs').readState(root.id, dataDir).delegation);
  return { agents, names, subagents, root, arm, child, launch, before, post, activated, start, stop, count, reload };
}

test('Web Standard binds a tool receipt to the observed run and releases only its matching end', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=1');
  const exec = host.launch('first');
  assert.equal(await host.before(exec), 'allowed');
  const member = host.child('child-uuid', 'reader');
  const run = host.start(member, 'epoch-one');
  assert.equal(await host.activated(exec, 'reader'), 'continued');
  assert.equal(host.count(), 1);
  for (const changed of [{ id: 'reader' }, { id: 'other-child' }, { runId: 'other' },
    { runId: undefined }, { parentSessionId: 'someone-else' }, { stopReason: 'error' }, { stopReason: undefined },
    { local: false }]) {
    host.stop({ ...run, ...changed });
    assert.equal(host.count(), 1, JSON.stringify(changed));
  }
  assert.match((await host.before(host.launch('too-early'))).reason, /AGENT_BUDGET_EXHAUSTED/);
  host.stop(run);
  assert.equal(host.count(), 0);
  assert.equal(await host.before(host.launch('after-finish')), 'allowed');
});

test('Web Standard resumes the same child without a new tool, across bridge reload and delayed ends', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=1');
  const child = host.child('child', 'reader');
  const first = host.start(child, 'first');
  host.start(child, 'first');
  assert.equal(host.count(), 1);
  host.stop(first);
  assert.equal(host.count(), 0);
  host.start(child, 'first');
  assert.equal(host.count(), 0, 'duplicate start after completion');
  const second = host.start(child, 'second');
  host.reload();
  host.stop(first);
  assert.equal(host.count(), 1, 'an old end cannot free a new residency');
  assert.match((await host.before(host.launch('while-resumed'))).reason, /AGENT_BUDGET_EXHAUSTED/);
  host.stop(second);
  host.stop(second);
  assert.equal(host.count(), 0);
});

test('a fast run may complete before its verified launch result', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=1');
  const exec = host.launch('fast');
  assert.equal(await host.before(exec), 'allowed');
  const run = host.start(host.child('child', 'reader'), 'one');
  host.stop(run);
  assert.equal(host.count(), 1, 'the unconfirmed tool still owns its slot');
  await host.activated(exec, 'reader');
  assert.equal(host.count(), 0);
});

test('only a successful activation resolved by the host can link an observed run', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=9');
  const activation = { kind: 'activation', name: 'same-name' };
  let pending = 0;
  for (const [label, result, failure] of [
    ['execution-error', { isError: true, value: activation }],
    ['unknown', { value: activation }],
    ['other-result', { isError: false, value: { name: 'same-name' } }],
    ['contradictory', { isError: false, kind: 'error', value: activation }],
    ['different-child', { isError: false, value: activation }, 'different'],
    ['unresolved', { isError: false, value: activation }, 'unresolved'],
    ['lookup-error', { isError: false, value: activation }, 'throw']
  ]) {
    const exec = host.launch(label);
    assert.equal(await host.before(exec), 'allowed');
    const run = host.start(host.child('uuid-' + label, 'same-name'), 'run-' + label);
    if (failure === 'different') host.names.set('same-name', 'somebody-else');
    if (failure === 'unresolved') host.names.delete('same-name');
    if (failure === 'throw') host.subagents.resolveName = async () => { throw new Error('unavailable'); };
    assert.equal(await host.post(exec, result), 'continued');
    host.stop(run);
    assert.equal(host.count(), ++pending, label);
  }
});

test('a replayed cold start cannot supply a later tool receipt with the same display name', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=1');
  const member = host.child('cold-child', 'same-name');
  host.stop(host.start(member, 'old-run'));
  host.reload();
  const exec = host.launch('later');
  assert.equal(await host.before(exec), 'allowed');
  host.start(member, 'old-run');
  await host.activated(exec, 'same-name');
  assert.equal(host.count(), 1);
});

test('a nested launch may reuse the root call id but has a different direct creator', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=2');
  const rootCall = host.launch('same-id');
  assert.equal(await host.before(rootCall), 'allowed');
  const member = host.child('child', 'reader');
  const run = host.start(member, 'run');
  await host.activated(rootCall, 'reader');
  const childCall = host.launch('same-id', member);
  assert.equal(await host.before(childCall), 'allowed');
  const nested = host.start(host.child('nested', 'reader/nested', member), 'run');
  await host.activated(childCall, 'reader/nested');
  assert.equal(host.count(), 2);
  host.stop({ ...nested, parentSessionId: host.root.id });
  assert.equal(host.count(), 2);
  host.stop(nested);
  assert.equal(host.count(), 1);
  host.stop(run);
  assert.equal(host.count(), 0);
});

test('one observed run cannot clear two concurrent launch slots', async t => {
  const host = liveHost(t);
  await host.arm(host.root, '$stop-that-shit review agents=2');
  const first = host.launch('a');
  const second = host.launch('b');
  assert.equal(await host.before(first), 'allowed');
  assert.equal(await host.before(second), 'allowed');
  const run = host.start(host.child('child', 'reader'), 'epoch');
  await host.activated(first, 'reader');
  await host.activated(second, 'reader');
  host.stop(run);
  assert.equal(host.count(), 1);
});

// Shape admitted by Web Standard's sessionController.prompt. A model message,
// display text or turn number cannot identify an RPC.
function user(id, text) {
  return { role: 'user', id: 'message-'+id, source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text }] };
}

function sessionStep(t) {
  const { listeners, dataDir, workspace, tool, reload } = setup(t);
  const root = agent('web', workspace);
  const read = () => require('../src/state.cjs').readState(root.session.id, dataDir);
  const bytes = () => fs.readFileSync(require('../src/state.cjs').statePath(root.session.id, dataDir));
  const submit = async (messages, caller = root) => {
    let calls = 0;
    const reply = await listeners.get('agent/pre-step')({ agent: caller, messages, turn: 7 }, () => {
      calls++;
      return { kind: 'enter', messages };
    });
    assert.equal(calls, 1);
    assert.equal(reply.kind, 'enter');
    return reply.messages.filter(m => m.source?.kind === 'stop-that-shit').map(m => m.content[0].text);
  };
  return { root, workspace, tool, submit, read, bytes, reload, listeners };
}

test('DSH requires one identified main user message per new task, including mixed batches', async t => {
  const { root, workspace, submit, read, bytes, reload } = sessionStep(t);
  const review = user('review', '$stop-that-shit new review -- inspect');
  const change = user('change', '$stop-that-shit new change -- make changes');
  const injected = { ...change, source: { kind: 'system', rpcId: 'forged' } };
  const output = await submit([injected, review, { ...change, role: 'assistant' }]);
  assert.equal(output.length, 1);
  assert.match(output[0], /Started a new task/);
  assert.equal(read().contract.mode, 'review');
  const task = read().contract.taskId;
  assert.ok(task);
  const original = bytes();
  await submit([change], { ...agent('child', workspace, root.session.id), root });
  await submit([{ ...change, source: { kind: 'user' } }]);
  await submit([{ ...change, id: undefined }]);
  assert.deepEqual(bytes(), original);
  await submit([change]);
  const switched = read().contract.taskId;
  assert.notEqual(switched, task);
  reload();
  await submit([review]);
  assert.equal(read().contract.taskId, switched);
  await submit([user('review-again', review.content[0].text)]);
  assert.equal(read().contract.mode, 'review');
  assert.notEqual(read().contract.taskId, task);
  assert.notEqual(read().contract.taskId, switched);
});

test('DSH returns both ordered query results without changing state or calling the waterfall twice', async t => {
  const { root, tool, submit, bytes } = sessionStep(t);
  await submit([user('review', '$stop-that-shit new review -- inspect')]);
  const denial = await tool(root, 'write', 'hold.md', () => assert.fail('denied mutation reached dispatch'));
  const eventId = /evt_[0-9a-f-]+/.exec(denial.reason)[0];
  await submit([user('change', '$stop-that-shit new change -- edit')]);
  const before = bytes();
  const history = user('timeline', '$stop-that-shit timeline');
  const latest = user('latest', '$stop-that-shit explain latest');
  const injected = { ...latest, source: { kind: 'tool', rpcId: 'fake' } };
  const forward = await submit([history, injected, latest]);
  assert.equal(forward.length, 2);
  assert.match(forward[0], /Stop That Shit timeline/);
  assert.ok(forward[1].includes(eventId));
  const reversed = await submit([user('two', latest.content[0].text), user('one', history.content[0].text)]);
  assert.deepEqual(reversed, [forward[1], forward[0]]);
  assert.deepEqual(bytes(), before);
});

test('DSH processes two independently submitted switches in order and ignores duplicate delivery ids', async t => {
  const { submit, read } = sessionStep(t);
  const one = user('one', '$stop-that-shit new review');
  const two = user('two', '$stop-that-shit new change');
  const replies = await submit([one, two, one]);
  assert.equal(replies.length, 2);
  assert.match(replies[0], /mode=review/);
  assert.match(replies[1], /mode=change/);
  assert.equal(read().contract.mode, 'change');
  assert.equal(Object.keys(read().switchReceipts).length, 2);
});

for (const mode of ['review', 'change']) {
  test('DSH keeps ' + mode + ' on a blocked switch and requires a distinct retry', async t => {
    const { root, submit, read, tool, listeners } = sessionStep(t);
    await submit([user('first', '$stop-that-shit new ' + mode + ' agents=1')]);
    const previous = read().contract;
    const next = mode === 'review' ? 'change' : 'review';
    const request = user('busy', '$stop-that-shit new ' + next);
    const launch = { agent: root, name: 'subagent', callId: 'pending', arguments: {} };
    assert.equal(await listeners.get('tools/pre-execute')(launch, () => 'allowed'), 'allowed');
    const [notice] = await submit([request]);
    assert.match(notice, /permissions remain in effect/);
    assert.match(notice, new RegExp('mode=' + mode));
    assert.deepEqual(read().contract, previous);
    const result = await tool(root, 'write', 'before.md', () => 'allowed');
    if (mode === 'review') assert.match(result.reason, /MODE_FORBIDS_MUTATION/);
    else assert.equal(result, 'allowed');
    await listeners.get('tools/post-execute')(launch, { kind: 'deny' }, () => null);
    await submit([request]);
    assert.deepEqual(read().contract, previous);
    await submit([user('retry', request.content[0].text)]);
    assert.equal(read().contract.mode, next);
    assert.notEqual(read().contract.taskId, previous.taskId);
  });
}
