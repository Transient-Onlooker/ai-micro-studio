import {useContext,useLayoutEffect,useRef,useState} from "react";
import {CaretLeftIcon as Back} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {PulseIcon as Pulse} from "@phosphor-icons/react/dist/csr/Pulse";
import {CaretDown,Check,SlidersHorizontal,X} from "./icons";
import {SuggestedAgent} from "./AddLayer";
import {agentNames} from "../src/layers";
import type {SceneProps} from "../src/LayersPage";
import "./agent-diagnostics.css";

const views=[["A","状态总览"],["B","逐项检查"],["C","引导排查"]] as const;
const initial=new URLSearchParams(window.parent.location.search).get("diagnosis")?.toUpperCase();
const comparison=views.find(([id])=>id===initial)?.[0];
const apps=["codex-desktop","workbuddy","claude-desktop"] as const;
type App=typeof apps[number];
type View=typeof views[number][0];
const checks={
  stopped:["应用进程","未启动","先启动应用，等主窗口出现后再读取会话。","模拟启动"],
  plugin:["Codex Micro 插件","插件未启用","在 ChatGPT 中启用 Codex Micro 插件。原生动作也在插件中设置。","模拟启用插件"],
  path:["会话目录","找不到目录","检查应用的数据目录。使用自定义位置时，可在接入设置中更改路径。","模拟选好目录"],
  access:["目录读取权限","无法读取","确认当前账户可以读取会话目录，再重新检测。","模拟恢复权限"],
  empty:["最近会话","暂无会话","打开一条已有对话或新建对话，再检查会话列表。","模拟打开会话"],
  focus:["K11 前台条件","窗口未激活","会话已同步。先把 WorkBuddy 切到前台，再按住 K11 说话。","模拟切到前台"],
} as const;
type Fault=keyof typeof checks;
const checklist:Record<App,Fault[]>={
  "codex-desktop":["stopped","plugin","empty"],
  workbuddy:["stopped","path","access","empty","focus"],
  "claude-desktop":["stopped","path","access","empty"],
};
const defaults:Record<App,Fault[]>={"codex-desktop":[],workbuddy:["stopped"],"claude-desktop":["access"]};
type Props={open:boolean;s:SceneProps;close:()=>void;back:()=>void};

