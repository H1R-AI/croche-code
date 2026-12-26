import { appendFileSync } from "node:fs";
import { join } from "node:path";

const shape=(value,fields)=>value!==null&&typeof value==="object"&&!Array.isArray(value)
 &&Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k));

function part(value){
 if(value?.type==="text")return shape(value,["type","text"])&&typeof value.text==="string";
 return value?.type==="image"&&shape(value,["type","data","mediaType"])&&
  typeof value.data==="string"&&typeof value.mediaType==="string";
}

function item(value){
 if(value?.type==="message")return shape(value,["type","content"])&&
  (typeof value.content==="string"||Array.isArray(value.content)&&value.content.length>0&&value.content.every(part));
 return value?.type==="tool_result"&&shape(value,["type","callId","output","isError"])&&
  typeof value.callId==="string"&&typeof value.output==="string"&&typeof value.isError==="boolean";
}

// No URI, host options, alternate operation or additional payload may cross IPC.
// A flagship (premium) model's output ceiling per call, so one answer never holds much of a week.
// Efficient models keep their full cap.
export const FLAGSHIP_OUTPUT_TOKENS=32000;
export function outputCeiling(models,model){
 return models.find(m=>m.id===model)?.tier==="efficient"?undefined:FLAGSHIP_OUTPUT_TOKENS;
}

// An SDK without plan tiers ignores modelTiers and drops maxOutputTokens, so it would list premium models to every plan
// with no output ceiling. Its offers carry no tier; a current one always does. Refuse to start rather than fail open.
export const SDK_OUTDATED="This Croche Code build bundles an outdated Croche SDK without plan model tiers. Update Croche Code.";
export function requireTieredCatalog(models){
 if(!Array.isArray(models)||!models.every(m=>typeof m?.tier==="string"&&m.tier.length>0))
  throw Object.assign(Error(SDK_OUTDATED),{code:"sdk_outdated"});
 return models;
}

export function validateRequest(value){
 if(!shape(value,["id","model","reasoning","interrupt","input"])||
    ![value.id,value.model,value.reasoning].every(x=>typeof x==="string"&&x.length>0&&x.length<=200)||
    typeof value.interrupt!=="boolean"||!Array.isArray(value.input)||!value.input.length||
    !value.input.every(i=>item(i)&&i.type===value.input[0].type))
  throw Object.assign(Error("Unsupported passive input"),{code:"invalid_input"});
}

// The agent's prompt is Pi's own system prompt plus only the Croche lines passive mode needs. Before this, the child
// dropped Pi's prompt and the agent got one Croche line, so the model never saw Pi's tool rules ("Use read to examine
// files instead of cat or sed", "Use edit for targeted changes") and used bash for 205 of 205 calls in a SWE-bench run,
// where stock Pi used read and edit in every task. The child builds Pi's prompt (it owns the tools and the cwd); the
// parent bounds it like any other child input and appends Croche's lines itself, so the child cannot drop them. The cap
// is on the child's prompt in UTF-8 bytes (what is stored and sent), not string length: 32,768 Korean characters are
// 98,304 bytes. The suffix is the parent's own fixed text, outside the cap.
export const CROCHE_INSTRUCTIONS="Use run_tool for Croche memory.";
export const MAX_SYSTEM_PROMPT_BYTES=32768;
export function openRequest(value){
 if(!shape(value,["tools","systemPrompt"])||!Array.isArray(value.tools)||typeof value.systemPrompt!=="string"||
    !value.systemPrompt.trim()||Buffer.byteLength(value.systemPrompt,"utf8")>MAX_SYSTEM_PROMPT_BYTES)
  throw Object.assign(Error("Unsupported open request"),{code:"invalid_request"});
 return {tools:value.tools,instructions:value.systemPrompt.trim()+"\n\n"+CROCHE_INSTRUCTIONS};
}

const safeCodes=new Set(("sdk_outdated invalid_input invalid_request invalid_configuration model_unavailable context_limit pending_tools input_too_large store_busy instance_busy corrupt_store store_full store_too_new storage_error busy closed cancelled unknown_id idempotency_conflict development_allowance_exhausted network_error access_denied invalid_client expired_token invalid_scope project_key_unavailable session_revoked cloud_unreachable ENOENT EACCES ENOSPC EROFS ERR_SQLITE_ERROR ECONNRESET ETIMEDOUT").split(" "));
const fallback={launch:"launcher_failed",open:"open_failed",started:"journal_failed",respond:"request_failed",cancel:"cancel_failed",earlier:"history_failed",child:"child_failed",ipc:"ipc_failed"};

