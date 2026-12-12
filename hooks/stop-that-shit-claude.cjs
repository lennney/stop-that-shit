#!/usr/bin/env node

'use strict';

const { handleClaudeHook } = require('../src/adapters/claude-hooks.cjs');
const { readHookEvent } = require('../src/hook-input.cjs');

(async () => {
  try {
    const input = await readHookEvent();
    if (input === undefined) return;
    const output = handleClaudeHook(input);
    if (output) {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    }
  } catch (error) {
    const errorName = error && error.name ? error.name : 'HookError';
    process.stderr.write(`Stop That Shit Claude hook failed open: ${errorName}\n`);
  }
})();
