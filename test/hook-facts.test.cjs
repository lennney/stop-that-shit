'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const codex = require('../src/adapters/codex-hooks.cjs');
const claude = require('../src/adapters/claude-hooks.cjs');
const { readRuntime } = require('../src/runtime-audit.cjs');
const { readState } = require('../src/state.cjs');
const { analyzeFile, analyzePatch, normalizeToolPath, patchAffectedPaths } = require('../src/tool-facts.cjs');

const root = path.resolve(__dirname, '..');
const sessionId = 'hook-facts';
function before(name, input, cwd = root) {
  return { hook_event_name: 'PreToolUse', session_id: sessionId, cwd,
    tool_name: name, tool_input: input, tool_use_id: 'call' };
}

test('hook translations keep native and fallback path and intent evidence distinct', () => {
  const input = { command: 'git diff --output=review.patch', path: 'hint' };
  const write = { mutability: 'write', hashIntent: false, dependencyIntent: false, affectedPaths: [] };
  const output = { ...write, analysisReason: 'git_output_file' };
  for (const [adapter, name, args, facts] of [
    [codex, 'exec_command', input, output],
    [claude, 'exec_command', input, { ...write, affectedPaths: ['hint'] }],
    [claude, 'Bash', input, { ...output, affectedPaths: ['hint'] }],
    [claude, 'PowerShell', input, output],
    [claude, 'Monitor', input, output],
    [claude, 'EnterWorktree', { path: 'hint' }, write],
    [claude, 'mcp__fs__read_and_write', { file_path: 'first', path: 'second' },
      { ...write, affectedPaths: ['first'] }],
    [codex, 'mcp__fs__read_and_write', { file_path: 'first', path: 'second' }, write],
    [claude, 'shell_command', { content: 'sha256sum sample' },
      { ...write, mutability: 'unknown', hashIntent: true }]
  ]) {
    const event = adapter.toControlEvent(before(name, args));
    assert.deepEqual(event.action, {
      id: 'call', name, input: args, cwd: root, ...facts,
      ...(adapter === claude ? { unboundedDelegation: false } : {})
    }, name);
  }
});

test('the Claude fallback keeps exact historical names without borrowing Codex lifecycle handling', () => {
  for (const [name, mutability] of [
    ['collaborationlist_agents', 'read'], ['collaborationsend_message', 'write'],
    ['collaborationinterrupt_agent', 'control'], ['collaborationfollowup_task', 'unknown'],
    ['multi_agent_v1send_input', 'control'], ['multi_agent_v1resume_agent', 'unknown'],
    ['multi_agent_v1wait_agent', 'control'], ['multi_agent_v1close_agent', 'control'],
    ['other_collaborationlist_agents', 'unknown'], ['mcp__server__close_agent', 'write']
  ]) {
    const action = claude.toControlEvent(before(name, { target: 'child' })).action;
    assert.equal(action.name, name);
    assert.equal(action.mutability, mutability, name);
    assert.equal(action.delegationTargetId, undefined);
    assert.equal(action.delegationLifecycleUnproven, undefined);
  }
});

test('native writes share source hashes but preserve manifest and raw path semantics', () => {
  const content = '{"dependencies":{"sample":"1"}}';
  const manifest = before('Write', { file_path: path.join(root, 'package.json'), content });
  assert.equal(codex.toControlEvent(manifest).action.dependencyIntent, false);
  assert.equal(claude.toControlEvent(manifest).action.dependencyIntent, true);
  const quoted = before('Edit', { file_path: '"./file.js"', new_string: 'createHash("sha256")' });
  for (const adapter of [codex, claude]) {
    const { affectedPaths, hashIntent } = adapter.toControlEvent(quoted).action;
    assert.deepEqual(affectedPaths, ['file.js']);
    assert.equal(hashIntent, false);
  }
  const filePath = 'C:\\work\\src\\check.js';
  assert.deepEqual(analyzeFile({
    filePath, content: 'createHash("sha256")', affectedPath: normalizeToolPath(filePath, 'C:\\work')
  }), {
    mutability: 'write', affectedPaths: ['src/check.js'], dependencyIntent: false, hashIntent: true
  });
});

