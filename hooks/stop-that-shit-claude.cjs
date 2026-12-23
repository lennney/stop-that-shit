#!/usr/bin/env node

'use strict';

// Keep the shell-compatible command and the host's installed plugin identity.
function runtime() {
  if (process.platform === 'win32') {
    try {
      const bundle = require('./claude-runtime/runtime.cjs');
      if (bundle?.version === require('../package.json').version &&
          typeof bundle.handleClaudeHook === 'function' && typeof bundle.readHookEvent === 'function') {
        return bundle;
      }
    } catch {
      // An incomplete update can leave a missing or truncated bundle. Only
      // fall back during loading, before touching stdin or session state.
    }
  }
  return {
    handleClaudeHook: require('../src/adapters/claude-hooks.cjs').handleClaudeHook,
    readHookEvent: require('../src/hook-input.cjs').readHookEvent
  };
}

const { handleClaudeHook, readHookEvent } = runtime();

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
