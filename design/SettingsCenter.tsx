import {useEditorPart} from "../src/editorParts";
import {invoke} from "@tauri-apps/api/core";
import {FactoryReset,type ResetTarget} from "../src/FactoryReset";
import {createContext,useContext,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode} from "react";
import {CaretRightIcon as Next} from "@phosphor-icons/react/dist/csr/CaretRight";
import {DownloadSimpleIcon as Download} from "@phosphor-icons/react/dist/csr/DownloadSimple";
import {UploadSimpleIcon as Upload} from "@phosphor-icons/react/dist/csr/UploadSimple";
import {CaretLeftIcon as Back} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {Keyboard,Sun,ChatCircleDots,Stack,SlidersHorizontal,GearSix,X} from "./icons";
import {useBrightnessPreview} from "../src/useBrightnessPreview";
import {DeviceVolumeControl,type VolumeEdit} from "../src/DeviceVolumeControl";
import {AgentDiagnostics} from "./AgentDiagnostics";
import {PulseIcon as Pulse} from "@phosphor-icons/react/dist/csr/Pulse";
import {Welcome} from "./Welcome";
import {previewMode,getState,subscribe,setConnection,canInitialize} from "./simulator";
import {DevicePanel,updateAvailability,type UpdateKind} from "./DevicePanel";
import type {SceneProps} from "../src/LayersPage";
import {agentNames} from "../src/layers";
import {layerFlashMs} from "./light-scenes";
import {setLocale,toggleLocale,useLocale} from "../src/i18n";
import "./settings-center.css";

const variants=[["A","快捷菜单"],["B","右侧面板"],["C","独立窗口"]] as const;
const sections=[
  ["device","设备",Keyboard],["light","灯光",Sun],["agent","Agent",ChatCircleDots],
  ["config","配置",Stack],["general","通用",SlidersHorizontal],
] as const;
type Variant=typeof variants[number][0];
type Section=typeof sections[number][0];
const names:Record<Section,string>={device:"设备设置",light:"灯光设置",agent:"Agent 设置",config:"配置管理",general:"通用设置"};
const params=new URLSearchParams(window.parent.location.search);
const requested=variants.find(([id])=>id===params.get("settings")?.toUpperCase())?.[0];
const defaults={startup:false,background:true};
export const PreviewTheme=createContext({dark:false,setDark:(_dark:boolean)=>{}});
type Props={s:SceneProps;preview:(state:{brightness:number;flash?:string}|null)=>void};

function Toggle({name,value,change}:{name:string;value:boolean;change:(v:boolean)=>void}){
  return <button type="button" role="switch" aria-label={name} aria-checked={value}
    className="st-toggle" onClick={()=>change(!value)}><i/></button>;
}
function Row({label,detail,children}:{label:string;detail?:string;children:ReactNode}){
  return <div className="st-row"><div><strong>{label}</strong>{detail&&<small>{detail}</small>}</div>{children}</div>;
}
function LinkRow({name,onClick,icon,detail}:{name:string;onClick:()=>void;icon?:ReactNode;detail?:string}){
  return <button type="button" className="st-link" aria-label={name} onClick={onClick}>
    {icon}<span>{name}</span>{detail&&<small>{detail}</small>}<Next/></button>;
}

