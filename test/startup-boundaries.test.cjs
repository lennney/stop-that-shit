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

const { readState } = require('../src/state.cjs');

test('Codex startup is opt-in, main-session only and confined to initial defaults', t => {
  const enabled = { startupGuard: true };
  const current = f => readState('fixture', f.dataDir).contract;
  for (const input of [
    { source: 'resume' }, { source: 'compact' }, { source: 'clear' }, {},
    { source: 'startup', agent_id: 'child' }, { source: 'startup', agent_type: 'worker' }
  ]) {
    const f = fixture(t, enabled);
    f.hook('SessionStart', input);
    assert.equal(current(f).level, 'watch');
  }
  const off = fixture(t, { startupGuard: false });
  off.hook('SessionStart', { source: 'startup' });
  assert.equal(current(off).level, 'watch');
  const f = fixture(t, enabled);
  f.hook('SessionStart', { source: 'startup' });
  const contract = current(f);
  assert.equal(contract.mode, 'change');
  assert.equal(contract.level, 'guard');
  assert.equal(contract.hashPolicy, 'deny');
  assert.equal(contract.dependencyPolicy, 'ask');
  assert.match(f.shell('pip install example'), /DEPENDENCY_NOT_AUTHORIZED/);
  assert.equal(f.shell('git status'), '');
});

test('a late or repeated startup never overrides an explicit contract', t => {
  for (const choice of ['guard review', 'watch review', 'off', 'lock answer']) {
    const f = fixture(t, { startupGuard: true });
    f.prompt('$stop-that-shit ' + choice);
    const before = readState('fixture', f.dataDir).contract;
    f.hook('SessionStart', { source: 'startup' });
    assert.deepEqual(readState('fixture', f.dataDir).contract, before);
  }
});
