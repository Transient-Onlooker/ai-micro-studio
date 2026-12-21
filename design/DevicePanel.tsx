import {BatteryLevel} from "./BatteryLevel";
import {useEffect,useRef,useState,useSyncExternalStore} from "react";
import {ArrowClockwiseIcon as Refresh} from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import {Keyboard,Check} from "./icons";
import {Modal} from "../src/components";
import {getState,setConnection,subscribe,finishPreviewUpdate,setFirmwarePending} from "./simulator";
import "./device-panel.css";

// 仅用于预览的示例版本与更新说明，不访问发布服务。
const releases={
  app:{label:"桌面软件",title:"AI Micro Studio",version:"0.3.0-beta.24",
    notes:["在同一窗口检查软件和键盘固件更新。","集中查看 Agent 接入状态和处理建议。"]},
  firmware:{label:"设备固件",title:"AI Micro",version:"0.3.0-beta.8",
    notes:["优化双击切层时的灯光提示。","改善 USB 重连后的会话状态同步。"]},
};
export type UpdateKind=keyof typeof releases;
export function updateAvailability(state:ReturnType<typeof getState>){
  return {app:state.studioVersion!==releases.app.version,
    firmware:state.firmwarePending||(state.connection!=="offline"&&state.firmware!==releases.firmware.version)};
}
type Phase="ready"|"checking"|"confirm"|"updating"|"interrupted"|"failed"|"done"|"reading";
const params=new URLSearchParams(window.parent.location.search);
const channels=[["usb","USB"],["bluetooth","蓝牙"],["offline","断开"]] as const;

