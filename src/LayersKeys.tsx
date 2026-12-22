import { useState } from "react";
import { positions, controlNames, type Config } from "./model";
import { actionLabel } from "./layerLabels";
import { Modal, Icon } from "./components";
import { ShortcutEditor } from "./ShortcutEditor";
import { saveHostAction } from "./layerBridge";
import {
  agentLabel, controlLabel, encodeChord, decodeChord, media, systemOptions, stepLabel,
  bytes, maxMacroSteps, type Layer, type Steps,
} from "./layers";

const hostNames = { prompt: "输入提示词", app: "启动应用", url: "打开网址", command: "执行命令" };
type HostKind = keyof typeof hostNames;
export type HostAction = { id: string; kind: string; value: string };
const hostName = (kind: string) => hostNames[kind as HostKind] ?? "本机动作";
const hostHints = {
  prompt: "仅填入单行提示词，不发送。请勿输入回车、Tab 等控制符。",
  app: "输入这台电脑上的 .exe 文件完整路径。",
  url: "填写以 https:// 或 http:// 开头的网址。",
  command: "请输入单行命令。按键触发时需再次确认，确认前不会执行。",
};
// 使用 1U 键帽最终生产稿，切层和改键只更新提示及设置面板。
export const keyPrints: Record<string, string> = {
  K07: "lightning", K08: "check", K09: "cross", K10: "expand",
  K11: "microphone", K12: "edit", K13: "assistant",
};
const pressIds: Record<string, string[]> = {
  ENC: ["ENC_CW", "ENC_CCW", "ENC_PRESS"],
  JOY: ["JOY_UP", "JOY_DOWN", "JOY_LEFT", "JOY_RIGHT"],
};
const pressNames: Record<string, string> = {
  ENC_CW: "顺时针", ENC_CCW: "逆时针", ENC_PRESS: "按下",
  JOY_UP: "上", JOY_DOWN: "下", JOY_LEFT: "左", JOY_RIGHT: "右",
};
const topRow = (key: string) => /^K0[1-6]$/.test(key);
const isSession = (layer: Layer, key: string) => layer.sessions && topRow(key);
function hasDefault(layer: Layer, id: string) {
  return !!layer.agent && !id.includes(":") && !topRow(id);
}
const hostId = (action: Steps | undefined) =>
  typeof action?.[0] === "string" && action[0].startsWith("host:") ? action[0].slice(5) : "";
const initialChord = encodeChord({ modifiers: 0, keys: [] });
const move = <T,>(items: T[], from: number, to: number) => {
  const list = [...items];
  list.splice(to, 0, ...list.splice(from, 1));
  return list;
};

function summary(layer: Layer, id: string, config: Config, hosts: HostAction[]) {
  const steps = layer.keys[id];
  if (hostId(steps)) {
    const ref = hosts.find(h => hostId(steps) === h.id);
    return ref ? hostName(ref.kind) : "待配置";
  }
  return actionLabel(layer, id, config);
}

export function LayerKeyboard({ layer, control, onControl, config, hosts }: {
  layer: Layer; control: string; onControl: (id: string) => void; hosts: HostAction[]; config: Config;
}) {
  return <div className="l-keyboard" role="group" aria-label="预览并选择键位">
    <div className="l-hitgrid">
      {positions.map(id => {
        const session = isSession(layer, id);
        const print = keyPrints[id];
        const desc = session ? "会话 " + Number(id.slice(1))
          : id === "TOUCH" ? "双击切层，三击回到第一层" : summary(layer, pressIds[id]?.[0] ?? id, config, hosts);
        const text = (controlNames[id] ?? id) + " · " + desc;
        return <button key={id} title={text} aria-label={text} aria-pressed={control === id}
          data-key-mode={session ? "session" : undefined} data-key={id}
          className={control === id ? "key-hit selected" : "key-hit"}
          onClick={() => onControl(id)}>
          {print && <img src={`/keycaps/${print}.svg`} alt="" draggable={false} />}
          {id === "TOUCH" && <span className="l-leds" aria-hidden="true" />}
        </button>;
      })}
    </div>
  </div>;
}

export function KeyDetails({ layer, hosts, platform }: { layer: Layer; hosts: HostAction[]; platform: string }) {
  const keys = Object.entries(layer.keys);
  return <div className="l-key-details">
    <div className="l-tiny">{layer.sessions ? "K01–K06 会话整组" : "K01–K06 功能整组"} · {keys.length} 项自定义
      {layer.agent && " · 下排、摇杆和旋钮未改键时" + (layer.agent === "codex-desktop" ? "跟随 Codex Micro 插件设置" : "沿用应用设置")}
      {!layer.sessions && " · 上排未分配的键停用"}</div>
    {keys.map(([id, steps]) => {
      const ref = hostId(steps), host = hosts.find(h => h.id === ref);
      return <div className="l-step-row" key={id}>
        <b>{controlLabel(id)}{isSession(layer, id.split(":")[0]) && "（暂存）"}</b>
        <span>{ref ? host ? hostName(host.kind) + " · 本机 " + ref.slice(0,8) : "需在本机重新配置"
          : steps.map(s => stepLabel(s, platform)).join(" → ")}</span>
      </div>;
    })}
  </div>;
}

