import {webInfo} from "./webLayers";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { defaultConfig, type Config, type RuntimeStatus, type WorkBuddyIntegration } from "./model";
export const desktop = isTauri();
export const ensureDeepSeekPlugin = (): Promise<import("./agentActivation").PluginPreparation> =>
  desktop ? invoke("ensure_deepseek_plugin") : Promise.reject(Error("请在桌面上位机中启用 DeepSeek"));
// 浏览器仅用于独立预览，绝不把 localStorage 当成桌面配置写入成功。
let preview = defaultConfig();
export async function readConfig(): Promise<Config> {
  return desktop ? invoke("read_config") : structuredClone(preview);
}
export async function saveConfig(config: Config): Promise<Config> {
  if (desktop)
    return invoke("save_config", { config, expectedRevision: config.revision });
  if (config.revision !== preview.revision)
    throw Error("配置已变化，请重新加载");
  preview = { ...structuredClone(config), revision: config.revision + 1 };
  return structuredClone(preview);
}
export async function runtimeStatus(): Promise<RuntimeStatus> {
  const info=webInfo();
  return desktop
    ? invoke("runtime_status")
    : {
        platform: "browser",
        deviceConnected: !!info,
        firmware: info?.firmwareVersion,
        transport: info?"USB":undefined,
        battery: info?.batteryValid?info.batteryPercent:null,
        controlReady: false,
        reason: "网页支持 USB 布局配置，Agent 联动需 Studio",
      };
}

export async function openInputMonitoringSettings(): Promise<void> {
  if (!desktop) throw Error("请在 Mac 桌面应用中打开权限设置");
  return invoke("open_input_monitoring_settings");
}

export async function openAccessibilitySettings(): Promise<void> {
  if (!desktop) throw Error("请在 Mac 桌面应用中打开权限设置");
  return invoke("open_accessibility_settings");
}

export async function workBuddyIntegration(): Promise<WorkBuddyIntegration> {
  return desktop ? invoke("workbuddy_integration") : { directory: "", customPath: false, configured: false, error: null };
}
export async function retryWorkBuddyIntegration(resetDefault = false): Promise<WorkBuddyIntegration> {
  if (!desktop) throw Error("请在桌面软件中配置接入");
  return invoke("retry_workbuddy_integration", { resetDefault });
}
export async function chooseWorkBuddyDirectory(): Promise<WorkBuddyIntegration | null> {
  if (!desktop) throw Error("请在桌面软件中选择目录");
  return invoke("choose_workbuddy_directory");
}

// 串行发送预览与撤销，避免关闭弹窗后旧请求覆盖恢复值。
let brightnessQueue: Promise<void> = Promise.resolve();
export function previewBrightness(owner: string, revision: number, value: number | null): Promise<void> {
  const request = brightnessQueue.catch(() => {}).then(async () => {
    if (!desktop) throw Error("设备未连接，连接后可预览");
    await invoke("preview_brightness", { owner, revision, value });
  });
  brightnessQueue = request;
  return request;
}

export async function previewCue(owner: string, revision: number, kind: string, brightness: number): Promise<void> {
  if (!desktop) throw Error("设备未连接，连接后可预览");
  return invoke("preview_cue", { owner, revision, kind, brightness });
}
export async function cancelCuePreview(owner: string): Promise<void> {
  if (desktop) await invoke("cancel_cue_preview", { owner });
}

