import catalog from "./keyboard-keys.json";
import type { Binding } from "./model";
export const keyOptions = catalog;
export const modifierOptions = [
  { bit: 1, key: "Ctrl", code: "ControlLeft", side: "左", name: "Ctrl" },
  { bit: 2, key: "Shift", code: "ShiftLeft", side: "左", name: "Shift" },
  { bit: 4, key: "Alt", code: "AltLeft", side: "左", name: "Alt" },
  { bit: 8, key: "Meta", code: "MetaLeft", side: "左", name: "Win" },
  { bit: 16, key: "RightCtrl", code: "ControlRight", side: "右", name: "Ctrl" },
  { bit: 32, key: "RightShift", code: "ShiftRight", side: "右", name: "Shift" },
  { bit: 64, key: "RightAlt", code: "AltRight", side: "右", name: "Alt" },
  { bit: 128, key: "RightMeta", code: "MetaRight", side: "右", name: "Win" },
];
export interface Shortcut { modifiers: number; keys: number[] }
export function modifierLabel(m: typeof modifierOptions[number], platform = "windows") {
  return `${m.side} ${platform === "macos" ? m.name === "Alt" ? "Option" : m.name === "Win" ? "Command" : m.name : m.name}`;
}
export function shortcutLabel(s: Shortcut, platform = "windows") {
  return [...modifierOptions.filter(m => s.modifiers & m.bit).map(m => modifierLabel(m, platform)),
    ...s.keys.map(k => keyOptions.find(v => v.usage === k)?.label ?? `未知按键 ${k}`)].join(" + ") || "请选择按键或修饰键";
}
export function fromBinding(b: Binding): Shortcut {
  return { modifiers: modifierOptions.reduce((n, m) => n | (b.modifiers.includes(m.key) ? m.bit : 0), 0),
    keys: [b.key, ...(b.extraKeys ?? [])].filter(Boolean).map(k => keyOptions.find(v => v.key === k)?.usage ?? 0) };
}
export function toBinding(s: Shortcut): Pick<Binding, "key" | "extraKeys" | "modifiers"> {
  const keys = s.keys.map(k => keyOptions.find(v => v.usage === k)!.key);
  return { modifiers: modifierOptions.filter(m => s.modifiers & m.bit).map(m => m.key), key: keys[0] ?? "", extraKeys: keys.slice(1) };
}
// 录入按物理 code 区分左右和小键盘；松开全部按键才提交，不录成连续宏。
export class ShortcutCapture {
  held = new Set<string>();
  chord: Shortcut = { modifiers: 0, keys: [] };
  releasing = false;
  down(code: string) {
    const modifier = modifierOptions.find(m => m.code === code);
    const key = keyOptions.find(k => k.code === code && code !== "");
    if (!modifier && !key) throw Error("此按键暂不支持，请手动选择支持的按键。");
    if (this.held.has(code)) return;
    if (this.releasing) throw Error("一次只能录入一个同时按下的组合键，请重新录入。");
    if (key && !this.chord.keys.includes(key.usage) && this.chord.keys.length >= 6) throw Error("普通按键最多 6 个。");
    this.held.add(code);
    if (modifier) this.chord.modifiers |= modifier.bit;
    if (key && !this.chord.keys.includes(key.usage)) this.chord.keys.push(key.usage);
  }
  up(code: string): Shortcut | null {
    if (!this.held.delete(code)) return null;
    this.releasing = true;
    if (this.held.size) return null;
    return { modifiers: this.chord.modifiers, keys: [...this.chord.keys] };
  }
}
