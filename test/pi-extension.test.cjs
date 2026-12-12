'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { registerPiExtension } = require('../src/adapters/pi-extension.cjs');
const { readState } = require('../src/state.cjs');

function workspace(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-pi-extension-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function fakePi() {
  const handlers = new Map();
  const messages = [];
  return {
    handlers,
    messages,
    sendMessage(message, options) { messages.push({ message, options }); },
    on(name, handler) {
      handlers.set(name, handler);
    }
  };
}

function fakeContext(sessionId = 'pi-session', extra = {}) {
  const notifications = [];
  return {
    notifications,
    cwd: '/repo',
    mode: 'tui',
    hasUI: true,
    isIdle: () => true,
    model: { provider: 'openai', id: 'test' },
    sessionManager: { getSessionId: () => sessionId },
    ui: { notify: (message, level) => notifications.push({ message, level }) },
    ...extra
  };
}

function input(text, extra = {}) {
  return { type: 'input', text, source: 'interactive', ...extra };
}

test('Pi switches once per idle native input, with a new identity for an intentional repeat', t => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('native-pi');
  registerPiExtension(pi, { dataDir });
  const state = () => readState('native-pi', dataDir);
  function send(event, context = ctx) {
    pi.handlers.get('input')(event, context);
    return pi.handlers.get('before_agent_start')({}, context)?.message.content;
  }
  const direct = input('/skill:stop-that-shit new review -- inspect');
  assert.match(send(direct), /Started a new task/);
  const first = state().contract.taskId;
  assert.match(send(direct), /already started/);
  assert.equal(state().contract.taskId, first);
  assert.match(send({ ...direct }), /Started a new task/);
  const second = state().contract.taskId;
  assert.notEqual(second, first);
  for (const [event, context] of [
    [input('$stop-that-shit new change', { source: 'extension' }), ctx],
    [input('$stop-that-shit new change', { source: 'unknown' }), ctx],
    [input('$stop-that-shit new change', { streamingBehavior: 'steer' }), ctx],
    [input('$stop-that-shit new change'), { ...ctx, isIdle: () => false }],
    [input('$stop-that-shit new change'), { ...ctx, isIdle: undefined }],
    [input('$stop-that-shit new change'), { ...ctx, mode: 'json' }]
  ]) {
    send(event, context);
    assert.equal(state().contract.taskId, second);
  }
  assert.equal(Object.keys(state().switchReceipts).length, 2);
  assert.match(send(input('$stop-that-shit new change', { source: 'rpc' }), { ...ctx, mode: 'rpc' }), /Started a new task/);
  assert.equal(state().contract.mode, 'change');
  assert.match(send(direct), /already started/);
  assert.equal(state().contract.mode, 'change');
});

test('Pi delivers both scoped queries in submission order without replaying them on later turns', t => {
  const dataDir = workspace(t);
  const pi = fakePi(), ctx = fakeContext('pi-history');
  registerPiExtension(pi, { dataDir });
  const submit = text => pi.handlers.get('input')(input('$stop-that-shit ' + text), ctx);
  const deliver = () => pi.handlers.get('before_agent_start')({}, ctx)?.message.content;
  submit('new review');
  deliver();
  const blocked = pi.handlers.get('tool_call')({
    type: 'tool_call', toolCallId: 'denied', toolName: 'write', input: { path: 'x', content: 'no' }
  }, ctx);
  assert.equal(blocked.block, true);
  const file = require('../src/state.cjs').statePath('pi-history', dataDir);
  const before = fs.readFileSync(file);
  for (const order of [['timeline', 'explain latest'], ['explain latest', 'timeline']]) {
    order.forEach(submit);
    const reply = deliver();
    assert.match(reply, /Stop That Shit timeline/);
    assert.match(reply, /latest Guard intervention/);
    assert.equal(reply.indexOf('Stop That Shit timeline') < reply.indexOf('latest Guard intervention'), order[0] === 'timeline');
    assert.equal(deliver(), undefined);
    assert.deepEqual(fs.readFileSync(file), before);
  }
  submit('timeline');
  submit('status');
  assert.match(deliver(), /Stop That Shit timeline/);
  require('../src/state.cjs').updateSession('pi-history', dataDir, s => {
    s.delegation.unresolved.work = 'uncertain';
  });
  submit('new change');
  submit('explain latest');
  const reply = deliver();
  assert.match(reply, /Could not start a new task/);
  assert.match(reply, /mode=review/);
  assert.match(reply, /latest Guard intervention/);
  assert.ok(reply.indexOf('Could not start a new task') < reply.indexOf('latest Guard intervention'));
  assert.equal(deliver(), undefined);
  submit('timeline');
  submit('new change');
  submit('explain latest');
  submit('answer');
  const mixed = deliver();
  assert.match(mixed, /Stop That Shit timeline[\s\S]+Could not start a new task[\s\S]+latest Guard intervention[\s\S]+mode=answer/);
  assert.doesNotMatch(mixed, /mode=review;/);
});

