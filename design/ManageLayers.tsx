import {getLocale} from "../src/i18n";
import {useEditorPart} from "../src/editorParts";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowLeftIcon as Left } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { ArrowRightIcon as Right } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { CopyIcon as Copy } from "@phosphor-icons/react/dist/csr/Copy";
import { DotsSixVerticalIcon as Grip } from "@phosphor-icons/react/dist/csr/DotsSixVertical";
import { HouseSimpleIcon as Home } from "@phosphor-icons/react/dist/csr/HouseSimple";
import { TrashIcon as Trash } from "@phosphor-icons/react/dist/csr/Trash";
import { ExportIcon as Export } from "@phosphor-icons/react/dist/csr/Export";
import { ArrowUUpLeft } from "./icons";
import { Modal } from "../src/Modal";
import type { ManageLayersProps } from "../src/LayersPage";
import { ArrowCounterClockwiseIcon as Restore } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { agentLabel, bytes, changeAvailability, exportFile, layerPresets, reorder, type Layer } from "../src/layers";
import { KeyMap } from "./AddLayer";
import "./manage-layers.css";

const modes=[["A","快捷浮窗"],["B","批量整理"],["C","键位对照"]] as const;
type Mode=typeof modes[number][0];
// 日常使用固定为快捷浮窗，仅显式的对比链接提供方案切换。

type Edit={layers:Layer[];pos:number;keepEditing?:number};
function copyName(layers:Layer[],name:string) {
  for(let i=1;;i++){
    const word=getLocale()==="en"?" Copy":" 副本";
    const suffix=word+(i===1?"":" "+i);
    const base=Array.from(name.trim().replace(/ (?:副本|Copy)(?: \d+)?$/u,""));
    while(bytes(base.join("")+suffix)>48)base.pop();
    const next=base.join("")+suffix;
    if(!layers.some(l=>l.name===next))return next;
  }
}
const valid=(name:string)=>name.trim() && bytes(name.trim())<=48 && !/[\u0000-\u001f\u007f-\u009f]/.test(name);
const tint=(l:Layer)=>({"--lm-accent":l.color==="#FFFFFF"?"#c0c8d6":l.color} as CSSProperties);
const summary=(layer:Layer)=>layer.agent?agentLabel(layer.agent)+(layer.sessions?" · 六个会话键":" · 功能键"):
  layer.sessions?"外部会话 · 六个会话键":Object.keys(layer.keys).length?"通用快捷键":"尚未分配动作";

