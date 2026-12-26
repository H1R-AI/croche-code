// Pi runs in this child process with the permissions of the user. Only tool declarations, new inputs and events cross IPC.
import { randomUUID } from "node:crypto";
import { appSetupTool } from "./app-setup.mjs";
import { useEnvProxy } from "./proxy.mjs";
import { userSettings } from "./settings.mjs";
import { folderTrust,shown } from "./trust.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { MAX_SYSTEM_PROMPT_BYTES,outputCeiling,SHOWN_EXIT } from "./boundary.mjs";
import { parseCommand,printAnswer } from "./cli.mjs";
import { earlierMessages } from "./earlier.mjs";
import { createAssistantMessageEventStream } from "../packages/ai/dist/utils/event-stream.js";
import { createAgentSessionServices, createAgentSessionFromServices, AgentSessionRuntime } from "../packages/coding-agent/dist/core/agent-session-runtime.js";
import { resolveModelReference } from "../packages/coding-agent/dist/core/model-resolver.js";
import { collectAutoPromptEntries,collectAutoSkillEntries } from "../packages/coding-agent/dist/core/package-manager.js";
import { SessionManager } from "../packages/coding-agent/dist/core/session-manager.js";
import { createStartupTui,showStartupSelector,startStartupTui } from "../packages/coding-agent/dist/cli/startup-ui.js";
import { flushStdout } from "../packages/coding-agent/dist/utils/flush-stdout.js";
import { killTrackedDetachedChildren } from "../packages/coding-agent/dist/utils/shell.js";
import { CrocheSessionSelector } from "../packages/coding-agent/dist/modes/interactive/components/croche-session-selector.js";
import { reservedCommands } from "../packages/coding-agent/dist/modes/interactive/croche.js";
import { InteractiveMode } from "../packages/coding-agent/dist/modes/interactive/interactive-mode.js";

const text = m => typeof m.content === "string" ? m.content : m.content.flatMap(c=>c.type==="text"?[c.text]:c.type==="image"?["[image omitted ("+c.mimeType+"), unsupported in tool results]"]:[]).join("\n");
const requests = new Map();
// The skills folder has a new path at each start. A name that stays the same keeps the agent's configuration the same, and
// the agent's commands can use it too, because main.mjs sets the variable.
const SKILLS="$CROCHE_SKILLS/";
function rpc(op, data) {
 const id=randomUUID();
 return new Promise((ok,fail)=>{
  requests.set(id,{ok,fail});
  process.send({id,op,data});
 });
}

