'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { appendJsonl } = require('../src/runtime-storage.cjs');
const { recordAnnotation } = require('../src/runtime-annotations.cjs');
const { recordDecision } = require('../src/runtime-audit.cjs');
const { sessionKey } = require('../src/state.cjs');

const root = path.resolve(__dirname, '..');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-product-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  function write(relative, text) {
    const file = path.join(directory, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o700 });
    return file;
  }
  return { directory, write };
}

function run(args, extra = {}) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'sts.cjs'), ...args], {
    cwd: os.tmpdir(), encoding: 'utf8', ...extra, env: { ...process.env, ...extra.env }
  });
}

test('doctor finds shared and packaged Skills without running a host or claiming activation', t => {
  const { directory, write } = fixture(t);
  const home = path.join(directory, 'home');
  const workspace = path.join(directory, 'workspace');
  const data = path.join(directory, 'state');
  const bin = path.join(directory, 'bin');
  const candidate = process.platform === 'win32' ? 'codex.cmd' : 'codex';
  write(`bin/${candidate}`, 'This fixture must never be executed');
  write('home/.agents/skills/stss/SKILL.md', 'local writing Skill');
  write('workspace/.git', 'gitdir: elsewhere');
  const project = write('workspace/.opencode/skills/stop-that-shit/SKILL.md', 'project task Skill');
  const plugin = 'codex/plugins/cache/stop-that-shit/stop-that-shit/0.2.6';
  write(`${plugin}/.codex-plugin/plugin.json`, '{}');
  write(`${plugin}/hooks/codex-hooks.json`, '{}');
  const packaged = write(`${plugin}/skills/stop-that-shit/SKILL.md`, 'packaged task Skill');
  write(`state/runtime/${sessionKey('opaque-session')}.jsonl`, '');
  const env = { HOME: home, USERPROFILE: home, PATH: bin, CODEX_HOME: path.join(directory, 'codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), OPENCODE_CONFIG_DIR: '', XDG_CONFIG_HOME: path.join(home, '.config'),
    CLAUDE_PLUGIN_DATA: '', PLUGIN_DATA: '', XDG_STATE_HOME: home, LOCALAPPDATA: home, DSH_HOME: home, HERMES_HOME: home };

  const all = run(['doctor', '--host', 'all', '--workspace', workspace], { env });
  assert.equal(all.status, 0, all.stderr);
  const { hosts } = JSON.parse(all.stdout);
  assert.equal(hosts.length, 7);
  assert.equal(hosts.find(host => host.id === 'dsh').guide, 'INSTALL.md#deepseek-harness');
  const codex = hosts.find(host => host.id === 'codex');
  const opencode = hosts.find(host => host.id === 'opencode');
  assert.deepEqual(codex.skills['stop-that-shit'], [packaged]);
  assert.deepEqual(opencode.skills['stop-that-shit'], [project]);
  assert.deepEqual(codex.skills.stss, opencode.skills.stss);
  assert.equal(codex.command.onPath, true);
  assert.equal(opencode.command.onPath, false);
  assert.equal(codex.packages[0].hookFilesPresent, true);
  assert.equal(codex.guard.activation, 'not_checked');
  const single = run(['doctor', '--host', 'opencode', '--workspace', workspace, '--data-dir', data], { env });
  assert.equal(single.status, 0, single.stderr);
  const status = JSON.parse(single.stdout).hosts[0];
  assert.equal(status.guard.rootDecisionLogs, 1);
  assert.equal(status.guard.activation, 'not_checked');
});

test('host selection respects explicit storage and never guesses a different host for missing data', t => {
  const { directory, write } = fixture(t);
  const env = { HOME: directory, USERPROFILE: directory, PATH: '', XDG_STATE_HOME: directory, LOCALAPPDATA: directory,
    CLAUDE_CONFIG_DIR: path.join(directory, '.claude'), CLAUDE_PLUGIN_DATA: path.join(directory, 'claude'),
    HERMES_HOME: path.join(directory, 'hermes'), DSH_HOME: path.join(directory, 'dsh'),
    STS_RUNTIME_DATA: path.join(directory, 'ambient'), PLUGIN_DATA: path.join(directory, 'codex-data'),
    CODEX_HOME: path.join(directory, 'codex') };
  const logs = ['ambient', 'codex-data', 'claude', 'opencode/stop-that-shit'];
  for (const host of logs) write(`${host}/runtime/${sessionKey(host)}.jsonl`, '');
  const cli = args => run(args, { cwd: directory, env });
  const inspect = (...args) => {
    const checked = cli(['doctor', '--host', ...args]);
    assert.equal(checked.status, 0, checked.stderr);
    return JSON.parse(checked.stdout).hosts;
  };
  const byId = Object.fromEntries(inspect('all').map(h => [h.id, h.guard]));
  for (const [id, relative] of Object.entries({ codex: 'codex-data', 'claude-code': 'claude',
    opencode: 'opencode/stop-that-shit', hermes: 'hermes/stop-that-shit', dsh: 'dsh/stop-that-shit' })) {
    assert.equal(byId[id].runtimeDataDir, path.join(directory, relative));
    assert.equal(byId[id].rootDecisionLogs, logs.includes(relative) ? 1 : 0);
  }
  for (const id of ['pi', 'omp']) {
    assert.equal(byId[id].runtimeDataDir, null);
    assert.equal(byId[id].rootDecisionLogs, null);
  }
  const missing = inspect('claude-code', '--data-dir', 'missing')[0].guard;
  assert.equal(missing.runtimeDataDir, path.join(directory, 'missing'));
  assert.equal(missing.rootDecisionLogs, 0);
  assert.equal(fs.existsSync(missing.runtimeDataDir), false);
  for (const args of [['doctor', '--host', 'unknown'], ['doctor', '--host', 'all', '--data-dir', directory],
    ['doctor', '--workspace', directory], ['doctor', '--host'], ['doctor', '--host', 'all', '--workspace']]) {
    const checked = cli(args);
    assert.equal(checked.status, 1, checked.stdout);
    assert.match(checked.stderr, /Unknown host|requires/);
  }
});

test('case report prepares an allowlisted draft and preserves the human verdict', t => {
  const { directory } = fixture(t);
  const event = recordDecision({ sessionId: 'PRIVATE_SESSION',
    action: { name: 'PRIVATE_TOOL', mutability: 'write', affectedPaths: ['PRIVATE_PATH'] },
    contract: { mode: 'review', level: 'guard' }, decision: { outcome: 'deny_and_explain', reasonCode: 'MODE_FORBIDS_MUTATION' },
    responseOutcome: 'permission_deny_returned' }, { dataDir: directory });
  recordAnnotation(event.eventId, 'incorrect', { dataDir: directory });
  const report = run(['case', 'report', event.eventId, '--host', 'opencode', '--data-dir', directory]);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /MODE_FORBIDS_MUTATION/);
  assert.match(report.stdout, /permission_deny_returned/);
  assert.match(report.stdout, /Manual label: incorrect/);
  assert.match(report.stdout, /Host effect in this record: unobserved/);
  assert.match(report.stdout, /Nearest counterexample/);
  assert.doesNotMatch(report.stdout, /PRIVATE_|evt_[a-f0-9-]+/);
  assert.equal(report.stdout.includes(directory), false);
  assert.equal(report.stdout.includes(event.occurredAt), false);

  const unrecognized = { ...event, eventId: 'evt_abcdef', policyRevision: { pluginVersion: 'SECRET_BUILD' },
    decision: { ...event.decision, reasonCode: 'SECRET_REASON', responseOutcome: 'SECRET_RESPONSE' } };
  appendJsonl(path.join(directory, 'runtime', `${sessionKey('PRIVATE_SESSION')}.jsonl`), unrecognized);
  const imported = run(['case', 'report', unrecognized.eventId, '--data-dir', directory]);
  assert.equal(imported.status, 0, imported.stderr);
  assert.match(imported.stdout, /Reason: unrecorded/);
  assert.doesNotMatch(imported.stdout, /SECRET_/);
});

