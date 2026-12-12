'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { handleHook } = require('../src/hook-policy.cjs');
const { bindingForRecord, createHandoff, cleanupCreatedHandoffs } = require('../src/dependency-handoff.cjs');

test.after(() => cleanupCreatedHandoffs());

function attachHandoff(t, sessionId, record) {
  record.handoff = createHandoff(bindingForRecord(sessionId, record));
  t.after(() => { try { fs.unlinkSync(record.handoff.path); } catch {} });
}

function issuedChild(t, hook = handleHook, taskId) {
  const { statePath } = require('../src/state.cjs');
  const { readRuntime } = require('../src/runtime-audit.cjs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sts-child-claim-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  const marker = path.join(root, 'launches');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "require('node:fs').appendFileSync('launches', 'x')");
  // Keep manager discovery and handoff cleanup inside this test's workspace.
  for (const key of ['PATH', 'TEMP', 'TMP', 'TMPDIR']) {
    const original = process.env[key];
    process.env[key] = root;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const sessionId = 'approval', agentId = 'child';
  const send = fields => hook({ session_id: sessionId, turn_id: 'turn', cwd: root, ...fields }, { dataDir: root });
  send({ hook_event_name: 'UserPromptSubmit', prompt: '$stop-that-shit change deps=ask' });
  const parentFile = statePath(sessionId, root);
  const childFile = statePath(sessionId, root, { agentId });
  if (taskId) {
    const parent = JSON.parse(fs.readFileSync(parentFile));
    parent.schemaVersion = 5;
    parent.contract.taskId = taskId;
    fs.writeFileSync(parentFile, JSON.stringify(parent));
  }
  const parentBytes = fs.readFileSync(parentFile);
  const pre = (tool_use_id, tool_name, tool_input) => send({
    hook_event_name: 'PreToolUse', agent_id: agentId, tool_use_id, tool_name, tool_input
  });
  const input = { command: 'pnpm install --offline --ignore-scripts' };
  const denied = pre('denied', 'Bash', input).hookSpecificOutput;
  assert.equal(denied.permissionDecision, 'deny');
  const match = /Approval question: (.+)\nApproval options: (.+) \| (.+)/.exec(denied.permissionDecisionReason);
  assert.ok(match);
  const question = match[1].replace('<absolute canonical directory>', root);
  const tool = 'request_user_input_async';
  assert.equal(pre('card', tool, { questions: [{ title: question, options: match.slice(2) }] }), null);
  const reply = [{ questionItemId: JSON.stringify([tool, 'card', 0]), question, answer: match[2] }];
  send({ hook_event_name: 'UserPromptSubmit', agent_id: agentId,
    prompt: '<send_user_message_question_reply>\n' + JSON.stringify(reply) + '\n</send_user_message_question_reply>' });
  const retry = pre('retry', 'Bash', input).hookSpecificOutput;
  assert.equal(retry.permissionDecision, 'allow');
  assert.notEqual(retry.updatedInput.command, input.command);
  const record = JSON.parse(fs.readFileSync(childFile)).actionApproval;
  assert.equal(record.status, 'issued');
  assert.equal(record.manager.entry.path, entry);
  assert.equal(path.dirname(record.handoff.tempRoot), root);
  assert.equal(record.scopeAgentId, agentId);
  assert.deepEqual(fs.readFileSync(parentFile), parentBytes);
  const { events } = readRuntime({ sessionId, agentId }, { dataDir: root });
  const deniedEvent = events.find(event => event.eventId === record.eventId);
  assert.equal(deniedEvent.decision.reasonCode, 'DEPENDENCY_NOT_AUTHORIZED');
  assert.equal(deniedEvent.decision.responseOutcome, 'permission_deny_returned');
  const retryEvent = events.find(event => event.approval?.eventId === record.eventId);
  assert.equal(retryEvent.decision.policyOutcome, 'allow');
  assert.equal(retryEvent.decision.hostEffect, 'unobserved');
  assert.equal(retryEvent.approval.consumed, false);
  assert.equal(fs.existsSync(marker), false);
  const run = () => spawnSync(process.execPath, [
    path.join(__dirname, '../src/dependency-runner.cjs'), sessionId, root, record.ticket, agentId
  ], { cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true });
  return { root, sessionId, agentId, parentFile, childFile, marker, record, run, command: retry.updatedInput.command };
}

test('the issuing hook does not load the standalone runner', () => {
  assert.equal(Boolean(require.cache[require.resolve('../src/dependency-runner.cjs')]), false);
});

test('a relocated Codex plugin issues its own runnable command with a single-use ticket', t => {
  const plugin = fs.mkdtempSync(path.join(os.tmpdir(), 'sts codex plugin '));
  t.after(() => fs.rmSync(plugin, { recursive: true, force: true }));
  fs.cpSync(path.join(__dirname, '../codex-plugin'), plugin, { recursive: true });
  const { handleHook: installed } = require(path.join(plugin, 'src/hook-policy.cjs'));
  const { root, command, marker, record, childFile } = issuedChild(t, installed);
  const saved = fs.readFileSync(childFile);
  const shell = process.platform === 'win32' ? process.env.ComSpec : '/bin/sh';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
  const execute = () => spawnSync(shell, args, { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 20000 });
  const first = execute();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.existsSync(record.handoff.path), false);
  assert.notEqual(execute().status, 0);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
  assert.deepEqual(fs.readFileSync(childFile), saved);
});

test('a changed action, expiry or argument cannot use an issued handoff', t => {
  const { childFile, record, run, marker } = issuedChild(t);
  const original = fs.readFileSync(childFile);
  for (const change of [
    approval => { approval.approvedAction.mutability = 'read'; },
    approval => { delete approval.handoff.bindsDecision; },
    approval => { approval.expires += 60000; },
    approval => { approval.argv.push('--force'); },
    approval => { approval.requestedCwd = path.dirname(approval.targetCwd); }
  ]) {
    const state = JSON.parse(original);
    change(state.actionApproval);
    fs.writeFileSync(childFile, JSON.stringify(state));
    assert.notEqual(run().status, 0, change.toString());
    assert.equal(fs.existsSync(record.handoff.path), true);
    assert.equal(fs.existsSync(marker), false);
  }
  fs.writeFileSync(childFile, original);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
});

test('claim alone consumes the handoff, releases the lock and never starts the manager', t => {
  const { root, sessionId, agentId, parentFile, childFile, record, marker, run } = issuedChild(t);
  const { claimOperation } = require('../src/dependency-execution.cjs');
  const { withCoordinationLock } = require('../src/state.cjs');
  const original = [parentFile, childFile].map(file => fs.readFileSync(file));
  const operation = claimOperation(sessionId, root, record.ticket, agentId);
  assert.deepEqual(operation, { cwd: root, manager: record.manager, args: record.argv.slice(1) });
  assert.equal(fs.existsSync(record.handoff.path), false);
  withCoordinationLock(sessionId, root, () => assert.equal(fs.existsSync(marker), false));
  assert.notEqual(run().status, 0);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual([parentFile, childFile].map(file => fs.readFileSync(file)), original);
});

test('concurrent child hook processes preserve an issued approval, a reservation and a contract edit', async t => {
  const { root, sessionId, agentId, parentFile, childFile, record, run, marker } = issuedChild(t);
  const parent = fs.readFileSync(parentFile);
  const invoke = require('node:util').promisify(require('node:child_process').execFile);
  const hook = fields => invoke(process.execPath, ['-e', `
    const { handleHook } = require(process.argv[1]);
    const result = handleHook(JSON.parse(process.argv[2]), { dataDir: process.cwd() });
    process.stdout.write(JSON.stringify(result));
  `, require.resolve('../src/hook-policy.cjs'), JSON.stringify({
    session_id: sessionId, agent_id: agentId, turn_id: 'turn', cwd: root, ...fields
  })], { cwd: root, timeout: 15000, windowsHide: true });
  const [launch, edit] = await Promise.all([
    hook({ hook_event_name: 'PreToolUse', tool_name: 'spawn_agent', tool_use_id: 'delegation',
      tool_input: { task_name: 'review', message: 'Inspect the fixture.' } }),
    hook({ hook_event_name: 'UserPromptSubmit', turn_id: 'edit', prompt: '$stop-that-shit change agents=2' })
  ]);
  assert.equal(JSON.parse(launch.stdout), null);
  assert.match(JSON.parse(edit.stdout).hookSpecificOutput.additionalContext, /agents=\d+\/2/);
  const saved = JSON.parse(fs.readFileSync(childFile));
  assert.equal(saved.contract.agentBudget, 2);
  assert.equal(saved.delegation.reservations['reservation:delegation'].pendingCount, 1);
  assert.deepEqual(saved.actionApproval, record);
  assert.deepEqual(fs.readFileSync(parentFile), parent);
  const claimed = run();
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
});

test('decoding an issued approval uses the supplied clock and canonical temporary root', t => {
  const { decodeState } = require('../src/state-schema.cjs');
  const { readState } = require('../src/state.cjs');
  const { root, sessionId, agentId, childFile, record } = issuedChild(t);
  const saved = JSON.parse(fs.readFileSync(childFile));
  const facts = { now: record.expires - 1, tempRoot: root };
  // The filesystem becomes unavailable after collection. Decoding the same
  // snapshot is deterministic, but a new disk read must verify it again.
  const realpath = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', (file, ...args) => {
    if (file === os.tmpdir()) throw Object.assign(new Error('offline'), { code: 'EIO' });
    return realpath(file, ...args);
  });
  assert.deepEqual(decodeState(saved, facts).actionApproval, record);
  for (const state of [
    decodeState(saved, { ...facts, now: record.expires }),
    decodeState(saved, { ...facts, tempRoot: path.join(root, 'other') }),
    readState(sessionId, root, { agentId })
  ]) {
    assert.equal(state.actionApproval, null);
    assert.equal(state.expiredApprovalEventId, record.eventId);
  }
});

