import {translateText} from "../src/i18n";
import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { FileArrowUpIcon as Import } from "@phosphor-icons/react/dist/csr/FileArrowUp";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { CaretRightIcon as Next } from "@phosphor-icons/react/dist/csr/CaretRight";
import { ArrowLeftIcon as Back } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { Check, Keyboard, ChatCircleDots, TerminalWindow, Stack } from "./icons";
import { Modal } from "../src/Modal";
import type { CommunityEntry } from "../src/community";
import type { AddLayerProps } from "../src/LayersPage";
import { bytes, layerPresets, needsStudioForAgent, type Layer } from "../src/layers";
import { actionLabel } from "../src/layerLabels";
import "./add-layer.css";

// 诊断入口可指定一次预选，底部加号仍使用原默认预设。
export const SuggestedAgent=createContext<{agent:Layer["agent"];suggest:(id:Layer["agent"])=>void}>({agent:"",suggest:()=>{}});
// 网页编辑器不读取桌面插件和配对信息。
export const CommunityLayers=createContext<{
  presets:Layer[];
  entries:CommunityEntry[];
  register:(done:(id:Layer["agent"])=>void)=>void;
} | null>(null);
const modes=[["A","快捷菜单"],["B","预设画廊"],["C","布局预览"]] as const;
type Mode=typeof modes[number][0];
// 常规预览固定使用键盘布局，只有显式的方案对比链接才显示切换器。

const colors=[["#A88DF7","紫色"],["#4294FF","蓝色"],["#22BF95","绿色"],["#EF8854","橙色"],["#E782AB","粉色"],["#FFFFFF","白色"]];
const accent=(color:string)=>({"--al-color":color==="#FFFFFF"?"#8793B5":color} as CSSProperties);
function suggestedName(name:string,layers:Layer[]){
  const used=new Set(layers.map(l=>l.name.trim()));
  if(!used.has(name))return name;
  let suffix=2;
  while(used.has(name+" "+suffix))suffix++;
  return name+" "+suffix;
}
export function KeyMap({layer,config}:{layer:Layer;config:AddLayerProps["config"]}){
  const ids=["ENC","K01","K02","JOY","K03","K04","K05","K06","K07","K08","K09","K10","TOUCH","K11","K12","K13"];
  return <div className="al-map" style={accent(layer.color)} role="img" aria-label={layer.name+" 键位预览"}>
    {ids.map(id=>{
      const session=layer.sessions && /^K0[1-6]$/.test(id);
      const text=session?"会话 "+Number(id.slice(1)):id==="TOUCH"?"切层":
        id==="ENC"||id==="JOY"?"":actionLabel(layer,id,config);
      return <span key={id} data-keytype={id.startsWith("K")?"cap":id} data-session={session} title={id+" · "+text}>
        {text==="未分配"?<i/>:text}
      </span>;
    })}
  </div>;
}

