import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Effect, Exit, PubSub, Scope, Stream } from 'effect';
import * as entry from '../opencode/stop-that-shit.mjs';
import { acquireSessionLock, readState, sessionKey, statePath } from '../src/state.cjs';
import { readJsonl } from '../src/runtime-storage.cjs';

async function host(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-opencode-v2-'));
  const scope = Scope.makeUnsafe();
  const hooks = { session: {}, tool: {} };
  const storage = new Map();
  const events = await Effect.runPromise(PubSub.unbounded());
  const sessions = new Map([['root', { id: 'root', location: { directory: '/repo' }, agent: 'build' }]]);
  const messages = new Map([['root', []]]);
  const run = (effect) => Effect.runPromise(Effect.provideService(effect, Scope.Scope, scope));
  const ctx = {
    options: { dataDir }, location: { directory: '/plugin' },
    storage: {
      get: (key) => Effect.sync(() => storage.get(key)),
      set: (key, value) => Effect.sync(() => { storage.set(key, value); }),
      remove: (key) => Effect.sync(() => { storage.delete(key); }),
    },
    session: {
      get: ({ sessionID }) => Effect.sync(() => sessions.get(sessionID)),
      context: ({ sessionID }) => Effect.sync(() => messages.get(sessionID) || []),
      hook: (name, callback) => Effect.sync(() => { hooks.session[name] = callback; }),
    },
    tool: { hook: (name, callback) => Effect.sync(() => { hooks.tool[name] = callback; }) },
    event: { subscribe: () => Stream.fromPubSub(events) },
    agent: { get: () => Effect.succeed({ data: { permissions: [{ action: '*', resource: '*', effect: 'allow' }] } }) },
  };
  t.after(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  assert.equal(typeof entry.default?.effect, 'function');
  await run(entry.default.effect(ctx));
  return { ctx, hooks, run, messages, sessions, storage, dataDir,
    emit: async (event) => { await run(PubSub.publish(events, event)); await run(Effect.sleep('20 millis')); },
  };
}

const write = (id = 'call-write', sessionID = 'root', file = '/repo/a.txt') => ({
  tool: 'write', id, sessionID, agent: 'build', messageID: 'assistant-1', input: { path: file, content: 'hello' },
});
const user = (id, text) => ({ type: 'user', id, text, time: { created: 1 } });

test('V2 ordinary tool results return watch context without rewriting session state', async t => {
  const h = await host(t);
  h.messages.get('root').push(user('u1', '$stop-that-shit watch review'));
  const call = write();
  await h.run(h.hooks.tool['execute.before'](call));
  const file = statePath('root', h.dataDir);
  const before = fs.readFileSync(file, 'utf8');
  const release = acquireSessionLock('root', h.dataDir);
  const result = { ...call, status: 'completed', result: { content: 'written' } };
  try {
    await h.run(h.hooks.tool['execute.after'](result));
    assert.match(result.result.content, /WATCH/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally {
    release();
  }
});

test('V2 rejects review writes as a typed tool error, then permits an explicit change', async (t) => {
  const h = await host(t);
  h.messages.get('root').push(user('msg_001', '$stop-that-shit review'));
  const denied = await h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  assert.equal(denied._tag, 'Failure');
  assert.equal(denied.failure._tag, 'Tool.Error');
  assert.match(denied.failure.message, /MODE_FORBIDS_MUTATION/);
  h.messages.get('root').push(user('msg_002', '$stop-that-shit change'));
  await h.run(h.hooks.tool['execute.before'](write('call-allowed')));
});

test('a reloaded V2 session keeps review authority until a new explicit change', async (t) => {
  const h = await host(t);
  h.messages.get('root').push(user('review', '$stop-that-shit review -- inspect only'));
  const before = (call) => h.run(Effect.result(h.hooks.tool['execute.before'](call)));
  assert.equal((await before(write('initial-write')))._tag, 'Failure');
  const previous = readState('root', h.dataDir).contract;
  await h.run(entry.default.effect(h.ctx));
  h.messages.get('root').push(user('restart', 'Explain the quoted command "$stop-that-shit change" while checking the files.'));
  const denied = await before(write('restart-write'));
  assert.equal(denied._tag, 'Failure');
  assert.match(denied.failure.message, /MODE_FORBIDS_MUTATION/);
  assert.equal((await before({ ...write('restart-read'), tool: 'read', input: { path: '/repo/a.txt' } }))._tag, 'Success');
  assert.deepEqual(readState('root', h.dataDir).contract, previous);
  h.messages.get('root').push(user('change', '$stop-that-shit change -- Write allowed.txt.'));
  assert.equal((await before(write('authorized-write')))._tag, 'Success');
  assert.equal(readState('root', h.dataDir).contract.mode, 'change');
});

test('V2 uses native shell, patch and subagent inputs while preserving file and agent bounds', async (t) => {
  const h = await host(t);
  h.messages.get('root').push(user('msg_001', '$stop-that-shit change files=** agents=1 deps=deny'));
  const before = (tool, input, id = tool) => h.run(Effect.result(h.hooks.tool['execute.before']({ ...write(id), tool, input })));
  assert.equal((await before('shell', { command: 'git status', workdir: '/repo' }))._tag, 'Success');
  assert.match((await before('shell', { command: 'npm install example' })).failure.message, /DEPENDENCY/);
  h.messages.get('root').push(user('msg_002', '$stop-that-shit change files=src/** agents=1 deps=deny'));
  assert.equal((await before('patch', { patchText: '*** Begin Patch\n*** Add File: src/a.txt\n+ok\n*** End Patch' }))._tag, 'Success');
  assert.match((await before('patch', { patchText: '*** Begin Patch\n*** Add File: other.txt\n+no\n*** End Patch' })).failure.message, /PATH/);
  assert.equal((await before('subagent', { agent: 'general', prompt: 'read', description: 'read' }, 'launch-1'))._tag, 'Success');
  assert.match((await before('subagent', { agent: 'general', prompt: 'read', description: 'read' }, 'launch-2')).failure.message, /AGENT/);
});

test('V2 reconciles joined and background subagents without treating shutdown as completion', async (t) => {
  const h = await host(t);
  h.messages.get('root').push(user('msg_001', '$stop-that-shit change agents=1'));
  const call = (id) => ({ ...write(id), tool: 'subagent', input: { agent: 'general', prompt: 'read', description: 'read' } });
  await h.run(h.hooks.tool['execute.before'](call('first')));
  assert.equal(typeof h.hooks.tool['execute.after'], 'function');
  await h.run(h.hooks.tool['execute.after']({ ...call('first'), status: 'completed', result: { output: { sessionID: 'child1', status: 'completed', output: 'done' } } }));
  await h.run(h.hooks.tool['execute.before'](call('second')));
  h.sessions.set('child2', { id: 'child2', parentID: 'root', location: { directory: '/repo' } });
  await h.run(h.hooks.tool['execute.after']({ ...call('second'), status: 'completed', result: { output: { sessionID: 'child2', status: 'running', output: 'running' } } }));
  await h.emit({ type: 'session.idle', data: { sessionID: 'child2' } });
  await h.emit({ type: 'session.execution.succeeded', data: { sessionID: 'child1' } });
  await h.emit({ type: 'session.execution.interrupted', data: { sessionID: 'child2', reason: 'shutdown' } });
  assert.equal((await h.run(Effect.result(h.hooks.tool['execute.before'](call('third')))))._tag, 'Failure');
  await h.emit({ type: 'session.execution.succeeded', data: { sessionID: 'child2' } });
  await h.run(h.hooks.tool['execute.before'](call('third')));
});

test('V2 only accepts delivered root user directives and retains invalid directives across reload', async (t) => {
  const h = await host(t);
  h.messages.get('root').push(user('msg_001', '$stop-that-shit review'));
  const before = (sessionID = 'root') => h.run(Effect.result(h.hooks.tool['execute.before'](write('write', sessionID))));
  assert.equal((await before())._tag, 'Failure');
  if (h.hooks.session.prompt) await h.run(h.hooks.session.prompt({ sessionID: 'root', messageID: 'msg_002', prompt: { text: '$stop-that-shit change' }, delivery: 'queue' }));
  h.messages.get('root').push({ ...user('msg_003', '$stop-that-shit change'), type: 'synthetic' });
  h.sessions.set('child', { id: 'child', parentID: 'root', location: { directory: '/other' } });
  h.messages.set('child', [user('msg_004', '$stop-that-shit change')]);
  assert.equal((await before('child'))._tag, 'Failure');
  h.messages.get('root').push(user('msg_005', '$stop-that-shit change agents=banana'));
  assert.match((await before()).failure.message, /directive rejected/);
  await h.run(entry.default.effect(h.ctx));
  assert.match((await before('child')).failure.message, /directive rejected/);
  h.messages.get('root').push(user('msg_006', '$stop-that-shit change agents=0'));
  assert.equal((await before())._tag, 'Success');
});

test('V2 follows an editable host agent for a new plain root prompt but not a quoted directive', async (t) => {
  const h = await host(t);
  const before = () => h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  h.messages.get('root').push(user('msg_001', '$stop-that-shit review'));
  assert.equal((await before())._tag, 'Failure');
  h.messages.get('root').push(user('msg_002', 'Explain `$stop-that-shit change` to me.'));
  assert.equal((await before())._tag, 'Failure');
  h.messages.get('root').push(user('msg_003', 'Now implement the fix.'));
  assert.equal((await before())._tag, 'Success');
  await h.run(entry.default.effect(h.ctx));
  assert.equal((await before())._tag, 'Success');
  const audit = readJsonl(path.join(h.dataDir, 'runtime', 'mode-changes', `${sessionKey('root')}.jsonl`));
  assert.deepEqual(audit.records.map(r => [r.previousMode, r.nextMode, r.source, r.hostFamily]), [
    ['unconfirmed', 'review', 'directive', 'opencode'],
    ['review', 'change', 'host', 'opencode']
  ]);
});

for (const instruction of ['review only; do not edit anything', '只审查，不要修改任何文件']) {
  test(`V2 preserves explicit read-only intent under an editable host agent: ${instruction}`, async t => {
    const h = await host(t);
    const before = () => h.run(Effect.result(h.hooks.tool['execute.before'](write())));
    h.messages.get('root').push(user('start', '$stop-that-shit change'));
    assert.equal((await before())._tag, 'Success');
    h.messages.get('root').push(user('review', instruction));
    const denied = await before();
    assert.equal(denied._tag, 'Failure');
    assert.match(denied.failure.message, /MODE_FORBIDS_MUTATION/);
    h.messages.get('root').push(user('change', 'Fix the reported defect.'));
    assert.equal((await before())._tag, 'Success');
  });
}

test('V2 delivers audit warnings once to the root without losing a runtime reply or rolling back', async t => {
  const h = await host(t);
  fs.mkdirSync(path.join(h.dataDir, 'runtime'));
  fs.writeFileSync(path.join(h.dataDir, 'runtime', 'mode-changes'), 'not a directory');
  const context = async (sessionID = 'root') => {
    const event = { sessionID, system: [] };
    await h.run(h.hooks.session.context(event));
    return event.system[0].text;
  };
  h.messages.get('root').push(user('review', '$stop-that-shit review'));
  assert.match(await context(), /MODE_AUDIT_UNAVAILABLE/);
  assert.equal(readState('root', h.dataDir).contract.mode, 'review');
  h.messages.get('root').push(user('query', '$stop-that-shit runtime'), user('build', 'Now update the file.'));
  await h.run(h.hooks.tool['execute.before'](write()));
  assert.equal(readState('root', h.dataDir).contract.source, 'host');
  h.sessions.set('child', { id: 'child', parentID: 'root', location: { directory: '/repo' } });
  assert.doesNotMatch(await context('child'), /MODE_AUDIT_UNAVAILABLE|Checked actions:/);
  await h.run(entry.default.effect(h.ctx));
  const reply = await context();
  assert.match(reply, /Checked actions:[\s\S]*MODE_AUDIT_UNAVAILABLE/);
  assert.match(reply, /mode=change/);
  assert.doesNotMatch(await context(), /MODE_AUDIT_UNAVAILABLE|Checked actions:/);
});

test('V2 reports a failed promotion commit and audits only a later successful request', async t => {
  const h = await host(t);
  h.messages.get('root').push(user('review', '$stop-that-shit review'));
  await h.run(h.hooks.session.context({ sessionID: 'root', system: [] }));
  const file = statePath('root', h.dataDir);
  const audit = path.join(h.dataDir, 'runtime', 'mode-changes', `${sessionKey('root')}.jsonl`);
  const previous = fs.readFileSync(file, 'utf8');
  const originalAudit = fs.readFileSync(audit, 'utf8');
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === file) throw Object.assign(new Error('simulated commit failure'), { code: 'EIO' });
    return rename(from, to);
  };
  const event = { sessionID: 'root', system: [] };
  try {
    h.messages.get('root').push(user('build', 'Now update the file.'));
    await h.run(h.hooks.session.context(event));
  } finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(file, 'utf8'), previous);
  assert.equal(fs.readFileSync(audit, 'utf8'), originalAudit);
  assert.match(event.system[0].text, /CONTRACT_UPDATE_FAILED \(EIO\)[\s\S]*mode=review/);
  const denied = await h.run(Effect.result(h.hooks.tool['execute.before'](write('still-blocked'))));
  assert.match(denied.failure.message, /MODE_FORBIDS_MUTATION/);
  h.messages.get('root').push(user('retry', 'Now update the file.'));
  await h.run(h.hooks.tool['execute.before'](write('allowed')));
  assert.deepEqual(readJsonl(audit).records.map(r => r.nextMode), ['review', 'change']);
});

