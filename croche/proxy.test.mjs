import {strict as assert} from "node:assert";
import http from "node:http";
import https from "node:https";
import {test} from "node:test";
import {Agent,setGlobalDispatcher} from "undici";
import {useEnvProxy} from "./proxy.mjs";

const listen=(server,host)=>new Promise((done,fail)=>server.once("error",fail).listen(0,host,()=>done(server.address().port)));

test("the standard proxy variables carry every request except those to this computer",async()=>{
 const asked=[];
 for(const name of Object.keys(process.env))if(/^(https?|no)_proxy$/i.test(name))delete process.env[name];
 const proxy=http.createServer((q,r)=>{asked.push(q.url);r.end("proxy");})
  .on("connect",(q,socket)=>{asked.push(q.url);socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");});
 const local=http.createServer((q,r)=>r.end("local"));
 const local6=http.createServer((q,r)=>r.end("local"));
 const address=`http://user:s3cret@127.0.0.1:${await listen(proxy,"127.0.0.1")}`;
 const port=await listen(local,"127.0.0.1"),port6=await listen(local6,"::1");
 const dispatcher=Symbol.for("undici.globalDispatcher.2"),state=()=>[globalThis[dispatcher],http.globalAgent,https.globalAgent];
 const get=url=>fetch(url,{headers:{connection:"close"}}).then(r=>r.text(),()=>"failed");
 async function run(env,url){
  asked.length=0;
  setGlobalDispatcher(new Agent());
  const lines=[];
  // In the real environment, because undici reads it too.
  Object.assign(process.env,env);
  try{
   await useEnvProxy(process.env,line=>lines.push(line));
   return {text:await get(url),asked:[...asked],lines};
  }finally{for(const name of Object.keys(env))delete process.env[name];}
 }
 try{
  await get(`http://127.0.0.1:${port}`);
  for(const name of ["HTTPS_PROXY","https_proxy","HTTP_PROXY"])
   assert.deepEqual(await run({[name]:address},"https://cloud.invalid/"),{text:"failed",asked:["cloud.invalid:443"],lines:[]});
  for(const skip of [{},{NO_PROXY:"other.invalid"}])
   for(const url of [`http://127.0.0.1:${port}`,`http://localhost:${port}`,`http://[::1]:${port6}`])
    assert.deepEqual(await run({HTTP_PROXY:address,HTTPS_PROXY:address,...skip},url),{text:"local",asked:[],lines:[]},url);
  for(const skip of ["cloud.invalid",".invalid","*"," * "])
   assert.deepEqual(await run({HTTPS_PROXY:address,NO_PROXY:skip},"https://cloud.invalid/"),{text:"failed",asked:[],lines:[]},skip);
  // One bad address does not switch off the other.
  for(const bad of ["http://user:s3cret@:bad","socks5://user:s3cret@host.invalid:1","http://%C3:%A9@host.invalid:1"])
   for(const [good,other,url,target] of [["HTTPS_PROXY","HTTP_PROXY","https://cloud.invalid/","cloud.invalid:443"],["HTTP_PROXY","HTTPS_PROXY","http://cloud.invalid/","http://cloud.invalid/"]]){
    const {asked,lines}=await run({[good]:address,[other]:bad},url);
    assert.deepEqual([asked,lines.length],[[target],1],good+" with "+bad);
    assert.ok(lines[0].startsWith(other+" is not a proxy address"));
   }
  setGlobalDispatcher(new Agent());
  const before=state();
  for(const env of [{},{HTTPS_PROXY:""},{NO_PROXY:"cloud.invalid"}])await useEnvProxy(env,assert.fail);
  for(const bad of ["socks5://user:s3cret@host.invalid:1","user:s3cret@host.invalid:1","http://user:s3cret@:bad","http://user:s3cret%zz@host.invalid:1"]){
   const lines=[];
   await useEnvProxy({HTTPS_PROXY:bad},line=>lines.push(line));
   assert.equal(lines.length,1,bad);
   assert.doesNotMatch(lines[0],/s3cret|host\.invalid/);
  }
  state().forEach((value,i)=>assert.equal(value,before[i]));
 }finally{for(const server of [proxy,local,local6]){server.closeAllConnections();server.close();}}
});
