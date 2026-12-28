'use strict';

const HASH_COMMAND = /\b(?:Get-FileHash|md5sum|sha(?:1|224|256|384|512)sum|shasum|b2sum)\b|\bcertutil\b[^\r\n]*\s-hashfile\b|\bopenssl\s+dgst\b/i;
const DEPENDENCY_COMMAND = /\b(?:npm|pnpm|yarn)\s+(?:add|install)\b|\bpip(?:3)?\s+install\b|\bcargo\s+add\b|\bdotnet\s+add\b[^\r\n]*\bpackage\b|\bgo\s+get\b|\bcomposer\s+require\b|\bbundle\s+add\b/i;

// Recognize the subcommand, not just two adjacent words. Options such as
// --log consume a value even when that value happens to be "install".
const PIP_VALUE_OPTION = /^--(?:python|log|keyring-provider|proxy|retries|timeout|exists-action|trusted-host|cert|client-cert|cache-dir|use-feature|use-deprecated|resume-retries)$/i;
const PIP_PROGRAM = /^(?:.*[\\/])?pip(?:3(?:\.\d+)?)?(?:\.exe)?$/i;
function pipInstall(args, start = 0) {
  for (let i = start; i < args.length; i++) {
    const arg = args[i];
    if (PIP_VALUE_OPTION.test(arg)) { i++; continue; }
    if (arg === '-V' || arg === '-h' || arg === '--version' || arg === '--help') return false;
    if (arg === '--') return /^install$/i.test(args[i + 1] || '');
    if (!arg.startsWith('-')) return /^install$/i.test(arg);
  }
  return false;
}

// Only consider a module or command string in its launcher's command
// position. In particular, -m and -c in report arguments are just data.
function pipInvocation(args, nested = false, indirect = false) {
  const [program, ...rest] = args;
  if (PIP_PROGRAM.test(program)) return pipInstall(rest);
  if (indirect || /^(?:.*[\\/])?(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(program)) {
    let i = 0;
    while (/^(?:-[BEIqsSu]+|-3(?:\.\d+)?)$/.test(rest[i])) i++;
    return rest[i] === '-m' && rest[i + 1] === 'pip' && pipInstall(rest, i + 2);
  }
  if (nested || !/^(?:.*[\\/])?(?:pwsh|powershell|sh|bash|cmd)(?:\.exe)?$/i.test(program)) return false;
  let i = 0;
  while (/^-(?:nologo|noprofile|noninteractive)$/i.test(rest[i])) i++;
  if (!/^(?:-command|-c|-lc|\/c)$/i.test(rest[i]) || !rest[i + 1]) return false;
  return pipIntent(rest[i + 1], true);
}

// This second parse can supply intent only. It does not establish
// mutability or the direct argv used for a one-shot approval.
function pipIntent(text, nested = false) {
  if (!/pip/i.test(text)) return false;
  const indirect = /^\s*&\s+\$[a-z_]\w*\s/i.test(text);
  const candidate = (indirect ? text.slice(text.indexOf('&') + 1) : text)
    .replace(/\$[a-z_]\w*/gi, '__variable__');
  const parsed = staticShellCommands(candidate, true);
  return !!parsed?.commands?.some(({args}, i) => pipInvocation(args, nested, indirect && i === 0));
}

function classifyGitBranchArguments(args) {
  let listing = false, positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { positional ||= i + 1 < args.length; break; }
    if (!arg.startsWith('-')) { positional = true; continue; }
    if (/^(?:-[a-zA-Z]*[dDmMcCf][a-zA-Z]*|--(?:delete|move|copy|force|edit-description|set-upstream-to|unset-upstream|track|no-track|create-reflog)(?:=.*)?)$/.test(arg)) return 'write';
    if (arg === '--list' || /^-[alrv]+$/.test(arg)) {
      listing ||= arg === '--list' || arg.includes('l');
      continue;
    }
    if (/^--(?:contains|no-contains|merged|no-merged)(?:=.*)?$/.test(arg)) {
      listing = true;
      if (!arg.includes('=') && args[i + 1] && !args[i + 1].startsWith('-')) i++;
      continue;
    }
    if (/^--(?:points-at|format|sort)(?:=.*)?$/.test(arg)) {
      listing ||= arg === '--points-at' || arg.startsWith('--points-at=');
      if (!arg.includes('=')) {
        if (i + 1 === args.length) return 'unknown';
        i++;
      }
      continue;
    }
    if (/^--(?:show-current|all|remotes|verbose|no-color|column|no-column|ignore-case|omit-empty|no-abbrev)$/.test(arg)
        || /^--(?:color=(?:always|never|auto)|abbrev(?:=\d+)?|column=.+)$/.test(arg)) continue;
    // Negation and abbreviations can cancel --list or select a mutation.
    return 'unknown';
  }
  return positional && !listing ? 'write' : 'read';
}

