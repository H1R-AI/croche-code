import {authenticate} from './login.mjs'
import {resolve} from 'node:path'
import * as sdk from './sign-in.ts'
import {mkdtempSync,readFileSync,statSync,readdirSync,rmSync} from 'node:fs'
import {strict as assert} from 'node:assert'
const directory=mkdtempSync('/tmp/croche-login-'), cloud='https://api.dev.croche.ai'
const account={id:'acct_test',email:'tester@example.test'}
const session={id:'test',account_id:account.id,project_id:'test',project_key:crypto.randomUUID(),expires_at:'2099-01-01T00:00:00Z'}
let offline=false,mints=0,login=0,prompts=0,revokes=0
globalThis.fetch=async (url,options)=>{
 const p=new URL(url).pathname
 if(offline)throw Error('simulated offline')
 if(p==='/oauth/device/code'){
  const params=new URLSearchParams(options.body)
  assert.equal(params.get('scope'),'plan_usage');assert.equal(params.get('client_id'),'croche-code')
  login++;return Response.json({user_code:'EXAM-PLE',device_code:crypto.randomUUID(),verification_uri:'https://studio.dev.croche.ai/activate',interval:0.001,expires_in:60})
 }
 if(p==='/oauth/token')return Response.json({session,access_token:crypto.randomUUID()})
 if(p==='/api/cli/session')return Response.json({session})
 if(p==='/api/studio/account')return Response.json({account,development:{weekly_credits:6000,model_tiers:['efficient']}})
 if(p==='/oauth/revoke'){revokes++;return Response.json({})}
 if(!p.endsWith('/debug-tokens'))throw Error('unexpected request')
 if(options.method==='POST'){mints++;return Response.json({debug_token:{id:'test'},secret:crypto.randomUUID()},{status:201})}
 return Response.json({debug_tokens:[{id:'test'}]})
}
const opts={sdk,directory,cloud,display:()=>{},ask:async()=>{prompts++;return true}}
const saved=()=>JSON.parse(readFileSync(resolve(directory,'credentials.json'),'utf8'))
try{
 const first=await authenticate(opts)
 assert.deepEqual(first.modelTiers,['efficient'])
 const again=await authenticate(opts)
 assert.ok(first.developmentKey===again.developmentKey)
 assert.equal(prompts,1);assert.equal(mints,1)
 for(const f of readdirSync(directory))assert.equal(statSync(directory+'/'+f).mode&511,384)
 await authenticate({...opts,command:'logout'});assert.equal(revokes,1);assert.deepEqual(saved(),{})
 const shown=[]
 await authenticate({...opts,command:'login',display:line=>shown.push(line)});assert.equal(login,2)
 await authenticate({...opts,command:'login',display:line=>shown.push(line)});assert.equal(login,2)
 assert.deepEqual(shown,[
  'Open https://studio.dev.croche.ai/activate and enter EXAM-PLE to sign in to Croche Code.',
  'Signed in to Croche Code as tester@example.test.',
  'Already signed in to Croche Code as tester@example.test.'
 ])
 offline=true
 await authenticate({...opts,command:'logout'});assert.deepEqual(saved(),{})
 console.log('PASS device, first prompt, load, weekly, 0600, revoke, offline deletion')
}finally{rmSync(directory,{recursive:true,force:true})}
