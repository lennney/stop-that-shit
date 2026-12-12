'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pluginVersion = require('../package.json').version;
const { REASONS, DECISION_REASONS, PROTOCOL_VERSION, MUTABILITIES, isDecisionReason, isShellAnalysisReason } = require('./control-protocol.cjs');
const { controlState, defaultContract, MODES, LEVELS, HASH_POLICIES, SCOPE_POLICIES } = require('./contracts.cjs');
const { inspectDelegation } = require('./delegation-state.cjs');
const { readAnnotations } = require('./runtime-annotations.cjs');
const { appendJsonl, scanJsonl, runtimeRoot } = require('./runtime-storage.cjs');
const { sessionKey } = require('./state.cjs');
const { contractTransition, hostFamily, readTransition } = require('./contract-transition.cjs');

const defaults = defaultContract();

function eventPath(sessionId, options) {
  return path.join(runtimeRoot(options), `${sessionKey(sessionId)}.jsonl`);
}

function recordModeChange(event, previousMode, contract, options = {}) {
  // Separate from decision events so existing runtime readers retain their schema.
  // Never persist prompts or host-provided free text.
  const record = {
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    previousMode,
    nextMode: contract.mode,
    source: contract.source,
    eventKind: 'prompt.submit',
    hostFamily: hostFamily(event)
  };
  appendJsonl(path.join(runtimeRoot(options), 'mode-changes', `${sessionKey(event.sessionId)}.jsonl`), record);
}

function runtimeAgent(event) {
  return event && event.agent && typeof event.agent.agentId === 'string' ? event.agent.agentId : null;
}

function recordTransition(event, transition, options = {}) {
  const { occurredAt, previousMode, nextMode, source, changes, newTask } = transition;
  const agentId = runtimeAgent(event);
  const record = {
    schemaVersion: 2, occurredAt, previousMode, nextMode, source, changes, newTask,
    eventKind: 'prompt.submit', hostFamily: hostFamily(event),
    ...(agentId ? { agentKey: sessionKey(agentId) } : {})
  };
  const checked = readTransition(record);
  if (!checked) throw new TypeError('Invalid contract transition');
  record.changes = checked.changes;
  appendJsonl(path.join(runtimeRoot(options), 'mode-changes', sessionKey(event.sessionId) + '.jsonl'), record);
}

function agentEventPath(sessionId, agentKey, options) {
  return path.join(runtimeRoot(options), 'children',
    sessionKey(sessionId), `${agentKey}.jsonl`);
}

function approvalLink(approval) {
  if (!approval || typeof approval.eventId !== 'string' || !/^evt_[0-9a-f-]{36}$/.test(approval.eventId)
      || typeof approval.questionCallId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(approval.questionCallId)
      || typeof approval.consumed !== 'boolean') return null;
  const { eventId, questionCallId, consumed } = approval;
  return { eventId, questionCallId, consumed };
}

