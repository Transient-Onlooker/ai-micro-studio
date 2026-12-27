// 本地桥协议：不传对话正文；命令实例、会话和有效期均须匹配，拒绝重放。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
function configRoot(platform,env,home) {
  if(platform==='darwin')return path.posix.join(home,'Library/Application Support/cn.diyshare.ai-micro.companion');
  if(platform==='win32' && env.APPDATA)return path.win32.join(env.APPDATA,'cn.diyshare.ai-micro.companion');
  throw Error('This integration is not supported on the current OS');
}
function connection(agent) {
  if (agent!=='cursor') throw Error('Unknown agent');
  const root=configRoot(process.platform,process.env,os.homedir());
  const token=fs.readFileSync(path.join(root,`${agent}-bridge-token`),'utf8').trim();
  if(!/^[0-9a-f-]{36}$/i.test(token))throw Error('Invalid bridge credentials');
  return {url:`http://127.0.0.1:27942`,token};
}
function validCommand(command,instance,rows,seen,now=Date.now()) {
  return command && command.instance===instance && command.action==='open' &&
    typeof command.id==='string' && !seen.has(command.id) &&
    Number.isFinite(command.expiresAt) && now<command.expiresAt && command.expiresAt-now<=2500 &&
    rows.some(r=>r.id===command.session);
}
function start(agent,adapter,onError=()=>{}) {
  const instance=randomUUID(),seen=new Set();let sequence=0,ack=null,stopped=false,timer,controller;
  async function tick(){
    if(stopped)return;
    try {
      const {url,token}=connection(agent);
      const request=async(route,body)=>{
        controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),1500);
        try {const r=await fetch(url+route,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:controller.signal});if(!r.ok)throw Error(`Local bridge not ready (${r.status})`);return await r.json();}finally{clearTimeout(timeout);}
      };
      const catalog=await request('/catalog');
      const view=await adapter.snapshot(catalog.sessions);
      if(stopped)return;
      const result=await request('/snapshot',{instance,sequence:++sequence,...view,ack});ack=null;
      if(result.command && !seen.has(result.command.id)) {
        const c=result.command;let ok=false;
        if(validCommand(c,instance,view.sessions,seen)){
          // 先标记再执行，即使执行后断线也不重复点击。
          seen.add(c.id);if(seen.size>256)seen.delete(seen.values().next().value);
          try {ok=!!await adapter.open(c.session,view.sessions,c.expiresAt);}catch{ok=false;}
        }else seen.add(c.id);
        ack={id:c.id,ok};
      }
      onError(null);
    }catch(e){onError(String(e.message||e));}
    finally{if(!stopped)timer=setTimeout(tick,300);}
  }
  void tick();return {dispose(){stopped=true;clearTimeout(timer);controller?.abort();}};
}
module.exports={connection,validCommand,start,configRoot};
