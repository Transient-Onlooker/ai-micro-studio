import {useState,useSyncExternalStore} from "react";
import {desktop} from "./bridge";
import {inputWarning,isOfficialSource,labNotice,useUpdates} from "./Updates";
import {Modal} from "./components";
import {getState,subscribe} from "./studioLive";
import "../design/device-panel.css";
export type UpdateKind="app"|"firmware";
export const updateAvailability=(state:ReturnType<typeof getState>)=>state.updates;
const labels:Record<string,string>={idle:"检查可用版本",checking:"正在检查更新…",available:"发现新版本",downloading:"正在下载",verifying:"正在校验签名",writing:"正在写入固件，请勿断开 USB",reconnecting:"正在核对版本",installing:"正在安装",pending:"等待核对版本",latest:"已是最新版本",installed:"更新完成",error:"更新未完成"};
export function DevicePanel({onClose,initial="firmware"}:{onClose:()=>void;initial?:UpdateKind}){
  const state=useSyncExternalStore(subscribe,getState);
  const [kind,select]=useState(initial),[confirm,ask]=useState(false);
  const {snapshot,running,act,error}=useUpdates();
  const device=kind==="firmware",raw=snapshot[kind],busy=running||snapshot.busy;
  const hint=state.hints[kind];
  // 官方版没有分层 HID，必须允许在主界面离线时通过 USB 串口检查和升级。
  const usbOnly=device&&state.connection==="offline";
  const official=device&&isOfficialSource(raw.current);
  const outdated=!usbOnly&&((device&&raw.current!==state.firmware)||(raw.phase==="available"&&hint!==raw.version));
  const item=!busy&&outdated&&["available","latest","installed"].includes(raw.phase)
    ?{...raw,phase:"idle",version:"",notes:""}:raw;
  const discovered=hint&&!busy&&["idle","latest","installed"].includes(item.phase);
  const name=device?"AI Micro":"AI Micro Studio";
  const version=device?(usbOnly?(["available","installed","latest","pending"].includes(raw.phase)?raw.current:""):state.firmware):state.studioVersion;
  const blocked=device&&state.connection==="bluetooth";
  const confirming=confirm&&item.phase==="available";
  return <Modal title="在线更新" className="l-dialog preview-device" onClose={()=>{if(!busy)onClose();}}
    actions={<>{confirming&&<button className="btn" onClick={()=>ask(false)}>取消</button>}
    {desktop&&<button className="btn primary" disabled={busy||blocked} onClick={()=>{
      if(item.phase==="available"&&!confirming){ask(true);return;}
      ask(false);void act((confirming?"install_":"check_")+kind+"_update");
    }}>{confirming?"确认更新":item.phase==="available"?(device?"更新固件":"更新软件"):"检查更新"}</button>}</>}>
    <div className="pd-tabs">{(["app","firmware"] as const).map(id=><button key={id} disabled={busy}
      aria-pressed={id===kind} onClick={()=>{select(id);ask(false);}}>{id==="app"?"桌面软件":"设备固件"}{state.updates[id]&&<i/>}</button>)}</div>
    <div className="pd-summary"><img src="/assets/ai-micro.svg" width="42" alt=""/><div><strong>{name}</strong>
      <p>{version?"当前版本 "+(official?"官方版 "+version.slice(1).split("-")[0]:labNotice(version)?"实验室版 "+version.split("-")[0]:version):"尚未读取版本"}</p></div><small>{device&&state.battery!=null?state.battery+"%":""}</small></div>
    <div className="pd-update" role="status"><div className="pd-line"><strong>{!desktop?"请在桌面版 Studio 中检查更新":blocked?"请连接 USB 数据线":discovered?"发现新版本":labels[item.phase]||"检查更新"}</strong><span>{discovered?hint:item.phase==="available"||item.phase==="pending"?item.version:""}</span></div>
      {busy&&<progress max={100} value={item.progress}/>}
      {official&&item.phase==="available"&&<p role="alert" style={{color:"var(--danger)"}}>{inputWarning}</p>}
      <p>{confirming&&official?"确认升级到统一固件？更新期间请保持 USB 连接。":confirming?(device?(labNotice(raw.current)||"更新前请导出配置。")+"更新时请勿断开 USB。":"安装完成后将重新打开 Studio。"):discovered?(blocked?"通过 USB 连接后可更新固件。":"点击「检查更新」核对版本并查看更新说明。"):item.error||error||(item.phase==="available"?item.notes:"")||(device&&!state.firmware?"用 USB 连接键盘后点击「检查更新」。官方版无需先连接 Studio。":"")}</p>
    </div>
  </Modal>;
}
