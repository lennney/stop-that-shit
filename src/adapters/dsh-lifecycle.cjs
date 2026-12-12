'use strict';

const { createHash } = require('node:crypto');
const { optionalIdentifier } = require('./lifecycle-fields.cjs');

// DSH reuses a child session across activations. Scope each residency to
// its direct creator too, including when the creator is itself a child.
function runKey(info) {
  const parts = [info?.parentSessionId, info?.id, info?.runId];
  if (parts.some(part => !optionalIdentifier(part))) return null;
  return 'dsh:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function dshLifecycle(ctx, rootSession) {
  // Only starts observed during a specific tool call can satisfy that call.
  // The ledger keeps the actual runs, including resumes without a caller.
  const calls = new WeakMap();
  const roots = new Map();

  function before(exec) {
    if (!['subagent', 'subagent_fork'].includes(exec.name) || !optionalIdentifier(exec.callId)) return;
    const pending = calls.get(exec.agent) || new Map();
    pending.set(exec.callId, new Map());
    calls.set(exec.agent, pending);
  }

  function start(info, report) {
    const key = runKey(info);
    if (!key || info.local !== true) return;
    const child = ctx.agents?.get(info.id);
    if (child?.session?.id !== info.id || child.session.header?.origin !== 'subagent'
        || child.session.header.parentSession !== info.parentSessionId) return;
    const root = rootSession(child);
    if (!root || root.id === info.id) return;
    // A duplicate delivered after restart must not satisfy a later launch.
    if (!report({ rootSessionId: root.id, runKey: key })?.newRun) return;
    roots.set(key, root.id);
    const pending = calls.get(ctx.agents.get(info.parentSessionId));
    if (pending?.size) {
      const name = ctx.subagents.namesOf(child).self;
      for (const starts of pending.values()) starts.set(key, { id: info.id, name, root: root.id });
    }
  }

  async function receipt(exec, result, root) {
    const pending = calls.get(exec.agent);
    const starts = pending?.get(exec.callId);
    if (!starts) return null;
    pending.delete(exec.callId);
    const value = result?.value;
    if (result?.isError !== false || (result.kind && result.kind !== 'accept')
        || value?.kind !== 'activation' || !optionalIdentifier(value.name)) return null;
    const matches = [...starts].filter(([, child]) => child.root === root.id && child.name === value.name);
    if (matches.length !== 1) return null;
    const [key, child] = matches[0];
    // An unknown single-segment name can be returned unchanged by DSH.
    if (child.id === value.name) return null;
    try {
      const resolved = await ctx.subagents.resolveName(exec.agent, value.name, exec.signal);
      return resolved === child.id ? key : null;
    } catch {
      return null;
    }
  }

  function end(info) {
    const key = runKey(info);
    if (!key || info.local !== true || info.stopReason !== 'completed') return null;
    const parent = ctx.agents?.get(info.parentSessionId);
    const rootId = roots.get(key) || (parent && rootSession(parent)?.id);
    roots.delete(key);
    return rootId ? { rootSessionId: rootId, runKey: key } : null;
  }

  return { before, start, receipt, end };
}

module.exports = { dshLifecycle };
