// 仅供浏览器端设计预览使用。入口由预览 Vite 配置指定，未实现的命令一律拒绝。
import { bytes, checkedLayout, exportFile, importFile, initialLayout, layerPresets, type Layout } from "../src/layers";
import { defaultConfig, type Config, type RuntimeStatus, type WorkBuddyIntegration } from "../src/model";
import type { HostAction, LayerSnapshot } from "../src/layerBridge";
import type { ClaudeSlots, ClaudeSnapshot } from "../src/bridge";

export const previewMode=true;
export type Scenario = "idle" | "running" | "approval" | "done" | "error";
export type Connection = "usb" | "bluetooth" | "offline";
type Agent = "workbuddy" | "claude";
type Args = Record<string, unknown>;
type State = {
  connection: Connection;
  scenario: Scenario;
  snapshot: LayerSnapshot;
  config: Config;
  battery: number;
  firmware: string;
  studioVersion: string;
  firmwarePending: boolean;
  previewBrightness: number | null;
  volumePercent:number;
  sleepMinutes:number;
  volumeRevision:number;
};

const storageKey = "ai-micro.design.v1";
const listeners = new Set<() => void>();
const events: Record<Scenario, [string, number]> = {
  idle: ["空闲", 1], running: ["正在处理", 2], approval: ["等待批准", 3],
  done: ["有未读回复", 4], error: ["发生错误", 5],
};
const sampleSessions = [
  ["改进键盘层切换", "Studio"], ["整理本周需求", "产品计划"], ["补充快捷键说明", "使用手册"],
  ["检查暗色模式", "Studio"], ["核对设备连接流程", "设备测试"], ["整理更新日志", "版本发布"],
  ["优化设置页文案", "Studio"], ["导入预设兼容性", "设备测试"],
];

function snapshot(layout: Layout, layer: number, epoch: number, generation: number, connected: boolean): LayerSnapshot {
  return { layout, layer, epoch, generation, connected,
    message: connected ? `第 ${layer} 层 · ${layout.layers[layer - 1].name}` : "未连接键盘，可离线编辑" };
}

// 专用入口模拟出厂设备，常规预览仍为已配置的四层键盘。
const welcomeDevice=new URLSearchParams(window.parent.location.search).has("welcome");
export function canInitialize(){
  try {
    return welcomeDevice&&!localStorage.getItem(storageKey)&&!localStorage.getItem("ai-micro.unified.v1.draft");
  }catch{return false;}
}

function defaults(factory=false): State {
  const layout = factory ? initialLayout() : { ...initialLayout(), layers: layerPresets("windows").slice(0, 4) };
  const config = defaultConfig();
  config.cues.brightness = layout.brightness;
  return {
    connection: "usb", scenario: "idle", snapshot: snapshot(layout, 1, 1, 1, true),
    config, battery: 86, firmware: "0.3.0-beta.7", studioVersion:"0.3.0-beta.23", firmwarePending:false, previewBrightness: null, volumePercent:50, sleepMinutes:15, volumeRevision:1,
  };
}

function restore(): State {
  const fallback = defaults(canInitialize());
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (!saved) return fallback;
    const layout = checkedLayout(saved.layout);
    const layer = Number.isInteger(saved.layer) && layout.layers[saved.layer - 1]?.enabled ? saved.layer : 1;
    const generation = Number.isSafeInteger(saved.generation) && saved.generation > 0 ? saved.generation : 1;
    const config = saved.config?.schemaVersion === 1 && Number.isInteger(saved.config.revision) &&
      saved.config.bindings && saved.config.cues
      ? saved.config : fallback.config;
    config.cues.brightness = layout.brightness;
    return { ...fallback, config,
      sleepMinutes:Number.isInteger(saved.sleepMinutes)&&saved.sleepMinutes>=0&&saved.sleepMinutes<=120?saved.sleepMinutes:15,
      volumePercent:Number.isInteger(saved.volumePercent)&&saved.volumePercent>=0&&saved.volumePercent<=100?saved.volumePercent:50,
      volumeRevision:Number.isSafeInteger(saved.volumeRevision)&&saved.volumeRevision>0?saved.volumeRevision:1,
      snapshot: snapshot(layout, layer, 1, generation, true),
      firmware: typeof saved.firmware === "string" ? saved.firmware : fallback.firmware };
  } catch { return fallback; }
}

