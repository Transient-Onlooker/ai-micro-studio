import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./bridge";
export type AgentKeysMode = "task" | "custom";
export interface NativeBinding { mode: "native" | "keyboard" | "apple_fn" | "disabled" | "consumer" | "wheel"; modifiers: number; keys: number[] }
export interface NativeKeymap { deviceId: string; version: number; revision: number; storageReady: boolean; agentKeysMode?: AgentKeysMode; bindings: NativeBinding[] }
export const nativeBinding = (): NativeBinding => ({ mode: "native", modifiers: 0, keys: [] });
export const defaultNativeBinding = (index: number): NativeBinding => index >= 14 ? { mode: "disabled", modifiers: 0, keys: [] } : nativeBinding();
export const readNativeKeymap = (): Promise<NativeKeymap> => desktop ? invoke("read_native_keymap") : Promise.reject(Error("请在桌面软件中通过 USB 连接设备后读取配置"));
export const saveNativeKeymap = (config: NativeKeymap): Promise<NativeKeymap> => desktop ? invoke("save_native_keymap", { config }) : Promise.reject(Error("浏览器预览不能保存到设备"));
// 前 14 项沿用 v2 顺序；v3/v4 在末尾追加 K01–K06。
export function nativeIndex(control: string, gesture: string): number {
  if (/^K0[1-6]$/.test(control)) return 14 + Number(control.slice(1)) - 1;
  if (/^K(0[7-9]|1[0-3])$/.test(control)) return Number(control.slice(1)) - 7;
  if (control === "JOY") return ({ up: 7, down: 8, left: 9, right: 10 } as Record<string, number>)[gesture] ?? -1;
  if (control === "ENC") return ({ cw: 11, ccw: 12, press: 13 } as Record<string, number>)[gesture] ?? -1;
  return -1;
}
export { modifierOptions, keyOptions } from "./shortcuts";
import { shortcutLabel } from "./shortcuts";
export function bindingLabel(b: NativeBinding): string {
  if(b.mode==="native") return "原有 Codex 功能";
  if(b.mode==="apple_fn") return "Mac Fn（兼容配置）";
  return shortcutLabel(b);
}
export function nativePresets(agentKey = false, version = 2): {id:string;label:string;binding:NativeBinding}[] {
  return [
    agentKey ? {id:"disabled",label:"未分配",binding:defaultNativeBinding(14)} : {id:"native",label:"原有 Codex 功能",binding:nativeBinding()},
    ...(version >= 4 ? [
      ...([[0xe9,"音量增加"],[0xea,"音量降低"],[0xe2,"静音"],[0xcd,"播放 / 暂停"],[0xb5,"下一曲"],[0xb6,"上一曲"]] as const).map(([key,label])=>({id:`consumer-${key}`,label,binding:{mode:"consumer" as const,modifiers:0,keys:[key]}})),
      ...([[1,"向上滚动"],[2,"向下滚动"],[3,"向左滚动"],[4,"向右滚动"]] as const).map(([key,label])=>({id:`wheel-${key}`,label,binding:{mode:"wheel" as const,modifiers:0,keys:[key]}})),
    ] : []),
  ];
}
