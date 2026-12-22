import { encodeCompact, extensionAgent } from "./compactLayout";
import { keyOptions, shortcutLabel, type Shortcut } from "./shortcuts";

export const agentNames = {
  "codex-desktop": "Codex",
  workbuddy: "WorkBuddy",
  "claude-desktop": "Claude Code",
  deepseek: "DeepSeek Harness",
  "": "通用快捷键",
};
export type LayerAgent = keyof typeof agentNames | import("./model").CommunityId;
export function agentLabel(id:LayerAgent) {
  if(id==="community-openclaw")return "OpenClaw";
  return id.startsWith("community-")?id.slice(10):agentNames[id as keyof typeof agentNames];
}
// 这里只描述 Agent 联动的运行条件，不限制键盘本地执行的快捷键。
export const needsStudioForAgent = (agent: LayerAgent) => !!agent && agent !== "codex-desktop";
export type Steps = (number | string)[];
export interface Layer {
  name: string;
  agent: LayerAgent;
  enabled: boolean;
  sessions: boolean;
  color: string;
  keys: Record<string, Steps>;
}
export interface Layout {
  v: 1;
  brightness: number;
  follow: boolean;
  remind: boolean;
  layers: Layer[];
}

export {maxLayoutBytes} from "./compactLayout";
export const maxMacroSteps = 16;
export const bytes = (s: string) => new TextEncoder().encode(s).length;
const byteHex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
export function encodeChord({ modifiers, keys }: Shortcut) {
  return [modifiers, ...keys].map(byteHex).join("").padEnd(14, "0");
}
export function decodeChord(s: string): Shortcut {
  const [modifiers, ...keys] = (s.match(/../g) ?? []).map(pair => parseInt(pair, 16));
  return { modifiers, keys: keys.filter(Boolean) };
}
export const media: Record<string, string> = { "vol+": "增加音量", "vol-": "降低音量", mute: "静音切换",
  "play-pause": "播放 / 暂停",
  "previous": "上一首",
  "next": "下一首",
  "bright+": "提高屏幕亮度",
  "bright-": "降低屏幕亮度",
  "wheel-up": "向上滚动",
  "wheel-down": "向下滚动",
  "wheel-left": "向左滚动",
  "wheel-right": "向右滚动",
  "lock-win": "锁屏 (Windows)",
  "shot-win": "截图 (Windows)",
  "lock-mac": "锁屏 (macOS)",
  "shot-mac": "截图 (macOS)",
  "sleep": "电脑睡眠",
};
export const systemOptions=(platform:string)=>Object.entries(media)
  .filter(([id])=>!id.endsWith(platform==="macos"?"-win":"-mac"));
export function stepLabel(step: string | number, platform: string) {
  if (typeof step === "number") return "等待 " + step + " ms";
  if (Object.hasOwn(media, step)) return media[step];
  if (step === "off") return "停用";
  if (step.startsWith("host:")) return "本机动作";
  return shortcutLabel(decodeChord(step), platform);
}
export const inputNames: Record<string, string> = {
  ENC_CW: "旋钮顺时针", ENC_CCW: "旋钮逆时针", ENC_PRESS: "旋钮按下",
  JOY_UP: "摇杆上", JOY_DOWN: "摇杆下", JOY_LEFT: "摇杆左", JOY_RIGHT: "摇杆右",
};
export function controlLabel(id: string) {
  const [key, gesture] = id.split(":");
  return (inputNames[key] ?? key) + (gesture === "double" ? " 双击" : gesture === "hold" ? " 长按" : "");
}

