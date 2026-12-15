import type { Binding } from "./model";

export const volumeOptions = [
  { action: "volume-up", code: "AudioVolumeUp", name: "音量增加" },
  { action: "volume-down", code: "AudioVolumeDown", name: "音量降低" },
  { action: "volume-mute", code: "AudioVolumeMute", name: "静音／取消静音" },
] as const;
export type VolumeAction = typeof volumeOptions[number]["action"];
export function volumeAction(event: {code?: string; key?: string}): VolumeAction | undefined {
  return volumeOptions.find(item => item.code === event.code || item.code === event.key)?.action;
}
export function volumeBinding(action: VolumeAction): Binding {
  return { action, name: volumeOptions.find(item => item.action === action)!.name,
    key: "", modifiers: [], foregroundOnly: false };
}
export function volumeLabel(action: string) {
  return volumeOptions.find(item => item.action === action)?.name ?? "系统音量";
}
