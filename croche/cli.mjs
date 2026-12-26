import {crocheNotice,reservedCommands} from "../packages/coding-agent/dist/modes/interactive/croche.js";
import {SHOWN_EXIT} from "./boundary.mjs";
import {parseArgs} from "../packages/coding-agent/dist/cli/args.js";

// The launcher's own commands, decided before anything is read or made: help and version need no sign-in, no
// ~/.croche-code and no Cloud.
export const IDENTITY="Croche Code · Built on Pi";
export const USAGE=`${IDENTITY}
Pi provides the terminal and coding tools. Croche manages memory, models and usage.
https://pi.dev
Releases: https://github.com/H1R-AI/croche-code/releases
Support: support@h1r.ai

Usage:
  croche-code -- <prompt>  Treat flags or command names as prompt text.
  croche-code              Continue the last conversation in this folder.
  croche-code -c, --continue  Continue explicitly (also the default for prompts).
  croche-code -r, --resume    Pick a conversation in this folder.
  In the editor use /usage, /new, /resume and /name [name]. Folding is automatic.
  croche-code <prompt>     Answer one prompt in this folder, then exit.
  croche-code -p, --print <prompt>  Print only the final answer. Text from a pipe goes before the prompt.
  croche-code --model <name> [prompt]  Use another model of your plan, by its id or a part of it.
  croche-code --thinking <level> [prompt]  off, minimal, low, medium, high, xhigh or max. Takes the nearest one of the model.
  croche-code --tools <list> [prompt]  Select Pi tools, e.g. +grep or read,ls (-t also works).
  croche-code login        Sign in with your Croche plan.
  croche-code logout       Sign out here, also from the account your apps use.
  croche-code --version    Print the version and the build.
  croche-code --help       Print this help.`;

const help=a=>a==="--help"||a==="-h";

// `login --help` once ignored the flag and started a real sign-in. login and logout take no
// options, so anything after them is help or a usage error, and neither touches credentials.
export function parseCommand(args){
 const [first,...rest]=args;
 if(first==="--version")return rest.length?{kind:"usage_error"}:{kind:"version"};
 if(help(first))return {kind:"help"};
 if(first==="login"||first==="logout"){
  if(!rest.length)return {kind:first};
  return rest.every(help)?{kind:"help"}:{kind:"usage_error"};
 }
 const flags=[],words=[],run={kind:"run"};
 let end=0,literal=false;
 // As in Pi, options can stand anywhere after -p, until "--". Without -p the first word ends them.
 while(args[end]?.startsWith("-")||run.print&&end<args.length){
  const flag=args[end++];
  if(flag==="--"){literal=!words.length;break;}
  if(!flag.startsWith("-")){words.push(flag);continue;}
  if(help(flag))return {kind:"help"};
  if(flag==="-p"||flag==="--print")run.print=true;
  else if(["--tools","-t","--model","--thinking"].includes(flag)){
   if(!args[end]||args[end].startsWith("-"))return {kind:"usage_error"};
   flags.push(flag,args[end++]);
  }else if(!run.mode&&(flag==="-c"||flag==="--continue"))run.mode="continue";
  else if(!run.mode&&(flag==="-r"||flag==="--resume"))run.mode="resume";
  else return {kind:"usage_error"};
 }
 if(flags.length){
  const {tools,model,thinking,diagnostics}=parseArgs(flags);
  if(diagnostics.length)return {kind:"usage_error"};
  Object.assign(run,tools&&{tools},model&&{model},thinking&&{thinking});
 }
 words.push(...args.slice(end));
 if(run.mode==="resume"&&(words.length||run.print))return {kind:"usage_error"};
 if(!literal&&isSlash(words[0]))return slashHelp(words);
 if(end)run.prompt=words;
 return run;
}

const isSlash=arg=>/^\/[\w:-]+(?:\s|$)/.test(arg?.trimStart());
function slashHelp(args){
 const text=args.join(" ").trim(),notice=reservedCommands.has(text.slice(1).split(/\s/,1)[0])?crocheNotice(text):undefined;
 return {kind:"notice",message:notice??"Use slash commands in interactive Croche Code. For literal prompts use --."};
}

// One-prompt mode prints the answer, then the reason it failed, each exactly once. A refusal can arrive after text
// streamed (the failed message keeps its partial text), so the reason is never the fallback for an empty answer: it is
// printed whenever it exists, and only then is the failure "already shown".
export function printAnswer({body,reason},log=console.log){
 if(body||!reason)log(body);
 if(!reason)return 0;
 log(reason);
 return SHOWN_EXIT;
}

// Croche Code stays a beta after the official Croche release. The start screen, this line and the installer say so, once each.
export function versionLine({version,commit,sdk,cloud}){
 return `Croche Code ${version} beta${cloud==="https://api.dev.croche.ai"?" DEV":""} · Built on Pi (build ${commit}, Croche SDK ${sdk}; ${new URL(cloud).host})`;
}
