'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { readState, sessionKey, statePath } = require('../src/state.cjs');
const { readJsonl } = require('../src/runtime-storage.cjs');

const root = path.join(__dirname, '..');
const pluginUrl = pathToFileURL(path.join(root, 'opencode', 'stop-that-shit.mjs')).href;

const DEFAULT_AGENTS = [
  { name: 'build', mode: 'primary', builtIn: true, permission: { edit: 'allow', bash: {} }, tools: {}, options: {} },
  { name: 'general', mode: 'all', builtIn: true, permission: { edit: 'allow', bash: {} }, tools: {}, options: {} },
  { name: 'plan', mode: 'primary', builtIn: true, permission: { edit: 'deny', bash: {} }, tools: {}, options: {} },
  { name: 'explore', mode: 'subagent', builtIn: true, permission: { edit: 'deny', bash: {} }, tools: {}, options: {} }
];

test('package exposes the OpenCode plugin entrypoint for GitHub installs', async () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const release = JSON.parse(fs.readFileSync(path.join(root, 'release-files.json'), 'utf8'));
  const [module, packageModule, serverModule] = await Promise.all([
    import(pluginUrl),
    import('stop-that-shit'),
    import('stop-that-shit/server')
  ]);

  assert.equal(packageJson.private, true);
  assert.equal(packageJson.main, './opencode/stop-that-shit.mjs');
  assert.equal(packageJson.exports['./server'], './opencode/stop-that-shit.mjs');
  assert.ok(packageJson.files.includes('opencode/'));
  assert.ok(packageJson.files.includes('src/'));
  assert.ok(release.include.includes('opencode'));
  assert.ok(packageJson.files.includes('server.mjs'));
  assert.ok(release.include.includes('server.mjs'));
  const localDirectoryModule = await import(pathToFileURL(path.join(root, 'server.mjs')).href);
  assert.equal(localDirectoryModule.default, module.default);
  assert.equal(typeof module.StopThatShitPlugin, 'function');
  assert.deepEqual(Object.keys(module), ['StopThatShitPlugin', 'default']);
  assert.equal(module.default.server, module.StopThatShitPlugin);
  assert.equal(typeof module.default.effect, 'function');
  assert.equal(module.default.id, 'stop-that-shit');
  assert.equal(packageModule.default, module.default);
  assert.equal(serverModule.default, module.default);
  assert.equal(packageModule.StopThatShitPlugin, module.StopThatShitPlugin);
  assert.equal(serverModule.StopThatShitPlugin, module.StopThatShitPlugin);
});

test('plugin initialization makes no reentrant OpenCode SDK request', async () => {
  const module = await import(pluginUrl);
  const client = fakeClient('/unused', {}, {});
  const hooks = await module.StopThatShitPlugin({ client, directory: '/repo' });
  assert.equal(typeof hooks['tool.execute.before'], 'function');
  assert.equal(client.calls.sessionGet, 0);
  assert.equal(client.calls.sessionMessage, 0);
  assert.equal(client.calls.sessionPrompt, 0);
  assert.equal(client.calls.appAgents, 0);
});

function workspace(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-opencode-plugin-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function userInfo(sessionID, messageID, extra = {}) {
  return {
    id: messageID,
    sessionID,
    role: 'user',
    agent: 'build',
    model: { providerID: 'openai', modelID: 'test' },
    ...extra
  };
}

function textPart(sessionID, messageID, text, extra = {}) {
  return { id: `${messageID}-part`, sessionID, messageID, type: 'text', text, ...extra };
}

function message(sessionID, messageID, textParts, extraInfo = {}) {
  const parts = (Array.isArray(textParts) ? textParts : [textParts])
    .map((entry) => (typeof entry === 'string' ? textPart(sessionID, messageID, entry) : entry));
  return { info: userInfo(sessionID, messageID, extraInfo), parts };
}

function fakeClient(dataDir, sessions = {}, messages = {}, options = {}) {
  const logs = [];
  const prompts = [];
  const calls = { sessionGet: 0, sessionMessage: 0, sessionPrompt: 0, appAgents: 0 };
  const delay = options.delay || 0;
  const agents = options.agents || DEFAULT_AGENTS;
  return {
    logs,
    prompts,
    calls,
    path: { get: async () => ({ data: { state: dataDir } }) },
    session: {
      get: async ({ path: input }) => {
        calls.sessionGet += 1;
        const info = sessions[input.id];
        if (!info) throw new Error(`missing session ${input.id}`);
        return { data: info };
      },
      message: async ({ path: input }) => {
        calls.sessionMessage += 1;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        const entry = messages[input.messageID];
        if (!entry) throw new Error(`missing message ${input.messageID}`);
        return { data: entry };
      },
      prompt: async ({ body }) => {
        calls.sessionPrompt += 1;
        prompts.push(body);
        return { data: { info: { id: `synthetic-${calls.sessionPrompt}`, role: 'user' }, parts: body.parts } };
      }
    },
    app: {
      log: async (entry) => {
        logs.push(entry);
        return { data: true };
      },
      agents: async () => {
        calls.appAgents += 1;
        if (options.agentsError) throw new Error('agents API unavailable');
        return { data: agents };
      }
    }
  };
}

async function plugin(t, sessions, messages = {}, options = {}) {
  const dataDir = options.dataDir || workspace(t);
  const client = fakeClient(dataDir, sessions, messages, options);
  const module = await import(pluginUrl);
  const hooks = await module.StopThatShitPlugin({ client, directory: '/repo' }, { dataDir });
  return { client, dataDir, hooks };
}

function sendPartEvent(hooks, part) {
  return hooks.event({ event: { type: 'message.part.updated', properties: { part } } });
}

for (const failure of ['fetch', 'session resolution', 'empty parts']) {
  test(`message processing retries after ${failure} without applying successful duplicates`, async (t) => {
    const { hooks, client, dataDir } = await plugin(t, { root: { id: 'root' } }, {
      retry: message('root', 'retry', '$stop-that-shit review -- inspect only')
    });
    const method = failure === 'session resolution' ? 'get' : 'message';
    const original = client.session[method];
    let attempts = 0;
    client.session[method] = async (...args) => {
      if (++attempts === 1) {
        if (failure === 'empty parts') return { data: { info: userInfo('root', 'retry'), parts: [] } };
        throw new Error('temporary SDK failure');
      }
      return original(...args);
    };
    const part = textPart('root', 'retry', '$stop-that-shit review -- inspect only');
    await sendPartEvent(hooks, part);
    assert.notEqual(readState('root', dataDir).contract.mode, 'review');
    await Promise.all([sendPartEvent(hooks, part), sendPartEvent(hooks, part)]);
    assert.equal(readState('root', dataDir).contract.mode, 'review');
    const completedFetches = client.calls.sessionMessage;
    await sendPartEvent(hooks, part);
    assert.equal(attempts, 2);
    assert.equal(client.calls.sessionMessage, completedFetches);
  });
}

for (const failure of ['fetch', 'session resolution', 'empty parts']) {
  test(`an earlier ${failure} retry cannot replace a newer root contract`, async (t) => {
    const { hooks, client, dataDir } = await plugin(t, { root: { id: 'root' } }, {
      older: message('root', 'older', '$stop-that-shit change -- edit'),
      newer: message('root', 'newer', '$stop-that-shit review -- inspect')
    });
    const method = failure === 'session resolution' ? 'get' : 'message';
    const original = client.session[method];
    let attempts = 0;
    client.session[method] = async input => {
      if (++attempts === 1) {
        if (failure === 'empty parts') return { data: { info: userInfo('root', 'older'), parts: [] } };
        throw new Error('temporary SDK failure');
      }
      return original(input);
    };
    const older = textPart('root', 'older', '$stop-that-shit change -- edit');
    await sendPartEvent(hooks, older);
    await sendPartEvent(hooks, textPart('root', 'newer', '$stop-that-shit review -- inspect'));
    assert.equal(readState('root', dataDir).contract.mode, 'review');
    const injections = client.calls.sessionPrompt;
    await sendPartEvent(hooks, older);
    assert.equal(readState('root', dataDir).contract.mode, 'review');
    assert.equal(client.calls.sessionPrompt, injections);
    await assert.rejects(hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID: 'after-retry' },
      { args: { filePath: '/repo/a.txt', content: 'blocked' } }
    ), /MODE_FORBIDS_MUTATION/);
  });
}

