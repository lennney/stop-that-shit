'use strict';

const nodePath = require('node:path');
const { manifestEditDependencyIntent, manifestDependencyIntent } = require('../manifest-dependencies.cjs');
const { containsHashApi } = require('../hash-intent.cjs');
const { classifyLegacyTool, isLegacyShellName } = require('../legacy-tool-names.cjs');
const { analyzeShellInput, classifyShell } = require('../shell-analysis.cjs');
const {
  analyzeFile, analyzePatch, inputText, isWindowsAbsolute, normalizeToolPath: normalizePath
} = require('../tool-facts.cjs');

// DeepSeek Harness registers tools under lowercase snake_case names. The
// complete set is asserted by the harness catalog test
// (packages/core/tools/tests/gen-tool-catalog.spec.ts); the lists below cover
// the tools this adapter classifies directly, and unrecognized names fall back
// to the host-neutral name heuristics.

const DSH_READ_TOOLS = new Set([
  'get_goal',
  'glob',
  'grep',
  'list_agents',
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'list_subagent_models',
  'load_workspace_dependencies',
  // Every documented `lsp` operation is a navigation query: goToDefinition,
  // findReferences, goToImplementation, hover. None of them writes.
  'lsp',
  'read',
  'read_image',
  'read_mcp_resource',
  'schedule_list',
  'schedule_view',
  'session_event_read',
  'session_event_search',
  'session_event_trace',
  'session_search',
  'session_trace',
  'web_fetch',
  'web_search'
]);

const DSH_CONTROL_TOOLS = new Set([
  'ask_user_question',
  'cordis_inspect_list',
  'cordis_inspect_query',
  'create_goal',
  'exit_plan_mode',
  'interrupt_agent',
  'job_kill',
  'job_list',
  'job_output',
  'present',
  // Delivering a message to an agent writes nothing to the workspace. The
  // generic name heuristic matches `send` and would classify it as a write,
  // which under any file boundary denies a routine status update.
  'send_message',
  'skill',
  'team_task_create',
  'team_task_get',
  'team_task_list',
  'team_task_update',
  'terminal_open',
  'terminal_read',
  'terminal_send',
  'terminal_signal',
  'todo_write',
  'update_goal',
  'wait_agent'
]);

const DSH_SCHEDULE_WRITE_TOOLS = new Set([
  'schedule_create',
  'schedule_edit',
  'schedule_delete',
  'schedule_update'
]);

// The configurable subagent alias and each independent Ralph loop also
// reserve capacity. Workflow fan-out is unbounded.
const DSH_DELEGATE_TOOLS = new Set([
  'ralph',
  'spawn_teammate',
  'subagent',
  'subagent_fork',
  'workflow'
]);

// Terminal calls mutate an interactive session rather than the workspace
// directly, so they classify by what the harness documents: open/read/list are
// observations, while send/signal/close can change remote state.
const DSH_TERMINAL_READ_TOOLS = new Set(['terminal_list', 'terminal_read']);

// The file editor selects one of four commands per call. Only `view` observes;
// the other three create or rewrite file content and are writes.
const DSH_EDITOR_READ_COMMANDS = new Set(['view']);

// A run_code program can write files directly, outside nested tool bindings.
// Only a deployment with proven confinement may opt into control semantics.
let runCodeBindingOnly = false;

const SHELL_TOOLS = new Set(['bash', 'pwsh']);

// DSH registers lowercase snake_case names, but a tool's registered name can be
// configured (`tool-subagent` selects its own at load time). Matching is
// case-insensitive so a renamed tool cannot fall out of the explicit sets and
// become an unknown that reads as permitted work.
function normalizeToolName(toolName) {
  return String(toolName || '').toLowerCase();
}

// `plugin_manager` mixes observation with mutation behind one name: a list
// action only reads, while install and set actions execute build scripts and
// persist across sessions. Classifying the whole tool as control would let an
// install pass every contract.
const PLUGIN_MANAGER_READ_ACTIONS = new Set([
  'list_plugins',
  'list_bundles',
  'list_version_exemptions'
]);

const PLUGIN_MARKET_READ_ACTIONS = new Set([
  'list_indexes',
  'list_plugins',
  'list_versions'
]);

function isShellTool(toolName) {
  return SHELL_TOOLS.has(normalizeToolName(toolName));
}

