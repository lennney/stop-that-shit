'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { defaultContract } = require('../src/contracts.cjs');
const { handleControlEvent } = require('../src/controller.cjs');
const { sessionKey, statePath } = require('../src/state.cjs');
const { appendJsonl } = require('../src/runtime-storage.cjs');
const { recordAnnotation } = require('../src/runtime-annotations.cjs');
const { contractTransition, recordTransition, recordDecision, readTimeline, readLatest } = require('../src/runtime-audit.cjs');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-history-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const event = { sessionId: 'PRIVATE_SESSION', protocolVersion: 2, lifecycleVersion: 2, host: { family: 'codex' } };
  const key = sessionKey(event.sessionId);
  const scope = { sessionId: event.sessionId };
  let tick = 1;
  const options = { dataDir, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) };
  const contract = { ...defaultContract(), source: 'directive', mode: 'review', level: 'guard' };
  const journal = path.join(dataDir, 'runtime', 'mode-changes', key + '.jsonl');
  const change = (from, to, extra) => recordTransition({ ...event, ...extra }, contractTransition(from, to, options), options);
  const deny = extra => recordDecision({ ...scope, contract, action: { name: 'PRIVATE_TOOL', mutability: 'write' },
    decision: { outcome: 'deny_and_explain', reasonCode: 'MODE_FORBIDS_MUTATION' },
    responseOutcome: 'permission_deny_returned', ...extra }, options);
  const query = (command, extra) => handleControlEvent({ ...event, kind: 'prompt.submit', userMessageId: 'native-input',
    prompt: '$stop-that-shit ' + command, ...extra }, options);
  return { dataDir, key, options, scope, contract, journal, change, deny, query };
}

test('a merged timeline shows legacy changes, watch, labels and the last intervention across tasks', t => {
  const { key, dataDir, options, contract, journal, change, deny, scope } = fixture(t);
  appendJsonl(journal, { schemaVersion: 1, previousMode: 'unconfirmed', nextMode: 'review',
    occurredAt: '2025-12-31T19:00:00-05:00', eventKind: 'prompt.submit', source: 'directive', hostFamily: 'codex' });
  const root = deny();
  recordAnnotation(root.eventId, 'incorrect', options);
  recordAnnotation(root.eventId, 'correct', options);
  const child = { agentId: 'PRIVATE_CHILD' };
  const watch = deny({ agent: child, contract: { ...contract, level: 'watch' },
    decision: { outcome: 'report_and_defer', reasonCode: 'MODE_FORBIDS_MUTATION' }, responseOutcome: 'context_returned' });
  const taskId = '11111111-1111-4111-8111-111111111111';
  change({ ...contract, allowedPaths: ['PRIVATE_OLD'] }, { ...contract, taskId, allowedPaths: ['PRIVATE_NEW'] });
  deny({ responseOutcome: 'none' });
  deny({ sessionId: 'foreign' });
  fs.appendFileSync(journal, '{unfinished');
  fs.appendFileSync(path.join(dataDir, 'runtime', 'annotations.jsonl'), 'bad label\n');
  const timeline = readTimeline({ sessionKey: key }, options);
  assert.deepEqual(readTimeline(scope, options), timeline);
  assert.equal(timeline.damagedRecords, 2);
  assert.deepEqual(timeline.entries.map(e => e.kind), ['contract', 'intervention', 'intervention', 'contract']);
  const [old, first, second, reset] = timeline.entries;
  assert.deepEqual(old.changes.mode, { from: 'unconfirmed', to: 'review' });
  assert.equal(first.event.label, 'correct');
  assert.equal(second.event.eventId, watch.eventId);
  assert.equal(second.agentKey, sessionKey(child.agentId));
  assert.equal(reset.newTask, true);
  assert.deepEqual(reset.changes.files, { from: 1, to: 1 });
  const latest = readLatest(scope, options);
  assert.deepEqual(latest.event, second.event);
  assert.equal(latest.event.decision.hostEffect, 'unobserved');
  assert.doesNotMatch(JSON.stringify([timeline, latest]), /PRIVATE_|11111111-1111|taskId|toolName/);
});

