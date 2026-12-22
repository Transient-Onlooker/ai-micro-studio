import {useLayoutEffect,useRef,useState,type CSSProperties} from "react";
import {ArrowLeftIcon as Back} from "@phosphor-icons/react/dist/csr/ArrowLeft";
import {ArrowRightIcon as Next} from "@phosphor-icons/react/dist/csr/ArrowRight";
import {PlugIcon as Plug} from "@phosphor-icons/react/dist/csr/Plug";
import {HandTapIcon as Tap} from "@phosphor-icons/react/dist/csr/HandTap";
import {StudioHeader} from "./StudioBrand";
import {LayerKeyboard} from "../src/LayersKeys";
import {layerPresets} from "../src/layers";
import {controlNames} from "../src/model";
import {actionLabel} from "../src/layerLabels";
import type {SceneProps} from "../src/LayersPage";
import {TerminalWindow,ChatCircleDots,Stack,Keyboard,Lightning} from "./icons";
import {layerFlashMs} from "./light-scenes";
import {setConnection,type Connection} from "./simulator";
import "./welcome.css";

const icons=[TerminalWindow,ChatCircleDots,Stack,Keyboard,Stack];
const labels=["连接键盘","选择应用","体验键位"];
type Props={s:SceneProps;practice:boolean;connection:Connection;close:()=>void};

