'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
test('Codex marketplace selects a synchronized self-contained bundle', () => {
  const marketplace = JSON.parse(fs.readFileSync(path.join(root, '.agents/plugins/marketplace.json')));
  assert.deepEqual(marketplace.plugins[0].source, {source: 'local', path: './codex-plugin'});
  const check = spawnSync(process.execPath, ['scripts/build-codex-plugin.cjs', '--check'], {cwd: root, encoding: 'utf8'});
  assert.equal(check.status, 0, check.stderr);
  const bundle = path.join(root, 'codex-plugin');
  assert.ok(fs.existsSync(path.join(bundle, 'LICENSE')));
  const manifest = JSON.parse(fs.readFileSync(path.join(bundle, '.codex-plugin/plugin.json')));
  assert.ok(fs.existsSync(path.join(bundle, manifest.skills)));
  const hooks = JSON.parse(fs.readFileSync(path.join(bundle, manifest.hooks)));
  assert.deepEqual(Object.keys(hooks.hooks).sort(), ['PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'UserPromptSubmit']);
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sts-bundle-'));
  try {
    // Run the installed files outside the checkout, without a build or install step.
    const installed = path.join(dataDir, 'installed plugin');
    fs.cpSync(bundle, installed, { recursive: true });
    function send(event) {
      const input = JSON.stringify({ session_id: 'bundle-test', cwd: dataDir, ...event });
      const result = spawnSync(process.execPath, [path.join(installed, 'hooks/stop-that-shit.cjs')], {
        cwd: dataDir, input, encoding: 'utf8', windowsHide: true,
        env: { ...process.env, NODE_PATH: '', STS_CODEX_STARTUP_GUARD: '1', PLUGIN_ROOT: installed, PLUGIN_DATA: dataDir, STS_RUNTIME_DATA: dataDir, STS_HOOK_TIMING: '0' }
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout && JSON.parse(result.stdout).hookSpecificOutput;
    }
    assert.match(send({ hook_event_name: 'SessionStart', source: 'startup' }).additionalContext, /mode=change/);
    const dependency = send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'dependency',
      tool_input: { command: 'pip install example' } });
    assert.equal(dependency.permissionDecision, 'deny');
    assert.match(dependency.permissionDecisionReason, /DEPENDENCY_NOT_AUTHORIZED/);
    const prompt = send({ hook_event_name: 'UserPromptSubmit', prompt: '$stop-that-shit review' });
    assert.match(prompt.additionalContext, /mode=review/);
    assert.match(send({ hook_event_name: 'SessionStart', source: 'resume' }).additionalContext, /mode=review/);
    const tool = { hook_event_name: 'PreToolUse', tool_input: { file_path: 'a.txt' } };
    assert.equal(send({ ...tool, tool_name: 'Read', tool_use_id: 'read' }), '');
    const denied = send({ ...tool, tool_name: 'Write', tool_use_id: 'write' });
    assert.equal(denied.permissionDecision, 'deny');
    assert.match(denied.permissionDecisionReason, /MODE_FORBIDS_MUTATION/);
  } finally { fs.rmSync(dataDir, {recursive: true, force: true}); }
});

test('bundle check rejects missing, modified, and extra files without changing the bundle', () => {
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sts-bundle-check-'));
  try {
    require('./fixtures/plugin-build.cjs').copyBuildInputs(temp, 'build-codex-plugin.cjs',
      ['.codex-plugin', 'hooks', 'src', 'package.json', 'LICENSE', 'skills', 'assets']);
    const run = (...args) => spawnSync(process.execPath, ['scripts/build-codex-plugin.cjs', ...args], {cwd: temp, encoding: 'utf8'});
    assert.equal(run().status, 0);
    const file = path.join(temp, 'codex-plugin', 'LICENSE');
    const original = fs.readFileSync(file);
    fs.unlinkSync(file);
    assert.notEqual(run('--check').status, 0);
    fs.writeFileSync(file, original);
    fs.appendFileSync(file, 'drift');
    assert.notEqual(run('--check').status, 0);
    fs.writeFileSync(file, original);
    fs.writeFileSync(path.join(temp, 'codex-plugin', 'extra'), 'extra');
    assert.notEqual(run('--check').status, 0);
    assert.equal(fs.readFileSync(path.join(temp, 'codex-plugin', 'extra'), 'utf8'), 'extra');
  } finally { fs.rmSync(temp, {recursive: true, force: true}); }
});
