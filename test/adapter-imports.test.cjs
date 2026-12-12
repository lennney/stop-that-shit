'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { collectRuntime } = require('../scripts/runtime-graph.cjs');

const root = path.resolve(__dirname, '..');
const adapters = fs.readdirSync(path.join(root, 'src/adapters')).map(name => 'src/adapters/' + name);

test('each host can reach only its own adapters, even through shared helpers', () => {
  const families = ['codex', 'claude', 'opencode', 'hermes', 'pi', 'omp', 'dsh'];
  const familyOf = id => families.find(name => id.startsWith('src/adapters/' + name + '-'));
  const imports = [];
  for (const family of families) {
    const roots = adapters.filter(id => familyOf(id) === family);
    assert.ok(roots.length, family);
    const graph = collectRuntime(root, roots);
    for (const [from, module] of graph) {
      for (const { id } of module.imports) {
        const target = familyOf(id);
        if (target && target !== family) imports.push(family + ': ' + from + ' -> ' + id);
      }
    }
    if (family !== 'codex') {
      for (const name of ['action-approval', 'runner-command', 'dependency-execution', 'dependency-runner']) {
        if (graph.has('src/' + name + '.cjs')) imports.push(family + ' -> ' + name);
      }
    }
  }
  assert.deepEqual(imports, []);
});