for (const text of ['$stop-that-shit change', '$stop-that-shit new change', 'continue']) {
  test('V1 cannot revive a late ' + text + ' after reload but honors a fresh message', async t => {
    const sessions = { root: { id: 'root' } };
    const messages = { newer: message('root', 'newer', '$stop-that-shit new review') };
    const first = await plugin(t, sessions, messages);
    const late = textPart('root', 'older', 'trigger');
    await sendPartEvent(first.hooks, late);
    await sendPartEvent(first.hooks, messages.newer.parts[0]);
    const current = readState('root', first.dataDir).contract;
    messages.older = message('root', 'older', text);
    await sendPartEvent(first.hooks, late);
    assert.equal(first.client.calls.appAgents, 0);
    assert.equal(first.client.prompts.length, 1);
    assert.deepEqual(readState('root', first.dataDir).contract, current);

    const { hooks } = await plugin(t, sessions, messages, { dataDir: first.dataDir });
    await sendPartEvent(hooks, late);
    const write = callID => hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID }, { args: { filePath: '/repo/a.txt', content: 'edit' } }
    );
    await assert.rejects(write('old'), /MODE_FORBIDS_MUTATION/);
    assert.deepEqual(readState('root', first.dataDir).contract, current);
    messages.fresh = message('root', 'fresh', text);
    await sendPartEvent(hooks, messages.fresh.parts[0]);
    await write('fresh');
  });
}

test('V1 retries a late receipt after storage fails without granting the skipped change', async t => {
  const sessions = { root: { id: 'root' } };
  const messages = { newer: message('root', 'newer', '$stop-that-shit new review') };
  const { client, hooks, dataDir } = await plugin(t, sessions, messages);
  const late = textPart('root', 'older', 'trigger');
  await sendPartEvent(hooks, late);
  await sendPartEvent(hooks, messages.newer.parts[0]);
  messages.older = message('root', 'older', '$stop-that-shit change');
  const current = readState('root', dataDir);
  const file = statePath('root', dataDir);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === file) throw Object.assign(new Error('unavailable'), { code: 'EIO' });
    return rename(from, to);
  };
  try {
    await sendPartEvent(hooks, late);
  } finally {
    fs.renameSync = rename;
  }
  assert.deepEqual(readState('root', dataDir), current);
  assert.match(client.prompts.at(-1).parts[0].text, /EIO/);
  await sendPartEvent(hooks, late);
  const reloaded = await plugin(t, sessions, messages, { dataDir });
  await sendPartEvent(reloaded.hooks, late);
  assert.deepEqual(readState('root', dataDir).contract, current.contract);
});

test('V1 preserves a recorded switch when a late delivery has the same ID', async t => {
  const sessions = { root: { id: 'root' } };
  const earlier = message('root', 'earlier', '$stop-that-shit new change');
  const initial = await plugin(t, sessions, { earlier });
  await sendPartEvent(initial.hooks, earlier.parts[0]);
  const messages = { newer: message('root', 'newer', '$stop-that-shit new review') };
  const { hooks, dataDir } = await plugin(t, sessions, messages, { dataDir: initial.dataDir });
  await sendPartEvent(hooks, earlier.parts[0]);
  await sendPartEvent(hooks, messages.newer.parts[0]);
  const current = readState('root', dataDir);
  messages.earlier = earlier;
  await sendPartEvent(hooks, earlier.parts[0]);
  assert.deepEqual(readState('root', dataDir), current);
});

test('a newer input in another root session does not suppress a pending retry', async (t) => {
  const { hooks, client, dataDir } = await plugin(t, { first: { id: 'first' }, second: { id: 'second' } }, {
    retry: message('first', 'retry', '$stop-that-shit change -- edit'),
    other: message('second', 'other', '$stop-that-shit review -- inspect')
  });
  const original = client.session.message;
  let attempts = 0;
  client.session.message = async input => {
    if (++attempts === 1) throw new Error('temporary fetch failure');
    return original(input);
  };
  const retry = textPart('first', 'retry', '$stop-that-shit change -- edit');
  await sendPartEvent(hooks, retry);
  await sendPartEvent(hooks, textPart('second', 'other', '$stop-that-shit review -- inspect'));
  await sendPartEvent(hooks, retry);
  assert.equal(readState('first', dataDir).contract.mode, 'change');
  assert.equal(readState('second', dataDir).contract.mode, 'review');
  await hooks['tool.execute.before'](
    { tool: 'write', sessionID: 'first', callID: 'allowed-after-retry' },
    { args: { filePath: '/repo/a.txt', content: 'allowed' } }
  );
});

