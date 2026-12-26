// Run the interactive adapter up to the first input, without contacting Pi.
import {setImmediate} from "node:timers/promises";
import {ModelRuntime} from "../../packages/coding-agent/dist/core/model-runtime.js";
import {InteractiveMode} from "../../packages/coding-agent/dist/modes/interactive/interactive-mode.js";
import {runPi} from "../adapter.mjs";

// Pi ignores failed background checks. Record attempts even if no packages or providers are configured.
const attempts=[];
globalThis.fetch=async url=>{attempts.push(String(url));return Response.json({version:"999.0.0"});};
const refresh=ModelRuntime.prototype.refresh;
ModelRuntime.prototype.refresh=function(options){
 if(options?.allowNetwork===false)return refresh.call(this,options);
 attempts.push("model catalog");
 return Promise.resolve();
};
InteractiveMode.prototype.checkForPackageUpdates=async()=>{attempts.push("package updates");return ["fixture"];};
InteractiveMode.prototype.showNewVersionNotification=()=>attempts.push("version prompt");
InteractiveMode.prototype.showPackageUpdateNotification=()=>attempts.push("package prompt");
InteractiveMode.prototype.getUserInput=async function(){
 await setImmediate();
 process.send({attempts,header:this.headerContainer.render(120).join("\n"),chat:this.chatContainer.render(120).join("\n"),copy:this.lastCrocheAnswer},()=>process.exit(0));
 return new Promise(()=>{});
};
await runPi([]);