test('case report rejects ambiguous or damaged events without falling back to ambient sessions', t => {
  const { directory, write } = fixture(t);
  const dataDir = path.join(directory, 'hermes', 'stop-that-shit');
  const env = { STS_RUNTIME_DATA: dataDir, PLUGIN_DATA: dataDir,
    HERMES_HOME: path.join(directory, 'hermes'), DSH_HOME: path.join(directory, 'dsh'), CLAUDE_PLUGIN_DATA: '' };
  const event = recordDecision({ sessionId: 'first', contract: { mode: 'review', level: 'guard' },
    action: { name: 'bash', mutability: 'write' }, decision: { outcome: 'allow', reasonCode: 'WITHIN_CONTRACT' } }, { dataDir });
  const report = (...args) => run(['case', 'report', ...args], { env });
  const damaged = 'evt_1bad';
  const file = write(`hermes/stop-that-shit/runtime/${sessionKey('second')}.jsonl`,
    `{"eventId":"${damaged}"}\ninvalid_json\n`);
  const valid = report(event.eventId, '--host', 'hermes');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /Reason: WITHIN_CONTRACT/);
  for (const args of [[], ['not-an-id'], [damaged], [event.eventId, 'extra'], [event.eventId, '--host', 'dsh'],
    [event.eventId, '--host', 'unknown', '--data-dir', dataDir], [event.eventId, '--host', 'all'],
    [event.eventId, '--host', 'claude-code'], [event.eventId, '--host', 'pi'], [event.eventId, '--host', 'omp']]) {
    const checked = report(...args);
    assert.equal(checked.status, 1, checked.stdout);
    assert.equal(checked.stdout, '');
    assert.match(checked.stderr, /requires an event ID|not found|Unknown host|Provide --data-dir/);
  }
  assert.equal(fs.existsSync(env.DSH_HOME), false);
  appendJsonl(file, { ...event, sessionKey: sessionKey('second') });
  const duplicate = report(event.eventId, '--host', 'hermes');
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /multiple/i);
  assert.equal(duplicate.stdout, '');
});

