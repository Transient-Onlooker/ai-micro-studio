import defaults from "./default-bindings.json";
import type { AgentId, Binding } from "./model";
import { volumeOptions, volumeBinding } from "./volume";

export interface FunctionPreset {
  id: string;
  group: string;
  binding: Binding;
}

// 预设只在用户选择并保存后生效，不覆盖已保存配置。
export function functionPresets(agent: AgentId, platform: string, gesture: string): FunctionPreset[] {
  const command = platform === "macos" ? "Meta" : "Ctrl";
  const result: FunctionPreset[] = [];
  if (platform === "windows" || platform === "macos") for (const option of volumeOptions) {
    result.push({id: option.action, group: "系统音量", binding: volumeBinding(option.action)});
  }
  const add = (id: string, group: string, name: string, key: string, modifiers: string[] = [], foregroundOnly = true) => {
    result.push({ id, group, binding: { name, action: "shortcut", key, modifiers, foregroundOnly } });
  };
  if (agent === "workbuddy") {
    add("wake", "WorkBuddy", "唤起／隐藏 WorkBuddy", "W", ["Shift", "Alt"], false);
    add("new", "WorkBuddy", "新建对话", "N", [command]);
    add("quick-new", "WorkBuddy", "新建快速问答", "N", [command, "Shift"]);
    add("send", "WorkBuddy", "发送", "Enter");
    add("stop", "WorkBuddy", "停止生成", "Escape");
    if (gesture === "press") result.push({ id: "voice", group: "WorkBuddy", binding: {
      name: "麦克风", action: "workbuddy-voice", modifiers: ["Alt"], key: "", foregroundOnly: true,
    } });
    add("voice-toggle", "WorkBuddy", "语音录制开关", "D", [command]);
    add("previous", "WorkBuddy", "上一个会话", "[", [command]);
    add("next", "WorkBuddy", "下一个会话", "]", [command]);
    add("search", "WorkBuddy", "全局搜索", "K", [command]);
    add("find", "WorkBuddy", "对话内查找", "F", [command]);
    add("locate", "WorkBuddy", "定位当前任务", "E", [command, "Shift"]);
    add("settings", "WorkBuddy", "打开设置", ",", [command]);
    add("sidebar", "WorkBuddy", "显示／隐藏侧边栏", "B", [command]);
    add("artifacts", "WorkBuddy", "显示／隐藏作品面板", "B", [command, "Shift"]);
    add("fullscreen", "WorkBuddy", "切换全屏", platform === "macos" ? "F" : "F11", platform === "macos" ? ["Ctrl", "Meta"] : []);
    add("zoom-in", "WorkBuddy", "增大字号", "=", [command]);
    add("zoom-out", "WorkBuddy", "减小字号", "-", [command]);
    add("zoom-reset", "WorkBuddy", "恢复默认字号", "0", [command]);
    add("new-tab", "WorkBuddy", "新建预览标签页", "T", [command]);
    add("close-tab", "WorkBuddy", "关闭预览标签页", "W", [command]);
    add("next-tab", "WorkBuddy", "下一个预览标签页", "Tab", ["Ctrl"]);
    add("previous-tab", "WorkBuddy", "上一个预览标签页", "Tab", ["Ctrl", "Shift"]);
    add("mention", "WorkBuddy", "引用文件或内容", "2", ["Shift"]);
    add("slash", "WorkBuddy", "打开命令菜单", "/");
  }
  if (agent === "antigravity" && platform === "windows") {
    for (const [slot, binding] of Object.entries(defaults.windows)) {
      if (slot.startsWith("antigravity:K")) {
        add(slot, "Antigravity", binding.name, binding.key, binding.modifiers);
      }
    }
  }
  if (agent === "cursor") {
    const group="Cursor";
    add("send",group,"发送","Enter");add("dismiss",group,"退出当前操作","Escape");add("slash",group,"命令菜单","/");
  }
  if (agent === "deepseek") {
    for (const [action,name] of [["deepseek-approve","允许本次请求"],["deepseek-deny","拒绝请求"],["deepseek-cancel","停止当前对话"]] as const) {
      if (gesture==="press") result.push({id:action,group:"DeepSeek Harness",binding:{name,action,modifiers:[],key:"",foregroundOnly:true}});
    }
    add("new","DeepSeek Harness","新建对话","N",[command]);
    add("send","DeepSeek Harness","发送","Enter");
    add("slash","DeepSeek Harness","命令菜单","/");
    add("search","DeepSeek Harness","搜索会话","K",[command]);
  }
  if (agent === "claude-desktop") {
    result.push({id:"activate",group:"Claude Code",binding:{name:"唤起 Claude Code",action:"claude-activate",modifiers:[],key:"",foregroundOnly:false}});
    add("new","Claude Code","新建对话","N",[command]);
    add("send","Claude Code","发送","Enter");
    add("stop","Claude Code","停止生成","Escape");
    if (gesture === "press") add("voice","Claude Code","Claude 语音","D",[command]);
    add("previous","Claude Code","上一个对话","Tab",["Ctrl","Shift"]);
    add("next","Claude Code","下一个对话","Tab",["Ctrl"]);
    add("sidebar","Claude Code","显示／隐藏侧边栏","B",[command]);
    add("fullscreen","Claude Code","切换全屏",platform === "macos" ? "F" : "F11",platform === "macos" ? ["Ctrl","Meta"] : []);
    add("zoom-in","Claude Code","增大字号","=",[command]);
    add("zoom-out","Claude Code","减小字号","-",[command]);
    add("zoom-reset","Claude Code","恢复默认字号","0",[command]);
    add("model","Claude Code","打开模型菜单","I",[command,"Shift"]);
    add("effort","Claude Code","打开思考力度菜单","E",[command,"Shift"]);
    add("permission-mode","Claude Code","打开权限模式菜单","M",[command,"Shift"]);
    add("diff","Claude Code","显示／隐藏差异面板","D",[command,"Shift"]);
    add("browser","Claude Code","显示／隐藏浏览器面板","B",[command,"Shift"]);
    add("terminal","Claude Code","显示／隐藏终端","`",["Ctrl"]);
    add("shortcuts","Claude Code","查看快捷键","/",[command]);
    if (gesture === "press") for (const [id,name] of [["approve","批准选中的请求"],["deny","拒绝选中的请求"]] as const)
      result.push({id,group:"Claude Code",binding:{name,action:`claude-${id}`,key:"",modifiers:[],foregroundOnly:true}});
  }
  if (agent === "claude-desktop" && gesture === "press") {
    result.push({id:"ime-voice",group:"通用功能",binding:{name:"输入法语音",action:"ime-voice",modifiers:[],key:"",foregroundOnly:true}});
  }
  add("select-all", "通用功能", "全选", "A", [command]);
  add("copy", "通用功能", "复制", "C", [command]);
  add("paste", "通用功能", "粘贴", "V", [command]);
  add("cut", "通用功能", "剪切", "X", [command]);
  add("undo", "通用功能", "撤销", "Z", [command]);
  add("redo", "通用功能", "重做", "Z", [command, "Shift"]);
  add("backspace", "通用功能", "删除／退格", "Backspace");
  add("delete", "通用功能", "向后删除", "Delete");
  add("newline", "通用功能", "换行", "Enter", ["Shift"]);
  for (const [id, name] of [["scroll-up", "向上浏览"], ["scroll-down", "向下浏览"]] as const) {
    result.push({ id, group: "通用功能", binding: { name, action: id, modifiers: [], key: "", foregroundOnly: true } });
  }
  for (const [key, name] of [["ArrowUp", "上"], ["ArrowDown", "下"], ["ArrowLeft", "左"], ["ArrowRight", "右"]]) {
    add(key, "通用功能", `光标${name}移`, key);
    add(`select-${key}`, "通用功能", `向${name}选择文字`, key, ["Shift"]);
  }
  add("home", "通用功能", "行首", platform === "macos" ? "ArrowLeft" : "Home", platform === "macos" ? ["Meta"] : []);
  add("end", "通用功能", "行尾", platform === "macos" ? "ArrowRight" : "End", platform === "macos" ? ["Meta"] : []);
  add("page-up", "通用功能", "向上翻页", "PageUp");
  add("page-down", "通用功能", "向下翻页", "PageDown");
  add("tab", "通用功能", "下一个控件", "Tab");
  add("back-tab", "通用功能", "上一个控件", "Tab", ["Shift"]);
  return result;
}

