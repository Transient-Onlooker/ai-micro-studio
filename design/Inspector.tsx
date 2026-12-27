import { translateText } from "../src/i18n";
import {useEditorPart} from "../src/editorParts";
import {previewMode} from "./simulator";
import {desktop} from "../src/bridge";
import {saveHostAction,type HostAction as NativeAction} from "../src/layerBridge";
import {hasAgentPicker} from "./agent-actions";
import {functionPresets} from "../src/presets";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../src/components";
import { keyPrints, type HostAction } from "../src/LayersKeys";
import type { SceneProps } from "../src/LayersPage";
import { agentLabel, stepLabel, type Steps } from "../src/layers";
import { ArrowUUpLeft, CaretDown, Check, Keyboard, Lightning, LinkSimple, MagnifyingGlass,
  Prohibit, SpeakerHigh, Stack, TerminalWindow, TextT, X, Desktop, ChatCircleDots } from "./icons";
import { binding, catalog, fields, gestures, isField, labels, validation, type Entry, type Field } from "./actions";
import { Sequence } from "./Sequence";
import { ActionDial } from "./ActionDial";
import type {MacroChoices} from "./MacroLab";
import {trialSequence} from "./macro-steps";
import type {AgentChoices} from "./AgentPicker";
import type { AppChoices } from "./AppPicker";
import { CombinedEditor } from "./CombinedEditor";
import { GestureChoices, type useGestureChoices } from "./GestureChoices";
import { usePlacement, type Mode } from "./EditorModes";
import {DirectionChoices,DirectionGlyph,DirectionPicker,type useDirectionChoices} from "./DirectionChoices";

function ActionIcon({id}:{id:string}) {
  const Glyph = id==="off" ? Prohibit : id==="app" ? Desktop : id==="command" ? TerminalWindow
    : id==="url" ? LinkSimple : isField(id) ? TextT : id==="macro" ? Keyboard :
      ["vol+","vol-","mute"].includes(id) ? SpeakerHigh : id==="preview" ? Stack : Lightning;
  return <Glyph/>;
}

const aliases:Record<string,string>={
  app:"打开软件 启动程序 应用程序 app launch",macro:"快捷键 组合键 连招 按键序列 shortcut macro",
  mute:"静音 mute", "vol+":"调高音量 volume up", "vol-":"调低音量 volume down",
  url:"打开网页 链接 url",prompt:"提示词 prompt",text:"输入文字 text",default:"还原 默认",
};
function Library({items,active,choose,mode,back,focus}:{items:Entry[];active:string;choose:(item:Entry)=>void;mode:Mode;back:()=>void;focus:boolean}) {
  const [query,setQuery]=useState("");
  const [index,highlight]=useState(0);
  const list=useRef<HTMLDivElement>(null);
  const search=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(focus)search.current?.focus({preventScroll:true});},[focus]);
  const hits=items.filter(e=>{
    const q=query.trim().toLowerCase();
    if(!q)return true;
    const fields=[e.label,e.group,e.detail,aliases[e.id],e.id];
    const translated=fields.map(f=>f?translateText(f,"en"):"");
    return [...fields,...translated].join(" ").toLowerCase().includes(q);
  });
  const popular=["macro","mute","app","prompt","url"];
  const entries=!query ? [...popular.flatMap(id=>hits.filter(e=>e.id===id).map(e=>({...e,group:"常用"}))),
    ...hits.filter(e=>!popular.includes(e.id))] : hits;
  useEffect(()=>{list.current?.querySelector('[data-active="true"]')?.scrollIntoView({block:"nearest"});},[index,query]);
  return <div className="ed-library">
    <div className="ed-filter">
    <label className="ps-search"><MagnifyingGlass/>
      <input ref={search} type="search" aria-label="搜索动作" placeholder={mode==="search"?"输入动作名称，如「静音」":"搜索动作"} value={query}
        onChange={e=>{highlight(0);setQuery(e.target.value);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==="Escape" && query){e.preventDefault();highlight(0);setQuery("");return;}
          if(!entries.length) return;
          if(e.key==="Enter") { e.preventDefault(); choose(entries[index]??entries[0]); }
          if(["ArrowDown","ArrowUp"].includes(e.key)) {
            e.preventDefault();highlight((index+(e.key==="ArrowDown"?1:-1)+entries.length)%entries.length);
          }
        }}/>
      {mode==="search"&& <kbd>↵</kbd>}
    </label>
    {(mode==="orbit"||mode==="side"||mode==="near")&&<button className="l-quiet ed-back" onClick={back}>返回</button>}
    </div>
    <div className="ps-results" ref={list}>
      {entries.map((item,i)=><div key={item.id}>
        {!query && entries[i-1]?.group!==item.group && <h3>{item.group}</h3>}
        <button data-active={i===index} onClick={()=>choose(item)}>
          <ActionIcon id={item.id}/><span>{item.label}</span><small>{item.detail}</small>{item.id===active && <Check/>}
        </button>
      </div>)}
      {!entries.length && <p role="status">未找到动作，试试「音量」或「快捷键」。</p>}
    </div>
    {mode==="search" && <div className="ed-hints"><span>↑ ↓ 选择</span><span>↵ 应用</span><span>Ctrl + ← → 切换按法</span></div>}

  </div>;
}

