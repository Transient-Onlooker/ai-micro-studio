import {useSyncExternalStore} from "react";
import type {SceneProps} from "../src/LayersPage";
import {X} from "./icons";
import {getState,readSlots,subscribe} from "./simulator";
import "./recent-sessions.css";

function elapsed(updated:number){
  const minutes=Math.max(0,Math.floor((Date.now()-updated)/60000));
  if(!minutes)return "刚刚";
  if(minutes<60)return minutes+" 分钟前";
  if(minutes<1440)return Math.floor(minutes/60)+" 小时前";
  return Math.floor(minutes/1440)+" 天前";
}

export function RecentSessions({s,agent}:{s:SceneProps;agent:"workbuddy"|"claude"}){
  useSyncExternalStore(subscribe,getState);
  const {slots}=readSlots(agent);
  const layer=s.layout.layers[s.pos];
  return <section className="l-side sb sb-panel recent-panel" aria-label="最近对话">
    <div className="sb-top">
      <h2>最近对话</h2>
      <button className="l-icon" aria-label="关闭按键设置" title="关闭 (Esc)" onClick={s.closeKey}><X/></button>
    </div>
    <div className="sb-sub">
      <b>{agent==="workbuddy"?"WorkBuddy":"Claude Code"}</b>
      <div className="l-toggle sb-toggle" role="group" aria-label="上排六键模式">
        <button aria-pressed="true" title="上排六键使用会话模式">会话</button>
        <button aria-pressed="false" title="将上排六键切换为功能键" onClick={()=>s.changeLayer({...layer,sessions:false})}>功能</button>
      </div>
    </div>
    <div className="recent-rows" role="group" aria-label="按最后更新时间排序">
      {slots.map(({index,session})=>{
        const key="K0"+(index+1);
        return <button key={key} aria-pressed={s.control===key} onClick={()=>s.editControl(key)}
          title={session?key+" · "+session.title+" · "+session.state:key+" · 暂无对话"}>
          <span>{key}</span>
          <b>{session?.title??"暂无对话"}</b>
          {session && (session.code===1?<small>{elapsed(session.updated)}</small>:
            <small><i data-event={session.code}/>{session.state}</small>)}
        </button>;
      })}
    </div>
    <small className="recent-rule">按最后更新时间排序，仅查看不会改变顺序。</small>
  </section>;
}
