#!/usr/bin/env node

const { handleHook } = require('../src/hook-policy.cjs');
const { readHookEvent } = require('../src/hook-input.cjs');

(async () => {
  try {
    const input = await readHookEvent();
    if (input === undefined) return;
    const output = handleHook(input);
    if (output) {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    }
  } catch (error) {
    const errorName = error && error.name ? error.name : 'HookError';
    process.stderr.write(`Stop That Shit hook failed open: ${errorName}\n`);
  }
})();
