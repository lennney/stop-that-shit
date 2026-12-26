'use strict';

function reservationsOf(state) {
  return state && state.reservations && typeof state.reservations === 'object'
    ? state.reservations
    : {};
}

function seenAgentIds(state) {
  return Array.isArray(state && state.agentIdsSeen) ? state.agentIdsSeen : [];
}

function stoppedAgentIds(state) {
  return Array.isArray(state && state.stoppedAgentIds) ? state.stoppedAgentIds : [];
}

function isActiveAgent(state, agentId) {
  if (typeof agentId !== 'string' || !agentId || stoppedAgentIds(state).includes(agentId)) return false;
  return Object.values(reservationsOf(state)).some((reservation) =>
    Array.isArray(reservation.agentIds) && reservation.agentIds.includes(agentId));
}

function acceptedActions(state) {
  return state && state.acceptedActions && typeof state.acceptedActions === 'object'
    ? state.acceptedActions
    : {};
}

function acceptedActionCount(state, actionId) {
  if (typeof actionId !== 'string' || !actionId) return null;
  const count = acceptedActions(state)[actionId];
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function activeDelegationCount(state) {
  return Object.values(reservationsOf(state)).reduce((total, reservation) => {
    const pendingCount = Number.isSafeInteger(reservation && reservation.pendingCount) && reservation.pendingCount >= 0
      ? reservation.pendingCount
      : 0;
    const agentCount = Array.isArray(reservation && reservation.agentIds)
      ? reservation.agentIds.length
      : 0;
    return total + pendingCount + agentCount;
  }, 0);
}

function reserveDelegation(state, reservationId, actionId, count) {
  if (typeof reservationId !== 'string' || !reservationId) throw new TypeError('reservationId must be a non-empty string.');
  if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('reservation count must be a non-negative safe integer.');
  const reservations = reservationsOf(state);
  if (reservations[reservationId]) return state;
  const normalizedActionId = String(actionId || '');
  const priorCount = acceptedActionCount(state, normalizedActionId);
  if (priorCount !== null) return state;
  const accepted = normalizedActionId
    ? { ...acceptedActions(state), [normalizedActionId]: count }
    : { ...acceptedActions(state) };
  return {
    ...state,
    acceptedActions: accepted,
    reservations: {
      ...reservations,
      [reservationId]: {
        actionId: normalizedActionId,
        asyncLaunched: null,
        pendingCount: count,
        agentIds: []
      }
    }
  };
}

function markReservationAsync(state, reservationId, asyncLaunched) {
  if (!reservationsOf(state)[reservationId] || typeof asyncLaunched !== 'boolean') return state;
  const reservation = reservationsOf(state)[reservationId];
  if (reservation.asyncLaunched === true || reservation.asyncLaunched === asyncLaunched) return state;
  return {
    ...state,
    reservations: {
      ...reservationsOf(state),
      [reservationId]: { ...reservation, asyncLaunched }
    }
  };
}

function bindSubagent(state, agentId, reservationId) {
  if (typeof agentId !== 'string' || !agentId) return state;
  if (seenAgentIds(state).includes(agentId)) return state;
  const reservations = reservationsOf(state);
  const reservation = reservations[reservationId];
  if (stoppedAgentIds(state).includes(agentId)) {
    if (!reservation || !Number.isInteger(reservation.pendingCount) || reservation.pendingCount <= 0) return state;
    const nextReservations = { ...reservations };
    if (reservation.pendingCount === 1 && (!Array.isArray(reservation.agentIds) || reservation.agentIds.length === 0)) {
      delete nextReservations[reservationId];
    } else {
      nextReservations[reservationId] = { ...reservation, pendingCount: reservation.pendingCount - 1 };
    }
    return {
      ...state,
      agentIdsSeen: [...new Set([...seenAgentIds(state), agentId])],
      reservations: nextReservations
    };
  }
  if (Object.values(reservations).some((reservation) => Array.isArray(reservation.agentIds) && reservation.agentIds.includes(agentId))) {
    return state;
  }
  if (!reservation || !Number.isInteger(reservation.pendingCount) || reservation.pendingCount <= 0) return state;
  return {
    ...state,
    agentIdsSeen: [...new Set([...seenAgentIds(state), agentId])],
    reservations: {
      ...reservations,
      [reservationId]: {
        ...reservation,
        pendingCount: reservation.pendingCount - 1,
        agentIds: [...(Array.isArray(reservation.agentIds) ? reservation.agentIds : []), agentId]
      }
    }
  };
}

function releaseSubagent(state, agentId) {
  if (typeof agentId !== 'string' || !agentId) return state;
  const stopped = stoppedAgentIds(state);
  const reservations = reservationsOf(state);
  for (const [reservationId, reservation] of Object.entries(reservations)) {
    const agentIds = Array.isArray(reservation.agentIds) ? reservation.agentIds : [];
    if (!agentIds.includes(agentId)) continue;
    const remainingAgents = agentIds.filter((value) => value !== agentId);
    const nextReservations = { ...reservations };
    if (reservation.pendingCount === 0 && remainingAgents.length === 0) {
      delete nextReservations[reservationId];
    } else {
      nextReservations[reservationId] = { ...reservation, agentIds: remainingAgents };
    }
    return {
      ...state,
      stoppedAgentIds: [...new Set([...stopped, agentId])],
      reservations: nextReservations
    };
  }
  if (stopped.includes(agentId)) return state;
  return { ...state, stoppedAgentIds: [...stopped, agentId] };
}

function releaseReservation(state, reservationId) {
  if (typeof reservationId !== 'string' || !reservationId || !reservationsOf(state)[reservationId]) return state;
  const reservations = { ...reservationsOf(state) };
  delete reservations[reservationId];
  return { ...state, reservations };
}

function clearDelegations(state) {
  return { ...state, reservations: {} };
}

function reservationForAction(state, actionId) {
  if (typeof actionId !== 'string' || !actionId) return null;
  for (const [reservationId, reservation] of Object.entries(reservationsOf(state))) {
    if (reservation && reservation.actionId === actionId) return reservationId;
  }
  return null;
}

// Callers consume this summary; reservation layout and deduplication stay here.
function inspectDelegation(state, intent = {}) {
  const acceptedCount = acceptedActionCount(state, intent.id);
  return {
    reservedUpperBound: activeDelegationCount(state),
    unresolvedReasons: [...new Set(Object.values(state && state.unresolved || {}))],
    unknownResults: Object.values(reservationsOf(state)).filter(value => value.resultUnknown).length,
    duplicateActionId: acceptedCount !== null
  };
}

function bindReportedAliases(state) {
  let next = state;
  for (const [id, reservation] of Object.entries(reservationsOf(state))) {
    if (reservation.completionScope === 'call') continue;
    for (const alias of reservation.reportedAliases || []) {
      const agentId = state.agentAliases && state.agentAliases[alias];
      if (agentId) next = bindSubagent(next, agentId, id);
    }
  }
  return next;
}

// A host can start a run before reporting the tool result, or resume one
// without a new tool call. Record the run immediately. A proven launch
// links its one pending slot to that same run, even if it already finished.
function applyObservedRun(state, fact) {
  const key = fact.runKey;
  const observed = 'observed:' + key;
  if (fact.kind === 'child_started') {
    if (seenAgentIds(state).includes(key)) return state;
    return bindSubagent(reserveDelegation(state, observed, observed, 1), key, observed);
  }
  if (fact.kind === 'child_stopped') {
    return isActiveAgent(state, key) ? releaseSubagent(state, key) : state;
  }
  if (fact.kind !== 'running' || !seenAgentIds(state).includes(key) ||
      acceptedActionCount(state, observed) !== 1) return state;
  const id = reservationForAction(state, fact.id);
  const slot = reservationsOf(state)[id];
  const aliases = state.agentAliases || {};
  if (!slot || slot.pendingCount !== 1 || slot.agentIds.length || slot.completionScope === 'call'
      || state.unresolved?.[fact.id] || Object.values(aliases).includes(key)) return state;
  return { ...releaseReservation(state, id), agentAliases: { ...aliases, ['launch:' + fact.id]: key } };
}

function applyDelegationFact(state, fact) {
  if (fact.runKey) return applyObservedRun(state, fact);
  const actionId = fact.id;
  // Bind the exact list invocation to calls already acknowledged at its
  // start. Late lists cannot clear a newer run, even on a reused task path.
  if (fact.kind === 'list_probe' || fact.kind === 'list_completed') {
    const reservations = { ...reservationsOf(state) };
    const unresolved = { ...state.unresolved };
    // A finite follow-up needs evidence of an earlier, completed root task.
    // Keep bounded task identities only, never list output or messages.
    const ready = new Set(state.readyTasks || []);
    const names = new Set();
    const ambiguous = new Set();
    for (const { reportedTask } of Object.values(reservations)) {
      if (names.has(reportedTask)) ambiguous.add(reportedTask);
      names.add(reportedTask);
    }
    for (const [id, r] of Object.entries(reservations)) {
      if (!r.reportedTask || ambiguous.has(r.reportedTask) || r.notStartedAmbiguous || r.agentIds.length || r.completionScope !== 'children'
          || r.pendingCount > 1 || unresolved[r.actionId] && unresolved[r.actionId] !== 'unversioned_resume') continue;
      if (fact.kind === 'list_probe') reservations[id] = { ...r, listProbe: actionId };
      else if (actionId && r.listProbe === actionId && fact.completedTasks.includes(r.reportedTask)) {
        ready.add(r.reportedTask);
        delete reservations[id];
        delete unresolved[r.actionId];
      }
    }
    return { ...state, reservations, unresolved, readyTasks: [...ready].slice(-128) };
  }
  const reservationId = reservationForAction(state, actionId);
  if (fact.kind === 'accepted') {
    // Watch/off may permit another execution with the same host identity.
    // Its terminal events cannot distinguish the executions from each other.
    if (acceptedActionCount(state, actionId) !== null) return {
      ...state, unresolved: { ...state.unresolved, [actionId]: 'reused_action_id' }
    };
    const id = `reservation:${actionId}`;
    let next = reserveDelegation(state, id, actionId, fact.count);
    next = { ...next, reservations: { ...next.reservations,
      [id]: { ...next.reservations[id], ...(fact.expectedTask ? { expectedTask: fact.expectedTask } : {}),
        completionScope: fact.completionScope || 'children' } } };
    if (fact.uncertainty) next = { ...next, unresolved: { ...next.unresolved, [actionId]: fact.uncertainty } };
    return next;
  }
  if (fact.kind === 'duplicate_rejected') {
    if (!reservationId) return state;
    return { ...state, reservations: { ...state.reservations,
      [reservationId]: { ...state.reservations[reservationId], notStartedAmbiguous: true } } };
  }
  if (fact.kind === 'joined' || fact.kind === 'not_started') {
    if (state.unresolved?.[actionId] === 'reused_action_id') return state;
    if (!reservationId && !Object.prototype.hasOwnProperty.call(state.unresolved || {}, actionId)) return state;
    // A late denial cannot contradict an already observed execution.
    const reservation = reservationsOf(state)[reservationId];
    if (fact.kind === 'not_started' && reservation
        && (reservation.notStartedAmbiguous || reservation.observedRunning || reservation.agentIds.length)) return state;
    const unresolved = { ...state.unresolved };
    delete unresolved[actionId];
    return { ...releaseReservation(state, reservationId), unresolved };
  }
  if (fact.kind === 'running' || fact.kind === 'unknown') {
    if (!reservationId) return state;
    // An acknowledged followup addresses one existing task. Keep one slot
    // for it and invalidate any list snapshot taken before this receipt.
    const current = state.reservations[reservationId];
    if (current.expectedTask && current.expectedTask !== fact.reportedTask) return state;
    if (fact.kind === 'unknown' && /^\/root\/[a-z0-9_]{1,128}$/.test(fact.reportedTask || '')
        && state.unresolved?.[actionId] === 'unversioned_resume' && !current.notStartedAmbiguous
        && current.pendingCount === 0 && !current.agentIds.length && current.completionScope === 'children') {
      const reservations = { ...state.reservations };
      const unresolved = { ...state.unresolved };
      delete unresolved[actionId];
      const matches = Object.entries(reservations).filter(([, r]) =>
        r.reportedTask === fact.reportedTask && r.pendingCount === 1 && !r.notStartedAmbiguous
        && !r.agentIds.length && !unresolved[r.actionId] && r.completionScope === 'children');
      if (matches.length > 1) return state;
      if (matches.length === 1) {
        const [id, slot] = matches[0];
        // A receipt for the earlier run must not retire this newer turn.
        delete reservations[id];
        reservations[reservationId] = { ...slot, actionId, resultUnknown: true };
        delete reservations[reservationId].listProbe;
        return { ...state, reservations, unresolved, acceptedActions: { ...state.acceptedActions, [actionId]: 1 } };
      }
      reservations[reservationId] = { ...current, pendingCount: 1, reportedTask: fact.reportedTask, resultUnknown: true };
      return { ...state, reservations, unresolved, acceptedActions: { ...state.acceptedActions, [actionId]: 1 } };
    }
    let next = state;
    if (fact.agentId && state.reservations[reservationId].completionScope !== 'call') {
      next = bindSubagent(next, fact.agentId, reservationId);
    }
    if (fact.agentAliases && next.reservations[reservationId]) {
      next = { ...next, reservations: { ...next.reservations, [reservationId]: {
        ...next.reservations[reservationId], reportedAliases: [...new Set(fact.agentAliases)] } } };
      next = bindReportedAliases(next);
    }
    const reservation = next.reservations[reservationId];
    if (!reservation) return next;
    return { ...next, reservations: { ...next.reservations,
      [reservationId]: { ...reservation,
        ...(fact.reportedTask && !reservation.reportedTask ? { reportedTask: fact.reportedTask } : {}),
        observedRunning: reservation.observedRunning || fact.kind === 'running',
        resultUnknown: fact.kind === 'unknown' } } };
  }
  if (fact.kind === 'child_started') {
    if (fact.agentAlias && fact.agentId) {
      state = bindReportedAliases({ ...state, agentAliases: { ...state.agentAliases, [fact.agentAlias]: fact.agentId } });
    }
    const reservation = reservationsOf(state)[fact.reservationId];
    if (reservation && reservation.completionScope === 'call') return state;
    return bindSubagent(state, fact.agentId, fact.reservationId);
  }
  if (fact.kind === 'child_stopped') return releaseSubagent(state, fact.agentId);
  if (fact.kind === 'all_stopped') return { ...clearDelegations(state), unresolved: {} };
  return state;
}

module.exports = {
  inspectDelegation,
  applyDelegationFact,
  acceptedActionCount,
  activeDelegationCount,
  bindSubagent,
  clearDelegations,
  isActiveAgent,
  markReservationAsync,
  releaseReservation,
  releaseSubagent,
  reserveDelegation,
  reservationForAction
};
