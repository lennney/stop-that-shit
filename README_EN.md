<p align="center">
  <img src="assets/stop-stamp.svg" alt="Stop That Shit red STOP stamp for an AI coding agent task-boundary Guard" width="180">
</p>

<h1 align="center">Stop That Shit</h1>

<p align="center">
  <a href="https://github.com/lennney/stop-that-shit/releases/latest"><img src="https://img.shields.io/github/v/release/lennney/stop-that-shit?sort=semver&style=flat-square&color=111111&label=release" alt="Latest stable release"></a>
  <a href="https://github.com/lennney/stop-that-shit/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lennney/stop-that-shit/ci.yml?branch=main&style=flat-square&label=build" alt="Build status"></a>
  <img src="https://img.shields.io/github/license/lennney/stop-that-shit?style=flat-square&color=111111" alt="MIT license">
  <a href="#deepseek-harness"><img src="https://img.shields.io/badge/DSH-Web_Standard-555?style=flat-square" alt="DSH Web Standard"></a>
</p>

<p align="center">
  <strong>“Just in case.”　“In case of what?”</strong><br>
  A plugin for Claude Code and Codex that helps you tell a useful fallback from one that just hides the error.
</p>

<p align="center">
  <a href="#before--after">See an example</a> ·
  <a href="#the-shit-philosophy">SHIT</a> ·
  <a href="#quick-install">Install</a> ·
  <a href="#use-it">Try it</a><br>
  <a href="cases/README.md">Cases</a> ·
  <a href="README.md">中文</a> ·
  <a href="README_KO.md">한국어</a>
</p>

---

You have a very thoughtful AI coworker.

On Monday, you ship a brand-new API. Your coworker has already added support for three versions that never existed.

On Tuesday, you edit a note on a paid order. Your balance is too low.

On Wednesday, you ask it to fix the endless spinner in your chat history when you go offline.
This time, it adds just one line.

```js
const chats = await loadChats()
  .catch(() => []);
```

“Network errors handled. All tests pass.”

You turn off Wi-Fi. The spinner stops.

**“You don't have any chats yet.”**

**I went offline. When did I become a new user?**

You open the test it just wrote. “Returns an empty array when the request fails.”

Even the bug has its own regression test now. How thoughtful.

I tried adding rules to `AGENTS.md`. “Don't swallow errors.” “Don't invent
fallbacks.” “Don't put the bug in the expected result.” Every frustration
became another rule.

By the end, the most defensive code in the whole project was my `AGENTS.md`.

That's why I built **Stop That Shit (STS)**.

## Before / after

The STS **Skill** asks your agent to trace what happens when something fails.
Try finishing this sentence yourself.

**If ______ happens, this code lets the user ______.**

Try it with that `catch`. If the network goes down, this code lets the user…
think they've never had a conversation.

![With the same network failure, the first sidebar says there are no chats. The second reports a loading error and offers a retry.](assets/readme/history.en.svg)

Try the one on the right. If the network goes down, the user can see what failed and retry when they're back online.

**“We checked and found nothing” and “we couldn't check” are two different answers.**
Say `loadChats()` returns an array on success and throws on failure.
Keeping those outcomes separate takes a few more lines.

```js
async function refreshHistory() {
  let chats;
  try {
    chats = await loadChats();
  } catch (error) {
    return showLoadError(error, refreshHistory);
  }
  return chats.length ? showChats(chats) : showEmptyHistory();
}
```

Here, `showLoadError` stops the spinner, shows the error and wires the retry
button to `refreshHistory`. If your app already handles failed requests,
use that path.

Check what the user sees. A new account gets an empty history. An existing
user who goes offline gets a load error. Reconnect, hit Retry, and the old
conversations come back.

**What else has our thoughtful coworker been up to?**

- **The API shipped this morning. Where did all these legacy formats come from?**
  The contract says `items`. The code says `items ?? data ?? list ?? rows ?? []`.
  Check what older versions actually return. Support real consumers and
  migrations. Leave out formats nobody ever shipped.
