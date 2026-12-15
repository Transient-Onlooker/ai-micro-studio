import defaultBindings from "./default-bindings.json";
export const agents = [
  { id: "codex-desktop", name: "Codex", short: "C", cls: "codex", sub: "桌面应用" },
  { id: "claude-desktop", name: "Claude Code", short: "C", cls: "claude", sub: "桌面 Code 会话" },
  { id: "workbuddy", name: "WorkBuddy", short: "W", cls: "wb", sub: "桌面应用" },
  { id: "deepseek", name: "DeepSeek Harness", short: "D", cls: "deepseek", sub: "桌面会话" },
  { id: "antigravity", name: "Antigravity", short: "G", cls: "antigravity", sub: "桌面快捷键" },
  { id: "cursor", name: "Cursor", short: "C", cls: "cursor", sub: "Agent 对话" },
  // 保留旧配置身份，首页仅显示 visibleAgents 中的桌面应用。
  { id: "claude-cli", name: "Claude Code CLI", short: ">_", cls: "claude", sub: "终端应用" },
  { id: "codex-cli", name: "Codex CLI", short: ">_", cls: "codex", sub: "终端应用" },
] as const;
export type AgentId = (typeof agents)[number]["id"];
export type CommunityId = `community-${string}`;
export { enabledAgentsFor, visibleAgents } from "./agentAvailability";
export interface Binding {
  name: string;
  action: "none" | "shortcut" | "ime-voice" | "workbuddy-voice" | "scroll-up" | "scroll-down" | "claude-activate" | "claude-approve" | "claude-deny" | "volume-up" | "volume-down" | "volume-mute" | "media-play-pause" | "media-previous" | "media-next" | "deepseek-approve" | "deepseek-deny" | "deepseek-cancel";
  modifiers: string[];
  key: string;
  extraKeys?: string[];
  foregroundOnly?: boolean;
}
export interface Cues {
  brightness: number;
  sound: boolean;
  completion: boolean;
  attention: boolean;
  failure: boolean;
  visual: boolean;
}
export interface Config {
  schemaVersion: 1;
  workbuddyLayoutVersion?: number;
  revision: number;
  activeAgentId: AgentId | CommunityId | null;
  bindings: Record<string, Binding>;
  cues: Cues;
  theme: "light" | "dark";
}
export interface RuntimeStatus {
  platform: string;
  accessibilityGranted?: boolean | null;
  accessibilityPermissions?: { axTrusted: boolean; cgPostEvent: boolean; applicationPath: string } | null;
  deviceConnected: boolean;
  battery: number | null;
  deviceBrightness?: number | null;
  controlReady: boolean;
  reason: string;
  connectionIssue?: "hid-access-blocked" | "device-not-ready" | "device-disconnected" | "device-timeout" | "connection-failed" | null;
  connectionDetails?: string | null;
  transport?: string | null;
  firmware?: string | null;
  nativeAvailable?: boolean;
  lastAction?: string | null;
  notificationReady?: boolean;
  extendedCues?: boolean;
  completionCount?: number;
}
export const emptyBinding = (): Binding => ({
  name: "",
  action: "none",
  modifiers: [],
  key: "A",
  foregroundOnly: true,
});
export const defaultConfig = (): Config => ({
  schemaVersion: 1,
  workbuddyLayoutVersion: 1,
  revision: 0,
  activeAgentId: null,
  bindings: structuredClone(defaultBindings[/Mac/i.test(navigator.platform) ? "macos" : "windows"]) as Record<string, Binding>,
  cues: {
    brightness: 70,
    sound: true,
    completion: true,
    attention: true,
    failure: false,
    visual: true,
  },
  theme: "light",
});
export const positions = [
  "ENC",
  "K01",
  "K02",
  "JOY",
  "K03",
  "K04",
  "K05",
  "K06",
  "K07",
  "K08",
  "K09",
  "K10",
  "TOUCH",
  "K11",
  "K12",
  "K13",
];
export const controlNames: Record<string, string> = {
  ENC: "左上旋钮",
  JOY: "摇杆",
  TOUCH: "触摸区",
};
export const gestures: Record<string, [string, string][]> = {
  ENC: [
    ["cw", "顺时针"],
    ["ccw", "逆时针"],
    ["press", "按下"],
  ],
  JOY: [
    ["up", "上"],
    ["down", "下"],
    ["left", "左"],
    ["right", "右"],
  ],
  TOUCH: [["tap", "轻触"]],
};
export interface WorkBuddyIntegration {
  directory: string;
  customPath: boolean;
  notice?: string | null;
  configured: boolean;
  error: string | null;
}
