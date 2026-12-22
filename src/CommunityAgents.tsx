import { useEffect, useRef, useState } from "react";
import { desktop } from "./bridge";
import { Icon, Modal } from "./components";
import {
  actionNames, actionsFor, communityId, openClaw, pairingInfo, permissions, readManifest,
  type Capability, type CommunityEntry, type CommunitySettings, type Manifest, type Permission,
  type useCommunity,
} from "./community";
import type { CommunityId } from "./model";

type Props = {
  community: ReturnType<typeof useCommunity>;
  active: string | null;
  busy: boolean;
  panel: string | null;
  setPanel: (name: string | null) => void;
  saveError: string;
  layered?: boolean;
  onActivate?: (id: CommunityId | null) => Promise<boolean>;
};

function pluginStatus(entry: CommunityEntry, enabled: boolean) {
  if (!desktop) return "浏览器预览";
  if(!enabled)return "未启用";
  if(entry.live)return "已连接";
  return entry.studio?.runtime==="native"?"等待应用状态":"等待插件连接";
}

export function CommunityAgents(props: Props) {
  const { community, active, busy, panel, setPanel, onActivate } = props;
  const editing = community.entries.find(entry => panel === "community:config:" + entry.manifest.id);
  const configure = (id: string) => setPanel("community:config:" + id);
  return <>
    {community.entries.map(entry => {
      const { id, name } = entry.manifest;
      const enabled = active === communityId(id);
      return <div className={`agent-row community-row${enabled ? " active" : ""}`} key={id}>
        <div className="agent-avatar" aria-hidden="true" style={entry.studio?.symbol?{fontSize:13}:undefined}>{entry.studio?.symbol || [...name][0].toUpperCase()}</div>
        <div className="community-label">
          <div className="agent-name" title={name}>{name}</div>
          <div className="agent-caption">{entry.studio?.runtime==="native"?"随附适配器":entry.studio?"外部适配器":"手动导入"} · {pluginStatus(entry, enabled)}</div>
        </div>
        {props.layered ? <span/> : <button className="switch" role="switch" aria-label={`启用 ${name}`} aria-checked={enabled}
          disabled={busy} onClick={() => void onActivate?.(enabled ? null : communityId(id))} />}
        <button className="configure" aria-label={`配置 ${name}`} disabled={busy} onClick={() => configure(id)}>
          配置 <Icon name="arrow" />
        </button>
      </div>;
    })}
    {community.error && <div className="community-retry" role="alert">
      <span>{community.error}</span>
      <button className="btn" onClick={() => void community.refresh()}>重试</button>
    </div>}
    {panel === "community:add" && <AddAgent community={community} onClose={() => setPanel(null)} onAdded={configure} />}
    {editing && <ManageAgent {...props} entry={editing} key={editing.manifest.id} />}
  </>;
}

function PreviewNotice() {
  return desktop ? null : <p className="community-note">仅预览界面，刷新后不保留配置。配对和设备操作请使用桌面上位机。</p>;
}

function manifestPreview(source: string) {
  if (!source.trim()) return {};
  try { return { manifest: readManifest(source) }; }
  catch (error) { return { error: (error as Error).message }; }
}

