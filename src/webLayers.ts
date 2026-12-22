import {decodeDevice,encodeDevice,hostLabels,extendedActions,extensionAgent} from "./compactLayout";
import {checkedLayout,initialLayout,maxLayoutBytes,type Layout} from "./layers";
import type {LayerSnapshot} from "./layerBridge";

// 网页每次只在读、写或切层期间持有会话，避免占用 Studio 的 Agent 通道。
type Input=Event&{reportId:number;data:DataView};
const configInterface={vendorId:0x303a,productId:0x8360,usagePage:0xff31,usage:1};
interface Device extends EventTarget {
  readonly productName?:string;readonly vendorId:number;readonly productId:number;
  readonly collections:ReadonlyArray<{usagePage:number;usage:number}>;
  opened:boolean;open():Promise<void>; close():Promise<void>;
  sendReport(id:number,data:Uint8Array):Promise<void>;
}

// 串口写入前重新核对 HID 基线。重启后只读已授权设备，不自动向 Studio 请求让出。
async function onlyWebKeyboard(){
  const hid=(navigator as Navigator&{hid?:Hid}).hid;
  const matches=(await hid?.getDevices?.()??[]).filter(isConfigInterface);
  check(matches.length===1,"请只连接一台已授权的 AI Micro。");
  return matches[0];
}
export async function checkWebTarget(){
  const device=await onlyWebKeyboard();
  check(device===selected&&!!info&&!running,"请重新连接键盘");
  const current=await acquire(device,false);
  check(info&&unchanged(info,current)&&info.firmwareVersion===current.firmwareVersion,"布局已变化，已保留草稿，请重新连接核对。");
  return current;
}
export async function reconnectResetWeb(){
  return synchronize(await onlyWebKeyboard(),undefined,true);
}
type Hid={getDevices?():Promise<Device[]>;requestDevice(o:{filters:Record<string,number>[]}):Promise<Device[]>};
interface Status {
  channel?:number;savedBrightness?:number;
  transport?:"usb"|"ble";blePrefs?:[number,number,number];buzzerEnabled?:boolean;
  firmwareVersion:string; online:boolean; webHandoff?:boolean; layer:number;epoch:number;generation:number;
  brightness?:number;layoutCodec?:number;systemActions?:number;agentLayers?:number;configSize:number;configCrc:number;batteryValid:boolean;batteryPercent:number;
}
let selected:Device|undefined, running=false, last=0, info:Status|undefined;
let snapshot:LayerSnapshot={connected:false,layout:initialLayout(),layer:1,generation:0,epoch:0,message:"离线编辑"};
export const webInfo=()=>snapshot.connected?info:undefined;
export const isSelectedWebDevice=(device:unknown)=>!!selected && device===selected;
let hints=new Map<string,number>();
const hostType=(value:string)=>hints.get(value.slice(5).toLowerCase())??4;
const hostGroups:Record<number,string>={5:"apps",6:"apps",7:"writing",8:"advanced",9:"agent",10:"macro"};
export function webHostLabel(value:string){return hostLabels[hostType(value)];}
export function webHostGroup(value:string){return hostGroups[hostType(value)]??"default";}
const check=(test:unknown,msg="设备响应不完整，请重新连接")=>{if(!test)throw Error(msg);};
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
export function crc32(bytes:Uint8Array){
  let crc=-1;
  for(const b of bytes){
    crc^=b;
    for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (~crc)>>>0;
}
class StaleLayer extends Error {}
class HidTimeout extends Error {}
async function request(d:Device,line:string,verb:string):Promise<string>{
  const bytes=new TextEncoder().encode(line);
  check(bytes.length<=127);
  let buf:number[]=[],part=-1,timer=0;
  let listener:EventListener=()=>{};
  const response=new Promise<string>((resolve,reject)=>{
    const timeout=()=>reject(new HidTimeout("键盘没有响应。请检查连接，关闭占用设备的程序后重试。"));
    const started=Date.now();
    timer=window.setTimeout(timeout,2400);
    listener=(event:Event)=>{
      const {reportId,data}=event as Input;
      if(reportId!==7||data.byteLength!==19||data.getUint8(0)!==161)return;
      const flags=data.getUint8(1),i=data.getUint8(2),n=data.getUint8(3);
      if(flags&1){part=0;buf=[];}
      if(flags>3||i!==part||n<1||n>15||(!(flags&2)&&n!==15)||buf.length+n>1024){part=-1;return;}
      // 蓝牙逐包通知比有线慢，按有效分包的间隔计时，写入超时绝不自动重放。
      if(i>0){clearTimeout(timer);timer=window.setTimeout(timeout,Math.min(1400,6000-(Date.now()-started)));}
      part++;
      for(let j=0;j<n;j++)buf.push(data.getUint8(4+j));
      if(flags&2){
        part=-1;
        const [type,...payload]=String.fromCharCode(...buf).split("\t");
        if(type==="MKERR")reject(payload[0]==="stale_layer"?new StaleLayer("当前层已变化，请重试。"):Error("设备拒绝请求，请重新读取布局"));
        else if(type===verb)resolve(payload.join("\t"));
      }
    };
    d.addEventListener("inputreport",listener);
  });
  try{
    const send=async()=>{
      for(let i=0;i<bytes.length;i+=15){
        const chunk=bytes.slice(i,i+15),packet=new Uint8Array(19);
        packet.set([161,(i===0?1:0)|(i+chunk.length===bytes.length?2:0),i/15,chunk.length]);
        packet.set(chunk,4);await d.sendReport(7,packet);
      }
    };
    return (await Promise.all([response,send()]))[0];
  }finally{clearTimeout(timer);d.removeEventListener("inputreport",listener);}
}
export function isLayeredFirmware(version:string){
  const n=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-unified|-(?:unified-dev|beta)\.(0|[1-9]\d*))?$/.exec(version);
  return !!n && (+n[1]>0||+n[2]>=3);
}
async function status(d:Device){
  // 状态读取没有副作用。蓝牙通知缺片时只补读一次，配置提交和切层绝不重发。
  const response=await request(d,"AMSTATUS","AMSTATUS").catch(error=>{
    if(!(error instanceof HidTimeout)||!d.opened)throw error;
    return request(d,"AMSTATUS","AMSTATUS");
  });
  const s:Status=JSON.parse(response);
  check(isLayeredFirmware(s.firmwareVersion)&&
    [s.layer,s.epoch,s.generation,s.configSize,s.configCrc].every(n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff)
    &&s.epoch>0&&s.layer>=1&&s.layer<=6&&s.configSize<=maxLayoutBytes&&[undefined,1,2].includes(s.layoutCodec),
    "旧版或未知固件。请先在原工具中导出配置，再使用 Studio 升级。");
  check((s.channel===undefined&&s.savedBrightness===undefined)||
    ([1,2,3].includes(s.channel??0)&&Number.isInteger(s.savedBrightness)&&(s.savedBrightness??-1)>=0&&(s.savedBrightness??101)<=100),
    "键盘通道信息异常，请重新连接。");
  check(typeof s.online==="boolean"&&[undefined,"usb","ble"].includes(s.transport));
  // 早期蓝牙固件把原生和配置用途放在同一 HID 设备，Windows 下名称可能为空。
  // 此判断只用于显示与禁用串口，新版配置能力必须由设备明确报告。
  if(!s.transport&&(/^AI Micro #[123]$/.test(d.productName??"")||
    d.collections?.some(c=>c.usagePage===0xff00)))s.transport="ble";
  if(s.blePrefs!==undefined){
    const p=s.blePrefs;
    check(s.transport==="ble"&&Array.isArray(p)&&p.length===3&&typeof s.buzzerEnabled==="boolean"&&
      p.every((v,i)=>Number.isInteger(v)&&v>=0&&v<=[0xffffffff,100,120][i]));
  }
  return s;
}
// 只有设备选择器确认后的首次连接可以请求让出，轮询、保存和切层绝不抢回设备。
async function acquire(d:Device,explicit:boolean){
  let s=await status(d);
  if(!s.online)return s;
  check(explicit,"Studio 已接手键盘，网页已断开。");
  check(s.transport!=="ble","请先在 Studio 中断开蓝牙连接，再连接网页。");
  check(s.webHandoff===true,"Studio 正在使用键盘，请先在桌面端断开连接。");
  const busy="键盘正在操作，请稍后重新连接。";
  check(await request(d,"AMYIELD","AMYIELD")==="web",busy);
  for(let attempt=0;attempt<16;attempt++){
    await new Promise(resolve=>setTimeout(resolve,attempt<3?100:250));
    s=await status(d);
    if(!s.online)return s;
    check(s.webHandoff===true,busy);
  }
  throw Error(busy);
}
function unchanged(a:Status,b:Status){
  return a.channel===b.channel&&a.savedBrightness===b.savedBrightness&&a.generation===b.generation&&a.configSize===b.configSize&&a.configCrc===b.configCrc;
}
// 原层号仅在本次草稿中有效，层名可重复、可改名，不作为绑定身份。
type LayerEdits={origins:number[]; removed:number[]; reset:number[]};
type Change={channel?:number;layout:Layout;generation:number;replacements?:ReadonlyMap<string,string>;edits?:LayerEdits}|{channel?:number;layer:number;epoch:number};

