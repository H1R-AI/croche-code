import {execFile} from "node:child_process";
import {promisify} from "node:util";

const suitable=version=>{
 const [major,minor]=version.replace(/^v/,"").split(".").map(Number);
 return major>22||major===22&&minor>=13;
};

// An app needs both, and some system packages have no npm.
async function check(){
 const run=async name=>{try{return (await promisify(execFile)(name,["--version"],{timeout:10000})).stdout.trim();}catch{}};
 const version=await run("node"),enough=!!version&&suitable(version);
 return {version,enough,ready:enough&&!!await run("npm")};
}

export async function requireNode(){
 const {version,enough,ready}=await check();
 if(ready)return;
 const found=version?"found Node "+version+(enough?" without a working npm":""):"found no Node";
 throw Error("A Croche app on Node needs Node.js 22.13 or newer with npm ("+found+"). App setup stopped before sign-in. "+
  "Do not install it yourself. Tell the user to install Node.js 24 with npm, from https://nodejs.org/en/download or with a tool they use (nvm, fnm, Volta, Homebrew), "+
  "then to open croche-code again from a new terminal in this folder, which continues this conversation.");
}
