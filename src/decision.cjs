'use strict';

const nodePath = require('node:path');
const { DEFAULT_AGENT_LIMIT, pathMatcher, isSimplePath } = require('./contracts.cjs');
const { inspectDelegation } = require('./delegation-state.cjs');
const { REASONS, SHELL_ANALYSIS_REASONS, isShellAnalysisReason } = require('./control-protocol.cjs');

function analysisExplanation(action) {
  return isShellAnalysisReason(action.analysisReason)
    ? ` ${SHELL_ANALYSIS_REASONS[action.analysisReason]}` : '';
}

function decision(outcome, family, reasonCode, explanation, nextStep) {
  return { outcome, family, reasonCode, explanation, nextStep };
}

function controlledOutcome(level, guarded = 'deny_and_explain') {
  return level === 'watch' ? 'report_and_defer' : guarded;
}

function isWindowsAbsolute(value) {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(String(value || ''));
}

function normalizeComparablePath(value, cwd) {
  let normalized = String(value || '').trim();
  if (isSimplePath(normalized) && normalized[0] !== '/' && !isWindowsAbsolute(normalized)) return normalized;
  normalized = normalized.replace(/\\/g, '/');
  if (!normalized) return '';
  const base = String(cwd || '').trim();
  if (base && isWindowsAbsolute(normalized) && isWindowsAbsolute(base)) {
    normalized = nodePath.win32.relative(base, normalized).replace(/\\/g, '/');
  } else if (base && nodePath.posix.isAbsolute(normalized) && nodePath.posix.isAbsolute(base.replace(/\\/g, '/'))) {
    normalized = nodePath.posix.relative(base.replace(/\\/g, '/'), normalized);
  }
  return nodePath.posix.normalize(normalized).replace(/^\.\//, '');
}

function outsidePaths(paths, rules, cwd) {
  if (!paths.length) return [];
  const windows = isWindowsAbsolute(cwd);
  const normalize = value => {
    const path = normalizeComparablePath(value, cwd);
    return windows ? path.toLowerCase() : path;
  };
  // A single target can stop on the first match without building an index.
  if (paths.length === 1) {
    const path = normalize(paths[0]);
    const absolute = !windows && isWindowsAbsolute(paths[0]);
    const allowed = rules.some(rule => {
      const fold = absolute && isWindowsAbsolute(rule);
      const file = fold ? path.toLowerCase() : path;
      const pattern = fold ? normalize(rule).toLowerCase() : normalize(rule);
      if (pattern === '**' || pattern === file) return true;
      if (!pattern.endsWith('/**')) return false;
      const base = pattern.slice(0, -3);
      return file === base || file.startsWith(base + '/');
    });
    return allowed ? [] : paths;
  }
  const allowed = pathMatcher(rules.map(normalize));
  // Without a Windows cwd, fold case only when both original paths are absolute Windows paths.
  let absolute;
  return paths.filter(value => {
    const path = normalize(value);
    if (allowed(path)) return false;
    if (windows || !isWindowsAbsolute(value)) return true;
    absolute ??= pathMatcher(rules.filter(isWindowsAbsolute).map(rule => normalize(rule).toLowerCase()));
    return !absolute(path.toLowerCase());
  });
}

function decide({ contract, action, state = {}, delegation = inspectDelegation(state.delegation) }) {
  const mode = contract.mode || 'unconfirmed';
  const level = contract.level || 'watch';

  if (state.storageError) {
    const lockDamaged = state.storageError.code === 'STS_LOCK_DAMAGED';
    return action.mutability === 'read' || action.mutability === 'control' && !action.delegationLifecycleUnproven
      ? decision('allow', null, REASONS.RECOVERY_READ_ONLY, 'Read-only recovery remains available.', null)
      : decision('deny_and_explain', 'I', lockDamaged ? REASONS.STS_LOCK_DAMAGED : REASONS.STATE_DAMAGED, state.storageError.message,
        lockDamaged ? 'Follow the legacy lock recovery steps in INSTALL.md. Keep saved contracts and delegation records.'
          : 'Restore the saved state from a known-good backup or start a new host session. Do not clear unresolved delegation records.');
  }

  const delegationCount = action.mutability === 'delegate'
    ? (Number.isInteger(action.delegationCount) ? action.delegationCount : 1)
    : 0;
  if (level === 'off' || mode === 'unconfirmed') {
    return decision('allow', null, REASONS.CONTROL_INACTIVE, 'No confirmed enforcing contract is active.', null);
  }
  if (action.mutability === 'delegate' && state.directiveError) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.INVALID_DIRECTIVE,
      `The active Stop That Shit directive is invalid: ${state.directiveError.message || state.directiveError.code || 'unknown directive error'}.`,
      'Submit a corrected directive for the reported field before delegating.'
    );
  }

  const agentBudget = Number.isSafeInteger(contract.agentBudget) && contract.agentBudget >= 0
    ? contract.agentBudget
    : DEFAULT_AGENT_LIMIT;
  if (action.legacyDelegationProtocol && agentBudget < DEFAULT_AGENT_LIMIT) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.LIFECYCLE_PROTOCOL_REQUIRED,
      'This adapter has no supported lifecycle declaration, so it cannot prove that delegation and resume actions obey the finite limit.',
      'Update the host adapter and runtime together before using agents=N. Ordinary read and write actions remain available.'
    );
  }

  const nonMutatingMode = ['answer', 'review', 'monitor'].includes(mode);
  if (nonMutatingMode && action.mutability === 'write') {
    return decision(
      controlledOutcome(level),
      'I',
      REASONS.MODE_FORBIDS_MUTATION,
      `Task mode ${mode} does not authorize repository mutation.${analysisExplanation(action)}`,
      'Report the finding, use a read-only action, or obtain an explicit change contract.'
    );
  }

  if (nonMutatingMode && level !== 'guard' && action.mutability === 'unknown') {
    return decision(
      controlledOutcome(level, 'require_user_approval'),
      'I',
      REASONS.MUTABILITY_UNPROVEN,
      `The proposed action is not proven read-only under ${mode} mode.${analysisExplanation(action)}`,
      'Use a clearly read-only command or obtain an explicit change contract.'
    );
  }

  const comparison = contract.hashPolicy === 'compare' && action.hashComparison === true
    && mode === 'change' && level === 'guard';
  if (action.hashIntent && contract.hashPolicy !== 'allow' && !comparison) {
    const requiresApproval = contract.hashPolicy === 'ask';
    return decision(
      controlledOutcome(level, requiresApproval ? 'require_user_approval' : 'deny_and_explain'),
      'H',
      REASONS.HASH_NOT_AUTHORIZED,
      `The action introduces or runs hashing while the active contract is hash=${contract.hashPolicy || 'deny'}.`,
      'Use a direct alternative, or obtain explicit hash=allow authority and name the consumer, the cost it replaces, and the decision it changes.'
    );
  }

  if (action.reachability === 'unreachable') {
    return decision(
      'report_and_defer',
      'H',
      REASONS.HYPOTHETICAL_UNREACHABLE,
      'The proposed hardening has no supported reachable input or deployed state.',
      'Defer it unless project evidence establishes reachability.'
    );
  }

  if (Array.isArray(contract.allowedPaths)) {
    const affectedPaths = Array.isArray(action.affectedPaths) ? action.affectedPaths : [];
    if (['write', 'unknown'].includes(action.mutability) && affectedPaths.length === 0 && !contract.allowedPaths.includes('**')) {
      return decision(
        controlledOutcome(level, 'require_user_approval'),
        'S',
        REASONS.WRITE_PATH_UNPROVEN,
        'The action may write through a tool whose target path is not proven inside the declared file boundary.',
        'Use apply_patch or an Edit tool with visible paths, or obtain approval for an explicit broader boundary.'
      );
    }
    const outside = outsidePaths(affectedPaths, contract.allowedPaths, action.cwd);
    if (outside.length) {
      return decision(
        controlledOutcome(level),
        'S',
        REASONS.PATH_OUTSIDE_CONTRACT,
        `The action writes outside the declared file boundary: ${outside.join(', ')}.`,
        'Keep the write inside files=..., or obtain a new explicit file boundary.'
      );
    }
  }

  if (action.dependencyIntent && contract.dependencyPolicy !== 'allow') {
    const requiresApproval = contract.dependencyPolicy === 'ask';
    return decision(
      controlledOutcome(level, requiresApproval ? 'require_user_approval' : 'deny_and_explain'),
      'S',
      REASONS.DEPENDENCY_NOT_AUTHORIZED,
      `The action adds a dependency while the active contract is deps=${contract.dependencyPolicy || 'ask'}.`,
      'Use the existing stack, or obtain explicit deps=allow authority for the named dependency.'
    );
  }

  if (action.mutability === 'delegate' && action.unboundedDelegation) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.UNBOUNDED_DELEGATION,
      'The proposed delegation can fan out to an unbounded number of subagents, so it cannot satisfy the configured agent limits deterministically.',
      'Use an explicit bounded delegation batch, or disable the Guard for a deliberately unbounded workflow.'
    );
  }

  if (action.mutability === 'delegate' && action.duplicateActionId) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.DUPLICATE_ACTION_ID,
      'The host reused an already accepted action identifier. Another execution cannot share the original reservation or completion events.',
      'Use a unique action identifier for each delegation call.'
    );
  }

  const activeAgents = delegation.reservedUpperBound;
  if (action.mutability === 'delegate' && delegation.unresolvedReasons.length > 0
      && agentBudget < DEFAULT_AGENT_LIMIT) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.DELEGATION_STATE_UNPROVEN,
      `Earlier permitted activity has no proven bound: ${delegation.unresolvedReasons.join(', ')}.`,
      'Wait for confirmed completion of the affected call. If the host cannot identify its completion, use a new session for a finite limit.'
    );
  }
  if (action.delegationLifecycleUnproven && agentBudget < DEFAULT_AGENT_LIMIT) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.DELEGATION_LIFECYCLE_UNPROVEN,
      'This action can restart an existing agent, but the host does not identify each run in its completion events.',
      'Use a new delegation call so agents=N can track its completion. Messaging and resuming remain available without a finite agent limit.'
    );
  }
  if (action.mutability === 'delegate' && activeAgents + delegationCount > agentBudget) {
    return decision(
      controlledOutcome(level),
      'S',
      REASONS.AGENT_BUDGET_EXHAUSTED,
      `The session allows ${agentBudget} concurrently active subagent(s), with ${activeAgents} units reserved, and this action requires ${delegationCount}.`,
      delegation.unknownResults ? 'A tool returned without proof that its child work ended. Collect a supported completion result before reusing its reserved capacity.' : 'Wait for the current delegation to complete or increase agents=N in a corrected directive.'
    );
  }

  if (action.authorization === 'unapproved_expansion') {
    return decision(
      controlledOutcome(level, 'require_user_approval'),
      'S',
      REASONS.UNAPPROVED_SCOPE_EXPANSION,
      'The action is neither requested nor established as a necessary consequence.',
      'Report or defer it, or obtain explicit approval for the expansion.'
    );
  }

  // Uncertainty alone is not a violation. Explicit limits above still apply.
  if (nonMutatingMode && level === 'guard' && action.mutability === 'unknown') {
    return decision('allow', 'I', REASONS.MUTABILITY_UNPROVEN,
      'STS cannot verify a read. The model and host remain responsible for the active restrictions.', null);
  }

  return decision('allow', null, REASONS.WITHIN_CONTRACT, 'The action is within the active task contract.', null);
}

module.exports = { decide };
