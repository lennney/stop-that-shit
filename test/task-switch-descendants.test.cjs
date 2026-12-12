'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { handleCodexHook } = require('../src/adapters/codex-hooks.cjs');
const store = require('../src/state.cjs');

const child = '14443449-1c87-4185-9596-0e6d85c34fe2';
const worker = '24443449-1c87-4185-9596-0e6d85c34fe2';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-descendants-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hook = input => handleCodexHook({ session_id: 'main', cwd: dataDir, ...input }, { dataDir });
  const prompt = (id, command, agent_id, session_id = 'main') => hook({
    hook_event_name: 'UserPromptSubmit', turn_id: id, session_id, agent_id, prompt: '$stop-that-shit ' + command
  }).hookSpecificOutput.additionalContext;
  const submit = (id, mode, session) => prompt(id, 'new ' + mode, undefined, session);
  const spawn = (agent_id, target) => {
    const input = { agent_id, tool_name: 'spawn_agent', tool_use_id: 'spawn-' + target, tool_input: {} };
    assert.equal(hook({ ...input, hook_event_name: 'PreToolUse' }), null);
    hook({ ...input, hook_event_name: 'PostToolUse', tool_response: { agent_id: target } });
  };
  const finish = (agent_id, target) => hook({
    hook_event_name: 'PostToolUse', tool_name: 'wait_agent', agent_id, tool_use_id: 'wait-' + target,
    tool_input: { targets: [target] }, tool_response: { timed_out: false, status: { [target]: { completed: 'done' } } }
  });
  const write = agent_id => hook({
    hook_event_name: 'PreToolUse', agent_id, tool_name: 'Write', tool_use_id: 'write',
    tool_input: { file_path: 'target.txt', content: 'updated' }
  });
  const root = () => store.readState('main', dataDir);
  const rootFile = store.statePath('main', dataDir);
  const childFile = store.childStatePath('main', child, dataDir);
  const journal = () => fs.readFileSync(path.join(dataDir, 'runtime', 'mode-changes', store.sessionKey('main') + '.jsonl'));
  return { hook, prompt, submit, spawn, finish, write, root, rootFile, childFile, journal, dataDir };
}

for (const prior of ['review', 'change']) {
  test('a running grandchild preserves ' + prior + ' until it finishes and the user retries', t => {
    const { prompt, submit, spawn, finish, write, root, childFile, journal } = fixture(t);
    const next = prior === 'review' ? 'change' : 'review';
    prompt('first', prior);
    assert.equal(root().schemaVersion, 4);
    spawn(undefined, child);
    spawn(child, worker);
    finish(undefined, child);
    assert.deepEqual(root().delegation.reservations, {});
    const snapshot = root();
    const childBefore = fs.readFileSync(childFile);
    const changes = journal();
    assert.match(submit('blocked', next), /delegated work/);
    assert.deepEqual(root().contract, snapshot.contract);
    assert.deepEqual(root().delegation, snapshot.delegation);
    assert.equal(root().schemaVersion, 4);
    assert.equal(root().delegationByAgent, undefined);
    assert.deepEqual(fs.readFileSync(childFile), childBefore);
    assert.deepEqual(journal(), changes);
    for (const agent of [undefined, worker]) {
      if (prior === 'review') assert.equal(write(agent).hookSpecificOutput.permissionDecision, 'deny');
      else assert.equal(write(agent), null);
    }
    assert.match(submit('blocked', next, 'another-session'), /Started a new task/);
    finish(child, worker);
    assert.match(submit('blocked', next), /previously refused/);
    assert.deepEqual(root().contract, snapshot.contract);
    assert.match(submit('retry', next), /Started a new task/);
    assert.notEqual(root().contract.taskId, snapshot.contract.taskId);
    assert.equal(root().contract.mode, next);
  });
}

