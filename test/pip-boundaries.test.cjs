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

const { analyzeShell, directDependencyArguments } = require('../src/shell-analysis.cjs');

test('pip option values do not hide install or turn data into an operation', () => {
  for (const text of [
    'pip --isolated install example', 'pip3 -q --no-cache-dir install example',
    'python -m pip --timeout 3 --retries=2 install example',
    'py -3 -m pip --disable-pip-version-check install example',
    'pip3.12.exe --log "a b.log" install example',
    'pwsh -Command "pip --isolated install example"',
    '& $python -B -m pip --isolated install example',
    'git status && pip --no-cache-dir install example'
  ]) assert.equal(analyzeShell(text).dependencyIntent, true, text);
  for (const text of [
    'pip --isolated --version', 'pip --isolated list', 'pip --log install list',
    'pip help install', 'python -m pip --timeout 3 show install', 'pip --isolated; install example',
    'rg "pip --isolated install" README', 'echo "pip --isolated install demo"',
    'pip --isolated download example', 'my-pip --isolated install example'
  ]) assert.equal(analyzeShell(text).dependencyIntent, false, text);
  assert.equal(analyzeShell('pip -q install example').mutability, 'write');
  assert.deepEqual(directDependencyArguments('pip install example'), ['pip', 'install', 'example']);
  assert.equal(directDependencyArguments('pip --python other install example'), null);
});

test('guarded dependency denial survives a global flag and preserves inspection', t => {
  const { prompt, shell } = fixture(t);
  prompt('$stop-that-shit guard change deps=deny -- Inspect the existing environment.');
  assert.match(shell('pip --isolated install example'), /DEPENDENCY_NOT_AUTHORIZED/);
  assert.equal(shell('pip --isolated list'), '');
  assert.equal(shell('git status'), '');
});

test('a module flag or a command-shaped option value is not a launcher', () => {
  for (const text of [
    'echo -m pip --isolated install example',
    'pip --isolated install*',
    'pip --log install list > report.txt',
    'echo -c "pip --isolated install example"',
    'python report.py -m pip --isolated install example',
    'python -c "print(1)" -m pip --isolated install example',
    'rg -n "pip --isolated install" src > report.txt',
    'echo -m pip --isolated install example > report.txt',
    'Set-Content -Path $report -Value "pip --isolated install example"'
  ]) assert.equal(analyzeShell(text).dependencyIntent, false, text);

  for (const text of [
    'python3.12 -B -m pip --isolated install example',
    'pip --isolated install example > report.txt',
    'pip --isolated install example --log $log',
    'pip --isolated install example[extra]',
    'pip --isolated install pkg==1.*',
    'pip --isolated install .\\local.whl',
    'echo data > report.txt && pip --isolated install example',
    'rg pattern README && python -m pip --isolated install example'
  ]) {
    assert.equal(analyzeShell(text).dependencyIntent, true, text);
    assert.equal(directDependencyArguments(text), null);
  }
  for (const text of ["'pip' --isolated install demo", 'pip --isolated install $package']) {
    assert.equal(analyzeShell(text).mutability, 'unknown', text);
    assert.equal(directDependencyArguments(text), null, text);
  }
});