// 只查看当前草稿的映射。试按时切换手势不改变编辑位置，也不派发输入。
function Trial({s,keyName,start,close}:{s:SceneProps;keyName:string;start:number;close:()=>void}) {
  const [at,select]=useState(start);
  const layer=s.layout.layers[s.pos];
  const choices=gestures(s.control);
  const [id,gesture]=choices[at];
  const action=binding(layer,id,s.config,s.hosts,s.platform);
  const {kind,host,name}=action;
  const result=kind==="macro-preview"?trialSequence(host!.value,s.platform):kind==="command" ? "执行命令前需要你确认" :
    isField(kind) ? validation(kind,host?.value ?? "") || host?.value :
    kind==="macro" ? action.steps.map(step=>stepLabel(step,s.platform)).join("  →  ") : name;
  const delayed=/^K\d\d$/.test(s.control) && layer.keys[s.control+":double"]?.[0] &&
    layer.keys[s.control+":double"][0]!=="off";
  return <Modal title={"试按 · "+keyName} className="l-dialog ps-trial" onClose={close}
    actions={<button className="btn primary" onClick={close}>完成</button>}>
    <div className="gesture-tabs" role="group" aria-label="试按方式">
      {choices.map(([key,label],i)=><button key={key} aria-pressed={i===at}
        onClick={()=>select(i)}>{label}</button>)}
    </div>
    <p>{layer.name} · {gesture}{isField(kind) && " · "+name}
      {(kind==="text"||kind==="prompt") && " · 当前光标位置"}</p>
    <output aria-label="试按结果">{result}</output>
    {delayed && <p>设置双击后，单击会稍等一下再响应。</p>}
    <p>仅模拟，不发送按键或文本，也不执行命令。</p>
  </Modal>;
}

