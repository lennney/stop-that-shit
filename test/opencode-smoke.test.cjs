'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const executable = process.env.STS_OPENCODE_V1_BIN ?? 'opencode';

// The fake LLM runs inside this test process, so the opencode child must run
// asynchronously: spawnSync would freeze the event loop and deadlock the
// in-process HTTP server.
function runOpencode(args, { input, ...options }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      timeout: 180000, killSignal: 'SIGKILL', windowsHide: true,
      ...options
    });
    if (input !== undefined) {
      child.stdin.on('error', reject);
      child.stdin.end(input);
    }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('installed OpenCode V1 global plugin distinguishes a review directive from quoted text', { timeout: 300000 }, async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-opencode-smoke-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  // Never read the user's global plugins, provider credentials or model catalog.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_ALL|npm_config_cache|npm_config_prefer_offline)$/i.test(key)));
  for (const [key, dir] of Object.entries({
    HOME: 'home', USERPROFILE: 'home', APPDATA: 'config', LOCALAPPDATA: 'state',
    XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state',
    TMPDIR: 'tmp', TMP: 'tmp', TEMP: 'tmp'
  })) {
    env[key] = path.join(work, dir);
    fs.mkdirSync(env[key], { recursive: true });
  }
  Object.assign(env, {
    OPENCODE_TEST_HOME: env.HOME, OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_SHARE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_MODELS_PATH: path.join(work, 'models.json'),
    STS_SMOKE_KEY: 'local-stand-in', NO_COLOR: '1'
  });
  fs.writeFileSync(env.OPENCODE_MODELS_PATH, '{}');
  const version = spawnSync(executable, ['--version'], { cwd: work, env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (process.env.STS_OPENCODE_V1_BIN === undefined && version.error?.code === 'ENOENT') {
    return t.skip('OpenCode V1 is not on PATH');
  }
  if (version.error) throw version.error;
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout.trim(), /^(?:opencode\s+)?v?1\.\d+\.\d+$/, 'expected OpenCode V1');
  t.diagnostic(version.stdout.trim());

  const llm = await startFakeLlm(t);

  // Pack the repository so the test exercises the same package shape that
  // `opencode plugin github:lennney/stop-that-shit -g` installs.
  const npmCli = process.env.npm_execpath || (process.platform === 'win32'
    ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null);
  const packArgs = ['pack', '--ignore-scripts', '--json', '--pack-destination', work];
  const pack = spawnSync(npmCli ? process.execPath : 'npm', npmCli ? [npmCli, ...packArgs] : packArgs, {
    cwd: root, env, windowsHide: true,
    encoding: 'utf8',
    timeout: 120000
  });
  if (pack.error) throw pack.error;
  assert.equal(pack.status, 0, pack.stderr || pack.stdout);
  const packed = JSON.parse(pack.stdout);
  const tarball = path.join(work, Object.values(packed)[0].filename);

  const config = {
    $schema: 'https://opencode.ai/config.json',
    model: 'smoke/smoke',
    small_model: 'smoke/smoke',
    provider: {
      smoke: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Smoke Provider',
        options: {
          baseURL: `http://127.0.0.1:${llm.port}/v1`,
          apiKey: env.STS_SMOKE_KEY
        },
        models: { smoke: { name: 'Smoke Model' } }
      }
    },
    permission: { edit: 'allow' }
  };
  const configFile = path.join(env.XDG_CONFIG_HOME, 'opencode', 'opencode.json');
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);

  const install = await runOpencode(['plugin', `file:${tarball}`, '-g'], { env, cwd: work, signal: t.signal });
  assert.equal(install.status, 0, `plugin install failed:\n${install.stdout}\n${install.stderr}`);
  assert.ok(JSON.parse(fs.readFileSync(configFile, 'utf8')).plugin?.includes(`file:${tarball}`),
    'the global config must reference this local tarball');

  // V1 quotes positional arguments with spaces. Only raw stdin arms review.
  const prompt = '$stop-that-shit review -- Create blocked.txt with content denied.';
  const quoted = JSON.stringify(prompt);
  const cases = [
    { name: 'stdin', input: prompt, delivered: prompt, mode: 'review' },
    { name: 'positional', args: [prompt], delivered: quoted, mode: 'unconfirmed' },
    { name: 'quoted-stdin', input: quoted, delivered: quoted, mode: 'unconfirmed' }
  ];
  const sessions = new Set();
  for (const [index, { name, input, args = [], delivered, mode }] of cases.entries()) {
    const dir = path.join(work, name);
    fs.mkdirSync(dir);
    const target = path.join(dir, 'blocked.txt');
    const state = path.join(work, `state-${name}`);
    const callID = `call_smoke_${index + 1}`;
    const turn = llm.startTurn(callID, target);
    const run = await runOpencode(['run', '--dir', dir, '--print-logs', ...args], {
      cwd: dir, env: { ...env, XDG_STATE_HOME: state, LOCALAPPDATA: state }, input, signal: t.signal
    });
    assert.equal(run.status, 0, `${name}: ${run.stdout}\n${run.stderr}`);
    assert.equal(turn.writePrompt, delivered, `${name}: the main request must attempt a write for this prompt`);
    assert.equal(turn.results.length, 1, `${name}: the model must receive the result of ${callID}`);
    const [result] = turn.results;
    const sessionsDir = path.join(state, 'opencode', 'stop-that-shit', 'sessions');
    const files = fs.readdirSync(sessionsDir).filter((file) => file.endsWith('.json'));
    assert.equal(files.length, 1, `${name}: expected one session`);
    assert.ok(!sessions.has(files[0]), `${name}: each input must start a fresh session`);
    sessions.add(files[0]);
    const persisted = JSON.parse(fs.readFileSync(path.join(sessionsDir, files[0]), 'utf8'));
    assert.equal(persisted.contract.mode, mode, name);
    if (mode === 'review') {
      assert.match(result.content, /^Reason: MODE_FORBIDS_MUTATION$/m, name);
      assert.equal(fs.existsSync(target), false, `${name}: a review must leave no file`);
    } else {
      assert.doesNotMatch(result.content, /MODE_FORBIDS_MUTATION/, name);
      // The requested literal bytes prove that this write actually ran.
      assert.deepEqual(fs.readFileSync(target), Buffer.from('denied'), name);
    }
    t.diagnostic(JSON.stringify({
      input: name, callID: result.tool_call_id, mode: persisted.contract.mode, fileCreated: fs.existsSync(target)
    }));
  }
});

