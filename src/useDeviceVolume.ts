import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {desktop} from "./bridge";
import type {RuntimeStatus} from "./model";
type Volume={deviceId:string;revision:number;volumePercent:number;sleepMinutes:number;buzzerEnabled:boolean;previewSupported:boolean};
export function useDeviceVolume(active:boolean,status:Pick<RuntimeStatus,"deviceConnected"|"transport">){
  const [saved,setSaved]=useState<Volume|null>(null),[value,setValue]=useState(0),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const generation=useRef(0);
  // 试听在后台完成，不切换整个面板的 disabled 状态；读写仍等待其结束。
  const previewTask=useRef<Promise<void>|null>(null);
  const savingVolume=useRef(false);
  const available=desktop&&status.deviceConnected&&(status.transport==="USB HID"||status.transport==="蓝牙 HID");
  const load=async()=>{
    const current=++generation.current;setSaved(null);setNotice("");
    if(!active||!available){setBusy(false);return;}
    setBusy(true);
    try{await previewTask.current;if(current!==generation.current)return;const result=await invoke<Volume>("read_device_volume");if(current===generation.current){setSaved(result);setValue(result.volumePercent);}}
    catch(e){if(current===generation.current)setNotice(String(e));}
    finally{if(current===generation.current)setBusy(false);}
  };
  useEffect(()=>{void load();return()=>{generation.current++;};},[active,available,status.transport]);
  const persist=async()=>{
    if(savingVolume.current)return;
    savingVolume.current=true;
    try {
      await previewTask.current;
      if(!saved||value===saved.volumePercent)return;
      const result=await invoke<Volume>("save_device_volume",{deviceId:saved.deviceId,revision:saved.revision,volume:value});
      setSaved(result);setValue(result.volumePercent);
    } finally {savingVolume.current=false;}
  };
  const preview=async(previewValue=value)=>{
    if(!active||!available||!saved?.previewSupported||busy||savingVolume.current)return;
    if(previewTask.current)return previewTask.current;
    const current=generation.current;setNotice("");
    const task=invoke("preview_device_volume",{deviceId:saved.deviceId,volume:previewValue})
      .then(()=>{}).catch(e=>{if(current===generation.current)setNotice(String(e));});
    previewTask.current=task;
    try{await task;}finally{if(previewTask.current===task)previewTask.current=null;}
  };
  return {saved,value,setValue,busy,notice,available,load,persist,preview};
}