export function checkWebBindings(before:Layout,next:Layout,edits?:LayerEdits,replacements?:ReadonlyMap<string,string>){
  const error="涉及电脑端动作，请在 Studio 中核对绑定。";
  const origins=edits?.origins??next.layers.map((_,i)=>i);
  const mapped=origins.filter(i=>i!==-1);
  check(origins.length===next.layers.length && mapped.every(i=>Number.isInteger(i)&&before.layers[i]) &&
    new Set(mapped).size===mapped.length,error);
  for(const [i,layer] of before.layers.entries()){
    const target=next.layers[origins.indexOf(i)];
    // 仅从已确认的删除、替换整层或恢复预设流程允许移除原绑定。
    if(!target && edits?.removed.includes(i))continue;
    for(const [id,steps] of Object.entries(layer.keys)){
      if(!String(steps[0]).startsWith("host:") && steps.length===1)continue;
      const after=target?.keys[id];
      const replaced=after?.length===1 && replacements?.get(i+"/"+id)===after[0] &&
        typeof after[0]==="string" && (/^(?:[0-9A-F]{14}|vol[+-]|mute)$/.test(after[0])||extendedActions.includes(after[0]));
      check(target?.agent===layer.agent && (replaced || (edits?.reset.includes(i)&&!!layer.agent) ||
        JSON.stringify(after)===JSON.stringify(steps)),error);
    }
  }
  // 导入和复制不能凭空创建电脑端动作，也不能把引用挪到其他层或按法。
  for(const [i,layer] of next.layers.entries()){
    const prior=before.layers[origins[i]];
    if(edits && prior)check(prior.agent===layer.agent,error);
    for(const [id,steps] of Object.entries(layer.keys)){
      if(String(steps[0]).startsWith("host:")){
        check(prior?.agent===layer.agent&&JSON.stringify(prior.keys[id])===JSON.stringify(steps),error);
      }
    }
  }
}
function checkSystemSupport(status:Status,layout:Layout){
  check(status.agentLayers===1||!layout.layers.some(l=>extensionAgent(l.agent)||(!l.agent&&l.sessions)),
    "请先更新键盘固件，当前版本不支持扩展 Agent 会话层。");
  check(status.systemActions===1||!layout.layers.some(l=>Object.values(l.keys).some(a=>extendedActions.includes(String(a[0])))),
    "新系统动作需要新版固件，请先更新键盘固件。");
}
type BleEdit={target:{device:Device;generation:number;firmware:string;transport:"ble"};prefs:{revision:number};value:number;sleepMinutes:number};
export function readBlePreferences(){
  const s=webInfo();
  if(!selected||!s?.blePrefs||s.transport!=="ble")throw Error("请用 USB 更新固件后再通过蓝牙设置提示音和休眠时间。");
  const [revision,value,sleepMinutes]=s.blePrefs;
  return {target:{device:selected,generation:s.generation,firmware:s.firmwareVersion,transport:"ble" as const},
    prefs:{revision,volumePercent:value,sleepMinutes,previewSupported:true,buzzerEnabled:s.buzzerEnabled},value,sleepMinutes};
}
type PreferenceChange={edit:BleEdit;audition:boolean;generation:number};
export async function changeBlePreferences(edit:BleEdit,audition:boolean){
  check(selected&&selected===edit.target.device&&info?.transport==="ble"&&info.firmwareVersion===edit.target.firmware,
    "设备已变化，请重新读取设备设置。");
  check(Number.isInteger(edit.value)&&edit.value>=0&&edit.value<=100&&Number.isInteger(edit.sleepMinutes)&&
    edit.sleepMinutes>=0&&edit.sleepMinutes<=120,"设备设置无效。");
  return synchronize(edit.target.device,{edit,audition,generation:edit.target.generation});
}
type LightPreview={channel?:number;brightness:()=>number; generation:number; applied?:number};
async function synchronize(d:Device,change?:Change|LightPreview|PreferenceChange,poll=false){
  if(running){if(poll)return snapshot;throw Error("正在读取键盘，请稍后再试");}
  running=true;
  try {
    if(!d.opened)await d.open();
    let s=await acquire(d,!poll&&!change),layout=snapshot.layout;
    const preview=change&&"brightness" in change;
    const prefs=change&&"edit" in change;
    if(prefs)check(s.transport==="ble"&&s.blePrefs?.[0]===change.edit.prefs.revision,
      "设备设置已变化，请撤销修改并重新读取。");
    if(change){
      if(!("edit" in change))check(change.channel===s.channel,"键盘通道已变化，请重新连接。");
      check(info&&snapshot.connected&&unchanged(s,info),"布局已变化，已保留草稿，请重新连接核对。");
      if("generation" in change)check(s.generation===change.generation,"布局已更新，请核对差异。");
      else check(layout.layers[change.layer-1]?.enabled,"当前层已变化，请重试。");
    }
    // 双击选择的是一个明确的目标层。只在布局未变时使用刚读到的设备代次，
    // 不沿用上次渲染时的代次，也不向已在目标层的键盘重复发送切层指令。
    const switching=change&&"layer" in change;
    if(switching?s.layer!==change.layer:!poll||!info||!unchanged(info,s)){
      const token=hex(crypto.getRandomValues(new Uint8Array(16)));
      let seq=0;
      async function ask(verb:string,payload?:string){
        const answer=await request(d,[verb,token,++seq,...(payload?[payload]:[])].join("\t"),verb==="AMREAD"?"AMDATA":"AMACK");
        if(verb==="AMREAD"){
          const [id,offset,block,...extra]=answer.split("\t");
          check(id===String(seq)&&offset===payload&&!extra.length&&/^(?:[\da-fA-F]{2}){1,256}$/.test(block));
          return Uint8Array.from(block.match(/../g)!,x=>parseInt(x,16));
        }
        check(answer===String(seq));return new Uint8Array();
      }
      const hello=JSON.parse(await request(d,"AMHELLO\t"+token,"AMHELLO"));
      check(hello.session===token);
      try{
        check(hello.protocol==="ai-micro-agent-v1"&&hello.hardware==="AI Micro"&&hello.version===s.firmwareVersion&&
          hello.slots===6&&hello.capabilities.includes("unified-layers-v1"));
        // AMSTATUS 和 AMHELLO 之间也允许用户在实物上切换通道。
        if(s.channel&&change)check(unchanged(s,await status(d)),"键盘通道已变化，请重新连接。");
        const compact=s.layoutCodec===2;
        check(!compact||hello.capabilities.includes("compact-layout-v2"),"固件能力不一致，请重新连接。");
        let written:Uint8Array|undefined;
        if(change&&!preview&&!prefs){
          if("layout" in change){
            const next=checkedLayout(change.layout);
            checkWebBindings(layout,next,change.edits,change.replacements);
            checkSystemSupport(s,next);
            written=encodeDevice(next,compact,hints);
            const payload=[s.generation,written.length,crc32(written)];
            if(s.channel)payload.unshift(s.channel);
            await ask("AMBEGIN",payload.join(":"));
            for(let i=0;i<written.length;i+=32)await ask("AMCHUNK",i+":"+hex(written.slice(i,i+32)));
            await ask("AMCOMMIT");
          }else await ask("AMLAYER",change.layer+":"+s.epoch);
          const after=await status(d);
          check(written?after.channel===s.channel&&after.generation!==s.generation&&after.configSize===written.length&&after.configCrc===crc32(written):
            switching&&unchanged(after,s),"未确认写入结果，请重新读取");
          s=after;
        }
        // 纯切层只核对布局版本、长度和校验值，不重复传输整份键位。
        if(!switching&&!preview&&!prefs){
          const bytes=new Uint8Array(s.configSize);
          for(let i=0;i<bytes.length;i+=256){
            const chunk=await ask("AMREAD",String(i));
            check(chunk.length===Math.min(256,bytes.length-i));bytes.set(chunk,i);
          }
          check(!bytes.length||crc32(bytes)===s.configCrc,"布局校验失败");
          check(!written||written.every((n,i)=>bytes[i]===n),"布局回读不一致");
          const decoded=bytes.length?decodeDevice(bytes):{layout:initialLayout(),hints:new Map<string,number>()};
          layout=checkedLayout(decoded.layout);
          if(s.savedBrightness!==undefined){
            check(!written||s.savedBrightness===layout.brightness,"亮度回读不一致");
            layout={...layout,brightness:s.savedBrightness};
          }
          hints=decoded.hints;
        }
        check(layout.layers[s.layer-1]?.enabled);
        await ask("AMSYNC",s.layer+":"+s.epoch);
        if(prefs){
          const {edit,audition}=change;
          const args=[edit.prefs.revision,edit.value];
          if(!audition)args.push(edit.sleepMinutes);
          await ask(audition?"AMPTONE":"AMPSET",args.join(":"));
        }
        if(preview){
          check(hello.capabilities.includes("global-brightness"),"设备亮度控制尚未就绪");
          // 拖动期间复用已同步的短会话，空闲即归还。读取最新位置，跳过排队的中间值。
          do{
            const value=change.brightness();
            check(Number.isInteger(value)&&value>=0&&value<=100,"亮度参数无效");
            await ask("AMBRIGHT",String(value));
            change.applied=value;
            await new Promise(resolve=>setTimeout(resolve,65));
          }while(change.brightness()!==change.applied);
        }
      }catch(error){
        // 实体触摸也可能在读状态与发指令之间切层。尊重最新状态，不重放命令。
        if(!switching||!(error instanceof StaleLayer))throw error;
      }finally{await ask("AMBYE");}
      // 固件在 AMBYE 释放会话时也会推进 epoch。以释放后的读数为准。
      const released=await acquire(d,false);
      check(unchanged(s,released)&&released.firmwareVersion===s.firmwareVersion,
        "布局已变化，已保留草稿，请重新连接核对。");
      if(prefs&&!change.audition){
        const {edit}=change,p=released.blePrefs;
        check(p&&p[0]===edit.prefs.revision+1&&p[1]===edit.value&&p[2]===edit.sleepMinutes,
          "未确认设备设置，请重新连接核对。");
      }
      if(preview)check(released.brightness===change.applied,"设备亮度未同步，正在重试");
      s=released;
      check(layout.layers[s.layer-1]?.enabled);
    }
    info=s;selected=d;
    snapshot={layout,channel:s.channel,connected:true,layer:s.layer,epoch:s.epoch,generation:s.generation,message:s.transport==="ble"?"蓝牙已连接":"USB 已连接"};
    return snapshot;
  }catch(e){
    if(change&&("brightness" in change||("audition" in change&&change.audition)))throw e; // 临时预览失败交给常规轮询判断连接状态。
    snapshot={...snapshot,connected:false,message:String(e)};selected=undefined;info=undefined;
    if(d.opened)await d.close().catch(()=>{});
    throw e;
  }finally{running=false;last=Date.now();}
}
function isConfigInterface(d:Device){
  const {vendorId,productId,usagePage,usage}=configInterface;
  return d.vendorId===vendorId&&d.productId===productId&&
    d.collections?.some(c=>c.usagePage===usagePage&&c.usage===usage);
}

