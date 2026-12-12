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
    const entry = pending.get(id) ?? { answers: [], current: null };
    if (result?.query) entry.answers.push(result.text);
    else {
      // Retain the notice when a later input supersedes the active policy.
      // A read-only query does not supersede that policy or its notice.
      if (entry.current?.notice) entry.answers.push(entry.current.notice);
      entry.current = result?.kind === 'context' ? result : null;
    }
    if (entry.answers.length || entry.current) pending.set(id, entry);
    else pending.delete(id);
  }
  function take(id) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    return [...entry.answers, entry.current?.text].filter(Boolean).join('\n');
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