test('documented message.part.updated arms a review contract and blocks writes', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-1': message('root', 'msg-1', '$stop-that-shit review -- inspect only')
  };
  const { client, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-1', '$stop-that-shit review -- inspect only'));

  assert.equal(client.calls.sessionMessage, 1);
  assert.equal(client.prompts.length, 1);
  assert.equal(client.prompts[0].noReply, true);
  assert.equal(client.prompts[0].parts[0].synthetic, true);
  assert.match(client.prompts[0].parts[0].text, /mode=review/);

  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'edit', sessionID: 'root', callID: 'edit-1' },
      { args: { filePath: '/repo/src/a.cjs', oldString: 'a', newString: 'b' } }
    ),
    /I\/MODE_FORBIDS_MUTATION/
  );
});

test('OpenCode keeps invalid-input rejection across failed notification, reload, and child calls', async (t) => {
  const sessions = { root: { id: 'root' }, child: { id: 'child', parentID: 'root' } };
  const messages = {
    review: message('root', 'review', '$stop-that-shit review -- inspect'),
    invalid: message('root', 'invalid', '$stop-that-shit change hash=alow -- implement'),
    ordinary: message('root', 'ordinary', 'Continue.'),
    corrected: message('root', 'corrected', '$stop-that-shit off change -- implement')
  };
  const initial = await plugin(t, sessions, messages);
  await sendPartEvent(initial.hooks, messages.review.parts[0]);
  initial.client.session.prompt = async () => { throw new Error('context unavailable'); };
  await sendPartEvent(initial.hooks, messages.invalid.parts[0]);

  const reloaded = await plugin(t, sessions, messages, { dataDir: initial.dataDir });
  await sendPartEvent(reloaded.hooks, messages.ordinary.parts[0]);
  assert.equal(readState('root', initial.dataDir).contract.mode, 'review');
  for (const sessionID of ['root', 'child']) {
    await assert.rejects(reloaded.hooks['tool.execute.before'](
      { tool: 'read', sessionID, callID: `read-${sessionID}` }, { args: { filePath: '/repo/README.md' } }
    ), /INVALID_DIRECTIVE_TOKEN/);
  }
  await sendPartEvent(reloaded.hooks, messages.corrected.parts[0]);
  assert.equal(readState('root', initial.dataDir).directiveError, null);
  await reloaded.hooks['tool.execute.before'](
    { tool: 'edit', sessionID: 'child', callID: 'recovered' }, { args: { filePath: '/repo/a.txt', oldString: 'a', newString: 'b' } }
  );
});

test('multi-part user messages are joined before parsing the contract', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-2': message('root', 'msg-2', ['$stop-that-shit review', 'inspect only'])
  };
  const { hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-2', 'inspect only'));

  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID: 'write-1' },
      { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
    ),
    /MODE_FORBIDS_MUTATION/
  );
});

test('synthetic and ignored parts never arm a contract', async (t) => {
  const sessions = { root: { id: 'root' } };
  const { client, dataDir, hooks } = await plugin(t, sessions, {});

  await sendPartEvent(hooks, textPart('root', 'msg-synthetic', '$stop-that-shit change -- mutate', { synthetic: true }));
  await sendPartEvent(hooks, textPart('root', 'msg-ignored', '$stop-that-shit change -- mutate', { ignored: true }));

  assert.equal(client.calls.sessionMessage, 0);
  assert.equal(client.prompts.length, 0);
  assert.equal(readState('root', dataDir).contract.mode, 'unconfirmed');
});

test('assistant parts never arm a contract', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-assistant': {
      info: {
        id: 'msg-assistant',
        sessionID: 'root',
        role: 'assistant',
        mode: 'build',
        modelID: 'test',
        providerID: 'openai'
      },
      parts: [textPart('root', 'msg-assistant', '$stop-that-shit change -- mutate')]
    }
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-assistant', '$stop-that-shit change -- mutate'));

  assert.equal(readState('root', dataDir).contract.mode, 'unconfirmed');
});

test('child sessions inherit the root contract without gaining authority from child prompts', async (t) => {
  const sessions = {
    root: { id: 'root' },
    child: { id: 'child', parentID: 'root' }
  };
  const messages = {
    'msg-root': message('root', 'msg-root', '$stop-that-shit review agents=1 -- inspect'),
    'msg-child': message('child', 'msg-child', 'Fix every issue you find.')
  };
  const { client, dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-root', '$stop-that-shit review agents=1 -- inspect'));
  await hooks.event({ event: { type: 'session.created', properties: { info: sessions.child } } });
  await sendPartEvent(hooks, textPart('child', 'msg-child', 'Fix every issue you find.'));

  assert.equal(readState('root', dataDir).contract.mode, 'review');
  const childInjection = client.prompts[client.prompts.length - 1];
  assert.match(childInjection.parts[0].text, /mode=review/);

  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'child', callID: 'write-1' },
      { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
    ),
    /MODE_FORBIDS_MUTATION/
  );
});

test('parent and child task launches share one active agent budget', async (t) => {
  const sessions = {
    root: { id: 'root' },
    child: { id: 'child', parentID: 'root' }
  };
  const messages = {
    'msg-root': message('root', 'msg-root', '$stop-that-shit change agents=1 -- implement')
  };
  const { hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-root', '$stop-that-shit change agents=1 -- implement'));
  await hooks['tool.execute.before'](
    { tool: 'task', sessionID: 'root', callID: 'task-1' },
    { args: { prompt: 'inspect', subagent_type: 'explore', async_launched: false } }
  );
  await hooks.event({ event: { type: 'session.created', properties: { info: sessions.child } } });
  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'task', sessionID: 'child', callID: 'task-2' },
      { args: { prompt: 'inspect again', subagent_type: 'explore' } }
    ),
    /AGENT_BUDGET_EXHAUSTED/
  );

  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'task', sessionID: 'child', callID: 'task-continue' },
      { args: { task_id: 'child', prompt: 'continue', subagent_type: 'explore' } }
    ),
    /DELEGATION_LIFECYCLE_UNPROVEN/
  );
});

