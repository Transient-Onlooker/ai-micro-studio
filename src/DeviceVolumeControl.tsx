import {invoke} from "@tauri-apps/api/core";
import {SpeakerHighIcon} from "@phosphor-icons/react/dist/csr/SpeakerHigh";
import {SpeakerSlashIcon} from "@phosphor-icons/react/dist/csr/SpeakerSlash";
import {useSliderPreview} from "./useSliderPreview";
import {useDeviceVolume} from "./useDeviceVolume";
import "./device-volume-control.css";
import {AutoSleep,validSleep} from "./AutoSleep";

// 音量和休眠时间共用一个设备偏好版本，不能混入 v1 键盘布局或单层导出。
export type VolumeEdit={deviceId:string;revision:number;original:number;value:number;originalMinutes?:number;sleepMinutes?:number};
export function validVolumeEdit(edit:VolumeEdit){
  return !!edit&&typeof edit.deviceId==="string"&&!!edit.deviceId&&Number.isSafeInteger(edit.revision)&&edit.revision>=0&&
    [edit.original,edit.value].every(n=>Number.isInteger(n)&&n>=0&&n<=100)&&
    (edit.originalMinutes===undefined&&edit.sleepMinutes===undefined?edit.value!==edit.original:
      validSleep(edit.originalMinutes)&&validSleep(edit.sleepMinutes)&&edit.originalMinutes!==edit.sleepMinutes);
}
// 设备偏好复用当前连接，快速点完成再保存也要等本次短音结束。
let toneTask=Promise.resolve();
export async function writeVolume(edit:VolumeEdit){
  await toneTask;
  const reply=await invoke<{deviceId:string;volumePercent:number;sleepMinutes:number}>("save_device_volume",{
    deviceId:edit.deviceId,revision:edit.revision,volume:edit.value,sleepMinutes:edit.sleepMinutes,
  });
  if(reply.deviceId!==edit.deviceId||reply.volumePercent!==edit.value||
    (edit.sleepMinutes!==undefined&&reply.sleepMinutes!==edit.sleepMinutes))throw Error("设备设置回读不一致，已保留草稿。");
}

export function DeviceVolumeControl({transport,edit,change}:{
  transport?:string|null;edit:VolumeEdit|null;change:(next:VolumeEdit|null)=>void;
}){
  const {saved,busy,notice,preview,load,available}=useDeviceVolume(true,{deviceConnected:!!transport,transport});
  const stale=saved&&edit&&(edit.deviceId!==saved.deviceId||edit.revision!==saved.revision);
  const disabled=!available||busy||!saved||!!stale;
  const value=edit?.value??saved?.volumePercent??0;
  const minutes=edit?.sleepMinutes??saved?.sleepMinutes;
  const play=useSliderPreview(!disabled&&!!saved?.previewSupported&&!!saved.buzzerEnabled,300,
    level=>toneTask=preview(level),()=>{}); // preview 自行处理设备错误。
  function update(nextVolume:number,nextMinutes?:number){
    if(!saved||disabled)return;
    const sleepChanged=validSleep(nextMinutes)&&nextMinutes!==saved.sleepMinutes;
    change(!sleepChanged&&nextVolume===saved.volumePercent?null:{
      deviceId:saved.deviceId,revision:saved.revision,original:saved.volumePercent,value:nextVolume,
      ...(sleepChanged?{originalMinutes:saved.sleepMinutes,sleepMinutes:nextMinutes}:{})
    });
  }
  const hint=!available?"请连接键盘后调节":stale?"设备设置已变化，请重新调节":notice||
    (busy?"正在读取设备设置…":!saved?"暂时无法读取设备设置":!saved.buzzerEnabled?"键盘已静音，双击电源键可开启":
      !value?"提示音已静音":!saved.previewSupported?"当前固件不支持试听":"");
  return <><div className="cue-level">
    <div><label htmlFor="buzzer-volume">提示音音量</label>
      <output htmlFor="buzzer-volume">{edit||saved?value+"%":"—"}</output>
    </div>
    <div>
      {value?<SpeakerHighIcon/>:<SpeakerSlashIcon/>}
      <input id="buzzer-volume" type="range" min="0" max="100" step="1" value={value} disabled={disabled}
        style={{background:"linear-gradient(to right, var(--brand,var(--blue)) "+value+"%, var(--line) 0)"}}
        aria-valuetext={value+"%"} onChange={e=>{const level=e.target.valueAsNumber;update(level,minutes);play(level||null);}}/>
      {available&&(stale||(!saved&&!busy))&&<button type="button" onClick={()=>{if(stale)change(null);void load();}}>重新读取</button>}
    </div>
    {hint&&<small role="status">{hint}</small>}
  </div>
  <AutoSleep minutes={minutes} disabled={disabled} change={n=>update(value,n)}/>
  </>;
}
