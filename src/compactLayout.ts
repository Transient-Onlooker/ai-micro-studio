import type { Layout, Layer, Steps } from "./layers";

export const maxLayoutBytes = 32768;
export const legacyLayoutBytes = 12288;
// 只传类型提示和引用。类型没有执行权限，网页不读取本机动作正文。
export const hostLabels = ["", "", "", "", "电脑端动作", "打开应用程序", "打开网址", "输入文本", "执行命令", "Agent 专属动作", "动作宏"];
const media = ["off","vol+","vol-","mute"];
// 扩展动作固定从 32 开始，保留原有媒体、宿主引用和宏编号。
export const extendedActions = ["play-pause", "previous", "next", "bright+", "bright-", "wheel-up", "wheel-down", "wheel-left", "wheel-right", "lock-win", "shot-win", "lock-mac", "shot-mac", "sleep"];
const targets:readonly Layer["agent"][] = ["","codex-desktop","workbuddy","claude-desktop"];
const reserved = new Set([...targets,"claude-cli","codex-cli","zcode","deepseek","antigravity","cursor","codex","claude","community"]);
export function validCommunityId(id:string) {
  return /^[a-z][a-z0-9-]{0,47}$/.test(id) && !id.startsWith("community-") && !reserved.has(id);
}
export function extensionAgent(id:string):id is Exclude<Layer["agent"],""|"codex-desktop"|"workbuddy"|"claude-desktop"> {
  return id==="deepseek" || (id.startsWith("community-") && validCommunityId(id.slice(10)));
}
const keys = Array.from({length:13},(_,i)=>"K"+String(i+1).padStart(2,"0"));
export const slots = [...keys,"ENC_CW","ENC_CCW","ENC_PRESS","JOY_UP","JOY_RIGHT","JOY_DOWN","JOY_LEFT",
  ...keys.map(k=>k+":double"),...keys.map(k=>k+":hold")];
const magic=[65,77,76,50]; // AML2
const hex=(n:number)=>n.toString(16).padStart(2,"0");
const fail=():never=>{throw Error("紧凑布局无效或版本不兼容，请升级后重新读取。");};
const unpack=(s:string)=>Array.from(s.match(/../g)??[],v=>parseInt(v,16));

// 输入由 checkedLayout 校验。按固定槽位排序，保证 Studio 和浏览器产生相同字节。
export function encodeCompact(layout:Layout, hints:ReadonlyMap<string,number>=new Map()){
  const out=[...magic,layout.brightness,+layout.follow+2*+layout.remind,layout.layers.length];
  for(const l of layout.layers){
    const name=new TextEncoder().encode(l.name);
    const target=extensionAgent(l.agent)?4:targets.indexOf(l.agent);
    if(target<0)fail();
    out.push(target,+l.enabled+2*+l.sessions,...unpack(l.color.slice(1)),name.length,...name);
    if(target===4)out.push(l.agent.length,...new TextEncoder().encode(l.agent));
    out.push(Object.keys(l.keys).length);
    for(const [idx,key] of slots.entries()){
      const steps=l.keys[key];
      if(!steps)continue;
      out.push(idx);
      const value=String(steps[0]);
      if(media.includes(value)){out.push(media.indexOf(value));continue;}
      const ext=extendedActions.indexOf(value);
      if(ext>=0){out.push(32+ext);continue;}
      if(value.startsWith("host:")){
        const uuid=value.slice(5).toLowerCase(), type=hints.get(uuid)??4;
        if(type<4||type>10)fail();
        out.push(type,...unpack(uuid.replaceAll("-","")));continue;
      }
      out.push(15+steps.length);
      for(const step of steps){
        if(typeof step==="number"){out.push(128,step&255,step>>8);continue;}
        const [mod,...codes]=unpack(step);
        while(codes.at(-1)===0)codes.pop();
        out.push(codes.length,mod,...codes);
      }
    }
  }
  if(out.length>maxLayoutBytes)throw Error("布局超过 32 KiB，请减少部分宏步骤。");
  return Uint8Array.from(out);
}

export function decodeDevice(data:Uint8Array):{layout:Layout;hints:Map<string,number>}{
  const hints=new Map<string,number>();
  const utf8=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  if(!magic.every((v,i)=>v===data[i])){
    if(data.length>legacyLayoutBytes)fail();
    return {layout:JSON.parse(utf8.decode(data)),hints};
  }
  if(data.length>maxLayoutBytes)fail();
  let offset=4;
  const byte=()=>offset<data.length?data[offset++]:fail();
  const take=(n:number)=>Array.from({length:n},byte);
  const brightness=byte(),flags=byte(),count=byte();
  if(flags>3||!count||count>6)fail();
  const layers:Layer[]=[];
  for(let i=0;i<count;i++){
    const target=byte(),mask=byte(),color="#"+take(3).map(hex).join("").toUpperCase();
    const length=byte();
    if(target>4||mask>3||!length||length>48)fail();
    const name=utf8.decode(Uint8Array.from(take(length)));
    const agent=target===4 ? utf8.decode(Uint8Array.from(take(byte()))) : targets[target];
    if((target===4 && !extensionAgent(agent)) || (agent && layers.some(l=>l.agent===agent)))fail();
    const n=byte(),bindings:Record<string,Steps>={};
    if(n>slots.length)fail();
    for(let j=0;j<n;j++){
      const idx=byte(),op=byte(),key=slots[idx];
      if(!key || Object.hasOwn(bindings,key))fail();
      if(op<4){bindings[key]=[media[op]];continue;}
      if(op<=10){
        const id=[4,2,2,2,6].map(n=>take(n).map(hex).join("")).join("-");
        hints.set(id,op);bindings[key]=["host:"+id];continue;
      }
      if(op>=32){bindings[key]=[extendedActions[op-32]??fail()];continue;}
      if(op<16)fail();
      const steps:Steps=[];
      for(let k=0;k<op-15;k++){
        const size=byte();
        if(size===128){steps.push(byte()+256*byte());continue;}
        if(size>6)fail();
        const mod=byte(),codes=take(size);
        if(codes.includes(0))fail();
        steps.push([mod,...codes].map(hex).join("").toUpperCase().padEnd(14,"0"));
      }
      bindings[key]=steps;
    }
    layers.push({name,agent:agent as Layer["agent"],color,enabled:!!(mask&1),sessions:!!(mask&2),keys:bindings});
  }
  if(offset!==data.length)fail();
  return {layout:{v:1,brightness,follow:!!(flags&1),remind:!!(flags&2),layers},hints};
}

export function encodeDevice(layout:Layout, compact:boolean, hints?:ReadonlyMap<string,number>){
  if(compact)return encodeCompact(layout,hints);
  const bytes=new TextEncoder().encode(JSON.stringify(layout));
  if(bytes.length>legacyLayoutBytes)throw Error("当前固件仅支持 12 KiB，请先导出配置并更新固件，或减少宏步骤。");
  return bytes;
}
