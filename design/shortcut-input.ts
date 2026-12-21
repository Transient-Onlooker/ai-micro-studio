import { keyOptions, modifierLabel, modifierOptions, type Shortcut } from "../src/shortcuts";

export const emptyChord=():Shortcut=>({modifiers:0,keys:[]});
export const filled=(chord:Shortcut)=>!!(chord.modifiers || chord.keys.length);

export function parts(chord:Shortcut, platform:string){
  return [
    ...modifierOptions.filter(m=>chord.modifiers&m.bit).map(m=>{
      const name=modifierLabel(m,platform);
      return {name,label:name.replace(/^左 /,""),code:m.code,without:{...chord,modifiers:chord.modifiers^m.bit}};
    }),
    ...chord.keys.map(usage=>{
      const key=keyOptions.find(k=>k.usage===usage)!;
      return {name:key.label,label:key.label,code:key.code,without:{...chord,keys:chord.keys.filter(k=>k!==usage)}};
    }),
  ];
}

export function formatChord(chord:Shortcut,platform:string){
  return parts(chord,platform).map(p=>p.label==="小键盘 +"?"NumpadAdd":p.label).join(" + ");
}

const modifiers=new Map([
  ["ctrl",1],["control",1],["shift",2],["alt",4],["opt",4],["option",4],
  ["win",8],["windows",8],["cmd",8],["command",8],["meta",8],
]);
const aliases=new Map([
  ["return","enter"],["del","delete"],["ins","insert"],["pgup","pageup"],["pgdn","pagedown"],
  ["left","arrowleft"],["right","arrowright"],["up","arrowup"],["down","arrowdown"],
]);
const compact=(s:string)=>s.toLowerCase().replace(/\s/g,"");
const symbols:Record<string,string>={"⌘":"Cmd","⌃":"Ctrl","⇧":"Shift","⌥":"Alt"};

// 只解析本地键表中的一个组合。分隔符是加号，绝不执行粘贴的字符串。
export function parseChord(input:string):Shortcut {
  const next=emptyChord();
  const tokens=input.replaceAll("＋","+").replace(/[⌘⌃⇧⌥]\s*\+?\s*/g,m=>symbols[m[0]]+"+").split("+");
  for(const token of tokens){
    if(!token.trim())throw Error("请补全加号后的按键。");
    const name=compact(token);
    const mod=modifiers.get(name.replace(/^(left|right|左|右)/,""));
    if(mod){
      const bit=/^(right|右)/.test(name)?mod*16:mod;
      if(next.modifiers&bit)throw Error("同一个修饰键只需写一次。");
      next.modifiers|=bit;
      continue;
    }
    const target=aliases.get(name)??name;
    const key=keyOptions.find(k=>[k.key,k.label,k.code].some(v=>v && compact(v)===target));
    if(!key)throw Error("未识别的键名，可用 B 鼠标拼键。");
    if(next.keys.includes(key.usage))throw Error("普通按键不能重复。");
    if(next.keys.length>=6)throw Error("普通按键最多 6 个。");
    next.keys.push(key.usage);
  }
  return next;
}

export const groups=[
  ["字母",20,Array.from("QWERTYUIOPASDFGHJKLZXCVBNM",letter=>4+letter.charCodeAt(0)-65)],
  ["数字",5,[30,31,32,33,34,35,36,37,38,39]],
  ["功能",6,[58,59,60,61,62,63,64,65,66,67,68,69]],
  ["编辑",5,[41,43,40,44,42,73,76,74,77,75,78,80,82,81,79]],
  ["符号",6,[45,46,47,48,49,51,52,53,54,55,56]],
  ["数字区",6,[95,96,97,84,85,86,92,93,94,87,88,83,89,90,91,98,99]],
  ["更多",3,[57,70,71,72,101,50,100]],
] as const;
export const compactKeys:Record<number,string>={
  42:"退格",50:"非美式 #",57:"大写锁定",70:"截屏",71:"滚动锁定",75:"PgUp",78:"PgDn",83:"Num",88:"回车",100:"非美式 \u005c",
};
export function presets(platform:string){
  const mac=platform==="macos",main=mac?"Cmd":"Ctrl";
  return [
    ["复制",main+"+C"],["粘贴",main+"+V"],["撤销",main+"+Z"],["保存",main+"+S"],
    ["全选",main+"+A"],["查找",main+"+F"],["切换应用",mac?"Cmd+Tab":"Alt+Tab"],
    ["截图",mac?"Cmd+Shift+4":"Win+Shift+S"],
  ];
}
