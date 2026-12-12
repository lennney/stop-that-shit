'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { handleCodexHook } = require('../src/adapters/codex-hooks.cjs');
const store = require('../src/state.cjs');

const child = '14443449-1c87-4185-9596-0e6d85c34fe2';
const worker = '24443449-1c87-4185-9596-0e6d85c34fe2';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-descendants-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hook = input => handleCodexHook({ session_id: 'main', cwd: dataDir, ...input }, { dataDir });
  const submit = (id, mode, session_id = 'main') => hook({
    hook_event_name: 'UserPromptSubmit', turn_id: id, session_id, prompt: '$stop-that-shit new ' + mode
  }).hookSpecificOutput.additionalContext;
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
  const childFile = store.childStatePath('main', child, dataDir);
  const journal = () => fs.readFileSync(path.join(dataDir, 'runtime', 'mode-changes', store.sessionKey('main') + '.jsonl'));
  return { submit, spawn, finish, write, root, childFile, journal, dataDir };
}

for (const prior of ['review', 'change']) {
  test('a running grandchild preserves ' + prior + ' until it finishes and the user retries', t => {
    const { submit, spawn, finish, write, root, childFile, journal } = fixture(t);
    const next = prior === 'review' ? 'change' : 'review';
    submit('first', prior);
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

for (const fault of ['malformed', 'uncertain', 'unreadable', 'missing after enumeration']) {
  test('child ledger is ' + fault + ': refuse the switch and preserve the writable task', t => {
    const { submit, spawn, finish, root, childFile, write, dataDir } = fixture(t);
    submit('first', 'change');
    spawn(child, worker);
    finish(child, worker);
    const original = fs.readFileSync(childFile);
    if (fault === 'malformed') fs.writeFileSync(childFile, '{');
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