test('OpenCode task completion releases the delegation reservation', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-delegation': message('root', 'msg-delegation', '$stop-that-shit change agents=1 -- delegate')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-delegation', '$stop-that-shit change agents=1 -- delegate'));
  await hooks['tool.execute.before'](
    { tool: 'task', sessionID: 'root', callID: 'task-1' },
    { args: { prompt: 'inspect', subagent_type: 'explore', async_launched: false } }
  );
  await hooks['tool.execute.after'](
    { tool: 'task', sessionID: 'root', callID: 'task-1', async_launched: false },
    { output: 'done', metadata: { sessionId: 'completed-child' } }
  );

  assert.deepEqual(readState('root', dataDir).delegation.reservations, {});
  await assert.doesNotReject(
    hooks['tool.execute.before'](
      { tool: 'task', sessionID: 'root', callID: 'task-2' },
      { args: { prompt: 'inspect again', subagent_type: 'explore', async_launched: false } }
    )
  );
});

test('OpenCode child idle lifecycle releases an explicitly associated background reservation', async (t) => {
  const sessions = {
    root: { id: 'root' },
    child: { id: 'child', parentID: 'root' }
  };
  const messages = {
    'msg-background': message('root', 'msg-background', '$stop-that-shit change agents=1 -- delegate')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-background', '$stop-that-shit change agents=1 -- delegate'));
  await hooks['tool.execute.before'](
    { tool: 'task', sessionID: 'root', callID: 'task-1' },
    { args: { prompt: 'inspect', subagent_type: 'explore', async_launched: true } }
  );
  await hooks.event({ event: { type: 'session.created', properties: { info: sessions.child } } });
  await hooks['tool.execute.after'](
    { tool: 'task', sessionID: 'root', callID: 'task-1', args: {} },
    { output: 'launched', metadata: { sessionId: 'child', background: true } }
  );
  assert.equal(readState('root', dataDir).delegation.reservations['reservation:task-1'].agentIds[0], 'child');

  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'child' } } });
  assert.deepEqual(readState('root', dataDir).delegation.reservations, {});
});

test('child session deletion preserves root mapping until the child task completes', async (t) => {
  const sessions = {
    root: { id: 'root' },
    child: { id: 'child', parentID: 'root' }
  };
  const messages = {
    'msg-root': message('root', 'msg-root', '$stop-that-shit change agents=1 -- delegate')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-root', '$stop-that-shit change agents=1 -- delegate'));
  await hooks.event({ event: { type: 'session.created', properties: { info: sessions.child } } });
  await hooks['tool.execute.before'](
    { tool: 'task', sessionID: 'child', callID: 'task-child' },
    { args: { prompt: 'inspect', subagent_type: 'explore', async_launched: false } }
  );
  await hooks.event({ event: { type: 'session.deleted', properties: { info: sessions.child } } });
  delete sessions.child;

  await hooks['tool.execute.after'](
    { tool: 'task', sessionID: 'child', callID: 'task-child', async_launched: false },
    { output: 'done', metadata: { sessionId: 'completed-child' } }
  );

  assert.deepEqual(readState('root', dataDir).delegation.reservations, {});
});

test('root session deletion alone does not prove child completion', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-root-end': message('root', 'msg-root-end', '$stop-that-shit change agents=1 -- delegate')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-root-end', '$stop-that-shit change agents=1 -- delegate'));
  await hooks['tool.execute.before'](
    { tool: 'task', sessionID: 'root', callID: 'task-root' },
    { args: { prompt: 'inspect', subagent_type: 'explore' } }
  );
  await hooks.event({ event: { type: 'session.deleted', properties: { info: sessions.root } } });

  assert.equal(readState('root', dataDir).delegation.reservations['reservation:task-root'].pendingCount, 1);
});

test('watch context is appended after the tool without denying execution', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-watch': message('root', 'msg-watch', '$stop-that-shit watch review -- inspect')
  };
  const { hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-watch', '$stop-that-shit watch review -- inspect'));
  await hooks['tool.execute.before'](
    { tool: 'edit', sessionID: 'root', callID: 'edit-watch' },
    { args: { filePath: '/repo/src/a.cjs', oldString: 'a', newString: 'b' } }
  );

  const output = { title: 'src/a.cjs', output: 'Edit applied.', metadata: {} };
  await hooks['tool.execute.after'](
    { tool: 'edit', sessionID: 'root', callID: 'edit-watch', args: {} },
    output
  );
  assert.match(output.output, /WATCH \/ INTENT/);
});

test('tool execution waits for in-flight message processing before deciding', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-slow': message('root', 'msg-slow', '$stop-that-shit review -- inspect only')
  };
  const { hooks } = await plugin(t, sessions, messages, { delay: 40 });

  const eventPromise = sendPartEvent(hooks, textPart('root', 'msg-slow', '$stop-that-shit review -- inspect only'));
  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID: 'write-race' },
      { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
    ),
    /MODE_FORBIDS_MUTATION/
  );
  await eventPromise;
});

test('adapter failures log and fail open while policy denials still throw', async (t) => {
  const directory = workspace(t);
  const blocker = path.join(directory, 'blocker');
  fs.writeFileSync(blocker, 'not a directory');
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-fail': message('root', 'msg-fail', '$stop-that-shit review -- inspect')
  };
  const client = fakeClient(blocker, sessions, messages);
  const module = await import(pluginUrl);
  const hooks = await module.StopThatShitPlugin({ client, directory: '/repo' }, { dataDir: blocker });

  await assert.doesNotReject(sendPartEvent(hooks, textPart('root', 'msg-fail', '$stop-that-shit review -- inspect')));
  await assert.doesNotReject(
    hooks['tool.execute.before'](
      { tool: 'edit', sessionID: 'root', callID: 'edit-fail-open' },
      { args: { filePath: '/repo/src/a.cjs', oldString: 'a', newString: 'b' } }
    )
  );
  assert.ok(client.logs.length >= 1);
});

test('uncertain session ancestry cannot parse a child prompt as user authority', async (t) => {
  const dataDir = workspace(t);
  const messages = {
    'msg-unknown': message('unknown-child', 'msg-unknown', '$stop-that-shit change -- mutate the repository')
  };
  const client = fakeClient(dataDir, {}, messages);
  const module = await import(pluginUrl);
  const hooks = await module.StopThatShitPlugin({ client, directory: '/repo' }, { dataDir });

  await sendPartEvent(hooks, textPart('unknown-child', 'msg-unknown', '$stop-that-shit change -- mutate the repository'));

  assert.equal(readState('unknown-child', dataDir).contract.mode, 'unconfirmed');
  assert.ok(client.logs.length >= 1);
});