export function layerPresets(platform: string): Layer[] {
  const profile = (agent: LayerAgent, name: string, color: string, keys: Layer["keys"] = {}): Layer =>
    ({ name, agent, color, enabled: true, sessions: !!agent, keys });
  const mac = platform === "macos";
  const press = (key: number, modifiers = 0) => [encodeChord({ modifiers, keys: [key] })];
  const edit = (key: number) => press(key, mac ? 8 : 1);
  return [
    profile("codex-desktop", "Codex", "#FFFFFF"),
    profile("workbuddy", "WorkBuddy", "#4294FF"),
    profile("claude-desktop", "Claude Code", "#EF8854"),
    profile("", "办公快捷键", "#22BF95", {
      K01: edit(6), K02: edit(25), K03: edit(29), K04: mac ? press(29, 10) : edit(28),
      K05: edit(4), K06: edit(9), K07: edit(27), K08: edit(22), K09: press(41),
      K10: press(42), K11: press(43), K12: edit(17), K13: press(40),
      ENC_CCW: ["vol-"], ENC_CW: ["vol+"], ENC_PRESS: ["mute"],
      JOY_UP: press(82), JOY_DOWN: press(81), JOY_LEFT: press(80), JOY_RIGHT: press(79),
    }),
    profile("", "自定义快捷键", "#A88DF7"),
    profile("deepseek", "DeepSeek Harness", "#4D6BFE"),
  ];
}
export const initialLayout = (): Layout => ({
  v: 1, brightness: 86, follow: false, remind: true, layers: [layerPresets("windows")[0]],
});

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function record(value: unknown, allowed?: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value), "文件结构不正确。");
  if (allowed) check(Object.keys(value).every(key => allowed.includes(key)), "文件中有无法识别的字段。");
}
function verifySteps(raw: unknown, id: string): Steps {
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= maxMacroSteps,
    controlLabel(id) + " 需要 1–16 个动作。");
  if (raw.length === 1 && typeof raw[0] === "string" &&
    (raw[0] === "off" || /^host:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw[0]))) return [raw[0]];
  if (raw.length === 1 && typeof raw[0] === "string" && Object.hasOwn(media, raw[0])) return [raw[0]];
  let presses = 0;
  const steps = raw.map((step: unknown) => {
    if (typeof step === "number") {
      check(Number.isInteger(step) && step >= 1 && step <= 5000, controlLabel(id) + " 的延时需为 1–5000 毫秒。");
      return step;
    }
    check(typeof step === "string" && /^[0-9a-fA-F]{14}$/.test(step), controlLabel(id) + " 的按键数据无效。");
    const chord = decodeChord(step);
    check((chord.modifiers || chord.keys.length) && chord.keys.every(k => keyOptions.some(o => o.usage === k)) &&
      new Set(chord.keys).size === chord.keys.length && encodeChord(chord) === step.toUpperCase(),
      controlLabel(id) + " 需选择有效的组合键。");
    presses++;
    return step.toUpperCase();
  });
  check(presses, controlLabel(id) + " 的宏至少需要一次按键。");
  return steps;
}