export function ManageLayers(props:ManageLayersProps & {website?:boolean}){
  const query=props.website?null:new URLSearchParams(window.parent.location.search).get("manage")?.toUpperCase();
  const comparison=modes.find(([id])=>id===query)?.[0];
  const [mode,setMode]=useState<Mode>(comparison??"A");
  const [edit,setEdit]=useState<Edit>({layers:props.layers,pos:props.pos,
    keepEditing:props.editing===props.pos?undefined:props.editing});
  const [nameInput,setNameInput]=useState<{index:number;text:string}|null>(null);
  const {layers,pos}=edit;
  const layer=layers[pos];
  const [confirm,ask]=useState<"copy"|"reset"|null>(null);
  // 仅按绑定查找官方预设，名称和颜色可能已被用户修改。
  const preset=layer.agent?layerPresets(props.platform).find(item=>item.agent===layer.agent):undefined;
  const atDefault=preset && layer.sessions===preset.sessions &&
    Object.keys(layer.keys).length===Object.keys(preset.keys).length &&
    Object.entries(preset.keys).every(([key,steps])=>JSON.stringify(layer.keys[key])===JSON.stringify(steps));
  const [message,say]=useState("");
  const [over,hover]=useState(-1);
  const dragging=useRef(-1);
  const body=useRef<HTMLFieldSetElement>(null);
  const history=useRef<Edit[]>([]);
  const typing=useRef(-1);
  const full=layers.length>=6;
  const needsStudio=props.website && Object.values(layer.keys).some(steps=>String(steps[0]).startsWith("host:"));
  const invalid=nameInput && !valid(nameInput.text)?nameInput.index:-1;
  const canRemove=(i:number)=>!layers[i].enabled || layers.some((l,j)=>j!==i && l.enabled);
  const nextDefault=layers.find((l,i)=>i!==0 && l.enabled);
  const switchMode=(next:Mode)=>{setMode(next);say("");};
  // 每次有效改动立即同步到主草稿。弹窗保留逐步撤销，关闭不写设备。
  function publish(next:Edit){
    setEdit(next);
    props.apply(next.layers,next.keepEditing??next.pos,next.pos);
  }
  function update(next:Layer[],index:number,field=-1){
    if(field===-1 || field!==typing.current){
      history.current.push(edit);
      if(history.current.length>48)history.current.shift();
    }
    typing.current=field;
    // 从其他层的省略号进入时，重排后仍跟随原编辑层，不按层名猜测。
    let keepEditing=edit.keepEditing;
    if(keepEditing!==undefined){
      const moved=next.indexOf(layers[keepEditing]);
      if(moved>=0)keepEditing=moved;
      else if(next.length<layers.length)keepEditing=undefined;
      else keepEditing=index;
    }
    publish({layers:next,pos:index,keepEditing});say("");ask(null);
  }
  function patch(i:number,value:Partial<Layer>){
    update(layers.map((l,j)=>i===j?{...l,...value}:l),i,value.name===undefined?-1:i);
  }
  function focus(i:number){
    if(pos!==i){typing.current=-1;setEdit({...edit,pos:i});say("");}
  }
  function move(from:number,to:number){
    if(from===to || from<0)return;
    try { update(reorder(layers,from,to),to); }
    catch(e){say((e as Error).message);}
  }
  function toggle(i:number){
    const next=changeAvailability(layers,i);
    // 停用第一层时，下一个已启用层移到最前，原第一层成为第二层。
    update(next,i===0?1:i);
  }
  function reset(){
    if(!preset || atDefault)return;
    patch(pos,{sessions:preset.sessions,keys:structuredClone(preset.keys)});
    ask(null);
    say("已恢复 "+agentLabel(layer.agent)+" 默认配置");
  }
  function duplicate(){
    if(full)return;
    const copy:Layer={color:layer.color,enabled:layer.enabled,keys:structuredClone(layer.keys),name:copyName(layers,layer.name),agent:"",sessions:false};
    update([...layers,copy],layers.length);
    say("已复制到第 "+(layers.length+1)+" 层"+(!Object.keys(copy.keys).length?"，请添加动作":""));
  }
  function send(){
    try {
      props.download("layer",exportFile("layer",{...layer,name:layer.name.trim()},props.platform));
      say("已请求导出「"+layer.name+"」");
    } catch(e){say((e as Error).message);}
  }
  useLayoutEffect(()=>{
    const dialog=body.current?.closest("dialog");
    const anchor=dialog?.closest(".wk-editor")?.querySelector(".l-tab[data-settings-open=true]") ?? document.querySelector(".l-list .l-tab[data-settings-open=true]");
    if(mode!=="A"||!dialog||!anchor)return;
    const position=()=>{
      const box=anchor.getBoundingClientRect();
      dialog.style.left=Math.max(12,Math.min(innerWidth-dialog.offsetWidth-12,box.left+box.width/2-dialog.offsetWidth/2))+"px";
      dialog.style.top=Math.max(12,box.top-dialog.offsetHeight-12)+"px";
    };
    const resize=new ResizeObserver(position);
    resize.observe(dialog);resize.observe(anchor);
    position();window.addEventListener("resize",position);
    return ()=>{resize.disconnect();window.removeEventListener("resize",position);dialog.style.left="";dialog.style.top="";};
  },[mode,props.pos,layers.length]);
  const enable=(i:number)=><button type="button" className="switch" role="switch" aria-label={mode==="B"?"启用第 "+(i+1)+" 层":"启用此层"}
    aria-checked={layers[i].enabled} disabled={!canRemove(i)} onClick={()=>toggle(i)}
    title={!canRemove(i)?"至少保留一层启用":!i?"停用后由「"+nextDefault?.name+"」开机默认启用":layers[i].enabled?"停用":"启用"}/>;
  const nameField=(i:number)=><input className="lm-name" aria-label={mode==="B"?"第 "+(i+1)+" 层名称":"层名称"} type="text"
    value={nameInput?.index===i?nameInput.text:layers[i].name} placeholder="层名称" maxLength={48} aria-invalid={invalid===i}
    onFocus={e=>{focus(i);e.target.select();}} onBlur={()=>{typing.current=-1;setNameInput(null);}}
    onChange={e=>{
      const text=e.target.value;
      setNameInput({index:i,text});
      if(valid(text)&&text.trim()!==layers[i].name)patch(i,{name:text.trim()});
    }}/>;
  const color=(i:number)=><input type="color" className="lm-color" value={layers[i].color} aria-label={mode==="B"?"第 "+(i+1)+" 层识别色":"层识别色"}
    title="切层提示色 · 双击切到此层时外圈短闪一次" onFocus={()=>focus(i)} onChange={e=>patch(i,{color:e.target.value.toUpperCase()})}/>;
  const number=(i:number)=><span className="lm-num" style={tint(layers[i])}>{i+1}</span>;
  const list=<div className="lm-list" aria-label="层顺序">
    {layers.map((item,i)=><div key={i} className="lm-row" data-over={over===i} data-focus={pos===i}
      onDragOver={e=>{if(dragging.current>=0){e.preventDefault();hover(i);}}}
      onDrop={e=>{e.preventDefault();move(dragging.current,i);dragging.current=-1;hover(-1);}}>
      <span className="lm-grip" draggable title="拖动调整顺序" onDragStart={e=>{
        dragging.current=i;e.dataTransfer.setData("text/plain",String(i));e.dataTransfer.effectAllowed="move";
        e.dataTransfer.setDragImage(e.currentTarget.parentElement!,16,20);
      }} onDragEnd={()=>{dragging.current=-1;hover(-1);}}><Grip weight="bold"/></span>
      <button className="lm-choose" aria-pressed={pos===i} aria-label={"选择第 "+(i+1)+" 层"} onClick={()=>focus(i)}>
        {number(i)}
        {mode==="C" && <span title={item.name}>{item.name || "未命名"}</span>}
        {mode==="C" && (i===0?<Home aria-label="开机默认"/>:!item.enabled?<small>停用</small>:null)}
      </button>
      {mode==="B" && <>{nameField(i)}{color(i)}
        <button className="lm-kind" title={summary(item)} onClick={()=>focus(i)}>{!item.agent && item.sessions?"外部会话":agentLabel(item.agent)}</button>
        <button className="lm-home" aria-label={"第 "+(i+1)+" 层设为开机默认"} title={i===0?"开机默认":item.enabled?"移至首位，设为开机默认":"请先启用此层"}
          aria-pressed={i===0} disabled={!item.enabled || !i} onClick={()=>move(i,0)}><Home weight={!i?"fill":"regular"}/></button>
        {enable(i)}</>}
    </div>)}
  </div>;
  const restore=preset && <button className="lm-restore" disabled={atDefault}
    title={atDefault?"当前已是 "+preset.name+" 默认配置":"恢复 "+preset.name+" 的默认按键、旋钮和摇杆"}
    onClick={()=>ask("reset")}><Restore/>恢复默认配置</button>;
  const prompts={
    reset:{title:layer.name===preset?.name?"恢复 "+layer.name+" 的默认配置？":"将「"+layer.name+"」恢复为 "+preset?.name+" 默认配置？",
      detail:"上排六键恢复会话模式，清除本层按键、旋钮和摇杆的自定义动作。保留名称、颜色、顺序和启用状态。",
      label:"确认恢复",run:reset},
    copy:{title:"复制为通用快捷键层？",detail:Object.keys(layer.keys).length?"只复制自定义动作，不复制会话和应用默认功能。":"此层没有自定义动作，副本将是空白层，不绑定 Agent。",
      label:"确认复制",run:duplicate},
  };
  useEditorPart("management",{layer:edit.pos+1,name:nameInput?.text,blocked:!!confirm||invalid>=0,close:()=>props.close(false)});
  const close=()=>confirm?ask(null):props.close(false);
  return <Modal title={mode==="A"?"第 "+(pos+1)+" 层":"层管理"} className={"l-dialog al-dialog lm-dialog lm-"+mode} onClose={close}>
    {comparison && <div className="al-picker" role="group" aria-label="层管理方案">
      <span>{modes.find(([id])=>mode===id)?.[1]}</span>
      {modes.map(([id,label])=><button key={id} aria-label={id+" "+label} title={id+" · "+label} aria-pressed={mode===id}
        disabled={!!confirm} onClick={()=>switchMode(id)}>{id}</button>)}
    </div>}
    <fieldset ref={body} className="lm-body" disabled={!!confirm}>
      {mode==="B" && <><div className="lm-head"><span>拖动排序</span><span>名称</span><span>颜色</span><span>绑定</span><span>默认</span><span>启用</span></div>{list}</>}
      {mode==="C" && <div className="lm-split">{list}<div className="al-preview">
        <KeyMap layer={layer} config={props.config}/><small>{summary(layer)}</small>
      </div></div>}
      {mode!=="B" && <div className="lm-identity">{number(pos)}{nameField(pos)}{color(pos)}
        <span>{layer.enabled?"启用":"停用"}</span>{enable(pos)}</div>}
      {mode==="A" && <div className="lm-desc"><small>{summary(layer)}</small>{restore}</div>}
      <div className="lm-order">
        {mode==="B"?<strong>第 {pos+1} 层</strong>:<button className="lm-default" disabled={!pos || !layer.enabled}
          onClick={()=>move(pos,0)} title="移到第一层"><Home weight={pos?"regular":"fill"}/>{pos?"设为开机默认":"开机默认"}</button>}
        <button disabled={!pos || pos===1 && !layer.enabled} onClick={()=>move(pos,pos-1)}><Left/>前移</button>
        <button disabled={pos===layers.length-1 || !pos && !layers[1]?.enabled} onClick={()=>move(pos,pos+1)}>后移<Right/></button>
      </div>
      <div className="lm-actions">
        {full?<button onClick={()=>props.close(true)} disabled={invalid>=0}><Copy/>导入或替换层</button>:
          <button disabled={invalid>=0||needsStudio} title={needsStudio?"含电脑端动作，请在 Studio 中复制":undefined} onClick={()=>layer.agent?ask("copy"):duplicate()}><Copy/>复制层</button>}
        <button disabled={!valid(layer.name)} onClick={send}><Export/>导出这一层</button>
        {mode!=="A" && restore}
        <button className="lm-remove" disabled={!canRemove(pos)} title={canRemove(pos)?"删除这一层":"至少保留一层启用"}
          aria-label="删除这一层" onClick={()=>props.remove(pos)}><Trash/>删除</button>
      </div>
    </fieldset>
    {confirm?<div className="lm-confirm" role="alert">
      <strong>{prompts[confirm].title}</strong>
      <small>{prompts[confirm].detail}</small>
      <div><button className="btn" onClick={()=>ask(null)}>取消</button>
        <button className="btn primary" onClick={prompts[confirm].run}>{prompts[confirm].label}</button></div>
    </div>:<>
      {message && <small role="status" className="lm-msg">{message}</small>}
      {invalid>=0 && <button className="lm-invalid" onClick={()=>focus(invalid)}>第 {invalid+1} 层名称不能为空，最多 48 字节</button>}
      <div className="lm-foot">
        <button className="lm-undo" title="撤销上一步" aria-label="撤销上一步" disabled={!history.current.length} onClick={()=>{
          const prior=history.current.pop();if(prior)publish(prior);typing.current=-1;say("");
        }}><ArrowUUpLeft/></button>
        <small>{layers.length+" / 6 层"}</small>
      </div>
    </>}
  </Modal>;
}
