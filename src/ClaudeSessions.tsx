import { useEffect, useState } from "react";
import { claudeStatus, selectClaudeRequest, type ClaudeSnapshot } from "./bridge";

export function ClaudeSessions() {
  const [state,setState] = useState<ClaudeSnapshot|null>(null);
  const [error,setError] = useState("");
  const [selected,setSelected] = useState("");
  useEffect(() => {
    let alive=true, pending=false;
    const poll=async()=>{if(pending)return;pending=true;try{const s=await claudeStatus();if(alive)setState(s);}catch(e){if(alive)setError(String(e));}finally{pending=false;}};
    void poll();const timer=setInterval(()=>void poll(),800);
    return()=>{alive=false;clearInterval(timer);};
  },[]);
  return <div>
    <p className="panel-note">{state?.lastEvent ? "已收到 Claude 桌面会话事件" : "等待 Claude 桌面会话事件；若未收到，请新建一个本地 Code 会话。"}</p>
    {state?.sessions.slice(-2).map(s=><div className="dialog-row" key={s.id}><span title={s.id}>{s.label} · {s.id.slice(0,8)}</span><span>{s.state}</span></div>)}
    {!!state?.requests.length && <>
      <label className="field"><span>待批准请求</span><select aria-label="待批准请求" value={selected} onChange={e=>setSelected(e.target.value)}>
        <option value="">选择要处理的请求</option>
        {state.requests.map(p=><option key={p.id} value={p.id}>{p.label} · {p.session.slice(0,8)} · {p.tool}</option>)}
      </select></label>
      <button className="btn" disabled={!state.requests.some(p=>p.id===selected) || state.selectedRequest===selected} onClick={()=>void selectClaudeRequest(selected).then(()=>setError("")).catch(e=>setError(String(e)))}>{state.selectedRequest===selected ? "已选中" : "选中请求"}</button>
      <p className="panel-note">在 Claude 核对具体操作后，使用已配置的批准／拒绝按键。每次选择仅处理这一条请求；超时交回 Claude。</p>
    </>}
    {error && <p className="integration-error" role="alert">{error}</p>}
  </div>;
}
