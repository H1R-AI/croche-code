// Send the launcher's own requests (sign-in, account, skills) through the standard proxy variables, as the SDK and the
// CLI do. Node's `fetch` ignores them, and behind a company or cloud proxy there is no
// other way out. This computer is never behind the proxy. Without a proxy variable nothing is loaded or changed.
// Not Node's own setGlobalProxyFromEnv: in Node 26.3.1 it reconnects without end when the proxy closes the connection
// without an answer.
// Answers whether a proxy is in use, for the message when Cloud cannot be reached.
export async function useEnvProxy(env=process.env,warn=console.error){
 const given=name=>env[name.toLowerCase()]||env[name];
 if(!given("HTTP_PROXY")&&!given("HTTPS_PROXY"))return;
 const {EnvHttpProxyAgent,ProxyAgent,setGlobalDispatcher}=await import("undici");
 // Each address counts by itself, and undici decides if it can use it: a check of our own could disagree with it.
 const read=name=>{
  const proxy=given(name);
  try{
   if(proxy&&["http:","https:"].includes(new URL(proxy).protocol)&&new ProxyAgent(proxy))return proxy;
  }catch{}
  // The value is not repeated: a proxy address can hold a password.
  if(proxy)warn(name+" is not a proxy address like http://host:port, so sign-in does not use it.");
  return ""; // Not undefined: undici would read the variable again.
 };
 const httpProxy=read("HTTP_PROXY"),httpsProxy=read("HTTPS_PROXY");
 if(!httpProxy&&!httpsProxy)return;
 setGlobalDispatcher(new EnvHttpProxyAgent({httpProxy,httpsProxy,
  noProxy:(env.no_proxy||env.NO_PROXY||"")+",localhost,127.0.0.1,::1"}));
 return true;
}
