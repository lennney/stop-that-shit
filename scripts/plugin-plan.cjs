'use strict';

const fs = require('node:fs');
const { checked, listFiles, validatePaths } = require('./plugin-files.cjs');
const { collectRuntime } = require('./runtime-graph.cjs');

function copy(root, source, file = source) {
  return { file, origins: [source], bytes: fs.readFileSync(checked(root, source)) };
}

function manifest(origins, data) {
  return { file: 'package.json', origins, bytes: Buffer.from(JSON.stringify(data, null, 2) + '\n') };
}

function runtimeFiles(root, entries) {
  const modules = collectRuntime(root, entries);
  // package.json is projected independently for each distribution.
  modules.delete('package.json');
  return [...modules.keys()].map(file => copy(root, file));
}

function codex(root, pkg) {
  const plugin = copy(root, '.codex-plugin/plugin.json');
  const meta = JSON.parse(plugin.bytes);
  if (meta.version !== pkg.version || meta.hooks !== './hooks/codex-hooks.json' || meta.skills !== './skills/') {
    throw new Error('Check the Codex manifest version, Hook path and Skills path');
  }
  const assets = new Set([meta.interface.composerIcon, meta.interface.logo, ...(meta.interface.screenshots || [])]);
  const skills = ['skills/stop-that-shit', 'skills/stss'].flatMap(dir => {
    const files = listFiles(root, dir);
    if (!files.includes(dir + '/SKILL.md')) throw new Error('Missing SKILL.md in ' + dir);
    return files;
  });
  const { name, version, license } = pkg;
  return [
    plugin, manifest(['package.json'], { name, version, private: true, license }),
    ...[...assets].map(url => {
      if (!url?.startsWith('./assets/')) throw new Error('Expected a local Codex asset: ' + url);
      return copy(root, url.slice(2));
    }),
    ...['LICENSE', 'hooks/codex-hooks.json', ...skills].map(file => copy(root, file)),
    // The launcher passes the runner path as data. Neither it nor the adjacent
    // Windows job helper can be discovered by walking require() expressions.
    ...codexRuntime(root, version),
    copy(root, 'src/windows-job-guard.cs')
  ];
}

function dsh(root, pkg) {
  const source = JSON.parse(copy(root, 'dsh/package.json').bytes);
  const { name, description, engines, dsh } = source;
  if (name !== 'stop-that-shit-dsh' || source.main !== 'lib/bridge.cjs' || dsh?.bundle?.patch !== 'cordis.patch.yml') {
    throw new Error('Unexpected DSH bridge or patch entry');
  }
  const main = 'dsh/' + source.main;
  const patch = dsh.bundle.patch;
  const plan = [...runtimeFiles(root, [main]), copy(root, 'dsh/' + patch, patch), copy(root, 'LICENSE')];
  return [...plan, manifest(['package.json', 'dsh/package.json'], {
    name, version: pkg.version, license: pkg.license, description, main, engines, dsh,
    files: plan.map(item => item.file).sort()
  })];
}

