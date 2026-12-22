#!/usr/bin/env node

// Opt-in timestamps only. Never log prompts, paths or tool arguments.
const timing = process.env.STS_HOOK_TIMING === '1';
function mark(stage) {
  if (timing) process.stderr.write(`STS_HOOK_TIMING ${Date.now()} ${process.pid} ${stage}\n`);
}
if (timing) {
  mark('entry');
  process.once('exit', () => mark('exit'));
}

const { handleHook } = require('../src/hook-policy.cjs');
const { readHookEvent } = require('../src/hook-input.cjs');

(async () => {
  try {
    mark('reading');
    const input = await readHookEvent();
    mark('received');
    if (input === undefined) return;
    const output = handleHook(input);
    mark('handled');
    if (output) {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    }
  } catch (error) {
    const errorName = error && error.name ? error.name : 'HookError';
    process.stderr.write(`Stop That Shit hook failed open: ${errorName}\n`);
  }
})();
