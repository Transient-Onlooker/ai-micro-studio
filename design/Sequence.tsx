import { useEffect, useRef, useState } from "react";
import { Icon, Modal } from "../src/components";
import { ShortcutEditor } from "../src/ShortcutEditor";
import { decodeChord, encodeChord, maxMacroSteps, stepLabel, type Steps } from "../src/layers";
import "./sequence.css";

const blank = encodeChord({ modifiers: 0, keys: [] });
const validDelay = (ms: number) => Number.isInteger(ms) && ms >= 1 && ms <= 5000;

type Props = {
  value: Steps;
  platform: string;
  apply: (steps: Steps) => void;
  cancel: () => void;
  inline?: boolean;
};

export function Sequence({ value, platform, apply, cancel, inline=false }: Props) {
  const [steps, setSteps] = useState<Steps>(() => {
    // 从媒体、应用或停用动作切换到快捷键时，原动作不能当成键码。
    const sequence = value.length && value.every(s => typeof s === "number" || /^[\da-f]{14}$/i.test(s));
    return sequence ? [...value] : [blank];
  });
  const [selected, select] = useState(0);
  const [playhead, seek] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = steps[selected];
  const waiting = typeof current === "number";
  const playing = playhead !== null && playhead < steps.length;
  const full = steps.length >= maxMacroSteps;
  const incomplete = steps.findIndex(s => typeof s === "number" ? !validDelay(s) : s === blank);
  const error = incomplete >= 0
    ? "第 " + (incomplete + 1) + " 步" + (typeof steps[incomplete] === "number" ? "需等待 1–5000 毫秒" : "请选择按键")
    : steps.every(s => typeof s === "number") ? "至少需要一个按键" : "";
  const label = (step: Steps[number]) => step === blank ? "选择按键" : stepLabel(step, platform);

  // 只推进列表中的高亮。预演时不派发键盘事件，也不调用桌面接口。
  useEffect(() => {
    if (playhead === null || playhead >= steps.length) return;
    const step = steps[playhead];
    const timer = window.setTimeout(() => seek(playhead + 1), typeof step === "number" ? step : 540);
    return () => window.clearTimeout(timer);
  }, [playhead, steps]);

  const visible = playing ? playhead : selected;
  useEffect(() => {
    const view = list.current;
    const row = view?.children[visible] as HTMLElement | undefined;
    if (!view || !row) return;
    if (row.offsetTop < view.scrollTop) view.scrollTop = row.offsetTop;
    if (row.offsetTop + row.offsetHeight > view.scrollTop + view.clientHeight)
      view.scrollTop = row.offsetTop + row.offsetHeight - view.clientHeight;
  }, [visible, steps.length]);

  function edit(next: Steps, index: number) {
    seek(null);
    setSteps(next);
    select(index);
  }
  const replace = (step: Steps[number]) => edit(steps.map((s,i) => i === selected ? step : s), selected);
  const append = (step: Steps[number]) => edit([...steps, step], steps.length);
  function move(to: number) {
    const next = steps.slice();
    next.splice(selected, 1);
    next.splice(to, 0, current);
    edit(next, to);
  }
  function remove() {
    edit(steps.filter((_,i) => i !== selected), Math.min(selected, steps.length - 2));
  }
  const status = playing ? "预演 " + (playhead + 1) + " / " + steps.length + " · " + label(steps[playhead])
    : playhead === steps.length ? "预演完成，未发送按键"
    : error || "仅预演步骤，不发送按键";

  const actions=<>
      <div className="sq-status">
        <button type="button" className="btn" disabled={!!error} onClick={() => seek(playing ? null : 0)}>
          {playing ? "停止" : "预演"}
        </button>
        <span role="status">{status}</span>
      </div>
      {!inline && <button type="button" className="btn" onClick={cancel}>取消</button>}
      <button type="button" className="btn primary" disabled={!!error || playing} onClick={() => apply(steps)}>应用到草稿</button>
    </>;
  const work=<fieldset className="sq-work" disabled={playing} aria-label="编辑按键步骤">
      <section className="sq-track" aria-label="步骤">
        <div className="sq-row"><strong>执行顺序</strong><span>{steps.length} / {maxMacroSteps}</span></div>
        <div className="sq-list" ref={list}>
          {steps.map((step,i) => <button type="button" key={i}
            aria-pressed={i === selected} data-highlight={i === visible}
            onClick={() => { seek(null); select(i); }}>
            <span>{String(i + 1).padStart(2, "0")}</span>
            <span>{label(step)}</span>
          </button>)}
        </div>
        <div className="sq-append">
          <button type="button" className="btn" disabled={full} onClick={() => append(blank)}><Icon name="plus"/>按键</button>
          <button type="button" className="btn" disabled={full} onClick={() => append(200)}><Icon name="plus"/>等待</button>
        </div>
      </section>
      <section className="sq-details" aria-label="编辑步骤">
        <div className="sq-row">
          <strong>第 {selected + 1} 步</strong>
          {steps.length > 1 && <div className="sq-tools">
            <button type="button" disabled={selected === 0} onClick={() => move(selected - 1)}>上移</button>
            <button type="button" disabled={selected === steps.length - 1} onClick={() => move(selected + 1)}>下移</button>
            <button type="button" onClick={remove}>删除</button>
          </div>}
        </div>
        {waiting ? <div className="sq-delay">
          <label className="field"><span>等待时间（毫秒）</span>
            <input type="number" min={1} max={5000} step={1} value={current || ""} aria-invalid={!validDelay(current)}
              onChange={e => replace(Number(e.target.value))} />
          </label>
          <div className="sq-tools" aria-label="常用等待时间" role="group">
            {[100, 200, 500, 1000].map(ms => <button type="button" key={ms} aria-pressed={current === ms}
              onClick={() => replace(ms)}>{ms} ms</button>)}
          </div>
        </div> : <div onKeyDownCapture={e => {
          if (e.key === "Escape" && e.target instanceof HTMLElement && e.target.matches(".shortcut-recorder.active")) {
            e.preventDefault();
            e.stopPropagation();
            e.target.blur();
            e.currentTarget.querySelector<HTMLButtonElement>(".shortcut-summary button")?.focus();
          }
        }}>
          <ShortcutEditor key={selected} value={decodeChord(current)} platform={platform} onChange={s => replace(encodeChord(s))}/>
        </div>}
      </section>
    </fieldset>;
  if(inline) return <div className="studio-sequence combo-sequence">{work}<div className="combo-apply">{actions}</div></div>;
  return <Modal title="快捷键与按键宏" className="l-dialog studio-sequence" onClose={cancel} actions={actions}>{work}</Modal>;
}
