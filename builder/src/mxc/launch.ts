import { windowsCommand } from './command-line.js';

/**
 * Reads one JSON object from stdin and starts Copilot. The GitHub token and the MCP
 * config travel only in that payload, so they are not in the container command or
 * the container environment (both of those can be written by the MXC runtime).
 * Single quotes only, so the Windows command-line quoter does not rewrite it.
 */
export const COPILOT_LAUNCHER = [
  "const {spawn}=require('node:child_process');",
  "let b='';",
  "process.stdin.on('data',(c)=>{b+=c});",
  "process.stdin.on('end',()=>{",
  'let s;',
  "try{s=JSON.parse(b)}catch(e){process.stderr.write('launcher');process.exit(2);return}",
  'const env=Object.assign({},process.env);',
  // This launcher may itself be the app's Electron binary in Node mode; Copilot and what it runs must not be.
  'delete env.ELECTRON_RUN_AS_NODE;',
  'if(s.githubToken)env.COPILOT_GITHUB_TOKEN=String(s.githubToken);',
  "const child=spawn(s.exe,s.args,{env:env,windowsHide:true,stdio:['ignore','pipe','pipe']});",
  'let code=1; let streams=0; let exited=false;',
  'const fin=()=>{if(exited && streams>=2)process.exit(code)};',
  // A helper Copilot started (an MCP server, a shell tool) can inherit its pipes and keep them open after Copilot
  // exits: give the output 1.5 s to drain after the exit, then leave, instead of waiting out the whole MXC timeout.
  "child.on('exit',(c)=>{code=c===null?1:c; exited=true; fin(); setTimeout(()=>process.exit(code),1500).unref()});",
  "const pump=(from,to)=>{if(!from){streams++; fin(); return} let n=0; from.on('data',(c)=>{n+=c.length; if(n<=2000000)to.write(c)}); from.on('end',()=>{streams++; fin()}); from.on('error',()=>{streams++; fin()})};",
  'pump(child.stdout,process.stdout);',
  'pump(child.stderr,process.stderr);',
  "child.on('error',(e)=>{process.stderr.write(String(e&&e.message||e));process.exit(1)});",
  '});',
].join('');

export function launcherCommand(nodePath: string): string {
  return windowsCommand([nodePath, '-e', COPILOT_LAUNCHER]);
}
