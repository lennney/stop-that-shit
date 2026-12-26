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

const { narrowContract, defaultContract } = require('../src/contracts.cjs');
const { readState } = require('../src/state.cjs');
const same = "(Get-FileHash -LiteralPath 'build/a.zip').Hash -eq (Get-FileHash copy/a.zip).Hash";

test('opt in to a boolean result without granting a digest or a command tail', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change hash=compare');
  assert.equal(readState('fixture', f.dataDir).contract.hashPolicy, 'compare');
  assert.equal(f.shell(same), '');
  assert.equal(f.shell(same.replace('-eq', '-ne')), '');
  for (const cmd of ['Get-FileHash build/a.zip', same + '; Get-FileHash b', same + ' | Out-File a',
    same.replace('copy/a.zip', '$(Get-FileHash b)'), same.replace('copy/a.zip', '../private'),
    same.replace('copy/a.zip', 'https://example.invalid/x')]) {
    assert.match(f.shell(cmd), /HASH_NOT_AUTHORIZED/, cmd);
  }
  f.prompt('$stop-that-shit guard change hash=deny');
  assert.match(f.shell(same), /HASH_NOT_AUTHORIZED/);
});

test('comparison cannot expand a parent restriction', () => {
  const contract = hashPolicy => ({ ...defaultContract(), mode: 'change', level: 'guard', source: 'directive', hashPolicy });
  for (const other of ['deny', 'ask']) {
    assert.equal(narrowContract(contract('compare'), contract(other)).hashPolicy, 'deny');
    assert.equal(narrowContract(contract(other), contract('compare')).hashPolicy, 'deny');
  }
  assert.equal(narrowContract(contract('allow'), contract('compare')).hashPolicy, 'compare');
});

test('script execution and script creation carry intent, reading the script does not', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change hash=deny');
  fs.writeFileSync(path.join(f.dataDir, 'run.py'), 'import hashlib\nprint(hashlib.sha256(b"x"))');
  fs.writeFileSync(path.join(f.dataDir, 'plain.py'), 'print("hashlib.sha256(b)")');
  for (const cmd of ['python run.py', 'python -c "import hashlib; hashlib.sha256()"',
    "Set-Content job.ps1 'Get-FileHash build.zip'", 'Copy-Item run.py clone.py']) {
    assert.match(f.shell(cmd), /HASH_NOT_AUTHORIZED/, cmd);
  }
  assert.match(f.pre('exec_command', {cmd:'Get-FileHash a.zip'}), /HASH_NOT_AUTHORIZED/);
  assert.match(f.pre('Write', {file_path:'read.ps1', content:'Get-FileHash a.zip'}), /HASH_NOT_AUTHORIZED/);
  for (const cmd of ['python plain.py', 'Get-Content run.py',
    "echo 'sha256sum' | node record.cjs", "rg 'python hashlib.sha256()' notes.txt", 'rg "Get-FileHash" README.md',
    'Set-Content notes.txt "Get-FileHash a.zip"']) assert.equal(f.shell(cmd), '', cmd);
});

test('literal search patterns stay data in compound PowerShell diagnostics', t => {
  const f = fixture(t);
  f.prompt('$stop-that-shit guard change hash=deny');
  for (const cmd of [
    "Get-Content file | ForEach-Object { $_.Line }; rg -n 'Get-FileHash|sha256sum' src",
    "rg -n -i 'Get-FileHash|sha256sum|hashIntent' \"$root/src/test.cjs\" | Select-Object -First 8",
    "rg 'Get-FileHash' src | ForEach-Object { $_.Line }",
    "Select-String -Pattern 'Get-FileHash' -Path \"$root/source.ps1\" | Select-Object -First 2"
  ]) assert.equal(f.shell(cmd), '', cmd);
  for (const cmd of [
    "rg 'Get-FileHash' src; Get-FileHash payload.zip",
    "rg 'sha256sum' src | ForEach-Object { Get-FileHash $_ }",
    "rg 'Get-FileHash' src | Invoke-Expression",
    "rg \"$(Get-FileHash data)\" src",
    "echo 'Get-FileHash payload.zip' | powershell -Command -"
  ]) assert.match(f.shell(cmd), /HASH_NOT_AUTHORIZED/, cmd);
});