export function DevicePanel({initial="firmware",onClose}:{initial?:UpdateKind;onClose:()=>void}){
  const state=useSyncExternalStore(subscribe,getState);
  const {connection,battery,firmware,snapshot,studioVersion,firmwarePending}=state;
  const [kind,select]=useState(initial);
  const [phase,show]=useState<Phase>("ready");
  const [progress,setProgress]=useState(0);
  const failOnce=useRef(params.get("fault")==="network");
  const device=kind==="firmware",usb=connection==="usb",online=connection!=="offline";
  const current=device?firmware:studioVersion;
  const release=releases[kind],available=updateAvailability(state);
  const pending=device&&firmwarePending;
  const latest=current===release.version;
  const active=phase==="updating",reading=phase==="reading";
  const busy=active||reading||phase==="checking";
  const locked=reading||(active&&progress>=40);
  const layer=snapshot.layout.layers[snapshot.layer-1];
  const step=progress<28?"正在下载":progress<40?"正在校验签名":progress<86?
    (device?"正在写入固件":"正在安装软件"):(device?"键盘重启中，正在核对版本":"正在重新打开 Studio");

  useEffect(()=>{
    if(phase==="confirm"&&device&&!usb)show("ready");
  },[phase,device,usb]);
  useEffect(()=>{
    if(phase==="checking"||phase==="reading"){
      const timer=window.setTimeout(()=>{
        if(phase==="reading"){
          if(getState().connection!=="usb"){show("interrupted");return;}
          finishPreviewUpdate("firmware",release.version);show("done");return;
        }
        show("ready");
      },680);
      return ()=>window.clearTimeout(timer);
    }
    if(phase!=="updating")return;
    let value=0;
    const timer=window.setInterval(()=>{
      if(device&&getState().connection!=="usb"){
        window.clearInterval(timer);show("interrupted");return;
      }
      value+=2;setProgress(value);
      if(failOnce.current&&value===18){
        failOnce.current=false;window.clearInterval(timer);show("failed");return;
      }
      // 进入重启阶段后即使断开，也要保留待核对状态，避免重复刷写。
      if(device&&value===86)setFirmwarePending(true);
      if(value>=100){
        window.clearInterval(timer);
        finishPreviewUpdate(kind,release.version);show("done");
      }
    },110);
    return ()=>window.clearInterval(timer);
  },[phase,device,kind,release]);

  const interrupted=phase==="interrupted",failed=phase==="failed",confirm=phase==="confirm";
  const blocked=device&&!usb;
  const headline=active?step:reading?"正在读取键盘版本":phase==="checking"?"正在检查更新…":
    pending?"等待核对固件版本":interrupted?"USB 已断开，更新中止":failed?"下载未完成":
    phase==="done"?"更新完成":device&&!online?"键盘未连接":latest?"已是最新版本":
    confirm?"确认更新"+release.label+"？":"发现新版本";
  const message=active?(device?"请保持 USB 连接，暂时无法操作键盘。":"请勿退出 Studio。"):
    pending?(usb?"请核对键盘当前运行的固件版本。":"连接原来的键盘，核对运行版本后再决定是否重试。"):
    interrupted?"请重新连接原来的键盘，再检查并重试。":failed?"网络连接中断，请检查网络后重试。":
    phase==="done"?(device?"键盘已重新连接，运行版本已核对。":"Studio 已重新打开，原有配置已保留。"):
    device&&!online?"连接键盘后即可检查固件版本。":latest?"无需更新。":
    confirm?(device?"更新期间键盘会暂停工作并重启。请勿拔掉 USB 线。":"Studio 将自动重启，当前草稿会保留。"):
    device&&!usb?"蓝牙可查看版本。更新固件前，请用 USB 线连接键盘。":"";
  const actions=active||reading?(!locked&&<button className="btn" onClick={()=>show("ready")}>{progress<28?"取消下载":"取消更新"}</button>):
    phase==="checking"?null:blocked&&(!online||!latest)?
    <button className="btn primary" onClick={()=>setConnection("usb")}>{online?"切换到 USB":"重新连接 USB"}</button>:
    pending?<button className="btn primary" onClick={()=>show("reading")}>核对版本</button>:
    latest?<button className="btn primary" onClick={onClose}>完成</button>:
    confirm?<><button className="btn" onClick={()=>show("ready")}>取消</button>
      <button className="btn primary" onClick={()=>{setProgress(0);show("updating");}}>确认更新</button></>:
    <><button className="btn" onClick={onClose}>稍后</button>
      <button className="btn primary" onClick={()=>show("confirm")}>{failed||interrupted?"重试更新":device?"更新固件":"更新软件"}</button></>;

  return <Modal title="在线更新" className={"l-dialog preview-device"+(locked?" pd-locked":"")}
    onClose={()=>{if(!locked)onClose();}}
    actions={<><span className="l-note">模拟预览 · 不会实际安装</span>{actions}</>}>
    <div className="pd-tabs" role="group" aria-label="更新对象">
      {(["app","firmware"] as const).map(id=><button key={id} aria-label={releases[id].label} aria-description={available[id]?"有更新":undefined} disabled={busy} aria-pressed={kind===id}
        onClick={()=>{if(id!==kind){select(id);show("ready");}}}>
        {releases[id].label}{available[id]&&<i aria-hidden="true"/>}
      </button>)}
    </div>
    <div className="pd-summary">
      {device?<span className="pd-keyboard"><Keyboard/></span>:<img src="/assets/ai-micro.svg" width="42" height="42" alt=""/>}
      <div><strong>{release.title}</strong>
        <p>{device&&!online?"上次连接 · ":"当前版本 "}{current}</p></div>
      <button className="pd-refresh" disabled={busy||confirm||pending||(device&&!online)} onClick={()=>show("checking")}>
        <Refresh/>检查更新
      </button>
    </div>
    {device&&<div className="pd-link">
      <span>{online?<>{battery!=null&&<><BatteryLevel percent={battery}/> · </>}第 {snapshot.layer} 层 {layer?.name}</>:"未连接"}</span>
      {params.has("updates")?<div className="l-toggle" role="group" aria-label="模拟连接">
        {channels.map(([key,label])=><button key={key} aria-pressed={connection===key}
          onClick={()=>setConnection(key)}>{label}</button>)}
      </div>:online&&<span>{usb?"USB 已连接":"蓝牙已连接"}</span>}
    </div>}
    <div className="pd-update" role="status" data-error={failed||interrupted}>
      <div className="pd-line">{latest&&!busy&&(!device||online)&&<Check weight="bold"/>}
        <strong>{headline}</strong>
        {active?<b>{progress}%</b>:!latest&&!busy&&(!device||online||pending)&&<span>{release.version}</span>}
      </div>
      {active&&<progress value={progress} max={100} aria-label={release.label+"更新进度"}/>}
      {!busy&&!latest&&!confirm&&!interrupted&&!pending&&!failed&&(!device||online)&&
        <ul>{release.notes.map(note=><li key={note}>{note}</li>)}</ul>}
      {message&&<p>{message}</p>}
    </div>
  </Modal>;
}
