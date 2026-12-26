'use strict';

const path = require('node:path');
const stateStore = require('./state.cjs');
const contracts = require('./contracts.cjs');

const unavailable = Object.freeze({ code: 'CHILD_SCOPE_UNAVAILABLE', message: 'Child-scoped policy state is unavailable.' });

class ScopedStateUnavailableError extends Error {
  constructor(storageError = unavailable) {
    super(storageError.message);
    this.name = 'ScopedStateUnavailableError';
    this.code = storageError.code;
  }
}

function agentIdFor(event) {
  const value = event && event.agent && event.agent.agentId;
  return typeof value === 'string' && value.trim() && Buffer.byteLength(value, 'utf8') <= 4096 ? value : null;
}

function scopedCapability(sessionId, agentId, dataDir) {
  if (typeof stateStore.childStatePath !== 'function' || typeof contracts.narrowContract !== 'function') return null;
  try {
    const childPath = stateStore.childStatePath(sessionId, agentId, dataDir);
    const parentPath = stateStore.statePath(sessionId, dataDir);
    return typeof childPath === 'string' && typeof parentPath === 'string'
      && path.relative(childPath, parentPath) !== '' ? childPath : null;
  } catch { return null; }
}

function resolve(event, options = {}) {
  if (!event || event.agent === undefined || event.agent === null) return { child: false, available: true, agentId: null };
  const agentId = agentIdFor(event);
  if (!agentId) return { child: true, available: false, agentId: null };
  const childPath = scopedCapability(event.sessionId, agentId, options.dataDir);
  return { child: true, available: Boolean(childPath), agentId, childPath,
    sharedDelegation: event.agent.delegationScope === 'session' };
}

function effectiveChildContract(parentContract, childContract) {
  const effective = contracts.narrowContract(parentContract, childContract);
  // An unbounded parent can leave the child's own array in the intersection.
  // Changes to the effective view must never edit the stored file boundary.
  if (Array.isArray(effective.allowedPaths)) effective.allowedPaths = [...effective.allowedPaths];
  return effective;
}

function currentTask(view) {
  // A child record holds its own policy. Only the effective contract can
  // determine whether a saved proposal or permit still belongs to this task.
  if (view.actionApproval && view.actionApproval.taskId !== view.contract.taskId) {
    view.expiredApprovalEventId = view.actionApproval.eventId;
    view.actionApproval = null;
  }
  return view;
}

function view(scope, state, parent) {
  if (!scope.child) return currentTask({ ...state, scope });
  const storageError = parent.storageError || state.storageError;
  if (storageError) return { ...state, scope, storageError };
  try {
    return currentTask({
      ...state, scope, parentPhaseWatch: parent.phaseWatch, parentContract: parent.contract, childContract: state.contract,
      delegation: stateStore.childDelegation(parent, state, scope),
      contract: effectiveChildContract(parent.contract, state.contract)
    });
  } catch {
    return { ...state, scope, storageError: unavailable };
  }
}

function read(event, options = {}) {
  const scope = resolve(event, options);
  if (!scope.available) return { scope, storageError: unavailable };
  const parent = scope.child ? stateStore.readState(event.sessionId, options.dataDir) : null;
  const state = stateStore.readLocalState(event.sessionId, options.dataDir, scope);
  return view(scope, state, parent);
}

function updateDelegation(event, options, callback) {
  return update(event, options, callback, true);
}

function update(event, options, callback, delegationOnly = false) {
  const scope = resolve(event, options);
  if (!scope.available) throw new ScopedStateUnavailableError();
  return stateStore.withCoordinationLock(event.sessionId, options.dataDir, () => {
    const parent = scope.child ? stateStore.readState(event.sessionId, options.dataDir) : null;
    if (parent?.storageError) throw new ScopedStateUnavailableError(parent.storageError);
    // Root-owned reservations either share the session's capacity or use
    // the caller's independent partition. Neither path writes child policy.
    if (delegationOnly && (scope.sharedDelegation || parent?.delegationByAgent)) {
      const child = stateStore.readLocalState(event.sessionId, options.dataDir, scope);
      return stateStore.updateSession(event.sessionId, options.dataDir, root => {
        const current = view(scope, child, root);
        if (current.storageError) throw new ScopedStateUnavailableError(current.storageError);
        if (scope.sharedDelegation) current.directiveError ||= root.directiveError;
        const result = callback(current);
        if (scope.sharedDelegation) root.delegation = current.delegation;
        else {
          const key = stateStore.sessionKey(scope.agentId);
          if (stateStore.hasDelegationHistory(current.delegation)) root.delegationByAgent[key] = current.delegation;
          else delete root.delegationByAgent[key];
          root.delegationPartitionCount = Object.keys(root.delegationByAgent).length;
        }
        return result;
      });
    }
    return stateStore.updateSession(event.sessionId, options.dataDir, state => {
      const current = view(scope, state, parent);
      if (scope.child && current.storageError) throw new ScopedStateUnavailableError(current.storageError);
      // Before migration the root has no reliable index. Only a fresh root
      // switch consumes the iterator, while the coordination lock is held.
      if (!scope.child && !state.delegationByAgent && event.kind === 'prompt.submit') {
        current.legacyChildDelegations = stateStore.legacyChildDelegations(event.sessionId, options.dataDir);
      }
      const result = callback(current);
      // The returned view keeps the effective contract. Only the raw target
      // state is serialized, never the parent's policy or scope metadata.
      for (const key of Object.keys(state)) {
        if ((scope.sharedDelegation || parent?.delegationByAgent) && key === 'delegation') continue;
        state[key] = key === 'contract' && scope.child ? current.childContract : current[key];
      }
      // New receipts can appear on the first identified delivery. Only the
      // root can record an attempted switch, including a refusal on v4.
      if (!scope.child && current.phaseWatch) state.phaseWatch = current.phaseWatch;
      if (current.serialRead) state.serialRead = current.serialRead;
      if (current.promptReceipts) state.promptReceipts = current.promptReceipts;
      if (current.promptTurnKey) state.promptTurnKey = current.promptTurnKey;
      if (!scope.child && current.switchReceipts) state.switchReceipts = current.switchReceipts;
      if (!scope.child && !state.delegationByAgent && current.delegationByAgent) {
        state.delegationByAgent = current.delegationByAgent;
        state.delegationPartitionCount = Object.keys(current.delegationByAgent).length;
      }
      return result;
    }, { agentId: scope.agentId });
  });
}

module.exports = { ScopedStateUnavailableError, resolve, read, update, updateDelegation, effectiveChildContract };
