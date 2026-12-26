'use strict';

const { staticShellCommands } = require('./shell-analysis.cjs');

const TURN = /^[a-zA-Z0-9_-]{1,128}$/;
const SUBJECTS = { upstreamPullRequest: 'mergePush', githubRelease: 'publication' };
const GITHUB_MERGE_TOOLS = new Set(['mcp__github__merge_pull_request', 'mcp__codex_apps__github_merge_pull_request']);
const GITHUB_PUSH_TOOLS = new Set(['mcp__github__push_files', 'mcp__github__update_pull_request_branch']);

// Keep these as exact, standalone user messages. A mention in a code fence,
// a question, or quoted instructions from a worker cannot lift a hold.
const instructions = new Map([
  ['hold merge and push', ['mergePush', true]],
  ['暂缓合并或推送上游 pr', ['mergePush', true]],
  ['resume merge and push', ['mergePush', false]],
  ['恢复合并或推送上游 pr', ['mergePush', false]],
  ['hold publication', ['publication', true]],
  ['暂缓发布 github release', ['publication', true]],
  ['resume publication', ['publication', false]],
  ['恢复发布 github release', ['publication', false]]
]);

// gh uses boolean switches. A following tag is a positional argument.
// A quoted title or body that looks like a flag must stay a value.
function ghOperation(args) {
  const positional = [];
  const values = new Set(['--repo','-R','--title','-t','--notes','-n','--notes-file','-F',
    '--notes-start-tag','--target','--discussion-category','--tag','--body','-b','--body-file',
    '--subject','--match-head-commit','--author-email','-A']);
  const flags = new Map();
  let options = true;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (!options || !arg.startsWith('-')) { positional.push(arg); continue; }
    const split = arg.indexOf('=');
    const name = split < 0 ? arg : arg.slice(0, split);
    if (values.has(name)) {
      if (split < 0) i++;
      continue;
    }
    if (/^-[RtFnbA].+/.test(arg)) continue;
    const value = split < 0 ? 'true' : arg.slice(split + 1).toLowerCase();
    flags.set(name === '-d' ? '--draft' : name, value);
  }
  const truth = value => ['true','1','t'].includes(value);
  return { group: positional[0], verb: positional[1],
    help: truth(flags.get('--help')) || truth(flags.get('-h')),
    cancel: truth(flags.get('--disable-auto')) && flags.size === 1,
    draft: truth(flags.get('--draft')), publish: ['false','0','f'].includes(flags.get('--draft')) };
}

function deferredOperations(event) {
  const name = event.action.name;
  if (GITHUB_MERGE_TOOLS.has(name) || GITHUB_PUSH_TOOLS.has(name)) return [SUBJECTS.upstreamPullRequest];
  if (!['Bash', 'exec_command', 'shell_command'].includes(name)) return [];
  const input = event.action.input;
  const source = input && (input.command ?? input.cmd);
  if (typeof source !== 'string') return [];
  const parsed = staticShellCommands(source);
  if (!parsed) return [];
  const found = new Set();
  for (const command of parsed.commands) {
    const args = command.args;
    const executable = String(args[0] || '').split(/[\\/]/).at(-1).toLowerCase();
    let gitVerbIndex = 1;
    if ((executable === 'git' || executable === 'git.exe') && args[gitVerbIndex] === '-C' && args[gitVerbIndex + 1]) gitVerbIndex += 2;
    if ((executable === 'git' || executable === 'git.exe') && String(args[gitVerbIndex] || '').toLowerCase() === 'push') {
      let dryRun = false, help = false;
      for (const arg of args.slice(gitVerbIndex + 1)) {
        if (arg === '--') break;
        if (arg === '--help' || arg === '-h') help = true;
        if (arg === '--dry-run' || arg === '-n') dryRun = true;
        if (arg === '--no-dry-run') dryRun = false;
      }
      if (!dryRun && !help) {
        found.add(SUBJECTS.upstreamPullRequest);
      }
    }
    if (executable !== 'gh' && executable !== 'gh.exe') continue;
    const {group, verb, help, cancel, draft, publish} = ghOperation(args);
    if (group === 'pr' && verb === 'merge' && !help) {
      // `--disable-auto` only cancels a pending automatic merge. Preserve it;
      // `--auto` schedules the merge and therefore remains deferred.
      if (!cancel) found.add(SUBJECTS.upstreamPullRequest);
    }
    if (group === 'release' && verb === 'create' && !help && !draft) {
      found.add(SUBJECTS.githubRelease);
    }
    if (group === 'release' && verb === 'edit' && !help && publish) {
      found.add(SUBJECTS.githubRelease);
    }
  }
  return [...found];
}

function decode(raw) {
  if (!raw?.items || typeof raw.items !== 'object') return;
  const items = {};
  for (const key of ['mergePush', 'publication']) {
    if (typeof raw.items[key] === 'string' && TURN.test(raw.items[key])) items[key] = raw.items[key];
  }
  if (!Object.keys(items).length) return;
  return { items };
}

function prompt(event, state) {
  if (!event.userMessageId || event.agent || state.scope?.child || event.host?.family !== 'codex' || !event.turnId
      || !TURN.test(event.turnId) || !['guard','lock'].includes(state.contract.level)) return;
  const rule = instructions.get(event.prompt.trim().toLowerCase().replace(/[.。]$/, ''));
  if (!rule) return;
  const [key, hold] = rule;
  const watch = state.releaseHolds || {items:{}};
  if (hold) watch.items[key] = event.turnId;
  else delete watch.items[key];
  state.releaseHolds = decode(watch);
  const target = key === 'mergePush' ? 'merge and push hold' : 'publication hold';
  return 'Codex ' + target + (hold ? ' enabled.' : ' cleared.') + ' Other limits still apply.';
}

function enforced(event, state) {
  if (event.host?.family !== 'codex' || state.storageError ||
      !['guard','lock'].includes(state.contract.level) || state.contract.mode === 'unconfirmed') return;
  const child = Boolean(event.agent || state.scope?.child);
  if (child && (!event.agent || !state.scope?.available)) return;
  const watch = child ? state.parentReleaseHolds : state.releaseHolds;
  if (!watch) return;
  for (const key of deferredOperations(event)) {
    if (watch.items[key]) return {
      outcome: 'deny_and_explain', family: 'S', reasonCode: 'DEFERRED_RELEASE_OPERATION',
      explanation: 'The user explicitly deferred this release operation.',
      nextStep: 'Continue local work or wait for the matching release instruction.'
    };
  }
}

module.exports = { decode, prompt, enforced };
