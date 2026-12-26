'use strict';

const PROTOCOL_VERSION = 2;
const EVENT_KINDS = new Set([
  'session.start',
  'prompt.submit',
  'action.before',
  'action.after',
  'subagent.start',
  'subagent.stop',
  'session.end'
]);
const MUTABILITIES = new Set(['read', 'write', 'delegate', 'control', 'unknown']);
// The live decision can mention private paths or a command. History uses
// only these descriptions, derived from the code retained in the log.
const DECISION_REASONS = Object.freeze({
  ROUTER_DESKTOP_SCOPE: 'The current desktop task forbids this action.',
  ROUTER_WRITER_LEASE_REQUIRED: 'The registered worker lacks a matching active lease.',
  SESSION_STATE_UNAVAILABLE: 'The Guard could not confirm or save the session state.',
  APPROVED_LAUNCHER_UNAVAILABLE: 'The Guard could not verify the launcher for the approved operation.',
  APPROVAL_QUESTION_INVALID: 'The approval question could not be matched to a pending operation.',
  STS_LOCK_DAMAGED: 'The session lock was damaged.',
  RECOVERY_READ_ONLY: 'The Guard allowed a read during recovery.',
  STATE_DAMAGED: 'The saved contract was damaged and recovery allowed only reads.',
  CONTROL_INACTIVE: 'The session had no active enforcing contract.',
  INVALID_DIRECTIVE: 'The active directive needed correction before delegation.',
  LIFECYCLE_PROTOCOL_REQUIRED: 'The host could not establish whether the action respects the agent limit.',
  MODE_FORBIDS_MUTATION: 'The task mode allowed only read-only work.',
  MUTABILITY_UNPROVEN: 'The Guard could not confirm that the action was read-only.',
  HASH_NOT_AUTHORIZED: 'The contract did not authorize hashing.',
  HYPOTHETICAL_UNREACHABLE: 'The proposed hardening had no supported reachable input.',
  WRITE_PATH_UNPROVEN: 'The Guard could not confirm that all targets were within the allowed files.',
  PATH_OUTSIDE_CONTRACT: 'At least one target was outside the allowed files.',
  DEPENDENCY_NOT_AUTHORIZED: 'The contract did not authorize the dependency change.',
  UNBOUNDED_DELEGATION: 'The number of delegated tasks had no proven bound.',
  DUPLICATE_ACTION_ID: 'The host reused an accepted action identifier.',
  DELEGATION_STATE_UNPROVEN: 'Earlier delegated work had no confirmed bound.',
  DELEGATION_LIFECYCLE_UNPROVEN: 'The host could restart a worker without identifying its completion.',
  AGENT_BUDGET_EXHAUSTED: 'The requested work would exceed the remaining agent capacity.',
  UNAPPROVED_SCOPE_EXPANSION: 'The proposed expansion lacked authorization.',
  WITHIN_CONTRACT: 'The action was within the active contract.'
});
const REASONS = Object.freeze(Object.fromEntries(Object.keys(DECISION_REASONS).map(code => [code, code])));

function isDecisionReason(value) {
  return typeof value === 'string' && Object.hasOwn(REASONS, value);
}

const SHELL_ANALYSIS_REASONS = Object.freeze({
  shell_syntax_unproven: 'This shell syntax cannot be confirmed as a static read.',
  shell_command_unproven: 'This program is not a supported read-only command.',
  shell_execution_option: 'This ripgrep option can execute another program.',
  option_value_missing: 'A required command option value is missing.',
  git_arguments_unproven: 'This Git subcommand or argument form is not supported as a read.',
  native_quotes_unproven: 'Native argument passing can reinterpret these embedded quotes.',
  native_empty_arguments: 'Dropping empty native arguments exposes a different operation.',
  shell_redirection: 'This command redirects output and may write a file.',
  git_output_file: 'This Git command requests an output file.'
});

function isShellAnalysisReason(value) {
  return typeof value === 'string' && Object.hasOwn(SHELL_ANALYSIS_REASONS, value);
}

function supportsLifecycleFacts(event) {
  // The adapter must declare its own lifecycle semantics. Older adapters import
  // PROTOCOL_VERSION from the runtime, so that number alone cannot identify them.
  return event.protocolVersion === PROTOCOL_VERSION && event.lifecycleVersion === 2;
}

function nonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`ControlEvent field ${field} must be a non-empty string.`);
  }
}

