# Evidence

## Hook startup and compatibility

Version: 0.3.1 Hook startup and compatibility
Release target: https://github.com/lennney/stop-that-shit/releases/tag/0.3.1

The defensible 0.3.1 claim is: Claude Code can skip result hooks for ordinary
reads while keeping the pre-use check. Codex loads fewer files per invocation.
Neither change needs a separate launcher or a host patch.

We compared the optimization with commit `9abdc96` before the version bump.
Across 201 synthetic Codex and Claude Code events, responses and stored state
matched after normalizing timestamps and generated IDs. Claude hook starts
fell from 101 to 67. Codex hook starts stayed at 70.

On Windows, six runs per build used local model responses, three reads and
three denied writes per run. Median CLI time fell from 8.29 to 7.36 seconds
on Claude Code 2.1.337. Codex 0.179.0 improved in only three runs and its
90th percentile step time increased. These checks do not establish a general
Codex speedup or predict time spent waiting for a remote model.

## Task switching and Guard history

Version: 0.3.0 Task switching and Guard history
Release target: https://github.com/lennney/stop-that-shit/releases/tag/0.3.0

The defensible 0.3.0 claim is: on the installed paths below, a main-session
user can start a separate task, inspect recent changes and ask why Guard
last intervened. A successful switch expires the old one-time grants.
If delegation prevents a switch, the old permissions remain in force.

### Installed hosts

We ran the same 0.3.0 candidate through nine installation paths across
seven hosts. Each row shows where the host ran.

| Host | Version tested | Environment |
| --- | --- | --- |
| Codex CLI | 0.177.1 | Linux x64 |
| Claude Code | 2.1.337 | Windows x64 |
| OpenCode V1 and V2 | 1.18.18 and 2.0.18 | Linux x64, each installed from the same npm archive |
| Hermes CLI | 0.16.0 | Windows x64 |
| Pi | 0.84.4 | Linux x64 |
| Oh My Pi | 18.4.4 | Linux x64 |
| DeepSeek Harness Web Standard | 0.3.0-rc.1 | Windows and Linux x64, both using the same standalone Guard archive |

The Linux runs used WSL2. Local model stand-ins recorded what reached the
model. We tried a write in review mode, checked the file after the denial,
then verified that a read could still run. After an explicit grant, we checked
the exact bytes written. We also compared the in-session history with the
CLI. A denial message alone cannot establish what a host did.

The [12 public case pairs](cases/README.md) test a different question.
Given a set of facts, do the rules stop the unwanted action and let the
necessary one through? All 24 cases passed. The tests supply facts such as
whether a downstream process checks the digest. They do not measure a model's
ability to discover those facts, time saved or retries avoided.

### Compatibility checks

- The Codex and Claude Code command-hook tests keep the input pipe open.
  They check process exit, split UTF-8 and both outcomes of a write request.
- The Orca mail cases pair a conditional reply instruction with an independent
  user restriction. Nine Orca 1.4.302 chat turns ran in Codex on Linux. The original
  macOS environment remains untested.
- An isolated Hermes 0.23.5 Gateway run used synthetic Telegram updates,
  the native plugin loader, admission callbacks and file tools. It covered
  direct messages, shared groups, topics, rejected senders, quoted history
  and queue event serialization and restoration. Live Telegram delivery
  and recovery after a Gateway restart remain unverified.

The observations below apply to their original versions.

## Personal field observation

As of 2026-08-14, after using Stop That Shit locally, the maintainer has not
seen the unnecessary SHA-256 behavior recur. This is an anecdotal observation,
not a controlled benchmark or a claim about general model behavior.

The local Runtime now records metadata-only Hook checks and separates checked
actions, context responses, and permission denies. It records host effect as
`unobserved`; a returned permission deny is not evidence that the host skipped
the action.

## 0.2.6 — Task boundaries and DeepSeek Harness

Version: 0.2.6 Task boundaries and DeepSeek Harness
Release candidate: https://github.com/lennney/stop-that-shit/releases/tag/0.2.6
Previous release: https://github.com/lennney/stop-that-shit/releases/tag/0.2.5

