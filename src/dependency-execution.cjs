'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { dataRoot, withCoordinationLock } = require('./state.cjs');
const scopedState = require('./scoped-state.cjs');
const { proposalStillAllowed } = require('./action-approval.cjs');
const { bindingForRecord, createHandoff, consumeHandoff, discardHandoff, handoffAvailable } = require('./dependency-handoff.cjs');
const { unchanged } = require('./dependency-manager.cjs');
const { buildRunnerCommand } = require('./runner-command.cjs');

function issuedHandoffAvailable(sessionId, record) {
  return handoffAvailable(record.handoff, bindingForRecord(sessionId, record));
}

// Called in the same scoped update as the approval check. A retry can reuse
// the original handoff but must never replace a missing or consumed one.
function issueOperation(sessionId, dataDir, record, action) {
  const reuse = record.status === 'issued';
  const ticket = reuse ? record.ticket : crypto.randomBytes(32).toString('hex');
  const command = buildRunnerCommand({
    executable: process.execPath, runnerPath: path.join(__dirname, 'dependency-runner.cjs'),
    sessionId, dataDir: dataRoot(dataDir), ticket, agentId: record.scopeAgentId
  });
  if (reuse) {
    if (!issuedHandoffAvailable(sessionId, record)) {
      throw new Error('The issued one-time handoff is unavailable; it cannot be recreated.');
    }
    record.issuedActionId = action.id;
    return { command, discard: null };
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
  const handoff = createHandoff(bindingForRecord(sessionId, { ...record, approvedAction, ticket }));
  Object.assign(record, { status: 'issued', handoff, approvedAction, issuedActionId: action.id, ticket });
  return { command, discard: () => discardHandoff(handoff) };
}

function verifyTarget(record) {
  const { requestedCwd, targetCwd, manager } = record;
  if (!requestedCwd || !targetCwd || fs.realpathSync(requestedCwd) !== targetCwd
      || fs.realpathSync(targetCwd) !== targetCwd || !fs.statSync(targetCwd).isDirectory()) {
    throw new Error('Approved directory changed');
  }
  if (!unchanged(manager.entry)
      || manager.kind === 'native' && (!manager.launchPath || fs.realpathSync(manager.launchPath) !== manager.entry.path)
      || manager.kind === 'node' && !unchanged(manager.executable)) {
    throw new Error('Approved package manager changed');
  }
}

// Claim is the irreversible boundary. Hold the same lock as a contract update
// until consumption succeeds. The caller receives only the launch arguments.
function claimOperation(sessionId, dataDir, ticket, agentId = '') {
  if (!sessionId || !dataDir || !/^[a-f0-9]{64}$/.test(ticket || '')) throw new Error('Invalid approval ticket');
  if (agentId && (typeof agentId !== 'string' || !agentId.trim() || Buffer.byteLength(agentId, 'utf8') > 4096)) {
    throw new Error('Invalid approval scope');
  }
  return withCoordinationLock(sessionId, dataDir, () => {
    const state = scopedState.read({ sessionId, agent: agentId ? { agentId } : null }, { dataDir });
    if (!state.scope.available) throw new Error('Child-scoped approval is unavailable');
    if (agentId && state.storageError) throw new Error('Approval policy state is unavailable');
    const record = state.actionApproval;
    if (state.storageError || record?.status !== 'issued' || record.ticket !== ticket
        || (agentId ? record.scopeAgentId !== agentId : record.scopeAgentId !== undefined)
        || !record.approvedAction) {
      throw new Error('Approval is unavailable or expired');
    }
    verifyTarget(record);
    if (!proposalStillAllowed(record, state.contract, state)) throw new Error('Approval is unavailable or expired');
    consumeHandoff(record.handoff, bindingForRecord(sessionId, record));
    return { cwd: record.targetCwd, manager: record.manager, args: record.argv.slice(1) };
  });
}

module.exports = { issueOperation, issuedHandoffAvailable, claimOperation };
