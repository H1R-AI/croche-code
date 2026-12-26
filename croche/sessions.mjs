// The launcher holds the canonical workspace lock for this index's entire lifetime.
import {createHash,randomUUID} from "node:crypto";
import {existsSync,lstatSync,mkdirSync,rmSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

const invalid=()=>Object.assign(Error("invalid_request"),{code:"invalid_request"});
const damaged=()=>Object.assign(Error("corrupt_store"),{code:"corrupt_store"});
const validName=name=>typeof name==="string"&&name.length<=120&&!/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name);

export function sessionScope(cloud,credentials){
 const {accountId,projectId}=credentials;
 const parts=[cloud,"plan",accountId,projectId];
 if(parts.some(part=>typeof part!=="string"||!part))throw Error("Incomplete login identity. Run croche-code logout, then croche-code login.");
 const hash=createHash("sha256");
 for(const part of parts)hash.update(String(Buffer.byteLength(part))+":"+part);
 return hash.digest("hex");
}

// LocalStateStore creates a database and tables if absent. Never let a resume do that.
// Check the existing default instance and journal read-only before giving either file to its writer.
function verifyStore(path){
 try{
  if(!lstatSync(path).isDirectory())throw damaged();
  for(const [file,sql] of [
   ["state.db","SELECT 1 FROM state WHERE key GLOB 'croche.v1/u/*/a/*/i/_default/s/head' LIMIT 1"],
   ["tools.sqlite","SELECT count(id) FROM started"],
  ]){
   const filename=join(path,file);
   if(!lstatSync(filename).isFile())throw damaged();
   const db=new DatabaseSync(filename,{readOnly:true});
   try{if(!db.prepare(sql).get())throw damaged();}finally{db.close();}
  }
 }catch{throw damaged();}
}

export function openSessions(workspace,scope){
 const root=join(workspace,scope);
 mkdirSync(root,{recursive:true,mode:0o700});
 const stat=lstatSync(root);
 if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error("Unsafe state directory");
 const db=new DatabaseSync(join(root,"sessions.sqlite"));
 db.exec("CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,name TEXT NOT NULL,used INTEGER) STRICT");
 // A null timestamp reserves a fresh ID before input. Only naming it or sending input makes it recent.
 function list(){
  const rows=db.prepare("SELECT id,name,used FROM sessions WHERE used IS NOT NULL ORDER BY used DESC").all();
  for(const row of rows){
   if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.id)||!validName(row.name)||
      !Number.isSafeInteger(row.used)||row.used<0||row.used>8640000000000000)throw damaged();
  }
  return rows;
 }
 function select(id){
  if(id===null){
   const session={id:randomUUID(),name:"",used:null};
   const path=join(root,session.id);
   mkdirSync(path,{mode:0o700});
   return {session,path};
  }
  const session=list().find(row=>row.id===id);
  if(!session)throw invalid();
  const path=join(root,session.id);
  verifyStore(path);
  return {session,path};
 }
 function publish(session){
  if(session.used===null){
   db.prepare("INSERT INTO sessions VALUES (?, '', NULL)").run(session.id);
  }else touch(session);
 }
 function touch(session,name=session.name){
  if(!validName(name))throw invalid();
  const used=Math.max(Date.now(),(db.prepare("SELECT max(used) AS last FROM sessions").get().last??0)+1);
  if(!db.prepare("UPDATE sessions SET name=?,used=? WHERE id=?").run(name,used,session.id).changes)throw damaged();
  session.name=name;
  session.used=used;
 }
 function rename(session,name){
  if(!validName(name)||!name.trim())throw invalid();
  touch(session,name.trim());
  return session.name;
 }
 function discardEmpty(session){
  // This launch created the directory. No prompt or rename was admitted.
  if(session.used!==null)return;
  db.prepare("DELETE FROM sessions WHERE id=? AND used IS NULL").run(session.id);
  rmSync(join(root,session.id),{recursive:true,force:true});
 }
 return {list,select,publish,touch,rename,discardEmpty,close:()=>db.close(),legacy:existsSync(join(workspace,"state.db"))};
}
