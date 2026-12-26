'use strict';

const { analyzeShell, analyzeShellInput, classifyShell } = require('../shell-analysis.cjs');
const { analyzeFile, analyzePatch, inputText, normalizeNativePath, patchAffectedPaths } = require('../tool-facts.cjs');
const { patchDependencyIntent } = require('../manifest-dependencies.cjs');
const { detectHashIntent } = require('../hash-intent.cjs');
const { classifyToolName } = require('../legacy-tool-names.cjs');

const CONTROL_TOOLS = new Set(['send_input', 'update_plan', 'request_user_input', 'request_user_input_async', 'wait', 'wait_agent', 'interrupt_agent', 'close_agent']);
// Match the host's known flattened namespaces exactly; do not strip arbitrary
// prefixes from MCP or third-party tool names.
const CODEX_TOOL_NAMES = new Map([
  ...['send_input', 'resume_agent', 'wait_agent', 'close_agent']
    .map(name => [`multi_agent_v1${name}`, name]),
  ...['spawn_agent', 'followup_task', 'send_message', 'list_agents', 'wait_agent', 'interrupt_agent']
    .map(name => [`collaboration${name}`, name])
]);

function extractAffectedPaths(toolName, toolInput, cwd) {
  const name = String(toolName || '');
  if (name === 'Edit' || name === 'Write') {
    const filePath = normalizeNativePath(toolInput && (toolInput.file_path || toolInput.path), cwd);
    return filePath ? [filePath] : [];
  }
  return name === 'apply_patch' ? patchAffectedPaths(inputText(toolInput), cwd) : [];
}

function detectDependencyIntent(toolName, toolInput) {
  const name = String(toolName || '');
  const text = inputText(toolInput);
  if (name === 'Bash' || name === 'exec_command' || name === 'shell_command') {
    return analyzeShell(text).dependencyIntent;
  }
  if (name === 'apply_patch') return patchDependencyIntent(text);
  return false;
}

function canonicalCodexToolName(toolName) {
  const name = String(toolName || '');
  return CODEX_TOOL_NAMES.get(name) || name;
}

function classifyCodexTool(toolName, toolInput) {
  const name = canonicalCodexToolName(toolName);
  if (name === 'apply_patch' || name === 'Edit' || name === 'Write') return 'write';
  if (name === 'Bash' || name === 'exec_command' || name === 'shell_command') {
    return classifyShell(toolInput && toolInput.command);
  }
  if (name === 'Agent' || name === 'spawn_agent') return 'delegate';
  if (name === 'mcp__codex_app__wait_threads') return 'read';
  if (CONTROL_TOOLS.has(name)) return 'control';
  return classifyToolName(name);
}

function analyzeCodexTool(toolName, toolInput, cwd) {
  const name = canonicalCodexToolName(toolName);
  if (name === 'apply_patch') {
    const text = inputText(toolInput);
    return analyzePatch(text, patchAffectedPaths(text, cwd));
  }
  if (name === 'Edit' || name === 'Write') {
    const filePath = toolInput && (toolInput.file_path || toolInput.path);
    return analyzeFile({ filePath, content: inputText(toolInput), affectedPath: normalizeNativePath(filePath, cwd) });
  }
  if (name === 'Bash' || name === 'exec_command' || name === 'shell_command') {
    const command = toolInput?.command ?? (name === 'Bash' ? undefined : toolInput?.cmd);
    const analysis = analyzeShellInput(toolInput);
    if (typeof command === 'string' && command.length <= 262144) {
      // A native cmd field supplies intent, never proof of a read or an approved argv.
      if (toolInput.command === undefined) {
        const other = analyzeShell(command);
        analysis.hashIntent ||= other.hashIntent;
        analysis.dependencyIntent ||= other.dependencyIntent;
      }
      const scripts = require('../script-intent.cjs');
      analysis.hashIntent ||= scripts.scriptHashIntent(command) || scripts.invokedScript(command, cwd, toolInput.workdir);
      if (analysis.hashIntent && require('../hash-comparison.cjs').isHashComparison(command, toolInput.shell)) {
        analysis.hashComparison = true;
      }
    }
    return { ...analysis, affectedPaths: [] };
  }
  return {
    mutability: classifyCodexTool(name, toolInput), hashIntent: false, dependencyIntent: false, affectedPaths: []
  };
}

module.exports = { analyzeCodexTool, analyzeShell, canonicalCodexToolName, classifyCodexTool, classifyShell, detectDependencyIntent, detectHashIntent, extractAffectedPaths };
