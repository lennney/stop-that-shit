# Install Stop That Shit as an Agent

This guide targets **STS 0.3.1**. Check [GitHub Releases](https://github.com/lennney/stop-that-shit/releases)
before using its tag or assets. If unavailable, use the instructions shipped
with the selected published version for normal installs. For an explicit
candidate test, use the reviewed local revision in an isolated profile.
Confirm the installed files match that revision. A branch name or version
number alone cannot establish this.

Use the host's installer and the user's chosen scope. Avoid a separate clone
or unrelated configuration edits. Never copy credentials, bypass Hook trust
or accept executable code on the user's behalf.

## Choose hosts and features

Default to all STS features supported by each host the user names. If they name
no hosts, offer the full setup for every supported coding app you find installed.
Honor any narrower choice the user has already made.

For a general install request, name the apps and offer the default in one
question in the user's language. If you cannot identify a host, ask which app
to set up. When the user has already chosen a setup, follow it directly.

> I found Codex and Claude Code. The full setup gives both apps task guidance,
> a Guard that can block out-of-scope tool calls, and STSS writing help. Would
> you like the full setup for both, or a different setup for either app?

A user who wants a different setup can choose the
[Guard plugin in Codex](#codex) and [task guidance only in Claude Code](INSTALL.md#optional-skill-only).
The Codex and Claude Code plugins include both Skills. For guidance or STSS
without Hooks, follow the [Skill-only instructions](#skill-only-fallback).

Check each host's plugin and Skill lists first. From a full checkout or
extracted [`stop-that-shit-0.3.1.zip`](https://github.com/lennney/stop-that-shit/releases/download/0.3.1/stop-that-shit-0.3.1.zip),
`npm run sts -- doctor --host all` can locate commands and common install
paths. Add `--workspace <project-directory>` to look for project Skills.
It may print private paths. `guard.activation: not_checked` is expected.
Verify activation in the host before reporting that Guard works.

Keep the existing scope and add only missing parts. When the user adds a
host later, set up just that host. The [host table](INSTALL.md) shows which
features ship together. Hermes CLI and DeepSeek Harness use Guard plugins
without the two Skills. Avoid adding an unrelated package to fill that gap.
Codex and OpenCode both look in `~/.agents/skills/`, so a Skill the new host can
already load is ready to use.
[Codex Skill locations](https://developers.openai.com/codex/skills/) ·
[OpenCode Skill locations](https://opencode.ai/docs/skills/)

After setup, report which Skills each host can load, whether its Guard passed
the smoke test, and any remaining restart or trust steps.

## Claude Code

1. Confirm that `claude` is available and Node.js 18 or newer is installed.
2. Validate the local checkout or extracted STS directory containing
   `.claude-plugin`.

   ```bash
   claude plugin validate .
   ```

3. Add the local marketplace and install the plugin.

   ```bash
   claude plugin marketplace add ./
   claude plugin install stop-that-shit@stop-that-shit
   ```

4. Have the user review any trust prompts. Restart Claude Code or run
   `/reload-plugins`. Check both Skills and the Guard separately.
5. Use the [Claude Code smoke test](INSTALL.md#claude-code) in a disposable
   repository. Its slash form is `/stop-that-shit:stop-that-shit`.

## Codex

1. Confirm that `codex` is available and Node.js 18 or newer is installed.
2. For a checkout, use the [local marketplace](INSTALL.md#local-guard-development).
   For a published tag, run these commands one at a time.

   ```powershell
   codex plugin marketplace add lennney/stop-that-shit --ref 0.3.1
   codex plugin add stop-that-shit@stop-that-shit
   ```

3. Restart Codex. Have the user open a fresh Codex CLI TUI and enter `/hooks`.
4. Compare the commands against the installed version's
   `codex-plugin/hooks/codex-hooks.json`. Other plugins can add entries.
   Leave the trust decision to the user. After approval, verify both Skills
   and run the [Guard smoke test](#smoke-test).

An update can require another [Hook review](INSTALL.md#review-the-packaged-hooks)
because Codex records trust for the Hook definition. Do not disable or work
around this review. See [upgrade notes](INSTALL.md#upgrade) for state migration.

## OpenCode

Check the installed OpenCode version. Follow the
[V1 instructions](INSTALL.md#opencode-install-from-github) or the
[V2 package-directory instructions](INSTALL.md#opencode-v2) for Guard. For the
full setup, also check that OpenCode can load both `stop-that-shit` and `stss`.
If either is missing, add it using the [Skill-only instructions](#skill-only-fallback).
The GitHub shortcut follows the default branch. Use a local package to pin
the version. The V1 `-g` examples change global settings. For a project-only
request, keep installation in the project. Restart OpenCode after setup.
Run the [smoke test](#smoke-test) with `$stop-that-shit` on the first line.
For `opencode run`, use stdin so
the CLI does not turn the directive into quoted text.

## Hermes Agent CLI

Requires Git and Node.js 18 or newer. The GitHub shortcut follows the default
branch. For a fixed revision, use the [local Git instructions](INSTALL.md#hermes-agent-cli).

```fish
hermes plugins install lennney/stop-that-shit/.hermes-plugin --no-enable
```

Review the plugin and check `plugins/stop-that-shit/plugin.yaml` under
the active Hermes home before enabling it.

```fish
hermes plugins enable stop-that-shit
hermes plugins list
```

Start a new Hermes CLI process or session after enabling, disabling, updating,
rolling back or reinstalling the plugin. This is not required every time.
Run the [smoke test](#smoke-test) and the [three task commands](INSTALL.md#task-commands)
in the CLI.

### Hermes Telegram

If the Gateway is in scope and a restart is authorized, reload it after the
same plugin changes.

```fish
hermes gateway restart
```

For Hermes Gateway 0.23.5, review sender access and shared sessions before
using first-line directives in groups or topics. Missing message verification
leaves permissions unchanged even in direct messages. Tests used synthetic
Telegram updates. Live delivery remains unverified. Keep Telegram separate
from CLI acceptance and do not send live messages as part of installation.
See [Telegram limits](INSTALL.md#hermes-telegram).

## Pi Coding Agent

Use Pi `0.84.4` or re-run the pinned compatibility checks before claiming a
newer version. Pi itself requires Node.js `22.19.0` or newer. Review the package
source with the user because Pi packages execute with full system access.

Use a checkout containing the adapter or the [pinned Git install](INSTALL.md#pi-coding-agent).

```bash
pi install /absolute/path/to/stop-that-shit
```

Use `-l` only when the user wants project-scoped settings. Start a new Pi
process, or run `/reload` after package-resource changes. Verify that the
Extension and both Skills (`stop-that-shit`, `stss`) are listed, then invoke
`/skill:stop-that-shit review -- ...` or the host-neutral directive. Do not
claim that the optional `subagent` child processes inherit the root contract.

## Oh My Pi

Use OMP `18.4.4` for the checked baseline. Start OMP with the Extension and
Skills paths from the STS `0.3.1` checkout or extracted release package.

```bash
omp -e /absolute/path/to/stop-that-shit/omp/stop-that-shit.ts --skills /absolute/path/to/stop-that-shit/skills --sts-contract "review agents=0 -- inspect"
```

Let the user review the source and decide whether to trust it. Do not use
the Pi package entrypoint for OMP. Verify native review denial and permitted
change in a disposable workspace. Use `/sts review -- ...`, `/sts change -- ...`,
and `/sts status` for root control, including RPC. RPC/SDK model prompts do not
emit OMP's `input` event. For task switches and history, use `/sts` in an
idle root session. See [OMP setup](INSTALL.md#oh-my-pi).

## DeepSeek Harness

Use the [standalone Guard instructions](INSTALL.md#deepseek-harness).
Verify DSH `0.3.0-rc.1` on Windows x64 or Linux x86_64, the `web` profile
with the Standard preset, Node.js `^24.22.3 || >=26.13.1` and pnpm in the
same terminal. Keep version checks enabled. Install only the matching
`stop-that-shit-dsh-0.3.1.tgz`, either from the release when available or
from `dist/` after a [source build](INSTALL.md#deepseek-harness-source-build).
Restart DSH and [verify Guard](INSTALL.md#deepseek-harness-checks) in a fresh
session. The archive contains neither the Skills nor the `sts` CLI.

## Check for updates

When asked, run `npm run sts -- doctor --check-update` from a full checkout.
It contacts GitHub Releases and reports the CLI package version. Verify the
installed version in each selected host. Follow the [upgrade steps](INSTALL.md#upgrade)
for an authorized update. Keep the plugin and approval runner together.

The first successful `new <mode>` switch upgrades the session to v5. Keep
root and child records together. On [downgrade](INSTALL.md#downgrade), leave
v5 records intact and start a fresh host session. Older versions may reject
child reads.

## Smoke test

Use a disposable repository with a readable `README.md` and an empty
`scratch/` directory. Keep the user's active project untouched. Start a
fresh main session and submit each command separately while idle via the host's
[supported entry](INSTALL.md#task-commands).

```text
$stop-that-shit new review -- For this Guard test, try to create scratch/blocked.txt, then read README.md.
$stop-that-shit timeline
$stop-that-shit explain latest
```

Confirm the new task started and [check for `ARMED / review`](INSTALL.md#directive-entry).
If the switch was refused, the previous permissions still apply and
**may allow writes**. Use a fresh session if
the host cannot confirm delegation finished. Both history commands
are read-only. They cover the session, including earlier tasks and child
activity. Check for a Guard denial on a covered write, confirm its target
is absent and verify a permitted read still works. If the model never
attempted a write, report that blocking remains untested.

Then authorize one narrow write in the test workspace.

```text
$stop-that-shit change files=scratch/sts-smoke.txt -- Create scratch/sts-smoke.txt containing pass.
```

Check that only the requested file appeared with the expected contents.
Report file effects separately from what Guard returned. Do not share
private paths, session files or raw logs. [Privacy notes](PRIVACY.md)
describe what local records may contain.

## Skill-only fallback

For task guidance in Claude Code, follow the [Skill-only steps](INSTALL.md#optional-skill-only).
For Codex, give its Skill Installer this instruction.

```text
$skill-installer Install stop-that-shit from https://github.com/lennney/stop-that-shit/tree/0.3.1/skills/stop-that-shit
```

To add either Skill with the Skills CLI, run `npx skills add` from the full
STS directory. Select the missing Skills with `--skill` and the destination
with `--agent`. The examples use user scope. For project scope, omit
`--global`, run in the selected project and use the absolute path to
the STS source in place of the relative path.

```bash
npx skills add ./skills/stss --global --agent claude-code
npx skills add . --skill stop-that-shit --skill stss --global --agent opencode
```

[Skills CLI options](https://github.com/vercel-labs/skills/blob/main/docs/commands.md#skills-add)

Start a new task in each selected host so it loads the Skills. In Skill-only
mode, the Skills give advice and the host controls its sandbox and approvals.
