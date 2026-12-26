'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('release and package manifests include every README language and its local images', () => {
  const release = JSON.parse(fs.readFileSync(path.join(root, 'release-files.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(release.include.includes('assets'), 'release omits README images');
  assert.ok(pkg.files.includes('assets/'), 'package omits README images');
  for (const file of ['README.md', 'README_EN.md', 'README_KO.md', 'README_CN.md']) {
    assert.ok(release.include.includes(file), `release omits ${file}`);
    assert.ok(pkg.files.includes(file), `package omits ${file}`);
    const readme = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [, asset] of readme.matchAll(/(?:src="|\]\()(assets\/[\w./-]+)/g)) {
      assert.ok(fs.statSync(path.join(root, asset)).isFile(), `${file} references missing ${asset}`);
    }
  }
});

test('Codex plugin manifest discovers both Skills and preserves its hook paths', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin', 'plugin.json'), 'utf8'));
  const hooks = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8'));
  assert.equal(manifest.name, 'stop-that-shit');
  assert.equal(manifest.skills, './skills/');
  assert.equal(manifest.hooks, './hooks/codex-hooks.json');
  assert.ok(fs.existsSync(path.join(root, 'skills', 'stop-that-shit', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(root, 'skills', 'stss', 'SKILL.md')));
  assert.ok(manifest.interface.defaultPrompt.some((prompt) => prompt.startsWith('$stss rewrite --')));
  assert.deepEqual(Object.keys(hooks.hooks).sort(), [
    'PostToolUse', 'PreToolUse', 'SessionEnd', 'UserPromptSubmit'
  ]);
});

test('Codex SessionEnd hook uses the supported three-second timeout', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8'));
  assert.equal(config.hooks.SessionEnd[0].hooks[0].timeout, 3);
});

test('Codex presentation metadata uses valid local assets', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin', 'plugin.json'), 'utf8'));
  for (const field of ['composerIcon', 'logo']) {
    const asset = manifest.interface[field];
    assert.match(asset, /^\.\/assets\//);
    assert.ok(fs.existsSync(path.join(root, asset)), `${field} must point at a packaged asset`);
  }
  if (manifest.interface.screenshots !== undefined) {
    assert.ok(Array.isArray(manifest.interface.screenshots), 'screenshots must be an array');
    for (const screenshot of manifest.interface.screenshots) {
      assert.match(screenshot, /^\.\/assets\/.*\.png$/i);
      assert.ok(fs.existsSync(path.join(root, screenshot)), 'screenshot must point at a packaged PNG');
    }
  }
});

test('the packaged Skill declares advisory use without the Guard hooks', () => {
  const skill = fs.readFileSync(path.join(root, 'skills', 'stop-that-shit', 'SKILL.md'), 'utf8');
  assert.match(skill, /works without the Guard/i);
  assert.match(skill, /advisory/i);
});

test('the Skill distinguishes a new diagnostic lead from a repeated verdict with no next step', () => {
  const file = 'skills/stop-that-shit/SKILL.md';
  const read = base => fs.readFileSync(path.join(base, file), 'utf8').replace(/\s+/g, ' ');
  const guidance = read(root);
  assert.match(guidance, /continue only if a changed input, concrete counterexample, or different check can advance the diagnosis/i);
  assert.match(guidance, /repeated failure verdict and no actionable way forward remains, report the unresolved behavior or missing evidence and end the turn/i);
  assert.equal(read(path.join(root, 'codex-plugin')), guidance);
});

test('Codex hook commands keep resolving the plugin root inside Node and stay shell-agnostic', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8'));
  const handlers = Object.values(config.hooks).flat().flatMap((group) => group.hooks);
  assert.ok(handlers.length > 0);
  for (const handler of handlers) {
    assert.match(handler.command, /^node\s+-e\s+/);
    assert.match(handler.command, /process\.env\.PLUGIN_ROOT/);
    assert.doesNotMatch(handler.command, /\$\{PLUGIN_ROOT\}|&&|\|\||\bexec\s/);
  }
});

test('the packaged Codex hook entrypoint still accepts a Codex event on stdin', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-entrypoint-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hook = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8'))
    .hooks.UserPromptSubmit[0].hooks[0];
  const source = hook.command.match(/^node -e "([\s\S]+)"$/)[1];
  const input = JSON.stringify({
    session_id: 'entrypoint-session',
    turn_id: 'turn-1',
    hook_event_name: 'UserPromptSubmit',
    prompt: '$stop-that-shit review -- inspect only'
  });
  const result = spawnSync(process.execPath, ['-e', source], {
    cwd: root,
    env: { ...process.env, PLUGIN_ROOT: root, PLUGIN_DATA: dataDir },
    input,
    encoding: 'utf8',
    timeout: 5000
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(output.hookSpecificOutput.additionalContext, /mode=review/);
});

test('Codex native PostToolUse matcher subscribes to delegation results, native approval answers and verification receipts', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'codex-hooks.json'), 'utf8'));
  const pattern = config.hooks.PostToolUse[0].matcher;
  const matches = name => !pattern || pattern === '*' || new RegExp(pattern).test(name);
  for (const name of ['spawn_agent', 'Agent', 'wait_agent', 'collaborationspawn_agent', 'collaborationwait_agent', 'multi_agent_v1wait_agent', 'request_user_input',
    'Bash', 'exec_command', 'shell_command', 'write_stdin', 'update_plan']) {
    assert.ok(matches(name), name);
  }
  for (const name of ['apply_patch', 'request_user_input_async', 'collaborationlist_agents', 'collaborationinterrupt_agent', 'mcp__example__spawn_agent']) {
    assert.equal(matches(name), false, name);
  }
  assert.equal(config.hooks.PreToolUse[0].matcher, '*');
});