for (const fault of ['malformed', 'uncertain', 'unreadable', 'missing after enumeration', 'a misplaced root']) {
  test('child ledger is ' + fault + ': refuse the switch and preserve the writable task', t => {
    const { prompt, submit, spawn, finish, root, childFile, write, dataDir } = fixture(t);
    prompt('first', 'change');
    spawn(child, worker);
    finish(child, worker);
    const original = fs.readFileSync(childFile);
    if (fault === 'malformed') fs.writeFileSync(childFile, '{');
    if (fault === 'a misplaced root') {
      submit('unrelated', 'change', 'other');
      fs.copyFileSync(store.statePath('other', dataDir), childFile);
    }
    if (fault === 'uncertain') {
      const saved = JSON.parse(original);
      saved.delegation.unresolved.unknown = 'unversioned_resume';
      fs.writeFileSync(childFile, JSON.stringify(saved));
    }
    const snapshot = fs.readFileSync(childFile);
    const read = fs.readFileSync;
    const coordinate = store.withCoordinationLock;
    let coordinated = false;
    t.mock.method(store, 'withCoordinationLock', (id, directory, run) => coordinate(id, directory, () => {
      coordinated = true;
      try { return run(); }
      finally { coordinated = false; }
    }));
    let checked = false;
    const guard = t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === childFile) {
        checked = coordinated && fs.existsSync(store.statePath('main', dataDir) + '.lock');
        if (fault === 'unreadable') throw Object.assign(new Error('unreadable child'), { code: 'EIO' });
        if (fault === 'missing after enumeration') throw Object.assign(new Error('missing child'), { code: 'ENOENT' });
      }
      return read(file, ...args);
    });
    const before = root().contract;
    assert.match(submit('blocked', 'review'), /delegated work/);
    guard.mock.restore();
    assert.ok(checked, 'the child is checked under both the coordination lock and the root lock');
    assert.deepEqual(root().contract, before);
    assert.equal(write(), null);
    assert.deepEqual(fs.readFileSync(childFile), snapshot);
    fs.writeFileSync(childFile, original);
    assert.match(submit('blocked', 'review'), /previously refused/);
    assert.match(submit('retry', 'review'), /Started a new task/);
  });
}

test('the first successful switch imports child history once and keeps child settings local', t => {
  const { prompt, submit, spawn, finish, root, childFile, hook, dataDir, write } = fixture(t);
  prompt('first', 'change');
  prompt('narrow', 'review agents=1', child);
  spawn(child, worker);
  finish(child, worker);
  const before = fs.readFileSync(childFile);
  const legacy = store.readState('main', dataDir, { agentId: child });
  assert.equal(root().delegationByAgent, undefined);
  assert.match(submit('migrate', 'change'), /Started a new task/);
  assert.deepEqual(root().delegationByAgent[store.sessionKey(child)], legacy.delegation);
  assert.deepEqual(fs.readFileSync(childFile), before);
  assert.equal(write(child).hookSpecificOutput.permissionDecision, 'deny');
  const replay = hook({ hook_event_name: 'PreToolUse', agent_id: child, tool_name: 'spawn_agent',
    tool_use_id: 'spawn-' + worker, tool_input: {} });
  assert.match(replay.hookSpecificOutput.permissionDecisionReason, /DUPLICATE_ACTION_ID/);
  const list = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (directory, ...args) => {
    if (directory === path.dirname(childFile)) throw new Error('a migrated switch must not enumerate children');
    return list(directory, ...args);
  });
  assert.match(submit('again', 'review'), /Started a new task/);
  assert.deepEqual(fs.readFileSync(childFile), before);
});

test('an earlier v5 without partitions checks legacy work before acquiring ownership', t => {
  const { prompt, submit, spawn, finish, root, dataDir } = fixture(t);
  prompt('first', 'change');
  const saved = root();
  saved.schemaVersion = 5;
  saved.contract.taskId = '0999a3e5-cddf-41df-a962-69cfc6988ac4';
  store.writeState('main', saved, dataDir);
  spawn(child, worker);
  assert.match(submit('busy', 'review'), /delegated work/);
  assert.equal(root().delegationByAgent, undefined);
  assert.deepEqual(root().contract, saved.contract);
  finish(child, worker);
  assert.match(submit('retry', 'review'), /Started a new task/);
  assert.equal(root().delegationByAgent[store.sessionKey(child)].acceptedActions['spawn-' + worker], 1);
});