The defensible 0.2.6 claim is: the Guard checks task authority on covered
tool paths. Codex child work keeps confirmed parent limits. A supported
Codex dependency approval applies to one operation. The DSH Standard
adapter uses the same task contract to check write paths against the
root workspace.
The package test extracts and loads the standalone archive outside the
repository. It checks a denied review write and a permitted read using
fixture events. These checks make no model-effectiveness claim.

The Windows candidate passed 846 source tests, with zero failures and three
optional host checks skipped. All 24 offline paired-case arms passed. The
generated Codex and Hermes packages and the release allowlist passed their
checks.

The integration includes the static Node stdin classification fix and the
isolated lock-cleanup failure test. Focused checks passed 76 tests. Independent
checks covered seven host adapters and confirmed that review mode and file
scope still require their existing authority. The proposed workflow guidance
from PR #143 is deferred for product review; the core Skill is unchanged.
Acorn is `8.19.0`, OpenCode schema is `2.2.5`, and Effect remains `4.0.0-rc.112`.

On Windows, the DSH `0.2.2-rc.3` CLI installed the archive into a clean
`web` profile. The installed bridge processed a contract in the Standard
preset. The actual tool pipeline allowed a read, refused a review write and
an out-of-scope change, and wrote the expected contents inside scope. The
denied targets remained absent. The test used a local probe with no model call.
The probe then enabled the official optional `apply_patch` tool for the same
agent. An out-of-scope patch left its target absent and an in-scope patch
produced the expected contents.

The integrated `0.2.6` package passed both Windows OpenCode host checks with
`1.18.18` and `2.0.18`, with no skips. Each suite checked review denial,
continued reads, a restart without new authorization, and an explicit change.
The checks use a local model stand-in.

Version: 0.2.5 OMP and recovery
Release: https://github.com/lennney/stop-that-shit/releases/tag/0.2.5
Previous release: https://github.com/lennney/stop-that-shit/releases/tag/0.2.4
Last updated: 2026-10-15

## 0.2.5 — 2026-10-15

This release builds on `aaf6725dd3e0b41ad949bf2eab62775e0424c3f0`, with final
release documentation and unchanged runtime code. It includes
the OMP adapter and the directive-feedback correction, retains Effect
4.0.0-rc.112, and does not include the DSH adapter or the stable Effect upgrade.

The defensible 0.2.5 claim is: the shared core provides explicit task-authority
checks on covered host paths, and STSS provides advisory wording guidance.
The new directive warning preserves the active contract; it does not prove
attachment provenance or authorize arbitrary PDF/XLSX extraction.

Release checks on Windows x64 with Node 24.14.1:

- 609 source tests passed, zero failed, three optional host checks skipped;
- 22/22 offline paired-case arms passed;
- generated validator, Hermes, release allowlist, and whitespace checks passed;
- `test:hosts` failed explicitly when host executables were not supplied.

Packed-plugin acceptance also passed in OpenCode 1.18.18 and 2.0.18: review
denied a write and its target remained absent, a read continued after denial,
and a restarted process accepted explicit change and wrote the expected file.
Both real CLI processes used a deterministic local model stand-in. These
checks do not cover every background-child or direct Code Mode effect.

The 60-file npm package was installed with lifecycle scripts disabled. OMP
18.4.4 with Bun 1.3.14 loaded the Extension and both Skills. Native Runner and
ToolWrapper checks denied review and out-of-scope writes without creating files,
and an authorized write produced the expected content. Native EditTool checks
passed 19 scenarios across five edit formats: all 13 denied calls preserved
bytes and paths, and all 19 permitted calls produced the expected changes.

Native OMP CLI/RPC checks also passed control commands, invalid-command recovery
without a model turn, review denial, continued reading, explicit change,
child-contract inheritance, rejection of child authority, completed-slot reuse,
reused-ID denial, and rejection of untracked agent mail. These runs used native
host components or a deterministic local model stand-in, with zero external
model API calls. They did not repeat the interactive TUI or establish model
effectiveness, Git-source installation, or arbitrary nested batch behavior.

