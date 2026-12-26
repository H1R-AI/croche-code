// Loaded only by check-binary-open.py: a signed-in account and the published skills, with no network and no real key.
// Any other request fails as if offline, so what the SDK says about our own configuration is what the user sees.
const {check}=require("./offline.cjs");
const {createHash}=require("node:crypto");
const cloud="https://"+check.host;
const model="deepseek/deepseek-v4.1-flash-1214";
const project="prj_"+"1".repeat(32),expires="2999-01-01T00:00:00.000Z";
const skills=new Map(["croche","croche-cli","croche-config","croche-platforms","croche-troubleshoot"].map(name=>{
 const text=`---\nname: ${name}\ndescription: Offline copy.\n---\n`;
 return [createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex"),{path:`plugins/croche/skills/${name}/SKILL.md`,text}];
}));
globalThis.fetch=async(input,options)=>{
 const url=String(input.url??input);
 if(url.startsWith("https://api.github.com/"))
  return Response.json({sha:"0".repeat(40),truncated:false,tree:[...skills].map(([sha,{path}])=>({path,sha,mode:"100644",type:"blob"}))});
 for(const {path,text} of skills.values())if(url.endsWith("/"+path))return new Response(text);
 if(url==="https://openrouter.ai/api/v1/chat/completions"){
  const {model:asked,tools,messages,reasoning}=JSON.parse(options.body),names=tools.map(tool=>tool.function.name).sort();
  const answer=(content,prompt_tokens=10)=>Response.json({id:"offline",model,usage:{cost:0.001,prompt_tokens,completion_tokens:content.length>>2},
   choices:[{finish_reason:"stop",message:{role:"assistant",content}}]});
  // The agent first makes these tool calls, one in each round, and then answers with their results.
  const results=messages.filter(message=>message.role==="tool").map(message=>message.content),next=check.calls?.[results.length];
  if(next)return Response.json({id:"offline",model,usage:{cost:0.001,prompt_tokens:10,completion_tokens:10},choices:[{finish_reason:"tool_calls",
   message:{role:"assistant",content:null,tool_calls:[{id:"call_"+results.length,type:"function",function:{name:next.name,arguments:JSON.stringify(next.arguments)}}]}}]});
  if(check.calls)return answer(results.join("\n"));
  if(check.refuse)return Response.json({error:{code:400,message:"Offline refusal"}},{status:400});
  if(check.showRequest)return answer(JSON.stringify({model:asked,effort:reasoning?.effort,prompt:messages.at(-1).content}));
  // Long replies with their real size, so Core soon summarizes, and a summary that takes this many seconds.
  const seconds=check.summarySeconds;
  // Which of the check's files reached the model: instructions and skills, then templates and skills that the user called.
  const rules=list=>JSON.stringify(list).match(/offline-rule-\w+/g)??[];
  if(!seconds)return answer(["Offline reply with tools",...names,...rules(messages.filter(message=>message.role==="system")),...rules(messages.at(-1))].join(" "));
  const say=text=>process.stderr.write("Offline check: "+text+"\n");
  if(!messages.at(-1).content.startsWith("[Maintenance.")){
   say([`answered ${messages.length} messages`,...rules(messages.at(-1))].join(" "));
   return answer("The quick brown fox jumps over the lazy dog. ".repeat(1000),options.body.length>>2);
  }
  say("summary started");
  await new Promise(done=>setTimeout(done,seconds*1000));
  return answer("The user said hello.");
 }
 if(url===cloud+"/v1/telemetry/batch"){
  const events=JSON.parse(options.body).payload?.events??[];
  return Response.json({accepted:events.map(e=>e.payload?.operation_id??e.message_id),duplicate:[],rejected:[]});
 }
 switch((options?.method??"GET")+" "+url){
  // App setup signs in with the bundled CLI, which first reads its own version. The answer ends it there.
  case "POST "+cloud+"/oauth/device/code":
   process.stderr.write("Offline check: app sign-in with CLI "+new URLSearchParams(options.body).get("client_version")+"\n");
   return Response.json({error:"access_denied"},{status:400});
  case "GET "+cloud+"/api/cli/session":return Response.json({session:{project_key:check.projectKey,expires_at:expires}});
  case `GET ${cloud}/api/studio/projects/${project}/debug-tokens`:return Response.json({debug_tokens:[{id:"key_1",revoked_at:null}]});
  case "GET "+cloud+"/api/studio/account":return Response.json({account:{},development:{model_tiers:["efficient"]}});
  case "POST "+cloud+"/v1/runtime/challenge":return Response.json({challenge:"a".repeat(64),attestation:"off"});
  case "POST "+cloud+"/v1/runtime/register":return Response.json({runtime_token:"offline-runtime-token".padEnd(64,"_"),project_id:project,user_id:"offline",
   gateway_key:{gateway:"openrouter",base_url:"https://openrouter.ai/api/v1",key_id:"offline",api_key:"offline",purpose:"development",limit:100,models:[model]}},{status:201});
  case "POST "+cloud+"/v1/runtime/sync":return Response.json({protocol_version:1,control_version:1,project_id:project,blocked:null,
   user_allowance:{user_id:"offline",policy_version:1},runtime_policy:{max_operation_credits:1},
   host_budget_control:{enabled:true,currency:"credit",version:1,expires_at:expires,
    limits:{max_user_allowance:100,default_user_allowance:100},window:{type:"daily"}}});
 }
 throw new TypeError("fetch failed");
};
