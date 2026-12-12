'use strict';

const nodePath = require('node:path');
const { fileHashIntent, patchHashIntent } = require('./hash-intent.cjs');
const { manifestEditDependencyIntent, patchDependencyIntent } = require('./manifest-dependencies.cjs');

function normalizeNativePath(value, cwd) {
  let normalized = String(value || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/');
  if (cwd && nodePath.isAbsolute(normalized)) {
    normalized = nodePath.relative(String(cwd), normalized).replace(/\\/g, '/');
  }
  return normalized.replace(/^\.\//, '');
}

function isWindowsAbsolute(value) {
  return /^[A-Za-z]:[\\/]/.test(String(value || '')) || /^\\\\[^\\]+\\[^\\]+/.test(String(value || ''));
}

// OpenCode, Pi and OMP only relativize pairs of absolute paths with
// matching syntax. A mixed Windows/POSIX pair must keep the full target.
function normalizeSameStylePath(value, cwd) {
  const raw = String(value || '').trim().replace(/^['"]|['"]$/g, '');
  if (!raw) return '';
  const windows = /^[A-Za-z]:[\\/]|^\\\\/;
  let normalized = raw;
  if (cwd && windows.test(raw) && windows.test(String(cwd))) {
    normalized = nodePath.win32.relative(String(cwd), raw);
  } else if (cwd && nodePath.posix.isAbsolute(raw) && nodePath.posix.isAbsolute(String(cwd))) {
    normalized = nodePath.posix.relative(String(cwd), raw);
  }
  return normalized.replace(/\\/g, '/').replace(/^\.\//, '');
}

// Used by adapters that accept Windows paths even on a non-Windows runtime.
// Literal paths and native-only paths have different normalization rules.
function normalizeToolPath(value, cwd) {
  const raw = String(value || '').trim().replace(/^['"]|['"]$/g, '');
  if (!raw) return '';

  const windowsStyle = isWindowsAbsolute(raw) || isWindowsAbsolute(cwd);
  const pathApi = windowsStyle ? nodePath.win32 : nodePath;
  let normalized = raw.replace(/\\/g, '/');
  const normalizedCwd = String(cwd || '').replace(/\\/g, '/');

  if (cwd && (pathApi.isAbsolute(raw) || isWindowsAbsolute(raw))) {
    try {
      normalized = pathApi.relative(String(cwd), raw).replace(/\\/g, '/');
    } catch {
      normalized = raw.replace(/\\/g, '/');
    }
  } else if (normalizedCwd && normalized.startsWith(normalizedCwd.replace(/\/+$/, '') + '/')) {
    normalized = normalized.slice(normalizedCwd.replace(/\/+$/, '').length + 1);
  }

  return normalized.replace(/^\.\//, '');
}

function inputText(input, fallback = '') {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  return String(input.command || input.patch || input.content || input.new_string || fallback || '');
}

// The raw file extension determines hash intent. Scope checks use the
// adapter's normalized target, which can differ even for the same write.
function analyzeFile({ filePath, content, affectedPath, dependencyIntent = false }) {
  return {
    mutability: 'write',
    hashIntent: fileHashIntent(filePath, content),
    dependencyIntent,
    affectedPaths: affectedPath ? [affectedPath] : []
  };
}

// One oldText/newText replacement or a list targeting the same file. Check
// dependency additions per replacement, but scan the combined added code.
function analyzeTextEdits(filePath, affectedPath, edits) {
  const batch = Array.isArray(edits);
  const content = batch ? edits.map(edit => edit && typeof edit === 'object' ? edit.newText : '')
    .filter(text => typeof text === 'string').join('\n') : String(edits.newText || '');
  const dependencyIntent = (batch ? edits : [edits])
    .some(edit => edit && manifestEditDependencyIntent(filePath, edit.oldText, edit.newText));
  return analyzeFile({ filePath, content, affectedPath, dependencyIntent });
}

// Only for the Add/Update/Delete and Move to grammar. Each host owns the
// selection and validation of its paths, including alternate rename syntaxes.
function patchAffectedPaths(text, cwd, normalize = normalizeNativePath) {
  const paths = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line)
      || /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line);
    if (match) paths.push(normalize(match[1], cwd));
  }
  return [...new Set(paths.filter(Boolean))];
}

function analyzePatch(text, affectedPaths) {
  return {
    mutability: 'write',
    hashIntent: patchHashIntent(text),
    dependencyIntent: patchDependencyIntent(text),
    affectedPaths
  };
}

module.exports = {
  analyzeFile, analyzePatch, analyzeTextEdits, inputText, isWindowsAbsolute,
  normalizeNativePath, normalizeSameStylePath, normalizeToolPath, patchAffectedPaths
};
