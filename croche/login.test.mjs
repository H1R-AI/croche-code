import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {authenticate,planUsage} from "./login.mjs";

test("sign-in is explicit, persists via SDK and revokes",async()=>{
 const display=[],directory="/test",cloud="https://api.dev.croche.ai";
 let saved;
 const sdk={
  async loadSession(opts){assert.deepEqual(opts,{cloud,directory});return saved;},
  async signIn(opts){
   assert.equal(opts.lifetime,"30d");
   assert.equal(opts.directory,directory);
   assert.equal(opts.clientId,"croche-code");
   opts.onDeviceCode({verificationUri:"https://studio.dev.croche.ai/activate",userCode:"TEST-CODE"});
   saved={accountId:"account",projectId:"project",projectKey:true,developmentKey:true,modelTiers:["efficient","flagship"]};
   return saved;
  },
  async signOut(opts){assert.deepEqual(opts,{cloud,directory});saved=null;return {revoked:true};}
 };
 const options={sdk,cloud,directory,display:x=>display.push(x),ask:async()=>false};
 await assert.rejects(authenticate(options),/login/);
 assert.equal(saved,undefined);
 assert.equal(await authenticate({...options,command:"login"}),undefined);
 assert.match(display[0],/TEST-CODE/);
 assert.deepEqual(await authenticate(options),saved);
 await authenticate({...options,command:"logout"});
 await assert.rejects(authenticate(options),/login/);
 assert.deepEqual(await authenticate({...options,ask:async()=>true}),saved);
});

test("a session without a usable plan model list is treated as Plus (efficient only)",async()=>{
 for(const [modelTiers,expected] of [[undefined,["efficient"]],[null,["efficient"]],["flagship",["efficient"]],[["efficient",1],["efficient"]],[["efficient"],["efficient"]],[["efficient","flagship"],["efficient","flagship"]]]){
  const sdk={async loadSession(){return {projectKey:"pk",developmentKey:"dk",...(modelTiers===undefined?{}:{modelTiers})};}};
  const credential=await authenticate({sdk,cloud:"https://api.dev.croche.ai",directory:"/test",display:()=>{}});
  assert.deepEqual(credential.modelTiers,expected,JSON.stringify(modelTiers));
  assert.equal("weeklyCredits" in credential,false);
 }
});

test("explicit login names the account on fresh and existing sessions",async t=>{
 const directory=await mkdtemp(join(tmpdir(),"croche-code-login-test-"));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const cloud="https://api.dev.croche.ai",display=[];
 const identity={accountId:"acct_test"};
 const session={session:{account_id:identity.accountId},token:"cs_test"};
 const path=join(directory,"credentials.json");
 let signedIn=false,calls=0;
 let account={id:identity.accountId,email:"tester@example.test"};
 const options={
  cloud,directory,command:"login",display:text=>display.push(text),
  sdk:{
   loadSession:async()=>signedIn?identity:null,
   signIn:async({onDeviceCode})=>{
    onDeviceCode({verificationUri:"https://studio.dev.croche.ai/activate",userCode:"TEST-CODE"});
    await writeFile(path,JSON.stringify({[cloud]:session}),{mode:0o600});
    signedIn=true;
    return identity;
   }
  },
  request:async(url,init)=>{
   calls++;
   assert.equal(url,cloud+"/api/studio/account");
   assert.equal(init.headers.Authorization,"Bearer cs_test");
   assert.equal(init.redirect,"error");
   return Response.json({account});
  }
 };
 await authenticate(options);
 await authenticate(options);
 assert.deepEqual(display,[
  "Open https://studio.dev.croche.ai/activate and enter TEST-CODE to sign in to Croche Code.",
  "Signed in to Croche Code as tester@example.test.",
  "Already signed in to Croche Code as tester@example.test."
 ]);
 assert.equal(calls,2);
 account={id:"acct_other",email:"other@example.test"};
 await authenticate(options);
 assert.equal(display.at(-1),"Already signed in to Croche Code.");
 await writeFile(path,JSON.stringify({[cloud]:{...session,session:{account_id:account.id}}}));
 await authenticate(options);
 assert.equal(display.at(-1),"Already signed in to Croche Code.");
 assert.equal(calls,3);
});

async function usageReader(t){
 const directory=await mkdtemp(join(tmpdir(),"cc-week-"));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const cloud="https://api.dev.croche.ai";
 await writeFile(join(directory,"credentials.json"),JSON.stringify({[cloud]:{session:{account_id:"a"},token:"fixture"}}));
 return request=>planUsage({directory,cloud},{accountId:"a"},request);
}
test("weekly usage preserves small percentages and uses the Cloud reset timestamp",async t=>{
 const read=await usageReader(t);
 for(const [used_percent,value] of [[0,"0"],[0.001,"<0.01"],[1.234,"1.23"],[48.5,"48.5"],[100,"100"]]){
  let sent;
  const plan=await read(async(url,options)=>{
   sent=url==="https://api.dev.croche.ai/api/studio/account"&&options.headers.Authorization==="Bearer fixture"&&options.redirect==="error";
   return Response.json({account:{id:"a"},development:{window:"weekly",used_percent,resets_at:"2027-01-04T03:00:00+03:00"}});
  });
  assert.equal(sent,true);
  const weekly="Weekly plan: "+value+"% used";
  assert.deepEqual(plan,{footer:weekly,summary:weekly+" · Resets 2027-01-04 00:00 UTC"});
 }
});

test("null, missing or invalid resets_at never implies a reset from period_start",async t=>{
 const read=await usageReader(t);
 for(const resets_at of [null,undefined,"invalid","123",123]){
  const development={window:"weekly",used_percent:12,period_start:"2026-12-28T00:00:00.000Z",resets_at};
  const plan=await read(async()=>Response.json({account:{id:"a"},development}));
  assert.deepEqual(plan,{footer:"Weekly plan: 12% used",summary:"Weekly plan: 12% used"});
 }
});

test("only an explicit weekly window gets a weekly label",async t=>{
 const read=await usageReader(t);
 for(const window of [undefined,"total",null,"unknown"]){
  const development={window,used_percent:12,resets_at:null};
  const plan=await read(async()=>Response.json({account:{id:"a"},development}));
  assert.deepEqual(plan,{footer:"Plan: 12% used",summary:"Plan: 12% used"});
 }
});

test("unavailable, unknown and mismatched usage stays hidden",async t=>{
 const read=await usageReader(t);
 for(const response of [
  new Response(null,{status:503}),new Response("invalid"),
  Response.json({account:{id:"b"},development:{used_percent:42}}),
  ...[{weekly_credits:37500},{used_percent:null},{used_percent:"1"}].map(development=>Response.json({account:{id:"a"},development}))
 ])assert.equal(await read(async()=>response),undefined);
 assert.equal(await read(async()=>{throw Error("offline");}),undefined);
});
