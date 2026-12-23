'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Codex ships only its local runtime, both Skills and explicitly launched assets', () => {
  const manifest = JSON.parse(read('codex-plugin/package.json'));
  assert.deepEqual(manifest, { name: 'stop-that-shit', version, private: true, license: 'MIT' });
  for (const file of ['hooks/codex-hooks.json', 'hooks/stop-that-shit.cjs', 'src/dependency-runner.cjs',
    'src/windows-job-guard.cs', 'skills/stop-that-shit/SKILL.md', 'skills/stss/SKILL.md', 'assets/stop-icon.svg']) {
    assert.deepEqual(fs.readFileSync(path.join(root, 'codex-plugin', file)), fs.readFileSync(path.join(root, file)), file);
  }
  assert.ok(!fs.existsSync(path.join(root, 'codex-plugin/src/adapters/hermes-hooks.cjs')));
});

test('Hermes embeds the version once and omits the Codex executable', () => {
  const code = read('.hermes-plugin/runtime/stop-that-shit.cjs');
  assert.equal(code.split('"package.json": function').length - 1, 1);
  assert.doesNotMatch(code, /__modules\["package.json"\]\s*=|"devDependencies"|src\/dependency-runner\.cjs/);
  assert.match(code, new RegExp('"version"\\s*:\\s*"' + version.replaceAll('.', '\\.') + '"'));
  assert(!fs.existsSync(path.join(root, '.hermes-plugin/runtime/windows-job-guard.cs')));
});

test('all plugin plans are sorted, have unique destinations and explain the installed bytes', () => {
  const { planPlugin } = require('../scripts/plugin-plan.cjs');
  for (const host of ['codex', 'claude', 'hermes', 'dsh']) {
    const plan = planPlugin(root, host);
    const files = plan.map(item => item.file);
    assert.deepEqual(files, [...new Set(files)].sort());
    for (const item of plan) {
      assert.ok(Buffer.isBuffer(item.bytes));
      assert.ok(item.origins.length > 0);
      for (const id of item.origins) {
        assert(!path.isAbsolute(id) && fs.statSync(path.join(root, id)).isFile(), id);
      }
    }
    assert.equal(files.some(f => f.endsWith('windows-job-guard.cs')), host === 'codex');
    assert.equal(files.includes('src/dependency-runner.cjs'), host === 'codex');
    assert(!files.some(f => /auto-review|demo|node_modules/.test(f)));
    if (host === 'codex') {
      const runtime = plan.find(item => item.file === 'src/runtime.cjs');
      for (const id of ['src/controller.cjs', 'src/contracts.cjs', 'src/decision.cjs']) {
        assert.ok(runtime.origins.includes(id));
        assert.ok(!files.includes(id), 'separate startup dependency: ' + id);
      }
      assert.doesNotMatch(runtime.bytes.toString(), /src\/adapters\/(?:hermes|claude)-/);
    }
    if (host === 'claude') {
      assert.deepEqual(files, ['runtime.cjs']);
      assert.ok(plan[0].origins.includes('src/adapters/claude-hooks.cjs'));
      assert.ok(plan[0].origins.includes('src/hook-input.cjs'));
      assert.equal(read('hooks/claude-runtime/runtime.cjs').replace(/\r\n/g, '\n'), plan[0].bytes.toString());
    }
    if (host === 'hermes') {
      assert(files.includes('__init__.py') && files.includes('plugin.yaml') && files.includes('README.md'));
      assert(plan.find(f => f.file === 'runtime/stop-that-shit.cjs').origins.includes('src/runtime-audit.cjs'));
    }
    if (host === 'dsh') {
      const manifest = JSON.parse(plan.find(item => item.file === 'package.json').bytes);
      assert.equal(manifest.version, version);
      assert.equal(manifest.main, 'dsh/lib/bridge.cjs');
      assert.deepEqual(manifest.files, files.filter(f => f !== 'package.json'));
      assert(files.includes('cordis.patch.yml') && files.includes('LICENSE'));
      assert(!files.includes('src/adapters/codex-hooks.cjs'));
    }
  }
});

