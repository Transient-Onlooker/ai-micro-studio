import {useEffect,useLayoutEffect,useRef} from "react";
import {flushSync} from "react-dom";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {desktop} from "./bridge";
import {checkedLayout,sameLayout,type Layout} from "./layers";
import {getLayers,listHostActions,type LayerSnapshot} from "./layerBridge";
import type {HostAction} from "./LayersKeys";
import {parts,cliStep} from "./editorParts";
import type {VolumeEdit} from "./DeviceVolumeControl";

type Request={op:string;revision?:string;dryRun?:boolean;key?:string;layer?:number;value?:unknown;index?:number;to?:number};
type State={
  enabled:boolean;layout:Layout;live:Layout;volume:VolumeEdit|null;pos:number;control:string;
  dirty:boolean;conflict:boolean;busy:boolean;review:boolean;canUndo:boolean;editing:boolean;
  snapshot:LayerSnapshot|null;hosts:HostAction[];
  change:(layout:Layout,volume:VolumeEdit|null)=>void;refresh:(items:HostAction[])=>void;
  focus:(pos:number,key:string)=>void;discard:()=>void;undo:()=>void;save:()=>Promise<void>;
};
function ensure(ok:unknown,message:string):asserts ok{if(!ok)throw Error(message);}
function changes(a:Layout,b:Layout,v:VolumeEdit|null){
  const list:{field:string;before:unknown;after:unknown}[]=[];
  function add(field:string,before:unknown,after:unknown){
    if(JSON.stringify(before)!==JSON.stringify(after))list.push({field,before,after});
  }
  for(const field of ["brightness","follow","remind"] as const)add(field,a[field],b[field]);
  if(v){add("volume",v.original,v.value);add("sleep",v.originalMinutes,v.sleepMinutes);}
  for(let i=0;i<Math.max(a.layers.length,b.layers.length);i++){
    const x=a.layers[i],y=b.layers[i],prefix="layer."+(i+1);
    if(!x||!y){add(prefix,x??null,y??null);continue;}
    for(const k of ["name","agent","color","enabled","sessions"] as const)add(prefix+"."+k,x[k],y[k]);
    for(const k of new Set([...Object.keys(x.keys),...Object.keys(y.keys)]))add(prefix+"."+k,x.keys[k]??null,y.keys[k]??null);
  }
  return list;
}
function currentAction(r:Request,steps:unknown[]){
  const {action,shortcut,macro}=parts;
  const input=action?.input??"";
  if(r.op==="action")return r.value==="default"?null:r.value;
  if(r.op==="macro"){ensure(Array.isArray(r.value),"宏文件应为步骤数组");return r.value;}
  ensure(!shortcut?.invalid,"请先修正无效的快捷键输入");
  if(r.op==="commit"||r.op==="append"){
    const extra=r.op==="append"?String(r.value):"";
    const chord=[shortcut?.chord,extra].filter(Boolean).join("+");
    if(macro){
      const step=macro.step;
      if(!step){ensure(!extra,"请使用 edit insert 新增步骤");return steps;}
      const value=(macro.input??"")+extra;
      const replacement=step.kind==="key"?chord:step.kind==="text"?{text:value}:step.kind==="delay"?Number(value):{app:value};
      steps.splice(step.at,step.replace?1:0,replacement);
      return steps;
    }
    if(shortcut)return chord;
    ensure(action?.input!==undefined&&["command","app","text","url"].includes(action.page),"请选择快捷键、文本、命令或应用输入框");
    return action.page+":"+input+extra;
  }
  ensure(!macro?.step,"请先用 edit commit 完成当前宏步骤");
  const i=Number(r.index)-1,j=Number(r.to)-1;
  ensure(Number.isInteger(i)&&i>=0&&i<steps.length+(r.op==="insert"?1:0),"宏步骤位置无效");
  if(r.op==="insert"){
    const v=String(r.value);
    steps.splice(i,0,v.startsWith("delay:")?Number(v.slice(6)):v.startsWith("text:")?{text:v.slice(5)}:v.startsWith("app:")?{app:v.slice(4)}:v);
  }else if(r.op==="remove")steps.splice(i,1);
  else if(r.op==="move"){
    ensure(Number.isInteger(j)&&j>=0&&j<steps.length,"宏目标位置无效");
    steps.splice(j,0,steps.splice(i,1)[0]);
  }else throw Error("不支持的编辑命令");
  return steps;
}
async function preference(op:string,n:unknown,v:VolumeEdit|null){
  ensure(typeof n==="number"&&Number.isInteger(n)&&n>=0&&n<=(op==="sleep"?120:100),"设备设置超出范围");
  const saved=await invoke<{deviceId:string;revision:number;volumePercent:number;sleepMinutes:number}>("read_device_volume");
  ensure(!v||(v.deviceId===saved.deviceId&&v.revision===saved.revision),"设备偏好已变化，请重新核对");
  const {deviceId,revision,volumePercent:original,sleepMinutes:originalMinutes}=saved;
  const value=op==="volume"?n:v?.value??original;
  const sleepMinutes=op==="sleep"?n:v?.sleepMinutes??originalMinutes;
  if(original===value&&sleepMinutes===originalMinutes)return null;
  return {deviceId,revision,original,value,...(sleepMinutes===originalMinutes?{}:{sleepMinutes,originalMinutes})};
}

