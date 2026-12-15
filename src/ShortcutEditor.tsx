import { useEffect, useRef, useState } from "react";
import { keyOptions, modifierLabel, modifierOptions, ShortcutCapture, shortcutLabel, type Shortcut } from "./shortcuts";
import { volumeAction, type VolumeAction } from "./volume";

export function ShortcutEditor({ value, onChange, platform, pulse = false, onVolume }: {
  value: Shortcut; onChange: (value: Shortcut) => void; platform: string; pulse?: boolean; onVolume?: (action: VolumeAction) => void;
}) {
  const capture = useRef<ShortcutCapture | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<Shortcut | null>(null);
  const cancel = (message = "") => { capture.current = null; setRecording(false); setPreview(null); setNotice(message); };
  const edit = (next: Shortcut) => { setNotice(""); onChange(next); };
  useEffect(() => {
    if (!recording) return;
    surface.current?.focus();
    const stop = () => cancel("录入已取消，原快捷键未改变。");
    window.addEventListener("blur", stop);
    return () => window.removeEventListener("blur", stop);
  }, [recording]);
  return <div className="shortcut-editor">
    <div className="shortcut-summary"><strong>{shortcutLabel(value, platform)}</strong>
      <button type="button" className="btn" onClick={() => {
        capture.current = new ShortcutCapture(); setRecording(true); setNotice(""); setPreview(null);
      }}>录入快捷键</button>
    </div>
    <div ref={surface} tabIndex={-1} className={recording ? "shortcut-recorder active" : "shortcut-recorder"}
      aria-label="快捷键录入区域"
      onBlur={() => { if (capture.current) cancel("录入已取消，原快捷键未改变。"); }}
      onKeyDown={e => {
        if (!capture.current) return;
        e.preventDefault(); e.stopPropagation();
        if (e.nativeEvent.isComposing || e.key === "Process") { cancel("请结束输入法组字后重新录入。"); return; }
        const volume = volumeAction(e);
        if (volume) {
          if (!onVolume) { cancel("此配置入口只支持普通快捷键，暂不支持音量键；原配置未改变。"); return; }
          if (capture.current.held.size || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) {
            cancel("请松开其他按键，单独录入音量键。"); return;
          }
          cancel("已录入系统音量动作，请保存后生效。"); onVolume(volume); return;
        }
        try {
          capture.current.down(e.code);
          // 录入开始前已按住的修饰键无法确认左右，要求重新按下。
          if ([[e.ctrlKey, "Control"], [e.altKey, "Alt"], [e.shiftKey, "Shift"], [e.metaKey, "Meta"]].some(([active, prefix]) => active && ![...capture.current!.held].some(code => code.startsWith(prefix as string)))) {
            cancel("请先松开所有修饰键，再重新录入。"); return;
          }
          setPreview({ ...capture.current.chord, keys: [...capture.current.chord.keys] });
        } catch (error) { cancel(String(error instanceof Error ? error.message : error)); }
      }}
      onKeyUp={e => {
        if (!capture.current) return;
        e.preventDefault(); e.stopPropagation();
        const result = capture.current.up(e.code);
        if (result) { cancel("已录入，请保存后生效。"); onChange(result); }
      }}>
      {recording && <><span>{preview ? shortcutLabel(preview, platform) : "请按下组合键，全部松开后完成。"}</span>
        <button type="button" className="btn" onMouseDown={e => e.preventDefault()} onClick={() => cancel("录入已取消，原快捷键未改变。")}>取消录入</button></>}
    </div>
    <fieldset disabled={recording} className="native-fields">
      {["左", "右"].map(side => <div className="shortcut-modifiers" key={side} aria-label={`${side}侧修饰键`}>
        {modifierOptions.filter(m => m.side === side).map(m => <button type="button" className="btn" key={m.bit}
          aria-pressed={Boolean(value.modifiers & m.bit)} onClick={() => edit({ ...value, modifiers: value.modifiers ^ m.bit })}>{modifierLabel(m, platform)}</button>)}
      </div>)}
      <label className="field"><span>普通按键</span><select aria-label="普通按键" value={value.keys[0] ?? 0} onChange={e => {
        const key = Number(e.target.value); edit({ ...value, keys: key ? [key, ...value.keys.slice(1).filter(k => k !== key)] : [] });
      }}><option value={0}>仅修饰键</option>{keyOptions.map(k => <option key={k.usage} value={k.usage}>{k.label}</option>)}</select></label>
      <details className="native-advanced" open={value.keys.length > 1 ? true : undefined}><summary>多个普通按键组合</summary>
        {value.keys.slice(1).map((key, i) => <label className="field" key={i}><span>组合按键 {i + 2}</span><select aria-label={`组合按键 ${i + 2}`} value={key} onChange={e => edit({ ...value, keys: value.keys.flatMap((k, j) => j === i + 1 ? Number(e.target.value) ? [Number(e.target.value)] : [] : [k]) })}>
          <option value={0}>移除</option>{keyOptions.filter(k => k.usage === key || !value.keys.includes(k.usage)).map(k => <option key={k.usage} value={k.usage}>{k.label}</option>)}
        </select></label>)}
        <button type="button" className="btn" disabled={!value.keys.length || value.keys.length >= 6} onClick={() => edit({ ...value, keys: [...value.keys, keyOptions.find(k => !value.keys.includes(k.usage))!.usage] })}>添加组合按键</button>
      </details>
    </fieldset>
    <p className="small muted">{pulse ? "旋钮每转一格，触发一次组合键。" : "按下保持，松开释放；长按的重复效果由目标软件和系统决定。"}</p>
    {onVolume && <p className="small muted">音量无需录入：可在“执行功能 → 系统音量”直接选择。部分系统音量键不会传给录入框。</p>}
    {recording && <p className="small muted">系统保留的快捷键可能无法录入，可用上方选项手动设置。</p>}
    {notice && <p className="small" role="status">{notice}</p>}
  </div>;
}