export function Inspector({s,mode="side",gesturesUI,directions,apps,macros,startText,agentUI}:{
  agentUI:AgentChoices;
  startText:boolean;
  macros:MacroChoices;
  apps:AppChoices;s:SceneProps;mode?:Mode;gesturesUI:ReturnType<typeof useGestureChoices>;directions:ReturnType<typeof useDirectionChoices>
}) {
  const {control,layout,pos,config,hosts,platform,changeLayer}=s;
  const layer=layout.layers[pos];
  const upper=/^K0[1-6]$/.test(control);
  const session=layer.sessions && upper;
  const touch=control==="TOUCH";
  const assignment=!touch && !session;
  const combo=mode==="combo" && assignment;
  const comparing=combo && control.startsWith("K");
  const directional=combo && (control==="JOY"||control==="ENC");
  const [agentOpen,showAgent]=useState(agentUI.start);
  const [detail,drill]=useState<"dial"|"search"|null>(null);
  const overview=directional && directions.variant!=="A" && !detail;
  const nested=directional && directions.variant!=="A" && !!detail;
  const rows=gestures(control);
  const [tab,select]=useState(apps.start||macros.start||startText?1:0);
  const [id]=rows[tab];
  const [panel,show]=useState<"list"|"more"|"sequence"|"try"|null>(null);
  const close=()=>show(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const [pending,setPending]=useState<Field|null>(null);
  const [error,fail]=useState("");
  const [inEditor,setInEditor]=useState(false);
  const [assignments,setAssignments]=useState(0);
  const editing=inEditor||assignments>0||!!panel||!!pending||(assignment&&mode!=="combo");
  useLayoutEffect(()=>{
    if(!editing||!s.setKeyEditing)return;
    const report=s.setKeyEditing;
    report(true);
    return ()=>report(false);
  },[editing,s.setKeyEditing]);
  useEditorPart("selection",{key:id,gesture:rows[tab][1],blocked:!assignment||!!panel||!!pending||assignments>0,select:key=>{const i=rows.findIndex(r=>r[0]===key);if(i>=0)select(i);}});
  const editRef=useRef("");
  const triggerItems=rows.map(([key,title])=>{
    const {name,tooltip}=binding(layer,key,config,hosts,platform);
    return {id:key,title,action:name,tooltip};
  });
  const a=binding(layer,id,config,hosts,platform);
  const kind=pending ?? a.kind;
  const name=pending ? fields[pending][0] : a.name;
  const value=pending ? "" : a.host?.value ?? "";
  const invalid=isField(kind) ? validation(kind,value) : "";
  const keyName=labels[control] ?? (session?"会话键":"功能键");
  const single=binding(layer,control,config,hosts,platform);
  const panelRef=useRef<HTMLElement>(null);
  const drag=usePlacement(panelRef,mode);
  const floating=mode==="window" && assignment;
  const spotlight=mode==="search" && assignment;
  const browsing=assignment && (panel==="list" || ((floating||spotlight) && !isField(kind)));
  const [dialEdit,editDial]=useState("");
  const wheel=assignment && mode==="orbit" && !browsing && !(isField(kind) && (pending || dialEdit===id));
  const items=catalog(s,a.base,id).filter(entry=>previewMode||!entry.id.startsWith("example:")||"code" in entry);
  const active=kind==="preview"?"example:"+name:kind;
  const actionRef=useRef<HTMLButtonElement>(null);
  const returnToAction=()=>{close();requestAnimationFrame(()=>actionRef.current?.focus({preventScroll:true}));};
  useEffect(()=>{show(null);drill(null);},[mode]);
  useEffect(()=>{
    if(matchMedia("(max-width: 760px)").matches) panelRef.current?.scrollIntoView({block:"nearest"});
  },[]);
  useEffect(()=>{
    if (!s.dirty) editRef.current="";
  },[s.dirty]);
  useEffect(()=>{
    if(pending) input.current?.focus();
  },[pending]);
  useEffect(()=>{
    const shortcuts=(e:KeyboardEvent)=>{
      if(e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]") || panelRef.current?.closest("[hidden]")) return;
      if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="k" && overview) {
        e.preventDefault();drill("search");return;
      }
      if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="k" && assignment && !combo) {
        e.preventDefault();
        const search=panelRef.current?.querySelector<HTMLInputElement>('input[type="search"]');
        if(search)search.select(); else show("list");
      }
    };
    document.addEventListener("keydown",shortcuts);
    return ()=>document.removeEventListener("keydown",shortcuts);
  },[assignment,combo,overview]);
  const update=(steps?:Steps)=>{
    const keys={...layer.keys};
    if(steps) keys[id]=steps; else delete keys[id];
    changeLayer({...layer,keys}); setPending(null);fail("");close();
  };
  const request=useRef(0);
  useEffect(()=>()=>{request.current++;},[layer,id,pos]);
  const assign=async (action:HostAction)=>{
    if(!previewMode){
      if(!desktop){fail("电脑端动作请在桌面版 Studio 中配置。");return;}
      const ticket=++request.current;
      setAssignments(n=>n+1);
      try {
        const key=await saveHostAction(action.kind as NativeAction["kind"],action.value);
        if(ticket!==request.current)return;
        action={...action,id:key};
      } catch(e){if(ticket===request.current)fail(String(e));return;}
      finally{setAssignments(n=>n-1);}
    }
    s.addHost(action);
    if (action.id!==a.host?.id) update(["host:"+action.id]);
  };
  function choose(item:Entry) {
    const k=item.id;
    setPending(null);fail("");editRef.current="";close();
    if (k==="macro") show("sequence");
    else if (isField(k)) {
      editDial(id);
      if(a.kind!==k)setPending(k);else requestAnimationFrame(()=>input.current?.focus());
    }
    else if(!previewMode&&k.startsWith("example:")){
      const code="code" in item?item.code:"";
      const preset=hasAgentPicker(layer.agent)&&functionPresets(layer.agent,platform,/^K\d\d$/.test(id)||id==="ENC_PRESS"?"press":"other").find(p=>p.id===code);
      if(!preset){fail("当前应用不支持该动作");return;}
      void assign({id:"",kind:"agent",value:JSON.stringify({agent:layer.agent,binding:preset.binding})});
    }
    else if(k.startsWith("example:")) assign({id:crypto.randomUUID(),kind:"preview",value:item.label});
    else update(k==="default"?undefined:[k]);
  }
  function chooseTab(i:number) { editDial("");setPending(null);fail("");editRef.current="";select(i);close(); }
  function undo() { setPending(null);fail("");editRef.current=""; if(!pending)s.undo(); }
  const settings=<div className="l-line l-mode">
    <span>上排六键</span>
    <div className="l-toggle" role="group" aria-label="上排六键模式">
      {[true,false].map(sessions=><button key={String(sessions)} aria-pressed={sessions===layer.sessions}
        onClick={()=>{if(sessions!==layer.sessions) {chooseTab(0);changeLayer({...layer,sessions});}}}>
        {sessions?"会话":"功能"}</button>)}
    </div>
  </div>;
  const picker=<Library key={mode+id} items={items} active={active} choose={choose} mode={mode}
    back={returnToAction} focus={mode!=="window"||panel==="list"}/>;
  return <section ref={panelRef} aria-label="按键设置" className="l-side ps-panel" data-mode={mode} data-split={floating}
    data-gesture={comparing?gesturesUI.variant:undefined}
    data-direction={directional?directions.variant:undefined} data-overview={overview}
    data-wheel={wheel||combo} data-browsing={browsing} onKeyDown={e=>{
      if(e.defaultPrevented || e.nativeEvent.isComposing || document.querySelector("dialog[open]"))return;
      if(e.key==="Escape" && panel==="list"){e.preventDefault();returnToAction();}
      if(e.key==="Escape" && nested && panelRef.current?.querySelector(".combo-home")){
        e.preventDefault();drill(null);return;
      }
      if(assignment && e.ctrlKey && ["ArrowLeft","ArrowRight"].includes(e.key) && !(e.target instanceof HTMLTextAreaElement)){
        e.preventDefault();chooseTab((tab+(e.key==="ArrowLeft"?-1:1)+rows.length)%rows.length);
      }
    }}>
    <div className="l-side-head" {...drag}>
      {comparing && upper && layer.agent ? settings : <h2>{keyPrints[control]?<img src={"/keycaps/"+keyPrints[control]+".svg"} alt=""/>:
        directional?<DirectionGlyph control={control}/>:session?<ChatCircleDots/>:<Keyboard/>}{keyName}
        {control.startsWith("K") && <small>{control}</small>}</h2>}
      {comparing && gesturesUI.picker}
      {directional && <DirectionPicker variant={directions.variant} select={next=>{
        if(next===directions.variant)return;
        // 切换展示方式时保留尚未应用的输入、快捷键和宏编辑器。
        const editing=panelRef.current?.querySelector(".combo-input,.combo-shortcut,.combo-sequence,.tx-root");
        drill(editing?"dial":null);directions.select(next);
      }}/>}
      {mode==="window" && <span className="ed-grip" title="拖动窗口"/>}
      <button className="l-icon" aria-label="关闭按键设置" title="关闭按键设置 (Esc)" onClick={s.closeKey}><X/></button>
    </div>
    {upper && layer.agent && !comparing && settings}
    <div className="ed-body">
    {touch ? <div className="ps-summary">
      <p>双击<span>切换到下一启用层</span></p><p>三击<span>回到第一层</span></p>
      <p>长按约 3 秒<span>蓝牙通道设置</span></p>
      <small>单击无操作。深睡时轻触仅唤醒。</small>
    </div> : session ? <div className="ps-summary">
      <p>{layer.agent ? agentLabel(layer.agent) : "外部会话"}<b>第 {Number(control.slice(1))} 个会话</b></p>
      {s.onAgent ? <button className="btn" onClick={s.onAgent}>应用设置</button>:<small>{layer.agent ? "会话由 Codex 管理。切到「功能」可自定义上排六键。" : "会话由外部客户端同步。"}</small>}
    </div> : <>
      <div className="ed-bind">
      {directional ? <DirectionChoices variant={directions.variant} selected={tab} detail={nested} back={()=>drill(null)}
        choose={i=>{
          if(i!==tab)chooseTab(i);
          if(directions.variant!=="A")drill(directions.variant==="C"?"search":"dial");
        }} items={triggerItems}/>
      : comparing ? <GestureChoices selected={tab} onSelect={chooseTab} items={triggerItems}/> : <div className="gesture-tabs" role="group" aria-label={control.startsWith("K")?"触发方式":"方向"}>
        {rows.map(([key,title],i)=>{
          const label=binding(layer,key,config,hosts,platform).name;
          return <button key={key} aria-pressed={tab===i} aria-label={title}
            title={triggerItems[i].tooltip??title+" · "+label} onClick={()=>chooseTab(i)}>{title}{floating && <small>{label}</small>}</button>;
        })}
        {rows.length===3 && mode==="side" && <button className="ps-more" onClick={()=>show("more")}>更多 <CaretDown/></button>}
      </div>}
      {combo && error && <div className="l-error" role="alert">{error}</div>}
      {overview ? null : combo ? <CombinedEditor onEditing={setInEditor} agentUI={agentUI} agentOpen={agentOpen} showAgent={showAgent} startText={startText} macros={macros} apps={apps} key={id} s={s} action={a} items={items} choose={choose} assign={assign} apply={update}
        startSearch={nested && detail==="search"} onFinish={nested?()=>drill(null):undefined}/> : <>
      {wheel && <ActionDial key={id} active={active} name={name} items={items} choose={choose} more={()=>show("list")}/>}
      {(!browsing || spotlight) && !floating && !wheel && <button className="ps-select" ref={actionRef}
        aria-label={"执行动作 · "+name} onClick={()=>{
          const search=panelRef.current?.querySelector<HTMLInputElement>('input[type="search"]');
          if(search)search.select(); else show("list");
        }}>
        <ActionIcon id={kind}/><span>{name}</span>{browsing?<small>当前动作</small>:<CaretDown/>}
      </button>}
      {floating && !browsing && <button ref={actionRef} className="l-quiet ed-back" onClick={()=>show("list")}>更换动作</button>}
      {(!browsing || floating) && !wheel && <>
      {mode==="orbit" && isField(kind) && <button className="l-quiet ed-back" onClick={()=>{setPending(null);editDial("");fail("");}}>返回指令盘</button>}
      {isField(kind) ? <>
        <textarea ref={input} aria-label={fields[kind][0]} autoComplete="off" value={value}
          rows={3} placeholder={fields[kind][2]} spellCheck={false}
          onBlur={()=>fail(validation(kind,value))} onChange={e=>{
            const text=e.target.value;
            if(!editRef.current || a.host?.id!==editRef.current) editRef.current=crypto.randomUUID();
            assign({id:editRef.current,kind,value:text});fail("");
          }}/>
        <p className={"ps-caption"+(error?" l-error":"")}>{error || fields[kind][1]}</p>
      </> : kind==="macro" ? <div className="ps-overview">
        <span>{a.steps.map(step=>stepLabel(step,platform)).join("  →  ")}</span><button className="l-quiet" onClick={()=>show("sequence")}>编辑步骤</button>
      </div> : <p className="ps-caption">
        {kind==="macro-preview"?"包含电脑端步骤，需 Studio。":kind==="missing"?"本机动作尚未绑定，请重新选择。":kind==="preview"?"模拟动作，仅在本次预览中可用。":
        control.startsWith("K") && tab!==0?"单击保留「"+single.name+"」":kind==="default" && name!=="未分配" ?
        a.tooltip??"沿用 "+agentLabel(layer.agent)+" 默认操作":name==="未分配"?"选择一个动作来设置这次按法。":kind==="off"?"此按法不会触发操作。":"跟随键盘使用，无需 Studio 常驻。"}
      </p>}
      </>}
      </>}
      </div>
      {browsing ? picker : mode==="near" && !isField(kind) && <div className="ed-fast">
        {["macro","mute","app","prompt"].map(key=>{
          const entry=items.find(e=>e.id===key)!;
          return <button key={key} onClick={()=>choose(entry)}><ActionIcon id={key}/>{key==="macro"?"快捷键 / 按键宏":entry.label}
            {active===key && <Check/>}</button>;
        })}
        <button onClick={()=>show("list")}><MagnifyingGlass/>全部动作 <kbd>Ctrl K</kbd></button>
      </div>}
    </>}
    </div>
    <footer className="ps-panel-actions">
      <button className="btn ps-undo" aria-label="撤销上一步" title="撤销上一步"
        onClick={undo} disabled={!pending && !s.canUndo}><ArrowUUpLeft/></button>
      {assignment && <button className="btn" disabled={!!invalid || kind==="missing" || name==="未分配" || kind==="off"} onClick={()=>show("try")}>试按</button>}
    </footer>

    {panel==="sequence" && <Sequence value={a.kind==="macro"?a.steps:[]} platform={platform} apply={update} cancel={close}/>}
    {panel==="more" && <Modal title={keyName+" · 全部动作"} className="l-dialog ps-all" onClose={close}>
      {rows.map(([key,label],i)=><button key={key} onClick={()=>chooseTab(i)}>
        <span>{label}</span><b>{binding(layer,key,config,hosts,platform).name}</b><CaretDown/></button>)}
      {control.startsWith("K") && <p>设置双击后，单击将等待第二次按下。当前模拟固件支持以上三种按法。</p>}
      {s.onAgent && <button className="btn" onClick={()=>{close();s.onAgent?.();}}>应用设置</button>}
    </Modal>}
    {panel==="try" && <Trial s={s} keyName={keyName} start={tab} close={close}/>}
  </section>;
}