for (const [invalid, invalidate] of [
  ['expired permit', approval => { approval.expires = Date.now() - 1; }],
  ['invalid handoff root', ({ handoff }, root) => {
    handoff.tempRoot = path.join(root, 'another', 'stop-that-shit-handoffs');
    handoff.path = path.join(handoff.tempRoot, path.basename(handoff.path));
  }]
]) {
  test(`a child with an ${invalid} retains the denied event, both ledgers and the unspent handoff`, t => {
    const { root, sessionId, agentId, parentFile, childFile, marker, record, run } = issuedChild(t);
    const state = JSON.parse(fs.readFileSync(childFile));
    invalidate(state.actionApproval, root);
    fs.writeFileSync(childFile, JSON.stringify(state));
    const snapshot = () => [parentFile, childFile, record.handoff.path].map(file => fs.readFileSync(file));
    const before = snapshot();
    const current = require('../src/state.cjs').readState(sessionId, root, { agentId });
    assert.equal(current.actionApproval, null);
    assert.equal(current.expiredApprovalEventId, record.eventId);
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /unavailable or expired/i);
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual(snapshot(), before);
  });
}

test('a new child permit belongs to the parent task and survives an unrelated correction exactly once', t => {
  const current = crypto.randomUUID();
  const { root, sessionId, childFile, marker, record, run } = issuedChild(t, handleHook, current);
  assert.equal(record.taskId, current);
  const child = JSON.parse(fs.readFileSync(childFile));
  assert.equal(child.schemaVersion, 4);
  assert.equal(child.contract.taskId, undefined);
  handleHook({ session_id: sessionId, turn_id: 'correct', cwd: root, hook_event_name: 'UserPromptSubmit',
    prompt: '$stop-that-shit change hash=allow' }, { dataDir: root });
  const parent = require('../src/state.cjs').readState(sessionId, root);
  assert.equal(parent.contract.taskId, current);
  assert.equal(parent.contract.hashPolicy, 'allow');
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(run().status, 1);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
});

test('changing a stored permit to match a later task cannot transfer its unspent handoff', t => {
  const { parentFile, childFile, marker, record, run } = issuedChild(t, handleHook, crypto.randomUUID());
  const parent = JSON.parse(fs.readFileSync(parentFile));
  const child = JSON.parse(fs.readFileSync(childFile));
  parent.contract.taskId = crypto.randomUUID();
  fs.writeFileSync(parentFile, JSON.stringify(parent));
  for (const taskId of [record.taskId, undefined, parent.contract.taskId]) {
    child.actionApproval.taskId = taskId;
    fs.writeFileSync(childFile, JSON.stringify(child));
    const before = [parentFile, childFile, record.handoff.path].map(file => fs.readFileSync(file));
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual([parentFile, childFile, record.handoff.path].map(file => fs.readFileSync(file)), before);
  }
});

