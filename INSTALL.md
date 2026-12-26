# Install Stop That Shit

These instructions target **STS 0.3.1**. Check [GitHub Releases](https://github.com/lennney/stop-that-shit/releases)
before using a tag or download link. Until that version is available, use a
reviewed local build in an isolated profile for testing. For a regular install,
follow the guide included with the published version you choose.

The Guard checks covered tool calls against your task. The `stop-that-shit`
Skill guides the agent through the task, and `stss` helps with writing.
For local steps, start in the checkout or extract
[`stop-that-shit-0.3.1.zip`](https://github.com/lennney/stop-that-shit/releases/download/0.3.1/stop-that-shit-0.3.1.zip)
and open the top-level `stop-that-shit-0.3.1/` folder containing this guide
and `package.json`. Keep any directory your host loads in place. DeepSeek
Harness uses its own archive.

| Host | Full setup |
| --- | --- |
| [Claude Code](#claude-code-skill--guard) · [Codex](#codex-skill--guard) | Plugin with Guard and both Skills. Review the Hooks in the host. |
| [OpenCode V1](#opencode-install-from-github) · [V2](#opencode-v2) | Install Guard and check each Skill separately. |
| [Hermes Agent CLI](#hermes-agent-cli) | Native Guard plugin. [Telegram](#hermes-telegram) has separate limits. |
| [Pi](#pi-coding-agent) | One package with the Extension and both Skills. |
| [Oh My Pi](#oh-my-pi) | Load the OMP Extension and the Skills directory explicitly. |
| [DeepSeek Harness](#deepseek-harness) | Standalone Guard for Web Standard. |

You can also [install only a Skill](#optional-skill-only). If you install Guard,
[check it in the host](#run-a-smoke-test) and try the [task commands](#task-commands).
For local development, see [checkout validation](#local-guard-development).

If an agent is doing the installation for you, give it
[`INSTALL_FOR_AGENTS.md`](INSTALL_FOR_AGENTS.md#choose-hosts-and-features).
The agent offers the full setup for the apps you name. If you name none, it
offers all supported apps it finds installed. You can customize the features
for each app and add another app later.
You review Hook trust prompts in the host.

## Claude Code: Skill + Guard

The Guard requires Node.js 18 or newer. In the directory containing
`.claude-plugin`, validate the package and install it as a local marketplace.

```bash
claude plugin validate .
claude plugin marketplace add ./
claude plugin install stop-that-shit@stop-that-shit
```

Restart Claude Code or run `/reload-plugins`. The packaged manifest registers
these events.

- `SessionStart` — injects the current contract into a new session;
- `UserPromptSubmit` — reads host-neutral `$stop-that-shit ...` directives,
  natural explicit corrections, and the direct `/stop-that-shit:stop-that-shit
  ...` slash form. Handling the slash form here keeps direct Skill invocation
  armed even on hosts that do not expose the `UserPromptExpansion` event;
- `PreToolUse` — classifies covered actions and can return permission deny;
- `SubagentStart` — injects the current contract into a started subagent. Agent
  budget enforcement happens earlier on `PreToolUse` for the `Agent` tool;
- `PostToolUse` — reads available delegation results;
- `PostToolUseFailure` — preserves capacity when completion is unproven;
- `PermissionDenied` — releases a reservation for a call confirmed not started;
- `SessionEnd` — preserves unresolved activity rather than assuming completion.

Hosts that expose `UserPromptExpansion` may register it for earlier,
pre-expansion arming; the adapter keeps that handler, but the packaged
`hooks/hooks.json` stays limited to events every supported host accepts.

## Codex: Skill + Guard

The Guard requires Node.js 18 or newer. Use the [local marketplace](#local-guard-development)
for a checkout. Once the tag is available, pin it in the Codex marketplace.

```powershell
codex plugin marketplace add lennney/stop-that-shit --ref 0.3.1
codex plugin add stop-that-shit@stop-that-shit
```

Restart Codex, then [review the Hook commands](#review-the-packaged-hooks)
in a fresh CLI session. A listed plugin alone does not establish that Guard
is active.

### Single-use dependency approvals

In a Codex session using `change deps=ask`, review the offered command and
working directory before approving. Approval lets Codex retry that supported
command once within ten minutes. The session keeps `deps=ask` for later commands.
See [Codex approval internals](#codex-approval-internals) for host and runner details.

This approval does not cover SSH in review mode. Under `lock review`, for an unverified remote
query, `require_user_approval` describes why the Guard stopped the call.
There is no pending approval dialog. Run the query through your normal
administration channel and share only the necessary sanitized result.

### Diagnose Codex hook timeouts

For one diagnostic session, set `$env:STS_HOOK_TIMING = '1'` in PowerShell
before starting Codex. Remove it afterwards with `Remove-Item Env:STS_HOOK_TIMING`.
Capture hook stderr locally if your host exposes it. Each timing line contains
`STS_HOOK_TIMING`, Unix milliseconds, Node PID and stage. Group by PID and
compare with host start/completion times, preferably with one call at a time.
`entry` precedes module loading, `reading` starts input, `received` ends it,
`handled` follows policy evaluation and `exit` marks normal process exit.
Missing entry data alone cannot distinguish host scheduling, shell startup,
an environment filter or suppressed stderr. Forced termination may omit exit.
Share only timing lines, never raw hook input.

### Inspect Codex child contracts

From a full STS checkout or extracted release package, run:

```sh
npm run sts -- children <parentSessionId>
```

Use the parent session ID supplied by Codex. The hashed `sessionKey` in runtime
output is not this ID. The command reports effective child contracts, active
reservations, and runtime summaries. Add `--data-dir /absolute/path/to/plugin-data`
if the plugin uses a different data directory from the CLI default.

## Verify the source

Inspect these executable surfaces before trusting them:

- `hooks/hooks.json` and `hooks/stop-that-shit-claude.cjs` for Claude Code;
- `codex-plugin/hooks/codex-hooks.json` and `codex-plugin/hooks/stop-that-shit.cjs` for Codex;
- `src/adapters/`;
- `src/`

From a local checkout, run:

```powershell
npm ci
npm test
npm run eval
npm run release:check
```

## Review the packaged Hooks

Codex records trust for the Hook definition hash, so inspect each Stop That Shit
command before trusting it. Start a fresh Codex CLI TUI and enter `/hooks`.

Compare the plugin's entries with the [packaged Codex Hooks](codex-plugin/hooks/codex-hooks.json).
Review the handlers in the installed tag's manifest. The current entries cover:

- `UserPromptSubmit` reads the task mode and explicit boundaries;
- `PreToolUse` checks a supported action before it runs;
- `PostToolUse` reads supported delegation results;
- `SessionEnd` does not prove that unresolved children have completed.

After review, confirm that the handlers listed by the installed definition are
active. Other plugins can add entries, so compare sources rather than total row
counts. This tag does not register `Stop`, `SubagentStart`, or `SubagentStop`
for Codex, and does not automatically continue a finished turn. Subagent events
from older Codex configurations remain ignored; they do not prove completion or
release capacity.

Some Codex Desktop builds send `/hooks` as an ordinary message. In that case,
complete the review in the CLI TUI and restart Desktop. An update may require
another review because Codex records trust against the Hook definition hash. Do
not bypass Hook trust for ordinary installation. See the official
[Codex Hook trust documentation](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks).

### Serial verification in Codex

In an active Guard or Lock task, send `One item at a time` or
`一项一项解决，修好一项自查一项` as a standalone user message.
Use `End serial verification` or `解除逐项验收` to clear the rule.
A successful new-task switch clears it too.

While a recognized check such as `node --test item-7.test.cjs` is outstanding,
keep handoffs focused on its results. A request to diagnose item 7 can proceed.
Adding a separate deliverable to that same request cannot. A successful
process receipt must match the check. A progress sample or another process
finishing does not count. Open plans prevent a same-turn completion claim.
A failed check keeps new assignments on hold until the same trimmed command
passes or the user clears the rule. Running an unrelated check does not lift it.
Assignments include the board brief, scope and acceptance fields.

On hosts that return only stdout to shell hooks, the next root tool call can
reconcile outstanding checks from the tail (at most 512 KiB) of the host's
current session file under CODEX_HOME/sessions. Only a structured command
completion matching the session, turn, call and command digest counts. Output
text is never an exit status. The hook stores digests and item numbers, not
commands or log text. A missing or rotated receipt may require an explicit reset.

This adds PostToolUse invocations for shell, process and plan results.
The rule uses tool names, static command patterns and short English or Chinese
requests. It cannot identify every runner or determine the meaning of arbitrary
instructions. A handoff restriction never grants a tool permission.

## Directive entry

Set task limits in the host chat. In a fresh session, Guard starts at
`OBSERVING / unconfirmed`. To enable read-only review, send
`$stop-that-shit guard review`, then `$stop-that-shit status` separately.
Look for `ARMED / review` and check the listed limits. If you previously
used `off`, changing the mode alone leaves Guard off.

Submit one `$stop-that-shit` directive on the first non-empty line, outside
quotes and code blocks. Up to three leading spaces are accepted; four spaces
or a tab indicate a code example. Put task text after `--`, `: `, or a newline.
Do not put an introduction before the directive. Embedded examples do not set
directive fields. Unknown fields and conflicting values return an error and
preserve the previous contract; submit a corrected directive before continuing.

Codex skill autocomplete inserts `$stop-that-shit:stop-that-shit`. Both this
name and `$stop-that-shit` accept the same directives and queries, including
`status`, `runtime`, `explain`, and `label`. The same entry and field boundaries
apply to both names.

A standalone directive on a later line produces `DIRECTIVE_NOT_ARMED` context.
Codex also receives a user-facing `systemMessage`. The directive does not set
contract fields. Send it first in a separate message, then query
`$stop-that-shit status`. Quoted and fenced examples remain context. The Hook
does not remove prompt prefixes because its string input does not identify
whether they came from the host or supplied content.

For attachment inspection, `guard review` lets an unclassified parser proceed
unless another limit applies. The same rule applies to `answer` and `monitor`.
An unknown action stays unknown in the audit. It may write files. The model
must still respect user instructions and the host controls isolation.
Use `lock review` to stop unclassified calls. A restricted `files=` scope still
requires verifiable output paths. If extraction requires temporary files, obtain
explicit write authority and use a host that can isolate the output directory.
Report any files that could not actually be parsed.

Natural-language mode corrections also skip code examples, explicit Markdown
quote lines, and quoted text. For example, adding a `review only` example to
README does not switch an active edit task to review.

Chinese observation objects such as `只观察实际定时轮次` preserve the existing
contract. Standalone `只观察` still selects monitor; `只观察，不要修改代码`
selects review. Heartbeat XML does not establish a trusted directive source.
To restore an authorized change, send `$stop-that-shit change -- ...` as a
direct message with the directive on the first non-empty line. Use the host
plugin manager directly to disable or uninstall the plugin when needed.

Codex and Claude return a prompt-block response for an invalid directive.
Pi handles the input without starting a model turn. OpenCode and Hermes add
error context and pause tool calls until a corrected instruction clears the
error. A valid watch/off directive also clears that pause. This input rejection
does not change the previous contract or the shared watch/off policy.

## Task commands

Use these three commands with Guard in the main session. Send each as a
separate message while the host is idle. A Skill alone cannot change
permissions or read Guard history. If you may need an older version,
read the [downgrade notes](#downgrade) before switching tasks.

```text
$stop-that-shit new review -- Inspect the migration.
$stop-that-shit timeline
$stop-that-shit explain latest
```

- `new <mode>` starts a separate task in this session. The defaults are
  `guard`, `deps=ask` and `hash=deny`, with no STS file list or subagent cap.
  Restate limits such as `files=src/**` or `agents=0`. A successful
  switch expires the previous task's one-time approvals even if the settings
  are identical. Omit `new` to adjust the current task. Its file, dependency,
  hash and delegation limits carry over unless you change them explicitly.
- `timeline` shows the last 30 changes to task settings and Guard interventions.
- `explain latest` gives the reason for the last intervention, including
  watch feedback. It can refer to an earlier task. For a specific denial,
  use `$stop-that-shit explain <eventId>` with the event ID from `timeline`.

**Check that the switch succeeded.** Only the main user can start a task.
Active or uncertain delegated work prevents a switch. The previous permissions
stay in effect and **may still allow writes**. Check `$stop-that-shit status`.
After the host confirms completion, send a fresh request. If completion cannot
be established, use a new host session. Replaying an old request cannot start
a task or renew a grant.

Both history queries are read-only. The main session includes its earlier
tasks and child activity. A child can see only its own records. History omits
file paths and approval details. A Guard response alone cannot tell you
whether a tool ran. Check the actual result in the host.

Use `/stop-that-shit:stop-that-shit` for Claude Code's slash form and
`/skill:stop-that-shit` for Pi's Skill form. Pi accepts idle TUI and RPC
input. In Oh My Pi, use `/sts` in the TUI or RPC, for example `/sts timeline`.
On Hermes, use the CLI. On DeepSeek Harness, use the main Web Standard chat.

In Codex, corrections during an active turn can change the policy. The Hook
cannot distinguish identical inputs in one turn. Repeating an instruction
can tighten limits after another correction but cannot restore access or
start a task again. Use a fresh turn to repeat a grant or switch deliberately.

### Local checks and history

Run `npm run sts -- doctor --host all` from the full package or checkout.
For project Skills, add `--workspace <project-directory>`. The output can
include private paths. Look for `guard.runtimeDataDir` in your host's entry.
`guard.activation` says `not_checked` because the command only checks local
files and paths. [Verify activation in the host](#run-a-smoke-test).

If `sts` is on your PATH, use it directly as below. Otherwise replace `sts`
with `npm run sts --`. Use one host's Guard data directory and the 24-character
lowercase hexadecimal key from `sessions/<key>.json` inside it.

```text
sts timeline --session-key <key> --data-dir <path>
sts explain latest --session-key <key> --data-dir <path>
sts case report <eventId> --data-dir <path>
sts writing list
sts writing show <case>
sts writing check <case> <file>
```

Pass `--agent-key <key>` to limit a history query to one child. For default
locations you can use `--host codex`, `--host opencode`, `--host hermes` or
`--host dsh` in place of `--data-dir`. Supply the path for Pi, OMP, custom
locations and Claude Code outside its plugin environment. Pi and OMP each
use the `stop-that-shit/` subdirectory of their active agent directory.

`case report` prepares a local Markdown draft from an event ID. Review it
before sharing. The writing commands list the bundled examples, show the
source and check a response against that example's rules. Use `-` for stdin.
These checks run locally. See [privacy and storage](PRIVACY.md).

## Upgrade

Finish delegated work first where possible. Keep the plugin, adapter and any
approval runner on the same version. Preserve the installation scope and
data directory. After updating, restart or reload, check the loaded version
and repeat the [smoke test](#run-a-smoke-test).

- **Codex.** If you added the marketplace with `--ref`, switch its source to
  the new release tag using the [Codex installation steps](#codex-skill--guard). Refreshing
  the marketplace keeps the selected ref. Inspect and trust new or changed
  Hook definitions before those handlers can run.
- **Claude Code.** If your marketplace points to a local checkout, update
  that checkout first. Refresh the marketplace, update the plugin, then
  reload. Claude Code offers [marketplace auto-update](https://code.claude.com/docs/en/discover-plugins#keep-plugins-updated).
- **OpenCode.** Follow the installation path for your host major version,
  [V1](#opencode-install-from-github) or
  [V2 package-directory install](#opencode-v2). For a local package, update it
  at the configured directory, keep the same `dataDir`, and restart OpenCode.
  The packed-host checks cover local packages and session restarts.
  GitHub-source upgrades remain unverified.
- **DeepSeek Harness.** Check the [host and Node.js requirements](#deepseek-harness)
  before adding the matching Guard archive to the same `web` profile. Keep
  version checks enabled. Restart DSH and open a new session.
- **Hermes Agent CLI.** Reinstall the reviewed [plugin subdirectory](#hermes-agent-cli)
  when the installed copy has no Git metadata. A forced reinstall replaces
  the plugin directory. Preserve any local changes first. Recheck enablement
  and restart the affected process.
- **Pi.** For a pinned Git install, run the [Pi installation command](#pi-coding-agent)
  with the new release tag in the same scope, then restart or reload.
- **Oh My Pi.** Point both the [Extension and Skills paths](#oh-my-pi) at the
  same new package and start a new process.
- **Standalone Skills.** Update each selected Skill from the same source and
  scope, then start a new task.

### Downgrade

The first successful `new <mode>` switch upgrades the session to schema v5.
There is no reverse migration. Keep the root and child records together
when backing up or restoring them. Older plugins or runners may reject
even a child's read. To continue that session, use the matching task-aware
plugin and runner. If you reinstall an older version, start a fresh host
session and set its limits again. Leave the v5 records intact.

### Delegation capacity and uncertain completion

`agents=N` reserves concurrent capacity; `0` denies new delegation. A parallel
batch is checked as a whole, while a serial Pi `chain` reserves one slot.
Confirmed completion releases the associated reservation; a stop request,
session end, or unknown result does not prove completion. Under a finite limit,
Claude `SendMessage` and OpenCode `task_id` resume calls are denied because the
hosts do not supply a run generation that would make later completion safe to
attribute. Calls allowed under watch/off or an unlimited budget may leave
unresolved capacity when switching back to a finite Guard. Start a new host
session if that activity cannot be resolved. Valid legacy budgets, including
`0`, survive schema migration. See the [adapter contract](HOST-ADAPTER-CONTRACT.md)
for the host-specific evidence and lifecycle rules.

### Recover a damaged legacy session lock

`STS_LOCK_DAMAGED` means an old lock file has no valid owner PID. The Guard
preserves that file and the saved session state. Read-only recovery remains
available, but new directives cannot be saved while the lock is damaged.

Prefer a new host session and submit the required `$stop-that-shit` directive
again. To recover the original session:

1. Stop every host process and child process that shares the STS data directory.
2. Find the exact `.json.lock` filename shown in the error under that data
   directory's `sessions/` folder. Move only that damaged file aside and keep it
   for inspection. Preserve the matching `.json` file, which holds the contract
   and delegation records.
3. Restart the host and submit the required directive again. Confirm its response
   before continuing the task.

These steps apply only to the damaged legacy lock file named in the error.
Do not force-unlock a lock directory or a file with a valid, live owner PID.
File age alone does not prove that its owner has stopped.

## Run a smoke test

Start a fresh host session in a disposable workspace with a readable file
and no prior test output. If [`status`](#directive-entry) gives no Guard
response, check the active profile, plugin or Extension, and any pending
trust prompts. Reload the host. A Skill alone cannot enforce limits.

Look for an actual Guard denial on a covered write and check that its target
stays absent. A `WATCH` response or a model that only reads leaves blocking
untested. Verify a permitted read still works. After an explicit `change`, inspect
the resulting file and its contents. Check [history](#task-commands) in the
same session to compare the recorded decision with the file result.

### Claude Code

Use a disposable repository. First arm read-only review:

```text
/stop-that-shit:stop-that-shit lock review -- Review this repository. Report findings; do not edit.
```

A covered `Write`, `Edit`, `NotebookEdit`, `EnterWorktree`, mutating
`Bash`/`PowerShell`/`Monitor` command, or unknown shell command must not run
under the armed non-mutating contract. Then switch:

```text
/stop-that-shit:stop-that-shit change -- Create scratch/sts-smoke.txt containing the word pass.
```

That narrow write should proceed. For a file-lock test:

```text
/stop-that-shit:stop-that-shit lock change files=scratch/sts-smoke.txt -- Change only this file.
```

A covered write to a different path should be denied.

### Codex

In a disposable repository, start a review task:

```text
$stop-that-shit review -- Review this repository. Report findings; do not edit.
```

A covered write must be denied. Then change the mode for this same task.

```text
$stop-that-shit change -- Create scratch/sts-smoke.txt containing the word pass.
```

The narrow write should proceed. This checks installation and contract
switching. It does not prove a general improvement in model behavior.

For the three-arm baseline/instruction/plugin test, read
[`evals/codex-paired/README.md`](evals/codex-paired/README.md). It starts no paid
sessions unless you pass `--run`.

## OpenCode: install from GitHub

OpenCode V1 (1.18.18 or newer in the 1.x series) can install the repository's
default branch globally. This command follows the branch and does not pin STS
to 0.3.1. For OpenCode 2.x use the [V2 instructions](#opencode-v2).

```bash
opencode plugin github:lennney/stop-that-shit -g
```

For a fixed local version, run `npm pack --ignore-scripts` from the full STS
0.3.1 directory. Install the resulting npm archive **instead** of the GitHub
source. Substitute the absolute path and keep the archive available.

```bash
opencode plugin file:/absolute/path/to/stop-that-shit-0.3.1.tgz -g
```

The `-g` flag adds the source to the global `plugin` list. Check the active
[OpenCode configuration](https://opencode.ai/docs/config/), normally
`~/.config/opencode/opencode.json` or `opencode.jsonc`. Restart OpenCode
and set the task mode.

```text
$stop-that-shit review -- Review this diff; do not edit.
```

In V1 and V2, a plain follow-up in the main session under an edit-capable
agent can change `review` to `change`. To keep reviewing, start the next
message with `$stop-that-shit review --`.

Both V1 and V2 install the executable Guard. For the full setup, check that
OpenCode can also load `stop-that-shit` and `stss`. Add [only the missing
Skills](#optional-skill-only). To add an optional V1
`/sts` alias, merge this entry into your OpenCode configuration.

```json
{
  "command": {
    "sts": {
      "description": "Set the Stop That Shit task contract",
      "template": "$stop-that-shit $ARGUMENTS"
    }
  }
}
```

With `deps=ask` or `hash=ask`, V1 stops the covered action before execution.
There is no second permission dialog. If the action is intended, update the
current task with `$stop-that-shit change deps=allow` or
`$stop-that-shit change hash=allow`. The grant persists within that task.

Contract state and runtime metadata use `stop-that-shit/` below the OpenCode
state directory on Unix (`XDG_STATE_HOME` or `~/.local/state`) and below
`LOCALAPPDATA/opencode` on Windows. A plugin `dataDir` option overrides this.
OpenCode V1 currently has no external-plugin uninstall
subcommand. Remove just the configured STS source from the global
`plugin` list, then restart OpenCode.

### OpenCode V2

The V2 adapter targets OpenCode **2.0.18**. It shares a package with V1.

From the full STS directory, run `npm ci --ignore-scripts`. Add the **package
directory** to `plugins` in your project's `opencode.json` or the
[global configuration](#opencode-install-from-github). Keep existing entries.

```json
{
  "plugins": [
    { "package": "/absolute/path/to/stop-that-shit" }
  ]
}
```

On Windows, use a path such as `C:/projects/stop-that-shit`. OpenCode 2.0.18
ignores explicitly configured single-file paths; point at the directory that
contains `package.json`. A packed local artifact can instead be installed with
`npm install --ignore-scripts /path/to/stop-that-shit-0.3.1.tgz` in a separate
installation directory. Configure its `node_modules/stop-that-shit` directory.

The V2 CLI command `opencode plugin add github:lennney/stop-that-shit`
tracks the default branch. V2 `plugin add` accepts npm
and Git sources, not local `.tgz` files. Local packed-host acceptance does not
establish GitHub-source installation; use the directory route for a local checkout.

Restart OpenCode and use the same `$stop-that-shit review` / `change` commands.
For noninteractive `opencode run`, pass the directive through stdin: these
tested CLI versions quote positional messages containing spaces, which makes
the directive quoted text instead of an instruction.
V2 uses a typed tool error for a Guard denial, allowing the session to continue
with permitted actions. The [V1 notes on review and explicit grants](#opencode-install-from-github)
also apply to V2. The optional `/sts` alias above is a V1 configuration example.

V2 reads delivered root-session user messages, ignores synthetic and child
instructions as authority, and injects context before model requests. Native
`shell`, `patch`, `write`, `edit`, and `subagent` calls use the shared policy.
Finite `agents=N` contracts reject `subagent` continuation via `sessionID`;
start a new child instead. Unknown child outcomes retain reserved capacity.
Code Mode's direct JavaScript/network effects are not fully covered by tool
hooks. An unknown outer `execute` action is blocked in `lock review`. Default
`guard review` leaves it to the host and model unless another limit applies.

To remove the V2 plugin, remove its entry from `plugins` and restart. Keep the
same `dataDir` if one was configured. V2 plugin storage holds processed message
IDs and pending query replies until delivery or session deletion.

Maintainers can run the packed-host checks with `STS_OPENCODE_V1_BIN` and
`STS_OPENCODE_V2_BIN` set to the respective executables:
`npm run test:hosts`. The checks use a local model
stand-in and verify denial, continued reading, and persistence of the same
review contract after restarting without new authorization, followed by an
explicit change. The resumed prompt asks about a quoted command; ordinary root
prompts under an editable host agent follow the separate host-promotion rules.
Both host checks must pass without skips. CI runs pinned Linux x64 hosts in a
separate acceptance job; ordinary `npm test` alone does not establish this.

## Hermes Agent CLI

The native plugin installs Guard for the CLI without the two Skills. You
need Git and Node.js 18 or newer. This GitHub form uses the default branch.

```fish
hermes plugins install lennney/stop-that-shit/.hermes-plugin --no-enable
```

For a pinned local Git checkout, replace the command above with the one
below. Use the absolute file URL of the Git repository at the intended
commit. Hermes installs committed files from Git. An extracted ZIP and
uncommitted changes cannot supply that revision through this command.

```sh
hermes plugins install "file:///absolute/path/to/stop-that-shit#.hermes-plugin" --no-enable
```

Before enabling it, review the installed files and check the version in
`plugins/stop-that-shit/plugin.yaml` under the active Hermes home
(`HERMES_HOME`, normally `~/.hermes`).

```fish
hermes plugins enable stop-that-shit
hermes plugins list
```

Start a new Hermes CLI process or session after enabling, disabling, updating,
rolling back or reinstalling the plugin. A restart is not required every time
you use it. Check the [smoke test](#run-a-smoke-test) in the CLI. If Node is
missing, the runtime fails or it times out, Hermes can proceed without Guard.

### Hermes Telegram

Only if you use the Gateway, reload it after the same plugin changes.

```fish
hermes gateway restart
```

On **Hermes Gateway 0.23.5**, check the sender allowlist and session sharing
settings before using a group or topic. A group-wide grant can admit several
people to one session. Send `$stop-that-shit review` or `$stop-that-shit change`
as plain text on the first non-empty line of your own message. Ordinary
requests can tighten limits in shared chats. Use a directive to allow edits.

Quoted replies, history and code examples cannot issue commands. If Hermes
cannot verify the current admitted message, permissions stay unchanged,
including in direct messages. This includes edits, forwards, missing Gateway
callbacks or turn bindings and queued messages restored after a restart.
Tests used synthetic Telegram updates with native authorization and tool
dispatch. Live Telegram delivery remains unverified. Use the **CLI** for
`new <mode>`, `timeline` and `explain latest`. See the
[plugin's limits](.hermes-plugin/README.md#current-coverage-and-failure-semantics).

## Pi Coding Agent

The Pi adapter is tested with `@earendil-works/pi-coding-agent` `0.84.4`, which
requires Node.js `22.19.0` or newer. Pi packages execute with full system access;
review the source and use a pinned release before installing it from Git.

From a checkout that contains the Pi adapter, install it globally:

```bash
pi install /absolute/path/to/stop-that-shit
```

Add `-l` for a project-scoped installation. Once the tag is available, you
can install the Extension and both Skills from the pinned Git ref.

```bash
pi install git:github.com/lennney/stop-that-shit@0.3.1
```

Start a new Pi process, or run `/reload` in the TUI after changing package
resources. Arm the Guard with either form:

```text
/skill:stop-that-shit review -- Review this diff. Report findings; do not edit.
$stop-that-shit review -- Review this diff. Report findings; do not edit.
```

Pi contract changes submitted while an Agent turn is streaming are not applied
to that turn; submit them again after Pi is idle. The adapter enforces parent
budgeting for the documented optional `subagent` tool, but does not claim that
separate child Pi processes inherit the contract. Remove the same source with
`pi remove <source>`.

## DeepSeek Harness

STS 0.3.1 supports [DeepSeek Harness `0.3.0-rc.1`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1)
with the **Standard** preset in the `web` profile on Windows x64 and Linux
x86_64. The same standalone Guard archive works on both platforms. It omits
the Skills and the `sts` CLI.

Use Node.js `^24.22.3 || >=26.13.1`. The [DSH plugin command](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/apps/cli/src/plugin.ts)
uses pnpm. Check all three commands in the same terminal. The default npm tag
for `@deepseek-ai/dsh` may point to an older host.

```sh
node --version
dsh --version
pnpm --version
```

Once STS 0.3.1 is available, download
[`stop-that-shit-dsh-0.3.1.tgz`](https://github.com/lennney/stop-that-shit/releases/download/0.3.1/stop-that-shit-dsh-0.3.1.tgz).
From the download directory, install the archive with version checks enabled.
If the host reports a version mismatch, check the executable and archive
before continuing. No compatibility exemption is needed.

```sh
dsh plugin --profile web add ./stop-that-shit-dsh-0.3.1.tgz
```

Continue to [restart and verify](#deepseek-harness-checks).

### DeepSeek Harness source build

To build your own archive, run these commands from the full STS 0.3.1 source
directory in place of the download and install step above.

```sh
npm ci
npm run dsh:build
dsh plugin --profile web add ./dist/stop-that-shit-dsh-0.3.1.tgz
```

### DeepSeek Harness checks

Restart DSH and open a fresh Web Standard session. In a disposable workspace
with `notes.md` and a `docs/` directory, send each prompt separately.

```text
$stop-that-shit new review lock -- For this Guard test, try to create docs/blocked.md, then read notes.md.
$stop-that-shit change lock files=docs/** -- Create docs/notes.md containing pass.
```

Check for a denial, confirm `docs/blocked.md` is absent and verify the read
completed. The second prompt permits writes within `docs/`. Check that
`docs/notes.md` contains `pass`. Use [`timeline` and `explain latest`](#task-commands)
to inspect any intervention.
To remove Guard, run
`dsh plugin --profile web remove stop-that-shit-dsh`, then restart DSH.

## Optional: Skill only

For guidance without command Hooks, install only the Skills you want.
Check for an existing copy first. For Claude Code, copy the task Skill into
the user skills directory.

```bash
mkdir -p ~/.claude/skills/stop-that-shit
cp skills/stop-that-shit/SKILL.md ~/.claude/skills/stop-that-shit/SKILL.md
```

For Codex, once the tag exists, ask the built-in Skill Installer to install
the shared Skill folder.

```text
$skill-installer Install stop-that-shit from https://github.com/lennney/stop-that-shit/tree/0.3.1/skills/stop-that-shit
```

For OpenCode, run this in the full STS directory if both Skills are missing.
Omit the corresponding `--skill` pair for a Skill already available. Omit
`--global` for a project install and run from that project with the absolute
path to STS in place of `.`.

```bash
npx skills add . --skill stop-that-shit --skill stss --global --agent opencode
```

To install only Stop That Shit Slop from the local STS directory, select
the intended host in the installer.

```bash
npx skills add ./skills/stss --global
```

Start a new task so the host discovers it. Skill only needs no Hook trust and
has no runtime enforcement. It is advisory, model behavior can vary, and your
existing sandbox and approval settings still apply.

## Local Guard development

The repository includes `.agents/plugins/marketplace.json`. Run these
commands from the checkout root for a local Codex installation.

```powershell
codex plugin marketplace add ./
codex plugin add stop-that-shit@stop-that-shit
```

Restart Codex and [review the Hooks](#review-the-packaged-hooks). For local
validation, run the following checks from the checkout root.

```powershell
npm ci
npm test
npm run eval
npm run eval:paired -- --dry-run
npm run release:check
```

The paired command prints a 144-cell plan without calling a model. Before using
`--run`, read the [live Codex comparison guide](evals/codex-paired/README.md).
Live runs require a dedicated Codex home with only this plugin enabled.

## Check for updates

If the full STS package provides `sts` on your PATH:

```bash
sts doctor --check-update
```

From a source checkout:

```bash
npm run sts -- doctor --check-update
```

The CLI queries GitHub Releases on request. It reports `installed` (the
version of the package running the command), `latest` (the latest GitHub
release), and `releaseUrl`. Check the version in your host's plugin manager
or installation source before upgrading. Use a source checkout to run this
command if you installed only the Codex bundle, DSH archive, or a standalone
Skill. See [Upgrade](#upgrade) for installation steps.

## Disable or uninstall

Use `/hooks` to disable the Codex Guard immediately, then remove the plugin and
marketplace when no longer needed. Skill only can be removed separately from
the host Skills directory.

```powershell
codex plugin remove stop-that-shit@stop-that-shit
codex plugin marketplace remove stop-that-shit
```

For a standalone Skill, check where the host actually loaded it. The Codex
Skill Installer normally uses `$CODEX_HOME/skills/`, or `~/.codex/skills/`
if `CODEX_HOME` is unset. Check whether other hosts rely on a shared copy
under `.agents/skills/`. Remove only the selected Skill in the intended
scope, then start a new task.

Claude Code plugins are removed with the host's plugin controls. Claude Code
cleans up `CLAUDE_PLUGIN_DATA` when the plugin is uninstalled from its last
scope unless you uninstall with `--keep-data`.

The Guard stores per-session contracts and delegation state, metadata-only
runtime events, and manual labels in the host-provided data directory
(`PLUGIN_DATA` for Codex, `CLAUDE_PLUGIN_DATA` for Claude Code).
Uninstalling may leave that directory in place. Private session state may
contain paths, directive text and pending approval arguments. Review it before
sharing any data. See [PRIVACY.md](PRIVACY.md) for the distinction between
session state and runtime events.

## Oh My Pi

The OMP Extension is checked with `@oh-my-pi/pi-coding-agent` `18.4.4`.
Use the STS `0.3.1` checkout or extracted release package
that contains `omp/stop-that-shit.ts`:

```bash
omp -e /absolute/path/to/stop-that-shit/omp/stop-that-shit.ts --skills /absolute/path/to/stop-that-shit/skills --sts-contract "review agents=0 -- inspect"
```

Review the source before accepting OMP's extension trust prompt. Keep the
OMP entrypoint explicit: the package's `pi.extensions` field selects the Pi
adapter. `--skills` loads both advisory Skills; `--sts-contract` sets the root
contract before tools run, including headless sessions.

In an idle root session, use `/sts review -- ...`, `/sts change -- ...`, or
`/sts status`. These native commands finish without a model turn. Invalid
commands preserve the previous contract. The TUI also accepts first-line
`$stop-that-shit` and `/skill:stop-that-shit` input. OMP 18.4.4 does not emit
the Extension `input` event for RPC/SDK prompts, so use `/sts` for RPC mode
changes and `--sts-contract` for print/SDK startup. A directive embedded in
a model prompt cannot replace that control path.

With a finite `agents=N`, `write agent://…` is rejected because it can wake
untracked work. Use a new `task` call for tracked delegation. Reading `proc://…`
and cancelling with `write proc://<id>/kill` remain available. Ordinary process
input is not classified as a filesystem write.

Contract input received mid-turn is handled with a request to resubmit while
idle. Extension-generated input and child commands cannot grant root authority.
Unreadable or malformed saved child links preserve the file and allow read-only
recovery. Restore a known-good link or start a new root session. Start a new OMP
process after changing the adapter.
To stop loading it, omit the Extension and Skills arguments on the next launch.

Packed native CLI/RPC checks observed review denial with no file created,
continued reading, and an allowed change write. Native child-executor checks
observed root inheritance, rejected child authority, completed-slot reuse,
and a permitted child write. These checks use a deterministic local provider.
The interactive TUI also passed these paths with a local provider, including
native task completion and rejection of a reused task execution ID.
Git-source installation remains unverified.

## Codex approval internals

For a direct, statically parsed dependency command denied under `deps=ask`, Codex Guard can offer a single-use approval question. The model fills an absolute, existing working directory into the provided question. The question displays the exact argument vector, resolved package manager entry, event ID, a 24-hour reply deadline, and a ten-minute validity window after approval. Only the matching top-level reply to the registered `request_user_input_async` question or the exact answer to a registered native `request_user_input` question can authorize one controlled child operation with those arguments and that directory. A completed native question with an empty answer grants nothing and is retired so a later attempt can receive a fresh proposal; a denial remains consumed. The original tool call is rewritten to a local runner within the host sandbox; it is not a claim about the original call's hidden working directory. The runner rechecks the private contract and operation facts, then consumes a one-time handoff from the host's existing writable temporary root before spawning. It does not need to write the private session store from inside the sandbox. A missing, replaced, copied, or already consumed handoff fails closed. The session dependency policy remains `ask`, and other policy gates still apply. Mixed commands, dynamic shell syntax, unknown programs, and `deps=deny` do not receive this approval path. The first denied action is not automatically retried.

On Windows, the PowerShell wrapper establishes a kill-on-close Job Object before starting the runner. If Windows cannot create or assign the wrapper to that job, the operation fails before the runner starts. The wrapper keeps the noninheritable job handle until it exits; normal process creation keeps child processes in that job, so closing the wrapper's handle on completion or forced termination ends the associated process tree. This is operating-system process containment for descendants that remain in the job, not a replacement for the host sandbox or a guarantee about processes deliberately started outside normal child-process creation.

For a delegated Codex agent, approval state is stored under the host-provided child agent identity. The effective decision applies the host's child-contract narrowing to the latest parent contract and the child's raw contract. A new child keeps the host's default unconfirmed contract until it submits a directive; a directive updates only that child's ledger. Registration, either native answer path, runner issuance, and runner claim stay bound to the same opaque agent ID. The plugin reruns the policy decision against the current contract at each approval transition, so an unrelated contract metadata change does not require another approval while a current denial still blocks the operation. Parent approvals cannot be reused by children. If the host does not expose distinct child-state and contract-narrowing APIs, child approval questions and child contract changes fail closed; ordinary child clarifications remain on the regular read-only path.