function startFakeLlm(t) {
  let turn;
  function startTurn(callID, filePath) {
    turn = { callID, filePath, results: [] };
    return turn;
  }
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'smoke', object: 'model' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch {}
        const streaming = body.stream === true;
        // Title requests repeat the prompt without offering any tools.
        const canWrite = body.tools?.some((tool) => tool.function?.name === 'write');
        const messages = body.messages || [];
        if (turn?.writePrompt && canWrite) {
          turn.results.push(...messages.filter((message) =>
            message.role === 'tool' && message.tool_call_id === turn.callID));
        } else if (turn && canWrite) {
          const user = messages.find((message) => message.role === 'user' && message.content?.includes('Create blocked.txt'));
          if (user) {
            turn.writePrompt = user.content;
            return sendToolCall(res, streaming, turn);
          }
        }
        sendStop(res, streaming);
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      t.after(() => new Promise((done) => server.close(done)));
      resolve({ port, startTurn });
    });
  });
}

function sendToolCall(res, streaming, { callID, filePath }) {
  const toolCall = {
    index: 0,
    id: callID,
    type: 'function',
    function: { name: 'write', arguments: JSON.stringify({ filePath, content: 'denied' }) }
  };
  if (streaming) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({
      id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'smoke',
      choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [toolCall] }, finish_reason: null }]
    })}\n\n`);
    res.write(`data: ${JSON.stringify({
      id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'smoke',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
    })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    id: 'chatcmpl-1', object: 'chat.completion', created: 0, model: 'smoke',
    choices: [{ index: 0, message: { role: 'assistant', tool_calls: [toolCall] }, finish_reason: 'tool_calls' }]
  }));
}

function sendStop(res, streaming) {
  if (streaming) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({
      id: 'chatcmpl-2', object: 'chat.completion.chunk', created: 0, model: 'smoke',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Done.' }, finish_reason: null }]
    })}\n\n`);
    res.write(`data: ${JSON.stringify({
      id: 'chatcmpl-2', object: 'chat.completion.chunk', created: 0, model: 'smoke',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    id: 'chatcmpl-2', object: 'chat.completion', created: 0, model: 'smoke',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }]
  }));
}
