'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { handleControlEvent } = require('../src/controller.cjs');
const { readRuntime } = require('../src/runtime-audit.cjs');
const { readState } = require('../src/state.cjs');
const { handleCodexHook } = require('../src/adapters/codex-hooks.cjs');
const { handleClaudeHook } = require('../src/adapters/claude-hooks.cjs');
const { handleDshHook } = require('../src/adapters/dsh-hooks.cjs');
const { handleHermesHook } = require('../src/adapters/hermes-hooks.cjs');
const { handleOpenCodeTool } = require('../src/adapters/opencode-hooks.cjs');
const { handlePiTool } = require('../src/adapters/pi-hooks.cjs');
const { handleOmpTool } = require('../src/adapters/omp-hooks.cjs');

// Synthetic calls exercise the adapter and its response, not an installed host.
const sessionId = 'compatibility';
const context = { sessionId, cwd: '/repo' };
const pre = (name, input) => ({
  hook_event_name: 'PreToolUse', session_id: sessionId, cwd: context.cwd,
  tool_name: name, tool_input: input, tool_use_id: name
});
const call = (toolName, input) => ({ type: 'tool_call', toolName, input, toolCallId: toolName });
const adapters = {
  codex: (name, input, options) => handleCodexHook(pre(name, input), options),
  claude: (name, input, options) => handleClaudeHook(pre(name, input), options),
  opencode: (name, input, options) => handleOpenCodeTool(
    { sessionID: sessionId, callID: name, tool: name }, { args: input }, { directory: context.cwd }, options),
  dsh: (name, input, options) => handleDshHook('tools/pre-execute', {
    session: { id: sessionId }, exec: { name, arguments: input, callId: name }, cwd: context.cwd
  }, options),
  hermes: (name, input, options) => handleHermesHook({
    hook_event_name: 'pre_tool_call', session_id: sessionId, cwd: context.cwd,
    tool_name: name, tool_input: input, tool_call_id: name
  }, options),
  pi: (name, input, options) => handlePiTool(call(name, input), context, options),
  omp: (name, input, options) => handleOmpTool(call(name, input), context, options)
};

for (const [host, invoke] of Object.entries(adapters)) {
  test(`${host} preserves raw tool names, compatibility aliases and unknown actions in review`, t => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-tool-compat-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const options = { dataDir };
    handleControlEvent({ protocolVersion: 2, lifecycleVersion: 2, sessionId, kind: 'prompt.submit',
      prompt: '$stop-that-shit lock review agents=0 deps=deny' }, options);
    const fallback = ['codex', 'claude', 'opencode', 'dsh'].includes(host);
    const executionDenial = ['opencode', 'pi', 'omp'].includes(host);
    const nativeRead = { codex: 'Read', claude: 'Read', hermes: 'read_file' }[host] || 'read';
    const cases = [
      ['mcp__codex_app__wait_threads', {}, fallback ? 'read' : 'unknown'],
      ['collaborationspawn_agent', {}, fallback ? 'delegate' : 'unknown'],
      ['other_collaborationspawn_agent', {}, 'unknown'],
      ['exec_command', { command: 'npm install example' }, fallback ? 'write' : 'unknown',
        ['codex', 'hermes'].includes(host)],
      [nativeRead, { path: 'README.md' }, 'read']
    ];
    const replies = cases.map(([name, input]) => invoke(name, input, options));
    const { events } = readRuntime({ sessionId }, options);
    assert.equal(events.length, cases.length);
    for (const [i, [name, , mutability, dependencyIntent = false]] of cases.entries()) {
      const event = events.find(row => row.action.toolName === name);
      assert.ok(event, name);
      assert.equal(event.action.mutability, mutability, name);
      assert.equal(event.action.dependencyIntent, dependencyIntent, name);
      assert.equal(event.decision.hostEffect, 'unobserved');
      const reply = replies[i];
      if (mutability === 'read') {
        assert.equal(event.decision.policyOutcome, 'allow');
        assert.equal(event.decision.reasonCode, 'WITHIN_CONTRACT');
        assert.equal(event.decision.responseOutcome, 'none');
        assert.deepEqual(reply, executionDenial ? { kind: 'none' } : null);
        continue;
      }
      const reason = { delegate: 'AGENT_BUDGET_EXHAUSTED', write: 'MODE_FORBIDS_MUTATION',
        unknown: 'MUTABILITY_UNPROVEN' }[mutability];
      assert.equal(event.decision.reasonCode, reason, name);
      assert.equal(event.decision.policyOutcome, mutability === 'unknown' ? 'require_user_approval' : 'deny_and_explain');
      assert.equal(event.decision.responseOutcome, executionDenial ? 'execution_denial_returned' : 'permission_deny_returned');
      let message;
      if (host === 'codex' || host === 'claude') {
        assert.equal(reply.hookSpecificOutput.permissionDecision, 'deny');
        message = reply.hookSpecificOutput.permissionDecisionReason;
      } else if (host === 'hermes') {
        assert.equal(reply.action, 'block');
        message = reply.message;
      } else {
        assert.equal(reply.kind, 'deny');
        message = host === 'dsh' ? reply.reason : reply.message;
      }
      assert.ok(message.includes(reason) && message.includes(event.eventId), name);
    }
    assert.deepEqual(readState(sessionId, dataDir).delegation.reservations, {});
    handleControlEvent({ protocolVersion: 2, lifecycleVersion: 2, sessionId, kind: 'prompt.submit',
      prompt: '$stop-that-shit guard review' }, options);
    assert.deepEqual(invoke('custom_parser', {}, options), executionDenial ? { kind: 'none' } : null);
    const last = readRuntime({ sessionId }, options).events.at(-1);
    assert.equal(last.action.mutability, 'unknown');
    assert.equal(last.decision.policyOutcome, 'allow');
    assert.equal(last.decision.reasonCode, 'MUTABILITY_UNPROVEN');
  });
}
