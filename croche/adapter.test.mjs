import assert from "node:assert/strict";
import {fork} from "node:child_process";
import {once} from "node:events";
import {existsSync,mkdtempSync,readFileSync,rmSync,symlinkSync} from "node:fs";
import test from "node:test";
import {setTimeout as sleep} from "node:timers/promises";
import { installCatalog,installStream,wrapTools,piSystemPrompt } from "./adapter.mjs";
import { createAgentSessionServices,createAgentSessionFromServices } from "../packages/coding-agent/dist/core/agent-session-runtime.js";
import { SessionManager } from "../packages/coding-agent/dist/core/session-manager.js";
import { SettingsManager } from "../packages/coding-agent/dist/core/settings-manager.js";
import { FooterComponent } from "../packages/coding-agent/dist/modes/interactive/components/footer.js";
import { initTheme } from "../packages/coding-agent/dist/modes/interactive/theme/theme.js";

async function setup(t){
 const cwd=process.cwd();
 const services=await createAgentSessionServices({cwd,settingsManager:SettingsManager.inMemory({retry:{enabled:false}}),
 resourceLoaderOptions:{noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true}});
 const model={id:"one",provider:"croche",api:"openai-completions",name:"one",baseUrl:"",input:["text"],reasoning:false,
 contextWindow:131072,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
 const {session}=await createAgentSessionFromServices({services,sessionManager:SessionManager.inMemory(cwd),model,tools:["read"]});
 t.after(()=>session.dispose());
 return {model,session,services};
}

// As Core returned them for a passive agent (SDK 0.8.3), without the fields that we do not read.
const at="2026-12-26T03:03:53.981Z",bash=(id,command,status,text)=>({type:"tool",id,tool:"bash",args:{command},status,at,...text&&{delivered:{text}}});
const rows=[{type:"input",kind:"user",status:"answered",at,text:"first question"},bash("c1","ls -a","completed","a.txt"),
 {type:"message.end",status:"completed",at,text:"It has one file."},{type:"input",kind:"user",status:"failed",at,text:"second question",error:{code:"request_failed",message:"Private text"}},
 bash("c2","false","failed","went wrong"),bash("c3","sleep 9","running")];

// stdout/stderr scrollback is hidden by the full-screen editor.
for(const used of [null,1])test("interactive "+(used?"resume":"startup")+" shows the session in the header without Pi startup requests",async t=>{
 const {model}=await setup(t);
 const home=mkdtempSync("/tmp/croche-startup-");
 // Satisfy the local --version probes so missing tools never trigger installer downloads.
 for(const tool of ["fd","rg"])symlinkSync(process.execPath,home+"/"+tool);
 const child=fork(new URL("./fixtures/startup.mjs",import.meta.url),[],{
  cwd:home,timeout:20000,stdio:["pipe","pipe","pipe","ipc"],
  env:{HOME:home,PATH:home+":"+process.env.PATH,PI_CODING_AGENT_DIR:home+"/pi"}
 });
 t.after(()=>{child.kill();rmSync(home,{recursive:true,force:true});});
 let stderr="";
 child.stdout.resume();
 child.stderr.on("data",data=>{stderr+=data;});
 const messages=[];
 child.on("message",message=>{
  if(message.op==="open")child.send({id:message.id,result:{
   models:[{id:model.id,selected:true,reasoning:["off"],level:"off"}],current:{id:"fixture",used},...used&&{pending:1,interrupted:1}
  }});
  else if(message.op==="earlier")child.send({id:message.id,result:{rows,all:false}});
  else if(message.op==="ready")child.send({id:message.id,result:null});
  else if(message.op==="usage"){
   messages.push("usage");
   child.send({id:message.id,result:{footer:"Weekly plan: 12% used"}});
  }else messages.push(message);
 });
 child.send(model);
 assert.equal((await once(child,"exit"))[0],0,stderr);
 assert.equal(messages[0],"usage");
 assert.deepEqual(messages[1].attempts,[]);
 assert.equal(messages.length,2);
 assert.match(messages[1].header,used?/Resumed fixture\. Older messages aren’t displayed\./:/New session fixture/);
 assert.doesNotMatch(stderr,/Resumed fixture/);
 // Nothing is missing, in the order of the conversation: the reason of a failure comes after what the agent did before it.
 const shown=["first question","ls -a","a.txt","It has one file.","second question","false","went wrong","No result","request_failed","Warning: 1 pending tool calls. 1 may have changed files."];
 const chat=messages[1].chat.replace(/\x1b\[[\d;]*m/g,"");
 assert.deepEqual(shown.map(text=>chat.indexOf(text)).filter((at,i,all)=>at<=(all[i-1]??-1)),used?[]:shown.map(()=>-1),chat);
 assert.equal(messages[1].copy,used?"It has one file.":undefined);
});

// Without the skills and templates of the person who runs the tests.
const nobody={...process.env,HOME:"/nonexistent",PI_CODING_AGENT_DIR:"/nonexistent/pi"};
for(const [flags,expected] of [
 [[],["bash","edit","read","write"]],
 [["--tools","+grep"],["bash","edit","grep","read","write"]],
 [["-t","read,ls"],["ls","read"]]
])test("passive tool declarations "+(flags.join(" ")||"by default"),async t=>{
 const {model}=await setup(t);
 const child=fork(new URL("./fixtures/pi-child.mjs",import.meta.url),[...flags,"hello"],{timeout:10000,env:nobody});
 t.after(()=>child.kill());
 child.send(model);
 const [open]=await once(child,"message");
 assert.equal(open.op,"open");
 assert.deepEqual(open.data.tools.map(tool=>tool.name).sort(),expected);
 child.send({id:open.id,result:{models:[{id:model.id,selected:true,reasoning:["off"],level:"off"}]}});
 const [turn]=await once(child,"message");
 assert.equal(turn.data.input[0].content,"hello");
 if(!expected.includes("bash")){
  child.send({id:turn.id,result:{status:"completed",output:[]}});
  assert.equal((await once(child,"exit"))[0],0);
  return;
 }
 // A killed launcher must not leave the agent's command running.
 const folder=mkdtempSync("/tmp/croche-command-");
 const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
 const until=async(done,what)=>{for(let i=0;i<100&&!done();i++)await sleep(50);assert.ok(done(),what);};
 let command=0;
 t.after(()=>{if(command&&alive(command))process.kill(command);rmSync(folder,{recursive:true,force:true});});
 child.on("message",({id})=>child.send({id,result:null}));
 child.send({id:turn.id,result:{status:"completed",output:[{type:"tool_call",callId:"one",name:"bash",
  arguments:{command:"sleep 60 & echo $! > "+folder+"/pid; wait"}}]}});
 await until(()=>existsSync(folder+"/pid")&&(command=Number(readFileSync(folder+"/pid","utf8"))),"the command runs");
 assert.ok(alive(command));
 child.disconnect();
 assert.equal((await once(child,"exit"))[0],1);
 await until(()=>!alive(command),"the command ended with the launcher");
});

// The same rules as Core's project_config/passive.rs. CI cannot load the private SDK, and one refused tool stops every
// session from opening. check-binary-open.py asks the real SDK on each build.
const keywords={object:["properties","required","additionalProperties"],array:["items","minItems","maxItems"],
 string:["minLength","maxLength","enum"],number:["minimum","maximum"],integer:["minimum","maximum"],boolean:[]};
function refused(schema,at){
 const allowed=keywords[schema.type];
 if(!allowed)return [at+" type"];
 return [...Object.keys(schema).filter(key=>!["type","description",...allowed].includes(key)).map(key=>at+" "+key),
  ...(schema.type==="object"&&(schema.additionalProperties??false)!==false?[at+" open object"]:[]),
  ...Object.entries(schema.properties??{}).flatMap(([name,value])=>refused(value,at+"/"+name)),
  ...(schema.type==="array"?refused(schema.items??{},at+"/items"):[])];
}
test("Core accepts the declaration of every tool, app setup included",async t=>{
 const {model}=await setup(t);
 const skills=mkdtempSync("/tmp/croche-tools-");
 const child=fork(new URL("./fixtures/pi-child.mjs",import.meta.url),["--tools","+grep,+find,+ls","hello"],{timeout:10000,env:nobody});
 t.after(()=>{child.kill();rmSync(skills,{recursive:true,force:true});});
 child.send({...model,skills});
 const [open]=await once(child,"message");
 assert.deepEqual(open.data.tools.map(tool=>tool.name).sort(),["bash","croche_setup","edit","find","grep","ls","read","write"]);
 assert.deepEqual(open.data.tools.flatMap(tool=>refused(tool.parameters,tool.name)),[]);
 assert.deepEqual(open.data.tools.find(tool=>tool.name==="croche_setup").parameters,{type:"object",additionalProperties:false,
  properties:{platform:{type:"string",enum:["node","react-native","swift","kotlin"]}}});
});

for(const [target,label] of [[131072,"128K"],[65536,"64K"]])test("passive footer shows weekly usage and keeps the "+label+" context target across model switches",async t=>{
 const {model,session,services}=await setup(t);
 initTheme("dark");
 await installCatalog(services.modelRuntime,session,{...model,contextWindow:target},[
  {id:"one",selected:true,reasoning:["off"],level:"off",contextWindow:1048576},
  {id:"two",reasoning:["off"],level:"off",contextWindow:262144}
 ]);
 installStream(session,model,async()=>assert.fail("unexpected RPC"),()=>{});
 const footer=new FooterComponent(session,{getGitBranch:()=>null,getAvailableProviderCount:()=>1,getExtensionStatuses:()=>new Map()},{planUsage:"Weekly plan: 12.3% used"});
 assert.equal(session.model.contextWindow,target);
 assert.doesNotMatch(footer.render(120)[1],/prompt|target/);
 assert.match(footer.render(120)[1],/Weekly plan: 12.3% used/);
 assert.doesNotMatch(footer.render(120)[1],/credits/i);
 await session.cycleModel();
 assert.equal(session.model.id,"two");
 assert.equal(session.model.contextWindow,target);
 assert.doesNotMatch(footer.render(120)[1],/prompt|target/);
});

test("Croche catalog, streaming, steering and auth delegation",async t=>{
 const {model,session,services}=await setup(t);
 const runtime=services.modelRuntime;
 const auth=t.mock.method(runtime,"getAuth",()=>{throw Error("pi must not request a provider key");});
 await installCatalog(runtime,session,model,[{id:"one",reasoning:["off"],level:"off",selected:true},{id:"two",reasoning:["low","high"]}]);
 const requests=[],deltas=[];
 let emit,finish,cancelling=false;
 const started=Promise.withResolvers();
 installStream(session,model,async(op,data)=>{
  if(op==="cancel"){
   // The request can end before its cancel does. Core refuses the next message until then.
   cancelling=true;
   finish({status:"cancelled"});
   await new Promise(done=>setTimeout(done,20));
   cancelling=false;
   return;
  }
  requests.push(data);
  if(cancelling)throw Error("busy");
  if(requests.length===1){
   started.resolve();
   return new Promise(done=>{finish=done;});
  }
  emit({type:"message.delta",text:"hel"});
  emit({type:"message.delta",text:"lo"});
  return {status:"completed",output:[{type:"message",text:"hello"}]};
 },fn=>{emit=fn;});
 session.subscribe(e=>{if(e.assistantMessageEvent?.type==="text_delta")deltas.push(e.assistantMessageEvent.delta);});
 const first=session.prompt("start");
 await Promise.race([started.promise,first]);
 assert.ok(finish);
 await session.prompt("change",{streamingBehavior:"steer"});
 await first;
 assert.equal(requests.length,2);
 assert.equal(requests[1].interrupt,true);
 assert.deepEqual(requests[1].input,[{type:"message",content:"change"}]);
 assert.deepEqual(deltas,["hel","lo"]);
 await session.setModel(runtime.getModel("croche","two"));
 session.setThinkingLevel("high");
 await session.prompt("next");
 assert.equal(requests[2].model,"two");
 assert.equal(requests[2].reasoning,"high");
 assert.equal(auth.mock.callCount(),0);
});

for(const moment of ["reject","ack","body","finished","image"])test("tool boundary "+moment,async t=>{
 const {session,model}=await setup(t);
 const {agent}=session;
 const trace=[],requests=[],results=[];
 const tool=agent.state.tools.find(t=>t.name==="read");
 tool.execute=async(id,input,signal)=>{
  trace.push("body "+id);
  if(moment==="body"){
   agent.abort();
   signal.throwIfAborted();
  }
  return {content:[{type:"image",mimeType:"image/png",data:""}]};
 };
 wrapTools([tool],async(op,id)=>{
  trace.push(op+" "+id);
  if(moment==="reject")throw Error("journal unavailable");
  if(moment==="ack")agent.abort();
  await Promise.resolve();
  trace.push("ack");
 });
 session.subscribe(e=>{
  if(e.type==="tool_execution_end"&&moment==="finished")agent.abort();
  if(e.type==="turn_end")results.push(...e.toolResults);
 });
 installStream(session,model,async(op,request)=>{
  trace.push(op);
  requests.push(request);
  if(requests.length===1){
   return {status:"requires_tool_results",output:[{type:"tool_call",callId:"c1",name:"read",arguments:{path:"LICENSE"}}]};
  }
  return {status:"completed",output:[{type:"message",text:"done"}]};
 },()=>{});
 await session.prompt("read");
 assert.equal(results.length,1);
 if(moment==="reject"){
  assert.deepEqual(trace,["respond","started c1","respond"]);
  assert.equal(results[0].isError,true);
  assert.equal(requests[1].input[0].isError,true);
  assert.match(requests[1].input[0].output,/journal unavailable/);
  return;
 }
 const expected=["respond","started c1","ack"];
 if(moment!=="ack")expected.push("body c1");
 if(moment==="image"){
  assert.deepEqual(trace,[...expected,"respond"]);
  assert.match(requests[1].input[0].output,/image omitted.*image\/png/);
  return;
 }
 assert.deepEqual(trace,expected);
 if(moment!=="finished")assert.equal(results[0].isError,true);
 await session.prompt("resume");
 assert.deepEqual(trace,[...expected,"respond"]);
 assert.deepEqual(requests[1].input,[{type:"message",content:"resume"}]);
 assert.equal(requests[1].interrupt,true);
});

test("user images keep order and reach the passive input without a host path",async t=>{
 const {session,model}=await setup(t);
 const requests=[];
 installStream(session,model,async(op,data)=>{
  requests.push(data);
  return {status:"completed",output:[{type:"message",text:"ok"}]};
 },()=>{});
 const message={role:"user",timestamp:Date.now(),content:[{type:"text",text:"inspect"},{type:"image",mimeType:"image/png",data:"YWJj"}]};
 const stream=session.agent.streamFunction(model,{messages:[message]},{});
 await stream.result();
 assert.deepEqual(requests[0].input,[{type:"message",content:[{type:"text",text:"inspect"},{type:"image",mediaType:"image/png",data:"YWJj"}]}]);
});

test("pi cycles through the served models and reasoning levels",async t=>{
 const {model,session,services}=await setup(t);
 const runtime=services.modelRuntime;
 await installCatalog(runtime,session,model,[
  {id:"one",tier:"efficient",reasoning:["off","default"],level:"default",selected:true,maxOutputTokens:393216},
  {id:"two",tier:"efficient",reasoning:["low","high"],level:"low",maxOutputTokens:2048}
 ]);
 assert.equal(session.model.maxTokens,393216);
 assert.equal(session.thinkingLevel,"minimal");
 assert.deepEqual(session.getAvailableThinkingLevels(),["off","minimal"]);
 await session.cycleModel();
 assert.equal(session.model.id,"two");
 assert.equal(session.model.maxTokens,2048);
 assert.deepEqual(session.getAvailableThinkingLevels(),["low","high"]);
 await session.cycleModel();
 assert.equal(session.model.id,"one");
 // --model and --thinking: Pi's matching and its nearest level, only among the served models.
 const served=[{id:"lab/one",reasoning:["off","default"],level:"default",selected:true},{id:"lab/two",label:"Second",reasoning:["low","high"],level:"low"}];
 for(const [choice,id,level] of [[{model:"lab/two"},"lab/two","low"],[{model:"second:high"},"lab/two","high"],[{model:"croche/lab/two",thinking:"max"},"lab/two","high"],
  [{thinking:"off"},"lab/one","off"],[{},"lab/one","minimal"]]){
  await installCatalog(runtime,session,model,served,choice);
  assert.deepEqual([session.model.id,session.thinkingLevel],[id,level],JSON.stringify(choice));
 }
 await assert.rejects(installCatalog(runtime,session,model,served,{model:"other"}),{message:'No model matches "other". Your plan has: lab/one, lab/two.'});
});

test("a flagship model shows at most the flagship output ceiling; an efficient one keeps its cap",async t=>{
 const {model,session,services}=await setup(t);
 const runtime=services.modelRuntime;
 await installCatalog(runtime,session,model,[
  {id:"one",tier:"efficient",reasoning:["off"],level:"off",selected:true,maxOutputTokens:393216},
  {id:"big",tier:"flagship",reasoning:["off"],level:"off",maxOutputTokens:128000},
  {id:"small",tier:"flagship",reasoning:["off"],level:"off",maxOutputTokens:16384},
  {id:"untiered",reasoning:["off"],level:"off",maxOutputTokens:65536}
 ]);
 assert.equal(runtime.getModel("croche","one").maxTokens,393216);
 assert.equal(runtime.getModel("croche","big").maxTokens,32000);
 assert.equal(runtime.getModel("croche","small").maxTokens,16384);
 assert.equal(runtime.getModel("croche","untiered").maxTokens,32000);
});

test("an empty plan catalog explains how to recover",async()=>{
 await assert.rejects(installCatalog({}, {}, {}, []),/No eligible Croche models for your plan.*catalog/);
 await assert.rejects(installCatalog({}, {}, {}, [{id:"other",reasoning:["off"]}]),/No eligible configured model/);
});

test("Croche Code sends Pi's own system prompt, without the harness docs section",async t=>{
 const cwd=process.cwd();
 const services=await createAgentSessionServices({cwd,settingsManager:SettingsManager.inMemory({retry:{enabled:false}}),
 resourceLoaderOptions:{noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true}});
 const model={id:"one",provider:"croche",api:"openai-completions",name:"one",baseUrl:"",input:["text"],reasoning:false,
 contextWindow:131072,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
 const {session}=await createAgentSessionFromServices({services,sessionManager:SessionManager.inMemory(cwd),model});
 t.after(()=>session.dispose());
 const full=session.systemPrompt,sent=piSystemPrompt(full);
 assert.match(full,/<docs>/,"Pi still builds a docs section; if not, this strip is dead code");
 assert.doesNotMatch(sent,/<docs>|<\/docs>|Pi documentation/);
 for(const kept of ["<tools>","<rules>","Use read to examine files instead of cat or sed","Use edit for targeted changes",
  "Use write only for new files or complete rewrites","<cwd>\n"+cwd+"\n</cwd>"])assert.ok(sent.includes(kept),kept);
 assert.equal(sent,full.replace(/\n*<docs>[\s\S]*?<\/docs>\n*/,"\n\n").trim());
 assert.equal(piSystemPrompt(sent),sent,"stripping is idempotent");
 assert.equal(piSystemPrompt("a\n\n<docs>\nx\n</docs>\n\nb"),"a\n\nb");
});
