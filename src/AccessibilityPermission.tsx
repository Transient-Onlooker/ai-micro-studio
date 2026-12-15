import { useEffect, useState } from "react";
import { openAccessibilitySettings, runtimeStatus } from "./bridge";
import type { RuntimeStatus } from "./model";

export function needsAccessibilityNotice(status: RuntimeStatus, active: string | null, editing: string | null) {
  return status.platform === "macos" && status.accessibilityGranted === false
    && [active, editing].some(agent => agent === "workbuddy" || agent === "claude-desktop");
}
export function AccessibilityPermission({ status: incomingStatus, banner = false, onHelp }: {
  status: RuntimeStatus; banner?: boolean; onHelp?: () => void;
}) {
  const [status, setStatus] = useState(incomingStatus);
  useEffect(() => setStatus(incomingStatus), [incomingStatus]);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  if (status.platform !== "macos") return null;
  const granted = status.accessibilityGranted;
  const open = async () => {
    setOpening(true); setError("");
    try { await openAccessibilitySettings(); }
    catch { setError("请手动打开“系统设置 → 隐私与安全性 → 辅助功能”。"); }
    finally { setOpening(false); }
  };
  const recheck = async () => {
    try { setStatus(await runtimeStatus()); setError(""); }
    catch { setError("暂时无法检查权限，请稍后重试。"); }
  };
  const button = <button className="btn" disabled={opening} onClick={() => void open()}>{opening ? "正在打开…" : "去设置"}</button>;
  if (banner) return <aside className="permission-banner" aria-label="辅助功能权限提示">
    <div className="permission-copy">
      <p role="status">{error || (status.accessibilityPermissions?.axTrusted === false
        ? "读取界面的权限未生效，选项导航与正文滚动暂不可用。"
        : "发送事件的权限未生效，滚动和媒体控制暂不可用。")}</p>
      <p className="permission-secondary">请在“辅助功能”中允许 AI Micro Studio，并重新打开应用。</p>
    </div>
    <div className="permission-actions">{button}<button className="link-button" onClick={onHelp}>修复说明</button></div>
  </aside>;
  return <section className="permission-settings" aria-label="辅助功能权限">
    <div className="dialog-row"><span>辅助功能权限</span><strong role="status">{granted === true ? "已授权" : granted === false ? "未授权或授权已失效" : "正在检测…"}</strong></div>
    <p>用于选项导航、正文滚动和媒体控制。</p>
    {granted !== true && <>
      <ol>
        <li>在“辅助功能”中开启 AI Micro Studio，退出后重新打开应用。</li>
        <li>已开启仍无效？移除旧条目，重新添加“应用程序”中的 AI Micro Studio。</li>
      </ol>
      <p>仍有问题，可请 AI 助手协助。系统验证需本人完成。</p>
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="permission-actions">{button}<button className="btn" onClick={() => void recheck()}>重新检查</button></div>
  </section>;
}
