import {useEditorPart} from "../src/editorParts";
import {cliChord} from "../src/editorParts";
import { useEffect, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon as Reset } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { Keyboard, X } from "./icons";
import { keyOptions, modifierLabel, modifierOptions, ShortcutCapture, type Shortcut } from "../src/shortcuts";
import { decodeChord, encodeChord, type Steps } from "../src/layers";
import { compactKeys, emptyChord, filled, formatChord, groups, parseChord, parts, presets } from "./shortcut-input";
import "./shortcut-lab.css";

const styles=[["A","直接录入"],["B","鼠标拼键"],["C","常用组合"],["D","粘贴文本"]] as const;
type Method=typeof styles[number][0];
const params=new URLSearchParams(window.parent.location.search);
const compare=params.has("compare") || params.has("shortcut");

export function useShortcutMethod(){
  // 直接录入仅在对比时显式选择，旧的试用偏好不能让常规窗口开始捕获按键。
  const [choice,set]=useState<Method>(()=>
    styles.find(([id])=>id===params.get("shortcut")?.toUpperCase())?.[0]??"B");
  const method=compare?choice:"B";
  const picker=<div role="group" aria-label="快捷键录入方式" className="sc-picker">
    <span>{styles.find(([id])=>id===method)?.[1]}</span>
    {styles.map(([id,label])=><button type="button" key={id} aria-pressed={method===id} aria-label={id+" "+label}
      title={id+" · "+label} onClick={()=>set(id)}>{id}</button>)}
  </div>;
  return {method,picker:compare?picker:null};
}

interface InputProps {value:Shortcut; platform:string; change:(v:Shortcut)=>void}

function Keycaps({value,platform,change,held}:InputProps & {held?:Set<string>}){
  const keys=parts(value,platform);
  return <div className="sc-caps" data-count={keys.length>4?"many":"few"} aria-label="当前组合" role="group">
    {keys.map(({name,label,code,without})=><button key={name} disabled={!!held} data-down={held?.has(code)}
      title={held?name:"移除 "+name} aria-label={"移除 "+name} onClick={()=>change(without)}>
      {label}<X aria-hidden="true"/>
    </button>)}
    {!keys.length && <span>{held?"请按下快捷键":"尚未选择按键"}</span>}
  </div>;
}

function MouseKeys({value,platform,change}:InputProps){
  const [right,side]=useState(false);
  const [group,select]=useState(0);
  const [,count,codes]=groups[group];
  return <div className="sc-mouse">
    <div className="sc-mods">
      <div>{["左","右"].map((label,i)=><button key={label} aria-label={label+"侧修饰键"}
        aria-pressed={right===!!i} onClick={()=>side(!!i)}>{label}</button>)}</div>
      {modifierOptions.filter(m=>m.side===(right?"右":"左")).map(m=>{
        const name=modifierLabel(m,platform);
        return <button key={m.bit} aria-label={name} aria-pressed={!!(value.modifiers&m.bit)}
          onClick={()=>change({...value,modifiers:value.modifiers^m.bit})}>{name.slice(2)}</button>;
      })}
    </div>
    <div className="sc-filters">{groups.map(([label],i)=><button type="button" key={label}
      aria-pressed={group===i} onClick={()=>select(i)}>{label}</button>)}</div>
    <div className="sc-grid" data-letters={group===0} style={{gridTemplateColumns:"repeat("+count+",minmax(0,1fr))"}}>
      {codes.map(usage=>{
        const key=keyOptions.find(k=>k.usage===usage)!;
        const selected=value.keys.includes(usage);
        const full=!selected && value.keys.length>=6;
        return <button key={usage} type="button" aria-label={key.label} title={full?"普通按键最多 6 个":key.label}
          aria-pressed={selected} disabled={full}
          onClick={()=>change({...value,keys:selected?value.keys.filter(k=>k!==usage):[...value.keys,usage]})}>
          {compactKeys[usage]??key.label.replace("小键盘 ","")}
        </button>;
      })}
    </div>
  </div>;
}

