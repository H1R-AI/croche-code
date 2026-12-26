import assert from "node:assert/strict";
import { mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { folderTrust } from "./trust.mjs";

// Its own file, because check-binary-open.py cannot show a home folder behind a link or a folder of somebody else.
test("the question names what a folder brings, never the user's own skills, and only a saved yes counts later",async t=>{
 const base=realpathSync(mkdtempSync(join(tmpdir(),"croche-\u202etrust-"))),before=process.env.HOME;
 t.after(()=>{process.env.HOME=before;rmSync(base,{recursive:true,force:true});});
 const home=join(base,"ho\u202eme"),baseShown=base.replace("\u202e","?"),homeShown=join(baseShown,"ho?me"),agentDir=join(home,".croche-code/pi"),cwd=join(home,"wo\u202erk\u001b[2J"),store=join(agentDir,"trust.json");
 for(const dir of [join(home,".agents/skills"),cwd,agentDir])mkdirSync(dir,{recursive:true});
 symlinkSync(home,join(base,"link"));
 process.env.HOME=join(base,"link");
 const never=()=>assert.fail("asked");
 for(const name of ["settings.json","mcp.json"]){mkdirSync(join(cwd,".pi"),{recursive:true});writeFileSync(join(cwd,".pi",name),"{}");}
 for(const name of ["extensions","themes"])mkdirSync(join(cwd,".pi",name));
 const nothing=await folderTrust(cwd,agentDir,never);
 assert.deepEqual([nothing.trusted,nothing.notice,nothing.skills],[false,undefined,[]]);
 assert.match(nothing.question().title,/no \.pi or \.agents\/skills files now/);

 // Anyone can put a skill in a folder above, and Pi would find it.
 const above=join(base,".agents/skills/made");
 mkdirSync(above,{recursive:true});
 writeFileSync(join(above,"SKILL.md"),"---\nname: made\ndescription: made\n---\n");
 writeFileSync(join(cwd,".pi/SYSTEM.md"),"made");
 let asked;
 const answer=choice=>(title,options)=>{asked={title,options};return options[choice];};
 const closed=await folderTrust(cwd,agentDir,answer(-1));
 assert.equal(asked.title,`Trust this folder?\n${homeShown}/wo?rk?[2J\n\nIts files can then give the agent instructions: .pi/SYSTEM.md, ${baseShown}/.agents/skills.\n\nThe agent runs commands without asking. Only trust folders whose content you know.`);
 assert.deepEqual(asked.options,["Trust",`Trust parent folder (${homeShown})`,"Do not trust"]);
 assert.deepEqual([closed.trusted,closed.systemPrompt,closed.skills],[false,undefined,[]]);
 assert.match(closed.notice,/not trusted.*\/trust/);
 assert.match((await folderTrust(cwd,agentDir)).notice,/not trusted.*terminal/);

 assert.equal((await folderTrust(cwd,agentDir,answer(2))).trusted,false);
 const refused=await folderTrust(cwd,agentDir);
 assert.deepEqual([refused.trusted,refused.notice],[false,undefined]);
 assert.match(refused.question().title,/Saved answer: Do not trust \(.*wo\?rk\?\[2J\)$/);
 // The parent's yes replaces the folder's no. /trust saves in the same way.
 refused.question().answer(asked.options[1]);
 for(const start of [undefined,never]){
  const trusted=await folderTrust(cwd,agentDir,start);
  assert.deepEqual([trusted.trusted,trusted.notice,trusted.systemPrompt,trusted.skills],[true,undefined,join(cwd,".pi/SYSTEM.md"),[join(above,"SKILL.md")]]);
 }
 for(const damaged of ['{"/secret":','{"/secret":"yes"}']){
  writeFileSync(store,damaged);
  const {trusted,notice,skills,question}=await folderTrust(cwd,agentDir,never);
  assert.deepEqual([trusted,skills],[false,[]]);
  assert.match(notice,/could not read .*trust\.json/);
  assert.doesNotMatch(notice,/secret/);
  assert.throws(question,/could not read .*trust\.json/);
 }
});