function renderModule(module, version) {
  if (module.id === 'package.json') return `module.exports = ${JSON.stringify({ version })};`;
  if (module.file.endsWith('.json')) return `module.exports = ${module.source.trim()};`;
  let source = module.source;
  // Replace actual call ranges from right to left, never text in comments,
  // strings, regexes or template text. Native module imports stay untouched.
  for (const entry of [...module.imports].sort((a, b) => b.start - a.start)) {
    source = source.slice(0, entry.start) + `__require(${JSON.stringify(entry.id)})` + source.slice(entry.end);
  }
  return source.replace(/^#![^\n]*/, '');
}

function codexRuntime(root, version) {
  const entries = ['hooks/stop-that-shit.cjs', 'src/dependency-runner.cjs'];
  const modules = collectRuntime(root, entries);
  // Keep both executables byte-identical. Their direct imports share a single
  // bundle in src/ so __dirname still resolves the runner and Windows helper.
  const imports = new Set(entries.flatMap(file => modules.get(file).imports.map(item => item.id)));
  for (const entry of entries) modules.delete(entry);
  return [
    ...entries.map(file => copy(root, file)),
    ...[...imports].map(file => {
      if (!/^src\/[^/]+\.cjs$/.test(file)) throw new Error('Unexpected Codex entry dependency: ' + file);
      return { file, origins: [file], bytes: Buffer.from(`module.exports = require('./runtime.cjs')(${JSON.stringify(file)});\n`) };
    }),
    { file: 'src/runtime.cjs', origins: [...modules.keys()].sort(),
      bytes: Buffer.from(renderRuntime(modules, version, 'codex') + 'module.exports = __require;\n') }
  ];
}

function renderRuntime(modules, version, host) {
  const rendered = [...modules.keys()].sort().map(id => {
    const module = modules.get(id);
    return `${JSON.stringify(module.id)}: function(module, exports, __require) {\n${renderModule(module, version)}\n}`;
  }).join(',\n');
  return `// GENERATED FILE — DO NOT EDIT. Build with: npm run ${host}:build
// Generated from the src/ module graph by scripts/build-${host}-plugin.cjs.
'use strict';

const __modules = {
${rendered}
};
const __cache = new Map();
function __require(id) {
  if (__cache.has(id)) return __cache.get(id).exports;
  const module = { exports: {} };
  __cache.set(id, module);
  if (!__modules[id]) throw new Error('Bundled module not found: ' + id);
  __modules[id](module, module.exports, __require);
  return module.exports;
}

`;
}

function claude(root, { version }) {
  const hook = 'src/adapters/claude-hooks.cjs';
  const input = 'src/hook-input.cjs';
  const modules = collectRuntime(root, [hook, input]);
  const runtime = renderRuntime(modules, version, 'claude') +
    `module.exports = {
  version: __require('package.json').version,
  handleClaudeHook: __require('${hook}').handleClaudeHook,
  readHookEvent: __require('${input}').readHookEvent
};\n`;
  return [{ file: 'runtime.cjs', origins: [...modules.keys()].sort(), bytes: Buffer.from(runtime) }];
}

function hermesRuntime(modules, entry, version) {
  return renderRuntime(modules, version, 'hermes') + `function __readStdin(maxWaitMs = 1500) {
  return new Promise((resolve) => {
    let settled = false; let body = '';
    const finish = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(body); };
    const timer = setTimeout(finish, maxWaitMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { body += chunk; });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}
function __dataDir() {
  const hermesHome = process.env.HERMES_HOME || require('node:path').join(process.env.HOME || '', '.hermes');
  return require('node:path').join(hermesHome, 'stop-that-shit');
}
(async () => {
  try {
    const raw = await __readStdin();
    if (!raw.trim()) return;
    const output = __require(${JSON.stringify(entry)}).handleHermesHook(JSON.parse(raw), { dataDir: __dataDir() });
    if (output) process.stdout.write(JSON.stringify(output) + '\\n');
  } catch (error) {
    const errorName = error && error.name ? error.name : 'HookError';
    process.stderr.write('Stop That Shit Hermes hook failed open: ' + errorName + '\\n');
  }
})();
`;
}

function hermes(root, { version }) {
  const entry = 'src/adapters/hermes-hooks.cjs';
  const modules = collectRuntime(root, [entry]);
  const assets = ['plugin.yaml', '__init__.py', 'README.md', '.npmignore']
    .map(file => copy(root, '.hermes-plugin/' + file, file));
  const declared = /^version:\s*["']?([^"'\s]+)/m.exec(assets[0].bytes.toString())?.[1];
  if (declared !== version) throw new Error('Hermes manifest version is out of sync');
  return [...assets, {
    file: 'runtime/stop-that-shit.cjs', origins: [...modules.keys()].sort(),
    bytes: Buffer.from(hermesRuntime(modules, entry, version))
  }];
}

function planPlugin(root, host) {
  const pkg = JSON.parse(copy(root, 'package.json').bytes);
  if (!pkg.version || !pkg.name) throw new Error('A package name and version are required');
  const builders = { codex, claude, hermes, dsh };
  if (!Object.hasOwn(builders, host)) throw new Error('Unknown plugin target: ' + host);
  const plan = builders[host](root, pkg);
  validatePaths(plan);
  return plan.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
}

module.exports = { planPlugin };
