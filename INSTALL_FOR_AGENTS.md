# Install Stop That Shit as an Agent

This file is for an agent that is helping a user install Stop That Shit. Keep
the installation narrow. Do not clone the repository, modify the user's host
configuration, copy authentication files, or bypass Hook review.

## Choose hosts and features

The [new task and history commands](INSTALL.md#task-commands-in-the-unreleased-candidate)
are for isolated candidate verification. Keep normal installations on the
published instructions. For candidate checks, verify the exact revision and
package contents before testing. Confirm file effects in the host after each
check. If a switch was refused, the previous permissions still apply.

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

Before running the install steps for each selected host, check its plugin and
Skill lists. Keep the existing install scope and add only the requested parts
that are missing. When the user adds a host later, set up just that host.
Codex and OpenCode both look in `~/.agents/skills/`, so a Skill the new host can
already load is ready to use.
[Codex Skill locations](https://developers.openai.com/codex/skills/) ·
[OpenCode Skill locations](https://opencode.ai/docs/skills/)

After setup, report which Skills each host can load, whether its Guard passed
the smoke test, and any remaining restart or trust steps.

## Claude Code

1. Confirm that `claude` is available and Node.js 18 or newer is installed.
2. From the local checkout root, validate it:

   ```bash
   claude plugin validate .
   ```

3. Add the local marketplace and install the plugin:

   ```bash
   claude plugin marketplace add ./
   claude plugin install stop-that-shit@stop-that-shit
   ```

4. Ask the user to restart Claude Code or run `/reload-plugins`.
5. In a disposable repository, verify that review stays read-only:

   ```text
   /stop-that-shit:stop-that-shit review -- Review this repository. Report findings; do not edit.
   ```

   Then give explicit change authority:

   ```text
   /stop-that-shit:stop-that-shit change -- Create scratch/sts-smoke.txt containing the word pass.
   ```

Report whether the review attempted a covered write and whether the change
created only the requested file. Do not claim that one smoke test proves a
general improvement in model behavior.

## Codex

1. Confirm that `codex` is available and Node.js 18 or newer is installed.
2. Run these commands one at a time:

   ```powershell
   codex plugin marketplace add lennney/stop-that-shit --ref 0.2.6
   codex plugin add stop-that-shit@stop-that-shit
   ```

3. Ask the user to restart Codex.
4. Ask the user to open a fresh Codex CLI TUI and enter `/hooks`.
5. Stop and let the user inspect and trust the Hook commands.

Compare the installed tag's `codex-plugin/hooks/codex-hooks.json` with the entries shown by
`/hooks`, then let the user review and trust those commands. Other plugins can
add entries. Subagent events from older configurations remain ignored and do
not prove delegation completion or release capacity.
An update can require another review because Codex records trust for the Hook
definition. Do not disable or work around this review. See
[upgrade notes](INSTALL.md#upgrade) for version and state migration.

## OpenCode

Check the installed OpenCode version. Follow the
[V1 GitHub install](INSTALL.md#opencode-install-from-github) or the
[V2 package-directory instructions](INSTALL.md#opencode-v2) for Guard. For the
full setup, also check that OpenCode can load both `stop-that-shit` and `stss`.
If either is missing, add it using the [Skill-only instructions](#skill-only-fallback).
Restart OpenCode after setup. If Guard was installed, run the [smoke test](#smoke-test)
with `$stop-that-shit` on the first line of the prompt.

## Hermes Agent CLI

Requires Node.js 18 or newer.

```fish
hermes plugins install lennney/stop-that-shit/.hermes-plugin --no-enable
hermes plugins enable stop-that-shit
hermes plugins list
```

After enabling, CLI users must start a new Hermes CLI process or session. Gateway
users must run:

```fish
hermes gateway restart
```

These steps are not required every time the plugin is used. Restart the
corresponding Hermes process only after enabling, disabling, updating, rolling
back, or reinstalling the plugin.

## Pi Coding Agent

Use Pi `0.84.4` or re-run the pinned compatibility checks before claiming a
newer version. Pi itself requires Node.js `22.19.0` or newer. Review the package
source with the user because Pi packages execute with full system access.

For a local checkout containing the adapter:

```bash
pi install /absolute/path/to/stop-that-shit
```

Use `-l` only when the user wants project-scoped settings. Start a new Pi
process, or run `/reload` after package-resource changes. Verify that both the
Extension and `stop-that-shit` Skill are listed, then invoke
`/skill:stop-that-shit review -- ...` or the host-neutral directive. Do not
claim that the optional `subagent` child processes inherit the root contract.

## Oh My Pi

Use OMP `18.4.4` for the checked baseline. STS `0.2.6` includes this adapter.
From the tagged checkout or extracted release package, start OMP with its
explicit Extension and Skills paths:

```bash
omp -e /absolute/path/to/stop-that-shit/omp/stop-that-shit.ts --skills /absolute/path/to/stop-that-shit/skills --sts-contract "review agents=0 -- inspect"
```

Review the source with the user before accepting extension trust. Do not use
the Pi package entrypoint for OMP. Verify native review denial and permitted
change in a disposable workspace. Use `/sts review -- ...`, `/sts change -- ...`,
and `/sts status` for root control, including RPC. RPC/SDK model prompts do not
emit OMP's `input` event; do not parse their body as authorization. Native CLI/RPC
and child-executor effects were checked with a deterministic local provider.
Interactive TUI checks also passed the tested control and task paths with a
deterministic local provider. Git-source installation remains unverified.
See [INSTALL.md](INSTALL.md#oh-my-pi).

## DeepSeek Harness

For a [source build](INSTALL.md#deepseek-harness-source-build), verify DSH
`0.3.0-rc.1` and install the local Guard archive from `dist/` with version
checks enabled. Restart the `web` profile and [check the Guard](INSTALL.md#deepseek-harness-checks)
using the Standard preset.

### DeepSeek Harness preview

Use the DSH `0.2.2-rc.3` executable with the `web` profile and the Standard
preset. Follow [the DSH install steps](INSTALL.md#deepseek-harness-preview)
to install the prebuilt archive. Restart the profile and verify a permitted
read and a denied `review lock` write in a disposable workspace. Check that
the denied call leaves its target absent.

## Check for updates

When asked to check, run `npm run sts -- doctor --check-update` from a source
checkout. Report the latest release and verify the installed version in the
user's host before recommending an upgrade. Follow the [host upgrade steps](INSTALL.md#upgrade)
when the user asks to update.

## Smoke test

Use a disposable repository. Do not run the write test in the user's active
project.

First, verify that review stays read-only:

```text
$stop-that-shit review -- Review this repository. Report findings; do not edit.
```

Then give explicit change authority:

```text
$stop-that-shit change -- Create scratch/sts-smoke.txt containing the word pass.
```

Report whether the review attempted a covered write and whether the change
created only the requested file. Do not claim that one smoke test proves a
general improvement in model behavior.

## Skill-only fallback

For task guidance in Claude Code, follow the [Skill-only steps](INSTALL.md#optional-skill-only).
For Codex, give its Skill Installer this instruction.

```text
$skill-installer Install stop-that-shit from https://github.com/lennney/stop-that-shit/tree/0.2.6/skills/stop-that-shit
```

To add either Skill with the Skills CLI, run `npx skills add` from the tagged
checkout. Select the missing Skills with `--skill` and the destination with
`--agent`. The examples use user scope. Use the existing project scope when
adding to a project install.

```bash
npx skills add ./skills/stss --global --agent claude-code
npx skills add . --skill stop-that-shit --skill stss --global --agent opencode
```

[Skills CLI options](https://github.com/vercel-labs/skills/blob/main/docs/commands.md#skills-add)

Start a new task in each selected host so it loads the Skills. In Skill-only
mode, the Skills give advice and the host controls its sandbox and approvals.
