// Exercise real pi loop, session persistence and compaction without a provider.
import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream } from "../packages/ai/dist/utils/event-stream.js";
import { createAgentSessionServices,createAgentSessionFromServices } from "../packages/coding-agent/dist/core/agent-session-runtime.js";
import { SessionManager } from "../packages/coding-agent/dist/core/session-manager.js";
import { SettingsManager } from "../packages/coding-agent/dist/core/settings-manager.js";

for(const passive of [true,false])test(passive?"passive sends only deltas":"ordinary pi retains history",async t=>{
 const cwd=process.cwd();
 const services=await createAgentSessionServices({cwd,settingsManager:SettingsManager.inMemory({retry:{enabled:false}}),
 resourceLoaderOptions:{noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true}});
 const sessionManager=SessionManager.inMemory(cwd);
 const append=t.mock.method(sessionManager,"appendMessage");
 const model={id:"fixture",provider:"croche",api:"openai-completions",name:"fixture",baseUrl:"",input:["text"],reasoning:false,
 contextWindow:131072,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
 const {session}=await createAgentSessionFromServices({services,sessionManager,model,tools:["read"]});
 t.after(()=>session.dispose());
 const {agent}=session;
 const contexts=[],turns=[];
 agent.streamFunction=(_,context)=>{
  contexts.push(context.messages.map(m=>m.role));
  const stream=createAssistantMessageEventStream();
  const call=contexts.length<=3;
  const message={role:"assistant",provider:model.provider,api:model.api,model:model.id,timestamp:Date.now(),
   usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{...model.cost,total:0}},
   content:call?[{type:"toolCall",id:"read-"+contexts.length,name:"read",arguments:{path:"LICENSE",limit:1}}]:[{type:"text",text:"done"}],
   stopReason:call?"toolUse":"stop"};
  stream.push({type:"done",reason:message.stopReason,message});
  return stream;
 };
 if(passive)agent.streamFunction.crochePassive=true;
 session.subscribe(e=>{
  if(e.type==="turn_end")queueMicrotask(()=>turns.push([[...agent.state.messages],[...e.toolResults]]));
 });
 await agent.prompt("read");
 await session.waitForIdle?.();
 await new Promise(done=>setImmediate(done));
 assert.equal(contexts.length,4);
 if(passive){
  assert.deepEqual(contexts,[["user"],["toolResult"],["toolResult"],["toolResult"]]);
  assert.equal(append.mock.callCount(),0);
  assert.equal(turns.length,4);
  for(const [messages,results] of turns)assert.deepEqual(messages,results);
  assert.deepEqual(agent.state.messages,[]);
  await assert.rejects(session.compact(),/Croche manages/);
  assert.equal(await session._checkCompaction({stopReason:"stop"}),false);
 }else{
  assert.ok(append.mock.callCount()>=8);
  assert.ok(contexts[3].length>=7);
  assert.ok(agent.state.messages.length>=8);
 }
});
