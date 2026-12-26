// The parent owns Core, the sign-in and the store. Pi and its tools run in a child process.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getRawAsset } from "node:sea";
import { DatabaseSync } from "node:sqlite";
import {authenticate,planUsage} from "./login.mjs";
import {approveApp,endAppSignIns} from "./app-login.mjs";
import {latestSkills} from "./skills.mjs";
import {useEnvProxy} from "./proxy.mjs";
import { Croche,LocalStateStore,LocalBlobStore } from "@h1r-ai/croche";
import {loadSession,signIn,signOut} from "./sign-in.ts";
const sdk={loadSession,signIn,signOut};
import {cliFiles,loadCore} from "./packages.mjs";
import { recordFailure,shownReason,openRequest,SHOWN_EXIT } from "./boundary.mjs";
import { parseCommand,versionLine,USAGE } from "./cli.mjs";
import { openSessions,sessionScope } from "./sessions.mjs";
import { coderConfig,openOwner } from "./passive.mjs";
import { createParentHandler } from "./parent.mjs";
import {DEV_CLOUD} from "./origin.mjs";
import {directory} from "./directory.mjs";
import { runPi } from "./adapter.mjs";

let logs,proxy;
const cloud=BUILD_CLOUD_URL,dev=cloud===DEV_CLOUD;
// Before it closes, Core finishes a memory summary it already pays for and sends its last report. The screen is gone by
// then: a quit took 17 seconds with nothing to see. The conversation itself is saved with every turn, so Ctrl+C
// is safe; the next start makes the summary again.
async function closing(close,temp){
 const quit=()=>{rmSync(temp,{recursive:true,force:true});process.exit(130);};
 const slow=setTimeout(()=>console.error("Finishing up… Press Ctrl+C to quit now. Your conversation is saved."),1000);
 process.once("SIGINT",quit);
 try{await close();}
 finally{clearTimeout(slow);process.off("SIGINT",quit);}
}
async function launch(args){
 const parsed=parseCommand(args);
 if(parsed.kind==="version"){loadCore();console.log(versionLine({version:BUILD_VERSION,commit:BUILD_COMMIT,sdk:SDK_VERSION,cloud}));return;}
 if(parsed.kind==="notice"){console.error(parsed.message);process.exitCode=2;return;}
 if(parsed.kind==="help"){console.log(USAGE);return;}
 if(parsed.mode==="resume"&&!process.stdin.isTTY){console.error("Run croche-code --resume in an interactive terminal.");process.exitCode=2;return;}
 if(parsed.kind==="usage_error"||parsed.print&&!parsed.prompt.length&&process.stdin.isTTY){console.error(USAGE);process.exitCode=2;return;}
 proxy=await useEnvProxy();
 const home=realpathSync(homedir()),cwd=realpathSync(".");
 const root=directory(join(home,".croche-code"));
 logs=directory(join(root,"logs"));
 const directoryPath=directory(join(root,"credentials"));
 const command=args[0];
 if(command==="login"||command==="logout"){
  process.exitCode=await authenticate({sdk,cloud,directory:directoryPath,command,endApps:finish=>endAppSignIns({cloud,root,finish})});return;
 }
 const credentials=await authenticate({sdk,cloud,directory:directoryPath});
 const hash=createHash("sha256").update(cwd).digest("hex");
 const workspace=directory(join(directory(join(root,"workspaces")),hash));
 const lock=new DatabaseSync(join(workspace,"lock"));
 try{lock.exec("BEGIN EXCLUSIVE");}catch{throw Object.assign(Error("store_busy"),{code:"store_busy"});}
 const config=join(root,"config.json");
 const {target=131072,output,calls=128,model:id="deepseek/deepseek-v4.1-flash-1214"}=existsSync(config)?JSON.parse(readFileSync(config,"utf8")):{};
 const temp=mkdtempSync("/tmp/croche-");
 let sessions;
 try{
  loadCore();
  cliFiles(join(temp,"cli"));
  const {accountId,projectId,...auth}=credentials;
  const scope=sessionScope(cloud,credentials);
  sessions=openSessions(workspace,scope);
  const appHome=join(root,"app-login-"+scope);
  if(sessions.legacy)console.error("An older store has no verified account binding. It remains untouched in ~/.croche-code/workspaces/"+hash+". Keep it for recovery with the original account and build.");
  // The prompt names this folder $CROCHE_SKILLS (adapter.mjs).
  const skills=join(temp,"skills");
  const verified=await latestSkills(directory(join(root,"skill-cache")),skills);
  if(verified)console.error("Could not reach GitHub. Using the Croche skills verified on "+verified+".");
  // Setup installs this in the workspace. The npm SDK would send a DEV app's key to production.
  const sdk=dev?join(temp,"croche-sdk.tgz"):undefined;
  if(sdk)writeFileSync(sdk,new Uint8Array(getRawAsset("app-sdk")));
  // The user's own environment, as Pi itself has it, and what Pi reads from us. The sign-in never goes in here.
  // Without GitHub, Pi would wait for its downloads of fd and ripgrep.
  const env={...process.env,CROCHE_SKILLS:skills,PI_CODING_AGENT_DIR:directory(join(root,"pi")),PI_PACKAGE_DIR:temp,...verified&&{PI_OFFLINE:"1"}};
  const themes=join(temp,"dist/modes/interactive/theme");
  mkdirSync(themes,{recursive:true});
  for(const name of ["dark","light"])writeFileSync(join(themes,name+".json"),new Uint8Array(getRawAsset(name)));
  const run={credits:0};
  const recent=sessions.list();
  let picker=parsed.mode==="resume"?recent:undefined;
  if(picker&&!picker.length){console.error("No saved sessions in this folder.");return;}
  if(!recent.length&&parsed.mode==="continue")console.error("No saved sessions here. Starting a new conversation.");
  let selection=picker?undefined:sessions.select(recent[0]?.id??null);
  let previous;
  do{
   const next=await runView({args,env,temp,skills,sdk,root,appHome,run,picker,sessions,selection,hash,
    usage:()=>planUsage({cloud,directory:directoryPath},credentials),auth:selection?auth:undefined,id,target,output,calls});
   if(process.exitCode||!next){
    if(process.exitCode&&previous)console.error("Previous session "+previous+" is available via croche-code --resume.");
    break;
   }
   previous=sessions.list()[0]?.id;
   selection=next;
   picker=undefined;
  }while(true);
 }finally{
  sessions?.close();
  lock.close();
  rmSync(temp,{recursive:true,force:true});
 }
}

