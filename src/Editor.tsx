import { useEffect, useState, useRef } from "react";
import {
  agents,
  controlNames,
  emptyBinding,
  gestures,
  type AgentId,
  type Config,
} from "./model";
import { Icon, Keyboard, Modal } from "./components";
import { editorGroups, editorPresets, presetForBinding } from "./presets";
import { ShortcutEditor } from "./ShortcutEditor";
import { fromBinding, toBinding, shortcutLabel } from "./shortcuts";
import { NativeEditor } from "./NativeEditor";
import { FunctionPicker } from "./FunctionPicker";
import { ClaudeSlotEditor, useClaudeSlots } from "./ClaudeSlotEditor";
import { volumeBinding, volumeLabel } from "./volume";
export function Editor({
  config,
  agent,
  onSave,
  onBack,
  onIntegration,
  platform,
  busy,
  ready,
  layeredSessions,
  recentSessionsOnly,
  keyboard: Board = Keyboard,
}: {
  config: Config;
  agent: AgentId;
  onSave: (c: Config) => Promise<boolean>;
  onBack: () => void;
  onIntegration: () => void;
  platform: string;
  busy: boolean;
  ready: boolean;
  layeredSessions?: boolean;
  recentSessionsOnly?: boolean;
  keyboard?: typeof Keyboard;
}) {
  const [selected, setSelected] = useState("ENC"),
    [gesture, setGesture] = useState("cw");
  const slot = `${agent}:${selected}:${gesture}`;
  const saved = config.bindings[slot] ?? emptyBinding();
  const savedJson = JSON.stringify(saved);
  const presets = editorPresets(agent, platform, gesture);
  const [functionChoice, setFunctionChoice] = useState(() => presetForBinding(saved, presets));
  const [draft, setDraft] = useState(saved),
    [pending, setPending] = useState<null | (() => void)>(null);
  const [actionNotice, setActionNotice] = useState("");
  const sessionAgent=agent==="claude-desktop" || agent==="workbuddy" || agent==="deepseek" || agent==="cursor";
  const claude=useClaudeSlots(sessionAgent,agent);
  const [sessionDirty,setSessionDirty]=useState(false);
  const [sessionSettingsFor,setSessionSettingsFor]=useState<string|null>(null);
  const sessionSave=useRef<()=>Promise<boolean>>(async()=>false);
  const sessionIndex=sessionAgent && layeredSessions !== false && claude.snapshot?.enabled && /^K0[1-6]$/.test(selected)?Number(selected.slice(1))-1:-1;
  const valid = draft.action !== "shortcut" || draft.modifiers.length > 0 || Boolean(draft.key);
  const dirty = sessionDirty || (sessionIndex<0 && JSON.stringify(saved) !== JSON.stringify(draft));
  useEffect(() => {
    setActionNotice("");
    setDraft(JSON.parse(savedJson));
    setFunctionChoice(presetForBinding(JSON.parse(savedJson), editorPresets(agent, platform, gesture)));
  }, [slot, savedJson, agent, platform, gesture]);
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);
  const guard = (fn: () => void) => (dirty ? setPending(() => fn) : fn());
  const save = () => {
    if(sessionIndex>=0)return sessionSave.current();
    if (!valid) return Promise.resolve(false);
    const bindings = { ...config.bindings };
    if (draft.action === "none" && !draft.name) delete bindings[slot];
    else bindings[slot] = draft;
    return onSave({ ...config, bindings });
  };
  const a = agents.find((a) => a.id === agent)!;
  const tabs = gestures[selected] ?? [["press", "按下"]];
  if (agent === "codex-desktop") return <NativeEditor config={config} onBack={onBack} platform={platform} ready={ready} />;
  return (
    <section id="config" className={`page${sessionAgent?" claude-session-config":""}`} aria-label="Agent 配置">
      <div className="config-heading">
        <button
          className="back"
          aria-label="返回首页"
          onClick={() => guard(onBack)}
        >
          <Icon name="back" />
        </button>
        <div>
          <h1>{a.name} 配置</h1>
          <p>
            {config.activeAgentId === agent
              ? ready
                ? "已启用"
                : "已启用 · 等待连接"
              : layeredSessions === undefined ? "未启用" : "本机设置 · 当前未控制此应用"}
          </p>
        </div>
        <span className="spacer" />
        <button className="btn subtle" onClick={()=>guard(onIntegration)}>
          <Icon name="settings" />
          {agent==="deepseek" ? "检查并安装接入插件" : "接入设置"}
        </button>
      </div>
      <div className="config-workspace">
        <Board
          config={config}
          agent={agent}
          selected={selected}
          sessions={sessionAgent && layeredSessions !== false?claude.snapshot:null}
          onSelect={(id) =>
            guard(() => {
              setSessionSettingsFor(null);
              setSelected(id);
              setGesture((gestures[id] ?? [["press", "按下"]])[0][0]);
            })
          }
        />
        <div className="editor">
          <div className={sessionAgent?"key-editor-heading":undefined}>
            <h2>{controlNames[selected] ?? selected}</h2>
            {sessionAgent && layeredSessions === undefined && /^K0[1-6]$/.test(selected) && <select aria-label="六个 Agent 键模式" title="K01–K06 统一切换模式" value={claude.snapshot?.enabled!==false?"sessions":"shortcuts"} disabled={!claude.snapshot || claude.busy}
              onChange={e=>{const enabled=e.target.value==="sessions";guard(()=>{void claude.changeSettings({enabled});});}}>
              <option value="sessions">会话模式</option><option value="shortcuts">功能模式</option>
            </select>}
          </div>
          {sessionAgent && (claude.error || claude.snapshot?.error) && <p className="integration-error" role="alert">{claude.error || claude.snapshot?.error}</p>}
          {sessionIndex>=0 && claude.snapshot ? recentSessionsOnly ? <>
            <div className="shortcut-box"><strong>{claude.snapshot.slots[sessionIndex]?.session?.title ?? "暂无对话"}</strong></div>
            <p className="panel-note">按最近更新自动排列，K01 对应最新对话。仅查看不会改变顺序。</p>
          </> : sessionSettingsFor===selected ? <>
            <button className="btn subtle" disabled={claude.busy} onClick={()=>guard(()=>setSessionSettingsFor(null))}><Icon name="back"/>返回会话</button>
            <ClaudeSlotEditor key={selected} agent={agent} state={claude.snapshot} index={sessionIndex} busy={claude.busy} onChange={claude.change} onDraft={(dirty,save)=>{setSessionDirty(dirty);sessionSave.current=save;}}/>
          </> : <>
            <div className="shortcut-box"><strong>会话 {sessionIndex+1}</strong></div>
            <p className="panel-note">切换对应会话，按键灯跟随会话状态。</p>
            <div className="editor-end"><button className="btn subtle" disabled={claude.busy} onClick={()=>setSessionSettingsFor(selected)}>会话设置</button></div>
          </> : selected === "TOUCH" ? (
            <>
              <div className="shortcut-box"><strong>蓝牙配置 · 三个通道</strong></div>
              <p className="panel-note">长按进入配置，短按切换通道；配置中长按重新配对。</p>
            </>
          ) : <>
          {tabs.length > 1 && (
            <div className="gesture-tabs" role="tablist" aria-label="物件动作">
              {tabs.map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={gesture === id}
                  onClick={() => guard(() => setGesture(id))}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <label className="field">
            <span>功能名称</span>
            <input
              value={draft.name}
              maxLength={24}
              placeholder="为这个动作命名"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <div className="field">
            <span>执行功能</span>
            <FunctionPicker
              value={functionChoice}
              currentLabel={functionChoice === "custom" && draft.action !== "shortcut" ? `已有配置：${draft.name || "未命名功能"}` : undefined}
              presets={presets}
              groups={editorGroups(agent)}
              onChange={(choice) => {
                setFunctionChoice(choice);
                setActionNotice("");
                if (choice === "none") setDraft(emptyBinding());
                else if (choice === "custom") {
                  if (draft.action === "shortcut") return;
                  const voice = draft.action === "workbuddy-voice" || draft.action === "ime-voice";
                  setDraft({ ...draft, action: "shortcut",
                    modifiers: draft.action === "ime-voice" ? ["RightAlt"] : draft.modifiers,
                    key: voice ? "" : draft.key, extraKeys: draft.extraKeys ?? [] });
                  if (voice) setActionNotice("已切换为自定义快捷键，保留原语音触发键；实际功能取决于目标软件的快捷键设置。");
                }
                else {
                  const preset = presets.find((p) => p.id === choice);
                  if (preset) setDraft({ ...preset.binding, modifiers: [...preset.binding.modifiers], extraKeys: [...(preset.binding.extraKeys ?? [])] });
                }
              }}
            />
          </div>
          {platform === "macos" && slot === "deepseek:K11:press" && draft.action === "shortcut" &&
            draft.name === "微信输入法" && valid && (
              <p className="small muted">
                安装微信输入法后，在「语音输入」中将「按住说话」设为 {shortcutLabel(fromBinding(draft), platform)}。按住 K11 说话，松开结束。
              </p>
            )}
          <div className="shortcut-box">
            {!(draft.action === "shortcut" && functionChoice === "custom") && <div className="flex">
                <span className="small muted">{(draft.action.startsWith("volume-") || draft.action.startsWith("media-")) ? "系统与多媒体" : draft.action.startsWith("scroll-") ? "滚动" : "快捷键"}</span>
              <div className="shortcut-preview">
                {draft.action === "none" ? (
                  <span>—</span>
                ) : draft.action.startsWith("volume-") ? (
                  <span>{volumeLabel(draft.action)}</span>
                ) : draft.action.startsWith("media-") ? (<span>{presets.find(p=>p.id===draft.action)?.binding.name ?? "媒体控制"}</span>) : draft.action.startsWith("scroll-") ? (
                  <span>{draft.action === "scroll-up" ? "滚轮向上" : "滚轮向下"}</span>
                ) : draft.action.startsWith("claude-") ? (<span>{draft.action === "claude-activate" ? "唤起应用窗口" : "Hook · 选中的请求"}</span>) : draft.action === "ime-voice" ? (
                  <kbd>{platform === "macos" ? "按住右 Option" : "按住右 Alt"}</kbd>
                ) : draft.action === "workbuddy-voice" ? (
                  <kbd>{platform === "macos" ? "按住左 Option" : "按住左 Alt"}</kbd>
                ) : (
                  <span>{shortcutLabel(fromBinding(draft), platform)}</span>
                )}
              </div>
            </div>}
            {draft.action.startsWith("scroll-") && <p className="small muted">{(agent === "workbuddy" && (platform === "windows" || platform === "macos")) || agent === "deepseek" && selected === "JOY" && ((gesture === "up" && draft.action === "scroll-up") || (gesture === "down" && draft.action === "scroll-down")) ? "直接浏览当前对话正文，无需将鼠标放在对话区域。" : "鼠标停在对话正文上时浏览内容。"}</p>}
            {agent === "workbuddy" && (platform === "windows" || platform === "macos") && draft.action === "shortcut" && draft.foregroundOnly !== false && !draft.modifiers.length && !draft.extraKeys?.length && ["ArrowUp","ArrowDown","Enter"].includes(draft.key) && <p className="small muted">问题出现时，上下选择选项，确认键执行所选项；普通单选题包含“其他补充”并首尾循环。确认“其他补充”后进入输入，再按确认键提交。没有问题时，方向键移动光标，确认键发送。</p>}
            {draft.action.startsWith("volume-") && <p className="small muted">{selected === "ENC" && gesture !== "press" ? "旋钮每转一格执行一次。" : "每次按下执行一次。"}控制系统音量，需要上位机保持运行。</p>}
            {draft.action.startsWith("media-") && <p className="small muted">控制系统当前媒体播放，每次触发执行一次。</p>}
            {draft.action === "none" && <p className="small muted">此动作不执行任何功能。</p>}
            {draft.action === "shortcut" && functionChoice === "custom" && (
              <ShortcutEditor key={slot} platform={platform} value={fromBinding(draft)} pulse={selected === "ENC" && gesture !== "press"}
                onVolume={platform === "windows" || platform === "macos" ? action => { setDraft(volumeBinding(action)); setFunctionChoice(action); } : undefined}
                onChange={value => setDraft({ ...draft, ...toBinding(value) })} />
            )}
          </div>
          {actionNotice && <p className="small muted" role="status">{actionNotice}</p>}
          {!valid && <p className="native-error" role="alert">请选择至少一个修饰键或普通按键。</p>}
          <label className="scope">
            <input
              type="checkbox"
              checked={draft.foregroundOnly !== false}
              disabled={draft.action === "ime-voice" || draft.action === "workbuddy-voice" || draft.action.startsWith("scroll-") || draft.action.startsWith("claude-") || (agent === "workbuddy" && ["ArrowUp","ArrowDown","Enter"].includes(draft.key) && functionChoice !== "custom")}
              onChange={(e) => setDraft({ ...draft, foregroundOnly: e.target.checked })}
            />
            <strong>仅在 {a.name} 前台生效</strong>
          </label>
          <div className="editor-end">
            <div className="editor-actions">
              <button
                className="btn subtle"
                disabled={busy}
                onClick={() => { setDraft(emptyBinding()); setFunctionChoice("none"); }}
              >
                清空
              </button>
              <div className="flex gap">
                <button
                  className="btn"
                  disabled={!dirty || busy}
                  onClick={() => { setDraft(saved); setFunctionChoice(presetForBinding(saved, presets)); }}
                >
                  撤销修改
                </button>
                <button
                  className="btn primary"
                  disabled={!dirty || busy || !valid}
                  onClick={() => void save()}
                >
                  保存
                </button>
              </div>
            </div>
          </div>
          </>}
        </div>
      </div>
      {pending && (
        <Modal
          title="还有未保存的修改"
          onClose={() => setPending(null)}
          actions={
            <>
              <button
                className="btn"
                disabled={busy}
                onClick={() => setPending(null)}
              >
                继续编辑
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  const go = pending;
                  setPending(null);
                  go();
                }}
              >
                放弃修改
              </button>
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  if (await save()) {
                    const go = pending;
                    setPending(null);
                    go();
                  }
                }}
              >
                保存并继续
              </button>
            </>
          }
        >
          <p>保存当前动作后继续，或放弃本次修改。</p>
        </Modal>
      )}
    </section>
  );
}
