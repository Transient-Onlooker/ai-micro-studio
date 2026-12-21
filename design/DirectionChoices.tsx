import {useEffect,useRef,useState} from "react";
import {ArrowClockwiseIcon as CW} from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import {ArrowCounterClockwiseIcon as CCW} from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import {ArrowUpIcon as Up} from "@phosphor-icons/react/dist/csr/ArrowUp";
import {ArrowDownIcon as Down} from "@phosphor-icons/react/dist/csr/ArrowDown";
import {ArrowLeftIcon as Left} from "@phosphor-icons/react/dist/csr/ArrowLeft";
import {ArrowRightIcon as Right} from "@phosphor-icons/react/dist/csr/ArrowRight";
import {CaretRightIcon as Next} from "@phosphor-icons/react/dist/csr/CaretRight";
import {CaretLeftIcon as Back} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {HandTapIcon as Press} from "@phosphor-icons/react/dist/csr/HandTap";
import {JoystickIcon as Joystick} from "@phosphor-icons/react/dist/csr/Joystick";
import type {SceneProps} from "../src/LayersPage";
import "./direction-choices.css";

const modes=[["A","方向标签"],["B","方位图"],["C","动作清单"]] as const;
export type DirectionMode=typeof modes[number][0];
const params=new URLSearchParams(window.parent.location.search);
const compare=params.has("compare") || params.has("direction");
const requested=modes.find(([id])=>id===params.get("direction")?.toUpperCase())?.[0];
const pref="ai-micro.preview.direction";
const glyphs:Record<string,typeof Up>={ENC_CW:CW,ENC_CCW:CCW,ENC_PRESS:Press,JOY_UP:Up,JOY_DOWN:Down,JOY_LEFT:Left,JOY_RIGHT:Right};

export function useDirectionChoices(s:SceneProps){
  const [preference,set]=useState<DirectionMode>(()=>{
    if(!compare)return "A";
    if(requested)return requested;
    try {return modes.find(([id])=>id===localStorage.getItem(pref))?.[0]??"A";}catch{return "A";}
  });
  const opened=useRef(!requested);
  useEffect(()=>{
    if(opened.current || !s.connected)return;
    opened.current=true;
    s.editControl(params.get("control")?.toUpperCase()==="JOY"?"JOY":"ENC");
  },[s.connected,s.editControl]);
  function select(next:DirectionMode){
    set(next);
    if(!requested)try{localStorage.setItem(pref,next);}catch{/* 仅本次预览 */}
  }
  const variant=compare?preference:"A";
  return {variant,select};
}

export function DirectionPicker({variant,select}:ReturnType<typeof useDirectionChoices>){
  if(!compare)return null;
  return <div className="dc-picker" role="group" aria-label="方向配置方案">
    <span>{modes.find(([id])=>id===variant)?.[1]}</span>
    {modes.map(([id,label])=><button key={id} aria-label={id+" "+label}
      title={id+" · "+label} aria-pressed={variant===id} onClick={()=>select(id)}>{id}</button>)}
  </div>;
}
export function DirectionGlyph({control}:{control:string}){
  return control==="ENC"?<CW/>:<Joystick/>;
}

type Item={id:string;title:string;action:string;tooltip?:string};
export function DirectionChoices({items,variant,selected,choose,detail,back}:{
  items:Item[];variant:DirectionMode;selected:number;choose:(i:number)=>void;detail:boolean;back:()=>void;
}){
  const knob=items.length===3;
  const actionLabel=(name:string)=>/^[↑↓←→]$/.test(name)?"方向键 "+name:name;
  const active=items[selected];
  const Active=glyphs[active.id];
  if(detail && variant!=="A")return <div className="dc-back">
    <button onClick={back} aria-label="返回方向选择"><Back/>{variant==="B"?"方位图":"动作清单"}</button>
    <strong><Active/>{active.title}</strong><span title={active.tooltip??active.action}>{actionLabel(active.action)}</span>
  </div>;
  // 旋转方向按空间位置排列，标签仍按原始动作索引赋值。
  const order=knob?[1,2,0]:[0,1,2,3];
  return <div className={"dc-options dc-"+variant} role="group" aria-label="方向" data-control={knob?"ENC":"JOY"}>
    {variant==="B" && (knob?
      <button className="dc-model" type="button" title="按下" aria-label="编辑旋钮按下" onClick={()=>choose(2)}><i/></button>:
      <div aria-hidden="true" className="dc-model"><i/></div>)}
    {order.map(i=>{
      const item=items[i],Glyph=glyphs[item.id];
      return <button key={item.id} data-id={item.id} aria-pressed={i===selected}
        aria-label={item.title} aria-description={item.action} title={item.tooltip??item.title+" · "+item.action}
        onClick={()=>choose(i)}>
        <span><Glyph/>{item.title}</span>
        <b>{actionLabel(item.action)}</b>{variant==="C"&&<Next/>}
      </button>;
    })}
  </div>;
}