export function SettingsCenter({s,preview}:Props){
  const state=useSyncExternalStore(subscribe,getState);
  const {connection,firmware,studioVersion}=state;
  const available=updateAvailability(state);
  const count=Number(available.app)+Number(available.firmware);
  const updateTarget=state.firmwarePending||(!available.app&&available.firmware)?"firmware":"app";
  const updateLabel=state.firmwarePending?"核对固件版本":count===2?"2 项更新":available.app?"软件可更新":"固件可更新";
  const {dark,setDark}=useContext(PreviewTheme);
  const locale=useLocale();
  // 日常入口固定为右侧面板，仅对比链接允许切换布局。
  const [choice,select]=useState<Variant>(requested??"B");
  const variant=requested?choice:"B";
  const [visible,show]=useState(false);
  const [section,navigate]=useState<Section>(requested?"light":"device");
  const [atMenu,menu]=useState(true);
  const [local,setLocal]=useState(defaults);
  const [values,setValues]=useState(defaults);
  const [prefs,edit]=useState({brightness:0,follow:false,remind:false});
  const [volume,setVolume]=useState<VolumeEdit|null>(null);
  const [colors,setColors]=useState<string[]>([]);
  const [trial,tryFlash]=useState<{index:number}|null>(null);
  const [diagnosing,diagnose]=useState(()=>params.has('diagnosis'));
  const [guide,setGuide]=useState<"first"|"replay"|null>(null);
  const [updating,openUpdate]=useState<UpdateKind|null>(()=>{
    const target=params.get("updates");
    return target==="app"||target==="firmware"?target:null;
  });
  type Destination=(scene:SceneProps)=>void;
  const [pending,queue]=useState<{next:Destination}|null>(null);
  const afterClose=useRef<Destination|null>(null);
  useLayoutEffect(()=>{
    if(visible||!afterClose.current)return;
    const next=afterClose.current;
    afterClose.current=null;
    next(s);
  },[visible,s]);
  const priorTheme=useRef(dark);
  const popup=useRef<HTMLDialogElement>(null);
  const gear=useRef<HTMLButtonElement>(null);
  const waiting=useRef(!!requested||params.get("updates")==="notice");
  const startGuide=useRef(!requested&&params.has("welcome"));
  const {layout,pos}=s;
  const layer=layout.layers[pos];
  const small=variant==="A",list=small&&atMenu;
  const recolored=layout.layers.some((item,i)=>colors[i]!==item.color);
  const modified:Record<Section,boolean>={
    device:volume?.sleepMinutes!==s.volume?.sleepMinutes||volume?.value!==s.volume?.value||
      volume?.revision!==s.volume?.revision||volume?.deviceId!==s.volume?.deviceId,
    light:recolored||prefs.brightness!==layout.brightness,
    agent:prefs.follow!==layout.follow||prefs.remind!==layout.remind,
    config:false,
    general:values.background!==local.background||values.startup!==local.startup||priorTheme.current!==dark,
  };
  const changed=modified.device||modified.light||modified.agent;
  const unsaved=changed||modified.general;
  useEffect(()=>{
    if(!previewMode)void invoke("cli_editor_state",{settings:visible||!!updating||diagnosing}).catch(()=>{});
  },[visible,updating,diagnosing]);
  const lighting=visible&&!list&&section==="light";
  // 只从手动调节开始预览。完成后沿用草稿，取消回到进入面板前的值。
  const [tuning,setTuning]=useState(false);
  const level=visible?prefs.brightness:layout.brightness;
  const live=tuning&&s.connected&&!s.conflict&&level!==s.savedBrightness;
  const lightNotice=useBrightnessPreview(live,level,s.savedBrightness,s.config.revision,{
    deviceConnected:s.connected,deviceBrightness:s.deviceBrightness,
  });
  useEffect(()=>{
    if(!s.connected||s.conflict||(!visible&&!s.dirty))setTuning(false);
  },[s.connected,s.conflict,visible,s.dirty]);
  function launch(){
    priorTheme.current=dark;
    edit({brightness:layout.brightness,follow:layout.follow,remind:layout.remind});
    setVolume(s.volume);
    setColors(layout.layers.map(item=>item.color));
    setValues(local);queue(null);menu(true);show(true);
  }
  useEffect(()=>{
    if(startGuide.current&&s.connected){
      startGuide.current=false;
      setGuide(canInitialize()?"first":"replay");
    }
    if(waiting.current&&s.connected){waiting.current=false;launch();}
  },[s.connected]);
  useLayoutEffect(()=>{
    if(!visible)return;
    const dialog=popup.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[visible]);
  useLayoutEffect(()=>{
    if(!visible)return;
    const dialog=popup.current!;
    const place=()=>{
      const bounds=gear.current!.getBoundingClientRect();
      dialog.style.setProperty("--st-top",(bounds.bottom+7)+"px");
      dialog.style.setProperty("--st-edge",Math.max(innerWidth-bounds.right,12)+"px");
    };
    place();window.addEventListener("resize",place);
    return ()=>window.removeEventListener("resize",place);
  },[visible]);
  useLayoutEffect(()=>{
    if(!lighting){tryFlash(null);return;}
    preview({brightness:prefs.brightness,flash:trial?colors[trial.index]:undefined});
    return ()=>preview(null);
  },[lighting,prefs.brightness,trial,colors,preview]);
  useEffect(()=>{
    if(!trial)return;
    const timer=window.setTimeout(()=>tryFlash(null),layerFlashMs);
    return ()=>window.clearTimeout(timer);
  },[trial]);
  function close(apply=false){
    if(apply){
      if(changed){
        // 复用层识别色，亮度和各层颜色一次加入草稿，支持一起撤销。
        const next={...prefs,layers:layout.layers.map((item,i)=>({...item,color:colors[i]??item.color}))};
        s.changePreferences(next,volume);
      }
      setLocal(values);
      afterClose.current=pending?.next??null;
    }else setDark(priorTheme.current);
    show(false);gear.current?.focus();
  }
  useEditorPart("settings",visible||updating||diagnosing||guide?{
    section,blocked:!!(updating||diagnosing||pending||guide||modified.general),changed,volume,
    layout:{...layout,...prefs,layers:layout.layers.map((l,i)=>({...l,color:colors[i]??l.color}))},close:()=>close(false)
  }:undefined);
  function leave(next:Destination){
    if(unsaved){queue({next});return;}
    close();next(s);
  }
  function visit(next:Section){
    navigate(next);menu(false);queue(null);
  }
  function escape(){
    if(pending){queue(null);return;}
    if(small&&!list){menu(true);queue(null);}
    else close();
  }
  const choices=requested&&<div className="st-variants" role="group" aria-label="设置中心布局">
    {variants.map(([id,label])=><button key={id} title={label} aria-label={id+" "+label}
      aria-pressed={variant===id} onClick={()=>{if(id!==variant){select(id);menu(id==="A"&&!unsaved);}}}>{id}</button>)}
  </div>;
  const tabs=<nav aria-label="设置分类">{sections.map(([id,label,Glyph])=>
    <button key={id} aria-label={names[id]} aria-pressed={!list&&id===section} data-edited={modified[id]} aria-description={modified[id]?"有未完成的修改":undefined} onClick={()=>visit(id)}>
      <Glyph/><span>{label}</span>{list&&<Next/>}
    </button>)}</nav>;
  const agentOrder=(agent:string)=>{
    const index=layout.layers.findIndex(l=>l.agent===agent);
    return index<0?layout.layers.length:index;
  };
  const details=section==="device"?<>
    {previewMode&&<Row label="模拟连接">
      <div className="st-seg">{([["usb","USB"],["bluetooth","蓝牙"],["offline","断开"]] as const).map(([id,label])=>
        <button key={id} aria-pressed={connection===id} onClick={()=>setConnection(id)}>{label}</button>)}</div>
    </Row>}
    {previewMode||s.platform!=="browser"?<DeviceVolumeControl transport={connection==="usb"?"USB HID":connection==="bluetooth"?"蓝牙 HID":null} edit={volume} change={setVolume}/>:<p>提示音音量与试听请在桌面版 Studio 中设置。</p>}
    {!previewMode&&s.platform!=="browser"&&<FactoryReset usb={s.connected&&connection==="usb"} dirty={s.dirty||unsaved} busy={s.busy}
      prepare={()=>invoke<ResetTarget>("prepare_factory_reset")}
      confirm={target=>invoke<boolean>("confirm_factory_reset",{target})}
      check={target=>invoke<boolean>("check_factory_reset",{target})}
      onDone={()=>{close();s.onFactoryReset();}}/>}
  </>:section==="light"?<>
    <div className="st-light-head"><label htmlFor="level">全局亮度</label>
      <output htmlFor="level">{prefs.brightness}%</output></div>
    <div className="st-range"><Sun/><input id="level" type="range" min="0" max="100" value={prefs.brightness}
      style={{background:"linear-gradient(to right, var(--brand) "+prefs.brightness+"%, var(--line) 0)"}}
      onChange={e=>{setTuning(s.connected);edit({...prefs,brightness:e.target.valueAsNumber});}}/><Sun weight="bold"/></div>
    {live&&lightNotice&&<small role="status">{lightNotice}</small>}
    <div className="st-light-head"><strong>切层提示色</strong></div>
    <p className="st-light-note">双击切层时，外圈短闪一次，随后自动跟随 Agent 状态。</p>
    <div className="st-colors">
      {layout.layers.map((item,i)=><div className="st-color" key={i} data-flash={trial?.index===i&&prefs.brightness>0}>
        <input type="color" value={colors[i]} aria-label={"第 "+(i+1)+" 层切层提示色"} title={"修改 "+item.name+" 的切层提示色"}
          onChange={e=>{const color=e.target.value.toUpperCase();setColors(old=>old.map((v,k)=>k===i?color:v));}}/>
        <span title={item.name}>{item.name}</span>
        <button type="button" aria-label={"试闪第 "+(i+1)+" 层"} disabled={!prefs.brightness}
          title={prefs.brightness?"仅预览外圈颜色":"请先调高亮度"} onClick={()=>tryFlash({index:i})}>试闪</button>
      </div>)}
    </div>
  </>:section==="agent"?<>
    <Row label="跟随前台应用切层"><Toggle name="跟随前台应用" value={prefs.follow} change={follow=>edit({...prefs,follow})}/></Row>
    <Row label="跨层任务完成提醒"><Toggle name="跨层提醒" value={prefs.remind} change={remind=>edit({...prefs,remind})}/></Row>
    <LinkRow name="接入与诊断" icon={<Pulse/>} detail="检查会话与权限" onClick={()=>leave(()=>diagnose(true))}/>
    {Array.from(["claude-desktop","workbuddy","deepseek"] as const).sort((a,b)=>agentOrder(a)-agentOrder(b)).map(agent=>{
      const index=layout.layers.findIndex(l=>l.agent===agent);
      return <LinkRow key={agent} name={agentNames[agent]} detail={index<0?"未绑定":"第 "+(index+1)+" 层"}
        icon={<i className="st-dot" style={{background:layout.layers[index]?.color??"var(--line)"}}/>}
        onClick={()=>leave(scene=>scene.configureAgent(agent))}/>;
    })}
    <LinkRow name="社区 Agent" icon={<Stack/>} detail="添加、配对与权限" onClick={()=>leave(scene=>scene.onBack())}/>
    <p>Codex 原生动作在 ChatGPT 的 Codex Micro 插件中设置。</p>
  </>:section==="config"?<>
    <h4>当前层 · {layer.name}</h4>
    <LinkRow name="导入或替换层" icon={<Stack/>} detail="官方预设 / JSON" onClick={()=>leave(scene=>scene.openAdd())}/>
    <LinkRow name="导出当前层" icon={<Download/>} onClick={()=>leave(scene=>scene.exportLayout("layer"))}/>
    <h4>{s.channel ? "通道 #"+s.channel : "全部图层"} · {layout.layers.length} 层</h4>
    <LinkRow name="备份全部图层" icon={<Download/>} onClick={()=>leave(scene=>scene.exportLayout("backup"))}/>
    <LinkRow name="恢复图层备份" icon={<Upload/>} onClick={()=>leave(scene=>scene.importLayout("backup"))}/>
    <p>备份含图层草稿，不含提示音、休眠时间、会话、授权和本机动作正文。</p>
  </>:<>
    <Row label="外观"><div className="st-seg">
      <button aria-pressed={!dark} onClick={()=>setDark(false)}>浅色</button>
      <button aria-pressed={dark} onClick={()=>setDark(true)}>深色</button>
    </div></Row>
    <Row label="语言"><div className="st-seg" data-i18n-ignore="">
      <button type="button" aria-pressed={locale==="zh-CN"} onClick={()=>setLocale("zh-CN")}>中文</button>
      <button type="button" aria-pressed={locale==="en"} onClick={()=>setLocale("en")}>English</button>
    </div></Row>
    {previewMode&&<><Row label="开机启动"><Toggle name="开机启动" value={values.startup} change={startup=>setValues({...values,startup})}/></Row>
    <Row label="关闭窗口后在后台运行"><Toggle name="后台运行" value={values.background} change={background=>setValues({...values,background})}/></Row>
    </>}
    <LinkRow name="首次使用指南" onClick={()=>leave(()=>setGuide("replay"))}/>
    <Row label="软件与固件" detail={"Studio "+studioVersion+(connection!=="offline"&&firmware?" · 固件 "+firmware:"")}>
      <button className="st-check" onClick={()=>openUpdate(updateTarget)}>检查更新</button>
    </Row>
    {previewMode&&<p>通用设置仅在本次预览中生效。</p>}
  </>;
  return <>
    <button type="button" className="l-icon pd-lang" data-i18n-ignore="" aria-label={locale==="en"?"Switch to Chinese":"Switch to English"} title={locale==="en"?"切换为中文":"Switch to English"} onClick={()=>toggleLocale()}>{locale==="en"?"中文":"EN"}</button>
    <button ref={gear} className="l-icon pd-gear" data-notify={count>0} aria-label="设置" title={count?"设置 · "+updateLabel:"设置"} aria-expanded={visible} onClick={launch}><GearSix/></button>
    {visible&&<dialog ref={popup} className="st-center" aria-label="设置中心" data-view={variant} data-menu={list}
      onCancel={e=>{if(e.target!==e.currentTarget)return;e.preventDefault();escape();}} onClick={e=>{
        if(e.target!==popup.current||unsaved)return;
        const b=e.currentTarget.getBoundingClientRect();
        if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)close();
      }}>
      <div className="st-header">
        {small&&!list&&<button className="st-icon" aria-label="返回设置菜单" onClick={()=>{queue(null);menu(true);}}><Back/></button>}
        <h2>{small&&!list?names[section]:"设置"}</h2>
        {choices}
        {!requested&&count>0&&<button className="pd-alert" onClick={()=>openUpdate(updateTarget)}>
          <Download/>{updateLabel}
        </button>}
        <button className="st-icon" aria-label="关闭设置" onClick={()=>close()}><X/></button>
      </div>
      <div className="st-main">
        {(!small||list)&&tabs}
        {!list&&<div className="st-content" data-section={section} key={section}>
          {variant==="C"&&<h3>{names[section]}</h3>}
          {details}
        </div>}
      </div>
      {pending&&<p className="st-notice" role="status">有尚未完成的设置，是否先保留更改？</p>}
      {(unsaved||pending)&&<div className="st-footer">
        {changed&&!pending&&<small>完成后加入草稿</small>}
        <button className="st-cancel" onClick={()=>pending?queue(null):close()}>{pending?"返回设置":"取消"}</button>
        <button className="btn primary" onClick={()=>close(true)}>{pending?"完成并继续":"完成"}</button>
      </div>}
    </dialog>}
    <AgentDiagnostics open={diagnosing} s={s} close={()=>diagnose(false)} back={()=>{diagnose(false);launch();visit("agent");}}/>
    {guide&&<Welcome s={s} practice={guide==="replay"} connection={connection} close={()=>setGuide(null)}/>}
    {updating&&<DevicePanel initial={updating} onClose={()=>openUpdate(null)}/>}
  </>;
}
