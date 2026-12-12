import { appendFileSync } from 'node:fs';
import { Effect } from 'effect';

export default {
  id: 'sts-shell-proof',
  effect: (ctx) => Effect.gen(function* () {
    for (const stage of ['execute.before', 'execute.after']) {
      yield* ctx.tool.hook(stage, (event) => Effect.sync(() => {
        if (event.tool !== 'shell') return;
        appendFileSync(ctx.options.probeOutput, JSON.stringify({
          stage, session: event.sessionID, message: event.messageID, call: event.id,
          exit: event.result?.metadata?.exit,
        }) + '\n');
      }));
    }
  }),
};
