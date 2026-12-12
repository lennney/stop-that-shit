'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const globalV1 = process.argv[2] === '--global-v1';
const suite = globalV1 ? 'test/opencode-smoke.test.cjs' : 'test/opencode-dual-smoke.test.mjs';
const expected = globalV1 ? 1 : 2;
const executables = globalV1 ? ['STS_OPENCODE_V1_BIN'] : ['STS_OPENCODE_V1_BIN', 'STS_OPENCODE_V2_BIN'];
for (const key of executables) {
  try {
    if (!process.env[key] || !fs.statSync(process.env[key]).isFile()) throw new Error('Not a file');
    fs.accessSync(process.env[key], fs.constants.X_OK);
  } catch {
    process.stderr.write(`${key} must name an installed executable; host acceptance cannot be skipped.\n`);
    process.exit(1);
  }
}
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], {
  cwd: path.resolve(__dirname, '..'), encoding: 'utf8', windowsHide: true,
  maxBuffer: 16 * 1024 * 1024
});
process.stdout.write(result.stdout || '');
process.stderr.write(result.stderr || '');
if (result.error) process.stderr.write(`${result.error.message}\n`);
process.exitCode = result.status ?? 1;
// Node considers skipped/todo/empty suites successful. Count each route separately.
const summary = Object.fromEntries(Array.from((result.stdout || '').matchAll(
  /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm
), ([, key, count]) => [key, Number(count)]));
// Node may emit a single passing file-level subtest for an empty test file.
const globalRan = /^ok 1 - installed OpenCode\b/m.test(result.stdout || '');
if ((globalV1 && !globalRan) || summary.tests !== expected || summary.pass !== expected
    || ['fail', 'cancelled', 'skipped', 'todo'].some((key) => summary[key] !== 0)) {
  const required = globalV1 ? 'one passing global V1 test' : 'two passing host tests';
  process.stderr.write(`Host acceptance requires exactly ${required} with no skips, todos, failures, or cancellations.\n`);
  process.exitCode = process.exitCode || 1;
}
