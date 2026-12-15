import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FunctionPreset } from "./presets";

function Chevron() {
  return <svg className="function-chevron" width="16" height="16" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6" /></svg>;
}

export function FunctionPicker({ value, presets, groups: orderedGroups, currentLabel, onChange }: {
  value: string;
  presets: FunctionPreset[];
  groups?: string[];
  currentLabel?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0, maxHeight: 300 });
  const groups = orderedGroups ?? [...new Set(presets.map(p => p.group))];
  const selected = presets.find(p => p.id === value);
  const title = (preset: FunctionPreset) => preset.binding.name;
  const label = selected ? title(selected) : value === "none" ? "未分配" : currentLabel ?? "自定义快捷键";
  const close = (focus = false) => { setOpen(false); if (focus) trigger.current?.focus(); };
  function show() {
    const rect = trigger.current!.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const upward = below < 220 && above > below;
    const maxHeight = Math.min(330, upward ? above : below);
    setPosition({ top: upward ? rect.top - maxHeight - 6 : rect.bottom + 6, left: rect.left, width: rect.width, maxHeight });
    setExpanded(new Set());
    setOpen(true);
  }
  useEffect(() => {
    if (!open) return;
    (menu.current?.querySelector<HTMLButtonElement>('[data-current="true"]') ?? menu.current?.querySelector<HTMLButtonElement>('button'))?.focus();
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false);
    };
    const resize = () => setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", resize);
    };
  }, [open]);
  function choose(next: string) { onChange(next); close(true); }
  function option(next: string, text: string) {
    return <button type="button" key={next} className="function-option" aria-pressed={value === next}
      data-current={value === next} onClick={() => choose(next)}>
      <span>{text}</span><span aria-hidden="true">{value === next ? "✓" : ""}</span>
    </button>;
  }
  return <>
    <button ref={trigger} type="button" className="function-picker-trigger" aria-label={`执行功能：${label}`}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => open ? close() : show()}
      onKeyDown={event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (!open) show(); } }}>
      <span>{label}</span><Chevron />
    </button>
    {open && createPortal(<div ref={menu} id={id} role="dialog" aria-label="选择执行功能"
      className="function-picker-menu" style={position}
      onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
        if (event.key === "Tab") close(true);
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const buttons = [...menu.current!.querySelectorAll<HTMLButtonElement>("button")];
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
            (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }
      }}>
      {option("none", "未分配")}
      {groups.map((group, index) => <div className="function-group" key={group}>
        <button type="button" className="function-group-toggle" aria-expanded={expanded.has(group)}
          aria-controls={`${id}-${index}`} onClick={() => setExpanded(current => {
            const next = new Set(current); if (next.has(group)) next.delete(group); else next.add(group); return next;
          })}>
          <span>{group}</span><Chevron />
        </button>
        {expanded.has(group) && <div id={`${id}-${index}`} className="function-group-options">
          {presets.filter(p => p.group === group).map(p => option(p.id, title(p)))}
          {!presets.some(p=>p.group === group) && <p className="small muted">当前系统暂无可用预设</p>}
        </div>}
      </div>)}
      {option("custom", "自定义快捷键")}
    </div>, document.body)}
  </>;
}
