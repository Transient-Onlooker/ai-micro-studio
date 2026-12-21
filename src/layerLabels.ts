import { stepLabel, type Layer } from "./layers";
import { defaultConfig, type Config, type Binding } from "./model";
import { fromBinding, shortcutLabel } from "./shortcuts";

const defaults = defaultConfig().bindings;
const platform = /Mac/i.test(navigator.platform) ? "macos" : "windows";
// 键盘只保存覆盖项，无法从设备读到 ChatGPT 插件内的自定义动作。
export const pluginLabel="跟随插件";
export const pluginHint="实际功能由 ChatGPT 中的 Codex Micro 插件设置决定，可在此自定义覆盖。";
export function hasPluginDefault(layer:Layer,id:string){
  return layer.agent==="codex-desktop" && /^(K0[7-9]|K1[0-3]|ENC_(CW|CCW|PRESS)|JOY_(UP|DOWN|LEFT|RIGHT))$/.test(id);
}
const compact = (text: string) => text.replace(/左 /g, "").replace(/ \+ /g, "+");

function bindingLabel(action: Binding | undefined, fallback: Binding | undefined) {
  if (!action || action.action === "none") return "未分配";
  if (action.action === "workbuddy-voice") return "按住说话";
  // 只显示内置名称和标准按键名，避免将用户自定义文本带到浮窗。
  if (action.action === "shortcut") {
    const chord = fromBinding(action);
    if (fallback?.action === "shortcut" &&
        JSON.stringify(chord) === JSON.stringify(fromBinding(fallback))) return fallback.name;
    return compact(shortcutLabel(chord, platform));
  }
  const builtin = Object.values(defaults).find(b => b.action === action.action);
  return builtin?.name ?? "应用操作";
}

export function actionLabel(layer: Layer, id: string, config: Config) {
  const steps = layer.keys[id];
  if (steps) {
    if (steps.length > 1) return steps.length + " 步宏";
    if (steps[0]==="off") return "已停用";
    return compact(stepLabel(steps[0], platform));
  }
  if (!layer.agent || /^K0[1-6]$/.test(id)) return "未分配";
  if (layer.agent === "codex-desktop") return hasPluginDefault(layer,id) ? pluginLabel : "未分配";
  const [key, move = "PRESS"] = id.split("_");
  const slot = [layer.agent, key, move.toLowerCase()].join(":");
  return bindingLabel(config.bindings[slot], defaults[slot]);
}
