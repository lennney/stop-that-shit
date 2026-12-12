'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// Load one host's adapters with the shared runtime, without installing peers.
function isolate(t, host) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-adapter-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const src = path.resolve(__dirname, '../src');
  fs.copyFileSync(path.join(src, '../package.json'), path.join(cwd, 'package.json'));
  fs.cpSync(src, path.join(cwd, 'src'), {
    recursive: true,
    filter(file) {
      const name = path.basename(file);
      return path.dirname(file) !== path.join(src, 'adapters')
        || name === 'lifecycle-fields.cjs' || name.startsWith(`${host}-`);
    }
  });
  return {
    cwd, options: { dataDir: path.join(cwd, 'data') },
    load: name => require(path.join(cwd, 'src/adapters', `${host}-${name}.cjs`))
  };
}

test('both OpenCode adapters enforce patch moves without another host installed', t => {
  const { cwd, options, load } = isolate(t, 'opencode');
  const { handleOpenCodeMessage, handleOpenCodeTool } = load('hooks');
  const { toV2ActionEvent } = load('v2-hooks');
  const context = { directory: cwd };
  const sessionID = 'root';
  handleOpenCodeMessage({ sessionID }, {
    parts: [{ type: 'text', text: '$stop-that-shit change files=src/** -- move value' }]
  }, context, options);
  const args = { patchText: '*** Update File: src/a.js\n*** Move to: outside.js' };
  const result = handleOpenCodeTool({ sessionID, tool: 'apply_patch', callID: 'move' }, { args }, context, options);
  assert.equal(result.decision.reasonCode, 'PATH_OUTSIDE_CONTRACT');
  const { action } = toV2ActionEvent({ sessionID, messageID: 'm', id: 'move', tool: 'patch', input: args }, context);
  assert.equal(action.name, 'patch');
  assert.deepEqual(action.affectedPaths, ['src/a.js', 'outside.js']);
  assert.deepEqual(action.input, args);

  const target = path.join(cwd, 'src', 'value.txt');
  const write = { filePath: target, content: 'ok\n' };
  const retry = handleOpenCodeTool({ sessionID, tool: 'write', callID: 'retry' }, { args: write }, context, options);
  assert.equal(retry.kind, 'none');
  fs.writeFileSync(write.filePath, write.content);
  assert.equal(fs.readFileSync(target, 'utf8'), 'ok\n');
});

for (const host of ['pi', 'omp']) {
  test(`${host} distinguishes a busy mention from idle authorization without other hosts`, t => {
    const { cwd, options, load } = isolate(t, host);
    const extension = load('extension');
    const register = host === 'pi' ? extension.registerPiExtension : extension.registerOmpExtension;
    const handlers = new Map();
    const ctx = { cwd, isIdle: () => true, sessionManager: {
      getSessionId: () => 'root', getSessionFile: () => null
    } };
    register({
      on: (name, fn) => handlers.set(name, fn),
      registerFlag() {}, registerCommand() {}, sendMessage() {}, events: { on() {} }
    }, options);
    function input(text, busy = false) {
      ctx.isIdle = () => !busy;
      return handlers.get('input')({ source: 'interactive', text, streamingBehavior: busy ? 'followUp' : undefined }, ctx);
    }
    input('/skill:stop-that-shit review -- inspect only');
    assert.match(handlers.get('before_agent_start')({}, ctx).message.content, /mode=review/);
    const quote = 'Explain "/skill:stop-that-shit change -- write value"';
    const busy = input(quote, true);
    assert.deepEqual(busy, host === 'pi' ? { action: 'handled' } : { handled: true });
    input(quote);

    // This test tool writes only after its extension's pre-execution check.
    const target = path.join(cwd, 'value.txt');
    function write(toolCallId) {
      const call = { toolName: 'write', toolCallId, input: { path: target, content: 'ok\n' } };
      const result = handlers.get('tool_call')(call, ctx);
      if (!result?.block) fs.writeFileSync(call.input.path, call.input.content);
      return result;
    }
    assert.match(write('denied').reason, /MODE_FORBIDS_MUTATION/);
    assert.equal(fs.existsSync(target), false);
    input('/skill:stop-that-shit change files=value.txt -- write value');
    assert.equal(write('retry'), undefined);
    assert.equal(fs.readFileSync(target, 'utf8'), 'ok\n');
  });
}
