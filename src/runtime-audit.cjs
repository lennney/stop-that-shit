'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pluginVersion = require('../package.json').version;
const { REASONS, PROTOCOL_VERSION, isShellAnalysisReason } = require('./control-protocol.cjs');
const { controlState, defaultContract } = require('./contracts.cjs');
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

function eventFiles(query, options) {
  const root = runtimeRoot(options);
  if (query.sessionId) return [eventPath(query.sessionId, options)];
  if (query.sessionKey) return [path.join(root, `${query.sessionKey}.jsonl`)];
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

function childEventFiles(query, options) {
  const agentId = query.agentId;
  if (agentId) return [agentEventPath(query.sessionId, sessionKey(agentId), options)];
  if (query.agentKey) return [agentEventPath(query.sessionId, query.agentKey, options)];
  if (!query.sessionId) return [];
  const directory = path.join(runtimeRoot(options), 'children', sessionKey(query.sessionId));
  try {
    return fs.readdirSync(directory).filter(name => name.endsWith('.jsonl'))
      .sort().map(name => path.join(directory, name));
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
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

function readRuntime(query = {}, options = {}) {
  let events = [];
  let damagedRecords = 0;
  const files = query.agentId || query.agentKey
    ? childEventFiles(query, options)
    : [...eventFiles(query, options), ...childEventFiles(query, options)];
  for (const file of files) {
    const parsed = scanJsonl(file, event => {
      if (!isRuntimeEvent(event)) {
        damagedRecords += 1;
        return;
      }
      // Retain only selected events, while still counting damage in the whole log.
      if (query.limit !== 0 && (!query.eventId || event.eventId === query.eventId)) events.push(event);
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

module.exports = { readRuntime, recordDecision, recordModeChange, contractTransition, recordTransition, readTransition };
