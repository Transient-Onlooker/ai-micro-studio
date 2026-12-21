import {useRef, useState} from "react";
import {createPortal} from "react-dom";
import {Modal} from "./Modal";
import "./factory-reset.css";

export type ResetTarget = {id:string; firmware:string; partition:string; generation:number};

export function FactoryReset({usb,dirty,busy,prepare,confirm,check,onDone}:{
  usb:boolean; dirty:boolean; busy:boolean;
  prepare:()=>Promise<ResetTarget>; confirm:(target:ResetTarget)=>Promise<boolean>; check:(target:ResetTarget)=>Promise<boolean>; onDone:()=>void;
}){
  const [phase,setPhase]=useState<"idle"|"reading"|"ready"|"sending"|"checking"|"unknown"|"error">("idle");
  const [target,setTarget]=useState<ResetTarget>();
  const [error,setError]=useState("");
  const locked=useRef(false);
  const reason=!usb?"请通过 USB 连接键盘。":dirty?"请先保存或撤销修改。":"";
  const pending=phase==="reading"||phase==="sending"||phase==="checking";
  function close(){
    if(locked.current)return;
    setPhase("idle");setTarget(undefined);setError("");
  }
  async function run(action:"reading"|"sending"|"checking"){
    if(locked.current||busy||(action!=="checking"&&reason)||(action!=="reading"&&!target))return;
    locked.current=true;
    setPhase(action);setError("");
    try{
      if(action!=="reading"&&target){
        const done=await (action==="checking"?check(target):confirm(target));
        if(!done){setPhase("unknown");return;}
        setPhase("idle");setTarget(undefined);onDone();
      }else{
        setTarget(await prepare());setPhase("ready");
      }
    }catch(e){
      if(action==="checking"){setPhase("unknown");return;}
      setError(e instanceof Error&&e.name==="NotFoundError"?"已取消选择设备。":e instanceof Error?e.message:String(e));
      setPhase("error");
    }finally{locked.current=false;}
  }
  return <div className="am-reset" onKeyDown={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}>
    <button type="button" disabled={!!reason||busy||pending} onClick={()=>run("reading")}>恢复出厂设置</button>
    {reason&&<small>{reason}</small>}
    {phase!=="idle"&&createPortal(<Modal className={"am-reset-modal"+(pending?" pending":"")} title="恢复出厂设置" onClose={close}>
      {target&&<div className="am-reset-id" data-no-i18n>AI Micro · {target.firmware} · …{target.id.slice(-4)}</div>}
      {phase==="ready"&&<>
        <p>所有通道将恢复为单层 Codex。自定义按键、蓝牙配对和诊断记录将被清除，亮度和提示音将恢复默认值。</p>
        <p>键盘会自动重启并重新连接，固件版本不变。此操作无法撤销。</p>
        {reason&&<p role="alert">{reason}</p>}
      </>}
      {pending?<p role="status">{phase==="sending"?"正在恢复出厂设置，键盘会自动重启。请保持 USB 连接。":"正在核对键盘…"}</p>:<>
        {phase==="unknown"&&<p role="status">暂时无法确认键盘是否已恢复。请检查 USB 连接后重新检查，检查不会更改设置。</p>}
        {error&&<p role="alert">{error}</p>}
        <div className="am-reset-actions">
          <button type="button" onClick={close}>{error||phase==="unknown"?"关闭":"取消"}</button>
          {phase==="unknown"&&<button type="button" disabled={busy} onClick={()=>run("checking")}>重新检查</button>}
          {phase==="ready"&&<button type="button" className="am-confirm" disabled={!!reason||busy} onClick={()=>run("sending")}>确认恢复出厂设置</button>}
        </div>
      </>}
    </Modal>,document.body)}
  </div>;
}
