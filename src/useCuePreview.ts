import { useEffect, useRef, useState } from "react";
import { cancelCuePreview, previewCue } from "./bridge";
import type { Config, RuntimeStatus } from "./model";

export function useCuePreview(revision: number, status: RuntimeStatus) {
  const [owner] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  useEffect(() => () => {
    generation.current++;
    void cancelCuePreview(owner).catch(() => {});
  }, [owner]);
  const preview = async (key: string, checked: boolean, cues: Config["cues"]) => {
    const current = ++generation.current;
    setNotice("");
    // 只由点击触发；取消勾选、重新连接、打开面板均不补播。
    if (!checked) { await cancelCuePreview(owner).catch(() => {}); return; }
    if (!status.deviceConnected) { setNotice("设备未连接，连接后可预览"); return; }
    if (["completion", "attention", "failure"].includes(key) && !cues.sound) { setNotice("请先开启提示音后试听"); return; }
    if (key === "visual" && cues.brightness === 0) { setNotice("亮度为 0，请提高亮度后预览"); return; }
    try {
      await previewCue(owner, revision, key, cues.brightness);
    } catch (e) {
      if (generation.current === current) setNotice(String(e));
    }
  };
  return { preview, notice };
}
