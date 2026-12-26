// Loaded only by the binary test. Expire immediately after displaying the synthetic code.
const {host}=require("./offline.cjs").check;
globalThis.fetch=async (url,options)=>{
 if(url!==`https://api.${host}/oauth/device/code`||options.method!=="POST"||
    options.body.get("client_id")!=="croche-code"||options.body.get("scope")!=="plan_usage")process.exit(90);
 return Response.json({user_code:"TEST-ONLY",verification_uri:`https://studio.${host}/activate`,expires_in:0});
};