test('V2 follows session permission overrides when inferring editable host mode', async (t) => {
  const h = await host(t);
  const before = () => h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  h.messages.get('root').push(user('msg_001', '$stop-that-shit review'));
  assert.equal((await before())._tag, 'Failure');
  h.sessions.get('root').permissions = [{ action: 'edit', resource: '*', effect: 'deny' }];
  h.messages.get('root').push(user('msg_002', 'Continue checking.'));
  assert.equal((await before())._tag, 'Failure');
  h.ctx.agent.get = () => Effect.succeed({ data: { permissions: [{ action: '*', resource: '*', effect: 'deny' }] } });
  h.sessions.get('root').permissions = [{ action: 'edit', resource: '*', effect: 'allow' }];
  h.messages.get('root').push(user('msg_003', 'Implement the fix.'));
  assert.equal((await before())._tag, 'Success');
});

test('V2 consumes delivered messages in context order when IDs are not monotonic across compaction', async (t) => {
  const h = await host(t);
  const before = () => h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  h.messages.get('root').push(user('msg_003', '$stop-that-shit change'));
  assert.equal((await before())._tag, 'Success');
  h.messages.set('root', [user('msg_002', '$stop-that-shit review')]);
  assert.equal((await before())._tag, 'Failure');
  await h.run(entry.default.effect(h.ctx));
  h.messages.get('root').push(user('msg_003', '$stop-that-shit change'));
  assert.equal((await before())._tag, 'Failure', 'Already delivered directives must not replay after reload');
  h.messages.get('root').push(user('msg_001', '$stop-that-shit change'));
  assert.equal((await before())._tag, 'Success');
});