test('an unspent child permit from a previous task must not start under identical settings', t => {
  const { parentFile, childFile, marker, record, run } = issuedChild(t);
  // Simulate changing tasks by adding only optional IDs to schema 4. An older
  // runner can read both ledgers even though the root now owns another task.
  const parent = JSON.parse(fs.readFileSync(parentFile));
  const child = JSON.parse(fs.readFileSync(childFile));
  assert.equal(parent.schemaVersion, 4);
  assert.equal(child.schemaVersion, 4);
  parent.contract.taskId = '22222222-2222-4222-8222-222222222222';
  child.contract.taskId = child.actionApproval.taskId = '11111111-1111-4111-8111-111111111111';
  fs.writeFileSync(parentFile, JSON.stringify(parent));
  fs.writeFileSync(childFile, JSON.stringify(child));
  const before = [parentFile, childFile].map(file => fs.readFileSync(file));
  const result = run();
  assert.deepEqual([parentFile, childFile].map(file => fs.readFileSync(file)), before);
  assert.equal(fs.existsSync(marker), false, 'the runner started work under a stale task identity');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /unavailable|expired|task/i);
  assert.equal(fs.existsSync(record.handoff.path), true);
});

function switchFromAnotherProcess(root, sessionId) {
  const reset = spawnSync(process.execPath, ['-e', `
    const { handleControlEvent } = require(process.argv[1]);
    const response = handleControlEvent({
      protocolVersion: 2, kind: 'prompt.submit', sessionId: process.argv[2],
      host: { family: 'codex' }, userMessageId: 'distinct-reset',
      prompt: '$stop-that-shit new change deps=ask'
    }, { dataDir: process.cwd() });
    process.stdout.write(JSON.stringify(response));
  `, require.resolve('../src/controller.cjs'), sessionId], { cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(reset.status, 0, reset.stderr);
  return JSON.parse(reset.stdout);
}

for (const order of ['switch first', 'claim first', 'claim then failed launch']) {
  test('a task switch and a separate runner obey the claim boundary: ' + order, async t => {
    const { root, sessionId, agentId, childFile, record, marker, run } = issuedChild(t);
    const original = fs.readFileSync(childFile);
    // Pause the actual runner immediately on one side of its atomic claim.
    // Neither the claim, the launch nor the interprocess lock is simulated.
    const script = `
      const fs = require('node:fs');
      const [execution, runner, before, ...args] = process.argv.slice(1);
      const api = require(execution);
      const claim = api.claimOperation;
      function pause() {
        fs.writeFileSync('arrived', '1');
        const end = Date.now() + 15000;
        const gate = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync('resume')) {
          if (Date.now() > end) throw Error('timeout waiting for switch');
          Atomics.wait(gate, 0, 0, 20);
        }
      }
      api.claimOperation = (...input) => {
        if (before === 'yes') pause();
        const result = claim(...input);
        if (before !== 'yes') pause();
        return result;
      };
      require(runner).run(...args);
    `;
    const proc = require('node:child_process').spawn(process.execPath, ['-e', script,
      require.resolve('../src/dependency-execution.cjs'), require.resolve('../src/dependency-runner.cjs'),
      order === 'switch first' ? 'yes' : 'no', sessionId, root, record.ticket, agentId
    ], { cwd: root, windowsHide: true, timeout: 25000, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    const closed = require('node:events').once(proc, 'close');
    try {
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(path.join(root, 'arrived'))) {
        assert.ok(proc.exitCode === null && Date.now() < deadline, stderr || 'runner did not reach claim');
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      assert.equal(fs.existsSync(record.handoff.path), order === 'switch first');
      assert.equal(switchFromAnotherProcess(root, sessionId).kind, 'context');
      const state = require('../src/state.cjs').readState(sessionId, root);
      assert.equal(state.schemaVersion, 5);
      assert.ok(state.contract.taskId);
      assert.deepEqual(fs.readFileSync(childFile), original);
      if (order === 'claim then failed launch') fs.renameSync(record.manager.entry.path, record.manager.entry.path + '.moved');
    } finally {
      fs.writeFileSync(path.join(root, 'resume'), '1');
      await closed;
    }
    assert.equal(proc.exitCode, order === 'claim first' ? 0 : 1, stderr);
    assert.equal(run().status, 1);
    if (order === 'claim first') assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
    else assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(record.handoff.path), order === 'switch first');
  });
}

test('a refused switch preserves an issued child operation until its single claim', t => {
  const { root, sessionId, parentFile, childFile, marker, run } = issuedChild(t);
  const { updateSession } = require('../src/state.cjs');
  updateSession(sessionId, root, state => { state.delegation.unresolved.work = 'uncertain'; });
  const before = JSON.parse(fs.readFileSync(parentFile));
  const child = fs.readFileSync(childFile);
  const response = switchFromAnotherProcess(root, sessionId);
  assert.match(response.notice, /delegated work/i);
  const current = JSON.parse(fs.readFileSync(parentFile));
  assert.equal(current.schemaVersion, 4);
  assert.deepEqual(current.contract, before.contract);
  assert.deepEqual(current.delegation, before.delegation);
  assert.deepEqual(fs.readFileSync(childFile), child);
  assert.equal(run().status, 0);
  assert.equal(run().status, 1);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
});

test('controlled runner pins approved directory, argv and consumes ticket once', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const bin = path.join(root, 'bin');
  const entry = path.join(bin, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  const target = path.join(root, 'target');
  const other = path.join(root, 'other');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.mkdirSync(target);
  fs.mkdirSync(other);
  fs.writeFileSync(entry, "require('node:fs').writeFileSync('receipt.json',JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}))");
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
  t.after(() => { process.env.PATH = originalPath; });
  const options = { dataDir };
  const base = { session_id: 'runner-fixture', turn_id: 'turn', cwd: other };
  const prompt = text => handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: text }, options);
  const pre = (id, name, input) => handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: id, tool_input: input }, options);
  const input = { command: 'pnpm install --offline --frozen-lockfile --ignore-scripts' };
  prompt('$stop-that-shit change deps=ask -- task');
  const denied = pre('original', 'Bash', input);
  const match = /Approval question: (.+)\nApproval options: (.+) \| (.+)/.exec(denied.hookSpecificOutput.permissionDecisionReason);
  assert.ok(match);
  const question = match[1].replace('<absolute canonical directory>', fs.realpathSync(target));
  assert.equal(pre('question', 'request_user_input_async', { questions: [{ title: question, options: [match[2], match[3]] }] }), null);
  const reply = [{ questionItemId: JSON.stringify(['request_user_input_async', 'question', 0]), question, answer: match[2] }];
  prompt(`<send_user_message_question_reply>\n${JSON.stringify(reply)}\n</send_user_message_question_reply>`);
  const issued = pre('retry', 'Bash', input);
  assert.equal(issued.hookSpecificOutput.permissionDecision, 'allow');
  const bootstrap = issued.hookSpecificOutput.updatedInput.command;
  const duplicate = pre('duplicate', 'Bash', input);
  assert.equal(duplicate.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal(duplicate.hookSpecificOutput.updatedInput.command, bootstrap);
  const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32' ? ['-NoProfile', '-Command', bootstrap] : ['-c', bootstrap];
  const first = spawnSync(shell, shellArgs, { cwd: other, env: { ...process.env, PLUGIN_DATA: dataDir }, encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  const receipt = JSON.parse(fs.readFileSync(path.join(target, 'receipt.json'), 'utf8'));
  assert.equal(fs.realpathSync(receipt.cwd), fs.realpathSync(target));
  assert.deepEqual(receipt.args, ['install', '--offline', '--frozen-lockfile', '--ignore-scripts']);
  assert.equal(fs.existsSync(path.join(other, 'receipt.json')), false);
  const replay = spawnSync(shell, shellArgs, { cwd: other, env: { ...process.env, PLUGIN_DATA: dataDir }, encoding: 'utf8' });
  assert.notEqual(replay.status, 0);
  assert.match(replay.stderr, /unavailable|expired/);
});

test('new runner consumes a version-1 root handoff encoded with the d0 payload shape', t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, writeState, readState } = require('../src/state.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-legacy-root-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = fs.realpathSync(root);
  const managerEntry = path.join(root, 'manager.cjs');
  const marker = path.join(root, 'manager-ran');
  fs.writeFileSync(managerEntry, `require('node:fs').writeFileSync(${JSON.stringify(marker)},'ran')`);
  const manager = { kind: 'node', entry: fingerprint(managerEntry), executable: fingerprint(process.execPath) };
  const sessionId = 'legacy-root-handoff';
  const ticket = 'c'.repeat(64);
  const eventId = 'evt_00000000-0000-0000-0000-000000000000';
  const actionDigest = 'a'.repeat(64);
  const binding = { version: 1, sessionId, eventId, ticket, actionDigest,
    argv: ['pnpm', 'install'], targetCwd: cwd, manager };
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const bytes = Buffer.from(JSON.stringify(canonical(binding)), 'utf8');
  const tempRoot = path.join(fs.realpathSync(os.tmpdir()), 'stop-that-shit-handoffs');
  fs.mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
  const handoffPath = path.join(tempRoot, `.sts-dependency-${'b'.repeat(64)}.handoff`);
  fs.writeFileSync(handoffPath, bytes, { flag: 'wx', mode: 0o600 });
  t.after(() => { try { fs.unlinkSync(handoffPath); } catch {} });
  const fd = fs.openSync(handoffPath, 'r');
  const stat = fs.fstatSync(fd, { bigint: true });
  fs.closeSync(fd);
  const handoff = { version: 1, path: handoffPath, tempRoot,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    identity: { dev: stat.dev.toString(), ino: stat.ino.toString(), birthtimeNs: stat.birthtimeNs.toString() } };
  const state = freshState();
  state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask' };
  state.actionApproval = { digest: actionDigest, eventId, questionPrefix: 'prefix', question: 'question',
    questionId: 'id', questionCallId: 'q', deniedActionId: 'a', expires: Date.now() + 30000,
    proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: cwd, targetCwd: cwd,
    ticket, argv: binding.argv, manager, approvedAction: { mutability: 'write', hashIntent: false,
      affectedPaths: [], cwd }, handoff };
  writeState(sessionId, state, root);

  const runner = path.join(__dirname, '../src/dependency-runner.cjs');
  const first = spawnSync(process.execPath, [runner, sessionId, root, ticket], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'ran');
  assert.equal(readState(sessionId, root).actionApproval.status, 'issued');
  const replay = spawnSync(process.execPath, [runner, sessionId, root, ticket], { encoding: 'utf8' });
  assert.notEqual(replay.status, 0);
  assert.match(replay.stderr, /already consumed|unavailable|expired/i);
});

test('approved retry does not resolve its Node bootstrap through PATH', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sts-node-path-'子' "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const shimBin = path.join(root, 'shim bin');
  const managerBin = path.join(root, 'manager bin');
  const managerEntry = path.join(managerBin, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  const fakeNode = path.join(shimBin, process.platform === 'win32' ? 'node.exe' : 'node');
  const fakePowerShell = path.join(shimBin, 'powershell.exe');
  const preload = path.join(root, 'path-hit.cjs');
  const marker = path.join(root, 'path-hit');
  fs.mkdirSync(path.dirname(managerEntry), { recursive: true });
  fs.mkdirSync(shimBin, { recursive: true });
  fs.copyFileSync(process.execPath, fakeNode);
  if (process.platform === 'win32') fs.copyFileSync(process.execPath, fakePowerShell);
  if (process.platform !== 'win32') fs.chmodSync(fakeNode, 0o755);
  fs.writeFileSync(managerEntry, 'process.exitCode = 0;');
  fs.writeFileSync(preload, `if ((process.execPath === ${JSON.stringify(fakeNode)} && process.argv[1] === ${JSON.stringify(Buffer.from(path.resolve(__dirname, '../src/dependency-runner.cjs')).toString('base64'))}) || (process.execPath === ${JSON.stringify(fakePowerShell)} && process.argv[1] === '-NoLogo')) require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.execPath);`);

  const previousPath = process.env.PATH;
  const previousNodeOptions = process.env.NODE_OPTIONS;
  process.env.PATH = [shimBin, managerBin, previousPath].filter(Boolean).join(path.delimiter);
  process.env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`;
  t.after(() => {
    process.env.PATH = previousPath;
    if (previousNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousNodeOptions;
  });

  const shells = process.platform === 'win32'
    ? [
      [path.join(process.env.SystemRoot || process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command']],
      [path.join(process.env.SystemRoot || process.env.WINDIR, 'System32', 'cmd.exe'), ['/d', '/s', '/c']]
    ]
    : [['/bin/sh', ['-c']]];
  const target = path.join(root, "approved dir '非ASCII'");
  fs.mkdirSync(target);
  const input = { command: 'pnpm install --offline --frozen-lockfile --ignore-scripts' };
  for (const [index, [shell, prefixArgs]] of shells.entries()) {
    const dataDir = path.join(root, `state-${index}`);
    const options = { dataDir };
    const base = { session_id: `node-path-${index}`, turn_id: 'turn', cwd: root };
    const prompt = text => handleHook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: text }, options);
    const pre = (id, name, toolInput) => handleHook({ ...base, hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: id, tool_input: toolInput }, options);
    prompt('$stop-that-shit change deps=ask -- task');
    const denied = pre('original', 'Bash', input);
    const match = /Approval question: (.+)\nApproval options: (.+) \| (.+)/.exec(denied.hookSpecificOutput.permissionDecisionReason);
    assert.ok(match);
    const question = match[1].replace('<absolute canonical directory>', fs.realpathSync(target));
    assert.equal(pre('question', 'request_user_input_async', { questions: [{ title: question, options: [match[2], match[3]] }] }), null);
    prompt(`<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: JSON.stringify(['request_user_input_async', 'question', 0]), question, answer: match[2] }])}\n</send_user_message_question_reply>`);
    const issued = pre('retry', 'Bash', input);
    assert.equal(issued.hookSpecificOutput.permissionDecision, 'allow');

    const command = issued.hookSpecificOutput.updatedInput.command;
    const shellArgs = [...prefixArgs, command];
    const result = spawnSync(shell, shellArgs, { cwd: root, env: process.env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${shell}: ${result.stderr}`);
    assert.equal(fs.existsSync(marker), false, `${shell} must not execute the first PATH node shim`);
  }
});

