# Privacy

The Guard runtime makes no automatic external network requests. It has no
telemetry, cloud service, transcript upload, or analytics endpoint. It runs
locally. Both Skills are local instruction files; the host and model provider
still determine how the model processes their content and the user's task.

The optional `sts doctor --check-update` command sends one unauthenticated HTTPS
request to the public GitHub Releases API only when the user invokes it. The
request identifies this public repository and sends no prompt, transcript,
runtime event, project path, code, or local configuration. The command returns
the installed version, latest release tag, and GitHub release URL; it does not
download or install an update.

`sts doctor --host all` checks common local Skill directories, plugin caches,
commands on `PATH` and root decision log counts. It can print local paths.
It does not run the host or establish that Guard is active. For one host,
`--data-dir` takes precedence over its default directory. Supply this path for
Pi, Oh My Pi, custom locations and Claude Code outside its plugin environment.

`sts case report <eventId>` prints a local Markdown draft. It includes only
recognized decision fields and the latest label. Review any task details you
add before sharing. `sts writing check <case> <file|->` reads the candidate
locally and prints the bundled text checks and results without echoing the
candidate.

The Hermes Telegram adapter compares a message digest, original indentation,
the first code or quote position and routing identifiers in memory across
Gateway callbacks. It keeps at most
128 pending matches. Each expires after five minutes at its current step and
is discarded on use, eviction or process exit. The adapter does not write
this matching data to disk or copy the chat history into the Guard.

The plugin stores contract state and append-only runtime evidence in a
host-owned data or configuration directory. Runtime events are metadata-only: event time,
a derived session key, plugin/control revision, tool name, mutability, an optional
classification reason from a fixed vocabulary, path
count, boolean hash/dependency intent, bounded contract fields, the Guard
decision, and the response returned to the host.

Runtime events do not store prompts, tool inputs, commands, path text, code,
diffs, tool output, model responses, or raw session identifiers. Manual labels
(`correct`, `incorrect`, or `inconclusive`) are stored in a separate append-only
annotation log. The most recent label is used for summaries; prior labels are
not rewritten.

`timeline` and `explain latest` show local evidence for one session, including
its previous tasks and child activity. A child sees only its own records.
History omits tool names, approval details, private task identifiers and
file paths. It can include derived keys, event IDs, file rule counts and
manual labels. A Guard response does not establish whether a tool ran.

Session state is separate from these metadata-only runtime events. It includes
the explicit file boundary, delegation reservations, host action/agent IDs and
aliases used for correlation, unresolved activity, and directive errors. An
error can retain the invalid directive token. The last generated contract
context is also retained to avoid repeated injection. These fields are not
transcript logging, but they can contain user-supplied paths or directive text.
Review session state before sharing the plugin data directory.

The session filename is derived from the opaque host session identifier so that
the identifier itself is not exposed as a path. This local derivation is not an
anonymity or security claim. Runtime events report host effect as `unobserved`:
a returned permission deny is not proof that the proposed action did not occur
through another path.

Removing the plugin does not necessarily remove host-owned plugin data. Users
may delete that plugin data through their normal host data-management workflow.

A pending one-time dependency approval is stored in private session state and may wait up to 24 hours for a reply, then is eligible for ten minutes after approval; expired records are discarded on the next state update. It contains an action digest, the question shown to the user (including the approved argument vector, resolved package manager path and working directory), the action and question identifiers, and approval state. It does not change the session dependency policy. Review session state before sharing it; the public runtime decision log does not include the input or question.

Task identity and delivery receipts stay in private session state. For each
identified policy input the receipt stores a SHA-256 digest of the host
family and native delivery identity. Codex can submit several inputs in one
turn, so its identity includes a digest of the turn ID and exact prompt.
The scope also retains a digest of the latest identified Codex policy turn.
This lets a repeated instruction tighten limits within that turn without
storing its text or reading the conversation.
Receipts cover ordinary prompts that could be interpreted differently if
replayed under a later policy. Switch receipts
also record whether a task started or the switch was refused. Receipts last
for the session and contain no prompt text. History queries add no receipts.

After a successful switch, the root session also stores child delegation
history under derived agent keys. Keep the root and child records together
when backing up or restoring a session.

Contract transitions are stored under `runtime/mode-changes/` in the plugin
data directory. Older entries contain the time, previous and next mode,
transition source, event kind and host family. New entries can also record a
derived child key, changed settings, file rule counts and whether a new task
started. They exclude prompt text, file paths, task IDs and delivery receipts.
