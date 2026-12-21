import {pluginLabel} from "../src/layerLabels";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readSlots } from "./simulator";
import { JoystickIcon } from "@phosphor-icons/react/dist/csr/Joystick";
import { HandTapIcon } from "@phosphor-icons/react/dist/csr/HandTap";
import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { Check, ChatCircleDots, Keyboard, MagnifyingGlass } from "./icons";
import { binding, gestures, labels } from "./actions";
import { keyPrints } from "../src/LayersKeys";
import type { SceneProps } from "../src/LayersPage";
import "./key-peek.css";

const modes = [
  ["near","A","键旁浮卡"],
  ["strip","B","底部速查条"],
  ["side","C","右侧速查卡"],
] as const;
type Mode = typeof modes[number][0];
const preference = "ai-micro.preview.key-peek";
const params = new URLSearchParams(window.parent.location.search);
const compare = params.has("compare");
const query = compare ? params.get("peek") : null;

export function usePeek() {
  const [mode, select] = useState<Mode>(() => {
    if (!compare) return "near";
    let saved = query;
    try { saved ??= localStorage.getItem(preference); } catch { /* 无存储权限时使用键旁浮卡。 */ }
    return modes.find(([id]) => id === saved)?.[0] ?? "near";
  });
  const [notice, announce] = useState(false);
  useEffect(() => {
    if (!compare) return;
    try { if (!query) localStorage.setItem(preference, mode); } catch { /* 仅当前窗口生效。 */ }
    if (!notice) return;
    const timer = window.setTimeout(() => announce(false), 1050);
    return () => window.clearTimeout(timer);
  }, [mode,notice]);
  useEffect(() => {
    if (!compare) return;
    function cycle(e: KeyboardEvent) {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== "KeyQ" || e.repeat ||
          e.defaultPrevented || e.isComposing || document.querySelector("dialog[open], [hidden] .with-scene") ||
          (e.target as Element)?.closest("input,textarea,select,[contenteditable],.shortcut-recorder")) return;
      e.preventDefault();
      select(current => modes[(modes.findIndex(([id]) => id === current)+1)%modes.length][0]);
      announce(true);
    }
    // 只把鼠标移入模拟键盘时，键盘焦点可能还在预览外框。
    const shell = window.parent.document;
    document.addEventListener("keydown",cycle);
    if(shell !== document) shell.addEventListener("keydown",cycle);
    return () => {
      document.removeEventListener("keydown",cycle);
      shell.removeEventListener("keydown",cycle);
    };
  },[]);
  if (!compare) return {mode: "near" as const, select, banner: null};
  const [,letter,name] = modes.find(([id]) => mode === id)!;
  return {mode, select, banner: notice && <span role="status" className="peek-notice">{letter} · {name}</span>};
}
export type PeekSettings = ReturnType<typeof usePeek>;

export function PeekOptions({mode, select}: PeekSettings) {
  const [expanded, toggle] = useState(false);
  if (!compare) return null;
  return <div className="bar-options peek-options">
    <button aria-expanded={expanded} aria-label="悬停速查" onClick={() => toggle(!expanded)}>
      <MagnifyingGlass/>悬停速查 <kbd>Alt + Q</kbd>
    </button>
    {expanded && <div role="group" aria-label="选择速查方式">
      {modes.map(([id,letter,name]) => <button key={id} aria-pressed={mode === id} onClick={() => select(id)}>
        <span>{letter}</span>{name}{mode === id && <Check aria-hidden="true"/>}
      </button>)}
    </div>}
  </div>;
}

// 与编辑页同源，只显示动作名称。文本、命令和路径等正文不出现在悬浮提示中。
function describe(s: SceneProps, key: string) {
  const layer=s.layout.layers[s.pos];
  const session=layer.sessions && /^K0[1-6]$/.test(key);
  const title=labels[key] ?? (session ? "会话键" : "功能键");
  const rows: [string,string][] = [];
  if (key === "TOUCH") {
    rows.push(["双击","下一启用层"],["三击","回到第一层"],["长按 3 秒","蓝牙通道设置"]);
  } else if (session) {
    const index=Number(key.slice(1))-1;
    const agent=layer.agent==="workbuddy"?"workbuddy":layer.agent==="claude-desktop"?"claude":null;
    const title=agent?readSlots(agent).slots[index]?.session?.title:null;
    rows.push(["单击",title || "会话 "+(index+1)],["双击","不适用"],["长按","不适用"]);
  } else {
    for (const [id,gesture] of gestures(key)) {
      const action=binding(layer,id,s.config,s.hosts,s.platform);
      let name=action.name;
      if(action.kind==="macro") name=action.steps.length>1 ? action.steps.length+" 步宏" : name.replaceAll(" + ","+");
      rows.push([gesture,name]);
    }
  }
  // 原生方向由 Codex 处理，未定义具体快捷键时合并相同的说明。
  if ((key==="JOY" || key==="ENC") && rows.length===gestures(key).length &&
      rows.every(([,value])=>value===pluginLabel)) {
    rows.splice(0,rows.length,[key==="JOY"?"上下左右":"旋转和按下",pluginLabel]);
  }
  return {title,rows,session};
}