let state = restore();
// 模拟另一台电脑改动设备时，本机断线缓存仍是最后一次成功读取的版本。
let offlineSnapshot: LayerSnapshot | null = null;
let lastAction = "";
let selectedRequest: string | null = null;
const hosts: HostAction[] = [];
const customPath: Record<Agent, boolean> = { workbuddy: false, claude: false };

export function getState() { return state; }
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(next: Partial<State>, persist = false) {
  state = { ...state, ...next };
  if (persist) {
    const { layout, generation, layer } = state.snapshot;
    try {
      // 布局内只有本机动作的 UUID，命令、网址、提示词正文只保留在当前页内存。
      localStorage.setItem(storageKey, JSON.stringify({ layout, generation, layer, volumePercent:state.volumePercent,sleepMinutes:state.sleepMinutes,volumeRevision:state.volumeRevision,config: state.config, firmware: state.firmware }));
    } catch { lastAction = "浏览器存储不可用，预览修改仅在当前页面有效。"; }
  }
  listeners.forEach(listener => listener());
}
export function simulateBattery(percent:number) {
  if(!Number.isInteger(percent)||percent<0||percent>100)throw Error("电量应为 0–100 的整数");
  update({battery:percent});
}
export function setConnection(connection: Connection) {
  if (state.connection === connection) return;
  const { layout, layer, epoch, generation } = state.snapshot;
  const next = snapshot(layout, layer, epoch + 1, generation, connection !== "offline");
  offlineSnapshot = next.connected ? null : next;
  update({ connection, previewBrightness: null, snapshot: next });
}
export function simulateOtherEdit() {
  const live = state.snapshot;
  const layout = structuredClone(live.layout);
  const office = layout.layers.find(item => !item.agent && item.name === "办公快捷键")
    ?? layout.layers.find(item => !item.agent);
  let description = "";
  if (office) {
    const previous = office.keys.K08;
    const mute = office.keys.K08?.[0] !== "mute";
    office.keys.K08 = [mute ? "mute" : "vol+"];
    try {
      checkedLayout(layout);
      description = office.name + " · K08 单击改为" + (mute ? "静音切换" : "增加音量");
    } catch {
      if (previous) office.keys.K08 = previous;
      else delete office.keys.K08;
    }
  }
  // 没有通用层或已用满容量时，选择不会增加配置大小的亮度变化。
  if (!description) {
    layout.brightness = layout.brightness < 10 ? (layout.brightness === 8 ? 9 : 8) : (layout.brightness === 60 ? 70 : 60);
    description = "亮度改为 " + layout.brightness + "%";
  }
  const config = { ...state.config, cues: { ...state.config.cues, brightness: layout.brightness } };
  update({ config, snapshot: snapshot(checkedLayout(layout), live.layer, live.epoch + 1,
    live.generation + 1, live.connected) }, true);
  return description;
}
export function setScenario(scenario: Scenario) {
  if (state.scenario === scenario) return;
  selectedRequest = null;
  update({ scenario });
}
// 仅在本次预览中模拟升级，不安装程序，也不改动已保存的键盘配置。
export function setFirmwarePending(firmwarePending:boolean){update({firmwarePending});}
export function finishPreviewUpdate(kind:"app"|"firmware",version:string){
  if(kind==="app")update({studioVersion:version});
  else update({firmware:version,firmwarePending:false});
}
function requireOnline() {
  if (!state.snapshot.connected) throw new Error("键盘未连接，请先连接模拟键盘。");
}
function activate(layer: number) {
  const live = state.snapshot;
  if (!Number.isInteger(layer) || !live.layout.layers[layer - 1]?.enabled) throw new Error("目标层不存在或已停用。");
  if (live.layer !== layer) update({ snapshot: snapshot(live.layout, layer, live.epoch + 1, live.generation, true) }, true);
  return state.snapshot;
}
export function simulateTouch(count: 1 | 2 | 3) {
  if (count === 1) return;
  const { connected, layout, layer } = state.snapshot;
  if (!connected) return;
  const next = layout.layers.findIndex((item, index) => index >= layer && item.enabled);
  activate(count === 3 || next === -1 ? 1 : next + 1);
}
function writeLayout(args: Args) {
  requireOnline();
  const live = state.snapshot;
  if (args.generation !== live.generation) throw new Error("键盘配置已变化，请重新核对差异。");
  const layout = checkedLayout(args.layout);
  // 与固件重排后的切层规则一致。按原 Agent 查找，快捷键层按唯一同名查找，失配回到第一层。
  const previous = live.layout.layers[live.layer - 1];
  const matches = layout.layers.filter(item => item.enabled && item.agent === previous.agent &&
    (item.agent || item.name === previous.name));
  const layer = matches.length === 1 ? layout.layers.indexOf(matches[0]) + 1 : 1;
  const config = { ...state.config, cues: { ...state.config.cues, brightness: layout.brightness } };
  update({ config, previewBrightness: null, snapshot: snapshot(layout, layer, live.epoch + 1, live.generation + 1, true) }, true);
  return state.snapshot;
}
function runtime(): RuntimeStatus {
  const { snapshot: live, connection, firmware, battery, scenario } = state;
  return {
    platform: "windows", deviceConnected: live.connected, controlReady: live.connected,
    battery: live.connected ? battery : null, firmware: live.connected ? firmware : null,
    transport: !live.connected ? null : connection === "usb" ? "USB HID" : "Bluetooth HID",
    deviceBrightness: live.connected ? state.previewBrightness ?? live.layout.brightness : null,
    reason: live.connected ? events[scenario][0] : "模拟设备已断开",
    lastAction, nativeAvailable: live.connected, notificationReady: live.connected, extendedCues: true,
  };
}