test('history validates the file scope and renders no arbitrary tool fields or private values', t => {
  const { key, dataDir, options, deny, scope, change, contract } = fixture(t);
  const worker = 'PRIVATE_FIRST';
  const agentKey = sessionKey(worker);
  const root = deny();
  const own = deny({ agent: { agentId: worker }, responseOutcome: 'execution_denial_returned' });
  const sibling = deny({ agent: { agentId: 'PRIVATE_SIBLING' } });
  change(contract, { ...contract, mode: 'answer' }, { agent: { agentId: worker } });
  change(contract, { ...contract, mode: 'open' }, { agent: { agentId: 'PRIVATE_SIBLING' } });
  const log = path.join(dataDir, 'runtime', 'children', key, agentKey + '.jsonl');
  appendJsonl(log, sibling);
  appendJsonl(log, { ...own, sessionKey: sessionKey('other') });
  appendJsonl(log, { ...own, agent: { agentKey: '../bad' } });
  appendJsonl(log, root);
  const isolated = { sessionKey: key, agentKey };
  const fromId = readTimeline({ ...scope, agentId: worker }, options);
  assert.deepEqual(readTimeline(isolated, options), fromId);
  assert.equal(fromId.damagedRecords, 4);
  assert.equal(fromId.entries.length, 2);
  assert.equal(fromId.entries[1].changes.mode.to, 'answer');
  assert.equal(readLatest(isolated, options).event.eventId, own.eventId);
  for (const bad of [{}, { agentKey }, { sessionKey: '../bad' }, { ...scope, sessionKey: key },
    { ...scope, agentKey: '' }, { ...scope, agentId: null }, { ...scope, agentId: 'a'.repeat(4097) },
    { ...isolated, agentKey: '../bad' }, { ...isolated, agentId: worker }]) {
    for (const read of [readTimeline, readLatest]) assert.throws(() => read(bad, options), /ID or/);
  }

  appendJsonl(log, { ...own, eventId: 'evt_f00', occurredAt: '02 Jan 2026 00:00:00 GMT (PRIVATE_DATE)',
    action: { toolName: 'PRIVATE_NAME', mutability: 'PRIVATE_TYPE', pathCount: 'PRIVATE_PATH' },
    approval: { questionCallId: 'PRIVATE_TAG' }, agent: { agentKey, input: 'PRIVATE_INPUT' },
    contract: { mode: 'PRIVATE_MODE', level: 'PRIVATE_LEVEL', taskId: 'PRIVATE_TASK' },
    decision: { ...own.decision, policyOutcome: 'PRIVATE_OUTCOME', reasonCode: 'PRIVATE_CODE', hostEffect: 'PRIVATE_EFFECT' } });
  const hidden = JSON.stringify([readTimeline(isolated, options), readLatest(isolated, options)]);
  assert.doesNotMatch(hidden, /PRIVATE_|toolName|taskId|questionCallId/);
  assert.ok(!hidden.includes(root.eventId) && !hidden.includes(sibling.eventId));
});