test('V1 waits for confirmed root identity before accepting an editable-agent prompt', async t => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    review: message('root', 'review', '$stop-that-shit review'),
    build: message('root', 'build', 'Now update the file.')
  };
  const initial = await plugin(t, sessions, messages);
  await sendPartEvent(initial.hooks, messages.review.parts[0]);
  const { client, dataDir, hooks } = await plugin(t, sessions, messages, { dataDir: initial.dataDir });
  const get = client.session.get;
  for (const response of [
    { error: 'session unavailable' }, { data: { id: 'other' } }, { data: { id: 'root', parentID: 'root' } }
  ]) {
    client.session.get = async () => response;
    await sendPartEvent(hooks, messages.build.parts[0]);
    assert.equal(readState('root', dataDir).contract.mode, 'review');
  }
  client.session.get = get;
  await sendPartEvent(hooks, messages.build.parts[0]);
  assert.equal(readState('root', dataDir).contract.source, 'host');
});

test('V1 rechecks the current contract when another writer tightens it during agent lookup', async t => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    review: message('root', 'review', '$stop-that-shit review'),
    build: message('root', 'build', 'Now update the file.'),
    answer: message('root', 'answer', '$stop-that-shit answer files=src/a.cjs deps=deny')
  };
  const { client, dataDir, hooks } = await plugin(t, sessions, messages);
  const other = await plugin(t, sessions, messages, { dataDir });
  await sendPartEvent(hooks, messages.review.parts[0]);
  client.app.agents = async () => {
    await sendPartEvent(other.hooks, messages.answer.parts[0]);
    return { data: DEFAULT_AGENTS };
  };
  await sendPartEvent(hooks, messages.build.parts[0]);
  assert.match(client.prompts.at(-1).parts[0].text, /mode=answer.*deps=deny.*files=src\/a.cjs/);
  assert.equal(readState('root', dataDir).contract.mode, 'answer');
  const audit = readJsonl(path.join(dataDir, 'runtime', 'mode-changes', `${sessionKey('root')}.jsonl`));
  assert.deepEqual(audit.records.map(r => r.nextMode), ['review', 'answer']);
  await assert.rejects(hooks['tool.execute.before'](
    { tool: 'write', sessionID: 'root', callID: 'blocked' },
    { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
  ), /MODE_FORBIDS_MUTATION/);
});

test('V1 injects a failed audit warning with the committed host mode and keeps file bounds', async t => {
  const messages = {
    review: message('root', 'review', '$stop-that-shit review files=src/** deps=deny agents=1'),
    build: message('root', 'build', 'Now update the file.')
  };
  const { client, dataDir, hooks } = await plugin(t, { root: { id: 'root' } }, messages);
  fs.mkdirSync(path.join(dataDir, 'runtime'));
  fs.writeFileSync(path.join(dataDir, 'runtime', 'mode-changes'), 'not a directory');
  await sendPartEvent(hooks, messages.review.parts[0]);
  const previous = readState('root', dataDir).contract;
  await sendPartEvent(hooks, messages.build.parts[0]);
  assert.deepEqual(readState('root', dataDir).contract, { ...previous, mode: 'change', source: 'host' });
  assert.match(client.prompts.at(-1).parts[0].text, /mode=change[\s\S]*MODE_AUDIT_UNAVAILABLE/);
  const write = file => hooks['tool.execute.before'](
    { tool: 'write', sessionID: 'root', callID: file },
    { args: { filePath: file, content: 'changed' } }
  );
  await assert.rejects(write('/repo/other.cjs'), /PATH/);
  await write('/repo/src/a.cjs');
});

test('an edit-capable agent message advances a review contract to change', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-review': message('root', 'msg-review', '$stop-that-shit review -- inspect only'),
    'msg-build': message('root', 'msg-build', 'Execute the changes we discussed.')
  };
  const { client, dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-review', '$stop-that-shit review -- inspect only'));
  assert.equal(readState('root', dataDir).contract.mode, 'review');

  await sendPartEvent(hooks, textPart('root', 'msg-build', 'Execute the changes we discussed.'));
  const state = readState('root', dataDir).contract;
  assert.equal(state.mode, 'change');
  assert.equal(state.source, 'host');
  assert.equal(state.level, 'guard');

  await assert.doesNotReject(
    hooks['tool.execute.before'](
      { tool: 'edit', sessionID: 'root', callID: 'edit-1' },
      { args: { filePath: '/repo/src/a.cjs', oldString: 'a', newString: 'b' } }
    )
  );

  const injection = client.prompts[client.prompts.length - 1];
  assert.match(injection.parts[0].text, /mode=change/);
  const audit = readJsonl(path.join(dataDir, 'runtime', 'mode-changes', `${sessionKey('root')}.jsonl`));
  assert.deepEqual(audit.records.map(r => [r.previousMode, r.nextMode, r.source, r.hostFamily]), [
    ['unconfirmed', 'review', 'directive', 'opencode'],
    ['review', 'change', 'host', 'opencode']
  ]);
  assert.doesNotMatch(JSON.stringify(audit.records), /Execute the changes|msg-build/);
});

for (const instruction of ['review only; do not edit anything', '只审查，不要修改任何文件']) {
  test(`explicit read-only intent wins over an editable host agent: ${instruction}`, async (t) => {
    const sessions = { root: { id: 'root' } };
    const messages = {
      start: message('root', 'start', '$stop-that-shit change -- implement'),
      review: message('root', 'review', instruction),
      change: message('root', 'change', 'Fix the reported defect.')
    };
    const { dataDir, hooks } = await plugin(t, sessions, messages);
    const edit = () => hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID: 'write-readonly-intent' },
      { args: { filePath: '/repo/a.txt', content: 'changed' } }
    );

    await sendPartEvent(hooks, messages.start.parts[0]);
    await sendPartEvent(hooks, messages.review.parts[0]);
    assert.equal(readState('root', dataDir).contract.mode, 'review');
    await assert.rejects(edit(), /MODE_FORBIDS_MUTATION/);

    await sendPartEvent(hooks, messages.change.parts[0]);
    await assert.doesNotReject(edit());
  });
}

test('explicit directives win over the host agent switch', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-directive': message('root', 'msg-directive', '$stop-that-shit review -- inspect only')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-directive', '$stop-that-shit review -- inspect only'));
  assert.equal(readState('root', dataDir).contract.mode, 'review');

  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID: 'write-1' },
      { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
    ),
    /MODE_FORBIDS_MUTATION/
  );
});

test('a read-only agent message does not advance a review contract', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-review': message('root', 'msg-review', '$stop-that-shit review -- inspect only'),
    'msg-plan': message('root', 'msg-plan', 'Proceed with the next step.', { agent: 'plan' })
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-review', '$stop-that-shit review -- inspect only'));
  await sendPartEvent(hooks, textPart('root', 'msg-plan', 'Proceed with the next step.'));

  assert.equal(readState('root', dataDir).contract.mode, 'review');
});

