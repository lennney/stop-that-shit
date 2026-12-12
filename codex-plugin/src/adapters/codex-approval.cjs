'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const approval = require('../action-approval.cjs');
const { decisionMessage } = require('../control-format.cjs');
const { decide } = require('../decision.cjs');
const { inspectDelegation } = require('../delegation-state.cjs');
const { bindingForRecord, createHandoff, discardHandoff, handoffAvailable } = require('../dependency-handoff.cjs');
const { buildRunnerCommand } = require('../runner-command.cjs');
const { recordDecision } = require('../runtime-audit.cjs');
const { dataRoot } = require('../state.cjs');
const scopedState = require('../scoped-state.cjs');
// The Codex plugin has to ship this executable alongside the issuing hook.
require('../dependency-runner.cjs');

function matchesScope(record, scope) {
  return record && (scope.child ? record.scopeAgentId === scope.agentId : record.scopeAgentId === undefined);
}

function reply(state, items) {
  const record = state.actionApproval;
  if (!matchesScope(record, state.scope)) return null;
  if (!approval.cardStillAllowed(record, state)) {
    record.status = 'consumed';
    return null;
  }
  return approval.acceptAsyncAnswer(record, items);
}

function isQuestion(action) {
  return action.name === 'request_user_input_async' || action.name === 'request_user_input';
}

function nativeResult(id, input, response) {
  const questions = input.tool_input?.questions;
  if (!response || Object.keys(response).length !== 1 || !Object.hasOwn(response, 'answers')
      || !response.answers || typeof response.answers !== 'object' || Array.isArray(response.answers)
      || !Array.isArray(questions) || questions.length !== 1) return null;
  const questionDigest = approval.syncQuestionDigest(questions[0]);
  if (!questionDigest) return null;
  const questionId = questions[0].id;
  const action = { id, name: 'request_user_input', questionId, questionDigest, cwd: input.cwd };
  const { answers } = response;
  if (Object.keys(answers).length === 0 && Object.keys(input.tool_input).length === 1
      && Object.hasOwn(input.tool_input, 'questions')) return { ...action, unanswered: true };
  if (Object.keys(answers).length !== 1 || !Object.hasOwn(answers, questionId)) return null;
  const answer = answers[questionId];
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)
      || Object.keys(answer).length !== 1 || !Object.hasOwn(answer, 'answers')
      || !Array.isArray(answer.answers) || answer.answers.length !== 1
      || ![approval.YES, approval.NO].includes(answer.answers[0])) return null;
  return { ...action, answer: answer.answers[0] };
}

function handlesBefore(event, options) {
  const { action } = event;
  // Without child storage keep the generic dependency decision, never the
  // parent's proposal. A recognizable card still requires its own ledger.
  if (action.dependencyIntent) return scopedState.resolve(event, options).available;
  if (!isQuestion(action)) return false;
  if (approval.isProposalQuestion(action, null)) return true;
  const scope = scopedState.resolve(event, options);
  const current = scopedState.read(scope.available ? event : { sessionId: event.sessionId }, options);
  return approval.isProposalQuestion(action, current.actionApproval || { eventId: current.expiredApprovalEventId });
}

function issue(event, state, options, decision) {
  const { action, sessionId, agent } = event;
  const record = state.actionApproval;
  const reuse = record.status === 'issued';
  const ticket = reuse ? record.ticket : crypto.randomBytes(32).toString('hex');
  const command = buildRunnerCommand({
    executable: process.execPath,
    runnerPath: path.join(__dirname, '..', 'dependency-runner.cjs'),
    sessionId, dataDir: dataRoot(options.dataDir), ticket, agentId: state.scope.agentId
  });
  const binding = bindingForRecord(sessionId, record, ticket);
  if (reuse && !handoffAvailable(record.handoff, binding)) {
    throw new Error('The issued one-time handoff is unavailable; it cannot be recreated.');
  }
  const approvedAction = {
    mutability: action.mutability,
    analysisReason: action.analysisReason,
    hashIntent: Boolean(action.hashIntent),
    reachability: action.reachability,
    authorization: action.authorization,
    affectedPaths: action.affectedPaths,
    cwd: record.targetCwd,
    unboundedDelegation: Boolean(action.unboundedDelegation),
    delegationLifecycleUnproven: Boolean(action.delegationLifecycleUnproven)
  };
  const handoff = reuse ? record.handoff : createHandoff(binding);
  Object.assign(record, { status: 'issued', handoff, approvedAction, issuedActionId: action.id, ticket });
  return {
    response: { kind: 'rewrite', command },
    discard: reuse ? null : () => discardHandoff(handoff),
    audit: { sessionId, agent, action, contract: state.contract, delegation: state.delegation, decision,
      responseOutcome: 'none', approval: { eventId: record.eventId, questionCallId: record.questionCallId, consumed: false } }
  };
}

function register(state, action) {
  const record = state.actionApproval;
  if (!matchesScope(record, state.scope) || !approval.cardStillAllowed(record, state)) return false;
  // Registration binds the proposed target directory. Check the resulting
  // operation before replacing the original pending record.
  const candidate = { ...record };
  if (!approval.registerQuestion(candidate, action)
      || !approval.cardStillAllowed(candidate, state)) return false;
  state.actionApproval = candidate;
  return true;
}

