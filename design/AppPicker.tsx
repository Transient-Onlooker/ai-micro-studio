import {previewMode} from "./simulator";
import {desktop} from "../src/bridge";
import {translateText,useLocale} from "../src/i18n";
import {invoke} from "@tauri-apps/api/core";
import {useEffect,useRef,useState} from "react";
import {WechatLogoIcon} from "@phosphor-icons/react/dist/csr/WechatLogo";
import {MicrosoftExcelLogoIcon} from "@phosphor-icons/react/dist/csr/MicrosoftExcelLogo";
import {MicrosoftWordLogoIcon} from "@phosphor-icons/react/dist/csr/MicrosoftWordLogo";
import {CalculatorIcon} from "@phosphor-icons/react/dist/csr/Calculator";
import {CircuitryIcon} from "@phosphor-icons/react/dist/csr/Circuitry";
import {CubeIcon} from "@phosphor-icons/react/dist/csr/Cube";
import {GithubLogoIcon} from "@phosphor-icons/react/dist/csr/GithubLogo";
import {FileTextIcon} from "@phosphor-icons/react/dist/csr/FileText";
import {PaintBrushIcon} from "@phosphor-icons/react/dist/csr/PaintBrush";
import {OpenAiLogoIcon} from "@phosphor-icons/react/dist/csr/OpenAiLogo";
import {AppWindowIcon} from "@phosphor-icons/react/dist/csr/AppWindow";
import {FolderOpenIcon} from "@phosphor-icons/react/dist/csr/FolderOpen";
import {Check,LinkSimple,MagnifyingGlass} from "./icons";
import type {SceneProps} from "../src/LayersPage";
import type {Entry} from "./actions";
import "./app-picker.css";

const variants=[["A","最近列表"],["B","图标网格"],["C","窗口预览"],["D","组合"]] as const;
type Variant=typeof variants[number][0];
const params=new URLSearchParams(window.parent.location.search);
const compare=params.has("apps")||params.has("compare");
const requested=variants.find(([key])=>key===params.get("apps")?.toUpperCase())?.[0];
const groups=["全部","办公","开发","设计","工具"] as const;
type Group=typeof groups[number];
type App={path?:string;name:string;short?:string;group?:Exclude<Group,"全部">;aliases:string;icon:typeof Check|"chrome"|"code";color:string;window?:"chat"|"web"|"code"|"calc"};
// 仅供交互比较。图标、窗口和最近记录都来自模拟数据，不访问本机。
const examples:App[]=[
  {name:"微信",group:"办公",aliases:"weixin wechat wx",icon:WechatLogoIcon,color:"#0bb963",window:"chat"},
  {name:"Google Chrome",short:"Chrome",group:"工具",aliases:"谷歌 浏览器",icon:"chrome",color:"#fff",window:"web"},
  {name:"Visual Studio Code",short:"VS Code",group:"开发",aliases:"vscode vs code 代码 编辑器",icon:"code",color:"#fff",window:"code"},
  {name:"计算器",group:"工具",aliases:"calculator calc jisuanqi jsq",icon:CalculatorIcon,color:"#516578",window:"calc"},
  {name:"嘉立创 EDA",group:"设计",aliases:"lceda easyeda 立创",icon:CircuitryIcon,color:"#5066db"},
  {name:"Fusion 360",group:"设计",aliases:"建模 autodesk",icon:CubeIcon,color:"#e37923"},
  {name:"Word",group:"办公",aliases:"文档 microsoft",icon:MicrosoftWordLogoIcon,color:"#2c67c7"},
  {name:"Excel",group:"办公",aliases:"表格 microsoft",icon:MicrosoftExcelLogoIcon,color:"#178353"},
  {name:"GitHub Desktop",short:"GitHub",group:"开发",aliases:"git 版本",icon:GithubLogoIcon,color:"#6743a6"},
  {name:"记事本",group:"工具",aliases:"notepad 文本 jishiben",icon:FileTextIcon,color:"#268bb5"},
  {name:"画图",group:"设计",aliases:"paint 绘图",icon:PaintBrushIcon,color:"#df5473"},
  {name:"ChatGPT",group:"办公",aliases:"openai gpt",icon:OpenAiLogoIcon,color:"#22262b"},
];
export const programs:App[]=previewMode?examples:[];
export const programId=(app:App)=>app.path?"local:"+app.path:"example:打开 "+app.name;

