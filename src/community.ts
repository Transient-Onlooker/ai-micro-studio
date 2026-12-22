import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { validCommunityId } from "./compactLayout";
import { desktop } from "./bridge";
import { type CommunityId } from "./model";

export const actionNames = {
  sessions: "会话列表", sessionStatus: "会话状态", openSession: "打开会话",
  newSession: "新建会话", activate: "唤起窗口", approve: "批准请求", deny: "拒绝请求",
  cancel: "停止任务", send: "发送消息", keyEvents: "按下与松开", encoder: "旋钮事件",
  joystick: "摇杆事件", notify: "声光提醒",
};
export type Capability = keyof typeof actionNames;
export const permissions = {
  approve: "批准当前会话的待处理请求，可能允许工具执行操作。",
  deny: "拒绝当前会话的待处理请求。",
  cancel: "停止当前会话中正在执行的任务。",
  send: "发送当前会话输入框里的内容。",
  keyEvents: "把已分配功能键的按下、松开交给插件处理。",
  encoder: "把已分配的旋钮操作交给插件处理。",
  joystick: "把已分配的摇杆方向交给插件处理。",
  notify: "允许插件请求灯光或声音提醒。",
};
export type Permission = keyof typeof permissions;
export type Manifest = {
  id: string;
  name: string;
  version: string;
  author: string;
  sdkVersion: "0.2";
  capabilities: Partial<Record<Capability, boolean>> & { sessions: true };
};
export interface PluginInfo {
  runtime: "native" | "external";
  symbol?: string | null;
  color?: string | null;
  setup?: string | null;
  options: Record<string,{label:string;values:string[]}>;
}
export interface CommunitySettings {
  options?: Record<string,string>;
  bindings: Record<string, string>;
  grants: string[];
}
export interface CommunityEntry extends CommunitySettings {
  studio?: PluginInfo;
  manifest: Manifest;
  live: boolean;
  notice: string | null;
  slots: (null | { id: string; title: string; project: string; code: number })[];
  selected: string | null;
  revision: number;
}
export const openClaw: Manifest = {
  id: "openclaw", name: "OpenClaw", version: "0.2.0", author: "Community",
  sdkVersion: "0.2", capabilities: { sessions: true, sessionStatus: true, openSession: true },
};

export const communityId = (id: string): CommunityId => `community-${id}`;
const validLabel = (value: unknown) => typeof value === "string" && value.trim() === value &&
  [...value].length > 0 && [...value].length <= 64 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
const onlyKeys = (o: unknown, keys: string[]) =>
  !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every(key => keys.includes(key));

// 导入只接收描述信息，预览不读取任何外部图片、脚本或地址。桌面保存还需通过后台校验。
export function readManifest(source: string): Manifest {
  if (new TextEncoder().encode(source).length > 16384) throw Error("描述文件不能超过 16 KB");
  let m;
  try { m = JSON.parse(source.replace(/^\uFEFF/, "")); }
  catch { throw Error("JSON 格式有误，请检查引号、逗号和括号"); }
  if (!onlyKeys(m, Object.keys(openClaw))) throw Error("只接受包含名称、作者、版本、ID 和能力的描述文件");
  if (typeof m.id !== "string" || !validCommunityId(m.id)) {
    throw Error("请使用未被内置 Agent 占用的 ID，以小写字母开头，最多 48 个小写字母、数字或短横线");
  }
  if (!validLabel(m.name) || !validLabel(m.author)) throw Error("名称和作者必须为 1 至 64 个字符，首尾不能有空格");
  if (m.sdkVersion !== "0.2") throw Error("请使用 SDK 0.2 的描述文件");
  if (typeof m.version !== "string" || m.version.length > 64 ||
      !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/.test(m.version)) {
    throw Error("版本号应使用 1.0.0 这样的格式");
  }
  if (!onlyKeys(m.capabilities, Object.keys(actionNames)) || m.capabilities.sessions !== true ||
    Object.values(m.capabilities).some(enabled => typeof enabled !== "boolean")) {
    throw Error("请检查插件能力声明，必须支持会话列表，且所有能力均为布尔值");
  }
  return m;
}

export const actionsFor = (manifest: Manifest, control: string) => {
  const trigger = control.startsWith("ENC_") ? "encoder" : control.startsWith("JOY_") ? "joystick" : "keyEvents";
  const choices: Capability[] = ["newSession", "activate", "approve", "deny", "cancel", "send", trigger];
  return choices.filter(action => manifest.capabilities[action]);
};

export async function pairingInfo(id: string) {
  if (!desktop) throw Error("请在桌面上位机中配对插件");
  const data = await invoke<{agentId: string; port: number; token: string}>("community_pair", { id });
  return JSON.stringify({ agentId: data.agentId, port: data.port, token: data.token });
}

export function useCommunity(active: string | null) {
  const [entries, setEntries] = useState<CommunityEntry[]>([]);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!desktop) return;
    const current = ++sequence.current;
    try {
      const result = await invoke<CommunityEntry[]>("community_list");
      if (current === sequence.current) {
        setEntries(result);
        setError("");
      }
    } catch (e) {
      if (current === sequence.current) setError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = active?.startsWith("community-") ? setInterval(refresh, 1000) : undefined;
    return () => { sequence.current++; clearInterval(timer); };
  }, [active, refresh]);

  async function register(manifest: Manifest) {
    if (entries.some(entry => entry.manifest.id === manifest.id)) throw Error("这个 Agent 已添加，可直接打开配置");
    const entry: CommunityEntry = desktop ? await invoke("community_register", { manifest }) : {
      manifest, live: false, notice: null, selected: null, slots: [], bindings: {}, grants: [], revision: 0,
    };
    sequence.current++;
    setEntries(previous => [...previous.filter(x => x.manifest.id !== manifest.id), entry]);
  }
  async function configure(id: string, expectedRevision: number, settings: CommunitySettings) {
    const entry = desktop ? await invoke<CommunityEntry>("community_configure", {
      id, expectedRevision, ...settings
    }) : undefined;
    sequence.current++;
    setEntries(previous => previous.map(item => item.manifest.id !== id ? item :
      entry ?? { ...item, ...settings, revision: expectedRevision + 1 }));
  }
  async function remove(id: string) {
    if (active === communityId(id)) throw Error("请先停用这个 Agent");
    if (desktop) await invoke("community_remove", { id });
    sequence.current++;
    setEntries(previous => previous.filter(item => item.manifest.id !== id));
    await refresh();
  }
  return { entries, error, refresh, register, configure, remove };
}
