// Child side. Only the public key and server env path enter tool history.
import {Text} from "@earendil-works/pi-tui";
import {execFile} from "node:child_process";
import {copyFile,mkdtemp,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {promisify} from "node:util";
import {Type} from "typebox";
import {checkOrigin,DEV_CLOUD} from "./origin.mjs";
import {requireNode} from "./node.mjs";

// A fresh private directory, so setup cannot overwrite an app's env or follow a workspace symlink.
async function privateDirectory(){
 const directory=await mkdtemp(".croche-app-");
 await writeFile(join(directory,".gitignore"),"*\n",{flag:"wx",mode:0o600});
 return directory;
}

// Before sign-in, so an app that would still load the npm SDK never gets a key or an "App ready".
async function installDevSdk(sdk,directory,signal){
 // Kept beside the env file: package.json points at it after this launch's temp folder is gone.
 const local=join(directory,"croche-sdk.tgz");
 await copyFile(sdk,local);
 try{
  // --prefix: without it npm installs into a parent folder that has a package.json.
  await promisify(execFile)("npm",["install","--prefix",".","--ignore-scripts","--no-audit","--no-fund","./"+local],{signal,timeout:120000});
  checkOrigin(await readFile("node_modules/@h1r-ai/croche/dist/core.wasm"),DEV_CLOUD,"the installed SDK");
 }catch{
  signal?.throwIfAborted();
  throw Error("Could not install the DEV Croche SDK in this folder. App setup stopped before sign-in. No project or key was made. Fix npm in this folder, then run setup again.");
 }
}

export function appSetupTool(rpc,interactive,{sdk}={}){
 let progress;
 const result=text=>({content:[{type:"text",text}],details:{}});
 const tool={
  name:"croche_setup",label:"Set up Croche app",
  description:"Sign in to a Croche account, create or reuse this workspace’s app project and issue a development key. Set platform to swift or kotlin for a native app, which needs no Node.",
  promptSnippet:"Connect a Croche app to its project after account sign-in",
  promptGuidelines:[
   "For Croche app requests read the croche skill first. Ask only for missing app choices. Use croche_setup instead of all CLI login, project and development-key steps in skills. Never ask for account keys or codes. Stop if declined. Report success without showing keys, IDs or paths.",
   "The returned file sets CROCHE_PROJECT_KEY and CROCHE_DEVELOPMENT_KEY. Load it on the server with node --env-file. A native app takes the returned public project key in its config. Never read, print, commit or bundle that file. Use a local npm install."
  ],
  renderResult({content},{isPartial},theme,{isError}){
   return new Text(isPartial||isError?content[0].text:"Signed in to Croche. App ready.",0,0);
  },
  // Core takes a plain enum only. A union of literals makes every session fail to open.
  parameters:Type.Object({platform:Type.Optional(Type.Unsafe({type:"string",enum:["node","react-native","swift","kotlin"]}))},{additionalProperties:false}),
  async execute(id,args,signal,onUpdate){
   if(progress)throw Error("App setup already pending.");
   progress=interactive?message=>onUpdate(result(message)):console.error;
   const cancel=()=>void rpc("cancelSetup").catch(()=>{});
   signal?.addEventListener("abort",cancel,{once:true});
   try{
    signal?.throwIfAborted();
    if(sdk||!["swift","kotlin"].includes(args.platform))await requireNode();
    let directory;
    if(sdk){
     directory=await privateDirectory();
     await installDevSdk(sdk,directory,signal);
    }
    const response=await rpc("setup",id);
    signal?.throwIfAborted();
    if(!response)throw Error("App setup failed or declined. Check Studio approval and development key access. Do not retry without permission.");
    directory??=await privateDirectory();
    const file=join(directory,".env");
    // Both names, as the CLI writes them: the guide's Node samples read the project key from here.
    await writeFile(file,"CROCHE_PROJECT_KEY="+response.projectKey+"\nCROCHE_DEVELOPMENT_KEY="+response.developmentKey+"\n",{flag:"wx",mode:0o600});
    // Node keeps a value that is already set over the one in the file: the app would use another project or an old key.
    const set=["CROCHE_PROJECT_KEY","CROCHE_DEVELOPMENT_KEY"].filter(name=>name in process.env);
    const other=set.length?" The user’s shell already sets "+set.join(" and ")+", which would win over this file. Start the app without: env"+set.map(name=>" -u "+name).join("")+" node --env-file="+file+" <server file>. Tell the user.":"";
    const install=sdk?" This is a DEV build. Its SDK is already installed in this folder, so build the app here and do not install @h1r-ai/croche from npm, which calls production. Only a Node app works: the React Native, Swift and Kotlin packages call production too.":"";
    return result("Public project key "+response.projectKey+". Server env file "+file+"."+other+install);
   }finally{
    progress=undefined;
    signal?.removeEventListener("abort",cancel);
   }
  }
 };
 return {tool,display:message=>progress?.(message)};
}
