# Architecture

The shared Skill starts with the task's responsibilities, chooses a direct
solution, and expands it only to close a concrete gap. It judges defenses by
their effect and finishes when the required result has sufficient evidence.
Necessary protection and complete delivery take priority over a smaller diff.

These semantic decisions belong in `skills/stop-that-shit/SKILL.md`. The Guard
checks explicit authority on supported action paths; it does not infer business
necessity from mechanism names. Updating the Skill does not change Guard policy.

Stop That Shit has a host-independent control core, seven host adapters
and a metadata-only runtime evidence sidecar.

```text
Codex Hook JSON       ----> Codex Adapter --------\
Claude Hook JSON      ----> Claude Adapter --------+--> ControlEvent v2
OpenCode hooks        ----> OpenCode Adapter -----+          |
Hermes native Plugin ----> Hermes CLI Adapter ----+          v
DeepSeek Harness events -> DSH Adapter -----------+  decision(contract, action)
Pi Extension          ----> Pi Adapter -----------+          |
OMP Extension         ----> OMP Adapter ----------/           |
                                                               |
                                  +----------------------------+------------------+
                                  v                                               v
                           host response                                  RuntimeEvent v1
```

- `src/decision.cjs` contains host-independent decisions.
- `src/contracts.cjs` owns contract defaults, legacy budget conversion, directive
  parsing and child restrictions. Saved-state loading reuses its normalization.
- `src/control-format.cjs` recognizes runtime commands and formats context,
  decisions and query replies without reading or writing session data.
- `src/hook-policy.cjs` keeps the original Codex Hook path and its context
  formatter for installed callers. Adapters use the control protocol and their
  own tool names. `src/legacy-tool-names.cjs` preserves the older name fallback
  independently of additions to a host's native tools.
- `src/controller.cjs` routes host events, coordinates decisions and scoped
  updates, reports committed changes and runs runtime queries.
- `src/shell-analysis.cjs` owns the shared static shell analysis: mutability,
  hash intent, dependency intent, and analysis reason codes. Host classifiers
  reuse it without translating shell calls into Codex tool names. Legacy shell
  payloads retain their intent checks when the command field is missing.
- `src/hash-intent.cjs` owns hash API recognition in source content and added
  patch lines. Adapters supply native content fields; notebooks can inspect
  source without a file extension. The original tool-input API remains
  available for compatible callers. Shell hash intent stays in shell analysis.
- `src/adapters/codex-*.cjs` classify Codex events and render Codex responses.
- The Codex adapter supplies `src/adapters/codex-approval.cjs` to the
  controller. It binds dependency approval cards, answers and retries to
  the current scope and checks the operation against the effective contract
  inside the event's single update. Only a committed handoff produces a
  rewritten command. A failed save discards only a newly created handoff.
  `src/approval-reply.cjs` preserves the unavailable reply for other hosts.
- `src/dependency-execution.cjs` issues a handoff and claims it under the
  same coordination lock used for contract updates. New handoffs bind the
  approved facts and deadline as well as the command, directory and manager.
  Task-scoped handoffs also bind the private task identity. Earlier handoffs
  without a task identity retain their original payload. The standalone
  `src/dependency-runner.cjs` launches only after claim releases the lock.
  The runner consumes the temporary handoff without editing the session file.
  A launch failure still spends the approval.
- `src/adapters/claude-*.cjs` classify Claude Code events and render Claude Hook
  responses.
- `src/adapters/opencode-*.cjs` classify OpenCode messages and tool calls.
- `src/adapters/hermes-*.cjs` classify Hermes payloads and render Hermes
  responses; the installed bundle is `.hermes-plugin/runtime/stop-that-shit.cjs`.
- `src/adapters/dsh-*.cjs` classify DeepSeek Harness extension-point
  payloads and render harness waterfall decisions.
- `src/adapters/pi-*.cjs` classify Pi Extension events and render Pi block or
  context results.
