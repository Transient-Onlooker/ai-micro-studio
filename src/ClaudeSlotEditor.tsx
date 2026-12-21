import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { agentSlots, configureAgentSlots, openAgentSlot, claudeSlots, configureClaudeSlots, openClaudeSlot, workbuddySlots, configureWorkbuddySlots, openWorkbuddySlot, deepseekSlots, configureDeepseekSlots, openDeepseekSlot, type ClaudeSlots, type ClaudeSlotChange } from "./bridge";

export function useClaudeSlots(enabled:boolean,agent:string="claude-desktop") {
  const bridged=["deepseek","cursor"].includes(agent);
  const readSlots=bridged?()=>agentSlots(agent):agent==="deepseek"?deepseekSlots:agent==="workbuddy"?workbuddySlots:claudeSlots;
  const configureSlots=bridged?(change:ClaudeSlotChange)=>configureAgentSlots(agent,change):agent==="deepseek"?configureDeepseekSlots:agent==="workbuddy"?configureWorkbuddySlots:configureClaudeSlots;
  const [snapshot,setSnapshot]=useState<ClaudeSlots|null>(null), [error,setError]=useState(""), [pollError,setPollError]=useState(""), [busy,setBusy]=useState(false);
  const mutating=useRef(false);
  const generation=useRef(0);
  useEffect(()=>{
    setSnapshot(null);
    if(!enabled)return;
    let alive=true,pending=false;
    const poll=async()=>{if(pending || mutating.current)return;pending=true;const version=generation.current;
      try{const next=await readSlots();if(alive && version===generation.current){setSnapshot(next);setPollError("");}}
      catch(e){if(alive)setPollError(String(e));}finally{pending=false;}};
    void poll();const timer=setInterval(()=>void poll(),800);
    return()=>{alive=false;clearInterval(timer);};
  },[enabled,agent]);
  async function change(input:ClaudeSlotChange) {
    if(mutating.current)return false;mutating.current=true;generation.current++;setBusy(true);
    try{setSnapshot(await configureSlots(input));setError("");return true;}
    catch(e){setError(String(e));return false;}finally{mutating.current=false;setBusy(false);}
  }
  async function changeSettings(input:Pick<ClaudeSlotChange,"enabled"|"source">) {
    try { const latest=await readSlots();return await change({...input,expectedRevision:latest.revision}); }
    catch(e){setError(String(e));return false;}
  }
  return {snapshot,error:error || pollError,busy,change,changeSettings};
}
export function ClaudeSlotEditor({state,index,busy,onChange,onDraft,agent="claude-desktop"}:{state:ClaudeSlots;index:number;busy:boolean;onChange:(change:ClaudeSlotChange)=>Promise<boolean>;onDraft:(dirty:boolean,save:()=>Promise<boolean>)=>void;agent?:string}) {
  const workbuddy=agent==="workbuddy";
  const stable=state.stableSlots===true;
  const recentOrder=!stable && (workbuddy || agent==="deepseek");
  const slot=state.slots[index];
  const [id,setId]=useState(slot?.id??""),[pinned,setPinned]=useState(slot?.pinned??false);
  const [base,setBase]=useState({id:slot?.id??"",pinned:slot?.pinned??false,revision:state.revision});
  const [notice,setNotice]=useState(""),[opening,setOpening]=useState(false);
  const dirty=id!==base.id || pinned!==base.pinned;
  useEffect(()=>{if(!dirty){setId(slot?.id??"");setPinned(slot?.pinned??false);setBase({id:slot?.id??"",pinned:slot?.pinned??false,revision:state.revision});}},[slot?.id,slot?.pinned,state.revision,dirty]);
  const save=async()=>{const ok=await onChange({expectedRevision:base.revision,slot:index,id:id||null,pinned});if(ok){setBase({id,pinned,revision:base.revision+1});setNotice("");}return ok;};
  useLayoutEffect(()=>{onDraft(dirty,save);});
  useLayoutEffect(()=>()=>onDraft(false,async()=>false),[]);
  const candidates=state.sessions.filter(s=>!s.archived && !state.slots.some(b=>b.index!==index && b.id===s.id));
  return <>
    <div className="session-current" data-state={slot?.session?.code??0}>
      <span className="session-light" aria-hidden="true" />
      <div><strong>{slot?.session?.title??(slot?.id?"会话暂不可用":"暂无可用会话")}</strong>
        <p>{slot?.session?.project || `可用的 ${agent==="cursor"?"Cursor":agent==="deepseek"?"DeepSeek Harness":workbuddy?"WorkBuddy":"Claude Code"} 会话会自动分配到空位`}</p>
        <span>{slot?.session?.state??"空位"}{state.selected===slot?.id && slot?.id?" · 最近查看":""}</span>
      </div>
    </div>
    <button className="btn" disabled={!slot?.session || slot.session.archived || !!state.error || opening || busy} onClick={()=>{
      if(!slot?.id)return;setOpening(true);setNotice("");void (["deepseek","cursor"].includes(agent)?openAgentSlot(agent,index,slot.id):(workbuddy?openWorkbuddySlot:openClaudeSlot)(index,slot.id)).catch(e=>setNotice(String(e))).finally(()=>setOpening(false));
    }}>打开这个会话</button>
    <label className="field"><span>绑定会话</span><select aria-label="绑定会话" value={id} onChange={e=>{setId(e.target.value);if(recentOrder)setPinned(!!e.target.value);else if(!e.target.value)setPinned(false);}}>
      <option value="">自动分配可用会话</option>
      {!!id && !candidates.some(s=>s.id===id) && <option value={id}>原会话（暂不可用）</option>}
      {candidates.map(s=><option key={s.id} value={s.id}>{s.title} · {s.project || s.id.slice(-8)}</option>)}
    </select></label>
    {<label className="scope"><input type="checkbox" checked={pinned} disabled={!id} onChange={e=>setPinned(e.target.checked)}/><strong>固定在这个按键，不自动替换</strong></label>}
    {stable ? <p className="panel-note">新会话先补空位，后台更新不会改变键位。六键已满时，主动打开其他会话会替换最久未用的空闲会话。固定、运行中和等待处理的会话会保留。</p> :
      <p className="panel-note">{recentOrder?`按 ${workbuddy?"WorkBuddy":"DeepSeek Harness"} 会话最后更新时间从新到旧排列，最新会话在 K01；继续工作产生更新后自动前移，单纯查看不会前移。手动固定的按键保留原位，其余位置按时间排序。选择其他会话会同时将其固定；取消固定后恢复自动排序。`:agent==="cursor"?"会话自动填入空位，已有位置保持不变。可以手动更换绑定；固定的会话即使暂时不可用也会保留。":"按最近活动自动分配六个会话，旧会话重新活跃也会补入。运行中、等待处理、当前查看和固定的会话优先保留，其他按键位置不移动。"}</p>}
    {!!state.waiting && <p className="session-waiting" role="status">{(stable || recentOrder)?`另有 ${state.waiting} 个会话未分配到六键，可在上方选择并固定。`:`有 ${state.waiting} 个新会话等待位置，可在上方选择替换。`}</p>}
    {!!state.error && <p className="integration-error" role="status">{state.error}</p>}
    {!!notice && <p className="panel-note" role="status">{notice}</p>}
    {!!state.notice && <p className="panel-note" role="status">{state.notice}</p>}
    <div className="editor-end"><div className="editor-actions"><span className="small muted">移出按键不会关闭或删除对话</span><div className="flex gap">
      <button className="btn" disabled={!dirty || busy} onClick={()=>{setId(slot?.id??"");setPinned(slot?.pinned??false);setBase({id:slot?.id??"",pinned:slot?.pinned??false,revision:state.revision});}}>撤销修改</button>
      <button className="btn primary" disabled={!dirty || busy} onClick={()=>void save()}>保存</button>
    </div></div></div>
  </>;
}