test('installed Codex and Hermes report the actual plugin version outside the checkout', t => {
  const { readRuntime } = require('../src/runtime-audit.cjs');
  for (const codex of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-installed-version-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const plugin = path.join(dir, 'plugin');
    fs.cpSync(path.join(root, codex ? 'codex-plugin' : '.hermes-plugin'), plugin, { recursive: true });
    const entry = codex ? 'hooks/stop-that-shit.cjs' : 'runtime/stop-that-shit.cjs';
    const dataDir = path.join(dir, 'stop-that-shit');
    const env = { ...process.env, PLUGIN_DATA: dataDir, STS_RUNTIME_DATA: dataDir, HERMES_HOME: dir };
    delete env.NODE_PATH;
    const prompt = '$stop-that-shit review -- inspect';
    const actions = codex ? [
      { hook_event_name: 'UserPromptSubmit', prompt },
      { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_use_id: 'write',
        tool_input: { patch: '*** Begin Patch\n*** Add File: test.txt\n+test\n*** End Patch' } }
    ] : [
      { hook_event_name: 'pre_llm_call', extra: { user_message: prompt, turn_id: 'a' } },
      { hook_event_name: 'pre_tool_call', tool_name: 'write_file', tool_call_id: 'write',
        tool_input: { path: 'test.txt', content: 'test' }, extra: { tool_call_id: 'write' } }
    ];
    for (const event of actions) {
      const input = JSON.stringify({ session_id: 'installed', turn_id: 'a', cwd: dir, ...event });
      const result = spawnSync(process.execPath, [path.join(plugin, entry)], { cwd: dir, input, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      if (event.tool_name) assert.match(result.stdout, /MODE_FORBIDS_MUTATION/);
    }
    const { events } = readRuntime({}, { dataDir });
    assert.equal(events.length, 1, entry);
    assert.equal(events[0].policyRevision.pluginVersion, version);
  }
});

test('release checks both committed plugin outputs', () => {
  const command = require('../package.json').scripts['release:check'];
  assert.match(command, /npm run codex:check/);
  assert.match(command, /npm run hermes:check/);
});

test('builds respond only to shipped dependencies, shared policy and the version', t => {
  const { planPlugin } = require('../scripts/plugin-plan.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-build-consumers-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const file of ['.codex-plugin', '.hermes-plugin', 'assets', 'dsh', 'hooks', 'src', 'skills', 'LICENSE', 'package.json']) {
    fs.cpSync(path.join(root, file), path.join(base, file), { recursive: true });
  }
  const hosts = ['codex', 'hermes', 'dsh'];
  const snapshot = () => hosts.map(host => planPlugin(base, host));
  const before = snapshot();
  const pkg = JSON.parse(read('package.json'));
  pkg.devDependencies.unrelated = '1.2.3';
  fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify(pkg));
  assert.deepEqual(snapshot(), before);
  for (const [file, affected] of [
    ['src/adapters/codex-hooks.cjs', ['codex']],
    ['src/adapters/hermes-hooks.cjs', ['hermes']],
    ['dsh/lib/bridge.cjs', ['dsh']],
    ['src/decision.cjs', hosts]
  ]) {
    const target = path.join(base, file);
    const original = fs.readFileSync(target);
    fs.appendFileSync(target, '\n// shipped edit\n');
    const after = snapshot();
    for (const [index, name] of hosts.entries()) {
      if (affected.includes(name)) assert.notDeepEqual(after[index], before[index], file + ' -> ' + name);
      else assert.deepEqual(after[index], before[index], file + ' -> ' + name);
    }
    fs.writeFileSync(target, original);
  }
  for (const file of ['package.json', '.codex-plugin/plugin.json', '.hermes-plugin/plugin.yaml']) {
    fs.writeFileSync(path.join(base, file), read(file).replace(version, '99.8.7'));
  }
  for (const [i, plan] of snapshot().entries()) {
    if (hosts[i] === 'hermes') {
      const runtime = plan.find(item => item.file === 'runtime/stop-that-shit.cjs').bytes;
      assert.ok(runtime.includes(JSON.stringify({ version: '99.8.7' })));
      assert(!runtime.includes(JSON.stringify({ version })));
      continue;
    }
    // The DSH engine constraint can contain the STS version as a substring.
    const manifest = entries => JSON.parse(entries.find(item => item.file === 'package.json').bytes);
    assert.deepEqual(manifest(plan), { ...manifest(before[i]), version: '99.8.7' }, hosts[i]);
  }
});

test('Codex follows declared assets and rejects unsafe inputs before replacing a known good plugin', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-codex-inputs-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  require('./fixtures/plugin-build.cjs').copyBuildInputs(base, 'build-codex-plugin.cjs',
    ['.codex-plugin', 'assets', 'hooks', 'src', 'package.json', 'LICENSE', 'skills']);
  const manifest = path.join(base, '.codex-plugin/plugin.json');
  const meta = JSON.parse(fs.readFileSync(manifest));
  const asset = 'assets/example.png';
  const image = Buffer.from([1, 2, 0, 13, 10, 12]);
  fs.writeFileSync(path.join(base, asset), image);
  const build = (...args) => spawnSync(process.execPath, ['scripts/build-codex-plugin.cjs', ...args],
    { cwd: base, encoding: 'utf8' });
  meta.interface.screenshots = ['./' + asset];
  fs.writeFileSync(manifest, JSON.stringify(meta));
  assert.equal(build().status, 0);
  const installed = path.join(base, 'codex-plugin', asset);
  assert.deepEqual(fs.readFileSync(installed), image);
  fs.writeFileSync(path.join(base, asset), Buffer.from([1, 2, 0, 10, 12]));
  assert.match(build('--check').stderr, /stale assets\/example\.png/);
  for (const ref of ['./assets/../LICENSE', './assets/missing.png', './assets/link.png']) {
    if (ref.endsWith('link.png')) fs.linkSync(path.join(base, 'LICENSE'), path.join(base, 'assets/link.png'));
    meta.interface.screenshots = [ref];
    fs.writeFileSync(manifest, JSON.stringify(meta));
    assert.notEqual(build().status, 0, ref);
    assert.deepEqual(fs.readFileSync(installed), image);
  }
});

