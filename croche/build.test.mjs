import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";

const prod="https://api.croche.ai",dev="https://api.dev.croche.ai";
const marker=origin=>"\0CROCHE_DEFAULT_CLOUD_URL="+origin+"\0";
// The made-up package has no code. A build that accepts it finds the npm SDK instead, and stops.
const accepted=/Code from outside .*dev-sdk\/node_modules\/@h1r-ai\/croche: node_modules\/@h1r-ai\/croche\//;

function builder(t){
 const folder=mkdtempSync("/tmp/croche-build-"),tarball=join(folder,"sdk.tgz");
 // SEA_ARCH names the output folder: a real build in dist stays as it is.
 const arch="test-"+process.pid;
 t.after(()=>{for(const path of [folder,`dist/linux-${arch}`,`dist/darwin-${arch}`])rmSync(path,{recursive:true,force:true});});
 mkdirSync(join(folder,"package/dist"),{recursive:true});
 return ({cloud=dev,name="@h1r-ai/croche",core,env={}})=>{
  if(core!==undefined){
   writeFileSync(join(folder,"package/package.json"),JSON.stringify({name,version:"1.2.3"}));
   writeFileSync(join(folder,"package/dist/core.wasm"),core);
   execFileSync("tar",["-czf",tarball,"-C",folder,"package"]);
  }
  const {CROCHE_SDK_TARBALL,RCODESIGN,...own}=process.env;
  const result=spawnSync(process.execPath,["croche/build.mjs"],{encoding:"utf8",
   env:{...own,SEA_ARCH:arch,CROCHE_DEFAULT_CLOUD_URL:cloud,...core===undefined?{}:{CROCHE_SDK_TARBALL:tarball},...env}});
  assert.equal(result.status,1);
  return result.stderr;
 };
}

test("a build takes only a known Cloud, and for DEV only the Croche SDK that calls DEV",t=>{
 const build=builder(t);
 for(const [options,error] of [
  [{cloud:dev+"/"},/Unsupported CROCHE_DEFAULT_CLOUD_URL/],
  [{},/A DEV build needs CROCHE_SDK_TARBALL/],
  [{cloud:prod,core:marker(prod)},/for DEV builds only/],
  [{core:marker(prod)},/differs from Core in CROCHE_SDK_TARBALL/],
  [{core:marker(dev)+marker(prod)},/differs from Core in CROCHE_SDK_TARBALL/],
  [{core:""},/Missing Core Cloud origin in CROCHE_SDK_TARBALL/],
  [{name:"@h1r-ai/croche-cli",core:marker(dev)},/not the Croche SDK/],
  [{core:marker(dev)},accepted],
 ])assert.match(build(options),error);
});

test("a macOS build on Linux stops without a signing tool",{skip:process.platform==="darwin"},t=>{
 const build=builder(t),run=env=>build({core:marker(dev),env:{SEA_PLATFORM:"darwin",...env}});
 assert.match(run({}),/Set RCODESIGN to sign the macOS executable/);
 assert.match(run({RCODESIGN:"/bin/true"}),accepted);
});
