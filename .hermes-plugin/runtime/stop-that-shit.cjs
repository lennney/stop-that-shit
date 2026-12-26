// GENERATED FILE — DO NOT EDIT. Build with: npm run hermes:build
// Generated from the src/ module graph by scripts/build-hermes-plugin.cjs.
'use strict';

const __modules = {
"package.json": function(module, exports, __require) {
module.exports = {"version":"0.3.1"};
},
"src/adapters/hermes-hooks.cjs": function(module, exports, __require) {
'use strict';

const { PROTOCOL_VERSION } = __require("src/control-protocol.cjs");
const { handleControlEvent } = __require("src/controller.cjs");
const { readState } = __require("src/state.cjs");
const { parseContractPrompt } = __require("src/contracts.cjs");
const {
  analyzeHermesTool,
  countHermesDelegation
} = __require("src/adapters/hermes-tool-classifier.cjs");
const { optionalIdentifier } = __require("src/adapters/lifecycle-fields.cjs");

const EVENT_KIND = {
  pre_llm_call: 'prompt.submit',
  pre_tool_call: 'action.before',
  post_tool_call: 'action.after',
  subagent_start: 'subagent.start',
  subagent_stop: 'subagent.stop',
  on_session_end: 'session.end'
};

// Timeout and interruption can both be reported while a worker is alive.
const SETTLED_CHILD_STATUSES = new Set(['completed', 'failed', 'error']);

function delegationResult(id, result) {
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { return { id, lifecycle: 'unknown' }; }
  }
  if (result?.status === 'dispatched' && result.mode === 'background') {
    const action = { id, lifecycle: 'running' };
    if (Array.isArray(result.subagent_ids)) {
      action.agentAliases = result.subagent_ids.filter(alias => typeof alias === 'string' && alias);
    }
    return action;
  }
  const entries = result?.results;
  const joined = Array.isArray(entries) && entries.length
    && entries.every(entry => SETTLED_CHILD_STATUSES.has(entry?.status));
  return { id, lifecycle: joined ? 'joined' : 'unknown' };
}

function telegramPrompt(text, extra) {
  if (!['group', 'dm'].includes(extra.telegram_chat)) return null;
  const examples = extra.telegram_examples || [];
  if (extra.telegram_chat === 'dm' && !examples.length) return text;
  // Telegram offsets and JS string indices both count UTF-16 code units.
  // Leave separators in place so an example cannot create a new instruction.
  let prose = text;
  if (examples.length) {
    const units = text.split('');
    for (const [start, size] of examples) units.fill('\uFFFC', start, start + size);
    prose = units.join('');
  }
  // A shared chat can tighten an existing contract with ordinary prose.
  // Only a formal directive can widen it. Classify without prior authority
  // so an imperative like "Implement ..." cannot promote a review.
  const parsed = parseContractPrompt(prose);
  if (!parsed.directive) {
    return parsed.correction && ['review', 'answer', 'monitor'].includes(parsed.contract.mode) ? prose : null;
  }
  // Formatting may start in the task text, including the space after a colon.
  // Check the separator in the original message before trusting the head.
  if (examples.length) {
    const first = text.trimStart();
    const separator = /--|:(?=\s|$)|\n/.exec(first);
    const end = separator ? text.length - first.length + separator.index + separator[0].length : text.length;
    if (examples.some(([start]) => start < end)) return null;
  }
  return text;
}

function toControlEvent(input) {
  if (!input || typeof input !== 'object') return null;
  const kind = EVENT_KIND[input.hook_event_name];
  if (!kind) return null;

  const extra = input.extra && typeof input.extra === 'object' ? input.extra : {};
  const event = {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind,
    sessionId: String(input.session_id || extra.parent_session_id || ''),
    turnId: extra.turn_id || extra.parent_turn_id || input.turn_id || null,
    host: {
      family: 'hermes-agent',
      model: input.model || extra.model || null,
      permissionMode: null,
      agentId: null,
      agentType: null
    }
  };

  if (kind === 'prompt.submit') {
    event.prompt = String(extra.user_message || '');
    if (extra.platform === 'telegram') {
      event.prompt = telegramPrompt(event.prompt, extra);
      if (event.prompt === null) return null;
    }
    // Hermes supplies a fresh turn ID to the main CLI callback. A parent
    // fallback, delegated prompt or tool callback cannot identify that user.
    if (extra.platform === 'cli' && !extra.is_subagent && !extra.synthetic
        && !extra.parent_session_id && !extra.parent_turn_id && !extra.parent_subagent_id
        && typeof input.session_id === 'string' && input.session_id.trim()
        && typeof extra.user_message === 'string' && typeof extra.turn_id === 'string' && extra.turn_id.trim()) {
      event.userMessageId = extra.turn_id;
    }
  }

  if (kind === 'action.before') {
    const analysis = analyzeHermesTool(input.tool_name, input.tool_input, input.cwd);
    const actionId = optionalIdentifier(input.tool_call_id, extra.tool_call_id);
    if (analysis.mutability === 'delegate' && !actionId) return null;
    event.action = {
      id: actionId,
      name: String(input.tool_name || 'unknown'),
      input: input.tool_input,
      ...analysis,
      delegationCount: countHermesDelegation(input.tool_name, input.tool_input),
      cwd: input.cwd,
      unboundedDelegation: false
    };
  }

  if (kind === 'action.after') {
    if (input.tool_name !== 'delegate_task') return null;
    const actionId = optionalIdentifier(input.tool_call_id, extra.tool_call_id);
    if (!actionId) return null;
    event.action = delegationResult(actionId, extra.result);
  }

  if (kind === 'subagent.start' || kind === 'subagent.stop') {
    if (kind === 'subagent.stop' && !SETTLED_CHILD_STATUSES.has(extra.child_status)) return null;
    if (kind === 'subagent.start') {
      const alias = optionalIdentifier(extra.child_subagent_id, input.child_subagent_id);
      if (alias) event.agentAlias = alias;
    }
    const agentId = extra.child_session_id
      || input.child_session_id
      || extra.child_subagent_id
      || input.child_subagent_id
      || null;
    const normalizedAgentId = optionalIdentifier(agentId);
    if (normalizedAgentId) event.agentId = normalizedAgentId;
  }

  return event;
}

function directiveErrorText(error) {
  return `Stop That Shit directive rejected (${error.code}): ${error.message} `
    + 'The previous contract is unchanged. Tools are paused until you submit a corrected instruction.';
}

function fromControlResult(result, kind) {
  if (!result || result.kind === 'none') return null;
  if (result.kind === 'prompt-error') return { context: directiveErrorText(result.error) };
  if (result.kind === 'context') {
    if (['subagent.start', 'subagent.stop', 'session.end'].includes(kind)) return null;
    return { context: result.text };
  }
  if (result.kind === 'deny') return { action: 'block', message: result.message };
  return null;
}

function handleHermesHook(input, options = {}) {
  const event = toControlEvent(input);
  if (!event) return null;
  // pre_llm_call can add context but cannot reject a user turn. Keep invalid
  // input from executing through the existing pre_tool_call block response.
  if (event.kind === 'action.before') {
    const error = readState(event.sessionId, options.dataDir).directiveError;
    if (error) return { action: 'block', message: directiveErrorText(error) };
  }
  const result = handleControlEvent(event, options);
  const output = fromControlResult(result, event.kind);
  if (event.kind === 'prompt.submit' && result.kind !== 'prompt-error') {
    const error = readState(event.sessionId, options.dataDir).directiveError;
    if (error) return { context: directiveErrorText(error) + (output ? `\n${output.context}` : '') };
  }
  return output;
}

module.exports = {
  fromControlResult,
  handleHermesHook,
  toControlEvent
};

},
"src/adapters/hermes-tool-classifier.cjs": function(module, exports, __require) {
'use strict';

const nodePath = require('node:path');
const { manifestEditDependencyIntent, manifestDependencyIntent, patchDependencyIntent } = __require("src/manifest-dependencies.cjs");
const { analyzeFile, inputText, isWindowsAbsolute } = __require("src/tool-facts.cjs");
const { analyzeShellInput, classifyShell } = __require("src/shell-analysis.cjs");
const { isLegacyShellName } = __require("src/legacy-tool-names.cjs");
const { detectHashIntent: detectToolHashIntent, patchHashIntent } = __require("src/hash-intent.cjs");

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

},
"src/adapters/lifecycle-fields.cjs": function(module, exports, __require) {
'use strict';

const ASYNC_FIELDS = [
  'async_launched',
  'asyncLaunched',
  'run_in_background',
  'runInBackground',
  'background'
];

function readAsyncLaunched(...sources) {
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const field of ASYNC_FIELDS) {
      if (typeof source[field] === 'boolean') return source[field];
    }
  }
  return null;
}

function optionalIdentifier(...values) {
  return values.find((value) => typeof value === 'string' && value.trim()) || null;
}

module.exports = { optionalIdentifier, readAsyncLaunched };

},
"src/approval-record.cjs": function(module, exports, __require) {
'use strict';

const path = require('node:path');
const { isTaskId } = __require("src/contracts.cjs");

function canonicalPath(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function validHandoffMetadata(handoff, tempRoot) {
  if (!handoff || typeof handoff !== 'object' || Array.isArray(handoff)
      || handoff.version !== 1 || typeof handoff.path !== 'string' || !path.isAbsolute(handoff.path)
      || typeof handoff.tempRoot !== 'string' || !path.isAbsolute(handoff.tempRoot)
      || !/^[a-f0-9]{64}$/.test(handoff.sha256 || '')
      || !handoff.identity || typeof handoff.identity !== 'object' || Array.isArray(handoff.identity)
      || !['dev', 'ino', 'birthtimeNs'].every(key => typeof handoff.identity[key] === 'string' && /^\d+$/.test(handoff.identity[key]))) return false;
  const root = path.resolve(handoff.tempRoot);
  const file = path.resolve(handoff.path);
  if (!tempRoot) return false;
  const expectedRoot = path.join(tempRoot, 'stop-that-shit-handoffs');
  return canonicalPath(root) === canonicalPath(expectedRoot)
    && canonicalPath(path.dirname(file)) === canonicalPath(root)
    && /^\.sts-dependency-[a-f0-9]{64}\.handoff$/.test(path.basename(file));
}

function isLiveApproval(record, { now, tempRoot }) {
  return record && typeof record === 'object'
    && (!Object.hasOwn(record, 'taskId') || isTaskId(record.taskId))
    && /^[a-f0-9]{64}$/.test(record.digest || '')
    && /^evt_[0-9a-f-]{36}$/.test(record.eventId || '')
    && typeof record.questionPrefix === 'string' && Buffer.byteLength(record.questionPrefix, 'utf8') <= 8192
    && Array.isArray(record.argv) && record.argv.every(arg => typeof arg === 'string')
    && record.manager && ['node', 'native'].includes(record.manager.kind)
    && record.manager.entry && typeof record.manager.entry.path === 'string'
    && (record.manager.kind !== 'node' || record.manager.executable && typeof record.manager.executable.path === 'string')
    && (record.status === 'pending' || typeof record.question === 'string' && Buffer.byteLength(record.question, 'utf8') <= 8192)
    && (record.status === 'issued' ? validDecisionAction(record.approvedAction)
      : record.proposedAction === undefined || validDecisionAction(record.proposedAction))
    && typeof record.deniedActionId === 'string' && record.deniedActionId.length > 0
    && (record.status === 'pending' || typeof record.questionId === 'string'
      && typeof record.questionCallId === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(record.questionCallId))
    && (record.questionToolName === undefined || ['request_user_input_async', 'request_user_input'].includes(record.questionToolName))
    && (record.questionToolName !== 'request_user_input' || typeof record.syncQuestionId === 'string'
      && /^[A-Za-z0-9_-]{1,256}$/.test(record.syncQuestionId)
      && /^[a-f0-9]{64}$/.test(record.syncQuestionDigest || '')
      && typeof record.syncRegistrationCwd === 'string' && path.isAbsolute(record.syncRegistrationCwd))
    && Number.isSafeInteger(record.proposalExpires) && Number.isSafeInteger(record.expires)
    && (record.scopeAgentId === undefined || typeof record.scopeAgentId === 'string'
      && record.scopeAgentId.trim() && Buffer.byteLength(record.scopeAgentId, 'utf8') <= 4096
      && /^[a-f0-9]{64}$/.test(record.policyDigest || ''))
    && (['pending', 'question'].includes(record.status) ? record.proposalExpires : record.expires) > now
    && ['pending', 'question', 'approved', 'issued', 'consumed'].includes(record.status)
    && (record.status !== 'issued' || validHandoffMetadata(record.handoff, tempRoot)
      && (record.taskId === undefined || record.handoff.bindsDecision === true));
}

function validDecisionAction(action) {
  return action && typeof action === 'object' && !Array.isArray(action)
    && ['read', 'write', 'delegate', 'control', 'unknown'].includes(action.mutability)
    && (action.analysisReason === undefined || action.analysisReason === null || typeof action.analysisReason === 'string')
    && typeof action.hashIntent === 'boolean'
    && (action.reachability === undefined || action.reachability === null || ['reachable', 'unreachable'].includes(action.reachability))
    && (action.authorization === undefined || action.authorization === null || typeof action.authorization === 'string')
    && Array.isArray(action.affectedPaths) && action.affectedPaths.length <= 128
    && action.affectedPaths.every(value => typeof value === 'string' && value.length <= 8192)
    && typeof action.cwd === 'string' && path.isAbsolute(action.cwd)
    && (action.unboundedDelegation === undefined || typeof action.unboundedDelegation === 'boolean')
    && (action.delegationLifecycleUnproven === undefined || typeof action.delegationLifecycleUnproven === 'boolean');
}

module.exports = { canonicalPath, isLiveApproval, validDecisionAction, validHandoffMetadata };

},
"src/approval-reply.cjs": function(module, exports, __require) {
'use strict';

// Hosts without interactive approval still acknowledge a recognizable reply
// as unavailable. Recognition by itself can never authorize an operation.
const PROPOSAL_PREFIX = 'Allow this controlled child operation once';

function hasReplyMarker(text) {
  return text.includes('<send_user_message_question_reply>');
}

function isNativeReply(action) {
  return action.name === 'request_user_input';
}

function approvalReply(record, text) {
  if (record?.questionToolName === 'request_user_input') return null;
  const match = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(text);
  if (!match) return null;
  let data;
  try { data = JSON.parse(match[1]); } catch { return null; }
  if (!Array.isArray(data)) return null;
  const related = data.some(item => item && typeof item === 'object' && !Array.isArray(item)
    && (typeof item.question === 'string' && item.question.startsWith(PROPOSAL_PREFIX)
      || typeof record?.questionId === 'string' && item.questionItemId === record.questionId));
  return related ? data : null;
}

function clearIncompatibleApproval(state) {
  const { mode, level, dependencyPolicy } = state.contract;
  if (mode !== 'change' || level !== 'guard' || dependencyPolicy !== 'ask') state.actionApproval = null;
}

function applyPromptReply(state, text, gate) {
  const items = approvalReply(state.actionApproval, text);
  clearIncompatibleApproval(state);
  if (!items) return null;
  const reply = gate?.reply(state, items);
  if (reply?.status === 'approved') {
    return `One-time approval is available for ${reply.eventId} in ${reply.targetCwd}. Retry the same operation; session deps=ask remains unchanged.`;
  }
  if (reply?.status === 'denied') {
    return `One-time approval for ${reply.eventId} was denied. No operation was authorized; session deps=ask remains unchanged.`;
  }
  return 'No one-time approval was accepted: the question is unavailable, expired or does not match. The dependency policy is unchanged.';
}

module.exports = { PROPOSAL_PREFIX, approvalReply, applyPromptReply, clearIncompatibleApproval, hasReplyMarker, isNativeReply };

},
"src/contract-transition.cjs": function(module, exports, __require) {
'use strict';

const { MODES, LEVELS, HASH_POLICIES, SCOPE_POLICIES, isTaskId } = __require("src/contracts.cjs");

const modes = new Set(['unconfirmed', ...MODES]);
const hosts = new Set(['codex', 'claude-code', 'deepseek-harness', 'opencode', 'pi', 'omp', 'hermes-agent', 'other']);
const sources = new Set(['default', 'directive', 'natural-explicit', 'explicit-stop', 'host', 'recovery', 'other']);
const count = value => Number.isSafeInteger(value) && value >= 0;
const changeValues = new Map([
  ['mode', value => modes.has(value)], ['level', value => LEVELS.has(value)],
  ['agents', count], ['deps', value => SCOPE_POLICIES.has(value)],
  ['hash', value => HASH_POLICIES.has(value)], ['files', value => value === 'unbounded' || count(value)]
]);

function hostFamily(event) {
  return hosts.has(event.host?.family) ? event.host.family : 'other';
}

function rules(paths) {
  return Array.isArray(paths) ? [...new Set(paths)].sort() : null;
}

// Build the metadata inside the update, append it only after a successful
// save. A reset can change identity while every visible setting stays equal.
function contractTransition(previous, current, options = {}) {
  const newTask = previous.taskId !== current.taskId;
  if (previous.taskId !== undefined && !isTaskId(previous.taskId)
      || newTask && !isTaskId(current.taskId)) throw new TypeError('Invalid task transition');
  const changes = {};
  const fields = { mode: 'mode', level: 'level', agentBudget: 'agents', hashPolicy: 'hash', dependencyPolicy: 'deps' };
  for (const [field, key] of Object.entries(fields)) {
    if (previous[field] !== current[field]) changes[key] = { from: previous[field], to: current[field] };
  }
  const before = rules(previous.allowedPaths);
  const after = rules(current.allowedPaths);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    changes.files = { from: before?.length ?? 'unbounded', to: after?.length ?? 'unbounded' };
  }
  if (!newTask && !Object.keys(changes).length) return null;
  return {
    occurredAt: (options.now ? options.now() : new Date()).toISOString(),
    previousMode: previous.mode, nextMode: current.mode,
    source: sources.has(current.source) ? current.source : 'other', changes, newTask
  };
}

function readChanges(row) {
  if (row.schemaVersion === 1) return { mode: { from: row.previousMode, to: row.nextMode } };
  if (typeof row.newTask !== 'boolean' || !row.changes
      || typeof row.changes !== 'object' || Array.isArray(row.changes)) return null;
  const changes = {};
  for (const [key, delta] of Object.entries(row.changes)) {
    const valid = changeValues.get(key);
    if (!valid || !delta || !valid(delta.from) || !valid(delta.to)) return null;
    changes[key] = { from: delta.from, to: delta.to };
  }
  if (changes.mode ? changes.mode.from !== row.previousMode || changes.mode.to !== row.nextMode
    : row.previousMode !== row.nextMode) return null;
  return changes;
}

function readTransition(row) {
  if (![1, 2].includes(row?.schemaVersion) || row.eventKind !== 'prompt.submit'
      || typeof row.occurredAt !== 'string'
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(row.occurredAt)
      || !Number.isFinite(Date.parse(row.occurredAt))
      || !modes.has(row.previousMode) || !modes.has(row.nextMode)
      || !hosts.has(row.hostFamily) || !sources.has(row.source)
      || row.agentKey !== undefined && (typeof row.agentKey !== 'string' || !/^[0-9a-f]{24}$/.test(row.agentKey))) return null;
  const changes = readChanges(row);
  if (!changes) return null;
  return {
    kind: 'contract', occurredAt: row.occurredAt, hostFamily: row.hostFamily, source: row.source,
    ...(row.agentKey ? { agentKey: row.agentKey } : {}),
    changes, newTask: row.schemaVersion === 2 && row.newTask
  };
}

module.exports = { contractTransition, hostFamily, readTransition };

},
"src/contracts.cjs": function(module, exports, __require) {
'use strict';

const { posix } = require('node:path');
const MODES = new Set(['answer', 'review', 'change', 'monitor', 'open']);
const LEVELS = new Set(['watch', 'guard', 'lock', 'off']);
const HASH_POLICIES = new Set(['deny', 'ask', 'allow']);
const SCOPE_POLICIES = new Set(['deny', 'ask', 'allow']);
const DEFAULT_AGENT_LIMIT = Number.MAX_SAFE_INTEGER;

function defaultContract() {
  return {
    mode: 'unconfirmed',
    level: 'watch',
    agentBudget: DEFAULT_AGENT_LIMIT,
    hashPolicy: 'deny',
    allowedPaths: null,
    dependencyPolicy: 'ask',
    source: 'default'
  };
}

function controlState(contract) {
  if (contract.level === 'off') return 'off';
  return contract.level === 'watch' ? 'observing' : 'armed';
}

function directiveHead(prompt, matchEnd) {
  const tail = prompt.slice(matchEnd).replace(/^[ \t]+/, '');
  const boundaries = [tail.indexOf('--'), tail.search(/:(?=\s|$)/), tail.indexOf('\n')]
    .filter((index) => index >= 0);
  const end = boundaries.length ? Math.min(...boundaries) : tail.length;
  return tail.slice(0, end).trim();
}

function directiveTokens(prompt) {
  // A directive starts the first non-empty line, outside quoted/code content.
  // Four spaces or a tab denote an indented code example, not an invocation.
  const mention = /^(?:[ \t]*\r?\n)* {0,3}(?:\$(?:stop-that-shit:)?stop-that-shit|\[@Stop That Shit\]\(plugin:\/\/stop-that-shit@stop-that-shit\)|\[\$stop-that-shit(?::stop-that-shit)?\]\((?:[a-z]:[\\/]|\/)[^)\r\n]*[\\/]skills[\\/]stop-that-shit[\\/]SKILL\.md\))(?=$|[\s,:])/i.exec(prompt);
  if (!mention) return null;

  const head = directiveHead(prompt, mention.index + mention[0].length);
  return head.split(/[\s,]+/).map((token) => token.trim()).filter(Boolean);
}

function requestsTaskSwitch(prompt) {
  return directiveTokens(prompt)?.[0]?.toLowerCase() === 'new';
}

function parseDirective(prompt) {
  const tokens = directiveTokens(prompt);
  if (!tokens) return null;
  const parsed = { mentioned: true, error: null, warning: null };
  if (tokens[0]?.toLowerCase() === 'new') {
    parsed.newTask = true;
    tokens.shift();
  }

  function setField(field, value, token) {
    if (Object.hasOwn(parsed, field) && JSON.stringify(parsed[field]) !== JSON.stringify(value)) {
      parsed.error = {
        code: 'CONFLICTING_DIRECTIVE', token,
        message: `Conflicting values for ${field}. Submit one value per directive field.`
      };
    } else {
      parsed[field] = value;
    }
  }

  for (const rawToken of tokens) {
    if (parsed.error) break;
    const token = rawToken.toLowerCase();
    if (MODES.has(token) || LEVELS.has(token)) {
      setField(MODES.has(token) ? 'mode' : 'level', token, rawToken);
      continue;
    }
    const agents = /^agents(?:=(.*))?$/i.exec(rawToken);
    if (agents) {
      const value = parseAgentLimit(agents[1]);
      if (value === null) parsed.error = invalidAgentLimit(rawToken);
      else setField('agentBudget', value, rawToken);
      continue;
    }
    if (/^(?:total-agents|concurrent-agents)(?:=|$)/i.test(rawToken)) {
      parsed.error = {
        code: 'UNSUPPORTED_AGENT_DIRECTIVE',
        token: rawToken,
        message: 'Use agents=N to set the maximum number of concurrently active subagents.'
      };
      break;
    }
    const policy = /^(hash|deps)=(deny|ask|allow)$/.exec(token);
    if (policy) {
      setField(policy[1] === 'hash' ? 'hashPolicy' : 'dependencyPolicy', policy[2], rawToken);
      continue;
    }
    const files = /^files=(.*)$/i.exec(rawToken);
    if (files) {
      setField('allowedPaths', files[1].split('|').map((value) => value.replace(/\\/g, '/')).filter(Boolean), rawToken);
      continue;
    }
    parsed.error = {
      code: 'INVALID_DIRECTIVE_TOKEN', token: rawToken,
      message: 'Unknown directive field. Put task text after -- or on the next line.'
    };
  }

  if (parsed.newTask && !parsed.mode && !parsed.error) {
    parsed.error = { code: 'NEW_TASK_MODE_REQUIRED', message: 'Choose a task mode, for example $stop-that-shit new review.' };
  }
  return parsed;
}

