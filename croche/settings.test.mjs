import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import test from "node:test";
import {userSettings} from "./settings.mjs";
import {crocheSettings} from "../packages/coding-agent/dist/modes/interactive/croche.js";
import {InteractiveMode} from "../packages/coding-agent/dist/modes/interactive/interactive-mode.js";
import {initTheme} from "../packages/coding-agent/dist/modes/interactive/theme/theme.js";

const ours=manager=>assert.deepEqual([manager.getCompactionEnabled(),manager.getRetryEnabled(),manager.getShellCommandPrefix(),manager.getPackages(),manager.getNpmCommand()],
 [false,false,"unset PI_PACKAGE_DIR PI_CODING_AGENT_DIR",[],undefined]);

test("each row of /settings is saved, and nothing else in the user's file changes",async t=>{
 const home=mkdtempSync("/tmp/croche-settings-"),path=home+"/settings.json";
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const read=()=>JSON.parse(readFileSync(path,"utf8"));
 // What Croche Code does not use: programs, network, what Croche decides, unknown keys, also inside an allowed group.
 const kept={packages:["npm:made-up"],npmCommand:["made-up"],extensions:["made-up.ts"],shellPath:"/made-up",shellCommandPrefix:"made-up",httpProxy:"http://made-up.invalid",
  compaction:{enabled:true,reserveTokens:1},retry:{enabled:true},defaultModel:"made-up",steeringMode:"all",followUpMode:"all",defaultProjectTrust:"always",unknown:{a:1},markdown:"made-up"};
 writeFileSync(path,"\uFEFF"+JSON.stringify({...kept,terminal:{unknown:1,showImages:true}}));
 mkdirSync(home+"/.pi");
 writeFileSync(home+"/.pi/settings.json",JSON.stringify({theme:"folder",packages:["npm:made-up"]}));
 const {settingsManager,problem}=userSettings(home,home);
 assert.equal(problem,"");
 ours(settingsManager);
 assert.equal(settingsManager.getSteeringMode(),"one-at-a-time");
 // Also in a folder that Pi trusts.
 settingsManager.setProjectTrusted(true);
 assert.deepEqual(settingsManager.getProjectSettings(),{});
 settingsManager.setProjectTrusted(false);

 // The real rows and their real actions. Everything on the screen that they would also change is a stand-in.
 initTheme("dark");
 const any=new Proxy(function(){},{get:(_,key)=>key===Symbol.toPrimitive?()=>"":key===Symbol.iterator?[][Symbol.iterator].bind([]):any,apply:()=>any,set:()=>true});
 let screen;
 const mode=Object.assign(Object.create(InteractiveMode.prototype),{runtimeHost:{session:{settingsManager,modelRuntime:{getAvailableSnapshot:()=>[]}}},options:{croche:{}},
  ui:{mode:"fullscreen"},themeController:{getThemeSelection:()=>"dark",getTerminalTheme:()=>"dark",setThemeSetting(){}},
  chatContainer:{children:[],invalidate(){}},pendingMessagesContainer:{children:[]},statusContainer:any,defaultEditor:any,showStatus(){},switchTuiMode:()=>true,
  applyFullscreenScrollbarSetting(){},setupAutocompleteProvider(){},showSelector:create=>{screen=create(()=>{}).focus;}});
 mode.editor=mode.defaultEditor;
 mode.ui.requestRender=mode.ui.setShowHardwareCursor=mode.ui.setClearOnShrink=()=>{};
 mode.showSettingsSelector();
 const rows=screen.items;
 // The two image rows need a terminal that shows images.
 assert.deepEqual([...crocheSettings].filter(id=>!rows.some(row=>row.id===id)&&!["show-images","image-width-cells"].includes(id)),[]);
 for(const {id,currentValue,values} of rows){
  assert.ok(crocheSettings.has(id),id);
  const before=readFileSync(path,"utf8");
  screen.onChange(id,values?.find(value=>value!==currentValue)??"light");
  await settingsManager.flush();
  assert.notEqual(readFileSync(path,"utf8"),before,id);
 }
 settingsManager.setShowImages(false);
 // Pi can also save what we do not allow. It stays out of the file and has no effect after a reload.
 settingsManager.setCompactionEnabled(true);
 settingsManager.setPackages(["npm:other"]);
 await settingsManager.reload();
 ours(settingsManager);
 const saved=read();
 assert.equal(saved.theme,"light");
 assert.deepEqual([saved.terminal.unknown,saved.terminal.showImages],[1,false]);
 const {markdown,...rest}=kept;
 assert.deepEqual(Object.fromEntries(Object.keys(rest).map(key=>[key,saved[key]])),rest);
 assert.deepEqual(JSON.parse(readFileSync(home+"/.pi/settings.json","utf8")).theme,"folder");
 assert.equal(userSettings(home,home).settingsManager.getTheme(),"light");
});

test("a damaged settings file changes nothing, is named, and stays as it is",async t=>{
 const home=mkdtempSync("/tmp/croche-settings-"),path=home+"/settings.json";
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 for(const text of ['{"theme":"light",}',"[]","null"]){
  writeFileSync(path,text);
  const {settingsManager,problem}=userSettings(home,home);
  assert.match(problem,/^Your settings are not used and changes are not saved, because ~\/\.croche-code\/pi\/settings\.json cannot be read\./);
  ours(settingsManager);
  settingsManager.setTheme("dark");
  await settingsManager.reload();
  ours(settingsManager);
  assert.equal(readFileSync(path,"utf8"),text);
 }
});
