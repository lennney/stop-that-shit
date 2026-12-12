'use strict';

const { controlState, defaultContract } = require('./contracts.cjs');
const { isShellAnalysisReason, SHELL_ANALYSIS_REASONS } = require('./control-protocol.cjs');
const { inspectDelegation } = require('./delegation-state.cjs');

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