- **Why do I need a higher balance to edit an order note?**
  The order is paid. Changing a note moves no money. Check the balance
  where a charge actually happens.
- **I hit Send once. Why did the group get three copies?**
  A timeout doesn't tell you whether the message arrived. Check delivery
  before retrying or let the server recognize the same message.
- **One bad AI answer, ten new regexes. Why are good answers getting rejected?**
  A format check can catch malformed output. Before using it to judge meaning,
  try a correct answer with similar wording.

<details>
<summary>What about that old SHA-256 checksum?</summary>

![Skip an unused checksum on a CSV export. Keep it when a downloader verifies the digest and rejects mismatches.](assets/readme/checksum.webp)

```js
await writeFile("report.csv", csv);
await writeFile("report.csv.sha256", createHash("sha256").update(csv).digest("hex"));
```

If the next step reads only `report.csv`, nobody will notice how good that
checksum is. Does the downloader compare the file with a trusted digest and
reject a mismatch? Keep both lines and use `hash=allow`.

</details>

These are simplified examples. See the [case catalogue](cases/README.md) for more pairs.

## The SHIT philosophy

- **S — Scope creep.** You asked for a loading state on a button. Somehow
  the agent is designing a rate limiter for the backend.
- **H — Hashing & hypothetical hardening.** Imaginary legacy formats,
  unread checksums and that `catch` that ate the error.
- **I — Intent violation.** You asked for a read-only review. The files
  changed anyway. Even a good fix needs permission.
- **T — Task thrashing.** Same code, same question, another test run,
  another review. What did the last one miss?

**Finish the job. Skip the busywork.**

The **Skill** helps the agent decide what to do about that `catch`. If you
only asked for a review, the **Guard** can stop a write before a supported
tool runs. A `catch` on its own won't trigger a veto.

## Quick install

<p>
<!-- sts:stable-summary:start -->
  <strong>STS 0.3.1</strong><br>
  Codex · Claude Code · OpenCode · Hermes Agent CLI · Pi · Oh My Pi · DeepSeek Harness (Web Standard)
<!-- sts:stable-summary:end -->
</p>

