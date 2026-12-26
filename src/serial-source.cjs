'use strict';

// Look only at read commands. Avoid treating log text, search patterns, or a
// quoted command printed as data as a request to open the files they mention.
const SHELL = new Set(['Bash', 'exec_command', 'shell_command']);
const READ = /^(?:Get-Content|gc|cat|type|head|tail|less|more|bat|sed|awk|rg|grep|grep\.exe|findstr|Select-String|sls|git\s+grep)\b/i;
const SEARCH = /^(?:rg|grep|findstr|Select-String|sls|git\s+grep)\b/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|pyi?|rb|php|rs|go|cs|[ch](?:pp)?|java|kt|swift|vue|svelte|html?|css|sql|ps1|sh|lua|dart|fs|scala)$/i;
const TEST = /(?:^|[\\/_.-])(?:tests?|specs?|fixtures?|check|regression|verify|acceptance|diagnostics?)(?:[\\/_.-]|$)/i;
const ERROR = /\b(?:[A-Z]\w*(?:Error|Exception)|E[A-Z]{3,}|TS\d{4})\b/;
const FAILURE = /\b(?:traceback|assertion|stacktrace|failed|failures?|errors?|exceptions?|timeout|regression|test_\w+)\b|异常|失败|报错|堆栈|回归/i;
const TAG = /(?:^|[\\/_.-])(?:item|step|task|ticket|issue)[-_](\d{1,9})(?=$|[\\/_.-])|第\s*(\d{1,9})\s*项/ig;
const DIAG = /diagnos|inspect|debug|trace|verify|triage|investigat|reproduc|排查|诊断|复现|定位|核对|调试|检查|验证/i;
const SAME = /\b(?:this|current|same)\s+(?:test|check|verification|item|issue|failure|regression|task)\b|当前(?:项|任务|验证|检查|测试|回归|问题)|本项|这项/i;

