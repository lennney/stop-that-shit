'use strict';

const {
  handlePiPrompt,
  handlePiTool,
  handlePiToolAfter,
  handlePiSessionEnd,
  isPiControlInput
} = require('./pi-hooks.cjs');
const { submissionId, promptContexts } = require('../extension-prompt.cjs');

const MAX_PENDING_TOOL_CONTEXTS = 1024;

function registerPiExtension(pi, options = {}) {
  const pendingPromptContext = promptContexts();
  const pendingToolContext = new Map();

  function sessionContext(ctx) {
    return {
      sessionId: ctx.sessionManager.getSessionId(),
      cwd: ctx.cwd,
      mode: ctx.mode,
      hasUI: ctx.hasUI,
      model: ctx.model
    };
  }

  function notify(ctx, message, level = 'warning') {
    if (ctx && ctx.hasUI && ctx.ui && typeof ctx.ui.notify === 'function') {
      ctx.ui.notify(message, level);
    }
  }

  function toolContextKey(event) {
    return event && event.toolCallId ? String(event.toolCallId) : null;
  }

  pi.on('input', (event, ctx) => {
    if (event.source === 'extension') return { action: 'continue' };
    try {
      const context = sessionContext(ctx);
      const idle = ctx.isIdle?.();
      if (event.streamingBehavior || idle === false) {
        if (!isPiControlInput(event.text, context, options)) return { action: 'continue' };
        notify(ctx, 'Stop That Shit contract changes are not applied mid-turn. Submit the instruction again after Pi is idle.');
        return { action: 'handled' };
      }

      // The sample subagent invokes Pi in JSON mode. Only the root TUI
      // and the native RPC input route identify user submissions.
      if (idle === true && (ctx.mode === 'tui' && event.source === 'interactive'
          || ctx.mode === 'rpc' && event.source === 'rpc')) {
        context.userMessageId = submissionId(event);
      }
      const result = handlePiPrompt(event, context, options);
      pendingPromptContext.save(context.sessionId, result);
      if (result && result.kind === 'prompt-error') {
        const message = `Stop That Shit directive rejected (${result.error.code}): ${result.message} `
          + 'The previous contract is unchanged. Submit a corrected instruction.';
        try {
          pi.sendMessage({ customType: 'stop-that-shit-error', content: message, display: true }, { triggerTurn: false });
        } catch {
          // Feedback failure must not turn rejected input into a model turn.
          try { notify(ctx, message, 'error'); } catch {}
        }
        return { action: 'handled' };
      }
      return { action: 'continue' };
    } catch {
      notify(ctx, 'Stop That Shit failed open while processing input.');
      return { action: 'continue' };
    }
  });

  pi.on('before_agent_start', (_event, ctx) => {
    try {
      const sessionId = ctx.sessionManager.getSessionId();
      const text = pendingPromptContext.take(sessionId);
      if (!text) return;
      return {
        message: {
          customType: 'stop-that-shit-context',
          content: text,
          display: false
        }
      };
    } catch {
      notify(ctx, 'Stop That Shit failed open while injecting context.');
    }
  });

  pi.on('tool_call', (event, ctx) => {
    try {
      const result = handlePiTool(event, sessionContext(ctx), options);
      if (!result || result.kind === 'none') return;
      if (result.kind === 'deny') {
        return { block: true, reason: result.message };
      }
      if (result.kind === 'context') {
        const key = toolContextKey(event);
        if (!key) return;
        if (pendingToolContext.size >= MAX_PENDING_TOOL_CONTEXTS) {
          pendingToolContext.delete(pendingToolContext.keys().next().value);
        }
        pendingToolContext.set(key, result.text);
      }
    } catch {
      notify(ctx, 'Stop That Shit failed open while checking a tool call.');
    }
  });

  pi.on('tool_result', (event, ctx) => {
    try {
      if (typeof event?.toolCallId === 'string' && event.toolCallId.trim()) {
        handlePiToolAfter(event, sessionContext(ctx), options);
      }
      const key = toolContextKey(event);
      const text = key ? pendingToolContext.get(key) : null;
      if (key) pendingToolContext.delete(key);
      if (!text) return;
      return {
        content: [
          ...event.content,
          { type: 'text', text: `<stop_that_shit_context>\n${text}\n</stop_that_shit_context>` }
        ]
      };
    } catch {
      notify(ctx, 'Stop That Shit failed open while returning watch context.');
    }
  });

  pi.on('session_shutdown', (event, ctx) => {
    try {
      handlePiSessionEnd(event, sessionContext(ctx), options);
    } catch {
      notify(ctx, 'Stop That Shit failed open while closing the session.');
    }
  });
}

module.exports = { registerPiExtension };