function useHoveredKey(stage: HTMLElement | null) {
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useLayoutEffect(()=>{
    if(!stage)return;
    let timer=0;
    let active:HTMLElement|null=null;
    let last=0;
    const buttons=stage.querySelectorAll<HTMLElement>(".l-board .key-hit");
    const hide=()=>{
      window.clearTimeout(timer);
      timer=0;
      if(active)last=performance.now();
      active=null;
      setTarget(null);
    };
    const show=(el:HTMLElement)=>{
      if(document.querySelector("dialog[open],.ps-menu,[hidden] .with-scene") || !el.isConnected)return;
      active=el;
      setTarget(el);
    };
    const over=(e:PointerEvent)=>{
      if(e.pointerType==="touch" || e.buttons)return;
      const key=e.currentTarget as HTMLElement;
      hide();
      timer=window.setTimeout(()=>{timer=0;show(key);},last && performance.now()-last<160?85:300);
    };
    const focus=(e:FocusEvent)=>{
      const key=e.currentTarget as HTMLElement;
      if(key.matches(":focus-visible")){hide();show(key);}
    };
    const escape=(e:KeyboardEvent)=>{
      if(e.key==="Escape" && (active || timer)){
        e.preventDefault();hide();
      }
    };
    buttons.forEach(key=>{
      key.removeAttribute("title");
      key.addEventListener("pointerenter",over);
      key.addEventListener("pointerleave",hide);
      key.addEventListener("focus",focus);
      key.addEventListener("blur",hide);
    });
    const shell=window.parent.document;
    if(shell!==document)shell.addEventListener("keydown",escape,true);
    document.addEventListener("keydown",escape,true);
    document.addEventListener("pointerdown",hide,true);
    window.addEventListener("blur",hide);
    return ()=>{
      window.clearTimeout(timer);
      buttons.forEach(key=>{
        key.setAttribute("title",key.getAttribute("aria-label")??"");
        key.removeEventListener("pointerenter",over);
        key.removeEventListener("pointerleave",hide);
        key.removeEventListener("focus",focus);
        key.removeEventListener("blur",hide);
      });
      if(shell!==document)shell.removeEventListener("keydown",escape,true);
      document.removeEventListener("keydown",escape,true);
      document.removeEventListener("pointerdown",hide,true);
      window.removeEventListener("blur",hide);
    };
  },[stage]);
  return target;
}

export function KeyPeek({s,mode}:{s:SceneProps; mode:Mode}) {
  const [stage, root]=useState<HTMLElement|null>(null);
  const marker=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>root(marker.current!.parentElement),[]);
  const layer=s.layout.layers[s.pos];
  const target=useHoveredKey(stage);
  // 草稿撤销时 React 会重新填充部分原生 title，避免与自定义提示叠加。
  useLayoutEffect(()=>{
    stage?.querySelectorAll(".l-board .key-hit[title]").forEach(el=>el.removeAttribute("title"));
  },[stage,layer,s.hosts,s.config]);
  const ref=useRef<HTMLDivElement>(null);
  const key=target?.dataset.key;
  useLayoutEffect(()=>{
    const tip=ref.current;
    if(!target || !tip || !stage)return;
    const board=stage.querySelector(".l-board")!;
    const bar=stage.parentElement!.querySelector(".l-list .l-tab[data-selected=true]")!;
    target.setAttribute("aria-describedby",tip.id);
    const place=()=>{
      const a=target.getBoundingClientRect(), b=board.getBoundingClientRect(), r=stage.getBoundingClientRect();
      const room=innerWidth-b.right;
      if(mode==="side") tip.style.maxWidth=room>=158?Math.floor(room-20)+"px":"";
      const w=tip.offsetWidth, h=tip.offsetHeight;
      const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(v,max));
      let x:number,y:number;
      if(mode==="strip"){
        x=b.left+(b.width-w)/2;
        y=(b.bottom+bar.getBoundingClientRect().top-h)/2;
      }else if(mode==="side" && room>=w+18){
        x=b.right+(innerWidth-b.right-w)/2;
        y=b.top+(b.height-h)/2;
      }else{
        const left=a.left+a.width/2<b.left+b.width/2;
        const dir=left && a.left>=w+22?"left":!left && innerWidth-a.right>=w+22?"right":a.left>innerWidth-a.right?"left":"right";
        x=dir==="left"?a.left-w-14:a.right+14;
        y=clamp(a.top+(a.height-h)/2,r.top,Math.max(r.top,r.bottom-h));
        tip.dataset.edge=dir;
      }
      tip.style.left=Math.round(clamp(x,8,innerWidth-w-8)-r.left)+"px";
      tip.style.top=Math.round(clamp(y,4,innerHeight-h-4)-r.top)+"px";
    };
    place();
    const observer=new ResizeObserver(place);
    for(const el of [stage,board,bar,tip])observer.observe(el);
    window.addEventListener("resize",place);
    return ()=>{
      target.removeAttribute("aria-describedby");
      observer.disconnect();
      window.removeEventListener("resize",place);
    };
  },[stage,target,mode,layer]);
  const {title,rows,session}=key?describe(s,key):{title:"",rows:[],session:false};
  const Glyph=key==="JOY"?JoystickIcon:key==="ENC"?ArrowClockwiseIcon:key==="TOUCH"?HandTapIcon:session?ChatCircleDots:Keyboard;
  return <>
    <span hidden ref={marker}/>
    {key && <div key={key+mode} id="key-peek" ref={ref} className="key-peek" data-peek={mode} role="tooltip">
      <div className="peek-id">
        <span className="peek-glyph">{keyPrints[key]?<img src={"/keycaps/"+keyPrints[key]+".svg"} alt=""/>:<Glyph/>}</span>
        <strong>{title}</strong>
        {key.startsWith("K") && mode!=="strip" && <small>{key}</small>}
        {mode==="side" && <span className="peek-layer">{layer.name}</span>}
      </div>
      <div className="peek-rows">
        {rows.map(([gesture,value])=><div key={gesture} data-muted={value==="未分配" || value==="不适用"}>
          <span>{gesture}</span><b>{value}</b>
        </div>)}
      </div>
    </div>}
  </>;
}