function KeySequence({ value, platform, apply, cancel }: {
  value: Steps; platform: string; apply: (s: Steps) => void; cancel: () => void;
}) {
  const [steps, update] = useState(value);
  const [selected, select] = useState(0);
  const current = steps[selected];
  const set = (next: string | number) => update(steps.map((v,i) => i === selected ? next : v));
  const add = (next: number | string) => { update([...steps, next]); select(steps.length); };
  const invalid = steps.findIndex(s => typeof s === "string" ? s === initialChord : !Number.isInteger(s) || s < 1 || s > 5000);
  const error = invalid >= 0 ? "请补全第 " + (invalid + 1) + " 步。" :
    steps.every(s => typeof s === "number") ? "请添加至少一个按键。" : "";
  return <Modal title="快捷键与按键宏" className="l-dialog l-sequence" onClose={cancel} actions={<>
    <span className="l-note" role="status">{error || (steps.length > 1 ? "依次执行 " + steps.length + " 步" : "执行一次组合键")}</span>
    <button className="btn" onClick={cancel}>取消</button>
    <button className="btn primary" disabled={!!error} onClick={() => apply(steps)}>应用到草稿</button>
  </>}>
    <div className="l-seq-grid">
      <section aria-label="宏步骤">
        <div className="l-line"><strong>步骤</strong><span>{steps.length} / {maxMacroSteps}</span></div>
        <div className="l-seq-steps">
          {steps.map((step, i) => <button key={i} aria-pressed={i === selected} onClick={() => select(i)}>
            <span>{i + 1}</span>{step === initialChord ? "选择按键" : stepLabel(step, platform)}
          </button>)}
        </div>
        <div className="l-tools">
          <button className="btn" disabled={steps.length >= maxMacroSteps} onClick={() => add(initialChord)}>＋ 按键</button>
          <button className="btn" disabled={steps.length >= maxMacroSteps} onClick={() => add(100)}>＋ 延时</button>
        </div>
      </section>
      <section>
        <div className="l-line">
          <strong>第 {selected + 1} 步</strong>
          <div className="l-tools">
            {[-1, 1].map(dir => <button key={dir} className="btn" disabled={!steps[selected + dir]} onClick={() => {
              update(move(steps, selected, selected + dir)); select(selected + dir);
            }}>{dir === 1 ? "下移" : "上移"}</button>)}
            <button className="btn" disabled={steps.length < 2} onClick={() => {
              update(steps.filter((_, i) => i !== selected)); select(Math.max(0, selected - 1));
            }}>删除</button>
          </div>
        </div>
        {typeof current === "number" ?
          <label className="field"><span>等待时间（1–5000 毫秒）</span>
            <input type="number" min={1} max={5000} value={current || ""} onChange={e => set(Number(e.target.value))}/>
          </label>
          : <ShortcutEditor key={selected} platform={platform} value={decodeChord(current)} onChange={s => set(encodeChord(s))}/>}
      </section>
    </div>
  </Modal>;
}

function LocalAction({ hosts, current, cancel, apply }: {
  hosts: HostAction[]; current: string; cancel: () => void; apply: (host: HostAction) => void;
}) {
  const [id, select] = useState(hosts.some(h => h.id === current) ? current : "");
  const [kind, setKind] = useState<HostKind>("prompt");
  const [value, setValue] = useState("");
  const [busy, saving] = useState(false);
  const [error, fail] = useState("");
  const existing = hosts.find(h => h.id === id);
  const hasControl = /[\u0000-\u001f\u007f-\u009f]/.test(value);
  const save = async () => {
    if (existing) { apply(existing); return; }
    saving(true);
    try { apply({ id: await saveHostAction(kind, value), kind, value }); }
    catch (e) { fail(String(e)); saving(false); }
  };
  return <Modal className="l-dialog" title="电脑端动作" onClose={() => { if (!busy) cancel(); }} actions={<>
    <button className="btn" disabled={busy} onClick={cancel}>取消</button>
    <button className="btn primary" disabled={busy || (!id && (!value.trim() || bytes(value) > 2048 || hasControl))} onClick={() => void save()}>
      {id ? "使用此动作" : "在本机保存并引用"}
    </button>
  </>}>
    <p>具体内容只存放在这台电脑。键盘布局及导出文件仅保留动作编号。</p>
    <label className="field"><span>选择本机动作</span>
      <select value={id} disabled={busy} onChange={e => select(e.target.value)}>
        <option value="">新建动作</option>
        {hosts.map(h => <option value={h.id} key={h.id}>{hostName(h.kind)} · {h.id.slice(0,8)}</option>)}
      </select>
    </label>
    {existing ? <div className="l-local-preview">{existing.value}</div> : <>
      <label className="field"><span>动作</span>
        <select disabled={busy} value={kind} onChange={e => {
          setKind(e.target.value as HostKind); setValue(""); fail("");
        }}>{Object.entries(hostNames).map(([k, label]) => <option value={k} key={k}>{label}</option>)}</select>
      </label>
      <label className="field"><span>{hostHints[kind]}</span>
        <textarea autoComplete="off" spellCheck={false} disabled={busy} rows={4} value={value} onChange={e => setValue(e.target.value)}/>
        <small>{bytes(value)} / 2048 字节</small>
        {hasControl && <div className="native-error" role="alert">请移除换行、Tab 或其他控制符。</div>}
      </label>
    </>}
    {error && <div className="native-error" role="alert">{error}</div>}
  </Modal>;
}

