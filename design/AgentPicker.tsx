import {translateText} from "../src/i18n";
import {useEffect,useRef,useState} from "react";
import {NotePencilIcon as NotePencil} from "@phosphor-icons/react/dist/csr/NotePencil";
import {MicrophoneIcon as Microphone} from "@phosphor-icons/react/dist/csr/Microphone";
import {PaperPlaneTiltIcon as PaperPlaneTilt} from "@phosphor-icons/react/dist/csr/PaperPlaneTilt";
import {ArrowSquareOutIcon as ArrowSquareOut} from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import {GitBranchIcon as GitBranch} from "@phosphor-icons/react/dist/csr/GitBranch";
import {StopCircleIcon as StopCircle} from "@phosphor-icons/react/dist/csr/StopCircle";
import {SidebarSimpleIcon as SidebarSimple} from "@phosphor-icons/react/dist/csr/SidebarSimple";
import {ArrowLeftIcon as ArrowLeft} from "@phosphor-icons/react/dist/csr/ArrowLeft";
import {ArrowRightIcon as ArrowRight} from "@phosphor-icons/react/dist/csr/ArrowRight";
import {CaretLeftIcon as CaretLeft} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {CaretRightIcon as CaretRight} from "@phosphor-icons/react/dist/csr/CaretRight";
import {ArrowsOutSimpleIcon as ArrowsOutSimple} from "@phosphor-icons/react/dist/csr/ArrowsOutSimple";
import {BrainIcon as Brain} from "@phosphor-icons/react/dist/csr/Brain";
import {LockKeyIcon as LockKey} from "@phosphor-icons/react/dist/csr/LockKey";
import {TargetIcon as Target} from "@phosphor-icons/react/dist/csr/Target";
import {CodeBlockIcon as CodeBlock} from "@phosphor-icons/react/dist/csr/CodeBlock";
import {BrowserIcon as Browser} from "@phosphor-icons/react/dist/csr/Browser";
import {SparkleIcon as Sparkle} from "@phosphor-icons/react/dist/csr/Sparkle";
import {AtIcon as At} from "@phosphor-icons/react/dist/csr/At";
import {CommandIcon as Command} from "@phosphor-icons/react/dist/csr/Command";
import {MagnifyingGlassPlusIcon as MagnifyingGlassPlus} from "@phosphor-icons/react/dist/csr/MagnifyingGlassPlus";
import {MagnifyingGlassMinusIcon as MagnifyingGlassMinus} from "@phosphor-icons/react/dist/csr/MagnifyingGlassMinus";
import {TextAaIcon as TextAa} from "@phosphor-icons/react/dist/csr/TextAa";
import {TabsIcon as Tabs} from "@phosphor-icons/react/dist/csr/Tabs";
import {ColumnsIcon as Columns} from "@phosphor-icons/react/dist/csr/Columns";
import {AsteriskSimpleIcon as AsteriskSimple} from "@phosphor-icons/react/dist/csr/AsteriskSimple";
import {ChatCircleDots,Check,GearSix,Keyboard,Lightning,MagnifyingGlass,Stack,TerminalWindow,X} from "./icons";
import {agentNames} from "../src/layers";
import type {SceneProps} from "../src/LayersPage";
import {hasAgentPicker,type AgentAction} from "./agent-actions";
import "./agent-picker.css";

const variants=[["A","分组列表"],["B","分类网格"],["C","详情预览"]] as const;
type Variant=typeof variants[number][0];
const params=new URLSearchParams(window.parent.location.search);
const requested=variants.find(([id])=>id===params.get("agent")?.toUpperCase())?.[0];
const compare=params.has("compare")||requested==="B"||requested==="C";
export const agentMarks={"claude-desktop":AsteriskSimple,workbuddy:ChatCircleDots};
const icons:Record<string,typeof Check>={
  new:NotePencil,"quick-new":Lightning,voice:Microphone,"voice-toggle":Microphone,send:PaperPlaneTilt,
  previous:ArrowLeft,next:ArrowRight,stop:StopCircle,fork:GitBranch,fast:Lightning,approve:Check,deny:X,
  activate:ArrowSquareOut,wake:ArrowSquareOut,sidebar:SidebarSimple,model:Sparkle,effort:Brain,"permission-mode":LockKey,
  diff:Columns,browser:Browser,terminal:TerminalWindow,shortcuts:Keyboard,search:MagnifyingGlass,find:MagnifyingGlass,
  locate:Target,"zoom-in":MagnifyingGlassPlus,"zoom-out":MagnifyingGlassMinus,"zoom-reset":TextAa,
  settings:GearSix,artifacts:Stack,fullscreen:ArrowsOutSimple,"new-tab":Tabs,"close-tab":X,
  "next-tab":CaretRight,"previous-tab":CaretLeft,mention:At,slash:Command,
};
const sections=["对话","工具","界面"];

// 比较链接只改变编辑位置。优先打开截图中的 Claude Code 麦克风键。
export function useAgentChoices(s:SceneProps){
  const [variant,select]=useState<Variant>(requested??"A");
  const [pending,setPending]=useState(!!requested);
  const layers=s.layout.layers;
  const preferred=params.get("layer")??"claude-desktop";
  const index=layers.findIndex(layer=>layer.agent&&layer.agent===preferred);
  const pos=index>=0?index:layers.findIndex(layer=>hasAgentPicker(layer.agent));
  useEffect(()=>{
    if(!pending||!s.connected)return;
    if(pos<0)setPending(false);
    else if(s.pos!==pos)s.editLayer(pos);
    else if(s.control!=="K11")s.editControl("K11");
    else setPending(false);
  },[pending,pos,s.pos,s.connected,s.control,s.editLayer,s.editControl]);
  return {variant,select,start:pending&&pos>=0&&hasAgentPicker(layers[pos].agent)&&s.pos===pos&&s.control==="K11"};
}
export type AgentChoices=ReturnType<typeof useAgentChoices>;

