import {useEditorPart} from "../src/editorParts";
import {translateText} from "../src/i18n";
import {systemIcons} from "./systemIcons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CaretLeftIcon as Back } from "@phosphor-icons/react/dist/csr/CaretLeft";
import { ArrowCounterClockwiseIcon as Restore } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { ChatCircleDots, Check, MagnifyingGlass, Prohibit } from "./icons";
import { ActionDial, actionGroups, type Sector } from "./ActionDial";
import { binding, fields, isField, validation, type Entry, type Field } from "./actions";
import {TextLab,sampleText} from "./TextLab";
import {MacroLab,type MacroChoices} from "./MacroLab";
import { ShortcutLab, useShortcutMethod } from "./ShortcutLab";
import {AgentPicker,agentMarks,type AgentChoices} from "./AgentPicker";
import {hasAgentPicker,type AgentAction} from "./agent-actions";
import {agentNames,type Steps} from "../src/layers";
import type { SceneProps } from "../src/LayersPage";
import type { HostAction } from "../src/LayersKeys";
import {previewMode} from "./simulator";
import {AppIcon,AppPicker,AppSwitch,programs,programId,type AppChoices} from "./AppPicker";
import "./combined.css";

const groups=[...actionGroups,["agent","Agent",ChatCircleDots]] as const satisfies readonly Sector[];
type Group=typeof groups[number][0];
type Page=Group|"home"|"search"|Field;
type Row=Entry & {category:Group; keywords?:string};

const aliases:Record<string,string>={mute:"静音 mute volume audio",next:"下一曲 next track media",previous:"上一曲 previous track media","play-pause":"播放暂停 play pause media",app:"启动程序 打开软件 exe app launch application",url:"网页 链接 url link web browser",text:"输入文字 输入文本 输入提示词 prompt text type writing",command:"终端 脚本 command terminal shell script"};
function directory(items:Entry[],programs:AppChoices["available"]):Row[]{
  const rows:Row[]=[
    {category:"shortcut",id:"shortcut",label:"设置快捷键",group:"键盘",keywords:"组合键 快捷键 鼠标拼键 录入快捷键"},
    {category:"macro",id:"macro",label:"编辑动作宏",group:"键盘",keywords:"多步骤 等待 按键宏 延时"},
    ...programs.map(app=>({category:"apps" as const,id:programId(app),label:app.name,group:"应用程序",keywords:"打开软件 启动应用 "+app.aliases+" "+(app.short??"")})),
  ];
  for(const item of items){
    if(item.id==="macro"||item.id==="prompt"||item.id==="off"||item.id==="default")continue;
    const category=item.group==="媒体与系统"?"system":
      item.id==="app"||item.id==="url"?"apps":item.id==="text"?"writing":
      item.id==="command"?"advanced":"agent";
    rows.push({...item,category,label:item.id==="app"?"手动填写应用路径":item.id==="text"?"文本输入":item.label,keywords:aliases[item.id]});
  }
  return rows;
}
type Props={
  agentUI:AgentChoices;agentOpen:boolean;showAgent:(open:boolean)=>void;
  startText:boolean; macros:MacroChoices; apps:AppChoices; s:SceneProps; items:Entry[]; action:ReturnType<typeof binding>;
  startSearch?:boolean; onFinish?:()=>void; onEditing:(value:boolean)=>void;
  choose:(item:Entry)=>void; apply:(steps?:Steps)=>void; assign:(action:HostAction)=>void;
};

