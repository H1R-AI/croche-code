// Loaded by the fixtures of the offline checks. A replaced `fetch` alone is not enough: with a proxy set, the SDK sends
// its requests through Node's own agent. So no socket may connect, and each try is named on
// stderr, where the checks see it. Only the proxy of a check itself, on `proxyPort`, may be reached.
// The checks write their settings to check.json in the home folder.
const net=require("node:net"),{connect}=net.Socket.prototype;
const {existsSync,readFileSync}=require("node:fs"),settings=process.env.HOME+"/check.json";
exports.check=existsSync(settings)?JSON.parse(readFileSync(settings,"utf8")):{};
const allowed=exports.check.proxyPort;
function refuse(...args){
 const [target]=args.flat();
 if(this instanceof net.Socket&&allowed&&target?.host==="127.0.0.1"&&target.port==allowed)return connect.apply(this,args);
 const to=target?.host??target?.path??"";
 process.stderr.write(`Offline check: refused a connection to ${to}${target?.port?":"+target.port:""}\n`);
 throw Object.assign(new Error("Offline check: no connections"),{code:"ERR_OFFLINE_CHECK"});
}
net.Socket.prototype.connect=refuse;
const udp=require("node:dgram").Socket.prototype;
udp.connect=udp.send=refuse;
