'use strict';

const { manifestDependencyIntent } = require('../manifest-dependencies.cjs');
const { analyzeShell, classifyShell } = require('../shell-analysis.cjs');
const { analyzeFile, analyzeTextEdits, normalizeSameStylePath } = require('../tool-facts.cjs');

const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
const WRITE_TOOLS = new Set(['write', 'edit']);

function piDelegationShape(toolName, toolInput) {
  if (String(toolName || '') !== 'subagent') return { count: 0, unbounded: false };
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const hasTasks = Array.isArray(input.tasks) && input.tasks.length > 0;
  const hasChain = Array.isArray(input.chain) && input.chain.length > 0;
  const hasSingle = typeof input.agent === 'string' && input.agent.trim()
    && typeof input.task === 'string' && input.task.trim();
  const modes = Number(hasTasks) + Number(hasChain) + Number(Boolean(hasSingle));
  if (modes !== 1) return { count: 0, unbounded: true };
  if (hasTasks) return { count: input.tasks.length, unbounded: false };
  if (hasChain) return { count: 1, unbounded: false };
  return { count: 1, unbounded: false };
}

function classifyPiTool(toolName, toolInput) {
  const name = String(toolName || '').toLowerCase();
  if (READ_TOOLS.has(name)) return 'read';
  if (WRITE_TOOLS.has(name)) return 'write';
  if (name === 'bash' || name === 'powershell') {
    return classifyShell(toolInput && toolInput.command);
  }
  if (name === 'subagent') return 'delegate';
  return 'unknown';
}

function extractAffectedPaths(toolName, toolInput, cwd) {
  const name = String(toolName || '').toLowerCase();
  if (!WRITE_TOOLS.has(name)) return [];
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const target = normalizeSameStylePath(input.path, cwd);
  return target ? [target] : [];
}

function detectDependencyIntent(toolName, toolInput) {
  return analyzePiTool(toolName, toolInput).dependencyIntent;
}

function detectHashIntent(toolName, toolInput) {
  return analyzePiTool(toolName, toolInput).hashIntent;
}

function analyzePiTool(toolName, toolInput, cwd) {
  const name = String(toolName || '').toLowerCase();
  if (name === 'bash' || name === 'powershell') {
    return { ...analyzeShell(toolInput && toolInput.command), affectedPaths: [] };
  }
  if (WRITE_TOOLS.has(name)) {
    const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
    const affectedPath = normalizeSameStylePath(input.path, cwd);
    if (name === 'edit') {
      return analyzeTextEdits(input.path, affectedPath, Array.isArray(input.edits) ? input.edits : input);
    }
    return analyzeFile({
      filePath: input.path, content: input.content, affectedPath,
      dependencyIntent: manifestDependencyIntent(input.path, input.content)
    });
  }
  return { mutability: classifyPiTool(toolName, toolInput), hashIntent: false, dependencyIntent: false, affectedPaths: [] };
}

module.exports = {
  analyzePiTool,
  classifyPiTool,
  detectDependencyIntent,
  detectHashIntent,
  extractAffectedPaths,
  piDelegationShape
};