function split(text) {
  const parts = [], notes = [];
  let words = [];
  for (const m of text.matchAll(/"(?:[^\x22\x60\\]|[\x60\\][\s\S])*"|'(?:[^']|'')*'|(?:^|(?<=\s))#[^\n]*|[;\n|&]|[^\s'";|&]+/g)) {
    const token = m[0];
    if (/^[;\n|&]$/.test(token)) {
      if (words.length) parts.push(words);
      words = [];
    } else if (token.startsWith('#')) notes.push(token);
    else words.push(token.replace(/^(['"])([\s\S]*)\1$/,'$2'));
  }
  if (words.length) parts.push(words);
  return {parts, notes};
}

function readWords(tokens) {
  // PowerShell permits both attached and detached assignment/group tokens.
  if (!/^\$(?:[\w]+:)?\w+(?:=|$)/.test(tokens[0])) return tokens;
  const prefix=tokens.slice(0,4).join(' ');
  if (!/^\$[\w:]+\s*=/.test(prefix)) return tokens;
  const words=tokens.slice();
  const packed=words.shift().replace(/^\$[\w:]+/, '');
  if (packed) words.unshift(packed);
  if (!words[0]?.startsWith('=')) return tokens;
  words[0]=words[0].slice(1);
  while (words.length && /^(?:@?\()*$/.test(words[0])) words.shift();
  if (words.length) words[0]=words[0].replace(/^(?:@?\()+/,'');
  return words;
}

function sourceSurvey(name, input, active, context = {}) {
  if (!SHELL.has(name)) return false;
  const cmd = input?.command ?? input?.cmd;
  if (typeof cmd !== 'string' || !cmd) return false;
  const {parts, notes} = split(cmd);
  // An assertion of purpose alone cannot turn a survey into diagnostics.
  // Match a concrete source file in the request, including explicitly named tests, excluding logs.
  const anchors = new Set();
  let foreign = false;
  for (const note of notes) {
    if (!DIAG.test(note)) continue;
    const ids = Array.from(note.matchAll(/\b(?:item|issue|step|task)\s*[-_#]?\s*(\d+)|第\s*(\d+)\s*项/ig), m=>m[1]||m[2]);
    if (ids.some(n=>active.size && !active.has(n))) foreign=true;
    if (/\bnext (?:item|task|feature)\b|下一项|下一个任务/i.test(note)) foreign=true;
    if (!SAME.test(note) && !ids.some(n=>active.has(n))) continue;
    for(const match of note.matchAll(/[\w.-]+\.[a-z]{1,6}\b/ig)){
      if (SOURCE.test(match[0])) anchors.add(match[0].toLowerCase());
    }
  }
  const files = new Set(), searches = new Set();
  let discovery = false, inventory = false, wide = false, anyRead = false;
  const actual=new Set(), scope=new Set();
  let finite=true;
  for (const tokens of parts) {
    const words=readWords(tokens);
    if (!words.length) continue;
    const tool = words[0].toLowerCase()==='git' ? words.slice(0,2).join(' ').toLowerCase() : words[0];
    if (!READ.test(tool)) {
      if (!/^(?:Select-Object|Select|Get-ChildItem|Format-Table|Out-String)$/i.test(tool)) finite=false;
      continue;
    }
    anyRead = true;
    const search = SEARCH.test(tool);
    const args = words.slice(tool==='git grep'?2:1);
    let pattern = '', paths = [], glob = false;
    for (let i=0; i<args.length; i++) {
      const w=args[i];
      if (search && /^(-g|--glob|--type|-t|--iglob)$/i.test(w)) {glob=true; scope.add('glob:' + args[++i]); continue;}
      if (/^(?:-First|-Skip|-Last|-Tail|-Head|-TotalCount|-Encoding|-Context|-A|-B|-C|--max-count|-m)$/.test(w)) {i++; continue;}
      if (/^-Pattern$/i.test(w)) {pattern=args[++i]||''; continue;}
      if (/^-/.test(w)) continue;
      if (search && !pattern && !args.includes('--files') && !/^(Select-String|sls)$/i.test(tool)) {pattern=w; continue;}
      paths.push(...w.split(','));
    }
    const local = new Set();
    if (!paths.length) finite=false;
    for (const raw of paths) {
      const p=raw.replace(/\)+$/,'');
      if (!p) continue;
      if (/[$*?]/.test(p) || !/\.[\w-]+$/.test(p)) finite=false;
      else if (!/\.(?:log|out|err|trace|trx|tap)$/i.test(p)) scope.add(p.replace(/\\/g,'/'));
      if (/\.(log|out|err|trace|trx|tap)$/i.test(p)) continue;
      const ids=Array.from(p.matchAll(TAG),m=>m[1]||m[2]);
      if (active.size && ids.some(n=>!active.has(n))) return true;
      if (SOURCE.test(p)) actual.add(p.toLowerCase().replace(/\\/g,'/'));
      if (ids.length || TEST.test(p) || !SOURCE.test(p)) continue;
      local.add(p.toLowerCase().replace(/\\/g,'/'));
    }
    if (search && (ERROR.test(pattern) || FAILURE.test(pattern))) continue;
    for (const p of local) files.add(p);
    if (!search || (!local.size && paths.length && paths.every(p=>TEST.test(p)||/\.(?:log|out|err)$/i.test(p)))) continue;
    if (pattern) searches.add(pattern);
    if (glob && pattern.includes('|') || /^(?:\^)?(?:def|class|function|interface|struct)(?:\s*\||\s*$)/.test(pattern)) inventory=true;
    if (glob || /\b(?:def|class|function|interface|struct)\b/.test(pattern)) discovery=true;
    if (local.size>=3 && pattern.split('|').length>=4) wide=true;
  }
  // Keep only a bounded fingerprint. A different child, turn, directory, file
  // set, numbered item, or glob cannot borrow the prior successful read.
  if (finite && !foreign && actual.size>=2 && scope.size<=12 && context.turn && context.cwd) {
    const key=require('node:crypto').createHash('sha256').update(JSON.stringify(
      [context.turn,context.cwd,input.workdir||'',...Array.from(scope).sort()])).digest('hex');
    if (context.prior===key) return false;
    context.key=key;
  }
  const focused = [...actual].some(p=>anchors.has(p.split('/').pop()));
  if (!anyRead || focused && !foreign) return false;
  // Several independent lookups or a broad inventory of definitions. A
  // single file, a symbol lookup, and checking test/log output stay usable.
  return foreign || wide || (files.size>=3 && (inventory || searches.size>=2)) ||
    (searches.size>=2 && discovery && (files.size>=2 || searches.size>=3));
}

module.exports = {sourceSurvey};
