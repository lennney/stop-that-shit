'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { inspectDelegation } = require('./delegation-state.cjs');
const { TASK_VERSION } = require('./state-schema.cjs');
const { PROTOCOL_VERSION } = require('./control-protocol.cjs');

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
  for (const child of state.childStates) {
    if (!child.storageError && !unsettled(child.delegation)) continue;
    receipts[delivery] = 'refused';
    return child.storageError
      ? 'Could not verify delegated work because a child session could not be read. The existing permissions remain in effect. Restore the child state before retrying.'
      : 'Could not start a new task while a child session has active or unresolved delegated work. The existing permissions remain in effect. Retry once it has finished.';
  }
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

module.exports = { deliveryKey, isUserMessage, switchTask };