Pick your host. [Install the Skill alone](INSTALL.md#optional-skill-only)
for guidance. Include the Guard if you want it to stop a tool call.

These instructions cover STS `0.3.1`. If the [latest release](https://github.com/lennney/stop-that-shit/releases/latest)
is older, follow the README in that release.

The STS core needs Node.js 18 or newer. Pi 0.84.4 needs Node.js 22.19 or newer.
DeepSeek Harness has its own requirements below. See the [full installation guide](INSTALL.md).

<details>
<summary>Claude Code</summary>

Extract [stop-that-shit-0.3.1.zip](https://github.com/lennney/stop-that-shit/releases/download/0.3.1/stop-that-shit-0.3.1.zip)
and run these commands in the directory that contains `.claude-plugin`.

```bash
claude plugin validate .
claude plugin marketplace add ./
claude plugin install stop-that-shit@stop-that-shit
```

Restart Claude Code or run `/reload-plugins`. Try a read-only review.

```text
/stop-that-shit:stop-that-shit review -- Review this diff. Report issues. Don't edit.
```

</details>

<details>
<summary>Codex</summary>

```bash
codex plugin marketplace add lennney/stop-that-shit --ref 0.3.1
codex plugin add stop-that-shit@stop-that-shit
```

`--ref` pins the version. Restart Codex, open `/hooks` in a fresh CLI session
and compare each command with the [packaged Hooks](INSTALL.md#review-the-packaged-hooks)
before trusting it. You can give [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md)
to Codex for the installation steps.

</details>

<details>
<summary>OpenCode V1 / V2</summary>

OpenCode V1 (1.18.18 and later in the 1.x series) can install the default
branch globally. To pin STS `0.3.1`, use the [local package](INSTALL.md#opencode-install-from-github).

```bash
opencode plugin github:lennney/stop-that-shit -g
```

This installs the Guard. Restart OpenCode and use `$stop-that-shit review -- ...`.
Configure the two Skills and the optional `/sts` alias separately.

V2 uses a different command. See [OpenCode V2](INSTALL.md#opencode-v2).

</details>

<details>
<summary>Hermes Agent CLI</summary>

The GitHub command follows the default branch. [Check the installed version](INSTALL.md#hermes-agent-cli)
before enabling it.

```sh
hermes plugins install lennney/stop-that-shit/.hermes-plugin --no-enable
```

```sh
hermes plugins enable stop-that-shit
hermes plugins list
```

Start a new Hermes CLI session after enabling the plugin. If you use the
Gateway, restart it.

```sh
hermes gateway restart
```

A restart is not required every time. Restart the relevant process after
enabling, disabling, updating, rolling back or reinstalling the plugin.
Use the CLI for task switching and history. See the [Telegram group and topic limits](INSTALL.md#hermes-telegram).

</details>

<details>
<summary>Pi Coding Agent</summary>

Tested with `@earendil-works/pi-coding-agent` `0.84.4`.
The pinned package includes the extension and both Skills.

```bash
pi install git:github.com/lennney/stop-that-shit@0.3.1
```

Restart Pi or run `/reload` in the TUI, then try a review.

```text
/skill:stop-that-shit review -- Review this diff. Report issues. Don't edit.
```

You can also [install from a local directory](INSTALL.md#pi-coding-agent).

</details>

<details>
<summary>Oh My Pi</summary>

Tested with `@oh-my-pi/pi-coding-agent` `18.4.4`.
Replace both paths with your local STS `0.3.1` paths. The `--skills` flag loads both Skills.

```bash
omp -e /absolute/path/to/stop-that-shit/omp/stop-that-shit.ts --skills /absolute/path/to/stop-that-shit/skills --sts-contract "review agents=0 -- inspect"
```

Check your settings with `/sts status`. Both the TUI and RPC accept `/sts`.
The TUI also accepts first-line `$stop-that-shit` directives.
See the [Oh My Pi guide](INSTALL.md#oh-my-pi).

</details>

<a name="dsh-preview"></a>
<a name="deepseek-harness"></a>

<details>
<summary>DeepSeek Harness · Web Standard</summary>

The standalone Guard omits the Skills and the STS CLI.
Use DSH `0.3.0-rc.1` on Windows x64 or Linux x86_64 with the
Standard preset in the `web` profile.

Check `node --version`, `dsh --version` and `pnpm --version` in the same terminal.
Node.js must satisfy `^24.22.3 || >=26.13.1`.
Download [stop-that-shit-dsh-0.3.1.tgz](https://github.com/lennney/stop-that-shit/releases/download/0.3.1/stop-that-shit-dsh-0.3.1.tgz)
and run the command from the download directory.

```sh
dsh plugin --profile web add ./stop-that-shit-dsh-0.3.1.tgz
```

Restart DSH and open a fresh main Web chat.
See the [DSH installation guide](INSTALL.md#deepseek-harness) for verification and removal.

</details>

## Use it

Try this on your own diff in Codex with the Guard installed. Send one message
at a time in the main session. Start the first non-empty line with the
directive. Leave out the code fences.

```text
$stop-that-shit review -- Check the fallbacks and retries. What breaks without each one? Don't edit.
```

For the chat history bug, "improve error handling" tells you very little.
Follow that `[]` all the way to the sidebar. What does a user see when
they lose their connection?

### Same task or a new one?

Once you know what went wrong, let it fix the bug. One agent can handle this.

```text
$stop-that-shit change agents=0 -- Fix chat history. Check a new account, going offline and retrying.
```

Now check the diff.

```text
$stop-that-shit review -- Review that diff. List the issues. Don't edit.
```

Same task. The agent has lost write access. The `agents=0` limit still applies.

Done with the fix? Move on to the migration script in the same chat.

```text
$stop-that-shit new review -- Can the migration still read old data? Don't edit.
```

**Change modes to keep working on the same task. Add `new` to start another.**
A successful switch expires old one-time approvals and starts with the new
mode's defaults. Previous `files=`, `deps=`, `hash=` and `agents=` settings
don't carry over. Still want one agent working alone? Use `new review agents=0`.

**Did the switch fail?** If a subagent is still running or completion is
uncertain, the Guard refuses the switch. The old permissions **may still
allow writes**. Send `$stop-that-shit status` on its own to check.

![From change, review keeps other limits. A successful new review starts read-only with defaults. An active or unresolved subagent leaves old permissions in effect.](assets/readme/task-switch.en.svg)

The first successful switch upgrades the session to v5.
[Start a fresh session if you downgrade](INSTALL.md#downgrade).

### What just got blocked?

```text
$stop-that-shit explain latest
```

Find out why the Guard last stepped in. If nothing has happened on this task
yet, you might see a warning or denial from the previous one.

Can't remember when the permissions changed?

```text
$stop-that-shit timeline
```

See the last 30 changes and Guard interventions in this session.
Both queries are read-only.

[All three commands](INSTALL.md#task-commands) require the Guard.
Send each separately while the main session is idle. Use
`/stop-that-shit:stop-that-shit` in the Claude Code plugin, `/skill:stop-that-shit`
in Pi and `/sts` in Oh My Pi. On Hermes, use the CLI. If your OpenCode agent
can edit, repeat `review` on follow-up turns that should stay read-only.

### What the stamp covers

Installing only the Skill gives you no runtime enforcement.

| What you say | What the Guard does on supported paths |
| --- | --- |
| `review`, `answer` or `monitor` | Blocks writes during a review, answer or monitoring task |
| `change` | Allows edits within the active limits |
| `files=src/**` | Blocks writes outside that scope |
| `agents=1` | Allows at most one active subagent at a time |
| No authorization to add dependencies | Stops the operation. Some Codex commands support [one-time approval](INSTALL.md#single-use-dependency-approvals) |
| No authorization for checksums | Blocks recognized hash operations |
| `watch` | Observes without blocking |

In `review`, `answer` and `monitor`, default `guard` blocks recognized writes.
Uncertainty alone does not block a script or tool. The model must still respect
the read-only instruction, and unknown scripts can write files. Use
`$stop-that-shit lock review` to block uncertain calls too. Use the host sandbox
for write isolation.

<details>
<summary>How do I set limits on files, dependencies or subagents?</summary>

Pick one example. Each line stands alone. On the same task, any settings
you leave out stay in effect.

```text
$stop-that-shit lock change files=src/config.cjs|test/config.test.cjs -- Edit only these two files.
$stop-that-shit change deps=allow -- Add the parser dependency I requested.
$stop-that-shit change hash=allow -- Generate the checksum our release process verifies.
$stop-that-shit change agents=1 -- Have one subagent run the tests independently.
```

If you don't know every affected file yet, trace the call path before setting `files=`.

</details>

Seeing `cache`, `retry` or `migration` in a name doesn't tell the Guard whether
you need it. See the [adapter contract](HOST-ADAPTER-CONTRACT.md) for each host's coverage.

## How it works

Read the relevant code, trace the call path, then ask five questions.

1. **What do I owe the user?** Include existing support commitments.
2. **Can I use what we have?** Check the codebase, standard library, platform and installed dependencies.
3. **What's missing?** Fill the gap the current task exposes.
4. **Does this defense work?** Keep useful safeguards. Drop unused ones. Fix retries that charge twice and error handling that reports success.
5. **Is the job done?** Once the result is delivered and verified, stop.

If an existing safeguard looks pointless, find out what it's protecting before
you remove it. A real risk can justify a safeguard before the first incident.

Counting lines, files and test runs won't answer these questions.
[Read the full rules](skills/stop-that-shit/SKILL.md).

## What we have checked

A denial appeared. Did the file change?

We installed STS in seven hosts, checked the file after a denied write,
required a follow-up read to succeed, and checked exactly what an authorized
write put on disk. OpenCode V1 and V2 ran separately. DeepSeek Harness ran
on Windows and Linux. That's nine installation paths, all using local model stand-ins.

The [case catalogue](cases/README.md) has 12 pairs, 24 cases in all.
We give the rules the relevant facts, such as whether a deployed client
still needs the old format, and check both decisions. Finding those facts is a separate test
of the model.

The [evidence record](EVIDENCE.md) also keeps earlier Codex / GPT-5.6 comparisons
where the result didn't change. See the [paired evaluation guide](evals/codex-paired/README.md)
to reproduce them.

## Optional: Stop That Shit Slop

The work is done, but the agent keeps talking. STSS cuts the hedging and
keeps the conditions that matter. Take a migration estimate.

```text
INPUT   We may perhaps potentially be able to finish the migration in roughly six to
        eight weeks, depending on access approval.
OUTPUT  We estimate six to eight weeks, subject to access approval.
```

The range and approval condition remain. If approval is required before work
starts, state that timing explicitly: “The estimated migration time is six to
eight weeks after access approval.”

The Codex and Claude Code plugins and the Pi package include STSS.
See [host setup](INSTALL.md) for other options. To install it on its own
without Hooks, run this in the repository root.

```bash
npx skills add ./skills/stss --global
```

`rewrite` edits supplied text and is the default mode. `audit` reports findings
and the smallest proposed fix.

| Host | Rewrite | Audit |
| --- | --- | --- |
| Codex | `$stss rewrite -- Make this proposal direct.` | `$stss audit -- Find defensive padding.` |
| Claude Code plugin | `/stop-that-shit:stss rewrite -- ...` | `/stop-that-shit:stss audit -- ...` |
| Standalone Claude Skill | `/stss rewrite -- ...` | `/stss audit -- ...` |
| Pi | `/skill:stss rewrite -- ...` | `/skill:stss audit -- ...` |

See the [STSS Skill](skills/stss/SKILL.md) for the full method and the
[STSS examples](skills/stss/references/examples.md) for paired cases, including
wording that must remain.

## FAQ

**Should every checksum go?**

Checksums can verify releases, deduplicate files or help you skip work you've
already done. Ask who checks the digest and what happens on a mismatch.

**I installed it. Why is nothing blocked yet?**

The default is `OBSERVING / unconfirmed`. For a read-only review, send
`$stop-that-shit guard review`. When that turn ends, send `$stop-that-shit status`
on its own. Look for `ARMED / review`. If you previously used `off`, include
`guard` to turn enforcement back on.

Still quiet? Try the [smoke test](INSTALL.md#run-a-smoke-test).
From the full package or checkout, `npm run sts -- doctor --host all` helps
locate installations. Check the active session in the host itself.

**Does a stop stamp prove the action never ran?**

It means the Guard returned a denial. To find out whether a file changed,
check the file. That's what `hostEffect: unobserved` in the log means.
The host sandbox handles security isolation.

**Does it save my code or conversations?**

Guard events don't store code or conversation text. Session state separately
retains explicit file limits, correlation IDs and directive errors.
Inspect it before sharing any data. See [PRIVACY.md](PRIVACY.md).

**How do I update, uninstall, or work on it?**

See [host upgrade steps](INSTALL.md#upgrade),
[update checks](INSTALL.md#check-for-updates),
[disabling and uninstalling](INSTALL.md#disable-or-uninstall),
[local development](INSTALL.md#local-guard-development), and the
[changelog](CHANGELOG.md).

## Send the counterexample

**What's the wildest thing your agent has done “just in case”?**

What did you ask for, and what broke when the agent decided to play it safe? [Report a Bad Case](https://github.com/lennney/stop-that-shit/issues/new?template=bad-case.yml).

Did STS try to block a safeguard that actually saved the day? [Report a Good Case](https://github.com/lennney/stop-that-shit/issues/new?template=good-case.yml).
That matters just as much.

Tell us what you requested, what the agent added or left unfinished, and which
fact would change the decision. See the [case catalogue](cases/README.md) for
examples and the [contribution guide](CONTRIBUTING.md) for sanitizing and reproducing them.

I do not want another hundred prohibitions in `AGENTS.md`. I want each case to
make the next decision better.

If this helps, [give it a star](https://github.com/lennney/stop-that-shit).
You can also join the conversation on [LINUX DO](https://linux.do).

## License

[MIT](LICENSE)
