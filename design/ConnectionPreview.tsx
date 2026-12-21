import {BatteryLevel} from "./BatteryLevel";
import {useEffect,useRef,useState,useSyncExternalStore} from "react";
import {BluetoothIcon as Bluetooth} from "@phosphor-icons/react/dist/csr/Bluetooth";
import {PlugIcon as Plug} from "@phosphor-icons/react/dist/csr/Plug";
import {PlugsConnectedIcon as Linked} from "@phosphor-icons/react/dist/csr/PlugsConnected";
import {PlugsIcon as Unlinked} from "@phosphor-icons/react/dist/csr/Plugs";
import {ArrowClockwiseIcon as Retry} from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import {X} from "./icons";
import type {SceneProps} from "../src/LayersPage";
import {previewMode,getState,setConnection,subscribe,type Connection} from "./simulator";
import "./connection-preview.css";

const modes=[["A","极简顶栏"],["B","设备胶囊"],["C","离线提示条"]] as const;
type Mode=typeof modes[number][0];
const params=new URLSearchParams(window.parent.location.search);
const legacy=params.has('compare')||params.has('indicator');
const query=params.get("connection")?.toUpperCase();
const initial=modes.find(([id])=>id===query)?.[0];
const channels=[["usb","USB"],["bluetooth","蓝牙"],["offline","断开"]] as const;

// 模拟器即时报告断开，编辑器的设备回读稍后到达。两者均就绪后才显示生效层和保存入口。
export function useConnectionPreview(scene:SceneProps){
  const {connection,battery}=useSyncExternalStore(subscribe,getState);
  const [mode,choose]=useState<Mode|undefined>(initial);
  const [trying,wait]=useState(false);
  const last=useRef<Connection>("usb");
  const timer=useRef<number|undefined>(undefined);
  const online=scene.connected&&(!previewMode||connection!=="offline");
  const [restored,announce]=useState(false);
  const disconnected=useRef(false);
  useEffect(()=>{
    if(connection==="offline"){disconnected.current=true;announce(false);return;}
    last.current=connection;
    if(!online||!disconnected.current)return;
    disconnected.current=false;
    announce(true);
    const end=window.setTimeout(()=>announce(false),2400);
    return ()=>{window.clearTimeout(end);announce(false);};
  },[connection,online]);
  useEffect(()=>()=>window.clearTimeout(timer.current),[]);
  function change(value:Connection){
    window.clearTimeout(timer.current);wait(false);
    const wasOffline=getState().connection==="offline";
    setConnection(value);
    if(value!=="offline"&&(wasOffline||!scene.connected))scene.onConnect();
  }
  function reconnect(){
    if(trying||online||scene.busy)return;
    if(!previewMode){scene.onConnect();return;}
    wait(true);
    timer.current=window.setTimeout(()=>{
      wait(false);
      if(getState().connection==="offline")change(last.current);
    },850);
  }
  const sceneReady:SceneProps=online?(previewMode?{...scene,onDisconnect:()=>change("offline")}:scene):{...scene,connected:false,current:null,livePos:-1,activate:undefined,conflict:false,saved:undefined};
  const pending=trying||(previewMode&&!online&&connection!=="offline");
  const name=(connection==="bluetooth"?"蓝牙":connection==="usb"?"有线":"已连接")+
    (online&&scene.channel?" #"+scene.channel:"");
  return {mode:mode??(legacy?undefined:'A' as const),comparing:!!mode,choose,scene:sceneReady,battery,online,connection,name,change,reconnect,pending,
    restored:restored&&online&&!scene.conflict};
}
type Model=ReturnType<typeof useConnectionPreview>;

export function ConnectionDemo({m}:{m:Model}){
  if(!m.comparing)return null;
  return <div className="cp-demo" role="group" aria-label="连接展示对比">
    {modes.map(([id,title])=><button key={id} title={title} aria-label={id+" "+title}
      aria-pressed={id===m.mode} onClick={()=>m.choose(id)}>{id}{m.mode===id&&<span>{title}</span>}</button>)}
    <i/>
    {channels.map(([id,name])=><button key={id} aria-pressed={m.connection===id}
      aria-label={"模拟"+name} onClick={()=>m.change(id)}>{name}</button>)}
    <button aria-label="退出连接对比" title="退出对比，保留当前模拟连接" onClick={()=>m.choose(undefined)}><X/></button>
  </div>;
}

function RetryButton({m}:{m:Model}){
  return <button type="button" className="cp-retry" onClick={m.reconnect} disabled={m.pending||m.scene.busy}>
    <Retry/>{m.pending?"正在重连…":!previewMode&&!m.scene.dirty?"连接键盘":"重新连接"}
  </button>;
}
export function ConnectionBanner({m}:{m:Model}){
  if(m.mode!=="C"||(m.online&&!m.restored))return null;
  return <div className="cp-banner" data-online={m.online}>
    <div role="status">{m.online?<><Linked/><strong>{m.name} 已重连</strong>{m.scene.dirty?"草稿已保留，请手动保存":"键盘已就绪"}</>:
      <><Unlinked/><strong>键盘已断开</strong>{m.scene.dirty?"草稿已保留，重连后可保存到键盘":"可以继续离线编辑"}</>}</div>
    {!m.online&&<RetryButton m={m}/>}
  </div>;
}

export function ConnectionBadge({m}:{m:Model}){
  const {scene:s,mode,connection,name,battery,online}=m;
  if(!online)return mode==="C"?null:<div className="cp-inline" role="status">
    <Unlinked/><span title="键盘已断开，可继续编辑">{s.dirty?"离线草稿":previewMode?"离线编辑":"未连接"}</span><RetryButton m={m}/>
  </div>;
  const Transport=connection==="bluetooth"?Bluetooth:connection==="usb"?Plug:Linked;
  const power=battery==null?null:<span className="cp-power"><BatteryLevel percent={battery}/></span>;
  return <button type="button" className={mode==="B"?"cp-pill":"cp-inline"}
    aria-label="断开连接" aria-description={battery==null?name:name+"，电量 "+battery+"%"}
    title={name+" · 点击断开连接"} disabled={s.busy} onClick={s.onDisconnect}>
    <Transport/><span>{name}</span>{mode==="B"&&<><i/><b>{s.current?.name}</b></>}{power}
  </button>;
}
