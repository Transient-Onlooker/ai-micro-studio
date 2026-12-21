import { useEffect, useState } from "react";
import { PencilSimpleIcon as Pencil } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { ArrowsLeftRightIcon as Switch } from "@phosphor-icons/react/dist/csr/ArrowsLeftRight";
import { ArrowBendUpLeftIcon as Back } from "@phosphor-icons/react/dist/csr/ArrowBendUpLeft";
import { HandTapIcon as Touch } from "@phosphor-icons/react/dist/csr/HandTap";
import { Keyboard, Check, X } from "./icons";
import type { SceneProps } from "../src/LayersPage";
import { simulateTouch } from "./simulator";
import "./layer-status.css";

const choices = [
  ["tab", "A", "层栏直切"],
  ["header", "B", "顶部对照"],
  ["pair", "C", "双向选择"],
  ["quiet", "D", "极简提示"],
] as const;
type Style = typeof choices[number][0];
const storage = "ai-micro.preview.layer-status";
const params = new URLSearchParams(window.parent.location.search);
const query = params.get("indicator");
const compare = params.has("compare") || params.has("indicator");

export function useLayerStatus() {
  const [preference, select] = useState<Style>(() => {
    if (!compare) return "quiet";
    let pref = query || null;
    try { pref ??= localStorage.getItem(storage); } catch { /* 使用默认样式 */ }
    return choices.find(([id]) => id === pref)?.[0] ?? "tab";
  });
  const style = compare ? preference : "quiet";
  const [notice, show] = useState("");
  useEffect(() => {
    try { if (compare && !query) localStorage.setItem(storage,style); } catch { /* 仅在当前预览中切换 */ }
    if(!notice)return;
    const timer = window.setTimeout(() => show(""),notice==="style"?1000:2200);
    return () => window.clearTimeout(timer);
  },[style,notice]);
  useEffect(() => {
    if (!compare) return;
    const cycle = (e: KeyboardEvent) => {
      if(!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.code!=="KeyL" || e.repeat ||
        e.isComposing || e.defaultPrevented || document.querySelector("dialog[open], [hidden] .with-scene") ||
        (e.target as Element)?.closest("input,textarea,select,[contenteditable],.shortcut-recorder")) return;
      e.preventDefault();
      select(value => choices[(choices.findIndex(([id])=>value===id)+1)%choices.length][0]);
      show("style");
    };
    const outer = window.parent.document;
    document.addEventListener("keydown",cycle);
    if(outer!==document)outer.addEventListener("keydown",cycle);
    return () => {
      document.removeEventListener("keydown",cycle);
      outer.removeEventListener("keydown",cycle);
    };
  },[]);
  const [,letter,label]=choices.find(([id])=>style===id)!;
  return {style,select,show,banner: notice && <span className="peek-notice ls-notice" role="status">
    {notice==="style" ? letter+" · "+label : notice}
  </span>};
}

export type StatusChoice = ReturnType<typeof useLayerStatus>;
export function StatusOptions({choice,online,close}:{choice:StatusChoice;online:boolean;close:()=>void}){
  const [expanded,open]=useState(false);
  if (!compare) return null;
  return <div className="bar-options ls-options">
    <button aria-label="切层提示" aria-expanded={expanded} onClick={()=>open(!expanded)}><Switch/>切层提示<kbd>Alt + L</kbd></button>
    {expanded && <>
      <div role="group" aria-label="切层提示样式">
        {choices.map(([id,letter,name])=><button key={id} aria-pressed={id===choice.style} onClick={()=>choice.select(id)}>
          <span>{letter}</span>{name}{id===choice.style && <Check aria-hidden="true"/>}
        </button>)}
      </div>
      <button className="ls-simulate" disabled={!online} onClick={()=>{close();simulateTouch(2);}}><Touch/>模拟双击切层</button>
    </>}
  </div>;
}