export function AgentPicker({ui,agent,actions,active,pick,back}:{
  ui:AgentChoices;agent:keyof typeof agentMarks;actions:AgentAction[];active:string;
  pick:(entry:AgentAction)=>void;back:()=>void;
}){
  const {variant,select}=ui;
  const [query,filter]=useState("");
  const current=actions.find(item=>item.label===active);
  const [section,group]=useState(current?.section??"对话");
  const [focus,inspect]=useState(current?.code);
  const search=useRef<HTMLInputElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const grid=variant==="B",detail=variant==="C";
  const terms=query.toLowerCase().trim();
  const tabs=sections.filter(name=>actions.some(item=>item.section===name));
  const selected=tabs.includes(section)?section:tabs[0];
  const filtered=actions.filter(item=>terms?[item.label,translateText(item.label,"en"),item.detail,(item.detail?translateText(item.detail,"en"):""),item.code,item.section,translateText(item.section,"en")].join(" ").toLowerCase().includes(terms):!grid||item.section===selected);
  const visible=tabs.flatMap(name=>filtered.filter(item=>item.section===name));
  const candidate=visible.find(item=>item.code===focus)??visible[0];
  const Icon=icons[candidate?.code]??ChatCircleDots;
  const Mark=agentMarks[agent];
  useEffect(()=>{
    const pane=list.current;
    if(!pane)return;
    pane.scrollTop=0;
    const target=pane.querySelector<HTMLElement>('[aria-pressed="true"]');
    if(!terms&&target)target.scrollIntoView({block:"nearest"});
  },[variant,selected,terms]);
  function change(next:Variant){
    if(next==="B"&&candidate)group(candidate.section);
    select(next);
  }
  return <div className="ag-root" data-view={variant} onKeyDown={e=>{
    if(e.nativeEvent.isComposing||e.key!=="Escape")return;
    e.stopPropagation();e.preventDefault();
    if(query){filter("");search.current?.focus();}else back();
  }}>
    <div className="combo-head">
      <button className="combo-back" aria-label="返回分类" onClick={back}><CaretLeft/></button>
      <Mark className="ag-mark" data-agent={agent} weight="bold"/>
      <strong>{agentNames[agent]}</strong>
      {compare&&<div className="sc-picker" role="group" aria-label="专属动作方案">
        <span>{variants.find(([key])=>key===variant)?.[1]}</span>
        {variants.map(([key,name])=><button key={key} aria-label={key+" "+name} title={name}
          aria-pressed={key===variant} onClick={()=>change(key)}>{key}</button>)}
      </div>}
    </div>
    <label className="ps-search"><MagnifyingGlass/>
      <input type="search" ref={search} aria-label="搜索专属动作" placeholder="搜索动作或快捷键" value={query}
        onChange={e=>{filter(e.target.value);inspect(undefined);}}
        onKeyDown={e=>{
          if(!visible.length||e.nativeEvent.isComposing)return;
          if(e.key==="Enter"){e.preventDefault();if(!detail)pick(candidate);else list.current?.querySelector<HTMLButtonElement>('[data-inspect=true]')?.focus();}
          if(e.key==="ArrowDown"){e.preventDefault();list.current?.querySelector("button")?.focus();}
        }}/>
    </label>
    {grid&&!terms&&<div className="ag-tabs" role="group" aria-label="动作分类">
      {tabs.map(name=><button key={name} aria-pressed={name===selected} onClick={()=>group(name)}>{name}</button>)}
    </div>}
    <div className="ag-body">
      <div className="ag-list" ref={list}>
        {visible.map((item,i)=>{
          const Glyph=icons[item.code]??ChatCircleDots;
          const checked=current?.code===item.code;
          return <div className="ag-cell" key={item.code}>
            {!grid&&!terms&&item.section!==visible[i-1]?.section&&<h4>{item.section}</h4>}
            <button type="button" aria-label={item.label} aria-pressed={checked}
              data-inspect={detail&&item===candidate} title={item.label+" · "+item.detail+" · "+item.hint}
              onClick={()=>detail?inspect(item.code):pick(item)}>
              <Glyph/><span>{item.label}</span>
              {!grid&&!detail&&<small>{item.detail}</small>}
              {checked&&<Check weight="bold" className="ag-check"/>}
            </button>
          </div>;
        })}
        {!visible.length&&<p className="combo-note" role="status">未找到动作，换个关键词试试。</p>}
      </div>
      {detail&&candidate&&<div className="ag-info" aria-live="polite">
        <div className="ag-description" key={candidate.code}>
          <Icon/><strong>{candidate.label}</strong>
          <kbd>{candidate.detail}</kbd>
          <p>{candidate.description}</p><small>{candidate.hint}</small>
        </div>
        <button className="btn primary" disabled={candidate===current} onClick={()=>pick(candidate)}>
          {candidate===current?"当前动作":"使用此动作"}
        </button>
      </div>}
    </div>
  </div>;
}
