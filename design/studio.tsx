import { LocaleBridge } from "../src/i18n/LocaleBridge";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import LayersApp from "../src/LayersApp";
import { Modal } from "../src/components";
import { getState, reset, setConnection, setScenario, simulateTouch, simulateOtherEdit, subscribe, type Connection, type Scenario } from "./simulator";
import { AgentKeyboard } from "./StudioTools";
import {sceneKeys,scenes} from "./light-scenes";
import {SuggestedAgent} from "./AddLayer";
import type {LayerAgent} from "../src/layers";
import {PreviewTheme} from "./SettingsCenter";
import { Symbol } from "./Symbol";
import "../src/styles.css";
import "../src/community.css";
import "../src/layers.css";
import "./studio.css";
import { porcelain } from "./Porcelain";

const workbench = window.parent.document;
const toolbar = workbench.getElementById("tools");
const params = new URLSearchParams(workbench.location.search);
const desktopWindow = params.has("desktop");
const sizes = { standard: "1120 × 680", compact: "800 × 560", fit: "铺满窗口" };
const connections = { usb: "模拟 USB", bluetooth: "模拟蓝牙", offline: "已断开" };
type Overlay = "reset" | "help" | null;

function Choice({label, value, children, caption, change, disabled = false}: {
  label: string; value: string; children: ReactNode; caption: ReactNode; change: (v: string) => void; disabled?: boolean;
}) {
  return <label className="choice" title={label}>
    {caption}<Symbol name="down"/>
    <select aria-label={label} value={value} disabled={disabled} onChange={e => change(e.currentTarget.value)}>{children}</select>
  </label>;
}