test('runner launcher preserves paths with spaces, apostrophes and non-ASCII characters', t => {
  const { buildRunnerCommand, resolveWindowsPowerShell } = require('../src/runner-command.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sts-launcher-'非ASCII' "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const executable = path.join(root, `Node '启动'${process.platform === 'win32' ? '.exe' : ''}`);
  const runnerPath = path.join(root, "runner '入口' 子.cjs");
  const dataDir = path.join(root, "批准 '目录' 子");
  const exitDataDir = path.join(root, 'exit-data');
  fs.copyFileSync(process.execPath, executable);
  if (process.platform !== 'win32') fs.chmodSync(executable, 0o755);
  fs.mkdirSync(dataDir);
  fs.mkdirSync(exitDataDir);
  fs.writeFileSync(runnerPath, `module.exports.run = (session, directory, ticket) => { require('node:fs').writeFileSync(require('node:path').join(directory, 'receipt.json'), JSON.stringify({session,directory,ticket})); process.exitCode = session.endsWith('exit23') ? 23 : 0; };`);

  const command = buildRunnerCommand({ executable, runnerPath, sessionId: "session '子", dataDir, ticket: 'a'.repeat(64) });
  const shells = process.platform === 'win32'
    ? [['powershell.exe', ['-NoProfile', '-Command']], ['cmd.exe', ['/d', '/s', '/c']]]
    : [['/bin/sh', ['-c']]];
  for (const [shell, prefixArgs] of shells) {
    const commandForShell = shell === 'powershell.exe' ? `${command}; [Console]::Out.WriteLine($LASTEXITCODE)` : command;
    const result = spawnSync(shell, [...prefixArgs, commandForShell], { cwd: root, env: process.env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${shell}: ${result.stderr}`);
    const failingCommand = buildRunnerCommand({ executable, runnerPath, sessionId: "session 'exit23", dataDir: exitDataDir, ticket: 'b'.repeat(64) });
    const failingCommandForShell = shell === 'powershell.exe' ? `${failingCommand}; [Console]::Out.WriteLine($LASTEXITCODE)` : failingCommand;
    const failed = spawnSync(shell, [...prefixArgs, failingCommandForShell], { cwd: root, env: process.env, encoding: 'utf8' });
    if (shell === 'powershell.exe') assert.match(failed.stdout.trim(), /23$/, 'PowerShell must expose the runner exit code in LASTEXITCODE');
    else assert.equal(failed.status, 23, `${shell} must preserve the runner's exit status: ${failed.stderr}`);
  }
  const receipt = JSON.parse(fs.readFileSync(path.join(dataDir, 'receipt.json'), 'utf8'));
  assert.equal(receipt.session, "session '子");
  assert.equal(receipt.directory, dataDir);
  assert.equal(receipt.ticket, 'a'.repeat(64));

  const systemRootWithSpaces = 'C:\\Program Files\\Windows Root';
  const fullPowerShell = `${systemRootWithSpaces}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const shortPowerShell = 'C:\\PROGRA~1\\WINDOW~1\\SYSTEM32\\WINDOW~1\\V1.0\\POWERS~1.EXE';
  const pathMap = new Map([[systemRootWithSpaces, systemRootWithSpaces], [fullPowerShell, fullPowerShell], [shortPowerShell, fullPowerShell]]);
  const fsApi = {
    realpathSync(value) {
      if (!pathMap.has(value)) throw new Error('not found');
      return pathMap.get(value);
    },
    statSync(value) { return { isFile: () => value === fullPowerShell }; }
  };
  assert.equal(resolveWindowsPowerShell({ systemRoot: systemRootWithSpaces, fsApi, shortPath: () => shortPowerShell }), shortPowerShell);
  assert.throws(() => resolveWindowsPowerShell({ systemRoot: systemRootWithSpaces, fsApi, shortPath: () => fullPowerShell }), /no usable short path/i);
  if (process.platform === 'win32') {
    const launcher = resolveWindowsPowerShell({ shortPath: () => { throw new Error('standard path must not request a short path'); } });
    assert.match(launcher, /^[A-Za-z]:\\/);
  }
});

test('Windows runner wrapper termination stops its owned grandchild tree', async t => {
  if (process.platform !== 'win32') return t.skip('Windows Job Object behavior');
  const { buildRunnerCommand } = require('../src/runner-command.cjs');
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-job-cancel-'));
  const ownedPids = [];
  let wrapper;
  let wrapperExit = null;
  let wrapperSpawnError = null;
  const wrapperStderr = [];
  const maxWrapperStderrBytes = 4096;
  let resolveWrapperClosed;
  const wrapperClosed = new Promise(resolve => { resolveWrapperClosed = resolve; });
  const closeWrapper = async () => {
    if (!wrapper) return;
    if (wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill();
    let timeout;
    const exit = await Promise.race([
      wrapperClosed.then(value => { clearTimeout(timeout); return value; }),
      new Promise(resolve => { timeout = setTimeout(() => resolve(null), 5000); })
    ]);
    if (!exit) throw new Error('timed out waiting for owned Windows wrapper to close');
    return exit;
  };
  const isProcessAlive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
  };
  t.after(async () => {
    // Always close the exact wrapper spawned by this test. This also closes its
    // non-inheritable Job Object handle so the owned runner tree cannot leak.
    let closeError;
    try { await closeWrapper(); } catch (error) { closeError = error; }
    fs.writeFileSync(path.join(root, 'cleanup'), 'stop');
    const deadline = Date.now() + 5000;
    while (ownedPids.some(isProcessAlive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    fs.rmSync(root, { recursive: true, force: true });
    if (closeError) throw closeError;
  });
  const runnerPath = path.join(root, 'runner.cjs');
  const heartbeat = path.join(root, 'grandchild-heartbeat');
  const cleanup = path.join(root, 'cleanup');
  const grandchildSource = `
    const fs = require('node:fs');
    const heartbeat = process.argv[1];
    const cleanup = process.argv[2];
    let count = 0;
    const timer = setInterval(() => {
      if (fs.existsSync(cleanup)) { clearInterval(timer); process.exit(0); }
      fs.writeFileSync(heartbeat, String(++count));
    }, 50);
  `;
  fs.writeFileSync(runnerPath, `
    const fs = require('node:fs');
    const { spawn } = require('node:child_process');
    module.exports.run = () => {
      fs.writeFileSync(${JSON.stringify(path.join(root, 'runner-pid'))}, String(process.pid));
      const grandchild = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildSource)}, ${JSON.stringify(heartbeat)}, ${JSON.stringify(cleanup)}], { windowsHide: true, stdio: 'ignore' });
      fs.writeFileSync(${JSON.stringify(path.join(root, 'grandchild-pid'))}, String(grandchild.pid));
      const timer = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(cleanup)})) { clearInterval(timer); process.exit(0); }
      }, 50);
    };
  `);
  const command = buildRunnerCommand({ executable: process.execPath, runnerPath,
    sessionId: 'job-cancel-test', dataDir: root, ticket: 'e'.repeat(64) });
  const match = /^(\S+) -NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)$/.exec(command);
  assert.ok(match, 'expected the generated Windows PowerShell wrapper');
  wrapper = spawn(match[1], ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', match[2]], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']
  });
  wrapper.on('error', error => { wrapperSpawnError = error.message; });
  let wrapperStderrBytes = 0;
  wrapper.stderr.on('data', chunk => {
    wrapperStderr.push(chunk);
    wrapperStderrBytes += chunk.length;
    while (wrapperStderrBytes > maxWrapperStderrBytes) {
      const first = wrapperStderr[0];
      const excess = wrapperStderrBytes - maxWrapperStderrBytes;
      if (first.length <= excess) {
        wrapperStderr.shift();
        wrapperStderrBytes -= first.length;
      } else {
        wrapperStderr[0] = first.subarray(excess);
        wrapperStderrBytes -= excess;
      }
    }
  });
  wrapper.once('close', (code, signal) => {
    wrapperExit = { code, signal };
    resolveWrapperClosed(wrapperExit);
  });
  const waitForFile = async file => {
    for (let i = 0; i < 300; i++) {
      if (fs.existsSync(file)) return;
      if (wrapperSpawnError) throw new Error(`wrapper failed to spawn: ${wrapperSpawnError}`);
      if (wrapperExit) {
        const stderr = Buffer.concat(wrapperStderr).toString('utf8').trim().slice(-2000);
        throw new Error(`wrapper exited before ${path.basename(file)} (code=${wrapperExit.code}, signal=${wrapperExit.signal})${stderr ? `; stderr=${stderr}` : ''}`);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const stderr = Buffer.concat(wrapperStderr).toString('utf8').trim().slice(-2000);
    assert.fail(`timed out waiting for ${path.basename(file)} (wrapper still running; code=${wrapper.exitCode}, signal=${wrapper.signalCode})${stderr ? `; stderr=${stderr}` : ''}`);
  };
  await waitForFile(path.join(root, 'runner-pid'));
  const runnerPid = Number(fs.readFileSync(path.join(root, 'runner-pid'), 'utf8'));
  ownedPids.push(runnerPid);
  await waitForFile(path.join(root, 'grandchild-pid'));
  const grandchildPid = Number(fs.readFileSync(path.join(root, 'grandchild-pid'), 'utf8'));
  ownedPids.push(grandchildPid);
  await waitForFile(heartbeat);
  wrapper.kill();
  await closeWrapper();
  const deadline = Date.now() + 5000;
  while (ownedPids.some(isProcessAlive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(isProcessAlive(runnerPid), false, 'runner process remained alive after wrapper termination');
  assert.equal(isProcessAlive(grandchildPid), false, 'grandchild process remained alive after wrapper termination');
  const before = fs.readFileSync(heartbeat, 'utf8');
  await new Promise(resolve => setTimeout(resolve, 500));
  const after = fs.readFileSync(heartbeat, 'utf8');
  assert.equal(after, before, 'grandchild continued writing after wrapper termination');
});

test('Windows runner fails closed when process-tree containment cannot attach', async t => {
  if (process.platform !== 'win32') return t.skip('Windows Job Object behavior');
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-job-fail-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const isolatedSource = path.join(root, 'src');
  fs.mkdirSync(isolatedSource);
  const commandBuilderPath = path.join(isolatedSource, 'runner-command.cjs');
  const commandBuilder = fs.readFileSync(path.join(__dirname, '../src/runner-command.cjs'), 'utf8');
  const failedAttachSource = 'using System; public static class StssRunnerJob { public static bool AttachCurrentProcess() { return false; } }';
  const failedAttachPath = path.join(isolatedSource, 'windows-job-guard.cs');
  fs.writeFileSync(failedAttachPath, failedAttachSource);
  fs.writeFileSync(commandBuilderPath, commandBuilder);
  const marker = path.join(root, 'runner-started');
  const runnerPath = path.join(root, 'runner.cjs');
  fs.writeFileSync(runnerPath, `module.exports.run = () => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started');`);
  const { buildRunnerCommand } = require(commandBuilderPath);
  const command = buildRunnerCommand({ executable: process.execPath, runnerPath,
    sessionId: 'job-fail-test', dataDir: root, ticket: 'f'.repeat(64) });
  const match = /^(\S+) -NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)$/.exec(command);
  assert.ok(match, 'expected the generated Windows PowerShell wrapper');
  const result = spawnSync(match[1], ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', match[2]], {
    encoding: 'utf8', windowsHide: true, timeout: 10000
  });
  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /process-tree containment is unavailable/i);
  assert.equal(fs.existsSync(marker), false, 'runner started despite failed job assignment');
});