function recordDecision(facts, options = {}) {
  const contract = facts && facts.contract || {};
  const delegation = facts && facts.delegation || {};
  const state = controlState(contract);
  if (state === 'off') return null;

  const action = facts.action || {};
  const decision = facts.decision || {};
  const approval = approvalLink(facts.approval);
  const activity = inspectDelegation(delegation);
  const event = {
    schemaVersion: 1,
    eventId: `evt_${crypto.randomUUID()}`,
    occurredAt: (options.now ? options.now() : new Date()).toISOString(),
    sessionKey: sessionKey(facts.sessionId),
    policyRevision: {
      pluginVersion,
      controlVersion: PROTOCOL_VERSION
    },
    controlState: state,
    action: {
      toolName: String(action.name || 'unknown'),
      mutability: String(action.mutability || 'unknown'),
      ...(isShellAnalysisReason(action.analysisReason) ? { analysisReason: action.analysisReason } : {}),
      delegationCount: Number.isInteger(action.delegationCount) ? action.delegationCount : 0,
      pathCount: Array.isArray(action.affectedPaths) ? action.affectedPaths.length : 0,
      hashIntent: Boolean(action.hashIntent),
      dependencyIntent: Boolean(action.dependencyIntent),
      unboundedDelegation: Boolean(action.unboundedDelegation)
    },
    ...(runtimeAgent(facts) ? { agent: { agentKey: sessionKey(runtimeAgent(facts)) } } : {}),
    contract: {
      mode: String(contract.mode || defaults.mode),
      level: String(contract.level || defaults.level),
      agentBudget: Number.isSafeInteger(contract.agentBudget) ? contract.agentBudget : defaults.agentBudget,
      reservedUpperBound: activity.reservedUpperBound,
      countUnproven: activity.unresolvedReasons.length > 0,
      hashPolicy: String(contract.hashPolicy || defaults.hashPolicy),
      dependencyPolicy: String(contract.dependencyPolicy || defaults.dependencyPolicy),
      allowedPathCount: Array.isArray(contract.allowedPaths) ? contract.allowedPaths.length : 0
    },
    ...(approval ? { approval } : {}),
    decision: {
      policyOutcome: String(decision.outcome || 'allow'),
      family: decision.family || null,
      reasonCode: String(decision.reasonCode || REASONS.WITHIN_CONTRACT),
      ...(typeof facts.storageErrorCode === 'string' && /^[A-Z][A-Z0-9_]*$/.test(facts.storageErrorCode)
        ? { storageErrorCode: facts.storageErrorCode } : {}),
      responseOutcome: String(facts.responseOutcome || 'none'),
      hostEffect: 'unobserved'
    }
  };

  try {
    appendJsonl(runtimeAgent(facts)
      ? agentEventPath(facts.sessionId, sessionKey(runtimeAgent(facts)), options)
      : eventPath(facts.sessionId, options), event);
    return event;
  } catch {
    return null;
  }
}

function allEventFiles(options) {
  const root = runtimeRoot(options);
  const files = [];
  for (const directory of [root, path.join(root, 'children')]) {
    if (!fs.existsSync(directory)) continue;
    for (const name of fs.readdirSync(directory)) {
      const entry = path.join(directory, name);
      if (directory === root && name.endsWith('.jsonl') && name !== 'annotations.jsonl') {
        files.push(entry);
      } else if (directory !== root && fs.statSync(entry).isDirectory()) {
        for (const child of fs.readdirSync(entry)) {
          if (child.endsWith('.jsonl')) files.push(path.join(entry, child));
        }
      }
    }
  }
  return files.sort();
}

const validKey = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);

function scopeKey(name, id, key) {
  if (key !== undefined && id === undefined && validKey(key)) return key;
  if (id !== undefined && key === undefined && typeof id === 'string' && id.trim()
      && (name !== 'agent' || Buffer.byteLength(id) <= 4096)) return sessionKey(id);
  throw new TypeError(`Provide the ${name} ID or a 24-character hexadecimal --${name}-key.`);
}

function historyScope(query) {
  const key = scopeKey('session', query.sessionId, query.sessionKey);
  const child = query.agentId !== undefined || query.agentKey !== undefined;
  return { sessionKey: key, ...(child ? { agentKey: scopeKey('agent', query.agentId, query.agentKey) } : {}) };
}