// 三个视图只读当前层信息，共用一组临时场景。检测与恢复均不触发系统调用。
export function AgentDiagnostics({open,s,close,back}:Props){
  const {suggest}=useContext(SuggestedAgent);
  const [choice,setView]=useState<View>(comparison??"A");
  const view=comparison?choice:"A";
  const [app,pick]=useState<App>("workbuddy");
  const [issues,setIssues]=useState(defaults);
  const [collapsed,collapse]=useState(false);
  const [busy,setBusy]=useState(false);
  const [verified,verify]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const timer=useRef<number|undefined>(undefined);
  useLayoutEffect(()=>{
    if(!open){setBusy(false);return;}
    const el=dialog.current!;
    el.showModal();
    return ()=>{window.clearTimeout(timer.current);el.close();};
  },[open]);
  if(!open)return null;
  const steps=checklist[app],fault=issues[app][0];
  const position=fault?steps.indexOf(fault):steps.length;
  const layerIndex=(id:App)=>s.layout.layers.findIndex(layer=>layer.agent===id);
  const index=layerIndex(app);
  const layer=s.layout.layers[index];
  const layerText=(id:App)=>{
    const n=layerIndex(id);
    return n<0?"未绑定":("第 "+(n+1)+" 层"+(s.layout.layers[n].enabled?"":" · 已停用"));
  };
  const name=agentNames[app];
  const code=app==="codex-desktop";
  function scenario(next:Fault[]){
    collapse(false);setIssues({...issues,[app]:next});verify(false);
  }
  function select(id:App){pick(id);verify(false);}
  function retest(){
    setBusy(true);
    timer.current=window.setTimeout(()=>{
      setIssues({...issues,[app]:issues[app].slice(1)});
      setBusy(false);verify(true);
    },550);
  }
  function configure(){
    if(app==="codex-desktop")return;
    close();s.configureAgent(app);
  }
  const status=(id:App)=>{
    const issue=issues[id][0];
    if(id===app&&busy)return "检测中…";
    return issue?checks[issue][1]:"接入正常";
  };
  const remedy=<div className="ad-fix" aria-live="polite">
    <p>{busy?"正在检查 "+name+"…":fault?(fault==="stopped"&&code?"先启动 ChatGPT，再检查 Codex Micro 插件。":checks[fault][2]):
      (code?"插件已连接，原生动作在 ChatGPT 的 Codex Micro 插件中设置。":"已读到最近会话。")+
      (!layer?"添加对应层后即可使用会话键。":!layer.enabled?"请先启用对应层。":!layer.sessions?"上排六键当前为功能键。":!s.connected?"键盘离线，连接后再试会话键。":"切到对应层后，可按 K01 打开最近的对话。")}</p>
    <div className="ad-actions">
      {!code&&<button disabled={busy} onClick={configure}><SlidersHorizontal/>接入设置</button>}
      {!fault&&!layer&&<button disabled={busy} onClick={()=>{suggest(app);close();s.openAdd();}}>{s.layout.layers.length>=6?"替换层":"添加层"}</button>}
      <button className="btn primary" disabled={busy} onClick={retest}>
        {busy?"检测中…":fault&&comparison?checks[fault][3]:verified?"再次检测":"重新检测"}
      </button>
    </div>
  </div>;
  return <dialog className="st-center ad-dialog" data-view="B" data-mode={view} ref={dialog}
    aria-label="Agent 接入与诊断" onCancel={e=>{e.preventDefault();close();}}>
    <div className="st-header">
      <button className="st-icon" aria-label="返回 Agent 设置" onClick={back}><Back/></button>
      <h2>接入与诊断</h2>
      {comparison?<div className="st-variants">{views.map(([id,label])=>
        <button key={id} aria-label={id+" "+label} title={label} aria-pressed={view===id} onClick={()=>{collapse(false);setView(id);}}>{id}</button>)}</div>:<small>模拟状态</small>}
      <button className="st-icon" aria-label="关闭诊断" onClick={close}><X/></button>
    </div>
    <div className="ad-content" key={view}>
      {view==="A"?apps.map(id=><div key={id} className="ad-entry">
        <button className="ad-row" aria-expanded={id===app&&!collapsed} disabled={busy} onClick={()=>{collapse(id===app&&!collapsed);select(id);}}>
          <i className="ad-dot" data-warn={!!issues[id].length}/><strong>{agentNames[id]}</strong>
          <small>{layerText(id)}</small><span>{status(id)}</span><CaretDown/>
        </button>
        {app===id&&!collapsed&&remedy}
      </div>):<>
        <nav aria-label="选择 Agent">{apps.map(id=><button key={id} disabled={busy} aria-pressed={id===app}
          onClick={()=>select(id)}>{agentNames[id]}</button>)}</nav>
        {view==="B"?<>
          <div className="ad-list">{steps.map((step,i)=>{
            const state=i<position?"ok":i>position?"skip":"warn";
            return <div key={step} data-result={state}>
              {state==="ok"?<Check weight="bold"/>:<i/>}
              {step==="stopped"&&code?"ChatGPT":checks[step][0]}
              <span>{state==="ok"?"通过":state==="skip"?"待检测":status(app)}</span>
            </div>;
          })}</div>
        </>:<div className="ad-guide" data-ready={!fault&&!busy}>
          <div className="ad-track">{steps.map((step,i)=><i key={step} data-done={i<position} data-now={i===position}/>)}</div>
          <div className="ad-symbol">{fault||busy?<Pulse/>:<Check weight="bold"/>}</div>
          <small>{fault?"第 "+(position+1)+" / "+steps.length+" 步 · "+checks[fault][0]:"已完成 "+steps.length+" 项检查"}</small>
          <h3>{status(app)}</h3>
        </div>}
        {remedy}
      </>}
    </div>
    {comparison&&<div className="ad-foot">
      <label>模拟场景
        <select aria-label="模拟场景" disabled={busy} value={issues[app].length>1?"series":fault??"ok"}
          onChange={e=>{
            const value=e.target.value;
            scenario(value==="series"?[...steps]:value==="ok"?[]:[value as Fault]);
          }}>
          <option value="ok">接入正常</option>
          {steps.map(step=><option key={step} value={step}>{checks[step][1]}</option>)}
          <option value="series">连续排查</option>
        </select>
      </label>
      <small>{view==="A"?name:layerText(app)}</small>
    </div>}
  </dialog>;
}
