// The files with which a folder can give the agent instructions, and the user's answer to whether they may.
// Pi's own switch (projectTrusted) stays off, also after a yes: with it, Pi would also look at the folder's extensions,
// themes and settings. We pass on only the files below, and only they lead to the question.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { collectAncestorAgentsSkillDirs,collectAutoPromptEntries,collectAutoSkillEntries } from "../packages/coding-agent/dist/core/package-manager.js";
import { getProjectTrustOptions,ProjectTrustStore } from "../packages/coding-agent/dist/core/trust-manager.js";
import { canonicalizePath,pathsEqual } from "../packages/coding-agent/dist/utils/paths.js";

// A path can hold characters that move the cursor or turn the text around.
export const shown=path=>path.replace(/\p{C}/gu,"?");
const UNUSED="This folder is not trusted, so its .pi and .agents/skills files are not used.";

/** Only looks whether the files exist. */
function find(cwd){
 const at=name=>[join(cwd,".pi",name)].filter(existsSync);
 // Without a git repository, Pi's search passes the home folder. The skills there are the user's own.
 const own=canonicalizePath(join(homedir(),".agents/skills"));
 const shared=collectAncestorAgentsSkillDirs(cwd).filter(dir=>existsSync(dir)&&!pathsEqual(canonicalizePath(dir),own));
 const files={system:at("SYSTEM.md"),append:at("APPEND_SYSTEM.md"),skills:at("skills"),prompts:at("prompts"),shared};
 const here=join(cwd,".agents/skills");
 const names=[...files.system.length?[".pi/SYSTEM.md"]:[],...files.append.length?[".pi/APPEND_SYSTEM.md"]:[],
  ...files.skills.length?[".pi/skills"]:[],...files.prompts.length?[".pi/prompts"]:[],
  ...shared.map(dir=>dir===here?".agents/skills":shown(dir))];
 return {files,names};
}

/** `ask` shows the question at the start. Without it nobody can answer, and only a saved answer counts. */
export async function folderTrust(cwd,agentDir,ask){
 const {files,names}=find(cwd);
 const store=new ProjectTrustStore(agentDir);
 const file=shown(join(agentDir,"trust.json"));
 // Pi's reason can quote the file, so only our own words are shown.
 const use=(action,run)=>{try{return run();}catch{throw Error(`Croche Code could not ${action} ${file}. Repair or delete that file.`);}};
 const saved=()=>use("read",()=>store.getEntry(cwd));
 const question=()=>{
  const entry=saved(),options=getProjectTrustOptions(cwd).map(option=>({...option,label:shown(option.label)}));
  const title=["Trust this folder?\n"+shown(cwd),
   names.length?"Its files can then give the agent instructions: "+names.join(", ")+".":"It has no .pi or .agents/skills files now. Your answer counts for later ones.",
   "The agent runs commands without asking. Only trust folders whose content you know.",
   ...entry?[`Saved answer: ${entry.decision?"Trust":"Do not trust"} (${shown(entry.path)})`]:[]].join("\n\n");
  return {title,options:options.map(({label})=>label),answer:label=>{
   const {trusted,updates}=options.find(option=>option.label===label);
   use("write",()=>store.setMany(updates));
   return trusted;
  }};
 };
 let trusted=false,notice;
 if(names.length)try{
  const entry=saved();
  if(entry)trusted=entry.decision;
  else if(ask){
   const {title,options,answer}=question(),label=await ask(title,options);
   if(label)trusted=answer(label);
  }
  if(!trusted&&ask)notice=UNUSED+" Use /trust to change that.";
  else if(!entry&&!ask)notice=UNUSED+" Start croche-code there in a terminal to decide.";
 }catch(error){notice=UNUSED+" "+error.message;}
 const allowed=trusted?files:{system:[],append:[],skills:[],prompts:[],shared:[]};
 return {trusted,notice,question,systemPrompt:allowed.system[0],appendSystemPrompt:allowed.append.length?allowed.append:undefined,
  skills:[...allowed.skills.flatMap(dir=>collectAutoSkillEntries(dir,"pi")),...allowed.shared.flatMap(dir=>collectAutoSkillEntries(dir,"agents"))],
  prompts:allowed.prompts.flatMap(collectAutoPromptEntries)};
}