export function LayerKeys({ layer, control, hosts, platform, config, change, addHost, onAgent }: {
  config: Config;
  layer: Layer; control: string; hosts: HostAction[]; platform: string;
  change: (layer: Layer) => void; addHost: (host: HostAction) => void; onAgent?: () => void;
}) {
  const [tab, setTab] = useState(0);
  const [modal, show] = useState<"sequence" | "local" | null>(null);
  if (control === "TOUCH") return <div className="l-hints">

    <div><strong>双击</strong>下一启用层</div><div><strong>三击</strong>直接回到第 1 层</div>
    <div><strong>长按约 3 秒</strong>蓝牙通道设置</div>
    <p>正常使用时单击不会切换布局。深睡时轻触唤醒，松手后再双击或三击。</p>
  </div>;
  if (isSession(layer, control)) return <div className="l-hints">
    <p>打开 {layer.agent?agentLabel(layer.agent):"外部客户端"} 的第 {Number(control.slice(1))} 个会话。要单独改键，请选「功能」。</p>
    {onAgent && <button className="btn" onClick={onAgent}>应用设置 <Icon name="arrow" /></button>}
  </div>;
  const key = control.startsWith("K");
  const ids = pressIds[control] ?? [control, control + ":double", control + ":hold"];
  const id = ids[tab];
  const steps = layer.keys[id];
  const ref = hostId(steps), local = hosts.find(h => h.id === ref);
  function update(next?: Steps) {
    const keys = { ...layer.keys };
    if (next) keys[id] = next;
    else delete keys[id];
    change({ ...layer, keys });
    show(null);
  }
  const singleAgent = hasDefault(layer, id);
  const inherited = singleAgent ? summary({ ...layer, keys: {} }, id, config, hosts) : "";
  const macro = steps && !ref && steps[0] !== "off" && !Object.hasOwn(media, steps[0]);
  const selected = ref ? "host" : macro ? "macro" : steps?.[0] ?? "default";
  return <div className="l-keys">
    <div className="gesture-tabs" role="group" aria-label={key ? "触发方式" : "方向"}>
      {ids.map((k,i) => <button key={k} aria-pressed={tab === i} onClick={() => setTab(i)}>
        {pressNames[k] ?? ["单击", "双击", "长按"][i]}{key && layer.keys[k] && layer.keys[k][0] !== "off" && <i/>}
      </button>)}
    </div>
    <label className="field"><span>执行动作</span>
      <select value={selected} onChange={e => {
        const item = e.target.value;
        if (item === "macro" || item === "host") show(item === "macro" ? "sequence" : "local");
        else update(item === "default" ? undefined : [item]);
      }}>
        <option value="default">{singleAgent ? inherited + "（默认）" : "未分配"}</option>
        <option value="macro">通用快捷键 / 按键宏</option>
        {systemOptions(platform).map(([k,name]) => <option key={k} value={k}>{name}</option>)}
        <option value="host">电脑端动作</option>
        {(singleAgent || selected === "off") && <option value="off">停用此动作</option>}
      </select>
    </label>
    {macro ? <div className="l-assignment">
      <p>{steps.map(s => stepLabel(s, platform)).join(" → ")}</p>
      <button className="btn" onClick={() => show("sequence")}>编辑按键和步骤</button>
    </div> : ref ? <div className="l-assignment">
      <p>{local ? hostName(local.kind) + " · " + ref.slice(0,8) : "本机未配置，按键不会执行。"}</p>
      <button className="btn" onClick={() => show("local")}>查看或更换动作</button>
    </div> : null}
    {!steps && singleAgent ? <>
      {onAgent && <button className="btn" onClick={onAgent}>应用设置 <Icon name="arrow" /></button>}
    </> : steps && steps[0] !== "off" && <p className="l-note">{ref ? "依赖本机 Studio。换电脑后需重新配置。" : "保存到键盘后，即使退出 Studio 也能在前台应用中使用。"}</p>}
    {key && layer.keys[control + ":double"] && layer.keys[control + ":double"][0] !== "off"
      ? <p className="l-note">已启用双击，单击会稍有延迟。</p>
      : control === "K11" && !layer.keys.K11 && layer.agent && <p className="l-note">按住说话时建议只保留默认动作。</p>}
    {modal === "sequence" && <KeySequence value={macro ? steps : [initialChord]} platform={platform}
      apply={update} cancel={() => show(null)}/>}
    {modal === "local" && <LocalAction current={ref} hosts={hosts} cancel={() => show(null)}
      apply={host => { addHost(host); update(["host:" + host.id]); }}/>}
  </div>;
}
