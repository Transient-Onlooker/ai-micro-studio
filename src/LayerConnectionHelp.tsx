import { useState } from "react";
import { openInputMonitoringSettings } from "./bridge";
import { LayerSymbol } from "./LayerSymbols";
import type { RuntimeStatus } from "./model";

// 状态与布局分开轮询。兼容旧快照和直接失败的连接请求，避免第一帧显示驱动原文。
const driver = /hidapi|hid_open_path|iohid|iokit\/|0xe000|(?:蓝牙|USB) HID|原始错误/i;
export function inputBlocked(text: string, status: RuntimeStatus) {
  return status.platform === "macos" && (
    text.includes("输入监控") ||
    (driver.test(text) && /e00002(?:e2|c1)|not permitted|privilege violation/i.test(text))
  );
}
export function connectionCopy(text: string, connection = true) {
  if (!connection && !driver.test(text)) return text;
  if (driver.test(text) || /[a-z]{3,}\s+[a-z]{3,}/i.test(text) || !/[\u3400-\u9fff]/.test(text))
    return "暂时无法连接键盘，请检查电源和连接后重试。";
  return text;
}

export function LayerConnectionHelp({ dismiss }: { dismiss: () => void }) {
  const [opening, setOpening] = useState(false);
  const [manual, setManual] = useState(false);
  async function openSettings() {
    setOpening(true);
    try { await openInputMonitoringSettings(); setManual(false); }
    catch { setManual(true); }
    finally { setOpening(false); }
  }
  return <aside className="l-message l-input-help" aria-label="键盘连接帮助">
    <div>
      <strong role="status">连接键盘需要开启“输入监控”</strong>
      <p>请在系统设置中允许本应用访问键盘，再重新打开应用。</p>
      {manual && <p role="alert">请手动前往“系统设置 → 隐私与安全性 → 输入监控”。</p>}
      <details>
        <summary>已开启，仍然连不上？</summary>
        <ol>
          <li>先保存正在编辑的内容，再退出应用。</li>
          <li>在“输入监控”中选中本应用，点减号移除旧条目。</li>
          <li>点加号，从“应用程序”重新添加本应用并打开开关。</li>
          <li>重新打开应用，点“连接键盘”。</li>
        </ol>
      </details>
    </div>
    <button className="btn primary" disabled={opening} onClick={openSettings}>
      {opening ? "正在打开…" : "打开输入监控"}
    </button>
    <button className="l-icon" aria-label="关闭提示" onClick={dismiss}><LayerSymbol name="close"/></button>
  </aside>;
}