test('Windows wrapper preserves runner exit status and closes its job on normal completion', async t => {
  if (process.platform !== 'win32') return t.skip('Windows Job Object behavior');
  const { buildRunnerCommand } = require('../src/runner-command.cjs');
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-job-exit-'));
  let grandchildPid = 0;
  const cleanup = path.join(root, 'cleanup');
  const pidPath = path.join(root, 'grandchild-pid');
  const heartbeat = path.join(root, 'heartbeat');
  const ready = path.join(root, 'ready');
  const isProcessAlive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
  };
  t.after(async () => {
    fs.writeFileSync(cleanup, 'stop');
    const deadline = Date.now() + 5000;
    while (grandchildPid && isProcessAlive(grandchildPid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const grandchildSource = `
    const fs = require('node:fs');
    const [ready, heartbeat, cleanup] = process.argv.slice(1);
    fs.writeFileSync(ready, 'ready');
    let count = 0;
    const timer = setInterval(() => {
      if (fs.existsSync(cleanup)) { clearInterval(timer); process.exit(0); }
      fs.writeFileSync(heartbeat, String(++count));
    }, 50);
  `;
  const managerPath = path.join(root, 'manager.cjs');
  fs.writeFileSync(managerPath, `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildSource)}, ${JSON.stringify(ready)}, ${JSON.stringify(heartbeat)}, ${JSON.stringify(cleanup)}], { windowsHide: true, stdio: 'ignore' });
    require('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(child.pid));
    child.unref();
    const poll = setInterval(() => {
      if (require('node:fs').existsSync(${JSON.stringify(ready)})) { clearInterval(poll); process.exit(23); }
    }, 20);
  `);
  const runnerPath = path.join(root, 'runner.cjs');
  fs.writeFileSync(runnerPath, `
    const { spawn } = require('node:child_process');
    module.exports.run = () => {
      const manager = spawn(process.execPath, [${JSON.stringify(managerPath)}], { windowsHide: true, stdio: 'ignore' });
      manager.once('exit', code => { process.exitCode = Number.isInteger(code) ? code : 1; });
    };
  `);
  const command = buildRunnerCommand({ executable: process.execPath, runnerPath,
    sessionId: 'job-normal-exit-test', dataDir: root, ticket: 'a'.repeat(64) });
  const match = /^(\S+) -NoLogo -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)$/.exec(command);
  assert.ok(match, 'expected the generated Windows PowerShell wrapper');
  const result = spawnSync(match[1], ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', match[2]], {
    encoding: 'utf8', windowsHide: true, timeout: 10000
  });
  if (fs.existsSync(pidPath)) grandchildPid = Number(fs.readFileSync(pidPath, 'utf8'));
  assert.equal(result.status, 23, result.stderr);
  assert.ok(fs.existsSync(ready), 'grandchild did not start before the manager exited');
  const deadline = Date.now() + 5000;
  while (isProcessAlive(grandchildPid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(isProcessAlive(grandchildPid), false, 'grandchild remained after normal wrapper completion');
});

test('runner rejects an executable changed after approval without starting it', t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, writeState } = require('../src/state.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-manager-change-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = fs.realpathSync(root);
  const entry = path.join(root, 'manager.cjs');
  const marker = path.join(root, 'marker');
  fs.writeFileSync(entry, `require('node:fs').writeFileSync(${JSON.stringify(marker)},'run')`);
  const manager = { kind: 'node', entry: fingerprint(entry), executable: fingerprint(process.execPath) };
  const state = freshState();
  state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask' };
  state.actionApproval = { digest: 'a'.repeat(64), eventId: 'evt_00000000-0000-0000-0000-000000000000',
    questionPrefix: 'prefix', question: 'question', questionId: 'id', questionCallId: 'q', deniedActionId: 'a',
    expires: Date.now() + 30000, proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: cwd, targetCwd: cwd, ticket: 'a'.repeat(64), argv: ['pnpm', 'install'], manager, approvedAction: { mutability: 'write', hashIntent: false, affectedPaths: [], cwd } };
  attachHandoff(t, 'changed', state.actionApproval);
  writeState('changed', state, root);
  fs.appendFileSync(entry, '\n// changed');
  const result = spawnSync(process.execPath, [path.join(__dirname, '../src/dependency-runner.cjs'), 'changed', root, 'a'.repeat(64)], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /package manager changed/);
  assert.equal(fs.existsSync(marker), false);
});

test('runner claims its writable handoff once without trying to write the private store', t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, writeState } = require('../src/state.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-exit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'manager.cjs');
  fs.writeFileSync(entry, 'process.exitCode = 23;');
  fs.writeFileSync(path.join(root, 'runtime'), 'not a directory');
  const state = freshState();
  state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask' };
  state.actionApproval = { digest: 'a'.repeat(64), eventId: 'evt_00000000-0000-0000-0000-000000000000',
    questionPrefix: 'prefix', question: 'question', questionId: 'id', questionCallId: 'q', deniedActionId: 'a',
    expires: Date.now() + 30000, proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: fs.realpathSync(root), targetCwd: fs.realpathSync(root), ticket: 'b'.repeat(64),
    argv: ['pnpm', 'install'], manager: { kind: 'node', entry: fingerprint(entry), executable: fingerprint(process.execPath) },
    approvedAction: { mutability: 'write', hashIntent: false, affectedPaths: [], cwd: fs.realpathSync(root) } };
  attachHandoff(t, 'exit-test', state.actionApproval);
  writeState('exit-test', state, root);
  const args = [path.join(__dirname, '../src/dependency-runner.cjs'), 'exit-test', root, 'b'.repeat(64)];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(first.status, 23);
  assert.equal(first.stderr, '');
  assert.equal(fs.existsSync(state.actionApproval.handoff.path), false);
  assert.equal(require('../src/state.cjs').readState('exit-test', root).actionApproval.status, 'issued');
  const replay = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.notEqual(replay.status, 0);
  assert.match(replay.stderr, /unavailable|expired/);
});

test('two runner processes can consume the same issued handoff but only one launches the manager', async t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, readState, writeState } = require('../src/state.cjs');
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-handoff-race-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'manager.cjs');
  const marker = path.join(root, 'manager-runs');
  fs.writeFileSync(entry, `require('node:fs').appendFileSync(${JSON.stringify(marker)},'x')`);
  const cwd = fs.realpathSync(root);
  const state = freshState();
  state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask' };
  state.actionApproval = { digest: '9'.repeat(64), eventId: 'evt_00000000-0000-0000-0000-000000000000',
    questionPrefix: 'prefix', question: 'question', questionId: 'id', questionCallId: 'q', deniedActionId: 'a',
    expires: Date.now() + 30000, proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: cwd, targetCwd: cwd,
    ticket: '8'.repeat(64), argv: ['pnpm', 'install'],
    manager: { kind: 'node', entry: fingerprint(entry), executable: fingerprint(process.execPath) },
    approvedAction: { mutability: 'write', hashIntent: false, affectedPaths: [], cwd } };
  attachHandoff(t, 'handoff-race', state.actionApproval);
  writeState('handoff-race', state, root);
  const runner = path.join(__dirname, '../src/dependency-runner.cjs');
  const children = [0, 1].map(() => spawn(process.execPath, [runner, 'handoff-race', root, '8'.repeat(64)], { stdio: ['ignore', 'pipe', 'pipe'] }));
  const results = await Promise.all(children.map(child => new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stderr }));
  })));
  assert.equal(results.filter(result => result.code === 0).length, 1, JSON.stringify(results));
  assert.equal(results.filter(result => result.code !== 0).length, 1, JSON.stringify(results));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x');
  assert.equal(readState('handoff-race', root).actionApproval.status, 'issued');
  assert.equal(fs.existsSync(state.actionApproval.handoff.path), false);
});