export async function connectWeb(chooseDevice=false,choosing?:(active:boolean)=>void){
  const hid=(navigator as Navigator&{hid?:Hid}).hid;
  if(!hid)throw Error("请用电脑上的 Chrome 或 Edge 打开本页。");
  // 仅在用户主动点击连接时复用本站授权。设备名随固件和系统变化，不能用于匹配。
  if(!chooseDevice&&hid.getDevices){
    const available=await hid.getDevices().catch(()=>[]);
    const matches=available.filter(isConfigInterface);
    if(matches.length===1)return synchronize(matches[0]);
  }
  let devices:Device[];
  choosing?.(true);
  try{devices=await hid.requestDevice({filters:[configInterface]});}
  finally{choosing?.(false);}
  if(!devices.length)throw new DOMException("已取消选择设备。","NotFoundError");
  if(devices.length!==1)throw Error("请选择一台 AI Micro");
  return synchronize(devices[0]);
}
export async function readWeb(){
  return selected&&!running&&!document.hidden&&Date.now()-last>1800?synchronize(selected,undefined,true):snapshot;
}
export async function changeWeb(change:Change){
  if(!selected)throw Error("请重新连接键盘");
  if(info&&"layout" in change)checkSystemSupport(info,change.layout);
  return synchronize(selected,change);
}
// 预览只走临时亮度指令，不传输布局、不抢占桌面会话。
export async function previewWebBrightness(brightness:()=>number,generation:number,channel?:number){
  if(!selected||!info||info.generation!==generation)throw Error("请重新连接键盘");
  const device=selected,preview:LightPreview={brightness,generation,channel};
  // 释放会话和回读时滑块也可能变化，此时补发末值。
  do{
    if(device!==selected)throw Error("请重新连接键盘");
    try{
      await synchronize(device,preview);
    }catch(error){
      if(!(error instanceof HidTimeout)||device!==selected||info?.transport!=="ble"||!device.opened)throw error;
      // 等待上个短会话超时释放，再按最新滑块值预览。重新握手仍须核对布局与占用。
      await new Promise(resolve=>setTimeout(resolve,1750));
      if(device!==selected||!device.opened)throw error;
      await synchronize(device,preview);
    }
  }while(preview.applied!==brightness());
}
export async function disconnectWeb(){
  if(running)throw Error("正在读取键盘，请稍后再试");
  const device=selected;
  selected=undefined;
  info=undefined;
  snapshot={...snapshot,connected:false,message:"已断开连接"};
  if(device?.opened)await device.close().catch(()=>{});
}
