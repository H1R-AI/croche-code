export function coderConfig({id,output,target,calls,tools,instructions}){
 return {
  schema:7,
  project:{defaults:{model:id,reasoning:"medium",...(output===undefined?{}:{maxOutputTokens:output}),
   context:{turnTokens:target}},languages:{default:"en",supported:["en"]}},
  agents:{coder:{type:"passive",nativeTools:tools,maxIterations:calls,instructions}}
 };
}

// A fold can finish while Pi is running a tool or waiting for the next prompt.
// Subscribe once for the owner's lifetime. Response turns can replay the same calls.
export async function openOwner(Croche,options,run,observe){
 const app=await Croche.open(options);
 let agent,subscription,prompt,page;
 async function close(){
  try{subscription?.close();}
  finally{try{await agent?.close();}finally{await app.close();}}
 }
 try{
  agent=await app.agent("coder");
  subscription=agent.subscribe({initialMessages:0,onEvent:event=>{
   if(event.type==="page"){page=event;return;}
   if(event.type!=="turn")return observe(event);
   run.credits+=event.cost??0;
   if(event.purpose!=="summary")prompt=event.usage?.prompt;
   observe(event,{prompt,credits:run.credits});
  }});
  return {
   models:()=>agent.models(),
   pendingToolCalls:()=>agent.pendingToolCalls(),
   respond:request=>agent.respond(request),
   cancel:()=>agent.cancel(),
   // The newest rows of the conversation. The page arrives before the call returns.
   earlier:async limit=>{await subscription.history({limit});return {rows:page.messages,all:page.reachedFloor};},
   close
  };
 }catch(error){
  await close();
  throw error;
 }
}