test('a move keeps both patch targets, while a legacy alias uses its explicit path only', () => {
  const patch = [
    '*** Begin Patch', '*** Update File: ./sample.txt', '*** Move to: package.json',
    '@@', '+{"dependencies":{"sample":"1"}}', '*** Add File: src/check.js',
    '+createHash("sha256")', '*** Delete File: sample.txt', '*** End Patch'
  ].join('\r\n');
  const event = before('apply_patch', { patch, path: 'hint' });
  const native = codex.toControlEvent(event).action;
  assert.deepEqual(native.affectedPaths, ['sample.txt', 'package.json', 'src/check.js']);
  assert.equal(native.hashIntent, true);
  assert.equal(native.dependencyIntent, true);
  const fallback = claude.toControlEvent(event).action;
  assert.deepEqual(fallback.affectedPaths, ['hint']);
  assert.equal(fallback.hashIntent, true);
  assert.equal(fallback.dependencyIntent, false);
  const paths = patchAffectedPaths(patch, root);
  assert.deepEqual(analyzePatch(patch, paths), {
    mutability: 'write', hashIntent: true, dependencyIntent: true,
    affectedPaths: ['sample.txt', 'package.json', 'src/check.js']
  });
});

for (const [family, hook, directive] of [
  ['codex', 'stop-that-shit.cjs', '$stop-that-shit'],
  ['claude', 'stop-that-shit-claude.cjs', '   /stop-that-shit:stop-that-shit']
]) {
  test(family + ' hook works without other adapters and retains its scoped write decisions', t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-isolated-hook-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const dataDir = path.join(cwd, 'data');
    const source = family === 'codex' ? path.join(root, 'codex-plugin') : root;
    const entry = path.join('hooks', hook);
    for (const file of ['src', entry, 'package.json']) {
      if (file === 'package.json' && !fs.existsSync(path.join(source, file))) continue;
      fs.cpSync(path.join(source, file), path.join(cwd, file), {
        recursive: true,
        filter: from => path.basename(path.dirname(from)) !== 'adapters'
          || ['lifecycle-fields.cjs', 'hook-submission.cjs'].includes(path.basename(from))
          || path.basename(from).startsWith(family + '-')
      });
    }
    function invoke(input) {
      const result = spawnSync(process.execPath, [entry], {
        cwd, encoding: 'utf8', timeout: 5000, input: JSON.stringify(input),
        env: { ...process.env, PLUGIN_DATA: dataDir, CLAUDE_PLUGIN_DATA: dataDir }
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout.trim() ? JSON.parse(result.stdout) : null;
    }
    const prompt = directive + ' change files=result.txt agents=1';
    assert.match(invoke({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd, prompt })
      .hookSpecificOutput.additionalContext, /mode=change/);
    const write = name => {
      const file = path.join(cwd, name);
      const reply = invoke(before('Write', { file_path: file, content: 'finished\n' }, cwd));
      if (reply === null) fs.writeFileSync(file, 'finished\n');
      return reply;
    };
    const denied = write('other.txt').hookSpecificOutput;
    assert.equal(denied.permissionDecision, 'deny');
    assert.match(denied.permissionDecisionReason, /PATH_OUTSIDE_CONTRACT/);
    assert.equal(fs.existsSync(path.join(cwd, 'other.txt')), false);
    assert.equal(invoke(before('mcp__codex_app__wait_threads', {}, cwd)), null);
    assert.equal(write('result.txt'), null);
    assert.equal(fs.readFileSync(path.join(cwd, 'result.txt'), 'utf8'), 'finished\n');
    assert.deepEqual(readState(sessionId, dataDir).delegation.reservations, {});
    const { events } = readRuntime({ sessionId }, { dataDir });
    assert.deepEqual(events.map(({ action, decision }) => [
      action.toolName, action.pathCount, decision.reasonCode, decision.responseOutcome, decision.hostEffect
    ]), [
      ['Write', 1, 'PATH_OUTSIDE_CONTRACT', 'permission_deny_returned', 'unobserved'],
      ['mcp__codex_app__wait_threads', 0, 'WITHIN_CONTRACT', 'none', 'unobserved'],
      ['Write', 1, 'WITHIN_CONTRACT', 'none', 'unobserved']
    ]);
    assert.ok(denied.permissionDecisionReason.includes(events[0].eventId));
    const submit = (id, text) => invoke({ hook_event_name: 'UserPromptSubmit', session_id: sessionId,
      [family === 'codex' ? 'turn_id' : 'prompt_id']: id, cwd, prompt: directive + ' ' + text }).hookSpecificOutput;
    assert.match(submit('reset', 'new review').additionalContext, /Started a new task/);
    assert.ok(submit('query', 'explain latest').additionalContext.includes(events[0].eventId));
    assert.match(submit('history', 'timeline').additionalContext, /New task/);
  });
}