const displayName=(app:App)=>app.short??app.name;
const collators={en:new Intl.Collator("en",{numeric:true,sensitivity:"base"}),"zh-CN":new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"})};


export function useAppChoices(s:SceneProps){
  const [choice,select]=useState<Variant>(requested??"D");
  const variant=compare?choice:"D";
  const [recent,remember]=useState<App[]>(()=>!previewMode?[]:["微信","Visual Studio Code","计算器"].map(name=>programs.find(p=>p.name===name)!));
  const [available,setAvailable]=useState(programs);
  useEffect(()=>{
    if(previewMode||!desktop)return;
    invoke<[string,string][]>("list_layer_apps").then(rows=>setAvailable(rows.map(([name,path])=>({
      ...(examples.find(x=>x.name===name)??{name,aliases:"",icon:FileTextIcon,color:"#54647d"}),path
    })))).catch(()=>setAvailable([]));
  },[]);
  const [pending,setPending]=useState(!!requested);
  useEffect(()=>{
    if(!pending||!s.connected)return;
    if(s.control==="K07")setPending(false);
    else s.editControl("K07");
  },[pending,s.connected,s.control,s.editControl]);
  function record(app:App){
    remember(prev=>[app,...prev.filter(p=>p.name!==app.name)].slice(0,3));
  }
  return {available,variant,select,recent,record,start:pending&&s.control==="K07"};
}
export type AppChoices=ReturnType<typeof useAppChoices>;

export function AppIcon({app}:{app:App}){
  const Glyph=app.icon;
  return <i className="ap-icon" aria-hidden="true" style={{backgroundColor:app.color}}>
    {Glyph==="chrome"?<i className="ap-chrome"/>:Glyph==="code"?
      <svg viewBox="0 0 32 32"><path fill="#1385cd" d="M22 1 30 4v24l-8 3L8 19 3 23l-2-2V11l2-2 5 4zM21 10l-8 6 8 6z" fillRule="evenodd"/><path d="M22 1v30l8-3V4z" fill="#29a6eb"/></svg>:
      <Glyph weight={Glyph===WechatLogoIcon?"fill":"bold"}/>}
  </i>;
}

export function AppSwitch({ui}:{ui:AppChoices}){
  if(!compare)return null;
  return <div className="ap-switch" role="group" aria-label="应用选择方案">
    <span>{variants.find(([key])=>ui.variant===key)?.[1]}</span>
    {variants.map(([key,title])=><button key={key} type="button" title={title} aria-label={key+" "+title}
      aria-pressed={ui.variant===key} onClick={()=>ui.select(key)}>{key}</button>)}
  </div>;
}

// 只画示意缩略图，点击后绑定应用，不保存窗口标题或画面。
function WindowPreview({app}:{app:App}){
  return <div className="ap-window" data-kind={app.window} aria-hidden="true">
    <div className="ap-titlebar"><i/><i/><i/></div>
    <div className="ap-canvas">{Array.from({length:app.window==="calc"?12:5},(_,i)=><i key={i}/>)}</div>
  </div>;
}

export function AppPicker({ui,active,query,search,pick,appOnly=false}:{
  appOnly?:boolean;
  ui:AppChoices;active:string;query:string;search:(q:string)=>void;pick:(item:Entry)=>void;
}){
  const locale=useLocale();
  const byName=collators[locale];
  const {variant,recent,available:programs}=ui;
  const sorted=[...programs].sort((a,b)=>byName.compare(displayName(a),displayName(b)));
  const [group,filter]=useState<Group>("全部");
  const [showAll,expand]=useState(false);
  const [cursor,move]=useState(-1);
  const scroll=useRef<HTMLDivElement>(null);
  const term=query.trim().toLowerCase();
  const windows=variant==="C"&&!showAll&&!term;
  const combined=variant==="D";
  const grid=variant==="B"||combined;
  const file=useRef<HTMLInputElement>(null);
  const [fileError,report]=useState("");
  const ordered=variant==="A"&&!term?[...recent,...programs.filter(app=>!recent.includes(app))]:
    combined?(term?[...sorted,...recent.filter(p=>!programs.includes(p))]:sorted):programs;
  const results=ordered.filter(app=>term?[app.name,translateText(app.name,"en"),app.short,app.aliases,combined?"":app.group,combined?"":(app.group?translateText(app.group,"en"):"")].join(" ").toLowerCase().includes(term):
    windows?!!app.window:variant!=="B"||group==="全部"||app.group===group);
  useEffect(()=>{move(-1);scroll.current?.scrollTo(0,0);},[variant,term,group,showAll]);
  useEffect(()=>{
    if(cursor>=0)scroll.current?.querySelector("[data-cursor=true]")?.scrollIntoView({block:"nearest"});
  },[cursor]);
  function bind(app:App){
    if(!programs.includes(app))ui.record(app);
    pick({id:programId(app),label:"打开 "+app.name,group:"应用程序"});
  }
  function browse(input:HTMLInputElement){
    // 浏览器仅提供文件名。原型不读取文件内容、不推断完整路径、不执行程序。
    const name=input.files?.[0]?.name;
    input.value="";
    if(!name)return;
    if(!/\.exe$/i.test(name)){report("请选择 Windows 应用程序（.exe）。");return;}
    bind({name,aliases:"",icon:AppWindowIcon,color:"#5474bd"});
  }
  const columns=grid?Math.min(4,results.length):windows?2:1;
  return <>
    <label className="ps-search"><MagnifyingGlass/>
      <input type="search" placeholder="搜索应用" aria-label="搜索应用" value={query}
        onChange={e=>search(e.target.value)}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||!results.length)return;
          if(e.key==="Enter"){e.preventDefault();bind(results[cursor]??results[0]);return;}
          const step=e.key==="ArrowUp"?-columns:e.key==="ArrowDown"?columns:
            !term&&columns>1?(e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:0):0;
          if(step){e.preventDefault();move(cursor<0?(step<0?results.length-1:0):(cursor+step+results.length)%results.length);}
        }}/>
    </label>
    {variant==="B"&&!term&&<div className="ap-filters" role="group" aria-label="应用分类">
      {groups.map(name=><button key={name} aria-pressed={group===name} onClick={()=>filter(name)}>{name}</button>)}
    </div>}
    {variant==="C"&&!term&&<div className="ap-windows-head">
      <span>{windows?"正在运行 · 模拟窗口":"全部应用"}</span>
      <button onClick={()=>expand(!showAll)}>{windows?"全部应用":"返回窗口"}</button>
    </div>}
    <div className="ap-scroll" ref={scroll} data-layout={windows?"windows":grid?"grid":"list"} data-combined={combined}>
      {combined&&!term&&<>
        <div className="ap-recent" role="group" aria-label="最近选择">
          <h4>最近选择</h4>
          {recent.map(app=><button key={app.name} type="button" title={"打开 "+app.name}
            aria-label={"最近选择 · "+app.name} aria-pressed={active===programId(app)} onClick={()=>bind(app)}>
            <AppIcon app={app}/><span>{displayName(app)}</span>
          </button>)}
        </div>
        <h4>全部应用</h4>
      </>}
      {results.map((app,i)=>{
        const current=programId(app)===active;
        const heading=variant==="A"&&!term?(i===0?"最近选择":i===recent.length?"其他应用":""):"";
        return <div key={app.name} className="ap-entry">
          {heading&&<h4>{heading}</h4>}
          <button className="ap-item" aria-pressed={current} aria-label={app.name} title={"打开 "+app.name}
            data-cursor={cursor===i} onClick={()=>bind(app)}>
            {windows&&<WindowPreview app={app}/>}
            <span><AppIcon app={app}/><span>{grid||windows?displayName(app):app.name}</span></span>
            {current&&<Check/>}
          </button>
        </div>;
      })}
      {!results.length&&<div className="ap-empty" role="status">{combined?"没找到应用，可换个名称或浏览本机。":"没找到应用，可换个名称或手动填写路径。"}</div>}
    </div>
    {combined&&fileError&&<div className="ap-error" role="alert">{fileError}</div>}
    <div className="ap-footer">
      {combined&&<>
        <input type="file" hidden accept=".exe" ref={file} onChange={e=>browse(e.currentTarget)}/>
        <button type="button" title="选择本机应用程序" onClick={()=>{
          report("");
          if(previewMode){file.current?.click();return;}
          if(!desktop){report("请在桌面版 Studio 中选择应用");return;}
          invoke<string|null>("choose_layer_app").then(path=>{
            if(path)bind({name:path.split(/[\\/]/).pop()||path,path,aliases:"",icon:FileTextIcon,color:"#54647d"});
          }).catch(e=>report(String(e)));
        }}>
          <FolderOpenIcon/>浏览本机
        </button>
      </>}
      {!appOnly&&<><button className="combo-row" aria-label="手动填写应用路径" title="手动填写应用路径" onClick={()=>pick({id:"app",label:"启动应用",group:"应用程序"})}>
        {!combined&&<FolderOpenIcon/>}<span>{combined?"手动填路径":"手动填写应用路径"}</span>
      </button>
      <button onClick={()=>pick({id:"url",label:"打开网址",group:"应用程序"})}><LinkSimple/>打开网址</button></>}
    </div>
  </>;
}
