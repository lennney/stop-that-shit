'use strict';

const path = require('node:path');
const { planPlugin } = require('./plugin-plan.cjs');
const { compareDirectory, replaceDirectory } = require('./plugin-files.cjs');

const root = path.resolve(__dirname, '..');
const target = path.join(root, 'hooks', 'claude-runtime');
const plan = planPlugin(root, 'claude');
if (process.argv.includes('--check')) {
  const differences = compareDirectory(target, plan, true);
  if (differences.length) {
    console.error('Run npm run claude:build\n' + differences.join('\n'));
    process.exitCode = 1;
  } else console.log('PASS Claude Windows runtime');
} else {
  replaceDirectory(target, plan);
}