test('V2 retains the active task even when the host loses its ordinary message checkpoint', async t => {
  const h = await host(t);
  const before = () => h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  const old = user('old', '$stop-that-shit change');
  h.messages.set('root', [old]);
  assert.equal((await before())._tag, 'Success');
  h.messages.set('root', [user('start', '$stop-that-shit new review')]);
  assert.equal((await before())._tag, 'Failure');
  h.storage.clear();
  await h.run(entry.default.effect(h.ctx));
  h.messages.set('root', [old]);
  assert.equal((await before())._tag, 'Failure');
  h.messages.set('root', [user('fresh', old.text)]);
  assert.equal((await before())._tag, 'Success');
});

test('V2 keeps an unrelated root responsive while another root waits for context', async (t) => {
  const h = await host(t);
  h.sessions.set('other', { id: 'other', location: { directory: '/repo' }, agent: 'build' });
  h.messages.set('other', [user('other-1', '$stop-that-shit review')]);
  h.messages.get('root').push(user('root-1', '$stop-that-shit change'));
  let entered, release;
  const started = new Promise((resolve) => { entered = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  h.ctx.session.context = ({ sessionID }) => sessionID === 'root'
    ? Effect.promise(async () => { entered(); await blocked; return h.messages.get('root'); })
    : Effect.succeed(h.messages.get(sessionID));
  const first = h.run(h.hooks.tool['execute.before'](write('slow')));
  await started;
  try {
    const other = await h.run(Effect.result(h.hooks.tool['execute.before'](write('fast', 'other'))).pipe(
      Effect.timeout('1 second'),
    ));
    assert.equal(other._tag, 'Failure');
    assert.match(other.failure.message, /MODE_FORBIDS_MUTATION/);
  } finally {
    release();
    await first;
  }
});

test('V2 refreshes permissions after waiting for another hook in the same root', async (t) => {
  const h = await host(t);
  h.messages.get('root').push(user('u1', '$stop-that-shit review'));
  await h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  let entered, release, secondResolved;
  const started = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const queued = new Promise(resolve => { secondResolved = resolve; });
  let contexts = 0;
  h.ctx.session.get = ({ sessionID }) => Effect.sync(() => {
    if (contexts === 1) secondResolved();
    return structuredClone(h.sessions.get(sessionID));
  });
  h.ctx.session.context = () => Effect.promise(async () => {
    if (++contexts === 1) { const snapshot = [...h.messages.get('root')]; entered(); await blocked; return snapshot; }
    return h.messages.get('root');
  });
  const first = h.run(Effect.result(h.hooks.tool['execute.before'](write('first'))));
  await started;
  const second = h.run(Effect.result(h.hooks.tool['execute.before'](write('second'))));
  // Initial lookup of the second hook happens before it waits on the root.
  await queued;
  h.sessions.get('root').permissions = [{ action: 'edit', resource: '*', effect: 'deny' }];
  h.messages.get('root').push(user('u2', 'Continue reviewing.'));
  release();
  await first;
  assert.equal((await second)._tag, 'Failure');
});

for (const consumer of ['tool', 'child context']) {
  test(`V2 retains a runtime reply when ${consumer} synchronizes root messages first`, async (t) => {
    const h = await host(t);
    h.messages.get('root').push(user('u1', '$stop-that-shit runtime'));
    if (consumer === 'tool') {
      await h.run(h.hooks.tool['execute.before']({ ...write(), tool: 'read' }));
    } else {
      h.sessions.set('child', { id: 'child', parentID: 'root', location: { directory: '/repo' } });
      const child = { sessionID: 'child', system: [] };
      await h.run(h.hooks.session.context(child));
      assert.ok(!JSON.stringify(child.system).includes('Checked actions:'));
    }
    await h.run(entry.default.effect(h.ctx));
    const rootContext = { sessionID: 'root', system: [] };
    await h.run(h.hooks.session.context(rootContext));
    assert.match(JSON.stringify(rootContext.system), /Checked actions:/);
    const next = { sessionID: 'root', system: [] };
    await h.run(h.hooks.session.context(next));
    assert.ok(!JSON.stringify(next.system).includes('Checked actions:'));
  });
}

test('V2 recovers after committing a task but losing the host checkpoint', async t => {
  const h = await host(t);
  const context = async () => {
    const input = { sessionID: 'root', system: [] };
    await h.run(h.hooks.session.context(input));
    return input.system[0].text;
  };
  const original = h.ctx.storage.set;
  let interrupted = true;
  h.ctx.storage.set = (key, value) => interrupted
    ? Effect.die(new Error('host interrupted before recording progress')) : original(key, value);
  const text = '$stop-that-shit new review';
  const messages = h.messages.get('root');
  messages.push(user('first', text));
  await assert.rejects(context(), /interrupted/);
  const previous = readState('root', h.dataDir).contract;
  assert.equal(previous.mode, 'review');
  assert.ok(previous.taskId);
  interrupted = false;
  await h.run(entry.default.effect(h.ctx));
  assert.match(await context(), /already started/);
  assert.deepEqual(readState('root', h.dataDir).contract, previous);
  const notDelivered = '$stop-that-shit new change';
  messages.push({ ...user('s', notDelivered), type: 'synthetic' }, { ...user('u', notDelivered), synthetic: true },
    { ...user('a', notDelivered), sessionID: 'other' }, user('', notDelivered), { ...user('i', notDelivered), ignored: true });
  await context();
  assert.deepEqual(readState('root', h.dataDir).contract, previous);
  messages.push(user('second', text));
  assert.match(await context(), /Started a new task/);
  assert.notEqual(readState('root', h.dataDir).contract.taskId, previous.taskId);
  const journal = path.join(h.dataDir, 'runtime', 'mode-changes', sessionKey('root') + '.jsonl');
  assert.equal(readJsonl(journal).records.filter(r => r.newTask).length, 2);
});

test('V2 preserves a batch in order when a reply persists before its message checkpoint', async t => {
  const h = await host(t);
  const push = (...items) => h.messages.get('root').push(...items);
  const context = async () => {
    const input = { sessionID: 'root', system: [] };
    await h.run(h.hooks.session.context(input));
    return input.system[0].text;
  };
  push(user('review', '$stop-that-shit new review'));
  const denied = await h.run(Effect.result(h.hooks.tool['execute.before'](write())));
  assert.equal(denied.failure._tag, 'Tool.Error');
  await context();
  const timeline = user('timeline', '$stop-that-shit timeline');
  push(timeline, timeline, user('latest', '$stop-that-shit explain latest'));
  const save = h.ctx.storage.set;
  h.ctx.storage.set = (key, value) => key === 'prompts:root'
    ? Effect.die(new Error('checkpoint interrupted')) : save(key, value);
  await assert.rejects(context(), /checkpoint interrupted/);
  h.ctx.storage.set = save;
  await h.run(entry.default.effect(h.ctx));
  const first = await context();
  assert.match(first, /Stop That Shit timeline[\s\S]*latest Guard intervention/);
  assert.equal(first.match(/Stop That Shit timeline/g).length, 1);
  assert.equal(first.match(/latest Guard intervention/g).length, 1);
  push(user('again', '$stop-that-shit explain latest'), user('later', '$stop-that-shit timeline'));
  assert.match(await context(), /latest Guard intervention[\s\S]*Stop That Shit timeline/);
  assert.doesNotMatch(await context(), /latest Guard intervention|Stop That Shit timeline/);
});

test('V2 keeps both prior permissions on refusal until confirmed child completion and an explicit retry', async t => {
  for (const mode of ['review', 'change']) {
    const h = await host(t);
    const to = mode === 'review' ? 'change' : 'review';
    const push = (id, text) => h.messages.get('root').push(user(id, '$stop-that-shit new ' + text));
    const context = async () => {
      const input = { sessionID: 'root', system: [] };
      await h.run(h.hooks.session.context(input));
      return input.system[0].text;
    };
    push('first', mode + ' agents=1');
    const task = { ...write('run'), tool: 'subagent', input: { agent: 'general', prompt: 'inspect', description: 'inspect' } };
    await h.run(h.hooks.tool['execute.before'](task));
    h.sessions.set('child', { id: 'child', parentID: 'root', location: { directory: '/repo' } });
    await h.run(h.hooks.tool['execute.after']({ ...task, status: 'completed',
      result: { output: { sessionID: 'child', status: 'running', output: 'running' } } }));
    const old = readState('root', h.dataDir);
    await h.emit({ type: 'session.idle', data: { sessionID: 'child' } });
    push('refused', to);
    const result = await h.run(Effect.result(h.hooks.tool['execute.before'](write('try'))));
    assert.equal(result._tag, mode === 'review' ? 'Failure' : 'Success');
    assert.deepEqual(readState('root', h.dataDir).contract, old.contract);
    assert.deepEqual(readState('root', h.dataDir).delegation, old.delegation);
    assert.match(await context(), /existing permissions remain in effect/);
    await h.emit({ type: 'session.execution.succeeded', data: { sessionID: 'child' } });
    await h.run(entry.default.effect(h.ctx));
    assert.doesNotMatch(await context(), /existing permissions remain in effect/);
    assert.deepEqual(readState('root', h.dataDir).contract, old.contract);
    push('retry', to);
    assert.match(await context(), /Started a new task/);
    assert.equal(readState('root', h.dataDir).contract.mode, to);
  }
});

test('V2 carries an older pending text and a new switch audit warning through reload', async t => {
  const h = await host(t);
  fs.mkdirSync(path.join(h.dataDir, 'runtime'));
  fs.writeFileSync(path.join(h.dataDir, 'runtime', 'mode-changes'), 'not a directory');
  h.storage.set('reply:root', 'Previously queued text');
  h.messages.get('root').push(user('fresh', '$stop-that-shit new review'));
  await h.run(h.hooks.tool['execute.before']({ ...write(), tool: 'read' }));
  await h.run(entry.default.effect(h.ctx));
  const input = { sessionID: 'root', system: [] };
  await h.run(h.hooks.session.context(input));
  assert.match(input.system[0].text, /Previously queued text[\s\S]*MODE_AUDIT_UNAVAILABLE[\s\S]*mode=review/);
  assert.ok(readState('root', h.dataDir).contract.taskId);
});

for (const failure of ['session read', 'context append']) {
  test('V2 retains queued replies across a failed ' + failure + ' and reload', async t => {
    const h = await host(t);
    const ready = { sessionID: 'root', system: [] };
    const users = h.messages.get('root');
    users.push(user('first', '$stop-that-shit new review'));
    await h.run(h.hooks.session.context(ready));
    const previous = readState('root', h.dataDir).contract;
    users.push(user('summary', '$stop-that-shit timeline'), user('latest', '$stop-that-shit explain latest'));
    const rejected = { sessionID: 'root', system: [] };
    const file = statePath('root', h.dataDir);
    const read = fs.readFileSync;
    if (failure === 'session read') {
      fs.readFileSync = (name, ...args) => {
        if (name === file) throw Object.assign(new Error('session read failed'), { code: 'EIO' });
        return read(name, ...args);
      };
    } else rejected.system.push = () => { throw new Error('context append failed'); };
    try {
      await assert.rejects(h.run(h.hooks.session.context(rejected)), new RegExp(failure + ' failed'));
    } finally {
      fs.readFileSync = read;
    }
    assert.equal(rejected.system.length, 0);
    await h.run(entry.default.effect(h.ctx));
    h.sessions.set('child', { id: 'child', parentID: 'root', location: { directory: '/repo' } });
    const context = async (sessionID = 'root') => {
      const input = { sessionID, system: [] };
      await h.run(h.hooks.session.context(input));
      return input.system[0].text;
    };
    assert.doesNotMatch(await context('child'), /Stop That Shit timeline|no recorded Guard/);
    const recovered = await context();
    assert.match(recovered, /Stop That Shit timeline[\s\S]*no recorded Guard/);
    assert.doesNotMatch(await context(), /Stop That Shit timeline|no recorded Guard/);
    assert.deepEqual(readState('root', h.dataDir).contract, previous);
  });
}
