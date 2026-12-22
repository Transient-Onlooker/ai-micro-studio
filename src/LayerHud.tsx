import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktop, readConfig } from "./bridge";
import { getLayers, type LayerSnapshot } from "./layerBridge";
import { agentLabel, type Layer } from "./layers";
import { positions, type Config } from "./model";
import { actionLabel } from "./layerLabels";
import "./layer-hud.css";

const controls = {
  ENC: [["↻", "CW"], ["↺", "CCW"], ["按", "PRESS"]],
  JOY: [["↑", "UP"], ["↓", "DOWN"], ["←", "LEFT"], ["→", "RIGHT"]],
} as const;

function HudKey({ id, layer, config }: { id: string; layer: Layer; config: Config }) {
  if (id === "TOUCH") return <div className="hud-key hud-touch">
    <small>触摸</small>
    <span>双击 · 下一层</span>
    <span>三击 · 第一层</span>
  </div>;
  if (id === "ENC" || id === "JOY") {
    const name = id === "ENC" ? "旋钮" : "摇杆";
    return <div className="hud-key hud-control" aria-label={name}>
      {controls[id].map(([direction, move]) => {
        const action = actionLabel(layer, id + "_" + move, config);
        return <div key={move} title={name + " " + direction + " " + action}>
          <b>{direction}</b><span>{action}</span>
        </div>;
      })}
    </div>;
  }
  const session = layer.sessions && /^K0[1-6]$/.test(id);
  const press = session ? "会话 " + Number(id.slice(1)) : actionLabel(layer, id, config);
  const more = session ? [] : (["double", "hold"] as const)
    .filter(key => layer.keys[id + ":" + key])
    .map(key => (key === "double" ? "双击" : "长按") + " · " + actionLabel(layer, id + ":" + key, config));
  return <div className="hud-key" data-session={session} data-extra={more.length > 0}>
    <small>{id}</small>
    <strong title={press}>{press}</strong>
    {more.map(label => <span key={label} title={label}>{label}</span>)}
  </div>;
}

type View = { snapshot: LayerSnapshot; config: Config };
export default function LayerHud({ inheritTheme = false }: { inheritTheme?: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [warning, setWarning] = useState("");
  const [hidden, setHidden] = useState(false);
  async function hide() {
    if (!desktop) { setHidden(true); return; }
    try { await getCurrentWindow().hide(); }
    catch { setWarning("无法隐藏浮窗，请从托盘关闭。"); }
  }
  useEffect(() => {
    if (hidden) return;
    let active = true, pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        // 只读取已确认的键盘状态。这里不连接设备、不读取会话和本机动作正文。
        const [snapshot, config] = await Promise.all([getLayers(), readConfig()]);
        if (!active || document.hidden) return;
        setView(prev => prev && prev.snapshot.generation === snapshot.generation &&
          prev.snapshot.epoch === snapshot.epoch && prev.snapshot.layer === snapshot.layer &&
          prev.snapshot.connected === snapshot.connected && prev.config.revision === config.revision
            ? prev : { snapshot, config });
        if (!inheritTheme) document.body.classList.toggle("dark", config.theme === "dark");
      } catch {
        if (active) setView(null);
      } finally { pending = false; }
    };
    const onVisibility = () => { if (document.hidden) setView(null); else void refresh(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") void hide(); };
    void refresh();
    const timer = window.setInterval(refresh, 400);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("keydown", onKey);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("keydown", onKey);
    };
  }, [hidden, inheritTheme]);
  if (hidden) return null;

  const snapshot = view?.snapshot;
  const layer = snapshot?.connected ? snapshot.layout.layers[snapshot.layer - 1] : null;
  const active = layer?.enabled ? layer : null;
  return <main className="layer-hud" aria-label="AI Micro 键位速查">
    <header data-tauri-drag-region>
      <div aria-live="polite">
        {active && snapshot ? <>
          <i style={{ backgroundColor: active.color }} />
          <span className="hud-number">第 {snapshot.layer} 层</span>
          <h1>{active.name}</h1>
          {active.name !== agentLabel(active.agent) && <span>{agentLabel(active.agent)}</span>}
          <span className="hud-mode">{active.sessions ? "六键会话" : "六键功能"}</span>
        </> : <h1>AI Micro · 键位速查</h1>}
      </div>
      <button aria-label="关闭速查窗" title="关闭速查窗" onClick={() => void hide()}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10 M15 5 5 15" /></svg>
      </button>
    </header>
    {active && view ? <section className="hud-grid" aria-label="键盘布局">
      {positions.map(id => <HudKey key={id} id={id} layer={active} config={view.config} />)}
    </section> : <section className="hud-wait" role="status">
      <svg viewBox="0 0 48 40" aria-hidden="true">
        <rect x="2" y="3" width="44" height="34" rx="8" />
        <path d="M10 13h2m6 0h2m8 0h2m6 0h2M10 20h2m6 0h2m8 0h2m6 0h2M14 27h20" />
      </svg>
      <h2>等待键盘连接</h2>
      <p>请在 Studio 中连接运行分层固件的 AI Micro。</p>
    </section>}
    {(warning || active?.agent === "codex-desktop") &&
      <footer>{warning || "标为「跟随插件」的动作由 ChatGPT 中的 Codex Micro 插件决定。"}</footer>}
  </main>;
}
