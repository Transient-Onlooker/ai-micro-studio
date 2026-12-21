import {useRef, useState, type PointerEvent} from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { SpeakerSlashIcon } from "@phosphor-icons/react/dist/csr/SpeakerSlash";
import { AppWindowIcon } from "@phosphor-icons/react/dist/csr/AppWindow";
import { GridFourIcon } from "@phosphor-icons/react/dist/csr/GridFour";
import { StepsIcon } from "@phosphor-icons/react/dist/csr/Steps";
import { Keyboard, LinkSimple, ChatCircleDots, TextT, SpeakerHigh, TerminalWindow } from "./icons";
import type { Entry } from "./actions";
import "./dial.css";

export type Sector = readonly [string,string,typeof Keyboard];
// Studio 与官网使用相同的分类顺序、图标和扇区位置。
export const actionGroups=[
  ["shortcut","快捷键",Keyboard],["apps","应用程序",AppWindowIcon],
  ["writing","文本输入",TextT],["macro","动作宏",StepsIcon],
  ["system","系统控制",SpeakerHigh],["advanced","高级操作",TerminalWindow],
] as const satisfies readonly Sector[];
const quickActions=[
  ["macro","快捷键",Keyboard], ["mute","静音",SpeakerSlashIcon],
  ["app","打开应用",AppWindowIcon], ["text","输入文本",TextT],
  ["all","全部动作",GridFourIcon], ["url","打开网址",LinkSimple],
  ["prompt","提示词",ChatCircleDots], ["default","恢复默认",ArrowCounterClockwiseIcon],
] as const;
function point(deg:number,r:number){
  const angle=deg*Math.PI/180;
  return [180+Math.sin(angle)*r,180-Math.cos(angle)*r];
}
function sectorPath(i:number,angle:number){
  const start=(i-.5)*angle+.26, end=(i+.5)*angle-.26;
  return "M"+point(start,163)+" A163 163 0 0 1 "+point(end,163)+" L"+point(end,82)+" A82 82 0 0 0 "+point(start,82)+"Z";
}

type Props={name:string; active:string; items:Entry[]; choose:(entry:Entry)=>void; more:()=>void;
  sectors?:readonly Sector[]; hint?:string; tooltip?:string; disabledHint?:(id:string)=>string; translate?:(text:string)=>string};
export function ActionDial({name,active,items,choose,more,sectors=quickActions,hint="按住滑选",tooltip,disabledHint,translate=t=>t}:Props){
  const [over,hover]=useState(-1);
  const [held,hold]=useState(false);
  const pointer=useRef<number|null>(null);
  const dial=useRef<HTMLDivElement>(null);
  const count=sectors.length,angle=360/count;
  const selected=active==="default"?-1:sectors.findIndex(([id])=>id===active);
  const lit=over<0?selected:over;
  const Icon=sectors[lit]?.[2];

  const unavailable=(i:number)=>sectors[i]?disabledHint?.(sectors[i][0])||undefined:undefined;
  function apply(i:number){
    if(unavailable(i))return;
    hover(-1);
    const entry=items.find(item=>item.id===sectors[i][0]);
    if(entry)choose(entry);else more();
  }
  // 以中心为起点，回到内圈或移出外圈即可取消，不按悬停位置直接修改。
  function hit(e:PointerEvent){
    const b=dial.current!.getBoundingClientRect();
    const dx=e.clientX-b.x-b.width/2,dy=e.clientY-b.y-b.height/2;
    const distance=Math.hypot(dx,dy)/b.width;
    if(distance<.218 || distance>.506)return -1;
    return (Math.round(Math.atan2(dx,-dy)*count/(2*Math.PI))+count)%count;
  }
  function end(){
    pointer.current=null;hold(false);hover(-1);
  }
  return <div ref={dial} className="orbit" data-held={held} role="group" aria-label={translate("环形指令盘")}
    onPointerLeave={()=>{if(!held)hover(-1);}}
    onPointerMove={e=>{if(!held || e.pointerId===pointer.current)hover(hit(e));}}
    onPointerDown={e=>{
      if(e.button!==0 || pointer.current!==null || unavailable(hit(e)))return;
      pointer.current=e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);hold(true);hover(hit(e));
    }}
    onPointerCancel={end} onLostPointerCapture={end}
    onPointerUp={e=>{
      if(e.pointerId!==pointer.current)return;
      const i=hit(e);end();if(i>=0)apply(i);
    }}
    onKeyDown={e=>{
      if(e.key==="Escape" && held){e.preventDefault();end();return;}
      if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
      e.preventDefault();
      const move=e.key==="ArrowRight" || e.key==="ArrowDown"?1:count-1;
      let next=over<0?0:(over+move)%count;
      for(let n=0;n<count&&unavailable(next);n++)next=(next+move)%count;
      dial.current?.querySelectorAll("button")[next]?.focus();
    }}>
    <svg viewBox="0 0 360 360" className="orbit-face" aria-hidden="true">
      {sectors.map(([id],i)=><path key={id} d={sectorPath(i,angle)} className="orbit-sector" data-disabled={!!unavailable(i)} data-selected={i===selected} data-lit={lit===i}/>)}
    </svg>
    {sectors.map(([id,title,Glyph],i)=>{
      const [x,y]=point(angle*i,122);
      return <button key={id} type="button" data-sector={id} aria-label={translate(title)} aria-pressed={i===selected}
        disabled={!!unavailable(i)} title={unavailable(i)} aria-description={unavailable(i)}
        style={{left:x/3.6+"%",top:y/3.6+"%"}} data-lit={i===lit}
        onFocus={()=>hover(i)} onBlur={()=>hover(-1)} onClick={e=>{if(!e.detail)apply(i);}}>
        <Glyph weight="regular"/>{title==="Claude Code"?"Claude":translate(title)}
      </button>;
    })}
    <div className="orbit-core" title={over<0&&!held?tooltip:undefined}>
      {Icon && <Icon/>}<strong>{over>=0?translate(sectors[over][1]):name}</strong>
      <span>{unavailable(over)||translate(held?(over>=0?"松开选择":"松开取消"):over>=0?"点击选择":hint)}</span>
    </div>
  </div>;
}