export async function runPi(args) {
 // The launcher is gone (killed, or its terminal closed). Pi's own signal clean-up has not run yet at this point.
 process.on("disconnect",()=>{try{killTrackedDetachedChildren();}finally{process.exit(1);}});
 const {dev,sdk,picker,runUsage,skills,...model}=await new Promise(done=>process.once("message",done));
 await useEnvProxy(process.env,()=>{}); // For the downloads of fd and ripgrep, as in Pi's own start. The launcher warned already.
 const cwd=process.cwd();
 const agentDir=process.env.PI_CODING_AGENT_DIR;
 const {settingsManager,problem}=userSettings(cwd,agentDir);
 const {tools:selection,prompt=args,print,...choice}=parseCommand(args);
 if(print&&!process.stdin.isTTY){
  const all=[(await readAll(process.stdin)).trim(),prompt.join(" ")].filter(Boolean).join("\n\n");
  if(!all){console.error("There is no prompt. Pass it after -p or through a pipe.");process.exitCode=SHOWN_EXIT;return;}
  prompt.splice(0,prompt.length,all);
 }
 const terminal=!prompt.length&&process.stdin.isTTY&&process.stdout.isTTY;
 // The picker only starts the next process, and that one asks.
 const trust=picker?undefined:await folderTrust(cwd,agentDir,terminal?(title,options)=>
  showStartupSelector(settingsManager,title,options.map(label=>({label,value:label})),"permission"):undefined);
 // The skills and templates of a trusted folder and of the user, from the places where Pi looks for them. Pi keeps the
 // first of a name, so ours come first. Pi's own search stays off: it would put the others before ours.
 const services=await createAgentSessionServices({cwd,settingsManager,agentDir,
 resourceLoaderOptions:{noExtensions:true,noThemes:true,noSkills:true,noPromptTemplates:true,
  additionalSkillPaths:[...skills?[skills]:[],...trust?.skills??[],...collectAutoSkillEntries(join(agentDir,"skills"),"pi"),...collectAutoSkillEntries(join(homedir(),".agents/skills"),"agents")],
  additionalPromptTemplatePaths:[...trust?.prompts??[],...collectAutoPromptEntries(join(agentDir,"prompts"))],promptsOverride:freeNames,
  systemPrompt:trust?.systemPrompt,appendSystemPrompt:trust?.appendSystemPrompt}});
 const setup=appSetupTool(rpc,!prompt.length,{sdk});
 const {session}=await createAgentSessionFromServices({services,sessionManager:SessionManager.inMemory(cwd),model,
 customTools:skills?[setup.tool]:[],thinkingLevel:"off",tools:selection});
 const {agent}=session;
 let delta,mode;
 process.on("message",({id,error,result,usage,event,activation})=>{
  if(activation){setup.display(activation);return;}
  if(event){delta?.(event);return;}
  if(usage){session.crocheUsage=usage;mode?.ui.requestRender();return;}
  const request=requests.get(id);
  if(!request)return;
  requests.delete(id);
  if(error)request.fail(Error(error));else request.ok(result);
 });
 if(picker){
  const ui=await createStartupTui(settingsManager);
  const selected=await new Promise(resolve=>{
   const selector=new CrocheSessionSelector(picker,undefined,resolve);
   ui.addChild(selector);
   ui.setFocus(selector);
   startStartupTui(ui,settingsManager);
  });
  ui.stop();
  await flushStdout();
  if(selected)await rpc("switch",selected);
  return;
 }
 session.crocheUsage=runUsage;
 const instructions=()=>piSystemPrompt(session.systemPrompt,skills,services.resourceLoader.getSystemPrompt());
 // Other tools share the user's skills folder, so many skills must not stop the start. The user can still call each one.
 let unlisted="";
 const own=services.resourceLoader.getSkills().skills.filter(skill=>!skill.disableModelInvocation&&!skill.filePath.startsWith(skills+"/"));
 if(own.length&&Buffer.byteLength(instructions())>MAX_SYSTEM_PROMPT_BYTES){
  for(const skill of own)skill.disableModelInvocation=true;
  session.setActiveToolsByName(session.getActiveToolNames());
  unlisted="The agent does not see your own skills"+(trust.skills.length?" or this folder’s":"")+", because the list is too long. You can still use /skill:name.";
 }
 wrapTools(agent.state.tools,rpc,skills);
 const tools=agent.state.tools.map(({name,description,parameters})=>({name,description,parameters}));
 const systemPrompt=instructions(),size=Buffer.byteLength(systemPrompt);
 // Never without the user's instructions, and never with only a part of them.
 if(size>MAX_SYSTEM_PROMPT_BYTES){
  const loader=services.resourceLoader;
  const prompts=[[loader.getSystemPromptSource(),loader.getSystemPrompt()],[loader.getAppendSystemPromptSources()[0],loader.getAppendSystemPrompt()[0]]]
   .flatMap(([source,content])=>source?[{path:source.path,content}]:[]);
  const files=[...prompts,...loader.getAgentsFiles().agentsFiles].map(({path,content})=>"\n  "+shown(path)+" ("+Buffer.byteLength(content)+" bytes)");
  console.error("The agent's instructions are too long: "+size+" bytes, and the limit is "+MAX_SYSTEM_PROMPT_BYTES+"."+(files.length?" Make these files shorter:"+files.join(""):""));
  process.exitCode=SHOWN_EXIT;
  return;
 }
 // The parent prints why it could not open, once.
 const opened=await rpc("open",{tools,systemPrompt}).catch(()=>{});
 if(!opened){process.exitCode=SHOWN_EXIT;return;}
 const {models,interrupted,pending,current}=opened;
 const warning=pending?`${pending} pending tool calls. ${interrupted} may have changed files. No automatic retries. The next prompt interrupts them.`:"";
 if(prompt.length)for(const line of [problem,trust.notice,unlisted,warning])if(line)console.error(line);
 await installCatalog(services.modelRuntime,session,model,models,choice);
 if(current){
  if(current.name)session.setSessionName(current.name);
  await rpc("ready");
 }
 installStream(session,model,rpc,fn=>{delta=fn;});
 const runtime=new AgentSessionRuntime(session,services,async()=>{throw Error("Restart to change workspace");});
 if(!prompt.length){
  const label=(current.name?current.name+" · ":"")+current.id.slice(0,8);
  const resumed=current.used!==null,earlier=resumed&&await rpc("earlier").catch(()=>{});
  const view={dev,id:current.id,banner:resumed?"":"New session "+label,warnings:[problem,trust.notice,unlisted,warning].filter(Boolean),
   resumeNotice:resumed?"Resumed "+label+"."+(earlier?.all?"":(earlier?" Older":" Earlier")+" messages aren’t displayed."):undefined,
   earlier:earlier?earlierMessages(earlier.rows,model):[],
   list:()=>rpc("list"),rename:name=>rpc("name",name),switchSession:id=>rpc("switch",id),trust:trust.question,usage:refresh};
  let generation=0;
  async function refresh(){
   const pending=++generation;
   const plan=await rpc("usage").catch(()=>undefined);
   if(pending!==generation)return;
   view.planUsage=plan?.footer;
   mode.ui.requestRender();
   return plan?.summary;
  }
  mode=new InteractiveMode(runtime,{croche:view});
  session.subscribe(event=>{if(event.type==="agent_end")void refresh();});
  void refresh();
  return mode.run();
 }
 let answer;
 try{
  session.subscribe(e=>{
   if(e.type==="message_end"&&e.message.role==="assistant"){
    answer=e.message;
    if(print)return;
    const shown=printAnswer({body:text(e.message),reason:e.message.errorMessage});
    if(shown)process.exitCode=shown;
   }
  });
  // A prompt in the command line is literal: main.mjs answers a slash command itself, unless "--" is before it.
  await session.prompt(prompt.join(" "),{expandPromptTemplates:false});
  // As in Pi: a script gets the final answer alone on stdout, or nothing there and the reason on stderr.
  if(print&&answer){
   if(answer.errorMessage){console.error(answer.errorMessage);process.exitCode=SHOWN_EXIT;}
   else console.log(text(answer));
   await flushStdout();
  }
 }finally{await runtime.dispose();}
}