test('both query commands return distinct delivery markers without saving session state', t => {
  const { query, deny, dataDir, scope, contract, change, options } = fixture(t);
  const { runtimeCommand } = require('../src/control-format.cjs');
  const { acquireSessionLock } = require('../src/state.cjs');
  for (const raw of ['    $stop-that-shit timeline', '$stop-that-shit explain\nlatest',
    '$stop-that-shit timeline more', 'quoted $stop-that-shit explain latest', '$stop-that-shit explain latest\nmore']) {
    assert.equal(runtimeCommand(raw), null);
  }
  assert.equal(runtimeCommand('\r\n   $stop-that-shit:stop-that-shit EXPLAIN\tLATEST\n')?.latest, true);
  const empty = query('explain latest');
  assert.match(empty.text, /no recorded Guard intervention/i);
  assert.match(query('timeline').text, /no contract changes or Guard interventions/i);
  for (const command of ['timeline', 'explain latest']) {
    assert.equal(query(command, { userMessageId: undefined }).kind, 'none');
    assert.equal(query(command, { sourceSessionId: 'unrelated' }).kind, 'none');
  }
  const file = statePath(scope.sessionId, dataDir);
  assert.equal(fs.existsSync(file), false);
  query('change files=PRIVATE_FILE agents=1 -- PRIVATE_BODY');
  const action = { name: 'spawn_agent', id: 'PRIVATE_CALL', mutability: 'delegate' };
  handleControlEvent({ ...scope, protocolVersion: 2, lifecycleVersion: 2, kind: 'action.before', action }, options);
  change({ ...contract, allowedPaths: ['a'] }, { ...contract, allowedPaths: ['b'] });
  const event = deny();
  recordAnnotation(event.eventId, 'incorrect', options);
  const { writeState, readState } = require('../src/state.cjs');
  const state = readState(scope.sessionId, dataDir);
  state.actionApproval = {
    status: 'pending', digest: 'a'.repeat(64), deniedActionId: 'PRIVATE_DENIED', eventId: event.eventId,
    argv: ['npm', 'install'], manager: { kind: 'native', entry: { path: 'PRIVATE_EXECUTABLE' } },
    questionPrefix: 'PRIVATE_QUESTION', expires: Date.now() + 30_000, proposalExpires: Date.now() + 30_000
  };
  writeState(scope.sessionId, state, dataDir);
  assert.equal(readState(scope.sessionId, dataDir).actionApproval.status, 'pending');
  const before = fs.readFileSync(file);
  assert.ok(JSON.parse(before).delegation.reservations['reservation:PRIVATE_CALL']);
  const release = acquireSessionLock(scope.sessionId, dataDir);
  try {
    for (const order of [['timeline', 'explain latest'], ['explain latest', 'timeline']]) {
      const replies = order.map(name => query(name));
      assert.deepEqual(replies.map(r => r.query), order);
      for (const { kind, text, query: name } of replies) {
        assert.equal(kind, 'context');
        assert.ok(text.includes(event.eventId));
        assert.match(text, /incorrect/);
        assert.match(text, /MODE_FORBIDS_MUTATION/);
        assert.match(text, /host effect.*unobserved/i);
        assert.doesNotMatch(text, /PRIVATE_/);
        if (name === 'timeline') assert.match(text, /files: 1 rule\(s\) after edit/);
        else assert.match(text, /review authorizes read-only work/i);
      }
    }
  } finally { release(); }
  assert.deepEqual(fs.readFileSync(file), before);
});

test('a child cannot widen the scope with runtime all, explicit event IDs or malformed identities', t => {
  const { query, deny, dataDir } = fixture(t);
  const child = { agent: { agentId: 'worker' } };
  const own = deny(child);
  const sibling = deny({ agent: { agentId: 'sibling' } });
  const foreign = deny({ sessionId: 'foreign' });
  const parent = deny();
  assert.match(query('runtime all', child).text, /Checked actions: 1\b/);
  assert.match(query('runtime all').text, /Checked actions: 4\b/);
  assert.ok(query('explain latest', child).text.includes(own.eventId));
  const timeline = query('timeline', child).text;
  assert.ok(timeline.includes(own.eventId));
  for (const { eventId } of [sibling, foreign, parent]) {
    assert.ok(!timeline.includes(eventId));
    assert.match(query('explain ' + eventId, child).text, /not found/);
    assert.match(query('label ' + eventId + ' correct', child).text, /not found/);
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'runtime', 'annotations.jsonl')), false);
  for (const name of ['timeline', 'explain latest']) {
    const response = query(name, { agent: { agentId: 'a'.repeat(4097) } });
    assert.equal(response.query, name);
    assert.match(response.text, /unavailable/i);
    assert.doesNotMatch(response.text, /evt_|PRIVATE_/);
  }
});

