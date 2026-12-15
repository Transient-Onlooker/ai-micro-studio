import { useState } from "react";
import { launchCursorAgents } from "./bridge";
export function CursorAgentsLauncher(){
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  return <>
    <p>独立 Agents 窗口接入：保存工作并正常退出整个 Cursor，再从这里启动。无需修改 Cursor 的扩展设置。</p>
    <button className="btn primary" disabled={busy} onClick={()=>{setBusy(true);setMessage("");void launchCursorAgents().then(setMessage).catch(e=>setMessage(String(e))).finally(()=>setBusy(false));}}>{busy?"正在启动并连接…":"启动 Cursor Agents（六键接入）"}</button>
    {!!message && <p className="panel-note" role="status">{message}</p>}
    <p className="panel-note">保持一个独立 Agents 主窗口，侧边栏收起也可切换。重复身份、弹窗或不明确的目标窗口会拒绝切换。退出后需重新使用启动器，六键不会自动启动软件。</p>
  </>;
}