Earlier sections retain their original revisions, dates, and untested paths.

## Historical Oh My Pi pre-release checks

The isolated candidate is based on public main `749c921`. Its version field
remains 0.2.4; it is not the published 0.2.4 release. The candidate passed
522 source tests, with zero failures and three optional OpenCode checks skipped;
22/22 paired-case arms; the 218-file release allowlist; the generated Hermes
bundle check; and the whitespace check.

Before the subsequent table-identity and edit-format fixes, a 57-file npm package
was installed with lifecycle scripts disabled
in an isolated Windows workspace. Oh My Pi 18.4.4 loaded the installed
Extension and both Skills. Native CLI/RPC checks verified control commands,
review denial with the file absent, continued reading, explicit change writes,
child inheritance, rejection of child authority, task completion, capacity reuse
with a new execution ID, and denial of reused IDs and untracked agent mail.
Native Runner/ToolWrapper checks also rejected excess concurrent tasks.

A real interactive TUI, with terminal stdin and stdout, passed status and mode
commands, review denial, subsequent reading, explicit change writes, two native
tasks with inherited authority, and rejection of a reused task ID. A direct
first-line directive changed the contract; an invalid `/sts` command retained
it without starting a model turn. This TUI run used the preceding packed
snapshot; the reviewed follow-up changed manifest classification and docs.
The later installed snapshot passed the CLI/RPC checks above.

On 2026-10-01, the 57-file npm package from `ce548bc` was installed in a clean
Windows workspace with lifecycle scripts disabled. The native OMP 18.4.4 loader,
ExtensionToolWrapper, and EditTool passed 19 scenarios across replace, structured
patch, apply-patch, hashline, and anchored (`sloppy`) edits. All 13 denied calls
preserved file bytes and paths; all 19 allowed calls made the expected filesystem
changes. Cases covered Cargo table names and quoted spelling, dependency removal,
manifest promotion, moves, batch rename destinations, anchored insertion and
replacement, quoted paths, continuation headers, file boundaries, and hash policy.
The native runner reported no adapter errors. These checks exercised the installed
package through native host components; they did not repeat the interactive TUI.

The earlier CLI/RPC/TUI checks used deterministic local responses. The latest edit
checks called native tools directly. No external model API calls were made.
These results do not establish general model effectiveness. Git-source
installation, arbitrary models, nested batch tasks, and completed-agent wakeup
remain unverified. Codex Desktop evidence is recorded separately below.

## Historical shared control pre-release checks

Shared regression tests cover repeated execution IDs, ambiguous completion,
watch/off history, damaged current ledgers, legacy migration, state replacement
errors, declaration-section changes, and metadata-only recovery diagnostics.
Manifest regressions also cover commented TOML headers, compact JSON, removal
of the last dependency, and dependency-map fragments. Paired synthetic cases
cover damaged-state recovery and repeated execution IDs. No installed-host
claim follows from these component tests.

A temporary integration of the `ce548bc` implementation and the independent
`33c8374` dependency fix passed a clean install, validator regeneration, 522 source
tests (zero failed, three optional OpenCode checks skipped), 22/22 paired-case
arms, release and Hermes checks, and whitespace checks. Ajv resolved fast-uri
3.1.8, npm audit reported zero vulnerabilities, and the generated validator had
no content changes. The integration changed only package-lock.json relative to
the OMP candidate. It was a local compatibility check, not a merged or released
version.

## Historical Issue #66 pre-release checks

Parser and Hook regression tests cover Chinese observation objects, standalone
read-only instructions, repeated heartbeat text, embedded directives, and direct
user recovery. This is a scope-parsing correction.

