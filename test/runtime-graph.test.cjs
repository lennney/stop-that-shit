'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { collectRuntime } = require('../scripts/runtime-graph.cjs');

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-runtime-graph-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [id, source] of Object.entries(files)) {
    const file = path.join(root, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  return root;
}

test('runtime roots share a lazy cycle and report only local call ranges in LF source', t => {
  const hook = 'hooks/stop-that-shit.cjs';
  const bridge = 'dsh/lib/bridge.cjs';
  const source = [
    '#!/usr/bin/env node',
    "require('fs'); require('node:path');",
    "if (require.main === module) require( /* local */ '../src/a.cjs' );"
  ].join('\n');
  const root = fixture(t, {
    [hook]: source.replaceAll('\n', '\r\n'),
    [bridge]: "require('../../src/a.cjs');",
    'src/a.cjs': "module.exports = () => require('./b.cjs');",
    'src/b.cjs': "require('./a.cjs');",
    'src/unused.cjs': 'throw new Error();'
  });
  const graph = collectRuntime(root, [hook, bridge, 'src/a.cjs']);
  assert.deepEqual([...graph.keys()].sort(), [bridge, hook, 'src/a.cjs', 'src/b.cjs']);
  const entry = graph.get(hook);
  assert.equal(entry.id, hook);
  assert.equal(entry.file, path.join(root, hook));
  assert.equal(entry.source, source);
  assert.deepEqual(entry.imports.map(({ start, end, id }) => [source.slice(start, end), id]),
    [["require( /* local */ '../src/a.cjs' )", 'src/a.cjs']]);
  assert.equal(graph.get('src/a.cjs').imports[0].id, 'src/b.cjs');
  assert.equal(graph.get('src/b.cjs').imports[0].id, 'src/a.cjs');
});

test('only runtime audit may import the root manifest and only for its version', t => {
  const audit = 'src/runtime-audit.cjs';
  const root = fixture(t, {
    'package.json': '{"name":"fixture","version":"1.2.3"}\r\n',
    [audit]: "const version = require('../package.json').version;",
    'src/other.cjs': "require('../package.json').version;"
  });
  const graph = collectRuntime(root, [audit]);
  assert.equal(graph.get('package.json').source, '{"name":"fixture","version":"1.2.3"}\n');
  assert.deepEqual(graph.get(audit).imports, [{ start: 16, end: 42, id: 'package.json' }]);
  assert.throws(() => collectRuntime(root, [audit, 'src/other.cjs']), /package\.json.*src\/other\.cjs/);
  for (const expression of ["require('../package.json').name", "require('../package.json')",
    "require('../package.json')[key]", "require('../package.json')?.version"]) {
    fs.writeFileSync(path.join(root, audit), `const data = ${expression};`);
    assert.throws(() => collectRuntime(root, [audit]), /package\.json.*runtime-audit\.cjs/);
  }
});

test('invalid syntax and unsupported loaders report the importing file, including lazy imports', t => {
  const root = fixture(t, {
    'src/start.cjs': "require('./lazy.cjs');",
    'src/ok.cjs': 'module.exports = true;'
  });
  for (const source of [
    "import('./ok.cjs')",
    "require('./' + name)",
    "require?.('./ok.cjs')",
    "const load = require; load('./ok.cjs')",
    "module.require('./ok.cjs')",
    "function load(require) { return require('./ok.cjs'); }",
    "require.resolve('./ok.cjs')",
    "import x from './ok.cjs'",
    'const ='
  ]) {
    fs.writeFileSync(path.join(root, 'src/lazy.cjs'), source);
    assert.throws(() => collectRuntime(root, ['src/start.cjs']), /src\/lazy\.cjs/, source);
  }
});

test('relative dependencies use Node file and index candidates without implicit .cjs', t => {
  const root = fixture(t, {
    'src/index.cjs': "require('./a'); require('./b'); require('./b/'); require('./c'); require('./d');",
    'src/a.cjs': 'throw new Error();',
    'src/a.js': "require('./a.json')",
    'src/a.json': '{}',
    'src/b.js': '',
    'src/b/index.js': '',
    'src/c/index.json': 'true',
    'src/d': 'module.exports = 1;',
    'src/d.js': ''
  });
  const graph = collectRuntime(root, ['src/index.cjs']);
  assert.deepEqual(graph.get('src/index.cjs').imports.map(entry => entry.id),
    ['src/a.js', 'src/b.js', 'src/b/index.js', 'src/c/index.json', 'src/d']);
  assert.deepEqual(graph.get('src/a.json').imports, []);
});

test('runtime files stay inside src or the explicitly selected launchers', t => {
  const hook = 'hooks/stop-that-shit.cjs';
  const root = fixture(t, {
    [hook]: '',
    'scripts/task.cjs': '',
    'src/hidden': '',
    'src/node_modules/pkg/index.js': ''
  });
  for (const request of [
    'hidden', 'node:unknown', './node_modules/pkg', '../scripts/task.cjs', '../' + hook,
    '../../outside.cjs', '/absolute', 'file:///absolute', '..\\scripts\\task.cjs',
    './sub\\inner/../hidden'
  ]) {
    fs.writeFileSync(path.join(root, 'src/start.cjs'), `require(${JSON.stringify(request)})`);
    assert.throws(() => collectRuntime(root, ['src/start.cjs']), /Unsupported.*src\/start\.cjs/, request);
  }
  for (const entry of ['scripts/task.cjs', 'src/../scripts/task.cjs', '../outside.cjs']) {
    assert.throws(() => collectRuntime(root, [entry]), /Unsupported runtime entry/, entry);
  }
});

test('missing files and unsupported loaders fail before the graph can be packaged', t => {
  const root = fixture(t, {
    'src/a.cjs': '',
    'src/b/index.cjs': '',
    'src/addon.node': '',
    'src/bad.json': 'invalid',
    'src/task.mjs': '',
    'src/pkg/package.json': '{"main":"task.cjs"}',
    'src/pkg/index.js': ''
  });
  for (const request of ['./gone.cjs', './a', './b', './a.cjs/']) {
    fs.writeFileSync(path.join(root, 'src/start.cjs'), `require('${request}')`);
    assert.throws(() => collectRuntime(root, ['src/start.cjs', 'src/a.cjs']),
      /Cannot resolve bundled module .* from src\/start\.cjs/, request);
  }
  for (const request of ['./addon', './task.mjs', './pkg']) {
    fs.writeFileSync(path.join(root, 'src/start.cjs'), `require('${request}')`);
    assert.throws(() => collectRuntime(root, ['src/start.cjs']), /Unsupported.*src\/start\.cjs/, request);
  }
  assert.throws(() => collectRuntime(root, ['src/bad.json']), /Cannot parse src\/bad\.json/);
  assert.throws(() => collectRuntime(root, ['src/missing.cjs']), /src\/missing\.cjs/);
});

test('linked directories and files are rejected even when they point inside src', t => {
  const root = fixture(t, {
    'src/real/util.js': '',
    'src/start.cjs': "require('./redirect/util.js');"
  });
  const file = id => path.join(root, 'src', id);
  fs.symlinkSync(file('real'), file('redirect'), 'junction');
  assert.throws(() => collectRuntime(root, ['src/start.cjs']), /link.*redirect.*start\.cjs/i);
  assert.throws(() => collectRuntime(root, ['src/redirect/util.js']), /link.*redirect/i);
  assert.throws(() => collectRuntime(root, ['src/redirect']), /link.*redirect/i);
  // Windows may require elevated privileges for a file symlink.
  if (process.platform !== 'win32') {
    fs.symlinkSync(file('real/util.js'), file('other.js'));
    assert.throws(() => collectRuntime(root, ['src/other.js']), /link.*other\.js/i);
  }
  fs.linkSync(file('real/util.js'), file('alias.js'));
  fs.writeFileSync(file('start.cjs'), "require('./alias');");
  assert.throws(() => collectRuntime(root, ['src/start.cjs']), /link.*alias\.js.*start\.cjs/i);
});
