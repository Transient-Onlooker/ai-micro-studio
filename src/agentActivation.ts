import type { Config } from "./model";
import { enabledAgentsFor } from "./agentAvailability";

export interface PluginPreparation { installed: boolean; message: string }

// 仅启用 DeepSeek 的操作准备插件；安装失败时不保存开关或替换当前 Agent。
export async function saveWithAgentSetup(
  current: Config, next: Config, desktop: boolean,
  ensure: () => Promise<PluginPreparation>, save: (next: Config) => Promise<Config>,
  preparing: () => void, platform: string,
  communityIds: readonly string[] = [],
): Promise<{ config: Config; preparation?: PluginPreparation }> {
  const community = next.activeAgentId?.startsWith("community-") &&
    communityIds.includes(next.activeAgentId.slice("community-".length));
  if (next.activeAgentId && !community && !enabledAgentsFor(platform).includes(next.activeAgentId)) {
    throw Error("该 Agent 暂未开放");
  }
  let preparation: PluginPreparation | undefined;
  if (desktop && current.activeAgentId !== "deepseek" && next.activeAgentId === "deepseek") {
    preparing();
    preparation = await ensure();
  }
  return { config: await save(next), preparation };
}
