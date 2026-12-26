// The user's settings.json, as Pi reads and writes it, but only the keys below. The others can start programs (`packages`
// runs npm at the start), change what Croche decides (model, summaries, retries) or have no effect here. Pi reads the file
// again on a reload, so the filter is here, where the file is read, and not in the values at the start.
import {FileSettingsStorage,SettingsManager} from "../packages/coding-agent/dist/core/settings-manager.js";

const ALLOWED={
 theme:true,externalEditor:true,quietStartup:true,enableSkillCommands:true,
 editorPaddingX:true,outputPad:true,autocompleteMaxVisible:true,showHardwareCursor:true,
 tuiMode:true,fullscreenExitOutput:true,fullscreenScrollbar:true,fullscreenCopyOnSelect:true,fullscreenWheelScrollLines:true,
 terminal:{showImages:true,imageWidthCells:true,clearOnShrink:true,showTerminalProgress:true,hyperlinks:true,images:true,trueColor:true},
 images:{autoResize:true,blockImages:true},
 markdown:{codeBlockIndent:true,mermaid:true},
};
// Never in the file. Core summarizes and retries: Pi would do both again, and the user would pay twice.
const FIXED={compaction:{enabled:false},retry:{enabled:false},
 // These two are for our Pi. A Pi that the user has must not get them.
 shellCommandPrefix:"unset PI_PACKAGE_DIR PI_CODING_AGENT_DIR"};

const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
function pick(from,keys=ALLOWED){
 return Object.fromEntries(Object.entries(keys).flatMap(([key,inner])=>{
  if(!Object.hasOwn(from,key))return [];
  if(inner===true)return [[key,from[key]]];
  return object(from[key])?[[key,pick(from[key],inner)]]:[];
 }));
}
// The user's file with only what Pi changed in the allowed keys.
function merge(file,now,keys=ALLOWED){
 const merged={...file},before=pick(file,keys);
 for(const [key,inner] of Object.entries(keys)){
  if(Object.hasOwn(now,key))merged[key]=inner===true?now[key]:merge(before[key]?file[key]:{},now[key],inner);
  else if(Object.hasOwn(before,key))delete merged[key];
 }
 return merged;
}

class Storage{
 constructor(file){this.file=file;}
 withLock(scope,use){
  // A folder's .pi/settings.json stays unread, and Pi cannot write one.
  if(scope!=="global"){use(undefined);return;}
  let read=false;
  try{
   this.file.withLock("global",text=>{
    const file=text?.trim()?JSON.parse(text.replace(/^\uFEFF/,"")):{};
    if(!object(file))throw Error("not an object");
    read=true;
    const next=use(JSON.stringify({...pick(file),...FIXED}));
    return next===undefined?undefined:JSON.stringify(merge(file,pick(JSON.parse(next))),null,2)+"\n";
   });
  }catch(error){
   if(read)throw error;
   // Without our own values Pi would summarize and retry. So a file that nobody can read changes nothing else, and stays as it is.
   this.unread=true;
   if(use(JSON.stringify(FIXED))!==undefined)throw error;
  }
 }
}

export function userSettings(cwd,agentDir){
 const storage=new Storage(new FileSettingsStorage(cwd,agentDir));
 // Pi asks before it uses a folder's own .pi files. We cannot ask yet, so they stay unused.
 const settingsManager=SettingsManager.fromStorage(storage,{projectTrusted:false});
 return {settingsManager,problem:storage.unread?"Your settings are not used and changes are not saved, because ~/.croche-code/pi/settings.json cannot be read. Correct the file, then restart Croche Code.":""};
}
