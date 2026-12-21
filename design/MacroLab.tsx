import {useEditorPart} from "../src/editorParts";
import {cliStep} from "../src/editorParts";
import {Fragment,useEffect,useRef,useState,type DragEvent} from "react";
import {PlusIcon as Plus} from "@phosphor-icons/react/dist/csr/Plus";
import {CaretLeftIcon as Back} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {ClockIcon as Clock} from "@phosphor-icons/react/dist/csr/Clock";
import {AppWindowIcon as App} from "@phosphor-icons/react/dist/csr/AppWindow";
import {CopyIcon as Copy} from "@phosphor-icons/react/dist/csr/Copy";
import {TrashIcon as Trash} from "@phosphor-icons/react/dist/csr/Trash";
import {ArrowUpIcon as Up} from "@phosphor-icons/react/dist/csr/ArrowUp";
import {ArrowDownIcon as Down} from "@phosphor-icons/react/dist/csr/ArrowDown";
import {ArrowLeftIcon as Left} from "@phosphor-icons/react/dist/csr/ArrowLeft";
import {ArrowRightIcon as Right} from "@phosphor-icons/react/dist/csr/ArrowRight";
import {DotsSixVerticalIcon as Grip} from "@phosphor-icons/react/dist/csr/DotsSixVertical";
import {PencilSimpleIcon as Pencil} from "@phosphor-icons/react/dist/csr/PencilSimple";
import {ArrowUUpLeft,Keyboard,TextT} from "./icons";
import {TextLab} from "./TextLab";
import {ShortcutLab} from "./ShortcutLab";
import {AppPicker,programId,programs,type AppChoices} from "./AppPicker";
import {exampleSteps,readSequence,stepType,summary,type MacroStep} from "./macro-steps";
import {maxMacroSteps,type Steps} from "../src/layers";
import type {SceneProps} from "../src/LayersPage";
import type {binding} from "./actions";
import "./macro-lab.css";
import "./macro-flow.css";

const variants=[["A","步骤列表"],["B","时间轴"],["C","积木"],["D","句子"],["E","组合列表"]] as const;
const params=new URLSearchParams(window.parent.location.search);
const compare=params.has("macro")||params.has("compare");
const param=params.get("macro")?.toUpperCase();
const requested=variants.find(([key])=>key===param)?.[0];
type Variant=typeof variants[number][0];
const kinds={
  key:{label:"按键",verb:"按下",Icon:Keyboard},delay:{label:"等待",verb:"等待",Icon:Clock},
  app:{label:"应用",verb:"打开",Icon:App},text:{label:"文本",verb:"输入",Icon:TextT},
};
type Kind=keyof typeof kinds;
type Edit={kind:Kind;at:number;replace:boolean};
type Snapshot={steps:MacroStep[];selected:number};

export function useMacroChoices(s:SceneProps){
  const [choice,select]=useState<Variant>(requested??"E");
  const variant=compare?choice:"E";
  const [pending,setPending]=useState(!!requested);
  useEffect(()=>{
    if(!pending||!s.connected)return;
    if(s.control==="K07")setPending(false);
    else s.editControl("K07");
  },[pending,s.connected,s.control,s.editControl]);
  return {variant,select,start:pending&&s.control==="K07"};
}
export type MacroChoices=ReturnType<typeof useMacroChoices>;

