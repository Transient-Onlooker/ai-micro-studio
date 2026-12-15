import { useEffect, useState } from "react";
import { Modal } from "./components";
import { chooseWorkBuddyDirectory, desktop, retryWorkBuddyIntegration, workBuddyIntegration, claudeIntegration, retryClaudeIntegration, chooseClaudeDirectory } from "./bridge";
import { ClaudeSessions } from "./ClaudeSessions";
import { useClaudeSlots } from "./ClaudeSlotEditor";
import type { WorkBuddyIntegration } from "./model";

export function IntegrationPanel({ onClose, agent = "workbuddy" }: { onClose: () => void; agent?: "workbuddy" | "claude-desktop" }) {
  const isClaude = agent === "claude-desktop";
  const name = isClaude ? "Claude Code" : "WorkBuddy";
  const getIntegration = isClaude ? claudeIntegration : workBuddyIntegration;
  const chooseDirectory = isClaude ? chooseClaudeDirectory : chooseWorkBuddyDirectory;
  const retryIntegration = isClaude ? retryClaudeIntegration : retryWorkBuddyIntegration;
  const [integration, setIntegration] = useState<WorkBuddyIntegration | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const claude = useClaudeSlots(isClaude);
  const pending = busy || claude.busy;
  const enableDefaultClaude = isClaude && !!integration && !integration.configured && !integration.customPath;
  useEffect(() => {
    let closed = false;
    getIntegration().then(value => { if (!closed) setIntegration(value); })
      .catch(e => { if (!closed) setError(String(e)); })
      .finally(() => { if (!closed) setBusy(false); });
    return () => { closed = true; };
  }, []);
  async function act(action: "choose" | "retry" | "default") {
    if (pending) return;
    setBusy(true); setError("");
    try {
      const next = action === "choose" ? await chooseDirectory() : await retryIntegration(action === "default");
      if (next) setIntegration(next);
    } catch (e) {
      setError(String(e));
      try { setIntegration(await getIntegration()); } catch { /* 保留已显示的状态 */ }
    } finally { setBusy(false); }
  }
  return <Modal title={`${name} 接入`} onClose={() => { if (!pending) onClose(); }} actions={
    <button className="btn" disabled={pending} onClick={onClose}>关闭</button>
  }>
    <div className="dialog-row"><span>{isClaude ? "状态与提醒" : "完成提醒"}</span><strong>{busy ? "正在处理…" : integration?.configured ? "已配置" : "未接入"}</strong></div>
    <div className="integration-path">
      <label>配置目录</label>
      <div className="path-value">{integration?.directory || "尚未选择"}</div>
    </div>
    {(error || integration?.error) && <p className="integration-error" role="alert">{error || integration?.error}</p>}
    {enableDefaultClaude && <p className="panel-note">点击“启用状态与提醒”会在默认目录配置 AI Micro Studio 的状态事件接入。已有模型、密钥和权限设置保持不变。启用后请在 Claude 桌面版新建本地 Code 会话。</p>}
    {!integration?.configured && !error && !integration?.error && <p className="panel-note">请先打开一次 {name}，再重新检测或选择配置目录。</p>}
    {integration?.notice && <p className="panel-note">{integration.notice}</p>}
    {isClaude && (claude.error || claude.snapshot?.error) && <p className="integration-error" role="alert">{claude.error || claude.snapshot?.error}</p>}
    {isClaude && integration?.configured && <ClaudeSessions />}
    <div className="integration-controls">
      <button className="btn primary" disabled={pending || !desktop} onClick={() => void act("choose")}>{integration?.configured ? "更改目录" : "选择目录"}</button>
      <button className="btn" disabled={pending || !desktop} onClick={() => void act("retry")}>{enableDefaultClaude ? "启用状态与提醒" : "重新检测"}</button>
      {integration?.customPath && <button className="btn" disabled={pending || !desktop} onClick={() => void act("default")}>使用默认路径</button>}
    </div>
  </Modal>;
}
