'use strict';

const { PROTOCOL_VERSION } = require('../control-protocol.cjs');
const { handleControlEvent } = require('../controller.cjs');
const { isControlInput, normalizeSkillPrompt } = require('../extension-prompt.cjs');
const {
  analyzePiTool,
  piDelegationShape
} = require('./pi-tool-classifier.cjs');
const { optionalIdentifier, readAsyncLaunched } = require('./lifecycle-fields.cjs');

function hostMetadata(context = {}) {
  const model = context.model;
  return {
    family: 'pi',
    mode: context.mode || null,
    hasUI: Boolean(context.hasUI),
    model: model && model.provider && model.id ? `${model.provider}/${model.id}` : null
  };
}

function toPromptEvent(input, context = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'prompt.submit',
    sessionId: String(context.sessionId || ''),
    prompt: normalizeSkillPrompt(input && input.text),
    ...(context.userMessageId ? { userMessageId: context.userMessageId } : {}),
    host: hostMetadata(context)
  };
}

function toActionEvent(input, context = {}) {
  const toolName = String(input && input.toolName || 'unknown');
  const toolInput = input && input.input;
  const delegation = piDelegationShape(toolName, toolInput);
  const analysis = analyzePiTool(toolName, toolInput, context.cwd);
  const actionId = optionalIdentifier(input && input.toolCallId, input && input.tool_call_id);
  if (analysis.mutability === 'delegate' && !actionId) return null;
  const action = {
    id: actionId,
    name: toolName,
    input: toolInput,
    ...analysis,
    cwd: context.cwd,
    delegationCount: delegation.count,
    completionScope: 'call',
    unboundedDelegation: delegation.unbounded
  };
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'action.before',
    sessionId: String(context.sessionId || ''),
    host: hostMetadata(context),
    action
  };
}

function toActionAfterEvent(input, context = {}) {
  if (String(input && input.toolName || '').toLowerCase() !== 'subagent') return null;
  const actionId = optionalIdentifier(input && input.toolCallId, input && input.tool_call_id);
  if (!actionId) return null;
  const action = { id: actionId };
  const asyncLaunched = readAsyncLaunched(input, input && input.details);
  action.lifecycle = asyncLaunched === true ? 'running' : 'unknown';
  // The supported official subagent tool joins its children before returning.
  // Keep explicitly asynchronous custom variants reserved.
  if (input.type === 'tool_result' && input.toolName === 'subagent'
      && Array.isArray(input.content) && typeof input.isError === 'boolean'
      && ['single', 'parallel', 'chain'].includes(input.details && input.details.mode)
      && Array.isArray(input.details.results)
      && asyncLaunched !== true) {
    action.lifecycle = 'joined';
  }
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'action.after',
    sessionId: String(context.sessionId || ''),
    host: hostMetadata(context),
    action
  };
}

function toSessionEndEvent(input, context = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind: 'session.end',
    sessionId: String(context.sessionId || input && input.sessionId || ''),
    host: hostMetadata(context)
  };
}

function controllerOptions(options) {
  return { ...options, denialResponseOutcome: 'execution_denial_returned' };
}

function handlePiPrompt(input, context = {}, options = {}) {
  return handleControlEvent(toPromptEvent(input, context), controllerOptions(options));
}

function handlePiTool(input, context = {}, options = {}) {
  const event = toActionEvent(input, context);
  return event ? handleControlEvent(event, controllerOptions(options)) : { kind: 'none' };
}

function handlePiToolAfter(input, context = {}, options = {}) {
  const event = toActionAfterEvent(input, context);
  return event ? handleControlEvent(event, controllerOptions(options)) : { kind: 'none' };
}

function handlePiSessionEnd(input, context = {}, options = {}) {
  return handleControlEvent(toSessionEndEvent(input, context), controllerOptions(options));
}

module.exports = {
  handlePiPrompt,
  handlePiTool,
  handlePiToolAfter,
  handlePiSessionEnd,
  isPiControlInput: isControlInput,
  normalizePiPrompt: normalizeSkillPrompt,
  toActionAfterEvent,
  toActionEvent,
  toSessionEndEvent,
  toPromptEvent
};