test('subagent messages do not advance the root contract', async (t) => {
  const sessions = {
    root: { id: 'root' },
    child: { id: 'child', parentID: 'root' }
  };
  const messages = {
    'msg-review': message('root', 'msg-review', '$stop-that-shit review -- inspect only'),
    'msg-child': message('child', 'msg-child', 'Execute the changes now.')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, textPart('root', 'msg-review', '$stop-that-shit review -- inspect only'));
  await hooks.event({ event: { type: 'session.created', properties: { info: sessions.child } } });
  await sendPartEvent(hooks, textPart('child', 'msg-child', 'Execute the changes now.'));

  assert.equal(readState('root', dataDir).contract.mode, 'review');
  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'child', callID: 'write-1' },
      { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
    ),
    /MODE_FORBIDS_MUTATION/
  );
});

test('a status reply preserves review and the next quoted query restores the active context', async t => {
  const messages = {
    review: message('root', 'review', '$stop-that-shit review agents=2 files=src/**'),
    status: message('root', 'status', '$stop-that-shit:stop-that-shit status'),
    quoted: message('root', 'quoted', 'Explain "$stop-that-shit status".')
  };
  const { client, dataDir, hooks } = await plugin(t, { root: { id: 'root' } }, messages);
  await sendPartEvent(hooks, messages.review.parts[0]);
  const previous = readState('root', dataDir).contract;
  const active = client.prompts.at(-1).parts[0].text;
  assert.match(active, /Stop That Shit \(active\): mode=review; agents=0\/2/);
  await sendPartEvent(hooks, messages.status.parts[0]);
  assert.match(client.prompts.at(-1).parts[0].text, /Stop That Shit status\nState: ARMED \/ review/);
  await sendPartEvent(hooks, messages.quoted.parts[0]);
  assert.equal(client.prompts.at(-1).parts[0].text, active);
  assert.deepEqual(readState('root', dataDir).contract, previous);
});

test('a quoted directive mention does not advance the review contract', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-review': message('root', 'msg-review', '$stop-that-shit review -- inspect only'),
    'msg-quoted': message('root', 'msg-quoted', 'Explain "$stop-that-shit off change hash=allow -- example"')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);

  await sendPartEvent(hooks, messages['msg-review'].parts[0]);
  const previous = readState('root', dataDir).contract;
  await sendPartEvent(hooks, messages['msg-quoted'].parts[0]);
  assert.deepEqual(readState('root', dataDir).contract, previous);

  await assert.rejects(
    hooks['tool.execute.before'](
      { tool: 'write', sessionID: 'root', callID: 'write-1' },
      { args: { filePath: '/repo/src/a.cjs', content: 'changed' } }
    ),
    /MODE_FORBIDS_MUTATION/
  );
});

test('a reloaded V1 session keeps review authority until a new explicit change', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    review: message('root', 'review', '$stop-that-shit review -- inspect only'),
    restart: message('root', 'restart', 'Explain the quoted command "$stop-that-shit change" while checking the files.'),
    change: message('root', 'change', '$stop-that-shit change -- Write allowed.txt.')
  };
  const initial = await plugin(t, sessions, messages);
  await sendPartEvent(initial.hooks, messages.review.parts[0]);
  const previous = readState('root', initial.dataDir).contract;
  const reloaded = await plugin(t, sessions, messages, { dataDir: initial.dataDir });
  await sendPartEvent(reloaded.hooks, messages.restart.parts[0]);
  const before = (tool, callID) => reloaded.hooks['tool.execute.before'](
    { tool, sessionID: 'root', callID },
    { args: { filePath: '/repo/a.txt', ...(tool === 'write' ? { content: 'changed' } : {}) } }
  );
  await assert.rejects(before('write', 'restart-write'), /MODE_FORBIDS_MUTATION/);
  await before('read', 'restart-read');
  assert.deepEqual(readState('root', initial.dataDir).contract, previous);
  await sendPartEvent(reloaded.hooks, messages.change.parts[0]);
  await before('write', 'authorized-write');
  assert.equal(readState('root', initial.dataDir).contract.mode, 'change');
});

test('V1 reload cannot reapply an ordinary write directive from the previous task', async t => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    old: message('root', 'old', '$stop-that-shit change'),
    start: message('root', 'start', '$stop-that-shit new review'),
    fresh: message('root', 'fresh', '$stop-that-shit change')
  };
  const { hooks, dataDir } = await plugin(t, sessions, messages);
  await sendPartEvent(hooks, messages.old.parts[0]);
  await sendPartEvent(hooks, messages.start.parts[0]);
  const before = readState('root', dataDir).contract;
  const reloaded = await plugin(t, sessions, messages, { dataDir });
  const write = callID => reloaded.hooks['tool.execute.before'](
    { tool: 'write', sessionID: 'root', callID }, { args: { filePath: '/repo/a.txt', content: 'edited' } }
  );
  await sendPartEvent(reloaded.hooks, messages.old.parts[0]);
  await assert.rejects(write('old-write'), /MODE_FORBIDS_MUTATION/);
  assert.deepEqual(readState('root', dataDir).contract, before);
  await sendPartEvent(reloaded.hooks, messages.fresh.parts[0]);
  await write('new-write');
  assert.equal(readState('root', dataDir).contract.taskId, before.taskId);
});

test('a quoted command cannot arm a fresh OpenCode session', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-quoted': message('root', 'msg-quoted', '"$stop-that-shit change hash=allow -- example"')
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);
  await sendPartEvent(hooks, messages['msg-quoted'].parts[0]);
  const contract = readState('root', dataDir).contract;
  assert.equal(contract.mode, 'unconfirmed');
  assert.equal(contract.level, 'watch');
  assert.equal(contract.hashPolicy, 'deny');
});

