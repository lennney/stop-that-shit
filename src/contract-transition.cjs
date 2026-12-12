'use strict';

const { MODES, LEVELS, HASH_POLICIES, SCOPE_POLICIES, isTaskId } = require('./contracts.cjs');

const modes = new Set(['unconfirmed', ...MODES]);
const hosts = new Set(['codex', 'claude-code', 'deepseek-harness', 'opencode', 'pi', 'omp', 'hermes-agent', 'other']);
const sources = new Set(['default', 'directive', 'natural-explicit', 'explicit-stop', 'host', 'recovery', 'other']);
const count = value => Number.isSafeInteger(value) && value >= 0;
const changeValues = new Map([
  ['mode', value => modes.has(value)], ['level', value => LEVELS.has(value)],
  ['agents', count], ['deps', value => SCOPE_POLICIES.has(value)],
  ['hash', value => HASH_POLICIES.has(value)], ['files', value => value === 'unbounded' || count(value)]
]);

function hostFamily(event) {
  return hosts.has(event.host?.family) ? event.host.family : 'other';
}

function rules(paths) {
  return Array.isArray(paths) ? [...new Set(paths)].sort() : null;
}

// Build the metadata inside the update, append it only after a successful
// save. A reset can change identity while every visible setting stays equal.
function contractTransition(previous, current, options = {}) {
  const newTask = previous.taskId !== current.taskId;
  if (previous.taskId !== undefined && !isTaskId(previous.taskId)
      || newTask && !isTaskId(current.taskId)) throw new TypeError('Invalid task transition');
  const changes = {};
  const fields = { mode: 'mode', level: 'level', agentBudget: 'agents', hashPolicy: 'hash', dependencyPolicy: 'deps' };
  for (const [field, key] of Object.entries(fields)) {
    if (previous[field] !== current[field]) changes[key] = { from: previous[field], to: current[field] };
  }
  const before = rules(previous.allowedPaths);
  const after = rules(current.allowedPaths);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    changes.files = { from: before?.length ?? 'unbounded', to: after?.length ?? 'unbounded' };
  }
  if (!newTask && !Object.keys(changes).length) return null;
  return {
    occurredAt: (options.now ? options.now() : new Date()).toISOString(),
    previousMode: previous.mode, nextMode: current.mode,
    source: sources.has(current.source) ? current.source : 'other', changes, newTask
  };
}

function readChanges(row) {
  if (row.schemaVersion === 1) return { mode: { from: row.previousMode, to: row.nextMode } };
  if (typeof row.newTask !== 'boolean' || !row.changes
      || typeof row.changes !== 'object' || Array.isArray(row.changes)) return null;
  const changes = {};
  for (const [key, delta] of Object.entries(row.changes)) {
    const valid = changeValues.get(key);
    if (!valid || !delta || !valid(delta.from) || !valid(delta.to)) return null;
    changes[key] = { from: delta.from, to: delta.to };
  }
  if (changes.mode ? changes.mode.from !== row.previousMode || changes.mode.to !== row.nextMode
    : row.previousMode !== row.nextMode) return null;
  return changes;
}

function readTransition(row) {
  if (![1, 2].includes(row?.schemaVersion) || row.eventKind !== 'prompt.submit'
      || typeof row.occurredAt !== 'string'
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(row.occurredAt)
      || !Number.isFinite(Date.parse(row.occurredAt))
      || !modes.has(row.previousMode) || !modes.has(row.nextMode)
      || !hosts.has(row.hostFamily) || !sources.has(row.source)
      || row.agentKey !== undefined && (typeof row.agentKey !== 'string' || !/^[0-9a-f]{24}$/.test(row.agentKey))) return null;
  const changes = readChanges(row);
  if (!changes) return null;
  return {
    kind: 'contract', occurredAt: row.occurredAt, hostFamily: row.hostFamily, source: row.source,
    ...(row.agentKey ? { agentKey: row.agentKey } : {}),
    changes, newTask: row.schemaVersion === 2 && row.newTask
  };
}

module.exports = { contractTransition, hostFamily, readTransition };
