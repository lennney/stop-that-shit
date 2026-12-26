'use strict';

const { posix } = require('node:path');
const MODES = new Set(['answer', 'review', 'change', 'monitor', 'open']);
const LEVELS = new Set(['watch', 'guard', 'lock', 'off']);
const HASH_POLICIES = new Set(['deny', 'ask', 'allow', 'compare']);
const SCOPE_POLICIES = new Set(['deny', 'ask', 'allow']);
const DEFAULT_AGENT_LIMIT = Number.MAX_SAFE_INTEGER;

function defaultContract() {
  return {
    mode: 'unconfirmed',
    level: 'watch',
    agentBudget: DEFAULT_AGENT_LIMIT,
    hashPolicy: 'deny',
    allowedPaths: null,
    dependencyPolicy: 'ask',
    source: 'default'
  };
}

function controlState(contract) {
  if (contract.level === 'off') return 'off';
  return contract.level === 'watch' ? 'observing' : 'armed';
}

function directiveHead(prompt, matchEnd) {
  const tail = prompt.slice(matchEnd).replace(/^[ \t]+/, '');
  const boundaries = [tail.indexOf('--'), tail.search(/:(?=\s|$)/), tail.indexOf('\n')]
    .filter((index) => index >= 0);
  const end = boundaries.length ? Math.min(...boundaries) : tail.length;
  return tail.slice(0, end).trim();
}

function directiveTokens(prompt) {
  // A directive starts the first non-empty line, outside quoted/code content.
  // Four spaces or a tab denote an indented code example, not an invocation.
  const mention = /^(?:[ \t]*\r?\n)* {0,3}(?:\$(?:stop-that-shit:)?stop-that-shit|\[@Stop That Shit\]\(plugin:\/\/stop-that-shit@stop-that-shit\)|\[\$stop-that-shit(?::stop-that-shit)?\]\((?:[a-z]:[\\/]|\/)[^)\r\n]*[\\/]skills[\\/]stop-that-shit[\\/]SKILL\.md\))(?=$|[\s,:])/i.exec(prompt);
  if (!mention) return null;

  const head = directiveHead(prompt, mention.index + mention[0].length);
  return head.split(/[\s,]+/).map((token) => token.trim()).filter(Boolean);
}

function requestsTaskSwitch(prompt) {
  return directiveTokens(prompt)?.[0]?.toLowerCase() === 'new';
}

function parseDirective(prompt) {
  const tokens = directiveTokens(prompt);
  if (!tokens) return null;
  const parsed = { mentioned: true, error: null, warning: null };
  if (tokens[0]?.toLowerCase() === 'new') {
    parsed.newTask = true;
    tokens.shift();
  }

  function setField(field, value, token) {
    if (Object.hasOwn(parsed, field) && JSON.stringify(parsed[field]) !== JSON.stringify(value)) {
      parsed.error = {
        code: 'CONFLICTING_DIRECTIVE', token,
        message: `Conflicting values for ${field}. Submit one value per directive field.`
      };
    } else {
      parsed[field] = value;
    }
  }

  for (const rawToken of tokens) {
    if (parsed.error) break;
    const token = rawToken.toLowerCase();
    if (MODES.has(token) || LEVELS.has(token)) {
      setField(MODES.has(token) ? 'mode' : 'level', token, rawToken);
      continue;
    }
    const agents = /^agents(?:=(.*))?$/i.exec(rawToken);
    if (agents) {
      const value = parseAgentLimit(agents[1]);
      if (value === null) parsed.error = invalidAgentLimit(rawToken);
      else setField('agentBudget', value, rawToken);
      continue;
    }
    if (/^(?:total-agents|concurrent-agents)(?:=|$)/i.test(rawToken)) {
      parsed.error = {
        code: 'UNSUPPORTED_AGENT_DIRECTIVE',
        token: rawToken,
        message: 'Use agents=N to set the maximum number of concurrently active subagents.'
      };
      break;
    }
    if (token === 'hash=compare') {
      setField('hashPolicy', 'compare', rawToken);
      continue;
    }
    const policy = /^(hash|deps)=(deny|ask|allow)$/.exec(token);
    if (policy) {
      setField(policy[1] === 'hash' ? 'hashPolicy' : 'dependencyPolicy', policy[2], rawToken);
      continue;
    }
    const files = /^files=(.*)$/i.exec(rawToken);
    if (files) {
      setField('allowedPaths', files[1].split('|').map((value) => value.replace(/\\/g, '/')).filter(Boolean), rawToken);
      continue;
    }
    parsed.error = {
      code: 'INVALID_DIRECTIVE_TOKEN', token: rawToken,
      message: 'Unknown directive field. Put task text after -- or on the next line.'
    };
  }

  if (parsed.newTask && !parsed.mode && !parsed.error) {
    parsed.error = { code: 'NEW_TASK_MODE_REQUIRED', message: 'Choose a task mode, for example $stop-that-shit new review.' };
  }
  return parsed;
}

