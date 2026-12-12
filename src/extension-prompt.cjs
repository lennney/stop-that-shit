'use strict';

const { parseContractPrompt } = require('./contracts.cjs');
const { readState } = require('./state.cjs');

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

module.exports = { isControlInput, normalizeSkillPrompt };
