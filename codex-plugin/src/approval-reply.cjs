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