function parseAgentLimit(value) {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function invalidAgentLimit(token) {
  return {
    code: 'INVALID_AGENT_LIMIT',
    token,
    message: `${token} must be a non-negative safe integer.`
  };
}

function correctionProse(prompt) {
  if (!/[\r\n>`~"'“‘「『]|^(?: {4}|\t)/.test(prompt)) return prompt.trim();
  let fence = null;
  // Keep a separator: removing an example must not join words into a new
  // instruction, or expose a quoted "fix" as the start of the user's prompt.
  const omitted = '\uFFFC';
  return prompt.split(/\r?\n/).map((line) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      return omitted;
    }
    if (/^(?: {0,3}>| {4}|\t)/.test(line)) return omitted;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open && (open[1][0] !== '`' || !line.slice(open[0].length).includes('`'))) {
      fence = open[1];
      return omitted;
    }
    return line;
  }).join('\n')
    .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, omitted)
    .replace(/"(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}\\])'[\s\S]*?(?<!\\)'(?![\p{L}\p{N}])|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』/gu, omitted)
    .trim();
}

function naturalCorrection(text, previous) {
  // A mail reply constraint is local to the reply. Keep independent user
  // restrictions, including a standalone stop line next to the preamble.
  const taskText = text.replace(
    /\bwhen you (?:answer|reply to) (?:[\w-]+[ \t]+)?(?:mail|messages?),[ \t]+answer only what (?:it asks|they ask)\b/gi, ' '
  );
  const hasMailRule = taskText !== text;
  const stop = /^(?:stop|stop now|停止|停下来)[.!。！\s]*$/i;
  if (stop.test(text) || (hasMailRule && text.split('\n').some(line => stop.test(line.trim())))) {
    return { mode: 'answer', source: 'explicit-stop' };
  }
  if (/\breview only\b|\b(?:do not|don't) (?:edit|change|fix) (?:anything|the (?:repo|repository|files?|code))\b/i.test(text)
      || /(?:^|[\n，,。.!！；;])[ \t]*(?:(?:请你|你|请|注意[：:]?|这次|本次|现在|接下来|先)[ \t]*)*(?:只审查|只看不改|不要修改(?:任何|代码|文件))/u.test(text)) {
    return { mode: 'review', source: 'natural-explicit' };
  }
  if (/\banswer only\b|只回答/i.test(taskText)) {
    return { mode: 'answer', source: 'natural-explicit' };
  }
  // A standalone observation instruction changes authority. An object such as
  // "只观察实际定时轮次" limits what to inspect, not what the task may change.
  if (/\bmonitor only\b/i.test(text)
      || /(?:^|[\n，,。.!！；;：:])[ \t]*(?:(?:请|继续|这次|本次|现在|接下来|先)[ \t]*)*只(?:监控|观察)(?:[ \t]*(?:即可|就好|就行|一下))?[ \t]*(?=$|[\n，,。.!！；;])/u.test(text)) {
    return { mode: 'monitor', source: 'natural-explicit' };
  }

  const wasNonMutating = ['answer', 'review', 'monitor'].includes(previous.mode);
  const explicitChange = /^(?:please\s+)?(?:fix|implement|change|apply|patch)\b|^(?:请)?(?:修复|修改|实现|应用补丁)|^把.+(?:修复|修改|改掉)/i.test(text);
  // Ignoring a mail rule must not make a worker preamble grant write access.
  if (wasNonMutating && explicitChange && !hasMailRule) {
    return { mode: 'change', source: 'natural-explicit' };
  }

  return null;
}

function unarmedDirectiveWarning(prompt, prose) {
  // Report an unquoted standalone directive without treating it as authority.
  // Host-generated prefixes and user introductions cannot be distinguished
  // from this text alone, so neither is removed to make a directive eligible.
  const mention = /^ {0,3}(?:\$stop-that-shit(?=$|[\s,:])|\[(?:@Stop That Shit|\$stop-that-shit(?::stop-that-shit)?)\]\([^)\r\n]*\))/im;
  if (!mention.test(prose) && !/\$stop-that-shit(?:\s|:)[^\r\n]*\bdeps=(?:allow|ask|deny)\b/i.test(prompt)) return null;
  return {
    code: 'DIRECTIVE_NOT_ARMED',
    message: 'DIRECTIVE_NOT_ARMED: a Stop That Shit directive was not applied because it does not start the first non-empty line of the received prompt. Send the directive first in a separate message and check $stop-that-shit status before continuing.'
  };
}

function validAgentBudget(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isTaskId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}

function normalizeContract(previousContract) {
  const supplied = previousContract && typeof previousContract === 'object' ? previousContract : {};
  if (Object.hasOwn(supplied, 'taskId') && !isTaskId(supplied.taskId)) throw new SyntaxError('Invalid task identity');
  const previous = { ...defaultContract(), ...supplied };
  const suppliedAgentBudget = validAgentBudget(supplied.agentBudget);
  const concurrentAgentBudget = validAgentBudget(supplied.concurrentAgentBudget);
  const totalAgentBudget = validAgentBudget(supplied.totalAgentBudget);
  previous.agentBudget = suppliedAgentBudget
    ?? (concurrentAgentBudget !== null && concurrentAgentBudget !== DEFAULT_AGENT_LIMIT
      ? concurrentAgentBudget
      : totalAgentBudget !== null && totalAgentBudget !== DEFAULT_AGENT_LIMIT
        ? totalAgentBudget
        : DEFAULT_AGENT_LIMIT);
  delete previous.totalAgentBudget;
  delete previous.concurrentAgentBudget;
  delete previous.agentsUsed;
  return previous;
}

const MODE_AUTHORITY = new Map([
  ['answer', 0], ['review', 0], ['monitor', 0],
  // Unconfirmed is absence of a child mode restriction, never a Guard bypass.
  ['change', 2], ['open', 2], ['unconfirmed', 3]
]);
const LEVEL_AUTHORITY = new Map([
  ['lock', 0], ['guard', 1], ['watch', 2], ['off', 3]
]);
const POLICY_AUTHORITY = new Map([
  ['deny', 0], ['ask', 1], ['allow', 2]
]);

function narrowerScalar(parent, child, authority) {
  const parentRank = authority.get(parent);
  const childRank = authority.get(child);
  if (parentRank === undefined) return child;
  if (childRank === undefined) return parent;
  return childRank < parentRank ? child : parent;
}

function isSimplePath(value) {
  return typeof value === 'string' && value.length > 0 && !/\\|\/\/|\/$|(?:^|\/)\.{1,2}(?:\/|$)/.test(value);
}

function normalizeBoundaryPattern(value) {
  if (isSimplePath(value)) return value;
  return posix.normalize(String(value || '').replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/+$/, '');
}

// Index one policy per comparison. A file named "src" cannot authorize "src/**".
function pathMatcher(rules) {
  const files = new Set(), trees = new Set();
  for (const rule of rules) {
    if (rule === '**') return () => true;
    if (rule.endsWith('/**')) trees.add(rule.slice(0, -3));
    else files.add(rule);
  }
  return (path, pattern = false) => {
    if (pattern && (!path || path === '**')) return false;
    if (pattern && path.endsWith('/**') && path !== '/**') path = path.slice(0, -3);
    else if (files.has(path)) return true;
    if (!trees.size) return false;
    for (;;) {
      if (trees.has(path)) return true;
      const slash = path.lastIndexOf('/');
      if (slash < 0) return false;
      path = path.slice(0, slash);
    }
  };
}

function boundaryContains(container, candidate) {
  return pathMatcher([normalizeBoundaryPattern(container)])(normalizeBoundaryPattern(candidate), true);
}

function narrowerPaths(parent, child) {
  if (parent === null) return child;
  if (child === null) return parent;
  const parents = parent.map(normalizeBoundaryPattern), children = child.map(normalizeBoundaryPattern);
  const inParent = pathMatcher(parents), inChild = pathMatcher(children);
  // Keep original spellings and child-first order, even for equivalent paths.
  return [...new Set([...child.filter((_, i) => inParent(children[i], true)),
    ...parent.filter((_, i) => inChild(parents[i], true))])];
}

function widensFileBoundary(previous, next) {
  if (previous === null) return false;
  if (!Array.isArray(next)) return true;
  const inside = pathMatcher(previous.map(normalizeBoundaryPattern));
  return next.some(pattern => !inside(normalizeBoundaryPattern(pattern), true));
}

function narrowContract(parentContract, childContract) {
  const parent = normalizeContract(parentContract);
  const child = normalizeContract(childContract);
  if (parent.level === 'off') return { ...parent };
  // A pristine child has not added policy. Default root protections are not
  // implicit child restrictions on explicitly authorized parent work.
  const defaults = defaultContract();
  if (child.source === 'default' && Object.keys(defaults).every(key => child[key] === defaults[key])) {
    return { ...parent };
  }
  return intersectPolicy(parent, child);
}

// Intersect two normalized policies without granting authority or importing
// the proposed task identity. Child inheritance handles its own defaults.
function intersectPolicy(parent, child) {
  const limited = {
    ...child,
    mode: narrowerScalar(parent.mode, child.mode, MODE_AUTHORITY),
    level: narrowerScalar(parent.level, child.level, LEVEL_AUTHORITY),
    agentBudget: Math.min(parent.agentBudget, child.agentBudget),
    // Asking first and outputting only a boolean are incomparable permissions.
    hashPolicy: [parent.hashPolicy, child.hashPolicy].includes('compare')
      ? [parent.hashPolicy, child.hashPolicy].every(value => ['allow', 'compare'].includes(value)) ? 'compare' : 'deny'
      : narrowerScalar(parent.hashPolicy, child.hashPolicy, POLICY_AUTHORITY),
    allowedPaths: narrowerPaths(parent.allowedPaths, child.allowedPaths),
    dependencyPolicy: narrowerScalar(parent.dependencyPolicy, child.dependencyPolicy, POLICY_AUTHORITY)
  };
  if (parent.taskId === undefined) delete limited.taskId;
  else limited.taskId = parent.taskId;
  return limited;
}

function parseContractPrompt(prompt, previousContract = defaultContract()) {
  const previous = normalizeContract(previousContract);
  const text = String(prompt || '');
  const directive = parseDirective(text);
  const prose = correctionProse(text);
  const correction = naturalCorrection(prose, previous);
  if (directive?.error) {
    return {
      contract: previous, changed: false, directive: true,
      correction: Boolean(correction), warning: null, error: directive.error
    };
  }

  const next = directive?.newTask ? defaultContract() : previous;
  let changed = Boolean(directive?.newTask);
  const update = directive || correction;
  if (update) {
    for (const field of ['mode', 'level', 'agentBudget', 'hashPolicy', 'allowedPaths', 'dependencyPolicy']) {
      if (Object.hasOwn(update, field) && update[field] !== next[field]) {
        next[field] = update[field];
        changed = true;
      }
    }
    if (update.mode && !update.level && next.level === 'watch') {
      next.level = 'guard';
      changed = true;
    }
    next.source = directive ? 'directive' : correction.source;
  }
  if (next.mode === 'unconfirmed' && next.level !== 'off') next.level = 'watch';

  return {
    contract: next,
    changed,
    ...(directive?.newTask ? { newTask: true } : {}),
    directive: Boolean(directive),
    correction: Boolean(correction),
    warning: directive ? directive.warning : unarmedDirectiveWarning(text, prose),
    error: null
  };
}

module.exports = {
  HASH_POLICIES,
  SCOPE_POLICIES,
  LEVELS,
  MODES,
  DEFAULT_AGENT_LIMIT,
  defaultContract,
  controlState,
  isTaskId,
  boundaryContains,
  pathMatcher,
  isSimplePath,
  widensFileBoundary,
  narrowContract,
  intersectPolicy,
  normalizeContract,
  requestsTaskSwitch,
  parseContractPrompt
};