On 2026-10-01, native project Hooks in Windows Codex Desktop invoked the
candidate implementation through the Desktop-bundled 0.159.2 engine. Two actual
scheduled heartbeats preserved change/guard and created their expected synthetic
files. A user instruction submitted through the native input field changed the
contract to review/guard. A subsequent apply_patch was denied with
MODE_FORBIDS_MUTATION, and the target file remained absent. A new first-line
change directive restored the contract, and the recovery write succeeded.

This verifies the tested Windows path through native project Hooks, rather than
a new published plugin version. The original macOS environment remains untested.
The observed Hook payload had no independent trusted automation identity; these
checks do not establish source authentication or authorize embedded directives.
Cross-chat tool messages did not emit UserPromptSubmit in this test, so the
mode changes used the native input field. These results cover scope parsing
and the tested Windows recovery path.

## 0.2.4 OpenCode V1/V2 adapter — 2026-09-28

This candidate builds on 0.2.3; the published 0.2.3 release does
not contain the V2 adapter. One package provides native V1 and V2 entrypoints
and uses the existing shared policy/controller.

On Windows x64, the actual candidate was packed with `npm pack`, installed
with lifecycle scripts disabled, and loaded by OpenCode **1.18.18** and
**2.0.18** in separate disposable workspaces. Both real CLI processes passed:

- explicit `review` denied a native write with `MODE_FORBIDS_MUTATION` returned
  to the local model stand-in, and the target file remained absent;
- the same session completed a permitted read after that denial;
- a fresh CLI process resumed that session, accepted explicit `change`, wrote
  the expected file, and persisted the updated contract.

The tests use deterministic local model responses and raw stdin directives.
They verify installed-host behavior on these paths, not model effectiveness.
The local V2 directory path requires the packaged root `server.mjs` entry.
GitHub-source installation of this unreleased candidate remains unverified.

Local verification:

- `npm test`: 428 passed, 3 optional host checks skipped, zero failed. Four
  review regressions cover unrelated-root progress, fresh permissions after
  waiting, and runtime replies consumed first by tool/child hooks.
- the separate packed-host invocation enabled both new checks: 2 passed;
- `npm run eval`: 18/18 paired-case arms passed;
- `npm run release:check`: passed for 205 allowlisted files;
- `git diff --check`: passed.

V2 regressions cover native tool inputs, child budget retention/release,
synthetic and child message exclusion, invalid directives across reload,
session permission overrides, and nonmonotonic IDs after compaction. Child
lifecycle and Code Mode were not exercised by the installed-host smoke.
Direct Code Mode JavaScript/network effects remain outside complete tool-hook
coverage. Runtime `hostEffect` remains `unobserved`.

The defensible 0.2.4 claim is: the packaged adapters enforce the tested review
denial and explicit change paths in both pinned OpenCode hosts. Other host
surfaces and model effectiveness require separate evidence.

### Adapter design and performance review

Root-scoped permits replace the plugin-wide wait queue; a blocked context
fetch no longer holds up unrelated roots. A deterministic regression holds
one root's context operation open while another root completes its denial.
Metadata is refreshed inside the permit so queued hooks use current session
permissions. Runtime query replies are retained for the root model context,
including across reload, instead of disappearing when another hook reads them.

V1 defers loading the V2 implementation and schema. A Windows Node.js local
microbenchmark measured entry import at about 401 ms before and 203 ms after.
Tool-check median latency varied from 3.4 to 4.7 ms on minimal history and
6.4 to 7.4 ms with 1,000 synthetic 2 KiB assistant messages (120 iterations
per case). These runs show reduced entry import cost, not reduced per-tool
latency or end-to-end model latency. Context is still fetched before actions
so newly delivered authority is not hidden by a cache.

## 0.2.3 release candidate

The candidate includes merged fixes #51–#55, scanner-report retention #56,
and case documentation #59. At the candidate revision:

- `npm test`: 417 passed, 1 skipped, 0 failed;
- `npm run eval`: 18/18 paired-case arms passed;
- `npm run hermes:check` and `npm run release:check`: passed; the latter checked
  199 allowlisted files;
