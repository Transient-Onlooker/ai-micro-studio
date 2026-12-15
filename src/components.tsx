import { useLayoutEffect, useRef, type ReactNode } from "react";
import { positions, controlNames, type Config, type AgentId } from "./model";
import type { ClaudeSlots } from "./bridge";
import { nativeIndex, type NativeKeymap } from "./native-keymap";
const paths: Record<string, ReactNode> = {
  arrow: <path d="m9 5 7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  back: <path d="m12 5-7 7 7 7M5 12h15" />,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 7a7 7 0 0 1 11.5-1L20 9M4 15l2.4 3A7 7 0 0 0 17.9 17" /></>,
  settings: (
    <>
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="3" fill="var(--panel)" />
      <circle cx="15" cy="17" r="3" fill="var(--panel)" />
    </>
  ),
  light: (
    <path d="M8 15c-4-4-2-10 4-10s8 6 4 10l-1 3H9zM10 21h4M12 1v1M3 5l2 2M21 5l-2 2" />
  ),
  device: (
    <>
      <rect x="3" y="4" width="18" height="15" rx="3" />
      <path d="M7 8h1m4 0h1m4 0h0M7 12h1m4 0h1m4 0h0M7 16h10" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  window: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M7 6.5h.1m3 0h.1" />
    </>
  ),
};
export function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
export function Modal({
  title,
  children,
  onClose,
  actions,
  className,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  actions?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPressed = useRef(false);
  const outside = (x: number, y: number) => {
    const bounds = ref.current?.getBoundingClientRect();
    return !!bounds && (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom);
  };
  useLayoutEffect(() => {
    const prior = document.activeElement as HTMLElement;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      prior?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby="modal-title"
      onPointerDown={(e) => {
        backdropPressed.current = e.button === 0 && e.target === e.currentTarget && outside(e.clientX, e.clientY);
      }}
      onPointerCancel={() => { backdropPressed.current = false; }}
      onClick={(e) => {
        const dismiss = backdropPressed.current && e.target === e.currentTarget && outside(e.clientX, e.clientY);
        backdropPressed.current = false;
        if (dismiss) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-heading">
        <h2 id="modal-title">{title}</h2>
        <button className="dialog-close" type="button" aria-label="关闭" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </div>
      {children}
      {actions && <div className="dialog-actions">{actions}</div>}
    </dialog>
  );
}
export function Keyboard({
  config,
  agent,
  selected,
  onSelect,
  sessions,
  nativeKeymap,
}: {
  config: Config;
  agent: AgentId;
  selected: string;
  onSelect: (id: string) => void;
  sessions?: ClaudeSlots | null;
  nativeKeymap?: NativeKeymap;
}) {
  return (
    <div className="keyboard-side">
      <div className="keyboard-stage">
        <div className="keyboard" role="group" aria-label="AI Micro 键盘">
          <div className="hitgrid">
            {positions.map((id) => {
              const key = id.startsWith("K");
              const sessionIndex=/^K0[1-6]$/.test(id)?Number(id.slice(1))-1:-1;
              const sessionSlot=sessions?.enabled && sessionIndex>=0?sessions.slots[sessionIndex]:null;
              const nativeBinding = nativeKeymap?.bindings[nativeIndex(id,"press")];
              const taskKey = agent === "codex-desktop" && sessionIndex >= 0 && nativeKeymap?.agentKeysMode !== "custom";
              const sessionKey = taskKey || (sessionIndex >= 0 && !!sessions?.enabled);
              const assigned = agent === "codex-desktop" ? taskKey || (nativeBinding ? nativeBinding.mode !== "disabled" : true) : Object.entries(config.bindings).some(
                ([slot, b]) =>
                  slot.startsWith(`${agent}:${id}:`) && b.action !== "none",
              );
              return (
                <button
                  key={id}
                  aria-label={sessionSlot?`${id}，${sessionSlot.session?.title??"等待会话"}，${sessionSlot.session?.state??"空位"}`:`${controlNames[id] ?? id}，${taskKey ? "会话模式" : assigned ? "已分配" : "未分配"}`}
                  title={sessionSlot?.session?.title}
                  data-session-state={sessionSlot?sessionSlot.session?.code??0:undefined}
                  data-session-current={!!sessionSlot?.id && sessions?.selected===sessionSlot.id}
                  data-key-mode={sessionKey ? "session" : undefined}
                  aria-pressed={selected === id}
                  className={`key-hit ${id === "ENC" ? "enc" : id === "TOUCH" ? "touch" : ""} ${selected === id ? "selected" : ""}`}
                  onClick={() => onSelect(id)}
                >
                  {key ? (
                    <>
                      <span className="key-number">{id}</span>
                      <span
                        className={`assignment-dot ${assigned ? "assigned" : ""}`}
                        aria-hidden="true"
                      />
                    </>
                  ) : id === "ENC" ? (
                    <span className="dial-mark" />
                  ) : id === "JOY" ? (
                    <span className="joystick-cap" />
                  ) : (
                    <>
                      <span className="touch-cap" />
                      <span className="device-dots" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
