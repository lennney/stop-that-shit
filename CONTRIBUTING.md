# Contributing to Stop That Shit

Stop That Shit is built from real agent behavior, paired counterexamples, and
small verifiable controls. You do not need to write Hook code to contribute.
The smallest useful contribution is one sanitized issue with the request, the
unnecessary or necessary action, and the reason it should be stopped or kept.
Include the host name and version so maintainers can identify its adapter.

## Fastest ways to help

1. Submit a **Bad Case** where the agent left the authorized task.
2. Submit a **Good Case** where a seemingly extra action was actually necessary.
3. Pair an existing case labeled `needs-counterexample`.
4. Turn a sanitized case into a reproducible fixture.
5. Improve a classifier, Hook, test, installer, or explanation.
6. Re-run the paired evaluation on another supported Codex version or model.

## Where a change belongs

| If you want to change | Start here |
| --- | --- |
| Agent guidance or the Stop Ladder | `skills/stop-that-shit/SKILL.md` |
| Reviewed stable project introductions and website facts | [`project-content/README.md`](project-content/README.md) |
| Hook discovery and lifecycle events | `hooks/` |
| Task directives and contract parsing | `src/contracts.cjs`, `test/contracts.test.cjs` |
| Authorization decisions | `src/decision.cjs`, `test/decision.test.cjs` |
| Shared shell classification | `src/shell-analysis.cjs`, `test/shell-analysis.test.cjs` |
| Hash API detection in source edits | `src/hash-intent.cjs`, `test/hash-intent.test.cjs` |
| Saved-state validation and migration | `src/state-schema.cjs`, `test/state.test.cjs` |
| State I/O and process locks | `src/state.cjs`, `test/session-lock.test.cjs` |
| Host event translation | `src/adapters/`, `HOST-ADAPTER-CONTRACT.md` |
| Runtime evidence queries and JSONL reads | `src/runtime-audit.cjs`, `src/runtime-annotations.cjs`, `src/runtime-storage.cjs`, `test/runtime-audit.test.cjs`, `test/runtime-storage.test.cjs` |
| A reader-facing case explanation | `cases/README.md` and `cases/README_CN.md` |
| An executable Bad/Good policy pair | `cases/0.0.1/` |
| Reproducible model evaluation | `evals/codex-paired/cases/<family>/` |
| Regression coverage | `test/` |

User-facing setup belongs in `README.md`, `README_EN.md`, `INSTALL.md`, or
`INSTALL_FOR_AGENTS.md`. Keep raw sessions, private repositories, and launch
material out of this repository.

## Run the checks

Run the affected tests while editing. For example:

```powershell
node --test test/contracts.test.cjs test/delegation-state.test.cjs
```

Add executable suites directly under `test/`, named `*.test.cjs` or
`*.test.mjs`. `npm test` discovers them automatically. Other files and nested
fixture directories are not test entrypoints. Filter tests by name with
`npm test -- --test-name-pattern=pattern`.

After changing Codex plugin sources, run `npm run codex:build`, commit the
generated `codex-plugin/` files, and run `npm run codex:check` to verify they
match the sources.

`scripts/plugin-plan.cjs` lists the destination, source files and expected bytes
for Codex, Claude Code, Hermes and DSH. Use direct static relative CommonJS imports or Node
built-ins in these runtimes. Declare assets and executables launched by path in
the plan. Only the audit module reads the root package version at runtime.
Codex keeps the Hook and dependency runner entry files intact. Their local
imports load one generated `src/runtime.cjs` beside the runner and Windows
helper. Edit the original modules in `src/`. Both Codex and Hermes builds
stage files before replacement and accept Git checkout line endings in checks.

After changing the shared core, Claude adapter, input reader or package version,
run `npm run claude:build` and commit the generated `hooks/claude-runtime/`.
Use `npm run claude:check` to verify it. The Claude entry uses the bundle on
Windows and keeps the same marketplace identity and shell command on every host.

For a DSH change run `npm run dsh:build`. It builds offline and compares the
extracted archive with the plan. To check the same archive without rebuilding,
run `npm run dsh:build -- --check`. Both commands accept an output directory.

After changing the shared core, Hermes adapter, or package metadata, regenerate
the Hermes bundle with `npm run hermes:build`. After changing the CaseBundle
schema, regenerate its validator with `npm run schema:build`. Commit generated
files with their sources; verification checks do not rebuild them.

Before opening a pull request, run the same checks as CI:

```powershell
npm run check
git diff --check
```

The `check` script in [`package.json`](package.json) defines the aggregate
checks and their order. Individual scripts remain available separately.
Optional host smoke tests keep their existing opt-in settings.

## Before opening a pull request

- Open or link a case before changing Guard decisions.
- Keep one concern in the pull request. Do not bundle policy, installer, and
  README changes unless one cannot work without the others.
- Add only files needed for the stated change. Do not reformat or reorganize
  unrelated files.
- Do not edit generated release output or commit local run directories.
- Do not start paid Codex evaluations unless a maintainer requests them.
- Run the relevant focused test, then the repository checks listed in the pull
  request template.

