'use strict';

const { PROTOCOL_VERSION } = require('../control-protocol.cjs');
const { handleControlEvent } = require('../controller.cjs');
const {
  analyzeOpenCodeTool,
  classifyOpenCodeTool
} = require('./opencode-tool-classifier.cjs');
const { optionalIdentifier } = require('./lifecycle-fields.cjs');

function promptText(parts) {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((part) => part && part.type === 'text' && !part.synthetic && !part.ignored)
    .map((part) => String(part.text || ''))
    .filter(Boolean)
    .join('\n');
}

function hostMetadata(input) {
  const model = input && input.model;
  return {
    family: 'opencode',
    agent: input && input.agent || null,
    model: model && model.providerID && model.modelID ? `${model.providerID}/${model.modelID}` : null,
    messageId: input && input.messageID || null
  };
}

function toPromptEvent(input, output, context = {}) {
  const sessionId = String(context.controlSessionID || input && input.sessionID || '');
  const prompt = promptText(output && output.parts);
  const host = hostMetadata(input);
  const userMessageId = input?.sessionID === sessionId && context.userMessageId === host.messageId && prompt.trim()
    ? optionalIdentifier(host.messageId) : null;
  if (context.ignoreStale === true) {
    if (userMessageId) host.ignoreStale = true;
  } else if (context.promoteReview === true && host.agent && input.sessionID === sessionId && prompt.trim()) {
    host.promoteReview = true;
  }
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'prompt.submit',
    ...(userMessageId ? { userMessageId } : {}),
    sessionId, prompt, host
  };
}

function toActionEvent(input, output, context = {}) {
  const toolName = String(input && input.tool || 'unknown');
  const args = output && output.args;
  const analysis = analyzeOpenCodeTool(toolName, args, context.directory);
  const actionId = optionalIdentifier(input && input.callID, input && input.callId);
  if (analysis.mutability === 'delegate' && !actionId) return null;
  const action = {
    id: actionId,
    name: toolName,
    input: args,
    ...analysis,
    cwd: context.directory
  };
  if (toolName === 'task' && args && args.task_id) action.delegationLifecycleUnproven = true;
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'action.before',
    sessionId: String(context.controlSessionID || input && input.sessionID || ''),
    sourceSessionId: String(input.sessionID),
    host: hostMetadata(input),
    action
  };
}

function toActionAfterEvent(input, context = {}, output) {
  // Resumed tasks also need their terminal facts to clear unresolved activity.
  if (classifyOpenCodeTool(input && input.tool) !== 'delegate') return null;
  const actionId = optionalIdentifier(input && input.callID, input && input.callId);
  if (!actionId) return null;
  const action = { id: actionId };
  const metadata = output && output.metadata;
  const taskResult = input.tool === 'task' && output && typeof output.output === 'string'
    && metadata && typeof metadata.sessionId === 'string' && metadata.sessionId.trim()
    && (metadata.background === undefined || typeof metadata.background === 'boolean');
  action.lifecycle = taskResult ? (metadata.background === true ? 'running' : 'joined') : 'unknown';
  if (taskResult) {
    action.agentId = metadata.sessionId;

  }
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'action.after',
    sessionId: String(context.controlSessionID || input && input.sessionID || ''),
    sourceSessionId: String(input.sessionID),
    host: hostMetadata(input),
    action
  };
}

function toSubagentStartEvent(input, context = {}) {
  const agentId = optionalIdentifier(input && (input.agentId || input.agent_id || input.childSessionID || input.childSessionId || input.id));
  if (!agentId) return null;
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'subagent.start',
    sessionId: String(context.controlSessionID || input && input.sessionID || ''),
    host: hostMetadata(input),
    agentId
  };
}

function toSubagentStopEvent(input, context = {}) {
  const agentId = optionalIdentifier(input && (input.agentId || input.agent_id || input.childSessionID || input.childSessionId || input.id));
  if (!agentId) return null;
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'subagent.stop',
    sessionId: String(context.controlSessionID || input && input.sessionID || ''),
    host: hostMetadata(input),
    agentId
  };
}

function toSessionEndEvent(input, context = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'session.end',
    sessionId: String(context.controlSessionID || input && input.sessionID || ''),
    host: hostMetadata(input)
  };
}

function controllerOptions(options) {
  return { ...options, denialResponseOutcome: 'execution_denial_returned' };
}

function handleOpenCodeMessage(input, output, context = {}, options = {}) {
  return handleControlEvent(toPromptEvent(input, output, context), controllerOptions(options));
}

function handleOpenCodeTool(input, output, context = {}, options = {}) {
  const event = toActionEvent(input, output, context);
  return event ? handleControlEvent(event, controllerOptions(options)) : { kind: 'none' };
}

function handleOpenCodeToolAfter(input, output, context = {}, options = {}) {
  const event = toActionAfterEvent(input, context, output);
  return event ? handleControlEvent(event, controllerOptions(options)) : { kind: 'none' };
}

function handleOpenCodeSessionEnd(input, context = {}, options = {}) {
  return handleControlEvent(toSessionEndEvent(input, context), controllerOptions(options));
}

module.exports = {
  handleOpenCodeMessage,
  handleOpenCodeSessionEnd,
  handleOpenCodeTool,
  handleOpenCodeToolAfter,
  promptText,
  toActionAfterEvent,
  toActionEvent,
  toSubagentStartEvent,
  toSubagentStopEvent,
  toSessionEndEvent,
  toPromptEvent
};
