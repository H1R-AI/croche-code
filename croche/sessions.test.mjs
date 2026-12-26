import assert from "node:assert/strict";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import test from "node:test";
import {createParentHandler} from "./parent.mjs";
import {openSessions,sessionScope} from "./sessions.mjs";

const plan={accountId:"person",projectId:"project"};
const scope=sessionScope("cloud",plan);
function workspace(t){
 const path=mkdtempSync("/tmp/croche-sessions-");
 t.after(()=>rmSync(path,{recursive:true,force:true}));
 return path;
}

// A test SDK backed by the per-session directory. Its only memory is the last input.
async function start(sessions,selection,{pending=[],models=[{id:"one",tier:"efficient",selected:true}]}={}){
 const {path,session:current}=selection;
 const calls=[];
 const parent=createParentHandler({
  sessions,current,
  open:async()=>{
   const db=new DatabaseSync(join(path,"state.db"));
   db.exec("CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY,value TEXT); INSERT OR IGNORE INTO state VALUES ('croche.v1/u/user/a/coder/i/_default/s/head','')");
   return {
    pendingToolCalls:async()=>pending,models:async()=>models,
    async respond(request){
     calls.push(request);
     const {value}=db.prepare("SELECT value FROM state").get();
     db.prepare("UPDATE state SET value=?").run(request.input[0].content);
     return {status:"completed",output:[{type:"message",text:value}]};
    },
    close:async()=>db.close(),
   };
  },
  openJournal:()=>{
   const db=new DatabaseSync(join(path,"tools.sqlite"));
   db.exec("CREATE TABLE IF NOT EXISTS started(id TEXT PRIMARY KEY)");
   return db;
  },
 });
 const info=await parent.handle("open");
 return {...parent,info,calls};
}

function prompt(parent,content){
 return parent.handle("respond",{id:crypto.randomUUID(),model:"one",reasoning:"off",interrupt:true,input:[{type:"message",content}]});
}

test("Storage, new, resume, restart and parked calls share only the workspace",async t=>{
 const root=workspace(t);
 let sessions=openSessions(root,scope);
 const first=sessions.select(null);
 let view=await start(sessions,first);
 await assert.rejects(prompt(view,"before ready"),/invalid_request/);
 await view.handle("ready");
 assert.deepEqual(sessions.list(),[]);
 await prompt(view,"use SQLite");
 assert.equal(await view.handle("name","Storage"),"Storage");
 await view.handle("started","parked");
 await view.handle("switch",null);
 await assert.rejects(prompt(view,"late"),/invalid_request/);
 await view.close();
 view=await start(sessions,view.state.next);
 await view.handle("ready");
 assert.equal((await prompt(view,"second")).output[0].text,"");
 assert.equal(sessions.list().length,2);
 await view.handle("switch",first.session.id);
 await view.close();
 const pending=[{callId:"parked"},{callId:"unstarted"}];
 view=await start(sessions,view.state.next,{pending});
 assert.equal(view.info.pending,2);
 assert.equal(view.info.interrupted,1);
 await view.handle("ready");
 assert.deepEqual(view.calls,[]);
 await view.close();
 sessions.close();
 sessions=openSessions(root,scope);
 const latest=sessions.list()[0];
 assert.equal(latest.name,"Storage");
 assert.equal(latest.id,first.session.id);
 view=await start(sessions,sessions.select(latest.id),{pending});
 await view.handle("ready");
 assert.equal(view.info.interrupted,1);
 assert.equal((await prompt(view,"recall")).output[0].text,"use SQLite");
 assert.deepEqual(view.calls[0].input,[{type:"message",content:"recall"}]);
 assert.equal(view.calls[0].interrupt,true);
 await view.close();
 sessions.close();
});

test("folder, cloud, plan account and project scopes reject foreign IDs and paths",t=>{
 const root=workspace(t);
 writeFileSync(join(root,"state.db"),"legacy");
 const sessions=openSessions(root,scope);
 assert.ok(sessions.legacy);
 const {session}=sessions.select(null);
 sessions.publish(session);
 sessions.rename(session,"original");
 sessions.close();
 assert.throws(()=>sessionScope("cloud",{projectKey:"missing"}),/Incomplete/);
 for(const [folder,key] of [
  [workspace(t),scope],
  [root,sessionScope("other",plan)],
  [root,sessionScope("cloud",{...plan,accountId:"other"})],
  [root,sessionScope("cloud",{...plan,projectId:"other"})]
 ]){
  const other=openSessions(folder,key);
  assert.deepEqual(other.list(),[]);
  for(const candidate of [session.id,"../state.db",{path:root},undefined])assert.throws(()=>other.select(candidate),/invalid_request/);
  other.close();
 }
 assert.equal(readFileSync(join(root,"state.db"),"utf8"),"legacy");
});

test("failed catalog, index write, rename and missing or damaged state preserve the previous selection",async t=>{
 const root=workspace(t);
 const sessions=openSessions(root,scope);
 const original=sessions.select(null);
 const current=await start(sessions,original);
 await current.handle("ready");
 await current.handle("name","kept");
 for(const name of ["","x\nsecond","\x1btitle","x".repeat(121)])await assert.rejects(current.handle("name",name),/invalid_request/);
 await current.close();
 const refused=await start(sessions,sessions.select(null),{models:[]});
 await assert.rejects(refused.handle("ready"),/invalid_request/);
 await refused.close();
 const index=new DatabaseSync(join(root,scope,"sessions.sqlite"));
 index.exec("CREATE TRIGGER full BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'database or disk is full'); END");
 const fresh=sessions.select(null);
 const failed=await start(sessions,fresh);
 await assert.rejects(failed.handle("ready"),/disk is full/);
 await assert.rejects(prompt(failed,"test"),/invalid_request/);
 assert.deepEqual(failed.calls,[]);
 await failed.close();
 index.close();
 sessions.discardEmpty(fresh.session);
 assert.ok(!existsSync(fresh.path));
 const path=join(original.path,"state.db");
 writeFileSync(path,"corrupt");
 assert.throws(()=>sessions.select(original.session.id),/corrupt_store/);
 rmSync(path);
 assert.throws(()=>sessions.select(original.session.id),/corrupt_store/);
 assert.ok(!existsSync(path));
 assert.equal(sessions.list()[0].name,"kept");
 sessions.close();
});