- `opencode/stop-that-shit.mjs` bridges the in-process OpenCode plugin hooks.
- `.hermes-plugin/__init__.py` is the only Hermes host entrypoint and bridges
  native Plugin callbacks to the bundled runtime.
- `pi/stop-that-shit.ts` is the Pi package entrypoint.
- `omp/stop-that-shit.ts` is the separate Oh My Pi entrypoint.
  `src/adapters/omp-*.cjs` translate native events into the shared controller.
- `src/state-schema.cjs` validates and migrates saved state in memory. It owns
  the schema version, fresh state, and recovery defaults. It passes the time
  and canonical temporary root supplied by storage to `src/approval-record.cjs`.
  Both modules operate without I/O. The runner checks the handoff again at claim.
  Storage validation runs before normalization, so damaged current state is
  rejected instead of receiving permissive defaults.
- `src/scoped-state.cjs` resolves the root or child for the controller and
  runner. A read returns the current effective contract without a writer lock.
  An update takes the runner's coordination lock before the target session
  lock and saves the target once. Child updates persist the child's explicit
  settings separately from the effective policy inherited from the parent.
- `src/state.cjs` reads and writes per-session contract state and serializes the
  delegation ledger so concurrent Hook processes cannot oversubscribe the active
  agent limit. Contract updates share the reservation lock and cannot overwrite
  a concurrent launch. Watch-only delegations also reserve slots because the
  host is allowed to run them. Each lock directory contains a unique owner
  marker. Acquisition verifies exclusive ownership before entering the critical
  section. Recovery checks each stale marker and removes it only after its
  process has exited, including markers left by interrupted contenders;
  age alone does not invalidate a live lock. Empty directories can be reclaimed,
  and delayed initializers must verify ownership again. Failed state writes
  leave the previous saved state intact and attempt to remove the temporary file.
  A lock-cleanup error does not undo a completed state write or replace its
  result: a committed reservation still admits its launch. Failed writes retain
  their original error. Leftover locks keep the same conservative owner and
  stale-lock recovery rules; cleanup failure never releases active capacity.
  A stale legacy file lock without a valid owner is preserved and reported as
  `STS_LOCK_DAMAGED`. Both ordinary reads and locked updates enter in-memory
  read-only recovery, so an unsaved prompt cannot leave old write authority
  active. Recovery never persists a replacement contract or clears the ledger.
  See INSTALL.md for restarting with a new session or isolating the damaged
  lock after all processes that share its data directory have stopped.
- `src/delegation-state.cjs` owns pure reservation transitions. `action.before`
  reserves active units; only a confirmed completion result releases
  them. Unknown results retain capacity; only confirmed bound-child completion
  or whole-call joined/not-started facts release it. Session-end alone is not proof. The ledger also keeps accepted action IDs and session-local
  agent stop/start metadata so repeated lifecycle facts, delayed duplicate starts, and stop-before-
  start events cannot charge or bind a later reservation; this metadata is not
  active usage or runtime audit data.
- `src/runtime-audit.cjs` appends and reads metadata-only decision events.
  History readers use one root session and optionally one child. The timeline
  merges legacy mode changes, contract transitions and Guard interventions,
  retaining the latest 30 by instant. Ties use root decisions first, then
  children in ascending key order, then transitions. Each log keeps append
  order. `explain latest` selects the last intervention, including watch
  responses and interventions before a task switch in the same session.
- `src/runtime-annotations.cjs` appends independent human labels.
- `src/runtime-storage.cjs` scans JSONL in chunks, preserving UTF-8 characters
  across reads. Event and label readers validate each record before selecting
  it, so filtered queries retain damage counts without retaining unrelated
  records. Queries returning all events still retain those events for sorting
  and output; scanning does not provide an index or change label precedence.

## Host event boundaries