test('migration omits empty ledgers but retains every kind of settled child history', t => {
  const { prompt, submit, root, dataDir, hook } = fixture(t);
  prompt('first', 'change');
  prompt('policy', 'review agents=0', child);
  const fields = {
    agentIdsSeen: ['seen'],
    stoppedAgentIds: ['stopped'],
    agentAliases: { alias: 'other' },
    acceptedActions: { prior: 1 }
  };
  for (const [agentId, entries] of Object.entries(fields)) {
    const state = store.freshState();
    state.delegation[agentId] = entries;
    store.writeState('main', state, dataDir, { agentId });
  }
  assert.match(submit('switch', 'change'), /Started a new task/);
  const partitions = root().delegationByAgent;
  assert.equal(root().delegationPartitionCount, Object.keys(fields).length);
  for (const [agentId, entries] of Object.entries(fields)) {
    assert.deepEqual(partitions[store.sessionKey(agentId)][agentId], entries);
  }
  assert.equal(partitions[store.sessionKey(child)], undefined);
  const denied = hook({ hook_event_name: 'PreToolUse', agent_id: child, tool_name: 'spawn_agent',
    tool_use_id: 'denied', tool_input: {} });
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /AGENT_BUDGET_EXHAUSTED/);
  assert.deepEqual(root().delegationByAgent, partitions);
});

test('a failed migration leaves the next child launch in the legacy ledger until a successful switch', t => {
  const { prompt, submit, spawn, finish, root, rootFile, childFile } = fixture(t);
  prompt('first', 'change');
  prompt('policy', 'review', child);
  const snapshot = () => [rootFile, childFile].map(file => fs.readFileSync(file));
  const original = snapshot();
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === rootFile) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  assert.match(submit('switch', 'review'), /CONTRACT_UPDATE_FAILED/);
  fault.mock.restore();
  assert.deepEqual(snapshot(), original);
  spawn(child, worker);
  assert.equal(root().delegationByAgent, undefined);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(childFile)).delegation.reservations).length, 1);
  assert.match(submit('switch', 'review'), /delegated work/);
  finish(child, worker);
  assert.match(submit('retry', 'review'), /Started a new task/);
  assert.equal(root().delegationPartitionCount, 1);
});

test('a broken child policy cannot discard an active partition or weaken a recovered child contract', t => {
  const { prompt, submit, spawn, finish, root, childFile, write } = fixture(t);
  submit('first', 'change');
  prompt('narrow', 'review', child);
  const policy = fs.readFileSync(childFile);
  spawn(child, worker);
  fs.writeFileSync(childFile, '{');
  assert.equal(write(child).hookSpecificOutput.permissionDecision, 'deny');
  assert.match(submit('blocked', 'change'), /delegated work/);
  assert.equal(fs.readFileSync(childFile, 'utf8'), '{');
  assert.equal(Object.keys(root().delegationByAgent[store.sessionKey(child)].reservations).length, 1);
  fs.writeFileSync(childFile, policy);
  finish(child, worker);
  assert.match(submit('retry', 'change'), /Started a new task/);
  assert.equal(write(child).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(write(), null);
});

test('uncertain work blocks a migrated task even without a positive reservation count', t => {
  const { hook, submit, root } = fixture(t);
  submit('first', 'change');
  assert.equal(hook({ hook_event_name: 'PreToolUse', agent_id: child, tool_name: 'send_input',
    tool_use_id: 'resume', tool_input: { id: worker, message: 'continue' } }), null);
  const ledger = root().delegationByAgent[store.sessionKey(child)];
  assert.equal(ledger.unresolved.resume, 'unversioned_resume');
  assert.equal(ledger.reservations['reservation:resume'].pendingCount, 0);
  assert.match(submit('blocked', 'review'), /delegated work/);
  assert.equal(root().contract.mode, 'change');
});

test('a migrated child reservation survives loss of the child file and an interrupted release', t => {
  const { prompt, submit, spawn, finish, root, rootFile, childFile, dataDir, write } = fixture(t);
  submit('first', 'review');
  prompt('child', 'review agents=1', child);
  const policy = fs.readFileSync(childFile);
  spawn(child, worker);
  assert.deepEqual(fs.readFileSync(childFile), policy);
  const authority = fs.readFileSync(rootFile);
  fs.unlinkSync(childFile);
  const ledger = () => store.readState('main', dataDir, { agentId: child }).delegation;
  assert.equal(Object.keys(ledger().reservations).length, 1);
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === rootFile) throw Object.assign(new Error('failed write'), { code: 'EIO' });
    return rename(from, to);
  });
  assert.throws(() => finish(child, worker), { code: 'EIO' });
  fault.mock.restore();
  assert.deepEqual(fs.readFileSync(rootFile), authority);
  assert.match(submit('busy', 'change'), /delegated work/);
  assert.equal(write().hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(fs.existsSync(childFile), false);
  finish(child, worker);
  assert.equal(Object.keys(ledger().reservations).length, 0);
  assert.match(submit('busy', 'change'), /previously refused/);
  assert.match(submit('again', 'change'), /Started a new task/);
  assert.equal(root().contract.mode, 'change');
});

