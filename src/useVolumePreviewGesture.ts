import {useEffect, useRef, type ChangeEvent, type KeyboardEvent} from "react";

// 与网页一致：只在一次调整结束后试听最终音量，松手再失焦不重复播放。
export function useVolumePreviewGesture(enabled: boolean, onChange: (value: number) => void, onPreview: (value: number) => Promise<void>) {
  const pending = useRef<number | null>(null);
  const queued = useRef<number | null>(null);
  const running = useRef(false);
  const dragging = useRef(false);
  const finishRef = useRef<() => void>(() => {});
  useEffect(() => {
    const released = () => {
      if (!dragging.current) return;
      dragging.current = false;
      finishRef.current();
    };
    const cancelled = () => {
      dragging.current = false;
      pending.current = null;
    };
    window.addEventListener("pointerup", released);
    window.addEventListener("pointercancel", cancelled);
    window.addEventListener("blur", cancelled);
    return () => {
      window.removeEventListener("pointerup", released);
      window.removeEventListener("pointercancel", cancelled);
      window.removeEventListener("blur", cancelled);
      cancelled();
    };
  }, []);
  useEffect(() => {
    if (!enabled) { pending.current = null; queued.current = null; dragging.current = false; }
    return () => { pending.current = null; queued.current = null; };
  }, [enabled]);
  const finish = async () => {
    const value = pending.current;
    pending.current = null;
    if (!enabled || value === null) return;
    queued.current = value;
    if (running.current) return;
    running.current = true;
    try {
      while (queued.current !== null) {
        const next = queued.current;
        queued.current = null;
        await onPreview(next);
      }
    }
    finally { running.current = false; }
  };
  finishRef.current = () => { void finish(); };
  return {
    onChange(event: ChangeEvent<HTMLInputElement>) {
      const value = Number(event.target.value);
      onChange(value);
      if (enabled) pending.current = value;
    },
    // Let the native range own dragging; explicit capture can interfere with
    // WebKit ending its native mouse tracking when the button is released.
    onPointerDown() { dragging.current = true; },
    onPointerUp: () => { dragging.current = false; void finish(); },
    onPointerCancel: () => { dragging.current = false; pending.current = null; },
    onKeyUp(event: KeyboardEvent<HTMLInputElement>) {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) void finish();
    },
    onBlur: () => { void finish(); },
  };
}
