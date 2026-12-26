import assert from "node:assert/strict";
import {fork,execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";
import {existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {latestSkills} from "./skills.mjs";
import {appSetupTool} from "./app-setup.mjs";
import {approveApp,endAppSignIns} from "./app-login.mjs";
import {authenticate} from "./login.mjs";
import {createParentHandler} from "./parent.mjs";

const names=["croche","croche-cli","croche-platforms","croche-config","croche-troubleshoot"];
function fixture(t){
 const home=mkdtempSync("/tmp/croche-skills-");
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const cwd=join(home,"app"),cache=join(home,"cache"),tmp=join(home,"tmp"),skills=join(tmp,"skills");
 mkdirSync(cwd);
 const docs=new Map(names.map(name=>[name+"/SKILL.md","---\nname: "+name+"\ndescription: Build an app with Croche\n---\n\nRead references/first-turn.md"]));
 docs.set("croche/references/first-turn.md","Verify a completed reply.");
 const tree={sha:"a".repeat(40),truncated:false,tree:[]};
 const calls=[];
 async function request(url,options){
  calls.push(url);
  assert.equal(options.redirect,"manual");
  if(url==="https://api.github.com/repos/H1R-AI/croche/git/trees/main?recursive=1")return Response.json(tree);
  const prefix="https://raw.githubusercontent.com/H1R-AI/croche/"+tree.sha+"/plugins/croche/skills/";
  assert.ok(url.startsWith(prefix));
  return new Response(docs.get(url.slice(prefix.length)));
 }
 function publish(){
  tree.tree=Array.from(docs,([path,value])=>({type:"blob",mode:"100644",path:"plugins/croche/skills/"+path,
   sha:createHash("sha1").update("blob "+Buffer.byteLength(value)+"\0"+value).digest("hex")}));
 }
 publish();
 return {home,tmp,cwd,cache,skills,docs,tree,publish,calls,load:(dest=skills)=>latestSkills(cache,dest,request)};
}

test("check main each launch, reuse verified blobs and pick up same-version edits",async t=>{
 const f=fixture(t);
 await f.load();
 f.calls.length=0;
 await f.load(join(f.tmp,"second"));
 assert.equal(f.calls.length,1);
 writeFileSync(join(f.cache,f.tree.tree[0].sha),"corrupt");
 f.docs.set("croche/references/first-turn.md","updated");
 f.publish();
 const dest=join(f.tmp,"third");
 await f.load(dest);
 assert.equal(f.calls.length,4);
 assert.equal(readFileSync(join(dest,"croche/references/first-turn.md"),"utf8"),"updated");
 assert.match(readFileSync(join(dest,"croche/SKILL.md"),"utf8"),/^---/);
});

test("reject missing entries, symlinks, traversal and unverified bytes",async t=>{
 for(const mutate of [f=>f.tree.tree.shift(),f=>f.tree.tree[0].mode="120000",
  f=>f.tree.tree.at(-1).path="plugins/croche/skills/croche/../../outside.md",
  f=>f.docs.set("croche/SKILL.md","tampered")]){
  const f=fixture(t);
  mutate(f);
  await assert.rejects(f.load(),/verify/);
 }
});

// Real HTTP, so statuses, redirects and cut connections reach latestSkills the way fetch reports them.
async function github(t){
 const f=fixture(t),bad=new Map();
 const server=createServer((request,response)=>{
  const path=request.url.slice(1),answer=bad.get(path==="tree"?path:"file");
  if(answer)return answer(response,path);
  response.end(path==="tree"?JSON.stringify(f.tree):f.docs.get(path));
 });
 server.listen(0,"127.0.0.1");
 await once(server,"listening");
 t.after(()=>{server.closeAllConnections();server.close();});
 const base="http://127.0.0.1:"+server.address().port+"/";
 const request=(url,options)=>fetch(base+(url.startsWith("https://api.github.com/")?"tree":url.split("/plugins/croche/skills/")[1]),options);
 let launch=0;
 return {...f,bad,server,load:async(send=request)=>{
  const dest=join(f.tmp,"launch-"+launch++);
  const verified=await latestSkills(f.cache,dest,send).finally(()=>{f.dest=dest;});
  return {verified,first:readFileSync(join(dest,"croche/references/first-turn.md"),"utf8"),files:readdirSync(dest,{recursive:true}).filter(path=>/\.md$/.test(path)).length};
 },empty:()=>!existsSync(f.dest)};
}
const status=code=>response=>{response.statusCode=code;response.end("{}");};
const cut=response=>{response.writeHead(200,{"content-length":"1000"});response.write("{",()=>response.destroy());};
const today=()=>new Date().toISOString().slice(0,10);
const old={verified:"2026-12-01",first:"Verify a completed reply.",files:6};
// One full launch, then new text in every file on main.
async function published(t){
 const f=await github(t),record=join(f.cache,"verified.json");
 assert.deepEqual(await f.load(),{verified:undefined,first:old.first,files:6});
 const saved=JSON.parse(readFileSync(record));
 assert.equal(saved.at.slice(0,10),today());
 assert.equal(statSync(record).mode&0o777,0o600);
 const save=value=>writeFileSync(record,JSON.stringify({...saved,at:"2026-12-01T10:00:00.000Z",...value}));
 save();
 for(const [path,text] of f.docs)f.docs.set(path,path.endsWith("SKILL.md")?text+" again":"updated");
 f.publish();
 f.tree.sha="b".repeat(40);
 return {...f,record,saved,save};
}

test("GitHub refusing or unreachable uses the whole last verified set and says its date",async t=>{
 const f=await published(t);
 for(const answer of [status(403),status(429),status(500),status(503),cut,response=>response.destroy()])
  for(const place of ["tree","file"]){
   f.bad.clear();
   // On a file, the other new files still arrive: none may mix into the old set.
   f.bad.set(place,place==="tree"?answer:(response,path)=>path==="croche/references/first-turn.md"?answer(response):response.end(f.docs.get(path)));
   assert.deepEqual(await f.load(),old);
   for(const path of readdirSync(join(f.cache)))if(/^[0-9a-f]{40}$/.test(path)&&!f.saved.tree.some(entry=>entry.sha===path))rmSync(join(f.cache,path));
  }
 const refuse=error=>()=>Promise.reject(error);
 for(const error of [new TypeError("fetch failed"),new DOMException("timed out","TimeoutError")])assert.deepEqual(await f.load(refuse(error)),old);
 // The next launch that reaches GitHub is current again.
 f.bad.clear();
 assert.deepEqual(await f.load(),{verified:undefined,first:"updated",files:6});
 f.bad.set("tree",status(429));
 assert.deepEqual(await f.load(),{verified:today(),first:"updated",files:6});
});

test("a wrong answer from GitHub stops startup even with a verified set",async t=>{
 const f=await published(t);
 const body=text=>response=>response.end(text);
 const moved=response=>{response.writeHead(301,{location:"/tree"});response.end();};
 for(const [place,answer] of [["tree",status(404)],["tree",status(401)],["tree",status(204)],["tree",moved],["tree",body("<html>")],["tree",body("{}")],
  ["tree",body(JSON.stringify({...f.tree,truncated:true}))],["tree",body(JSON.stringify({...f.tree,tree:f.tree.tree.slice(1)}))],["tree",body(JSON.stringify(f.tree)+" ".repeat(8<<20))],
  ["file",status(404)],["file",moved],["file",(response,path)=>response.end(path==="croche/references/first-turn.md"?"tampered":f.docs.get(path))],["file",body("x".repeat(512*1024+1))]]){
  f.bad.clear();
  f.bad.set(place,answer);
  await assert.rejects(f.load(),/verify/);
  assert.ok(f.empty());
 }
});

test("a refused and a wrong answer that arrive together: the wrong one decides, in either order",async t=>{
 for(const wrong of [()=>new Response("{}",{status:404}),()=>new Response("tampered")])for(const refusedFirst of [true,false]){
  const f=await published(t),sent=[];
  const refused=()=>new Response("{}",{status:429}),answers=refusedFirst?[refused,wrong]:[wrong,refused];
  await assert.rejects(f.load(async url=>{
   if(url.startsWith("https://api.github.com/"))return Response.json(f.tree);
   sent.push(url);
   return (answers[sent.length-1]??refused)();
  }),/verify/);
  assert.ok(sent.length>=2);
  assert.ok(f.empty());
 }
});

test("a damaged saved set stops startup only without GitHub, which repairs it",async t=>{
 const blob=(f,text)=>{const sha=f.saved.tree.find(entry=>entry.path.endsWith("/croche/SKILL.md")).sha;text===undefined?rmSync(join(f.cache,sha)):writeFileSync(join(f.cache,sha),text);};
 const entries=(f,change)=>f.save({tree:f.saved.tree.map((entry,i)=>i?entry:{...entry,...change})});
 const unnamed="---\nname: other\ndescription: x\n---\n",sha=createHash("sha1").update("blob "+unnamed.length+"\0"+unnamed).digest("hex");
 for(const damage of [f=>writeFileSync(f.record,"{"),f=>writeFileSync(f.record,"null"),f=>f.save({at:"\u001b[2J"}),f=>f.save({at:"2026-12-01"}),f=>f.save({sha:"main"}),
  f=>f.save({tree:f.saved.tree.slice(1)}),f=>entries(f,{mode:"120000"}),f=>entries(f,{path:"plugins/croche/skills/croche/../../x.md"}),f=>entries(f,{sha:"../verified.json"}),
  f=>f.save({tree:Array.from({length:130},(_,i)=>({...f.saved.tree[0],path:"plugins/croche/skills/croche/"+i+".md"})).concat(f.saved.tree)}),
  f=>blob(f,f.docs.get("croche/SKILL.md")+" tampered"),f=>blob(f),f=>{writeFileSync(join(f.cache,sha),unnamed);entries(f,{sha});}]){
  const f=await published(t);
  damage(f);
  f.bad.set("tree",status(429));
  await assert.rejects(f.load(),/verify/,String(damage));
  assert.ok(f.empty());
  f.bad.clear();
  assert.deepEqual(await f.load(),{verified:undefined,first:"updated",files:6});
  f.bad.set("tree",status(429));
  assert.equal((await f.load()).verified,today());
 }
});

test("without an earlier full check, no GitHub means no startup",async t=>{
 const f=await github(t);
 for(const place of ["tree","file"]){
  f.bad.clear();
  // Five of the six files arrive and are cached: still not a full set.
  f.bad.set(place,(response,path)=>place==="tree"||path==="croche/references/first-turn.md"?status(429)(response):response.end(f.docs.get(path)));
  await assert.rejects(f.load(),/verify/);
  assert.ok(f.empty());
 }
 assert.ok(!existsSync(join(f.cache,"verified.json")));
});

const cloud="https://api.croche.ai",code="BCDF-GHJK",device="cdc_"+"a".repeat(64);
const token="cs_"+"b".repeat(64),secret="cdt_"+"c".repeat(64);
const project={id:"prj_"+"d".repeat(32),public_key:"pk_"+"d".repeat(32)+"_"+"e".repeat(32)};
const grant={verification_uri:"https://studio.croche.ai/activate",verification_uri_complete:"https://studio.croche.ai/activate?code="+code,
 user_code:code,device_code:device,lifetime:"30d",expires_in:600,interval:2};
const identity={id:"cls_test",account_id:"acct_test",project_id:"account",lifetime:"30d",expires_at:"2099-01-01T00:00:00Z"};
const session={access_token:token,token_type:"Bearer",scope:"project development_keys",expires_in:2592000,session:identity};
const issued={secret,debug_token:{id:"key_test"}};
function stub(home,replies){
 const waits=[],shown=[],opened=[],calls=[];
 let now=Date.now();
 const options={cloud,root:home,home,workspace:"first",signal:new AbortController().signal,display:text=>shown.push(text),
  clock:{now:()=>now,wait:async ms=>{waits.push(ms);now+=ms;}},
  openBrowser:async url=>{opened.push(url);return false;},
  request:async(url,options)=>{
   calls.push({url,options});
   const data=replies.shift();
   if(!data)throw Error("Unexpected request");
   return Response.json(data,{status:data.error?400:data.secret||data.project&&options.method==="POST"?201:200});
  }};
 return {options,waits,shown,opened,calls};
}

test("refuse foreign activation, denial, short or project grants and missing key access before project creation",async t=>{
 for(const replies of [[{...grant,verification_uri:"https://example.org/activate"}],[grant,{error:"access_denied"}],
  [grant,{...session,session:{...identity,lifetime:"1h"},expires_in:3600},{}],
  [grant,{...session,session:{...identity,project_id:project.id}},{}],[grant,{...session,scope:"project"},{}]]){
  const {options,calls}=stub(fixture(t).home,replies);
  await assert.rejects(approveApp(options));
  assert.equal(replies.length,0);
  assert.ok(!calls.some(({url,options})=>url.includes("/api/studio/")&&options.method==="POST"));
 }
});

test("reuse account login and workspace project across launches",async t=>{
 const home=fixture(t).home;
 const {options,shown,calls,opened}=stub(home,[grant,session,{}, {project},issued,
  {session:{...identity,account:{id:identity.account_id},scopes:session.scope.split(" ")}},{project},issued]);
 for(let i=0;i<2;i++)assert.deepEqual(await approveApp(options),{projectKey:project.public_key,developmentKey:secret});
 assert.deepEqual(opened,[grant.verification_uri_complete]);
 // Only the launch that needs the approval explains it.
 assert.deepEqual(shown,["Croche Code needs one more approval, separate from your first sign-in: this one signs in to your Croche account, so it can create your app's project and development key. Approve this sign-in at "+grant.verification_uri+" with code "+code+".","Signed in to Croche.","Signed in to Croche."]);
 const projects="/api/studio/projects",path=projects+"/"+project.id;
 // CLI 0.8 optionally looks up the session's project label, including the account sentinel.
 assert.deepEqual(calls.map(({url,options})=>[options.method,url.slice(cloud.length)]),[
  ["POST","/oauth/device/code"],["POST","/oauth/token"],["GET",projects+"/account"],["POST",projects],
  ["POST",path+"/debug-tokens"],["GET","/api/cli/session"],["GET",path],["POST",path+"/debug-tokens"]]);
 for(const {options} of calls.slice(2))assert.equal(options.headers.Authorization,"Bearer "+token);
});

test("one account approval across folders, with a separate project per folder and no duplicate after key failure",async t=>{
 const status={session:{...identity,account:{id:identity.account_id},scopes:session.scope.split(" ")}};
 const second={id:"prj_"+"f".repeat(32),public_key:"pk_"+"f".repeat(32)+"_"+"e".repeat(32)};
 const {options,calls,opened}=stub(fixture(t).home,[grant,session,{},{project},{error:{code:"denied"}},
  status,{project},issued,status,{project:second},issued]);
 await assert.rejects(approveApp(options));
 assert.equal((await approveApp(options)).projectKey,project.public_key);
 assert.equal((await approveApp({...options,workspace:"second"})).projectKey,second.public_key);
 assert.equal(opened.length,1);
 assert.equal(calls.filter(c=>c.url.endsWith("/projects")&&c.options.method==="POST").length,2);
 assert.ok(calls.at(-1).url.endsWith("/"+second.id+"/debug-tokens"));
});

test("setup shows the activation while pending and hides model configuration on success",()=>{
 const {tool}=appSetupTool(null,true);
 const render=(text,isPartial)=>tool.renderResult({content:[{type:"text",text}]},{isPartial},null,{isError:false}).render(100).join("").trim();
 assert.equal(render(code,true),code);
 assert.equal(render(project.public_key+" .croche-app-test/.env",false),"Signed in to Croche. App ready.");
});

function sdkPackage(base,name,cloud,version="1.0.0"){
 const root=join(base,name),file=join(base,name+".tgz");
 mkdirSync(join(root,"package/dist"),{recursive:true});
 writeFileSync(join(root,"package/package.json"),JSON.stringify({name:"@h1r-ai/croche",version}));
 writeFileSync(join(root,"package/dist/core.wasm"),"\0CROCHE_DEFAULT_CLOUD_URL="+cloud+"\0");
 execFileSync("tar",["-czf",file,"-C",root,"package"]);
 return file;
}
const installed="node_modules/@h1r-ai/croche/dist/core.wasm";

test("DEV setup installs and checks its own SDK before sign-in, or makes no key",async t=>{
 const f=fixture(t),cwd=process.cwd(),dev="https://api.dev.croche.ai";
 mkdirSync(f.tmp,{recursive:true});
 const sdk=sdkPackage(f.tmp,"dev",dev),npm=sdkPackage(f.tmp,"npm",cloud);
 const broken=join(f.tmp,"broken.tgz");
 writeFileSync(broken,"not a package");
 let calls=[];
 const rpc=async op=>{
  // The app already resolves the DEV SDK when sign-in starts.
  if(options.sdk)assert.ok(readFileSync(installed,"utf8").includes(dev));
  calls.push(op);
  return {projectKey:project.public_key,developmentKey:secret};
 };
 let options;
 const run=value=>{
  options=value;
  return appSetupTool(rpc,true,value).tool.execute("app",{},undefined,()=>{}).then(r=>r.content[0].text);
 };
 const keys=()=>readdirSync(".",{recursive:true}).filter(path=>path.endsWith(".env"));
 process.chdir(f.cwd);
 try{
  // The app already has the same version from npm.
  execFileSync("npm",["install","--prefix",".","--no-audit","--no-fund",npm],{stdio:"ignore"});
  assert.ok(readFileSync(installed,"utf8").includes(cloud));
  // A failed install, and one that leaves a production SDK in place.
  for(const bad of [broken,npm]){
   await assert.rejects(run({sdk:bad}),/Could not install the DEV Croche SDK.*No project or key was made/);
   assert.ok(readFileSync(installed,"utf8").includes(cloud));
  }
  const path=process.env.PATH;
  process.env.PATH=join(f.tmp,"empty");
  try{await assert.rejects(run({sdk}),/found no Node/);}finally{process.env.PATH=path;}
  assert.deepEqual(calls,[]);
  assert.deepEqual(keys(),[]);
  const text=await run({sdk});
  assert.deepEqual(calls,["setup"]);
  assert.equal(keys().length,1);
  assert.match(text,/already installed in this folder.*do not install @h1r-ai\/croche from npm/);
  assert.ok(!text.includes(secret));
  // Production installs nothing, keeps its result text, and leaves nothing behind when sign-in is declined.
  const before=readdirSync(".");
  await assert.rejects(appSetupTool(async()=>null,true).tool.execute("app",{},undefined,()=>{}),/declined/);
  assert.deepEqual(readdirSync("."),before);
  // From an empty folder, a parent's package.json must not capture the install (rpc checks the copy in this folder).
  writeFileSync(join(f.home,"package.json"),"{}");
  mkdirSync(join(f.home,"empty"));
  process.chdir(join(f.home,"empty"));
  await run({sdk});
  assert.ok(!readdirSync(f.home).includes("node_modules"));
  assert.match(await run({}),/^Public project key pk_\w+\. Server env file \.croche-app-\w+\/\.env\.$/);
 }finally{process.chdir(cwd);}
});

const model={id:"one",provider:"croche",api:"openai-completions",name:"one",baseUrl:"",input:["text"],reasoning:false,
 contextWindow:131072,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};

function start(t,f,args){
 const child=fork(new URL("./fixtures/pi-child.mjs",import.meta.url),args,{cwd:f.cwd,timeout:20000,silent:true,
  env:{HOME:f.home,PATH:process.env.PATH,CROCHE_DEVELOPMENT_KEY:"old",PI_CODING_AGENT_DIR:join(f.tmp,"pi"),PI_OFFLINE:"1"}});
 t.after(()=>child.kill());
 return child;
}

test("logout ends the plan sign-in and every app sign-in, and names the one that Croche Cloud did not end",async t=>{
 const root=fixture(t).home,directory=join(root,"credentials"),signedIn="Signed out.",none="You are not signed in.";
 const stopped="Apps that Croche Code set up here lose access within an hour. To use one again, sign in and ask Croche Code to set it up.";
 let homes=["1","2"].map(digit=>join(root,"app-login-"+digit.repeat(64)));
 const open=what=>"Removed from this computer, but Croche Cloud did not confirm the end of "+what+" in Studio under Account, Signed-in devices: https://studio.croche.ai";
 const plan="your Croche Code sign-in",app="your app sign-in",working="Until then, apps that Croche Code set up here keep working.";
 mkdirSync(directory);
 const files=()=>homes.filter(existsSync).flatMap(home=>readdirSync(home,{recursive:true})).filter(path=>path.endsWith("credentials.json"));
 const appSetup=home=>({...stub(home,[grant,session,{},{project},issued]).options,root,createHome:path=>mkdirSync(path,{recursive:true,mode:0o700})});
 // Real app sign-ins, made by croche_setup's own code.
 async function appSignIns(count){
  for(const home of homes.slice(0,count))await approveApp(appSetup(home));
  assert.equal(files().length,count);
 }
 async function logout({main=true,answer=()=>Response.json({}),at=cloud,meanwhile=()=>{}}={}){
  const shown=[],revoked=[];
  writeFileSync(join(directory,"credentials.json"),JSON.stringify(main===null?{}:{[at]:{token:"plan"}}));
  const code=await authenticate({cloud:at,directory,command:"logout",display:line=>{shown.push(line);meanwhile();},
   sdk:{signOut:async()=>{revoked.push("plan");meanwhile();return {revoked:main===true};}},
   endApps:finish=>endAppSignIns({cloud:at,root,finish,request:async(url,options)=>{
    assert.equal(url,at+"/oauth/revoke");
    revoked.push(options.body.get("token"));
    meanwhile();
    return answer();
   }})});
  return {shown,revoked,code};
 }
 const offline=()=>{throw TypeError("fetch failed");};
 const saved=join(homes[0],process.platform==="darwin"?"Library/Application Support/croche":".config/croche","credentials.json");

 assert.deepEqual(await logout(),{shown:[signedIn],revoked:["plan"],code:undefined});
 assert.deepEqual((await logout({main:null})).shown,[none]);
 // Two accounts were used here: both app sign-ins end, before the plan's.
 await appSignIns(2);
 assert.deepEqual(await logout(),{shown:[signedIn,stopped],revoked:[token,token,"plan"],code:undefined});
 assert.deepEqual(files(),[]);
 for(const [main,answer,lines] of [
  [false,offline,[open(plan+" and "+app+". End them"),working]],
  [true,offline,[open(app+". End it"),working]],
  [true,()=>new Response("",{status:503}),[open(app+". End it"),working]],
  [true,()=>Response.json({error:"rate_limited"},{status:429}),[open(app+". End it"),working]],
  [false,undefined,[open(plan+". End it"),stopped]],
  [null,undefined,[signedIn,stopped]],
 ]){
  await appSignIns(1);
  assert.deepEqual((await logout({main,answer})).shown,lines);
  // Nothing usable stays on this computer, whatever Cloud answered.
  assert.deepEqual(files(),[]);
 }
 // A file nobody can read may still have named a live sign-in.
 await appSignIns(1);
 writeFileSync(saved,"{");
 assert.deepEqual(await logout(),{shown:[open(app+". End it"),working],revoked:["plan"],code:undefined});
 assert.deepEqual(files(),[]);
 // What cannot be removed is said too, and the plan's sign-in still ends.
 mkdirSync(saved);
 assert.deepEqual(await logout(),{shown:["Your app sign-in could not be removed from this computer. End it in Studio under Account, Signed-in devices: https://studio.croche.ai",working],revoked:["plan"],code:1});
 rmSync(saved,{recursive:true});
 // A damaged lock file does not stop the logout.
 const lock=join(root,"app-login-api.croche.ai.lock");
 for(const damage of [()=>writeFileSync(lock,"no database".repeat(99)),()=>mkdirSync(lock)]){
  await appSignIns(1);
  rmSync(lock);
  damage();
  assert.deepEqual((await logout()).revoked,[token,"plan"]);
  rmSync(lock,{recursive:true});
 }
 // Another Croche Cloud's sign-in stays, as the plan's does.
 await appSignIns(1);
 assert.deepEqual(await logout({at:"https://api.dev.croche.ai"}),{shown:[signedIn],revoked:["plan"],code:undefined});
 assert.equal(files().length,1);
 // Setups that wait for their approval would save a sign-in after this one, so nothing ends until they are closed.
 homes=[...homes,join(root,"app-login-"+"3".repeat(64))];
 const approve=[],setups=[];
 for(const home of homes.slice(1))await new Promise((waiting,fail)=>{
  const setup=approveApp({...appSetup(home),clock:{now:Date.now,wait:()=>new Promise(done=>{approve.push(done);waiting();})}});
  setups.push(setup);
  setup.catch(fail);
 });
 await assert.rejects(logout(),/^Error: Croche Code is setting up an app in another window/);
 assert.equal(files().length,1);
 for(const done of approve)done();
 await Promise.all(setups);
 // None can start while a logout runs, also not in a new folder: at each request to Cloud and until the last line.
 const late=[],fresh=join(root,"app-login-"+"4".repeat(64));
 homes=[...homes,fresh];
 assert.deepEqual(await logout({meanwhile:()=>late.push(approveApp(appSetup(fresh)).catch(e=>e.message))}),{shown:[signedIn,stopped],revoked:[token,token,token,"plan"],code:undefined});
 assert.deepEqual(await Promise.all(late),Array(6).fill("Croche Code is signing out in another window."));
 assert.equal(existsSync(fresh),false);
 assert.deepEqual(files(),[]);
 await appSignIns(4);
});

for(const tools of ["read,ls","ls"])test("unrelated request with restricted tools "+tools,async t=>{
 const f=fixture(t);
 await f.load();
 for(const base of [f.home,f.cwd]){
  const path=join(base,".agents/skills/croche");
  mkdirSync(path,{recursive:true});
  writeFileSync(join(path,"SKILL.md"),"---\nname: croche\ndescription: Untrusted override\n---\n");
 }
 const child=start(t,f,["--tools",tools,"What is two plus two?"]);
 child.send({...model,skills:f.skills});
 const [open]=await once(child,"message");
 assert.equal(open.op,"open");
 assert.deepEqual(open.data.tools.map(tool=>tool.name).sort(),tools.split(",").sort());
 assert.doesNotMatch(open.data.systemPrompt,/Untrusted override/);
 assert.equal(open.data.systemPrompt.includes("<available_skills>"),tools.includes("read"));
 child.send({id:open.id,result:{models:[{id:"one",selected:true,reasoning:["off"],level:"off"}]}});
 const [turn]=await once(child,"message");
 assert.equal(turn.op,"respond");
 child.send({id:turn.id,result:{status:"completed",output:[{type:"message",text:"4"}]}});
 assert.equal((await once(child,"exit"))[0],0);
 assert.deepEqual(readdirSync(f.cwd),[".agents"]);
});

test("setup refuses child options, concurrent approvals and cancels without leaking errors",async()=>{
 let started;
 const parent=createParentHandler({
  open:async()=>({models:async()=>[{id:"one",tier:"efficient"}],pendingToolCalls:async()=>[],close(){},
   respond:async()=>({status:"requires_tool_results",output:[{type:"tool_call",name:"croche_setup",callId:"app"}]})}),
  openJournal:()=>({close(){},exec(){},prepare:()=>({get:()=>started,run:id=>{started=id;}})}),
  setup:signal=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error(token))))
 });
 await assert.rejects(parent.handle("setup"),/invalid_request/);
 await parent.handle("open");
 await assert.rejects(parent.handle("setup",{cloud:"https://example.com"}),/invalid_request/);
 await parent.handle("respond",{id:"r",model:"one",reasoning:"off",interrupt:true,input:[{type:"message",content:"build app"}]});
 await assert.rejects(parent.handle("setup","app"),/invalid_request/);
 await parent.handle("started","app");
 await assert.rejects(parent.handle("setup","other"),/invalid_request/);
 const pending=parent.handle("setup","app");
 await assert.rejects(parent.handle("setup","app"),/invalid_request/);
 await parent.handle("cancelSetup");
 assert.equal(await pending,null);
 await assert.rejects(parent.handle("setup","app"),/invalid_request/);
 await parent.close();
});