// 设备层号只指向已保存的布局。草稿重排后用同一 Agent 或唯一同名快捷键层对应，不能按槽位猜测。
export function activeTab(s:SceneProps) {
  const live=s.current;
  if(!s.connected || !live)return -1;
  if(!s.dirty)return s.livePos;
  const matches=s.layout.layers.map((l,i)=>l.agent===live.agent && (live.agent || l.name===live.name)?i:-1).filter(i=>i>=0);
  return matches.length===1 ? matches[0] : -1;
}

export function layerSummary(s:SceneProps,indicator:StatusChoice){
  const {style}=indicator;
  const quiet=style==="quiet";
  const actual=activeTab(s);
  const edited=s.layout.layers[s.pos];
  const online=s.connected && !!s.current;
  const title=(name:string,i:number)=>s.layout.layers.filter(l=>l.name===name).length>1 ? (i+1)+" · "+name : name || "未命名";
  const current=title(s.current?.name??"",s.livePos);
  const target=title(edited.name,s.pos);
  const different=online && (actual!==s.pos || s.current?.name!==edited.name || !edited.enabled);
  const reason=!edited.enabled?"此层已停用":s.conflict?"请先核对差异":
    actual===s.pos && s.current?.name!==edited.name?"名称待保存":s.dirty?"保存后可切换":"";
  const canReturn=actual>=0 && actual!==s.pos && s.layout.layers[actual].enabled;
  const switchTo=(short:boolean)=>s.activate ?
    <button className="ls-switch" onClick={s.activate} disabled={s.busy} title={"让键盘切到 "+target}
      aria-label={"键盘切到 "+target}><Keyboard/><b>{short?"切到此层":"切到 "+target}</b></button> :
    <span className="ls-reason" title={reason} role="status">{reason}</span>;
  const status=<div className="l-connection ls-status" role="status" aria-live="polite" aria-atomic="true">
    {s.busy ? "正在同步…" : !online ? <span>键盘已断开 · {s.dirty?<span>离线草稿</span>:"离线编辑"}</span> :
      <span className="ls-live" title={"键盘正在使用 "+current}><i className="l-live"/>{style==="header" && different ? "生效层" : "键盘正在使用"} <b>{current}</b></span>}
    {!quiet && !s.busy && different && <span className="ls-edit" title={"正在编辑 "+target}><Pencil/>{style==="header" ? "编辑层" : "正在编辑"} <b>{target}</b></span>}
  </div>;
  const header=<div className="ls-head" data-indicator={style} data-split={!quiet && different && !s.busy}>
    {status}
    {different && !s.busy && style==="header" && switchTo(false)}
  </div>;
  const action = different && !s.busy && style==="tab" ?
    <div className="ls-bubble">{switchTo(true)}</div> : null;
  const pair=different && !s.busy && style==="pair" ?
    <div className="ls-pair" role="group" aria-label="选择要对齐的层">
      {canReturn && <button title={"回到 "+current+" 编辑，键盘保持不变"} aria-label={"回到 "+current+" 编辑"} disabled={s.busy}
        onClick={()=>s.editLayer(actual)}><Back/><b>编辑 {current}</b></button>}
      {switchTo(false)}
    </div>:null;
  const blocked=!online?"键盘已断开":reason || "键盘正在使用此层";
  const onLayerDoubleClick=quiet ? ()=>{if(s.activate)s.activate();else indicator.show(blocked);} : undefined;
  const saved=quiet && s.saved;
  const offer=saved && saved.pos===s.pos && different && !!s.activate;
  const toast=saved && <div className="ls-saved" role="status">
    <Check aria-hidden="true"/>
    <span>{!different?"已保存到键盘":<>
      {saved.onlyLayer?target+" 已保存":"配置已保存"}，键盘{saved.kept?"仍在":"正在"}使用 {current}
    </>}</span>
    {offer && <button className="ls-apply" onClick={s.activate} title={"切到 "+target}>切到 {target}</button>}
    <button aria-label="关闭提示" className="l-icon" onClick={s.dismissNotice}><X/></button>
  </div>;
  return {header, actual, message:saved?null:s.message, navigation:s.navigation(actual,action,toast || pair,onLayerDoubleClick)};
}
