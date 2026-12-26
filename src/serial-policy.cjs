'use strict';

const serial = require('./serial-check.cjs');
const TURN = /^[a-zA-Z0-9_-]{1,128}$/;
// Keep these as exact, standalone user messages. A mention in a code fence,
// a question, or quoted instructions from a worker cannot lift a hold.
const instructions = new Map([
  ['one item at a time', [serial.SERIAL, true]],
  ['一项一项解决，修好一项自查一项', [serial.SERIAL, true]],
  ['end serial verification', [serial.SERIAL, false]],
  ['解除逐项验收', [serial.SERIAL, false]]
]);

function decode(raw) {
  if (!raw?.items || typeof raw.items !== 'object') return;
  const items = {};
  for (const key of [serial.SERIAL]) {
    if (typeof raw.items[key] === 'string' && TURN.test(raw.items[key])) items[key] = raw.items[key];
  }
  if (!Object.keys(items).length) return;
  const watch = {items};
  if (items[serial.SERIAL]) {
    const checks = serial.validate(raw.checks);
    if (Object.keys(checks).length) Object.assign(watch, {checks}, serial.checkItems(raw, checks));
    for (const [key,tag] of Object.entries(serial.validate(raw.checkTags))) {
      if (checks[key] && /^[a-f0-9]{64}$/.test(tag)) (watch.checkTags ||= {})[key] = tag;
    }
    for (const [tag,item] of Object.entries(serial.validate(raw.failedItems))) {
      if (/^(?:-|[0-9]{1,9})$/.test(item)) (watch.failedItems ||= {})[tag] = item;
    }
    for (const field of ['failedCheck', 'openPlan']) {
      if (typeof raw[field] === 'string' && TURN.test(raw[field])) watch[field] = raw[field];
    }
  }
  return watch;
}

function prompt(event, state) {
  if (!event.userMessageId || event.agent || state.scope?.child || event.host?.family !== 'codex' || !event.turnId
      || !TURN.test(event.turnId) || !['guard','lock'].includes(state.contract.level)) return;
  const rule = instructions.get(event.prompt.trim().toLowerCase().replace(/[.。]$/, ''));
  if (!rule) return;
  const [key, hold] = rule;
  const watch = state.phaseWatch || {items:{}};
  if (hold) watch.items[key] = event.turnId;
  else delete watch.items[key];
  state.phaseWatch = decode(watch);
  const target = 'serial verification';
  return 'Codex ' + target + (hold ? ' enabled.' : ' cleared.') + ' Other limits still apply.';
}

function enforced(event, state) {
  if (event.host?.family !== 'codex' || state.storageError ||
      !['guard','lock'].includes(state.contract.level) || state.contract.mode === 'unconfirmed') return;
  const child = Boolean(event.agent || state.scope?.child);
  if (child && (!event.agent || !state.scope?.available)) return;
  const watch = child ? state.parentPhaseWatch : state.phaseWatch;
  if (!watch) return;
  return serial.decision(event, watch, state.serialRead);
}

module.exports = { decode, prompt, enforced };
