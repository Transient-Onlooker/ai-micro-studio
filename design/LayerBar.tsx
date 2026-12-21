import { useEffect, useState } from "react";
import { Check } from "./icons";
import "./layer-bar.css";

const styles = [
  ["light", "轻量标签"],
  ["keys", "独立键帽"],
  ["focus", "聚焦当前层"],
  ["classic", "原版层栏"],
] as const;
type Style = typeof styles[number][0];
const preference = "ai-micro.preview.layer-bar";

export function useLayerBar(compare: boolean) {
  const [style, select] = useState<Style>(() => {
    if (!compare) return "light";
    try {
      const value = localStorage.getItem(preference);
      return styles.find(([id]) => id === value)?.[0] ?? "light";
    } catch { return "light"; }
  });
  useEffect(() => {
    if (!compare) return;
    try { localStorage.setItem(preference, style); } catch { /* 禁止本地存储时只在当前窗口生效。 */ }
  }, [style, compare]);
  useEffect(() => {
    if (!compare) return;
    const cycle = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.code !== "KeyB" || e.defaultPrevented ||
          e.isComposing || e.repeat || document.querySelector("dialog[open], [hidden] .with-scene") ||
          (e.target as Element)?.closest("input,textarea,select,[contenteditable],.shortcut-recorder")) return;
      e.preventDefault();
      select(current => styles[(styles.findIndex(([id]) => id === current) + 1) % styles.length][0]);
    };
    document.addEventListener("keydown", cycle);
    return () => document.removeEventListener("keydown", cycle);
  }, [compare]);
  return {style: compare ? style : "light" as const, select, compare};
}

export function LayerBarChoices({style, select, compare}: ReturnType<typeof useLayerBar>) {
  const [expanded, toggle] = useState(false);
  if (!compare) return null;
  return <div className="bar-options">
    <button aria-expanded={expanded} aria-label="层栏样式" onClick={() => toggle(!expanded)}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4">
        <rect x="1.5" y="4" width="17" height="12" rx="3"/><path d="M6 8v4m4-4v4m4-4v4"/>
      </svg>
      层栏样式 <kbd title="循环切换层栏样式">Alt B</kbd>
    </button>
    {expanded && <div role="group" aria-label="选择层栏样式">
      {styles.map(([id,label]) => <button key={id} aria-pressed={style === id} onClick={() => select(id)}>
        <span aria-hidden="true" className="bar-sample" data-sample={id}><i/><i/><i/></span>
        {label}
        {style === id && <Check aria-hidden="true"/>}
      </button>)}
    </div>}
  </div>;
}
