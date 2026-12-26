import assert from "node:assert/strict";
import test from "node:test";
import {coderConfig,openOwner} from "./passive.mjs";

test("fresh Croche Code workspaces configure medium reasoning",()=>{
 const config=coderConfig({id:"deepseek/deepseek-v4.1-flash-1017",target:131072,calls:128,tools:[],instructions:"Test"});
 assert.equal(config.project.defaults.reasoning,"medium");
});

test("charge each live turn once including 13 background folds between requests",async()=>{
 let emit;
 const closed=[],usage=[],run={credits:0};
 const turn={type:"turn",cost:974.30,usage:{prompt:4200}};
 const agent={
  subscribe({initialMessages,onEvent}){
   assert.equal(initialMessages,0);
   emit=onEvent;
   return {close:()=>closed.push("subscription"),history:async({limit})=>onEvent({type:"page",messages:Array(limit),reachedFloor:false})};
  },
  async respond(){emit(turn);return {turns:[turn]};},
  close:()=>closed.push("agent")
 };
 const sdk={open:async options=>{
  assert.deepEqual(options.modelTiers,["efficient"]);
  return {agent:async id=>{assert.equal(id,"coder");return agent;},close:()=>closed.push("app")};
 }};
 const open=()=>openOwner(sdk,{modelTiers:["efficient"]},run,(event,total)=>{if(total)usage.push(total);});
 const owner=await open();
 assert.deepEqual(await owner.earlier(3),{rows:Array(3),all:false});
 await owner.respond({});
 emit({type:"message.end"});
 for(let i=0;i<13;i++)emit({type:"turn",purpose:"summary",cost:i===0?3.9:3.1,usage:{prompt:90000}});
 assert.equal(usage.length,14);
 assert.equal(usage.at(-1).credits.toFixed(2),"1015.40");
 assert.equal(usage.at(-1).prompt,4200);
 await owner.close();
 assert.deepEqual(closed,["subscription","agent","app"]);
 const next=await open();
 emit({type:"turn",cost:null});
 assert.equal(usage.at(-1).credits.toFixed(2),"1015.40");
 assert.equal(usage.at(-1).prompt,undefined);
 await next.close();
});

test("release the app if opening the agent or subscription fails",async()=>{
 for(const stage of ["agent","subscribe"]){
  const closed=[];
  const app={close:()=>closed.push("app"),agent(){
   if(stage==="agent")throw Error(stage);
   return {subscribe(){throw Error(stage);},close:()=>closed.push("agent")};
  }};
  await assert.rejects(openOwner({open:async()=>app},{},{credits:0},()=>{}),{message:stage});
  assert.deepEqual(closed,stage==="agent"?["app"]:["agent","app"]);
 }
});
