// The messages of a reopened conversation, from the rows that Core keeps, in the form that Pi draws. They are only for the
// screen: Core has its own copy, and the model gets nothing from here.
import {shownReason} from "./boundary.mjs";

export const EARLIER_ROWS=100;

export function earlierMessages(rows,model){
 const messages=[];
 let failure;
 const say=(row,content,stopReason="stop",errorMessage)=>messages.push({role:"assistant",content,stopReason,errorMessage,
  provider:"croche",api:model.api,model:model.id,timestamp:Date.parse(row.at),
  usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{...model.cost,total:0}}});
 const flush=()=>{if(failure)say(failure,[],"error",shownReason(failure.error)??failure.error.code);failure=undefined;};
 for(const row of rows){
  if(row.type==="input"&&row.kind==="user"){
   flush();
   messages.push({role:"user",content:row.text??"",timestamp:Date.parse(row.at)});
   // Its tools and text come after it, and the reason of the failure after them.
   if(row.error)failure=row;
  }else if(row.type==="message.end"&&row.text)say(row,[{type:"text",text:row.text}]);
  else if(row.type==="tool"){
   say(row,[{type:"toolCall",id:row.id,name:row.tool,arguments:row.args??{}}],"toolUse");
   messages.push({role:"toolResult",toolCallId:row.id,toolName:row.tool,isError:row.status!=="completed",timestamp:Date.parse(row.at),
    content:[{type:"text",text:row.delivered?.text??"No result"}]});
  }
 }
 flush();
 return messages;
}