export function MacroLab({ui,apps,platform,action,cancel,apply,assign}:{
  ui:MacroChoices;apps:AppChoices;platform:string;action:ReturnType<typeof binding>;cancel:()=>void;
  apply:(steps:Steps)=>void;assign:(steps:MacroStep[])=>void;
}){
  const {variant}=ui;
  const timeline=variant==="B",blocks=variant==="C",sentence=variant==="D",flow=variant==="E";
  const [state,set]=useState<Snapshot>(()=>{
    const steps=action.kind==="macro"?action.steps:action.kind==="macro-preview"?readSequence(action.host!.value):
      ui.start?exampleSteps(platform):[];
    return {steps,selected:Math.max(0,steps.findIndex(s=>typeof s==="number"))};
  });
  const {steps,selected}=state;
  const [history,save]=useState<Snapshot[]>([]);
  const [editor,show]=useState<Edit|null>(null);
  const [input,write]=useState("");
  const [head,seek]=useState<number|null>(null);
  const [over,target]=useState<number|null>(null);
  const [insertAt,insert]=useState<number|null>(null);
  const drag=useRef<number|Kind|null>(null);
  const track=useRef<HTMLDivElement>(null);
  const root=useRef<HTMLDivElement>(null);
  const current=steps[selected];
  const playing=head!==null&&head<steps.length;
  useEditorPart("macro",{steps:steps.map(cliStep),index:selected+1,step:editor??undefined,input:editor?input:undefined,playing});
  const visible=playing?head:selected;
  const full=steps.length>=maxMacroSteps;
  const hasHost=steps.some(step=>typeof step==="object");
  const valid=steps.some(step=>typeof step!=="number");
  const total=steps.reduce<number>((sum,step)=>sum+(typeof step==="number"?step:0),0);

  useEffect(()=>{
    if(!playing)return;
    const step=steps[head];
    const timer=window.setTimeout(()=>seek(head+1),typeof step==="number"?step:650);
    return ()=>window.clearTimeout(timer);
  },[head,playing,steps]);
  useEffect(()=>{
    track.current?.querySelector<HTMLElement>('[data-index="'+visible+'"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[visible,variant,editor,steps]);
  useEffect(()=>{
    const panel=root.current;
    const focus=panel?.querySelector<HTMLElement>("input:not([type=file]),textarea")??panel?.querySelector<HTMLElement>(".combo-back");
    focus?.focus({preventScroll:true});
  },[editor]);
  // 插入菜单只占用行间的浮层，保持原有步骤和拖动目标的位置。
  useEffect(()=>{
    if(insertAt===null)return;
    const menu=track.current?.querySelector<HTMLElement>(".ml-insert");
    menu?.scrollIntoView({block:"nearest"});
    menu?.querySelector("button")?.focus({preventScroll:true});
    const dismiss=(e:Event)=>{if(!menu?.contains(e.target as Node))insert(null);};
    document.addEventListener("pointerdown",dismiss,true);
    document.addEventListener("focusin",dismiss,true);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss,true);
      document.removeEventListener("focusin",dismiss,true);
    };
  },[insertAt]);
  function commit(next:MacroStep[],index:number){
    insert(null);
    if(next.length>maxMacroSteps)return;
    save(prev=>[...prev.slice(-31),state]);
    seek(null);set({steps:next,selected:Math.max(0,Math.min(index,next.length-1))});
  }
  function undo(){
    if(!history.length||playing)return;
    insert(null);set(history[history.length-1]);save(history.slice(0,-1));seek(null);
  }
  function edit(kind:Kind,at=steps.length,replace=false){
    if(playing||(!replace&&full))return;
    insert(null);
    const step=steps[at];
    write(!replace?(kind==="delay"?"200":""):typeof step==="number"?String(step):
      typeof step==="object"&&"text" in step?step.text:"");
    show({kind,at,replace});seek(null);
  }
  function finish(step:MacroStep){
    if(!editor)return;
    const next=steps.slice();
    next.splice(editor.at,editor.replace?1:0,step);
    commit(next,editor.at);show(null);
  }
  function move(from:number,to:number){
    if(to<0||to>=steps.length||to===from)return;
    const next=steps.slice();next.splice(to,0,next.splice(from,1)[0]);commit(next,to);
  }
  function drop(i:number){
    const source=drag.current;
    drag.current=null;target(null);
    if(source===null||playing)return;
    // E 的落点是两步之间的间隙。向下拖动时，移除原行会让落点前移一位。
    if(typeof source==="number")move(source,flow?(i>source?i-1:i):Math.min(i,steps.length-1));
    else edit(source,i);
  }
  function boundary(e:DragEvent<HTMLDivElement>){
    const rows=track.current?.querySelectorAll<HTMLElement>("[data-index]")??[];
    for(let i=0;i<rows.length;i++){
      const rect=rows[i].getBoundingClientRect();
      if(e.clientY<rect.top+rect.height/2)return i;
    }
    return rows.length;
  }
  function back(){
    if(insertAt!==null){
      const trigger=track.current?.querySelector<HTMLButtonElement>('[data-gap="'+insertAt+'"] button');
      insert(null);trigger?.focus({preventScroll:true});
    }
    else if(playing)seek(null);
    else if(editor?.kind==="app"&&input)write("");
    else if(editor)show(null);
    else cancel();
  }
  function tools(i:number){
    const Previous=timeline?Left:Up,Next=timeline?Right:Down;
    return <div className="ml-tools">
      <button aria-label="上移" title="向前移一步" disabled={!i} onClick={()=>move(i,i-1)}><Previous/></button>
      <button aria-label="下移" title="向后移一步" disabled={i===steps.length-1} onClick={()=>move(i,i+1)}><Next/></button>
      <button aria-label="复制步骤" title="复制步骤" disabled={full} onClick={()=>{
        const next=steps.slice();next.splice(i,0,steps[i]);commit(next,i+1);
      }}><Copy/></button>
      <button aria-label="删除步骤" title="删除步骤" onClick={()=>commit(steps.filter((_,n)=>n!==i),i)}><Trash/></button>
    </div>;
  }
  function palette(at?:number){
    const inserting=at!==undefined;
    return <div className={inserting?"ml-palette ml-insert":"ml-palette"} aria-label={inserting?"在此插入":"添加步骤"} role="group">
    {(Object.keys(kinds) as Kind[]).map(kind=>{
      const {label,Icon}=kinds[kind];
      return <button key={kind} type="button" data-kind={kind} aria-label={inserting?"插入"+label:label} title={(inserting?"插入":flow?"点击追加或拖入列表 · ":"添加")+label}
        draggable={(blocks||flow)&&!inserting&&!full&&!playing} disabled={full}
        onDragStart={e=>{drag.current=kind;e.dataTransfer.setData("text/plain",kind);}}
        onDragEnd={()=>{drag.current=null;target(null);}} onClick={()=>edit(kind,at)}>
        <Icon/>{label}
      </button>;
    })}
  </div>;
  }
  const invalid=!Number.isInteger(+input)||+input<1||+input>5000;
  const detail=editor&&editor.replace?steps[editor.at]:undefined;
  const status=playing?"预演 "+(head+1)+"/"+steps.length+" · "+summary(steps[head],platform):
    head===steps.length?"预演完成，未发送按键":!steps.length?"添加第一步":!valid?"还需要一个动作":
      full?"已达 16 步上限":total?"累计等待 "+total+" ms":"仅模拟，不执行";
  if(editor?.kind==="text")return <TextLab step={editor.at+1} value={input} write={write}
    back={back} apply={()=>finish({text:input})}/>;
  return <div className="ml-root combo-sequence" ref={root} data-variant={variant} data-editor={editor?.kind}
    onKeyDownCapture={e=>{
      if(e.nativeEvent.isComposing)return;
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();back();}
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){
        e.stopPropagation();
        if(!editor){e.preventDefault();undo();}
      }
    }}>
    <div className="combo-head">
      <button className="combo-back" aria-label={editor?"返回动作宏":"返回分类"} onClick={back}><Back/></button>
      <strong>{editor?"第 "+(editor.at+1)+" 步 · "+kinds[editor.kind].label:"动作宏"}</strong>
      {!editor&&compare&&<div role="group" className="sc-picker" aria-label="宏编辑方案">
        <span>{variants.find(([v])=>variant===v)?.[1]}</span>
        {variants.map(([v,name])=><button key={v} aria-label={v+" "+name} title={name} aria-pressed={v===variant}
          onClick={()=>{insert(null);ui.select(v);}}>{v}</button>)}
      </div>}
    </div>
    {editor?editor.kind==="key"?<ShortcutLab method="B" initial={typeof detail==="string"?detail:undefined}
      platform={platform} applyLabel="确定步骤" apply={keys=>finish(keys[0])}/>:
      editor.kind==="app"?<AppPicker appOnly ui={{...apps,variant:"D"}} query={input} search={write}
        active={typeof detail==="object"&&"app" in detail?"example:打开 "+detail.app:""} pick={entry=>{
          const app=programs.find(p=>programId(p)===entry.id);
          if(app)apps.record(app);
          finish({app:entry.id.startsWith("local:")?entry.id.slice(6):entry.label.replace(/^打开 /,"")});
        }}/>:
      <div className="ml-form">
        <label>等待时间（毫秒）<input type="number" min="1" max="5000" step="1" value={input}
          aria-invalid={invalid} onChange={e=>write(e.target.value)}/></label>
          <div className="ml-times">{[100,200,500,1000].map(ms=><button key={ms} aria-pressed={+input===ms}
            onClick={()=>write(String(ms))}>{ms} ms</button>)}</div>
          {invalid&&<span role="alert">请输入 1 至 5000 之间的整数。</span>}
        <button className="btn primary" disabled={invalid} onClick={()=>finish(+input)}>确定步骤</button>
      </div>:
    <>
      <div className="ml-meta">
        <span>{hasHost?"需 Studio":"键盘执行"}</span><span>{steps.length} / {maxMacroSteps}</span>
        <button title="撤销宏编辑" aria-label="撤销宏编辑" disabled={playing||!history.length} onClick={undo}><ArrowUUpLeft/></button>
      </div>
      <fieldset disabled={playing} className="ml-work">
        {blocks&&palette()}
        <div ref={track} className="ml-track" role="group" aria-label="执行顺序"
          data-dragging={flow&&over!==null} data-playing={playing}
          onDragOver={e=>{
            if(!flow||drag.current===null||playing)return;
            e.preventDefault();
            e.dataTransfer.dropEffect=typeof drag.current==="number"?"move":"copy";
            target(boundary(e));
          }}
          onDragLeave={e=>{if(flow&&!e.currentTarget.contains(e.relatedTarget as Node|null))target(null);}}
          onDrop={e=>{if(flow&&drag.current!==null){e.preventDefault();drop(boundary(e));}}}>
          {!steps.length&&<button className="ml-sample" onClick={()=>commit(exampleSteps(platform),1)}>试用示例 · 复制 → 等待 → 粘贴</button>}
          {steps.map((step,i)=>{
            const kind=stepType(step),{Icon,verb}=kinds[kind],name=summary(step,platform);
            return <Fragment key={i}>
              {flow&&i>0&&<div className="ml-gap" data-gap={i}>
                {!full&&!playing&&<button type="button" aria-label={"在第 "+i+" 步后插入"} aria-expanded={insertAt===i}
                  onClick={()=>insert(i)}><Plus/></button>}
                {insertAt===i&&palette(i)}
              </div>}
              <div data-index={i} data-kind={kind} data-current={i===visible} data-over={!flow&&over===i}
              data-edge={flow&&over===i?"before":flow&&i===steps.length-1&&over===steps.length?"after":undefined}
              className="ml-step" draggable={!playing}
              onDragStart={e=>{drag.current=i;e.dataTransfer.setData("text/plain",String(i));}}
              onDragEnd={()=>{drag.current=null;target(null);}}
              onDragOver={e=>{if(!flow&&drag.current!==null){e.preventDefault();target(i);}}}
              onDrop={e=>{if(!flow){e.preventDefault();drop(i);}}}>
              {sentence&&<span>{i===0?"先":i===steps.length-1?"最后":"然后"}{verb}</span>}
              <button className="ml-value" aria-label={"第 "+(i+1)+" 步 "+verb+" "+name} title={((timeline||sentence)&&selected!==i?"选中":"编辑")+" · "+verb+" "+name}
                aria-pressed={visible===i} onClick={()=>{
                  seek(null);set({...state,selected:i});
                  if((!sentence&&!timeline)||selected===i)edit(kind,i,true);
                }}>
                {!sentence&&<><small>{i+1}</small><Icon/></>}
                {flow&&<span className="ml-verb">{verb}</span>}
                <b>{name}</b>
              </button>
              {!timeline&&!sentence&&<><Grip className="ml-grip"/>{tools(i)}</>}
            </div>
            </Fragment>;
          })}
          {blocks&&<div className="ml-drop" data-over={over===steps.length} onDragOver={e=>{
            if(drag.current!==null){e.preventDefault();target(steps.length);}
          }} onDrop={e=>{e.preventDefault();drop(steps.length);}}>拖到这里，或点左侧添加</div>}
        </div>
        {(timeline||sentence)&&current!==undefined&&<div className="ml-context">
          <button aria-label="编辑步骤" onClick={()=>edit(stepType(current),selected,true)}><Pencil/>编辑第 {selected+1} 步</button>
          {tools(selected)}
        </div>}
        {!blocks&&palette()}
      </fieldset>
      <div className="ml-bottom">
        <button className="btn" disabled={!valid} onClick={()=>seek(playing?null:0)}>{playing?"停止":"预演"}</button>
        <span role="status" title={status}>{status}</span>
        <button className="btn primary" disabled={!valid||playing} onClick={()=>{
          if(hasHost)assign(steps);else apply(steps as Steps);
        }}>应用到草稿</button>
      </div>
    </>}
  </div>;
}
