import {EARLIER_ROWS} from "./earlier.mjs";
import { validateRequest,shownReason,outputCeiling,requireTieredCatalog } from "./boundary.mjs";

// The parent's IPC operations, separate from main.mjs so a test can drive them with a fake SDK. The SDK owner is
// published only after its catalog passes the plan-tier check. Until then (open refused or still pending), started,
// respond and cancel never reach the SDK. An SDK without plan tiers drops maxOutputTokens, so a reachable stale owner
// would bypass the flagship ceiling. A refused candidate is closed. A respond reaches the SDK only for a model in the
// validated catalog: an empty catalog proves nothing about tier support (an old SDK returns [] when its configured
// model is unavailable), so it opens with no usable model and the child shows the empty-plan guidance.
export function createParentHandler({open,openJournal,sessions,current,setup,usage}){
 let approval,setupCall;
 let owner,journal,opening=false,models=[];
 const state={reasoning:undefined,startedAt:undefined};
 let ready=!sessions,responding=false;
 const refuse=()=>Object.assign(Error("invalid_request"),{code:"invalid_request"});
 const unavailable=()=>Object.assign(Error("model_unavailable"),{code:"model_unavailable"});
 async function handle(op,data){
  if(state.next)throw refuse();
  if(op==="switch"&&sessions){
   if(responding||approval||opening||(current&&!ready))throw refuse();
   state.next=sessions.select(data);
   return true;
  }
  if(op==="open"){
   if(owner||opening||!open)throw refuse();
   opening=true;
   let candidate,candidateJournal;
   try{
    candidate=await open(data);
    candidateJournal=openJournal();
    const pending=await candidate.pendingToolCalls();
    const interrupted=pending.filter(c=>candidateJournal.prepare("SELECT id FROM started WHERE id=?").get(c.callId)).length;
    const checked=requireTieredCatalog(await candidate.models());
    owner=candidate;journal=candidateJournal;models=checked;
    return sessions?{models,interrupted,pending:pending.length,current}:{models,interrupted};
   }catch(e){
    try{candidateJournal?.close();}catch{}
    try{await candidate?.close();}catch{}
    throw e;
   }finally{opening=false;}
  }
  if(!owner)throw refuse();
  if(op==="ready"&&sessions&&!ready&&models.some(m=>m.selected||m.configured)){
   sessions.publish(current);
   ready=true;
   return true;
  }
  if(!ready)throw refuse();
  if(op==="earlier")return owner.earlier(EARLIER_ROWS);
  if(op==="usage"&&usage)return usage();
  if(op==="list"&&sessions)return sessions.list();
  if(op==="name"&&sessions)return sessions.rename(current,data);
  // Only one approval for a fresh, journaled tool call. A parked call cannot trigger a new sign-in.
  if(op==="setup"&&setup&&setupCall&&data===setupCall&&!approval&&!responding){
   if(!journal.prepare("SELECT id FROM started WHERE id=?").get(data))throw refuse();
   setupCall=undefined;
   approval=new AbortController();
   try{return await setup(approval.signal);}
   catch{return null;}
   finally{approval=undefined;}
  }
  if(op==="cancelSetup"&&data===undefined){
   approval?.abort();
   return true;
  }
  if(op==="started"){
   journal.prepare("INSERT INTO started VALUES (?)").run(data);
   return true;
  }
  if(op==="respond"){
   validateRequest(data);
   if(!models.some(m=>m.id===data.model))throw unavailable();
   state.reasoning=data.reasoning;
   state.startedAt=Date.now();
   // The parent sets the ceiling from the catalog it read, never the child.
   const ceiling=outputCeiling(models,data.model);
   if(responding||approval)throw refuse();
   setupCall=undefined;
   if(sessions&&current.used===null)sessions.touch(current);
   responding=true;
   let response;
   try{response=await owner.respond(ceiling===undefined?data:{...data,maxOutputTokens:ceiling});}
   finally{responding=false;}
   journal.exec("DELETE FROM started");
   if(shownReason(response.error))throw response.error;
   if(setup&&response.status==="requires_tool_results")
    setupCall=response.output.find(item=>item.type==="tool_call"&&item.name==="croche_setup")?.callId;
   return response;
  }
  if(op==="cancel")return owner.cancel();
  throw refuse();
 }
 async function close(){
  approval?.abort();
  try{journal?.close();}finally{await owner?.close();}
 }
 return {handle,close,state};
}
