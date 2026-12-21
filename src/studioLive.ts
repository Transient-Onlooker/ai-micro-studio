import {useEffect,useSyncExternalStore} from "react";
import {invoke} from "@tauri-apps/api/core";
import {watchRelease,type UpdateTarget} from "./updateHints";
import {defaultConfig,type RuntimeStatus,type Config} from "./model";
import {initialLayout} from "./layers";
import type {LayerSnapshot} from "./layerBridge";
import {claudeSlots,workbuddySlots,desktop,type ClaudeSlots} from "./bridge";
import {version} from "../package.json";

export const previewMode=false;
export const compareBindings=false;
export type Connection="usb"|"bluetooth"|"offline";
type Agent="workbuddy"|"claude";
type Scene="idle"|"running"|"approval"|"done"|"error";
const scenes:Scene[]=["idle","idle","running","approval","done","error","idle"];
const events=new Set<()=>void>();
const slots:Partial<Record<Agent,ClaudeSlots>>={};
const empty=Array.from({length:6},(_,index)=>({index,id:null,pinned:false,session:null}));
let data={
  connection:"offline" as Connection, battery:null as number|null,firmware:"",studioVersion:version,
  scenario:"idle" as Scene,config:defaultConfig(),firmwarePending:false,
  updates:{app:false,firmware:false},hints:{app:"",firmware:""},
  snapshot:{layout:initialLayout(),connected:false,layer:1,generation:0,epoch:0,message:""} as LayerSnapshot,
};
export const getState=()=>data;
export function subscribe(f:()=>void){events.add(f);return ()=>{events.delete(f);};}
function emit(){events.forEach(f=>f());}
export const readSlots=(id:Agent)=>slots[id]??{slots:empty};
export function syncDevice(status:RuntimeStatus,snapshot:LayerSnapshot,config:Config){
  const layer=snapshot.layout.layers[snapshot.layer-1];
  const agent=layer?.agent==="workbuddy"?"workbuddy":layer?.agent==="claude-desktop"?"claude":null;
  const current=agent?slots[agent]:null;
  const slot=current?.slots.find(x=>x.id&&x.id===current.selected)??current?.slots[0];
  const transport=!desktop||status.transport?.toUpperCase().includes("USB")?"usb":
    /蓝牙|bluetooth|\bble\b/i.test(status.transport??"")?"bluetooth":"offline";
  data={...data,config,snapshot,connection:snapshot.connected?transport:"offline",
    battery:status.battery,firmware:status.firmware??"",scenario:scenes[slot?.session?.code??0]??"idle"};
  emit();
}
const connectedVersion=()=>data.connection==="offline"?"":data.firmware;
const revision={app:0,firmware:0};
function notice(kind:UpdateTarget,version:string,pending=data.firmwarePending){
  const show=!!version||(kind==="firmware"&&pending);
  if(data.hints[kind]===version&&data.updates[kind]===show&&data.firmwarePending===pending)return;
  data={...data,firmwarePending:pending,hints:{...data.hints,[kind]:version},updates:{...data.updates,[kind]:show}};
  emit();
}
function monitor(kind:UpdateTarget,currentFirmware:string|null){
  let started=0;
  return watchRelease(()=>{
    started=revision[kind];
    return invoke<string|null>("discover_update",{kind,currentFirmware});
  },version=>{
    if(started!==revision[kind]||(kind==="firmware"&&connectedVersion()!==currentFirmware))return;
    notice(kind,version??"");
  },kind==="firmware"?5000:12000);
}
export function useSessionFeed(){
  const firmware=useSyncExternalStore(subscribe,connectedVersion);
  useEffect(()=>{if(desktop)return monitor("app",null);},[]);
  useEffect(()=>{
    if(!desktop)return;
    notice("firmware","");
    if(firmware)return monitor("firmware",firmware);
  },[firmware]);
  useEffect(()=>{
    if(!desktop)return;
    let stopped=false,running=false;
    async function refresh(){
      if(running)return;
      running=true;
      const rows=await Promise.allSettled([workbuddySlots(),claudeSlots()]);
      running=false;
      if(stopped)return;
      rows.forEach((entry,i)=>{slots[i?"claude":"workbuddy"]=entry.status==="fulfilled"?entry.value:undefined;});
      data={...data};emit();
    }
    void refresh();
    const timer=setInterval(refresh,2500);
    return ()=>{stopped=true;clearInterval(timer);};
  },[]);
}
// 桌面和网页的连接只能由设备回读确认，不允许界面模拟一次连接。
export const setConnection=()=>{};
export const canInitialize=()=>false;
export const simulateTouch=()=>{};
export const setPreviewSlots=()=>{throw Error("当前只支持最近会话");};
// 手动操作优先于较早发出的后台请求。轮询旧快照不能抹掉新发现的版本。
export function updateNotice(kind:UpdateTarget,item:{phase:string;version:string;current:string}){
  revision[kind]++;
  if(kind==="firmware"&&item.phase==="pending"){notice(kind,item.version,true);return;}
  if(item.phase==="installed"||item.phase==="latest")notice(kind,"",kind==="firmware"?false:undefined);
  if(item.phase==="available"&&(kind==="app"||item.current===connectedVersion()))notice(kind,item.version,kind==="firmware"?false:undefined);
}
