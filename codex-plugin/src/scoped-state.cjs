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
      ...state, scope, parentContract: parent.contract, childContract: state.contract,
      delegation: scope.sharedDelegation ? parent.delegation : state.delegation,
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
  const state = stateStore.readState(event.sessionId, options.dataDir, scope);
  return view(scope, state, parent);
}

function update(event, options, callback) {
  const scope = resolve(event, options);
  if (!scope.available) throw new ScopedStateUnavailableError();
  return stateStore.withCoordinationLock(event.sessionId, options.dataDir, () => {
    // A shared reservation belongs to the session even when the caller has
    // narrower authority. Only its ledger changes in the root transaction.
    if (scope.sharedDelegation && event.kind !== 'prompt.submit') {
      const child = stateStore.readState(event.sessionId, options.dataDir, scope);
      return stateStore.updateSession(event.sessionId, options.dataDir, parent => {
        const current = view(scope, child, parent);
        if (current.storageError) throw new ScopedStateUnavailableError(current.storageError);
        current.directiveError ||= parent.directiveError;
        const result = callback(current);
        parent.delegation = current.delegation;
        return result;
      });
    }
    const parent = scope.child ? stateStore.readState(event.sessionId, options.dataDir) : null;
    if (parent?.storageError) throw new ScopedStateUnavailableError(parent.storageError);
    return stateStore.updateSession(event.sessionId, options.dataDir, state => {
      const current = view(scope, state, parent);
      if (scope.child && current.storageError) throw new ScopedStateUnavailableError(current.storageError);
      // Only a fresh root switch consumes this iterator. The coordination
      // lock keeps descendants from changing until the root commit finishes.
      if (!scope.child && event.kind === 'prompt.submit') {
        current.childStates = stateStore.childStates(event.sessionId, options.dataDir);
      }
      const result = callback(current);
      // The returned view keeps the effective contract. Only the raw target
      // state is serialized, never the parent's policy or scope metadata.
      for (const key of Object.keys(state)) {
        if (scope.sharedDelegation && key === 'delegation') continue;
        state[key] = key === 'contract' && scope.child ? current.childContract : current[key];
      }
      // New receipts can appear on the first identified delivery. Only the
      // root can record an attempted switch, including a refusal on v4.
      if (current.promptReceipts) state.promptReceipts = current.promptReceipts;
      if (!scope.child && current.switchReceipts) state.switchReceipts = current.switchReceipts;
      return result;
    }, { agentId: scope.agentId });
  });
}

module.exports = { ScopedStateUnavailableError, resolve, read, update, effectiveChildContract };
