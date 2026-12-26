import {lstatSync,mkdirSync} from "node:fs";
// A folder of ours that only this user can open.
export function directory(path){
 mkdirSync(path,{recursive:true,mode:0o700});
 const s=lstatSync(path);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077))throw Error("Unsafe state directory");
 return path;
}
