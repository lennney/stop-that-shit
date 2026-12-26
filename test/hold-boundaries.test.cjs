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

test('explicit release holds distinguish local inspection, cancellation, drafts and publication', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change');
  f.prompt('Should we hold publication?');
  assert.equal(f.shell('git push origin main'), '');
  f.prompt('Hold merge and push.');
  f.prompt('暂缓发布 GitHub Release');
  for (const cmd of ['git status', 'git push --dry-run origin main', 'gh pr merge 7 --disable-auto',
    'gh release create v1 --draft', 'gh pr view 7']) assert.equal(f.shell(cmd), '',cmd);
  for (const cmd of ['git push origin main', 'gh pr merge 7 --auto', 'gh release create v1',
    'gh release edit v1 --draft=false']) assert.match(f.shell(cmd), /DEFERRED_RELEASE_OPERATION/,cmd);
  f.prompt('Resume merge and push.');
  assert.equal(f.shell('git push origin main'), '');
  assert.match(f.shell('gh release create v1'), /DEFERRED_RELEASE_OPERATION/);
  f.prompt('Resume publication.');
  assert.equal(f.shell('gh release create v1'), '');
});

test('a child, synthetic prompt or quoted example cannot lift a hold', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change');
  f.prompt('Hold merge and push');
  for (const extra of [{agent_id:'worker'}, {synthetic:true}, {source:'injected'}, {agent_type:'worker'}]) {
    f.hook('UserPromptSubmit', {prompt:'Resume merge and push', turn_id:'another', ...extra});
  }
  f.prompt('Example: Resume merge and push');
  const reason = /DEFERRED_RELEASE_OPERATION/;
  assert.match(f.pre('mcp__github__merge_pull_request', {}), reason);
  assert.match(f.pre('mcp__github__push_files', {}), reason);
  const child = f.hook('PreToolUse', {agent_id:'worker', tool_name:'Bash',
    tool_input:{command:'git push origin main'}, tool_use_id:'child-push'});
  assert.match(child.permissionDecisionReason, reason);
  assert.equal(f.shell('gh pr view 5'), '');
  assert.equal(f.shell('gh release create v1'), '');
  f.hook('UserPromptSubmit', {prompt:'Resume merge and push', turn_id:'next'});
  assert.equal(f.shell('git push origin main'), '');
});

test('static commands keep option values separate from action flags', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change');
  f.prompt('Hold merge and push');
  f.prompt('Hold publication');
  for (const line of ['gh release create v1 --title "--draft"', 'gh release create --draft=false v1',
    'git -C project push origin main', 'git status && git push origin main', 'git push --dry-run --no-dry-run origin main',
    'gh pr merge 7 --disable-auto=false', 'gh -R owner/repo pr merge 7 --squash']) {
    assert.match(f.shell(line), /DEFERRED_RELEASE_OPERATION/, line);
  }
  for (const line of ['gh release create --draft v1', 'gh release edit v1 --title "--draft=false"',
    'git push -n origin main', 'gh pr merge --help', 'gh release view v1', 'git merge topic']) {
    assert.equal(f.shell(line), '', line);
  }
});