function Workspace() {
  const { connection, scenario } = useSyncExternalStore(subscribe, getState);
  const [overlay, show] = useState<Overlay>(null);
  const [session, mount] = useState(0);
  const [agent,suggest]=useState<LayerAgent>("");
  const [dark, theme] = useState(false);
  const [focus, setFocus] = useState(desktopWindow || params.has("focus"));
  const [size, resize] = useState(desktopWindow ? "fit" : "standard");
  const [message, tell] = useState("");
  const [blocked, block] = useState(false);
  useLayoutEffect(() => {
    workbench.body.dataset.size = size;
    workbench.body.classList.toggle("focus", focus);
    workbench.body.classList.toggle("dark", dark);
    document.body.classList.toggle("dark", dark);
  }, [dark, focus, size, overlay]);
  useEffect(() => {
    const dialogs = new MutationObserver(() => block(!!document.querySelector("dialog[open]")));
    dialogs.observe(document, {childList: true, subtree: true, attributes: true, attributeFilter: ["open"]});
    const leave = (e: KeyboardEvent) => {
      if (!desktopWindow && e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) setFocus(false);
    };
    workbench.addEventListener("keydown", leave);
    document.addEventListener("keydown", leave);
    return () => {
      dialogs.disconnect();
      workbench.removeEventListener("keydown", leave);
      document.removeEventListener("keydown", leave);
    };
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => tell(""), 2400);
    return () => clearTimeout(timer);
  }, [message]);
  const flashLayer = () => {
    const {snapshot: {layout, layer}} = getState();
    tell("模拟键盘已切到第 " + layer + " 层 · " + layout.layers[layer-1].name);
  };
  const toggle = () => setFocus(!focus);
  const bar = <nav aria-label="交互预览工具栏">
    <button className="design-brand" onClick={() => show("help")} disabled={blocked} title="预览说明与重置">
      <span><Symbol name="design"/></span>交互预览 <Symbol name="info"/>
    </button>
    <div className="scenarios">
      <Choice label="模拟连接方式" value={connection} change={v => setConnection(v as Connection)}
        caption={<><Symbol name={connection}/>{connections[connection]}</>}>
        <option value="usb">USB 连接</option><option value="bluetooth">蓝牙连接</option><option value="offline">断开连接</option>
      </Choice>
      {connection==="offline" && <button title="模拟另一台电脑修改已保存的键位" aria-label="模拟另一台电脑修改" disabled={blocked}
        onClick={()=>tell(simulateOtherEdit())}>模拟冲突</button>}
      <Choice label="模拟任务状态" value={scenario} change={v => setScenario(v as Scenario)}
        caption={<><i style={{ background: scenes[scenario][1] }}/>{scenes[scenario][0]}</>}>
        {sceneKeys.map(id => <option value={id} key={id}>{scenes[id][0]}</option>)}
      </Choice>
      <Choice label="模拟触摸" value="" disabled={connection === "offline" || blocked}
        change={v => {if(v==="2"||v==="3"){simulateTouch(v==="2"?2:3);flashLayer();}}}
        caption={<><Symbol name="touch"/>触摸</>}>
        <option value="" disabled>模拟左下触摸区</option>
        <option value="2">双击 · 下一层</option><option value="3">三击 · 第一层</option>
      </Choice>
    </div>
    <div className="views">
      <Choice label="窗口尺寸" value={size} change={resize}
        caption={<><Symbol name="screen"/><span>{sizes[size as keyof typeof sizes]}</span></>}>
        {Object.entries(sizes).map(([id,title]) => <option key={id} value={id}>{title}</option>)}
      </Choice>
      <button aria-label="切换深浅色" aria-pressed={dark} title={dark ? "浅色模式" : "深色模式"} onClick={() => theme(!dark)}>
        <Symbol name={dark ? "sun" : "moon"}/>
      </button>
      <button aria-label="专注模式" title="专注模式" onClick={toggle}><Symbol name="focus"/></button>
    </div>
  </nav>;
  return <>
    {createPortal(<>
      {desktopWindow ? null : focus ? <button className="exit" onClick={toggle} title="退出专注模式 (Esc)" aria-label="退出专注模式">
        <Symbol name="exit"/>模拟预览</button> : bar}
      {message && <div className="feedback" role="status">{message}</div>}
    </>, toolbar!)}
    <PreviewTheme.Provider value={{dark,setDark:theme}}>
      <SuggestedAgent.Provider value={{agent,suggest}}>
        <LayersApp key={session} presentation={porcelain} keyboard={AgentKeyboard}/>
      </SuggestedAgent.Provider>
    </PreviewTheme.Provider>
    <div className="layers design-overlay">
      {overlay === "help" && <Modal title="交互预览" className="l-dialog design-info" onClose={() => show(null)}
        actions={<><button className="l-quiet l-danger" onClick={() => show("reset")}>重置模拟数据</button>
        <button className="btn primary" onClick={() => show(null)}>知道了</button></>}>
        <p>所有操作都在当前浏览器中模拟，不会连接键盘、运行命令或操作真实会话。</p>
        <dl>
          <dt>编辑键位</dt><dd>在底部选层，再点键帽、旋钮或摇杆。试按只显示模拟结果。</dd>
          <dt>编辑方式</dt><dd>默认使用组合编辑和轻量标签。按 Alt + 1 至 6 切换编辑方式。{params.has("compare") && "按 Alt + B 比较层栏样式。"}</dd>
          <dt>试用场景</dt><dd>用上方工具栏切换任务状态、模拟触摸和断开连接。</dd>
          <dt>保存与导出</dt><dd>布局和草稿仅保存在当前浏览器。导出会下载 JSON 文件。本机动作正文刷新后清空。</dd>
        </dl>
      </Modal>}
      {overlay === "reset" && <Modal title="重置模拟数据？" className="l-dialog" onClose={() => show(null)}
        actions={<><button className="btn" onClick={() => show(null)}>取消</button>
        <button className="btn primary" onClick={() => {
          reset(); mount(session + 1); show(null); tell("已恢复初始四层布局");
        }}>确认重置</button></>}>
        <p>将清除本预览的草稿、模拟设置和已保存布局。已导出的文件保留。</p>
      </Modal>}
    </div>
  </>;
}
if (!toolbar) window.location.replace("./");
else createRoot(document.getElementById("root")!).render(<LocaleBridge extraRoots={[toolbar]}><Workspace/></LocaleBridge>);
