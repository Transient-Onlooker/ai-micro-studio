import {useLayoutEffect} from "react";
import {keyOptions,type Shortcut} from "./shortcuts";
import {decodeChord,type Layout} from "./layers";
import type {VolumeEdit} from "./DeviceVolumeControl";

type Parts={
  selection:{key:string;gesture:string;blocked:boolean;select:(id:string)=>void};
  action:{page:string;input?:string;query?:string;done:()=>void};
  shortcut:{chord:string;invalid:boolean};
  macro:{steps:unknown[];index:number;step?:{kind:string;at:number;replace:boolean};input?:string;playing:boolean};
  settings:{section:string;blocked:boolean;layout:Layout;volume:VolumeEdit|null;changed:boolean;close:()=>void};
  management:{layer:number;name?:string;blocked:boolean;close:()=>void};
};
// 单个主窗口仅注册已挂载的面板。子编辑器每次提交渲染后更新，避免读到上一次按键的闭包。
export const parts:Partial<Parts>={};
export function useEditorPart<K extends keyof Parts>(name:K,value:Parts[K]|undefined){
  useLayoutEffect(()=>{
    if(!value)return;
    parts[name]=value;
    return ()=>{if(parts[name]===value)delete parts[name];};
  });
}
export function cliChord({modifiers,keys}:Shortcut){
  const mods=["Ctrl","Shift","Alt","Win","RCtrl","RShift","RAlt","RWin"].filter((_,i)=>modifiers&(1<<i));
  return [...mods,...keys.map(code=>keyOptions.find(k=>k.usage===code)?.key)].join("+");
}
export function cliStep(step:unknown){
  return typeof step==="string"&&/^[0-9a-f]{14}$/i.test(step)?cliChord(decodeChord(step)):step;
}
