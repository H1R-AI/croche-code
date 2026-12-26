// A made-up SDK for a DEV build. Fail the launcher even if a caller catches an unexpected request.
import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";

function unexpected(){
 process.exit(90);
}
if(!["login","logout"].includes(process.argv[2]))globalThis.fetch=unexpected;
export const Croche=unexpected,LocalStateStore=unexpected,LocalBlobStore=unexpected;
// Like the real SDK: the first use reads the Core beside the module.
export const tools={get webSearch(){return fs.readFileSync(new URL("./core.wasm",import.meta.url));}};

// The launcher must not read a project key file.
const read=fs.readFileSync;
fs.readFileSync=function(path,...args){
 if(String(path).endsWith(".key"))unexpected();
 return read(path,...args);
};
syncBuiltinESMExports();