export function AddLayer({layers,config,platform,close,importLayer,place,website}:AddLayerProps & {website?:boolean}){
  const requested=website?null:new URLSearchParams(window.parent.location.search).get("add")?.toUpperCase();
  const comparison=modes.find(([id])=>id===requested)?.[0];
  const [mode,switchMode]=useState<Mode>(comparison??"C");
  const full=layers.length===6;
  const plugins=useContext(CommunityLayers);
  const presets=[...layerPresets(platform),...(plugins?.presets??[])];
  const blank=presets.find(l=>!l.agent && !Object.keys(l.keys).length)!;
  const office=presets.find(l=>!l.agent && Object.keys(l.keys).length)!;
  // 以草稿绑定为准。停用和改名不会解除绑定，通用快捷键预设可以重复添加。
  const bound=new Set(layers.map(l=>l.agent));
  const available=presets.filter(l=>l.agent && !bound.has(l.agent));
  const metadata=new Map(plugins?.entries.map(entry=>["community-"+entry.manifest.id,entry]));
  const [query,search]=useState("");
  const entries=[blank,office,...available].map(item=>{
    const plugin=metadata.get(item.agent);
    const Glyph=item===blank?Plus:item===office?Keyboard:item.agent==="codex-desktop"?TerminalWindow:
      item.agent==="workbuddy"?ChatCircleDots:Stack;
    const desc=website&&needsStudioForAgent(item.agent)?"需 Studio":item===blank?"从空白开始":item===office?"复制、粘贴、音量":"六个会话键";
    const label=plugin?.manifest.name??item.name;
    return {id:item.agent||item.name,item,Glyph,label,plugin,
      desc:plugin ? (plugin.studio?.runtime==="native"?"随 Studio 运行":"需外部适配器") : desc};
  });
  const {agent,suggest}=useContext(SuggestedAgent);
  const [chosen,select]=useState<string|null>(()=>available.some(p=>p.agent===agent)?agent:null);
  useLayoutEffect(()=>{if(agent)suggest("");},[agent,suggest]);
  const [fields,store]=useState<Record<string,{name:string;color:string}>>({});
  const [target,chooseTarget]=useState(-1);
  const filter=query.trim().toLowerCase();
  const visible=entries.filter(e=>!filter || [e.label,translateText(e.label,"en"),e.desc,translateText(e.desc,"en"),e.id].join(" ").toLowerCase().includes(filter));
  const active=filter ? visible.find(e=>e.id===chosen)?.id??visible[0]?.id??null : chosen??(mode==="C"?office.name:null);
  const entry=entries.find(option=>option.id===active);
  const source=entry?.item;
  const form=source && active!==null?(fields[active]??{name:suggestedName(translateText(source.name),layers),color:source.color}):null;
  const invalid=form && (!form.name.trim()?"请输入层名称":bytes(form.name.trim())>48?"名称最多 48 字节（约 16 个汉字）":
    /[\u0000-\u001f\u007f-\u009f]/.test(form.name)?"名称含有无效字符":"");
  const update=(value:Partial<{name:string;color:string}>)=>{
    if(active!==null && form){select(active);store({...fields,[active]:{...form,...value}});}
  };
  const header=useRef<HTMLDivElement>(null);
  // 快捷菜单跟随底部加号。没有空位时从设置进入，使用居中窗口。
  useLayoutEffect(()=>{
    const dialog=header.current?.closest("dialog");
    const anchor=document.querySelector(".l-list .l-empty");
    if(mode!=="A" || !anchor || !dialog || full)return;
    const placeMenu=()=>{
      const box=anchor.getBoundingClientRect();
      dialog.style.left=Math.max(12,Math.min(innerWidth-dialog.offsetWidth-12,box.right-dialog.offsetWidth+18))+"px";
      dialog.style.top=Math.max(12,Math.min(innerHeight-dialog.offsetHeight-12,box.top-dialog.offsetHeight-12))+"px";
    };
    const observer=new ResizeObserver(placeMenu);
    observer.observe(dialog);observer.observe(anchor);
    placeMenu();window.addEventListener("resize",placeMenu);
    return ()=>{observer.disconnect();window.removeEventListener("resize",placeMenu);dialog.style.left="";dialog.style.top="";};
  },[mode,full]);
  const submit=()=>{
    if(!form || !source || invalid || (full && target<0))return;
    place({...source,...form,name:form.name.trim()},full?target:layers.length);
  };
  const choices=<div className="al-choices">
    {(entries.length>6 || query) && <input className="al-search" type="search" placeholder="搜索名称或 Agent ID" aria-label="搜索 Agent"
      value={query} onChange={e=>{search(e.target.value);chooseTarget(-1);}}/>}
    {!visible.length && <small role="status">未找到可添加的层</small>}
    {visible.map(({id,item,Glyph,desc,label,plugin})=><button key={id} type="button" className="al-option" title={label+" · "+(plugin?.manifest.id??desc)}
      style={accent(item.color)} onClick={()=>{select(id);chooseTarget(-1);}} aria-pressed={active===id}>
      <span className="al-badge">{plugin?.studio?.symbol || <Glyph/>}</span>
      <span className="al-name">{label}</span>
      <small>{desc}</small>
      {active===id?<Check/>:<Next/>}
    </button>)}
    {plugins && <button type="button" className="al-option" style={accent("#22BF95")}
      onClick={()=>plugins.register(id=>{if(!bound.has(id)){search("");select(id);chooseTarget(-1);}})}>
      <span className="al-badge"><Plus/></span><span className="al-name">添加社区 Agent</span><small>导入描述文件</small><Next/>
    </button>}
    <button type="button" className="al-option al-import" aria-label="从本地文件导入单层" onClick={importLayer}>
      <span className="al-badge"><Import/></span><span className="al-name">导入单层</span><small>本地 JSON 文件</small><Next/>
    </button>
  </div>;
  const preview=source && form?{...source,...form}:null;
  const details=entry?.plugin ? (entry.plugin.studio?.setup ||
    (entry.plugin.studio?.runtime==="native"?"保存并切到本层后运行适配器。":"请在应用设置里配对外部适配器。")) : preview?.agent?"上排切换会话，其他键沿用应用设置":preview===null?"":source===blank?
    "添加后点选按键，至少配置一个动作再保存":"旋钮调音量，摇杆控制方向";
  return <Modal title={full?"替换层":"添加层"} className={"l-dialog al-dialog al-"+mode+(full?" al-full":"")} onClose={close}>
    {comparison && <div className="al-picker" role="group" aria-label="新增层交互方案" ref={header}>
      <span>{modes.find(([id])=>id===mode)?.[1]}</span>
      {modes.map(([id,name])=><button key={id} aria-pressed={mode===id} aria-label={id+" "+name}
        title={id+" · "+name} onClick={()=>switchMode(id)}>{id}</button>)}
    </div>}
    {mode==="A" && entry?
      <button className="al-back" onClick={()=>{select(null);chooseTarget(-1);}}><Back/>{entry.item.name}</button>:
      <div className="al-content">{choices}
        {mode==="C" && preview && <div className="al-preview">
          <KeyMap layer={preview} config={config}/>
          <small aria-live="polite">{website&&needsStudioForAgent(preview.agent)?"会话切换和专属动作需要在电脑上运行 AI Micro Studio 并连接键盘。":details}</small>
        </div>}
      </div>}
    {entry && source && form && <div className="al-setup">
      <div className="al-config">
        <input aria-label="层名称" value={form.name} placeholder="层名称" maxLength={48} aria-invalid={!!invalid}
          onFocus={e=>e.target.select()} onChange={e=>update({name:e.target.value})}/>
        <div className="al-colors" role="group" aria-label="层识别色">
          {colors.map(([color,name])=><button key={color} title={name}
            aria-label={name} aria-pressed={color===form.color}
            style={{backgroundColor:color}} onClick={()=>update({color})}/>)}
        </div>
      </div>
      {invalid && <small className="al-error" role="alert">{invalid}</small>}
      {full && <select aria-label="目标位置" value={target} onChange={e=>{select(active);chooseTarget(Number(e.target.value));}}>
        <option value="-1" disabled>六层已满，请选择替换位置</option>
        {layers.map((l,i)=><option key={i} value={i}>第 {i+1} 层 · {l.name}</option>)}
      </select>}
      {full && target>=0 && <small className="al-error">将替换「{layers[target].name}」的草稿配置。{target===0?"此层将成为开机默认层。":""}</small>}
      {mode!=="C" && !full && <small>{details}</small>}
    </div>}
    <div className="al-actions">
      <small>{full?"已满 6 层":entry?"第 "+(layers.length+1)+" 层 · 仅存草稿":"还可添加 "+(6-layers.length)+" 层"}</small>
      <button className="al-cancel" onClick={close}>取消</button>
      {entry && <button className="btn primary" disabled={!!invalid || (full && target<0)} onClick={submit}>
        {full?"替换草稿中的这一层":"添加到草稿"}</button>}
    </div>
  </Modal>;
}
