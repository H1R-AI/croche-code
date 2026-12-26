// The Croche packages inside this one executable look for files beside themselves (see build.mjs). These functions put
// the files in a folder and name it as the packages' own address.
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {getRawAsset} from "node:sea";
import {pathToFileURL} from "node:url";
import {tools} from "@h1r-ai/croche";

// The first use of the SDK reads its Core, once per process. So the folder can go at once.
export function loadCore(){
 const folder=mkdtempSync(join(tmpdir(),"croche-core-")); // Mode 0700: only this user can change the file.
 try{
  writeFileSync(join(folder,"core.wasm"),new Uint8Array(getRawAsset("core.wasm")));
  globalThis.CROCHE_SDK_URL=pathToFileURL(join(folder,"sdk.mjs")).href;
  tools.webSearch;
 }finally{rmSync(folder,{recursive:true,force:true});}
}

// The CLI reads its version from ../package.json when it signs in, so `folder` must stay until then.
export function cliFiles(folder){
 mkdirSync(join(folder,"dist"),{recursive:true});
 writeFileSync(join(folder,"package.json"),new Uint8Array(getRawAsset("cli-package.json")));
 globalThis.CROCHE_CLI_URL=pathToFileURL(join(folder,"dist/cli.mjs")).href;
}