test('invalid OpenCode directives report the error and pause tools until corrected', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    start: message('root', 'start', '$stop-that-shit change -- implement'),
    invalid: message('root', 'invalid', '$stop-that-shit review hash=alow -- inspect only'),
    corrected: message('root', 'corrected', '$stop-that-shit review hash=allow -- inspect only'),
    change: message('root', 'change', '$stop-that-shit change -- apply the requested fix')
  };
  const { client, dataDir, hooks } = await plugin(t, sessions, messages);
  const edit = () => hooks['tool.execute.before'](
    { tool: 'edit', sessionID: 'root', callID: 'edit-after-error' },
    { args: { filePath: '/repo/out.txt', oldString: 'a', newString: 'b' } }
  );
  await sendPartEvent(hooks, messages.start.parts[0]);
  await assert.doesNotReject(edit);
  const previous = readState('root', dataDir).contract;
  await sendPartEvent(hooks, messages.invalid.parts[0]);
  assert.deepEqual(readState('root', dataDir).contract, previous);
  assert.match(client.prompts.at(-1).parts[0].text, /INVALID_DIRECTIVE_TOKEN/);
  await assert.rejects(edit, /INVALID_DIRECTIVE_TOKEN/);

  await sendPartEvent(hooks, messages.corrected.parts[0]);
  await assert.rejects(edit, /MODE_FORBIDS_MUTATION/);
  await assert.doesNotReject(hooks['tool.execute.before'](
    { tool: 'read', sessionID: 'root', callID: 'read-after-correction' },
    { args: { filePath: '/repo/out.txt' } }
  ));
  await sendPartEvent(hooks, messages.change.parts[0]);
  await assert.doesNotReject(edit);
});

test('later OpenCode message parts cannot extend the directive header', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-review': message('root', 'msg-review', '$stop-that-shit review -- inspect only'),
    'msg-split': message('root', 'msg-split', ['$stop-that-shit', 'change hash=allow'])
  };
  const { dataDir, hooks } = await plugin(t, sessions, messages);
  await sendPartEvent(hooks, messages['msg-review'].parts[0]);
  const previous = readState('root', dataDir).contract;
  await sendPartEvent(hooks, messages['msg-split'].parts[1]);
  assert.deepEqual(readState('root', dataDir).contract, previous);
});

test('an unreachable agent list fails open and advances the review contract', async (t) => {
  const sessions = { root: { id: 'root' } };
  const messages = {
    'msg-review': message('root', 'msg-review', '$stop-that-shit review -- inspect only'),
    'msg-build': message('root', 'msg-build', 'Execute the changes we discussed.')
  };
  const { client, dataDir, hooks } = await plugin(t, sessions, messages, { agentsError: true });

  await sendPartEvent(hooks, textPart('root', 'msg-review', '$stop-that-shit review -- inspect only'));
  await sendPartEvent(hooks, textPart('root', 'msg-build', 'Execute the changes we discussed.'));

  assert.equal(readState('root', dataDir).contract.mode, 'change');
  assert.ok(client.logs.length >= 1);
});

test('V1 admits identified root user parts, keeps committed switches through reload and delivers repeated queries', async t => {
  const sessions = { root: { id: 'root' }, child: { id: 'child', parentID: 'root' } };
  const start = '$stop-that-shit new review';
  const messages = {
    start: message('root', 'start', start),
    repeat: message('root', 'repeat', start),
    synthetic: message('root', 'synthetic', [textPart('root', 'synthetic', '$stop-that-shit new change', { synthetic: true })]),
    mismatch: message('root', 'not-the-request', '$stop-that-shit new change'),
    wrongPart: message('root', 'wrongPart', [textPart('other', 'foreign', '$stop-that-shit new change')]),
    child: message('child', 'child', '$stop-that-shit new change'),
    history: message('root', 'history', '$stop-that-shit timeline'),
    latest: message('root', 'latest', '$stop-that-shit explain latest'),
    again: message('root', 'again', '$stop-that-shit explain latest')
  };
  const first = await plugin(t, sessions, messages);
  const state = () => readState('root', first.dataDir);
  first.client.session.prompt = async () => { throw new Error('lost after commit'); };
  await sendPartEvent(first.hooks, messages.start.parts[0]);
  const initial = state().contract;
  assert.equal(initial.mode, 'review');
  assert.ok(initial.taskId);
  const { hooks, client } = await plugin(t, sessions, messages, { dataDir: first.dataDir });
  for (const id of ['start', 'synthetic', 'mismatch', 'wrongPart', 'child']) {
    await sendPartEvent(hooks, textPart(id === 'child' ? 'child' : 'root', id, 'trigger'));
    assert.deepEqual(state().contract, initial);
  }
  await sendPartEvent(hooks, messages.repeat.parts[0]);
  assert.notEqual(state().contract.taskId, initial.taskId);
  await assert.rejects(hooks['tool.execute.before']({ sessionID: 'root', callID: 'edit', tool: 'write' },
    { args: { filePath: '/repo/a.txt', content: 'no' } }), /MODE_FORBIDS_MUTATION/);
  const before = client.prompts.length;
  await Promise.all(['history', 'latest', 'latest', 'again'].map(id => sendPartEvent(hooks, messages[id].parts[0])));
  const delivered = client.prompts.slice(before).map(body => body.parts[0].text);
  assert.equal(delivered.length, 3);
  assert.match(delivered[0], /Stop That Shit timeline/);
  assert.match(delivered[1], /latest Guard intervention/);
  assert.equal(delivered[1], delivered[2]);
  const journal = path.join(first.dataDir, 'runtime', 'mode-changes', sessionKey('root') + '.jsonl');
  assert.equal(readJsonl(journal).records.filter(row => row.newTask).length, 2);
});

test('V1 keeps the prior writable or read-only authority when a root switch is refused', async t => {
  for (const mode of ['review', 'change']) {
    const to = mode === 'review' ? 'change' : 'review';
    const sessions = { root: { id: 'root' }, child: { id: 'child', parentID: 'root' } };
    const messages = {
      first: message('root', 'first', '$stop-that-shit new ' + mode + ' agents=1'),
      rejected: message('root', 'rejected', '$stop-that-shit new ' + to),
      retry: message('root', 'retry', '$stop-that-shit new ' + to)
    };
    const { hooks, dataDir, client } = await plugin(t, sessions, messages);
    await sendPartEvent(hooks, messages.first.parts[0]);
    const task = { tool: 'task', sessionID: 'root', callID: 'run' };
    await hooks['tool.execute.before'](task, { args: { prompt: 'inspect', subagent_type: 'explore' } });
    await hooks['tool.execute.after'](task, { output: 'running', metadata: { sessionId: 'child', background: true } });
    const previous = readState('root', dataDir);
    await sendPartEvent(hooks, messages.rejected.parts[0]);
    assert.match(client.prompts.at(-1).parts[0].text, /existing permissions remain in effect/);
    assert.equal(client.calls.appAgents, 0);
    assert.deepEqual(readState('root', dataDir).contract, previous.contract);
    assert.deepEqual(readState('root', dataDir).delegation, previous.delegation);
    const write = hooks['tool.execute.before']({ sessionID: 'root', callID: 'edit', tool: 'write' },
      { args: { filePath: '/repo/a.txt', content: 'test' } });
    if (mode === 'review') await assert.rejects(write, /MODE_FORBIDS_MUTATION/);
    else await write;
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'child' } } });
    const next = await plugin(t, sessions, messages, { dataDir });
    await sendPartEvent(next.hooks, messages.rejected.parts[0]);
    assert.deepEqual(readState('root', dataDir).contract, previous.contract);
    await sendPartEvent(next.hooks, messages.retry.parts[0]);
    assert.equal(readState('root', dataDir).contract.mode, to);
  }
});

