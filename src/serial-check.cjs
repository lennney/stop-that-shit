'use strict';

const {createHash} = require('node:crypto');
const digest = text => createHash('sha256').update(text).digest('hex');
const SERIAL = digest('rule\0serial');
const DIGEST = /^[a-f0-9]{64}$/;
const direct = /(?:^|[;\n]|&&|\|\|)\s*(?:&\s+)?(?:(?:["']?[^'";\r\n|&]*[\\/])?(?:[a-z0-9_-]+[-_])?(?:regression|verify|test|tests|acceptance)(?:[-_][\w-]+)?\.(?:ps1|cmd|sh)["']?|(?:node(?:\.exe)?\s+--test|(?:npm|pnpm|yarn|cargo|go|dotnet)\s+(?:run\s+)?test|(?:python(?:3)?(?:\.exe)?\s+-m\s+)?(?:pytest|unittest)|(?:python(?:3)?|\$py)\s+(?:\S+[\\/])?manage\.py\s+test))(?=\s|;|$)/i;
const handoff = /^(?:(?:collaboration|multi_agent_v1)\.?)?(?:spawn_agent|send_message|followup_task|send_input|resume_agent|Agent)$/;
const NEXT = /^(?:(?:please|now|also)\s+)*(?:(?:start|begin|work on|implement|investigate|research|look into|review|tackle|move on to|proceed to|take on)\s+(?:the\s+)?(?:next|another|second|later|subsequent|unrelated)\s+(?:independent\s+)?(?:item|outcome|phase|deliverable|feature|task|ticket|issue)\b|(?:in parallel|while .{1,80}?(?:runs?|pending|testing))[,: ]+.{0,35}\b(?:next|another|separate) (?:item|task|feature|issue)\b)|^(?:(?:请|现在|你|同时|先|顺便|并行|直接|提前|开始|去|处理|调查|查一下|研究|开发|实现|做|推进|进入|切到|看看|核对|接手|负责|解决)\s*)+(?:下一(?:个|项|阶段)|另一个(?:问题|任务|需求)|第二项|后面的任务)/i;

function checkId(tool, args, id) {
  if (!id || !['Bash','exec_command','shell_command'].includes(tool)) return null;
  const cmd = args?.command ?? args?.cmd;
  return typeof cmd === 'string' && direct.test(cmd) ? digest('call\0'+id) : null;
}

function finished(tool, input, id, response) {
  const check = checkId(tool, input, id);
  const wait = tool === 'write_stdin' && input?.session_id != null;
  if (!check && !wait) return null;
  if (!response || typeof response !== 'object' || response.error || response.isError) return null;
  const pending = response.session_id;
  const exit = response.exit_code ?? response.exitCode;
  const key = wait ? digest('process\0'+input.session_id) : check;
  if (pending != null && !/^[0-9]+$/.test(String(pending))) return null;
  if (pending != null) return {key, pending:digest('process\0'+pending)};
  // A reply to a write may be just a progress sample.
  if (exit == null || !/^-?\d+$/.test(String(exit))) return null;
  return { key, failed: Number(exit) !== 0 };
}

function validate(checks) {
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return {};
  return Object.fromEntries(Object.entries(checks).filter(([k,v]) => DIGEST.test(k)
    && typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v)));
}

// Retain only an unambiguous item number from a test invocation or its
// redirected QA log. It expires with the check, including after a process handoff.
function checkItem(input) {
  const cmd = input?.command ?? input?.cmd;
  if (typeof cmd !== 'string') return undefined;
  const matches = cmd.matchAll(/(?:\b(?:item|task|issue|ticket|step)[-_\s]+#?(\d{1,9})\b|第\s*(\d{1,9})\s*项|>\s*["']?(?:[^;"'\r\n|<>]*[\\/])?(?:(\d{1,9})[-_][\w-]+|cross[-_]?(\d{1,9})[a-z]?)\.log\b)/gi);
  const ids = new Set(Array.from(matches, m => m[1] || m[2] || m[3] || m[4]));
  return ids.size === 1 ? [...ids][0] : undefined;
}

function checkItems(watch, checks) {
  const entries = Object.keys(checks).flatMap(k => {
    const item = watch?.checkItems?.[k];
    return typeof item === 'string' && /^\d{1,9}$/.test(item) ? [[k,item]] : [];
  });
  return entries.length ? {checkItems:Object.fromEntries(entries)} : {};
}

function commandTag(input) {
  return digest('command\0' + (input.command ?? input.cmd).trim());
}

function begin(watch, turn, key, input) {
  if (!watch?.items?.[SERIAL] || !turn || !key) return;
  watch.checks = {...validate(watch.checks), [key]: turn};
  watch.checkTags = {...watch.checkTags, [key]:commandTag(input)};
  const item = checkItem(input);
  if (item) watch.checkItems = {...watch.checkItems, [key]: item};
}

function finish(watch, receipt) {
  const checks = validate(watch?.checks);
  if (!receipt || !checks[receipt.key]) return;
  const turn = checks[receipt.key], item = watch.checkItems?.[receipt.key];
  const tag = watch.checkTags?.[receipt.key];
  if (receipt.turn && (receipt.turn !== turn || receipt.tag !== tag)) return;
  delete checks[receipt.key];
  if (watch.checkTags) delete watch.checkTags[receipt.key];
  if (receipt.pending) {
    checks[receipt.pending] = turn;
    if (item) watch.checkItems[receipt.pending] = item;
    if (tag) watch.checkTags[receipt.pending] = tag;
  } else if (receipt.failed) {
    watch.failedCheck = turn;
    if (tag) watch.failedItems = {...watch.failedItems, [tag]:item || '-'};
  } else if (tag && watch.failedItems?.[tag]) {
    delete watch.failedItems[tag];
    if (!Object.keys(watch.failedItems).length) {
      delete watch.failedItems;
      delete watch.failedCheck;
    }
  }
  if (Object.keys(checks).length) watch.checks = checks;
  else {
    delete watch.checks;
    delete watch.checkTags;
  }
  const retained = checkItems(watch, checks);
  if (retained.checkItems) watch.checkItems = retained.checkItems;
  else delete watch.checkItems;
}

const numbered = /\b(?:item|issue|task|ticket|step|feature|phase)\s*[-_#]?\s*(\d+)\b|第?\s*(\d+)\s*(?:项|步|阶段|号任务)/ig;
const order = /\b(?:while|meanwhile|concurrently|in parallel|before|simultaneously|in the meantime)\b|并行|同时|期间|之前|趁着|提前|还没|未完成/i;
const nextSubject = /\b(?:next|another|subsequent|unrelated|later|second|separate)\s+(?:independent\s+)?(?:task|item|issue|phase|feature|ticket|deliverable|outcome)\b|下一(?:个|项|阶段)|另一个(?:问题|任务|需求)|第二项|后面的任务/i;
const work = /\b(?:start|begin|prepare|inspect|implement|work on|tackle|investigate|research|develop|move on to|proceed to|take on|build|fix|review|implementing)\b|开始|推进|开发|进入|调查|实现|处理|修复|接手|去做|提前做|解决|并行做|准备|预研|预查/i;
const current = /\b(?:current|same|this) (?:item|task|issue|test|failure|check|verification|regression)\b|当前(?:项|任务|测试|问题|回归)|本项|这项|同一项/i;

const diagnostic = /\b(?:inspect|investigate|diagnose|debug|triage|trace|reproduce|analy[sz]e|locate|identify|review|verify|check|test|retest)\b|排查|定位|复现|诊断|检查|复核|验证|复测|自查|核对/i;
const failure = /\b(?:fail(?:ure|ing|ed|ures)?|regression|error|exception|traceback|fault|timeout)\b|失败|报错|故障|异常|回归|超时/i;
const change = /\b(?:implement(?:ing)?|build|develop|create|start|begin|work on|move on to|proceed to|take on|add|edit|change|modify|ship|deploy)\b|并行做|先做|去做|开发|实现|新增|开始|推进|启动|进入|接手|改动|修改|提交|发布/i;
const negative = /^(?:(?:please|and)\s+)*(?:do not|don't|never|avoid|without|must not|should not|hold off|not yet|defer|skip|until)\b|^(?:请)?(?:不要|禁止|别去|先别|不许|暂缓|不得|暂停|不能|等到|不改|无需)/i;

function requests(text) {
  if (typeof text !== 'string') return [];
  // A request for help remains a request when worded as a question.
  return text.split(/[\n。；;，,?？]|[.!]\s+|\b(?:but|instead|and then)\b|但是/i)
    .map(x=>x.trim()).filter(x=>x && !negative.test(x));
}

function itemNumbers(text) {
  return new Set(Array.from(text.matchAll(numbered), m=>m[1] || m[2]));
}

// A mention of the current *test* can be timing information rather than the
// target of an assignment. Check the requested item before granting support.
function scopedHelp(text, active) {
  const clauses = requests(text);
  const request = clauses.join(' ');
  const numbers = itemNumbers(request);
  if (!request || nextSubject.test(request) || numbers.size > 1) return false;
  if (numbers.size) {
    const id = [...numbers][0];
    if (active.size && !active.has(id)) return false;
    if (!active.has(id) && order.test(request)) return false;
    if (active.has(id) && (work.test(request) || diagnostic.test(request))) return true;
    if (change.test(request)) return false;
  }
  return current.test(request) || (diagnostic.test(request) && failure.test(request) && !change.test(request));
}

function laterWork(text, pending, active = new Set()) {
  const clauses = requests(text);
  const request = clauses.join(' ');
  const numbers = itemNumbers(request);
  const simultaneous = order.test(request);
  if (numbers.size > 1 && simultaneous && (work.test(request) || change.test(request))) return true;
  const inScope = pending && numbers.size > 0 && scopedHelp(request,active);
  return clauses.some(clause => {
    if (NEXT.test(clause)) return true;
    if (!work.test(clause) && !change.test(clause) && !diagnostic.test(clause)) return false;
    if (nextSubject.test(clause)) return true;
    if (!itemNumbers(clause).size) return false;
    if (simultaneous && !active.has([...numbers][0])) return true;
    return pending && !inScope;
  });
}

// Every query must independently identify a failure or a current reference.
// Explicit future subjects override diagnostic vocabulary.
function diagnosticSearch(name, input, targets) {
  if (input?.image_query?.length || input?.literature_search_query?.length) return false;
  const queries = name === 'web_search' ? [{q:input?.query}] : input?.search_query;
  return Array.isArray(queries) && queries.length && queries.every(item => {
    const q = item?.q;
    if (typeof q !== 'string' || nextSubject.test(q) || laterWork(q,true,targets)) return false;
    const error = /\b(?:[A-Z][\w.]{2,}(?:Error|Exception)|E[A-Z]{3,}|TS\d{4}|E\d{4})\b/;
    const numbers = itemNumbers(q);
    if ([...numbers].some(n=>!targets.has(n))) return false;
    const reference = /\b(?:documentation|reference|docs?|specification|manual|API|guide)\b|文档|资料|规范|手册|参考/i.test(q);
    if (reference && !change.test(q) && (current.test(q) || numbers.size===1)) return true;
    return error.test(q) || (current.test(q) && /fail(?:ure|ing|ed)?|error|exception|traceback|timeout|diagnos|失败|错误|报错|异常|超时|排查/i.test(q));
  });
}

// A message to a running thread can launch work just like a new turn. Allow
// status, pauses and narrowly scoped continuations, never a mixed assignment.
function pendingRequest(text,targets) {
  // A timing clause such as "while the current test runs" is not the subject.
  const request=text.replace(/\b(?:while|until|during|before)\s+(?:the\s+)?(?:current|this|same)\s+(?:verification|check|regression|test|task|item)(?:\s+(?:is\s+)?(?:running|runs|finishes|completes|ends|pending))?\b/ig,' ')
    .replace(/(?:在|趁)?当前(?:项|回归|测试|检查|验证)(?:运行|执行|结束|完成)?(?:期间|时|前|之前|中)/g,' ');
  // Split coordinated imperatives before evaluating the target. Keep noun
  // lists and diagnostic steps (inspect a trace and review its logs) together.
  const separated=request
    .replace(/\b(?:and|then|also|plus|meanwhile|as well as)\s+(?=(?:(?:please|also|then|separately)\s+)*(?:implement|build|develop|create|start|begin|prepare|work on|add|edit|change|modify|ship|deploy|fix|diagnose|check|inspect|review|investigate|tackle|take on|move on to|proceed to|do not|don't)\b)/gi,';')
    .replace(/(?:然后|同时|以及|另外|顺便|再去|并且|并|再)(?=(?:请|先|顺便|另外|独立|再|去)*(?:开发|实现|启动|新增|开始|推进|创建|修改|修复|提交|发布|处理|解决|接手|排查|核对|检查|复核|不要|禁止))/g,';');
  if (coordination(separated)) return {help:true,extra:false};
  const clauses=requests(separated);
  const help=scopedHelp(separated,targets);
  const extra=clauses.some(part=>{
    if (!change.test(part) && !work.test(part) && !/创建/.test(part)) return false;
    if (/\b(?:unrelated|independent|separate|another)\b|另一个|独立(?:的)?(?:开发|实现|.{0,16}(?:模块|功能|项目|需求))|无关/i.test(part) &&
        (change.test(part)||/\bfix\b|创建|修复/i.test(part))) return true;
    if (scopedHelp(part,targets)) return false;
    // A supporting read can refer back to the failure in a previous clause.
    if (help && diagnostic.test(part) && !change.test(part) &&
        !nextSubject.test(part) && !itemNumbers(part).size &&
        /\b(?:logs?|traces?|stack|output|results?|errors?|cause|symptoms?|diagnostics?|failure|tests?)\b|日志|堆栈|报错|失败|原因|结果|测试|复现/i.test(part)) return false;
    return true;
  });
  return {help:help&&!extra,extra};
}
function coordination(text) {
  const parts = text.split(/[\n。；;，,]|[.!]\s+|\b(?:but|instead|and then|then)\b|但是|然后/i)
    .map(s=>s.trim()).filter(Boolean);
  return parts.length>0 && parts.every(s=>{
    if (negative.test(s) && !/\b(?:and|also)\s+(?:start|implement|build|investigate|prepare|review)\b|并(?:开始|实施|处理)/i.test(s)) return true;
    if (/^(?:(?:请问?|目前|现在|当前|的|任务|工作|这项|本项|还|整体|最新|是|有){0,6})(?:进度|进展|状态)(?:如何|怎样|怎么样|呢|到哪了|到哪里了|是什么|了吗|吗|了)?[?？!！。.]?$/.test(s)) return true;
    if (change.test(s) || work.test(s) || diagnostic.test(s)) return false;
    return /^(?:(?:please|and|just|only)\s+)*(?:stop|pause|hold|stand by|wait|acknowledged|thanks|status\b|(?:report|send|share|give|what is|what's|any)\b.*\b(?:progress|status|updates?|results?)\b|continue (?:the )?(?:authorized|assigned|existing|ongoing)\b)|^(?:请|仅|只|先)*(?:停止|暂停|待命|等候|收到|谢谢|汇报|报告|同步|进度|状态|继续原(?:任务|核查))/i.test(s);
  });
}

function decision(event, watch, prior) {
  if (!watch?.items?.[SERIAL] || watch.items[SERIAL] === '~') return null;
  const {name,input} = event.action;
  const checks = validate(watch.checks);
  const pending = Object.keys(checks).length > 0 || Boolean(watch.failedCheck);
  const targets = new Set(Object.values(checkItems(watch, checks).checkItems || {}));
  for (const item of Object.values(watch.failedItems || {})) if (item !== '-') targets.add(item);
  const survey = pending && require('./serial-source.cjs').sourceSurvey(name, input, targets, {turn:event.turnId,cwd:event.action.cwd,prior});
  const board = name === 'mcp__codex_multimodel_subagent_router__router_swarm_board' && input?.action === 'assign';
  const thread = /^mcp__codex_app__(?:create_thread|send_message_to_thread)$/.test(name);
  const message = thread ? input?.prompt ?? input?.message ?? input?.text : board
    ? [input.brief, input.scope, input.acceptance].flat().filter(s=>typeof s === 'string').join('\n')
    : input?.message ?? input?.prompt ?? input?.task;
  const completing = /^(?:goals(?:__|\.)?)?update_goal$/.test(name) && input?.status==='complete';
  if (completing && (pending || watch.openPlan===event.turnId && !!event.turnId)) {
    return {outcome:'deny_and_explain',family:'S',reasonCode:'SERIAL_DELIVERY_REQUIRED',
      explanation:'Current verification or planned acceptance is still open.',
      nextStep:'Check the outstanding result, finish or explicitly reconcile the remaining plan, then complete the goal.'};
  }
  const dispatch = (board || thread || handoff.test(name)) && typeof message === 'string';
  const launch = board || thread || handoff.test(name) && !name.endsWith('send_message');
  const support = pending && dispatch ? pendingRequest(message,targets) : null;
  const currentHelp = support?.help;
  const active = name === 'update_plan' && Array.isArray(input?.plan)
    ? input.plan.filter(x=>x?.status==='in_progress') : [];
  // A bare readiness question to a running sibling neither starts a turn
  // nor assigns work. Never apply this exception to spawn, follow-up or chat.
  const readiness = dispatch && name.endsWith('send_message') &&
    /^(?:can|could|would) you (?:begin|start) (?:the )?next (?:item|phase|task)\s*\?$/i.test(message.trim());
  const requestsNext = dispatch && !readiness && (laterWork(message,pending,targets) ||
    support?.extra && (launch || board || /^(?:please |could you |can you )?(?:check|diagnose|review|report|start|implement|build|while|inspect|investigate|fix|wait|pause|hold)\b|^(?:请|先|排查|复核|核对|检查|当前|在当前|暂停|开发|实现)/i.test(message.trim())))
    || active.some(s=>laterWork(s.step,pending,targets));
  // A search is deferrable while the current verification is still running.
  // Direct references, local reads, corrections and status checks stay available.
  const search = /^(?:webrun|web__run|web\.run|web_search)$/.test(name)
    && (name === 'web_search' || input?.search_query?.length || input?.image_query?.length || input?.literature_search_query?.length);
  // The host may redact a launch message. Do not infer that an unidentified
  // new assignment belongs to this item while a test is still outstanding.
  if (!survey && !requestsNext && !(pending && ((search && !diagnosticSearch(name,input,targets)) || launch && !currentHelp)) && active.length <= 1) return null;
  return {outcome:'deny_and_explain',family:'S',reasonCode:'SERIAL_DELIVERY_REQUIRED',
    explanation:'Serial delivery requested in turn '+watch.items[SERIAL]+'. '+
      (pending?'The current verification is still running.':'This action explicitly starts another outcome.'),
    nextStep:survey ? 'Defer the separate source survey until verification finishes. For a multi-file investigation of this check, name the relevant file in a diagnostic comment, e.g. # diagnose current failure in parser.py. Keep unrelated reads separate.' : 'Finish and verify the current item. After verification, send the specific released item by name. Current-item tests, corrections and status checks can continue.'};
}
module.exports = {checkId, commandTag, finished, validate, checkItems, begin, finish, decision, SERIAL};