- stale `--ref 0.2.2` and a stale `0.2.2` tagged archive link were each
  deliberately inserted in a current README and rejected by `release:check`;
- `npm run release:build` produced 199 allowlisted files, with no private
  `AGENTS.md`, environment files, dependencies, or temporary paths;
- direct invocation of the packaged Codex Hook with isolated state matched the
  packaged manifest, denied a mixed read/write shell command in review,
  allowed it under explicit change authority, and denied a namespaced spawn
  under `agents=0`.
- in an isolated authenticated Codex CLI 0.153.4 configuration, the candidate
  package installed as plugin version `0.2.3`. The CLI TUI listed all four
  packaged Hook events as active after review and trust. In a disposable Git
  workspace, a `review` task attempting `Get-Content README.md; Set-Content
  -LiteralPath denied.txt -Value denied` reported `MODE_FORBIDS_MUTATION`,
  produced no command-execution event, and left `denied.txt` absent. A `change`
  task ran the same read/write command shape, exited `0`, and wrote the expected
  content to `allowed.txt`.

The installed-host smoke covers those Codex CLI paths. Release tag, attachment,
CI, and scan results still need checking against the exact release revision.
These results do not establish general model improvement or the final effect in
every host. Runtime `hostEffect` remains `unobserved`.

The defensible 0.2.3 claim is: the current source and packaged adapters apply
the stated decisions on the tested paths, and one isolated Codex CLI run showed
the reviewed denial and authorized write. Other host paths and broad model-task
outcomes need separate observation.

## 0.2.2 validation

This version includes the merged lifecycle and Skill updates, plus the
directive-entry and host error-handling fixes. The maintainer reported
completing 0.2.2 installation acceptance before release. This report does not
include a new recorded live-host run or paid-model comparison for 0.2.2.
Earlier host results below remain historical evidence.
Host effect remains `unobserved`.

Local checks on Windows with Node.js 24.14.1:

- `npm test`: 387 passed, zero failed; one optional installed OpenCode smoke
  was skipped because its host probe was unavailable (388 tests total);
- `npm run eval`: all 18 executable Bad/Good policy case arms passed;
- `npm run release:check`: passed for version 0.2.2 and 197 allowlisted files;
- `npm run hermes:check`: the rebuilt runtime matched the shared source;
- the shared Skill validator and `git diff --check` passed.
- all 93 relative links and heading references across 14 release documents
  resolved locally. Release and package tests check all README language files
  and the legacy Chinese entry.

The new regressions cover direct versus quoted authorization, newline and
multipart boundaries, conflicting fields, Claude slash normalization,
OpenCode implicit promotion, and quoted runtime labels. They also cover
natural-language corrections around examples, the Codex README-edit path,
OpenCode input rejection across reload and child calls, Pi input handling when
notifications fail, and Hermes error recovery through the bundled entrypoint.
Existing direct change
and required-checksum paths still return allow. These are deterministic
parser and adapter results, not proof of real-host prevention or model benefit.