export function AddAgent({ community, onAdded, onClose, selecting }: {
  community: Props["community"]; selecting?: boolean; onAdded: (id: string) => void; onClose: () => void;
}) {
  const hasOpenClaw=community.entries.some(e=>e.manifest.id===openClaw.id && e.studio);
  const [custom, setCustom] = useState(hasOpenClaw);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const preview = custom ? manifestPreview(source) : { manifest: openClaw };
  const manifest = preview.manifest;
  const exists = community.entries.some(entry => entry.manifest.id === manifest?.id);
  async function importFile(input: File) {
    setError(""); setSource(""); setBusy(true);
    try {
      if (input.size > 16384) setError("描述文件不能超过 16 KB");
      else setSource(await input.text());
    } catch { setError("无法读取描述文件，请粘贴文件内容"); }
    finally { setBusy(false); }
  }
  async function add() {
    if (!manifest || busy) return;
    setBusy(true); setError("");
    try {
      if (!exists) await community.register(manifest);
      onAdded(manifest.id);
    } catch (e) { setError(String(e)); setBusy(false); }
  }
  return <Modal title="添加 Agent" className="community-dialog" onClose={() => !busy && onClose()} actions={<>
    <button className="btn" disabled={busy} onClick={onClose}>取消</button>
    <button className="btn primary" disabled={!manifest || busy} onClick={() => void add()}>
      {exists ? selecting ? "选择这个 Agent" : "查看已有配置" : "确认添加"}
    </button>
  </>}>
    <div className="community-content">
      <PreviewNotice />
      {!hasOpenClaw && <div className="community-tabs" role="group" aria-label="添加方式">
        {["OpenClaw 示例", "导入描述文件"].map((label, index) =>
          <button key={label} aria-pressed={custom === !!index} disabled={busy}
            onClick={() => { setCustom(!!index); setError(""); }}>{label}</button>)}
      </div>}
      {custom ? <>
        <div className="community-line">
          <label htmlFor="manifest-input">选择或粘贴 manifest.json</label>
          <input hidden ref={file} type="file" accept=".json,application/json" onChange={e => {
            const input = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (input) void importFile(input);
          }} />
          <button className="btn" disabled={busy} onClick={() => file.current?.click()}>选择文件</button>
        </div>
        <textarea id="manifest-input" rows={4} value={source} disabled={busy} spellCheck={false}
          placeholder="粘贴插件作者提供的 JSON 内容" onChange={e => { setSource(e.target.value); setError(""); }} />
      </> : <p>添加 OpenClaw 的六键会话配置。请另行运行适配器，连接后才能同步状态。会话切换还需插件支持前台导航。</p>}
      {manifest && <div className="community-preview">
        <strong>{manifest.name}</strong>
        <p>{manifest.id} · v{manifest.version} · {manifest.author}</p>
        <p>声明能力　{(Object.keys(actionNames) as Capability[]).filter(key => manifest.capabilities[key])
          .map(key => actionNames[key]).join("、")}</p>
      </div>}
      {exists ? <p>这个 ID 已添加，现有配置不会被覆盖。</p> :
        <p>添加后默认停用，不会安装或执行插件。涉及消息发送或审批的动作需单独授权。</p>}
      {(error || preview.error) && <p className="integration-error" role="alert">{error || preview.error}</p>}
    </div>
  </Modal>;
}

function Pairing({ id }: { id: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => setText(""), 60000);
    return () => clearTimeout(timer);
  }, [text]);
  async function reveal() {
    setBusy(true); setCopied(false); setError("");
    try { setText(await pairingInfo(id)); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setError(""); }
    catch { input.current?.select(); setError("无法访问剪贴板，已选中配对信息，请手动复制"); }
  }
  return <div className="community-pairing">
    <div className="community-line">
      <strong>本机配对</strong>
      {text ? <div className="flex gap">
        <button className="btn" onClick={() => { setText(""); setError(""); }}>隐藏</button>
        <button className="btn" onClick={() => void copy()}>{copied ? "已复制" : "复制配对信息"}</button>
      </div> : <button className="btn" disabled={busy} onClick={() => void reveal()}>显示配对信息</button>}
    </div>
    <p>配对信息含本机密钥，仅交给可信的本机适配器。请勿截图、发到群聊或提交到代码仓库。</p>
    {text && <>
      <textarea ref={input} rows={3} readOnly value={text} spellCheck={false} aria-label="配对信息 JSON" />
      <p>60 秒后自动隐藏。移除这个 Agent 会使原密钥失效。</p>
    </>}
    {error && <p role="alert" className="integration-error">{error}</p>}
  </div>;
}

const states = ["空位", "空闲", "运行中", "待批准", "完成未读", "出错", "待输入"];

function Sessions({ entry, enabled }: { entry: CommunityEntry; enabled: boolean }) {
  return <div className="community-sessions" role="group" aria-label="六键会话状态">
    {Array.from({ length: 6 }, (_, i) => {
      const slot = enabled && entry.live ? entry.slots[i] : null;
      const current = !!slot && slot.id === entry.selected;
      return <div key={i} aria-current={current} data-state={slot?.code ?? 0}>
        <div><b>K0{i + 1}</b><i aria-hidden="true" />{states[slot?.code ?? 0]}</div>
        <span title={slot ? [slot.title, slot.project].filter(Boolean).join(" · ") : undefined}>
          {slot ? slot.title || slot.project || "未命名会话" : "—"}
        </span>
      </div>;
    })}
  </div>;
}