const softwareGroups: Partial<Record<AgentId, string>> = {
  workbuddy: "WorkBuddy",
  "claude-desktop": "Claude Code",
  deepseek: "DeepSeek Harness",
  antigravity: "Antigravity",
};

export function editorGroups(agent: AgentId) {
  const software = softwareGroups[agent];
  return software ? [`${software} 功能`, "系统与多媒体"] : undefined;
}

export function editorPresets(agent: AgentId, platform: string, gesture: string): FunctionPreset[] {
  const all = functionPresets(agent, platform, gesture);
  const softwareGroup = softwareGroups[agent];
  if (!softwareGroup) return all.filter(p => p.binding.action !== "shortcut");
  const editorGroup = `${softwareGroup} 功能`;
  // 只展示软件自身快捷键；通用编辑/光标/滚动和 Hook 操作不冒充软件快捷键。
  // Shift+Enter 在 WorkBuddy 官方目录中对应“输入时换行”，单独保留。
  const names: Record<string,string> = agent === "workbuddy" ? {
    send: "发送消息", stop: "停止生成", previous: "上一个任务", next: "下一个任务",
    locate: "定位当前任务", find: "对话内搜索", search: "全局搜索",
    voice: "语音录制开关（按住说话）", newline: "输入时换行",
  } : agent === "claude-desktop" ? {send: "发送消息", voice: "语音录制开关"} : {};
  const result: FunctionPreset[] = [];
  for (const preset of all) {
    const isSoftware = preset.group === softwareGroup && (agent !== "claude-desktop" || preset.binding.action === "shortcut");
    const isNewline = agent === "workbuddy" && preset.id === "newline";
    const isSystem = preset.group === "系统音量" || preset.id === "ime-voice" ||
      ((agent === "deepseek" || agent === "antigravity") && preset.binding.action.startsWith("scroll-"));
    if (isSoftware || isNewline || isSystem) result.push({
      ...preset, group: isSystem ? "系统与多媒体" : editorGroup,
      binding: {...preset.binding, name: names[preset.id] ?? preset.binding.name},
    });
  }
  if (platform === "windows" || platform === "macos") for (const [action,name] of [
    ["media-play-pause","播放／暂停"],["media-previous","上一曲"],["media-next","下一曲"],
  ] as const) result.push({id:action,group:"系统与多媒体",binding:{name,action,key:"",modifiers:[],foregroundOnly:false}});
  return result.sort((a,b)=>Number(a.group!==editorGroup)-Number(b.group!==editorGroup));
}

export function presetForBinding(binding: Binding, presets: FunctionPreset[]): string {
  if (binding.action === "none") return "none";
  const modifiers = [...binding.modifiers].sort().join("+");
  return presets.find(({ binding: candidate }) => candidate.action === binding.action &&
    candidate.key === binding.key && (candidate.foregroundOnly !== false) === (binding.foregroundOnly !== false) && !(binding.extraKeys?.length) && [...candidate.modifiers].sort().join("+") === modifiers)?.id
    ?? (binding.action === "workbuddy-voice" ? "voice" : "custom");
}