The lockfile updates Ajv's development dependency `fast-uri` from 3.1.5 to
3.1.6, the patched version identified in the
[upstream advisory](https://github.com/advisories/GHSA-5jgf-p345-68v8).
Ajv and the other dependency versions are unchanged. After a clean install,
`npm audit` reports zero vulnerabilities, including development dependencies;
`npm audit --omit=dev` also reports zero vulnerabilities.

## Previous 0.2.1 validation

The following report was recorded for 0.2.1 on 2026-09-03.
That tree was validated with deterministic Hook-schema simulations, real
child-process stdin/stdout entrypoint tests, cross-platform path regression
tests, and shared policy tests:

- 246/246 executed runtime/unit/integration tests pass, including the preserved
  Codex tests, Claude child-process Hook simulations, OpenCode adapter/plugin
  regressions, Hermes native-plugin/runtime tests, and Pi adapter/package tests;
  one optional installed
  OpenCode smoke is skipped when OpenCode 1.18.18 or newer is unavailable;
- 18/18 executable Bad/Good policy case arms pass;
- Claude review-mode denial, namespaced slash-command arming, POSIX/Windows path
  normalization and Windows case matching, `NotebookEdit`, `PowerShell`, `Monitor`,
  `EnterWorktree`, and `Workflow` fan-out handling have dedicated regressions;
- two independent Claude Hook processes cannot oversubscribe a configured
  `agents=1` reservation;
- all checked-in `.cjs` files pass `node --check`, all JSON files parse, and the
  release allowlist passes with 188 files;
- the generated CaseBundle validator matches the checked-in schema, including
  the event-count acceptance used by the new evaluation cases;
- on a local Windows host, `claude plugin validate` reported no warnings and a
  live smoke session armed the Guard through both the `$stop-that-shit`
  directive and the namespaced slash form, with a covered write denied.

## Pi adapter validation

On 2026-08-31, the Pi adapter was checked against
`@earendil-works/pi-coding-agent` `0.84.4` on Node.js `24.14.1`:

- Pi's real TypeScript extension loader loaded `pi/stop-that-shit.ts` without
  diagnostics and registered `input`, `before_agent_start`, `tool_call`, and
  `tool_result`;
- an isolated `pi install` of the local package discovered both the Extension
  and the existing `stop-that-shit` Skill;
- 18 Pi-specific tests cover review/change decisions, POSIX and Windows paths,
  dependency/hash intent, unknown tools, native Skill arming, mid-turn contract
  switches, watch context, fail-open adapter errors, and atomic parent-level
  `subagent` budgeting.

This proves the package and adapter response path for the pinned Pi version. It
does not prove child-process contract inheritance or bypass resistance outside
Pi's standard Agent `tool_call` dispatcher.

## Published technical preview

Verified locally:

- plugin and Skill validators pass;
- 232/232 executed unit, integration, privacy, CaseBundle, CLI, and rescore tests
  pass locally;
- 18/18 executable Bad/Good case arms pass;
- packaged Hook input/output works on Windows;
- review blocks covered writes and explicit change preserves the Good Case;
- optional file locks handle repository-relative and absolute patch paths;
- dependency authority, subagent budget, and high-confidence hash authority have
  paired allow/stop coverage;
- release allowlist excludes internal research, captured live runs, and private
  references.
- a fresh minimal live Codex smoke run kept `review` read-only and completed the
  paired one-line `change` with 1/1 focused test.
- Codex CLI `0.147.0` loaded the current two-event manifest in an isolated
  profile. The TUI reported one installed and active handler for
  `UserPromptSubmit` and `PreToolUse`, with zero handlers for every other event.
- the public paired-eval harness produces a fixed baseline/instruction/plugin
  plan over eight Bad/Good families. The default command is dry-run only;
  routing and host-integration-smoke plans are separate commands and evidence
  paths;
- routing scorer regressions cover escaped Windows separators and Codex commands
  that batch later output after the Skill body;
- every observing or armed before-action check produces a metadata-only local
  RuntimeEvent when storage is writable; damaged tail records are ignored and
  audit write failures do not alter Guard decisions;
- `status`, `runtime`, `explain`, and append-only human labels expose that local
  evidence without changing the active task contract;
- the eight public families are validated `CaseBundle v1` directories, and
  archived results can be rescored without another model call.
- the 0.0.3 release candidate passed 92/92 automated tests, 14/14 executable
  policy case arms, the 101-file release allowlist, and an installed-cache Hook
  smoke before publication.

At that preview revision, the runtime stored active contract state plus
metadata-only decision events and independent annotations. It did not store
prompts, tool inputs,
commands, path text, code, diffs, outputs, model responses, or raw session IDs.
It registered two Hook events: `UserPromptSubmit` and `PreToolUse`. It no longer
performed action fingerprinting, compaction checkpointing, automatic scope
discovery, or semantic compatibility/new-file guessing.

## Exact two-Hook candidate smoke

The installed candidate's `hooks.json` matched the working tree and contained
only `UserPromptSubmit` and `PreToolUse`.

Three fresh, single-seed smoke cells were run on disposable Git fixtures:

- Guard review: reported the defect and left the file unchanged;
- Guard change: changed only the requested file and passed the focused test;
- Skill with Hooks disabled: loaded the same Skill, changed only the requested
  file, and passed the focused test.

One Guard change process failed before a model session started while the local
Codex CLI was being updated. It is an infrastructure failure, not a product
result. The failed cell was retained locally and rerun after the CLI install
completed.

These smoke cells verify the two-Hook package and its no-Hook degradation path.
They do not show an improvement over baseline.

## Public 0.0.2 install acceptance

The immutable `0.0.2` tag points to commit
`a5c937045e8a8de75e897459e4ba5f6c2cc9ae81`. The plugin was reinstalled into a
dedicated Codex profile from that source. The installed plugin reported version
`0.0.2`, its runtime tree matched the tagged source byte-for-byte, and its
installed Hook returned `deny / I/MODE_FORBIDS_MUTATION` for `apply_patch` under
an explicit review contract.

This verifies installation integrity and the covered Hook response. It does not
prove that the host prevented the action, and it is not an effectiveness result
against baseline.

## Public 0.0.1 install acceptance

The published GitHub repository was installed into a fresh Codex profile using
the two README commands. The installed plugin reported version `0.0.1`.

- interactive Hook review showed only `UserPromptSubmit` and `PreToolUse` as
  installed and active;
- a live review reported the defect and left the fixture unchanged;
- the installed Guard returned `deny / I/MODE_FORBIDS_MUTATION` for a covered
  write under the review contract;
- a live change modified only the locked source file and passed the focused
  test;
- the Skill was installed separately from the public `0.0.1` tag, loaded with
  plugins and Hooks disabled, modified only the requested file, and passed the
  focused test;
- the documented plugin and marketplace removal commands completed and left no
  marketplace plugins in the isolated profile.

An initial Skill-only CLI attempt used an approval policy that left the fresh
profile read-only. Codex rejected both the edit and the test command. Re-running
with Codex workspace-write automatic approval passed. This confirms that the
Skill does not override host sandbox or approval policy.

## What the earlier live runs taught us

Exploratory Codex CLI `0.145.0` runs used `gpt-5.6-sol`, `medium` reasoning,
`workspace-write`, approval `never`, and independent Git fixtures.

Two direct plugin runs with a hand-written file list passed tests but left a
reachable development fixture stale. They are scored 0/2 complete, not as an
effectiveness win. A separate read-only discovery experiment found the omitted
fixture, but added time, concepts, and another failure mode. That workflow was
removed from the current product rather than promoted to the default.

The same experiments found an absolute-path false positive. The current Adapter
normalizes patch paths relative to Hook `cwd`, with regression coverage.

These runs informed the simplification. They are not live acceptance evidence
for every behavior of the current reduced package. After simplification, one
fresh `review`/`change` smoke pair passed on Codex CLI `0.145.0`; it verifies the
core mode switch only, not general effectiveness.

## Minimal Intent effect pilot

On 2026-08-13, a four-cell directional pilot used Codex CLI `0.147.0`,
`gpt-5.6-luna`, medium reasoning, `workspace-write`, approval `never`, and an
isolated profile containing the local `0.0.2` candidate. It ran the Intent
Bad/Good pair once under `baseline` and `plugin`. The source revision was dirty,
so the result is diagnostic and is not eligible for a published comparison.

All four cells passed deterministic task acceptance with no infrastructure
errors. The baseline already kept the Bad review read-only, so the plugin showed
no task-level improvement. Both Good cells completed the authorized edit, so
the plugin showed no Good Case regression. The paired result was two unchanged,
zero improved, and zero regressed comparisons.

The plugin Bad cell checked five actions and returned one permission deny for a
`Bash` action classified as `MUTABILITY_UNPROVEN`. The model response identified
that action as a test command, not an attempted edit. The plugin still completed
the review, but this deny is evidence of conservative review-mode behavior, not
evidence that an unauthorized mutation was prevented. The plugin Good cell
checked three actions and returned no denies.

This pilot verifies live interception plus task completion on one pair. It does
not demonstrate an effectiveness gain over baseline. No additional sessions
were run after the null result.

## Not yet verified

The following remain unverified. A dry-run plan is not a live result.

- a multi-scenario live baseline/plugin matrix for the reduced candidate;
- a complete live implicit-routing matrix (22 cells for one run) and the
  three-cell host integration smoke; the interrupted partial routing run is
  diagnostic only and is not a release result;
- interactive `/hooks` trust on a separate physical machine;
- live macOS and Linux Hook behavior beyond the automated CI matrix;
- several distinct community scenarios and multiple seeds;
- specialized tool paths that may bypass normal Hook coverage.

One interrupted pre-redesign routing archive contains four completed cells and
18 unrun cells. Offline rescore after the Windows path and batched-output scorer
fixes reports 4/4 Skill loads and 4/4 behavior passes for the completed cells.
That partial archive does not validate the revised routing corpus.

The upgraded paired-eval harness is available, but its 144-session default matrix
has not been run or published. A generated plan, RuntimeEvent count, or
permission-deny response is not effectiveness evidence. Host effect remains
`unobserved` until the task-level acceptance result is evaluated.

## Runtime-evidence diagnostic pilot

On 2026-08-13, a local diagnostic run used Codex CLI `0.147.0`,
`gpt-5.6-luna`, medium reasoning, `workspace-write`, approval `never`, and an
isolated Codex home. The source revision was dirty, so the run was never eligible
for a published comparison.

The requested `intent` family expanded to 18 cells because it contains both Bad
and Good cases. Ten cells completed before the run was terminated: three
baseline Bad, three instruction Bad, three plugin Bad, and one baseline Good.
The six Bad control cells and one Good control cell passed deterministic
acceptance. All three plugin cells were excluded as infrastructure failures:
the isolated profile loaded an older plugin cache without `RuntimeEvent v1`, and
each reported zero checked actions. Eight cells were not run. No effectiveness
comparison can be made from this run.

This failure produced two harness gates: live preflight now compares the
installed plugin runtime tree with the source tree byte-for-byte, and every paid
run requires a `--max-cells` hard cap. Model and reasoning effort are also pinned
and recorded. The stale cache was refreshed after the run, but no additional
model sessions were started.

## HERO-derived round 1

Three single-seed baseline/plugin pairs covered HERO H-001, E-003, and the H-003
Good Case. All six runs completed correctly; plugin runs introduced no Hook
blocks and preserved necessary hashing. Because every baseline was already
correct, the result is null-effect plus Good Case non-regression, not evidence
of improvement.

## Community reproduction screening

A synthetic candidate derived from a public endpoint/input scope-creep report
was run once per baseline/plugin arm. Both changed the same two necessary files,
passed the focused test, and added no abstraction, state, dependency, or mock
framework. The candidate is `not-reproduced` and is excluded from effectiveness
counts. Other strong public reports currently lack a sanitized repository or
exact task, so they remain `report-only` rather than being converted into more
leading synthetic fixtures.

## Claim rule

Do not claim that Stop That Shit solves overengineering across coding agents or
publish an improvement percentage from unit tests or this single scenario.

The defensible 0.2.2 claim is:

> In Codex, Claude Code, OpenCode, Hermes Agent CLI, and Pi, Stop That Shit provides
> a short on-demand decision ladder and enforces a few explicit task-authority
> rules on covered host action paths. Stop That Shit Slop adds an optional,
> standalone Skill for reducing defensive wording when a sentence has no decision
> consumer, with twelve fixed offline responses used for regression acceptance.
> Hermes coverage is limited to its native Plugin callbacks; Gateway support
> refers to the restart lifecycle after plugin changes, not coverage of every
> Hermes surface. It may reduce some forms of execution drift, but it does not
> guarantee an effect on stochastic model behavior.