Direct contract commands start the first non-empty line, outside quotes or code
blocks. Only that line's directive head sets fields; `--`, `: `, or a newline
starts task text. Unknown fields and conflicting values return an error without
partially updating the contract. Runtime queries and label commands follow the
same first-line boundary. This is syntax validation, not a general interpreter
of user intent. See [directive entry](INSTALL.md#directive-entry).

The controller marks a history reply with `query: 'timeline'` or
`query: 'explain latest'` alongside the context text. Adapters must deliver
each reply in input order, including when a batch also changes the contract.
These commands read evidence without taking a state lock or consuming an
approval. An unavailable child identity never grants a root history query.
The CLI accepts a session ID or a derived `--session-key` with optional
`--agent-key`. Use `--host` to select its data root or `--data-dir` to
specify one explicitly.

Codex maps `UserPromptSubmit` to `prompt.submit`, `PreToolUse` to
`action.before`, `PostToolUse` to `action.after`, and `SessionEnd` to `session.end`.
Its supported UUID spawn results bind a child; confirmed matching wait results
release it. The plugin does not register `SubagentStart` or `SubagentStop` for
Codex. Payloads from older configurations remain ignored.

Codex children keep their own restrictions and independent delegation budgets.
Each child directive, status and action resolves an effective
contract from the latest parent contract plus those restrictions. The stricter
mode, level, agent budget, file boundary, hash policy, and dependency policy
wins. A child can therefore narrow authority but cannot promote it, and a later
parent restriction applies without rewriting every child state file. An unconfirmed
child mode is absence of an additional mode restriction, not a way to disable
parent Guard. A pristine default child adds no restrictions and inherits the
latest parent contract; an explicit partial directive still adds its restrictions.
File-boundary comparisons normalize dot segments before computing
intersection. Child delegation history survives prompts, queries and parent
session end; stopping a child does not prove its descendants have joined.

Claude Code retains line boundaries when normalizing its native slash form.
It uses its `Agent` tool's `tool_use_id` and completed result, and injects context
on `SubagentStart`. Both hosts' `SubagentStop` events are stop attempts and do
not release reservations. Claude background work without a supported joined
result stays reserved. `UserPromptExpansion` remains an optional Claude prompt
surface. Prompt-capable hosts return a native prompt block for invalid legacy
or malformed directives. The controller retains the previous contract and the
error: Guard rejects later delegation until corrected, watch reports it, and
off allows the action. Work permitted by watch/off still reserves capacity.

Hermes native Plugin maps the following lifecycle events:

```text
pre_llm_call  -> prompt.submit  -> {"context":"..."} when context is returned
pre_tool_call -> action.before  -> {"action":"block","message":"..."} on denial
post_tool_call -> action.after (delegate_task results only)
subagent_start/subagent_stop -> subagent.start/subagent.stop
on_session_end -> session.end
```

The explicit Hermes tool table
covers `write_file`, `patch`, `delegate_task`, `read_file`, `search_files`,
`web_search`, `web_extract`, `vision_analyze`, `clarify`, and `todo`. `terminal`
reuses the existing shell classifier. `execute_code`, browser/computer-use,
memory, cron, Skill management, message sending, and all other unlisted
built-in/plugin/MCP tools remain `unknown`. In review, answer and monitor,
`lock` stops unknown actions and `watch` reports them. Default `guard` allows
them only after the other policy checks pass. An allow decision with
`MUTABILITY_UNPROVEN` records uncertainty and grants no additional authority.

A Hermes `delegate_task` call reserves active agent slots by the number of child
agents it can start: one for a non-empty `goal`, or `tasks.length` for a batch.
The complete count is checked and reserved atomically before the tool runs; an
insufficient limit rejects the whole batch without consuming any units. A
confirmed synchronous completion releases active units; background or
unknown-status calls remain reserved until confirmed bound-child completion or a joined result.
`action=list`, `action=steer`, and `action=stop` are control operations and
consume zero budget units.

The OpenCode V1 adapter can load from a local file or GitHub package and uses only
documented hooks: `message.part.updated` and session events through `event`, plus
`tool.execute.before` and `tool.execute.after`. It recovers user messages with
the SDK `client.session.message` call, injects contract context with
`client.session.prompt({ noReply: true })`, and maps child sessions to the root
contract so a subagent cannot silently replace user authority.
Within its bounded message cache, V1 keeps first-delivery order across retries:
an earlier failed message cannot replace a newer processed root input. A retry
in another root session remains independent.
An embedded directive mention cannot arm the contract or trigger the plugin's
implicit promotion from review to an editable host mode. Separate text parts
are joined with newlines, so directive fields must stay in the first part's
first non-empty line.

The same package provides a V2 Effect adapter with native session context,
tool execution, and child lifecycle hooks. It reads delivered root user
messages and returns typed tool errors for denials. See the
[OpenCode mapping](HOST-ADAPTER-CONTRACT.md#opencode-mapping) for version and
tool-coverage boundaries.

Pi maps `input`, `before_agent_start`, `tool_call`, `tool_result`, and
`session_shutdown`. The first two arm and inject the shared contract;
`tool_call` is the deny-capable boundary; `tool_result` is the completion signal
for synchronous tools and carries observation-only context without blocking.
An explicitly background or otherwise unconfirmed subagent remains reserved
because the current Pi extension surface has no child-specific stop event;
`session_shutdown` alone does not clear these reservations. Mid-turn contract switches are
not applied to the active turn. The optional official `subagent` tool is budgeted
at its parent call, while cross-process contract inheritance remains outside the
supported boundary.

## Control and evidence boundaries

Control state and observed response remain deliberately separate:

```text
OFF        no checks and no normal-action events
OBSERVING  check and record; never return permission deny
ARMED      explicit task contract; may return permission deny

response: none | context_returned | permission_deny_returned | execution_denial_returned
host effect: unobserved
```

Installation defaults to `OBSERVING / unconfirmed`. An explicit task mode arms
the Guard; `watch` stays observing and `off` stops normal-action recording.

Hard decisions are limited to observable facts:

- writes in a confirmed non-mutating mode;
- writes outside an optional explicit `files=` list;
- covered dependency additions without authority;
- subagent launches beyond the active `agents=N` limit;
- high-confidence hashing without `hash=allow`.

Every observing or armed check is recorded even when the policy allows it, so
runtime totals retain a real checked-action denominator. Audit write failures
fail open and never change the control decision. The Skill handles broader
semantic judgment through the Stop Ladder. All adapters are guardrails, not
security sandboxes: specialized tool paths may bypass Hooks, and a deny
response does not prove the host prevented execution. Runtime `hostEffect`
remains `unobserved`.

## Hermes support matrix

| Surface | Status | Evidence boundary |
| --- | --- | --- |
| Hermes CLI + native Plugin | Supported and tested offline | Plugin package, adapter/controller, runtime, and concurrency fixtures. |
| Hermes Gateway | Reload after lifecycle changes | Run `hermes gateway restart` after enabling, disabling, updating, rolling back, or reinstalling the plugin. |
| cron, Kanban worker, ACP, Desktop, or non-dispatcher paths | Not supported or declared | No matching adapter contract or test. |

The Gateway restart is required after plugin lifecycle changes, not on every use.

## Lifecycle transitions

`delegation-state.cjs` hides transitions behind `inspectDelegation` and
`applyDelegationFact`. Requests specify bounded capacity and completion scope;
adapters report running, joined, not-started or unknown facts. Per-call
unresolved activity captures unbounded execution and unversioned resumes.
A known bounded call with an unknown result retains its existing capacity.
Only matching terminal evidence clears unresolved activity. Sequential chains
hold their capacity through individual step stops until the whole call joins.
Each delegation execution needs a new action ID within its source session.
Guard rejects a previously accepted ID, including after completion. Repeated
lifecycle notifications remain idempotent. After a repeated execution attempt,
`not_started` cannot release the original pending reservation; its whole-call
completion can. If watch/off permits both executions, their completion events
are ambiguous. That history remains unresolved until confirmed whole-session
completion or a new host session.
All contract and ledger writes use `updateSession`; reads have no write effect.
Each adapter declares its own lifecycle version. Core protocol imports cannot
substitute for that declaration; undeclared lifecycle events never change the ledger.
See HOST-ADAPTER-CONTRACT.md for actual host evidence and unsupported paths.

## Shared manifest facts and recovery

Adapters map native file and content fields into `src/manifest-dependencies.cjs`.
The helper recognizes dependency declarations in supported manifests. Patch
and replacement fragments resolve each line's declaration role in the old and
new sections before comparing them. Moving metadata into a dependency section
or replacing its header can introduce dependency intent. Unchanged declarations,
removals and newly appended empty tables remain permitted. Full writes supply
only new content, so this is intent detection, not a semantic dependency diff.
Fragments that omit their section may remain unrecognized.

Session schema v4 introduced mandatory contracts and delegation ledgers.
Older records retain uncertain history. Ordinary v4 sessions stay at v4.
The first successful task switch stores a v5 root with a fresh private UUID.
Each child keeps its saved restrictions and inherits the current root task.
Approval proposals, answers and permits must belong to that same task. A
missing identity matches only a session that also lacks one.

Older sessions keep each child's delegation history in its own file. A root
that lacks a complete set of child ledgers checks those files under the
coordination lock before switching. Unreadable or unsettled ledgers leave
the old task in place. The first successful switch commits the delegation
history by child key alongside the new root identity. The child files remain
unchanged. Subsequent switches check that root record without opening each
child file. Codex reservations update the calling child's separate ledger in
the root. Claude Code accounts for all callers against its session budget.
Policy and approval changes still write only the relevant policy file.

A native adapter supplies `userMessageId` only for a verified user submission.
The controller records a digest for ordinary submissions in their own scope.
Even a prompt that needed no change at the time can look like a correction
under a later policy. A redelivery from an earlier turn reports the current
policy without reapplying the prompt. Read-only queries do not change session state.
The controller accepts `new <mode>` in a root session and stores a digest of
that delivery with the result of the switch in the same state update.
Active or unresolved delegation leaves the task and its permissions intact.
A refused delivery stays refused after completion. A fresh submission can
retry, even with identical text. An ordinary correction retains prior limits.
The delegation ledger belongs to the session across all of its tasks.
When a native host assigns an identifier to a whole turn, the adapter
distinguishes separate inputs before the controller records a receipt.
Codex also supplies a digest of the turn. Repeating identical text within
the latest policy turn can mean either a retry or a renewed restriction.
For example, `review`, `change`, then `review` must stop writes. Only the
intersection of the current and requested policies can take effect. No
approval, permission grant or task reset is replayed. A repeated switch
cannot change limits while delegation is unsettled.

The older v4 runtime treats a v5 root as damaged. It can deny even child
reads, and cannot claim an unspent child approval. Use a task-aware runtime
or start a fresh session on downgrade. Preserve the newer files and their
version numbers.

Control events and evidence have independent versions. Decisions remain v1.
`src/contract-transition.cjs` reads v1 mode changes and v2 contract changes.
The latter record the fact of a switch even when all settings stay the same.
Only committed updates enter history. File rules are reduced to counts and
private task identities stay out of audit records.

A damaged control-state file is preserved. Current-schema contract and ledger
fields are validated before normalization; malformed counts cannot become free
capacity. The affected session enters read-only recovery and reports
`STATE_DAMAGED`; restore a known-good backup or start a new host
session. Runtime queries skip malformed records and count them as damaged.
Neither path clears unresolved delegation. Status includes effective constraints
and authority source. Denial details stay in the host response; audit records
retain metadata only.

OMP parent-link recovery uses the same controller decision, response formatting,
and audit path. Recovery state exists only in memory; neither the damaged link
nor a replacement session contract is written.
