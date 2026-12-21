import {agentActions} from "./agent-actions";
import { actionLabel, hasPluginDefault, pluginHint } from "../src/layerLabels";
import { bytes, controlLabel, media, systemOptions, stepLabel, type Layer, type Layout, type Steps } from "../src/layers";
import type { SceneProps } from "../src/LayersPage";
import type { HostAction } from "../src/LayersKeys";
import type { Config } from "../src/model";

export const fields = {
  prompt: ["输入提示词", "只填入，不发送", "填写常用提示词"],
  text: ["输入文本", "在当前输入位置填入一段文字", "填写常用文本"],
  url: ["打开网址", "仅限 HTTP 或 HTTPS 链接", "https://"],
  app: ["启动应用", "填写此电脑上程序的完整路径", "C:\\Program Files\\…\\App.exe"],
  command: ["执行命令", "每次执行前需确认，试按不会运行", "输入一行命令"],
} as const;
export type Field = keyof typeof fields;
export function isField(id: string): id is Field { return Object.hasOwn(fields, id); }
export const labels: Record<string, string> = {
  K07: "闪电键", K08: "确认键", K09: "取消键", K10: "分支键",
  K11: "麦克风键", K12: "新建键", K13: "助手键", TOUCH: "触摸区", ENC: "旋钮", JOY: "摇杆",
};
export function gestures(control: string): [string,string][] {
  if (control === "JOY") return [["JOY_UP","上"],["JOY_DOWN","下"],["JOY_LEFT","左"],["JOY_RIGHT","右"]];
  if (control === "ENC") return [["ENC_CW","顺时针"],["ENC_CCW","逆时针"],["ENC_PRESS","按下"]];
  return [[control,"单击"], [control + ":double","双击"], [control + ":hold","长按"]];
}
export function validation(kind: Field, text: string) {
  if (!text.trim()) return "请填写内容，或撤销本次选择。";
  if(kind==="text"||kind==="prompt"){
    if(bytes(text)>2048)return "内容超过 2048 字节，请缩短文本。";
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text)?"请移除不可见控制字符。":"";
  }
  if (bytes(text)>2048 || /[\u0000-\u001f\u007f-\u009f]/.test(text)) return "只支持 2048 字节以内的单行内容。";
  if (kind==="app" && !/^[A-Za-z]:[\\/].+\.exe$/i.test(text)) return "请填写 .exe 文件的完整路径。";
  if (kind==="url") {
    try {
      const url = new URL(text);
      if (["http:","https:"].includes(url.protocol) && !url.username && !url.password) return "";
    } catch { /* 继续就地显示错误。 */ }
    return "请填写不含账号或密码的 HTTP 或 HTTPS 网址。";
  }
  return "";
}

export function binding(layer: Layer, id: string, config: Config, hosts: HostAction[], platform: string) {
  const steps: Steps | undefined = layer.keys[id];
  const hasDefault = !!layer.agent && !id.includes(":") && !/^K0[1-6]$/.test(id);
  const base = hasDefault ? actionLabel({...layer, keys:{}}, id, config) : "未分配";
  const code = String(steps?.[0] ?? "");
  const host = code.startsWith("host:") ? hosts.find(h => h.id === code.slice(5)) : undefined;
  const kind = !steps ? "default" : code.startsWith("host:") ? host?.kind ?? "missing"
    : code === "off" || Object.hasOwn(media,code) ? code : "macro";
  const name = kind==="agent" && host ? agentLabel(host.value) : kind==="macro-preview" ? "动作宏 · 需 Studio" : kind==="default" ? base : kind==="missing" ? "需要重新绑定" : kind==="off" ? "已停用"
    : kind==="text"||kind==="prompt" ? "文本输入" : isField(kind) ? fields[kind][0] : host?.value ?? media[kind] ?? (steps.length===1 ? stepLabel(steps[0],platform) : "按键宏");
  const pluginDefault=hasPluginDefault(layer,id);
  const tooltip=pluginDefault && !steps ? pluginHint : undefined;
  return { base, host, name, kind, steps, pluginDefault, tooltip };
}
export type Entry = { id: string; label: string; group: string; detail?: string };
export function catalog(scene: Pick<SceneProps,"layout"|"pos"|"platform">, base: string, gesture: string) {
  const {layout,pos} = scene;
  const layer = layout.layers[pos];
  const native=hasPluginDefault(layer,gesture);
  const entries: Entry[] = [
    {id:"default", label: base==="未分配" ? "不分配动作" : base, detail: native?"恢复跟随插件":"恢复默认", group:"当前按键"},
    {id:"macro", label:"快捷键 / 按键宏", detail:"录入或编排", group:"键盘"},
  ];
  const add = (group:string, label:string, id = "example:"+label, detail?:string) =>
    entries.push({group,id,label,detail});
  for (const [id,label] of systemOptions(scene.platform)) add("媒体与系统",label,id);
  entries.push(...agentActions(layer.agent,scene.platform,gesture));
  Object.entries(fields).forEach(([id,field])=>add("电脑端动作",field[0],id,"需 Studio"));
  add("其他","停用此动作","off");
  return entries;
}

export function unresolved(layout: Layout, hosts: HostAction[]) {
  for (const [i,layer] of layout.layers.entries()) for (const [id,steps] of Object.entries(layer.keys)) {
    const code=String(steps[0]);
    if(!code.startsWith("host:")) continue;
    const host=hosts.find(h=>h.id===code.slice(5));
    if (host && isField(host.kind) && validation(host.kind,host.value))
      return "请检查第 "+(i+1)+" 层 · "+controlLabel(id)+(/^K\d\d$/.test(id)?" 单击":"");
  }
  return "";
}
function agentLabel(value:string){
  try{return String(JSON.parse(value).binding.name);}catch{return "需要重新绑定";}
}