export function Welcome({s,practice,connection,close}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const [step,go]=useState(0);
  const [order,choose]=useState([0]);
  const [index,select]=useState(0);
  const [key,inspect]=useState("");
  const [flashing,flash]=useState(false);
  const timer=useRef<number|undefined>(undefined);
  const tapTimer=useRef<number|undefined>(undefined);
  const presets=layerPresets(s.platform).filter(l=>l.agent||Object.keys(l.keys).length);
  const layers=order.map(i=>presets[i]);
  const current=layers[index]??presets[0];
  const multi=layers.length>1;
  const online=connection!=="offline";
  const replay=practice||s.dirty||s.conflict||s.layout.layers.length!==1;
  const changed=order.length!==1||order[0]!==0;
  const accent=current.color==="#FFFFFF"?"#a7afc4":current.color;
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>{window.clearTimeout(timer.current);window.clearTimeout(tapTimer.current);el.close();};
  },[]);
  useLayoutEffect(()=>{heading.current?.focus();},[step]);
  function toggle(i:number){
    choose(old=>old.includes(i)?old.filter(v=>v!==i):[...old,i]);
  }
  function switchTo(i:number){
    window.clearTimeout(tapTimer.current);
    inspect("");
    if(i===index)return;
    select(i);
    window.clearTimeout(timer.current);
    flash(true);timer.current=window.setTimeout(()=>flash(false),layerFlashMs);
  }
  function navigate(n:number){
    window.clearTimeout(timer.current);
    window.clearTimeout(tapTimer.current);
    flash(false);select(0);inspect("");go(n);
  }
  function finish(){
    if(!replay&&changed){
      // 新设备仅生成草稿，沿用编辑器的撤销和手动保存流程。
      const next={...s.layout,layers};
      s.changePreferences(next);
      s.editLayer(0);
    }
    close();
  }
  const headline=step===0?"欢迎使用 AI Micro":step===1?"你常用哪些应用？":multi?"试试切换键盘层":"试试你的第一层";
  const lookup=key==="ENC"?"ENC_PRESS":key==="JOY"?"JOY_UP":key;
  const action=key==="TOUCH"?(multi?"双击切层，三击回到第一层":"只有一层，无需切换"):
    current.sessions&&/^K0[1-6]$/.test(key)?"最近的第 "+Number(key.slice(1))+" 个对话":key?actionLabel(current,lookup,s.config):"";
  const hint=key==="ENC"?"按下":key==="JOY"?"向上":"";
  return <dialog ref={dialog} className="wel" aria-labelledby="welcome-title" onCancel={e=>{e.preventDefault();close();}}>
    <StudioHeader>
      <button className="wel-link" onClick={close}>{replay?"退出体验":"跳过引导"}</button>
    </StudioHeader>
    <main className="wel-main">
      <div className="wel-device" style={{"--wel-color":accent} as CSSProperties}>
        <div className="wel-board" data-flash={flashing} data-try={step===2} data-touch={step===2&&multi}
          style={{"--wel-ring":current.color} as CSSProperties} inert={step!==2}
          onClick={e=>{
            window.clearTimeout(tapTimer.current);
            if(!multi||!(e.target as Element).closest('[data-key="TOUCH"]'))return;
            // 给第三次点击留出时间，三击只回首层，不经过下一层。
            if(e.detail===2)tapTimer.current=window.setTimeout(()=>switchTo((index+1)%layers.length),320);
            if(e.detail===3)switchTo(0);
          }}>
          <LayerKeyboard layer={current} config={s.config} hosts={[]} control={key}
            onControl={id=>{if(step===2&&(!multi||id!=="TOUCH"))inspect(id);}}/>
        </div>
        {step===2&&<div className="wel-result" role="status">
          <i/>{current.name}{key&&<><b/>{controlNames[key]??key}{hint} · {action}</>}
        </div>}
      </div>
      <section className="wel-copy">
        <div className="wel-progress" aria-label={"第 "+(step+1)+" 步，共 3 步"}>
          {labels.map((label,i)=><i key={label} data-on={i<=step}/>)}<span>{labels[step]} · {step+1}/3</span>
        </div>
        <h2 id="welcome-title" ref={heading} tabIndex={-1}>{headline}</h2>
        {step===0?<div>
          <p>一套按键可以控制多个应用。为每个应用设一层，双击键盘左下角就能切换。</p>
          <div className="wel-connection">
            <span><Plug/></span><div><strong>AI Micro</strong>
              <small>{online?(connection==="usb"?"USB":"蓝牙")+" · 模拟设备":"请用 USB 数据线连接键盘"}</small></div>
            <em data-online={online}>{online?"已连接":"未连接"}</em>
          </div>
          {replay&&<small>本次仅体验引导，保留已有配置和草稿。</small>}
        </div>:step===1?<div>
          <p>每项对应一层。按选择顺序排列，第一层开机默认启用。</p>
          <div className="wel-options">
            {presets.map((item,i)=>{
              const n=order.indexOf(i),Icon=icons[i];
              return <button key={item.name} aria-label={item.name} aria-pressed={n>=0} onClick={()=>toggle(i)}>
                <Icon/><span>{item.name}</span><b>{n>=0?n+1:""}</b>
              </button>;
            })}
          </div>
          <small aria-live="polite">{order.length?"开机默认 · "+layers[0].name:"请至少选择一项"}</small>
        </div>:<div>
          <p>{multi?"用鼠标双击左下角触摸区切到下一层，三击回到第一层。" :"点击左侧键帽，看看它能做什么。之后可以在编辑器里自定义按键。"}</p>
          <div className="wel-tabs" aria-label="预览键盘层">
            {layers.map((layer,i)=><button key={layer.name} aria-pressed={index===i} onClick={()=>switchTo(i)}>
              <b style={{background:layer.color}}/>{layer.name}</button>)}
          </div>
          {multi?<div className="wel-demo">
            <button onClick={()=>switchTo((index+1)%layers.length)}><Tap/>模拟双击</button>
            <button onClick={()=>switchTo(0)} disabled={!index}>模拟三击</button>
          </div>:<div className="wel-demo"><button onClick={()=>inspect("K07")}><Lightning/>试按闪电键</button></div>}
          <small>{replay?"这里只演示按键和切层，不会修改你的配置。":changed?"进入编辑器后，点右上角「保存到键盘」才会生效。":"之后点底部的「＋」可以添加更多层。"}</small>
        </div>}
        <footer>
          {step>0&&<button className="wel-link" onClick={()=>navigate(step-1)}><Back/>上一步</button>}
          {step===0&&!online?<button className="btn primary" onClick={()=>setConnection("usb")}>模拟 USB 连接</button>:
          <button className="btn primary" disabled={!order.length||s.busy} onClick={()=>step===2?finish():navigate(step+1)}>
            {step===0?"开始设置":step===1?"预览键盘":replay?"完成体验":changed?"加入草稿并编辑":"进入编辑器"}<Next/>
          </button>}
        </footer>
      </section>
    </main>
  </dialog>;
}