test('a failed final swap restores the previous installation and never edits it in place', t => {
  const { replaceDirectory } = require('../scripts/plugin-files.cjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-build-swap-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const target = path.join(temp, 'codex-plugin');
  const old = path.join(target, 'installed');
  fs.mkdirSync(target);
  fs.writeFileSync(old, 'usable');
  const plan = [{ file: 'next', bytes: Buffer.from('new') }];
  const rename = fs.renameSync;
  let attempted = false;
  try {
    fs.renameSync = (from, to) => {
      if (to === target && fs.existsSync(path.join(from, 'next'))) {
        attempted = true;
        throw Object.assign(new Error('swap failed'), { code: 'EPERM' });
      }
      return rename(from, to);
    };
    assert.throws(() => replaceDirectory(target, plan), /swap failed/);
  } finally { fs.renameSync = rename; }
  assert.ok(attempted);
  assert.deepEqual(fs.readdirSync(temp), ['codex-plugin']);
  assert.equal(fs.readFileSync(old, 'utf8'), 'usable');
  replaceDirectory(target, plan);
  assert.deepEqual(fs.readdirSync(target), ['next']);
});

test('invalid plugin destinations never replace previously installed bytes', t => {
  const { replaceDirectory } = require('../scripts/plugin-files.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-destination-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, 'runtime');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'old'), 'usable');
  for (const files of [['../outside'], ['a', 'A'], ['a', 'a/b'], ['dir/../file'], ['a/b', 'a/b']]) {
    const plan = files.map(file => ({ file, bytes: Buffer.from('would overwrite') }));
    assert.throws(() => replaceDirectory(target, plan));
    assert.equal(fs.readFileSync(path.join(target, 'old'), 'utf8'), 'usable');
    assert.deepEqual(fs.readdirSync(base), ['runtime']);
  }
});
