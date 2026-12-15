import { CursorAgentsLauncher } from "./CursorAgentsLauncher";
import { AgentPluginInstaller } from "./AgentPluginInstaller";
import { useState } from "react";
import { UpdatesSection, type useUpdates } from "./Updates";
import { useBrightnessPreview } from "./useBrightnessPreview";
import { useCuePreview } from "./useCuePreview";
import { useDeviceVolume } from "./useDeviceVolume";
import { useVolumePreviewGesture } from "./useVolumePreviewGesture";
import { IntegrationPanel } from "./IntegrationPanel";
import { Modal } from "./components";
import { AccessibilityPermission } from "./AccessibilityPermission";
import type { Config, RuntimeStatus } from "./model";
export function Panel({
  kind,
  config,
  status,
  onSave,
  onClose,
  busy,
  agent,
  updates,
  onSettings,
}: {
  kind: string;
  agent?: string | null;
  config: Config;
  status: RuntimeStatus;
  onSave: (c: Config) => Promise<boolean>;
  onClose: () => void;
  busy: boolean;
  updates: ReturnType<typeof useUpdates>;
  onSettings: () => void;
}) {
  const [cues, setCues] = useState(config.cues),
    [theme, setTheme] = useState(config.theme);
  const brightnessNotice = useBrightnessPreview(kind === "lights", cues.brightness, config.cues.brightness, config.revision, status);
  const cuePreview = useCuePreview(config.revision, status);
  const volume = useDeviceVolume(kind === "lights", status);
  const [saving, setSaving] = useState(false), [saveError, setSaveError] = useState("");
  const locked = busy || saving || volume.busy;
  const volumeGesture = useVolumePreviewGesture(kind === "lights" && !locked && volume.available && !!volume.saved?.previewSupported && cues.sound, volume.setValue, volume.preview);
  const cueToggle = (key: keyof Omit<Config["cues"], "brightness">, label: string) => (
    <div className="dialog-row" key={key}>
      <label><input type="checkbox" disabled={locked || ((key === "attention" || key === "failure") && !status.extendedCues)}
        checked={cues[key]} onChange={e => {
          const checked = e.target.checked;
          const next = {...cues, [key]: checked};
          setCues(next);
          void cuePreview.preview(key, checked, next);
        }} />{label}</label>
    </div>
  );
  const save = async () => {
    if (locked) return;
    setSaving(true);setSaveError("");
    try {
      if (kind === "lights") await volume.persist();
      if (await onSave({ ...config, cues, theme })) onClose();
      else setSaveError("其他设置未保存，请重试；设备音量以当前读数为准。");
    } catch (e) {setSaveError(String(e));}
    finally {setSaving(false);}
  };
  if (kind === "lights")
    return (
      <Modal
        title="灯光与声音"
        onClose={() => {if (!locked) onClose();}}
        actions={
          <>
            <button className="btn" onClick={onClose} disabled={locked}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => void save()}
              disabled={locked}
            >
              保存
            </button>
          </>
        }
      >
        <section className="cue-section" aria-labelledby="light-heading">
        <h3 id="light-heading">灯光</h3>
        <div className="dialog-row">
          <label htmlFor="brightness">亮度</label>
          <input
            id="brightness"
            disabled={locked}
            type="range"
            min="0"
            max="100"
            value={cues.brightness}
            onChange={(e) =>
              setCues({ ...cues, brightness: Number(e.target.value) })
            }
          />
          <span>{cues.brightness}%</span>
        </div>
        {cueToggle("visual", "氛围灯提醒")}
        </section>
        <section className="cue-section" aria-labelledby="sound-heading">
        <h3 id="sound-heading">声音</h3>
        {cueToggle("sound", "开启提示音")}
        <div className="dialog-row">
          <label htmlFor="cue-volume">提示音音量</label>
          <input id="cue-volume" type="range" min="0" max="100" step="1" value={volume.value}
            disabled={locked || !volume.saved || !volume.available} {...volumeGesture} />
          <span>{volume.saved ? `${volume.value}%` : "—"}</span>
        </div>
        <div className="volume-tools">
          <span className="small muted">{volume.available ? "拖动结束后自动试听；0% 为静音，保存后生效。" : "通过 USB 调节，蓝牙沿用已保存音量。"}</span>
          <button className="btn" disabled={locked || !volume.saved?.previewSupported || !volume.available || !cues.sound}
            onClick={() => void volume.preview()}>试听</button>
          {volume.available && <button className="btn" disabled={locked} onClick={() => {setSaveError("");void volume.load();}}>{volume.saved ? "重新读取" : "重试"}</button>}
        </div>
        </section>
        {(volume.notice || saveError) && <p className="brightness-notice" role="alert">{saveError || volume.notice}</p>}
        {(brightnessNotice || cuePreview.notice) && <p className="brightness-notice" role="status">{brightnessNotice || cuePreview.notice}</p>}
        <section className="cue-section" aria-labelledby="events-heading">
          <h3 id="events-heading">提醒事件</h3>
          {cueToggle("completion", "完成提示音")}
          {cueToggle("attention", "待处理提示音")}
          {cueToggle("failure", "失败提示音")}
        </section>
        <p className="panel-note">{status.notificationReady ? config.activeAgentId === "workbuddy" ? "WorkBuddy 正常完成时提醒；停止和失败不提醒。" : status.extendedCues ? "当前 Agent 本轮完成、等待处理或发生错误时，按已开启的选项提醒。" : "当前 Agent 本轮完成时提醒；其他音效需更新固件。" : "完成提醒尚未就绪，请查看接入设置。"}</p>
      </Modal>
    );
  if (kind === "device")
    return (
      <Modal title="设备" onClose={onClose}>
        <div className="dialog-row">
          <span>连接</span>
          <strong>
            {status.deviceConnected ? status.transport : "未连接"}
          </strong>
        </div>
        <div className="dialog-row">
          <span>电量</span>
          <strong>
            {status.battery === null ? "—" : `${status.battery}%`}
          </strong>
        </div>
        <div className="dialog-row">
          <span>固件</span>
          <strong>{status.firmware ?? "—"}</strong>
        </div>
        <p className="panel-note">{status.reason}</p>
        {status.lastAction && <p className="panel-note">{status.lastAction}</p>}
        <button className="btn" onClick={onSettings}>固件更新</button>
      </Modal>
    );
  if (kind === "integration" && agent === "antigravity") return <Modal title="Antigravity 接入" onClose={onClose}>
    <p>打开 Windows 版 Antigravity，将对话窗口切到前台。默认 K01、K02 切换上一个和下一个会话，K03 搜索会话，K04 聚焦输入框，K12 新建对话，K13 发送消息。</p>
    <p>键位可在配置页调整。目前支持桌面快捷键，固定六会话和任务状态灯尚未接入。</p>
  </Modal>;
  if (kind === "integration" && agent === "cursor") return <Modal title="Cursor 接入" onClose={onClose}>
    <p>上排 K01–K06 绑定六个本地 Agent 对话，下排 K07–K13 配置常用功能。默认功能键仅在对应应用处于前台时执行。</p>
    <p>IDE 窗口：安装配套扩展后重启 Cursor。独立 Agents 窗口：使用下方启动器。两种方式共用六键绑定，启动器连接期间 IDE 插件不接管；子 Agent 和云端任务不进入六键。</p><AgentPluginInstaller agent="cursor" /><CursorAgentsLauncher />
    <p>蓝灯表示运行中，橙灯表示待处理，绿灯表示本轮结束且未读。首次连接不会补播历史完成提示。</p>
  </Modal>;
  if (kind === "integration" && agent === "deepseek") return <Modal title="DeepSeek Harness 接入" onClose={onClose}><p>启用 DeepSeek 时会自动准备接入插件，无需单独安装。安装或更新插件后，请保存工作并重新打开 DeepSeek Harness。上排六键切换会话，下排七键可配置；操作只作用于当前前台对话。出现待回答问题时，旋钮转动选择高亮，单选按 K13 确认；多选按旋钮勾选后再按 K13 提交。</p><AgentPluginInstaller agent="deepseek" /><p>会话运行中显示蓝灯，等待批准显示橙灯，等待输入显示白灯，本轮结束未查看显示绿灯。离线时熄灭。</p></Modal>;
  if (kind === "workbuddy-setup" || (kind === "integration" && agent === "workbuddy"))
    return <IntegrationPanel onClose={onClose} />;
  if (kind === "integration" && agent === "claude-desktop") return <IntegrationPanel agent="claude-desktop" onClose={onClose} />;
  if (kind === "integration")
    return (
      <Modal title="接入设置" onClose={onClose}>
        <div className="dialog-row">
          <span>快捷键通道</span>
          <span>{status.controlReady ? "已就绪" : "等待通用 HID 设备"}</span>
        </div>
        <div className="dialog-row">
          <span>任务状态与提醒</span>
          <span>待接入</span>
        </div>
        <p className="panel-note">
          启用目标 Agent，并将其置于前台，即可使用已配置的快捷键。
        </p>
        <p className="panel-note">
          Codex 原生会话联动另行接入；本版本不占用 Codex 原生 HID 通道。
        </p>
      </Modal>
    );
  return (
    <Modal
      title="设置"
      onClose={onClose}
    >
      <div className="dialog-row">
        <label htmlFor="theme">主题</label>
        <select
          id="theme"
          value={theme}
          disabled={busy || updates.running || updates.snapshot.busy}
          onChange={(e) => setTheme(e.target.value as Config["theme"])}
        >
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
        <button className="btn" disabled={busy || updates.running || updates.snapshot.busy || theme === config.theme}
          onClick={() => void onSave({ ...config, theme })}>保存主题</button>
      </div>
      <div className="dialog-row">
        <span>平台</span>
        <span>{status.platform}</span>
      </div>
      <AccessibilityPermission status={status} />
      <UpdatesSection updates={updates} />
    </Modal>
  );
}
