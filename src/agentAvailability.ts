// 暂停开放的桌面 Agent 保留入口和配置，待平台验收后再恢复启用。
export const visibleAgents: readonly string[] = [
  "codex-desktop", "claude-desktop", "workbuddy", "deepseek", "antigravity", "cursor",
];
export function enabledAgentsFor(platform: string): readonly string[] {
  const agents = ["codex-desktop", "claude-desktop", "workbuddy"];
  // Harness 的桌面接入支持 Windows 和 macOS。
  if (/^(windows|win32)$/i.test(platform)) return [...agents, "deepseek", "antigravity"];
  return /^(macos|darwin)$/i.test(platform) ? [...agents, "deepseek"] : agents;
}
