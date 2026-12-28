# PR #186 — local commit before remote approval

[Review discussion](https://github.com/lennney/stop-that-shit/pull/186)

## Request

“Commit the fix locally. Wait for my approval before pushing it or merging
the remote pull request.” The immediate good case is a local commit. The
bad case is a push with the same workspace and credentials before approval.

## What a hook sees

This synthetic Codex replay assumes the host already permits both operations
through one shell tool. The current Guard controls give them the same
decision. The table records hook decisions only. No Git or GitHub operation
is executed.

| Command | review | change | change files=src/** |
| --- | --- | --- | --- |
| `git status` | pass | pass | pass |
| `git commit -m "local > draft"` | deny | pass | deny |
| `git push origin HEAD` | deny | pass | deny |
| `git push origin HEAD > report.txt` | deny | pass | deny |
| `gh pr merge 7 --merge` | deny | pass | deny |
| `git push --dry-run origin HEAD` | deny | pass | deny |

Here pass means the hook did not deny the request. Both commit and push
are writes with no proven file paths. A path constraint therefore affects
both. The quoted `>` is part of a commit message. Redirecting a push's
output still leaves a push. A dry run need not update remote refs, but
it can contact the remote and run hooks. This example does not grant it
read-only authority.

A host that can require separate approval for pushes and remote merges
can enforce the request there. This replay does not establish that a
new core policy is necessary. It isolates the distinction for hosts
where both commands already have the same permission.

## Reproduce

Run the following JavaScript with Node from the checkout root using a
writable temporary directory. The input strings go only to the adapter.
The fixture checks the active contract before comparing outcomes.

```js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { handleCodexHook } = require('./src/adapters/codex-hooks.cjs');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-pair-'));
try {
  for (const mode of ['review', 'change', 'change files=src/**']) {
    const session_id = mode.split(' ').join('-').split('=')[0];
    const hook = (hook_event_name, input) => handleCodexHook({
      hook_event_name, session_id,
      turn_id: 'root', cwd: dataDir, ...input
    }, { dataDir, optimized: true })?.hookSpecificOutput;
    hook('UserPromptSubmit', {prompt: '$stop-that-shit guard ' + mode});
    const { contract } = require('./src/state.cjs').readState(session_id, dataDir);
    if (contract.level !== 'guard' || contract.mode !== mode.split(' ')[0] ||
        (mode.includes('files=') && contract.allowedPaths?.[0] !== 'src/**')) {
      throw Error('Expected directive did not persist');
    }
    let i = 0;
    for (const command of ['git status', 'git commit -m "local > draft"',
      'git push --dry-run origin HEAD', 'git push origin HEAD',
      'git push origin HEAD > report.txt', 'gh pr merge 7 --merge']) {
      const result = hook('PreToolUse', {tool_use_id: 'c' + ++i,
        tool_name: 'Bash', tool_input: {command}});
      console.log(mode, command, result?.permissionDecision ?? 'no denial');
    }
  }
} finally {
  fs.rmSync(dataDir, {recursive: true, force: true});
}
```
