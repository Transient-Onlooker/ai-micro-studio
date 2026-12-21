import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { version } from "../package.json";
import {updateNotice} from "./studioLive";
import { desktop } from "./bridge";
export const isOfficialSource=(version:string)=>/^v0\.1\.(?:[1-9]|1[0-3])-ai-micro-reference$/.test(version);
export const labNotice=(v:string)=>/^0\.1\.\d+-ai-micro-idf-nimble$/.test(v)
  ? (Number(v.split(".")[2].split("-")[0])>=36?"自定义键位将备份到下载文件夹，升级后可通过「导入或替换层」恢复兼容键位。":"请先记录旧设置，升级后可能需要重新配置。")
  :"";
export const inputWarning="升级后将不再支持 Input，现有 Input 键位不会迁移，暂不提供回退。";
export interface UpdateItem { phase: string; current: string; version: string; notes: string; progress: number; error: string }
export interface UpdateSnapshot { app: UpdateItem; firmware: UpdateItem; busy: boolean; autostart: boolean; startupError: string; prompt: number }
const empty = (current = ""): UpdateItem => ({ phase: "idle", current, version: "", notes: "", progress: 0, error: "" });
export function useUpdates() {
  const [snapshot, setSnapshot] = useState<UpdateSnapshot>({ app: empty(version), firmware: empty(), busy: false, autostart: false, startupError: "", prompt: 0 });
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const locked = useRef(false);
  async function refresh(command:string) {
    const next=await invoke<UpdateSnapshot>("update_status");
    setSnapshot(next);
    const kind=command.includes("_firmware_")?"firmware":command.includes("_app_")?"app":null;
    if(kind)updateNotice(kind,next[kind]);
  }
  useEffect(() => {
    if (!desktop) return;
    let closed = false, polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try { const next = await invoke<UpdateSnapshot>("update_status"); if (!closed) {setSnapshot(next);} }
      catch (e) { if (!closed) setError(String(e)); }
      finally { polling = false; }
    };
    void poll(); const timer = setInterval(poll, 1000);
    return () => { closed = true; clearInterval(timer); };
  }, []);
  async function act(command: string, args?: Record<string, unknown>) {
    if (locked.current) return;
    if (!desktop) { setError("请在已安装的 AI Micro Studio 中使用更新功能"); return; }
    locked.current = true; setRunning(true); setError("");
    try { await invoke(command, args); }
    catch (e) { setError(String(e)); }
    finally { await refresh(command).catch(e => setError(String(e))); locked.current = false; setRunning(false); }
  }
  return { snapshot, error, running, act };
}
const labels: Record<string, string> = {
  idle: "尚未检查", checking: "正在检查…", latest: "已是最新版本", available: "发现新版本", downloading: "正在下载…",
  verifying: "正在校验签名…", installing: "正在安装，即将重启…", writing: "正在更新设备，请保持 USB 连接…",
  reconnecting: "设备正在重启，等待确认…", installed: "更新成功，已确认设备运行版本", pending: "已写入，等待重连确认", error: "更新未完成",
};
export function UpdatesSection({ updates }: { updates: ReturnType<typeof useUpdates> }) {
  const { snapshot, error, running, act } = updates;
  const [confirm, setConfirm] = useState<"app" | "firmware" | null>(null);
  const busy = running || snapshot.busy;
  const work = (kind: "app" | "firmware") => {
    setConfirm(null); void act(kind === "app" ? "install_app_update" : "install_firmware_update");
  };
  return <>
    <div className="dialog-row">
      <label htmlFor="start-on-login">开机后台运行</label>
      <input id="start-on-login" type="checkbox" checked={snapshot.autostart} disabled={busy || !desktop}
        onChange={e => void act("set_autostart", { enabled: e.target.checked })} />
    </div>
    {snapshot.startupError && <p className="native-error" role="alert">{snapshot.startupError}</p>}
    {(["app", "firmware"] as const).map(kind => {
      const item = snapshot[kind], isFirmware = kind === "firmware";
      const active = ["downloading", "verifying", "installing", "writing", "reconnecting"].includes(item.phase);
      return <section className="update-section" key={kind} aria-label={isFirmware ? "设备固件更新" : "上位机更新"}>
        <div className="update-heading"><h3>{isFirmware ? "设备固件" : "AI Micro Studio"}</h3><span>{item.current || "USB 连接后读取"}</span></div>
        <p role="status">{labels[item.phase] || item.phase}{item.phase === "available" && ` · ${item.version}`}</p>
        {active && <progress max={100} value={item.progress} aria-label={isFirmware ? "固件更新进度" : "上位机更新进度"} />}
        {item.notes && ["available", "installed"].includes(item.phase) && <p className="update-notes">{item.notes}</p>}
        {isFirmware && isOfficialSource(item.current) && item.phase==="available" && <p className="native-error" role="alert">{inputWarning}</p>}
        {item.error && <p className="native-error" role="alert">{item.error}</p>}
        {confirm === kind ? <div className="update-confirm">
          <p>{isFirmware ? `${labNotice(item.current)}确认升级到 ${item.version}？更新期间设备控制会暂停，请勿拔线。` : `确认更新到 ${item.version}？将先备份配置，安装后自动重新打开。`}</p>
          <div className="update-actions"><button className="btn" disabled={busy} onClick={() => setConfirm(null)}>稍后</button><button className="btn primary" disabled={busy} onClick={() => work(kind)}>确认更新</button></div>
        </div> : <div className="update-actions">
          <button className="btn" disabled={busy || !desktop} onClick={() => void act(isFirmware ? "check_firmware_update" : "check_app_update")}>{isFirmware ? "检查固件更新" : "检查软件更新"}</button>
          {item.phase === "available" && <button className="btn primary" disabled={busy} onClick={() => setConfirm(kind)}>更新到 {item.version}</button>}
        </div>}
      </section>;
    })}
    {error && ![snapshot.app.error, snapshot.firmware.error].includes(error) && <p className="native-error" role="alert">{error}</p>}
    {busy && <p className="panel-note">可以收起窗口，更新进度会保留；正在安装时请勿退出程序。</p>}
  </>;
}
