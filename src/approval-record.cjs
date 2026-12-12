'use strict';

const path = require('node:path');
const { isTaskId } = require('./contracts.cjs');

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
