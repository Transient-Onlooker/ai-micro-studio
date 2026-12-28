import {translateText} from "../src/i18n";
import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type DragEvent} from "react";
import {PushPinIcon as Pin} from "@phosphor-icons/react/dist/csr/PushPin";
import {ArrowsLeftRightIcon as Swap} from "@phosphor-icons/react/dist/csr/ArrowsLeftRight";
import {DotsSixVerticalIcon as Grip} from "@phosphor-icons/react/dist/csr/DotsSixVertical";
import {ArrowUUpLeft, Check, MagnifyingGlass, X} from "./icons";
import {Modal} from "../src/components";
import type {SceneProps} from "../src/LayersPage";
import {compareBindings,getState,readSlots,setPreviewSlots,subscribe,type PreviewBinding} from "./simulator";
import "./session-bindings.css";

const variants=[["A","就地选择"],["B","侧边面板"],["C","拖拽绑定"],["D","六键总览"]] as const;
type Mode=typeof variants[number][0];
type Agent="workbuddy"|"claude";
const defaultView="RECENT";
const requested=new URLSearchParams(window.parent.location.search).get("sessions")?.toUpperCase();
const key=(index:number)=>"K0"+(index+1);

export function useSessionMode(s:SceneProps){
  // 对比链接只选中预览的编辑对象，不发出切层或保存请求。
  const opened=useRef(!compareBindings && requested!==defaultView);
  useEffect(()=>{
    if(opened.current || !s.connected)return;
    opened.current=true;
    const i=s.layout.layers.findIndex(layer=>layer.sessions && (layer.agent==="workbuddy"||layer.agent==="claude-desktop"));
    if(i>=0){s.editLayer(i);s.editControl("K01");}
  },[s.connected,s.layout,s.editLayer,s.editControl]);
  const [mode,choose]=useState<Mode>(variants.find(([id])=>id===requested)?.[0]??"B");
  return {mode,choose};
}
export function sessionAgent(s:SceneProps):Agent|null {
  const l=s.layout.layers[s.pos];
  if(!l.sessions || !/^K0[1-6]$/.test(s.control))return null;
  return l.agent==="workbuddy"?"workbuddy":l.agent==="claude-desktop"?"claude":null;
}
type Props={s:SceneProps;agent:Agent;variant:ReturnType<typeof useSessionMode>};
type History={revision:number;steps:PreviewBinding[][]};

