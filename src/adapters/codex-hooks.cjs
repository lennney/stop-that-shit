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
  else if (kind === 'action.before' && typeof input.transcript_path === 'string') {
    event.host.transcriptPath = input.transcript_path;
  }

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
    const root = !agent && input.agent_type == null && input.agent_id == null && input.agentId == null;
    if (root && toolName === 'update_plan' && event.turnId && Array.isArray(input.tool_input?.plan)) {
      const response = parsedResponse(input.tool_response);
      const ok = typeof input.tool_response === 'string' && /^plan updated\.?$/i.test(input.tool_response.trim());
      if (response?.error || response?.isError || (!ok && response?.success !== true)) return null;
      const plan = input.tool_input.plan;
      if (!plan.length || !plan.every(p => ['pending', 'in_progress', 'completed'].includes(p?.status))) return null;
      event.action = { id: actionId, openPlan: plan.some(p => p.status !== 'completed') };
      return event;
    }
    const source = input.tool_input?.cmd ?? input.tool_input?.command;
    if (['Bash', 'shell_command', 'exec_command'].includes(toolName) && event.turnId &&
        typeof source === 'string' && source.length <= 32768 && /\b(?:rg|Get-Content|gc|cat|grep|Select-String|sls)\b/i.test(source) &&
        !require('../serial-check.cjs').checkId(toolName, input.tool_input, actionId)) {
      const response = parsedResponse(input.tool_response);
      const exit = response?.exit_code ?? response?.exitCode ?? /^(?:Exit code:|Process exited with code)\s*(-?\d+)/im.exec(String(input.tool_response))?.[1];
      if ((exit === 0 || exit === '0') && response?.session_id == null && !response?.isError && !response?.error) {
        const context = { turn: event.turnId, cwd: input.cwd };
        require('../serial-source.cjs').sourceSurvey(toolName, input.tool_input, new Set(), context);
        if (context.key) {
          event.action = { id: actionId, serialRead: context.key };
          return event;
        }
      }
    }
    if (root && ['Bash', 'shell_command', 'exec_command', 'write_stdin'].includes(toolName)) {
      const check = require('../serial-check.cjs').finished(toolName, input.tool_input, actionId, input.tool_response);
      if (!check) return null;
      event.action = { id: actionId, check };
      return event;
    }
    if (toolName === 'request_user_input') {
      event.action = approvalGate.nativeResult(actionId, input, parsedResponse(input.tool_response));
      return event.action ? event : null;
    }
    if (!['spawn_agent', 'Agent', 'wait_agent'].includes(toolName)) return null;
    event.action = { id: actionId, lifecycle: 'unknown' };
    const response = parsedResponse(input.tool_response);
    if (toolName === 'spawn_agent' && response && uuid(response.agent_id)) {
      event.action.lifecycle = 'running';
      event.action.agentId = response.agent_id;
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