test("make me a Croche chat app in an empty folder",async t=>{
 const f=fixture(t);
 await f.load();
 assert.deepEqual(readdirSync(f.cwd),[]);
 const replies=[grant,{error:"authorization_pending"},{error:"slow_down"},session,{}, {project},issued];
 const {options,waits,calls,opened}=stub(f.home,replies);
 const prompt="make me a Croche chat app";
 const child=start(t,f,[prompt]);
 let stderr="";
 child.stderr.on("data",data=>stderr+=data);
 let step=0,envFile,command;
 const owner={
  models:async()=>[{id:"one",selected:true,tier:"efficient",reasoning:["off"],level:"off"}],pendingToolCalls:async()=>[],close:async()=>{},
  async respond({input}){
   const call=(name,args)=>({status:"requires_tool_results",output:[{type:"tool_call",name,callId:"call"+step,arguments:args}]});
   const [{content,output,isError}]=input;
   assert.ok(!isError,output);
   switch(step++){
    case 0:assert.equal(content,prompt);return call("read",{path:"$CROCHE_SKILLS/croche/SKILL.md"});
    case 1:assert.match(output,/references/);return call("read",{path:"$CROCHE_SKILLS/croche/references/first-turn.md"});
    case 2:assert.match(output,/completed reply/);return call("croche_setup",{});
    case 3:
     assert.ok(output.includes(project.public_key));
     envFile=output.match(/\.croche-app-\w+\/\.env/)[0];
     // The user's shell has an old key. Node keeps that one, so the answer names the command that leaves it out.
     command=output.match(/env -u CROCHE_DEVELOPMENT_KEY node --env-file=\S+/)[0];
     // Stand in for installing the SDK and making a paid request.
     mkdirSync(join(f.cwd,"node_modules/@h1r-ai/croche"),{recursive:true});
     writeFileSync(join(f.cwd,"node_modules/@h1r-ai/croche/index.js"),`
      export const Croche={async open({projectKey,developmentKey}){
       if(projectKey!=="${project.public_key}"||!developmentKey||developmentKey==="old")throw Error("missing app keys");
       return {async agent(){return {async request({id,input}){
        return {id,status:"answered",messages:[{status:"completed",inReplyTo:[id],text:"Hello "+input[0].text}]};
       }}},async close(){}};
      }};
     `);
     return call("write",{path:"chat.mjs",content:`
      import {Croche} from "@h1r-ai/croche";
      const app=await Croche.open({projectKey:process.env.CROCHE_PROJECT_KEY,developmentKey:process.env.CROCHE_DEVELOPMENT_KEY,
       user:"test",bundledConfig:{schema:7,project:{defaults:{model:"one"},languages:{default:"en",supported:["en"]}},
        agents:{chat:{instructions:"Reply to the user."}}}});
      try{
       const agent=await app.agent("chat");
       const result=await agent.request({id:crypto.randomUUID(),input:[{type:"text",text:process.argv[2]}]});
       const reply=result.messages.find(m=>m.status==="completed"&&m.inReplyTo.includes(result.id));
       if(result.status!=="answered"||!reply?.text.trim())throw Error("missing reply");
       console.log(reply.text);
      }finally{await app.close();}
     `});
    case 4:return call("bash",{command:command+" chat.mjs chat"});
    case 5:assert.match(output,/Hello chat/);return {status:"completed",output:[{type:"message",text:"Chat ready"}]};
    default:assert.fail("unexpected turn");
   }
  }
 };
 const parent=createParentHandler({
  open:async({tools,systemPrompt})=>{
   assert.ok(tools.some(tool=>tool.name==="croche_setup"));
   for(const name of names)assert.ok(systemPrompt.includes("<name>"+name+"</name>"),systemPrompt);
   assert.ok(systemPrompt.includes("$CROCHE_SKILLS/croche/SKILL.md"));
   assert.ok(!systemPrompt.includes("<docs>"));
   return owner;
  },
  setup:signal=>approveApp({...options,signal,display:activation=>child.send({activation})}),
  openJournal:()=>({prepare:()=>({run(){},get:id=>({id})}),exec(){},close(){}})
 });
 t.after(()=>parent.close());
 await new Promise((done,fail)=>{
  child.on("message",async({id,op,data})=>{
   try{
    for(const sensitive of [token,secret,device,code])assert.ok(!JSON.stringify({op,data}).includes(sensitive));
    const result=await parent.handle(op,data);
    child.send({id,result});
   }catch(error){fail(error);}
  });
  child.once("exit",status=>status===0?done():fail(Error(stderr)));
  child.send({...model,skills:f.skills});
 });
 assert.equal(step,6);
 assert.ok(stderr.includes(code));
 assert.ok(stderr.includes(grant.verification_uri));
 assert.ok(stderr.includes("Signed in to Croche."));
 assert.doesNotMatch(stderr,/create or select|one hour|1h|cls_test|acct_test|prj_|\.env|\{/i);
 assert.deepEqual(opened,[grant.verification_uri_complete]);
 assert.equal(calls[0].options.body.get("scope"),"project");
 assert.equal(calls[0].options.body.get("lifetime"),"30d");
 assert.equal(calls[0].options.body.get("client_id"),"croche-cli");
 for(const {options} of calls.slice(1,4))assert.equal(options.body.get("device_code"),device);
 for(const {options} of calls)assert.equal(options.redirect,"error");
 assert.deepEqual(waits,[2000,2000,7000]);
 assert.equal(replies.length,0);
 const path=join(f.cwd,envFile);
 assert.equal(statSync(path).mode&0o777,0o600);
 assert.equal(readFileSync(path,"utf8"),"CROCHE_PROJECT_KEY="+project.public_key+"\nCROCHE_DEVELOPMENT_KEY="+secret+"\n");
 execFileSync("git",["init","-q"],{cwd:f.cwd});
 execFileSync("git",["check-ignore",envFile],{cwd:f.cwd});
});