function isEditorTool(name) {
  return name === 'str_replace_editor';
}

function setRunCodeBindingOnly(value) {
  runCodeBindingOnly = value === true;
}

function normalizeLiteralPath(value, cwd) {
  if (typeof value !== 'string' || !value || value !== value.trim()) return '';

  const windows = cwd ? isWindowsAbsolute(cwd) : process.platform === 'win32';
  // The shared decision compares slash-separated paths. A literal backslash
  // on Unix cannot be represented without changing the workspace target.
  if (!windows && value.includes('\\')) return '';
  const pathApi = windows ? nodePath.win32 : nodePath.posix;
  const relative = cwd && pathApi.isAbsolute(value) ? pathApi.relative(cwd, value) : value;
  return windows ? relative.replace(/\\/g, '/') : relative;
}

function patchInput(toolInput) {
  if (typeof toolInput === 'string') return toolInput;
  if (typeof toolInput?.input === 'string') return toolInput.input;
  return inputText(toolInput);
}

function dshPatchDetails(toolInput, cwd) {
  let updating = false;
  const paths = [];
  const lines = patchInput(toolInput).split(/\r?\n/).map(line => {
    // DSH trims leading header whitespace outside an update hunk. In an
    // update a leading space denotes file context and must be preserved.
    const header = updating
      ? line.replace(/\p{White_Space}+$/u, '')
      : line.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
    const match = /^\*\*\* (Add File|Delete File|Update File|Move to): (.+)$/s.exec(header);
    if (!match || match[1] === 'Move to' && !updating) return line;

    updating = match[1] === 'Update File' || match[1] === 'Move to';
    paths.push(normalizeLiteralPath(match[2], cwd));
    return header;
  });
  return {
    text: lines.join('\n'),
    affectedPaths: paths.every(Boolean) ? [...new Set(paths)] : []
  };
}

function editorCommand(toolInput) {
  return String((toolInput && toolInput.command) || '');
}

function nativeMutability(name, toolInput) {
  if (name === 'plugin_manager') {
    // Unknown manager actions retain the same treatment as installation.
    return PLUGIN_MANAGER_READ_ACTIONS.has(String(toolInput?.action || '')) ? 'read' : 'write';
  }
  if (name === 'plugin_market') {
    return PLUGIN_MARKET_READ_ACTIONS.has(toolInput?.action) ? 'read' : 'unknown';
  }
  if (DSH_SCHEDULE_WRITE_TOOLS.has(name)) return 'write';

  if (isEditorTool(name)) {
    // `view` only observes the file. Every other editor command writes.
    return DSH_EDITOR_READ_COMMANDS.has(editorCommand(toolInput)) ? 'read' : 'write';
  }
  if (name === 'write' || name === 'edit' || name === 'apply_patch') return 'write';
  if (isShellTool(name)) {
    return classifyShell(toolInput && toolInput.command);
  }
  if (name === 'run_code') return runCodeBindingOnly ? 'control' : 'unknown';
  if (DSH_DELEGATE_TOOLS.has(name)) return 'delegate';
  if (DSH_TERMINAL_READ_TOOLS.has(name)) return 'read';
  if (name === 'terminal_send' || name === 'terminal_signal' || name === 'terminal_close') return 'write';
  if (DSH_READ_TOOLS.has(name)) return 'read';
  if (DSH_CONTROL_TOOLS.has(name)) return 'control';

  return null;
}

function classifyDshTool(toolName, toolInput) {
  const name = normalizeToolName(toolName);
  return nativeMutability(name, toolInput) ?? classifyLegacyTool(name, toolInput);
}

function extractAffectedPaths(toolName, toolInput, cwd, mutability) {
  const name = normalizeToolName(toolName);
  if (name === 'apply_patch') {
    return dshPatchDetails(toolInput, cwd).affectedPaths;
  }
  // Scheduled tasks mutate host state and have no workspace file target.
  if (DSH_SCHEDULE_WRITE_TOOLS.has(name)) return [];

  let value = '';

  if (isEditorTool(name)) {
    // A read-only `view` does not participate in the write boundary.
    if (DSH_EDITOR_READ_COMMANDS.has(editorCommand(toolInput))) return [];
    value = toolInput && (toolInput.path || toolInput.file_path);
  } else if (name === 'write' || name === 'edit') {
    value = toolInput && (toolInput.file_path || toolInput.path);
  } else if (toolInput && typeof toolInput === 'object' && (mutability ?? classifyLegacyTool(name, toolInput)) === 'write') {
    // For third-party/MCP mutating tools, only trust an explicit single path
    // field. Read-only tools do not participate in the write boundary. If a
    // mutating tool has no provable path, the controller's file lock fails
    // closed.
    value = toolInput.file_path || toolInput.path || '';
  }

  const normalized = isEditorTool(name) || name === 'write' || name === 'edit'
    ? normalizeLiteralPath(value, cwd)
    : normalizePath(value, cwd);
  return normalized ? [normalized] : [];
}

