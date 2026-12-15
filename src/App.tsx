import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  agents,
  enabledAgentsFor,
  visibleAgents,
  type AgentId,
  type Config,
  type RuntimeStatus,
} from "./model";
import { desktop, readConfig, runtimeStatus, saveConfig, workBuddyIntegration, ensureDeepSeekPlugin } from "./bridge";
import { saveWithAgentSetup } from "./agentActivation";
import { Icon } from "./components";
import { AccessibilityPermission, needsAccessibilityNotice } from "./AccessibilityPermission";
import { DeviceConnectionHelp, needsDeviceConnectionHelp } from "./DeviceConnectionHelp";
import { Editor } from "./Editor";
import { Panel } from "./Panels";
import { useUpdates } from "./Updates";
import { useCommunity } from "./community";
import { CommunityAgents } from "./CommunityAgents";
export default function App() {
  const updates = useUpdates();
  const [config, setConfig] = useState<Config | null>(null),
    [status, setStatus] = useState<RuntimeStatus | null>(null);
  const community = useCommunity(config?.activeAgentId ?? null);
  const [editing, setEditing] = useState<AgentId | null>(null),
    [panel, setPanel] = useState<string | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [pluginProgress, setPluginProgress] = useState("");
  const [pluginNotice, setPluginNotice] = useState("");
  const integrationPrompted = useRef(false);
  const updatePrompted = useRef(0);
  useEffect(() => {
    if (panel === "settings") {
      updatePrompted.current = updates.snapshot.prompt;
      return;
    }
    if (!panel && !editing && updates.snapshot.prompt > updatePrompted.current) {
      updatePrompted.current = updates.snapshot.prompt;
      setPanel("settings");
    }
  }, [updates.snapshot.prompt, panel, editing]);
  useEffect(() => {
    if (!desktop || config?.activeAgentId !== "workbuddy" || integrationPrompted.current || panel) return;
    let closed = false;
    workBuddyIntegration().then(info => {
      if (!closed && !info.configured) { integrationPrompted.current = true; setPanel("workbuddy-setup"); }
    }).catch(e => { if (!closed) setError(String(e)); });
    return () => { closed = true; };
  }, [config?.activeAgentId, panel]);
  const load = () => {
    setError("");
    Promise.all([readConfig(), runtimeStatus()])
      .then(([c, s]) => {
        setConfig(c);
        setStatus(s);
      })
      .catch((e) => setError(String(e)));
  };
  useEffect(load, []);
  useEffect(() => {
    let closed = false;
    let running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        const s = await runtimeStatus();
        if (!closed) setStatus(s);
      } catch (e) {
        if (!closed) setError(String(e));
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void refresh(), 1000);
    window.addEventListener("focus", refresh);
    return () => {
      closed = true;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("dark", config?.theme === "dark");
  }, [config?.theme]);
  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => setMessage(""), 4000);
      return () => clearTimeout(timer);
    }
  }, [message]);
  async function save(next: Config) {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const { config: c, preparation } = await saveWithAgentSetup(config!, next, desktop,
        ensureDeepSeekPlugin, saveConfig, () => {
          setPluginNotice("");
          setPluginProgress("正在准备 DeepSeek 接入，首次启用会自动安装插件…");
        }, status?.platform ?? "", community.entries.map(entry => entry.manifest.id));
      if (preparation?.installed) setPluginNotice(preparation.message);
      setConfig(c);
      setStatus((s) =>
        s ? { ...s, controlReady: false, reason: "正在应用配置" } : s,
      );
      setMessage(desktop ? "" : "预览设置已更新，刷新后不保留");
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
      setPluginProgress("");
    }
  }
  if (!config || !status)
    return (
      <main className="page">
        <p role="status">{error || "正在加载设置…"}</p>
        {error && (
          <button className="btn" onClick={load}>
            重试
          </button>
        )}
      </main>
    );
  const enabledAgents = enabledAgentsFor(status.platform);
  const devicePermissionNeeded = needsDeviceConnectionHelp(status);
  const permissionNeeded = devicePermissionNeeded || needsAccessibilityNotice(status, config.activeAgentId, editing);
  return (
    <div className={`app${permissionNeeded ? " permission-needed" : ""}`}>
      <header className="app-header">
        <div className="brand">
          <img src="/assets/ai-micro.png" alt="" />
          <strong>AI Micro Studio</strong>
        </div>
        <div className="header-device">
          <span className="connection-summary">
            <span
              className="connection-dot"
              data-connected={status.deviceConnected}
              role="img"
              aria-label={status.deviceConnected ? "设备已连接" : "设备未连接"}
              title={status.reason}
            />
            <span>{status.transport ?? "未连接"}</span>
          </span>
          <span
            className="header-battery"
            title={
              status.battery === null ? "电量未知" : `电量 ${status.battery}%`
            }
          >
            <span
              className={`battery ${status.battery === null ? "unknown" : ""}`}
              style={{ "--battery-level": status.battery === null ? 0 : Math.max(0, Math.min(100, status.battery)) / 100 } as CSSProperties}
              aria-hidden="true"
            />
            <span
              aria-label={
                status.battery === null ? "电量未知" : `电量 ${status.battery}%`
              }
            >
              {status.battery === null ? "—" : `${status.battery}%`}
            </span>
          </span>
        </div>
        <nav className="topnav" aria-label="公共设置">
          {[
            ["lights", "light", "灯光与声音"],
            ["device", "device", "设备"],
            ["settings", "settings", "设置"],
          ].map(([id, icon, label]) => (
            <button key={id} onClick={() => setPanel(id)}>
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </nav>
      </header>
      {devicePermissionNeeded ? <DeviceConnectionHelp status={status} />
        : permissionNeeded && <AccessibilityPermission status={status} banner onHelp={() => setPanel("settings")} />}
      {(pluginProgress || pluginNotice) && <div className="update-banner" role="status" aria-live="polite">
        <span>{pluginProgress || pluginNotice}</span>
        {!pluginProgress && <button className="btn" onClick={() => setPluginNotice("")}>知道了</button>}
      </div>}
      {updates.snapshot.app.phase === "available" && panel !== "settings" && <div className="update-banner" role="status">
        <span>AI Micro Studio {updates.snapshot.app.version} 已可更新</span><button className="btn" onClick={() => setPanel("settings")}>查看更新</button>
      </div>}
      {error && (
        <div className="error-banner" role="alert">
          {error}
          <button className="btn" onClick={() => setError("")}>
            关闭
          </button>
        </div>
      )}
      <main>
        {editing ? (
          <Editor
            key={editing}
            config={config}
            agent={editing}
            onSave={save}
            onBack={() => setEditing(null)}
            onIntegration={() => setPanel("integration")}
            platform={status.platform}
            busy={busy}
            ready={status.controlReady}
          />
        ) : (
          <section id="home" className="page" aria-label="首页">
            <div className="section-label">
              <h1>AI Agent</h1>
              <button className="btn community-add" disabled={busy} onClick={() => setPanel("community:add")}>
                <Icon name="plus" /> 添加 Agent
              </button>
            </div>
            <div className="agents">
              {agents.filter(a=>visibleAgents.includes(a.id)).map((a) => (
                <div
                  key={a.id}
                  className={`agent-row ${config.activeAgentId === a.id ? "active" : ""} ${!enabledAgents.includes(a.id) ? "unavailable" : ""}`}
                >
                  <div className={`agent-avatar ${a.cls}`} aria-hidden="true">
                    {a.short}
                  </div>
                  <div>
                    <div className="agent-name">{a.name}</div>
                    {!enabledAgents.includes(a.id) ? (
                      <div className="agent-caption">暂未开放</div>
                    ) : config.activeAgentId === a.id && !status.controlReady && status.reason ? (
                      <div className="agent-caption">{status.reason}</div>
                    ) : a.id === "antigravity" ? <div className="agent-caption">桌面快捷键</div> : null}
                  </div>
                  <button
                    className="switch"
                    role="switch"
                    aria-label={`启用 ${a.name}`}
                    aria-checked={config.activeAgentId === a.id}
                    disabled={busy || !enabledAgents.includes(a.id)}
                    onClick={() =>
                      void save({
                        ...config,
                        activeAgentId:
                          config.activeAgentId === a.id ? null : a.id,
                      })
                    }
                  />
                  <button
                    className="configure"
                    aria-label={`配置 ${a.name}`}
                    disabled={!enabledAgents.includes(a.id)}
                    onClick={() => setEditing(a.id)}
                  >
                    配置
                    <Icon name="arrow" />
                  </button>
                </div>
              ))}
              <CommunityAgents community={community} active={config.activeAgentId} busy={busy}
                panel={panel} setPanel={setPanel} saveError={error}
                onActivate={id => save({ ...config, activeAgentId: id })} />
            </div>
          </section>
        )}
      </main>
      {panel && !panel.startsWith("community:") && (
        <Panel
          key={panel}
          kind={panel}
          agent={editing ?? config.activeAgentId}
          config={config}
          status={status}
          onSave={save}
          onClose={() => setPanel(null)}
          busy={busy}
          updates={updates}
          onSettings={() => setPanel("settings")}
        />
      )}
      <div className={`toast ${message ? "show" : ""}`} role="status">
        {message}
      </div>
    </div>
  );
}
