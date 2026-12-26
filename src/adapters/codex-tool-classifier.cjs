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

const BOARD = 'mcp__codex_multimodel_subagent_router__router_swarm_board';
const BOARD_WRITES = new Set(['assign', 'start', 'block', 'submit', 'verify', 'note', 'request_changes', 'cancel']);

function parentProgress(input) {
  if (!['/root', '..'].includes(input?.target) || typeof input.message !== 'string') return false;
  return /^(?:status:\s*)?(?:(?:the requested )?(?:verification|tests?|checks?|build) (?:passed|failed|completed|running)|(?:测试|检查|验证)(?:已)?(?:通过|失败|完成))[.!。]?$/i.test(input.message.trim());
}

// Keep delegation accounting independent of what the worker was asked to do.
// Recognize imperatives at clause boundaries, not mere mentions of a verb.
function delegatedMutation(name, input) {
  if (!['Agent', 'spawn_agent', 'followup_task', 'send_input'].includes(name)) return false;
  const message = input?.message ?? input?.prompt;
  if (typeof message !== 'string') return false;
  return /(?:^|[.。;；!?！？，,\n]|\band\b|\bthen\b)\s*(?:(?:then|please|can you|could you)\s+)*(?:implement|create|edit|modify|delete|rewrite|patch|deploy|publish|commit|push|merge|install|rename|refactor|fix|add|remove)\b/i.test(message) ||
    /(?:^|[.。;；!?！？，,\n]|然后|并且|并)\s*(?:请|帮我)?(?:新增|实现|创建|修改|删除|重写|部署|发布|提交|推送|合并|安装|重命名|重构|修复)/.test(message);
}

function classifyCodexTool(toolName, toolInput) {
  const name = canonicalCodexToolName(toolName);
  if (name === 'apply_patch' || name === 'Edit' || name === 'Write') return 'write';
  if (name === 'Bash' || name === 'exec_command' || name === 'shell_command') {
    return classifyShell(toolInput && toolInput.command);
  }
  if (name === BOARD) {
    if (toolInput?.action === 'read') return 'read';
    if (BOARD_WRITES.has(toolInput?.action)) return 'write';
  }
  if (name === 'send_message') return parentProgress(toolInput) ? 'control' : 'write';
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
    const shell = analyzeShellInput(toolInput);
    if (shell.mutability === 'unknown' &&
        require('../router-boundary.cjs').edit({ name, input: toolInput, mutability: shell.mutability })) {
      return { ...shell, mutability: 'write', affectedPaths: [] };
    }
    return { ...shell, affectedPaths: [] };
  }
  return {
    mutability: classifyCodexTool(name, toolInput), ...(delegatedMutation(name, toolInput) ? { delegatedMutation: true } : {}),
    hashIntent: false, dependencyIntent: false, affectedPaths: []
  };
}

module.exports = { analyzeCodexTool, analyzeShell, canonicalCodexToolName, classifyCodexTool, classifyShell, detectDependencyIntent, detectHashIntent, extractAffectedPaths };