function assertControlEvent(event) {
  if (!event || typeof event !== 'object') {
    throw new TypeError('ControlEvent must be an object.');
  }
  if (![1, PROTOCOL_VERSION].includes(event.protocolVersion)) {
    throw new TypeError(`Unsupported ControlEvent protocolVersion: ${event.protocolVersion}.`);
  }
  if (!EVENT_KINDS.has(event.kind)) {
    throw new TypeError(`Unsupported ControlEvent kind: ${event.kind}.`);
  }
  nonEmptyString(event.sessionId, 'sessionId');

  if (event.runKey !== undefined) {
    nonEmptyString(event.runKey, 'runKey');
    if (!['subagent.start', 'subagent.stop'].includes(event.kind)
        && !(event.kind === 'action.after' && event.action?.lifecycle === 'running')) {
      throw new TypeError('ControlEvent runKey requires an observed start, stop or launch.');
    }
  }

  if (event.agent !== undefined && event.agent !== null) {
    if (!event.agent || typeof event.agent !== 'object' || Array.isArray(event.agent)) {
      throw new TypeError('ControlEvent agent must be an object when provided.');
    }
    nonEmptyString(event.agent.agentId, 'agent.agentId');
    if (event.agent.agentType !== undefined && event.agent.agentType !== null
        && typeof event.agent.agentType !== 'string') {
      throw new TypeError('ControlEvent agent.agentType must be a string when provided.');
    }
  }

  if (event.kind === 'prompt.submit' && typeof event.prompt !== 'string') {
    throw new TypeError('ControlEvent prompt.submit requires a string prompt.');
  }
  if (event.userTurnKey !== undefined && (event.kind !== 'prompt.submit'
      || typeof event.userTurnKey !== 'string' || !/^[0-9a-f]{64}$/.test(event.userTurnKey))) {
    throw new TypeError('ControlEvent userTurnKey requires a prompt turn digest.');
  }
  if (event.kind === 'action.before') {
    if (!event.action || typeof event.action !== 'object') {
      throw new TypeError(`ControlEvent ${event.kind} requires an action object.`);
    }
    nonEmptyString(event.action.name, 'action.name');
    if (!MUTABILITIES.has(event.action.mutability)) {
      throw new TypeError(`Unsupported action mutability: ${event.action.mutability}.`);
    }
    if (event.action.analysisReason !== undefined && !isShellAnalysisReason(event.action.analysisReason)) {
      throw new TypeError('Unsupported action analysis reason.');
    }
    if (event.action.delegationTargetId !== undefined) {
      nonEmptyString(event.action.delegationTargetId, 'action.delegationTargetId');
    }
    if (event.action.mutability === 'delegate' || event.action.delegationLifecycleUnproven) nonEmptyString(event.action.id, 'action.id');
    if (
      event.action.delegationCount !== undefined
      && (!Number.isSafeInteger(event.action.delegationCount) || event.action.delegationCount < 0)
    ) {
      throw new TypeError('ControlEvent action.delegationCount must be a non-negative integer.');
    }
    if (event.action.asyncLaunched !== undefined && typeof event.action.asyncLaunched !== 'boolean') {
      throw new TypeError('ControlEvent action.asyncLaunched must be a boolean when provided.');
    }
  }
  if (event.kind === 'action.after') {
    if (!event.action || typeof event.action !== 'object') {
      throw new TypeError(`ControlEvent ${event.kind} requires an action object.`);
    }
    nonEmptyString(event.action.id, 'action.id');
    if (event.action.agentId !== undefined && event.action.agentId !== null) {
      nonEmptyString(event.action.agentId, 'action.agentId');
    }
    for (const field of ['agentAliases', 'endedAgentIds']) {
      if (event.action[field] !== undefined) {
        if (!Array.isArray(event.action[field])) throw new TypeError(`action.${field} must be an array.`);
        for (const id of event.action[field]) nonEmptyString(id, `action.${field}`);
      }
    }
    if (event.action.lifecycle !== undefined && !['running', 'joined', 'not_started', 'unknown'].includes(event.action.lifecycle)) {
      throw new TypeError('Unsupported action.lifecycle fact.');
    }
    if (event.action.completed !== undefined && typeof event.action.completed !== 'boolean') {
      throw new TypeError('ControlEvent action.completed must be a boolean when provided.');
    }
    if (event.action.asyncLaunched !== undefined && typeof event.action.asyncLaunched !== 'boolean') {
      throw new TypeError('ControlEvent action.asyncLaunched must be a boolean when provided.');
    }
  }
  if (event.kind === 'subagent.start' || event.kind === 'subagent.stop') {
    for (const field of ['agentId', 'agentAlias', 'reservationId']) {
      if (event[field] !== undefined && event[field] !== null) nonEmptyString(event[field], field);
    }
  }

  if (event.allDelegationsStopped !== undefined && typeof event.allDelegationsStopped !== 'boolean') throw new TypeError('allDelegationsStopped must be boolean.');
  if (event.sourceSessionId !== undefined) nonEmptyString(event.sourceSessionId, 'sourceSessionId');
  if (event.action && event.action.completionScope !== undefined && !['call', 'children'].includes(event.action.completionScope)) {
    throw new TypeError('Unsupported action.completionScope.');
  }
  return event;
}

module.exports = {
  DECISION_REASONS,
  REASONS,
  isDecisionReason,
  SHELL_ANALYSIS_REASONS,
  isShellAnalysisReason,
  EVENT_KINDS,
  MUTABILITIES,
  PROTOCOL_VERSION,
  supportsLifecycleFacts,
  assertControlEvent
};