export function SessionBindings({s,agent,variant:{mode,choose}}:Props){
  useSyncExternalStore(subscribe,getState);
  const data=readSlots(agent);
  const pos=Number(s.control.slice(1))-1;
  const current=data.slots[pos];
  const agentName=agent==="workbuddy"?"WorkBuddy":"Claude Code";
  const [query,search]=useState("");
  const [expanded,expand]=useState(false);
  const [note,notify]=useState("");
  const [dragging,drag]=useState("");
  const [target,point]=useState(-1);
  const root=useRef<HTMLDivElement>(null);
  const history=useRef<History>({revision:data.revision,steps:[]});
  const compact=mode==="A";
  const overview=mode==="D";
  const canUndo=history.current.revision===data.revision && history.current.steps.length>0;
  const selected=(id:string)=>data.slots.findIndex(slot=>slot.id===id);
  const snapshot=()=>data.slots.map(slot=>({id:slot.id!,pinned:slot.pinned}));
  const focus=(index:number)=>{s.editControl(key(index));notify("");};
  const commit=(next:PreviewBinding[],message:string,undo=false)=>{
    try{
      const prior=history.current.revision===data.revision?history.current.steps:[];
      const revision=setPreviewSlots(agent,data.revision,next);
      history.current={revision,steps:undo?prior.slice(0,-1):[...prior.slice(-23),snapshot()]};
      search("");notify(message);
    }catch(error){notify((error as Error).message);}
  };
  function assign(id:string,to=pos){
    const from=selected(id);
    if(from===to && data.slots[to].pinned)return;
    const next=snapshot();
    if(from>=0 && from!==to)next[from]={...next[to],pinned:true};
    next[to]={id,pinned:true};
    focus(to);
    commit(next,from>=0 && from!==to?key(from)+" 与 "+key(to)+" 已交换":key(to)+" 已固定");
  }
  function automatic(all=false){
    const next=snapshot();
    const pinned=new Set(next.filter((slot,i)=>!all && i!==pos && slot.pinned).map(slot=>slot.id));
    const available=data.sessions.filter(item=>!pinned.has(item.id));
    let cursor=0;
    // 示例数据固定为八个会话，按最近更新排序，保留其他手动固定的位置。
    for(let i=0;i<next.length;i++)if(!pinned.has(next[i].id))next[i]={id:available[cursor++].id,pinned:false};
    commit(next,all?"六键已恢复自动分配":key(pos)+" 已取消固定");
  }
  const endDrag=()=>{drag("");point(-1);};
  const startDrag=(event:DragEvent,id:string)=>{
    event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("text/plain",id);drag(id);
  };
  const drop=(to:number)=>{if(dragging)assign(dragging,to);endDrag();};
  useLayoutEffect(()=>{search("");},[s.control,mode]);
  // A 跟随键帽，尽量留在靠近键盘外侧的一边。C 的落点直接使用现有键帽。
  useLayoutEffect(()=>{
    const panel=root.current;
    const stage=panel?.closest<HTMLElement>(".l-stage");
    const button=stage?.querySelector<HTMLElement>('.l-board [data-key="'+s.control+'"]');
    if(!compact||!stage||!button||!panel)return;
    function position(){
      const box=button!.getBoundingClientRect(),area=stage!.getBoundingClientRect(),el=panel!;
      const right=area.right-box.right, left=box.left-area.left;
      const x=right>=left?box.right+12:box.left-el.offsetWidth-12;
      el.style.left=Math.round(Math.max(0,Math.min(area.width-el.offsetWidth,x-area.left)))+"px";
      const y=Math.max(2,Math.min(box.top-area.top-12,area.height-el.offsetHeight-2));
      el.style.top=Math.round(y)+"px";
      el.dataset.edge=right>=left?"left":"right";
      el.style.setProperty("--pointer",Math.max(18,Math.min(el.offsetHeight-18,box.top+box.height/2-area.top-y))+"px");
    }
    const ro=new ResizeObserver(position);
    ro.observe(panel);ro.observe(button);ro.observe(stage);position();
    const board=stage.querySelector(".l-board");
    board?.addEventListener("transitionend",position);
    return ()=>{
      ro.disconnect();board?.removeEventListener("transitionend",position);
      panel.style.removeProperty("left");panel.style.removeProperty("top");panel.style.removeProperty("--pointer");
    };
  },[compact,s.control]);
  useLayoutEffect(()=>{
    if(mode!=="C")return;
    const stage=root.current?.closest(".l-stage");
    const buttons=stage?.querySelectorAll<HTMLElement>(".l-board .key-hit[data-key-mode=session]");
    if(!buttons)return;
    const cleanup=Array.from(buttons).map(btn=>{
      const i=Number(btn.dataset.key?.slice(1))-1;
      const slot=data.slots[i];
      const title=btn.getAttribute("title");
      btn.dataset.slot=key(i);
      btn.dataset.bound=slot.session?.title??"";
      btn.title=key(i)+" · "+(slot.session?.title??"");
      btn.dataset.over=String(target===i);
      const over=(e:globalThis.DragEvent)=>{if(dragging){e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect="move";point(i);}};
      const receive=(e:globalThis.DragEvent)=>{if(dragging){e.preventDefault();drop(i);}};
      const leave=()=>point(-1);
      btn.addEventListener("dragover",over);
      btn.addEventListener("dragleave",leave);
      btn.addEventListener("drop",receive);
      return ()=>{
        delete btn.dataset.slot;delete btn.dataset.bound;delete btn.dataset.over;
        if(title===null)btn.removeAttribute("title");else btn.title=title;
        btn.removeEventListener("dragover",over);btn.removeEventListener("dragleave",leave);btn.removeEventListener("drop",receive);
      };
    });
    return ()=>cleanup.forEach(clean=>clean());
  },[mode,dragging,target,data.revision,s.control]);

  const list=data.sessions.filter(item=>{
    const i=selected(item.id);
    if(compact && i>=0 && !expanded)return false;
    return [item.title,item.project,item.state,translateText(item.state,"en"),i===-1?"未绑定 unbound":key(i)].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  list.sort((a,b)=>Number(selected(a.id)>=0)-Number(selected(b.id)>=0));
  const picker=<div className="sb-picker" aria-label="会话绑定方案" role="group">
    {variants.map(([id,label])=><button key={id} aria-label={id+" "+label} title={id+" · "+label} aria-pressed={mode===id}
      onClick={()=>{endDrag();expand(false);choose(id);}}>{id}</button>)}
  </div>;
  const switchKeys=<div className="l-toggle sb-toggle" role="group" aria-label="上排六键模式">
    <button aria-pressed="true" title="上排六键使用会话模式">会话</button>
    <button aria-pressed="false" title="将上排六键切换为功能键" onClick={()=>s.changeLayer({...s.layout.layers[s.pos],sessions:false})}>功能</button>
  </div>;
  const pin=<button className="sb-pin" aria-label={current.pinned?"取消固定":"固定当前会话"}
    title={current.pinned?"取消固定并重新自动分配":"固定在 "+key(pos)} aria-pressed={current.pinned}
    onClick={()=>current.pinned?automatic():assign(current.id!)}><Pin weight={current.pinned?"fill":"regular"}/>{current.pinned?"取消固定":"固定"}</button>;
  const currentRow=<div className="sb-current">
    <div><b>{current.session?.title}</b><small><i data-event={current.session?.code}/>{current.session?.state} · {current.pinned?"已固定":"自动分配"}</small></div>
    {pin}
  </div>;
  const choices=<div className="sb-list" role="group" aria-label="可选会话">
    {list.map(item=>{
      const i=selected(item.id),here=i===pos,swap=i>=0&&!here;
      const hint=swap?"与 "+key(i)+" 交换":here?(current.pinned?"已固定":"固定当前会话"):"绑定到 "+key(pos);
      return <button key={item.id} className="sb-item" data-id={item.id} data-origin={i} data-here={here}
        title={item.title+" · "+hint} aria-label={item.title+" · "+hint} draggable={mode==="C"||overview}
        onDragStart={e=>startDrag(e,item.id)} onDragEnd={endDrag} onClick={()=>assign(item.id)}>
        {mode==="C" && <Grip className="sb-grip" weight="bold"/>}
        <i data-event={item.code} title={item.state}/>
        <span><b>{item.title}</b>{!compact && <small>{item.project} · {item.state}</small>}</span>
        {here?<em><Check/>{key(i)}</em>:swap?<em><Swap/>{key(i)}</em>:<em>{compact?"选择":"未绑定"}</em>}
      </button>;
    })}
    {!list.length && <p className="sb-empty">没有匹配的会话</p>}
  </div>;
  const filter=<label className="sb-search"><MagnifyingGlass/><input type="search" autoComplete="off" value={query}
    onChange={e=>search(e.target.value)} aria-label="搜索会话" placeholder="搜索会话或项目"/></label>;
  const footer=<div className="sb-foot">
    <button className="sb-undo" title="撤销上一步绑定" aria-label="撤销绑定" disabled={!canUndo}
      onClick={()=>commit(history.current.steps.at(-1)!,"已撤销",true)}><ArrowUUpLeft/></button>
    <small role="status">{note || (mode==="C"?"拖到键帽，或点选会话":overview?"拖动卡片交换位置":compact?"仅模拟绑定":"选择已绑定会话可交换")}</small>
    <button className="btn primary" onClick={s.closeKey}>完成</button>
  </div>;
  if(overview)return <Modal title="六键总览" className="l-dialog sb sb-overview" onClose={s.closeKey}>
    {picker}
    <div className="sb-columns">
      <div className="sb-all">
        <div className="sb-sub"><b>{agentName}</b>{switchKeys}</div>
        <div className="sb-grid">
          {data.slots.map((slot,i)=><button key={i} aria-pressed={i===pos} data-target={target===i}
            aria-label={key(i)+" · "+slot.session?.title} draggable
            onDragStart={e=>startDrag(e,slot.id!)} onDragEnd={endDrag}
            onDragOver={e=>{if(dragging){e.preventDefault();point(i);}}}
            onDragLeave={()=>point(-1)} onDrop={e=>{e.preventDefault();drop(i);}}
            onClick={()=>focus(i)}>
            <span>{key(i)}{slot.pinned?<Pin weight="fill"/>:<small>自动</small>}</span>
            <b>{slot.session?.title}</b>
            <small><i data-event={slot.session?.code}/>{slot.session?.state}</small>
          </button>)}
        </div>
        <div className="sb-sub">{pin}<button className="sb-auto" disabled={!data.slots.some(slot=>slot.pinned)} onClick={()=>automatic(true)}>全部自动分配</button></div>
      </div>
      <div className="sb-library">{filter}{choices}</div>
    </div>
    {footer}
  </Modal>;
  return <div ref={root} role="region" aria-label="会话键绑定" className={"sb sb-panel sb-"+mode+(compact?"":" l-side")} data-edge="left"
    onKeyDown={e=>{if(e.key==="Escape" && query){e.preventDefault();search("");}}}>
    <div className="sb-top"><strong>{key(pos)}</strong><small>{variants.find(([id])=>id===mode)?.[1]}</small>{picker}
      <button className="l-icon" onClick={s.closeKey} aria-label="关闭按键设置"><X/></button>
    </div>
    <div className="sb-sub"><b>{agentName}</b>{switchKeys}</div>
    {mode!=="C" && currentRow}
    {compact?<button className="sb-expand" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?"只看未绑定":"查看全部会话"}<span aria-hidden="true">{expanded?"全部 "+data.sessions.length:"未绑定 "+data.waiting}</span></button>:filter}
    {choices}
    {mode==="C" && <div className="sb-sub sb-selected"><b>{current.session?.title}</b>{pin}</div>}
    {footer}
  </div>;
}
