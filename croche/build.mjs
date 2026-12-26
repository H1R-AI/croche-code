import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkOrigin,DEV_CLOUD } from "./origin.mjs";

// Croche Code has its own version. The Croche packages it uses are pinned in package.json.
const version = "0.8.6";
const cloud = process.env.CROCHE_DEFAULT_CLOUD_URL ?? "https://api.croche.ai", dev = cloud===DEV_CLOUD;
if(!dev&&cloud!=="https://api.croche.ai") throw Error("Unsupported CROCHE_DEFAULT_CLOUD_URL");
// The npm SDK calls production. A DEV build takes a DEV-built package instead, for itself and for the apps it makes.
const tarball = process.env.CROCHE_SDK_TARBALL && resolve(process.env.CROCHE_SDK_TARBALL);
if(tarball&&!dev) throw Error("CROCHE_SDK_TARBALL is for DEV builds only");
if(dev&&!tarball) throw Error("A DEV build needs CROCHE_SDK_TARBALL, a DEV-built @h1r-ai/croche package");
const platform = process.env.SEA_PLATFORM || process.platform;
const out = resolve("dist", platform + "-" + (process.env.SEA_ARCH || process.arch));
mkdirSync(out, {recursive:true});
const packages = tarball ? out+"/dev-sdk" : resolve("."), sdk = packages+"/node_modules/@h1r-ai/croche";
if(tarball){
 rmSync(packages,{recursive:true,force:true});
 mkdirSync(sdk,{recursive:true});
 execFileSync("tar",["-xzf",tarball,"-C",sdk,"--strip-components=1"]);
}
const manifest = JSON.parse(readFileSync(sdk+"/package.json","utf8"));
if(manifest.name!=="@h1r-ai/croche") throw Error("CROCHE_SDK_TARBALL is not the Croche SDK");
// Checked by content, not by name.
checkOrigin(readFileSync(sdk+"/dist/core.wasm"),cloud,tarball?"CROCHE_SDK_TARBALL":"@h1r-ai/croche");
// Apple silicon kills an unsigned executable, so every macOS build ends with an ad hoc signature.
const signer = platform !== "darwin" ? undefined : process.platform === "darwin" ? ["codesign","--force","--sign","-","--identifier","croche-code"] :
 process.env.RCODESIGN ? [process.env.RCODESIGN,"sign","--binary-identifier","croche-code"] : [];
if(signer?.length === 0) throw Error("Set RCODESIGN to sign the macOS executable on Linux. See croche/BUILDING.md.");
const cli = resolve("node_modules/@h1r-ai/croche-cli");
const assets = {"core.wasm":sdk+"/dist/core.wasm","cli-package.json":cli+"/package.json",LICENSE:"LICENSE",...(tarball?{"app-sdk":tarball}:{})};
for(const name of ["dark","light"]) assets[name] = "packages/coding-agent/dist/modes/interactive/theme/"+name+".json";
const main = out+"/bundle.mjs";
// --version names the build: a version alone cannot tell two builds apart.
const git = (...a) => execFileSync("git", a, {encoding:"utf8"}).trim();
const commit = git("rev-parse", "--short=12", "HEAD") + (git("status", "--porcelain", "--untracked-files=no") ? "+dirty" : "");
const common = {metafile:true,bundle:true,platform:"node",target:"node26",format:"esm",tsconfigRaw:{compilerOptions:{}},minifyWhitespace:true,minifySyntax:true};
// The Croche packages read files beside themselves, and one executable has no such files. So each is bundled alone first,
// unchanged, with its own address as a setting that packages.mjs points at a folder with the files.
async function bundlePackage(folder,setting){
 const outfile=out+"/"+setting+".mjs";
 const {metafile}=await build({...common,outfile,define:{"import.meta.url":"globalThis."+setting},
  stdin:{contents:"export * from "+JSON.stringify(folder.split("node_modules/").at(-1)),resolveDir:folder}});
 // Nothing from elsewhere: not the npm SDK in a DEV build, and no package whose licence notices.py would miss.
 const other=Object.keys(metafile.inputs).find(path=>path!=="<stdin>"&&!resolve(path).startsWith(folder+"/"));
 if(other)throw Error("Code from outside "+folder+": "+other);
 return outfile;
}
const alias = {"@h1r-ai/croche":await bundlePackage(sdk,"CROCHE_SDK_URL"),
 "@h1r-ai/croche-cli":await bundlePackage(cli,"CROCHE_CLI_URL")};
const {metafile} = await build({
 ...common,entryPoints:["croche/main.mjs"],alias,outfile:main,
 define:{PI_BUNDLED_NODE:"true", BUILD_CLOUD_URL:JSON.stringify(cloud), BUILD_VERSION:JSON.stringify(version), BUILD_COMMIT:JSON.stringify(commit),
  SDK_VERSION:JSON.stringify(manifest.version)},
 external:["@silvia-odwyer/photon-node","jiti/static"],
 banner:{js:'import {createRequire as seaRequire} from "node:module"; const require=seaRequire(process.execPath);'},
 plugins:[{name:"sea",setup(b){
   b.onResolve({filter:/^jiti\/static$/},()=>({namespace:"disabled",path:"extensions"}));
   b.onLoad({filter:/.*/,namespace:"disabled"},()=>({contents:'export function createJiti(){ throw Error("Extensions disabled") }'}));
 }}]
});
// Only this repository and its npm packages go into the program.
const outside = Object.keys(metafile.inputs).find(path=>path.startsWith("../"));
if(outside) throw Error("Code from outside this repository: "+outside);
// croche/install/notices.py reads which packages are inside.
writeFileSync(out+"/meta.json",JSON.stringify(metafile));
const config = {main, mainFormat:"module",output:out+"/croche-code",disableExperimentalSEAWarning:true,assets,executable:process.env.SEA_NODE || process.execPath};
writeFileSync(out+"/sea.json",JSON.stringify(config));
execFileSync(process.execPath,["--build-sea="+out+"/sea.json"],{stdio:"inherit"});
if(signer) execFileSync(signer[0],[...signer.slice(1),config.output],{stdio:"inherit"});
