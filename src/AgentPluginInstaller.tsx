import {useState} from "react";
import {desktop,installAgentPlugin} from "./bridge";

export function AgentPluginInstaller({agent}:{agent:"deepseek"|"cursor"}){
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  return <>
    <button className="btn primary" disabled={busy||!desktop} onClick={()=>{
      setBusy(true);setMessage("");void installAgentPlugin(agent).then(setMessage).catch(e=>setMessage(String(e))).finally(()=>setBusy(false));
    }}>{busy?"正在安装插件…":agent==="deepseek"?"修复接入":"安装／修复接入插件"}</button>
    {message&&<p className="panel-note" role="status">{message}</p>}
    <p className="panel-note">安装完成后，请保存工作并重新打开对应软件。会话列表出现后即可绑定上排六键。</p>
  </>;
}