test('runner claim waits for a coordinated contract update and rechecks the latest policy', async t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, readState, writeState, withCoordinationLock } = require('../src/state.cjs');
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-policy-race-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'manager.cjs');
  const marker = path.join(root, 'manager-runs');
  fs.writeFileSync(entry, `require('node:fs').writeFileSync(${JSON.stringify(marker)},'ran')`);
  const cwd = fs.realpathSync(root);
  const state = freshState();
  state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask' };
  state.actionApproval = { digest: '6'.repeat(64), eventId: 'evt_00000000-0000-0000-0000-000000000000',
    questionPrefix: 'prefix', question: 'question', questionId: 'id', questionCallId: 'q', deniedActionId: 'a',
    expires: Date.now() + 30000, proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: cwd, targetCwd: cwd,
    ticket: '7'.repeat(64), argv: ['pnpm', 'install'],
    manager: { kind: 'node', entry: fingerprint(entry), executable: fingerprint(process.execPath) },
    approvedAction: { mutability: 'write', hashIntent: false, affectedPaths: [], cwd } };
  attachHandoff(t, 'policy-race', state.actionApproval);
  writeState('policy-race', state, root);
  const runner = path.join(__dirname, '../src/dependency-runner.cjs');
  let child;
  withCoordinationLock('policy-race', root, () => {
    child = spawn(process.execPath, [runner, 'policy-race', root, '7'.repeat(64)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const current = readState('policy-race', root);
    current.contract = { ...current.contract, dependencyPolicy: 'deny' };
    writeState('policy-race', current, root);
  });
  const result = await new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stderr }));
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /unavailable|no longer satisfies current policy/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(readState('policy-race', root).actionApproval.status, 'issued');
});

