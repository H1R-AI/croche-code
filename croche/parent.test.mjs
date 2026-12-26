import test from "node:test";
import assert from "node:assert/strict";
import {createParentHandler} from "./parent.mjs";

const request=model=>({id:"r1",model,reasoning:"off",interrupt:false,input:[{type:"message",content:"hi"}]});
const journal=()=>({rows:[],closed:0,prepare(){return {get:()=>undefined,run:()=>{}};},exec(){},close(){this.closed++;}});
function fakeSdk(catalog){
 const calls=[];
 const sdk={calls,closed:0,
  pendingToolCalls:async()=>{calls.push("pending");return [];},
  models:async()=>{calls.push("models");return typeof catalog==="function"?catalog():catalog;},
  respond:async r=>{calls.push(["respond",r]);return {status:"completed",output:[]};},
  cancel:async()=>{calls.push("cancel");},
  close:async()=>{sdk.closed++;}};
 return sdk;
}
const refused=e=>e.message==="invalid_request"&&e.code==="invalid_request";

test("a refused open leaves no SDK owner reachable and closes the candidate",async()=>{
 const sdk=fakeSdk([{id:"e"},{id:"f",tier:"flagship"}]);
 const j=journal();
 const parent=createParentHandler({open:async()=>sdk,openJournal:()=>j});
 await assert.rejects(parent.handle("open",[]),e=>e.code==="sdk_outdated");
 assert.equal(sdk.closed,1);
 assert.equal(j.closed,1);
 const before=sdk.calls.length;
 await assert.rejects(parent.handle("respond",request("f")),refused);
 await assert.rejects(parent.handle("started","c1"),refused);
 await assert.rejects(parent.handle("cancel"),refused);
 assert.equal(sdk.calls.length,before,"no SDK call after a refused open");
 assert.ok(!sdk.calls.some(c=>Array.isArray(c)&&c[0]==="respond"));
});

test("no operation reaches the SDK while open is still validating the catalog",async()=>{
 let release;
 const gate=new Promise(r=>{release=r;});
 const sdk=fakeSdk(()=>gate);
 let opens=0;
 const parent=createParentHandler({open:async()=>{opens++;return sdk;},openJournal:journal});
 const opening=parent.handle("open",[]);
 while(!sdk.calls.includes("models"))await new Promise(r=>setImmediate(r));
 await assert.rejects(parent.handle("respond",request("f")),refused);
 await assert.rejects(parent.handle("started","c1"),refused);
 await assert.rejects(parent.handle("cancel"),refused);
 // A second open must be refused at once, not start another SDK open (bounded, so a regression fails, not hangs).
 const second=await Promise.race([parent.handle("open",[]).then(()=>"opened",e=>e.code),new Promise(r=>setTimeout(()=>r("pending"),200))]);
 assert.equal(second,"invalid_request");
 assert.equal(opens,1);
 assert.deepEqual(sdk.calls,["pending","models"],"no SDK call during pending validation");
 release([{id:"e",tier:"efficient"},{id:"f",tier:"flagship"}]);
 assert.deepEqual((await opening).models.map(m=>m.id),["e","f"]);
 await parent.handle("respond",request("f"));
 await parent.handle("respond",request("e"));
 const sent=sdk.calls.filter(c=>Array.isArray(c)).map(c=>c[1].maxOutputTokens);
 assert.deepEqual(sent,[32000,undefined],"the ready owner gets the flagship ceiling; efficient keeps its cap");
 await assert.rejects(parent.handle("open",[]),refused);
});

test("an empty catalog opens with no usable model and respond never reaches the SDK",async()=>{
 const sdk=fakeSdk([]);
 const parent=createParentHandler({open:async()=>sdk,openJournal:journal});
 assert.deepEqual(await parent.handle("open",[]),{models:[],interrupted:0},"the child gets [] and shows the empty-plan guidance");
 await assert.rejects(parent.handle("respond",request("f")),e=>e.code==="model_unavailable");
 assert.ok(!sdk.calls.some(c=>Array.isArray(c)),"no SDK respond on an empty catalog");
});

test("respond refuses a model absent from the validated catalog",async()=>{
 const sdk=fakeSdk([{id:"e",tier:"efficient"}]);
 const parent=createParentHandler({open:async()=>sdk,openJournal:journal});
 await parent.handle("open",[]);
 await assert.rejects(parent.handle("respond",request("f")),e=>e.code==="model_unavailable");
 assert.ok(!sdk.calls.some(c=>Array.isArray(c)),"no SDK respond for an uncatalogued model");
 await parent.handle("respond",request("e"));
 assert.equal(sdk.calls.filter(c=>Array.isArray(c)).length,1,"a catalogued model still reaches the SDK");
});

test("without credentials open is refused and nothing else runs",async()=>{
 const parent=createParentHandler({openJournal:journal});
 await assert.rejects(parent.handle("open",[]),refused);
 await assert.rejects(parent.handle("respond",request("e")),refused);
});