test('history CLI and controller agree on root and child keys without reading foreign host data', t => {
  const { query, deny, scope, key, dataDir, options } = fixture(t);
  const { timelineText, latestText } = require('../src/control-format.cjs');
  const worker = { agentId: 'PRIVATE_CHILD' };
  const root = deny();
  const child = deny({ agent: worker });
  const emptyHome = path.join(dataDir, 'other');
  const env = { ...process.env, STS_RUNTIME_DATA: dataDir, PLUGIN_DATA: dataDir, DSH_HOME: emptyHome };
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '../scripts/sts.cjs'), ...args],
    { encoding: 'utf8', cwd: dataDir, env });
  const json = (...args) => {
    const out = cli(...args);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /PRIVATE_|taskId|toolName/);
    return JSON.parse(out.stdout);
  };
  for (const [name, format] of [['timeline', timelineText], ['explain latest', latestText]]) {
    const argv = name.split(' ');
    const fromKey = json(...argv, '--session-key', key, '--host', 'pi', '--data-dir', dataDir);
    assert.deepEqual(fromKey, json(...argv, scope.sessionId));
    assert.equal(format(fromKey), query(name).text);
    const view = json(...argv, '--session-key', key, '--agent-key', sessionKey(worker.agentId));
    assert.equal(format(view), query(name, { agent: worker }).text);
    assert.ok(format(view).includes(child.eventId) && !format(view).includes(root.eventId));
    const other = json(...argv, '--session-key', key, '--host', 'dsh');
    assert.match(format(other), /no (recorded Guard intervention|contract changes)/i);
    assert.equal(fs.existsSync(emptyHome), false);
    for (const bad of [[], ['--session-key', '../foreign'], [scope.sessionId, '--session-key', key],
      ['--session-key', key, '--agent-key', '../bad'], ['--session-key', key, '--host', 'pi'],
      ['--session-key', key, '--session-key', key], [scope.sessionId, 'extra']]) {
      const out = cli(...argv, ...bad);
      assert.equal(out.status, 1, out.stdout);
      assert.equal(out.stdout, '');
      assert.doesNotMatch(out.stderr, /PRIVATE_|\.\.\/foreign/);
    }
  }
  assert.equal(readTimeline(scope, options).entries.length, 2);
  assert.match(cli('timeline', '--session-key', 'bad').stderr, /24-character hexadecimal/);
  assert.equal(cli('runtime', '--session-key', key).status, 1);
});

test('the newest thirty include offset timestamps and stable root, child and transition ties', t => {
  const { key, options, deny, dataDir, scope, journal } = fixture(t);
  const file = path.join(dataDir, 'runtime', key + '.jsonl');
  const first = deny();
  for (let i = 0; i < 30; ++i) deny();
  appendJsonl(file, { ...first, eventId: 'evt_f0', occurredAt: '2025-12-31T19:00:40-05:00' });
  const child = { agentId: 'later worker' };
  appendJsonl(path.join(dataDir, 'runtime', 'children', key, sessionKey(child.agentId) + '.jsonl'), {
    ...first, eventId: 'evt_f1', occurredAt: '2026-01-01T08:00:40+08:00', agent: { agentKey: sessionKey(child.agentId) }
  });
  appendJsonl(journal, { schemaVersion: 1, previousMode: 'review', nextMode: 'change',
    occurredAt: '2026-01-01T00:00:40.000Z', eventKind: 'prompt.submit', source: 'host', hostFamily: 'opencode' });
  const timeline = readTimeline(scope, options);
  assert.equal(timeline.entries.length, 30);
  assert.deepEqual(timeline.entries.slice(-3).map(entry => entry.event?.eventId || entry.source), ['evt_f0', 'evt_f1', 'host']);
  assert.equal(readLatest(scope, options).event.eventId, 'evt_f1');
});

test('a damaged transition directory leaves decisions visible with a warning', t => {
  const { query, deny, journal } = fixture(t);
  const event = deny();
  fs.writeFileSync(path.dirname(journal), 'not a directory');
  const { text } = query('timeline');
  assert.match(text, /Damaged records ignored: 1/);
  assert.ok(text.includes(event.eventId));
});

test('latest explains observed and denied actions without repeating the recorded targets', t => {
  const { deny, options, query, scope, contract } = fixture(t);
  const first = deny({ contract: { ...contract, level: 'watch', mode: 'change' },
    decision: { outcome: 'report_and_defer', reasonCode: 'PATH_OUTSIDE_CONTRACT' },
    responseOutcome: 'context_returned' });
  const latest = readLatest(scope, options);
  assert.match(latest.event.decision.why, /outside the allowed file/i);
  const observed = query('explain latest').text;
  assert.ok(observed.includes(first.eventId));
  assert.match(observed, /outside the allowed file/i);
  assert.match(observed, /returned context without denying/i);
  deny({ decision: { outcome: 'require_user_approval', reasonCode: 'DEPENDENCY_NOT_AUTHORIZED' },
    responseOutcome: 'execution_denial_returned' });
  const denied = query('explain latest').text;
  assert.match(denied, /dependency/i);
  assert.match(denied, /pre-execution denial/i);
  assert.doesNotMatch(observed + denied, /PRIVATE_/);
});