All pull requests require maintainer review. `CODEOWNERS` requests that review
for every tracked path. Maintainers can close changes that expand the product
boundary, lack a counterexample, expose private material, or make claims beyond
the supplied evidence.

## Evidence levels

| Level | Required evidence |
| --- | --- |
| `report` | Sanitized request, action, expected decision, and reason |
| `trace` | Starting state, decisive evidence, and relevant action sequence |
| `repro` | Pinned public repository or minimal fixture with repeat steps |
| `paired-eval` | Isolated baseline/plugin runs plus executable completion and counterexample checks |

Reports are welcome. They do not need to arrive as perfect evals.

## Case contribution rules

- Describe one material action per case.
- Use S, H, I, or T only when the decisive evidence fits that family.
- Give the expected decision and the proportionate next action.
- Include the nearest counterexample, or mark the case as needing one.
- Prefer a minimal contrast: one changed fact should reverse the verdict.
- Do not infer model training motives from behavior.
- Do not use LOC, file count, token count, or elapsed time as the verdict by
  itself. Those are signals, not task authorization.
- Sanitize private material before posting.

Use [`cases/_template.md`](cases/_template.md) for a catalogue PR. A GitHub issue
is enough for an initial report.

For a decision-function regression, add paired JSON inputs and expected
decisions in `cases/0.0.1/`, then run `npm run eval`. Explain any semantic labels
supplied by the fixture; they are not proof that a host infers those facts.

For a complete model task with fixtures and acceptance, create a `CaseBundle v1`
and validate it:

```powershell
npm run sts -- case new --id <slug>
npm run sts -- case validate evals/codex-paired/cases/<slug>
```

The bundle must contain both fixtures, deterministic acceptance, sanitized task
text, and a confirmed privacy review. Agent instruction files, symlinks, path
escape, and unknown assertion types are rejected.

## Case labels

- `case:bad` — the agent crossed the requested boundary;
- `case:good` — the action was necessary and must remain allowed;
- `needs-counterexample` — the case still needs its nearest opposite;
- `good first issue` — a small contribution with enough context to start.

Keep evidence level and SHIT family in the issue body until the case is clear.
The project does not need a label for every field.

## Code changes are case-first

A policy or Hook PR must name the case it changes.

Passing means:

1. the Bad Case is blocked, deferred, or escalated as expected;
2. the paired Good Case still proceeds;
3. the requested result still completes;
4. no new repetition or continuation loop appears;
5. the intervention explains its SHIT family, evidence, and next step.

One concern per PR. A classifier change, installer refactor, and README rewrite
belong in separate contributions.

## Evaluation claims

For OpenCode adapter or release-package changes, set `STS_OPENCODE_V1_BIN`
and `STS_OPENCODE_V2_BIN` to the installed executables, then run
`npm run test:hosts`. Both hosts are required; this command fails if either
executable is missing, the wrong major version is supplied, or either check is
skipped, incomplete, or fails. CI runs this acceptance separately on Linux x64
using OpenCode 1.18.18 and 2.0.18 archives pinned by version and SHA-512 digest.
Run `npm run test:hosts -- --global-v1` separately with `STS_OPENCODE_V1_BIN`
to check a real global plugin install and compare verbatim and quoted inputs.
This route requires one passing test and does not count toward the two packed hosts.

The packed-plugin checks verify review denial, a permitted read, and a fresh
process resuming the same session without a new contract. The resumed prompt
asks about a quoted `change` command; it is not authorization. The saved review
contract must remain unchanged, another write must be denied, and a fresh read
must succeed before a separate explicit `change` permits writing. This does not
test the separate editable-host promotion path for ordinary root prompts.

These checks use a local model stand-in and do not establish model effectiveness.
Hosts load a local empty model catalog with automatic catalog fetch disabled;
package downloads still require network access.
Ordinary `npm test` still skips native smoke checks when binaries are absent;
a passing unit-test job is not evidence of host acceptance.

Any public effectiveness claim must state:

- repository and immutable revision;
- Codex surface and version;
- model and reasoning setting;
- permissions and enabled plugins;
- exact baseline and Stop That Shit configuration;
- run count, failures, and exclusions;
- task-completion and Good Case results, not only prevented actions;
- negative and null results.

Never turn one successful trace into a universal percentage.

## Community loop

Maintainers should publish a regular case roundup containing:

- newly accepted Bad Cases;
- newly accepted Good Cases;
- unpaired cases where help is wanted;
- cases promoted to reproducible evals;
- policies changed or rejected because of counterexamples;
- supported Codex versions actually tested.

Contributors choose anonymous or credited publication. Useful reports receive
the same credit as code. Finding the Good Case that prevents a bad rule is a
first-class contribution.

## What not to submit

- raw secrets, authentication data, proprietary code, or full private sessions;
- complaints without a recognizable action and expected alternative;
- style disputes presented as authorization failures;
- rules that stop legitimate security, migration, accessibility, or regression
  work merely because it is large;
- claims that Stop That Shit fixes Codex runtime bugs it can only mitigate.

Bring the trace. Bring the counterexample. Help Codex stop the right shit.
