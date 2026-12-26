import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {chmodSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";
import {appSetupTool} from "./app-setup.mjs";

function temporary(t){
 const base=realpathSync(mkdtempSync("/tmp/croche-node-"));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 return base;
}
const script=(path,text)=>{writeFileSync(path,"#!/bin/sh\n"+text+"\n");chmodSync(path,0o755);};
// PATH differs per case, so each runs in a fresh process.
const module=new URL("./node.mjs",import.meta.url).href;
const message=async PATH=>(await promisify(execFile)(process.execPath,["--input-type=module","-e",
 "import {requireNode} from "+JSON.stringify(module)+";await requireNode().then(()=>console.log('ok'),e=>console.log(e.message))"],{env:{PATH}})).stdout.trim();

test("says what was found and what to install",async t=>{
 const base=temporary(t),dir=name=>{const path=join(base,name);mkdirSync(path);return path;};
 const none=dir("none"),old=dir("old"),bare=dir("bare"),good=dir("good");
 script(join(old,"node"),"echo v20.1.0");
 for(const path of [bare,good])script(join(path,"node"),"echo v22.13.0");
 script(join(good,"npm"),"echo 10.0.0");
 assert.equal(await message(good),"ok");
 for(const [path,found] of [[none,"found no Node"],[old,"found Node v20.1.0"],[bare,"found Node v22.13.0 without a working npm"]]){
  const text=await message(path);
  assert.ok(text.includes("("+found+")"),text);
  assert.match(text,/22\.13 or newer.*stopped before sign-in.*nodejs\.org\/en\/download.*open croche-code again from a new terminal/);
 }
});

test("setup without Node stops before sign-in, except for a native app",async t=>{
 const base=temporary(t),cwd=process.cwd(),path=process.env.PATH,calls=[];
 const setup=(args,options={})=>appSetupTool(async op=>{calls.push(op);return {projectKey:"pk",developmentKey:"dk"};},true,options).tool.execute("app",args,undefined,()=>{});
 process.chdir(base);
 process.env.PATH=join(base,"empty");
 try{
  for(const args of [{},{platform:"node"},{platform:"react-native"}])await assert.rejects(setup(args),/found no Node/);
  // The DEV SDK is a Node package.
  await assert.rejects(setup({platform:"swift"},{sdk:join(base,"sdk.tgz")}),/found no Node/);
  assert.deepEqual([calls,readdirSync(".")],[[],[]]);
  for(const platform of ["swift","kotlin"])await setup({platform});
  assert.deepEqual(calls,["setup","setup"]);
 }finally{process.env.PATH=path;process.chdir(cwd);}
});