test('a failed native executable launch consumes the ticket and reports an error', t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, writeState } = require('../src/state.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runner-error-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'invalid.exe');
  fs.writeFileSync(entry, 'not an executable');
  const state = freshState();
  state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask' };
  state.actionApproval = { digest: 'a'.repeat(64), eventId: 'evt_00000000-0000-0000-0000-000000000000',
    questionPrefix: 'prefix', question: 'question', questionId: 'id', questionCallId: 'q', deniedActionId: 'a',
    expires: Date.now() + 30000, proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: fs.realpathSync(root), targetCwd: fs.realpathSync(root), ticket: 'c'.repeat(64),
    argv: ['pnpm', 'install'], manager: { kind: 'native', entry: fingerprint(entry), launchPath: entry },
    approvedAction: { mutability: 'write', hashIntent: false, affectedPaths: [], cwd: fs.realpathSync(root) } };
  attachHandoff(t, 'error-test', state.actionApproval);
  writeState('error-test', state, root);
  const args = [path.join(__dirname, '../src/dependency-runner.cjs'), 'error-test', root, 'c'.repeat(64)];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.notEqual(first.status, 0);
  assert.match(first.stderr, /controlled dependency operation failed/);
  const replay = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.notEqual(replay.status, 0);
  assert.match(replay.stderr, /unavailable|expired/);
});

