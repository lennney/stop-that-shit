'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(root, ...parts), 'utf8'));

test('Claude plugin manifest uses default skills and hooks surfaces', () => {
  const pkg = readJson('package.json');
  const manifest = readJson('.claude-plugin', 'plugin.json');
  assert.equal(manifest.name, 'stop-that-shit');
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.skills, './skills/');
  assert.ok(fs.existsSync(path.join(root, 'skills', 'stop-that-shit', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(root, 'skills', 'stss', 'SKILL.md')));
  // The standard hooks/hooks.json location is auto-loaded; manifest.hooks
  // must not re-declare it, or hosts reject the duplicate registration.
  assert.equal(Object.hasOwn(manifest, 'hooks'), false);
  assert.ok(fs.existsSync(path.join(root, 'hooks', 'stop-that-shit-claude.cjs')));
});

test('Claude hooks register the current lifecycle and permission surface', () => {
  const config = readJson('hooks', 'hooks.json');
  assert.deepEqual(Object.keys(config.hooks).sort(), [
    'PermissionDenied', 'PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'SessionEnd', 'SessionStart',
    'SubagentStart', 'UserPromptSubmit'
  ]);
  for (const groups of Object.values(config.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        assert.equal(hook.type, 'command');
        // Shell form (no args array) so hosts that only accept a command
        // string, such as cc-haha, still resolve the entrypoint.
        assert.equal(hook.command, 'node "${CLAUDE_PLUGIN_ROOT}/hooks/stop-that-shit-claude.cjs"');
        assert.equal(Object.hasOwn(hook, 'args'), false);
        assert.ok(hook.timeout > 0);
      }
    }
  }
});

test('Claude Windows bundle and source share state, denial reasons and history', t => {
  const { handleClaudeHook: bundled } = require('../hooks/claude-runtime/runtime.cjs');
  const { handleClaudeHook: source } = require('../src/adapters/claude-hooks.cjs');
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sts-claude-upgrade-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const session = { session_id: 'upgrade', cwd: dataDir };
  const prompt = (handle, text) => handle({ ...session, hook_event_name: 'UserPromptSubmit',
    prompt_id: 'prompt-' + text.replaceAll(' ', '-'),
    prompt: '/stop-that-shit:stop-that-shit ' + text }, { dataDir }).hookSpecificOutput.additionalContext;
  const tool = (handle, name) => handle({ ...session, hook_event_name: 'PreToolUse',
    tool_name: name, tool_use_id: name, tool_input: { file_path: 'a.txt' } }, { dataDir });
  prompt(source, 'review');
  assert.equal(tool(bundled, 'Read'), null);
  const denied = tool(bundled, 'Write').hookSpecificOutput;
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /MODE_FORBIDS_MUTATION/);
  const [event] = /evt_[a-f0-9-]{36}/.exec(denied.permissionDecisionReason);
  assert.ok(prompt(source, 'explain latest').includes(event));
  prompt(bundled, 'change');
  assert.equal(tool(source, 'Write'), null);
});

test('Windows switches to source before processing input if a Claude update is incomplete',
  { skip: process.platform !== 'win32' }, t => {
    const { spawnSync } = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sts-claude-load-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const entry = 'hooks/stop-that-shit-claude.cjs';
    const runtime = 'hooks/claude-runtime/runtime.cjs';
    fs.mkdirSync(path.dirname(path.join(dir, runtime)), { recursive: true });
    for (const file of [entry, runtime, 'package.json']) {
      fs.copyFileSync(path.join(root, file), path.join(dir, file));
    }
    function send(fields) {
      const input = JSON.stringify({ session_id: 'update', cwd: dir, ...fields });
      const r = spawnSync(process.execPath, [entry], { cwd: dir, encoding: 'utf8', input,
        env: { ...process.env, PLUGIN_DATA: dir, STS_RUNTIME_DATA: dir }, timeout: 5000, windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
      return JSON.parse(r.stdout).hookSpecificOutput;
    }
    // No source tree yet. The initial prompt must use the generated runtime.
    assert.match(send({ hook_event_name: 'UserPromptSubmit', prompt: '$stop-that-shit review' }).additionalContext, /mode=review/);
    fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, runtime), 'const incomplete =');
    assert.equal(send({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'w',
      tool_input: { file_path: 'a.txt', content: 'x' } }).permissionDecision, 'deny');
  });

test('Claude skips result processes only for tools the adapter ignores', () => {
  const { toControlEvent } = require('../src/adapters/claude-hooks.cjs');
  const { hooks } = readJson('hooks', 'hooks.json');
  assert.equal(hooks.PreToolUse[0].matcher, '*');
  for (const event of ['PostToolUse', 'PostToolUseFailure', 'PermissionDenied']) {
    const matcher = new RegExp(hooks[event][0].matcher);
    for (const tool of ['Agent', 'Workflow', 'SendMessage', 'spawn_agent', 'collaborationspawn_agent',
      'Bash', 'Read', 'Edit', 'Write', 'TaskOutput', 'ListAgents', 'mcp__Agent', 'unknown']) {
      const action = toControlEvent({ hook_event_name: event, tool_name: tool, tool_use_id: 'call', session_id: 's' });
      assert.equal(matcher.test(tool), Boolean(action), event + ' ' + tool);
    }
  }
});

test('local Claude marketplace points at the plugin root and leaves version to plugin.json', () => {
  const marketplace = readJson('.claude-plugin', 'marketplace.json');
  assert.equal(marketplace.name, 'stop-that-shit');
  assert.equal(marketplace.plugins[0].name, 'stop-that-shit');
  assert.equal(marketplace.plugins[0].source, './');
  assert.equal(Object.hasOwn(marketplace.plugins[0], 'version'), false);
});

test('Claude local install docs use an explicit relative marketplace path', () => {
  for (const file of ['README.md', 'README_EN.md', 'INSTALL.md', 'INSTALL_FOR_AGENTS.md']) {
    const contents = fs.readFileSync(path.join(root, file), 'utf8');
    const commands = (contents.match(/^\s*claude plugin marketplace add .*$/gm) || [])
      .map((command) => command.trim());
    assert.ok(commands.length > 0, `${file} must document the marketplace command`);
    assert.deepEqual([...new Set(commands)], ['claude plugin marketplace add ./']);
  }
});

test('Codex manifest registers the handled lifecycle hook surface', () => {
  const manifest = readJson('.codex-plugin', 'plugin.json');
  const hooks = readJson('hooks', 'codex-hooks.json');
  assert.equal(manifest.hooks, './hooks/codex-hooks.json');
  assert.deepEqual(Object.keys(hooks.hooks).sort(), [
    'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'UserPromptSubmit'
  ]);
});

test('shared Skill documents both Claude Code and Codex invocation forms', () => {
  const skill = fs.readFileSync(path.join(root, 'skills', 'stop-that-shit', 'SKILL.md'), 'utf8');
  assert.match(skill, /Claude Code/i);
  assert.match(skill, /\/stop-that-shit:stop-that-shit review/);
  assert.match(skill, /\$stop-that-shit review/);
  assert.match(skill, /works without the Guard/i);
});
