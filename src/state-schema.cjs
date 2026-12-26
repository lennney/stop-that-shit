'use strict';

const {
  defaultContract, normalizeContract, MODES, LEVELS, HASH_POLICIES, SCOPE_POLICIES
} = require('./contracts.cjs');
const { isLiveApproval } = require('./approval-record.cjs');

// A complete delegation ledger became mandatory in v4. A normal session
// stays there until a root user starts a new task.
const LEDGER_VERSION = 4;
const TASK_VERSION = 5;

function freshState() {
  return {
    schemaVersion: LEDGER_VERSION,
    contract: defaultContract(),
    delegation: {
      reservations: {},
      agentIdsSeen: [],
      stoppedAgentIds: [],
      unresolved: {},
      acceptedActions: {}
    },
    actionApproval: null,
    expiredApprovalEventId: null,
    directiveWarning: null,
    directiveError: null,
    lastPromptContext: null
  };
}

function recoveryState(error = { code: 'STATE_DAMAGED', message: 'The saved control state cannot be read. Read-only recovery is active; restore the state from a known-good backup or start a new host session. The damaged file has been preserved.' }) {
  const state = freshState();
  state.contract = { ...state.contract, mode: 'review', level: 'guard', source: 'recovery' };
  state.storageError = error;
  state.delegation.unresolved['state:damaged'] = 'state_unavailable';
  return state;
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeDelegation(value) {
  const source = value && typeof value === 'object' ? value : {};
  const reservations = {};
  if (source.reservations && typeof source.reservations === 'object') {
    for (const [reservationId, reservation] of Object.entries(source.reservations)) {
      if (!reservation || typeof reservation !== 'object') continue;
      reservations[reservationId] = {
        ...(typeof reservation.expectedTask === 'string' && /^\/root\/[a-z0-9_]{1,128}$/.test(reservation.expectedTask)
          ? { expectedTask: reservation.expectedTask } : {}),
        ...(typeof reservation.listProbe === 'string' ? { listProbe: reservation.listProbe } : {}),
        ...(typeof reservation.reportedTask === 'string' && /^\/root\/[a-z0-9_]{1,128}$/.test(reservation.reportedTask)
          ? { reportedTask: reservation.reportedTask } : {}),
        reportedAliases: Array.isArray(reservation.reportedAliases) ? reservation.reportedAliases.filter(value => typeof value === 'string' && value) : [],
        completionScope: reservation.completionScope === 'call' ? 'call' : 'children',
        observedRunning: reservation.observedRunning === true || reservation.asyncLaunched === true,
        notStartedAmbiguous: reservation.notStartedAmbiguous === true,
        resultUnknown: reservation.resultUnknown === true,
        actionId: typeof reservation.actionId === 'string' ? reservation.actionId : '',
        asyncLaunched: typeof reservation.asyncLaunched === 'boolean' ? reservation.asyncLaunched : null,
        pendingCount: safeCount(reservation.pendingCount),
        agentIds: Array.isArray(reservation.agentIds)
          ? [...new Set(reservation.agentIds.filter((agentId) => typeof agentId === 'string' && agentId))]
          : []
      };
    }
  }
  let acceptedActions = source.acceptedActions && typeof source.acceptedActions === 'object'
    ? Object.fromEntries(Object.entries(source.acceptedActions)
      .filter(([actionId, count]) => typeof actionId === 'string' && actionId
        && Number.isSafeInteger(count) && count >= 0))
    : {};
  for (const reservation of Object.values(reservations)) {
    if (!reservation.actionId || Object.prototype.hasOwnProperty.call(acceptedActions, reservation.actionId)) continue;
    acceptedActions = { ...acceptedActions,
      [reservation.actionId]: reservation.pendingCount + reservation.agentIds.length };
  }
  return {
    reservations,
    ...(Array.isArray(source.readyTasks) ? {
      readyTasks: source.readyTasks.filter(name => typeof name === 'string' && /^\/root\/[a-z0-9_]{1,128}$/.test(name)).slice(-128)
    } : {}),
    agentIdsSeen: Array.isArray(source.agentIdsSeen)
      ? [...new Set(source.agentIdsSeen.filter((agentId) => typeof agentId === 'string' && agentId))]
      : [],
    stoppedAgentIds: Array.isArray(source.stoppedAgentIds)
      ? [...new Set(source.stoppedAgentIds.filter((agentId) => typeof agentId === 'string' && agentId))]
      : [],
    acceptedActions,
    agentAliases: Object.fromEntries(Object.entries(source.agentAliases || {}).filter(([alias, id]) => alias && typeof id === 'string' && id)),
    unresolved: Object.fromEntries(Object.entries(source.unresolved || {}).filter(([key, reason]) => key && typeof reason === 'string' && reason))
  };
}

function normalizeState(parsed, facts) {
  const source = parsed && typeof parsed === 'object' ? parsed : {};
  const legacyContract = source.contract && typeof source.contract === 'object' ? source.contract : {};
  const contract = normalizeContract(legacyContract);
  delete contract.directiveWarning;
  delete contract.directiveError;
  const delegation = normalizeDelegation(source.delegation);
  if (source.delegationLifecycleUnproven === true) delegation.unresolved['legacy:unproven'] = 'legacy_history_unverified';
  // Older versions could erase running work or omit it from the ledger. Even
  // an empty persisted ledger cannot establish a clean execution history.
  const legacy = source.schemaVersion === undefined || source.schemaVersion < LEDGER_VERSION;
  if (legacy) {
    delegation.unresolved['legacy:history'] = 'legacy_history_unverified';
  }
  const directiveWarning = source.directiveWarning && typeof source.directiveWarning === 'object'
    && source.directiveWarning.code !== 'DEPRECATED_AGENT_DIRECTIVE'
    ? source.directiveWarning
    : null;
  const directiveError = source.directiveError && typeof source.directiveError === 'object'
    && source.directiveError.code !== 'LEGACY_AGENT_DIRECTIVE'
    ? source.directiveError
    : null;
  const hasCurrentContract = Object.prototype.hasOwnProperty.call(legacyContract, 'agentBudget')
    && !Object.prototype.hasOwnProperty.call(legacyContract, 'totalAgentBudget')
    && !Object.prototype.hasOwnProperty.call(legacyContract, 'concurrentAgentBudget')
    && !Object.prototype.hasOwnProperty.call(legacyContract, 'agentsUsed');
  const hasCurrentDelegation = source.delegation
    && typeof source.delegation === 'object'
    && Object.prototype.hasOwnProperty.call(source.delegation, 'reservations')
    && Object.prototype.hasOwnProperty.call(source.delegation, 'agentIdsSeen')
    && Object.prototype.hasOwnProperty.call(source.delegation, 'stoppedAgentIds')
    && Object.prototype.hasOwnProperty.call(source.delegation, 'acceptedActions')
    && !Object.prototype.hasOwnProperty.call(source.delegation, 'totalAgentsUsed');
  const migrated = legacy
    || !hasCurrentContract
    || !hasCurrentDelegation
    || directiveWarning === null && source.directiveWarning !== null
    || directiveError === null && source.directiveError !== null;
  const live = isLiveApproval(source.actionApproval, facts);
  return {
    schemaVersion: legacy ? LEDGER_VERSION : source.schemaVersion,
    ...(source.delegationByAgent ? {
      delegationByAgent: Object.fromEntries(Object.entries(source.delegationByAgent)
        .map(([key, value]) => [key, normalizeDelegation(value)])),
      delegationPartitionCount: source.delegationPartitionCount
    } : {}),
    ...(source.promptReceipts ? { promptReceipts: source.promptReceipts } : {}),
    ...(source.promptTurnKey ? { promptTurnKey: source.promptTurnKey } : {}),
    ...(source.switchReceipts ? { switchReceipts: source.switchReceipts } : {}),
    contract,
    delegation,
    actionApproval: live ? source.actionApproval : null,
    expiredApprovalEventId: !live
      && /^evt_[0-9a-f-]{36}$/.test(source.actionApproval?.eventId || '') ? source.actionApproval.eventId
      : /^evt_[0-9a-f-]{36}$/.test(source.expiredApprovalEventId || '') ? source.expiredApprovalEventId : null,
    directiveWarning,
    directiveError,
    lastPromptContext: migrated ? null : source.lastPromptContext ?? null
  };
}

function validStoredContract(contract, schemaVersion) {
  if (schemaVersion === TASK_VERSION && !Object.hasOwn(contract, 'taskId')) return false;
  const strict = schemaVersion >= LEDGER_VERSION;
  const checks = {
    mode: value => value === 'unconfirmed' || MODES.has(value),
    level: value => LEVELS.has(value),
    agentBudget: value => Number.isSafeInteger(value) && value >= 0,
    hashPolicy: value => HASH_POLICIES.has(value),
    dependencyPolicy: value => SCOPE_POLICIES.has(value),
    allowedPaths: value => value === null || Array.isArray(value) && value.every(item => typeof item === 'string')
  };
  return Object.entries(checks).every(([key, check]) =>
    !strict && !Object.hasOwn(contract, key) || check(contract[key]));
}

function validStoredDelegation(value) {
  const record = item => item !== null && typeof item === 'object' && !Array.isArray(item);
  const string = item => typeof item === 'string' && item.length > 0;
  const count = item => Number.isSafeInteger(item) && item >= 0;
  const strings = items => Array.isArray(items) && items.every(string) && new Set(items).size === items.length;
  const entries = (item, check) => record(item) && Object.entries(item).every(([key, entry]) => string(key) && check(entry));
  if (!record(value) || !record(value.reservations) || !strings(value.agentIdsSeen)
      || !strings(value.stoppedAgentIds) || !entries(value.acceptedActions, count)
      || !entries(value.unresolved, string)
      || value.agentAliases !== undefined && !entries(value.agentAliases, string)) return false;
  return Object.entries(value.reservations).every(([id, reservation]) => string(id) && record(reservation)
    && string(reservation.actionId) && count(reservation.pendingCount) && strings(reservation.agentIds)
    && Object.hasOwn(value.acceptedActions, reservation.actionId)
    && reservation.pendingCount + reservation.agentIds.length <= value.acceptedActions[reservation.actionId]
    && (reservation.reportedAliases === undefined || strings(reservation.reportedAliases))
    && (reservation.completionScope === undefined || ['call', 'children'].includes(reservation.completionScope))
    && (reservation.asyncLaunched == null || typeof reservation.asyncLaunched === 'boolean')
    && ['observedRunning', 'notStartedAmbiguous', 'resultUnknown'].every(key => reservation[key] === undefined || typeof reservation[key] === 'boolean'));
}

// The count guards against a dropped ledger or a missing map. It is never
// used as capacity. Earlier roots have neither field until a successful reset.
function validPartitions(state) {
  const { delegationByAgent, delegationPartitionCount } = state;
  if (delegationByAgent === undefined && delegationPartitionCount === undefined) return true;
  return state.schemaVersion === TASK_VERSION && delegationByAgent
    && typeof delegationByAgent === 'object' && !Array.isArray(delegationByAgent)
    && Object.keys(delegationByAgent).length === delegationPartitionCount
    && Object.entries(delegationByAgent).every(([key, ledger]) =>
      /^[0-9a-f]{24}$/.test(key) && validStoredDelegation(ledger));
}

function validDigest(key) {
  return typeof key === 'string' && /^[0-9a-f]{64}$/.test(key);
}

function validPromptReceipts(receipts) {
  return receipts === undefined || Array.isArray(receipts) && new Set(receipts).size === receipts.length
    && receipts.every(validDigest);
}

function validSwitchReceipts(receipts) {
  return receipts === undefined || receipts !== null && typeof receipts === 'object' && !Array.isArray(receipts)
    && Object.entries(receipts).every(([key, outcome]) => validDigest(key)
      && (outcome === 'started' || outcome === 'refused'));
}

function decodeState(parsed, facts = {}) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || parsed.schemaVersion !== undefined && (!Number.isSafeInteger(parsed.schemaVersion)
        || parsed.schemaVersion < 1 || parsed.schemaVersion > TASK_VERSION)
      || !parsed.contract || typeof parsed.contract !== 'object' || Array.isArray(parsed.contract)
      || !validStoredContract(parsed.contract, parsed.schemaVersion)
      || !validPartitions(parsed)
      || parsed.promptTurnKey !== undefined && !validDigest(parsed.promptTurnKey)
      || !validPromptReceipts(parsed.promptReceipts) || !validSwitchReceipts(parsed.switchReceipts)
      || parsed.schemaVersion >= LEDGER_VERSION && !validStoredDelegation(parsed.delegation)) {
    throw new SyntaxError('Invalid control state structure');
  }
  return normalizeState(parsed, facts);
}

module.exports = { TASK_VERSION, decodeState, freshState, recoveryState };