// 常规预览只按对话内容最后更新时间排序，阅读和键盘选择不改变顺序。
const sessionView=new URLSearchParams(window.parent.location.search).get("sessions")?.toUpperCase();
export const compareBindings=!!sessionView && /^[ABCD]$/.test(sessionView);
const demoMinutes=[1,5,12,24,41,82,150,260];
const demoStart=Date.now();
export function recentSix<T extends {updated:number;archived:boolean}>(sessions:readonly T[]){
  return sessions.filter(s=>!s.archived).sort((a,b)=>b.updated-a.updated).slice(0,6);
}
function sessionId(agent: Agent, index: number) { return `demo-${agent}-${index + 1}`; }
function bindings(agent: Agent) {
  return {
    revision: 1, enabled: true, selected: null as string | null,
    slots: Array.from({ length: 6 }, (_, index) => ({ index, id: sessionId(agent, index), pinned: false })),
  };
}
const agents = { workbuddy: bindings("workbuddy"), claude: bindings("claude") };
export function readSlots(agent: Agent): ClaudeSlots {
  const data = agents[agent];
  const sessions = sampleSessions.map(([title, project], index) => {
    const id = sessionId(agent, index);
    return { id, title, project, state:"空闲", code:1, updated:demoStart-demoMinutes[index]*60000,
      focusedAt:0, archived:false, mapped:true };
  });
  const ordered=recentSix(sessions);
  const positions=compareBindings?data.slots:Array.from({length:6},(_,index)=>({
    index,id:ordered[index]?.id??null,pinned:false,
  }));
  const first=sessions.find(s=>s.id===positions[0].id);
  if(first)[first.state,first.code]=events[state.scenario];
  const slots = positions.map(slot => ({ ...slot, session: sessions.find(s => s.id === slot.id) ?? null }));
  return { ...data, stableSlots: true, source: null, sourceManual: false, sources: [],
    slots, sessions, waiting: sessions.length - slots.length, opening: null, running: true, error: null,
    notice: data.selected ? "已在预览中打开「" + sessions.find(s => s.id === data.selected)?.title + "」" : null };
}
// 仅供交互预览使用。交换两键时一次应用整组，避免短暂出现重复绑定。
export type PreviewBinding={id:string;pinned:boolean};
export function setPreviewSlots(agent: Agent, revision:number, next:PreviewBinding[]){
  const data=agents[agent];
  if(data.revision!==revision)throw new Error("会话已变更，请重新选择。");
  const candidates=new Set(readSlots(agent).sessions.map(s=>s.id));
  if(next.length!==6 || new Set(next.map(s=>s.id)).size!==6 || next.some(s=>!candidates.has(s.id)))
    throw new Error("会话已失效，请重新选择。");
  data.slots=next.map(({id,pinned},index)=>({index,id,pinned}));
  data.revision++;
  update({});
  return data.revision;
}
function changeSlots(agent: Agent, args: Args) {
  if(!compareBindings && args.slot!=null)throw new Error("已按最近更新自动分配会话。");
  const data = agents[agent];
  if (data.revision !== args.expectedRevision) throw new Error("会话绑定已变化，请重新选择。");
  if (typeof args.enabled === "boolean") data.enabled = args.enabled;
  if (args.slot != null) {
    const index = Number(args.slot);
    if (!data.slots[index]) throw new Error("无效的会话位置。");
    const options = readSlots(agent).sessions.filter(s => !data.slots.some(b => b.index !== index && b.id === s.id));
    const next = args.id == null ? options[0] : options.find(s => s.id === args.id);
    if (!next) throw new Error("会话已绑定到其他按键或不可用。");
    data.slots[index] = { index, id: next.id, pinned: !!args.id && !!args.pinned };
  }
  data.revision++;
  update({});
  return readSlots(agent);
}
function openSlot(agent: Agent, args: Args) {
  const slot = readSlots(agent).slots[Number(args.index)];
  if (!slot?.session || args.id !== slot.id) throw new Error("会话已变化，请重新选择。");
  agents[agent].selected = slot.id;
  lastAction = "模拟打开「" + slot.session.title + "」";
}
function integration(agent: Agent): WorkBuddyIntegration {
  return { configured: true, customPath: customPath[agent], error: null,
    directory: (customPath[agent] ? "D:\\Preview\\" : "C:\\Users\\Demo\\") + "." + agent,
    notice: "此处使用示例目录，不会修改本机应用。" };
}
function claudeStatus(): ClaudeSnapshot {
  const sessions = readSlots("claude").slots.flatMap(({ session }) =>
    session ? [{ id: session.id, label: session.title, state: session.state }] : []);
  const first = sessions[0];
  return {
    sessions: [...sessions.slice(1), first],
    requests: state.scenario === "approval" ? [{ id: "preview-approval", session: first.id, label: first.label, tool: "编辑文件" }] : [],
    selectedRequest, lastEvent: first.state,
  };
}

