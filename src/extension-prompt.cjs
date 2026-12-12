'use strict';

const { randomUUID } = require('node:crypto');
const { parseContractPrompt } = require('./contracts.cjs');
const { readState } = require('./state.cjs');

// These hosts allocate a fresh input event or command context per native
// dispatch. Restoring session history does not dispatch those inputs again.
// Re-entering a callback with its original object retains the same receipt.
const submissions = new WeakMap();
function submissionId(dispatch) {
  if (!submissions.has(dispatch)) submissions.set(dispatch, randomUUID());
  return submissions.get(dispatch);
}

// before_agent_start accepts one message. Preserve each requested answer
// when several inputs arrive before that turn starts.
function promptContexts() {
  const pending = new Map();
  function save(id, result) {
    const entry = pending.get(id) ?? { replies: [], current: null };
    if (!result?.query) entry.current = result;
    if (result?.kind === 'context') entry.replies.push(result);
    if (entry.replies.length) pending.set(id, entry);
  }
  function take(id) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    // Keep earlier notices in place, but only show the latest active policy.
    return entry.replies.map(reply => reply.query || reply === entry.current ? reply.text : reply.notice)
      .filter(Boolean).join('\n') || undefined;
  }
  return { save, take };
}

function normalizeSkillPrompt(text) {
  return String(text || '').replace(/\/skill:stop-that-shit\b/gi, '$stop-that-shit');
}

// Pi and OMP defer any mention while busy. Only the idle prompt parser can
// decide whether the normalized text actually changes the contract.
function isControlInput(text, context = {}, options = {}) {
  const prompt = normalizeSkillPrompt(text);
  if (/\$stop-that-shit\b/i.test(prompt)) return true;
  const state = readState(String(context.sessionId || ''), options.dataDir);
  const parsed = parseContractPrompt(prompt, state.contract);
  return parsed.changed || parsed.correction;
}

module.exports = { isControlInput, normalizeSkillPrompt, submissionId, promptContexts };
