import { ShortcutEditor } from "./ShortcutEditor";
import { useEffect, useId, useRef, useState } from "react";
import { controlNames, gestures, type Config } from "./model";
import { Icon, Keyboard, Modal } from "./components";
import { defaultNativeBinding, nativeIndex, nativePresets, readNativeKeymap, saveNativeKeymap, type AgentKeysMode, type NativeBinding, type NativeKeymap } from "./native-keymap";

export function NativeEditor({config,onBack,platform,ready}:{config:Config;onBack:()=>void;platform:string;ready:boolean}) {
  const [selected,setSelected]=useState("ENC"),[gesture,setGesture]=useState("cw");
  const [saved,setSaved]=useState<NativeKeymap|null>(null),[draft,setDraft]=useState<NativeBinding[]>([]);
  const [agentKeysMode,setAgentKeysMode]=useState<AgentKeysMode>("task");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [pending,setPending]=useState<null|(()=>void)>(null);
  const alive=useRef(true),running=useRef(false);
  const functionId=useId();
  const index=nativeIndex(selected,gesture),binding=draft[index];
  const agentSelected=index>=14,agentModeSupported=Boolean(saved&&saved.version>=3);
  const agentEditable=agentModeSupported&&agentKeysMode==="custom";
  const dirty=Boolean(saved&&(JSON.stringify(draft)!==JSON.stringify(saved.bindings)||agentKeysMode!==(saved.agentKeysMode??"task")));
  const presets=nativePresets(agentSelected,saved?.version);
  // 普通键盘组合始终进入编辑器，不根据按键值反推成预设名称。
  const choice=binding?.mode==="keyboard" ? "custom" : binding ? presets.find(p=>JSON.stringify(p.binding)===JSON.stringify(binding))?.id ?? (binding.mode==="apple_fn"?"apple_fn":"custom") : "native";
  const valid=draft.length===(agentModeSupported?20:14)&&draft.every(b=>b.mode!=="keyboard"||b.keys.length>0||b.modifiers!==0);
  async function run(save=false) {
    if(running.current) return false;
    running.current=true;setBusy(true);setError("");
    try {
      const result=save&&saved ? await saveNativeKeymap({...saved,bindings:draft,...(agentModeSupported?{agentKeysMode}:{})}) : await readNativeKeymap();
      if(alive.current){setSaved(result);setDraft(result.bindings);setAgentKeysMode(result.agentKeysMode??"task");}
      return true;
    } catch(e){if(alive.current)setError(String(e));return false;}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  useEffect(()=>{alive.current=true;void run();return()=>{alive.current=false;};},[]);
  useEffect(()=>{
    const handler=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue="";}};
    window.addEventListener("beforeunload",handler);return()=>window.removeEventListener("beforeunload",handler);
  },[dirty]);
  const guard=(go:()=>void)=>{if(!busy){if(dirty)setPending(()=>go);else go();}};
  function edit(next:NativeBinding){setDraft(list=>list.map((b,i)=>i===index?next:b));}
  const fixed=selected==="TOUCH"?"长按进入蓝牙通道选择，短触切换通道；配置中再次长按重新配对。":"切换对应会话，按键灯跟随会话状态。会话绑定由 Codex 同步。";
  return <section id="config" className="page" aria-label="Codex 按键配置">
    <div className="config-heading">
      <button className="back" aria-label="返回首页" disabled={busy} onClick={()=>guard(onBack)}><Icon name="back"/></button>
      <div><h1>Codex 配置</h1><p>{config.activeAgentId==="codex-desktop"?ready?"已启用":"等待 Codex 连接":"未启用"}</p></div>
      <span className="spacer"/>
      <button className="btn reload-config" disabled={busy} aria-busy={busy} onClick={()=>guard(()=>void run())}><Icon name="refresh"/><span>{busy?"正在操作设备…":saved?"重新读取配置":"读取设备配置"}</span></button>
    </div>
    <div className="config-workspace">
      <Keyboard config={config} agent="codex-desktop" selected={selected} nativeKeymap={saved?{...saved,bindings:draft,agentKeysMode}:undefined} onSelect={id=>{if(!busy){setSelected(id);setGesture((gestures[id]??[["press","按下"]])[0][0]);}}}/>
      <div className="editor native-editor">
        <div className="key-editor-heading"><h2>{controlNames[selected]??selected}</h2>
          {agentSelected&&<select aria-label="六个 Agent 键模式" title="K01–K06 统一切换模式" disabled={busy||!agentModeSupported} value={agentKeysMode} onChange={e=>setAgentKeysMode(e.target.value as AgentKeysMode)}><option value="task">会话模式</option><option value="custom">功能模式</option></select>}
        </div>
        {agentSelected&&<p className="panel-note">{!saved?"通过 USB 连接并读取配置后，可切换六键模式。":!agentModeSupported?"当前通用 Agent 固件尚不支持六键模式切换，需要配套支持此功能的通用 Agent 固件。":"K01–K06 统一切换；会话模式用于切换会话并显示状态，功能模式用于设置按键功能。"}</p>}
        {index<0||(agentSelected&&!agentEditable)?<><div className="shortcut-box"><strong>{selected==="TOUCH"?"蓝牙配置 · 三个通道":`会话 ${Number(selected.slice(1))}`}</strong></div><p className="panel-note">{fixed}</p></>:<>
          {(gestures[selected]?.length??0)>1&&<div className="gesture-tabs" role="tablist" aria-label="物件动作">{gestures[selected].map(([id,label])=><button key={id} role="tab" aria-selected={gesture===id} disabled={busy} onClick={()=>setGesture(id)}>{label}</button>)}</div>}
          {!binding?<p className="panel-note">通过 USB 读取设备上的配置后，即可修改此动作。</p>:<fieldset className="native-fields" disabled={busy}>
            <div className="field"><div className="native-function-label"><label htmlFor={functionId}>执行功能</label><KeymapHelp /></div><select id={functionId} value={choice} onChange={e=>edit(presets.find(p=>p.id===e.target.value)?.binding??(binding.mode==="keyboard"?binding:{mode:"keyboard",modifiers:0,keys:[]}))}>
              {presets.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}<option value="custom">自定义快捷键</option>{binding.mode==="apple_fn"&&<option value="apple_fn">Mac Fn（已有配置）</option>}
            </select></div>
            {binding.mode==="native"?<p className="panel-note">沿用 Codex 为此位置设置的原生动作。</p>:binding.mode==="disabled"?<p className="panel-note">此键不发送快捷键，也不触发会话切换。</p>:binding.mode==="consumer"||binding.mode==="wheel"?<p className="panel-note">保存后由设备直接执行所选动作。</p>:binding.mode==="apple_fn"?<p className="panel-note">保留设备已有 Fn 配置。macOS 原生 Fn 映射暂不支持，可改为普通快捷键。</p>:<>
              <ShortcutEditor key={`${selected}:${gesture}`} value={binding} platform={platform} pulse={selected === "ENC" && gesture !== "press"}
                onChange={value=>edit({mode:"keyboard",...value})} />
            </>}
          </fieldset>}
        </>}
        {error&&<p className="native-error" role="alert">{error}</p>}
        <div className="editor-end">
          <div className="editor-actions">
            <button className="btn subtle" disabled={busy||!binding||(agentSelected&&!agentEditable)||binding.mode===defaultNativeBinding(index).mode} onClick={()=>edit(defaultNativeBinding(index))}>恢复当前默认</button><span className="spacer"/>
            <button className="btn" disabled={busy||!dirty} onClick={()=>{setDraft(saved!.bindings);setAgentKeysMode(saved!.agentKeysMode??"task");}}>撤销修改</button>
            <button className="btn primary" disabled={busy||!dirty||!valid||!saved?.storageReady} onClick={()=>void run(true)}>保存到设备</button>
          </div>
        </div>
      </div>
    </div>
    {pending&&<Modal title="还有未保存的修改" onClose={()=>setPending(null)} actions={<><button className="btn" disabled={busy} onClick={()=>setPending(null)}>继续编辑</button><button className="btn" disabled={busy} onClick={()=>{const go=pending;setPending(null);go();}}>放弃修改</button><button className="btn primary" disabled={busy||!valid||!saved?.storageReady} onClick={async()=>{if(await run(true)){const go=pending;setPending(null);go();}}}>保存并继续</button></>}><p>保存本页的按键配置后继续，或放弃本次修改。</p></Modal>}
  </section>;
}

function KeymapHelp() {
  const [open,setOpen]=useState(false);
  const id=useId();
  return <span className="native-help" onMouseEnter={()=>setOpen(true)}
    onMouseLeave={e=>{if(!e.currentTarget.contains(document.activeElement))setOpen(false);}}
    onFocus={()=>setOpen(true)} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}
    onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();setOpen(false);}}}>
    <button type="button" className="native-help-button" aria-label="按键配置帮助"
      aria-describedby={open?id:undefined} onClick={()=>setOpen(true)}>ⓘ</button>
    {open&&<span id={id} role="tooltip" className="native-help-popup">
      <span>自定义快捷键与普通键盘一样，在当前操作的软件中生效。</span>
      <span>请连接 USB 后配置。保存后 USB 和蓝牙共用，关闭上位机仍保留。</span>
    </span>}
  </span>;
}
