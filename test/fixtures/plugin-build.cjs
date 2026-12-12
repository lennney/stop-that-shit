'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');

// Reproduce a build in a checkout with no parent node_modules or source tree.
function copyBuildInputs(target, builder, entries = []) {
  const inputs = ['scripts/' + builder, 'scripts/plugin-plan.cjs', 'scripts/runtime-graph.cjs',
    'scripts/plugin-files.cjs', ...entries];
  for (const file of inputs) {
    fs.cpSync(path.join(root, file), path.join(target, file), { recursive: true });
  }
  fs.cpSync(path.dirname(require.resolve('acorn/package.json')), path.join(target, 'node_modules/acorn'), {
    recursive: true
  });
}

module.exports = { copyBuildInputs };
