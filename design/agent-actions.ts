import {agentNames,type LayerAgent} from "../src/layers";
import {functionPresets} from "../src/presets";
import type {Entry} from "./actions";

export type AgentAction=Entry & {code:string;section:string;description:string;hint:string};
// Codex 原生动作由 ChatGPT 内的 Codex Micro 插件管理。
export function hasAgentPicker(agent:LayerAgent):agent is "claude-desktop"|"workbuddy"{
  return agent==="claude-desktop"||agent==="workbuddy";
}
const task=new Set(["approve","deny","model","effort","permission-mode","locate","search","find","mention","slash","artifacts","diff","terminal","browser"]);
const view=new Set(["activate","wake","settings","sidebar","fullscreen","zoom-in","zoom-out","zoom-reset","new-tab","close-tab","next-tab","previous-tab","shortcuts"]);
const details:Record<string,string>={
  new:"开始一段新对话。",send:"发送当前输入框里的内容。",
  approve:"批准当前选中的待审批请求。",deny:"拒绝当前选中的待审批请求。",
  previous:"切换到上一个对话。",next:"切换到下一个对话。",stop:"停止当前对话的生成。",
  "quick-new":"在 WorkBuddy 中开始一次快速问答。",locate:"在任务列表中找到当前任务。",
  search:"在 WorkBuddy 中搜索全部内容。",find:"在当前对话中查找文字。",
  mention:"在输入框中选择要引用的文件或内容。",slash:"在输入框中调出可用命令。",
  "voice-toggle":"按一次开始录音，再按一次结束。",model:"打开可用模型列表，供你选择。",
  effort:"打开当前对话的思考力度选项。","permission-mode":"打开权限模式列表，由你选择权限。",
  diff:"展开或收起本次修改的文件差异。",artifacts:"展开或收起当前任务的作品面板。",
  terminal:"显示或隐藏内置终端。",browser:"展开或收起浏览器面板。",sidebar:"展开或收起左侧栏。",
  activate:"将 Claude Code 窗口带到前台。",wake:"切换 WorkBuddy 窗口的显示状态。",
  fullscreen:"进入或退出全屏显示。",settings:"查看应用的设置。",shortcuts:"查看应用内可用的快捷键。",
  "zoom-in":"放大界面文字。","zoom-out":"缩小界面文字。","zoom-reset":"将字号还原为默认值。",
  "new-tab":"在预览区新建标签页。","close-tab":"关闭当前预览标签页。",
  "next-tab":"切换到下一个预览标签页。","previous-tab":"切换到上一个预览标签页。",
};

// 按编辑层和控件能力筛选。只生成模拟器可显示的动作，不向应用派发快捷键。
export function agentActions(agent:LayerAgent,platform:string,gesture:string):AgentAction[]{
  if(!hasAgentPicker(agent))return [];
  const group=agentNames[agent];
  const press=/^K\d\d$/.test(gesture)||gesture==="ENC_PRESS";
  const direction=/^JOY_|^ENC_(CW|CCW)$/.test(gesture);
  const result:AgentAction[]=[];
  function add(code:string,label:string,detail:string,foreground=true){
    if(!press&&["approve","deny","voice"].includes(code))return;
    if(direction&&["send","voice-toggle"].includes(code))return;
    const section=view.has(code)?"界面":task.has(code)?"工具":"对话";
    const description=code==="voice"?(agent==="claude-desktop"?"开启或关闭语音输入。":"按下开始说话，松开结束。"):details[code]??label;
    const hint=code==="approve"||code==="deny"?"需有待审批请求":foreground?"需 "+group+" 在前台":"可从其他应用唤起";
    result.push({id:"example:"+label,label,group,code,section,detail,description,hint});
  }
  for(const {id,group:source,binding} of functionPresets(agent,platform,press?"press":"other")){
    if(source!==group)continue;
    const voice=binding.action==="workbuddy-voice";
    const chord=[...binding.modifiers,binding.key].map(key=>key==="Meta"?"⌘":key==="Escape"?"Esc":key).join("+");
    add(id,voice?"按住说话":binding.name,voice?"按住 Alt":chord||"应用动作",binding.foregroundOnly);
  }
  return result;
}
