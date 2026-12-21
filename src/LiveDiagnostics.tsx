import {useEffect,useState,useRef,useLayoutEffect} from "react";
import {CaretLeftIcon as Back} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {CaretDown,X} from "../design/icons";
import {workBuddyIntegration,claudeIntegration,workbuddySlots,claudeSlots,desktop} from "./bridge";
import {agentNames} from "./layers";
import type {SceneProps} from "./LayersPage";
import "../design/agent-diagnostics.css";
const apps=["codex-desktop","workbuddy","claude-desktop"] as const;
type App=typeof apps[number];
type Result={label:string;detail:string;warn?:boolean};
async function check(id:App):Promise<Result>{
  if(!desktop)return {label:"需 Studio",detail:"请在电脑端打开 AI Micro Studio 查看本机接入状态。"};
  if(id==="codex-desktop")return {label:"插件管理",detail:"在 ChatGPT 的 Codex Micro 插件中检查原生连接与动作。"};
  try{
    const [connection,slots]=await Promise.all(id==="workbuddy"?[workBuddyIntegration(),workbuddySlots()]:[claudeIntegration(),claudeSlots()]);
    if(connection.error||!connection.configured)return {label:"需配置",warn:true,detail:connection.error||"请检查接入目录及读取权限。"};
    if(slots.error)return {label:"读取异常",warn:true,detail:slots.error};
    if(!slots.running)return {label:"未启动",warn:true,detail:"请启动 "+agentNames[id]+"，打开会话后重新检测。"};
    const n=slots.slots.filter(x=>x.session).length;
    return {label:n?"已接入":"暂无会话",detail:n?"已读取 "+n+" 个会话。"+(id==="workbuddy"?"使用 K11 录音时，请先让 WorkBuddy 位于前台。":""):"请打开一个会话再试。"};
  }catch(e){return {label:"检查失败",warn:true,detail:String(e)};}
}
export function AgentDiagnostics({open,s,back,close}:{open:boolean;s:SceneProps;back:()=>void;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [active,pick]=useState<App>(),[revision,refresh]=useState(0);
  const [results,show]=useState<Partial<Record<App,Result>>>({});
  useLayoutEffect(()=>{if(open){const el=dialog.current!;el.showModal();return ()=>el.close();}},[open]);
  useEffect(()=>{
    if(!open)return;
    let closed=false;show({});
    for(const id of apps)void check(id).then(result=>{if(!closed)show(prev=>({...prev,[id]:result}));});
    return ()=>{closed=true;};
  },[revision,open]);
  if(!open)return null;
  return <dialog ref={dialog} className="st-center ad-dialog" data-view="B" aria-label="Agent 接入与诊断" onCancel={close}>
    <div className="st-header"><button className="st-icon" onClick={back} aria-label="返回"><Back/></button>
      <h2>接入与诊断</h2><button className="st-icon" onClick={close} aria-label="关闭"><X/></button></div>
    <div className="ad-content">{apps.map(id=>{
      const n=s.layout.layers.findIndex(l=>l.agent===id),result=results[id];
      return <div key={id} className="ad-entry">
        <button className="ad-row" aria-expanded={active===id} onClick={()=>pick(active===id?undefined:id)}>
          <i className="ad-dot" data-warn={!!result?.warn}/><strong>{agentNames[id]}</strong><small>{n<0?"未绑定":"第 "+(n+1)+" 层"}</small><span>{result?.label??"检测中…"}</span><CaretDown/>
        </button>
        {active===id&&<div className="ad-fix"><p>{result?.detail}</p><div className="ad-actions">
          {desktop&&id!=="codex-desktop"&&<button onClick={()=>{close();s.configureAgent(id);}}>接入设置</button>}
          {n<0&&<button onClick={()=>{close();s.openAdd();}}>添加层</button>}
          <button className="btn primary" onClick={()=>refresh(revision+1)}>重新检测</button></div></div>}
      </div>;
    })}</div>
  </dialog>;
}
