// Parent only. Keep the app CLI's account separate from both the plan and the user's shell.
import {readdirSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as sleep} from "node:timers/promises";
// Raising the CLI version needs a security review first: newer versions save the sign-in in the system keychain, one
// entry per Cloud. All app folders and the user's own `croche` login would share it, and a logout here could end theirs.
import {runCli} from "@h1r-ai/croche-cli";

// The user has just signed in to Croche Code, so a second code needs a reason.
const WHY="Croche Code needs one more approval, separate from your first sign-in: this one signs in to your Croche account, so it can create your app's project and development key. ";

// `createHome` makes the folder of this sign-in, after the lock, so a logout never misses it.
export async function approveApp({cloud,root,home,createHome=()=>{},workspace,display,signal,request=fetch,openBrowser,clock}){
 const env={HOME:home,CROCHE_CLOUD_URL:cloud};
 async function cli(...args){
  signal.throwIfAborted();
  let output="";
  const code=await runCli([...args,"--json"],{
   env,openBrowser,
   chooseLogin:async available=>{
    if(available===false)throw Error("Browser sign-in unavailable");
    return "browser";
   },
   deviceClock:clock??{now:Date.now,wait:ms=>sleep(ms,undefined,{signal})},
   fetch:(url,options)=>request(url,{...options,signal:AbortSignal.any([signal,options.signal])}),
   stdout:text=>{output+=text;},
   stderr:text=>{
    if(text.startsWith("Approve this sign-in at "))display(WHY+text.trim());
   }
  });
  signal.throwIfAborted();
  if(code)throw Error("Croche CLI failed");
  return JSON.parse(output).data;
 }

 // Two folders share the login. Keep another launch from replacing it during project selection.
 // The read takes the shared lock: BEGIN alone takes none.
 const lock=lockApps(cloud,root,"BEGIN; SELECT count(*) FROM sqlite_master","Croche Code is signing out in another window.");
 let db;
 try{
  createHome(home);
  db=new DatabaseSync(join(home,"projects.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS apps(account TEXT, workspace TEXT, id TEXT, PRIMARY KEY(account,workspace))");
  db.exec("BEGIN EXCLUSIVE");
  const {status}=await cli("auth","status");
  const session=status.authenticated&&status.project_id==="account"&&status.lifetime==="30d"?status:(await cli("login")).session;
  if(session.project_id!=="account"||session.lifetime!=="30d")throw Error("Account sign-in required");
  display("Signed in to Croche.");
  if(!session.scopes.includes("development_keys"))throw Error("Development keys unavailable");
  const account=session.account_id;
  const id=db.prepare("SELECT id FROM apps WHERE account=? AND workspace=?").get(account,workspace)?.id;
  const {project}=id?await cli("projects","get",id):await cli("projects","create","--name","Croche Code app");
  if(!/^prj_[a-f0-9]{32}$/.test(project.id)||(id&&project.id!==id)||
     !/^pk_[a-f0-9]{32}_[a-f0-9]{32}$/.test(project.public_key))throw Error("Invalid app project");
  if(!id)db.prepare("INSERT INTO apps VALUES (?,?,?)").run(account,workspace,project.id);
  // A failed key request must not cause another project to be created on retry.
  db.exec("COMMIT");
  const {secret}=await cli("development-keys","create","--project",project.id,"--name","Croche Code app","--print");
  return {projectKey:project.public_key,developmentKey:secret};
 }finally{db?.close();lock?.close();}
}

// A person who signs out must be signed out, so `croche-code logout` ends these sign-ins too.
// Cloud then ends the development keys they made, and an app that uses one is refused when it next checks in. Every
// folder counts: an earlier account's sign-in would otherwise stay. A sign-in of another Croche Cloud stays, as the main
// one does. The project selections stay, so a later sign-in finds the same projects.
// `finish` does the rest of the logout and gets what happened to each sign-in: "ended", "unconfirmed" (gone here, Cloud
// did not say so) or "kept". No setup can save a new one until it is done.
export async function endAppSignIns({cloud,root,request=fetch,finish}){
 const lock=lockApps(cloud,root,"BEGIN EXCLUSIVE","Croche Code is setting up an app in another window. Close it, then run croche-code logout again.");
 try{
  const homes=readdirSync(root).filter(name=>/^app-login-[a-f0-9]{64}$/.test(name)).map(name=>join(root,name));
  return await finish((await Promise.all(homes.map(async home=>{
   // The CLI asks Cloud only when a sign-in is saved.
   let asked=false;
   async function logout(...flags){
    let output="";
    await runCli(["logout",...flags,"--json"],{env:{HOME:home,CROCHE_CLOUD_URL:cloud},stdout:text=>{output+=text;},stderr:()=>{},
     fetch:(...args)=>{asked=true;return request(...args);}});
    return JSON.parse(output);
   }
   const {ok,data,error}=await logout();
   if(error?.code==="session_origin_mismatch")return;
   // The notice: the CLI removed a file it could not read, so nobody asked Cloud.
   if(ok)return data.credential.notice?"unconfirmed":asked?"ended":undefined;
   return (await logout("--local")).ok?"unconfirmed":"kept";
  }))).filter(Boolean));
 }finally{lock?.close();}
}

// One lock per Croche Cloud for all app sign-ins. Setups share it, a logout has it alone. It ends with the process.
function lockApps(cloud,root,begin,busy){
 const path=join(root,"app-login-"+new URL(cloud).host+".lock");
 let db;
 try{
  db=new DatabaseSync(path);
  db.exec(begin);
  return db;
 }catch(e){
  db?.close();
  // SQLITE_BUSY. A damaged lock file must not block a logout.
  if(e.errcode===5)throw Error(busy);
 }
}
