'use strict';

const { MODES, LEVELS } = require('../src/contracts.cjs');
const { MUTABILITIES, isDecisionReason } = require('../src/control-protocol.cjs');
const { LABELS } = require('../src/runtime-annotations.cjs');

function oneOf(value, values) {
  return values.includes(value) ? value : 'unrecorded';
}

function caseReport(event) {
  const { decision, contract, action, policyRevision } = event;
  const version = typeof policyRevision?.pluginVersion === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(policyRevision.pluginVersion)
    ? policyRevision.pluginVersion : 'unrecorded';
  const response = oneOf(decision.responseOutcome, ['none', 'context_returned', 'permission_deny_returned', 'execution_denial_returned']);
  const verdict = LABELS.has(event.label) ? event.label : 'unlabeled';
  return [
    '# STS case report draft', '',
    '## Sanitized task and environment', '',
    'Add the sanitized task, host, version and surface needed to reproduce it.', '',
    '## Recorded Guard decision', '',
    `- STS version: ${version}`,
    `- Action class: ${MUTABILITIES.has(action.mutability) ? action.mutability : 'unrecorded'}`,
    `- Task mode: ${contract.mode === 'unconfirmed' || MODES.has(contract.mode) ? contract.mode : 'unrecorded'}`,
    `- Guard level: ${LEVELS.has(contract.level) ? contract.level : 'unrecorded'}`,
    `- Reason: ${isDecisionReason(decision.reasonCode) ? decision.reasonCode : 'unrecorded'}`,
    `- Response: ${response}`,
    `- Manual label: ${verdict}`,
    '- Host effect in this record: unobserved', '',
    '## Expected result and actual task outcome', '',
    'Describe the action, what the Guard should have done and whether the task completed.', '',
    '## Nearest counterexample', '',
    'Change one fact so the opposite decision becomes correct. Include the check that proves the Good Case still completes.', '',
    '## Minimal reproduction', '',
    'Provide a small public or synthetic fixture and exact repeat steps.', '',
    '- [ ] I reviewed this draft and removed private and identifying details.'
  ].join('\n');
}

module.exports = { caseReport };
