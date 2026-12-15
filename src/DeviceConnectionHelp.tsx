import { useState } from "react";
import { openInputMonitoringSettings } from "./bridge";
import type { RuntimeStatus } from "./model";

export function needsDeviceConnectionHelp(status: RuntimeStatus) {
  return status.platform === "macos" && !status.deviceConnected
    && status.connectionIssue === "hid-access-blocked";
}

export function DeviceConnectionHelp({ status }: { status: RuntimeStatus }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  if (!needsDeviceConnectionHelp(status)) return null;
  const open = async () => {
    setOpening(true); setError("");
    try { await openInputMonitoringSettings(); }
    catch { setError("请手动打开“系统设置 → 隐私与安全性 → 输入监控”。"); }
    finally { setOpening(false); }
  };
  return <aside className="permission-banner" aria-label="设备连接修复">
    <div className="permission-copy">
      <p role="status">{error || "设备访问权限未生效。请在“输入监控”中允许 AI Micro Studio。"}</p>
      <p className="permission-secondary">已开启仍无效？移除旧条目，重新添加 AI Micro Studio 并重启应用。</p>
    </div>
    <div className="permission-actions">
      <button className="btn" disabled={opening} onClick={() => void open()}>{opening ? "正在打开…" : "去设置"}</button>
    </div>
  </aside>;
}