// 导入、导出、持久化草稿和保存前预览复用同一份白名单。仅带设备字段，不序列化本机动作正文。
function parseLayer(value: unknown, editing: boolean): Layer {
  record(value, ["name","agent","enabled","sessions","color","keys"]);
  const { name, agent, enabled, sessions, color, keys: raw } = value;
  check(typeof name === "string" && name.length <= 48 && !/[\u0000-\u001f\u007f-\u009f]/.test(name) &&
    (editing || (name.trim() && bytes(name) <= 48)),
    "层名称不能为空，最多 48 字节（约 16 个汉字）。");
  check(typeof agent === "string" && (Object.hasOwn(agentNames, agent) || extensionAgent(agent)), "当前版本不支持该 Agent。");
  check(typeof enabled === "boolean" && typeof sessions === "boolean", "层模式无效。");
  check(typeof color === "string" && /^#[a-f0-9]{6}$/i.test(color), "请设置有效的层识别色。");
  record(raw);
  const keys: Layer["keys"] = {};
  for (const id of Object.keys(raw).sort()) {
    check(/^K(0[1-9]|1[0-3])(?::double|:hold)?$/.test(id) || Object.hasOwn(inputNames, id), "文件包含不支持的键位。");
    keys[id] = verifySteps(raw[id], id);
  }
  check(editing || agent || sessions || !enabled || Object.values(keys).some(v => v[0] !== "off"), "请为「" + name + "」分配至少一个快捷键或动作。");
  return { name, agent: agent as LayerAgent, enabled, sessions, color: color.toUpperCase(), keys };
}
export function checkedLayer(value: unknown): Layer { return parseLayer(value, false); }
function parseLayout(raw: unknown, editing: boolean): Layout {
  record(raw, ["v","brightness","follow","remind","layers"]);
  const { v, brightness, follow, remind } = raw;
  check(v === 1 && typeof brightness === "number" && Number.isInteger(brightness) && brightness >= 0 && brightness <= 100 &&
    typeof follow === "boolean" && typeof remind === "boolean", "版本或全局设置不兼容。");
  check(Array.isArray(raw.layers) && raw.layers.length >= 1 && raw.layers.length <= 6, "请保留 1–6 层布局。");
  const layers = raw.layers.map(layer => parseLayer(layer, editing));
  check(layers[0].enabled, "开机第一层必须启用。");
  const agents = layers.map(l => l.agent).filter(Boolean);
  check(new Set(agents).size === agents.length, "同一 Agent 只能绑定一层。");
  const layout: Layout = { v, brightness, follow, remind, layers };
  if (!editing) encodeCompact(layout);
  return layout;
}
export function checkedLayout(raw: unknown): Layout { return parseLayout(raw, false); }
// 仅用于本机编辑草稿，允许正在输入的名称、尚未改键的空白层及超额宏。
// 文件、设备和导出不使用此路径，均需重新通过完整校验。
export function checkedDraft(raw: unknown): Layout { return parseLayout(raw, true); }

export type FileKind = "layer" | "backup";
export function exportFile(kind: FileKind, data: Layer | Layout, platform: string) {
  const content = kind === "layer" ? checkedLayer(data) : checkedLayout(data);
  return JSON.stringify({ device: "AI Micro", version: 1, kind, platform, content }, null, 2);
}
// 只允许转换旧版网页导出的结构化按键。遇到无法还原的动作整层拒绝，不静默替换。
function legacyCodex(raw:unknown):Layer{
  record(raw,["version","revision","agentKeysMode","bindings"]);
  const {version,revision,agentKeysMode,bindings}=raw;
  check(typeof version==="number"&&Number.isInteger(version)&&version>=1&&version<=4&&
    typeof revision==="number"&&Number.isInteger(revision)&&revision>=0&&revision<=0xffffffff&&
    Array.isArray(bindings)&&bindings.length===[0,7,14,20,20][version],"旧键位版本与按键数量不匹配。");
  check(version<3?agentKeysMode===undefined:agentKeysMode==="custom"||agentKeysMode==="task","旧版会话键模式无效。");
  const ids=["K07","K08","K09","K10","K11","K12","K13","JOY_UP","JOY_DOWN","JOY_LEFT","JOY_RIGHT",
    "ENC_CW","ENC_CCW","ENC_PRESS","K01","K02","K03","K04","K05","K06"];
  const layer=initialLayout().layers[0];
  layer.sessions=agentKeysMode!=="custom";
  const volume:Record<number,string>={233:"vol+",234:"vol-",226:"mute",205:"play-pause",181:"next",182:"previous"};
  bindings.forEach((item,i)=>{
    record(item,["mode","modifiers","keys"]);
    const {mode,modifiers,keys}=item,id=ids[i];
    check(typeof modifiers==="number"&&Number.isInteger(modifiers)&&modifiers>=0&&modifiers<=255&&
      Array.isArray(keys)&&keys.every(k=>typeof k==="number"&&Number.isInteger(k)),"旧键位数据无效。");
    if(mode==="native"&&i<14&&!modifiers&&!keys.length)return;
    if(mode==="disabled"&&i>=14&&!modifiers&&!keys.length){
      if(!layer.sessions)layer.keys[id]=["off"];
      return;
    }
    if(mode==="keyboard"&&keys.length<=6&&keys.every(k=>k>=4&&k<=101)){
      layer.keys[id]=[encodeChord({modifiers,keys})];return;
    }
    if(version===4&&mode==="consumer"&&!modifiers&&keys.length===1&&volume[keys[0]]){
      layer.keys[id]=[volume[keys[0]]];return;
    }
    if(version===4&&mode==="wheel"&&!modifiers&&keys.length===1&&[1,2,3,4].includes(keys[0])){
      layer.keys[id]=[["wheel-up","wheel-down","wheel-left","wheel-right"][keys[0]-1]];return;
    }
    throw Error(controlLabel(id)+" 的旧动作无法完整迁移，请保留原文件并重新配置该键。");
  });
  return checkedLayer(layer);
}
export function importFile(kind: FileKind, source: string) {
  check(bytes(source) <= 256 * 1024, "文件过大，请使用 Studio 导出的 JSON 文件。");
  let raw: unknown;
  try { raw = JSON.parse(source.replace(/^\uFEFF/, "")); }
  catch { throw new Error("无法解析配置，请选择有效的 JSON 文件。"); }
  record(raw, ["device","version","kind","platform","content"]);
  check(raw.device === "AI Micro" && raw.version === 1 && typeof raw.platform === "string" &&
    ["windows","macos","browser","linux"].includes(raw.platform), "设备型号、系统或文件版本不兼容。");
  if(raw.kind==="codex-keymap"){
    check(kind==="layer","旧版键位请通过「导入或替换层」打开，不能用作整机备份。");
    return {kind,platform:raw.platform,content:legacyCodex(raw.content)} as const;
  }
  check(raw.kind === kind, kind === "layer" ? "请选择单层配置文件。整机备份需从「恢复全部配置」打开。" : "请选择整机备份。单层文件需从「添加层」打开。");
  return kind === "layer"
    ? { kind, platform: raw.platform, content: checkedLayer(raw.content) } as const
    : { kind, platform: raw.platform, content: checkedLayout(raw.content) } as const;
}
export function sameLayout(a: Layout, b: Layout) {
  // WebView 和固件的键名顺序可能不同，比较时忽略字段顺序。
  const canonical = (value: Layout) => JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
  return canonical(a) === canonical(b);
}
export function targetFor(layers: Layer[], next: Layer) {
  const duplicate = next.agent ? layers.findIndex(l => l.agent === next.agent) : -1;
  return duplicate !== -1 ? duplicate : layers.length < 6 ? layers.length : -1;
}
export function placeLayer(layers: Layer[], next: Layer, index: number) {
  check(index >= 0 && index <= layers.length && index < 6, "请选择要替换的层。");
  const target = targetFor(layers, next);
  check(!next.agent || target === layers.length || target === -1 || index === target,
    "此 Agent 已绑定，请选择已有的位置。");
  const updated = [...layers];
  updated[index] = index === 0 ? { ...next, enabled: true } : next;
  return updated;
}
export function reorder(layers: Layer[], from: number, to: number) {
  const updated = [...layers];
  check(from >= 0 && from < layers.length && to >= 0 && to < layers.length, "目标层不存在。");
  const [item] = updated.splice(from, 1);
  updated.splice(to, 0, item);
  check(updated[0].enabled, "请先启用新的开机层。");
  return updated;
}
// 删除其他层时按对象身份跟随原编辑层，同名层和开机层重排也适用。
export function removeLayer(layers:Layer[], index:number, editing:number) {
  check(!!layers[index] && !!layers[editing], "层已变化，请重新选择。");
  const next=changeAvailability(layers,index,true);
  const pos=editing===index ? Math.min(index,next.length-1) : next.indexOf(layers[editing]);
  return {layers:next,pos,name:layers[index].name};
}

export function changeAvailability(layers: Layer[], index: number, remove = false) {
  const updated = [...layers];
  if (remove) updated.splice(index, 1);
  else updated[index] = { ...layers[index], enabled: !layers[index].enabled };
  const first = updated.findIndex(l => l.enabled);
  check(first !== -1, "请先启用其他层，再停用或删除开机层。");
  if (first > 0) updated.unshift(...updated.splice(first, 1));
  return updated;
}
