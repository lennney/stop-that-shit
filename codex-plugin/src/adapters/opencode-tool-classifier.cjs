'use strict';

const { manifestEditDependencyIntent, manifestDependencyIntent } = require('../manifest-dependencies.cjs');
const { analyzeShell, classifyShell } = require('../shell-analysis.cjs');
const { classifyLegacyTool } = require('../legacy-tool-names.cjs');
const {
  analyzeFile, analyzePatch, normalizeSameStylePath: normalizePath, patchAffectedPaths
} = require('../tool-facts.cjs');

const WRITE_TOOLS = new Set(['apply_patch', 'edit', 'write']);
const READ_TOOLS = new Set(['glob', 'grep', 'lsp', 'read', 'webfetch', 'websearch']);
const CONTROL_TOOLS = new Set(['plan_enter', 'plan_exit', 'question', 'skill', 'todowrite']);

function classifyOpenCodeTool(toolName, args) {
  const name = String(toolName || '').toLowerCase();
  if (WRITE_TOOLS.has(name)) return 'write';
  if (name === 'bash') return classifyShell(args && args.command);
  if (name === 'task') return args && args.task_id ? 'control' : 'delegate';
  if (READ_TOOLS.has(name)) return 'read';
  if (CONTROL_TOOLS.has(name)) return 'control';
  return classifyLegacyTool(toolName, args);
}

function analyzeOpenCodeTool(toolName, args, cwd) {
  const name = String(toolName || '').toLowerCase();
  if (name === 'edit' || name === 'write') {
    const filePath = args && args.filePath;
    const content = args && (name === 'edit' ? args.newString : args.content);
    const file = normalizePath(filePath);
    const added = String(content || '');
    const dependencyIntent = name === 'write' ? manifestDependencyIntent(file, added)
      : manifestEditDependencyIntent(file, args && args.oldString, added);
    return analyzeFile({ filePath, content, affectedPath: normalizePath(filePath, cwd), dependencyIntent });
  }
  if (name === 'apply_patch') {
    const text = String(args && args.patchText || '');
    return analyzePatch(text, patchAffectedPaths(text, cwd, normalizePath));
  }
  // Legacy and third-party names inherit mutability only, including shell aliases.
  const analysis = name === 'bash' ? analyzeShell(args && args.command)
    : { mutability: classifyOpenCodeTool(toolName, args), hashIntent: false, dependencyIntent: false };
  return { ...analysis, affectedPaths: explicitPaths(args, cwd, analysis.mutability) };
}

function explicitPaths(args, cwd, mutability) {
  if (mutability !== 'write') return [];
  const file = normalizePath(args && (args.filePath || args.file_path || args.path), cwd);
  return file ? [file] : [];
}

function extractAffectedPaths(toolName, args, cwd, mutability) {
  const name = String(toolName || '').toLowerCase();
  if (WRITE_TOOLS.has(name)) return analyzeOpenCodeTool(toolName, args, cwd).affectedPaths;
  return explicitPaths(args, cwd, mutability ?? classifyOpenCodeTool(toolName, args));
}

function detectDependencyIntent(toolName, args) {
  return analyzeOpenCodeTool(toolName, args).dependencyIntent;
}

function detectHashIntent(toolName, args) {
  return analyzeOpenCodeTool(toolName, args).hashIntent;
}

module.exports = {
  analyzeOpenCodeTool,
  classifyOpenCodeTool,
  detectDependencyIntent,
  detectHashIntent,
  extractAffectedPaths,
  normalizePath
};
