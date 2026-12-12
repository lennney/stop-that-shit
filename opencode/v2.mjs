import { createRequire } from 'node:module';
import { Effect, Semaphore, Stream } from 'effect';
import { Tool } from '@opencode/schema/tool';
import { directiveErrorText, resolveDataDir, shouldCheckEditPermission } from './runtime.mjs';

const require = createRequire(import.meta.url);
const { handleOpenCodeMessage, handleOpenCodeSessionEnd, toSubagentStopEvent } = require('../src/adapters/opencode-hooks.cjs');
const { toV2ActionEvent, toV2ActionAfterEvent } = require('../src/adapters/opencode-v2-hooks.cjs');
const { contractContext, runtimeCommand } = require('../src/control-format.cjs');
const { handleControlEvent } = require('../src/controller.cjs');
const { readState } = require('../src/state.cjs');

export const openCodeV2Effect = (ctx) => Effect.gen(function* () {
  const dataDir = resolveDataDir(ctx.options);
  const gates = new Map();
  const roots = new Map();
  const pendingContext = new Map();
  const callKey = (event) => JSON.stringify([event.sessionID, event.messageID, event.id, event.tool]);

  const resolveSession = (sessionID) => Effect.gen(function* () {
    const session = yield* ctx.session.get({ sessionID });
    if (session?.id !== sessionID) return yield* Effect.die(new Error('OpenCode session identity unavailable'));
    let root = session;
    const seen = new Set();
    while (root.parentID) {
      if (seen.has(root.id)) return yield* Effect.die(new Error('OpenCode session ancestry contains a cycle'));
      seen.add(root.id);
      const parentID = root.parentID;
      root = yield* ctx.session.get({ sessionID: parentID });
      if (root?.id !== parentID) return yield* Effect.die(new Error('OpenCode parent identity unavailable'));
    }
    roots.set(session.id, root.id);
    return { session, root };
  });

  const prepare = (sessionID, contextEvent) => Effect.gen(function* () {
    const initial = yield* resolveSession(sessionID);
    if (!gates.has(initial.root.id)) gates.set(initial.root.id, Semaphore.makeUnsafe(1));
    return yield* Semaphore.withPermit(gates.get(initial.root.id))(Effect.gen(function* () {
      // Permission and location may change while a prior hook holds the permit.
      const { session, root } = yield* resolveSession(sessionID);
      const key = `prompts:${root.id}`;
      const handled = new Set((yield* ctx.storage.get(key)) ?? []);
      const replyKey = `reply:${root.id}`;
      const saved = yield* ctx.storage.get(replyKey);
      // Older installations stored one string. Keep those pending replies,
      // and bind new replies to their message before advancing the checkpoint.
      const replies = typeof saved === 'string' ? [{ text: saved }] : [...(saved ?? [])];
      const history = yield* ctx.session.context({ sessionID: root.id });
      // context contains delivered messages; prompt hooks also see queued or
      // rejected submissions, which must not change the active contract.
      const users = history.filter(message => message?.type === 'user' && !message.synthetic && !message.ignored
        && typeof message.id === 'string' && message.id.trim() && typeof message.text === 'string'
        && (message.sessionID === undefined || message.sessionID === root.id));
      // IDs identify messages, not delivery order. A queued message can arrive
      // after newer IDs, including after compaction removes earlier context.
      for (const message of users) {
        if (handled.has(message.id)) continue;
        if (replies.some(item => item.id === message.id)) {
          handled.add(message.id);
          yield* ctx.storage.set(key, [...handled]);
          continue;
        }
        let promoteReview = false;
        if (message === users.at(-1) && root.agent && shouldCheckEditPermission(root.id, message.text, dataDir)) {
          const agent = yield* ctx.agent.get({ agentID: root.agent, location: { directory: root.location.directory } });
          const permissions = [...agent.data.permissions, ...(root.permissions ?? [])];
          const edit = permissions.filter((rule) => ['*', 'edit'].includes(rule.action) && rule.resource === '*').at(-1);
          promoteReview = Boolean(edit && edit.effect !== 'deny');
        }
        const response = handleOpenCodeMessage(
          { sessionID: root.id, messageID: message.id, agent: root.agent,
            model: root.model && { providerID: root.model.providerID, modelID: root.model.id } },
          { parts: [{ type: 'text', text: message.text }] },
          { directory: root.location.directory, promoteReview, userMessageId: message.id }, { dataDir },
        );
        const reply = response?.query || runtimeCommand(message.text) ? response?.text : response?.notice;
        if (reply) {
          replies.push({ id: message.id, text: reply });
          yield* ctx.storage.set(replyKey, replies);
        }
        handled.add(message.id);
        yield* ctx.storage.set(key, [...handled]);
      }
      const state = readState(root.id, dataDir);
      if (contextEvent) {
        const deliver = sessionID === root.id && replies.length > 0;
        const text = [
          state.directiveError && directiveErrorText(state.directiveError),
          deliver && replies.map(item => item.text).join('\n'),
          contractContext(state.contract, state.delegation, 'active', state.directiveWarning, state.storageError)
        ].filter(Boolean).join('\n');
        // Acknowledge only after the root context accepted the entire batch.
        // The same permit prevents a concurrent hook from adding replies in between.
        contextEvent.system.push({ type: 'text', text: `Stop That Shit context:\n${text}` });
        if (deliver) yield* ctx.storage.remove(replyKey);
      }
      return { session, root, state };
    }));
  });

  yield* ctx.session.hook('context', event => Effect.asVoid(prepare(event.sessionID, event)));

  yield* ctx.tool.hook('execute.before', (event) => Effect.gen(function* () {
    const current = yield* prepare(event.sessionID);
    if (current.state.directiveError) return yield* Effect.fail(new Tool.Error({ message: directiveErrorText(current.state.directiveError) }));
    const result = handleControlEvent(toV2ActionEvent(event,
      { controlSessionID: current.root.id, directory: current.session.location.directory }),
    { dataDir, denialResponseOutcome: 'execution_denial_returned' });
    if (result.kind === 'deny') return yield* Effect.fail(new Tool.Error({ message: result.message }));
    if (result.kind === 'context') {
      if (pendingContext.size >= 100) pendingContext.delete(pendingContext.keys().next().value);
      pendingContext.set(callKey(event), result.text);
    }
  }));

  yield* ctx.tool.hook('execute.after', (event) => Effect.gen(function* () {
    const { session, root } = yield* resolveSession(event.sessionID);
    const completion = toV2ActionAfterEvent(event,
      { controlSessionID: root.id, directory: session.location.directory });
    if (completion) handleControlEvent(completion, { dataDir });
    const text = pendingContext.get(callKey(event));
    pendingContext.delete(callKey(event));
    if (text && event.status === 'completed') {
      const content = event.result.content;
      const block = `<stop_that_shit_context>\n${text}\n</stop_that_shit_context>`;
      event.result = { ...event.result, content: Array.isArray(content)
        ? [...content, { type: 'text', text: block }] : [content, block].filter(Boolean).join('\n\n') };
    }
  }));

  const onEvent = (event) => Effect.gen(function* () {
    const sessionID = event.data?.sessionID;
    if (!sessionID) return;
    if (event.type === 'session.deleted') {
      if (roots.get(sessionID) === sessionID) handleOpenCodeSessionEnd({ sessionID }, {}, { dataDir });
      yield* ctx.storage.remove(`prompts:${sessionID}`);
      yield* ctx.storage.remove(`reply:${sessionID}`);
      gates.delete(sessionID);
      roots.delete(sessionID);
      return;
    }
    const completed = ['session.execution.succeeded', 'session.execution.failed'].includes(event.type)
      || event.type === 'session.execution.interrupted' && event.data.reason === 'user';
    // Shutdown and superseding work can resume the same child. Neither proves
    // completion, and ordinary idle/status notifications carry no such proof.
    if (!completed) return;
    const { root } = yield* resolveSession(sessionID);
    if (root.id === sessionID) return;
    handleControlEvent(toSubagentStopEvent({ id: sessionID }, { controlSessionID: root.id }), { dataDir });
  });
  yield* Stream.runForEach(ctx.event.subscribe(), (event) => onEvent(event).pipe(
    Effect.catchCause(() => Effect.logWarning('Stop That Shit could not reconcile an OpenCode lifecycle event')),
  )).pipe(Effect.forkScoped({ startImmediately: true }));
  yield* Effect.addFinalizer(() => Effect.sync(() => { roots.clear(); gates.clear(); pendingContext.clear(); }));
});
