'use strict';

const { classifyShell } = require('./shell-analysis.cjs');

const WRITE_NAME = /(?:^|__|_)(?:add|append|apply|archive|close|commit|copy|create|delete|deploy|edit|install|merge|move|patch|post|publish|push|remove|rename|send|set|submit|update|upload|write)(?:$|__|_)/i;
const READ_NAME = /(?:^|__|_)(?:cat|check|diff|fetch|find|get|inspect|list|load|open|read|review|search|show|status|view)(?:$|__|_)/i;

function classifyToolName(name) {
  if (WRITE_NAME.test(name)) return 'write';
  if (READ_NAME.test(name)) return 'read';
  return 'unknown';
}

// Some adapters historically fell back to Codex classification, including
// its exact flattened aliases. Keep this list independent of live host tools.
const LEGACY_CONTROL = new Set([
  'send_input', 'update_plan', 'request_user_input', 'request_user_input_async',
  'wait', 'wait_agent', 'interrupt_agent', 'close_agent',
  'multi_agent_v1send_input', 'multi_agent_v1wait_agent', 'multi_agent_v1close_agent',
  'collaborationwait_agent', 'collaborationinterrupt_agent'
]);

function isLegacyShellName(name) {
  return name === 'Bash' || name === 'exec_command' || name === 'shell_command';
}

function classifyLegacyTool(toolName, input) {
  const name = String(toolName || '');
  if (isLegacyShellName(name)) return classifyShell(input && input.command);
  if (name === 'Agent' || name === 'spawn_agent' || name === 'collaborationspawn_agent') return 'delegate';
  if (name === 'mcp__codex_app__wait_threads' || name === 'collaborationlist_agents') return 'read';
  if (LEGACY_CONTROL.has(name)) return 'control';
  if (name === 'collaborationsend_message') return 'write';
  return classifyToolName(name);
}

module.exports = { classifyLegacyTool, classifyToolName, isLegacyShellName };