const controls = [
  ["K07", "K08", "K09", "K10", "K11", "K12", "K13"],
  ["ENC_CW", "ENC_CCW", "ENC_PRESS", "JOY_UP", "JOY_DOWN", "JOY_LEFT", "JOY_RIGHT"],
];
const names: Record<string, string> = {
  ENC_CW: "旋钮顺时针", ENC_CCW: "旋钮逆时针", ENC_PRESS: "旋钮按下",
  JOY_UP: "摇杆向上", JOY_DOWN: "摇杆向下", JOY_LEFT: "摇杆向左", JOY_RIGHT: "摇杆向右",
};

function Bindings({ manifest, draft, change }: {
  manifest: Manifest; draft: CommunitySettings; change: (next: CommunitySettings) => void;
}) {
  const hasActions = controls.flat().some(control => actionsFor(manifest, control).length);
  if (!hasActions) return <p className="community-note">这个插件只声明了会话功能。K01–K06 对应六个会话，其他按键暂无可分配的动作。</p>;
  return <>
    <p>K01–K06 用于会话。带“需授权”的动作请先在权限页开启，再选择按键并保存。</p>
    <div className="community-bindings">
      {controls.map(group => <div key={group[0]}>{group.map(control => {
        const choices = actionsFor(manifest, control);
        return <label key={control}>
          {names[control] ?? control}
          <select disabled={!choices.length} value={draft.bindings[control] ?? ""} onChange={event => {
            const bindings = { ...draft.bindings };
            if (event.target.value) bindings[control] = event.target.value;
            else delete bindings[control];
            change({ ...draft, bindings });
          }}>
            <option value="">未分配</option>
            {choices.map(action => {
              const denied = action in permissions && !draft.grants.includes(action);
              return <option value={action} key={action} disabled={denied}>
                {actionNames[action]}{denied ? " · 需授权" : ""}
              </option>;
            })}
          </select>
        </label>;
      })}</div>)}
    </div>
  </>;
}

function Grants({ manifest, draft, change }: {
  manifest: Manifest; draft: CommunitySettings; change: (next: CommunitySettings) => void;
}) {
  const requested = (Object.keys(permissions) as Permission[]).filter(key => manifest.capabilities[key]);
  if (!requested.length) return <p className="community-note">这个插件未申请额外权限。</p>;
  return <>
    <p>仅允许你信任的操作。撤销后将清除对应的按键分配，保存后生效。</p>
    <div className="community-grants">{requested.map(action => <label className="community-grant" key={action}>
      <span><b>{actionNames[action]}</b><small>{permissions[action]}</small></span>
      <input type="checkbox" aria-label={`允许${actionNames[action]}`} checked={draft.grants.includes(action)}
        onChange={event => {
          const enabled = event.target.checked;
          change({
            grants: enabled ? [...draft.grants, action] : draft.grants.filter(item => item !== action),
            bindings: enabled ? draft.bindings :
              Object.fromEntries(Object.entries(draft.bindings).filter(([, value]) => value !== action)),
          });
        }} />
    </label>)}</div>
  </>;
}

