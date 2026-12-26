import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {CrocheSessionSelector} from "../packages/coding-agent/dist/modes/interactive/components/croche-session-selector.js";
import {initTheme} from "../packages/coding-agent/dist/modes/interactive/theme/theme.js";
import {InteractiveMode} from "../packages/coding-agent/dist/modes/interactive/interactive-mode.js";
import {callsLoaded,crocheCommands,crocheSession} from "../packages/coding-agent/dist/modes/interactive/croche.js";

function editorHarness(){
 const keys=new Map(),notices=[];
 const editor={onAction:(key,action)=>keys.set(key,action),getText:()=>editor.text,setText:text=>{editor.text=text;}};
 const session={promptTemplates:[],resourceLoader:{getSkills:()=>({skills:[{name:"own"}]})},settingsManager:{getDoubleEscapeAction:()=>"tree"},prompt:()=>assert.fail("unexpected model call")};
 const mode=Object.assign(Object.create(InteractiveMode.prototype),{
  runtimeHost:{session},options:{croche:{dev:false}},ui:{},defaultEditor:editor,editor,
  showStatus:text=>notices.push(text),pendingUserInputs:[],pendingTools:new Map()
 });
 mode.setupKeyHandlers();
 mode.setupEditorSubmitHandler();
 return {keys,notices,editor,session,mode};
}

test("unavailable slash commands stay local on submit, follow-up and double Escape",async()=>{
 const {keys,notices,editor,session,mode}=editorHarness();
 // A template with the name of any command in Pi's dispatcher, listed or not, opens nothing.
 const source=readFileSync(new URL("../packages/coding-agent/src/modes/interactive/interactive-mode.ts",import.meta.url),"utf8");
 const builtin=[...new Set([...source.matchAll(/text === "\/([\w-]+)"/g)].map(match=>match[1]))];
 assert.ok(builtin.includes("export")&&builtin.includes("debug"));
 session.promptTemplates=[...builtin,"hi"].map(name=>({name}));
 for(const name of builtin.filter(name=>!crocheCommands.some(command=>command.name===name)))assert.ok(!callsLoaded("/"+name,session),name);
 for(const [command,reason] of [
  ["/compact remember this",/automatically.*No manual summary/],
  ["/login provider",/croche-code login/],["/logout",/croche-code logout/],
  ["/clone",/Branching/],["/fork 1",/Branching/],["/tree",/Branching/],
  ...["/settings now","/import file","/mcp","/reload","/share","/export","/trust now","/bug","/unknown","/quit now","/model\tx","/skill:other"].map(c=>[c,/unavailable/])
 ]){
  session.isStreaming=false;
  await editor.onSubmit(command);
  assert.match(notices.pop(),reason);
  session.isStreaming=true;
  editor.setText(command);
  await keys.get("app.message.followUp")();
  assert.match(notices.pop(),reason);
 }
 session.isStreaming=false;
 for(const action of ["app.session.tree","app.session.fork"]){
  await keys.get(action)();
  assert.match(notices.pop(),/Branching/);
 }
 editor.onEscape();
 editor.onEscape();
 assert.match(notices.pop(),/Branching/);
 assert.deepEqual(mode.pendingUserInputs,[]);
 mode.flushPendingBashComponents=()=>{};
 for(const command of ["/hi","/hi\tyou","/skill:own","/skill:own\nmore"])await editor.onSubmit(command);
 assert.deepEqual(mode.pendingUserInputs.splice(0),["/hi","/hi\tyou","/skill:own","/skill:own\nmore"]);
 // While a reply runs, Enter interrupts it with a template or skill, and Alt+Enter waits for its end, as for any text.
 const sent=[];
 Object.assign(session,{isStreaming:true,prompt:async(text,{streamingBehavior})=>sent.push([text,streamingBehavior])});
 mode.updatePendingMessagesDisplay=mode.ui.requestRender=()=>{};
 for(const command of ["/hi","/skill:own more"]){
  await editor.onSubmit(command);
  editor.setText(command);
  await keys.get("app.message.followUp")();
 }
 assert.deepEqual(sent,["/hi","/skill:own more"].flatMap(text=>[[text,"steer"],[text,"followUp"]]));
 assert.deepEqual(crocheCommands.map(c=>c.name).sort(),["copy","hotkeys","model","name","new","quit","resume","session","settings","thinking","trust","usage"]);
});

test("switching is idle-only on both slash and shortcut paths",async()=>{
 const {keys,notices,session,mode,editor}=editorHarness();
 mode.showWarning=mode.showStatus;
 mode.showError=mode.showStatus;
 const switched=[];
 mode.options.croche.switchSession=async id=>switched.push(id);
 mode.shutdown=async()=>notices.push("closed");
 for(const busy of [{isStreaming:true},{isBashRunning:true},{pendingMessageCount:1}]){
  Object.assign(session,busy);
  await keys.get("app.session.new")();
  assert.match(notices.pop(),/Wait/);
  await editor.onSubmit("/resume");
  assert.match(notices.pop(),/Wait/);
  delete session[Object.keys(busy)[0]];
 }
 mode.pendingTools.set("call",{});
 await editor.onSubmit("/new");
 assert.match(notices.pop(),/Wait/);
 mode.pendingTools.clear();
 assert.deepEqual(switched,[]);
 await editor.onSubmit("/new");
 assert.deepEqual(switched,[null]);
 assert.equal(notices.pop(),"closed");
});

test("folder picker filters by name, UTC date and short ID and cancels without a selection",()=>{
 initTheme("dark");
 const rows=[{id:"abcdef012345",name:"Storage",used:Date.UTC(2026,10,8)},{id:"123456789abc",name:"Other",used:Date.UTC(2025,1,3)}];
 for(const query of ["storage","2026-11-08","abcdef01",""]){
  const picked=[];
  const selector=new CrocheSessionSelector(rows,undefined,id=>picked.push(id));
  for(const char of query)selector.handleInput(char);
  if(query)selector.handleInput("\r");
  else selector.handleInput("\x1b");
  assert.deepEqual(picked,[query?rows[0].id:undefined]);
 }
});

test("Croche session reports measured usage and the default profile",()=>{
 const session={sessionManager:{getSessionName:()=>"Storage",getCwd:()=>"/work"},thinkingLevel:"minimal",model:{id:"test",contextWindow:8192}};
 assert.match(crocheSession(session,{}),/Last prompt: unavailable.*8192/);
 assert.match(crocheSession(session,{}),/Credits this run: 0\.00$/);
 session.crocheUsage={prompt:42,credits:0,unknown:true};
 assert.match(crocheSession(session,{}),/Credits this run: 0\.00$/);
 session.crocheUsage={prompt:42,credits:2.1,unknown:true};
 assert.match(crocheSession(session,{}),/Thinking: Provider default\nLast prompt: 42.*\nAutomatic folding · Credits this run: 2\.10$/);
 session.thinkingLevel="medium";
 assert.match(crocheSession(session,{}),/Thinking: medium\n/);
});

test("/usage is local and reports unavailable plan usage",async()=>{
 const {mode,editor,notices}=editorHarness();
 mode.options.croche.usage=async()=>"Weekly plan: 12% used · Resets 2026-12-28 00:00 UTC";
 await editor.onSubmit("/usage");
 assert.deepEqual(notices,["Weekly plan: 12% used · Resets 2026-12-28 00:00 UTC"]);
 mode.options.croche.usage=async()=>undefined;
 await editor.onSubmit("/usage");
 assert.deepEqual(notices.slice(1),["Plan usage isn't available yet."]);
});