// The editor's command selects the content field. Its hash check has no
// source extension filter, and only the explicit path identifies a manifest.
function analyzeEditor(toolInput, cwd) {
  const command = editorCommand(toolInput);
  if (DSH_EDITOR_READ_COMMANDS.has(command)) {
    return { mutability: 'read', hashIntent: false, dependencyIntent: false, affectedPaths: [] };
  }
  const create = command === 'create';
  const content = create ? toolInput?.file_text : toolInput?.new_str;
  const manifestPath = normalizePath(toolInput?.path, cwd);
  return {
    mutability: 'write',
    hashIntent: containsHashApi(content),
    dependencyIntent: create
      ? manifestDependencyIntent(manifestPath, content)
      : manifestEditDependencyIntent(manifestPath, toolInput?.old_str, content),
    affectedPaths: extractAffectedPaths('str_replace_editor', toolInput, cwd)
  };
}

function analyzeDshTool(toolName, toolInput, cwd) {
  const name = normalizeToolName(toolName);
  if (name === 'apply_patch') {
    const { text, affectedPaths } = dshPatchDetails(toolInput, cwd);
    return analyzePatch(text, affectedPaths);
  }
  if (name === 'write' || name === 'edit') {
    const filePath = toolInput && (toolInput.file_path || toolInput.path);
    // Manifest detection accepts normalized hints. File authorization needs
    // the literal target, including quotes and platform-specific separators.
    const manifestPath = normalizePath(filePath, cwd);
    const dependencyIntent = name === 'write'
      ? manifestDependencyIntent(manifestPath, toolInput && toolInput.content)
      : manifestEditDependencyIntent(manifestPath, toolInput && toolInput.old_string, toolInput && toolInput.new_string);
    return analyzeFile({
      filePath, content: inputText(toolInput), affectedPath: normalizeLiteralPath(filePath, cwd), dependencyIntent
    });
  }
  if (isEditorTool(name)) return analyzeEditor(toolInput, cwd);
  const nativeShell = isShellTool(name);
  if (nativeShell || isLegacyShellName(name)) {
    const analysis = analyzeShellInput(toolInput);
    const { mutability, hashIntent } = analysis;
    const affectedPaths = extractAffectedPaths(name, toolInput, cwd, mutability);
    if (nativeShell) return { ...analysis, affectedPaths };
    return { mutability, hashIntent, dependencyIntent: false, affectedPaths };
  }

  // The legacy name controls whether a path hint is evidence, even when
  // DSH gives the tool a different role (e.g. send_message is control).
  const fallback = classifyLegacyTool(name, toolInput);
  return {
    mutability: nativeMutability(name, toolInput) ?? fallback,
    hashIntent: false,
    dependencyIntent: false,
    affectedPaths: extractAffectedPaths(name, toolInput, cwd, fallback)
  };
}

function detectHashIntent(toolName, toolInput) {
  return analyzeDshTool(toolName, toolInput).hashIntent;
}

function detectDependencyIntent(toolName, toolInput, cwd) {
  return analyzeDshTool(toolName, toolInput, cwd).dependencyIntent;
}

module.exports = {
  DSH_CONTROL_TOOLS,
  setRunCodeBindingOnly,
  DSH_DELEGATE_TOOLS,
  DSH_READ_TOOLS,
  analyzeDshTool,
  classifyDshTool,
  detectDependencyIntent,
  detectHashIntent,
  extractAffectedPaths,
  isShellTool,
  // The harness `workflow` tool has no bounded fan-out argument, so a directive
  // that caps delegation cannot be proven for it.
  isUnboundedDelegation: (toolName) => normalizeToolName(toolName) === 'workflow',
  normalizePath
};
