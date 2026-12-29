// Dynamic pattern translation rules for parameterized zh-CN strings -> English.
export type PatternRule = [RegExp, (...args: string[]) => string];

let tx: (s: string) => string = (s) => s;

export function setPatternTranslator(fn: (s: string) => string): void {
  tx = fn;
}

function txConn(name: string): string {
  return tx(
    name.replace(/^(蓝牙|有线|已连接)(?=\s|$)/, (m) =>
      m === "蓝牙" ? "Bluetooth" : m === "有线" ? "Wired" : "Connected",
    ),
  );
}

export const enPatterns: PatternRule[] = [
  // Connection & device status (ConnectionPreview, LayerStatus, Welcome, DevicePanel)
  [
    /^(蓝牙|有线|已连接)\s+#(\d+)$/,
    (_m, kind, ch) =>
      `${kind === "蓝牙" ? "Bluetooth" : kind === "有线" ? "Wired" : "Connected"} #${ch}`,
  ],
  [
    /^(.+?)\s+已重连$/,
    (_m, name) => `${txConn(name)} reconnected`,
  ],
  [
    /^(.+?)，电量\s*(\d+)%$/,
    (_m, name, pct) => `${txConn(name)}, Battery ${pct}%`,
  ],
  [
    /^模拟(USB|蓝牙|断开)$/,
    (_m, kind) =>
      `Simulate ${kind === "USB" ? "USB" : kind === "蓝牙" ? "Bluetooth" : "Disconnect"}`,
  ],
  [
    /^键盘正在使用\s+(.+)$/,
    (_m, current) => `Active on keyboard: ${tx(current)}`,
  ],
  [
    /^正在编辑\s+(.+)$/,
    (_m, target) => `Editing ${tx(target)}`,
  ],
  [
    /^让键盘切到\s+(.+)$/,
    (_m, target) => `Switch keyboard to ${tx(target)}`,
  ],
  [
    /^键盘切到\s+(.+)$/,
    (_m, target) => `Switch keyboard to ${tx(target)}`,
  ],
  [
    /^切到\s+(.+)$/,
    (_m, target) => `Switch to ${tx(target)}`,
  ],
  [
    /^回到\s+(.+?)\s+编辑，键盘保持不变$/,
    (_m, current) => `Return to editing ${tx(current)} (keyboard stays unchanged)`,
  ],
  [
    /^回到\s+(.+?)\s+编辑$/,
    (_m, current) => `Return to editing ${tx(current)}`,
  ],
  [
    /^编辑\s+(.+)$/,
    (_m, target) => `Edit ${tx(target)}`,
  ],
  [
    /^(.+?)\s+已保存，键盘(仍在|正在)使用\s+(.+)$/,
    (_m, target, state, current) =>
      `${tx(target)} saved; keyboard ${state === "仍在" ? "still using" : "using"} ${tx(current)}`,
  ],
  [
    /^配置已保存，键盘(仍在|正在)使用\s+(.+)$/,
    (_m, state, current) =>
      `Config saved; keyboard ${state === "仍在" ? "still using" : "using"} ${tx(current)}`,
  ],
  [
    /^(.+?)\s+已保存$/,
    (_m, target) => `${tx(target)} saved`,
  ],

  // Multi-part dynamic sentences (from template literals & JSX)
  [
    /^确认更新到\s+(.+?)？将先备份配置，安装后自动重新打开。$/,
    (_m, ver) =>
      `Confirm update to ${tx(ver)}? Your config will be backed up first and Studio will reopen automatically.`,
  ],
  [
    /^(.*?)确认升级到\s+(.+?)？更新期间设备控制会暂停，请勿拔线。$/,
    (_m, prefix, ver) =>
      `${prefix ? tx(prefix) + " " : ""}Confirm upgrade to ${tx(ver)}? Device controls will pause during the update—do not unplug USB.`,
  ],
  [
    /^AI Micro Studio\s+(.+?)\s+已可更新$/,
    (_m, ver) => `AI Micro Studio ${tx(ver)} is available`,
  ],
  [
    /^更新到\s+(.+)$/,
    (_m, ver) => `Update to ${tx(ver)}`,
  ],
  [
    /^另有\s*(\d+)\s*个会话未分配到六键，可在上方选择并固定。$/,
    (_m, n) => `${n} more session(s) aren't assigned to the 6 keys—pick and pin above.`,
  ],
  [
    /^有\s*(\d+)\s*个新会话等待位置，可在上方选择替换。$/,
    (_m, n) => `${n} new session(s) waiting for a slot—pick one above to replace.`,
  ],
  [
    /^可用的\s+(.+?)\s+会话会自动分配到空位$/,
    (_m, agent) => `Available ${tx(agent)} sessions auto-assign to empty slots`,
  ],
  [
    /^按\s+(.+?)\s+会话最后更新时间从新到旧排列，最新会话在 K01；继续工作产生更新后自动前移，单纯查看不会前移。手动固定的按键保留原位，其余位置按时间排序。选择其他会话会同时将其固定；取消固定后恢复自动排序。$/,
    (_m, agent) =>
      `Sorted by ${tx(agent)} last-updated time (newest on K01). Active updates move forward automatically; viewing alone won't reorder. Pinned keys stay fixed while others sort by time. Selecting another session pins it; unpinning restores auto-sort.`,
  ],
  [
    /^打开\s+(.+?)\s+的第\s*(\d+)\s*个会话。要单独改键，请选「功能」。$/,
    (_m, agent, n) =>
      `Opens session #${n} in ${tx(agent)}. Switch to 'Function' to customize keys individually.`,
  ],
  [
    /^第\s*(\d+)\s*个会话$/,
    (_m, n) => `Session #${n}`,
  ],
  [
    /^最近的第\s*(\d+)\s*个对话$/,
    (_m, n) => `Recent chat #${n}`,
  ],
  [
    /^已读取\s*(\d+)\s*个会话。(.*)$/,
    (_m, n, rest) => `Loaded ${n} session${n === "1" ? "" : "s"}.${rest ? " " + tx(rest) : ""}`,
  ],
  [
    /^请启动\s+(.+?)，打开会话后重新检测。$/,
    (_m, agent) => `Launch ${tx(agent)}, open a session, and re-check.`,
  ],
  [
    /^请先打开一次\s+(.+?)，再重新检测或选择配置目录。$/,
    (_m, name) => `Open ${tx(name)} once first, then re-check or choose its config folder.`,
  ],
  [
    /^仅在\s+(.+?)\s+前台生效$/,
    (_m, name) => `Active only when ${tx(name)} is in the foreground`,
  ],
  [
    /^安装微信输入法后，在「语音输入」中将「按住说话」设为\s+(.+?)。按住 K11 说话，松开结束。$/,
    (_m, key) =>
      `After installing WeType, set 'Push to Talk' in Voice Input to ${tx(key)}. Hold K11 to speak, release to finish.`,
  ],
  [
    /^继续写入会覆盖键盘上的\s*(\d+)\s*项新改动。取消可保留草稿和键盘当前设置。$/,
    (_m, n) =>
      `Continuing will overwrite ${n} new change${n === "1" ? "" : "s"} on the keyboard. Cancel to keep both your draft and the keyboard's current settings.`,
  ],
  [
    /^(此 Agent 已绑定。)?将替换「(.+?)」的配置，其他层不变。$/,
    (_m, dup, name) =>
      `${dup ? "This Agent is already bound. " : ""}Will replace '${tx(name)}'; other layers stay unchanged.`,
  ],
  [
    /^已有配置：(.+)$/,
    (_m, name) => `Existing config: ${name === "未命名功能" ? "Untitled Action" : tx(name)}`,
  ],
  [
    /^执行功能：(.+)$/,
    (_m, label) => `Run function: ${tx(label)}`,
  ],
  [
    /^使用 cmd\.exe 在 (.+?) 运行以下命令？\n\n([\s\S]+)$/,
    (_m, dir, cmd) => `Run the following command with cmd.exe in ${tx(dir)}?\n\n${tx(cmd)}`,
  ],

  // Rust backend dynamic format strings
  [
    /^(.+?)\s+插件已安装。请保存工作后正常退出并重新打开该软件，再查看会话列表。$/,
    (_m, name) =>
      `${tx(name)} plugin installed. Save your work, quit and reopen the app normally, then check the session list.`,
  ],
  [
    /^更新服务暂不可用（(.+?)）$/,
    (_m, status) => `Update service temporarily unavailable (${tx(status)})`,
  ],
  [
    /^原生滚动失败（AX\s*(.+?)）$/,
    (_m, err) => `Native scroll failed (AX ${tx(err)})`,
  ],
  [
    /^无法保存接入路径：(.+)$/,
    (_m, err) => `Failed to save integration path: ${tx(err)}`,
  ],
  [
    /^无法修改开机启动：(.+)$/,
    (_m, err) => `Failed to update launch-at-login setting: ${tx(err)}`,
  ],
  [
    /^无法创建导出文件，不覆盖已有文件：(.+)$/,
    (_m, err) => `Failed to create export file (existing file preserved): ${tx(err)}`,
  ],
  [
    /^无法启动更新安装：(.+)$/,
    (_m, err) => `Failed to launch update installer: ${tx(err)}`,
  ],
  [
    /^读取旧键位失败，未写入固件。(.+)$/,
    (_m, err) => `Failed to read legacy keymap; firmware not written. ${tx(err)}`,
  ],
  [
    /^读取配置失败：(.+)$/,
    (_m, err) => `Failed to read configuration: ${tx(err)}`,
  ],
  [
    /^未覆盖现有 Skill，(.+)$/,
    (_m, err) => `Existing Skill was not overwritten: ${tx(err)}`,
  ],
  [
    /^未连接键盘，(.+?)。请执行 aimicro connect$/,
    (_m, reason) => `Keyboard not connected (${tx(reason)}). Run \`aimicro connect\``,
  ],
  [
    /^模拟器：(.+)$/,
    (_m, err) => `Simulator: ${tx(err)}`,
  ],
  [
    /^请先安装\s+(.+)$/,
    (_m, name) => `Please install ${tx(name)} first`,
  ],
  [
    /^按下并松开会话键\s*(\d+)$/,
    (_m, i) => `Press and release session key ${i}`,
  ],
  [
    /^无效键位\s+(.+)$/,
    (_m, id) => `Invalid key ${tx(id)}`,
  ],
  [
    /^未收到\s+(.+?)\s*\/\s*(.+)$/,
    (_m, frame, slot) => `Did not receive ${tx(frame)} / ${tx(slot)}`,
  ],
  [
    /^未知或重复参数\s+(.+)$/,
    (_m, flag) => `Unknown or duplicate flag ${tx(flag)}`,
  ],
  [
    /^未知按键\s+(.+?)，请查看 catalog$/,
    (_m, word) => `Unknown key ${tx(word)}; see catalog`,
  ],
  [
    /^默认键位\s+(.+?)\s+只能绑定已声明的 newSession 或 activate$/,
    (_m, key) => `Default key ${tx(key)} can only bind to declared newSession or activate`,
  ],
  [
    /^已选中：(.+?)；按 K13 (确认|进入输入)$/,
    (_m, label, act) =>
      `Selected: ${tx(label)}; press K13 to ${act === "确认" ? "confirm" : "enter input"}`,
  ],
  [
    /^已选中：(.+)$/,
    (_m, rest) => `Selected: ${tx(rest)}`,
  ],
  [
    /^(.+?)\s+被拒绝\s+(.+)$/,
    (_m, verb, reply) => `${tx(verb)} rejected: ${tx(reply)}`,
  ],
  [
    /^(.+?):<本机内容>$/,
    (_m, kind) => `${tx(kind)}:<local content>`,
  ],

  // Layer management & status patterns
  [
    /^第\s*(\d+)\s*层名称不能为空，最多 48 字节$/,
    (_m, n) => `Layer ${n} name cannot be empty (max 48 bytes)`,
  ],
  [
    /^第\s*(\d+)\s*层切层提示色$/,
    (_m, n) => `Layer ${n} switch indicator color`,
  ],
  [
    /^修改\s+(.+?)\s+的切层提示色$/,
    (_m, name) => `Change switch indicator color for ${tx(name)}`,
  ],
  [
    /^第\s*(\d+)\s*层设为开机默认$/,
    (_m, n) => `Set Layer ${n} as startup default`,
  ],
  [
    /^第\s*(\d+)\s*层名称$/,
    (_m, n) => `Layer ${n} name`,
  ],
  [
    /^第\s*(\d+)\s*层识别色$/,
    (_m, n) => `Layer ${n} accent color`,
  ],
  [
    /^(.+?)\s+第\s*(\d+)\s*层设置$/,
    (_m, name, n) => `${tx(name)} Layer ${n} settings`,
  ],
  [
    /^第\s*(\d+)\s*层设置$/,
    (_m, n) => `Layer ${n} settings`,
  ],
  [
    /^第\s*(\d+)\s*层\s*·\s*(.+)$/,
    (_m, n, rest) => `Layer ${n} · ${tx(rest)}`,
  ],
  [
    /^第\s*(\d+)\s*层\s+(.+)$/,
    (_m, n, rest) => `Layer ${n} ${tx(rest)}`,
  ],
  [
    /^第\s*(\d+)\s*层$/,
    (_m, n) => `Layer ${n}`,
  ],
  [
    /^启用第\s*(\d+)\s*层$/,
    (_m, n) => `Enable Layer ${n}`,
  ],
  [
    /^编辑第\s*(\d+)\s*层$/,
    (_m, n) => `Edit Layer ${n}`,
  ],
  [
    /^选择第\s*(\d+)\s*层$/,
    (_m, n) => `Select Layer ${n}`,
  ],
  [
    /^试闪第\s*(\d+)\s*层$/,
    (_m, n) => `Test flash Layer ${n}`,
  ],
  [
    /^已复制到第\s*(\d+)\s*层$/,
    (_m, n) => `Copied to Layer ${n}`,
  ],
  [
    /^在第\s*(\d+)\s*层$/,
    (_m, n) => `On Layer ${n}`,
  ],
  [
    /^请检查第\s*(\d+)\s*层$/,
    (_m, n) => `Please check Layer ${n}`,
  ],
  [
    /^模拟键盘已切到第\s*(\d+)\s*层(?:\s*·\s*(.+))?$/,
    (_m, n, rest) => `Simulated keyboard switched to Layer ${n}${rest ? " · " + tx(rest) : ""}`,
  ],
  [
    /^将「(.+?)」恢复为\s+(.+?)\s+默认配置？$/,
    (_m, name, agent) => `Reset '${tx(name)}' to ${tx(agent)} defaults?`,
  ],
  [
    /^恢复\s+(.+?)\s+的默认配置？$/,
    (_m, name) => `Reset ${tx(name)} to defaults?`,
  ],
  [
    /^恢复\s+(.+?)\s+的默认按键、旋钮和摇杆$/,
    (_m, name) => `Reset ${tx(name)}'s default keys, knob, and joystick`,
  ],
  [
    /^已恢复\s+(.+?)\s+默认配置$/,
    (_m, name) => `Restored ${tx(name)} defaults`,
  ],
  [
    /^当前已是\s+(.+?)\s+默认配置$/,
    (_m, name) => `Already using ${tx(name)} defaults`,
  ],
  [
    /^全部图层\s*·\s*(\d+)\s*层$/,
    (_m, n) => `All Layers · ${n} layer${n === "1" ? "" : "s"}`,
  ],
  [
    /^通道\s*#?(\d+)\s*·\s*(\d+)\s*层$/,
    (_m, ch, n) => `Channel #${ch} · ${n} layer${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*层$/,
    (_m, n) => `${n} layer${n === "1" ? "" : "s"}`,
  ],

  // Session bindings & diagnostics
  [
    /^(.+?)\s+与\s+(.+?)\s+已交换$/,
    (_m, a, b) => `Swapped ${tx(a)} and ${tx(b)}`,
  ],
  [
    /^(.+?)\s+已取消固定$/,
    (_m, k) => `Unpinned ${tx(k)}`,
  ],
  [
    /^(.+?)\s+已固定$/,
    (_m, k) => `Pinned ${tx(k)}`,
  ],
  [
    /^固定在\s+(.+)$/,
    (_m, k) => `Pinned to ${tx(k)}`,
  ],
  [
    /^与\s+(.+?)\s+交换$/,
    (_m, k) => `Swap with ${tx(k)}`,
  ],
  [
    /^绑定到\s+(.+)$/,
    (_m, k) => `Bind to ${tx(k)}`,
  ],
  [
    /^全部\s+(\d+)$/,
    (_m, n) => `All ${n}`,
  ],
  [
    /^未绑定\s+(\d+)$/,
    (_m, n) => `Unbound ${n}`,
  ],
  [
    /^已完成\s*(\d+)\s*项检查$/,
    (_m, n) => `Completed ${n} check${n === "1" ? "" : "s"}`,
  ],
  [
    /^第\s*(\d+)\s*\/\s*(\d+)\s*步\s*·\s*(.+)$/,
    (_m, a, b, label) => `Step ${tx(a)} / ${tx(b)} · ${tx(label)}`,
  ],
  [
    /^正在检查\s+(.+)$/,
    (_m, name) => `Checking ${tx(name)}`,
  ],

  // Macro, sequence, inspector, review, & validation
  [
    /^编辑第\s*(\d+)\s*步$/,
    (_m, n) => `Edit Step ${n}`,
  ],
  [
    /^在第\s*(\d+)\s*步后插入$/,
    (_m, n) => `Insert after Step ${n}`,
  ],
  [
    /^请补全第\s*(\d+)\s*步。$/,
    (_m, n) => `Please complete Step ${n}.`,
  ],
  [
    /^依次执行\s*(\d+)\s*步$/,
    (_m, n) => `Run ${n} step${n === "1" ? "" : "s"} in sequence`,
  ],
  [
    /^第\s*(\d+)\s*步\s*·\s*(.+)$/,
    (_m, n, kind) => `Step ${n} · ${tx(kind)}`,
  ],
  [
    /^第\s*(\d+)\s*步，共\s*(\d+)\s*步$/,
    (_m, i, total) => `Step ${i} of ${total}`,
  ],
  [
    /^第\s*(\d+)\s*步$/,
    (_m, n) => `Step ${n}`,
  ],
  [
    /^累计等待\s*(\d+)\s*ms$/,
    (_m, ms) => `Total delay ${ms} ms`,
  ],
  [
    /^等待\s*(\d+)\s*ms$/,
    (_m, ms) => `Wait ${ms} ms`,
  ],
  [
    /^预演\s*(\d+)\s*\/\s*(\d+)\s*·\s*(.+)$/,
    (_m, a, b, rest) => `Preview ${tx(a)}/${tx(b)} · ${tx(rest)}`,
  ],
  [
    /^(\d+)\s*字$/,
    (_m, n) => `${n} char${n === "1" ? "" : "s"}`,
  ],
  [
    /^执行动作\s*·\s*(.+)$/,
    (_m, name) => `Run action · ${tx(name)}`,
  ],
  [
    /^试按\s*·\s*(.+)$/,
    (_m, name) => `Test press · ${tx(name)}`,
  ],
  [
    /^沿用\s+(.+?)\s+默认操作$/,
    (_m, agent) => `Follow ${tx(agent)} default action`,
  ],
  [
    /^打开\s+(.+)$/,
    (_m, app) => `Open ${tx(app)}`,
  ],
  [
    /^最近选择\s*·\s*(.+)$/,
    (_m, app) => `Recent · ${tx(app)}`,
  ],
  [
    /^方向键\s+(.+)$/,
    (_m, dir) => `Arrow ${tx(dir)}`,
  ],
  [
    /^小键盘\s+(.+)$/,
    (_m, k) => `Numpad ${tx(k)}`,
  ],
  [
    /^移除\s+(.+)$/,
    (_m, k) => `Remove ${tx(k)}`,
  ],
  [
    /^需\s+(.+?)\s+在前台$/,
    (_m, app) => `Requires ${tx(app)} in foreground`,
  ],
  [
    /^(.+?)\s+键位预览$/,
    (_m, name) => `${tx(name)} key preview`,
  ],
  [
    /^(.+?)\s+(单击|双击|长按)$/,
    (_m, id, g) => `${tx(id)} ${g === "单击" ? "Tap" : g === "双击" ? "Double-tap" : "Long-press"}`,
  ],
  [
    /^(.+?)\s+需要 1–16 个动作。$/,
    (_m, id) => `${tx(id)} needs 1–16 actions.`,
  ],
  [
    /^(.+?)\s+的延时需为 1–5000 毫秒。$/,
    (_m, id) => `${tx(id)} delay must be 1–5000 ms.`,
  ],
  [
    /^(.+?)\s+的按键数据无效。$/,
    (_m, id) => `${tx(id)} has invalid key data.`,
  ],
  [
    /^(.+?)\s+需选择有效的组合键。$/,
    (_m, id) => `${tx(id)} needs a valid shortcut.`,
  ],
  [
    /^(.+?)\s+的宏至少需要一次按键。$/,
    (_m, id) => `${tx(id)} macro needs at least one key press.`,
  ],
  [
    /^(.+?)\s+的旧动作无法完整迁移，请保留原文件并重新配置该键。$/,
    (_m, id) =>
      `Legacy action on ${tx(id)} couldn't be fully migrated; keep the original file and reconfigure this key.`,
  ],
  [
    /^亮度\s*(\d+)%\s*→\s*(\d+)%$/,
    (_m, a, b) => `Brightness ${tx(a)}% → ${tx(b)}%`,
  ],
  [
    /^前台跟随(开启|关闭)$/,
    (_m, state) => `Follow active app: ${state === "开启" ? "On" : "Off"}`,
  ],
  [
    /^跨层提醒(开启|关闭)$/,
    (_m, state) => `Cross-layer alerts: ${state === "开启" ? "On" : "Off"}`,
  ],
  [
    /^自动休眠时间\s+(.+?)\s*→\s*(.+)$/,
    (_m, a, b) => `Auto-sleep ${tx(a)} → ${tx(b)}`,
  ],
  [
    /^提示音音量\s*(\d+)%\s*→\s*(\d+)%$/,
    (_m, a, b) => `Tone volume ${tx(a)}% → ${tx(b)}%`,
  ],
  [
    /^(K01–K06 会话整组|K01–K06 功能整组)\s*·\s*(\d+)\s*项自定义$/,
    (_m, grp, n) =>
      `${grp === "K01–K06 会话整组" ? "K01–K06 Session Group" : "K01–K06 Function Group"} · ${n} custom`,
  ],
  [
    /^(.+?)\s+·\s+本机\s+(.+)$/,
    (_m, host, ref) => `${tx(host)} · Local ${tx(ref)}`,
  ],
  [
    /^本机\s+(.+)$/,
    (_m, ref) => `Local ${tx(ref)}`,
  ],
  [
    /^官方版\s+(.+)$/,
    (_m, ver) => `Official ${tx(ver)}`,
  ],
  [
    /^实验室版\s+(.+)$/,
    (_m, ver) => `Lab ${tx(ver)}`,
  ],
  [
    /^当前版本\s+(.+)$/,
    (_m, ver) => `Current ${tx(ver)}`,
  ],
  [
    /^上次连接\s*·\s*(.+)$/,
    (_m, ver) => `Last connected · ${tx(ver)}`,
  ],
  [
    /^设置\s*·\s*(.+)$/,
    (_m, rest) => `Settings · ${tx(rest)}`,
  ],
  [
    /^固件\s+(.+)$/,
    (_m, rest) => `Firmware ${tx(rest)}`,
  ],
  [
    /^(.+?)\s+配置$/,
    (_m, name) => `${tx(name)} Config`,
  ],

  // Full-audit dynamic patterns
  [
    /^将替换「(.+?)」的草稿配置。(此层将成为开机默认层。)?$/,
    (_m, name, boot) =>
      `Will replace draft config for '${tx(name)}'.${boot ? " This layer will become the startup default." : ""}`,
  ],
  [
    /^设备设置已保存，布局保存失败，已保留布局草稿。(.+)$/,
    (_m, err) => `Device settings saved, but layout save failed (draft kept). ${tx(err)}`,
  ],
  [
    /^(导入|使用预设|添加)「(.+?)」$/,
    (_m, verb, name) =>
      `${verb === "导入" ? "Import" : verb === "使用预设" ? "Use Preset" : "Add"} '${tx(name)}'`,
  ],
  [
    /^请为「(.+?)」分配至少一个快捷键或动作。$/,
    (_m, name) => `Assign at least one shortcut or action to '${tx(name)}'.`,
  ],
  [
    /^单击保留「(.+?)」$/,
    (_m, name) => `Single-click keeps '${tx(name)}'`,
  ],
  [
    /^停用后由「(.+?)」开机默认启用$/,
    (_m, name) => `When disabled, '${tx(name)}' becomes the startup default`,
  ],
  [
    /^确认更新(.+?)？$/,
    (_m, label) => `Confirm update for ${tx(label)}?`,
  ],
  [
    /^(.+?)更新进度$/,
    (_m, label) => `${tx(label)} update progress`,
  ],
  [
    /^恢复为(.+)$/,
    (_m, base) => `Reset to ${tx(base)}`,
  ],
  [
    /^(.+?)（(默认|暂存|已更换|新增|移除)）$/,
    (_m, text, tag) =>
      `${tx(text)} (${tag === "默认" ? "Default" : tag === "暂存" ? "Staged" : tag === "已更换" ? "Changed" : tag === "新增" ? "New" : "Removed"})`,
  ],
  [
    /^已复制到第\s*(\d+)\s*层，请添加动作$/,
    (_m, n) => `Copied to Layer ${n}; please add an action`,
  ],
  [
    /^第\s*(\d+)\s*步需等待 1–5000 毫秒$/,
    (_m, n) => `Step ${n} delay must be 1–5000 ms`,
  ],
  [
    /^第\s*(\d+)\s*步请选择按键$/,
    (_m, n) => `Step ${n}: please select a key`,
  ],
  [
    /^第\s*(\d+)\s*步\s+(.+)$/,
    (_m, n, rest) => `Step ${n} ${tx(rest)}`,
  ],
  [
    /^(.+?)\s+副本(?:\s+(\d+))?$/,
    (_m, name, i) => `${tx(name)} Copy${i ? " " + i : ""}`,
  ],
  [
    /^插入(.+)$/,
    (_m, label) => `Insert ${tx(label)}`,
  ],
  [
    /^添加(.+)$/,
    (_m, label) => `Add ${tx(label)}`,
  ],
  [
    /^(.+?)\s+功能$/,
    (_m, name) => `${tx(name)} Actions`,
  ],
  [
    /^K08 单击改为(.+)$/,
    (_m, action) => `K08 tap changed to ${tx(action)}`,
  ],
  [
    /^亮度改为\s*(\d+)%$/,
    (_m, pct) => `Brightness changed to ${pct}%`,
  ],
  [
    /^预览不支持此操作：(.+)$/,
    (_m, cmd) => `Action not supported in preview: ${tx(cmd)}`,
  ],

  [
    /^按下\s+(.+)$/,
    (_m, k) => `Press ${tx(k)}`,
  ],

  // General status / unit patterns
  [
    /^电量\s*(\d+)%$/,
    (_m, pct) => `Battery ${pct}%`,
  ],
  [
    /^会话\s*(\d+)$/,
    (_m, n) => `Session ${n}`,
  ],
  [
    /^组合按键\s*(\d+)$/,
    (_m, n) => `Combo Key ${n}`,
  ],
  [
    /^未知按键\s*(.+)$/,
    (_m, k) => `Unknown key ${tx(k)}`,
  ],
  [
    /^启用\s+(.+)$/,
    (_m, name) => `Enable ${tx(name)}`,
  ],
  [
    /^配置\s+(.+)$/,
    (_m, name) => `Configure ${tx(name)}`,
  ],
  [
    /^(.+?)\s+接入$/,
    (_m, name) => `${tx(name)} Integration`,
  ],
  [
    /^允许(.+)$/,
    (_m, action) => `Allow ${tx(action)}`,
  ],
  [
    /^([左右])侧修饰键$/,
    (_m, side) => `${side === "左" ? "Left" : "Right"} modifier`,
  ],
  [
    /^(\d+)\s*\/\s*2048\s*字符$/,
    (_m, n) => `${n} / 2048 chars`,
  ],
  [
    /^(\d+)\s*\/\s*2048\s*字节$/,
    (_m, n) => `${n} / 2048 bytes`,
  ],
  [
    /^(\d+)\s*\/\s*6\s*层$/,
    (_m, n) => `${n} / 6 layers`,
  ],
  [
    /^(\d+)\s*项更新$/,
    (_m, n) => `${n} update${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*项检查$/,
    (_m, n) => `${n} check${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*个对话$/,
    (_m, n) => `${n} chat${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*步宏$/,
    (_m, n) => `${n}-step macro`,
  ],
  [
    /^(\d+)\s*步$/,
    (_m, n) => `${n} step${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*分钟前$/,
    (_m, n) => `${n} min ago`,
  ],
  [
    /^(\d+)\s*小时前$/,
    (_m, n) => `${n} hr ago`,
  ],
  [
    /^(\d+)\s*天前$/,
    (_m, n) => `${n}d ago`,
  ],
  [
    /^(\d+)\s*分钟$/,
    (_m, n) => `${n} min`,
  ],
  [
    /^(\d+)\s*毫秒$/,
    (_m, n) => `${n} ms`,
  ],
  [
    /^通道\s*#?(\d+)$/,
    (_m, n) => `Channel #${n}`,
  ],
  [
    /^已删除「(.+?)」$/,
    (_m, name) => `Deleted '${tx(name)}'`,
  ],
  [
    /^已在预览中打开「(.+?)」$/,
    (_m, name) => `Opened '${tx(name)}' in preview`,
  ],
  [
    /^已请求导出「(.+?)」$/,
    (_m, name) => `Export requested for '${tx(name)}'`,
  ],
  [
    /^模拟打开「(.+?)」$/,
    (_m, name) => `Simulated open '${tx(name)}'`,
  ],
  [
    /^最近操作[　\s]+(.+)$/,
    (_m, action) => `Last action: ${tx(action)}`,
  ],
  [
    /^还可添加\s*(\d+)\s*层$/,
    (_m, n) => `Can add ${n} more layer${n === "1" ? "" : "s"}`,
  ],
  [
    /^共\s*(\d+)\s*步$/,
    (_m, n) => `${n} steps total`,
  ],

  // MacroLab sentence mode ("先按下 Ctrl + C", "然后等待 100 ms", "最后输入 Hello")
  [
    /^(先|然后|最后)(按下 .+|等待 .+|输入 .+)$/,
    (_m, lead, verb) =>
      `${lead === "先" ? "First" : lead === "然后" ? "Then" : "Finally"}, ${tx(verb)}`,
  ],
  // Claude / session count badges & notices
  [
    /^(\d+) 个会话$/,
    (_m, n) => `${n} ${n === "1" ? "session" : "sessions"}`,
  ],
  [
    /^有 (\d+) 个会话文件暂不可读，其余会话可正常使用。$/,
    (_m, n) => `${n} session file(s) are temporarily unreadable; other sessions work normally.`,
  ],
  // DeepSeek & bridge runtime messages
  [
    /^等待 (.+?) 本地桥连接，请查看接入说明$/,
    (_m, name) => `Waiting for ${tx(name)} local bridge connection—see setup instructions`,
  ],
  [
    /^(.+?) 接入端口 (\d+) 已占用$/,
    (_m, name, port) => `${tx(name)} bridge port ${port} is already in use`,
  ],
  // Device HID / transport & runtime action statuses
  [
    /^(.+?) 访问被系统拒绝，请检查 AI Micro Studio 的输入监控权限。若更新或重签名后才出现，请移除旧授权，重新添加应用程序中的 AI Micro Studio 并重启应用。原始错误：(.+)$/,
    (_m, tr, raw) =>
      `${tx(tr)} access was denied by the OS. Check Input Monitoring permission for AI Micro Studio. If this started after an update or re-sign, remove the old entry, re-add AI Micro Studio from Applications, and restart the app. Raw error: ${tx(raw)}`,
  ],
  [
    /^(.+?) 打开被系统拒绝；本版本已启用非独占访问，请保留此错误并核对实际运行版本及输入监控权限。原始错误：(.+)$/,
    (_m, tr, raw) =>
      `${tx(tr)} open was denied by the OS (non-exclusive access is enabled in this build). Keep this error and verify the running version and Input Monitoring permission. Raw error: ${tx(raw)}`,
  ],
  [
    /^(.+?) 打开失败：(.+)$/,
    (_m, tr, raw) => `${tx(tr)} open failed: ${tx(raw)}`,
  ],
  [
    /^连接失败：(.+)$/,
    (_m, err) => `Connection failed: ${tx(err)}`,
  ],
  [
    /^社区 Agent 未启用，请在本机检查插件配置。(.+)$/,
    (_m, err) => `Community Agent is not enabled—check plugin settings on this computer. ${tx(err)}`,
  ],
  [
    /^快捷键已就绪；完成提醒配置失败：(.+)$/,
    (_m, err) => `Shortcuts ready; failed to configure completion alerts: ${tx(err)}`,
  ],
  [
    /^(.+?) 六会话模式已启用，状态以本地桥连接为准$/,
    (_m, name) => `${tx(name)} 6-session mode enabled; status follows the local bridge connection`,
  ],
  [
    /^(.+?) 对应的应用未运行$/,
    (_m, id) => `App for ${tx(id)} is not running`,
  ],
  [
    /^(.+?)：已请求打开对应会话$/,
    (_m, id) => `${tx(id)}: Requested to open matching session`,
  ],
  [
    /^(.+?)：未执行，目标应用不在前台或无法识别$/,
    (_m, id) => `${tx(id)}: Not executed—target app is not in the foreground or could not be recognized`,
  ],
  [
    /^(.+?)：已请求操作当前问题$/,
    (_m, id) => `${tx(id)}: Requested action on current question`,
  ],
  [
    /^(.+?)：已请求滚动当前对话$/,
    (_m, id) => `${tx(id)}: Requested to scroll current conversation`,
  ],
  [
    /^(.+?)：同时按住的普通按键超过 6 个，未执行$/,
    (_m, id) => `${tx(id)}: More than 6 standard keys held simultaneously—not executed`,
  ],
  [
    /^(.+?)：已发送$/,
    (_m, id) => `${tx(id)}: Sent`,
  ],
  [
    /^(.+?)：已请求(.+)$/,
    (_m, id, act) => `${tx(id)}: Requested ${tx(act)}`,
  ],

  // LayerHud knob/joystick tooltips
  [
    /^(旋钮|摇杆)\s+([↻↺↑↓←→按])\s+(.+)$/,
    (_m, ctrl, dir, action) =>
      `${ctrl === "旋钮" ? "Knob" : "Joystick"} ${dir === "按" ? "Press" : dir} ${tx(action)}`,
  ],
  // MacroLab / Sequence type-text step
  [
    /^输入\s+(.+)$/,
    (_m, val) => `Type ${tx(val)}`,
  ],
  // LiveUpdates labNotice + USB warning
  [
    /^(.+?)\s*更新时请勿断开 USB。$/,
    (_m, prefix) => `${tx(prefix)} Do not unplug USB during the update.`,
  ],
  // WorkBuddy UIA adapter runtime status messages
  [
    /^已确认：(.+)$/,
    (_m, label) => `Confirmed: ${tx(label)}`,
  ],
  // DevicePanel update banner, presets agent group, layer replace receipt
  [
    /^发现新版本\s*(.+)$/,
    (_m, v) => `Update available: ${tx(v)}`,
  ],
  [
    /^(.+?)\s+专属功能$/,
    (_m, a) => `${tx(a)} Actions`,
  ],
  [
    /^已替换「(.+?)」$/,
    (_m, n) => `Replaced '${tx(n)}'`,
  ],
  // MacroLab sentence mode prefix + verb (design/MacroLab.tsx)
  [
    /^(先|然后|最后)(按下|等待|打开|输入)$/,
    (_m, seq, verb) => {
      const s = seq === "先" ? "First" : seq === "最后" ? "Finally" : "Then";
      const v = verb === "按下" ? "press" : verb === "等待" ? "wait" : verb === "打开" ? "open" : "type";
      return `${s} ${v}`;
    },
  ],
  // Left/Right modifier keys (src/shortcuts.ts, design/ShortcutLab.tsx)
  [
    /^(左|右)\s+(Ctrl|Shift|Alt|Win|Command|Option|Control|Cmd|Meta)$/,
    (_m, side, key) => `${side === "左" ? "Left" : "Right"} ${key}`,
  ],
  // macOS WorkBuddy AX errors with native AX status code
  [
    /^(.+?)（([^（）]+,\s*AX\s*-?\d+)）$/,
    (_m, reason, ax) => `${tx(reason)} (${ax})`,
  ],
  // Generic option numbering
  [
    /^选项\s*(\d+)$/,
    (_m, n) => `Option ${n}`,
  ],
];