// Exact public messages from Cloud. Never send arbitrary exception text to
// the terminal or the tool process, even when it carries a known error code.
const allowanceReasons=new Set([
 "Sign in with Croche isn't available for this account.",
 "This account has no active plan, so it has no development allowance. See plans in Studio.",
 "This plan’s total development allowance is used up.",
 "This week's development allowance is used up. It resets on Monday (UTC), unless the plan’s total cap is reached.",
]);
// Core names the host that did not answer, so a user behind a firewall knows which address to allow.
// Only that exact sentence with a plain host name is shown.
const blockedHost=/^No answer from (?:[a-z\d-]{1,24}\.){1,8}[a-z]{2,24}\. If your network uses a proxy or firewall, it may have to allow this address\.$/;
// The SDK never takes over a lock whose owner it cannot check, for example after a container was killed. Only the user
// knows if that owner is gone, so they need the file's name. The SDK's sentence also holds text from the lock record. We
// show none of it: the name comes from the fixed end of the sentence, and it must be in the folder named there. The first
// `.*` is greedy on purpose: it skips every such sentence that a forged record holds. With `.*?` a forged one would win.
const strandedLock=/^This (?:storage lock is already held|agent instance is already open)\. .*, so it is never taken over\. If no process uses (\/\P{C}+) any more, delete (\1\/[\da-f]{64}\.lock)\.\* and open again\.$/su;
export function shownReason(error){
 if(error?.code==="network_error"&&typeof error.message==="string"&&blockedHost.test(error.message))return error.message;
 if(error?.code==="instance_busy"||error?.code==="store_busy"){
  const lock=strandedLock.exec(error.message)?.[2];
  return lock&&"This conversation is locked, maybe by Croche Code in another container or on another computer. If it no longer runs there, delete "+lock+".* and open the conversation again.";
 }
 if(error?.code!=="development_allowance_exhausted")return;
 const message=error.message;
 return allowanceReasons.has(message)?message:"Croche development allowance unavailable. Check your plan and usage in Studio.";
}

// A child exit status meaning "failed, and the reason is already on screen" (it reaches the shell as 1).
export const SHOWN_EXIT=3;

// Core says what it refused and where: "expected an object (at /agents/coder)". It is safe to
// show because Core's reasons carry no values from the configuration. As a second guard only that shape is shown, with no
// room for quotes, web addresses, control characters or a run over 24 letters, digits, underscores and hyphens.
function configurationReason(error,code){
 const reason=code==="invalid_configuration"&&/^(?!.*[\w-]{25})[A-Za-z](?:[\w ,:;'()-]|\d\.\.(?=\d)){0,159} \(at (?:\/[\w~-]{1,24}){1,12}\)$/.exec(error.message)?.[0];
 return reason?"Croche refused the configuration of this Croche Code: "+reason+". If you changed ~/.croche-code/config.json, check it. Otherwise update Croche Code.":undefined;
}

// Only diagnostic codes, frame coordinates and the messages matched above are trusted. Never serialize other
// SDK messages, Cloud bodies, stack text, command arguments or credentials.
// quiet: record only. For a failure the child shows itself, so it is never printed twice.
export function recordFailure(logs,location,error,{quiet=false}={}){
 const where=Object.hasOwn(fallback,location)?location:"ipc";
 const code=safeCodes.has(error?.code)?error.code:fallback[where];
 const stack=String(error?.stack??"").split("\n").slice(1,9)
  .map(line=>line.match(/:(\d{1,8}:\d{1,8})\)?$/)?.[1]).filter(Boolean);
 const message=shownReason(error)??(code==="sdk_outdated"?SDK_OUTDATED:configurationReason(error,code)??where+" failed ("+code+")");
 if(logs){
  try{
   appendFileSync(join(logs,"errors.jsonl"),JSON.stringify({at:Date.now(),where,code,message,stack})+"\n",{mode:0o600});
   if(!quiet)console.error(message,"Details in ~/.croche-code/logs/errors.jsonl");
   return code;
  }catch{console.error("Could not write Croche Code diagnostic log.");}
 }
 if(!quiet)console.error(message);
 return code;
}
