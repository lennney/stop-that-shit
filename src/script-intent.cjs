'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = /\.(?:[cm]?js|pyw?|ps1|psm1|sh|bash)$/i;
const DRIVER = /^(?:node|python(?:3(?:\.\d+)?)?|py|pwsh|powershell|bash|sh)(?:\.exe)?$/i;
const WORDS = /"[^"\r\n]*"|'[^'\r\n]*'|[^\s;&|'"<>]+|[;\n|&]/g;
const directApi = text => require('./hash-intent.cjs').containsHashApi(text);
function codeOnly(text, file) {
  const quoted = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  const python = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|#[^\n]*/g;
  if (/\.pyw?$/i.test(file)) return text.replace(python,' ');
  if (/\.[cm]?js$/i.test(file)) return text.replace(quoted,' ');
  return text.replace(/^\s*#[^\n]*/gm,'');
}

// The cwd supplied by the host is the outer boundary. Never follow a
// junction/symlink, read a device, traverse a UNC path, or evaluate a script.
function localSource(root, file) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || [root,file].some(s=>/^(?:[\\/]{2}|[\\/]\?\?)/.test(s))) return '';
  if (file.length>1024 || /[:*?"<>|\0]/.test(file.replace(/^[a-z]:[\\/]/i,''))) return '';
  try {
    const target=path.resolve(root,file);
    const rel=path.relative(root,target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
    const parts=rel.split(path.sep);
    if (parts.length>24 || parts.some(s=>/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s))) return '';
    if (fs.lstatSync(root).isSymbolicLink()) return '';
    let cursor=root;
    for (const part of parts) {
      cursor=path.join(cursor,part);
      if (fs.lstatSync(cursor).isSymbolicLink()) return '';
    }
    const info=fs.statSync(target);
    if (!info.isFile() || info.size>262144 || !info.size) return '';
    const fd=fs.openSync(target,'r');
    try {
      const data=Buffer.alloc(info.size);
      const n=fs.readSync(fd,data,0,data.length,0);
      return data.toString(data[0]===255 && data[1]===254?'utf16le':'utf8',0,n);
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

// Include an explicitly named local source when a new script is made by
// transforming an existing one. Never evaluate shell expressions or JS.
function derivedSources(text) {
  if (!/\b(?:writeFile(?:Sync)?|Set-Content|Out-File|WriteAllText|Copy-Item)\b/i.test(text) ||
      !/\b(?:node|python3?|py|pwsh|powershell|Copy-Item|Set-Content|Out-File)\b/i.test(text)) return [];
  // Copying notes from source into a text report is not creating a script.
  if (!/(?:Set-Content|Out-File|Copy-Item|writeFile(?:Sync)?|WriteAllText)\b[^;\n]{0,300}?(?:\.(?:[cm]?js|pyw?|ps1|sh|bash)\b|\$[\w:]+)/i.test(text)) return [];
  // Trace script sinks backwards through PowerShell assignments and pipes.
  // Quoted inline programs stay together. A later, separate read is not input.
  const commands=[];
  let start=0,quote='',depth=0;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='\x60' && quote!=="'"){ i++;continue; }
    if(quote){ if(c===quote){ if(text[i+1]===c)i++;else quote=''; } continue; }
    if(c==='"'||c==="'"){ quote=c;continue; }
    if('({['.includes(c))depth++;
    if(')}]'.includes(c)&&depth)depth--;
    if(depth || !';\n'.includes(c))continue;
    if(c==='\n' && (text.slice(start,i).trimEnd().endsWith('|') || /^\s*\|/.test(text.slice(i+1))))continue;
    commands.push(text.slice(start,i)); start=i+1;
  }
  commands.push(text.slice(start));
  const needed=new Set(), sources=[];
  const write=/\b(?:Set-Content|Out-File|Copy-Item|writeFile(?:Sync)?|WriteAllText)\b[^;\n]{0,300}?(?:\.(?:[cm]?js|pyw?|ps1|psm1|sh|bash)\b|\$[\w:]+)/i;
  for(let i=commands.length-1;i>=0;i--){
    const cmd=commands[i];
    const bind=/^\s*(\$[\w:]+)\s*(\+?=)/.exec(cmd);
    if(!write.test(cmd) && !(bind && needed.has(bind[1].toLowerCase())))continue;
    if(bind && bind[2]==='=')needed.delete(bind[1].toLowerCase());
    const rhs=bind?cmd.slice(bind[0].length):cmd;
    for(const name of rhs.match(/\$[\w:]+/g)||[])needed.add(name.toLowerCase());
    for (const m of rhs.matchAll(/(?:\breadFile(?:Sync)?\s*\(\s*|\b(?:Get-Content|Copy-Item)\s+(?:-(?:LiteralPath|Path|Raw)\s+)*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([\w$./\\:-]+))/gi)) {
      sources.push(m[1]||m[2]||m[3]);
      if (sources.length===6) return sources;
    }
  }
  return sources;
}

function invokedScript(text, cwd, workdir) {
  if (!cwd || text.length>262144 || !/\.(?:[cm]?js|pyw?|ps1|psm1|sh|bash)\b/i.test(text)) return false;
  if (typeof cwd!=='string' || typeof workdir==='string' && /^[\\/]{2}/.test(workdir)) return false;
  let base=typeof workdir==='string'?path.resolve(cwd,workdir):cwd;
  const vars=new Map([['$pwd',base]]);
  const resolve=s=>{
    if (s.length>2048) return s;
    let remaining=2048;
    return s.replace(/\$[\w:]+/g,k=>{
      const value=vars.get(k.toLowerCase())??k;
      remaining-=value.length;
      return remaining>=0?value:k;
    });
  };
  let inspected=0;
  function contains(file) {
    if (!file || !SCRIPT.test(file) || file.includes('$') || ++inspected>6) return false;
    const src=localSource(cwd,path.resolve(base,file));
    return Boolean(src && directApi(codeOnly(src,file)));
  }
  for (const line of text.match(/(?:'[^'\r\n]*'|"[^"\r\n]*"|[^;|&'"\r\n])+/g)||[]) {
    const input=line.trim();
    const bind=/^(\$[\w:]+)\s*=\s*(.+)$/.exec(input);
    const tokens=((bind?.[2]||input).match(WORDS)||[]).map(w=>resolve(w.replace(/^(['"])(.*)\1$/,'$2')));
    if (!tokens.length) continue;
    if (bind) {
      const v=tokens.length===1?tokens[0]:/^join-path$/i.test(tokens[0]) && tokens.length===3?path.join(tokens[1],tokens[2]):'';
      if (v && v.length<=1024 && vars.size<48) vars.set(bind[1].toLowerCase(),v);
      else vars.delete(bind[1].toLowerCase());
    }
    const tool=path.basename(tokens[0]);
    if (/^(?:cd|Set-Location)$/i.test(tool)) { base=path.resolve(base,tokens.at(-1)); continue; }
    let file=tokens[0];
    if (DRIVER.test(tool)) {
      let i=1;
      for (;i<tokens.length && tokens[i].startsWith('-');i++) {
        if (/^-(?:e|c|command|m|p|eval|-eval|-test)$/i.test(tokens[i])) break;
        if (/^-(?:X|W|ExecutionPolicy)$/i.test(tokens[i])) i++;
      }
      file=tokens[i];
    }
    if ((DRIVER.test(tool) || /\.ps1$/i.test(file)) && contains(file)) return true;
  }
  return derivedSources(text).some(file=>contains(resolve(file)));
}

function scriptHashIntent(text) {
  if (!directApi(text)) return false;
  // Data piped to a named script is not its source. Check the named file in
  // invokedScript and scan inline source only for an actual evaluation flag.
  const runner=/(?:^|[;|&\n])\s*(?:["']?[^;"'\n|&]*[\\/])?(?:node|py|python(?:3(?:\.\d+)?)?|pwsh|powershell|sh|bash)(?:\.exe)?["']?\s+(?:-[\w-]+\s+)*-(?:e|c|p|command|eval|-eval)\s|\b(?:Invoke-Expression|iex)\b/i;
  const writer=/\b(?:Set-Content|Add-Content|Out-File|WriteAll(?:Lines|Text)|writeFile(?:Sync)?|write_text)\b|>>?/i;
  return runner.test(text) || writer.test(text) && (/\.(?:[cm]?[jt]s|pyw?|ps1|psm1|sh|bash)\b/i.test(text) ||
    /(?:-LiteralPath|-Path|Set-Content|Out-File|>|Add-Content)\s+["']?\$/i.test(text));
}

module.exports={scriptHashIntent,invokedScript};
