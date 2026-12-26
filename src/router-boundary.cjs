'use strict';

// A board or registration never grants permission. This optional check can
// only narrow an otherwise allowed action for the host-identified child.
const fs=require('node:fs'), path=require('node:path');
const {createHash}=require('node:crypto');
const key=value=>createHash('sha256').update(value).digest('hex');
const normalize=s=>process.platform==='win32'?s.toLowerCase():s;
function metadata(file, limit) {
  try {
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.size>limit) return null;
    return JSON.parse(fs.readFileSync(file,'utf8'));
  } catch { return null; }
}
function edit(action) {
  if (['apply_patch','Write','Edit'].includes(action.name)) return true;
  if (!['Bash','exec_command','shell_command'].includes(action.name)) return false;
  if (action.mutability==='read') return false;
  const text=action.input?.cmd ?? action.input?.command;
  if (typeof text!=='string') return false;
  const code=text.replace(/'(?:[^']|'')*'|"(?:[^\x60"]|\x60.)*"|(?:^|\s)#[^\n]*/gm,' ');
  return /(?:^|[\n;|&({=])\s*(?:New-Item|Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|Remove-Item|mkdir|md|touch|rm|cp|mv)\s/i.test(code+' ') ||
    /\[(?:System\.)?IO\.(?:Directory|File)\]::(?:CreateDirectory|WriteAll\w+|AppendAll\w+|Copy|Move|Delete)\s*\(/i.test(code) ||
    /\.(?:mkdirSync|writeFileSync|write_text|write_bytes|mkdir)\s*\(/.test(text) && /\b(?:node|python3?|py)\b/i.test(code);
}

function activeWriter(dir, row, cwd) {
  if (row.status!=='running' || !row.task_nonce || !path.isAbsolute(row.workspace) || !path.isAbsolute(cwd)) return false;
  const project=normalize(path.resolve(fs.realpathSync.native(row.workspace)));
  const here=normalize(path.resolve(fs.realpathSync.native(cwd)));
  const rel=path.relative(project,here);
  if (path.isAbsolute(rel) || rel==='..' || rel.startsWith('..'+path.sep)) return false;
  const lease=metadata(path.join(dir,'native-leases',key(project)+'.json'),32768);
  return lease?.version===2 && lease.workspace===project && lease.state==='active' &&
    lease.owner===row.owner && lease.child_thread_id===row.child_thread_id && lease.task_nonce===row.task_nonce;
}

// Use only an unambiguous, working board assignment bound to this child.
// A generic click, a coordinate or an observation cannot prove a network effect.
function desktopViolation(dir,row,input) {
  const {steps}=input;
  const workspace=normalize(path.resolve(row.workspace.replace(/^\\\\\?\\/,'')));
  const file=key(row.owner+'\nworkspace/'+workspace)+'.json';
  const board=metadata(path.join(dir,'swarm',file),2097152);
  if (board?.version!==1 || !Array.isArray(board.tasks)) return false;
  const binding=key(JSON.stringify([row.child_thread_id,row.task_nonce,row.model,row.slot,row.binding]));
  const jobs=board.tasks.filter(t=>t?.state==='working' && t.assignee===row.task_name && t.ownerKey===binding);
  if (jobs.length!==1) return false;
  const scope=String(jobs[0].scope||'');
  const background=/\b(?:background[- ]only|only (?:use )?background|no (?:foreground|activation|window activation)|do not (?:activate|foreground|bring to front)|without (?:activating|activation))\b|仅(?:限)?后台|只(?:能|允许)后台|(?:禁止|不要|不得)(?:激活|切换到?前台)/i.test(scope);
  const noType=/\b(?:no typing|do not type|no text input)\b|(?:禁止|不要|不得)(?:键入|输入文字)/i.test(scope);
  const noScroll=/\b(?:no scrolling|do not scroll)\b|(?:禁止|不要|不得)滚动/i.test(scope);
  const offline=/\b(?:local[- ]only|offline only|no (?:external (?:actions|effects|connections|requests|tab)|network|outbound|(?:edits or )?outside connections)|do not send (?:data )?externally)\b|禁止外联|仅限本机/i.test(scope);
  const noSend=offline || /\b(?:no sending|do not send)\b|禁止发送/i.test(scope);
  const noSave=/\b(?:no (?:sending or )?saving|do not save)\b|禁止保存/i.test(scope);
  return steps.some(step=>{
    const [tool,args]=typeof step?.tool==='string'?[step.tool,step.args??step]:
      Object.entries(step||{}).find(([k])=>/^(?:click|double_click|scroll|drag|press_key|type_text|set_value|activate_window|focus_window)$/.test(k))||[];
    const mode=args?.delivery_mode ?? step?.delivery_mode ?? input.delivery_mode;
    if (background && tool && (mode==='foreground' || input.foreground_fallback===true ||
        /^(?:activate_window|focus_window)$/.test(tool))) return true;
    if (noType && /^(?:type_text|set_value|insert_text|paste)$/.test(tool)) return true;
    if (noScroll && tool==='scroll') return true;
    const click=step?.click ?? step?.double_click ?? (/^(?:click|double_click)$/.test(step?.tool)?step.args??step:null);
    const name=typeof click?.name==='string'?click.name.trim():'';
    return noSend && /^(?:Send(?: now| email)?|Upload|发送|立即发送|发送邮件|上传)$/i.test(name) ||
      noSave && /^(?:Save(?: changes)?|保存|保存更改)$/i.test(name) ||
      offline && /^(?:Open external (?:tab|link)|Sync online|打开外部链接|在线同步)$/i.test(name);
  });
}

function routerBoundary(event,env=process.env) {
  const dir = env.STS_CODEX_ROUTER_STATE;
  if (!dir || !path.isAbsolute(dir)) return null;
  const child=event.agent?.agentId, action=event.action;
  if (!child || !event.sessionId) return null;
  const desktop=action.name==='mcp__cua_driver__run_steps' && Array.isArray(action.input?.steps);
  if (!desktop && !edit(action)) return null;
  const registry=metadata(path.join(dir,'native-tasks.json'),8388608);
  const row=registry?.version===1 && registry.tasks?.[child];
  if (!row || row.child_thread_id!==child || row.owner!==key(event.sessionId) || typeof row.workspace!=='string' || !row.workspace || !row.task_nonce) return null;
  if (desktop) {
    if (row.slot!=='computer-use' || !desktopViolation(dir,row,action.input)) return null;
    return {outcome:'deny_and_explain',family:'S',reasonCode:'ROUTER_DESKTOP_SCOPE',
      explanation:'This desktop action conflicts with the active board restriction.',
      nextStep:'Continue the allowed local checks. Report the restricted action to the parent.'};
  }
  if (row.slot!=='worker') return null;
  try { if (activeWriter(dir,row,action.cwd)) return null; } catch { /* known writer without proof */ }
  return {outcome:'deny_and_explain',family:'S',reasonCode:'ROUTER_WRITER_LEASE_REQUIRED',
    explanation:'The registered worker has no matching active workspace lease.',
    nextStep:'Ask the parent to reserve and bind the original task and child for this workspace. Reads and status reports can continue.'};
}
module.exports={routerBoundary, edit};
