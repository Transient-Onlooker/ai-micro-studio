import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, type Keyboard } from "../src/components";
import { LayerKeyboard } from "../src/LayersKeys";
import { layerPresets } from "../src/layers";
import type { SceneProps } from "../src/LayersPage";
import { GearSix, Sun, SlidersHorizontal, Stack, Desktop } from "./icons";
import { DevicePanel } from "./DevicePanel";
import { LayerBarChoices, type useLayerBar } from "./LayerBar";
import { PeekOptions, type PeekSettings } from "./KeyPeek";
import { StatusOptions, type StatusChoice } from "./LayerStatus";
import { getState, subscribe } from "./simulator";

import {scenes,layerFlashMs} from "./light-scenes";
import {ConnectionBadge,type useConnectionPreview} from "./ConnectionPreview";
import {SettingsCenter} from "./SettingsCenter";
const params=new URLSearchParams(window.parent.location.search);
const legacy=!params.has("settings")&&(params.has("compare")||params.has("indicator"));

// 应用设置编辑的是每个 Agent 的默认动作，不叠加键盘层的快捷键。
export const AgentKeyboard: typeof Keyboard = ({agent, config, sessions, selected, onSelect}) => {
  const layer = layerPresets("windows").find(l => l.agent === agent)!;
  const event = sessions?.slots[0]?.session?.code;
  return <div className="keyboard-side"><div className="keyboard-stage">
    <div className="layers design-agent-board" data-event={event}>
      <LayerKeyboard layer={{...layer, sessions: !!sessions?.enabled}} control={selected}
        onControl={onSelect} config={config} hosts={[]}/>
    </div>
  </div></div>;
};

// 让灯光面板使用同一份编辑草稿；只有模拟保存成功后才成为已写入的配置。
export function StudioTools({s,bar,peek,indicator,liveHere,link}: {
  link:ReturnType<typeof useConnectionPreview>;
  s:SceneProps;bar:ReturnType<typeof useLayerBar>;peek:PeekSettings;indicator:StatusChoice;liveHere:boolean;
}) {
  const {layout,pos:index,changeBrightness}=s;
  const { connection, scenario, snapshot } = useSyncExternalStore(subscribe, getState);
  const [preview,previewLight]=useState<{brightness:number;flash?:string}|null>(null);
  const previous=useRef(snapshot);
  const [flash,setFlash]=useState<string>();
  useLayoutEffect(()=>{
    const before=previous.current;
    previous.current=snapshot;
    if(!snapshot.connected||!before.connected||before.generation!==snapshot.generation||before.layer===snapshot.layer){
      setFlash(undefined);
      return;
    }
    // 只响应模拟设备已生效的切层，单击编辑、重排和重连都不闪。
    setFlash(snapshot.layout.layers[snapshot.layer-1].color);
    const timer=window.setTimeout(()=>setFlash(undefined),layerFlashMs);
    return ()=>window.clearTimeout(timer);
  },[snapshot]);
  const [menu,showMenu] = useState(false);
  const anchor=useRef<HTMLDivElement>(null);
  const settings=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!menu)return;
    function dismiss(event:Event){if(!anchor.current?.contains(event.target as Node))showMenu(false);}
    function esc(event:KeyboardEvent){
      if(event.key==="Escape"){event.preventDefault();showMenu(false);settings.current?.focus();}
    }
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("focusin",dismiss);
    document.addEventListener("keydown",esc,true);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss);
      document.removeEventListener("focusin",dismiss);
      document.removeEventListener("keydown",esc,true);
    };
  },[menu]);
  const launch=(callback:()=>void)=>{showMenu(false);settings.current?.focus();callback();};
  const [panel, open] = useState<"lighting" | "device" | null>(null);
  const [value, setValue] = useState(0);
  const layer = layout.layers[index];
  const lighting = panel === "lighting" || !!preview;
  const brightness = preview?.brightness ?? (lighting ? value : layout.brightness);
  const current = connection !== "offline" && liveHere;
  const active = snapshot.layout.layers[snapshot.layer-1];
  const showTask = connection !== "offline" && !!active?.agent && scenario !== "idle";
  const signal = preview?.flash ?? flash;
  const hue = signal ?? (showTask ? scenes[scenario][1] : "");
  useLayoutEffect(() => {
    const el = document.body;
    el.style.setProperty("--ring-color", hue);
    el.style.setProperty("--task-color", scenes[scenario][1]);
    el.style.setProperty("--intensity", String(brightness / 100));
    // 模拟乳白导光材料的透色，低亮度也能辨认任务色，满亮仍保留白色质感。
    el.style.setProperty("--guide-strength", String(.93 * Math.sqrt(brightness / 100)));
    el.classList.toggle("preview-light", brightness>0 && !!hue);
    el.classList.toggle("preview-session", current && showTask && layer.sessions);
    el.classList.toggle("preview-lighting", lighting);
    return () => el.classList.remove("preview-light", "preview-session", "preview-lighting");
  }, [brightness, hue, scenario, current, showTask, layer.sessions, lighting]);
  return <>
    <div className="ps-tools l-settings" ref={anchor}>
      <ConnectionBadge m={link}/>
      {legacy?<button className="l-icon" aria-label="设置" title="设置" aria-expanded={menu} ref={settings}
        onClick={()=>showMenu(!menu)}><GearSix/></button>:<SettingsCenter s={s} preview={previewLight}/>}
      {menu && <div className="ps-menu">
        <button onClick={()=>launch(()=>{setValue(layout.brightness);open("lighting");})}><Sun/>灯光设置</button>
        <button onClick={()=>launch(()=>open("device"))}><Desktop/>设备与固件</button>
        {layout.layers.length===6 && <button onClick={()=>launch(s.openAdd)}><Stack/>导入或替换层</button>}
        <button onClick={()=>launch(s.options)}><SlidersHorizontal/>设备与备份</button>
        <button onClick={()=>launch(s.onBack)}><Stack/>应用设置</button>
        <StatusOptions choice={indicator} online={s.connected && !s.busy} close={()=>{showMenu(false);settings.current?.focus();}}/>
        <PeekOptions {...peek}/>
        <LayerBarChoices {...bar}/>
      </div>}
    </div>
    {panel === "device" && <DevicePanel onClose={() => open(null)}/>}
    {panel==="lighting" && <Modal title="灯光设置" className="l-dialog design-light" onClose={() => open(null)}
      actions={<>
        <button className="btn" onClick={() => open(null)}>取消</button>
        <button className="btn primary" onClick={() => {
          if (value !== layout.brightness) changeBrightness(value);
          open(null);
        }}>完成</button>
      </>}>
      <div className="l-line"><label htmlFor="level">全局亮度</label><output htmlFor="level">{value}%</output></div>
      <input id="level" type="range" value={value} min="0" max="100" onChange={e => setValue(e.target.valueAsNumber)}/>
      <p className="l-tiny">外圈自动跟随 Agent 状态。双击切层时短闪一次，提示色可在层设置中修改。</p>
    </Modal>}
  </>;
};