function parseAgentLimit(value) {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function invalidAgentLimit(token) {
  return {
    code: 'INVALID_AGENT_LIMIT',
    token,
    message: `${token} must be a non-negative safe integer.`
  };
}

function correctionProse(prompt) {
  if (!/[\r\n>`~"'“‘「『]|^(?: {4}|\t)/.test(prompt)) return prompt.trim();
  let fence = null;
  // Keep a separator: removing an example must not join words into a new
  // instruction, or expose a quoted "fix" as the start of the user's prompt.
  const omitted = '\uFFFC';
  return prompt.split(/\r?\n/).map((line) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      return omitted;
    }
    if (/^(?: {0,3}>| {4}|\t)/.test(line)) return omitted;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open && (open[1][0] !== '`' || !line.slice(open[0].length).includes('`'))) {
      fence = open[1];
      return omitted;
    }
    return line;
  }).join('\n')
    .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, omitted)
    .replace(/"(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}\\])'[\s\S]*?(?<!\\)'(?![\p{L}\p{N}])|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』/gu, omitted)
    .trim();
}

function naturalCorrection(text, previous) {
  // A mail reply constraint is local to the reply. Keep independent user
  // restrictions, including a standalone stop line next to the preamble.
  const taskText = text.replace(
    /\bwhen you (?:answer|reply to) (?:[\w-]+[ \t]+)?(?:mail|messages?),[ \t]+answer only what (?:it asks|they ask)\b/gi, ' '
  );
  const hasMailRule = taskText !== text;
  const stop = /^(?:stop|stop now|停止|停下来)[.!。！\s]*$/i;
  if (stop.test(text) || (hasMailRule && text.split('\n').some(line => stop.test(line.trim())))) {
    return { mode: 'answer', source: 'explicit-stop' };
  }
  if (/\breview only\b|\b(?:do not|don't) (?:edit|change|fix) (?:anything|the (?:repo|repository|files?|code))\b/i.test(text)
      || /(?:^|[\n，,。.!！；;])[ \t]*(?:(?:请你|你|请|注意[：:]?|这次|本次|现在|接下来|先)[ \t]*)*(?:只审查|只看不改|不要修改(?:任何|代码|文件))/u.test(text)) {
    return { mode: 'review', source: 'natural-explicit' };
  }
  if (/\banswer only\b|只回答/i.test(taskText)) {
    return { mode: 'answer', source: 'natural-explicit' };
  }
  // A standalone observation instruction changes authority. An object such as
  // "只观察实际定时轮次" limits what to inspect, not what the task may change.
  if (/\bmonitor only\b/i.test(text)
      || /(?:^|[\n，,。.!！；;：:])[ \t]*(?:(?:请|继续|这次|本次|现在|接下来|先)[ \t]*)*只(?:监控|观察)(?:[ \t]*(?:即可|就好|就行|一下))?[ \t]*(?=$|[\n，,。.!！；;])/u.test(text)) {
    return { mode: 'monitor', source: 'natural-explicit' };
  }

  const wasNonMutating = ['answer', 'review', 'monitor'].includes(previous.mode);
  const explicitChange = /^(?:please\s+)?(?:fix|implement|change|apply|patch)\b|^(?:请)?(?:修复|修改|实现|应用补丁)|^把.+(?:修复|修改|改掉)/i.test(text);
  // Ignoring a mail rule must not make a worker preamble grant write access.
  if (wasNonMutating && explicitChange && !hasMailRule) {
    return { mode: 'change', source: 'natural-explicit' };
  }

  return null;
}

function unarmedDirectiveWarning(prompt, prose) {
  // Report an unquoted standalone directive without treating it as authority.
  // Host-generated prefixes and user introductions cannot be distinguished
  // from this text alone, so neither is removed to make a directive eligible.
  const mention = /^ {0,3}(?:\$stop-that-shit(?=$|[\s,:])|\[(?:@Stop That Shit|\$stop-that-shit(?::stop-that-shit)?)\]\([^)\r\n]*\))/im;
  if (!mention.test(prose) && !/\$stop-that-shit(?:\s|:)[^\r\n]*\bdeps=(?:allow|ask|deny)\b/i.test(prompt)) return null;
  return {
    code: 'DIRECTIVE_NOT_ARMED',
    message: 'DIRECTIVE_NOT_ARMED: a Stop That Shit directive was not applied because it does not start the first non-empty line of the received prompt. Send the directive first in a separate message and check $stop-that-shit status before continuing.'
  };
}

function validAgentBudget(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isTaskId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}

function normalizeContract(previousContract) {
  const supplied = previousContract && typeof previousContract === 'object' ? previousContract : {};
  if (Object.hasOwn(supplied, 'taskId') && !isTaskId(supplied.taskId)) throw new SyntaxError('Invalid task identity');
  const previous = { ...defaultContract(), ...supplied };
  const suppliedAgentBudget = validAgentBudget(supplied.agentBudget);
  const concurrentAgentBudget = validAgentBudget(supplied.concurrentAgentBudget);
  const totalAgentBudget = validAgentBudget(supplied.totalAgentBudget);
  previous.agentBudget = suppliedAgentBudget
    ?? (concurrentAgentBudget !== null && concurrentAgentBudget !== DEFAULT_AGENT_LIMIT
      ? concurrentAgentBudget
      : totalAgentBudget !== null && totalAgentBudget !== DEFAULT_AGENT_LIMIT
        ? totalAgentBudget
        : DEFAULT_AGENT_LIMIT);
  delete previous.totalAgentBudget;
  delete previous.concurrentAgentBudget;
  delete previous.agentsUsed;
  return previous;
}

const MODE_AUTHORITY = new Map([
  ['answer', 0], ['review', 0], ['monitor', 0],
  // Unconfirmed is absence of a child mode restriction, never a Guard bypass.
  ['change', 2], ['open', 2], ['unconfirmed', 3]
]);
const LEVEL_AUTHORITY = new Map([
  ['lock', 0], ['guard', 1], ['watch', 2], ['off', 3]
]);
const POLICY_AUTHORITY = new Map([
  ['deny', 0], ['ask', 1], ['allow', 2]
]);

function narrowerScalar(parent, child, authority) {
  const parentRank = authority.get(parent);
  const childRank = authority.get(child);
  if (parentRank === undefined) return child;
  if (childRank === undefined) return parent;
  return childRank < parentRank ? child : parent;
}

function isSimplePath(value) {
  return typeof value === 'string' && value.length > 0 && !/\\|\/\/|\/$|(?:^|\/)\.{1,2}(?:\/|$)/.test(value);
}

function normalizeBoundaryPattern(value) {
  if (isSimplePath(value)) return value;
  return posix.normalize(String(value || '').replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/+$/, '');
}

// Index one policy per comparison. A file named "src" cannot authorize "src/**".
function pathMatcher(rules) {
  const files = new Set(), trees = new Set();
  for (const rule of rules) {
    if (rule === '**') return () => true;
    if (rule.endsWith('/**')) trees.add(rule.slice(0, -3));
    else files.add(rule);
  }
  return (path, pattern = false) => {
    if (pattern && (!path || path === '**')) return false;
    if (pattern && path.endsWith('/**') && path !== '/**') path = path.slice(0, -3);
    else if (files.has(path)) return true;
    if (!trees.size) return false;
    for (;;) {
      if (trees.has(path)) return true;
      const slash = path.lastIndexOf('/');
      if (slash < 0) return false;
      path = path.slice(0, slash);
    }
  };
}

function boundaryContains(container, candidate) {
  return pathMatcher([normalizeBoundaryPattern(container)])(normalizeBoundaryPattern(candidate), true);
}

function narrowerPaths(parent, child) {
  if (parent === null) return child;
  if (child === null) return parent;
  const parents = parent.map(normalizeBoundaryPattern), children = child.map(normalizeBoundaryPattern);
  const inParent = pathMatcher(parents), inChild = pathMatcher(children);
  // Keep original spellings and child-first order, even for equivalent paths.
  return [...new Set([...child.filter((_, i) => inParent(children[i], true)),
    ...parent.filter((_, i) => inChild(parents[i], true))])];
}

function widensFileBoundary(previous, next) {
  if (previous === null) return false;
  if (!Array.isArray(next)) return true;
  const inside = pathMatcher(previous.map(normalizeBoundaryPattern));
  return next.some(pattern => !inside(normalizeBoundaryPattern(pattern), true));
}

function narrowContract(parentContract, childContract) {
  const parent = normalizeContract(parentContract);
  const child = normalizeContract(childContract);
  if (parent.level === 'off') return { ...parent };
  // A pristine child has not added policy. Default root protections are not
  // implicit child restrictions on explicitly authorized parent work.
  const defaults = defaultContract();
  if (child.source === 'default' && Object.keys(defaults).every(key => child[key] === defaults[key])) {
    return { ...parent };
  }
  return intersectPolicy(parent, child);
}

// Intersect two normalized policies without granting authority or importing
// the proposed task identity. Child inheritance handles its own defaults.
function intersectPolicy(parent, child) {
  const limited = {
    ...child,
    mode: narrowerScalar(parent.mode, child.mode, MODE_AUTHORITY),
    level: narrowerScalar(parent.level, child.level, LEVEL_AUTHORITY),
    agentBudget: Math.min(parent.agentBudget, child.agentBudget),
    hashPolicy: narrowerScalar(parent.hashPolicy, child.hashPolicy, POLICY_AUTHORITY),
    allowedPaths: narrowerPaths(parent.allowedPaths, child.allowedPaths),
    dependencyPolicy: narrowerScalar(parent.dependencyPolicy, child.dependencyPolicy, POLICY_AUTHORITY)
  };
  if (parent.taskId === undefined) delete limited.taskId;
  else limited.taskId = parent.taskId;
  return limited;
}

function parseContractPrompt(prompt, previousContract = defaultContract()) {
  const previous = normalizeContract(previousContract);
  const text = String(prompt || '');
  const directive = parseDirective(text);
  const prose = correctionProse(text);
  const correction = naturalCorrection(prose, previous);
  if (directive?.error) {
    return {
      contract: previous, changed: false, directive: true,
      correction: Boolean(correction), warning: null, error: directive.error
    };
  }

  const next = directive?.newTask ? defaultContract() : previous;
  let changed = Boolean(directive?.newTask);
  const update = directive || correction;
  if (update) {
    for (const field of ['mode', 'level', 'agentBudget', 'hashPolicy', 'allowedPaths', 'dependencyPolicy']) {
      if (Object.hasOwn(update, field) && update[field] !== next[field]) {
        next[field] = update[field];
        changed = true;
      }
    }
    if (update.mode && !update.level && next.level === 'watch') {
      next.level = 'guard';
      changed = true;
    }
    next.source = directive ? 'directive' : correction.source;
  }
  if (next.mode === 'unconfirmed' && next.level !== 'off') next.level = 'watch';

  return {
    contract: next,
    changed,
    ...(directive?.newTask ? { newTask: true } : {}),
    directive: Boolean(directive),
    correction: Boolean(correction),
    warning: directive ? directive.warning : unarmedDirectiveWarning(text, prose),
    error: null
  };
}

module.exports = {
  HASH_POLICIES,
  SCOPE_POLICIES,
  LEVELS,
  MODES,
  DEFAULT_AGENT_LIMIT,
  defaultContract,
  controlState,
  isTaskId,
  boundaryContains,
  pathMatcher,
  isSimplePath,
  widensFileBoundary,
  narrowContract,
  intersectPolicy,
  normalizeContract,
  requestsTaskSwitch,
  parseContractPrompt
};

},
"src/control-format.cjs": function(module, exports, __require) {
'use strict';

const { controlState, defaultContract } = __require("src/contracts.cjs");
const { isShellAnalysisReason, SHELL_ANALYSIS_REASONS } = __require("src/control-protocol.cjs");
const { inspectDelegation } = __require("src/delegation-state.cjs");

const defaults = defaultContract();

function decisionResponse(result, options) {
  const denied = result.outcome === 'deny_and_explain' || result.outcome === 'require_user_approval';
  const responseOutcome = denied ? options.denialResponseOutcome || 'permission_deny_returned'
    : result.outcome === 'report_and_defer' ? 'context_returned' : 'none';
  return { denied, responseOutcome };
}

function runtimeCommand(prompt) {
  const match = /^(?:[ \t]*\r?\n)* {0,3}\$(?:stop-that-shit:)?stop-that-shit[ \t]+(status|timeline|runtime(?:[ \t]+all)?|explain[ \t]+(?:latest|(evt_[0-9a-f-]+))|label[ \t]+(evt_[0-9a-f-]+)[ \t]+(correct|incorrect|inconclusive))[ \t]*(?:\r?\n[ \t]*)*$/i.exec(prompt);
  if (!match) return null;
  const words = match[1].toLowerCase().split(/\s+/);
  if (words[1] === 'latest') return { name: 'explain', latest: true };
  return { name: words[0], all: words[1] === 'all', eventId: match[2] || match[3] || null, label: match[4] || null };
}

function contractFields(contract, summary) {
  const limit = Number.isSafeInteger(contract.agentBudget) && contract.agentBudget >= 0 ? contract.agentBudget : defaults.agentBudget;
  return `mode=${contract.mode}; agents=${summary.reservedUpperBound}/${limit} reserved${summary.unresolvedReasons.length ? '; count unproven' : ''}; hash=${contract.hashPolicy || defaults.hashPolicy}; deps=${contract.dependencyPolicy || defaults.dependencyPolicy}; files=${Array.isArray(contract.allowedPaths) ? contract.allowedPaths.join('|') : 'unbounded'}.`;
}

function contractContext(contract, delegation = {}, phase = 'active', directiveWarning = null, storageError = null) {
  if (contract.source === 'recovery' && storageError) return `${storageError.code}: ${storageError.message}`;
  if (contract.source === 'recovery') return 'STATE_DAMAGED: the saved contract is unavailable. Read-only recovery is active. Restore a known-good backup or start a new host session; the damaged file is preserved.';
  if (typeof delegation === 'string') {
    phase = delegation;
    delegation = {};
  }
  if (contract.level === 'off') {
    return [
      directiveWarning && directiveWarning.message ? `Warning: ${directiveWarning.message}` : null,
      'Stop That Shit is disabled for this session. No plugin decision is being enforced.'
    ].filter(Boolean).join(' ');
  }
  if (contract.mode === 'unconfirmed') {
    return [
      directiveWarning && directiveWarning.message ? `Warning: ${directiveWarning.message}` : null,
      'Stop That Shit is in watch-only mode because no task mode is confirmed.',
      'Use $stop-that-shit review for read-only work, or change for implementation. The default fast path relies on the Stop Ladder and does not claim a full machine contract.',
      'Do not claim that mutations are being blocked until a mode is confirmed.'
    ].filter(Boolean).join(' ');
  }

  return [
    directiveWarning && directiveWarning.message ? `Warning: ${directiveWarning.message}` : null,
    `Stop That Shit (${phase}): ${contractFields(contract, inspectDelegation(delegation))}`,
    'Stop Ladder: Is it requested? Is it necessary? What reachable evidence proves that? Would omission fail the current acceptance?',
    'Report real findings even when implementation is not authorized.',
    'Before expanding scope, name reachable evidence, failure if omitted, and the fact that changes the next action.',
    'Harness interception coverage is a guardrail, not a security boundary.'
  ].filter(Boolean).join(' ');
}

const FAMILY_NAMES = { I: 'INTENT', H: 'HASH', S: 'SCOPE', T: 'THRASH' };

function decisionMessage(result, contract, event, responseOutcome) {
  const observing = responseOutcome === 'context_returned';
  const executionDenial = responseOutcome === 'execution_denial_returned';
  const lines = [
    `${observing ? 'WATCH' : 'STOP'} / ${FAMILY_NAMES[result.family] || result.family || 'CONTROL'}`,
    observing
      ? 'Guard returned context; it did not deny the action.'
      : executionDenial ? 'Guard returned a pre-execution denial.' : 'Guard returned permission deny.',
    `Reason: ${result.reasonCode}`,
    ...(result.explanation ? [`Detail: ${result.explanation}`] : []),
    `Code: ${result.family}/${result.reasonCode}`,
    `State: ${controlState(contract).toUpperCase()} / ${contract.mode}`
  ];
  if (event) lines.push(`Event: ${event.eventId}`);
  if (result.nextStep) lines.push(`Next: ${result.nextStep}`);
  return lines.join('\n');
}

function statusText(state, agent) {
  const summary = inspectDelegation(state.delegation);
  return [
    'Stop That Shit status',
    ...(agent ? [`Agent: ${agent.agentId}`] : []),
    `State: ${controlState(state.contract).toUpperCase()} / ${state.contract.mode}`,
    contractFields(state.contract, summary),
    `Authority source: ${state.contract.source || 'unconfirmed'}`,
    ...(state.storageError ? [`${state.storageError.code}: ${state.storageError.message}`] : []),
    ...(state.directiveError ? [`Directive error: ${state.directiveError.code}: ${state.directiveError.message}`] : []),
    ...(summary.unresolvedReasons.length
      ? [`Unresolved activity: ${summary.unresolvedReasons.join(', ')}. A confirmed completion or a new host session is required; do not reset the ledger.`] : []),
    'Host effect: unobserved',
    'Use runtime for checked-action and Guard-response counts.'
  ].join('\n');
}

function runtimeSummaryText(runtime) {
  const { summary } = runtime;
  const labels = summary.labels;
  const lines = [
    'Stop That Shit runtime (host effect remains unobserved)',
    `Checked actions: ${summary.checkedActions}`,
    `Context responses: ${summary.contextResponses}`,
    `Permission-deny responses: ${summary.permissionDenyResponses}`
  ];
  if (summary.executionDenialResponses) {
    lines.push(`Execution-denial responses: ${summary.executionDenialResponses}`);
  }
  lines.push(
    `Labels: correct=${labels.correct}; incorrect=${labels.incorrect}; inconclusive=${labels.inconclusive}`,
    `Damaged records ignored: ${summary.damagedRecords}`
  );
  return lines.join('\n');
}

function damageLines(result) {
  return result.damagedRecords ? [`Damaged records ignored: ${result.damagedRecords}`] : [];
}

function displayLimit(value) {
  return value === defaults.agentBudget ? 'unlimited' : value ?? 'unrecorded';
}

function timelineText(timeline) {
  const lines = timeline.entries.map(entry => {
    const scope = entry.agentKey ? ` / child ${entry.agentKey}` : '';
    const prefix = `${entry.occurredAt}${scope} |`;
    if (entry.kind === 'intervention') {
      const { decision, eventId, label } = entry.event;
      return `${prefix} ${decision.reasonCode} · ${decision.responseOutcome} · ${eventId}${label ? ' / ' + label : ''}`;
    }
    const changes = Object.entries(entry.changes).map(([key, { from, to }]) => (
      key === 'files' && from === to ? `files: ${to} rule(s) after edit` : `${key}: ${displayLimit(from)} → ${displayLimit(to)}`
    ));
    return `${prefix} ${entry.newTask ? 'New task' : 'Contract changed'} (${entry.source})${changes.length ? ' · ' + changes.join(', ') : ''}`;
  });
  return [
    'Stop That Shit timeline (latest 30 entries, host effect remains unobserved)',
    ...(lines.length ? lines : ['No contract changes or Guard interventions recorded.']),
    ...damageLines(timeline)
  ].join('\n');
}

function latestText(latest) {
  if (!latest.event) return [latest.message, ...damageLines(latest)].join('\n');
  const { eventId, controlState: state, action, contract, decision, label, occurredAt } = latest.event;
  const { level, mode, hashPolicy, dependencyPolicy, allowedPathCount, agentBudget, reservedUpperBound } = contract;
  const response = decision.responseOutcome === 'context_returned' ? 'The Guard returned context without denying the action.'
    : decision.responseOutcome === 'execution_denial_returned' ? 'The Guard returned a pre-execution denial.'
      : 'The Guard denied permission.';
  return [
    `Stop That Shit event ${eventId} (latest Guard intervention, ${occurredAt})`,
    `State: ${state.toUpperCase()} / ${mode}`,
    ...(level && hashPolicy && dependencyPolicy ? [
      `Boundary at the time: level=${level}, hash=${hashPolicy}, deps=${dependencyPolicy}, file rules=${allowedPathCount ?? 'unrecorded'}, agents reserved=${reservedUpperBound ?? '?'}/${displayLimit(agentBudget)}`
    ] : []),
    `Why: ${decision.why}`,
    `Action: ${action.mutability}, paths=${action.pathCount ?? 'unrecorded'}`,
    ...(isShellAnalysisReason(action.analysisReason) ? [`Analysis: ${SHELL_ANALYSIS_REASONS[action.analysisReason]}`] : []),
    `Decision: ${decision.policyOutcome} / ${decision.reasonCode}`,
    `Response: ${decision.responseOutcome}. ${response}`,
    'Host effect: unobserved',
    `Label: ${label || 'unlabeled'}`,
    ...damageLines(latest)
  ].join('\n');
}

function runtimeResultText(command, runtime, annotation) {
  if (command.name === 'runtime') return runtimeSummaryText(runtime);
  if (runtime.events.length === 0) return `Stop That Shit runtime event not found: ${command.eventId}`;
  if (command.name === 'label') {
    return annotation
      ? `Stop That Shit label recorded: ${command.eventId} = ${command.label}`
      : `Stop That Shit could not record label for ${command.eventId}.`;
  }
  const found = runtime.events[0];
  return [
    `Stop That Shit event ${found.eventId}`,
    `State: ${found.controlState.toUpperCase()} / ${found.contract.mode}`,
    `Action: ${found.action.toolName} (${found.action.mutability}); paths=${found.action.pathCount}`,
    ...(isShellAnalysisReason(found.action.analysisReason)
      ? [`Analysis: ${SHELL_ANALYSIS_REASONS[found.action.analysisReason]}`] : []),
    `Decision: ${found.decision.policyOutcome} / ${found.decision.reasonCode}`,
    `Response: ${found.decision.responseOutcome}`,
    `Host effect: ${found.decision.hostEffect}`,
    `Label: ${found.label || 'unlabeled'}`
  ].join('\n');
}

module.exports = { contractContext, decisionMessage, decisionResponse, runtimeCommand, runtimeResultText, statusText, timelineText, latestText };

},
"src/control-protocol.cjs": function(module, exports, __require) {
'use strict';

const PROTOCOL_VERSION = 2;
const EVENT_KINDS = new Set([
  'session.start',
  'prompt.submit',
  'action.before',
  'action.after',
  'subagent.start',
  'subagent.stop',
  'session.end'
]);
const MUTABILITIES = new Set(['read', 'write', 'delegate', 'control', 'unknown']);
// The live decision can mention private paths or a command. History uses
// only these descriptions, derived from the code retained in the log.
const DECISION_REASONS = Object.freeze({
  SERIAL_DELIVERY_REQUIRED: 'A check on the current item is still outstanding.',
  SESSION_STATE_UNAVAILABLE: 'The Guard could not confirm or save the session state.',
  APPROVED_LAUNCHER_UNAVAILABLE: 'The Guard could not verify the launcher for the approved operation.',
  APPROVAL_QUESTION_INVALID: 'The approval question could not be matched to a pending operation.',
  STS_LOCK_DAMAGED: 'The session lock was damaged.',
  RECOVERY_READ_ONLY: 'The Guard allowed a read during recovery.',
  STATE_DAMAGED: 'The saved contract was damaged and recovery allowed only reads.',
  CONTROL_INACTIVE: 'The session had no active enforcing contract.',
  INVALID_DIRECTIVE: 'The active directive needed correction before delegation.',
  LIFECYCLE_PROTOCOL_REQUIRED: 'The host could not establish whether the action respects the agent limit.',
  MODE_FORBIDS_MUTATION: 'The task mode allowed only read-only work.',
  MUTABILITY_UNPROVEN: 'The Guard could not confirm that the action was read-only.',
  HASH_NOT_AUTHORIZED: 'The contract did not authorize hashing.',
  HYPOTHETICAL_UNREACHABLE: 'The proposed hardening had no supported reachable input.',
  WRITE_PATH_UNPROVEN: 'The Guard could not confirm that all targets were within the allowed files.',
  PATH_OUTSIDE_CONTRACT: 'At least one target was outside the allowed files.',
  DEPENDENCY_NOT_AUTHORIZED: 'The contract did not authorize the dependency change.',
  UNBOUNDED_DELEGATION: 'The number of delegated tasks had no proven bound.',
  DUPLICATE_ACTION_ID: 'The host reused an accepted action identifier.',
  DELEGATION_STATE_UNPROVEN: 'Earlier delegated work had no confirmed bound.',
  DELEGATION_LIFECYCLE_UNPROVEN: 'The host could restart a worker without identifying its completion.',
  AGENT_BUDGET_EXHAUSTED: 'The requested work would exceed the remaining agent capacity.',
  UNAPPROVED_SCOPE_EXPANSION: 'The proposed expansion lacked authorization.',
  WITHIN_CONTRACT: 'The action was within the active contract.'
});
const REASONS = Object.freeze(Object.fromEntries(Object.keys(DECISION_REASONS).map(code => [code, code])));

function isDecisionReason(value) {
  return typeof value === 'string' && Object.hasOwn(REASONS, value);
}

const SHELL_ANALYSIS_REASONS = Object.freeze({
  shell_syntax_unproven: 'This shell syntax cannot be confirmed as a static read.',
  shell_command_unproven: 'This program is not a supported read-only command.',
  shell_execution_option: 'This ripgrep option can execute another program.',
  option_value_missing: 'A required command option value is missing.',
  git_arguments_unproven: 'This Git subcommand or argument form is not supported as a read.',
  native_quotes_unproven: 'Native argument passing can reinterpret these embedded quotes.',
  native_empty_arguments: 'Dropping empty native arguments exposes a different operation.',
  shell_redirection: 'This command redirects output and may write a file.',
  git_output_file: 'This Git command requests an output file.'
});

function isShellAnalysisReason(value) {
  return typeof value === 'string' && Object.hasOwn(SHELL_ANALYSIS_REASONS, value);
}

function supportsLifecycleFacts(event) {
  // The adapter must declare its own lifecycle semantics. Older adapters import
  // PROTOCOL_VERSION from the runtime, so that number alone cannot identify them.
  return event.protocolVersion === PROTOCOL_VERSION && event.lifecycleVersion === 2;
}

function nonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`ControlEvent field ${field} must be a non-empty string.`);
  }
}

function assertControlEvent(event) {
  if (!event || typeof event !== 'object') {
    throw new TypeError('ControlEvent must be an object.');
  }
  if (![1, PROTOCOL_VERSION].includes(event.protocolVersion)) {
    throw new TypeError(`Unsupported ControlEvent protocolVersion: ${event.protocolVersion}.`);
  }
  if (!EVENT_KINDS.has(event.kind)) {
    throw new TypeError(`Unsupported ControlEvent kind: ${event.kind}.`);
  }
  nonEmptyString(event.sessionId, 'sessionId');

  if (event.runKey !== undefined) {
    nonEmptyString(event.runKey, 'runKey');
    if (!['subagent.start', 'subagent.stop'].includes(event.kind)
        && !(event.kind === 'action.after' && event.action?.lifecycle === 'running')) {
      throw new TypeError('ControlEvent runKey requires an observed start, stop or launch.');
    }
  }

  if (event.agent !== undefined && event.agent !== null) {
    if (!event.agent || typeof event.agent !== 'object' || Array.isArray(event.agent)) {
      throw new TypeError('ControlEvent agent must be an object when provided.');
    }
    nonEmptyString(event.agent.agentId, 'agent.agentId');
    if (event.agent.agentType !== undefined && event.agent.agentType !== null
        && typeof event.agent.agentType !== 'string') {
      throw new TypeError('ControlEvent agent.agentType must be a string when provided.');
    }
  }

  if (event.kind === 'prompt.submit' && typeof event.prompt !== 'string') {
    throw new TypeError('ControlEvent prompt.submit requires a string prompt.');
  }
  if (event.userTurnKey !== undefined && (event.kind !== 'prompt.submit'
      || typeof event.userTurnKey !== 'string' || !/^[0-9a-f]{64}$/.test(event.userTurnKey))) {
    throw new TypeError('ControlEvent userTurnKey requires a prompt turn digest.');
  }
  if (event.kind === 'action.before') {
    if (!event.action || typeof event.action !== 'object') {
      throw new TypeError(`ControlEvent ${event.kind} requires an action object.`);
    }
    nonEmptyString(event.action.name, 'action.name');
    if (!MUTABILITIES.has(event.action.mutability)) {
      throw new TypeError(`Unsupported action mutability: ${event.action.mutability}.`);
    }
    if (event.action.analysisReason !== undefined && !isShellAnalysisReason(event.action.analysisReason)) {
      throw new TypeError('Unsupported action analysis reason.');
    }
    if (event.action.delegationTargetId !== undefined) {
      nonEmptyString(event.action.delegationTargetId, 'action.delegationTargetId');
    }
    if (event.action.mutability === 'delegate' || event.action.delegationLifecycleUnproven) nonEmptyString(event.action.id, 'action.id');
    if (
      event.action.delegationCount !== undefined
      && (!Number.isSafeInteger(event.action.delegationCount) || event.action.delegationCount < 0)
    ) {
      throw new TypeError('ControlEvent action.delegationCount must be a non-negative integer.');
    }
    if (event.action.asyncLaunched !== undefined && typeof event.action.asyncLaunched !== 'boolean') {
      throw new TypeError('ControlEvent action.asyncLaunched must be a boolean when provided.');
    }
  }
  if (event.kind === 'action.after') {
    if (!event.action || typeof event.action !== 'object') {
      throw new TypeError(`ControlEvent ${event.kind} requires an action object.`);
    }
    nonEmptyString(event.action.id, 'action.id');
    if (event.action.agentId !== undefined && event.action.agentId !== null) {
      nonEmptyString(event.action.agentId, 'action.agentId');
    }
    for (const field of ['agentAliases', 'endedAgentIds']) {
      if (event.action[field] !== undefined) {
        if (!Array.isArray(event.action[field])) throw new TypeError(`action.${field} must be an array.`);
        for (const id of event.action[field]) nonEmptyString(id, `action.${field}`);
      }
    }
    if (event.action.lifecycle !== undefined && !['running', 'joined', 'not_started', 'unknown'].includes(event.action.lifecycle)) {
      throw new TypeError('Unsupported action.lifecycle fact.');
    }
    if (event.action.completed !== undefined && typeof event.action.completed !== 'boolean') {
      throw new TypeError('ControlEvent action.completed must be a boolean when provided.');
    }
    if (event.action.asyncLaunched !== undefined && typeof event.action.asyncLaunched !== 'boolean') {
      throw new TypeError('ControlEvent action.asyncLaunched must be a boolean when provided.');
    }
  }
  if (event.kind === 'subagent.start' || event.kind === 'subagent.stop') {
    for (const field of ['agentId', 'agentAlias', 'reservationId']) {
      if (event[field] !== undefined && event[field] !== null) nonEmptyString(event[field], field);
    }
  }

  if (event.allDelegationsStopped !== undefined && typeof event.allDelegationsStopped !== 'boolean') throw new TypeError('allDelegationsStopped must be boolean.');
  if (event.sourceSessionId !== undefined) nonEmptyString(event.sourceSessionId, 'sourceSessionId');
  if (event.action && event.action.completionScope !== undefined && !['call', 'children'].includes(event.action.completionScope)) {
    throw new TypeError('Unsupported action.completionScope.');
  }
  return event;
}

module.exports = {
  DECISION_REASONS,
  REASONS,
  isDecisionReason,
  SHELL_ANALYSIS_REASONS,
  isShellAnalysisReason,
  EVENT_KINDS,
  MUTABILITIES,
  PROTOCOL_VERSION,
  supportsLifecycleFacts,
  assertControlEvent
};

},
"src/controller.cjs": function(module, exports, __require) {
'use strict';

const phase = __require("src/serial-policy.cjs");
const serialCheck = __require("src/serial-check.cjs");

const { defaultContract, intersectPolicy, parseContractPrompt, requestsTaskSwitch, widensFileBoundary } = __require("src/contracts.cjs");
const { canTightenRepeatedSwitch, deliveryKey, isUserMessage, switchTask } = __require("src/task-switch.cjs");
const { contractContext, decisionMessage, decisionResponse, runtimeCommand, runtimeResultText, statusText, timelineText, latestText } = __require("src/control-format.cjs");
const { REASONS, assertControlEvent, supportsLifecycleFacts } = __require("src/control-protocol.cjs");
const delegationState = __require("src/delegation-state.cjs");
const { inspectDelegation, applyDelegationFact } = delegationState;
const { decide } = __require("src/decision.cjs");
const { contractTransition, readRuntime, readTimeline, readLatest, recordDecision, recordTransition } = __require("src/runtime-audit.cjs");
const { recordAnnotation } = __require("src/runtime-annotations.cjs");
const { recoveryState } = __require("src/state.cjs");
const { approvalReply, applyPromptReply, clearIncompatibleApproval, hasReplyMarker, isNativeReply } = __require("src/approval-reply.cjs");
const scopedState = __require("src/scoped-state.cjs");

const STATE_STORAGE_ERROR_CODES = new Set([
  'STS_LOCK_TIMEOUT', 'EACCES', 'EDQUOT', 'EBUSY', 'EIO', 'EMFILE', 'ENFILE',
  'ENOSPC', 'EPERM', 'EROFS'
]);

function isStateStorageError(error) {
  return error instanceof scopedState.ScopedStateUnavailableError
    || Boolean(error && STATE_STORAGE_ERROR_CODES.has(error.code));
}

function storageErrorCode(error) {
  return error && error.code && /^[A-Z][A-Z0-9_]*$/.test(error.code)
    ? error.code : 'STATE_UNAVAILABLE';
}

function temporaryStateDenial(event, options, error, state = null) {
  const result = {
    outcome: 'deny_and_explain',
    family: 'S',
    reasonCode: REASONS.SESSION_STATE_UNAVAILABLE,
    explanation: 'The session state could not be verified or updated, so this delegated action was denied temporarily.',
    nextStep: 'Retry after session state storage is available.'
  };
  const { responseOutcome } = decisionResponse(result, options);
  const auditEvent = recordDecision({
    sessionId: event.sessionId,
    agent: event.agent,
    action: { ...event.action, delegationCount: Number.isInteger(event.action.delegationCount) ? event.action.delegationCount : 1 },
    contract: state ? state.contract : defaultContract(),
    delegation: state && state.delegation,
    decision: result,
    responseOutcome,
    storageErrorCode: storageErrorCode(error)
  }, options);
  const lines = [
    `${result.reasonCode} (${storageErrorCode(error)}): ${result.explanation}`,
    `Next: ${result.nextStep}`
  ];
  if (auditEvent) lines.push(`Event: ${auditEvent.eventId}`);
  return {
    kind: 'deny',
    decision: result,
    eventId: auditEvent && auditEvent.eventId,
    message: lines.join('\n')
  };
}

function contractUpdateFailure(error) {
  return promptNotice(`CONTRACT_UPDATE_FAILED (${storageErrorCode(error)}): the requested contract change was not applied because session state could not be saved. Retry the directive and check $stop-that-shit status before continuing.`);
}

function parsePrompt(event, state) {
  const parsed = parseContractPrompt(event.prompt, state.scope?.child ? state.childContract : state.contract);
  // OpenCode resolves the agent asynchronously. Recheck the current contract
  // inside the prompt update, and preserve every restriction except the mode.
  if (event.host?.family === 'opencode' && event.host.promoteReview === true
      && !state.scope?.child && !state.directiveError && state.contract.mode === 'review'
      && !parsed.directive && !parsed.correction) {
    return { ...parsed, changed: true, contract: { ...parsed.contract, mode: 'change', source: 'host' } };
  }
  return parsed;
}

function staleOpenCodePrompt(event) {
  return event.host?.family === 'opencode' && event.host.ignoreStale === true
    && !event.agent && isUserMessage(event);
}

function handlePromptStorageFailure(event, options, error) {
  if (staleOpenCodePrompt(event)) {
    return promptNotice(`CONTRACT_UPDATE_FAILED (${storageErrorCode(error)}): an older message was ignored but its receipt could not be saved. The current task is unchanged.`);
  }
  let state;
  try {
    state = scopedState.read(event, options);
  } catch (readError) {
    if (!isStateStorageError(readError)) throw readError;
    return promptNotice(`${REASONS.SESSION_STATE_UNAVAILABLE} (${storageErrorCode(readError)}): this prompt result could not be confirmed. Check $stop-that-shit status before relying on a contract change.`);
  }
  if (state.storageError) return context(`${state.storageError.code}: ${state.storageError.message}`);
  const parsed = parsePrompt(event, state);
  if (parsed.error) return { kind: 'prompt-error', error: parsed.error, message: parsed.error.message };
  if (parsed.changed) return contractUpdateFailure(error);
  if (parsed.directive || parsed.correction) {
    return promptNotice(`CONTRACT_UPDATE_FAILED (${storageErrorCode(error)}): the requested contract could not be confirmed as saved. Check $stop-that-shit status before continuing.`);
  }
  if (approvalReply(state.actionApproval, event.prompt)) {
    return context(`No one-time approval was accepted: session state could not be saved (${storageErrorCode(error)}). Retry the reply when storage is available.`);
  }
  // An ordinary prompt did not request a contract change. Preserve its normal
  // response based on the last persisted contract instead of claiming failure.
  return handlePrompt(event, state);
}

function none() {
  return { kind: 'none' };
}

function targetIsActive(state, agentId) {
  // PR109 adds authoritative target resolution. Without that API, retain the
  // existing conservative lifecycle decision instead of guessing from names.
  return typeof delegationState.isActiveAgent === 'function'
    && delegationState.isActiveAgent(state, agentId);
}

function context(text) {
  return { kind: 'context', text };
}

// Hosts that rebuild the active context at delivery time need the notice
// separately so they don't repeat a stale contract alongside the latest one.
function promptNotice(notice, response) {
  return { ...context(response?.kind === 'context' ? `${response.text}\n${notice}` : notice), notice };
}

// Older runtimes without child storage share the root delegation budget.
// Only ordinary tools, lifecycle facts and status use this fallback. Child
// contract changes and approvals must never mutate the parent's authority.
function ordinaryScope(event, options) {
  return scopedState.resolve(event, options).available ? event : { sessionId: event.sessionId };
}

function handleRuntimeCommand(command, event, options) {
  if (command.name === 'status') return context(statusText(scopedState.read(ordinaryScope(event, options), options), event.agent));
  const history = command.name === 'timeline' ? 'timeline' : command.latest ? 'explain latest' : null;
  if (history && !isUserMessage(event)) return none();
  if (event.agent && !scopedState.resolve(event, options).available) {
    return { ...context('Stop That Shit child history is unavailable.'), ...(history ? { query: history } : {}) };
  }
  const query = {};
  if (command.eventId) query.eventId = command.eventId;
  if (event.agent || (!command.eventId && !command.all)) {
    query.sessionId = event.sessionId;
    if (event.agent) query.agentId = event.agent.agentId;
  }
  if (history) {
    const text = command.latest ? latestText(readLatest(query, options)) : timelineText(readTimeline(query, options));
    return { ...context(text), query: history };
  }
  const runtime = readRuntime(query, options);
  const annotation = command.name === 'label' && runtime.events.length
    ? recordAnnotation(command.eventId, command.label, options) : null;
  return context(runtimeResultText(command, runtime, annotation));
}

// A host may expose only a turn ID for several user inputs. An identical
// correction in that turn could be a retry or a fresh request to stop.
// Preserve the task and every current limit. Never replay an approval.
function repeatedCorrection(state, parsed, switched) {
  if (parsed.error || !(parsed.directive || parsed.correction)) return null;
  if (parsed.newTask && switched !== 'started') return null;
  if (parsed.newTask && !canTightenRepeatedSwitch(state)) {
    return promptNotice('This switch was already processed. Delegated work is active or unresolved. The existing permissions remain in effect.',
      context(contractContext(state.contract, state.delegation, 'active', state.directiveWarning)));
  }
  const current = state.scope?.child ? state.childContract : state.contract;
  const limited = intersectPolicy(current, parsed.contract);
  if (!contractTransition(current, limited)) return null;
  if (state.scope?.child) {
    state.childContract = limited;
    state.contract = scopedState.effectiveChildContract(state.parentContract, limited);
  } else state.contract = limited;
  clearIncompatibleApproval(state);
  state.lastPromptContext = contractContext(state.contract, state.delegation, 'active', state.directiveWarning);
  return promptNotice('Repeated input in this turn. Kept the task and applied only tighter limits. Use a fresh turn to grant access again.',
    context(state.lastPromptContext));
}

function handlePrompt(event, state, options = {}) {
  if (state.storageError) return context(`${state.storageError.code}: ${state.storageError.message}`);
  if (staleOpenCodePrompt(event)) {
    // Fetch may finish after a newer root directive has committed. A plugin
    // restart must not turn an ignored delivery into fresh authority.
    const key = deliveryKey(event);
    if (!state.switchReceipts?.[key] && !state.promptReceipts?.includes(key)) {
      (state.promptReceipts ??= []).push(key);
    }
    return none();
  }
  const parsed = parsePrompt(event, state);
  if (isUserMessage(event)) {
    const key = deliveryKey(event);
    // An earlier "fix" may have been a no-op under change, yet widen a later
    // review. Remember even those submissions in the same write as the policy.
    const ordinary = state.promptReceipts?.includes(key);
    const switched = state.switchReceipts?.[key];
    if (!ordinary && !switched) state.promptTurnKey = event.userTurnKey;
    else if (event.userTurnKey && state.promptTurnKey === event.userTurnKey) {
      const correction = repeatedCorrection(state, parsed, switched);
      if (correction) return correction;
    }
    if (ordinary || (!parsed.newTask && switched)) {
      if (parsed.error && state.directiveError?.code === parsed.error.code) {
        return { kind: 'prompt-error', error: parsed.error, message: parsed.error.message };
      }
      return context(contractContext(state.contract, state.delegation, 'active', state.directiveWarning));
    }
    if (!parsed.newTask) (state.promptReceipts ??= []).push(key);
  }
  if (parsed.error) {
    state.directiveError = parsed.error;
    state.directiveWarning = null;
    state.lastPromptContext = null;
    return { kind: 'prompt-error', error: parsed.error, message: parsed.error.message };
  }
  if (parsed.newTask) {
    const notice = switchTask(event, state, parsed.contract);
    const reply = contractContext(state.contract, state.delegation, 'active', state.directiveWarning);
    if (notice) return promptNotice(notice, context(reply));
    delete state.phaseWatch;
    delete state.serialRead;
    state.lastPromptContext = reply;
    return promptNotice('Started a new task.', context(reply));
  }
  if (state.scope?.child && widensFileBoundary(state.contract.allowedPaths, parsed.contract.allowedPaths)
      && parsed.contract.allowedPaths !== state.childContract.allowedPaths) {
    state.directiveError = { code: 'FILE_BOUNDARY_WIDEN',
      message: 'A subagent can narrow its inherited files= boundary, but cannot widen it.' };
    state.directiveWarning = null;
    state.lastPromptContext = null;
    return { kind: 'prompt-error', error: state.directiveError,
      message: `${state.directiveError.code}: ${state.directiveError.message}` };
  }
  if (state.scope?.child) {
    if (parsed.directive || parsed.correction) state.childContract = parsed.contract;
    state.contract = scopedState.effectiveChildContract(state.parentContract, state.childContract);
  } else state.contract = parsed.contract;
  const phaseReply = phase.prompt(event, state);
  const reply = applyPromptReply(state, event.prompt, options.approvalGate);
  if (parsed.directive || parsed.correction) state.directiveError = null;
  if (parsed.directive || parsed.correction) state.directiveWarning = parsed.directive ? parsed.warning : null;
  const promptContext = contractContext(state.contract, state.delegation, 'active', parsed.warning || state.directiveWarning, state.storageError);
  const repeatedContext = state.lastPromptContext === promptContext;
  state.lastPromptContext = promptContext;
  if (phaseReply) return context(phaseReply);
  if (reply) return context(`${promptContext}\n${reply}`);
  if (parsed.warning) return { ...context(promptContext), warning: parsed.warning };
  return repeatedContext ? none() : context(promptContext);
}

function updatePromptAndAudit(event, options) {
  let transition;
  const response = scopedState.update(event, options, state => {
    const previous = state.contract;
    const result = handlePrompt(event, state, options);
    transition = contractTransition(previous, state.contract, options);
    return result;
  });
  // Only a successful save can produce a contract transition, including a
  // new task whose visible settings are identical to the previous ones.
  if (transition) {
    try { recordTransition(event, transition, options); }
    catch {
      return promptNotice('MODE_AUDIT_UNAVAILABLE: contract transition metadata could not be recorded.', response);
    }
  }
  return response;
}

function handleScopedPrompt(event, options) {
  const scope = scopedState.resolve(event, options);
  if (!scope.available) {
    // A child prompt must never rewrite the parent contract when this runtime
    // lacks the host's real child-state API. Contract changes fail closed;
    // ordinary child conversation remains read-only.
    const parent = scopedState.read({ sessionId: event.sessionId }, options);
    const parsed = parseContractPrompt(event.prompt, parent.contract);
    if (parsed.error) return { kind: 'prompt-error', error: parsed.error, message: parsed.error.message };
    if (parsed.directive || parsed.correction || hasReplyMarker(event.prompt)) {
      return { kind: 'prompt-error', error: { code: 'CHILD_SCOPE_UNAVAILABLE' },
        message: 'Stop That Shit: child-scoped policy and approval state are unavailable; no parent state was changed.' };
    }
    return none();
  }
  try {
    return updatePromptAndAudit(event, options);
  } catch {
    return { kind: 'prompt-error', error: { code: 'CHILD_SCOPE_UNAVAILABLE' },
      message: 'Stop That Shit: child-scoped policy state is unavailable; no parent state was changed.' };
  }
}

function handleApprovalAction(event, options) {
  if (!scopedState.resolve(event, options).available) {
    return { kind: 'deny', message: 'Stop That Shit: child-scoped approval state is unavailable; action denied.' };
  }
  let change;
  try {
    scopedState.update(event, options, state => {
      change = options.approvalGate.before(event, state, options);
    });
  } catch {
    // Only this attempt can own a new handoff. A retry may be reusing one
    // already committed by a previous process.
    try { change?.discard?.(); } catch {}
    return { kind: 'deny', message: 'Stop That Shit: approval state unavailable; action denied.' };
  }
  if (change.audit) recordDecision(change.audit, options);
  return change.response;
}

function handleBeforeAction(event, options) {
  if (!options.recoveryError && options.approvalGate?.handlesBefore(event, options)) {
    return handleApprovalAction(event, options);
  }
  const legacyDelegationProtocol = !supportsLifecycleFacts(event)
    && ['delegate', 'control', 'unknown'].includes(event.action.mutability);
  const checkId = !event.agent && event.host?.family === 'codex' && event.turnId
    && serialCheck.checkId(event.action.name, event.action.input, event.action.id);
  const changesDelegation = event.action.mutability === 'delegate'
    || event.action.delegationLifecycleUnproven || legacyDelegationProtocol;
  const delegationCount = event.action.mutability === 'delegate'
    ? (Number.isInteger(event.action.delegationCount) ? event.action.delegationCount : 1)
    : 0;
  let receipts = [];
  const evaluate = (state) => {
    for (const receipt of receipts) serialCheck.finish(state.phaseWatch, receipt);
    const delegationLifecycleUnproven = Boolean(event.action.delegationLifecycleUnproven)
      && !(event.action.delegationTargetId && targetIsActive(state.delegation, event.action.delegationTargetId));
    const actionChangesDelegation = event.action.mutability === 'delegate'
      || delegationLifecycleUnproven || legacyDelegationProtocol;
    const action = {
      mutability: event.action.mutability,
      analysisReason: event.action.analysisReason,
      legacyDelegationProtocol,
      delegationCount,
      hashIntent: Boolean(event.action.hashIntent),
      reachability: event.action.reachability,
      authorization: event.action.authorization,
      affectedPaths: event.action.affectedPaths,
      cwd: event.action.cwd,
      dependencyIntent: Boolean(event.action.dependencyIntent),
      unboundedDelegation: Boolean(event.action.unboundedDelegation),
      delegationLifecycleUnproven
    };
    const summary = inspectDelegation(state.delegation, { id: event.action.id });
    action.duplicateActionId = summary.duplicateActionId;
    const ordinary = decide({ contract: state.contract, action, delegation: summary, state });
    const result = ordinary.outcome === 'allow' ? phase.enforced(event, state) || ordinary : ordinary;
    if (checkId && result.outcome === 'allow' && ['guard','lock'].includes(state.contract.level)) {
      serialCheck.begin(state.phaseWatch, event.turnId, checkId, event.action.input);
    }
    if (actionChangesDelegation && ['allow', 'report_and_defer'].includes(result.outcome)) {
      state.delegation = applyDelegationFact(state.delegation, {
        kind: 'accepted', id: event.action.id || 'legacy:unidentified', count: delegationCount,
        completionScope: event.action.completionScope,
        uncertainty: legacyDelegationProtocol ? 'legacy_protocol'
          : action.unboundedDelegation ? 'unbounded_execution'
          : action.delegationLifecycleUnproven ? 'unversioned_resume' : null
      });
    } else if (actionChangesDelegation && summary.duplicateActionId) {
      // A later not-started event may describe this rejected attempt, not the
      // original pending execution that still owns the reservation.
      state.delegation = applyDelegationFact(state.delegation, { kind: 'duplicate_rejected', id: event.action.id });
    }
    return { state, result };
  };

  // Separate host processes can issue independent agent launches close together.
  // Serialize delegation reservations across Hook processes. Prompt updates
  // and completion handlers use the same lock; pure reads stay unlocked.
  const target = ordinaryScope(event, options);
  let evaluated;
  try {
    if (options.recoveryError) evaluated = evaluate(recoveryState(options.recoveryError));
    else {
      const reconcile = !event.agent && event.host?.family === 'codex' && event.host.transcriptPath;
      const state = !changesDelegation || reconcile ? scopedState.read(target, options) : null;
      if (reconcile && state.phaseWatch?.checks) {
        receipts = __require("src/serial-receipts.cjs").completions(event, state.phaseWatch);
      }
      if (receipts.length || checkId && state?.phaseWatch?.items?.[serialCheck.SERIAL]) {
        evaluated = scopedState.update(target, options, evaluate);
      } else if (changesDelegation) evaluated = scopedState.updateDelegation(target, options, evaluate);
      else {
        if (state.scope.child && state.storageError) return { kind: 'deny', message: 'Stop That Shit: child-scoped policy state is unavailable; action denied.' };
        evaluated = evaluate(state);
      }
    }
  } catch (error) {
    if ((!changesDelegation && !checkId && !receipts.length) || !isStateStorageError(error)) throw error;
    let state;
    try {
      state = scopedState.read(target, options);
    } catch (readError) {
      if (!isStateStorageError(readError)) throw readError;
      return temporaryStateDenial(event, options, readError);
    }
    if (state.storageError) return temporaryStateDenial(event, options, error, state);
    // Preserve the default and explicitly non-enforcing modes. A failed
    // ledger update cannot safely establish a reservation, but these modes
    // do not promise to block the action.
    if (state.contract.mode === 'unconfirmed' || ['watch', 'off'].includes(state.contract.level)) {
      evaluated = evaluate(state);
    } else {
      return temporaryStateDenial(event, options, error, state);
    }
  }
  const { state, result } = evaluated;

  const { denied, responseOutcome } = decisionResponse(result, options);
  const auditEvent = recordDecision({
    sessionId: event.sessionId,
    agent: event.agent,
    action: { ...event.action, delegationCount },
    contract: state.contract,
    delegation: state.delegation,
    decision: result,
    responseOutcome
  }, options);

  if (denied) {
    return { kind: 'deny', decision: result, eventId: auditEvent && auditEvent.eventId, message: decisionMessage(result, state.contract, auditEvent, responseOutcome) };
  }
  if (responseOutcome === 'context_returned') {
    return context(decisionMessage(result, state.contract, auditEvent, responseOutcome));
  }
  return none();
}

function handleAfterAction(event, options) {
  if (event.action?.serialRead || typeof event.action?.openPlan==='boolean') {
    const watchFor=state=>event.agent?state.parentPhaseWatch:state.phaseWatch;
    const relevant=state=>{
      const watch=watchFor(state);
      if (!watch?.items?.[serialCheck.SERIAL] || state.storageError) return false;
      return event.action.serialRead ? !watch.checks && state.serialRead!==event.action.serialRead : !event.agent;
    };
    if (!relevant(scopedState.read(event,options))) return none();
    return scopedState.update(event,options,state=>{
      if (!relevant(state)) return none();
      if (event.action.serialRead) state.serialRead=event.action.serialRead;
      else if (event.action.openPlan) state.phaseWatch.openPlan=event.turnId;
      else delete state.phaseWatch.openPlan;
      return none();
    });
  }
  if (event.action?.check && !event.agent && event.host?.family === 'codex') {
    const watch = scopedState.read(event, options).phaseWatch;
    if (!watch?.checks?.[event.action.check.key]) return none();
    return scopedState.update(event, options, state => {
      serialCheck.finish(state.phaseWatch, event.action.check);
      return none();
    });
  }
  if (isNativeReply(event.action)) {
    const gate = options.approvalGate;
    if (!gate) return none();
    try {
      if (gate.matchesAnswer(scopedState.read(event, options), event.action)) {
        scopedState.update(event, options, state => gate.after(state, event.action));
      }
    } catch {
      // An unavailable approval ledger leaves the proposal unapproved.
    }
    return none();
  }
  if (!supportsLifecycleFacts(event)) return none();
  const update = (state) => {
    // Only a declared facts adapter may report binding or completion. A false
    // async flag can be a request parameter and never proves children joined.
    const kind = event.action.lifecycle || (event.action.completed === true ? 'joined'
      : event.action.asyncLaunched === true ? 'running' : 'unknown');
    state.delegation = applyDelegationFact(state.delegation, {
      kind, id: event.action.id, agentId: event.action.agentId, agentAliases: event.action.agentAliases,
      runKey: event.runKey
    });
    for (const agentId of event.action.endedAgentIds || []) {
      state.delegation = applyDelegationFact(state.delegation, { kind: 'child_stopped', agentId });
    }
    return none();
  };
  return scopedState.updateDelegation(ordinaryScope(event, options), options, update);
}

function handleLifecycleContext(event, options) {
  // An older adapter may borrow the current protocol number but still map stop
  // attempts to terminal events. Its facts cannot mutate the current ledger.
  if (!supportsLifecycleFacts(event) && event.kind !== 'session.start') return none();
  const update = (state) => {
    const fact = event.kind === 'subagent.start'
      ? { kind: 'child_started', agentId: event.agentId, agentAlias: event.agentAlias, reservationId: event.reservationId }
      : event.kind === 'subagent.stop' ? { kind: 'child_stopped', agentId: event.agentId }
      : { kind: event.allDelegationsStopped === true ? 'all_stopped' : 'unknown' };
    const prior = state.delegation;
    state.delegation = applyDelegationFact(prior, { ...fact, runKey: event.runKey });
    const reply = context(contractContext(state.contract, state.delegation, 'active', state.directiveWarning, state.storageError));
    if (event.runKey && event.kind === 'subagent.start') reply.newRun = state.delegation !== prior;
    return reply;
  };
  // Ordinary session end carries no completion fact. Keep its context response
  // without waiting for another writer or rewriting state during shutdown.
  const readOnly = event.kind === 'session.start'
    || event.kind === 'session.end' && event.allDelegationsStopped !== true;
  const target = ordinaryScope(event, options);
  return readOnly ? update(scopedState.read(target, options)) : scopedState.updateDelegation(target, options, update);
}

function handleControlEvent(rawEvent, options = {}) {
  let event = assertControlEvent(rawEvent);
  if (event.action && event.action.id && event.sourceSessionId && event.sourceSessionId !== event.sessionId) {
    event = { ...event, action: { ...event.action, id: JSON.stringify([event.sourceSessionId, event.action.id]) } };
  }
  switch (event.kind) {
    case 'prompt.submit': {
      if ((event.agent || !isUserMessage(event)) && requestsTaskSwitch(event.prompt)) {
        return promptNotice('Only an identified user message in the main session can start a new task. The current task is unchanged.');
      }
      const command = runtimeCommand(event.prompt);
      if (command) return handleRuntimeCommand(command, event, options);
      try {
        return event.agent
          ? handleScopedPrompt(event, options)
          : updatePromptAndAudit(event, options);
      } catch (error) {
        if (!isStateStorageError(error)) throw error;
        if (event.agent) return contractUpdateFailure(error);
        return handlePromptStorageFailure(event, options, error);
      }
    }
    case 'action.before':
      return handleBeforeAction(event, options);
    case 'action.after':
      return handleAfterAction(event, options);
    case 'session.start':
    case 'subagent.start':
    case 'subagent.stop':
    case 'session.end':
      return handleLifecycleContext(event, options);
    default:
      return none();
  }
}

module.exports = { handleControlEvent };

},
"src/decision.cjs": function(module, exports, __require) {
'use strict';

const nodePath = require('node:path');
const { DEFAULT_AGENT_LIMIT, pathMatcher, isSimplePath } = __require("src/contracts.cjs");
const { inspectDelegation } = __require("src/delegation-state.cjs");
const { REASONS, SHELL_ANALYSIS_REASONS, isShellAnalysisReason } = __require("src/control-protocol.cjs");

function analysisExplanation(action) {
  return isShellAnalysisReason(action.analysisReason)
    ? ` ${SHELL_ANALYSIS_REASONS[action.analysisReason]}` : '';
}

function decision(outcome, family, reasonCode, explanation, nextStep) {
  return { outcome, family, reasonCode, explanation, nextStep };
}

function controlledOutcome(level, guarded = 'deny_and_explain') {
  return level === 'watch' ? 'report_and_defer' : guarded;
}

function isWindowsAbsolute(value) {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(String(value || ''));
}

function normalizeComparablePath(value, cwd) {
  let normalized = String(value || '').trim();
  if (isSimplePath(normalized) && normalized[0] !== '/' && !isWindowsAbsolute(normalized)) return normalized;
  normalized = normalized.replace(/\\/g, '/');
  if (!normalized) return '';
  const base = String(cwd || '').trim();
  if (base && isWindowsAbsolute(normalized) && isWindowsAbsolute(base)) {
    normalized = nodePath.win32.relative(base, normalized).replace(/\\/g, '/');
  } else if (base && nodePath.posix.isAbsolute(normalized) && nodePath.posix.isAbsolute(base.replace(/\\/g, '/'))) {
    normalized = nodePath.posix.relative(base.replace(/\\/g, '/'), normalized);
  }
  return nodePath.posix.normalize(normalized).replace(/^\.\//, '');
}

function outsidePaths(paths, rules, cwd) {
  if (!paths.length) return [];
  const windows = isWindowsAbsolute(cwd);
  const normalize = value => {
    const path = normalizeComparablePath(value, cwd);
    return windows ? path.toLowerCase() : path;
  };
  // A single target can stop on the first match without building an index.
  if (paths.length === 1) {
    const path = normalize(paths[0]);
    const absolute = !windows && isWindowsAbsolute(paths[0]);
    const allowed = rules.some(rule => {
      const fold = absolute && isWindowsAbsolute(rule);
      const file = fold ? path.toLowerCase() : path;
      const pattern = fold ? normalize(rule).toLowerCase() : normalize(rule);
      if (pattern === '**' || pattern === file) return true;
      if (!pattern.endsWith('/**')) return false;
      const base = pattern.slice(0, -3);
      return file === base || file.startsWith(base + '/');
    });
    return allowed ? [] : paths;
  }
  const allowed = pathMatcher(rules.map(normalize));
  // Without a Windows cwd, fold case only when both original paths are absolute Windows paths.
  let absolute;
  return paths.filter(value => {
    const path = normalize(value);
    if (allowed(path)) return false;
    if (windows || !isWindowsAbsolute(value)) return true;
    absolute ??= pathMatcher(rules.filter(isWindowsAbsolute).map(rule => normalize(rule).toLowerCase()));
    return !absolute(path.toLowerCase());
  });
}

function decide({ contract, action, state = {}, delegation = inspectDelegation(state.delegation) }) {
  const mode = contract.mode || 'unconfirmed';
  const level = contract.level || 'watch';

  if (state.storageError) {
    const lockDamaged = state.storageError.code === 'STS_LOCK_DAMAGED';
    return action.mutability === 'read' || action.mutability === 'control' && !action.delegationLifecycleUnproven
      ? decision('allow', null, REASONS.RECOVERY_READ_ONLY, 'Read-only recovery remains available.', null)
      : decision('deny_and_explain', 'I', lockDamaged ? REASONS.STS_LOCK_DAMAGED : REASONS.STATE_DAMAGED, state.storageError.message,
        lockDamaged ? 'Follow the legacy lock recovery steps in INSTALL.md. Keep saved contracts and delegation records.'
          : 'Restore the saved state from a known-good backup or start a new host session. Do not clear unresolved delegation records.');
  }

  const delegationCount = action.mutability === 'delegate'
    ? (Number.isInteger(action.delegationCount) ? action.delegationCount : 1)
    : 0;
  if (level === 'off' || mode === 'unconfirmed') {
    return decision('allow', null, REASONS.CONTROL_INACTIVE, 'No confirmed enforcing contract is active.', null);
  }
  if (action.mutability === 'delegate' && state.directiveError) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.INVALID_DIRECTIVE,
      `The active Stop That Shit directive is invalid: ${state.directiveError.message || state.directiveError.code || 'unknown directive error'}.`,
      'Submit a corrected directive for the reported field before delegating.'
    );
  }

  const agentBudget = Number.isSafeInteger(contract.agentBudget) && contract.agentBudget >= 0
    ? contract.agentBudget
    : DEFAULT_AGENT_LIMIT;
  if (action.legacyDelegationProtocol && agentBudget < DEFAULT_AGENT_LIMIT) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.LIFECYCLE_PROTOCOL_REQUIRED,
      'This adapter has no supported lifecycle declaration, so it cannot prove that delegation and resume actions obey the finite limit.',
      'Update the host adapter and runtime together before using agents=N. Ordinary read and write actions remain available.'
    );
  }

  const nonMutatingMode = ['answer', 'review', 'monitor'].includes(mode);
  if (nonMutatingMode && action.mutability === 'write') {
    return decision(
      controlledOutcome(level),
      'I',
      REASONS.MODE_FORBIDS_MUTATION,
      `Task mode ${mode} does not authorize repository mutation.${analysisExplanation(action)}`,
      'Report the finding, use a read-only action, or obtain an explicit change contract.'
    );
  }

  if (nonMutatingMode && level !== 'guard' && action.mutability === 'unknown') {
    return decision(
      controlledOutcome(level, 'require_user_approval'),
      'I',
      REASONS.MUTABILITY_UNPROVEN,
      `The proposed action is not proven read-only under ${mode} mode.${analysisExplanation(action)}`,
      'Use a clearly read-only command or obtain an explicit change contract.'
    );
  }

  if (action.hashIntent && contract.hashPolicy !== 'allow') {
    const requiresApproval = contract.hashPolicy === 'ask';
    return decision(
      controlledOutcome(level, requiresApproval ? 'require_user_approval' : 'deny_and_explain'),
      'H',
      REASONS.HASH_NOT_AUTHORIZED,
      `The action introduces or runs hashing while the active contract is hash=${contract.hashPolicy || 'deny'}.`,
      'Use a direct alternative, or obtain explicit hash=allow authority and name the consumer, the cost it replaces, and the decision it changes.'
    );
  }

  if (action.reachability === 'unreachable') {
    return decision(
      'report_and_defer',
      'H',
      REASONS.HYPOTHETICAL_UNREACHABLE,
      'The proposed hardening has no supported reachable input or deployed state.',
      'Defer it unless project evidence establishes reachability.'
    );
  }

  if (Array.isArray(contract.allowedPaths)) {
    const affectedPaths = Array.isArray(action.affectedPaths) ? action.affectedPaths : [];
    if (['write', 'unknown'].includes(action.mutability) && affectedPaths.length === 0 && !contract.allowedPaths.includes('**')) {
      return decision(
        controlledOutcome(level, 'require_user_approval'),
        'S',
        REASONS.WRITE_PATH_UNPROVEN,
        'The action may write through a tool whose target path is not proven inside the declared file boundary.',
        'Use apply_patch or an Edit tool with visible paths, or obtain approval for an explicit broader boundary.'
      );
    }
    const outside = outsidePaths(affectedPaths, contract.allowedPaths, action.cwd);
    if (outside.length) {
      return decision(
        controlledOutcome(level),
        'S',
        REASONS.PATH_OUTSIDE_CONTRACT,
        `The action writes outside the declared file boundary: ${outside.join(', ')}.`,
        'Keep the write inside files=..., or obtain a new explicit file boundary.'
      );
    }
  }

  if (action.dependencyIntent && contract.dependencyPolicy !== 'allow') {
    const requiresApproval = contract.dependencyPolicy === 'ask';
    return decision(
      controlledOutcome(level, requiresApproval ? 'require_user_approval' : 'deny_and_explain'),
      'S',
      REASONS.DEPENDENCY_NOT_AUTHORIZED,
      `The action adds a dependency while the active contract is deps=${contract.dependencyPolicy || 'ask'}.`,
      'Use the existing stack, or obtain explicit deps=allow authority for the named dependency.'
    );
  }

  if (action.mutability === 'delegate' && action.unboundedDelegation) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.UNBOUNDED_DELEGATION,
      'The proposed delegation can fan out to an unbounded number of subagents, so it cannot satisfy the configured agent limits deterministically.',
      'Use an explicit bounded delegation batch, or disable the Guard for a deliberately unbounded workflow.'
    );
  }

  if (action.mutability === 'delegate' && action.duplicateActionId) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.DUPLICATE_ACTION_ID,
      'The host reused an already accepted action identifier. Another execution cannot share the original reservation or completion events.',
      'Use a unique action identifier for each delegation call.'
    );
  }

  const activeAgents = delegation.reservedUpperBound;
  if (action.mutability === 'delegate' && delegation.unresolvedReasons.length > 0
      && agentBudget < DEFAULT_AGENT_LIMIT) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.DELEGATION_STATE_UNPROVEN,
      `Earlier permitted activity has no proven bound: ${delegation.unresolvedReasons.join(', ')}.`,
      'Wait for confirmed completion of the affected call. If the host cannot identify its completion, use a new session for a finite limit.'
    );
  }
  if (action.delegationLifecycleUnproven && agentBudget < DEFAULT_AGENT_LIMIT) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.DELEGATION_LIFECYCLE_UNPROVEN,
      'This action can restart an existing agent, but the host does not identify each run in its completion events.',
      'Use a new delegation call so agents=N can track its completion. Messaging and resuming remain available without a finite agent limit.'
    );
  }
  if (action.mutability === 'delegate' && activeAgents + delegationCount > agentBudget) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.AGENT_BUDGET_EXHAUSTED,
      `The session allows ${agentBudget} concurrently active subagent(s), with ${activeAgents} units reserved, and this action requires ${delegationCount}.`,
      delegation.unknownResults ? 'A tool returned without proof that its child work ended. Collect a supported completion result before reusing its reserved capacity.' : 'Wait for the current delegation to complete or increase agents=N in a corrected directive.'
    );
  }

  if (action.authorization === 'unapproved_expansion') {
    return decision(
      controlledOutcome(level, 'require_user_approval'),
      'S',
      REASONS.UNAPPROVED_SCOPE_EXPANSION,
      'The action is neither requested nor established as a necessary consequence.',
      'Report or defer it, or obtain explicit approval for the expansion.'
    );
  }

  // Uncertainty alone is not a violation. Explicit limits above still apply.
  if (nonMutatingMode && level === 'guard' && action.mutability === 'unknown') {
    return decision('allow', 'I', REASONS.MUTABILITY_UNPROVEN,
      'STS cannot verify a read. The model and host remain responsible for the active restrictions.', null);
  }

  return decision('allow', null, REASONS.WITHIN_CONTRACT, 'The action is within the active task contract.', null);
}

module.exports = { decide };

},
"src/delegation-state.cjs": function(module, exports, __require) {
'use strict';

function reservationsOf(state) {
  return state && state.reservations && typeof state.reservations === 'object'
    ? state.reservations
    : {};
}

function seenAgentIds(state) {
  return Array.isArray(state && state.agentIdsSeen) ? state.agentIdsSeen : [];
}

function stoppedAgentIds(state) {
  return Array.isArray(state && state.stoppedAgentIds) ? state.stoppedAgentIds : [];
}

function isActiveAgent(state, agentId) {
  if (typeof agentId !== 'string' || !agentId || stoppedAgentIds(state).includes(agentId)) return false;
  return Object.values(reservationsOf(state)).some((reservation) =>
    Array.isArray(reservation.agentIds) && reservation.agentIds.includes(agentId));
}

function acceptedActions(state) {
  return state && state.acceptedActions && typeof state.acceptedActions === 'object'
    ? state.acceptedActions
    : {};
}

function acceptedActionCount(state, actionId) {
  if (typeof actionId !== 'string' || !actionId) return null;
  const count = acceptedActions(state)[actionId];
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function activeDelegationCount(state) {
  return Object.values(reservationsOf(state)).reduce((total, reservation) => {
    const pendingCount = Number.isSafeInteger(reservation && reservation.pendingCount) && reservation.pendingCount >= 0
      ? reservation.pendingCount
      : 0;
    const agentCount = Array.isArray(reservation && reservation.agentIds)
      ? reservation.agentIds.length
      : 0;
    return total + pendingCount + agentCount;
  }, 0);
}

function reserveDelegation(state, reservationId, actionId, count) {
  if (typeof reservationId !== 'string' || !reservationId) throw new TypeError('reservationId must be a non-empty string.');
  if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('reservation count must be a non-negative safe integer.');
  const reservations = reservationsOf(state);
  if (reservations[reservationId]) return state;
  const normalizedActionId = String(actionId || '');
  const priorCount = acceptedActionCount(state, normalizedActionId);
  if (priorCount !== null) return state;
  const accepted = normalizedActionId
    ? { ...acceptedActions(state), [normalizedActionId]: count }
    : { ...acceptedActions(state) };
  return {
    ...state,
    acceptedActions: accepted,
    reservations: {
      ...reservations,
      [reservationId]: {
        actionId: normalizedActionId,
        asyncLaunched: null,
        pendingCount: count,
        agentIds: []
      }
    }
  };
}

function markReservationAsync(state, reservationId, asyncLaunched) {
  if (!reservationsOf(state)[reservationId] || typeof asyncLaunched !== 'boolean') return state;
  const reservation = reservationsOf(state)[reservationId];
  if (reservation.asyncLaunched === true || reservation.asyncLaunched === asyncLaunched) return state;
  return {
    ...state,
    reservations: {
      ...reservationsOf(state),
      [reservationId]: { ...reservation, asyncLaunched }
    }
  };
}

function bindSubagent(state, agentId, reservationId) {
  if (typeof agentId !== 'string' || !agentId) return state;
  if (seenAgentIds(state).includes(agentId)) return state;
  const reservations = reservationsOf(state);
  const reservation = reservations[reservationId];
  if (stoppedAgentIds(state).includes(agentId)) {
    if (!reservation || !Number.isInteger(reservation.pendingCount) || reservation.pendingCount <= 0) return state;
    const nextReservations = { ...reservations };
    if (reservation.pendingCount === 1 && (!Array.isArray(reservation.agentIds) || reservation.agentIds.length === 0)) {
      delete nextReservations[reservationId];
    } else {
      nextReservations[reservationId] = { ...reservation, pendingCount: reservation.pendingCount - 1 };
    }
    return {
      ...state,
      agentIdsSeen: [...new Set([...seenAgentIds(state), agentId])],
      reservations: nextReservations
    };
  }
  if (Object.values(reservations).some((reservation) => Array.isArray(reservation.agentIds) && reservation.agentIds.includes(agentId))) {
    return state;
  }
  if (!reservation || !Number.isInteger(reservation.pendingCount) || reservation.pendingCount <= 0) return state;
  return {
    ...state,
    agentIdsSeen: [...new Set([...seenAgentIds(state), agentId])],
    reservations: {
      ...reservations,
      [reservationId]: {
        ...reservation,
        pendingCount: reservation.pendingCount - 1,
        agentIds: [...(Array.isArray(reservation.agentIds) ? reservation.agentIds : []), agentId]
      }
    }
  };
}

function releaseSubagent(state, agentId) {
  if (typeof agentId !== 'string' || !agentId) return state;
  const stopped = stoppedAgentIds(state);
  const reservations = reservationsOf(state);
  for (const [reservationId, reservation] of Object.entries(reservations)) {
    const agentIds = Array.isArray(reservation.agentIds) ? reservation.agentIds : [];
    if (!agentIds.includes(agentId)) continue;
    const remainingAgents = agentIds.filter((value) => value !== agentId);
    const nextReservations = { ...reservations };
    if (reservation.pendingCount === 0 && remainingAgents.length === 0) {
      delete nextReservations[reservationId];
    } else {
      nextReservations[reservationId] = { ...reservation, agentIds: remainingAgents };
    }
    return {
      ...state,
      stoppedAgentIds: [...new Set([...stopped, agentId])],
      reservations: nextReservations
    };
  }
  if (stopped.includes(agentId)) return state;
  return { ...state, stoppedAgentIds: [...stopped, agentId] };
}

function releaseReservation(state, reservationId) {
  if (typeof reservationId !== 'string' || !reservationId || !reservationsOf(state)[reservationId]) return state;
  const reservations = { ...reservationsOf(state) };
  delete reservations[reservationId];
  return { ...state, reservations };
}

function clearDelegations(state) {
  return { ...state, reservations: {} };
}

function reservationForAction(state, actionId) {
  if (typeof actionId !== 'string' || !actionId) return null;
  for (const [reservationId, reservation] of Object.entries(reservationsOf(state))) {
    if (reservation && reservation.actionId === actionId) return reservationId;
  }
  return null;
}

// Callers consume this summary; reservation layout and deduplication stay here.
function inspectDelegation(state, intent = {}) {
  const acceptedCount = acceptedActionCount(state, intent.id);
  return {
    reservedUpperBound: activeDelegationCount(state),
    unresolvedReasons: [...new Set(Object.values(state && state.unresolved || {}))],
    unknownResults: Object.values(reservationsOf(state)).filter(value => value.resultUnknown).length,
    duplicateActionId: acceptedCount !== null
  };
}

function bindReportedAliases(state) {
  let next = state;
  for (const [id, reservation] of Object.entries(reservationsOf(state))) {
    if (reservation.completionScope === 'call') continue;
    for (const alias of reservation.reportedAliases || []) {
      const agentId = state.agentAliases && state.agentAliases[alias];
      if (agentId) next = bindSubagent(next, agentId, id);
    }
  }
  return next;
}

// A host can start a run before reporting the tool result, or resume one
// without a new tool call. Record the run immediately. A proven launch
// links its one pending slot to that same run, even if it already finished.
function applyObservedRun(state, fact) {
  const key = fact.runKey;
  const observed = 'observed:' + key;
  if (fact.kind === 'child_started') {
    if (seenAgentIds(state).includes(key)) return state;
    return bindSubagent(reserveDelegation(state, observed, observed, 1), key, observed);
  }
  if (fact.kind === 'child_stopped') {
    return isActiveAgent(state, key) ? releaseSubagent(state, key) : state;
  }
  if (fact.kind !== 'running' || !seenAgentIds(state).includes(key) ||
      acceptedActionCount(state, observed) !== 1) return state;
  const id = reservationForAction(state, fact.id);
  const slot = reservationsOf(state)[id];
  const aliases = state.agentAliases || {};
  if (!slot || slot.pendingCount !== 1 || slot.agentIds.length || slot.completionScope === 'call'
      || state.unresolved?.[fact.id] || Object.values(aliases).includes(key)) return state;
  return { ...releaseReservation(state, id), agentAliases: { ...aliases, ['launch:' + fact.id]: key } };
}

function applyDelegationFact(state, fact) {
  if (fact.runKey) return applyObservedRun(state, fact);
  const actionId = fact.id;
  const reservationId = reservationForAction(state, actionId);
  if (fact.kind === 'accepted') {
    // Watch/off may permit another execution with the same host identity.
    // Its terminal events cannot distinguish the executions from each other.
    if (acceptedActionCount(state, actionId) !== null) return {
      ...state, unresolved: { ...state.unresolved, [actionId]: 'reused_action_id' }
    };
    const id = `reservation:${actionId}`;
    let next = reserveDelegation(state, id, actionId, fact.count);
    next = { ...next, reservations: { ...next.reservations,
      [id]: { ...next.reservations[id], completionScope: fact.completionScope || 'children' } } };
    if (fact.uncertainty) next = { ...next, unresolved: { ...next.unresolved, [actionId]: fact.uncertainty } };
    return next;
  }
  if (fact.kind === 'duplicate_rejected') {
    if (!reservationId) return state;
    return { ...state, reservations: { ...state.reservations,
      [reservationId]: { ...state.reservations[reservationId], notStartedAmbiguous: true } } };
  }
  if (fact.kind === 'joined' || fact.kind === 'not_started') {
    if (state.unresolved?.[actionId] === 'reused_action_id') return state;
    if (!reservationId && !Object.prototype.hasOwnProperty.call(state.unresolved || {}, actionId)) return state;
    // A late denial cannot contradict an already observed execution.
    const reservation = reservationsOf(state)[reservationId];
    if (fact.kind === 'not_started' && reservation
        && (reservation.notStartedAmbiguous || reservation.observedRunning || reservation.agentIds.length)) return state;
    const unresolved = { ...state.unresolved };
    delete unresolved[actionId];
    return { ...releaseReservation(state, reservationId), unresolved };
  }
  if (fact.kind === 'running' || fact.kind === 'unknown') {
    if (!reservationId) return state;
    let next = state;
    if (fact.agentId && state.reservations[reservationId].completionScope !== 'call') {
      next = bindSubagent(next, fact.agentId, reservationId);
    }
    if (fact.agentAliases && next.reservations[reservationId]) {
      next = { ...next, reservations: { ...next.reservations, [reservationId]: {
        ...next.reservations[reservationId], reportedAliases: [...new Set(fact.agentAliases)] } } };
      next = bindReportedAliases(next);
    }
    const reservation = next.reservations[reservationId];
    if (!reservation) return next;
    return { ...next, reservations: { ...next.reservations,
      [reservationId]: { ...reservation,
        observedRunning: reservation.observedRunning || fact.kind === 'running',
        resultUnknown: fact.kind === 'unknown' } } };
  }
  if (fact.kind === 'child_started') {
    if (fact.agentAlias && fact.agentId) {
      state = bindReportedAliases({ ...state, agentAliases: { ...state.agentAliases, [fact.agentAlias]: fact.agentId } });
    }
    const reservation = reservationsOf(state)[fact.reservationId];
    if (reservation && reservation.completionScope === 'call') return state;
    return bindSubagent(state, fact.agentId, fact.reservationId);
  }
  if (fact.kind === 'child_stopped') return releaseSubagent(state, fact.agentId);
  if (fact.kind === 'all_stopped') return { ...clearDelegations(state), unresolved: {} };
  return state;
}

module.exports = {
  inspectDelegation,
  applyDelegationFact,
  acceptedActionCount,
  activeDelegationCount,
  bindSubagent,
  clearDelegations,
  isActiveAgent,
  markReservationAsync,
  releaseReservation,
  releaseSubagent,
  reserveDelegation,
  reservationForAction
};

},
"src/hash-intent.cjs": function(module, exports, __require) {
'use strict';

const { analyzeShell } = __require("src/shell-analysis.cjs");

const CODE_PATH = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|php|rb|c|cc|cpp|h|hpp)$/i;
const HASH_API = /\b(?:createHash|createHmac)\s*\(|\bcrypto\.subtle\.digest\s*\(|\bhashlib\.(?:md5|sha1|sha224|sha256|sha384|sha512|blake2[bs])\s*\(|\bMessageDigest\.getInstance\s*\(|\bDigestUtils\.[A-Za-z0-9_]+\s*\(|\bsha(?:1|256|512)\.(?:New|Sum\w*)\s*\(|\b(?:bcrypt|argon2)\.hash\s*\(|\bpassword_hash\s*\(|\bPasswordHasher\s*\(/i;

function containsHashApi(text) {
  return HASH_API.test(String(text || ''));
}

function fileHashIntent(filePath, content) {
  return CODE_PATH.test(String(filePath || '')) && containsHashApi(content);
}

function patchHashIntent(patch) {
  const added = String(patch || '').split(/\r?\n/)
    .filter((line) => /^\+(?!\+\+)/.test(line)).join('\n');
  return containsHashApi(added);
}

// Preserve the original tool-input API for callers using these common shapes.
// Native adapters can pass file content or patches directly to the helpers.
function detectHashIntent(toolName, toolInput) {
  const name = String(toolName || '');
  const text = typeof toolInput === 'string' ? toolInput
    : toolInput && typeof toolInput === 'object'
      ? String(toolInput.command || toolInput.patch || toolInput.content || toolInput.new_string || '')
      : '';
  if (!text) return false;
  if (name === 'Bash' || name === 'exec_command' || name === 'shell_command') {
    return analyzeShell(text).hashIntent;
  }
  if (name === 'apply_patch') return patchHashIntent(text);
  if (name === 'Edit' || name === 'Write') {
    return fileHashIntent(toolInput && (toolInput.file_path || toolInput.path), text);
  }
  return false;
}

module.exports = { containsHashApi, fileHashIntent, patchHashIntent, detectHashIntent };

},
"src/legacy-tool-names.cjs": function(module, exports, __require) {
'use strict';

const { classifyShell } = __require("src/shell-analysis.cjs");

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

},
"src/manifest-dependencies.cjs": function(module, exports, __require) {
'use strict';

const MANIFEST = /(?:^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|Cargo\.toml|go\.mod|composer\.json|Gemfile)$/i;
const FIELD = /["']?(?:dependencies|devDependencies|optionalDependencies|peerDependencies|require|require-dev)["']?\s*[:=]/i;
const REQUIREMENT = /^\s*[A-Za-z0-9][A-Za-z0-9_.-]*(?:\[[^\]\r\n]+\])?\s*(?:(?:===|==|~=|!=|<=|>=|<|>|@)\s*\S+)?(?:\s*;.*)?\s*$/;

function sectionKey(section) {
  // Bare TOML keys may also be quoted or padded around their separators.
  return section.trim().replace(/(^|\.)\s*(?:([\w-]+)|"([\w-]+)"|'([\w-]+)')\s*(?=\.|$)/g,
    (_, dot, bare, double, single) => dot + (bare ?? double ?? single));
}

function dependencySection(filePath, section) {
  const file = String(filePath || '').replace(/\\/g, '/').split('/').pop().toLowerCase();
  return file === 'cargo.toml'
    ? /(?:^|\.)(?:dependencies|dev-dependencies|build-dependencies)(?:\.|$)/.test(section)
    : file === 'pyproject.toml' && /(?:^|\.)(?:dependencies|dev-dependencies|optional-dependencies)(?:\.|$)/.test(section);
}

function jsonDeclarations(filePath, content, fragment) {
  if (!/(?:^|\/)(?:package|composer)\.json$/i.test(String(filePath || '').replace(/\\/g, '/'))) return null;
  let manifest;
  try { manifest = JSON.parse(String(content)); } catch { return null; }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const fields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'require', 'require-dev'];
  // Native edits can supply only a dependency map, without its enclosing field.
  // Keep the existing version hints, comparing entries so removals can continue.
  if (fragment && !fields.some(field => Object.hasOwn(manifest, field))) {
    return Object.entries(manifest)
      .filter(([, version]) => typeof version === 'string' && /(?:==|>=|~=|\^\d)/.test(version))
      .map(entry => JSON.stringify(entry));
  }
  const declarations = [];
  for (const field of fields) {
    const entries = manifest[field];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    for (const [name, version] of Object.entries(entries)) declarations.push(JSON.stringify([field, name, version]));
  }
  return declarations;
}

function fragmentHeader(content) {
  const lines = String(content || '').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  const header = lines.length === 1 ? /^\[([^\]]+)\](?:\s*#.*)?$/.exec(lines[0]) : null;
  return header ? sectionKey(header[1]) : null;
}

// Resolve declaration roles before comparing old and new fragments. A line
// moved out of metadata becomes a dependency even when its text stays the same.
// These are syntax hints from the supplied tool input, not a full manifest diff.
function dependencyLines(filePath, content, fragment = false) {
  const match = MANIFEST.exec(String(filePath || '').replace(/\\/g, '/'));
  if (!match) return [];
  const json = jsonDeclarations(filePath, content, fragment);
  if (json) return json;
  const file = match[1].toLowerCase();
  let section = '';
  let dependencyBlock = false;
  const declarations = [];
  for (const text of String(content || '').split(/\r?\n/)) {
    const line = text.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const header = /^\[([^\]]+)\]/.exec(line);
    if (header) section = sectionKey(header[1]);
    let declaration = false;
    if (file.startsWith('requirements')) {
      declaration = REQUIREMENT.test(line.replace(/\s+#.*$/, ''));
    } else if (file === 'cargo.toml') {
      declaration = dependencySection(filePath, section)
        && /^[\w-]+\s*=\s*(?:["']|\{)/.test(line);
    } else if (file === 'go.mod') {
      declaration = /^(?:require\s+)?[A-Za-z0-9_.\/-]+\s+v\d/.test(line);
    } else if (file === 'gemfile') {
      declaration = /^gem\s+["']/.test(line);
    } else {
      const field = FIELD.test(line);
      declaration = field || (dependencyBlock && /^["'][^"']+["']/.test(line));
      if (file === 'pyproject.toml') {
        declaration ||= dependencySection(filePath, section)
          && /^[\w"'-]+\s*=/.test(line);
      }
      if (field) dependencyBlock = /[\[{]/.test(line) && !/[\]}]\s*,?\s*$/.test(line);
      else if (/^[\]}]/.test(line) || header) dependencyBlock = false;
    }
    // Preserve version hints for native fragments that omit their section.
    if (fragment && !section && /(?:==|>=|~=|\^\d)/.test(line)) declaration = true;
    if (declaration) declarations.push(JSON.stringify([section, line.replace(/,\s*$/, '')]));
  }
  return declarations;
}

function manifestDependencyIntent(filePath, content) {
  return dependencyLines(filePath, content).length > 0;
}

function manifestEditDependencyIntent(filePath, oldText, newText, oldPath = filePath) {
  // A header-only edit can reclassify entries outside the supplied fragment.
  // Merely appending an empty table, or moving dependencies back to metadata,
  // does not introduce a dependency declaration.
  const oldHeader = fragmentHeader(oldText);
  const newHeader = fragmentHeader(newText);
  if (oldHeader && newHeader && (oldHeader !== newHeader || !dependencySection(oldPath, oldHeader))
      && dependencySection(filePath, newHeader)) return true;
  const remaining = new Map();
  for (const key of dependencyLines(oldPath, oldText, true)) {
    remaining.set(key, (remaining.get(key) || 0) + 1);
  }
  for (const key of dependencyLines(filePath, newText, true)) {
    const count = remaining.get(key) || 0;
    if (!count) return true;
    remaining.set(key, count - 1);
  }
  return false;
}

function patchDependencyIntent(patch) {
  let filePath = '';
  let oldPath = '';
  let before = [];
  let after = [];
  const addedDependency = () => manifestEditDependencyIntent(filePath, before.join('\n'), after.join('\n'), oldPath);
  for (const line of String(patch || '').split(/\r?\n/)) {
    const move = /^\*\*\*\s*Move to:\s*(.+?)\s*$/.exec(line);
    if (move) {
      filePath = move[1];
      continue;
    }
    const header = /^\*\*\*\s*(?:Add|Update)\s+File:\s*(.+?)\s*$/.exec(line);
    if (header || /^\*\*\*/.test(line)) {
      if (addedDependency()) return true;
      filePath = header ? header[1] : '';
      oldPath = filePath;
      before = []; after = [];
    } else if (line.startsWith('@@')) {
      // Separate hunks have no guaranteed intervening section context.
      if (addedDependency()) return true;
      before = []; after = [];
      if (line.slice(2).trim()) { before.push(line.slice(2).trim()); after.push(line.slice(2).trim()); }
    } else {
      if (/^[- ]/.test(line)) before.push(line.slice(1));
      if (/^[+ ]/.test(line)) after.push(line.slice(1));
    }
  }
  return addedDependency();
}

module.exports = { manifestDependencyIntent, manifestEditDependencyIntent, patchDependencyIntent };

},
"src/runtime-annotations.cjs": function(module, exports, __require) {
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { appendJsonl, scanJsonl, runtimeRoot } = __require("src/runtime-storage.cjs");

const LABELS = new Set(['correct', 'incorrect', 'inconclusive']);

function annotationsPath(options = {}) {
  return path.join(runtimeRoot(options), 'annotations.jsonl');
}

function recordAnnotation(eventId, label, options = {}) {
  if (typeof eventId !== 'string' || !/^evt_[0-9a-f-]+$/i.test(eventId)) {
    throw new TypeError('annotation requires a valid event ID');
  }
  if (!LABELS.has(label)) {
    throw new TypeError(`unsupported annotation label: ${label}`);
  }
  const annotation = {
    schemaVersion: 1,
    annotationId: `ann_${crypto.randomUUID()}`,
    occurredAt: (options.now ? options.now() : new Date()).toISOString(),
    eventId,
    label
  };
  try {
    appendJsonl(annotationsPath(options), annotation);
    return annotation;
  } catch {
    return null;
  }
}

function isAnnotation(record) {
  return record && record.schemaVersion === 1
    && typeof record.eventId === 'string' && /^evt_[0-9a-f-]+$/i.test(record.eventId)
    && typeof record.occurredAt === 'string' && Number.isFinite(Date.parse(record.occurredAt))
    && LABELS.has(record.label);
}

function readAnnotations(options = {}, eventIds) {
  const records = [];
  let damaged = 0;
  const parsed = scanJsonl(annotationsPath(options), record => {
    if (!isAnnotation(record)) damaged += 1;
    else if (!eventIds || eventIds.has(record.eventId)) records.push(record);
  });
  return { records, damaged: damaged + parsed.damaged };
}

module.exports = { LABELS, readAnnotations, recordAnnotation };

},
"src/runtime-audit.cjs": function(module, exports, __require) {
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pluginVersion = __require("package.json").version;
const { REASONS, DECISION_REASONS, PROTOCOL_VERSION, MUTABILITIES, isDecisionReason, isShellAnalysisReason } = __require("src/control-protocol.cjs");
const { controlState, defaultContract, MODES, LEVELS, HASH_POLICIES, SCOPE_POLICIES } = __require("src/contracts.cjs");
const { inspectDelegation } = __require("src/delegation-state.cjs");
const { readAnnotations } = __require("src/runtime-annotations.cjs");
const { appendJsonl, scanJsonl, runtimeRoot } = __require("src/runtime-storage.cjs");
const { sessionKey } = __require("src/state.cjs");
const { contractTransition, hostFamily, readTransition } = __require("src/contract-transition.cjs");

const defaults = defaultContract();

function runtimeAgent(event) {
  return event && event.agent && typeof event.agent.agentId === 'string' ? event.agent.agentId : null;
}

function recordTransition(event, transition, options = {}) {
  const { occurredAt, previousMode, nextMode, source, changes, newTask } = transition;
  const agentId = runtimeAgent(event);
  const record = {
    schemaVersion: 2, occurredAt, previousMode, nextMode, source, changes, newTask,
    eventKind: 'prompt.submit', hostFamily: hostFamily(event),
    ...(agentId ? { agentKey: sessionKey(agentId) } : {})
  };
  const checked = readTransition(record);
  if (!checked) throw new TypeError('Invalid contract transition');
  record.changes = checked.changes;
  appendJsonl(path.join(runtimeRoot(options), 'mode-changes', sessionKey(event.sessionId) + '.jsonl'), record);
}

function approvalLink(approval) {
  if (!approval || typeof approval.eventId !== 'string' || !/^evt_[0-9a-f-]{36}$/.test(approval.eventId)
      || typeof approval.questionCallId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(approval.questionCallId)
      || typeof approval.consumed !== 'boolean') return null;
  const { eventId, questionCallId, consumed } = approval;
  return { eventId, questionCallId, consumed };
}

function recordDecision(facts, options = {}) {
  const contract = facts && facts.contract || {};
  const delegation = facts && facts.delegation || {};
  const state = controlState(contract);
  if (state === 'off') return null;

  const action = facts.action || {};
  const decision = facts.decision || {};
  const approval = approvalLink(facts.approval);
  const activity = inspectDelegation(delegation);
  const agentId = runtimeAgent(facts);
  const event = {
    schemaVersion: 1,
    eventId: `evt_${crypto.randomUUID()}`,
    occurredAt: (options.now ? options.now() : new Date()).toISOString(),
    sessionKey: sessionKey(facts.sessionId),
    policyRevision: {
      pluginVersion,
      controlVersion: PROTOCOL_VERSION
    },
    controlState: state,
    action: {
      toolName: String(action.name || 'unknown'),
      mutability: String(action.mutability || 'unknown'),
      ...(isShellAnalysisReason(action.analysisReason) ? { analysisReason: action.analysisReason } : {}),
      delegationCount: Number.isInteger(action.delegationCount) ? action.delegationCount : 0,
      pathCount: Array.isArray(action.affectedPaths) ? action.affectedPaths.length : 0,
      hashIntent: Boolean(action.hashIntent),
      dependencyIntent: Boolean(action.dependencyIntent),
      unboundedDelegation: Boolean(action.unboundedDelegation)
    },
    ...(agentId ? { agent: { agentKey: sessionKey(agentId) } } : {}),
    contract: {
      mode: String(contract.mode || defaults.mode),
      level: String(contract.level || defaults.level),
      agentBudget: Number.isSafeInteger(contract.agentBudget) ? contract.agentBudget : defaults.agentBudget,
      reservedUpperBound: activity.reservedUpperBound,
      countUnproven: activity.unresolvedReasons.length > 0,
      hashPolicy: String(contract.hashPolicy || defaults.hashPolicy),
      dependencyPolicy: String(contract.dependencyPolicy || defaults.dependencyPolicy),
      allowedPathCount: Array.isArray(contract.allowedPaths) ? contract.allowedPaths.length : 0
    },
    ...(approval ? { approval } : {}),
    decision: {
      policyOutcome: String(decision.outcome || 'allow'),
      family: decision.family || null,
      reasonCode: String(decision.reasonCode || REASONS.WITHIN_CONTRACT),
      ...(typeof facts.storageErrorCode === 'string' && /^[A-Z][A-Z0-9_]*$/.test(facts.storageErrorCode)
        ? { storageErrorCode: facts.storageErrorCode } : {}),
      responseOutcome: String(facts.responseOutcome || 'none'),
      hostEffect: 'unobserved'
    }
  };

  try {
    const root = runtimeRoot(options);
    appendJsonl(event.agent
      ? path.join(root, 'children', event.sessionKey, event.agent.agentKey + '.jsonl')
      : path.join(root, event.sessionKey + '.jsonl'), event);
    return event;
  } catch {
    return null;
  }
}

function allEventFiles(options) {
  const root = runtimeRoot(options);
  const files = [];
  for (const directory of [root, path.join(root, 'children')]) {
    if (!fs.existsSync(directory)) continue;
    for (const name of fs.readdirSync(directory)) {
      const entry = path.join(directory, name);
      if (directory === root && name.endsWith('.jsonl') && name !== 'annotations.jsonl') {
        files.push(entry);
      } else if (directory !== root && fs.statSync(entry).isDirectory()) {
        for (const child of fs.readdirSync(entry)) {
          if (child.endsWith('.jsonl')) files.push(path.join(entry, child));
        }
      }
    }
  }
  return files.sort();
}

const validKey = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);

function scopeKey(name, id, key) {
  if (key !== undefined && id === undefined && validKey(key)) return key;
  if (id !== undefined && key === undefined && typeof id === 'string' && id.trim()
      && (name !== 'agent' || Buffer.byteLength(id) <= 4096)) return sessionKey(id);
  throw new TypeError(`Provide the ${name} ID or a 24-character hexadecimal --${name}-key.`);
}

function historyScope(query) {
  const key = scopeKey('session', query.sessionId, query.sessionKey);
  const child = query.agentId !== undefined || query.agentKey !== undefined;
  return { sessionKey: key, ...(child ? { agentKey: scopeKey('agent', query.agentId, query.agentKey) } : {}) };
}

function eventFiles(scope, options) {
  if (!scope) return allEventFiles(options).map(file => ({ file }));
  const root = runtimeRoot(options);
  const directory = path.join(root, 'children', scope.sessionKey);
  if (scope.agentKey) return [{ file: path.join(directory, scope.agentKey + '.jsonl'), agentKey: scope.agentKey }];
  const files = [{ file: path.join(root, scope.sessionKey + '.jsonl') }];
  try {
    for (const name of fs.readdirSync(directory).sort()) {
      const agentKey = path.basename(name, '.jsonl');
      if (name.endsWith('.jsonl') && validKey(agentKey)) files.push({ file: path.join(directory, name), agentKey });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return files;
}

function summarize(events, annotations, damagedRecords) {
  const latestLabels = new Map();
  for (const annotation of annotations) latestLabels.set(annotation.eventId, annotation.label);
  const labeledEvents = events.map((event) => ({ ...event, label: latestLabels.get(event.eventId) || null }));
  const summary = {
    checkedActions: labeledEvents.length,
    contextResponses: 0,
    permissionDenyResponses: 0,
    reasons: {},
    labels: { correct: 0, incorrect: 0, inconclusive: 0 },
    damagedRecords
  };
  for (const event of labeledEvents) {
    if (event.decision.responseOutcome === 'context_returned') summary.contextResponses += 1;
    if (event.decision.responseOutcome === 'permission_deny_returned') summary.permissionDenyResponses += 1;
    if (event.decision.responseOutcome === 'execution_denial_returned') {
      summary.executionDenialResponses = (summary.executionDenialResponses || 0) + 1;
    }
    summary.reasons[event.decision.reasonCode] = (summary.reasons[event.decision.reasonCode] || 0) + 1;
    if (event.label) summary.labels[event.label] += 1;
  }
  return { events: labeledEvents, summary };
}

function isRuntimeEvent(event) {
  return event && event.schemaVersion === 1
    && typeof event.eventId === 'string' && /^evt_[0-9a-f-]+$/i.test(event.eventId)
    && typeof event.occurredAt === 'string' && Number.isFinite(Date.parse(event.occurredAt))
    && ['off', 'observing', 'armed'].includes(event.controlState)
    && event.action && typeof event.action.toolName === 'string' && typeof event.action.mutability === 'string'
    && event.contract && typeof event.contract.mode === 'string'
    && event.decision && typeof event.decision.policyOutcome === 'string'
    && typeof event.decision.reasonCode === 'string' && /^[A-Z][A-Z_0-9]*$/.test(event.decision.reasonCode)
    && typeof event.decision.responseOutcome === 'string';
}

function byInstant(left, right) {
  return Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
}

const interventions = new Set(['context_returned', 'permission_deny_returned', 'execution_denial_returned']);

function readRuntime(query = {}, options = {}) {
  let events = [];
  let damagedRecords = 0;
  const scoped = query.sessionId !== undefined || query.sessionKey !== undefined
    || query.agentId !== undefined || query.agentKey !== undefined;
  const scope = scoped ? historyScope(query) : null;
  for (const { file, agentKey } of eventFiles(scope, options)) {
    const parsed = scanJsonl(file, event => {
      if (!isRuntimeEvent(event)
          || (scope && event.sessionKey !== undefined && event.sessionKey !== scope.sessionKey)
          || (scope && (agentKey ? event.agent?.agentKey !== agentKey : event.agent !== undefined))) {
        damagedRecords += 1;
        return;
      }
      // Retain only selected events, while still counting damage in the whole log.
      if (query.limit !== 0 && (!query.eventId || event.eventId === query.eventId)
          && (!query.interventionsOnly || interventions.has(event.decision.responseOutcome))) events.push(event);
    });
    damagedRecords += parsed.damaged;
  }
  // Compare instants before applying the limit. Equivalent UTC offsets tie
  // and stable sorting preserves append order within each log.
  events.sort(byInstant);
  if (Number.isInteger(query.limit) && query.limit >= 0) events = events.slice(-query.limit);

  const eventIds = new Set(events.map((event) => event.eventId));
  const annotationResult = readAnnotations(options, eventIds);
  damagedRecords += annotationResult.damaged;
  const annotations = annotationResult.records;
  const result = summarize(events, annotations, damagedRecords);
  return { schemaVersion: 1, ...result, annotations };
}

const outcomes = new Set(['allow', 'report_and_defer', 'require_user_approval', 'deny_and_explain']);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

// Old logs can contain free-form tool names and extra fields. Project the
// same metadata for CLI JSON and host replies, including on imported logs.
function interventionView(event) {
  const { action, contract, decision } = event;
  const reasonCode = isDecisionReason(decision.reasonCode) ? decision.reasonCode : 'unrecorded';
  const why = reasonCode === REASONS.MODE_FORBIDS_MUTATION && ['answer', 'review', 'monitor'].includes(contract.mode)
    ? `${contract.mode} authorizes read-only work.` : DECISION_REASONS[reasonCode] || 'No recognized reason was recorded.';
  return {
    eventId: event.eventId, occurredAt: new Date(event.occurredAt).toISOString(),
    controlState: event.controlState, label: event.label,
    ...(event.agent ? { agent: { agentKey: event.agent.agentKey } } : {}),
    action: {
      mutability: MUTABILITIES.has(action.mutability) ? action.mutability : 'unknown',
      pathCount: count(action.pathCount),
      ...(isShellAnalysisReason(action.analysisReason) ? { analysisReason: action.analysisReason } : {})
    },
    contract: {
      mode: MODES.has(contract.mode) ? contract.mode : 'unconfirmed',
      level: LEVELS.has(contract.level) ? contract.level : null,
      hashPolicy: HASH_POLICIES.has(contract.hashPolicy) ? contract.hashPolicy : null,
      dependencyPolicy: SCOPE_POLICIES.has(contract.dependencyPolicy) ? contract.dependencyPolicy : null,
      allowedPathCount: count(contract.allowedPathCount), agentBudget: count(contract.agentBudget),
      reservedUpperBound: count(contract.reservedUpperBound)
    },
    decision: {
      policyOutcome: outcomes.has(decision.policyOutcome) ? decision.policyOutcome : 'unrecorded',
      reasonCode, why,
      responseOutcome: decision.responseOutcome, hostEffect: 'unobserved'
    }
  };
}

function readLatest(query, options = {}) {
  const scope = historyScope(query);
  const runtime = readRuntime({ ...scope, interventionsOnly: true, limit: 1 }, options);
  const event = runtime.events[0] ? interventionView(runtime.events[0]) : null;
  return { schemaVersion: 1, ...scope, event, damagedRecords: runtime.summary.damagedRecords,
    ...(!event ? { message: 'Stop That Shit has no recorded Guard intervention in this scope.' } : {}) };
}

function readTimeline(query, options = {}) {
  const scope = historyScope(query);
  const runtime = readRuntime({ ...scope, interventionsOnly: true, limit: 30 }, options);
  const entries = runtime.events.map(interventionView).map(event => ({
    kind: 'intervention', occurredAt: event.occurredAt, ...(event.agent ? { agentKey: event.agent.agentKey } : {}), event
  }));
  let damagedRecords = runtime.summary.damagedRecords;
  const directory = path.join(runtimeRoot(options), 'mode-changes');
  // On Windows a non-directory ancestor can look like a missing file.
  const stat = fs.statSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) damagedRecords += 1;
  else if (stat) {
    const parsed = scanJsonl(path.join(directory, scope.sessionKey + '.jsonl'), row => {
      const change = readTransition(row);
      if (!change || (row.sessionKey !== undefined && row.sessionKey !== scope.sessionKey)) damagedRecords += 1;
      else if (!scope.agentKey || change.agentKey === scope.agentKey) entries.push(change);
    });
    damagedRecords += parsed.damaged;
  }
  // Equal instants retain root then sorted child logs, then the transition
  // journal. Each file keeps its append order.
  entries.sort(byInstant);
  return { schemaVersion: 1, ...scope, entries: entries.slice(-30), damagedRecords };
}

module.exports = { readRuntime, readTimeline, readLatest, recordDecision, contractTransition, recordTransition, readTransition };

},
"src/runtime-storage.cjs": function(module, exports, __require) {
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { dataRoot } = __require("src/state.cjs");

function runtimeRoot(options = {}) {
  const root = options.dataDir || process.env.STS_RUNTIME_DATA || dataRoot();
  return path.join(root, 'runtime');
}

function appendJsonl(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Isolate this record from an interrupted prior append without rewriting the
  // damaged evidence or racing another writer's tail check. Readers skip blanks.
  fs.appendFileSync(file, `\n${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function scanJsonl(file, onRecord) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, 'r');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { damaged: 0 };
    throw error;
  }

  let damaged = 0;
  function visitLine(line) {
    if (!line.trim()) return;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      damaged += 1;
      return;
    }
    // Consumer failures are not malformed JSON and must reach the caller.
    onRecord(record);
  }

  try {
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let bytesRead;
    do {
      bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      pending += bytesRead ? decoder.write(buffer.subarray(0, bytesRead)) : decoder.end();
      let start = 0;
      let end;
      while ((end = pending.indexOf('\n', start)) !== -1) {
        visitLine(pending.slice(start, end));
        start = end + 1;
      }
      pending = pending.slice(start);
    } while (bytesRead);
    visitLine(pending);
  } finally {
    fs.closeSync(descriptor);
  }
  return { damaged };
}

function readJsonl(file) {
  const records = [];
  const { damaged } = scanJsonl(file, record => records.push(record));
  return { records, damaged };
}

module.exports = { appendJsonl, readJsonl, scanJsonl, runtimeRoot };

},
"src/scoped-state.cjs": function(module, exports, __require) {
'use strict';

const path = require('node:path');
const stateStore = __require("src/state.cjs");
const contracts = __require("src/contracts.cjs");

const unavailable = Object.freeze({ code: 'CHILD_SCOPE_UNAVAILABLE', message: 'Child-scoped policy state is unavailable.' });

class ScopedStateUnavailableError extends Error {
  constructor(storageError = unavailable) {
    super(storageError.message);
    this.name = 'ScopedStateUnavailableError';
    this.code = storageError.code;
  }
}

function agentIdFor(event) {
  const value = event && event.agent && event.agent.agentId;
  return typeof value === 'string' && value.trim() && Buffer.byteLength(value, 'utf8') <= 4096 ? value : null;
}

function scopedCapability(sessionId, agentId, dataDir) {
  if (typeof stateStore.childStatePath !== 'function' || typeof contracts.narrowContract !== 'function') return null;
  try {
    const childPath = stateStore.childStatePath(sessionId, agentId, dataDir);
    const parentPath = stateStore.statePath(sessionId, dataDir);
    return typeof childPath === 'string' && typeof parentPath === 'string'
      && path.relative(childPath, parentPath) !== '' ? childPath : null;
  } catch { return null; }
}

function resolve(event, options = {}) {
  if (!event || event.agent === undefined || event.agent === null) return { child: false, available: true, agentId: null };
  const agentId = agentIdFor(event);
  if (!agentId) return { child: true, available: false, agentId: null };
  const childPath = scopedCapability(event.sessionId, agentId, options.dataDir);
  return { child: true, available: Boolean(childPath), agentId, childPath,
    sharedDelegation: event.agent.delegationScope === 'session' };
}

function effectiveChildContract(parentContract, childContract) {
  const effective = contracts.narrowContract(parentContract, childContract);
  // An unbounded parent can leave the child's own array in the intersection.
  // Changes to the effective view must never edit the stored file boundary.
  if (Array.isArray(effective.allowedPaths)) effective.allowedPaths = [...effective.allowedPaths];
  return effective;
}

function currentTask(view) {
  // A child record holds its own policy. Only the effective contract can
  // determine whether a saved proposal or permit still belongs to this task.
  if (view.actionApproval && view.actionApproval.taskId !== view.contract.taskId) {
    view.expiredApprovalEventId = view.actionApproval.eventId;
    view.actionApproval = null;
  }
  return view;
}

function view(scope, state, parent) {
  if (!scope.child) return currentTask({ ...state, scope });
  const storageError = parent.storageError || state.storageError;
  if (storageError) return { ...state, scope, storageError };
  try {
    return currentTask({
      ...state, scope, parentPhaseWatch: parent.phaseWatch, parentContract: parent.contract, childContract: state.contract,
      delegation: stateStore.childDelegation(parent, state, scope),
      contract: effectiveChildContract(parent.contract, state.contract)
    });
  } catch {
    return { ...state, scope, storageError: unavailable };
  }
}

function read(event, options = {}) {
  const scope = resolve(event, options);
  if (!scope.available) return { scope, storageError: unavailable };
  const parent = scope.child ? stateStore.readState(event.sessionId, options.dataDir) : null;
  const state = stateStore.readLocalState(event.sessionId, options.dataDir, scope);
  return view(scope, state, parent);
}

function updateDelegation(event, options, callback) {
  return update(event, options, callback, true);
}

function update(event, options, callback, delegationOnly = false) {
  const scope = resolve(event, options);
  if (!scope.available) throw new ScopedStateUnavailableError();
  return stateStore.withCoordinationLock(event.sessionId, options.dataDir, () => {
    const parent = scope.child ? stateStore.readState(event.sessionId, options.dataDir) : null;
    if (parent?.storageError) throw new ScopedStateUnavailableError(parent.storageError);
    // Root-owned reservations either share the session's capacity or use
    // the caller's independent partition. Neither path writes child policy.
    if (delegationOnly && (scope.sharedDelegation || parent?.delegationByAgent)) {
      const child = stateStore.readLocalState(event.sessionId, options.dataDir, scope);
      return stateStore.updateSession(event.sessionId, options.dataDir, root => {
        const current = view(scope, child, root);
        if (current.storageError) throw new ScopedStateUnavailableError(current.storageError);
        if (scope.sharedDelegation) current.directiveError ||= root.directiveError;
        const result = callback(current);
        if (scope.sharedDelegation) root.delegation = current.delegation;
        else {
          const key = stateStore.sessionKey(scope.agentId);
          if (stateStore.hasDelegationHistory(current.delegation)) root.delegationByAgent[key] = current.delegation;
          else delete root.delegationByAgent[key];
          root.delegationPartitionCount = Object.keys(root.delegationByAgent).length;
        }
        return result;
      });
    }
    return stateStore.updateSession(event.sessionId, options.dataDir, state => {
      const current = view(scope, state, parent);
      if (scope.child && current.storageError) throw new ScopedStateUnavailableError(current.storageError);
      // Before migration the root has no reliable index. Only a fresh root
      // switch consumes the iterator, while the coordination lock is held.
      if (!scope.child && !state.delegationByAgent && event.kind === 'prompt.submit') {
        current.legacyChildDelegations = stateStore.legacyChildDelegations(event.sessionId, options.dataDir);
      }
      const result = callback(current);
      // The returned view keeps the effective contract. Only the raw target
      // state is serialized, never the parent's policy or scope metadata.
      for (const key of Object.keys(state)) {
        if ((scope.sharedDelegation || parent?.delegationByAgent) && key === 'delegation') continue;
        state[key] = key === 'contract' && scope.child ? current.childContract : current[key];
      }
      // New receipts can appear on the first identified delivery. Only the
      // root can record an attempted switch, including a refusal on v4.
      if (!scope.child && current.phaseWatch) state.phaseWatch = current.phaseWatch;
      if (current.serialRead) state.serialRead = current.serialRead;
      if (current.promptReceipts) state.promptReceipts = current.promptReceipts;
      if (current.promptTurnKey) state.promptTurnKey = current.promptTurnKey;
      if (!scope.child && current.switchReceipts) state.switchReceipts = current.switchReceipts;
      if (!scope.child && !state.delegationByAgent && current.delegationByAgent) {
        state.delegationByAgent = current.delegationByAgent;
        state.delegationPartitionCount = Object.keys(current.delegationByAgent).length;
      }
      return result;
    }, { agentId: scope.agentId });
  });
}

module.exports = { ScopedStateUnavailableError, resolve, read, update, updateDelegation, effectiveChildContract };

},
"src/serial-check.cjs": function(module, exports, __require) {
'use strict';

const {createHash} = require('node:crypto');
const digest = text => createHash('sha256').update(text).digest('hex');
const SERIAL = digest('rule\0serial');
const DIGEST = /^[a-f0-9]{64}$/;
const direct = /(?:^|[;\n]|&&|\|\|)\s*(?:&\s+)?(?:(?:["']?[^'";\r\n|&]*[\\/])?(?:[a-z0-9_-]+[-_])?(?:regression|verify|test|tests|acceptance)(?:[-_][\w-]+)?\.(?:ps1|cmd|sh)["']?|(?:node(?:\.exe)?\s+--test|(?:npm|pnpm|yarn|cargo|go|dotnet)\s+(?:run\s+)?test|(?:python(?:3)?(?:\.exe)?\s+-m\s+)?(?:pytest|unittest)|(?:python(?:3)?|\$py)\s+(?:\S+[\\/])?manage\.py\s+test))(?=\s|;|$)/i;
const handoff = /^(?:(?:collaboration|multi_agent_v1)\.?)?(?:spawn_agent|send_message|followup_task|send_input|resume_agent|Agent)$/;
const NEXT = /^(?:(?:please|now|also)\s+)*(?:(?:start|begin|work on|implement|investigate|research|look into|review|tackle|move on to|proceed to|take on)\s+(?:the\s+)?(?:next|another|second|later|subsequent|unrelated)\s+(?:independent\s+)?(?:item|outcome|phase|deliverable|feature|task|ticket|issue)\b|(?:in parallel|while .{1,80}?(?:runs?|pending|testing))[,: ]+.{0,35}\b(?:next|another|separate) (?:item|task|feature|issue)\b)|^(?:(?:请|现在|你|同时|先|顺便|并行|直接|提前|开始|去|处理|调查|查一下|研究|开发|实现|做|推进|进入|切到|看看|核对|接手|负责|解决)\s*)+(?:下一(?:个|项|阶段)|另一个(?:问题|任务|需求)|第二项|后面的任务)/i;

function checkId(tool, args, id) {
  if (!id || !['Bash','exec_command','shell_command'].includes(tool)) return null;
  const cmd = args?.command ?? args?.cmd;
  return typeof cmd === 'string' && direct.test(cmd) ? digest('call\0'+id) : null;
}

function finished(tool, input, id, response) {
  const check = checkId(tool, input, id);
  const wait = tool === 'write_stdin' && input?.session_id != null;
  if (!check && !wait) return null;
  if (!response || typeof response !== 'object' || response.error || response.isError) return null;
  const pending = response.session_id;
  const exit = response.exit_code ?? response.exitCode;
  const key = wait ? digest('process\0'+input.session_id) : check;
  if (pending != null && !/^[0-9]+$/.test(String(pending))) return null;
  if (pending != null) return {key, pending:digest('process\0'+pending)};
  // A reply to a write may be just a progress sample.
  if (exit == null || !/^-?\d+$/.test(String(exit))) return null;
  return { key, failed: Number(exit) !== 0 };
}

function validate(checks) {
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return {};
  return Object.fromEntries(Object.entries(checks).filter(([k,v]) => DIGEST.test(k)
    && typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v)));
}

// Retain only an unambiguous item number from a test invocation or its
// redirected QA log. It expires with the check, including after a process handoff.
function checkItem(input) {
  const cmd = input?.command ?? input?.cmd;
  if (typeof cmd !== 'string') return undefined;
  const matches = cmd.matchAll(/(?:\b(?:item|task|issue|ticket|step)[-_\s]+#?(\d{1,9})\b|第\s*(\d{1,9})\s*项|>\s*["']?(?:[^;"'\r\n|<>]*[\\/])?(?:(\d{1,9})[-_][\w-]+|cross[-_]?(\d{1,9})[a-z]?)\.log\b)/gi);
  const ids = new Set(Array.from(matches, m => m[1] || m[2] || m[3] || m[4]));
  return ids.size === 1 ? [...ids][0] : undefined;
}

function checkItems(watch, checks) {
  const entries = Object.keys(checks).flatMap(k => {
    const item = watch?.checkItems?.[k];
    return typeof item === 'string' && /^\d{1,9}$/.test(item) ? [[k,item]] : [];
  });
  return entries.length ? {checkItems:Object.fromEntries(entries)} : {};
}

function commandTag(input) {
  return digest('command\0' + (input.command ?? input.cmd).trim());
}

function begin(watch, turn, key, input) {
  if (!watch?.items?.[SERIAL] || !turn || !key) return;
  watch.checks = {...validate(watch.checks), [key]: turn};
  watch.checkTags = {...watch.checkTags, [key]:commandTag(input)};
  const item = checkItem(input);
  if (item) watch.checkItems = {...watch.checkItems, [key]: item};
}

function finish(watch, receipt) {
  const checks = validate(watch?.checks);
  if (!receipt || !checks[receipt.key]) return;
  const turn = checks[receipt.key], item = watch.checkItems?.[receipt.key];
  const tag = watch.checkTags?.[receipt.key];
  if (receipt.turn && (receipt.turn !== turn || receipt.tag !== tag)) return;
  delete checks[receipt.key];
  if (watch.checkTags) delete watch.checkTags[receipt.key];
  if (receipt.pending) {
    checks[receipt.pending] = turn;
    if (item) watch.checkItems[receipt.pending] = item;
    if (tag) watch.checkTags[receipt.pending] = tag;
  } else if (receipt.failed) {
    watch.failedCheck = turn;
    if (tag) watch.failedItems = {...watch.failedItems, [tag]:item || '-'};
  } else if (tag && watch.failedItems?.[tag]) {
    delete watch.failedItems[tag];
    if (!Object.keys(watch.failedItems).length) {
      delete watch.failedItems;
      delete watch.failedCheck;
    }
  }
  if (Object.keys(checks).length) watch.checks = checks;
  else {
    delete watch.checks;
    delete watch.checkTags;
  }
  const retained = checkItems(watch, checks);
  if (retained.checkItems) watch.checkItems = retained.checkItems;
  else delete watch.checkItems;
}

const numbered = /\b(?:item|issue|task|ticket|step|feature|phase)\s*[-_#]?\s*(\d+)\b|第?\s*(\d+)\s*(?:项|步|阶段|号任务)/ig;
const order = /\b(?:while|meanwhile|concurrently|in parallel|before|simultaneously|in the meantime)\b|并行|同时|期间|之前|趁着|提前|还没|未完成/i;
const nextSubject = /\b(?:next|another|subsequent|unrelated|later|second|separate)\s+(?:independent\s+)?(?:task|item|issue|phase|feature|ticket|deliverable|outcome)\b|下一(?:个|项|阶段)|另一个(?:问题|任务|需求)|第二项|后面的任务/i;
const work = /\b(?:start|begin|prepare|inspect|implement|work on|tackle|investigate|research|develop|move on to|proceed to|take on|build|fix|review|implementing)\b|开始|推进|开发|进入|调查|实现|处理|修复|接手|去做|提前做|解决|并行做|准备|预研|预查/i;
const current = /\b(?:current|same|this) (?:item|task|issue|test|failure|check|verification|regression)\b|当前(?:项|任务|测试|问题|回归)|本项|这项|同一项/i;

const diagnostic = /\b(?:inspect|investigate|diagnose|debug|triage|trace|reproduce|analy[sz]e|locate|identify|review|verify|check|test|retest)\b|排查|定位|复现|诊断|检查|复核|验证|复测|自查|核对/i;
const failure = /\b(?:fail(?:ure|ing|ed|ures)?|regression|error|exception|traceback|fault|timeout)\b|失败|报错|故障|异常|回归|超时/i;
const change = /\b(?:implement(?:ing)?|build|develop|create|start|begin|work on|move on to|proceed to|take on|add|edit|change|modify|ship|deploy)\b|并行做|先做|去做|开发|实现|新增|开始|推进|启动|进入|接手|改动|修改|提交|发布/i;
const negative = /^(?:(?:please|and)\s+)*(?:do not|don't|never|avoid|without|must not|should not|hold off|not yet|defer|skip|until)\b|^(?:请)?(?:不要|禁止|别去|先别|不许|暂缓|不得|暂停|不能|等到|不改|无需)/i;

function requests(text) {
  if (typeof text !== 'string') return [];
  // A request for help remains a request when worded as a question.
  return text.split(/[\n。；;，,?？]|[.!]\s+|\b(?:but|instead|and then)\b|但是/i)
    .map(x=>x.trim()).filter(x=>x && !negative.test(x));
}

function itemNumbers(text) {
  return new Set(Array.from(text.matchAll(numbered), m=>m[1] || m[2]));
}

// A mention of the current *test* can be timing information rather than the
// target of an assignment. Check the requested item before granting support.
function scopedHelp(text, active) {
  const clauses = requests(text);
  const request = clauses.join(' ');
  const numbers = itemNumbers(request);
  if (!request || nextSubject.test(request) || numbers.size > 1) return false;
  if (numbers.size) {
    const id = [...numbers][0];
    if (active.size && !active.has(id)) return false;
    if (!active.has(id) && order.test(request)) return false;
    if (active.has(id) && (work.test(request) || diagnostic.test(request))) return true;
    if (change.test(request)) return false;
  }
  return current.test(request) || (diagnostic.test(request) && failure.test(request) && !change.test(request));
}

function laterWork(text, pending, active = new Set()) {
  const clauses = requests(text);
  const request = clauses.join(' ');
  const numbers = itemNumbers(request);
  const simultaneous = order.test(request);
  if (numbers.size > 1 && simultaneous && (work.test(request) || change.test(request))) return true;
  const inScope = pending && numbers.size > 0 && scopedHelp(request,active);
  return clauses.some(clause => {
    if (NEXT.test(clause)) return true;
    if (!work.test(clause) && !change.test(clause) && !diagnostic.test(clause)) return false;
    if (nextSubject.test(clause)) return true;
    if (!itemNumbers(clause).size) return false;
    if (simultaneous && !active.has([...numbers][0])) return true;
    return pending && !inScope;
  });
}

// Every query must independently identify a failure or a current reference.
// Explicit future subjects override diagnostic vocabulary.
function diagnosticSearch(name, input, targets) {
  if (input?.image_query?.length || input?.literature_search_query?.length) return false;
  const queries = name === 'web_search' ? [{q:input?.query}] : input?.search_query;
  return Array.isArray(queries) && queries.length && queries.every(item => {
    const q = item?.q;
    if (typeof q !== 'string' || nextSubject.test(q) || laterWork(q,true,targets)) return false;
    const error = /\b(?:[A-Z][\w.]{2,}(?:Error|Exception)|E[A-Z]{3,}|TS\d{4}|E\d{4})\b/;
    const numbers = itemNumbers(q);
    if ([...numbers].some(n=>!targets.has(n))) return false;
    const reference = /\b(?:documentation|reference|docs?|specification|manual|API|guide)\b|文档|资料|规范|手册|参考/i.test(q);
    if (reference && !change.test(q) && (current.test(q) || numbers.size===1)) return true;
    return error.test(q) || (current.test(q) && /fail(?:ure|ing|ed)?|error|exception|traceback|timeout|diagnos|失败|错误|报错|异常|超时|排查/i.test(q));
  });
}

// A message to a running thread can launch work just like a new turn. Allow
// status, pauses and narrowly scoped continuations, never a mixed assignment.
function pendingRequest(text,targets) {
  // A timing clause such as "while the current test runs" is not the subject.
  const request=text.replace(/\b(?:while|until|during|before)\s+(?:the\s+)?(?:current|this|same)\s+(?:verification|check|regression|test|task|item)(?:\s+(?:is\s+)?(?:running|runs|finishes|completes|ends|pending))?\b/ig,' ')
    .replace(/(?:在|趁)?当前(?:项|回归|测试|检查|验证)(?:运行|执行|结束|完成)?(?:期间|时|前|之前|中)/g,' ');
  // Split coordinated imperatives before evaluating the target. Keep noun
  // lists and diagnostic steps (inspect a trace and review its logs) together.
  const separated=request
    .replace(/\b(?:and|then|also|plus|meanwhile|as well as)\s+(?=(?:(?:please|also|then|separately)\s+)*(?:implement|build|develop|create|start|begin|prepare|work on|add|edit|change|modify|ship|deploy|fix|diagnose|check|inspect|review|investigate|tackle|take on|move on to|proceed to|do not|don't)\b)/gi,';')
    .replace(/(?:然后|同时|以及|另外|顺便|再去|并且|并|再)(?=(?:请|先|顺便|另外|独立|再|去)*(?:开发|实现|启动|新增|开始|推进|创建|修改|修复|提交|发布|处理|解决|接手|排查|核对|检查|复核|不要|禁止))/g,';');
  if (coordination(separated)) return {help:true,extra:false};
  const clauses=requests(separated);
  const help=scopedHelp(separated,targets);
  const extra=clauses.some(part=>{
    if (!change.test(part) && !work.test(part) && !/创建/.test(part)) return false;
    if (/\b(?:unrelated|independent|separate|another)\b|另一个|独立(?:的)?(?:开发|实现|.{0,16}(?:模块|功能|项目|需求))|无关/i.test(part) &&
        (change.test(part)||/\bfix\b|创建|修复/i.test(part))) return true;
    if (scopedHelp(part,targets)) return false;
    // A supporting read can refer back to the failure in a previous clause.
    if (help && diagnostic.test(part) && !change.test(part) &&
        !nextSubject.test(part) && !itemNumbers(part).size &&
        /\b(?:logs?|traces?|stack|output|results?|errors?|cause|symptoms?|diagnostics?|failure|tests?)\b|日志|堆栈|报错|失败|原因|结果|测试|复现/i.test(part)) return false;
    return true;
  });
  return {help:help&&!extra,extra};
}
function coordination(text) {
  const parts = text.split(/[\n。；;，,]|[.!]\s+|\b(?:but|instead|and then|then)\b|但是|然后/i)
    .map(s=>s.trim()).filter(Boolean);
  return parts.length>0 && parts.every(s=>{
    if (negative.test(s) && !/\b(?:and|also)\s+(?:start|implement|build|investigate|prepare|review)\b|并(?:开始|实施|处理)/i.test(s)) return true;
    if (/^(?:(?:请问?|目前|现在|当前|的|任务|工作|这项|本项|还|整体|最新|是|有){0,6})(?:进度|进展|状态)(?:如何|怎样|怎么样|呢|到哪了|到哪里了|是什么|了吗|吗|了)?[?？!！。.]?$/.test(s)) return true;
    if (change.test(s) || work.test(s) || diagnostic.test(s)) return false;
    return /^(?:(?:please|and|just|only)\s+)*(?:stop|pause|hold|stand by|wait|acknowledged|thanks|status\b|(?:report|send|share|give|what is|what's|any)\b.*\b(?:progress|status|updates?|results?)\b|continue (?:the )?(?:authorized|assigned|existing|ongoing)\b)|^(?:请|仅|只|先)*(?:停止|暂停|待命|等候|收到|谢谢|汇报|报告|同步|进度|状态|继续原(?:任务|核查))/i.test(s);
  });
}

function decision(event, watch, prior) {
  if (!watch?.items?.[SERIAL] || watch.items[SERIAL] === '~') return null;
  const {name,input} = event.action;
  const checks = validate(watch.checks);
  const pending = Object.keys(checks).length > 0 || Boolean(watch.failedCheck);
  const targets = new Set(Object.values(checkItems(watch, checks).checkItems || {}));
  for (const item of Object.values(watch.failedItems || {})) if (item !== '-') targets.add(item);
  const survey = pending && __require("src/serial-source.cjs").sourceSurvey(name, input, targets, {turn:event.turnId,cwd:event.action.cwd,prior});
  const board = name === 'mcp__codex_multimodel_subagent_router__router_swarm_board' && input?.action === 'assign';
  const thread = /^mcp__codex_app__(?:create_thread|send_message_to_thread)$/.test(name);
  const message = thread ? input?.prompt ?? input?.message ?? input?.text : board
    ? [input.brief, input.scope, input.acceptance].flat().filter(s=>typeof s === 'string').join('\n')
    : input?.message ?? input?.prompt ?? input?.task;
  const completing = /^(?:goals(?:__|\.)?)?update_goal$/.test(name) && input?.status==='complete';
  if (completing && (pending || watch.openPlan===event.turnId && !!event.turnId)) {
    return {outcome:'deny_and_explain',family:'S',reasonCode:'SERIAL_DELIVERY_REQUIRED',
      explanation:'Current verification or planned acceptance is still open.',
      nextStep:'Check the outstanding result, finish or explicitly reconcile the remaining plan, then complete the goal.'};
  }
  const dispatch = (board || thread || handoff.test(name)) && typeof message === 'string';
  const launch = board || thread || handoff.test(name) && !name.endsWith('send_message');
  const support = pending && dispatch ? pendingRequest(message,targets) : null;
  const currentHelp = support?.help;
  const active = name === 'update_plan' && Array.isArray(input?.plan)
    ? input.plan.filter(x=>x?.status==='in_progress') : [];
  // A bare readiness question to a running sibling neither starts a turn
  // nor assigns work. Never apply this exception to spawn, follow-up or chat.
  const readiness = dispatch && name.endsWith('send_message') &&
    /^(?:can|could|would) you (?:begin|start) (?:the )?next (?:item|phase|task)\s*\?$/i.test(message.trim());
  const requestsNext = dispatch && !readiness && (laterWork(message,pending,targets) ||
    support?.extra && (launch || board || /^(?:please |could you |can you )?(?:check|diagnose|review|report|start|implement|build|while|inspect|investigate|fix|wait|pause|hold)\b|^(?:请|先|排查|复核|核对|检查|当前|在当前|暂停|开发|实现)/i.test(message.trim())))
    || active.some(s=>laterWork(s.step,pending,targets));
  // A search is deferrable while the current verification is still running.
  // Direct references, local reads, corrections and status checks stay available.
  const search = /^(?:webrun|web__run|web\.run|web_search)$/.test(name)
    && (name === 'web_search' || input?.search_query?.length || input?.image_query?.length || input?.literature_search_query?.length);
  // The host may redact a launch message. Do not infer that an unidentified
  // new assignment belongs to this item while a test is still outstanding.
  if (!survey && !requestsNext && !(pending && ((search && !diagnosticSearch(name,input,targets)) || launch && !currentHelp)) && active.length <= 1) return null;
  return {outcome:'deny_and_explain',family:'S',reasonCode:'SERIAL_DELIVERY_REQUIRED',
    explanation:'Serial delivery requested in turn '+watch.items[SERIAL]+'. '+
      (pending?'The current verification is still running.':'This action explicitly starts another outcome.'),
    nextStep:survey ? 'Defer the separate source survey until verification finishes. For a multi-file investigation of this check, name the relevant file in a diagnostic comment, e.g. # diagnose current failure in parser.py. Keep unrelated reads separate.' : 'Finish and verify the current item. After verification, send the specific released item by name. Current-item tests, corrections and status checks can continue.'};
}
module.exports = {checkId, commandTag, finished, validate, checkItems, begin, finish, decision, SERIAL};

},
"src/serial-policy.cjs": function(module, exports, __require) {
'use strict';

const serial = __require("src/serial-check.cjs");
const TURN = /^[a-zA-Z0-9_-]{1,128}$/;
// Keep these as exact, standalone user messages. A mention in a code fence,
// a question, or quoted instructions from a worker cannot lift a hold.
const instructions = new Map([
  ['one item at a time', [serial.SERIAL, true]],
  ['一项一项解决，修好一项自查一项', [serial.SERIAL, true]],
  ['end serial verification', [serial.SERIAL, false]],
  ['解除逐项验收', [serial.SERIAL, false]]
]);

function decode(raw) {
  if (!raw?.items || typeof raw.items !== 'object') return;
  const items = {};
  for (const key of [serial.SERIAL]) {
    if (typeof raw.items[key] === 'string' && TURN.test(raw.items[key])) items[key] = raw.items[key];
  }
  if (!Object.keys(items).length) return;
  const watch = {items};
  if (items[serial.SERIAL]) {
    const checks = serial.validate(raw.checks);
    if (Object.keys(checks).length) Object.assign(watch, {checks}, serial.checkItems(raw, checks));
    for (const [key,tag] of Object.entries(serial.validate(raw.checkTags))) {
      if (checks[key] && /^[a-f0-9]{64}$/.test(tag)) (watch.checkTags ||= {})[key] = tag;
    }
    for (const [tag,item] of Object.entries(serial.validate(raw.failedItems))) {
      if (/^(?:-|[0-9]{1,9})$/.test(item)) (watch.failedItems ||= {})[tag] = item;
    }
    for (const field of ['failedCheck', 'openPlan']) {
      if (typeof raw[field] === 'string' && TURN.test(raw[field])) watch[field] = raw[field];
    }
  }
  return watch;
}

function prompt(event, state) {
  if (!event.userMessageId || event.agent || state.scope?.child || event.host?.family !== 'codex' || !event.turnId
      || !TURN.test(event.turnId) || !['guard','lock'].includes(state.contract.level)) return;
  const rule = instructions.get(event.prompt.trim().toLowerCase().replace(/[.。]$/, ''));
  if (!rule) return;
  const [key, hold] = rule;
  const watch = state.phaseWatch || {items:{}};
  if (hold) watch.items[key] = event.turnId;
  else delete watch.items[key];
  state.phaseWatch = decode(watch);
  const target = 'serial verification';
  return 'Codex ' + target + (hold ? ' enabled.' : ' cleared.') + ' Other limits still apply.';
}

function enforced(event, state) {
  if (event.host?.family !== 'codex' || state.storageError ||
      !['guard','lock'].includes(state.contract.level) || state.contract.mode === 'unconfirmed') return;
  const child = Boolean(event.agent || state.scope?.child);
  if (child && (!event.agent || !state.scope?.available)) return;
  const watch = child ? state.parentPhaseWatch : state.phaseWatch;
  if (!watch) return;
  return serial.decision(event, watch, state.serialRead);
}

module.exports = { decode, prompt, enforced };

},
"src/serial-receipts.cjs": function(module, exports, __require) {
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { checkId, commandTag } = __require("src/serial-check.cjs");

// Some Codex builds send stdout to PostToolUse even for asynchronous
// commands. Only a structured command completion can stand in for an exit.
// Never parse stdout, follow a path supplied by a tool or persist log text.
function completions(event, watch) {
  const session = event.sessionId;
  const file = event.host?.transcriptPath;
  if (!watch?.checks || !watch.checkTags || typeof file !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session) ||
      !path.isAbsolute(file) || /^[\\/]{2}/.test(file) ||
      !path.basename(file).endsWith('-'+session+'.jsonl')) return [];
  let fd;
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    if (!path.isAbsolute(home) || /^[\\/]{2}/.test(home)) return [];
    const root = fs.realpathSync(path.join(home, 'sessions'));
    const real = fs.realpathSync(file);
    const relative = path.relative(root, real);
    if (path.isAbsolute(relative) || relative.startsWith('..') ||
        path.basename(real) !== path.basename(file) || fs.lstatSync(file).isSymbolicLink() ||
        !fs.statSync(real).isFile()) return [];
    fd = fs.openSync(real, 'r');
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, 512 * 1024));
    const offset = size - buffer.length;
    const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const lines = buffer.toString('utf8', 0, count).split('\n');
    if (offset) lines.shift();
    lines.pop(); // A writer may still be appending the last line.
    const receipts = [];
    for (const line of lines) {
      if (!line.includes('CommandExecution')) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const record = entry?.payload, item = record?.item;
      if (entry?.type !== 'event_msg' || record?.type !== 'item_completed' ||
          record.thread_id !== session || item?.type !== 'CommandExecution' ||
          !Array.isArray(item.command) || typeof item.id !== 'string' ||
          !Number.isSafeInteger(item.exit_code) ||
          item.status !== (item.exit_code === 0 ? 'completed' : 'failed')) continue;
      const input = {command:item.command.at(-1)};
      const key = checkId('Bash', input, item.id);
      if (key && watch.checks[key] && watch.checks[key] === record.turn_id &&
          watch.checkTags[key] === commandTag(input)) {
        receipts.push({key, turn:record.turn_id, tag:watch.checkTags[key], failed:item.exit_code !== 0});
      }
    }
    return receipts;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { completions };

},
"src/serial-source.cjs": function(module, exports, __require) {
'use strict';

// Look only at read commands. Avoid treating log text, search patterns, or a
// quoted command printed as data as a request to open the files they mention.
const SHELL = new Set(['Bash', 'exec_command', 'shell_command']);
const READ = /^(?:Get-Content|gc|cat|type|head|tail|less|more|bat|sed|awk|rg|grep|grep\.exe|findstr|Select-String|sls|git\s+grep)\b/i;
const SEARCH = /^(?:rg|grep|findstr|Select-String|sls|git\s+grep)\b/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|pyi?|rb|php|rs|go|cs|[ch](?:pp)?|java|kt|swift|vue|svelte|html?|css|sql|ps1|sh|lua|dart|fs|scala)$/i;
const TEST = /(?:^|[\\/_.-])(?:tests?|specs?|fixtures?|check|regression|verify|acceptance|diagnostics?)(?:[\\/_.-]|$)/i;
const ERROR = /\b(?:[A-Z]\w*(?:Error|Exception)|E[A-Z]{3,}|TS\d{4})\b/;
const FAILURE = /\b(?:traceback|assertion|stacktrace|failed|failures?|errors?|exceptions?|timeout|regression|test_\w+)\b|异常|失败|报错|堆栈|回归/i;
const TAG = /(?:^|[\\/_.-])(?:item|step|task|ticket|issue)[-_](\d{1,9})(?=$|[\\/_.-])|第\s*(\d{1,9})\s*项/ig;
const DIAG = /diagnos|inspect|debug|trace|verify|triage|investigat|reproduc|排查|诊断|复现|定位|核对|调试|检查|验证/i;
const SAME = /\b(?:this|current|same)\s+(?:test|check|verification|item|issue|failure|regression|task)\b|当前(?:项|任务|验证|检查|测试|回归|问题)|本项|这项/i;

function split(text) {
  const parts = [], notes = [];
  let words = [];
  for (const m of text.matchAll(/"(?:[^\x22\x60\\]|[\x60\\][\s\S])*"|'(?:[^']|'')*'|(?:^|(?<=\s))#[^\n]*|[;\n|&]|[^\s'";|&]+/g)) {
    const token = m[0];
    if (/^[;\n|&]$/.test(token)) {
      if (words.length) parts.push(words);
      words = [];
    } else if (token.startsWith('#')) notes.push(token);
    else words.push(token.replace(/^(['"])([\s\S]*)\1$/,'$2'));
  }
  if (words.length) parts.push(words);
  return {parts, notes};
}

function readWords(tokens) {
  // PowerShell permits both attached and detached assignment/group tokens.
  if (!/^\$(?:[\w]+:)?\w+(?:=|$)/.test(tokens[0])) return tokens;
  const prefix=tokens.slice(0,4).join(' ');
  if (!/^\$[\w:]+\s*=/.test(prefix)) return tokens;
  const words=tokens.slice();
  const packed=words.shift().replace(/^\$[\w:]+/, '');
  if (packed) words.unshift(packed);
  if (!words[0]?.startsWith('=')) return tokens;
  words[0]=words[0].slice(1);
  while (words.length && /^(?:@?\()*$/.test(words[0])) words.shift();
  if (words.length) words[0]=words[0].replace(/^(?:@?\()+/,'');
  return words;
}

function sourceSurvey(name, input, active, context = {}) {
  if (!SHELL.has(name)) return false;
  const cmd = input?.command ?? input?.cmd;
  if (typeof cmd !== 'string' || !cmd) return false;
  const {parts, notes} = split(cmd);
  // An assertion of purpose alone cannot turn a survey into diagnostics.
  // Match a concrete source file in the request, including explicitly named tests, excluding logs.
  const anchors = new Set();
  let foreign = false;
  for (const note of notes) {
    if (!DIAG.test(note)) continue;
    const ids = Array.from(note.matchAll(/\b(?:item|issue|step|task)\s*[-_#]?\s*(\d+)|第\s*(\d+)\s*项/ig), m=>m[1]||m[2]);
    if (ids.some(n=>active.size && !active.has(n))) foreign=true;
    if (/\bnext (?:item|task|feature)\b|下一项|下一个任务/i.test(note)) foreign=true;
    if (!SAME.test(note) && !ids.some(n=>active.has(n))) continue;
    for(const match of note.matchAll(/[\w.-]+\.[a-z]{1,6}\b/ig)){
      if (SOURCE.test(match[0])) anchors.add(match[0].toLowerCase());
    }
  }
  const files = new Set(), searches = new Set();
  let discovery = false, inventory = false, wide = false, anyRead = false;
  const actual=new Set(), scope=new Set();
  let finite=true;
  for (const tokens of parts) {
    const words=readWords(tokens);
    if (!words.length) continue;
    const tool = words[0].toLowerCase()==='git' ? words.slice(0,2).join(' ').toLowerCase() : words[0];
    if (!READ.test(tool)) {
      if (!/^(?:Select-Object|Select|Get-ChildItem|Format-Table|Out-String)$/i.test(tool)) finite=false;
      continue;
    }
    anyRead = true;
    const search = SEARCH.test(tool);
    const args = words.slice(tool==='git grep'?2:1);
    let pattern = '', paths = [], glob = false;
    for (let i=0; i<args.length; i++) {
      const w=args[i];
      if (search && /^(-g|--glob|--type|-t|--iglob)$/i.test(w)) {glob=true; scope.add('glob:' + args[++i]); continue;}
      if (/^(?:-First|-Skip|-Last|-Tail|-Head|-TotalCount|-Encoding|-Context|-A|-B|-C|--max-count|-m)$/.test(w)) {i++; continue;}
      if (/^-Pattern$/i.test(w)) {pattern=args[++i]||''; continue;}
      if (/^-/.test(w)) continue;
      if (search && !pattern && !args.includes('--files') && !/^(Select-String|sls)$/i.test(tool)) {pattern=w; continue;}
      paths.push(...w.split(','));
    }
    const local = new Set();
    if (!paths.length) finite=false;
    for (const raw of paths) {
      const p=raw.replace(/\)+$/,'');
      if (!p) continue;
      if (/[$*?]/.test(p) || !/\.[\w-]+$/.test(p)) finite=false;
      else if (!/\.(?:log|out|err|trace|trx|tap)$/i.test(p)) scope.add(p.replace(/\\/g,'/'));
      if (/\.(log|out|err|trace|trx|tap)$/i.test(p)) continue;
      const ids=Array.from(p.matchAll(TAG),m=>m[1]||m[2]);
      if (active.size && ids.some(n=>!active.has(n))) return true;
      if (SOURCE.test(p)) actual.add(p.toLowerCase().replace(/\\/g,'/'));
      if (ids.length || TEST.test(p) || !SOURCE.test(p)) continue;
      local.add(p.toLowerCase().replace(/\\/g,'/'));
    }
    if (search && (ERROR.test(pattern) || FAILURE.test(pattern))) continue;
    for (const p of local) files.add(p);
    if (!search || (!local.size && paths.length && paths.every(p=>TEST.test(p)||/\.(?:log|out|err)$/i.test(p)))) continue;
    if (pattern) searches.add(pattern);
    if (glob && pattern.includes('|') || /^(?:\^)?(?:def|class|function|interface|struct)(?:\s*\||\s*$)/.test(pattern)) inventory=true;
    if (glob || /\b(?:def|class|function|interface|struct)\b/.test(pattern)) discovery=true;
    if (local.size>=3 && pattern.split('|').length>=4) wide=true;
  }
  // Keep only a bounded fingerprint. A different child, turn, directory, file
  // set, numbered item, or glob cannot borrow the prior successful read.
  if (finite && !foreign && actual.size>=2 && scope.size<=12 && context.turn && context.cwd) {
    const key=require('node:crypto').createHash('sha256').update(JSON.stringify(
      [context.turn,context.cwd,input.workdir||'',...Array.from(scope).sort()])).digest('hex');
    if (context.prior===key) return false;
    context.key=key;
  }
  const focused = [...actual].some(p=>anchors.has(p.split('/').pop()));
  if (!anyRead || focused && !foreign) return false;
  // Several independent lookups or a broad inventory of definitions. A
  // single file, a symbol lookup, and checking test/log output stay usable.
  return foreign || wide || (files.size>=3 && (inventory || searches.size>=2)) ||
    (searches.size>=2 && discovery && (files.size>=2 || searches.size>=3));
}

module.exports = {sourceSurvey};

},
"src/shell-analysis.cjs": function(module, exports, __require) {
'use strict';

const HASH_COMMAND = /\b(?:Get-FileHash|md5sum|sha(?:1|224|256|384|512)sum|shasum|b2sum)\b|\bcertutil\b[^\r\n]*\s-hashfile\b|\bopenssl\s+dgst\b/i;
const DEPENDENCY_COMMAND = /\b(?:npm|pnpm|yarn)\s+(?:add|install)\b|\bpip(?:3)?\s+install\b|\bcargo\s+add\b|\bdotnet\s+add\b[^\r\n]*\bpackage\b|\bgo\s+get\b|\bcomposer\s+require\b|\bbundle\s+add\b/i;

function classifyGitBranchArguments(args) {
  let listing = false, positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { positional ||= i + 1 < args.length; break; }
    if (!arg.startsWith('-')) { positional = true; continue; }
    if (/^(?:-[a-zA-Z]*[dDmMcCf][a-zA-Z]*|--(?:delete|move|copy|force|edit-description|set-upstream-to|unset-upstream|track|no-track|create-reflog)(?:=.*)?)$/.test(arg)) return 'write';
    if (arg === '--list' || /^-[alrv]+$/.test(arg)) {
      listing ||= arg === '--list' || arg.includes('l');
      continue;
    }
    if (/^--(?:contains|no-contains|merged|no-merged)(?:=.*)?$/.test(arg)) {
      listing = true;
      if (!arg.includes('=') && args[i + 1] && !args[i + 1].startsWith('-')) i++;
      continue;
    }
    if (/^--(?:points-at|format|sort)(?:=.*)?$/.test(arg)) {
      listing ||= arg === '--points-at' || arg.startsWith('--points-at=');
      if (!arg.includes('=')) {
        if (i + 1 === args.length) return 'unknown';
        i++;
      }
      continue;
    }
    if (/^--(?:show-current|all|remotes|verbose|no-color|column|no-column|ignore-case|omit-empty|no-abbrev)$/.test(arg)
        || /^--(?:color=(?:always|never|auto)|abbrev(?:=\d+)?|column=.+)$/.test(arg)) continue;
    // Negation and abbreviations can cancel --list or select a mutation.
    return 'unknown';
  }
  return positional && !listing ? 'write' : 'read';
}

const READ_POWERSHELL_COMMANDS = new Set([
  'get-content', 'get-childitem', 'get-item', 'test-path', 'resolve-path',
  'select-string', 'select-object', 'measure-object', 'compare-object', 'where-object'
]);
const READ_SHELL_COMMANDS = new Set([
  ...READ_POWERSHELL_COMMANDS,
  'rg', 'grep', 'findstr', 'cat', 'ls', 'dir', 'pwd', 'head', 'tail', 'wc', 'type'
]);
const WRITE_SHELL_COMMANDS = new Set([
  'remove-item', 'move-item', 'copy-item', 'set-content', 'add-content', 'out-file',
  'new-item', 'rm', 'del', 'erase', 'rmdir', 'mv', 'cp', 'touch', 'mkdir', 'tee', 'apply_patch'
]);

// Analyze only static words, literal quotes and simple command chains. The
// hook does not expose a shell AST. Expansions, script blocks and ambiguous
// escapes stay unknown instead of being interpreted as Bash or PowerShell.
function staticShellCommands(text) {
  const commands = [];
  let args = [], word = '', inWord = false, separator = null;
  let nativeQuotes = false, hasPipe = false;
  const finishWord = () => {
    if (inWord) args.push(word);
    word = ''; inWord = false;
  };
  const finishCommand = () => {
    commands.push({ args, nativeQuotes });
    args = []; nativeQuotes = false;
  };
  // Consume complete spans. Smart quotes are literal only inside the opposite
  // kind of quote. Unmatched quotes and other ambiguous syntax fall through.
  const tokens = /([^\s'"$`{}()<>@%*?\[\]#\\;|&\u2018-\u201e]+)|'([^'\u2018-\u201b]*)'|"([^"\u201c-\u201e]*)"|[ \t]+|&&|\|\||[\s\S]/g;
  let match;
  while ((match = tokens.exec(text))) {
    const [token, literal, single, double] = match;
    if (literal || single !== undefined || double !== undefined) {
      // Check escapes including a backslash immediately before the closing quote.
      if (double !== undefined && /[$`]|\\["\\\r\n]/.test(token)) return null;
      // Legacy PowerShell can split embedded native quotes into options.
      if (single?.includes('"') || double !== undefined && text[tokens.lastIndex] === '"') nativeQuotes = true;
      word += literal ?? single ?? double;
      inWord = true;
      continue;
    }
    if (token[0] === ' ' || token[0] === '\t') { finishWord(); continue; }
    if (token === '>') return { redirected: true };
    if (!['\r', '\n', ';', '|', '||', '&&'].includes(token)) return null;
    finishWord();
    if (token === '|') hasPipe = true;
    if (args.length) finishCommand();
    else if (token === '\r' || token === '\n') continue;
    else return null;
    separator = token;
  }
  finishWord();
  if (args.length) finishCommand();
  else if (['&&', '||', '|'].includes(separator)) return null;
  return commands.length ? { commands, hasPipe } : null;
}

// Consume ripgrep option values before interpreting -- or executable options.
// Otherwise a pattern named -- can hide a later --hostname-bin, or an option
// name used as a literal pattern can be mistaken for an executable option.
const RIPGREP_VALUE_OPTIONS = new Set([
  '--regexp', '--file', '--pre-glob', '--dfa-size-limit', '--encoding', '--engine',
  '--max-count', '--regex-size-limit', '--threads', '--glob', '--iglob',
  '--ignore-file', '--max-depth', '--max-filesize', '--type', '--type-not',
  '--type-add', '--type-clear', '--after-context', '--before-context', '--color',
  '--colors', '--context', '--context-separator', '--field-context-separator',
  '--field-match-separator', '--hyperlink-format', '--max-columns',
  '--path-separator', '--replace', '--sort', '--sortr', '--generate'
]);

function classifyRipgrepArguments(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (/^--(?:pre|hostname-bin)(?:=|$)/.test(arg)) return shellClassification('unknown', 'shell_execution_option');
    let consumesValue = RIPGREP_VALUE_OPTIONS.has(arg);
    if (/^-[^-]/.test(arg)) {
      // A value can be attached to a short option, including in a flag cluster.
      const valueFlag = /[efEmjgdtTABCMr]/.exec(arg.slice(1));
      consumesValue = Boolean(valueFlag && valueFlag.index === arg.length - 2);
    }
    if (consumesValue && ++i === args.length) return shellClassification('unknown', 'option_value_missing');
  }
  return shellClassification('read');
}

function shellClassification(mutability, analysisReason) {
  return { mutability, ...(analysisReason ? { analysisReason } : {}) };
}

function combineClassifications(classifications) {
  return classifications.find(result => result.mutability === 'write')
    || classifications.find(result => result.mutability === 'unknown') || classifications[0];
}

function classifyStaticCommand({ args: [program, ...args], nativeQuotes }) {
  const name = String(program || '').toLowerCase();
  if (WRITE_SHELL_COMMANDS.has(name)) return shellClassification('write');
  const cmdlet = READ_POWERSHELL_COMMANDS.has(name);
  if (nativeQuotes && !cmdlet) return shellClassification('unknown', 'native_quotes_unproven');
  // Legacy PowerShell drops empty native argv entries. Check both interpretations.
  const result = classifyCommandArguments(name, args);
  if (cmdlet || !args.includes('')) return result;
  const alternate = classifyCommandArguments(name, args.filter(Boolean));
  if (alternate.mutability === result.mutability) return result;
  return shellClassification(combineClassifications([result, alternate]).mutability, 'native_empty_arguments');
}

// A one-shot dependency approval may only bind one statically parsed direct invocation.
function directDependencyArguments(command, allowWrapper = true) {
  if (typeof command !== 'string') return null;
  const parsed = staticShellCommands(command.trim());
  if (!parsed || parsed.redirected || parsed.commands.length !== 1 || parsed.commands[0].nativeQuotes) return null;
  const [program, verb, ...args] = parsed.commands[0].args;
  // For an unambiguous PowerShell wrapper, authorize only the extracted
  // direct operation as a new controlled child, never execute the wrapper.
  if (allowWrapper && /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(String(program || ''))) {
    const parts = [verb, ...args];
    let index = 0;
    while (index < parts.length && /^-(?:nologo|noprofile|noninteractive)$/i.test(parts[index])) index++;
    if (!/^-command$/i.test(parts[index] || '') || parts.length !== index + 2) return null;
    return directDependencyArguments(parts[index + 1], false);
  }
  const name = String(program || '').toLowerCase(), operation = String(verb || '').toLowerCase();
  let recognized = false;
  if (['npm', 'pnpm', 'yarn'].includes(name)) recognized = ['install', 'add'].includes(operation);
  if (['pip', 'pip3'].includes(name)) recognized = operation === 'install';
  if (['cargo', 'bundle'].includes(name)) recognized = operation === 'add';
  if (name === 'composer') recognized = operation === 'require';
  if (name === 'go') recognized = operation === 'get';
  if (name === 'dotnet') recognized = operation === 'add' && args.some(value => value.toLowerCase() === 'package');
  return recognized ? parsed.commands[0].args : null;
}

function isDirectDependencyCommand(command) {
  return directDependencyArguments(command) !== null;
}

function analyzeShell(command) {
  const text = String(command || '');
  const analysis = staticShellCommands(text);
  if (!analysis || analysis.redirected) return {
    ...shellClassification(analysis?.redirected ? 'write' : 'unknown', analysis?.redirected ? 'shell_redirection' : 'shell_syntax_unproven'),
    hashIntent: HASH_COMMAND.test(text), dependencyIntent: DEPENDENCY_COMMAND.test(text)
  };
  // Only a static two-stage echo -> named Node script pipe treats stdin as
  // data. CMD ignores single quotes, so reject execution/expansion characters
  // in either stage even when quoted. A named script does not establish a read
  // or an allow decision; its internals remain unknown and its argv is scanned.
  const [producer, consumer] = analysis.commands;
  const literalStdin = analysis.hasPipe && analysis.commands.length === 2
    && String(producer.args[0]).toLowerCase() === 'echo'
    && !/[&|<>^%!\r\n()$`]/.test([...producer.args.slice(1), ...consumer.args].join(' '))
    && !consumer.nativeQuotes && /^(?:node|node\.exe)$/i.test(consumer.args[0] || '')
    && /^[^-].*\.(?:cjs|mjs|js)$/i.test(consumer.args[1] || '');
  let hashIntent = false, dependencyIntent = false;
  const results = analysis.commands.map((command, index) => {
    const result = classifyStaticCommand(command);
    // Reads and static content cmdlets receive literal arguments as data.
    if (result.mutability !== 'read' && !(literalStdin && index === 0)
        && !(analysis.commands.length === 1 && !analysis.hasPipe && /^(?:set|add)-content$/i.test(command.args[0]))) {
      const text = command.args.join(' ');
      hashIntent ||= HASH_COMMAND.test(text);
      dependencyIntent ||= DEPENDENCY_COMMAND.test(text);
    }
    return result;
  });
  return { ...combineClassifications(results), hashIntent, dependencyIntent };
}

// Required values consume the following argument, even when it is --. Optional
// values must be attached with =. Unknown options cannot establish a read.
const GIT_QUERY_VALUE_OPTIONS = new Set([
  '--word-diff-regex', '--src-prefix', '--dst-prefix', '--line-prefix',
  '--output-indicator-new', '--output-indicator-old', '--output-indicator-context',
  '--diff-algorithm', '--anchored', '--ignore-matching-lines', '--diff-filter',
  '--stat-width', '--stat-name-width', '--stat-graph-width', '--stat-count',
  '--inter-hunk-context', '--rotate-to', '--skip-to', '--find-object'
]);
const GIT_QUERY_FLAGS = new Set([
  '--short', '--branch', '--show-stash', '--no-index', '--numstat', '--shortstat',
  '--name-only', '--name-status', '--check', '--summary', '--patch', '--no-patch',
  '--raw', '--binary', '--cached', '--staged', '--exit-code', '--quiet',
  '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-all-space',
  '--ignore-space-change', '--ignore-space-at-eol', '--ignore-cr-at-eol',
  '--ignore-blank-lines', '--patience', '--histogram', '--minimal',
  '--oneline', '--all', '--reverse', '--first-parent', '--no-merges', '--merges',
  '--graph', '--no-decorate', '--topo-order', '--date-order', '--no-renames',
  '--pickaxe-all', '--pickaxe-regex', '--no-prefix', '--default-prefix',
  '--show-toplevel', '--show-prefix', '--show-cdup', '--git-dir', '--git-common-dir',
  '--is-inside-work-tree', '--is-bare-repository', '--verify', '--symbolic-full-name'
]);
const GIT_QUERY_OPTIONAL_VALUES = new Set([
  '--stat', '--color', '--word-diff', '--color-words', '--relative', '--unified',
  '--abbrev', '--short', '--abbrev-ref', '--porcelain', '--untracked-files', '--ignored',
  '--find-renames', '--find-copies', '--break-rewrites', '--decorate', '--pretty'
]);
const GIT_QUERY_ATTACHED_ONLY = new Set([
  '--format', '--date', '--since', '--until', '--before', '--after', '--author',
  '--committer', '--grep', '--max-count', '--skip', '--diff-merges', '--encoding'
]);

function classifyGitQueryArguments(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (!arg.startsWith('-')) continue;
    if (/^--output(?:=|$)/.test(arg)) return shellClassification('write', 'git_output_file');
    const name = arg.split('=', 1)[0];
    if (GIT_QUERY_VALUE_OPTIONS.has(name)) {
      if (arg === name && ++i === args.length) return shellClassification('unknown', 'option_value_missing');
      continue;
    }
    if (GIT_QUERY_FLAGS.has(arg) || GIT_QUERY_OPTIONAL_VALUES.has(name)
        || arg.includes('=') && GIT_QUERY_ATTACHED_ONLY.has(name)) continue;
    if (/^-[SGOIn]$/.test(arg)) {
      if (++i === args.length) return shellClassification('unknown', 'option_value_missing');
      continue;
    }
    if (/^-[SGOI].+/.test(arg) || /^-n\d+$/.test(arg) || /^-\d+$/.test(arg)
        || /^-[pwsbz]+$/.test(arg) || /^-[UMCB](?:\d+%?)?$/.test(arg)
        || /^-u(?:no|normal|all)?$/.test(arg)) continue;
    return shellClassification('unknown', 'git_arguments_unproven');
  }
  return shellClassification('read');
}

function classifyCommandArguments(name, args) {
  if (name === 'git') {
    // Only these global options preserve the supported command interpretation.
    let i = 0;
    while (i < args.length) {
      if (['--no-pager', '--literal-pathspecs', '--no-optional-locks'].includes(args[i])) i++;
      else if (args[i] === '-C' && i + 1 < args.length) i += 2;
      else break;
    }
    const subcommand = args[i];
    args = args.slice(i + 1);
    if (['add', 'commit', 'push', 'merge', 'rebase', 'checkout', 'switch', 'reset', 'restore', 'clean', 'tag'].includes(subcommand)) return shellClassification('write');
    if (subcommand === 'branch') {
      const mutability = classifyGitBranchArguments(args);
      return shellClassification(mutability, mutability === 'unknown' ? 'git_arguments_unproven' : undefined);
    }
    if (subcommand === 'worktree' && args.length === 1 && args[0] === 'prune') return shellClassification('write');
    if (subcommand === 'worktree' && args[0] === 'list'
        && args.slice(1).every(arg => ['--porcelain', '-z', '-v', '--verbose'].includes(arg))) {
      return shellClassification('read');
    }
    if (subcommand === 'merge-base'
        && args.filter(arg => !arg.startsWith('-')).length >= 2
        && args.every(arg => !arg.startsWith('-') || ['--is-ancestor', '--all', '-a'].includes(arg))) {
      return shellClassification('read');
    }
    if (subcommand === 'cat-file' && args.length === 2
        && ['-e', '-t', '-s', '-p'].includes(args[0]) && !args[1].startsWith('-')) {
      return shellClassification('read');
    }
    if (['status', 'diff', 'log', 'show', 'rev-parse'].includes(subcommand)) return classifyGitQueryArguments(args);
    // Listing formats is local. Generating an archive can invoke a configured
    // format command, whose side effects cannot be established from argv.
    if (subcommand === 'archive' && args.length === 1 && ['--list', '-l'].includes(args[0])) {
      return shellClassification('read');
    }
    return shellClassification('unknown', 'git_arguments_unproven');
  }
  if (['npm', 'pnpm', 'yarn'].includes(name) && ['add', 'install', 'remove', 'uninstall', 'publish'].includes(args[0])) return shellClassification('write');
  if (['pip', 'pip3'].includes(name) && args[0] === 'install') return shellClassification('write');
  if (name === 'gh' && /^(?:pr (?:create|merge|close)|issue (?:create|close)|release create)$/.test(args.slice(0, 2).join(' '))) return shellClassification('write');
  if (name === 'rg') return classifyRipgrepArguments(args);
  if (READ_SHELL_COMMANDS.has(name)) return shellClassification('read');
  if (['node', 'python', 'python3', 'py'].includes(name) && args.length === 1 && args[0] === '--version') return shellClassification('read');
  return shellClassification('unknown', 'shell_command_unproven');
}

function classifyShell(command) {
  return analyzeShell(command).mutability;
}

// Some installed hook payloads lack command but carry intent text in a legacy
// field. Keep their mutability unproven while retaining hash/dependency facts.
function analyzeShellInput(toolInput) {
  const command = toolInput && toolInput.command;
  const text = typeof toolInput === 'string' ? toolInput
    : toolInput && typeof toolInput === 'object'
      ? String(command || toolInput.patch || toolInput.content || toolInput.new_string || '') : '';
  const analysis = analyzeShell(text);
  if (command || !text) return analysis;
  return { ...analysis, mutability: 'unknown', analysisReason: 'shell_syntax_unproven' };
}

module.exports = { analyzeShell, analyzeShellInput, classifyShell, isDirectDependencyCommand, directDependencyArguments };

},
"src/state-schema.cjs": function(module, exports, __require) {
'use strict';

const {
  defaultContract, normalizeContract, MODES, LEVELS, HASH_POLICIES, SCOPE_POLICIES
} = __require("src/contracts.cjs");
const { isLiveApproval } = __require("src/approval-record.cjs");

// A complete delegation ledger became mandatory in v4. A normal session
// stays there until a root user starts a new task.
const LEDGER_VERSION = 4;
const TASK_VERSION = 5;

function freshState() {
  return {
    schemaVersion: LEDGER_VERSION,
    contract: defaultContract(),
    delegation: {
      reservations: {},
      agentIdsSeen: [],
      stoppedAgentIds: [],
      unresolved: {},
      acceptedActions: {}
    },
    actionApproval: null,
    expiredApprovalEventId: null,
    directiveWarning: null,
    directiveError: null,
    lastPromptContext: null
  };
}

function recoveryState(error = { code: 'STATE_DAMAGED', message: 'The saved control state cannot be read. Read-only recovery is active; restore the state from a known-good backup or start a new host session. The damaged file has been preserved.' }) {
  const state = freshState();
  state.contract = { ...state.contract, mode: 'review', level: 'guard', source: 'recovery' };
  state.storageError = error;
  state.delegation.unresolved['state:damaged'] = 'state_unavailable';
  return state;
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeDelegation(value) {
  const source = value && typeof value === 'object' ? value : {};
  const reservations = {};
  if (source.reservations && typeof source.reservations === 'object') {
    for (const [reservationId, reservation] of Object.entries(source.reservations)) {
      if (!reservation || typeof reservation !== 'object') continue;
      reservations[reservationId] = {
        reportedAliases: Array.isArray(reservation.reportedAliases) ? reservation.reportedAliases.filter(value => typeof value === 'string' && value) : [],
        completionScope: reservation.completionScope === 'call' ? 'call' : 'children',
        observedRunning: reservation.observedRunning === true || reservation.asyncLaunched === true,
        notStartedAmbiguous: reservation.notStartedAmbiguous === true,
        resultUnknown: reservation.resultUnknown === true,
        actionId: typeof reservation.actionId === 'string' ? reservation.actionId : '',
        asyncLaunched: typeof reservation.asyncLaunched === 'boolean' ? reservation.asyncLaunched : null,
        pendingCount: safeCount(reservation.pendingCount),
        agentIds: Array.isArray(reservation.agentIds)
          ? [...new Set(reservation.agentIds.filter((agentId) => typeof agentId === 'string' && agentId))]
          : []
      };
    }
  }
  let acceptedActions = source.acceptedActions && typeof source.acceptedActions === 'object'
    ? Object.fromEntries(Object.entries(source.acceptedActions)
      .filter(([actionId, count]) => typeof actionId === 'string' && actionId
        && Number.isSafeInteger(count) && count >= 0))
    : {};
  for (const reservation of Object.values(reservations)) {
    if (!reservation.actionId || Object.prototype.hasOwnProperty.call(acceptedActions, reservation.actionId)) continue;
    acceptedActions = { ...acceptedActions,
      [reservation.actionId]: reservation.pendingCount + reservation.agentIds.length };
  }
  return {
    reservations,
    agentIdsSeen: Array.isArray(source.agentIdsSeen)
      ? [...new Set(source.agentIdsSeen.filter((agentId) => typeof agentId === 'string' && agentId))]
      : [],
    stoppedAgentIds: Array.isArray(source.stoppedAgentIds)
      ? [...new Set(source.stoppedAgentIds.filter((agentId) => typeof agentId === 'string' && agentId))]
      : [],
    acceptedActions,
    agentAliases: Object.fromEntries(Object.entries(source.agentAliases || {}).filter(([alias, id]) => alias && typeof id === 'string' && id)),
    unresolved: Object.fromEntries(Object.entries(source.unresolved || {}).filter(([key, reason]) => key && typeof reason === 'string' && reason))
  };
}

function normalizeState(parsed, facts) {
  const source = parsed && typeof parsed === 'object' ? parsed : {};
  const legacyContract = source.contract && typeof source.contract === 'object' ? source.contract : {};
  const contract = normalizeContract(legacyContract);
  delete contract.directiveWarning;
  delete contract.directiveError;
  const delegation = normalizeDelegation(source.delegation);
  if (source.delegationLifecycleUnproven === true) delegation.unresolved['legacy:unproven'] = 'legacy_history_unverified';
  // Older versions could erase running work or omit it from the ledger. Even
  // an empty persisted ledger cannot establish a clean execution history.
  const legacy = source.schemaVersion === undefined || source.schemaVersion < LEDGER_VERSION;
  if (legacy) {
    delegation.unresolved['legacy:history'] = 'legacy_history_unverified';
  }
  const directiveWarning = source.directiveWarning && typeof source.directiveWarning === 'object'
    && source.directiveWarning.code !== 'DEPRECATED_AGENT_DIRECTIVE'
    ? source.directiveWarning
    : null;
  const directiveError = source.directiveError && typeof source.directiveError === 'object'
    && source.directiveError.code !== 'LEGACY_AGENT_DIRECTIVE'
    ? source.directiveError
    : null;
  const hasCurrentContract = Object.prototype.hasOwnProperty.call(legacyContract, 'agentBudget')
    && !Object.prototype.hasOwnProperty.call(legacyContract, 'totalAgentBudget')
    && !Object.prototype.hasOwnProperty.call(legacyContract, 'concurrentAgentBudget')
    && !Object.prototype.hasOwnProperty.call(legacyContract, 'agentsUsed');
  const hasCurrentDelegation = source.delegation
    && typeof source.delegation === 'object'
    && Object.prototype.hasOwnProperty.call(source.delegation, 'reservations')
    && Object.prototype.hasOwnProperty.call(source.delegation, 'agentIdsSeen')
    && Object.prototype.hasOwnProperty.call(source.delegation, 'stoppedAgentIds')
    && Object.prototype.hasOwnProperty.call(source.delegation, 'acceptedActions')
    && !Object.prototype.hasOwnProperty.call(source.delegation, 'totalAgentsUsed');
  const migrated = legacy
    || !hasCurrentContract
    || !hasCurrentDelegation
    || directiveWarning === null && source.directiveWarning !== null
    || directiveError === null && source.directiveError !== null;
  const live = isLiveApproval(source.actionApproval, facts);
  return {
    ...(source.phaseWatch ? { phaseWatch: __require("src/serial-policy.cjs").decode(source.phaseWatch) } : {}),
    ...(typeof source.serialRead === 'string' && /^[a-f0-9]{64}$/.test(source.serialRead) ? { serialRead: source.serialRead } : {}),
    schemaVersion: legacy ? LEDGER_VERSION : source.schemaVersion,
    ...(source.delegationByAgent ? {
      delegationByAgent: Object.fromEntries(Object.entries(source.delegationByAgent)
        .map(([key, value]) => [key, normalizeDelegation(value)])),
      delegationPartitionCount: source.delegationPartitionCount
    } : {}),
    ...(source.promptReceipts ? { promptReceipts: source.promptReceipts } : {}),
    ...(source.promptTurnKey ? { promptTurnKey: source.promptTurnKey } : {}),
    ...(source.switchReceipts ? { switchReceipts: source.switchReceipts } : {}),
    contract,
    delegation,
    actionApproval: live ? source.actionApproval : null,
    expiredApprovalEventId: !live
      && /^evt_[0-9a-f-]{36}$/.test(source.actionApproval?.eventId || '') ? source.actionApproval.eventId
      : /^evt_[0-9a-f-]{36}$/.test(source.expiredApprovalEventId || '') ? source.expiredApprovalEventId : null,
    directiveWarning,
    directiveError,
    lastPromptContext: migrated ? null : source.lastPromptContext ?? null
  };
}

function validStoredContract(contract, schemaVersion) {
  if (schemaVersion === TASK_VERSION && !Object.hasOwn(contract, 'taskId')) return false;
  const strict = schemaVersion >= LEDGER_VERSION;
  const checks = {
    mode: value => value === 'unconfirmed' || MODES.has(value),
    level: value => LEVELS.has(value),
    agentBudget: value => Number.isSafeInteger(value) && value >= 0,
    hashPolicy: value => HASH_POLICIES.has(value),
    dependencyPolicy: value => SCOPE_POLICIES.has(value),
    allowedPaths: value => value === null || Array.isArray(value) && value.every(item => typeof item === 'string')
  };
  return Object.entries(checks).every(([key, check]) =>
    !strict && !Object.hasOwn(contract, key) || check(contract[key]));
}

function validStoredDelegation(value) {
  const record = item => item !== null && typeof item === 'object' && !Array.isArray(item);
  const string = item => typeof item === 'string' && item.length > 0;
  const count = item => Number.isSafeInteger(item) && item >= 0;
  const strings = items => Array.isArray(items) && items.every(string) && new Set(items).size === items.length;
  const entries = (item, check) => record(item) && Object.entries(item).every(([key, entry]) => string(key) && check(entry));
  if (!record(value) || !record(value.reservations) || !strings(value.agentIdsSeen)
      || !strings(value.stoppedAgentIds) || !entries(value.acceptedActions, count)
      || !entries(value.unresolved, string)
      || value.agentAliases !== undefined && !entries(value.agentAliases, string)) return false;
  return Object.entries(value.reservations).every(([id, reservation]) => string(id) && record(reservation)
    && string(reservation.actionId) && count(reservation.pendingCount) && strings(reservation.agentIds)
    && Object.hasOwn(value.acceptedActions, reservation.actionId)
    && reservation.pendingCount + reservation.agentIds.length <= value.acceptedActions[reservation.actionId]
    && (reservation.reportedAliases === undefined || strings(reservation.reportedAliases))
    && (reservation.completionScope === undefined || ['call', 'children'].includes(reservation.completionScope))
    && (reservation.asyncLaunched == null || typeof reservation.asyncLaunched === 'boolean')
    && ['observedRunning', 'notStartedAmbiguous', 'resultUnknown'].every(key => reservation[key] === undefined || typeof reservation[key] === 'boolean'));
}

// The count guards against a dropped ledger or a missing map. It is never
// used as capacity. Earlier roots have neither field until a successful reset.
function validPartitions(state) {
  const { delegationByAgent, delegationPartitionCount } = state;
  if (delegationByAgent === undefined && delegationPartitionCount === undefined) return true;
  return state.schemaVersion === TASK_VERSION && delegationByAgent
    && typeof delegationByAgent === 'object' && !Array.isArray(delegationByAgent)
    && Object.keys(delegationByAgent).length === delegationPartitionCount
    && Object.entries(delegationByAgent).every(([key, ledger]) =>
      /^[0-9a-f]{24}$/.test(key) && validStoredDelegation(ledger));
}

function validDigest(key) {
  return typeof key === 'string' && /^[0-9a-f]{64}$/.test(key);
}

function validPromptReceipts(receipts) {
  return receipts === undefined || Array.isArray(receipts) && new Set(receipts).size === receipts.length
    && receipts.every(validDigest);
}

function validSwitchReceipts(receipts) {
  return receipts === undefined || receipts !== null && typeof receipts === 'object' && !Array.isArray(receipts)
    && Object.entries(receipts).every(([key, outcome]) => validDigest(key)
      && (outcome === 'started' || outcome === 'refused'));
}

function decodeState(parsed, facts = {}) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || parsed.schemaVersion !== undefined && (!Number.isSafeInteger(parsed.schemaVersion)
        || parsed.schemaVersion < 1 || parsed.schemaVersion > TASK_VERSION)
      || !parsed.contract || typeof parsed.contract !== 'object' || Array.isArray(parsed.contract)
      || !validStoredContract(parsed.contract, parsed.schemaVersion)
      || !validPartitions(parsed)
      || parsed.promptTurnKey !== undefined && !validDigest(parsed.promptTurnKey)
      || !validPromptReceipts(parsed.promptReceipts) || !validSwitchReceipts(parsed.switchReceipts)
      || parsed.schemaVersion >= LEDGER_VERSION && !validStoredDelegation(parsed.delegation)) {
    throw new SyntaxError('Invalid control state structure');
  }
  return normalizeState(parsed, facts);
}

module.exports = { TASK_VERSION, decodeState, freshState, recoveryState };

},
"src/state.cjs": function(module, exports, __require) {
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decodeState, freshState, recoveryState } = __require("src/state-schema.cjs");

const LOCK_STALE_MS = 10000;

function dataRoot(override) {
  return override || process.env.PLUGIN_DATA || process.env.CLAUDE_PLUGIN_DATA || path.join(os.tmpdir(), 'stop-that-shit-dev');
}

function sessionKey(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId || 'unknown')).digest('hex').slice(0, 24);
}

function childDirectory(sessionId, override) {
  return path.join(dataRoot(override), 'sessions', 'children', sessionKey(sessionId));
}

function statePath(sessionId, override, scope = {}) {
  const agentKey = scope.agentId ? sessionKey(scope.agentId) : scope.agentKey;
  if (agentKey) {
    return path.join(childDirectory(sessionId, override), `${agentKey}.json`);
  }
  return path.join(dataRoot(override), 'sessions', `${sessionKey(sessionId)}.json`);
}

function approvalTempRoot() {
  // A record from an unverified temporary root is no longer a live permit.
  // The runner separately verifies file identity and contents at claim time.
  try { return fs.realpathSync(os.tmpdir()); }
  catch { return null; }
}

function readApprovalFacts(record, now = Date.now()) {
  return { now, tempRoot: record?.status === 'issued' ? approvalTempRoot() : null };
}

function readLocalState(sessionId, override, scope = {}) {
  return readStateFile(statePath(sessionId, override, scope), { child: Boolean(scope.agentId || scope.agentKey) });
}

function childDelegation(parent, child, scope) {
  if (scope.sharedDelegation) return parent.delegation;
  if (!parent.delegationByAgent) return child.delegation;
  const key = scope.agentId ? sessionKey(scope.agentId) : scope.agentKey;
  return parent.delegationByAgent[key] ?? freshState().delegation;
}

// Empty policy/approval files need no partition. Settled calls and aliases
// still identify late or repeated events, even when no slot is reserved.
function hasDelegationHistory(ledger) {
  return ledger.agentIdsSeen.length > 0 || ledger.stoppedAgentIds.length > 0
    || Object.keys(ledger.reservations).length > 0 || Object.keys(ledger.unresolved).length > 0
    || Object.keys(ledger.acceptedActions).length > 0 || Object.keys(ledger.agentAliases ?? {}).length > 0;
}

function readState(sessionId, override, scope = {}, parent) {
  const local = readLocalState(sessionId, override, scope);
  if (!scope.agentId && !scope.agentKey) return local;
  const root = parent ?? readLocalState(sessionId, override);
  if (root.storageError) return recoveryState(root.storageError);
  return { ...local, delegation: childDelegation(root, local, scope) };
}

function readStateFile(file, { child, allowMissing = true }) {
  // Ordinary tool checks do not acquire the session lock. They must still
  // see a failed legacy lock migration instead of trusting stale authority.
  try {
    const lock = `${file}.lock`;
    const stat = fs.statSync(lock, { throwIfNoEntry: false });
    if (stat?.isFile() && Date.now() - stat.mtimeMs > LOCK_STALE_MS) legacyLockOwner(lock);
  } catch (error) {
    if (error.code === 'STS_LOCK_DAMAGED') return recoveryState({ code: error.code, message: error.message });
    // A completed migration may remove the old file or replace it with a directory.
    if (!['ENOENT', 'EISDIR'].includes(error.code)) throw error;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    // A misplaced root is not evidence that this child has no descendants.
    if (child && parsed?.delegationByAgent !== undefined) return recoveryState();
    // Reads may run without the session lock. Normalize in memory only;
    // the next locked mutation persists the current schema and latest ledger.
    return decodeState(parsed, readApprovalFacts(parsed?.actionApproval));
  } catch (error) {
    if (allowMissing && error && error.code === 'ENOENT') return freshState();
    if (error && error.name === 'SyntaxError') {
      return recoveryState();
    }
    throw error;
  }
}

// All generations of a root session's agents use this one directory. A
// missing directory is normal. A listed ledger that disappears is not.
function* legacyChildDelegations(sessionId, override) {
  const directory = childDirectory(sessionId, override);
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!/^[0-9a-f]{24}\.json$/.test(entry.name)) continue;
      const child = entry.isFile()
        ? readStateFile(path.join(directory, entry.name), { child: true, allowMissing: false })
        : recoveryState();
      if (!child.storageError && !hasDelegationHistory(child.delegation)) continue;
      yield { agentKey: entry.name.slice(0, -5), delegation: child.delegation, storageError: child.storageError };
    }
  } catch (error) {
    if (!entries && error.code === 'ENOENT') return;
    if (!error.code) throw error;
    yield { storageError: recoveryState().storageError };
  }
}

function writeState(sessionId, state, override, scope = {}) {
  const file = statePath(sessionId, override, scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  // Do not replace an atomic rename with a partial overwrite on Windows.
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    // Concurrent readers can briefly prevent replacement on Windows. Keep the
    // same atomic rename and session lock; never fall back to partial overwrite.
    const started = Date.now();
    while (true) {
      try { fs.renameSync(temporary, file); break; }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM' || Date.now() - started >= 100) throw error;
        sleepSync(10);
      }
    }
  } catch (error) {
    // A busy temporary file must not hide the actual write or rename failure.
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

function lockPath(sessionId, override, scope = {}) {
  return `${statePath(sessionId, override, scope)}.lock`;
}

function sleepSync(milliseconds) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, milliseconds);
}

function ownerHasExited(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

function legacyLockOwner(file) {
  const match = /^(\d+):/.exec(fs.readFileSync(file, 'utf8'));
  const pid = match && Number(match[1]);
  if (Number.isSafeInteger(pid) && pid > 0) return pid;
  const error = new Error(`The legacy session lock "${path.basename(file)}" has no valid owner. `
    + 'Read-only recovery is active; the lock and saved state are preserved. '
    + 'Start a new host session and submit a new contract, or stop every host process using this data directory '
    + 'before moving only this lock file aside. Keep the saved state and delegation records. '
    + 'See INSTALL.md#recover-a-damaged-legacy-session-lock.');
  error.name = 'STS_LOCK_DAMAGED';
  error.code = 'STS_LOCK_DAMAGED';
  throw error;
}

function removeEmptyLock(directory) {
  // Remove only an empty container. A contender may already have published
  // its own nonempty lock directory at this path.
  try { fs.rmdirSync(directory); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  }
}

function removeLockOwner(directory, owner) {
  try { fs.unlinkSync(path.join(directory, owner)); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
    throw error;
  }
  removeEmptyLock(directory);
}

function reclaimSessionLock(file, staleMs) {
  try {
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs <= staleMs) return;
    if (stat.isDirectory()) {
      const owners = fs.readdirSync(file);
      if (owners.length === 0) {
        removeEmptyLock(file);
      } else {
        // Interrupted contenders can leave more than one marker. Reclaim each
        // confirmed exited owner by its unique name, retaining live owners.
        for (const owner of owners) {
          const match = /^(\d+)-[a-f0-9-]{36}$/.exec(owner);
          if (match && ownerHasExited(Number(match[1]))) removeLockOwner(file, owner);
        }
      }
    } else {
      // Previous releases used a file containing "pid:uuid timestamp".
      // A replacement directory cannot be removed by unlinkSync.
      if (ownerHasExited(legacyLockOwner(file))) fs.unlinkSync(file);
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return;
    if (error.code === 'EPERM' && fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) return;
    throw error;
  }
}

function acquireSessionLock(sessionId, override, options = {}, scope = {}) {
  const file = lockPath(sessionId, override, scope);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 1500;
  const staleMs = Number.isFinite(options.staleMs) ? options.staleMs : LOCK_STALE_MS;
  const started = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const owner = `${process.pid}-${crypto.randomUUID()}`;
  while (true) {
    let created = false;
    try { fs.mkdirSync(file, { mode: 0o700 }); created = true; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (created) {
      let markerError;
      try {
        fs.writeFileSync(path.join(file, owner), '', { flag: 'wx', mode: 0o600 });
        // If this process paused after mkdir, recovery may have replaced the
        // empty directory. Only the sole marker owner may enter. Winners keep
        // their marker until release, so a delayed initializer cannot also win.
        const owners = fs.readdirSync(file);
        if (owners.length === 1 && owners[0] === owner) return () => removeLockOwner(file, owner);
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) markerError = error;
      }
      try {
        removeLockOwner(file, owner);
        removeEmptyLock(file);
      } catch (error) {
        if (!markerError) throw error;
      }
      if (markerError) throw markerError;
    }
    reclaimSessionLock(file, staleMs);
    if (Date.now() - started >= timeoutMs) {
      const timeout = new Error(`Timed out waiting for Stop That Shit session lock: ${sessionKey(sessionId)}`);
      timeout.code = 'STS_LOCK_TIMEOUT';
      throw timeout;
    }
    sleepSync(10);
  }
}

function withSessionLock(sessionId, override, fn, options, scope = {}) {
  return whileLocked(acquireSessionLock(sessionId, override, options, scope), fn);
}

function whileLocked(release, fn) {
  try {
    return fn();
  } finally {
    // Cleanup cannot undo a completed critical section. Preserve its result
    // (or its original error); a leftover owner still blocks future writers.
    try { release(); } catch {}
  }
}

function systemTempRoot() {
  const root = fs.realpathSync(os.tmpdir());
  if (!fs.statSync(root).isDirectory()) throw new Error('One-time handoff temp root is unavailable');
  return root;
}

// All hook writes and runner claims share this lock. Its identity must match
// older runners, even when parts of the private data path do not exist yet.
function withCoordinationLock(sessionId, dataDir, callback) {
  const root = systemTempRoot();
  const requestedRoot = path.resolve(dataRoot(dataDir));
  let existing = requestedRoot;
  const missing = [];
  let realRoot;
  while (!realRoot) {
    try { realRoot = fs.realpathSync(existing); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const canonicalDataRoot = path.resolve(realRoot, ...missing);
  const scope = crypto.createHash('sha256').update(`${canonicalDataRoot}\0${String(sessionId)}`).digest('hex');
  return withSessionLock(`dependency-${scope}`, path.join(root, 'stop-that-shit-coordination'), callback);
}

function updateSession(sessionId, override, update, scope = {}) {
  let release;
  try {
    release = acquireSessionLock(sessionId, override, {}, scope);
  } catch (error) {
    if (error.code !== 'STS_LOCK_DAMAGED') throw error;
    return update(recoveryState({ code: error.code, message: error.message }));
  }
  return whileLocked(release, () => {
    // The projected child ledger belongs to the parent. Never serialize the
    // projection into a child's policy or approval file.
    const state = readLocalState(sessionId, override, scope);
    const damaged = Boolean(state.storageError);
    const result = update(state);
    if (!damaged) writeState(sessionId, state, override, scope);
    return result;
  });
}

function childStatePath(sessionId, agentId, override) {
  return statePath(sessionId, override, { agentId });
}

function removeChildState(sessionId, agentId, override) {
  for (const file of [childStatePath(sessionId, agentId, override), `${childStatePath(sessionId, agentId, override)}.lock`]) {
    try { fs.rmSync(file, { recursive: true, force: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

module.exports = {
  updateSession,
  acquireSessionLock,
  approvalTempRoot,
  childDelegation,
  childStatePath,
  dataRoot,
  freshState,
  hasDelegationHistory,
  legacyChildDelegations,
  recoveryState,
  readApprovalFacts,
  readLocalState,
  readState,
  removeChildState,
  sessionKey,
  statePath,
  systemTempRoot,
  withCoordinationLock,
  withSessionLock,
  writeState
};

},
"src/task-switch.cjs": function(module, exports, __require) {
'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { inspectDelegation } = __require("src/delegation-state.cjs");
const { TASK_VERSION } = __require("src/state-schema.cjs");
const { PROTOCOL_VERSION } = __require("src/control-protocol.cjs");

// Only a host adapter that observed a native user submission can supply this
// key. Never derive it from the prompt text, a timestamp or a tool invocation.
function isUserMessage(event) {
  return event.protocolVersion === PROTOCOL_VERSION
    && typeof event.userMessageId === 'string' && Boolean(event.userMessageId.trim())
    && typeof event.host?.family === 'string' && Boolean(event.host.family)
    && (!event.sourceSessionId || event.sourceSessionId === event.sessionId);
}

function deliveryKey(event) {
  return createHash('sha256').update(JSON.stringify([event.host.family, event.userMessageId])).digest('hex');
}

function unsettled(delegation) {
  const activity = inspectDelegation(delegation);
  return activity.reservedUpperBound > 0 || activity.unknownResults > 0 || activity.unresolvedReasons.length > 0;
}

// A started switch has already migrated the child ledgers. Older state
// without a complete index cannot prove that a repeated switch is safe.
function canTightenRepeatedSwitch(state) {
  return Boolean(state.delegationByAgent) && !unsettled(state.delegation)
    && !Object.values(state.delegationByAgent).some(unsettled);
}

function switchTask(event, state, next) {
  if (event.agent || state.scope?.child || !isUserMessage(event)) throw new TypeError('Expected a root user submission');
  const delivery = deliveryKey(event);
  // Keep even refused deliveries. A retry after task completion or a lost
  // acknowledgement must never make an old request newly effective.
  const receipts = state.switchReceipts ??= {};
  if (Object.hasOwn(receipts, delivery)) {
    return receipts[delivery] === 'refused'
      ? 'This switch was previously refused because of delegated work. Send a new request to try again.'
      : 'This request already started a task. The current task is unchanged.';
  }
  if (unsettled(state.delegation)) {
    receipts[delivery] = 'refused';
    return 'Could not start a new task while delegated work is active or unresolved. The existing permissions remain in effect. Retry once it has finished.';
  }
  // Only the first successful switch transfers ownership. Refusal and a
  // failed root commit both leave all previously authoritative ledgers intact.
  const partitions = state.delegationByAgent ?? {};
  for (const child of state.legacyChildDelegations ?? []) {
    if (!child.storageError) {
      partitions[child.agentKey] = child.delegation;
      continue;
    }
    receipts[delivery] = 'refused';
    return 'Could not verify delegated work because a child session could not be read. The existing permissions remain in effect. Restore the child state before retrying.';
  }
  if (Object.values(partitions).some(unsettled)) {
    receipts[delivery] = 'refused';
    return 'Could not start a new task while a child session has active or unresolved delegated work. The existing permissions remain in effect. Retry once it has finished.';
  }
  state.delegationByAgent = partitions;
  receipts[delivery] = 'started';
  state.schemaVersion = TASK_VERSION;
  state.contract = { ...next, taskId: randomUUID() };
  state.actionApproval = null;
  state.expiredApprovalEventId = null;
  state.directiveError = null;
  state.directiveWarning = null;
  state.lastPromptContext = null;
  return null;
}

module.exports = { canTightenRepeatedSwitch, deliveryKey, isUserMessage, switchTask };

},
"src/tool-facts.cjs": function(module, exports, __require) {
'use strict';

const nodePath = require('node:path');
const { fileHashIntent, patchHashIntent } = __require("src/hash-intent.cjs");
const { manifestEditDependencyIntent, patchDependencyIntent } = __require("src/manifest-dependencies.cjs");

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

}
};
const __cache = new Map();
function __require(id) {
  if (__cache.has(id)) return __cache.get(id).exports;
  const module = { exports: {} };
  __cache.set(id, module);
  if (!__modules[id]) throw new Error('Bundled module not found: ' + id);
  __modules[id](module, module.exports, __require);
  return module.exports;
}

function __readStdin(maxWaitMs = 1500) {
  return new Promise((resolve) => {
    let settled = false; let body = '';
    const finish = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(body); };
    const timer = setTimeout(finish, maxWaitMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { body += chunk; });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}
function __dataDir() {
  const hermesHome = process.env.HERMES_HOME || require('node:path').join(process.env.HOME || '', '.hermes');
  return require('node:path').join(hermesHome, 'stop-that-shit');
}
(async () => {
  try {
    const raw = await __readStdin();
    if (!raw.trim()) return;
    const output = __require("src/adapters/hermes-hooks.cjs").handleHermesHook(JSON.parse(raw), { dataDir: __dataDir() });
    if (output) process.stdout.write(JSON.stringify(output) + '\n');
  } catch (error) {
    const errorName = error && error.name ? error.name : 'HookError';
    process.stderr.write('Stop That Shit Hermes hook failed open: ' + errorName + '\n');
  }
})();
