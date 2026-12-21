import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {CaretLeftIcon as Back} from "@phosphor-icons/react/dist/csr/CaretLeft";
import {EyeIcon as Eye} from "@phosphor-icons/react/dist/csr/Eye";
import {PencilSimpleIcon as Pencil} from "@phosphor-icons/react/dist/csr/PencilSimple";
import {fields,validation} from "./actions";
import {bytes} from "../src/layers";
import type {SceneProps} from "../src/LayersPage";
import "./text-lab.css";

// 兼容旧体验链接，所有入口统一打开右栏简洁输入。
const requested=/^[ABC]$/i.test(new URLSearchParams(window.parent.location.search).get("text")??"");
export const sampleText="请检查这次修改，列出需要注意的问题。";

export function useTextPreview(s:SceneProps){
  const [pending,setPending]=useState(requested);
  useEffect(()=>{
    if(!pending||!s.connected)return;
    if(s.control==="K07")setPending(false);
    else s.editControl("K07");
  },[pending,s.connected,s.control,s.editControl]);
  return pending&&s.control==="K07";
}

type Props={
  value:string;write:(value:string)=>void;
  apply:()=>void;back:()=>void;step?:number;
};
export function TextLab({value,write,apply,back,step}:Props){
  const [preview,show]=useState(false);
  const area=useRef<HTMLTextAreaElement>(null);
  const result=useRef<HTMLOutputElement>(null);
  const inMacro=step!==undefined;
  const problem=inMacro
    ? !value.trim()?"请填写内容。":value.length>2048?"文本超过 2048 个字符。":""
    : validation("text",value);
  useLayoutEffect(()=>{
    const target=preview?result.current:area.current;
    target?.focus({preventScroll:true});
  },[preview]);
  function leave(){
    if(preview)show(false);
    else back();
  }
  return <div className="tx-root" onKeyDownCapture={e=>{
    if(e.nativeEvent.isComposing)return;
    if(e.key==="Escape"){e.preventDefault();e.stopPropagation();leave();}
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z")e.stopPropagation();
  }}>
    <div className="combo-head">
      <button className="combo-back" aria-label={preview?"返回编辑":inMacro?"返回动作宏":"返回上一级"} onClick={leave}><Back/></button>
      <strong>{preview?"填入效果":inMacro?"第 "+step+" 步 · 文本":"文本输入"}</strong>
      <small title={inMacro?value.length+" / 2048 字符":bytes(value)+" / 2048 字节"}>{Array.from(value).length} 字</small>
    </div>
    <textarea ref={area} hidden={preview} aria-label={inMacro?fields.text[0]:"文本输入"} aria-invalid={!!value&&!!problem}
      placeholder="输入要填入的文字" spellCheck={false} value={value} onChange={e=>write(e.target.value)}/>
    {preview&&<output ref={result} tabIndex={-1} aria-label="填入效果">{value}</output>}
    {value&&problem&&<div role="alert" className="tx-error">{problem}</div>}
    <div className="tx-footer">
      <span>仅填入光标处，不发送</span>
      <button className="tx-view" type="button" disabled={!value.trim()} onClick={()=>show(!preview)}>
        {preview?<><Pencil/>编辑</>:<><Eye/>预览</>}
      </button>
      <button className="btn primary" disabled={!!problem} onClick={apply}>{inMacro?"确定步骤":"应用到草稿"}</button>
    </div>
  </div>;
}
