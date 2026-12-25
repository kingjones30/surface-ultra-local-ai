// The contained agent script: the same loop as agentLoop.ts, as a dependency-free
// `node -e` program that runs inside the MXC container.
//
// It reaches the model only through the filter proxy (`/router` path) and the
// builder tools only through the broker (`/mcp` path, per-run bearer token), so the
// journal, rollback, allow-lists and `mcpRequests` count work exactly as for Copilot.
// A local build needs no internet, so the proxy is started with no egress pins.
// Single quotes only, so the Windows command-line quoter does not rewrite it.
import { windowsCommand } from '../mxc/command-line.js';

export const AGENT_TURN_LINES = 200;

export const AGENT_SCRIPT = [
  "const http=require('node:http');",
  "let b='';",
  "process.stdin.on('data',(c)=>{b+=c});",
  "process.stdin.on('end',()=>{",
  'let s;',
  "try{s=JSON.parse(b)}catch(e){process.stderr.write('AGENT:bad input');process.exit(2);return}",
  'if(!s||typeof s.routerUrl!==\'string\'||typeof s.brokerUrl!==\'string\'||typeof s.token!==\'string\'||typeof s.model!==\'string\'||typeof s.system!==\'string\'||typeof s.user!==\'string\'||!Array.isArray(s.tools)){process.stderr.write(\'AGENT:bad input\');process.exit(2);return}',
  'main(s).then((o)=>{process.stdout.write(JSON.stringify(o))},(e)=>{process.stderr.write(\'AGENT:\'+String(e&&e.message||e));process.exit(1)});',
  '});',
  "function post(url,headers,body,timeoutMs){",
  'return new Promise((resolve,reject)=>{',
  'let u;',
  "try{u=new URL(url)}catch(e){reject(new Error('bad url'));return}",
  'const lib=u.protocol===\'https:\'?require(\'node:https\'):http;',
  'const req=lib.request({hostname:u.hostname,port:u.port||80,path:u.pathname+(u.search||\'\'),method:\'POST\',headers,timeout:timeoutMs},(res)=>{',
  "let out='';",
  "const sid=res.headers['mcp-session-id'];",
  "res.on('data',(c)=>{out+=c});",
  "res.on('end',()=>{resolve({status:res.statusCode||0,headers:res.headers,sessionId:Array.isArray(sid)?sid[0]:sid||null,text:out})});});",
  "req.on('timeout',()=>{req.destroy();reject(new Error('timeout'))});",
  "req.on('error',reject);",
  'if(body!==undefined)req.write(body);',
  'req.end();',
  '});}',
  "function chatBody(s,messages){",
  'const body={model:s.model,messages,temperature:0,tools:s.tools,tool_choice:\'auto\',stream:false};',
  'if(s.maxTokens)body.max_tokens=s.maxTokens;',
  'if(s.reasoningEffort)body.reasoning_effort=s.reasoningEffort;',
  'if(s.thinkingBudget!==undefined)body.thinking_budget_tokens=s.thinkingBudget;',
  'if(s.enableThinking!==undefined)body.chat_template_kwargs={enable_thinking:s.enableThinking};',
  'return JSON.stringify(body);}',
  "function cachedOf(json){",
  "try{const u=json.usage||{};const d=u.prompt_tokens_details||{};if(Number.isFinite(Number(d.cached_tokens)))return Number(d.cached_tokens);}catch(e){}",
  "try{const t=json.timings||{};if(Number.isFinite(Number(t.cache_n)))return Number(t.cache_n);}catch(e){}",
  'return null;}',
  "function textOf(json){",
  "try{const m=(json.choices||[])[0].message||{};const c=m.content;if(typeof c==='string')return c;if(Array.isArray(c))return c.map((p)=>(p&&typeof p.text==='string')?p.text:'').join('');}catch(e){}",
  "return '';}",
  "function toolCallsOf(json){",
  "try{const m=(json.choices||[])[0].message||{};const calls=m.tool_calls||[];if(!Array.isArray(calls))return[];return calls.map((c)=>({id:String(c.id||''),name:String((c.function||{}).name||''),args:String((c.function||{}).arguments||'{}')}));}catch(e){return[]}}",
  "async function mcp(url,token,session,method,params,id,timeoutMs){",
  // No id is a JSON-RPC notification: the broker answers 202 with no body. With an id the
  // broker looks for a request handler and answers -32601 Method not found.
  "const msg=id===undefined?{jsonrpc:'2.0',method,params}:{jsonrpc:'2.0',id,method,params};",
  'const r=await post(url,{\'content-type\':\'application/json\',\'accept\':\'application/json, text/event-stream\',\'authorization\':\'Bearer \'+token,...(session?{\'mcp-session-id\':session}:{})},JSON.stringify(msg),timeoutMs||60000);',
  "if(r.status===401||r.status===403)throw new Error('tool broker refused (HTTP '+r.status+')');",
  "if(id===undefined){if(r.status<200||r.status>=300)throw new Error('tool broker refused '+method+' (HTTP '+r.status+')');return {json:null,session:r.sessionId||session};}",
  "if(!r.text)throw new Error('tool broker gave an empty answer');",
  'let json;',
  "try{json=JSON.parse(r.text)}catch(e){throw new Error('tool broker gave a non-JSON answer')}",
  "if(json.error)throw new Error('tool error: '+String((json.error||{}).message||json.error));",
  'return {json,session: r.sessionId || session};}',
  "function toolText(result){",
  "try{const c=(result||{}).content||[];return c.map((p)=>{if(p&&typeof p.text==='string')return p.text;return JSON.stringify(p)}).join('\\n');}catch(e){return ''}}",
  "async function main(s){",
  'const deadline=Date.now()+(s.timeoutMs||600000);',
  'const maxTurns=s.maxTurns||12;',
  'const chatH={\'content-type\':\'application/json\'};',
  'let session=null;',
  "const init=await mcp(s.brokerUrl,s.token,session,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'local-agent',version:'0.1.0'}},1);",
  'session=init.session;',
  "await mcp(s.brokerUrl,s.token,session,'notifications/initialized',{});",
  "let messages=[{role:'system',content:s.system},{role:'user',content:s.user}];",
  'let turns=0,toolCalls=0,firstTool=null,reachedGates=false;const cached=[];',
  'for(let turn=1;turn<=maxTurns;turn++){',
  'if(Date.now()>=deadline)return {stop:\'timeout\',summary:\'The time budget ran out before the builder model finished.\',turns,toolCalls,firstTool,reachedGates,cached};',
  'turns=turn;',
  "const left=Math.max(1000,Math.min(120000,deadline-Date.now()));",
  "const r=await post(s.routerUrl+'/chat/completions',chatH,chatBody(s,messages),left);",
  "if(r.status!==200)throw new Error('router answered HTTP '+r.status);",
  'let json;',
  "try{json=JSON.parse(r.text)}catch(e){throw new Error('router gave a non-JSON answer')}",
  'const cache=cachedOf(json);cached.push(cache);',
  "process.stderr.write('turn '+turn+' cache: '+(cache===null?'unknown':cache)+' tokens\\n');",
  'const calls=toolCallsOf(json);',
  "if(calls.length===0){const t=textOf(json).replace(/\\s+/g,' ').trim();return {stop:'done',summary:(t||'The builder model stopped without calling a tool.').slice(0,200),turns,toolCalls,firstTool,reachedGates,cached}}",
  "messages.push({role:'assistant',content:textOf(json),tool_calls:calls.map((c)=>({id:c.id,type:'function',function:{name:c.name,arguments:c.args}}))});",
  'for(const c of calls){',
  'toolCalls+=1;if(firstTool===null)firstTool=c.name;',
  "let args={};try{args=c.args.trim()?JSON.parse(c.args):{}}catch(e){messages.push({role:'tool',content:c.name+' was called with arguments that are not JSON.',tool_call_id:c.id});continue}",
  'let text,ok=true;',
  // The broker sends nothing until a tool finishes (a model load or gate run can take minutes): a tool call is
  // bounded by the run's deadline, not a 60 s idle timeout that made the model retry a download still in progress.
  "try{const out=await mcp(s.brokerUrl,s.token,session,'tools/call',{name:c.name,arguments:args},100+toolCalls,Math.max(1000,deadline-Date.now()));session=out.session;text=toolText(out.json.result);}",
  "catch(e){ok=false;text=String(e&&e.message||e)}",
  "messages.push({role:'tool',content:text,tool_call_id:c.id});",
  // Same rule as gatePassed in agentLoop.ts: the target recipe, with every gate that was failing run and passed.
  "if(c.name==='run_gates'&&ok){try{const g0=JSON.parse(text);const g=(g0&&g0.report)||g0;const failing=s.failing||[];const gs=Array.isArray(g.gates)?g.gates:[];const pass=g.pass===true&&(typeof g.recipe!=='string'||!s.recipe||g.recipe===s.recipe)&&failing.every((id)=>gs.some((x)=>x&&x.id===id&&x.status==='pass'));if(pass){reachedGates=true;return {stop:'pass',summary:'Gates passed.',turns,toolCalls,firstTool,reachedGates,cached}}}catch(e){}}",
  "if(c.name==='run_gates')reachedGates=true;",
  // Closes the tool-call loop and the turn loop; the capped return below closes main().
  '}}',
  "return {stop:'capped',summary:'The builder model did not finish within '+maxTurns+' tool turns.',turns,toolCalls,firstTool,reachedGates,cached};}",
].join('');

export function agentCommand(nodePath: string): string {
  return windowsCommand([nodePath, '-e', AGENT_SCRIPT]);
}

export interface AgentScriptInput {
  routerUrl: string;
  brokerUrl: string;
  token: string;
  model: string;
  system: string;
  user: string;
  tools: { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }[];
  maxTurns: number;
  timeoutMs: number;
  /** The recipe being built and the gates that were failing: a run_gates pass must cover them. */
  recipe?: string;
  failing?: string[];
  maxTokens?: number;
  reasoningEffort?: string;
  enableThinking?: boolean;
  thinkingBudget?: number;
}

export interface AgentScriptOutput {
  stop: 'pass' | 'done' | 'capped' | 'timeout';
  summary: string;
  turns: number;
  toolCalls: number;
  firstTool: string | null;
  reachedGates: boolean;
  cached: (number | null)[];
}

export function parseAgentOutput(stdout: string): AgentScriptOutput | null {
  const start = stdout.lastIndexOf('{');
  if (start < 0) return null;
  try {
    const value = JSON.parse(stdout.slice(start)) as AgentScriptOutput;
    if (value && typeof value.summary === 'string' && typeof value.turns === 'number') return value;
  } catch { /* not JSON */ }
  return null;
}