export const claudeIntegration = (): Promise<WorkBuddyIntegration> => desktop ? invoke("claude_integration") : Promise.resolve({directory:"",customPath:false,configured:false,error:null});
export const retryClaudeIntegration = (resetDefault=false): Promise<WorkBuddyIntegration> => invoke("retry_claude_integration",{resetDefault});
export const chooseClaudeDirectory = (): Promise<WorkBuddyIntegration|null> => invoke("choose_claude_directory");
export interface ClaudeSnapshot {
  sessions: {id:string; label:string; state:string}[];
  requests: {id:string;session:string;label:string;tool:string}[];
  selectedRequest: string|null;
  lastEvent: string|null;
}
export const claudeStatus = (): Promise<ClaudeSnapshot> => invoke("claude_status");
export const selectClaudeRequest = (request:string): Promise<void> => invoke("select_claude_request",{request});
export interface ClaudeSlotSession { id:string; title:string; project:string; state:string; code:number; updated:number; focusedAt:number; archived:boolean; mapped:boolean }
export interface ClaudeSlots {
  stableSlots?: boolean;
  enabled:boolean; revision:number; source:string|null; sourceManual:boolean; sources:{id:string;label:string}[];
  slots:{index:number;id:string|null;pinned:boolean;session:ClaudeSlotSession|null}[];
  sessions:ClaudeSlotSession[]; waiting:number; selected:string|null; opening:string|null; notice:string|null; error:string|null; running:boolean;
}
export interface ClaudeSlotChange { expectedRevision:number; slot?:number; id?:string|null; pinned?:boolean; enabled?:boolean; source?:string }
export const claudeSlots = (): Promise<ClaudeSlots> => desktop ? invoke("claude_session_slots") : Promise.resolve({
  enabled:true,revision:0,source:null,sourceManual:false,sources:[],slots:Array.from({length:6},(_,index)=>({index,id:null,pinned:false,session:null})),
  sessions:[],waiting:0,selected:null,opening:null,notice:null,error:"浏览器预览，未读取 Claude 会话",running:false,
});
export const configureClaudeSlots = (change:ClaudeSlotChange): Promise<ClaudeSlots> => invoke("configure_claude_slots",{slot:null,id:null,pinned:false,enabled:null,source:null,...change});
export const openClaudeSlot = (index:number,id:string): Promise<void> => invoke("open_claude_slot",{index,id});
export const workbuddySlots = ():Promise<ClaudeSlots> => desktop ? invoke("workbuddy_session_slots") : Promise.resolve({
  enabled:true,revision:0,source:null,sourceManual:false,sources:[],slots:Array.from({length:6},(_,index)=>({index,id:null,pinned:false,session:null})),
  sessions:[],waiting:0,selected:null,opening:null,notice:null,error:"浏览器预览，未读取 WorkBuddy 会话",running:false,
});
export const configureWorkbuddySlots = (change:ClaudeSlotChange):Promise<ClaudeSlots> => invoke("configure_workbuddy_slots",{slot:null,id:null,pinned:false,enabled:null,...change});
export const openWorkbuddySlot = (index:number,id:string):Promise<void> => invoke("open_workbuddy_slot",{index,id});

export const deepseekSlots = ():Promise<ClaudeSlots> => desktop ? invoke("deepseek_session_slots") : claudeSlots().then(s=>({...s,error:"浏览器预览，未读取 DeepSeek 会话"}));
export const configureDeepseekSlots = (change:ClaudeSlotChange):Promise<ClaudeSlots> => invoke("configure_deepseek_slots",{slot:null,id:null,pinned:false,enabled:null,...change});
export const openDeepseekSlot = (index:number,id:string):Promise<void> => invoke("open_deepseek_slot",{index,id});

export const agentSlots = (agent:string):Promise<ClaudeSlots> => desktop ? invoke("agent_session_slots",{agent}) : claudeSlots().then(s=>({...s,error:"浏览器预览，未读取 Agent 会话"}));
export const configureAgentSlots = (agent:string,change:ClaudeSlotChange):Promise<ClaudeSlots> => invoke("configure_agent_slots",{agent,slot:null,id:null,pinned:false,enabled:null,...change});
export const openAgentSlot = (agent:string,index:number,id:string):Promise<void> => invoke("open_agent_slot",{agent,index,id});

export const installAgentPlugin = (agent:"deepseek"|"cursor"):Promise<string> => desktop ? invoke("install_agent_plugin",{agent}) : Promise.reject(Error("请在 Windows 上位机中安装接入插件"));

export const launchCursorAgents = (): Promise<string> => desktop ? invoke("launch_cursor_agents") : Promise.reject(Error("请在桌面上位机中使用 Cursor Agents 启动器"));