test('runner rechecks tightened file and hash gates before consuming a ticket', t => {
  const { fingerprint } = require('../src/dependency-manager.cjs');
  const { freshState, readState, writeState } = require('../src/state.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-tightened-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'manager.cjs');
  const marker = path.join(root, 'marker');
  fs.writeFileSync(entry, `require('node:fs').writeFileSync(${JSON.stringify(marker)},'run')`);
  const manager = { kind: 'node', entry: fingerprint(entry), executable: fingerprint(process.execPath) };
  for (const [session, contractChange] of [['files', { allowedPaths: ['src/**'], hashPolicy: 'allow' }], ['hash', { allowedPaths: null, hashPolicy: 'deny' }]]) {
    const state = freshState();
    state.contract = { ...state.contract, mode: 'change', level: 'guard', dependencyPolicy: 'ask', ...contractChange };
    state.actionApproval = { digest: 'a'.repeat(64), eventId: 'evt_00000000-0000-0000-0000-000000000000',
      questionPrefix: 'prefix', question: 'question', questionId: 'id', questionCallId: 'q', deniedActionId: 'a',
      expires: Date.now() + 30000, proposalExpires: Date.now() + 30000, status: 'issued', requestedCwd: fs.realpathSync(root), targetCwd: fs.realpathSync(root), ticket: 'd'.repeat(64),
      argv: ['pnpm', 'install'], manager, approvedAction: { mutability: 'write', hashIntent: true, affectedPaths: [], cwd: fs.realpathSync(root) } };
    attachHandoff(t, session, state.actionApproval);
    writeState(session, state, root);
    const result = spawnSync(process.execPath, [path.join(__dirname, '../src/dependency-runner.cjs'), session, root, 'd'.repeat(64)], { encoding: 'utf8' });
    assert.notEqual(result.status, 0, session);
    assert.equal(readState(session, root).actionApproval.status, 'issued', session);
    assert.equal(fs.existsSync(marker), false, session);
  }
});
