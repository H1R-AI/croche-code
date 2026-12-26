// The parent alone reads the credentials and talks to the login helper. No credential goes to the child or a command.
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {createInterface} from "node:readline/promises";

export async function authenticate({sdk,cloud,directory,command,endApps=finish=>finish([]),ask=confirmLogin,display=console.error,request=fetch}){
 const options={cloud,directory};
 if(command==="logout"){
  if(!sdk.signOut)throw Error("This preview requires the Croche login SDK.");
  // The app sign-ins first: this stops, with nothing ended, while a setup in another window could still add one. It keeps
  // setups out until the lines below are shown, so "Signed out." is true.
  return endApps(async apps=>{
   // signOut answers "not revoked" also when nothing was saved.
   const saved=await savedSession(options).catch(()=>true);
   const {revoked}=await sdk.signOut(options);
   const app=state=>apps.includes(state);
   const open=[...!revoked&&saved?["your Croche Code sign-in"]:[],...app("unconfirmed")?["your app sign-in"]:[]];
   if(open.length)display("Removed from this computer, but Croche Cloud did not confirm the end of "+open.join(" and ")+". End "+(open[1]?"them":"it")+
    " in Studio under Account, Signed-in devices: "+studioOf(cloud));
   if(app("kept"))display("Your app sign-in could not be removed from this computer. End it in Studio under Account, Signed-in devices: "+studioOf(cloud));
   if(!open.length&&!app("kept"))display(revoked||apps.length?"Signed out.":"You are not signed in.");
   if(app("unconfirmed")||app("kept"))display("Until then, apps that Croche Code set up here keep working.");
   if(app("ended"))display("Apps that Croche Code set up here lose access within an hour. To use one again, sign in and ask Croche Code to set it up.");
   // The exit code. A sign-in that is still on this computer is not a logout.
   return app("kept")?1:undefined;
  });
 }
 const session=await sdk.loadSession?.(options);
 if(command==="login"&&session){
  const email=await signedInEmail(options,session,request);
  display(`Already signed in to Croche Code${email?` as ${email}`:""}.`);
  return;
 }
 if(session)return asCredential(session);
 if(!sdk.signIn)throw Error("This preview requires the Croche login SDK.");
 if(command!=="login"&&!(await ask()))throw Object.assign(Error("Run croche-code login to sign in."),{code:"signed_out"});
 const next=await sdk.signIn({...options,clientId:"croche-code",lifetime:"30d",
  onDeviceCode:({userCode,verificationUri})=>{
   const studio=studioOf(cloud);
   if(new URL(verificationUri).origin!==studio||!/^[A-Z0-9-]{4,24}$/i.test(userCode))throw Error("Invalid verification details.");
   display("Open "+studio+"/activate and enter "+userCode+" to sign in to Croche Code.");
  }
 });
 const email=await signedInEmail(options,next,request);
 display(`Signed in to Croche Code${email?` as ${email}`:""}.`);
 if(command!=="login")return asCredential(next);
}

const studioOf=cloud=>cloud==="https://api.dev.croche.ai"?"https://studio.dev.croche.ai":"https://studio.croche.ai";

async function savedSession({cloud,directory}){
 try{return JSON.parse(await readFile(join(directory,"credentials.json"),"utf8"))[new URL(cloud).origin];}
 catch(e){if(e.code!=="ENOENT")throw e;}
}

// The pinned Node SDK saves the session before returning, but returns only the account ID.
async function readAccount({cloud,directory},session,request){
 try{
  const origin=new URL(cloud).origin;
  const saved=await savedSession({cloud,directory});
  if(!session.accountId||saved?.session?.account_id!==session.accountId||typeof saved.token!=="string")return;
  const response=await request(origin+"/api/studio/account",{
   headers:{Authorization:"Bearer "+saved.token},redirect:"error",signal:AbortSignal.timeout(5000)
  });
  if(!response.ok)return;
  const body=await response.json();
  if(body?.account?.id===session.accountId)return body;
 }catch{
  // An unavailable account read does not undo a successful sign-in.
 }
}

async function signedInEmail(options,session,request){
 const email=(await readAccount(options,session,request))?.account?.email;
 if(typeof email==="string"&&/^[^\s\p{Cc}\p{Cf}@]+@[^\s\p{Cc}\p{Cf}@]+$/u.test(email))return email;
}

// Only the display strings cross IPC. Never infer a percentage from local turn costs.
export async function planUsage(options,session,request=fetch){
 if(!session?.accountId)return;
 const plan=(await readAccount(options,session,request))?.development;
 const percent=plan?.used_percent;
 if(!Number.isFinite(percent)||percent<0)return;
 const value=percent>0&&percent<0.01?"<0.01":String(Number(percent.toFixed(2)));
 const footer=`${plan.window==="weekly"?"Weekly plan":"Plan"}: ${value}% used`;
 const at=plan.resets_at;
 if(typeof at!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(at)||!Number.isFinite(Date.parse(at)))
  return {footer,summary:footer};
 const reset=new Date(at).toISOString().slice(0,16).replace("T"," ");
 return {footer,summary:footer+" · Resets "+reset+" UTC"};
}

function asCredential(session){
 if(!session.developmentKey||!session.projectKey)throw Error("Incomplete login credentials.");
 // The plan's model classes: Plus efficient only, Pro and Max all. An SDK that does not
 // say is treated as Plus: a signed-in session never lists a premium model on a guess. Cloud is the gate.
 const modelTiers=Array.isArray(session.modelTiers)&&session.modelTiers.every(t=>typeof t==="string")?session.modelTiers:["efficient"];
 return {accountId:session.accountId,projectId:session.projectId,projectKey:session.projectKey,developmentKey:session.developmentKey,modelTiers};
}

async function confirmLogin(){
 if(!process.stdin.isTTY)return false;
 const terminal=createInterface({input:process.stdin,output:process.stderr});
 try{return /^y(es)?$/i.test((await terminal.question("Sign in to Croche Code using your plan’s weekly development allowance? [y/N] ")).trim());}
 finally{terminal.close();}
}
