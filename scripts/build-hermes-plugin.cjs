'use strict';

const path = require('node:path');
const { planPlugin } = require('./plugin-plan.cjs');
const { compareDirectory, replaceDirectory } = require('./plugin-files.cjs');

const root = path.resolve(__dirname, '..');
const target = path.join(root, '.hermes-plugin', 'runtime');
// The Python entry, manifest and README are authoritative inputs. Only the
// runtime subdirectory is generated and safe to replace.
const runtime = planPlugin(root, 'hermes').filter(item => item.file.startsWith('runtime/'))
  .map(item => ({ ...item, file: item.file.slice('runtime/'.length) }));

if (process.argv.includes('--check')) {
  const differences = compareDirectory(target, runtime, true);
  if (differences.length) {
    console.error('Hermes runtime bundle is stale; run npm run hermes:build\n' + differences.join('\n'));
    process.exitCode = 1;
  } else console.log('Hermes runtime bundle unchanged and deterministic.');
} else {
  replaceDirectory(target, runtime);
  console.log('Built ' + path.relative(root, target));
}