export function ShortcutLab({initial,platform,method,apply,applyLabel="应用到草稿"}:{
  applyLabel?:string;
  initial?:string;platform:string;method:Method;apply:(steps:Steps)=>void;
}){
  const [before]=useState(()=>initial?decodeChord(initial):emptyChord());
  const [value,set]=useState(before);
  const [text,write]=useState(()=>formatChord(before,platform));
  const [issue,warn]=useState("");
  const [preview,show]=useState<Shortcut|null>(null);
  const capture=useRef<ShortcutCapture|null>(null);
  const surface=useRef<HTMLButtonElement>(null);
  const recorder=method==="A";
  const recording=recorder && !!preview;
  useEditorPart("shortcut",{chord:cliChord(preview??value),invalid:method==="D"&&!!issue});
  function stop(message=""){
    capture.current=null;show(null);warn(message);
  }
  function start(){
    capture.current=new ShortcutCapture();
    show(emptyChord());warn("");surface.current?.focus({preventScroll:true});
  }
  function change(next:Shortcut){
    stop();set(next);write(formatChord(next,platform));
  }
  useEffect(()=>{
    if(method==="A" && !filled(value))start();
    else {stop();write(formatChord(value,platform));}
    return ()=>{capture.current=null;};
  },[method]);
  useEffect(()=>{
    const cancel=()=>{if(capture.current)stop("录入已取消，原组合已保留");};
    window.addEventListener("blur",cancel);
    return ()=>window.removeEventListener("blur",cancel);
  },[]);
  const selected=method==="D" && issue?emptyChord():value;
  const caps=<Keycaps value={recording?preview!:selected} platform={platform} change={change}
    held={recording?capture.current?.held:undefined}/>;
  return <div className="combo-shortcut sc-lab" data-method={method}>
    <div className="sc-body" key={method}>
      {recorder?<div className="sc-direct" data-recording={recording}>
        <button className="sc-record" ref={surface} aria-label={filled(value)?"重新录入":"录入快捷键"}
          onClick={start} onBlur={()=>{if(capture.current)stop();}}
          onKeyDown={e=>{
            const reader=capture.current;
            if(!reader)return;
            e.preventDefault();e.stopPropagation();
            if(e.nativeEvent.isComposing||e.key==="Process"){stop("请结束输入法组字后重新录入");return;}
            if(e.repeat)return;
            if(!e.code){stop("此按键无法识别，可用 B 鼠标拼键");return;}
            try {
              reader.down(e.code);
              const active=[e.ctrlKey,e.shiftKey,e.altKey,e.metaKey];
              if(active.some((pressed,i)=>pressed && !(reader.chord.modifiers & ((1<<i)|(16<<i))))) {
                stop("请先松开修饰键，再重新录入");return;
              }
              show({...reader.chord,keys:[...reader.chord.keys]});
            }catch(error){stop(error instanceof Error?error.message:"请重新录入");}
          }}
          onKeyUp={e=>{
            const reader=capture.current;
            if(!reader)return;
            e.preventDefault();e.stopPropagation();
            const next=reader.up(e.code);
            if(next){change(next);surface.current?.blur();}
            else show({...reader.chord,keys:[...reader.chord.keys]});
          }}>
          <Keyboard/>{recording?"正在录入":filled(value)?"重新录入":"录入快捷键"}
        </button>
        {caps}
        <div className="sc-tip" role="status">{issue || (recording?"全部松开后完成 · Esc 取消":filled(value)?"点击键帽可移除单个按键":"点击上方按钮开始录入")}</div>
      </div>:<>
        {caps}
        {method==="B"?<MouseKeys value={value} change={change} platform={platform}/>:
        method==="C"?<div className="sc-presets">
          {presets(platform).map(([name,label])=>{
            const next=parseChord(label);
            return <button key={name} aria-label={name+" "+label} aria-pressed={encodeChord(next)===encodeChord(value)}
              onClick={()=>change(next)}><span>{name}</span><small>{label}</small></button>;
          })}
        </div>:<div className="sc-text">
          <label htmlFor="sc-input">粘贴或输入组合键</label>
          <input id="sc-input" autoComplete="off" spellCheck={false} maxLength={180} placeholder="例如 Ctrl + Shift + S"
            value={text} aria-invalid={!!issue} onFocus={e=>e.target.select()} onChange={e=>{
              const input=e.target.value;write(input);
              try{set(input.trim()?parseChord(input):emptyChord());warn("");}
              catch(err){warn(err instanceof Error?err.message:"请检查按键名称");}
            }}/>
          <span className="sc-tip" role="status" data-error={!!issue}>{issue || "用 + 连接按键，也支持 ⌘、⇧、⌥ 和 ⌃"}</span>
        </div>}
      </>}
    </div>
    <div className="sc-footer">
      {recording?<button className="sc-secondary" onMouseDown={e=>e.preventDefault()} onClick={()=>{stop();surface.current?.blur();}}>取消录入</button>:
        <button className="sc-secondary" disabled={!filled(value)&&!issue} onClick={()=>change(emptyChord())}>清空</button>}
      {!recording && filled(before) && (issue || encodeChord(value)!==encodeChord(before)) &&
        <button className="sc-secondary" onClick={()=>change(before)}><Reset/>还原</button>}
      <button className="btn primary" disabled={recording||!filled(selected)} onClick={()=>apply([encodeChord(value)])}>{applyLabel}</button>
    </div>
  </div>;
}
