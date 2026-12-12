'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOSTS = new Map([
  ['codex', { name: 'Codex', binary: 'codex', guide: 'codex-skill--guard', review: 'Check /hooks in a fresh CLI session, then run the review/change smoke test.' }],
  ['claude-code', { name: 'Claude Code', binary: 'claude', guide: 'claude-code-skill--guard', review: 'Check the plugin list, reload plugins, then run the review/change smoke test.' }],
  ['opencode', { name: 'OpenCode', binary: 'opencode', guide: 'opencode-install-from-github', review: 'Check the plugin configuration and discover both Skills in a fresh session, then verify Guard.' }],
  ['hermes', { name: 'Hermes Agent CLI', binary: 'hermes', guide: 'hermes-agent-cli', review: 'Check hermes plugins list and verify Guard in the installed CLI.' }],
  ['pi', { name: 'Pi', binary: 'pi', guide: 'pi-coding-agent', review: 'Check pi list, reload the extension and Skills, then verify Guard.' }],
  ['omp', { name: 'Oh My Pi', binary: 'omp', guide: 'oh-my-pi', review: 'Start with the explicit Extension and Skills paths, then verify /sts status and Guard.' }],
  ['dsh', { name: 'DeepSeek Harness', binary: 'dsh', guide: 'deepseek-harness-source-build', review: 'Check the Web Standard profile and restart before testing Guard.' }]
]);

function configuredDataDir(id, env = process.env, home = os.homedir()) {
  if (id === 'codex') return env.PLUGIN_DATA
    ? path.resolve(env.PLUGIN_DATA)
    : path.join(env.CODEX_HOME || path.join(home, '.codex'), 'plugins', 'data', 'stop-that-shit-stop-that-shit');
  if (id === 'claude-code') return env.CLAUDE_PLUGIN_DATA ? path.resolve(env.CLAUDE_PLUGIN_DATA) : null;
  if (id === 'opencode') {
    const state = process.platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
      : env.XDG_STATE_HOME || path.join(home, '.local', 'state');
    return path.join(state, 'opencode', 'stop-that-shit');
  }
  if (id === 'hermes') return path.join(env.HERMES_HOME || path.join(home, '.hermes'), 'stop-that-shit');
  if (id === 'dsh') return path.join(env.DSH_HOME || path.join(home, '.dsh'), 'stop-that-shit');
  // Pi and OMP obtain their profile from their host at extension load time.
  // A standalone CLI cannot safely infer it from the other host's environment.
  return null;
}

function fileExists(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

function directoryEntries(directory) {
  try { return fs.readdirSync(directory, { withFileTypes: true }); }
  catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return []; throw error; }
}

function commandOnPath(binary, env) {
  const pathValue = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] || '';
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat', '.ps1'] : [''];
  return pathValue.split(path.delimiter).filter(Boolean).some(directory => suffixes.some(suffix => {
    const file = path.join(directory.replace(/^"|"$/g, ''), binary + suffix);
    if (!fileExists(file)) return false;
    try { fs.accessSync(file, fs.constants.X_OK); return true; }
    catch { return false; }
  }));
}

function skillLocations(id, workspace, env, home) {
  const roots = [];
  const cwd = path.resolve(workspace);
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const shared = path.join(home, '.agents', 'skills');
  const packages = [];
  if (id === 'codex' || id === 'opencode') roots.push(shared);
  if (id === 'claude-code' || id === 'opencode') roots.push(path.join(claude, 'skills'));
  if (id === 'opencode') {
    roots.push(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'skills'));
    if (env.OPENCODE_CONFIG_DIR) roots.push(path.join(env.OPENCODE_CONFIG_DIR, 'skills'));
  }
  if (['codex', 'claude-code', 'opencode'].includes(id)) {
    const hosts = id === 'codex' ? ['.agents'] : id === 'claude-code' ? ['.claude'] : ['.opencode', '.claude', '.agents'];
    for (let directory = cwd; ; directory = path.dirname(directory)) {
      for (const host of hosts) roots.push(path.join(directory, host, 'skills'));
      if (directory === path.dirname(directory) || (id === 'codex' && fs.existsSync(path.join(directory, '.git')))) break;
    }
  }
  if (id === 'codex' || id === 'claude-code') {
    const cache = path.join(id === 'codex' ? codex : claude, 'plugins', 'cache', 'stop-that-shit', 'stop-that-shit');
    for (const entry of directoryEntries(cache).sort((a, b) => a.name.localeCompare(b.name))) {
      const folder = path.join(cache, entry.name);
      const marker = path.join(folder, id === 'codex' ? '.codex-plugin' : '.claude-plugin', 'plugin.json');
      if (fileExists(marker)) {
        packages.push({ directory: folder, hookFilesPresent: fileExists(path.join(folder, 'hooks', id === 'codex' ? 'codex-hooks.json' : 'hooks.json')) });
        roots.push(path.join(folder, 'skills'));
      }
    }
  }
  return { roots: [...new Set(roots)], packages };
}

function inspectHosts(selection, { workspace = process.cwd(), dataDir, env = process.env, home = os.homedir() } = {}) {
  if (selection !== 'all' && !HOSTS.has(selection)) throw new Error(`Unknown host. Choose all or ${[...HOSTS.keys()].join(', ')}.`);
  if (selection === 'all' && dataDir) throw new Error('--data-dir requires a single host.');
  const ids = selection === 'all' ? [...HOSTS.keys()] : [selection];
  return ids.map(id => {
    const { name, binary, guide, review } = HOSTS.get(id);
    const { roots, packages } = skillLocations(id, workspace, env, home);
    const runtimeDir = dataDir ? path.resolve(dataDir) : configuredDataDir(id, env, home);
    const runtimeLogs = runtimeDir ? directoryEntries(path.join(runtimeDir, 'runtime'))
      .filter(entry => entry.isFile() && /^[a-f0-9]{24}\.jsonl$/.test(entry.name)).length : null;
    const skills = Object.fromEntries(['stop-that-shit', 'stss'].map(skill => [skill, roots.flatMap(root => {
      const file = path.join(root, skill, 'SKILL.md');
      return fileExists(file) ? [file] : [];
    })]));
    return { id, name, command: { name: binary, onPath: commandOnPath(binary, env) },
      skillSearch: roots.length ? 'common_paths' : 'native_check_required', skills, packages,
      guard: { activation: 'not_checked', runtimeDataDir: runtimeDir, rootDecisionLogs: runtimeLogs },
      nativeCheck: review, guide: `INSTALL.md#${guide}` };
  });
}

module.exports = { HOSTS, configuredDataDir, inspectHosts };