function saveHostAction(args: Args) {
  const { kind, value } = args;
  if (kind !== "app" && kind !== "command" && kind !== "url" && kind !== "prompt") throw new Error("不支持的动作。");
  if (typeof value !== "string" || !value.trim() || bytes(value) > 2048 || /[\u0000-\u001f\u007f-\u009f]/.test(value))
    throw new Error("请输入 2048 字节以内的单行文本。");
  if (kind === "app" && !/^[A-Za-z]:[\\/].+\.exe$/i.test(value)) throw new Error("请填写 .exe 绝对路径。");
  if (kind === "url") {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("仅支持不带凭据的 HTTP 或 HTTPS 网址。");
  }
  const prior = hosts.find(h => h.kind === kind && h.value === value);
  if (prior) return prior.id;
  const id = crypto.randomUUID();
  hosts.push({ id, kind, value });
  return id;
}
function download(json: unknown) {
  if (typeof json !== "string") throw new Error("无效的配置文件。");
  const kind = JSON.parse(json).kind === "layer" ? "layer" : "backup";
  const data = importFile(kind, json);
  const safe = exportFile(data.kind, data.content, data.platform);
  const url = URL.createObjectURL(new Blob([safe], { type: "application/json;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `AI-Micro-preview-${kind}.json`;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
  return true;
}

export function reset() {
  offlineSnapshot = null;
  hosts.length = 0;
  customPath.claude = customPath.workbuddy = false;
  agents.claude = bindings("claude");
  agents.workbuddy = bindings("workbuddy");
  selectedRequest = null;
  lastAction = "";
  try {
    localStorage.removeItem(storageKey);
    localStorage.removeItem("ai-micro.unified.v1.draft");
  } catch { /* 禁用浏览器存储时仍可重置内存中的预览。 */ }
  update(defaults());
}

function simulatedVolume(){
  if(state.connection!=="usb")throw Error("请先使用 USB 数据线连接键盘。");
  return {deviceId:"preview-keyboard",revision:state.volumeRevision,volumePercent:state.volumePercent,sleepMinutes:state.sleepMinutes,
    buzzerEnabled:true,previewSupported:true};
}
function validVolume(args:Args){
  if(args.deviceId!==simulatedVolume().deviceId)throw Error("模拟键盘已变化");
  const level=args.volume;
  if(typeof level!=="number"||!Number.isInteger(level)||level<0||level>100)throw Error("音量范围为 0–100%");
  return level;
}
// 仅在用户主动试听时，通过电脑合成固件的两段上扬音，不改变系统音量。
async function playTone(level:number){
  if(!level)return;
  const ctx=new AudioContext();
  try{
    await ctx.resume();
    for(const [hz,offset,duration] of [[2400,0,.09],[3000,.15,.13]]){
      const tone=ctx.createOscillator(),gain=ctx.createGain(),t=ctx.currentTime+offset;
      tone.frequency.value=hz;
      gain.gain.setValueAtTime(0,t);
      gain.gain.linearRampToValueAtTime(.045*level/100,t+.006);
      gain.gain.setValueAtTime(.045*level/100,t+duration-.01);
      gain.gain.linearRampToValueAtTime(0,t+duration);
      tone.connect(gain).connect(ctx.destination);tone.start(t);tone.stop(t+duration);
    }
    await new Promise(resolve=>window.setTimeout(resolve,360));
  }finally{await ctx.close();}
}

function simulate(command: string, args: Args): unknown {
  const agent = command.includes("workbuddy") ? "workbuddy" : "claude";
  switch (command) {
    case "cli_editor_state":return; // 预览器没有本机 CLI 进程。
    case "read_device_volume":return simulatedVolume();
    case "save_device_volume":{
      const level=validVolume(args);
      if(args.revision!==state.volumeRevision)throw Error("设备设置已变化，请重新读取后调节");
      const sleepMinutes=Number(args.sleepMinutes??state.sleepMinutes);
      if(!Number.isInteger(sleepMinutes)||sleepMinutes<0||sleepMinutes>120)throw Error("休眠时间无效");
      if(level!==state.volumePercent||sleepMinutes!==state.sleepMinutes)update({volumePercent:level,sleepMinutes,volumeRevision:state.volumeRevision+1},true);
      return simulatedVolume();
    }
    case "read_config": return state.config;
    case "save_config": {
      if (args.expectedRevision !== state.config.revision) throw new Error("应用设置已变化，请重新加载。");
      const config = args.config as Config;
      update({ config: { ...config, revision: state.config.revision + 1,
        cues: { ...config.cues, brightness: state.snapshot.layout.brightness } } }, true);
      return state.config;
    }
    case "runtime_status": return runtime();
    case "get_layers": return offlineSnapshot ?? state.snapshot;
    case "connect_layers":
      if (!state.snapshot.connected) setConnection("usb");
      return state.snapshot;
    case "select_layer":
      requireOnline();
      if (args.epoch !== state.snapshot.epoch) throw new Error("当前键盘层已变化，请再次确认。");
      return activate(Number(args.layer));
    case "write_layers": return writeLayout(args);
    case "export_layers_file": return download(args.json);
    case "list_host_actions": return hosts;
    case "save_host_action": return saveHostAction(args);
    case "preview_brightness": {
      if (args.value != null) requireOnline();
      const value = args.value == null ? null : Number(args.value);
      if (value != null && (!Number.isInteger(value) || value < 0 || value > 100)) throw new Error("亮度范围为 0–100%。");
      if (state.previewBrightness !== value) update({ previewBrightness: value });
      return;
    }
    case "preview_cue": requireOnline(); return;
    case "cancel_cue_preview": return;
    case "workbuddy_session_slots": case "claude_session_slots": return readSlots(agent);
    case "configure_workbuddy_slots": case "configure_claude_slots": return changeSlots(agent, args);
    case "open_workbuddy_slot": case "open_claude_slot": return openSlot(agent, args);
    case "workbuddy_integration": case "claude_integration": return integration(agent);
    case "choose_workbuddy_directory": case "choose_claude_directory":
      customPath[agent] = true;
      return integration(agent);
    case "retry_workbuddy_integration": case "retry_claude_integration":
      if (args.resetDefault) customPath[agent] = false;
      return integration(agent);
    case "claude_status": return claudeStatus();
    case "select_claude_request":
      if (state.scenario !== "approval" || args.request !== "preview-approval") throw new Error("审批请求已失效。");
      selectedRequest = args.request;
      return;
    default: throw new Error("预览不支持此操作：" + command);
  }
}

// 只让原界面展示桌面交互。所有收发数据均复制，前端修改对象不会意外改变已保存的布局。
export function isTauri() { return true; }
export async function invoke<T>(command: string, args: Args = {}): Promise<T> {
  if(command==="preview_device_volume")return await playTone(validVolume(args)) as T;
  return structuredClone(simulate(command, structuredClone(args))) as T;
}
