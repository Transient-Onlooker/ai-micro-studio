import { useEffect, useRef, useState } from "react";
import { previewBrightness } from "./bridge";
import type { RuntimeStatus } from "./model";

export function useBrightnessPreview(enabled: boolean, value: number, saved: number, revision: number, status: Pick<RuntimeStatus, "deviceConnected" | "deviceBrightness">) {
  const current = useRef({ value, saved, revision, status });
  current.current = { value, saved, revision, status };
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    const owner = crypto.randomUUID();
    let alive = true, pending = false, touched = false, last: number | null = null, sentAt = 0;
    const tick = async () => {
      const c = current.current;
      touched ||= c.value !== c.saved;
      if (!c.status.deviceConnected || c.status.deviceBrightness == null || document.hidden) {
        last = null;
        return;
      }
      if (!touched || pending || (last === c.value && Date.now() - sentAt < 1000)) return;
      pending = true;
      try {
        await previewBrightness(owner, c.revision, c.value);
        last = c.value; sentAt = Date.now();
        if (alive) setError("");
      } catch (e) {
        sentAt = Date.now(); last = c.value;
        if (alive) setError(String(e));
      } finally { pending = false; }
    };
    // 固定节拍取最新值；持续拖动也会下发，不等到拖动停止。
    const timer = setInterval(() => void tick(), 80);
    const visibility = () => {
      if (document.hidden) void previewBrightness(owner, current.current.revision, null).catch(() => {});
      last = null;
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      alive = false; clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      void previewBrightness(owner, current.current.revision, null).catch(() => {});
    };
  }, [enabled, revision]);
  if (!status.deviceConnected) return "设备未连接，连接后可预览";
  if (status.deviceBrightness == null) return "设备亮度控制尚未就绪";
  return error;
}