export function CombinedEditor({onEditing,agentUI,agentOpen,showAgent,startText,macros,apps,s,items,action,choose,apply,assign,startSearch,onFinish}:Props){
  const owner=s.layout.layers[s.pos].agent;
  const web=!previewMode&&s.platform==="browser";
  const agent=!web&&hasAgentPicker(owner)?owner:null;
  const sectors:readonly Sector[]=web?groups.filter(([id])=>["shortcut","macro","system"].includes(id)):agent?[...groups.slice(0,-1),["agent",agentNames[agent],agentMarks[agent]]]:groups.slice(0,-1);
  const choices=sectors.map(([id,label])=>({id,label,group:"分类"}));
  const [page,go]=useState<Page>(agentOpen&&agent?"agent":startText?"text":macros.start?"macro":apps.start?"apps":startSearch?"search":"home");
  const shortcut=useShortcutMethod();
  const [returnTo,from]=useState<Page>("home");
  const [query,setQuery]=useState("");
  const [index,highlight]=useState(0);
  const textValue=action.kind==="text"||action.kind==="prompt"?action.host?.value:undefined;
  const [value,write]=useState(()=>startText?textValue??translateText(sampleText):"");
  const root=useRef<HTMLDivElement>(null);
  const search=useRef<HTMLInputElement>(null);
  const agentItems=items.filter((item):item is AgentAction=>"code" in item);
  const programs=apps.available;
  const rows=directory(items,programs).filter(row=>!web||["shortcut","macro","system"].includes(row.category));
  const active=action.kind==="prompt"?"text":action.kind==="macro-preview"?"macro":action.kind==="preview"?"example:"+action.name:action.kind==="macro"&&action.steps.length===1?"shortcut":action.kind;
  const native=action.pluginDefault;
  const current=active==="default"?rows.find(row=>row.category==="agent"&&row.label===action.base):rows.find(row=>row.id===active);
  const group=sectors.find(([key])=>key===page);
  const all=page==="search";
  const home=page==="home";
  useLayoutEffect(()=>{
    if(home)return;
    onEditing(true);
    return ()=>onEditing(false);
  },[home,onEditing]);
  const edit=isField(page);
  const writing=page==="text";
  const searchable=all||page==="apps";
  const visible=rows.filter(row=>{
    if(!(all||row.category===page))return false;
    if(!searchable||!query.trim())return true;
    const q=query.trim().toLowerCase();
    const sectorLabel=sectors.find(([key])=>key===row.category)?.[1]??"";
    const fields=[row.label,row.group,row.keywords,row.detail,sectorLabel,row.id,row.category];
    const translated=fields.map(f=>f?translateText(f,"en"):"");
    return [...fields,...translated].join(" ").toLowerCase().includes(q);
  });
  const issue=edit?validation(page,value):"";
  const title=all?"搜索全部动作":edit?fields[page][0]:group?.[1];
  const label=action.kind==="app" ? action.host?.value.split(/[\\/]/).pop()||action.name :action.name;
  function open(next:Page){
    showAgent(next==="agent");setQuery("");highlight(0);go(next);
  }
  function back(){
    if(startSearch && page==="search" && onFinish){onFinish();return;}
    if(page==="command"&&returnTo==="search"){go("search");return;}
    open(edit?returnTo:startSearch?"search":"home");
  }
  function done(){
    if(onFinish)onFinish();else open("home");
  }
  useEditorPart("action",{page,input:edit?value:undefined,query:searchable?query:undefined,done});
  function submit(steps?:Steps){
    apply(steps);done();
  }
  function openText(){
    from(page);write(textValue??"");open("text");
  }
  function chooseCategory(item:Entry){
    if(item.id==="writing"){openText();return;}
    if(item.id==="advanced"){
      const advanced=rows.filter(row=>row.category==="advanced");
      if(advanced.length===1&&advanced[0].id==="command"){pick(advanced[0]);return;}
    }
    open(item.id as Group);
  }
  function pick(item:Entry){
    if(item.id.startsWith("local:")){
      const path=item.id.slice(6);
      const app=programs.find(p=>p.path===path);
      if(app)apps.record(app);
      assign({kind:"app",value:path,id:crypto.randomUUID()});done();return;
    }
    if(agentItems.some(entry=>entry.id===item.id)){
      if(item.label===action.name){done();return;}
      if(item.label===action.base){submit();return;}
    }
    if(item.id==="text"||item.id==="prompt"){openText();return;}
    if(item.id==="shortcut"||item.id==="macro"){open(item.id);return;}
    if(isField(item.id)){
      from(page);write(action.kind===item.id?action.host?.value??"":"");
      if(page==="search"&&item.id==="command")go(item.id);
      else open(item.id);
      return;
    }
    const app=programs.find(program=>item.id===programId(program));
    if(app)apps.record(app);
    choose(app?{...item,label:"打开 "+app.name}:item);
    done();
  }
  useEffect(()=>{
    const pane=root.current!;
    pane.closest(".ps-panel")?.scrollTo(0,0);
    if(page==="shortcut"||page==="agent")return;
    if(page==="search"||page==="apps")pane.querySelector<HTMLInputElement>('input[type="search"]')?.focus({preventScroll:true});
    else if(isField(page))pane.querySelector("textarea")?.focus({preventScroll:true});
    else if(page!=="home")pane.querySelector<HTMLButtonElement>(".combo-back")?.focus({preventScroll:true});
    else if(document.activeElement===document.body)pane.closest(".ps-panel")?.querySelector<HTMLButtonElement>(".dc-back button,:is(.gesture-tabs,.gs-tabs,.dc-options) [aria-pressed=true]")?.focus({preventScroll:true});
  },[page]);
  useEffect(()=>{
    const el=root.current?.querySelector<HTMLElement>(".combo-row[data-focus=true]");
    if(el && search.current===document.activeElement)el.scrollIntoView({block:"nearest"});
  },[index,query,page]);
  useEffect(()=>{
    const keys=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||root.current?.closest("[hidden]")||document.querySelector("dialog[open]"))return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){
        e.preventDefault();
        if(page==="macro"||writing)return;
        if(page==="search")search.current?.select();else open("search");
      }
    };
    document.addEventListener("keydown",keys);
    return ()=>document.removeEventListener("keydown",keys);
  },[page]);
  return <div ref={root} className="combo" data-page={page} onKeyDownCapture={e=>{
    if(e.key!=="Escape"||e.nativeEvent.isComposing||home||page==="macro"||page==="agent"||writing)return;
    e.preventDefault();e.stopPropagation();
    if(e.target instanceof HTMLElement && e.target.matches(".sc-direct[data-recording=true] .sc-record")){e.target.blur();return;}
    if(e.target instanceof HTMLElement && e.target.matches(".shortcut-recorder.active")){e.target.blur();root.current?.querySelector<HTMLButtonElement>(".shortcut-summary button")?.focus();return;}
    if(searchable&&query){setQuery("");highlight(0);}else back();
  }}>
    {home?<div className="combo-home">
      <ActionDial name={label} active={current?.category??"default"} items={choices} sectors={sectors}
        choose={chooseCategory} more={()=>open("search")} tooltip={action.tooltip} hint={native&&active==="default"?"Codex Micro":"选择分类"}/>
      <div className="combo-access">
        <button onClick={()=>open("search")} aria-label="搜索全部动作"><MagnifyingGlass/>搜索动作 <kbd>Ctrl K</kbd></button>
        {action.base!=="未分配" && active!=="off" && <button aria-label="停用此动作" title="仅停用当前按法，其他按法不变" onClick={()=>submit(["off"])}><Prohibit/>停用</button>}
        {active!=="default" && <button title={native?"移除本次覆盖，沿用 ChatGPT 中的 Codex Micro 插件设置":"恢复为"+action.base} onClick={()=>submit()}><Restore/>{native?"恢复跟随插件":"恢复默认"}</button>}
      </div>
    </div>:<div key={page} className="combo-page">
      {page==="agent"&&agent&&<AgentPicker ui={agentUI} agent={agent} actions={agentItems} active={action.name} pick={pick} back={back}/>}
      {!writing && page!=="agent" && page!=="macro" && !(startSearch && all) && <div className="combo-head">
        <button className="combo-back" aria-label={edit?"返回上一级":"返回分类"} onClick={back}><Back/></button>
        <strong>{title}</strong>
        {page==="shortcut" && shortcut.picker}
        {page==="apps"?<AppSwitch ui={apps}/>:!all&&<button aria-label="搜索全部动作" onClick={()=>open("search")}><MagnifyingGlass/>{page!=="shortcut" && <kbd>Ctrl K</kbd>}</button>}
      </div>}
      {all&&<label className="ps-search"><MagnifyingGlass/><input type="search" ref={search}
        aria-label="搜索动作" placeholder="搜索动作或应用" value={query}
        onChange={e=>{setQuery(e.target.value);highlight(0);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||!visible.length)return;
          if(e.key==="Enter"){e.preventDefault();pick(visible[index]??visible[0]);}
          if(e.key==="ArrowUp"||e.key==="ArrowDown"){e.preventDefault();highlight((index+(e.key==="ArrowUp"?-1:1)+visible.length)%visible.length);}
        }}/></label>}
      {page==="agent"?null:page==="apps"?<AppPicker ui={apps} active={active} query={query} search={setQuery} pick={pick}/>:
        page==="shortcut"?<ShortcutLab platform={s.platform} method={shortcut.method}
        initial={action.kind==="macro" && action.steps.length===1?String(action.steps[0]):undefined} apply={submit}/>:
        writing?<TextLab value={value} write={write} back={back}
          apply={()=>{assign({id:crypto.randomUUID(),kind:"text",value});done();}}/>:
        page==="macro"?<MacroLab ui={macros} apps={apps} platform={s.platform} action={action} apply={submit} cancel={back}
          assign={steps=>{assign({id:crypto.randomUUID(),kind:"macro-preview",value:JSON.stringify(steps)});done();}}/>:
        edit?<div className="combo-input">
          <textarea aria-label={fields[page][0]} value={value} spellCheck={false} placeholder={fields[page][2]} onChange={e=>write(e.target.value)}/>
          <p className={value&&issue?"l-error":""}>{value&&issue||fields[page][1]}</p>
          <div className="combo-apply"><button className="btn primary" disabled={!!issue}
            onClick={()=>{assign({id:crypto.randomUUID(),kind:page,value});done();}}>应用到草稿</button></div>
        </div>:<>
          <div className="combo-list">
            {visible.map((row,i)=>{
              const Glyph=systemIcons[row.id]??sectors.find(([key])=>key===row.category)![2];
              const app=programs.find(program=>row.id===programId(program));
              return <button className="combo-row" data-focus={searchable&&i===index} key={row.id}
                aria-pressed={row.id===active} onClick={()=>pick(row)}>
                {app?<AppIcon app={app}/>:<Glyph/>}
                <span>{row.label}</span><small>{row.id==="text"?"需 Studio":all?sectors.find(([key])=>key===row.category)?.[1]:row.detail}</small>
                {active===row.id&&<Check/>}
              </button>;
            })}
            {!visible.length && <p className="combo-note" role="status">
              没有匹配项，请换个关键词。
            </p>}
          </div>
        </>}
    </div>}
  </div>;
}
