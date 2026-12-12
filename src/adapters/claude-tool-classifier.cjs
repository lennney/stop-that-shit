'use strict';

const { manifestEditDependencyIntent, manifestDependencyIntent } = require('../manifest-dependencies.cjs');
const { analyzeFile, inputText, normalizeToolPath: normalizePath } = require('../tool-facts.cjs');
const { analyzeShellInput, classifyShell } = require('../shell-analysis.cjs');
const { classifyLegacyTool, isLegacyShellName } = require('../legacy-tool-names.cjs');
const { containsHashApi, detectHashIntent: detectToolHashIntent } = require('../hash-intent.cjs');

const CLAUDE_READ_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'ListAgents',
  'ListMcpResourcesTool',
  'LSP',
  'ReadMcpResourceTool',
  'WebFetch',
  'WebSearch'
]);

const CLAUDE_CONTROL_TOOLS = new Set([
  'AskUserQuestion',
  'CronCreate',
  'CronDelete',
  'CronList',
  'EndConversation',
  'EnterPlanMode',
  'ExitPlanMode',
  'ExitWorktree',
  'PushNotification',
  'ReportFindings',
  'ScheduleWakeup',
  'SendMessage',
  'Skill',
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'TaskOutput',
  'TaskStop',
  'ToolSearch',
  'WaitForMcpServers'
]);

function classifyClaudeTool(toolName, toolInput) {
  const name = String(toolName || '');

  if (name === 'Write' || name === 'Edit' || name === 'NotebookEdit' || name === 'EnterWorktree') return 'write';
  if (name === 'Bash' || name === 'PowerShell' || name === 'Monitor') {
    if (name === 'Monitor' && toolInput && toolInput.ws && !toolInput.command) return 'read';
    return classifyShell(toolInput && toolInput.command);
  }
  if (name === 'Agent' || name === 'Workflow') return 'delegate';
  if (CLAUDE_READ_TOOLS.has(name)) return 'read';
  if (CLAUDE_CONTROL_TOOLS.has(name)) return 'control';

  return classifyLegacyTool(name, toolInput);
}

function extractAffectedPaths(toolName, toolInput, cwd, mutability) {
  const name = String(toolName || '');
  let value = '';

  if (name === 'Write' || name === 'Edit') {
    value = toolInput && (toolInput.file_path || toolInput.path);
  } else if (name === 'NotebookEdit') {
    value = toolInput && toolInput.notebook_path;
  } else if (toolInput && typeof toolInput === 'object' && (mutability ?? classifyLegacyTool(name, toolInput)) === 'write') {
    // For third-party/MCP mutating tools, only trust an explicit single path
    // field. Read-only tools do not participate in the write boundary. If a
    // mutating tool has no provable path, the controller's file lock fails closed.
    value = toolInput.file_path || toolInput.path || '';
  }

  const normalized = normalizePath(value, cwd);
  return normalized ? [normalized] : [];
}

function detectHashIntent(toolName, toolInput) {
  const name = String(toolName || '');
  if (name === 'Bash' || name === 'PowerShell' || name === 'Monitor') {
    return analyzeShellInput(toolInput).hashIntent;
  }
  if (name === 'NotebookEdit') {
    return containsHashApi(inputText(toolInput, toolInput?.new_source));
  }
  return detectToolHashIntent(name, toolInput);
}

function analyzeClaudeTool(toolName, toolInput, cwd) {
  const name = String(toolName || '');
  if (name === 'Write' || name === 'Edit') {
    const filePath = toolInput && (toolInput.file_path || toolInput.path);
    const affectedPath = normalizePath(filePath, cwd);
    const dependencyIntent = name === 'Write'
      ? manifestDependencyIntent(affectedPath, toolInput && toolInput.content)
      : manifestEditDependencyIntent(affectedPath, toolInput && toolInput.old_string, toolInput && toolInput.new_string);
    return analyzeFile({ filePath, content: inputText(toolInput), affectedPath, dependencyIntent });
  }
  if (name === 'Bash' || name === 'PowerShell' || name === 'Monitor') {
    const analysis = analyzeShellInput(toolInput);
    if (name === 'Monitor' && toolInput && toolInput.ws && !toolInput.command) {
      analysis.mutability = 'read';
      delete analysis.analysisReason;
    }
    // Only Bash previously used the shell result to select a path hint.
    const affectedPaths = name === 'Bash' ? extractAffectedPaths(name, toolInput, cwd, analysis.mutability) : [];
    return { ...analysis, affectedPaths };
  }
  if (isLegacyShellName(name)) {
    // Legacy aliases supply hash and mutability only. Do not promote them
    // to native shell tools or discard their historical path selection.
    const { mutability, hashIntent } = analyzeShellInput(toolInput);
    return { mutability, hashIntent, dependencyIntent: false,
      affectedPaths: extractAffectedPaths(name, toolInput, cwd, mutability) };
  }
  const mutability = classifyClaudeTool(name, toolInput);
  const affectedPaths = name === 'EnterWorktree' ? [] : extractAffectedPaths(name, toolInput, cwd, mutability);
  return { mutability, hashIntent: detectHashIntent(name, toolInput), dependencyIntent: false, affectedPaths };
}

function detectDependencyIntent(toolName, toolInput, cwd) {
  return analyzeClaudeTool(toolName, toolInput, cwd).dependencyIntent;
}

module.exports = {
  analyzeClaudeTool,
  classifyClaudeTool,
  detectDependencyIntent,
  detectHashIntent,
  extractAffectedPaths,
  isUnboundedDelegation: (toolName) => String(toolName || '') === 'Workflow',
  normalizePath
};
