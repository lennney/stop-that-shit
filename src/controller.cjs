'use strict';

const phase = require('./serial-policy.cjs');
const serialCheck = require('./serial-check.cjs');

const { defaultContract, intersectPolicy, parseContractPrompt, requestsTaskSwitch, widensFileBoundary } = require('./contracts.cjs');
const { canTightenRepeatedSwitch, deliveryKey, isUserMessage, switchTask } = require('./task-switch.cjs');
const { contractContext, decisionMessage, decisionResponse, runtimeCommand, runtimeResultText, statusText, timelineText, latestText } = require('./control-format.cjs');
const { REASONS, assertControlEvent, supportsLifecycleFacts } = require('./control-protocol.cjs');
const delegationState = require('./delegation-state.cjs');
const { inspectDelegation, applyDelegationFact } = delegationState;
const { decide } = require('./decision.cjs');
const { contractTransition, readRuntime, readTimeline, readLatest, recordDecision, recordTransition } = require('./runtime-audit.cjs');
const { recordAnnotation } = require('./runtime-annotations.cjs');
const { recoveryState } = require('./state.cjs');
const { approvalReply, applyPromptReply, clearIncompatibleApproval, hasReplyMarker, isNativeReply } = require('./approval-reply.cjs');
const scopedState = require('./scoped-state.cjs');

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
        receipts = require('./serial-receipts.cjs').completions(event, state.phaseWatch);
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