// A fresh Pi process owns one view. Only the parent keeps the workspace lock and run totals.
async function runView({args,env,temp,skills,sdk,root,appHome,run,picker,sessions,selection,hash,usage,auth,id,target,output,calls}){
 const store=selection?.path;
 let parent;
 try{
  const child=spawn(process.execPath,["--pi",...args],{env,stdio:["inherit","inherit","inherit","ipc"]});
  const send=data=>{if(child.connected)child.send(data,()=>{});};
  function observe(e,usage){
   if(e.type==="message.delta")send({event:{type:e.type,text:e.text}});
   if(e.type!=="turn")return;
   send({usage});
   appendFileSync(join(logs,new Date().toISOString().slice(0,10)+".jsonl"),JSON.stringify({at:Date.now(),purpose:e.purpose,model:e.model,reasoning:e.reasoning??parent.state.reasoning,elapsedMs:Date.now()-parent.state.startedAt,usage:e.usage,cost:e.cost})+"\n");
  }
  parent=createParentHandler({
   setup:signal=>approveApp({cloud,root,home:appHome,createHome:directory,workspace:hash,signal,display:activation=>send({activation})}),
   sessions,usage,current:selection?.session,
   open:auth?request=>{const {tools:data,instructions}=openRequest(request);return openOwner(Croche,{...auth,user:"cc-"+hash.slice(0,20),
     adapters:[new LocalStateStore(store),new LocalBlobStore(join(store,"blobs"))],
     bundledConfig:coderConfig({id,output,target,calls,tools:data,instructions})},run,observe);}:undefined,
   openJournal:()=>{
    const journal=new DatabaseSync(join(store,"tools.sqlite"));
    journal.exec("CREATE TABLE IF NOT EXISTS started(id TEXT PRIMARY KEY)");
    return journal;
   },
  });
  child.on("message",({id,op,data})=>parent.handle(op,data).then(result=>send({id,result}),e=>{
   // The child shows a failed answer itself (print mode prints it, the TUI shows it in the conversation), so the
   // parent only records it: printing here too doubled it and wrote across the TUI.
   const code=recordFailure(logs,op,e,{quiet:op==="respond"||op==="name"||op==="list"||op==="earlier"||op==="switch"&&!!selection});
   send({id,error:shownReason(e)??code});
  }));
  send({skills,sdk,picker,runUsage:{credits:run.credits},dev,id,provider:"croche",api:"openai-completions",name:id,baseUrl:"",input:["text"],reasoning:false,
   contextWindow:target,maxTokens:output??8000,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}});
  process.exitCode=await new Promise((done,fail)=>{child.once("error",fail);child.once("exit",code=>done(code??1));});
  // SHOWN_EXIT: the child already showed why it failed. It still fails, without a second "child failed" line.
  if(process.exitCode===SHOWN_EXIT)process.exitCode=1;
  else if(process.exitCode)recordFailure(logs,"child",new Error());
  return parent.state.next;
 }finally{
  // Release Core and the journal before the next child can open another store.
  if(parent)await closing(parent.close,temp);
  if(selection?.session.used===null)sessions.discardEmpty(selection.session);
 }
}
const args=process.argv.slice(2);
try{
 if(process.send&&args[0]==="--pi"){
  await runPi(args.slice(1));
  process.exit(process.exitCode||0);
 }else await launch(args);
}catch(e){
 // A message the user can act on is the whole answer. Anything else is a failure to report.
 const shown=e.code==="corrupt_store"?"Saved session unavailable. Run croche-code --resume to choose another session.":
  e.code==="cloud_unreachable"?"Croche Cloud cannot be reached. Check your internet connection"+(proxy?" and your proxy settings (HTTPS_PROXY, HTTP_PROXY, NO_PROXY)":"")+".":
  e.code==="store_busy"?"Croche Code is already running in this folder. Close it first.":
  /^(Could not verify the latest Croche skills|Croche Code is setting up an app|Unsafe |Run croche-code login|This preview requires|Incomplete login|Invalid verification|No model matches |No eligible Croche models|No eligible configured model)/.test(e.message)?e.message:undefined;
 if(shown)console.error(shown);
 // Not signed in is a choice or a first start, not a failure for the log.
 if(e.code!=="signed_out")recordFailure(logs,"launch",e,{quiet:!!shown});
 process.exit(shown&&process.send?SHOWN_EXIT:1);
}