test('per-agent budgets, call IDs and CLI views remain isolated after migration', t => {
  const { submit, spawn, root, hook, dataDir, childFile, prompt, rootFile } = fixture(t);
  submit('first', 'change agents=1');
  spawn(child, worker);
  spawn('sibling', worker);
  assert.equal(fs.existsSync(childFile), false);
  assert.deepEqual(root().delegation.reservations, {});
  const extra = hook({ hook_event_name: 'PreToolUse', agent_id: child, tool_name: 'spawn_agent',
    tool_use_id: 'extra', tool_input: {} });
  assert.match(extra.hookSpecificOutput.permissionDecisionReason, /AGENT_BUDGET_EXHAUSTED/);
  const before = fs.readFileSync(rootFile);
  assert.match(prompt('narrower', 'review', child), /agents=1\/1/);
  assert.deepEqual(fs.readFileSync(rootFile), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(childFile)).delegation.reservations, {});
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'sts.cjs'),
    'children', 'main', '--data-dir', dataDir], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const children = JSON.parse(result.stdout).children;
  assert.deepEqual(children.map(c => c.agentKey), [child, 'sibling'].map(store.sessionKey).sort());
  assert.deepEqual(children.map(c => c.activeReservations), [1, 1]);
  assert.equal(children.find(c => c.agentKey === store.sessionKey(child)).mode, 'review');
});

test('Claude continues to spend and release one shared reservation after a switch', t => {
  const { dataDir, root } = fixture(t);
  const { handleClaudeHook } = require('../src/adapters/claude-hooks.cjs');
  const hook = input => handleClaudeHook({ session_id: 'main', cwd: dataDir, ...input }, { dataDir });
  const submit = prompt_id => hook({ hook_event_name: 'UserPromptSubmit', prompt_id,
    prompt: '$stop-that-shit new change agents=1' }).hookSpecificOutput.additionalContext;
  const call = { tool_name: 'Agent', tool_use_id: 'caller', agent_id: child, tool_input: { prompt: 'inspect' } };
  submit('first');
  assert.equal(hook({ ...call, hook_event_name: 'PreToolUse' }), null);
  assert.deepEqual(root().delegationByAgent, {});
  assert.equal(Object.keys(root().delegation.reservations).length, 1);
  assert.deepEqual(store.readState('main', dataDir, { agentId: child, sharedDelegation: true }).delegation,
    root().delegation);
  const rootCall = hook({ ...call, agent_id: undefined, tool_use_id: 'other', hook_event_name: 'PreToolUse' });
  assert.match(rootCall.hookSpecificOutput.permissionDecisionReason, /AGENT_BUDGET_EXHAUSTED/);
  assert.match(submit('busy'), /delegated work/);
  hook({ ...call, hook_event_name: 'PostToolUse', tool_response: { status: 'completed', agentId: worker } });
  assert.match(submit('retry'), /Started a new task/);
});

test('a damaged or incomplete authoritative partition cannot become an empty ledger', t => {
  const { submit, spawn, root, rootFile, write } = fixture(t);
  submit('first', 'change');
  spawn(child, worker);
  const original = root();
  const key = store.sessionKey(child);
  assert.ok(original.delegationByAgent?.[key]);
  for (const damage of [
    state => { delete state.delegationByAgent; },
    state => { delete state.delegationByAgent[key]; },
    state => { state.delegationByAgent[key].reservations = null; },
    state => { state.delegationByAgent = { bad: state.delegationByAgent[key] }; }
  ]) {
    const state = structuredClone(original);
    damage(state);
    fs.writeFileSync(rootFile, JSON.stringify(state));
    const damaged = fs.readFileSync(rootFile);
    assert.match(submit('new', 'change'), /STATE_DAMAGED/);
    assert.equal(write().hookSpecificOutput.permissionDecision, 'deny');
    assert.deepEqual(fs.readFileSync(rootFile), damaged);
  }
});
