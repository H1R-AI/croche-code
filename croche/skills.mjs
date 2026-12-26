// Resolve the public plugin once per launch. Only verified documentation enters Pi.
// If GitHub cannot be reached, use the last set that was verified in full.
import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,rename,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";

const names=["croche","croche-cli","croche-config","croche-platforms","croche-troubleshoot"];
const prefix="plugins/croche/skills/";
const digest=/^[0-9a-f]{40}$/;
const record="verified.json";

// GitHub could not be reached, as opposed to an answer that is wrong. Only this may fall back.
class Unreachable extends Error{}

// The rules for GitHub's tree and for the saved record.
function resources(tree){
 if(tree.truncated||!digest.test(tree.sha))throw Error("Incomplete plugin tree");
 const files=new Map();
 for(const entry of tree.tree){
  if(!entry.path.startsWith(prefix)||entry.type==="tree")continue;
  const path=entry.path.slice(prefix.length);
  if(!names.includes(path.split("/")[0]))continue;
  if(entry.mode!=="100644"||entry.type!=="blob"||!digest.test(entry.sha)||
     !/^(?:[\w-]+\/)+[\w-][\w.-]*\.(?:md|yaml)$/.test(path)||files.size>=128||files.has(path))
   throw Error("Invalid skill resource");
  files.set(path,entry.sha);
 }
 for(const name of names)if(!files.has(name+"/SKILL.md"))throw Error("Missing skill");
 return files;
}

function valid(data,sha){
 return data.length<=512*1024&&createHash("sha1").update("blob "+data.length+"\0").update(data).digest("hex")===sha;
}

function checkHeader(path,data){
 if(!path.endsWith("/SKILL.md"))return;
 const header=data.toString().match(/^---\n([\s\S]*?)\n---\n/)?.[1];
 if(header?.match(/^name: (.+)$/m)?.[1]!==path.split("/")[0]||!/^description: \S/m.test(header))
  throw Error("Invalid skill header");
}

async function save(file,data){
 const temp=file+"."+randomUUID();
 await writeFile(temp,data,{flag:"wx",mode:0o600});
 await rename(temp,file);
}

async function fromGitHub(cache,request){
 const timeout=new AbortController();
 const signal=AbortSignal.any([timeout.signal,AbortSignal.timeout(30000)]);
 async function download(url,limit){
  const unreachable=()=>{throw new Unreachable("GitHub is unreachable");};
  // "manual": a redirect means the repository moved, but "error" would report it as a network failure.
  const response=await request(url,{signal,redirect:"manual",cache:"no-store"}).catch(unreachable);
  if([403,429].includes(response.status)||response.status>=500)unreachable();
  if(!response.ok)throw Error("Skill download failed");
  const parts=[];
  let length=0;
  try{
   for await(const chunk of response.body??[]){
    length+=chunk.length;
    if(length>limit)break;
    parts.push(chunk);
   }
  }catch{unreachable();}
  if(length>limit)throw Error("Oversize skill download");
  return Buffer.concat(parts);
 }
 const tree=JSON.parse(await download("https://api.github.com/repos/H1R-AI/croche/git/trees/main?recursive=1",8<<20));
 const files=resources(tree),set=new Map();
 await mkdir(cache,{recursive:true,mode:0o700});
 const pending=files.entries();
 async function worker(){
  for(const [path,sha] of pending){
   const file=join(cache,sha);
   let data=await readFile(file).catch(error=>{if(error.code!=="ENOENT")throw error;});
   if(!data||!valid(data,sha)){
    data=await download("https://raw.githubusercontent.com/H1R-AI/croche/"+tree.sha+"/"+prefix+path,512*1024);
    if(!valid(data,sha))throw Error("Skill digest mismatch");
    await save(file,data);
   }
   checkHeader(path,data);
   set.set(path,data);
  }
 }
 const jobs=Array.from({length:5},worker);
 await Promise.all(jobs).catch(()=>timeout.abort());
 const errors=(await Promise.allSettled(jobs)).filter(({status})=>status==="rejected").map(({reason})=>reason);
 // A wrong answer that already arrived stops startup, even if another download failed first.
 if(errors.length)throw errors.find(error=>!(error instanceof Unreachable))??errors[0];
 await save(join(cache,record),JSON.stringify({at:new Date().toISOString(),sha:tree.sha,
  tree:Array.from(files,([path,sha])=>({path:prefix+path,mode:"100644",type:"blob",sha}))}));
 return set;
}

async function lastVerified(cache){
 const saved=JSON.parse(await readFile(join(cache,record))),set=new Map();
 // The date is shown in the terminal.
 if(new Date(saved.at).toISOString()!==saved.at)throw Error("Invalid skill record");
 for(const [path,sha] of resources(saved)){
  const data=await readFile(join(cache,sha));
  if(!valid(data,sha))throw Error("Skill digest mismatch");
  checkHeader(path,data);
  set.set(path,data);
 }
 return {set,verified:saved.at.slice(0,10)};
}

// Returns the date of the last full check if GitHub could not be reached.
export async function latestSkills(cache,destination,request=fetch){
 try{
  const {set,verified}=await fromGitHub(cache,request).then(set=>({set}),error=>{
   if(!(error instanceof Unreachable))throw error;
   return lastVerified(cache);
  });
  // Only a whole verified set reaches the destination, never a mix of two.
  for(const [path,data] of set){
   const target=join(destination,path);
   await mkdir(dirname(target),{recursive:true});
   await writeFile(target,data,{flag:"wx"});
  }
  return verified;
 }catch{
  throw Error("Could not verify the latest Croche skills. Check GitHub access and retry.");
 }
}