function eventFiles(scope, options) {
  if (!scope) return allEventFiles(options).map(file => ({ file }));
  const root = runtimeRoot(options);
  const directory = path.join(root, 'children', scope.sessionKey);
  if (scope.agentKey) return [{ file: path.join(directory, scope.agentKey + '.jsonl'), agentKey: scope.agentKey }];
  const files = [{ file: path.join(root, scope.sessionKey + '.jsonl') }];
  try {
    for (const name of fs.readdirSync(directory).sort()) {
      const agentKey = path.basename(name, '.jsonl');
      if (name.endsWith('.jsonl') && validKey(agentKey)) files.push({ file: path.join(directory, name), agentKey });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return files;
}

function summarize(events, annotations, damagedRecords) {
  const latestLabels = new Map();
  for (const annotation of annotations) latestLabels.set(annotation.eventId, annotation.label);
  const labeledEvents = events.map((event) => ({ ...event, label: latestLabels.get(event.eventId) || null }));
  const summary = {
    checkedActions: labeledEvents.length,
    contextResponses: 0,
    permissionDenyResponses: 0,
    reasons: {},
    labels: { correct: 0, incorrect: 0, inconclusive: 0 },
    damagedRecords
  };
  for (const event of labeledEvents) {
    if (event.decision.responseOutcome === 'context_returned') summary.contextResponses += 1;
    if (event.decision.responseOutcome === 'permission_deny_returned') summary.permissionDenyResponses += 1;
    if (event.decision.responseOutcome === 'execution_denial_returned') {
      summary.executionDenialResponses = (summary.executionDenialResponses || 0) + 1;
    }
    summary.reasons[event.decision.reasonCode] = (summary.reasons[event.decision.reasonCode] || 0) + 1;
    if (event.label) summary.labels[event.label] += 1;
  }
  return { events: labeledEvents, summary };
}

function isRuntimeEvent(event) {
  return event && event.schemaVersion === 1
    && typeof event.eventId === 'string' && /^evt_[0-9a-f-]+$/i.test(event.eventId)
    && typeof event.occurredAt === 'string' && Number.isFinite(Date.parse(event.occurredAt))
    && ['off', 'observing', 'armed'].includes(event.controlState)
    && event.action && typeof event.action.toolName === 'string' && typeof event.action.mutability === 'string'
    && event.contract && typeof event.contract.mode === 'string'
    && event.decision && typeof event.decision.policyOutcome === 'string'
    && typeof event.decision.reasonCode === 'string' && /^[A-Z][A-Z_0-9]*$/.test(event.decision.reasonCode)
    && typeof event.decision.responseOutcome === 'string';
}

function byInstant(left, right) {
  return Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
}

const interventions = new Set(['context_returned', 'permission_deny_returned', 'execution_denial_returned']);

function readRuntime(query = {}, options = {}) {
  let events = [];
  let damagedRecords = 0;
  const scoped = query.sessionId !== undefined || query.sessionKey !== undefined
    || query.agentId !== undefined || query.agentKey !== undefined;
  const scope = scoped ? historyScope(query) : null;
  for (const { file, agentKey } of eventFiles(scope, options)) {
    const parsed = scanJsonl(file, event => {
      if (!isRuntimeEvent(event)
          || (scope && event.sessionKey !== undefined && event.sessionKey !== scope.sessionKey)
          || (scope && (agentKey ? event.agent?.agentKey !== agentKey : event.agent !== undefined))) {
        damagedRecords += 1;
        return;
      }
      // Retain only selected events, while still counting damage in the whole log.
      if (query.limit !== 0 && (!query.eventId || event.eventId === query.eventId)
          && (!query.interventionsOnly || interventions.has(event.decision.responseOutcome))) events.push(event);
    });
    damagedRecords += parsed.damaged;
  }
  // Compare instants before applying the limit. Equivalent UTC offsets tie
  // and stable sorting preserves append order within each log.
  events.sort(byInstant);
  if (Number.isInteger(query.limit) && query.limit >= 0) events = events.slice(-query.limit);

  const eventIds = new Set(events.map((event) => event.eventId));
  const annotationResult = readAnnotations(options, eventIds);
  damagedRecords += annotationResult.damaged;
  const annotations = annotationResult.records;
  const result = summarize(events, annotations, damagedRecords);
  return { schemaVersion: 1, ...result, annotations };
}

const outcomes = new Set(['allow', 'report_and_defer', 'require_user_approval', 'deny_and_explain']);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

// Old logs can contain free-form tool names and extra fields. Project the
// same metadata for CLI JSON and host replies, including on imported logs.
function interventionView(event) {
  const { action, contract, decision } = event;
  const reasonCode = isDecisionReason(decision.reasonCode) ? decision.reasonCode : 'unrecorded';
  const why = reasonCode === REASONS.MODE_FORBIDS_MUTATION && ['answer', 'review', 'monitor'].includes(contract.mode)
    ? `${contract.mode} authorizes read-only work.` : DECISION_REASONS[reasonCode] || 'No recognized reason was recorded.';
  return {
    eventId: event.eventId, occurredAt: new Date(event.occurredAt).toISOString(),
    controlState: event.controlState, label: event.label,
    ...(event.agent ? { agent: { agentKey: event.agent.agentKey } } : {}),
    action: {
      mutability: MUTABILITIES.has(action.mutability) ? action.mutability : 'unknown',
      pathCount: count(action.pathCount),
      ...(isShellAnalysisReason(action.analysisReason) ? { analysisReason: action.analysisReason } : {})
    },
    contract: {
      mode: MODES.has(contract.mode) ? contract.mode : 'unconfirmed',
      level: LEVELS.has(contract.level) ? contract.level : null,
      hashPolicy: HASH_POLICIES.has(contract.hashPolicy) ? contract.hashPolicy : null,
      dependencyPolicy: SCOPE_POLICIES.has(contract.dependencyPolicy) ? contract.dependencyPolicy : null,
      allowedPathCount: count(contract.allowedPathCount), agentBudget: count(contract.agentBudget),
      reservedUpperBound: count(contract.reservedUpperBound)
    },
    decision: {
      policyOutcome: outcomes.has(decision.policyOutcome) ? decision.policyOutcome : 'unrecorded',
      reasonCode, why,
      responseOutcome: decision.responseOutcome, hostEffect: 'unobserved'
    }
  };
}

function readLatest(query, options = {}) {
  const scope = historyScope(query);
  const runtime = readRuntime({ ...scope, interventionsOnly: true, limit: 1 }, options);
  const event = runtime.events[0] ? interventionView(runtime.events[0]) : null;
  return { schemaVersion: 1, ...scope, event, damagedRecords: runtime.summary.damagedRecords,
    ...(!event ? { message: 'Stop That Shit has no recorded Guard intervention in this scope.' } : {}) };
}

function readTimeline(query, options = {}) {
  const scope = historyScope(query);
  const runtime = readRuntime({ ...scope, interventionsOnly: true, limit: 30 }, options);
  const entries = runtime.events.map(interventionView).map(event => ({
    kind: 'intervention', occurredAt: event.occurredAt, ...(event.agent ? { agentKey: event.agent.agentKey } : {}), event
  }));
  let damagedRecords = runtime.summary.damagedRecords;
  const directory = path.join(runtimeRoot(options), 'mode-changes');
  // On Windows a non-directory ancestor can look like a missing file.
  const stat = fs.statSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) damagedRecords += 1;
  else if (stat) {
    const parsed = scanJsonl(path.join(directory, scope.sessionKey + '.jsonl'), row => {
      const change = readTransition(row);
      if (!change || (row.sessionKey !== undefined && row.sessionKey !== scope.sessionKey)) damagedRecords += 1;
      else if (!scope.agentKey || change.agentKey === scope.agentKey) entries.push(change);
    });
    damagedRecords += parsed.damaged;
  }
  // Equal instants retain root then sorted child logs, then the transition
  // journal. Each file keeps its append order.
  entries.sort(byInstant);
  return { schemaVersion: 1, ...scope, entries: entries.slice(-30), damagedRecords };
}

module.exports = { readRuntime, readTimeline, readLatest, recordDecision, recordModeChange, contractTransition, recordTransition, readTransition };