function ManageAgent({ community, layered, active, busy, setPanel, entry, onActivate, saveError }: Props & { entry: CommunityEntry }) {
  const { manifest } = entry;
  const native=entry.studio?.runtime==="native";
  const enabled = active === communityId(manifest.id);
  const [tab, setTab] = useState(0);
  const [draft, setDraft] = useState<CommunitySettings & { revision: number } | null>(null);
  const [confirm, setConfirm] = useState<"remove" | "discard" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const locked = pending || busy;
  const close = () => {
    if (locked) return;
    if (confirm) setConfirm(null);
    else if (draft) setConfirm("discard");
    else setPanel(null);
  };
  const change = (settings: CommunitySettings) => {
    setError("");
    setDraft({ options:draft?.options??entry.options, ...settings, revision: draft?.revision ?? entry.revision });
  };
  async function submit() {
    if (locked) return;
    setError(""); setPending(true);
    try {
      if (confirm === "remove") await community.remove(manifest.id);
      else if (!confirm && draft) await community.configure(manifest.id, draft.revision,
        { bindings: draft.bindings, grants: draft.grants, options:draft.options });
      setPanel(null);
    } catch (e) { setError(String(e)); setPending(false); }
  }
  const label = confirm === "remove" ? "确认移除" : confirm ? "放弃修改" : draft ? "保存" : "完成";
  return <Modal title={manifest.name} className="community-dialog" onClose={close} actions={<>
    {!confirm && tab === 0 && entry.revision>0 && <button className="btn community-remove" disabled={enabled || locked || !!draft}
      title={enabled ? "请先切换到其他 Agent" : undefined} onClick={() => setConfirm("remove")}>{entry.studio?"重置本机设置":"移除 Agent"}</button>}
    {(confirm || draft) && <button className="btn" disabled={locked} onClick={close}>{confirm ? "返回" : "取消"}</button>}
    <button className={confirm ? "btn community-danger" : "btn primary"} disabled={locked} onClick={() => void submit()}>{label}</button>
  </>}>
    <div className="community-content" key={confirm ?? tab}>
      {confirm ? <p>{confirm === "remove"
        ? (entry.studio?"将恢复本机默认设置并清除配对与授权。插件仍可在添加层中选择。":"移除后会清除这个 Agent 的配对信息、按键和权限。不会卸载外部插件。")
        : "按键和权限的修改还没有保存，确定放弃吗？"}</p> : <>
        <PreviewNotice />
        <div className="community-tabs" role="group" aria-label="社区插件设置">
          {["接入与会话", "按键动作", "权限"].map((name, i) =>
            <button key={name} disabled={locked} aria-pressed={i === tab} onClick={() => setTab(i)}>{name}</button>)}
        </div>
        <fieldset disabled={locked}>
          {tab === 0 && <>
            <div className="community-line">
              <div>
                <strong className={enabled && entry.live ? "community-live" : ""}>{pluginStatus(entry, enabled)}</strong>
                <p>{manifest.id} · v{manifest.version} · {manifest.author}</p>
              </div>
              {!layered && <button className="switch" role="switch" aria-label={`启用 ${manifest.name}`} aria-checked={enabled}
                onClick={() => void onActivate?.(enabled ? null : communityId(manifest.id))} />}
            </div>
            {entry.studio?.setup && <p className="community-note">{entry.studio.setup}</p>}
            {native && <p>适配器随 Studio 编译，切入此层时运行，切离时停止。无需配对。</p>}
            {Object.entries(entry.studio?.options??{}).map(([key,option])=>
              <label key={key} className="community-line">{option.label}
                <select value={(draft??entry).options?.[key]??option.values[0]} onChange={e=>change({
                  bindings:(draft??entry).bindings,grants:(draft??entry).grants,
                  options:{...(draft??entry).options,[key]:e.target.value},
                })}>{option.values.map(v=><option key={v} value={v}>{v}</option>)}</select>
              </label>)}
            {!native && !enabled && !entry.studio?.setup && <p>{layered ? "在键盘中添加并保存该层，切换到这一层后可查看配对信息。" : "打开开关后将切换当前 Agent，再把配对信息交给本机插件。"}</p>}
            {!native && enabled && desktop && <Pairing id={manifest.id} />}
            {entry.notice && <p role="status" className="community-note">{entry.notice}</p>}
            <Sessions entry={entry} enabled={enabled} />
            <p>{manifest.capabilities.openSession
              ? "插件可以接收 K01–K06 的切换请求，需在目标客户端前台确认选中。"
              : "此插件只展示会话，未声明按键切换能力。"}</p>
          </>}
          {tab === 1 && <Bindings manifest={manifest} draft={draft ?? entry} change={change} />}
          {tab === 2 && <Grants manifest={manifest} draft={draft ?? entry} change={change} />}
        </fieldset>
      </>}
    </div>
    {(error || saveError || community.error) && <p className="integration-error" role="alert">{error || saveError || community.error}</p>}
  </Modal>;
}
