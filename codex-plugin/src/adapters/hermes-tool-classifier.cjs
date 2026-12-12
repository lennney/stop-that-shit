'use strict';

const nodePath = require('node:path');
const { manifestEditDependencyIntent, manifestDependencyIntent, patchDependencyIntent } = require('../manifest-dependencies.cjs');
const { analyzeFile, inputText, isWindowsAbsolute } = require('../tool-facts.cjs');
const { analyzeShellInput, classifyShell } = require('../shell-analysis.cjs');
const { isLegacyShellName } = require('../legacy-tool-names.cjs');
const { detectHashIntent: detectToolHashIntent, patchHashIntent } = require('../hash-intent.cjs');

const READ_TOOLS = new Set([
  'read_file',
  'search_files',
  'web_search',
  'web_extract',
  'vision_analyze'
]);
const WRITE_TOOLS = new Set(['write_file', 'patch']);
const DELEGATE_TOOLS = new Set(['delegate_task']);
const CONTROL_TOOLS = new Set(['clarify', 'todo']);
const DELEGATE_CONTROL_ACTIONS = new Set(['list', 'steer', 'stop']);

function isHermesDelegationControl(toolName, toolInput) {
  const action = toolInput && typeof toolInput === 'object' ? toolInput.action : null;
  return toolName === 'delegate_task'
    && DELEGATE_CONTROL_ACTIONS.has(String(action || '').toLowerCase());
}

function countHermesDelegation(toolName, toolInput) {
  if (toolName !== 'delegate_task' || isHermesDelegationControl(toolName, toolInput)) return 0;
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  let tasks = input.tasks;
  // Match Hermes' task-list normalization: recover only JSON arrays; an empty
  // array falls back to goal. Invalid strings are rejected before any spawn.
  if (typeof tasks === 'string') {
    try { tasks = JSON.parse(tasks); } catch { return 0; }
    if (!Array.isArray(tasks)) return 0;
  }
  if (Array.isArray(tasks) && tasks.length) return tasks.length;
  if (typeof input.goal === 'string' && input.goal.trim()) return 1;
  return 0;
}

function classifyHermesTool(toolName, toolInput) {
  const name = String(toolName || '');
  if (READ_TOOLS.has(name)) return 'read';
  if (WRITE_TOOLS.has(name)) return 'write';
  if (isHermesDelegationControl(name, toolInput)) return 'control';
  if (DELEGATE_TOOLS.has(name)) return 'delegate';
  if (CONTROL_TOOLS.has(name)) return 'control';
  if (name === 'terminal') return classifyShell(toolInput && toolInput.command);
  return 'unknown';
}

function normalizePath(value, cwd) {
  const raw = String(value || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) return '';

  const base = String(cwd || '');
  if (isWindowsAbsolute(raw)) {
    const relative = isWindowsAbsolute(base) ? nodePath.win32.relative(base, raw) : raw;
    return relative.replace(/\\/g, '/').replace(/^\.\//, '');
  }

  let normalized = raw.replace(/\\/g, '/');
  if (base && nodePath.posix.isAbsolute(normalized)) {
    normalized = nodePath.posix.relative(base.replace(/\\/g, '/'), normalized);
  }
  return normalized.replace(/^\.\//, '');
}

function extractAffectedPaths(toolName, toolInput, cwd) {
  const name = String(toolName || '');
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};

  const mode = input.mode || 'replace';
  if (name === 'write_file' || (name === 'patch' && mode === 'replace')) {
    const target = normalizePath(input.path, cwd);
    return target ? [target] : [];
  }
  if (name !== 'patch' || mode !== 'patch') return [];

  const paths = [];
  for (const line of String(input.patch || '').split(/\r?\n/)) {
    const file = /^\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/.exec(line);
    if (file) {
      paths.push(normalizePath(file[1], cwd));
      continue;
    }
    const move = /^\*\*\*\s*Move\s+File:\s*(.+?)\s*->\s*(.+?)\s*$/.exec(line);
    if (move) paths.push(normalizePath(move[1], cwd), normalizePath(move[2], cwd));
  }
  return [...new Set(paths.filter(Boolean))];
}

function analyzeHermesTool(toolName, toolInput, cwd) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  if (toolName === 'terminal') return { ...analyzeShellInput(input), affectedPaths: [] };

  const affectedPaths = extractAffectedPaths(toolName, input, cwd);
  if (toolName === 'write_file') {
    return analyzeFile({
      filePath: input.file_path || input.path, content: inputText(input), affectedPath: affectedPaths[0],
      dependencyIntent: manifestDependencyIntent(input.path, input.content)
    });
  }
  if (toolName === 'patch' && input.mode !== 'patch') {
    return analyzeFile({
      filePath: input.path, content: input.new_string, affectedPath: affectedPaths[0],
      dependencyIntent: manifestEditDependencyIntent(input.path, toolInput.old_string, input.new_string)
    });
  }

  // Legacy names provide intent only. They never confer a Hermes tool's
  // mutability, path evidence, or delegation authority.
  const name = String(toolName || '');
  const mutability = classifyHermesTool(name, input);
  if (isLegacyShellName(name)) {
    const { hashIntent, dependencyIntent } = analyzeShellInput(input);
    return { mutability, hashIntent, dependencyIntent, affectedPaths };
  }
  if (toolName === 'patch' || name === 'apply_patch') {
    // Hash evidence follows the legacy text precedence. Manifest edits
    // and native move targets come only from the patch field.
    return {
      mutability, hashIntent: patchHashIntent(inputText(input)),
      dependencyIntent: patchDependencyIntent(input.patch), affectedPaths
    };
  }
  return {
    mutability, hashIntent: detectToolHashIntent(name, input),
    dependencyIntent: name === 'Write' && manifestDependencyIntent(input.path, input.content),
    affectedPaths
  };
}

function detectDependencyIntent(toolName, toolInput) {
  return analyzeHermesTool(toolName, toolInput).dependencyIntent;
}

function detectHashIntent(toolName, toolInput) {
  return analyzeHermesTool(toolName, toolInput ?? {}).hashIntent;
}

module.exports = {
  analyzeHermesTool,
  classifyHermesTool,
  countHermesDelegation,
  extractAffectedPaths,
  detectDependencyIntent,
  detectHashIntent,
  isHermesDelegationControl
};