const READ_POWERSHELL_COMMANDS = new Set([
  'get-content', 'get-childitem', 'get-item', 'test-path', 'resolve-path',
  'select-string', 'select-object', 'measure-object', 'compare-object', 'where-object'
]);
const READ_SHELL_COMMANDS = new Set([
  ...READ_POWERSHELL_COMMANDS,
  'rg', 'grep', 'findstr', 'cat', 'ls', 'dir', 'pwd', 'head', 'tail', 'wc', 'type'
]);
const WRITE_SHELL_COMMANDS = new Set([
  'remove-item', 'move-item', 'copy-item', 'set-content', 'add-content', 'out-file',
  'new-item', 'rm', 'del', 'erase', 'rmdir', 'mv', 'cp', 'touch', 'mkdir', 'tee', 'apply_patch'
]);

// Analyze only static words, literal quotes and simple command chains. The
// hook does not expose a shell AST. Expansions, script blocks and ambiguous
// escapes stay unknown instead of being interpreted as Bash or PowerShell.
function staticShellCommands(text, intentOnly = false) {
  const commands = [];
  let args = [], word = '', inWord = false, separator = null;
  let nativeQuotes = false, hasPipe = false, quotedProgram = false;
  const finishWord = () => {
    if (inWord) args.push(word);
    word = ''; inWord = false;
  };
  const finishCommand = () => {
    commands.push({ args, nativeQuotes, quotedProgram });
    quotedProgram = false;
    args = []; nativeQuotes = false;
  };
  // For intent only, a dynamic operand following a complete subcommand
  // cannot undo it. Do not turn a partially parsed word into a verb.
  const uncertain = () => {
    if (!intentOnly) return null;
    if (args.length) finishCommand();
    return { commands };
  };
  // Consume complete spans. Smart quotes are literal only inside the opposite
  // kind of quote. Unmatched quotes and other ambiguous syntax fall through.
  const tokens = /([^\s'"$`{}()<>@%*?\[\]#\\;|&\u2018-\u201e]+)|'([^'\u2018-\u201b]*)'|"([^"\u201c-\u201e]*)"|[ \t]+|&&|\|\||[\s\S]/g;
  let match;
  while ((match = tokens.exec(text))) {
    const [token, literal, single, double] = match;
    if (literal || single !== undefined || double !== undefined) {
      // Check escapes including a backslash immediately before the closing quote.
      if (double !== undefined && /[$`]|\\["\\\r\n]/.test(token)) return uncertain();
      // Legacy PowerShell can split embedded native quotes into options.
      if (single?.includes('"') || double !== undefined && text[tokens.lastIndex] === '"') nativeQuotes = true;
      if (!args.length && literal === undefined) quotedProgram = true;
      word += literal ?? single ?? double;
      inWord = true;
      continue;
    }
    if (token[0] === ' ' || token[0] === '\t') { finishWord(); continue; }
    if (token === '>') {
      if (!intentOnly) return { redirected: true };
      finishWord();
      args.push(token);
      continue;
    }
    if (!['\r', '\n', ';', '|', '||', '&&'].includes(token)) return uncertain();
    finishWord();
    if (token === '|') hasPipe = true;
    if (args.length) finishCommand();
    else if (token === '\r' || token === '\n') continue;
    else return null;
    separator = token;
  }
  finishWord();
  if (args.length) finishCommand();
  else if (['&&', '||', '|'].includes(separator)) return null;
  return commands.length ? { commands, hasPipe } : null;
}

// Consume ripgrep option values before interpreting -- or executable options.
// Otherwise a pattern named -- can hide a later --hostname-bin, or an option
// name used as a literal pattern can be mistaken for an executable option.
const RIPGREP_VALUE_OPTIONS = new Set([
  '--regexp', '--file', '--pre-glob', '--dfa-size-limit', '--encoding', '--engine',
  '--max-count', '--regex-size-limit', '--threads', '--glob', '--iglob',
  '--ignore-file', '--max-depth', '--max-filesize', '--type', '--type-not',
  '--type-add', '--type-clear', '--after-context', '--before-context', '--color',
  '--colors', '--context', '--context-separator', '--field-context-separator',
  '--field-match-separator', '--hyperlink-format', '--max-columns',
  '--path-separator', '--replace', '--sort', '--sortr', '--generate'
]);

function classifyRipgrepArguments(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (/^--(?:pre|hostname-bin)(?:=|$)/.test(arg)) return shellClassification('unknown', 'shell_execution_option');
    let consumesValue = RIPGREP_VALUE_OPTIONS.has(arg);
    if (/^-[^-]/.test(arg)) {
      // A value can be attached to a short option, including in a flag cluster.
      const valueFlag = /[efEmjgdtTABCMr]/.exec(arg.slice(1));
      consumesValue = Boolean(valueFlag && valueFlag.index === arg.length - 2);
    }
    if (consumesValue && ++i === args.length) return shellClassification('unknown', 'option_value_missing');
  }
  return shellClassification('read');
}

function shellClassification(mutability, analysisReason) {
  return { mutability, ...(analysisReason ? { analysisReason } : {}) };
}

function combineClassifications(classifications) {
  return classifications.find(result => result.mutability === 'write')
    || classifications.find(result => result.mutability === 'unknown') || classifications[0];
}

function classifyStaticCommand({ args: [program, ...args], nativeQuotes, quotedProgram }) {
  const name = String(program || '').toLowerCase();
  if (WRITE_SHELL_COMMANDS.has(name)) return shellClassification('write');
  if (quotedProgram && PIP_PROGRAM.test(name)) return shellClassification('unknown', 'shell_syntax_unproven');
  const cmdlet = READ_POWERSHELL_COMMANDS.has(name);
  if (nativeQuotes && !cmdlet) return shellClassification('unknown', 'native_quotes_unproven');
  // Legacy PowerShell drops empty native argv entries. Check both interpretations.
  const result = classifyCommandArguments(name, args);
  if (cmdlet || !args.includes('')) return result;
  const alternate = classifyCommandArguments(name, args.filter(Boolean));
  if (alternate.mutability === result.mutability) return result;
  return shellClassification(combineClassifications([result, alternate]).mutability, 'native_empty_arguments');
}

// A one-shot dependency approval may only bind one statically parsed direct invocation.
function directDependencyArguments(command, allowWrapper = true) {
  if (typeof command !== 'string') return null;
  const parsed = staticShellCommands(command.trim());
  if (!parsed || parsed.redirected || parsed.commands.length !== 1 || parsed.commands[0].nativeQuotes) return null;
  const [program, verb, ...args] = parsed.commands[0].args;
  // For an unambiguous PowerShell wrapper, authorize only the extracted
  // direct operation as a new controlled child, never execute the wrapper.
  if (allowWrapper && /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(String(program || ''))) {
    const parts = [verb, ...args];
    let index = 0;
    while (index < parts.length && /^-(?:nologo|noprofile|noninteractive)$/i.test(parts[index])) index++;
    if (!/^-command$/i.test(parts[index] || '') || parts.length !== index + 2) return null;
    return directDependencyArguments(parts[index + 1], false);
  }
  const name = String(program || '').toLowerCase(), operation = String(verb || '').toLowerCase();
  let recognized = false;
  if (['npm', 'pnpm', 'yarn'].includes(name)) recognized = ['install', 'add'].includes(operation);
  if (['pip', 'pip3'].includes(name)) recognized = operation === 'install';
  if (['cargo', 'bundle'].includes(name)) recognized = operation === 'add';
  if (name === 'composer') recognized = operation === 'require';
  if (name === 'go') recognized = operation === 'get';
  if (name === 'dotnet') recognized = operation === 'add' && args.some(value => value.toLowerCase() === 'package');
  return recognized ? parsed.commands[0].args : null;
}

function isDirectDependencyCommand(command) {
  return directDependencyArguments(command) !== null;
}

function analyzeShell(command) {
  const text = String(command || '');
  const analysis = staticShellCommands(text);
  if (!analysis || analysis.redirected) return {
    ...shellClassification(analysis?.redirected ? 'write' : 'unknown', analysis?.redirected ? 'shell_redirection' : 'shell_syntax_unproven'),
    hashIntent: HASH_COMMAND.test(text), dependencyIntent: DEPENDENCY_COMMAND.test(text) || pipIntent(text)
  };
  // Only a static two-stage echo -> named Node script pipe treats stdin as
  // data. CMD ignores single quotes, so reject execution/expansion characters
  // in either stage even when quoted. A named script does not establish a read
  // or an allow decision; its internals remain unknown and its argv is scanned.
  const [producer, consumer] = analysis.commands;
  const literalStdin = analysis.hasPipe && analysis.commands.length === 2
    && String(producer.args[0]).toLowerCase() === 'echo'
    && !/[&|<>^%!\r\n()$`]/.test([...producer.args.slice(1), ...consumer.args].join(' '))
    && !consumer.nativeQuotes && /^(?:node|node\.exe)$/i.test(consumer.args[0] || '')
    && /^[^-].*\.(?:cjs|mjs|js)$/i.test(consumer.args[1] || '');
  let hashIntent = false, dependencyIntent = false;
  const results = analysis.commands.map((command, index) => {
    const result = classifyStaticCommand(command);
    // Reads and static content cmdlets receive literal arguments as data.
    if (result.mutability !== 'read' && !(literalStdin && index === 0)
        && !(analysis.commands.length === 1 && !analysis.hasPipe && /^(?:set|add)-content$/i.test(command.args[0]))) {
      const text = command.args.join(' ');
      hashIntent ||= HASH_COMMAND.test(text);
      dependencyIntent ||= DEPENDENCY_COMMAND.test(text) || pipInvocation(command.args);
    }
    return result;
  });
  return { ...combineClassifications(results), hashIntent, dependencyIntent };
}

// Required values consume the following argument, even when it is --. Optional
// values must be attached with =. Unknown options cannot establish a read.
const GIT_QUERY_VALUE_OPTIONS = new Set([
  '--word-diff-regex', '--src-prefix', '--dst-prefix', '--line-prefix',
  '--output-indicator-new', '--output-indicator-old', '--output-indicator-context',
  '--diff-algorithm', '--anchored', '--ignore-matching-lines', '--diff-filter',
  '--stat-width', '--stat-name-width', '--stat-graph-width', '--stat-count',
  '--inter-hunk-context', '--rotate-to', '--skip-to', '--find-object'
]);
const GIT_QUERY_FLAGS = new Set([
  '--short', '--branch', '--show-stash', '--no-index', '--numstat', '--shortstat',
  '--name-only', '--name-status', '--check', '--summary', '--patch', '--no-patch',
  '--raw', '--binary', '--cached', '--staged', '--exit-code', '--quiet',
  '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-all-space',
  '--ignore-space-change', '--ignore-space-at-eol', '--ignore-cr-at-eol',
  '--ignore-blank-lines', '--patience', '--histogram', '--minimal',
  '--oneline', '--all', '--reverse', '--first-parent', '--no-merges', '--merges',
  '--graph', '--no-decorate', '--topo-order', '--date-order', '--no-renames',
  '--pickaxe-all', '--pickaxe-regex', '--no-prefix', '--default-prefix',
  '--show-toplevel', '--show-prefix', '--show-cdup', '--git-dir', '--git-common-dir',
  '--is-inside-work-tree', '--is-bare-repository', '--verify', '--symbolic-full-name'
]);
const GIT_QUERY_OPTIONAL_VALUES = new Set([
  '--stat', '--color', '--word-diff', '--color-words', '--relative', '--unified',
  '--abbrev', '--short', '--abbrev-ref', '--porcelain', '--untracked-files', '--ignored',
  '--find-renames', '--find-copies', '--break-rewrites', '--decorate', '--pretty'
]);
const GIT_QUERY_ATTACHED_ONLY = new Set([
  '--format', '--date', '--since', '--until', '--before', '--after', '--author',
  '--committer', '--grep', '--max-count', '--skip', '--diff-merges', '--encoding'
]);

function classifyGitQueryArguments(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (!arg.startsWith('-')) continue;
    if (/^--output(?:=|$)/.test(arg)) return shellClassification('write', 'git_output_file');
    const name = arg.split('=', 1)[0];
    if (GIT_QUERY_VALUE_OPTIONS.has(name)) {
      if (arg === name && ++i === args.length) return shellClassification('unknown', 'option_value_missing');
      continue;
    }
    if (GIT_QUERY_FLAGS.has(arg) || GIT_QUERY_OPTIONAL_VALUES.has(name)
        || arg.includes('=') && GIT_QUERY_ATTACHED_ONLY.has(name)) continue;
    if (/^-[SGOIn]$/.test(arg)) {
      if (++i === args.length) return shellClassification('unknown', 'option_value_missing');
      continue;
    }
    if (/^-[SGOI].+/.test(arg) || /^-n\d+$/.test(arg) || /^-\d+$/.test(arg)
        || /^-[pwsbz]+$/.test(arg) || /^-[UMCB](?:\d+%?)?$/.test(arg)
        || /^-u(?:no|normal|all)?$/.test(arg)) continue;
    return shellClassification('unknown', 'git_arguments_unproven');
  }
  return shellClassification('read');
}

function classifyCommandArguments(name, args) {
  if (name === 'git') {
    // Only these global options preserve the supported command interpretation.
    let i = 0;
    while (i < args.length) {
      if (['--no-pager', '--literal-pathspecs', '--no-optional-locks'].includes(args[i])) i++;
      else if (args[i] === '-C' && i + 1 < args.length) i += 2;
      else break;
    }
    const subcommand = args[i];
    args = args.slice(i + 1);
    if (['add', 'commit', 'push', 'merge', 'rebase', 'checkout', 'switch', 'reset', 'restore', 'clean', 'tag'].includes(subcommand)) return shellClassification('write');
    if (subcommand === 'branch') {
      const mutability = classifyGitBranchArguments(args);
      return shellClassification(mutability, mutability === 'unknown' ? 'git_arguments_unproven' : undefined);
    }
    if (subcommand === 'worktree' && args.length === 1 && args[0] === 'prune') return shellClassification('write');
    if (subcommand === 'worktree' && args[0] === 'list'
        && args.slice(1).every(arg => ['--porcelain', '-z', '-v', '--verbose'].includes(arg))) {
      return shellClassification('read');
    }
    if (subcommand === 'merge-base'
        && args.filter(arg => !arg.startsWith('-')).length >= 2
        && args.every(arg => !arg.startsWith('-') || ['--is-ancestor', '--all', '-a'].includes(arg))) {
      return shellClassification('read');
    }
    if (subcommand === 'cat-file' && args.length === 2
        && ['-e', '-t', '-s', '-p'].includes(args[0]) && !args[1].startsWith('-')) {
      return shellClassification('read');
    }
    if (['status', 'diff', 'log', 'show', 'rev-parse'].includes(subcommand)) return classifyGitQueryArguments(args);
    // Listing formats is local. Generating an archive can invoke a configured
    // format command, whose side effects cannot be established from argv.
    if (subcommand === 'archive' && args.length === 1 && ['--list', '-l'].includes(args[0])) {
      return shellClassification('read');
    }
    return shellClassification('unknown', 'git_arguments_unproven');
  }
  if (['npm', 'pnpm', 'yarn'].includes(name) && ['add', 'install', 'remove', 'uninstall', 'publish'].includes(args[0])) return shellClassification('write');
  if (PIP_PROGRAM.test(name) && pipInstall(args)) return shellClassification('write');
  if (name === 'gh' && /^(?:pr (?:create|merge|close)|issue (?:create|close)|release create)$/.test(args.slice(0, 2).join(' '))) return shellClassification('write');
  if (name === 'rg') return classifyRipgrepArguments(args);
  if (READ_SHELL_COMMANDS.has(name)) return shellClassification('read');
  if (['node', 'python', 'python3', 'py'].includes(name) && args.length === 1 && args[0] === '--version') return shellClassification('read');
  return shellClassification('unknown', 'shell_command_unproven');
}

function classifyShell(command) {
  return analyzeShell(command).mutability;
}

// Some installed hook payloads lack command but carry intent text in a legacy
// field. Keep their mutability unproven while retaining hash/dependency facts.
function analyzeShellInput(toolInput) {
  const command = toolInput && toolInput.command;
  const text = typeof toolInput === 'string' ? toolInput
    : toolInput && typeof toolInput === 'object'
      ? String(command || toolInput.patch || toolInput.content || toolInput.new_string || '') : '';
  const analysis = analyzeShell(text);
  if (command || !text) return analysis;
  return { ...analysis, mutability: 'unknown', analysisReason: 'shell_syntax_unproven' };
}

module.exports = { analyzeShell, analyzeShellInput, classifyShell, isDirectDependencyCommand, directDependencyArguments };