function session(read:()=>State){
  let identity="",revision="";
  function inspect(){
    const s=read(),{selection,action,shortcut,macro,settings,management}=parts;
    const key=selection?.key;
    const binding=key?s.layout.layers[s.pos].keys[key]:undefined;
    const host=s.hosts.find(h=>"host:"+h.id===binding?.[0]);
    const steps=macro?.steps??(host?.kind==="macro-preview"?JSON.parse(host.value):
      binding?.every(x=>typeof x==="number"||/^[A-F0-9]{14}$/i.test(x))?binding.map(cliStep):[]);
    const view={layer:s.pos+1,name:s.layout.layers[s.pos].name,control:s.control||null,key:key??null,gesture:selection?.gesture,
      page:settings?"settings":management?"layer":action?.page??"board",binding:host?{kind:host.kind}:binding?.map(cliStep)??null,
      shortcut,macro,query:action?.query,input:action?.page==="command"?undefined:action?.input,
      inputLength:action?.input?.length,settings:settings&&{section:settings.section,changed:settings.changed,brightness:settings.layout.brightness},
      management,connected:!!s.snapshot?.connected,dirty:s.dirty,canUndo:s.canUndo,conflict:s.conflict,review:s.review,busy:s.busy};
    // 不将用户录入的内容嵌入版本号。设备快照或局部输入变化时，旧指令均失效。
    const next=JSON.stringify([view,s.layout,s.live,s.volume,s.snapshot?.generation,s.editing,parts]);
    if(next!==identity){identity=next;revision="edit:"+crypto.randomUUID();}
    return {s,view,steps,revision};
  }
  return async(r:Request)=>{
    const {s,view,steps,revision:token}=inspect();
    const {op,dryRun}=r;
    const summary={...view,revision:token};
    if(op==="editor")return summary;
    if(op==="draft")return {...summary,layout:s.layout,volume:s.volume?.value,sleep:s.volume?.sleepMinutes};
    if(op==="diff")return {...summary,edits:changes(s.live,s.layout,s.volume)};
    function check(){ensure(r.revision===token&&inspect().revision===token,"编辑内容或设备已变化，请重新读取 editor 和 diff");}
    check();
    const {selection,action,settings,management,macro}=parts;
    ensure(!s.busy&&!settings?.blocked&&!management?.blocked&&!macro?.playing,"请先完成当前对话框、录入或设备操作");
    const partial=action&&action.page!=="home";
    const clean=!settings&&!management&&!partial&&!s.editing;
    const result=()=>({...inspect().view,revision:inspect().revision});
    if(op==="focus"){
      ensure(clean&&!dryRun,"请先完成当前输入");
      const pos=Number(r.layer)-1,key=r.key??"";
      ensure(s.layout.layers[pos]&&/^(K(0[1-9]|1[0-3])(:double|:hold)?|ENC_(CW|CCW|PRESS)|JOY_(UP|DOWN|LEFT|RIGHT))$/.test(key),"无效层或键位");
      ensure(!(/^K0[1-6]/.test(key)&&s.layout.layers[pos].sessions),"上六键处于会话模式，请先切换为功能模式");
      flushSync(()=>s.focus(pos,key.split(/[:_]/)[0]));
      flushSync(()=>parts.selection?.select(key));
      ensure(parts.selection?.key===key,"未定位到该按法，请重新读取 editor");
      return result();
    }
    if(op==="save"||op==="discard"||op==="undo"){
      ensure(clean&&!dryRun,"仍有面板输入，请先用 edit commit 将它加入草稿");
      if(op==="save"){
        ensure(s.snapshot?.connected&&!s.conflict&&!s.review,"请连接键盘并在 Studio 核对配置差异");
        ensure(s.dirty,"没有待保存的草稿");
        await s.save();
        await new Promise<void>(resolve=>setTimeout(resolve,0));
        return {...result(),verified:true};
      }
      ensure(op==="undo"?s.canUndo:s.dirty,"没有可撤销的编辑");
      flushSync(op==="undo"?s.undo:s.discard);
      return result();
    }
    let next=settings?.layout??s.layout,volume=settings?settings.volume:s.volume;
    const target=["action","append","insert","remove","move","macro"].includes(op)||(op==="commit"&&!settings&&!management);
    const patch=op==="patch"?r.value:op==="brightness"?{brightness:r.value}:{};
    let body:unknown=patch;
    if(target){
      ensure(!settings&&!management&&selection&&!selection.blocked&&action,"请先选中可编辑键位，或使用 edit bind 层号 键位 动作");
      const value=currentAction(r,[...steps]);
      body={layers:[{layer:s.pos+1,keys:{[selection.key]:value}}]};
    }else{
      ensure(!partial&&!s.editing,"当前按键仍有输入，请先用 edit commit 加入草稿");
      ensure(["commit","patch","brightness","volume","sleep","layer"].includes(op),"未知草稿操作");
    }
    if(op==="volume"||op==="sleep"){
      ensure(s.snapshot?.connected,"请连接键盘后调节设备设置");
      volume=await preference(op,r.value,volume);
    }else if(op!=="commit"||target){
      next=await invoke<Layout>("cli_stage",{before:next,patch:body,structure:op==="layer"?r.value:null,dry:!!dryRun});
    }
    checkedLayout(next);
    check();
    if(dryRun)return {revision:token,dryRun:true,edits:changes(s.layout,next,volume)};
    const hosts=await listHostActions();
    if(s.snapshot?.connected){
      const latest=await getLayers();
      ensure(latest.connected&&latest.generation===s.snapshot.generation,"键盘已变化，请重新读取 editor");
    }
    check();
    flushSync(()=>{
      settings?.close();management?.close();
      if(target)action?.done();
      s.refresh(hosts);
      if(!sameLayout(next,s.layout)||JSON.stringify(volume)!==JSON.stringify(s.volume))s.change(next,volume);
      if(op==="layer")s.focus(0,"");
    });
    return result();
  };
}

export function useCliDraft(state:State){
  const ref=useRef(state);
  useLayoutEffect(()=>{ref.current=state;});
  useEffect(()=>{
    if(!desktop||!state.enabled)return;
    let active=true;
    const handle=session(()=>ref.current);
    const stop=listen<string>("studio-editor",async({payload:id})=>{
      if(!active)return;
      try{
        const req=await invoke<Request|null>("cli_take",{id});
        if(!req)return;
        ensure(active,"编辑窗口已关闭");
        const data=await handle(req);
        await invoke("cli_reply",{id,data});
      }catch(e){await invoke("cli_reply",{id,error:e instanceof Error?e.message:String(e)});}
    });
    void stop.catch(()=>{});
    return ()=>{active=false;void stop.then(unlisten=>unlisten()).catch(()=>{});};
  },[state.enabled]);
}
