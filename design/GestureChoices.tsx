import { useState } from "react";
import { CaretRightIcon as Next } from "@phosphor-icons/react/dist/csr/CaretRight";
import "./gesture-choices.css";

const options=[
  ["A","双行标签"],["B","微型键帽"],["C","纵向列表"],["D","盘内选择"],
] as const;
type Variant=typeof options[number][0];
const prefKey="ai-micro.preview.gesture";
const params=new URLSearchParams(window.parent.location.search);
const compare=params.has("compare") || params.has("gesture");
const requested=params.get("gesture")?.toUpperCase();

export function useGestureChoices(){
  const [preference,set]=useState<Variant>(()=>{
    if(!compare)return "A";
    let initial=requested || undefined;
    try {initial??=localStorage.getItem(prefKey)??"A";} catch { /* 禁止存储时使用默认方案 */ }
    return options.find(([id])=>id===initial)?.[0]??"A";
  });
  const variant=compare?preference:"A";
  const select=(id:Variant)=>{
    set(id);
    try {localStorage.setItem(prefKey,id);} catch { /* 只在当前窗口预览 */ }
  };
  const picker=<div className="gs-picker" role="group" aria-label="按法布局对比">
    <span>{options.find(([id])=>id===variant)?.[1]}</span>
    {options.map(([id,name])=><button key={id} type="button" title={id+" · "+name}
      aria-label={id+" "+name} aria-pressed={id===variant} onClick={()=>select(id)}>{id}</button>)}
  </div>;
  return {variant,picker:compare?picker:null};
}

// 四个方案共用同一组按法和选择状态。动作名称来自编辑层，不展开文本、命令或路径。
export function GestureChoices({items,selected,onSelect}:{
  items:{id:string;title:string;action:string;tooltip?:string}[];selected:number;onSelect:(index:number)=>void;
}){
  return <div className="gs-tabs" role="group" aria-label="触发方式">
    {items.map(({id,title,action,tooltip},i)=><button key={id} type="button"
      aria-label={title} aria-description={action} title={tooltip??title+" · "+action}
      data-empty={action==="未分配"} aria-pressed={selected===i}
      onClick={()=>{if(selected!==i)onSelect(i);}}>
      <span className="gs-label"><i aria-hidden="true"/>{title}</span>
      <span className="gs-value">{action}</span>
      <Next aria-hidden="true"/>
    </button>)}
  </div>;
}
