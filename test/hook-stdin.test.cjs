'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

// A host can read a command hook's reply before closing its end of the pipe.
// spawnSync(input) always closes that end, so it cannot exercise this case.
async function invoke(file, cwd, input, { close = false, timing = false } = {}) {
  const child = spawn(process.execPath, [path.resolve(__dirname, '..', file)], {
    cwd, windowsHide: true, timeout: 5000,
    env: { ...process.env, STS_HOOK_TIMING: timing ? '1' : '0', PLUGIN_DATA: cwd, CLAUDE_PLUGIN_DATA: cwd, STS_RUNTIME_DATA: cwd }
  });
  const closed = once(child, 'close');
  const stdout = [], stderr = [];
  child.stdout.on('data', part => stdout.push(part));
  child.stderr.on('data', part => stderr.push(part));
  const bytes = Buffer.from(typeof input === 'string' ? input : JSON.stringify(input));
  // A nested object closes in the first chunk. The second ends mid-codepoint.
  const brace = bytes.indexOf('}') + 1;
  const split = bytes.indexOf('文') + 1;
  if (close) {
    child.stdin.end(bytes);
  } else if (brace && split > brace) {
    child.stdin.write(bytes.subarray(0, brace));
    await delay(40);
    child.stdin.write(bytes.subarray(brace, split));
    await delay(40);
    child.stdin.write(bytes.subarray(split));
  } else child.stdin.write(bytes);
  const [code, signal] = await closed;
  assert.equal(signal, null, 'Hook timed out waiting for the host to close stdin');
  assert.equal(code, 0);
  return { out: Buffer.concat(stdout).toString(), err: Buffer.concat(stderr).toString() };
}

for (const file of ['hooks/stop-that-shit.cjs', 'codex-plugin/hooks/stop-that-shit.cjs', 'hooks/stop-that-shit-claude.cjs']) {
  test(file + ' completes a single event with stdin still open (#165)', async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-stdin-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const run = async input => {
      const { out, err } = await invoke(file, cwd, { session_id: 'fixture', cwd, extra: {}, ...input });
      assert.equal(err, '');
      return out && JSON.parse(out).hookSpecificOutput;
    };
    const request = (id, mode) => run({ hook_event_name: 'UserPromptSubmit', turn_id: id, prompt_id: id,
      prompt: '$stop-that-shit ' + mode + ' -- Inspect 文件.' });
    const write = id => run({ hook_event_name: 'PreToolUse', tool_use_id: id, tool_name: 'Write',
      tool_input: { file_path: '文.txt', content: '}' } });
    assert.match((await request('r', 'review')).additionalContext, /mode=review/);
    const denied = await write('denied');
    assert.equal(denied.permissionDecision, 'deny');
    assert.match(denied.permissionDecisionReason, /MODE_FORBIDS_MUTATION/);
    const changed = await request('w', 'change files=文.txt');
    assert.match(changed.additionalContext, /mode=change/);
    assert.match(changed.additionalContext, /files=文\.txt/);
    assert.equal(await write('permitted'), '');
  });
}

test('EOF delivers one reply for a complete event and no decision for empty or malformed input', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-eof-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = input => invoke('hooks/stop-that-shit.cjs', cwd, input, { close: true });
  const event = JSON.stringify({ session_id: 'eof', cwd, hook_event_name: 'UserPromptSubmit',
    prompt: '$stop-that-shit review -- Inspect.' });
  const { out, err } = await run(event + '\r\n');
  assert.equal(err, '');
  assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /mode=review/);
  assert.deepEqual(await run('  \n'), { out: '', err: '' });
  assert.deepEqual(await run('{"input":invalid}'), {
    out: '', err: 'Stop That Shit hook failed open: SyntaxError\n'
  });
});

test('an incomplete JSON event times out without a decision or a hanging hook', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-incomplete-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const result = await invoke('hooks/stop-that-shit.cjs', cwd, '{"input":{}');
  assert.equal(result.out, '');
  assert.match(result.err, /failed open: SyntaxError/);
});

test('opt-in Codex timing reports stages without payload or stdout changes', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-timing-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const { out, err } = await invoke('codex-plugin/hooks/stop-that-shit.cjs', cwd,
    { hook_event_name: 'PreToolUse', session_id: 'private', cwd, tool_name: 'Read',
      tool_input: { file_path: 'secret' } }, { timing: true });
  assert.equal(out, '');
  const lines = err.trim().split(/\r?\n/);
  const pid = lines[0].split(' ')[2];
  assert.match(pid, /^\d+$/);
  assert.deepEqual(lines.map(line => line.replace(/^STS_HOOK_TIMING \d+ /, '')),
    ['entry', 'reading', 'received', 'handled', 'exit'].map(stage => pid + ' ' + stage));
});
