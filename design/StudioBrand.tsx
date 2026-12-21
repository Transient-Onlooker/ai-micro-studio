import type { ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktop } from "../src/bridge";
import { StudioMark } from "../src/LayerSymbols";
import { previewMode } from "./simulator";
import "./studio-titlebar.css";

// 真实客户端只根据所在平台显示顶栏。预览时允许在同一台机器上对照两种布局。
const platform = previewMode
  ? new URLSearchParams(window.parent.location.search).get("titlebar")
  : !desktop ? null : /Windows/.test(navigator.userAgent) ? "windows"
    : /Macintosh/.test(navigator.userAgent) ? "macos" : null;
export const integratedTitlebar = platform==="windows" || platform==="macos";

function WindowButtons() {
  return <div className="win-buttons">
    <button aria-label="最小化窗口" title="最小化" disabled={previewMode}
      onClick={()=>void getCurrentWindow().minimize()}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8.5h11"/></svg>
    </button>
    <button aria-label="关闭窗口" title="关闭到托盘" disabled={previewMode}
      onClick={()=>void getCurrentWindow().close()}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 10 10M13 3 3 13"/></svg>
    </button>
  </div>;
}

export function StudioHeader({children,center,connection,className="l-header"}:{
  children?:ReactNode; center?:ReactNode; connection?:string; className?:string;
}) {
  const brand=<div className="l-brand" data-tauri-drag-region={integratedTitlebar?"":undefined}>
    <StudioMark/><h1>AI Micro <span>Studio</span></h1>
  </div>;
  if(!integratedTitlebar) return <header className={className} data-connection={connection}>
    {className==="app-header"
      ? <div className="brand"><img src="/assets/ai-micro.svg" alt=""/><strong>AI Micro Studio</strong></div>
      : (!desktop || previewMode) && brand}
    {children}
  </header>;
  return <header className={className+" studio-titlebar"} data-platform={platform} data-connection={connection} data-tauri-drag-region="">
    {previewMode && platform==="macos" && <span className="mac-buttons-preview" aria-hidden="true"/>}
    {brand}
    <div className="studio-current" data-tauri-drag-region="">{center}</div>
    <div className="studio-actions" data-tauri-drag-region="">{children}{platform==="windows" && <WindowButtons/>}</div>
  </header>;
}
