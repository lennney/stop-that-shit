'use strict';

const HASH_COMMAND = /\b(?:Get-FileHash|md5sum|sha(?:1|224|256|384|512)sum|shasum|b2sum)\b|\bcertutil\b[^\r\n]*\s-hashfile\b|\bopenssl\s+dgst\b/i;
const DEPENDENCY_COMMAND = /\b(?:npm|pnpm|yarn)\s+(?:add|install)\b|\bpip(?:3)?\s+install\b|\bcargo\s+add\b|\bdotnet\s+add\b[^\r\n]*\bpackage\b|\bgo\s+get\b|\bcomposer\s+require\b|\bbundle\s+add\b/i;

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
function staticShellCommands(text) {
  const commands = [];
  let args = [], word = '', inWord = false, quote = null, separator = null;
  let nativeQuotes = false, hasPipe = false;
  const finishWord = () => {
    if (inWord) args.push(word);
    word = ''; inWord = false;
  };
  const finishCommand = () => {
    commands.push({ args, nativeQuotes });
    args = []; nativeQuotes = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i], next = text[i + 1];
    // PowerShell recognizes these quotes; Bash treats them as ordinary text.
    // They are literal only inside a quote of the opposite kind.
    const smartQuote = /[\u2018-\u201b]/.test(char) ? "'"
      : /[\u201c-\u201e]/.test(char) ? '"' : null;
    if (smartQuote && (!quote || quote === smartQuote)) return null;
    if (quote) {
      // Legacy PowerShell native argv can split embedded double quotes back
      // into options. Cmdlets receive the literal argument directly.
      if (quote === "'" && char === '"' || quote === '"' && char === '"' && next === '"') nativeQuotes = true;
      if (char === quote) { quote = null; continue; }
      if (quote === '"' && (char === '$' || char === '`'
          || char === '\\' && /["$`\\\r\n]/.test(next || ''))) return null;
      word += char;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; inWord = true; continue; }
    if (/[ \t]/.test(char)) { finishWord(); continue; }
    if (char === '>') return { redirected: true };
    if (/[$`{}()<@%*?\[\]#]/.test(char)) return null;
    // Bash removes even an escape before an ordinary letter (e.g. --out\put).
    // Without a shell identity, do not interpret an unquoted backslash.
    if (char === '\\') return null;
    if (char === '\r' || char === '\n' || char === ';' || char === '|' || char === '&') {
      finishWord();
      // PowerShell also accepts a standalone CR as a command separator.
      const operator = char === '\r' ? '\n'
        : (char === '&' || char === '|') && next === char ? char + text[++i] : char;
      if (operator === '&') return null;
      if (operator === '|') hasPipe = true;
      if (args.length) finishCommand();
      else if (operator === '\n') continue;
      else return null;
      separator = operator;
      continue;
    }
    if (/\s/.test(char)) return null;
    word += char; inWord = true;
  }
  if (quote) return null;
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
  const kinds = classifications.map(result => result.mutability);
  const mutability = kinds.includes('write') ? 'write'
    : kinds.every(kind => kind === 'read') ? 'read' : 'unknown';
  const decisive = classifications.find(result => result.mutability === mutability);
  return shellClassification(mutability, decisive?.analysisReason);
}

function classifyStaticCommand({ args: [program, ...args], nativeQuotes }) {
  const name = String(program || '').toLowerCase();
  if (WRITE_SHELL_COMMANDS.has(name)) return shellClassification('write');
  const cmdlet = READ_POWERSHELL_COMMANDS.has(name);
  if (nativeQuotes && !cmdlet) return shellClassification('unknown', 'native_quotes_unproven');
  const classifications = [classifyCommandArguments(name, [...args])];
  // Legacy PowerShell drops empty native argv entries. A read must remain a
  // read in both interpretations; cmdlets receive their arguments directly.
  if (!cmdlet && args.includes('')) classifications.push(classifyCommandArguments(name, args.filter(arg => arg !== '')));
  const result = combineClassifications(classifications);
  if (classifications.some(entry => entry.mutability !== result.mutability)) result.analysisReason = 'native_empty_arguments';
  return result;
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
  const text = String(command || '').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  const analysis = staticShellCommands(text);
  if (!analysis || analysis.redirected) return {
    ...shellClassification(analysis?.redirected ? 'write' : 'unknown', analysis?.redirected ? 'shell_redirection' : 'shell_syntax_unproven'),
    hashIntent: HASH_COMMAND.test(text), dependencyIntent: DEPENDENCY_COMMAND.test(text)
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
  const commands = analysis.commands.map((command, index) => ({
    ...classifyStaticCommand(command), text: command.args.join(' '),
    // Static PowerShell content cmdlets receive their literal arguments as data.
    // Dynamic syntax is rejected by staticShellCommands before this point.
    literalContent: literalStdin && index === 0 || analysis.commands.length === 1 && !analysis.hasPipe && ['set-content', 'add-content'].includes(String(command.args[0] || '').toLowerCase())
  }));
  // Proven reads treat their arguments as data. Keep the existing intent checks
  // for writes and unproven programs, independently for each command in a chain.
  return {
    ...combineClassifications(commands),
    hashIntent: commands.some(command => command.mutability !== 'read' && !command.literalContent && HASH_COMMAND.test(command.text)),
    dependencyIntent: commands.some(command => command.mutability !== 'read' && !command.literalContent && DEPENDENCY_COMMAND.test(command.text))
  };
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
    while (args.length) {
      if (['--no-pager', '--literal-pathspecs', '--no-optional-locks'].includes(args[0])) args.shift();
      else if (args[0] === '-C' && args.length > 1) args.splice(0, 2);
      else break;
    }
    const subcommand = args.shift();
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
  if (['pip', 'pip3'].includes(name) && args[0] === 'install') return shellClassification('write');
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