test('Pi Extension registers the documented tool and session lifecycle surface', () => {
  const pi = fakePi();
  registerPiExtension(pi, { dataDir: '/unused' });
  assert.deepEqual([...pi.handlers.keys()], ['input', 'before_agent_start', 'tool_call', 'tool_result', 'session_shutdown']);
});

test('interactive input arms review, injects context, and blocks a write without terminate', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('review-session');
  registerPiExtension(pi, { dataDir });

  assert.deepEqual(
    pi.handlers.get('input')(input('$stop-that-shit review -- inspect only'), ctx),
    { action: 'continue' }
  );
  const injection = pi.handlers.get('before_agent_start')({ type: 'before_agent_start' }, ctx);
  assert.equal(injection.message.customType, 'stop-that-shit-context');
  assert.equal(injection.message.display, false);
  assert.match(injection.message.content, /mode=review/);

  const blocked = pi.handlers.get('tool_call')({
    type: 'tool_call', toolCallId: 'write-1', toolName: 'write', input: { path: '/repo/out.txt', content: 'x' }
  }, ctx);
  assert.equal(blocked.block, true);
  assert.equal(Object.hasOwn(blocked, 'terminate'), false);
  assert.match(blocked.reason, /MODE_FORBIDS_MUTATION/);
});

test('extension-origin input cannot arm or switch a contract', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('extension-source');
  registerPiExtension(pi, { dataDir });

  const event = input('$stop-that-shit change -- mutate', { source: 'extension' });
  assert.deepEqual(pi.handlers.get('input')(event, ctx), { action: 'continue' });
  assert.equal(readState('extension-source', dataDir).contract.mode, 'unconfirmed');
});

test('invalid Pi instructions are handled visibly without starting a turn and recover after correction', (t) => {
  for (const hasUI of [true, false]) {
    const dataDir = workspace(t);
    const pi = fakePi();
    const ctx = fakeContext(`invalid-${hasUI}`, { hasUI });
    registerPiExtension(pi, { dataDir });
    pi.handlers.get('input')(input('$stop-that-shit change -- implement'), ctx);
    const previous = readState(`invalid-${hasUI}`, dataDir).contract;
    const result = pi.handlers.get('input')(input('$stop-that-shit review hash=alow -- inspect only'), ctx);
    assert.deepEqual(result, { action: 'handled' });
    assert.deepEqual(readState(`invalid-${hasUI}`, dataDir).contract, previous);
    assert.equal(pi.handlers.get('before_agent_start')({}, ctx), undefined);
    assert.match(pi.messages[0].message.content, /INVALID_DIRECTIVE_TOKEN/);
    assert.equal(pi.messages[0].message.display, true);
    assert.equal(pi.messages[0].options.triggerTurn, false);

    assert.deepEqual(pi.handlers.get('input')(input('$stop-that-shit review hash=allow -- inspect only'), ctx), { action: 'continue' });
    assert.match(pi.handlers.get('before_agent_start')({}, ctx).message.content, /mode=review/);
    const tool = { type: 'tool_call', toolCallId: 'write-after-correction', toolName: 'write', input: { path: '/repo/out.txt', content: 'x' } };
    assert.equal(pi.handlers.get('tool_call')(tool, ctx).block, true);
    pi.handlers.get('input')(input('$stop-that-shit change -- apply the requested fix'), ctx);
    assert.equal(pi.handlers.get('tool_call')(tool, ctx), undefined);
  }
});

test('Pi still handles invalid input when error-message delivery fails', (t) => {
  for (const notificationThrows of [false, true]) {
    const pi = fakePi();
    const ctx = fakeContext(`notify-failure-${notificationThrows}`);
    pi.sendMessage = () => { throw new Error('message unavailable'); };
    if (notificationThrows) ctx.ui.notify = () => { throw new Error('UI unavailable'); };
    registerPiExtension(pi, { dataDir: workspace(t) });
    assert.deepEqual(pi.handlers.get('input')(input('$stop-that-shit review hash=alow -- inspect'), ctx), { action: 'handled' });
    assert.equal(pi.handlers.get('before_agent_start')({}, ctx), undefined);
    if (!notificationThrows) assert.match(ctx.notifications[0].message, /INVALID_DIRECTIVE_TOKEN/);
  }
});

test('mid-turn contract switches are handled without changing the active contract', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('streaming-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit review -- inspect'), ctx);

  const result = pi.handlers.get('input')(input('$stop-that-shit change -- fix', {
    streamingBehavior: 'followUp'
  }), ctx);
  assert.deepEqual(result, { action: 'handled' });
  assert.equal(readState('streaming-session', dataDir).contract.mode, 'review');
  assert.match(ctx.notifications[0].message, /not applied mid-turn/);
});