test('writing CLI checks the real paired assertions and preserves requested limitations', t => {
  const { write } = fixture(t);
  const listed = run(['writing', 'list']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).cases.length, 16);
  const shown = run(['writing', 'show', 'proposal-disclaimer-good']);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(JSON.parse(shown.stdout).source, /internal pilot does not represent general deployment/);
  const { responses } = require('../evals/stss/offline-responses.json');
  for (const [id, body] of Object.entries(responses)) {
    const passed = run(['writing', 'check', id, '-'], { input: body });
    assert.equal(passed.status, 0, `${id}: ${passed.stderr || passed.stdout}`);
    assert.equal(JSON.parse(passed.stdout).passed, true);
    assert.equal(passed.stdout.includes(body), false);
  }
  const draft = write('candidate.md', responses['proposal-disclaimer-bad']);
  const result = run(['writing', 'check', 'proposal-disclaimer-good', draft]);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).passed, false);
  const missing = run(['writing', 'check', 'proposal-disclaimer-good']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /writing check/);
  const unknown = run(['writing', 'show', '../private']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown writing case/);
});

test('npm and source archives ship a working CLI, writing cases and generated validator', t => {
  const { directory } = fixture(t);
  const exec = (command, args, cwd) => {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.trim();
  };
  const npmCli = process.env.npm_execpath || (process.platform === 'win32'
    ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null);
  const args = ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', directory];
  const [packed] = JSON.parse(exec(npmCli ? process.execPath : 'npm', npmCli ? [npmCli, ...args] : args, root));
  exec('tar', ['-xf', path.join(directory, packed.filename)], directory);
  const writing = packed.files.map(f => f.path).filter(file => file.startsWith('evals/'));
  assert.equal(writing.length, 24);
  assert.ok(writing.every(file => file.startsWith('evals/stss/cases/')));

  const fixtureRoot = path.join(directory, 'checkout');
  for (const entry of require('../release-files.json').include) {
    fs.cpSync(path.join(root, entry), path.join(fixtureRoot, entry), { recursive: true });
  }
  const released = exec(process.execPath, ['scripts/build-release.cjs'], fixtureRoot);
  const dataDir = path.join(directory, 'state');
  const event = recordDecision({ sessionId: 'vm', contract: { mode: 'review', level: 'guard' },
    action: { name: 'edit', mutability: 'write' },
    decision: { outcome: 'deny_and_explain', reasonCode: 'MODE_FORBIDS_MUTATION' },
    responseOutcome: 'permission_deny_returned' }, { dataDir });
  const env = { ...process.env, HOME: directory, USERPROFILE: directory, HERMES_HOME: directory, PATH: '' };
  for (const dir of [path.join(directory, 'package'), released]) {
    const bin = path.join(dir, require(path.join(dir, 'package.json')).bin.sts);
    const cli = (argv, status = 0, input = '') => {
      const result = spawnSync(process.execPath, [bin, ...argv], { cwd: directory, encoding: 'utf8', env, input });
      assert.equal(result.status, status, result.stderr || result.stdout);
      return result.stdout;
    };
    const doctor = JSON.parse(cli(['doctor', '--host', 'hermes', '--data-dir', dataDir]));
    assert.equal(doctor.hosts[0].guard.rootDecisionLogs, 1);
    cli(['doctor', '--host', 'bad'], 1);
    assert.match(cli(['case', 'report', event.eventId, '--data-dir', dataDir]), /MODE_FORBIDS_MUTATION/);
    cli(['case', 'report', 'evt_dead', '--data-dir', dataDir], 1);
    const scope = ['--session-key', sessionKey('vm'), '--data-dir', dataDir];
    assert.equal(JSON.parse(cli(['timeline', ...scope])).entries[0].event.eventId, event.eventId);
    assert.equal(JSON.parse(cli(['explain', 'latest', ...scope])).event.eventId, event.eventId);
    cli(['timeline', '--session-key', '../bad'], 1);
    cli(['explain', 'latest', '--session-key', 'bad'], 1);
    assert.equal(JSON.parse(cli(['writing', 'list'])).cases.length, 16);
    const id = 'proposal-disclaimer-good';
    assert.match(JSON.parse(cli(['writing', 'show', id])).source, /internal pilot/);
    const { responses } = require('../evals/stss/offline-responses.json');
    assert.equal(JSON.parse(cli(['writing', 'check', id, '-'], 0, responses[id])).passed, true);
    assert.equal(JSON.parse(cli(['writing', 'check', id, '-'], 1, 'empty')).passed, false);
  }
});
