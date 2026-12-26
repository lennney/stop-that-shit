'use strict';

const { createHash } = require('node:crypto');
const { PROTOCOL_VERSION } = require('../control-protocol.cjs');
const { handleControlEvent } = require('../controller.cjs');
const approvalGate = require('./codex-approval.cjs');
const { analyzeCodexTool, canonicalCodexToolName } = require('./codex-tool-classifier.cjs');
const { optionalIdentifier } = require('./lifecycle-fields.cjs');
const { verifiedPromptId } = require('./hook-submission.cjs');

const EVENT_KIND = {
  SessionStart: 'session.start',
  UserPromptSubmit: 'prompt.submit',
  PreToolUse: 'action.before',
  PostToolUse: 'action.after',
  SessionEnd: 'session.end'
};

function uuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function parsedResponse(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function agentIdentity(input) {
  const agentId = optionalIdentifier(input.agent_id, input.agentId);
  if (!agentId) return null;
  return { agentId, agentType: typeof input.agent_type === 'string' ? input.agent_type : null };
}

function rootTask(value) {
  if (typeof value !== 'string' || !/^(?:\/root\/)?[a-z0-9_]{1,128}$/.test(value)) return null;
  return value.startsWith('/') ? value : '/root/' + value;
}

function completedTasks(response) {
  if (!Array.isArray(response?.agents)) return [];
  const names = new Set();
  const ended = [];
  for (const item of response.agents) {
    const name = item?.agent_name;
    if (!name || rootTask(name) !== name) continue;
    if (names.has(name)) return [];
    names.add(name);
    const status = item.agent_status;
    if (status && typeof status === 'object' && !Array.isArray(status)
        && Object.keys(status).length === 1 && Object.hasOwn(status, 'completed')
        && (status.completed === null || typeof status.completed === 'string')) ended.push(name);
  }
  return ended;
}

function delegationTargetId(toolName, toolInput) {
  if (toolName !== 'send_input' || !toolInput || typeof toolInput !== 'object') return null;
  return optionalIdentifier(toolInput.target, toolInput.id, toolInput.agent_id, toolInput.agentId);
}

function toControlEvent(input) {
  if (!input || typeof input !== 'object') return null;
  const kind = EVENT_KIND[input.hook_event_name];
  if (!kind) return null;
  const toolName = canonicalCodexToolName(input.tool_name);
  const agent = agentIdentity(input);
  // Incomplete child metadata cannot establish a main-session receipt.
  const root = !agent && input.agent_type == null && input.agent_id == null && input.agentId == null;
  const delegationTarget = delegationTargetId(toolName, input.tool_input);

  const event = {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind,
    sessionId: String(input.session_id || ''),
    turnId: input.turn_id || null,
    host: {
      family: 'codex',
      model: input.model || null,
      permissionMode: input.permission_mode || null
    }
  };
  if (agent) event.agent = agent;

  if (kind === 'prompt.submit') {
    event.prompt = String(input.prompt || '');
    // A steer is another UserPromptSubmit in the same turn. The hook omits
    // the app-server's item ID. Distinguish different inputs within that
    // verified turn, and never treat text alone as proof of a submission.
    const turn = verifiedPromptId(input, input.turn_id, input.prompt);
    if (turn && (agent || !input.agent_type)) {
      event.userMessageId = createHash('sha256').update(JSON.stringify([turn, event.prompt])).digest('hex');
      event.userTurnKey = createHash('sha256').update(JSON.stringify([event.host.family, turn])).digest('hex');
    }
  }
  if (kind === 'action.after') {
    // Delegation results and an exact registered native approval answer can
    // change state. Ordinary tool output must not acquire a writer lock.
    const actionId = toolName === 'request_user_input'
      ? optionalIdentifier(input.tool_use_id)
      : optionalIdentifier(input.tool_use_id, input.tool_call_id);
    if (!actionId) return null;
    if (toolName === 'request_user_input') {
      event.action = approvalGate.nativeResult(actionId, input, parsedResponse(input.tool_response));
      return event.action ? event : null;
    }
    if (!['spawn_agent', 'Agent', 'wait_agent', 'list_agents', 'followup_task'].includes(toolName)) return null;
    event.action = { id: actionId, lifecycle: 'unknown' };
    const response = parsedResponse(input.tool_response);
    if (toolName === 'list_agents') {
      if (!root) return null;
      event.action.completedTasks = completedTasks(response);
      return event.action.completedTasks.length ? event : null;
    }
    if (toolName === 'followup_task') {
      const target = root && rootTask(input.tool_input?.target);
      if (!target || input.tool_response !== '') return null;
      event.action.reportedTask = target;
    }
    if (toolName === 'spawn_agent' && response && uuid(response.agent_id)) {
      event.action.lifecycle = 'running';
      event.action.agentId = response.agent_id;
    } else if (root && toolName === 'spawn_agent' && response && Object.keys(response).length === 1
        && response.task_name && rootTask(input.tool_input?.task_name) === response.task_name) {
      event.action.lifecycle = 'running';
      event.action.reportedTask = response.task_name;
    }
    // wait results name requested targets, which may also be path aliases.
    // Only UUID targets can be correlated without an authoritative alias map.
    if (toolName === 'wait_agent' && response && response.timed_out === false
        && response.status && typeof response.status === 'object') {
      const targets = Array.isArray(input.tool_input?.targets) ? input.tool_input.targets : [];
      const ended = Object.entries(response.status).filter(([id, status]) =>
        uuid(id) && targets.includes(id) && (status === 'shutdown'
          || status && typeof status === 'object' && !Array.isArray(status)
            && Object.keys(status).length === 1 && Object.hasOwn(status, 'completed')
            && (status.completed === null || typeof status.completed === 'string'))
      ).map(([id]) => id);
      if (ended.length) event.action.endedAgentIds = ended;
    }
    if (toolName === 'wait_agent' && !event.action.endedAgentIds) return null;
    // close_agent exposes previous_status, not shutdown acknowledgement.
    // Errored can originate from an Error event before the turn terminates.

  }
  if (kind === 'action.before') {
    const analysis = analyzeCodexTool(input.tool_name, input.tool_input, input.cwd);
    const actionId = toolName === 'request_user_input'
      ? optionalIdentifier(input.tool_use_id)
      : optionalIdentifier(input.tool_use_id, input.tool_call_id);
    if (analysis.mutability === 'delegate' && !actionId) return null;
    event.action = {
      id: actionId,
      name: String(input.tool_name || 'unknown'),
      input: input.tool_input,
      ...analysis,
      cwd: input.cwd
    };
    if (delegationTarget) event.action.delegationTargetId = delegationTarget;
    if (root && toolName === 'list_agents' && actionId) event.action.listProbe = true;
    if (root && toolName === 'followup_task' && actionId) {
      event.action.followupTarget = rootTask(input.tool_input?.target);
    }
    if (['send_input', 'resume_agent', 'followup_task'].includes(toolName)) {
      event.action.delegationLifecycleUnproven = true;
    }
  }
  // SubagentStop is a stop attempt that other hooks may continue.
  // Its routing fields do not prove terminal execution.

  return event;
}

function contextOutput(hookEventName, text) {
  return {
    hookSpecificOutput: {
      hookEventName,
      additionalContext: text
    }
  };
}

function fromControlResult(hookEventName, result) {
  if (!result || result.kind === 'none') {
    return null;
  }
  if (result.kind === 'prompt-error') {
    return {
      decision: 'block',
      reason: result.message
    };
  }
  if (result.kind === 'context') {
    if (['PostToolUse', 'SubagentStop', 'SessionEnd'].includes(hookEventName)) return null;
    const output = contextOutput(hookEventName, result.text);
    if (result.warning) output.systemMessage = result.warning.message;
    return output;
  }
  if (result.kind === 'rewrite') {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command: result.command } } };
  }
  if (result.kind === 'deny') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: result.message
      }
    };
  }
  return null;
}

function handleCodexHook(input, options = {}) {
  const event = toControlEvent(input);
  if (!event) return null;
  const result = handleControlEvent(event, { ...options, approvalGate });
  return fromControlResult(input.hook_event_name, result);
}

module.exports = {
  fromControlResult,
  handleCodexHook,
  toControlEvent
};
