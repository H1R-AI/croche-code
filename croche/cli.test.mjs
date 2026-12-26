import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readdirSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {parseCommand,versionLine,printAnswer,USAGE} from "./cli.mjs";
import {recordFailure,SHOWN_EXIT} from "./boundary.mjs";

test("help never starts a sign-in, and login and logout take no options",()=>{
 for(const args of [["--help"],["-h"],["login","--help"],["login","-h"],["logout","--help"],["--help","login"]])
  assert.deepEqual(parseCommand(args),{kind:"help"},args.join(" "));
 for(const args of [["login","--device"],["login","--help","x"],["logout","now"],["--version","x"]])
  assert.deepEqual(parseCommand(args),{kind:"usage_error"},args.join(" "));
 assert.deepEqual(parseCommand(["login"]),{kind:"login"});
 assert.deepEqual(parseCommand(["logout"]),{kind:"logout"});
 assert.deepEqual(parseCommand(["--version"]),{kind:"version"});
 for(const args of [["--probe","/etc/passwd"],["--tools","read","--bad"],["-t","--help"]])
  assert.equal(parseCommand(args).kind,"usage_error");
 assert.deepEqual(parseCommand(["--","--bad"]),{kind:"run",prompt:["--bad"]});
 assert.match(parseCommand(["/compact","instructions"]).message,/automatically/);
 assert.equal(parseCommand(["-t","read","/clone"]).kind,"notice");
 for(const command of ["/skill:own","/hi"])assert.match(parseCommand([command,"you"]).message,/^Use slash commands in interactive/);
 assert.deepEqual(parseCommand(["--","/new"]),{kind:"run",prompt:["/new"]});
 assert.match(USAGE,/Croche Code · Built on Pi/);
 for(const args of [[],["fix","the","test"]])assert.deepEqual(parseCommand(args),{kind:"run"});
 assert.match(USAGE,/croche-code login/);
 assert.match(USAGE,/^Releases: https:\/\/github\.com\/H1R-AI\/croche-code\/releases$/m);
 // Help and messages send users only to the public repositories: this one, and H1R-AI/croche for the SDK and the skills.
 const own=readdirSync("croche").filter(name=>name.endsWith(".mjs")&&!name.endsWith(".test.mjs")).map(name=>"croche/"+name);
 for(const file of [...own,"packages/coding-agent/dist/modes/interactive/interactive-mode.js"])
  assert.doesNotMatch(readFileSync(file,"utf8"),/github\.com\/H1R-AI\/(?!croche(?:-code)?[\/"`'])/,file);
});

test("leading tool flags leave the prompt alone and reject invalid selections before sign-in",()=>{
 assert.deepEqual(parseCommand(["--tools","+grep"]),{kind:"run",tools:["+grep"],prompt:[]});
 assert.deepEqual(parseCommand(["-t","read, ls","explain","--tools"]),{kind:"run",tools:["read","ls"],prompt:["explain","--tools"]});
 for(const args of [["--tools"],["-t","read,+grep"],["--model"],["--model","-p","hi"],["--thinking","hard","hi"]])assert.equal(parseCommand(args).kind,"usage_error",args.join(" "));
 const all={kind:"run",print:true,model:"flash",thinking:"high"};
 for(const args of [["-p","fix it","--model","flash","--thinking","high"],["--model","flash","--thinking","high","--print","fix it"]])
  assert.deepEqual(parseCommand(args),{...all,prompt:["fix it"]});
 // With -p, options can stand between and after unquoted words, and a wrong one is never prompt text.
 assert.deepEqual(parseCommand(["-p","fix","--model","flash","it","--thinking","high"]),{...all,prompt:["fix","it"]});
 for(const wrong of [["--thinking","hard"],["--model"],["--unknown"]])assert.equal(parseCommand(["-p","fix","it",...wrong]).kind,"usage_error",wrong[0]);
 assert.deepEqual(parseCommand(["-p","fix","--","the","--model"]),{kind:"run",print:true,prompt:["fix","the","--model"]});
 assert.deepEqual(parseCommand(["fix","the","-p","--model"]),{kind:"run"});
 assert.deepEqual(parseCommand(["-p"]),{kind:"run",print:true,prompt:[]});
 assert.equal(parseCommand(["-p","/new"]).kind,"notice");
 assert.deepEqual(parseCommand(["-p","--","/new"]),{kind:"run",print:true,prompt:["/new"]});
});

test("session options compose with tool selection and reject conflicting launch modes",()=>{
 for(const flag of ["-c","--continue"])
  assert.deepEqual(parseCommand([flag,"-t","read","hello"]),{kind:"run",mode:"continue",tools:["read"],prompt:["hello"]});
 for(const flag of ["-r","--resume"])
  assert.deepEqual(parseCommand(["--tools","read",flag]),{kind:"run",mode:"resume",tools:["read"],prompt:[]});
 for(const args of [["-r","-c"],["-r","path"],["-r","-p"],["--continue","--unknown"]])assert.equal(parseCommand(args).kind,"usage_error");
});

test("the version line names the build, its SDK and its Cloud",()=>{
 assert.equal(versionLine({version:"1.2.3",commit:"0123456789ab",sdk:"207760438",cloud:"https://api.dev.croche.ai"}),
  "Croche Code 1.2.3 beta DEV · Built on Pi (build 0123456789ab, Croche SDK 207760438; api.dev.croche.ai)");
 assert.match(versionLine({version:"1.2.3",commit:"0123456789ab+dirty",sdk:"unnamed",cloud:"https://api.croche.ai"}),/^Croche Code 1\.2\.3 beta · .*\+dirty, .*unnamed; api\.croche\.ai\)$/);
});

test("a failure the child shows is recorded once and never printed by the parent",t=>{
 const logs=mkdtempSync("/tmp/croche-log-");
 t.after(()=>rmSync(logs,{recursive:true,force:true}));
 const display=t.mock.method(console,"error",()=>{});
 const error={code:"development_allowance_exhausted",message:"This account has no active plan, so it has no development allowance. See plans in Studio."};
 assert.equal(recordFailure(logs,"respond",error,{quiet:true}),"development_allowance_exhausted");
 assert.equal(recordFailure(null,"respond",error,{quiet:true}),"development_allowance_exhausted");
 assert.equal(display.mock.calls.length,0);
 const lines=readFileSync(join(logs,"errors.jsonl"),"utf8").trim().split("\n");
 assert.equal(lines.length,1);
 assert.equal(JSON.parse(lines[0]).message,error.message);
 // Without quiet it still prints: an open failure has no child to show it.
 recordFailure(logs,"open",error);
 assert.equal(display.mock.calls.at(-1).arguments[0],error.message);
});

// main.mjs and the child adapter run only inside the SEA, so pin the wiring the field run found broken.
test("the launcher records a shown answer failure quietly and exits 1 without a second line",()=>{
 const main=readFileSync(new URL("./main.mjs",import.meta.url),"utf8");
 const adapter=readFileSync(new URL("./adapter.mjs",import.meta.url),"utf8");
 assert.equal(SHOWN_EXIT,3);
 assert.match(main,/recordFailure\(logs,op,e,\{quiet:op==="respond"\|\|/);
 assert.match(main,/if\(process\.exitCode===SHOWN_EXIT\)process\.exitCode=1;\n\s*else if\(process\.exitCode\)recordFailure/);
 assert.match(adapter,/const shown=printAnswer\(\{body:text\(e\.message\),reason:e\.message\.errorMessage\}\);\n\s*if\(shown\)process\.exitCode=shown;/);
 // Help and version are decided before ~/.croche-code is made or a session is read.
 const decided=main.indexOf("const parsed=parseCommand(args);");
 assert.ok(decided>0&&decided<main.indexOf("directory(join(home,\".croche-code\"))")&&decided<main.indexOf("authenticate("));
});

test("one-prompt mode prints a refusal reason exactly once, whether or not text streamed first",()=>{
 const run=message=>{const lines=[];return {code:printAnswer(message,line=>lines.push(line)),lines};};
 const reason="This week's development allowance is used up. It resets on Monday (UTC), unless the plan’s total cap is reached.";
 // The final error message keeps the deltas that streamed before the parent refused.
 assert.deepEqual(run({body:"Partial answer",reason}),{code:SHOWN_EXIT,lines:["Partial answer",reason]});
 // No text first: the reason alone, once.
 assert.deepEqual(run({body:"",reason}),{code:SHOWN_EXIT,lines:[reason]});
 // An answer: printed once, success.
 assert.deepEqual(run({body:"ready",reason:undefined}),{code:0,lines:["ready"]});
 // Nothing at all keeps the old empty line.
 assert.deepEqual(run({body:"",reason:undefined}),{code:0,lines:[""]});
});