function proposalMessage(event, state, decision, auditEvent, responseOutcome) {
  const { scope, contract, actionApproval: record } = state;
  const available = !approval.live(record) || record.status === 'consumed';
  let pending = null;
  if (available) {
    pending = approval.newPending(event, auditEvent?.eventId, Date.now(), {
      agentId: scope.agentId, policyDigest: scope.child ? approval.policyDigest(contract) : null
    });
    if (pending) {
      state.actionApproval = pending;
      state.expiredApprovalEventId = null;
    }
  } else if (record.status === 'pending' && matchesScope(record, scope) && approval.digest(event) === record.digest) {
    pending = record;
  }
  const nextStep = pending
    ? 'Submit the exact approval card below with the target directory. After an affirmative reply, retry this operation; the session remains deps=ask.'
    : !available
      ? 'An approval is already bound to another action or is awaiting execution. Use the matching operation; the session remains deps=ask.'
      : 'A single direct static dependency command or supported PowerShell wrapper can be proposed as a controlled child and still requires a card. For diagnostic text use a supported literal write or file edit; do not execute an install.';
  let message = decisionMessage({ ...decision, nextStep }, contract, auditEvent, responseOutcome);
  if (pending) message += `\nApproval question: ${pending.questionPrefix}<absolute canonical directory>?\nApproval options: ${approval.YES} | ${approval.NO}`;
  else if (available) message += '\nOne-time approval is unavailable for this operation or no safe package manager entry was found.';
  return message;
}

function before(event, state, options) {
  if (state.storageError) return { response: { kind: 'deny', message: state.storageError.message } };
  const { contract, scope, actionApproval: record } = state;
  const summary = inspectDelegation(state.delegation, { id: event.action.id });
  const action = { ...event.action, duplicateActionId: summary.duplicateActionId };
  let result = decide({ contract, action, delegation: summary, state });
  if (matchesScope(record, scope) && record.status === 'issued' && approval.live(record)
      && !handoffAvailable(record.handoff, bindingForRecord(event.sessionId, record))) {
    record.status = 'consumed';
    delete record.ticket;
    delete record.handoff;
  }
  if (result.reasonCode === 'DEPENDENCY_NOT_AUTHORIZED' && matchesScope(record, scope)
      && ['approved', 'issued'].includes(record.status) && action.id !== record.deniedActionId
      && approval.digest(event) === record.digest && approval.cardStillAllowed(record, state)) {
    const remaining = decide({ contract, action: { ...action, dependencyIntent: false }, delegation: summary, state });
    if (remaining.outcome === 'allow') {
      try { return issue(event, state, options, remaining); }
      catch (error) {
        result = {
          outcome: 'deny_and_explain', family: 'S', reasonCode: 'APPROVED_LAUNCHER_UNAVAILABLE',
          explanation: error.message,
          nextStep: 'The one-time approval remains unused. Retry after restoring a verifiable system PowerShell launcher path.'
        };
      }
    }
  }
  if (result.outcome === 'allow' && isQuestion(action) && !register(state, action)) {
    result = { outcome: 'deny_and_explain', family: 'S', reasonCode: 'APPROVAL_QUESTION_INVALID',
      explanation: 'The approval question is expired, already registered, no longer allowed by the current contract, or does not match the pending operation and an existing absolute directory.',
      nextStep: 'Request a fresh approval for the specific operation; do not display an unbound card.' };
  }
  const denied = ['deny_and_explain', 'require_user_approval'].includes(result.outcome);
  const responseOutcome = denied ? options.denialResponseOutcome || 'permission_deny_returned'
    : result.outcome === 'report_and_defer' ? 'context_returned' : 'none';
  const auditEvent = recordDecision({ sessionId: event.sessionId, agent: event.agent, action: event.action,
    contract, delegation: state.delegation, decision: result, responseOutcome }, options);
  const message = denied && result.reasonCode === 'DEPENDENCY_NOT_AUTHORIZED' && contract.dependencyPolicy === 'ask'
      && contract.mode === 'change' && contract.level === 'guard'
    ? proposalMessage(event, state, result, auditEvent, responseOutcome)
    : decisionMessage(result, contract, auditEvent, responseOutcome);
  if (denied) return { response: { kind: 'deny', decision: result, eventId: auditEvent && auditEvent.eventId, message } };
  return { response: responseOutcome === 'context_returned' ? { kind: 'context', text: message } : { kind: 'none' } };
}

function matchesAnswer(state, action) {
  const record = state.actionApproval;
  if (state.storageError || !matchesScope(record, state.scope)) return false;
  if (action.unanswered === true) return approval.nativeQuestionMatches(record, action);
  return approval.nativeAnswerMatches(record, action) && approval.cardStillAllowed(record, state);
}

function after(state, action) {
  // A lock-free match only selects candidates. Recheck the actual registration
  // and effective contract in the update that persists this answer.
  if (!matchesAnswer(state, action)) return;
  if (action.unanswered === true) state.actionApproval = null;
  else approval.acceptNativeAnswer(state.actionApproval, action);
}

module.exports = { nativeResult, reply, handlesBefore, before, matchesAnswer, after };