test('V1 reports a committed task switch even when its audit cannot be written', async t => {
  const messages = { switch: message('root', 'switch', '$stop-that-shit new review') };
  const { hooks, dataDir, client } = await plugin(t, { root: { id: 'root' } }, messages);
  fs.mkdirSync(path.join(dataDir, 'runtime'));
  fs.writeFileSync(path.join(dataDir, 'runtime', 'mode-changes'), 'not a directory');
  await sendPartEvent(hooks, messages.switch.parts[0]);
  assert.match(client.prompts[0].parts[0].text, /mode=review[\s\S]*MODE_AUDIT_UNAVAILABLE/);
  assert.ok(readState('root', dataDir).contract.taskId);
});

for (const followUp of ['explain latest', 'new review']) {
  test('V1 retries a failed timeline before ' + followUp + ' without reapplying user input', async t => {
    const messages = {
      timeline: message('root', 'timeline', '$stop-that-shit timeline'),
      next: message('root', 'next', '$stop-that-shit ' + followUp)
    };
    const { hooks, client, dataDir } = await plugin(t, { root: { id: 'root' } }, messages);
    const original = client.session.prompt;
    let attempts = 0;
    client.session.prompt = async input => {
      if (++attempts === 1) return { error: { message: 'injection unavailable' } };
      return original(input);
    };
    const send = key => sendPartEvent(hooks, messages[key].parts[0]);
    await send('timeline');
    assert.equal(client.prompts.length, 0);
    await send('next');
    const current = readState('root', dataDir).contract;
    await Promise.all([send('timeline'), send('timeline'), send('next')]);
    const text = client.prompts.map(p => p.parts[0].text).join('\n');
    assert.equal(text.match(/Stop That Shit timeline/g)?.length, 1);
    const later = followUp === 'new review' ? 'Started a new task.' : 'no recorded Guard intervention';
    assert.ok(text.indexOf('Stop That Shit timeline') < text.indexOf(later), text);
    assert.equal(text.split(later).length, 2);
    assert.match(text, /No contract changes or Guard interventions recorded/);
    assert.deepEqual(readState('root', dataDir).contract, current);
    if (followUp === 'new review') {
      assert.equal(current.mode, 'review');
      const journal = path.join(dataDir, 'runtime', 'mode-changes', sessionKey('root') + '.jsonl');
      assert.equal(readJsonl(journal).records.length, 1);
    }
  });
}

test('V1 can recover an unfetched query after newer input without reopening earlier write authority', async t => {
  const requests = {};
  const { client, hooks, dataDir } = await plugin(t, { root: { id: 'root' } }, requests);
  const send = id => sendPartEvent(hooks, textPart('root', id, 'trigger'));
  await send('missing');
  await send('older');
  requests.newer = message('root', 'newer', '$stop-that-shit new review');
  await send('newer');
  const current = readState('root', dataDir).contract;
  requests.missing = message('root', 'missing', '$stop-that-shit timeline');
  requests.older = message('root', 'older', '$stop-that-shit new change');
  await send('missing');
  await send('older');
  assert.match(client.prompts.at(-1).parts[0].text, /Stop That Shit timeline/);
  assert.deepEqual(readState('root', dataDir).contract, current);
});

test('V1 keeps pending history isolated from other roots and children', async t => {
  const sessions = { root: { id: 'root' }, child: { id: 'child', parentID: 'root' }, other: { id: 'other' } };
  const messages = {
    timeline: message('root', 'timeline', '$stop-that-shit timeline'),
    latest: message('root', 'latest', '$stop-that-shit explain latest'),
    child: message('child', 'child', 'child work'),
    other: message('other', 'other', '$stop-that-shit new review')
  };
  const { hooks, client } = await plugin(t, sessions, messages);
  const original = client.session.prompt;
  let remaining = 2;
  client.session.prompt = async input => {
    if (remaining-- > 0) throw new Error('temporary delivery failure');
    return original(input);
  };
  const send = id => sendPartEvent(hooks, messages[id].parts[0]);
  await send('timeline');
  await send('latest');
  await send('child');
  await send('other');
  assert.doesNotMatch(JSON.stringify(client.prompts), /Stop That Shit timeline|no recorded Guard/);
  await Promise.all([send('timeline'), send('latest')]);
  const delivered = client.prompts.map(p => p.parts[0].text).join('\n');
  assert.match(delivered, /Stop That Shit timeline[\s\S]*no recorded Guard/);
  assert.equal(delivered.match(/Stop That Shit timeline/g).length, 1);
  assert.equal(delivered.match(/no recorded Guard/g).length, 1);
});

for (const next of ['start', 'query', 'review']) {
  test('V1 delivers a pending task notice with the current mode on ' + next, async t => {
    const messages = {
      start: message('root', 'start', '$stop-that-shit new change'),
      query: message('root', 'query', '$stop-that-shit timeline'),
      review: message('root', 'review', '$stop-that-shit new review')
    };
    const { client, hooks, dataDir } = await plugin(t, { root: { id: 'root' } }, messages);
    const prompt = client.session.prompt;
    client.session.prompt = async () => { throw new Error('temporary delivery failure'); };
    const send = id => sendPartEvent(hooks, messages[id].parts[0]);
    await send('start');
    const initial = readState('root', dataDir).contract;
    client.session.prompt = prompt;
    await send(next);
    await send('start');
    assert.equal(client.prompts.length, 1);
    const text = client.prompts[0].parts[0].text;
    assert.match(text, /Started a new task/);
    if (next === 'review') {
      assert.match(text, /mode=review/);
      assert.doesNotMatch(text, /mode=change/);
    } else {
      assert.match(text, /mode=change/);
      assert.deepEqual(readState('root', dataDir).contract, initial);
    }
  });
}