test('ordinary streaming follow-ups continue without changing authority', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('follow-up-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit review -- inspect'), ctx);

  assert.deepEqual(pi.handlers.get('input')(input('Continue reading the next file.', {
    streamingBehavior: 'followUp'
  }), ctx), { action: 'continue' });
  assert.equal(readState('follow-up-session', dataDir).contract.mode, 'review');
});

test('watch-only tool context is appended after the tool result', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('watch-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit watch review -- inspect'), ctx);

  assert.equal(pi.handlers.get('tool_call')({
    type: 'tool_call', toolCallId: 'write-watch', toolName: 'write', input: { path: '/repo/out.txt', content: 'x' }
  }, ctx), undefined);
  const result = pi.handlers.get('tool_result')({
    type: 'tool_result', toolCallId: 'write-watch', toolName: 'write', input: {},
    content: [{ type: 'text', text: 'written' }], isError: false
  }, ctx);
  assert.equal(result.content.length, 2);
  assert.match(result.content[1].text, /WATCH \/ INTENT/);
});

test('watch context follows toolCallId across tool result contexts', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const callContext = fakeContext('watch-call-session');
  const resultContext = fakeContext('watch-result-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit watch review -- inspect'), callContext);

  pi.handlers.get('tool_call')({
    type: 'tool_call', toolCallId: 'shared-tool-id', toolName: 'write', input: { path: '/repo/out.txt', content: 'x' }
  }, callContext);
  const result = pi.handlers.get('tool_result')({
    type: 'tool_result', toolCallId: 'shared-tool-id', toolName: 'write', input: {},
    content: [{ type: 'text', text: 'written' }], isError: false
  }, resultContext);

  assert.equal(result.content.length, 2);
  assert.match(result.content[1].text, /WATCH \/ INTENT/);
});

test('delegation reservation is released on tool_result', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('delegation-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit change agents=1 -- delegate'), ctx);

  const delegation = (toolCallId, task) => ({
    type: 'tool_call',
    toolCallId,
    toolName: 'subagent',
    input: { agent: 'scout', task }
  });
  assert.equal(pi.handlers.get('tool_call')(delegation('subagent-1', 'inspect'), ctx), undefined);
  pi.handlers.get('tool_result')({
    type: 'tool_result', toolCallId: 'subagent-1', toolName: 'subagent', input: {},
    content: [], isError: false, details: { mode: 'single', results: [] }
  }, ctx);

  assert.equal(pi.handlers.get('tool_call')(delegation('subagent-2', 'inspect again'), ctx), undefined);
});

test('Pi session shutdown alone cannot prove custom children stopped', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('shutdown-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit change agents=1 -- delegate'), ctx);
  pi.handlers.get('tool_call')({
    type: 'tool_call', toolCallId: 'subagent-1', toolName: 'subagent',
    input: { agent: 'scout', task: 'inspect', async_launched: true }
  }, ctx);
  pi.handlers.get('session_shutdown')({ type: 'session_shutdown', reason: 'quit' }, ctx);
  const state = readState('shutdown-session', dataDir);
  assert.equal(Object.keys(state.delegation.reservations).length, 1);
  assert.equal(pi.handlers.get('tool_call')({ type: 'tool_call', toolCallId: 'subagent-2', toolName: 'subagent',
    input: { agent: 'scout', task: 'inspect again' } }, ctx).block, true);
});

test('Pi ignores tool_result events without toolCallId without reporting an adapter failure', (t) => {
  const dataDir = workspace(t);
  const pi = fakePi();
  const ctx = fakeContext('malformed-result-session');
  registerPiExtension(pi, { dataDir });
  pi.handlers.get('input')(input('$stop-that-shit change agents=1 -- delegate'), ctx);
  pi.handlers.get('tool_call')({
    type: 'tool_call',
    toolCallId: 'subagent-1',
    toolName: 'subagent',
    input: { agent: 'scout', task: 'inspect' }
  }, ctx);

  assert.doesNotThrow(() => pi.handlers.get('tool_result')({
    type: 'tool_result',
    toolName: 'subagent',
    input: {},
    content: [],
    isError: false
  }, ctx));
  assert.deepEqual(ctx.notifications, []);
  assert.equal(readState('malformed-result-session', dataDir).delegation.reservations['reservation:subagent-1'].pendingCount, 1);
});

test('adapter operational errors fail open while policy denials still block', (t) => {
  const directory = workspace(t);
  const blocker = path.join(directory, 'blocker');
  fs.writeFileSync(blocker, 'not a directory');
  const pi = fakePi();
  const ctx = fakeContext('failure-session');
  registerPiExtension(pi, { dataDir: blocker });

  assert.deepEqual(
    pi.handlers.get('input')(input('$stop-that-shit review -- inspect'), ctx),
    { action: 'continue' }
  );
  assert.equal(pi.handlers.get('tool_call')({
    type: 'tool_call', toolCallId: 'write-1', toolName: 'write', input: { path: '/repo/out.txt', content: 'x' }
  }, ctx), undefined);
  assert.ok(ctx.notifications.length >= 1);
});
