'use strict';

const path = require('node:path');
const { planPlugin } = require('./plugin-plan.cjs');
const { compareDirectory, replaceDirectory } = require('./plugin-files.cjs');

const root = path.resolve(__dirname, '..');
const target = path.join(root, 'codex-plugin');
const plan = planPlugin(root, 'codex');
if (process.argv.includes('--check')) {
  const differences = compareDirectory(target, plan, true);
  if (differences.length) {
    console.error('Codex plugin bundle is out of sync; run npm run codex:build\n' + differences.join('\n'));
    process.exitCode = 1;
  } else console.log(`PASS Codex plugin bundle (${plan.length} files)`);
} else {
  replaceDirectory(target, plan);
  console.log(`Built Codex plugin bundle (${plan.length} files)`);
}