function freeNames({prompts,diagnostics}){
 const taken=prompts.filter(({name})=>reservedCommands.has(name));
 return {prompts:prompts.filter(prompt=>!taken.includes(prompt)),
  diagnostics:[...diagnostics,...taken.map(({name,filePath})=>({type:"warning",message:`/${name} is a built-in command, so this template is not used`,path:filePath}))]};
}

// Pi's own system prompt is the agent's prompt, minus its <docs> section: that points at Pi's harness docs under the
// per-launch temp folder, which Croche Code does not ship, and a path that changes every launch would change the
// agent's configuration on every launch. In Pi's prompt that section comes before any text of the user. With the user's
// own prompt (SYSTEM.md) Pi writes none, so a <docs> block there is the user's and stays.
export function piSystemPrompt(prompt,skills,own){
 const stripped=(own?prompt:prompt.replace(/\n*<docs>[\s\S]*?<\/docs>\n*/,"\n\n")).trim();
 return skills?stripped.replaceAll(skills+"/",SKILLS):stripped;
}

// pi calls the model's default setting "minimal". Croche names it "default".
const toPi=level=>level==="default"?"minimal":level;
export async function installCatalog(runtime,session,base,models,{model,thinking}={}){
 // Keep the launcher's passive turnTokens target in base.contextWindow across model switches.
 const choices=models.map(m=>({...base,id:m.id,name:m.label||m.id,
  maxTokens:Math.min(m.maxOutputTokens??base.maxTokens,outputCeiling(models,m.id)??Infinity),
  reasoning:m.reasoning.some(v=>v!=="off"),
  thinkingLevelMap:Object.fromEntries(["off","minimal","low","medium","high","xhigh","max"].map(level=>
   [level,m.reasoning.map(toPi).includes(level)?level:null]))}));
 const current=models.find(m=>m.selected)??models.find(m=>m.configured);
 if(!models.length)throw Error("No eligible Croche models for your plan. Update Croche Code to refresh the model catalog.");
 if(!current)throw Error("No eligible configured model. Choose a supported model in ~/.croche-code/config.json.");
 const lookup=(provider,id)=>choices.find(m=>m.provider===provider&&m.id===id);
 Object.assign(runtime,{getAvailableSnapshot:()=>choices,getModel:lookup,getPhysicalModel:lookup,
  checkAuth:async provider=>provider==="croche",hasConfiguredAuth:provider=>provider==="croche"});
 // Pi's own matching for --model. Pi would send an unknown name as it is. Croche serves only the models of the plan.
 const wanted=model?resolveModelReference({text:model,provider:"croche",thinkingSuffix:"strict",fuzzy:true},choices,()=>true):undefined;
 if(wanted&&!wanted.model)throw Error(`No model matches "${model}". Your plan has: ${models.map(m=>m.id).join(", ")}.`);
 const chosen=wanted?models.find(m=>m.id===wanted.model.id):current;
 await session.setModel(lookup("croche",chosen.id));
 session.setThinkingLevel(thinking??wanted?.thinkingLevel??toPi(chosen.level));
}

