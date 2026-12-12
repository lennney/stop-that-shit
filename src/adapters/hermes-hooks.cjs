'use strict';

const { PROTOCOL_VERSION } = require('../control-protocol.cjs');
const { handleControlEvent } = require('../controller.cjs');
const { readState } = require('../state.cjs');
const { parseContractPrompt } = require('../contracts.cjs');
const {
  analyzeHermesTool,
  countHermesDelegation
} = require('./hermes-tool-classifier.cjs');
const { optionalIdentifier } = require('./lifecycle-fields.cjs');

const EVENT_KIND = {
  pre_llm_call: 'prompt.submit',
  pre_tool_call: 'action.before',
  post_tool_call: 'action.after',
  subagent_start: 'subagent.start',
  subagent_stop: 'subagent.stop',
  on_session_end: 'session.end'
};

// Timeout and interruption can both be reported while a worker is alive.
const SETTLED_CHILD_STATUSES = new Set(['completed', 'failed', 'error']);

function delegationResult(id, result) {
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { return { id, lifecycle: 'unknown' }; }
  }
  if (result?.status === 'dispatched' && result.mode === 'background') {
    const action = { id, lifecycle: 'running' };
    if (Array.isArray(result.subagent_ids)) {
      action.agentAliases = result.subagent_ids.filter(alias => typeof alias === 'string' && alias);
    }
    return action;
  }
  const entries = result?.results;
  const joined = Array.isArray(entries) && entries.length
    && entries.every(entry => SETTLED_CHILD_STATUSES.has(entry?.status));
  return { id, lifecycle: joined ? 'joined' : 'unknown' };
}

function telegramPrompt(text, extra) {
  if (!['group', 'dm'].includes(extra.telegram_chat)) return null;
  const examples = extra.telegram_examples || [];
  if (extra.telegram_chat === 'dm' && !examples.length) return text;
  // Telegram offsets and JS string indices both count UTF-16 code units.
  // Leave separators in place so an example cannot create a new instruction.
  let prose = text;
  if (examples.length) {
    const units = text.split('');
    for (const [start, size] of examples) units.fill('\uFFFC', start, start + size);
    prose = units.join('');
  }
  // A shared chat can tighten an existing contract with ordinary prose.
  // Only a formal directive can widen it. Classify without prior authority
  // so an imperative like "Implement ..." cannot promote a review.
  const parsed = parseContractPrompt(prose);
  if (!parsed.directive) {
    return parsed.correction && ['review', 'answer', 'monitor'].includes(parsed.contract.mode) ? prose : null;
  }
  // Formatting may start in the task text, including the space after a colon.
  // Check the separator in the original message before trusting the head.
  if (examples.length) {
    const first = text.trimStart();
    const separator = /--|:(?=\s|$)|\n/.exec(first);
    const end = separator ? text.length - first.length + separator.index + separator[0].length : text.length;
    if (examples.some(([start]) => start < end)) return null;
  }
  return text;
}

function toControlEvent(input) {
  if (!input || typeof input !== 'object') return null;
  const kind = EVENT_KIND[input.hook_event_name];
  if (!kind) return null;

  const extra = input.extra && typeof input.extra === 'object' ? input.extra : {};
  const event = {
    protocolVersion: PROTOCOL_VERSION,
    lifecycleVersion: 2,
    kind,
    sessionId: String(input.session_id || extra.parent_session_id || ''),
    turnId: extra.turn_id || extra.parent_turn_id || input.turn_id || null,
    host: {
      family: 'hermes-agent',
      model: input.model || extra.model || null,
      permissionMode: null,
      agentId: null,
      agentType: null
    }
  };

  if (kind === 'prompt.submit') {
    event.prompt = String(extra.user_message || '');
    if (extra.platform === 'telegram') {
      event.prompt = telegramPrompt(event.prompt, extra);
      if (event.prompt === null) return null;
    }
    // Hermes supplies a fresh turn ID to the main CLI callback. A parent
    // fallback, delegated prompt or tool callback cannot identify that user.
    if (extra.platform === 'cli' && !extra.is_subagent && !extra.synthetic
        && !extra.parent_session_id && !extra.parent_turn_id && !extra.parent_subagent_id
        && typeof input.session_id === 'string' && input.session_id.trim()
        && typeof extra.user_message === 'string' && typeof extra.turn_id === 'string' && extra.turn_id.trim()) {
      event.userMessageId = extra.turn_id;
    }
  }

  if (kind === 'action.before') {
    const analysis = analyzeHermesTool(input.tool_name, input.tool_input, input.cwd);
    const actionId = optionalIdentifier(input.tool_call_id, extra.tool_call_id);
    if (analysis.mutability === 'delegate' && !actionId) return null;
    event.action = {
      id: actionId,
      name: String(input.tool_name || 'unknown'),
      input: input.tool_input,
      ...analysis,
      delegationCount: countHermesDelegation(input.tool_name, input.tool_input),
      cwd: input.cwd,
      unboundedDelegation: false
    };
  }

  if (kind === 'action.after') {
    if (input.tool_name !== 'delegate_task') return null;
    const actionId = optionalIdentifier(input.tool_call_id, extra.tool_call_id);
    if (!actionId) return null;
    event.action = delegationResult(actionId, extra.result);
  }

  if (kind === 'subagent.start' || kind === 'subagent.stop') {
    if (kind === 'subagent.stop' && !SETTLED_CHILD_STATUSES.has(extra.child_status)) return null;
    if (kind === 'subagent.start') {
      const alias = optionalIdentifier(extra.child_subagent_id, input.child_subagent_id);
      if (alias) event.agentAlias = alias;
    }
    const agentId = extra.child_session_id
      || input.child_session_id
      || extra.child_subagent_id
      || input.child_subagent_id
      || null;
    const normalizedAgentId = optionalIdentifier(agentId);
    if (normalizedAgentId) event.agentId = normalizedAgentId;
  }

  return event;
}

function directiveErrorText(error) {
  return `Stop That Shit directive rejected (${error.code}): ${error.message} `
    + 'The previous contract is unchanged. Tools are paused until you submit a corrected instruction.';
}

function fromControlResult(result, kind) {
  if (!result || result.kind === 'none') return null;
  if (result.kind === 'prompt-error') return { context: directiveErrorText(result.error) };
  if (result.kind === 'context') {
    if (['subagent.start', 'subagent.stop', 'session.end'].includes(kind)) return null;
    return { context: result.text };
  }
  if (result.kind === 'deny') return { action: 'block', message: result.message };
  return null;
}

function handleHermesHook(input, options = {}) {
  const event = toControlEvent(input);
  if (!event) return null;
  // pre_llm_call can add context but cannot reject a user turn. Keep invalid
  // input from executing through the existing pre_tool_call block response.
  if (event.kind === 'action.before') {
    const error = readState(event.sessionId, options.dataDir).directiveError;
    if (error) return { action: 'block', message: directiveErrorText(error) };
  }
  const result = handleControlEvent(event, options);
  const output = fromControlResult(result, event.kind);
  if (event.kind === 'prompt.submit' && result.kind !== 'prompt-error') {
    const error = readState(event.sessionId, options.dataDir).directiveError;
    if (error) return { context: directiveErrorText(error) + (output ? `\n${output.context}` : '') };
  }
  return output;
}

module.exports = {
  fromControlResult,
  handleHermesHook,
  toControlEvent
};
