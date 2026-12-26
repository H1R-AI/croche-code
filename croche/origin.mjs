// Core backs its default Cloud URL with this NUL-delimited marker. Every compiled copy must agree.
const prefix="\0CROCHE_DEFAULT_CLOUD_URL=";
export const DEV_CLOUD="https://api.dev.croche.ai";

export function checkOrigin(wasm,cloud,source){
 const marker=Buffer.from(prefix+cloud+"\0");
 let offset=wasm.indexOf(prefix);
 if(offset<0)throw Error("Missing Core Cloud origin in "+source);
 while(offset>=0){
  if(!wasm.subarray(offset,offset+marker.length).equals(marker))throw Error("CROCHE_DEFAULT_CLOUD_URL differs from Core in "+source);
  offset=wasm.indexOf(prefix,offset+prefix.length);
 }
}