export function installStream(session,model,rpc,setDelta){
 const {agent}=session;
 agent.streamFunction=Object.assign((selected,context,{signal})=>{
  const stream=createAssistantMessageEventStream();
  const msg={role:"assistant",content:[],provider:"croche",api:model.api,model:selected.id,timestamp:Date.now(),
    usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{...model.cost,total:0}}};
  let cancelled;
  const cancel=()=>{cancelled=rpc("cancel").catch(()=>{});};
  async function respond(){
   signal?.addEventListener("abort",cancel,{once:true});
   try{
    signal?.throwIfAborted();
    const items=context.messages.filter(m=>m.role!=="system");
    const user=items.length===1&&items[0].role==="user";
    const content=user&&Array.isArray(items[0].content)&&items[0].content.some(c=>c.type==="image")
     ?items[0].content.map(c=>c.type==="image"?{type:"image",mediaType:c.mimeType,data:c.data}:{type:"text",text:c.text})
     :user?text(items[0]):undefined;
    const input=user?[{type:"message",content}]:items.map(m=>{
     if(m.role!=="toolResult")throw Error("Unexpected history");
     return {type:"tool_result",callId:m.toolCallId,output:text(m),isError:m.isError===true};
    });
    stream.push({type:"start",partial:msg});
    setDelta(event=>{
     if(event.type!=="message.delta"||!event.text)return;
     if(!msg.content.length){
      msg.content.push({type:"text",text:""});
      stream.push({type:"text_start",contentIndex:0,partial:msg});
     }
     msg.content[0].text+=event.text;
     stream.push({type:"text_delta",contentIndex:0,delta:event.text,partial:msg});
    });
    const level=session.thinkingLevel;
    // A cancel can reach Core just after the request ended by itself. Until Core has answered it, the next message
    // would be refused as busy, so the request ends only then.
    const r=await rpc("respond",{id:randomUUID(),input,interrupt:user,model:selected.id,
     reasoning:level==="minimal"?"default":level}).finally(()=>cancelled);
    if(!["completed","requires_tool_results"].includes(r.status))throw Error(r.error?.code||r.status);
    const final=r.output.find(o=>o.type==="message")?.text;
    if(msg.content.length){
     if(final!==undefined)msg.content[0].text=final;
     stream.push({type:"text_end",contentIndex:0,content:msg.content[0].text,partial:msg});
    }else if(final)msg.content.push({type:"text",text:final});
    const calls=r.output.filter(o=>o.type==="tool_call");
    for(const c of calls)msg.content.push({type:"toolCall",id:c.callId,name:c.name,arguments:c.arguments});
    msg.stopReason=calls.length?"toolUse":"stop";
    stream.push({type:"done",reason:msg.stopReason,message:msg});
   }catch(e){
    msg.stopReason=signal?.aborted?"aborted":"error";
    msg.errorMessage=signal?.aborted?"Cancelled by user":e.message;
    stream.push({type:"error",reason:msg.stopReason,error:msg});
   }finally{setDelta(undefined);signal?.removeEventListener("abort",cancel);}
  }
  void respond();
  return stream;
 },{crochePassive:true});
}

export function wrapTools(tools,rpc,skills){
 for(const tool of tools){
  const execute=tool.execute.bind(tool);
  tool.execute=async(id,input,...rest)=>{
   if(skills&&tool.name==="read"&&input.path?.startsWith(SKILLS))input={...input,path:join(skills,input.path.slice(SKILLS.length))};
   rest[0]?.throwIfAborted();
   await rpc("started",id);
   rest[0]?.throwIfAborted();
   return execute(id,input,...rest);
  };
 }
}
