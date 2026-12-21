import {decodeChord,encodeChord} from "../src/layers";
import {formatChord,parseChord} from "./shortcut-input";

// 电脑端步骤只存在于本次模拟会话。纯快捷键和等待仍使用原有的设备编码。
export type MacroStep=string|number|{app:string}|{text:string};
export function stepType(step:MacroStep){
  return typeof step==="string"?"key":typeof step==="number"?"delay":"app" in step?"app":"text";
}
export function summary(step:MacroStep,platform:string){
  if(typeof step==="number")return step+" ms";
  if(typeof step==="string")return formatChord(decodeChord(step),platform);
  return "app" in step?step.app:step.text;
}
export function exampleSteps(platform:string):MacroStep[]{
  const chord=(key:string)=>encodeChord(parseChord((platform==="macos"?"Cmd+":"Ctrl+")+key));
  return [chord("C"),200,chord("V")];
}
export function readSequence(value:string):MacroStep[]{
  // 只接受模拟器内生成的步骤，避免不完整的引用导致编辑器崩溃。
  try{
    const steps=JSON.parse(value);
    if(Array.isArray(steps)&&steps.every(step=>typeof step==="number"||
      typeof step==="string"&&/^[a-f0-9]{14}$/i.test(step)||
      typeof step?.app==="string"||typeof step?.text==="string"))return steps;
  }catch{/* 无效的旧草稿按空序列处理 */}
  return [];
}
export function trialSequence(value:string,platform:string){
  const verbs={key:"按下",delay:"等待",app:"打开",text:"输入"};
  return readSequence(value).map(step=>verbs[stepType(step)]+" "+summary(step,platform)).join(" → ");
}
