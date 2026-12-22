import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, buildSync } from "esbuild";
import { JSDOM } from "jsdom";

const directory = fileURLToPath(new URL(".", import.meta.url));
const moduleCode = buildSync({
  absWorkingDir: directory, entryPoints: ["./layers.ts"], bundle: true,
  write: false, format: "esm", platform: "node",
}).outputFiles[0].text;
const {
  initialLayout, checkedLayout, checkedDraft, checkedLayer, encodeChord, decodeChord, changeAvailability,
  layerPresets, targetFor, placeLayer, reorder, importFile, exportFile, sameLayout,
} = await import("data:text/javascript;base64," + Buffer.from(moduleCode).toString("base64"));
const defaults = layerPresets("windows");
const id = "host:64420fe0-83de-49af-a161-42e667f94776";

test("预设和换机配置独立，开机首层必须启用，六层范围内保持 Agent 唯一", () => {
  const base = initialLayout();
  assert.deepEqual(base.layers,[{name:"Codex",agent:"codex-desktop",enabled:true,sessions:true,color:"#FFFFFF",keys:{}}]);
  const expanded = defaults.slice(0,4);
  assert.deepEqual(checkedLayout(base), base);
  assert.deepEqual(checkedLayout({ ...base, layers:expanded }).layers, expanded);
  assert.throws(() => checkedLayout({ ...base, layers:[...expanded,defaults[1]] }), /一个|一层/);
  assert.throws(() => changeAvailability(base.layers, 0));
  const disabled = changeAvailability(expanded, 0);
  assert.equal(disabled[0].agent, "workbuddy");
  assert.equal(disabled[1].enabled,false);
  assert.throws(() => reorder(disabled, 1, 0));
  assert.equal(reorder(expanded, 3, 0)[0].agent,"");
  assert.equal(expanded[0].agent, "codex-desktop");
  const six = [...expanded,defaults[3],defaults[3]];
  assert.equal(targetFor(six,defaults[3]),-1);
  assert.equal(targetFor(six,defaults[1]),1);
  assert.throws(() => placeLayer(six,defaults[1],2));
  assert.throws(() => checkedLayout({ ...base, layers:[...six,defaults[3]] }));
  assert.throws(() => checkedLayer(defaults[4]), /分配/);
  const incomplete = { ...base, layers: [{ ...defaults[4], name:"" }] };
  assert.deepEqual(checkedDraft(incomplete), incomplete);
  assert.throws(() => checkedLayout(incomplete));
  assert.throws(() => exportFile("backup", incomplete, "windows"));
  assert(checkedLayer({ ...defaults[4], sessions:true }));
  const black = checkedLayout({ ...base, brightness:0, layers:six });
  assert.equal(black.layers.length,6);
  assert.equal(black.brightness,0);
  assert(checkedLayout({ ...base, layers: [layerPresets("macos")[3]] }));
});
const codec = await import("data:text/javascript;base64," + Buffer.from(buildSync({
  absWorkingDir: directory, entryPoints:["./compactLayout.ts"], bundle:true, write:false, format:"esm",
}).outputFiles[0].contents).toString("base64"));
test("AML2 扩展层按 ID 区分并保留匿名会话层，拒绝冒用和损坏的 ID",()=>{
  const ids=["codex-desktop","workbuddy","claude-desktop","community-openclaw","deepseek","community-agent-2"];
  const layers=ids.map(agent=>({...defaults[0],name:"同名",agent}));
  const layout=checkedLayout({...initialLayout(),layers});
  const bytes=codec.encodeCompact(layout);
  assert.deepEqual(codec.decodeDevice(bytes).layout,layout);
  const start=Buffer.from(bytes).indexOf("community-openclaw");
  assert.equal(bytes[start-1],18);
  assert.equal(bytes[start-13],4);
  for(const n of [0,1,59,255]){
    const bad=bytes.slice();bad[start-1]=n;
    assert.throws(()=>codec.decodeDevice(bad));
  }
  for(const agent of ["community-openclaw","community-codex","community-aaa_","community-A","community-","community-community-x","community-"+ "a".repeat(49)]){
    assert.throws(()=>checkedLayout({...layout,layers:[...layers.slice(0,5),{...defaults[0],agent}]}));
  }
  const anonymous=checkedLayout({...initialLayout(),layers:[{...defaults[4],sessions:true}]});
  assert.deepEqual(codec.decodeDevice(codec.encodeCompact(anonymous)).layout,anonymous);
});
test("AML2 兼容旧版 JSON，电脑动作只传 UUID 与类型，保留中文层名和各触发动作",()=>{
  const layout=checkedLayout({...initialLayout(),layers:[{...defaults[0],name:"设计工具",keys:{
    K07:[id],"K08:double":["mute"],"K13:hold":["01000000000000",5000,"02040500000000"],
    JOY_DOWN:["off"], ENC_CW:["vol+"],
  }}]});
  assert.deepEqual(codec.decodeDevice(codec.encodeDevice(layout,false)).layout,layout);
  for(let type=4;type<=10;type++){
    const hints=new Map([[id.slice(5),type]]);
    const data=codec.encodeDevice(layout,true,hints);
    assert.deepEqual(codec.decodeDevice(data),{layout,hints});
    assert.throws(()=>codec.decodeDevice(data.slice(0,-1)));
    assert.throws(()=>codec.decodeDevice(Uint8Array.from([...data,0])));
    assert.equal(Buffer.from(data).includes("host:"),false);
  }
});
test("六层 276 个触发位、4416 步，32 KiB 边界和旧固件容量保护",()=>{
  let n=0;
  const layers=Array.from("ABCDEF",name=>({...defaults[3],name,color:"#FFFFFF",
    keys:Object.fromEntries(codec.slots.map(key=>[key,Array.from({length:16},()=>
      n++<1249?"00040506070809":"00040506070800")]))}));
  const layout=checkedLayout({...initialLayout(),layers});
  assert.throws(()=>codec.encodeDevice(layout,false),/12 KiB/);
  const data=codec.encodeCompact(layout);
  assert.equal(data.length,32768);
  assert.deepEqual(checkedLayout(codec.decodeDevice(data).layout),layout);
  layout.layers[5].keys.K01[0]="00040506070809";
  assert.throws(()=>checkedLayout(layout),/32 KiB/);
});

test("单层和整机文件互斥，导入后保留其他层，导出不包含系统秘密或会话数据", () => {
  const config = { ...initialLayout(), layers:defaults.slice(0,4), brightness:31 };
  const single = { ...defaults[1], keys: { K09: [id], "K07:double": ["01060000000000", 150, "01190000000000"] } };
  const source = exportFile("layer",single,"windows");
  const file = importFile("layer",source);
  assert.deepEqual(file.content, single);
  assert.throws(() => importFile("backup",source));
  const next = placeLayer(config.layers,file.content,1);
  assert.equal(next[0],config.layers[0]);
  assert.equal(next[2],config.layers[2]);
  assert.equal(next[3],config.layers[3]);
  const backup = exportFile("backup",config,"windows");
  assert.deepEqual(importFile("backup",backup).content,config);
  assert.throws(() => importFile("layer",backup));
  assert.throws(() => importFile("backup",backup.replace('"version": 1','"version": 2')));
  assert.throws(() => importFile("backup",backup.replace("AI Micro","Wrong device")));
  assert.throws(() => importFile("backup",backup.slice(30)));
  assert.throws(() => importFile("backup"," ".repeat(131073)));
  for (const key of ["value","command","session","token","secret","path"]) {
    assert.throws(() => exportFile("layer",{...single,[key]:"private"},"windows"));
    assert.throws(() => exportFile("backup",{...config,[key]:"private"},"windows"));
  }
  assert.throws(() => checkedLayer({...single,keys:JSON.parse('{"__proto__": ["off"]}')}));
  assert.throws(() => checkedLayer({...single,agent:"constructor"}));
});

test("校验 HID 左右修饰键、输入编号、宏顺序、延时、大小和未知动作", () => {
  const chord = { modifiers:131,keys:[4,5,6,7,8,9] };
  assert.deepEqual(decodeChord(encodeChord(chord)),chord);
  const one = "00040000000000";
  const valid = { K13:[one,1,one,5000], K07:["off"], "K03:hold":[id], K02:["vol+"], ENC_CW:["mute"], JOY_UP:["vol-"] };
  assert.deepEqual(checkedLayer({ ...defaults[0],keys:valid }).keys,valid);
  for(const invalid of [["00000000000000"],["00040400000000"],["00000400000000"],["00020000000000"],[one,0],
    [one,5001],[one,1.2], [200],[],["host:x"],["vol+",one],["javascript:cmd"],[id,one],Array(17).fill(one)])
    assert.throws(() => checkedLayer({ ...defaults[0],keys:{K01:invalid} }));
  for(const code of ["K1","K14","K00","K01:press","TOUCH","ENC_CW:double"])
    assert.throws(() => checkedLayer({ ...defaults[0], keys:{ [code]:[one] } }));
  assert.throws(() => checkedLayer({...defaults[0],name:"控".repeat(17)}));
  const many = { ...defaults[3], keys:Object.fromEntries(Object.keys(defaults[3].keys).map(id=>[id,Array(16).fill(one)])) };
  assert.doesNotThrow(() => checkedLayout({...initialLayout(),layers:Array(6).fill(many)}));
  const ordered = { ...initialLayout(), layers:[defaults[3]] };
  assert(sameLayout(ordered,{...ordered,layers:[{...defaults[3],keys:Object.fromEntries(Object.entries(defaults[3].keys).reverse())}]}));
  assert(!sameLayout(ordered,{...ordered,brightness:20}));
});

test("添加社区 Agent 后预选新层，可同时添加 DeepSeek 和另一插件，不自动写设备",async t=>{
  const bundle=await build({
    absWorkingDir:directory, platform:"browser",format:"iife",bundle:true,write:false,jsx:"automatic",
    loader:{".css":"empty"}, define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"live",setup(b){
      b.onResolve({filter:/^\.\/simulator$/},()=>({path:fileURLToPath(new URL("./studioLive.ts",import.meta.url))}));
    }}],
    stdin:{resolveDir:directory,loader:"tsx",contents:
      'import {createRoot} from "react-dom/client"; import LayersApp from "./LayersApp";'+
      'import {AddLayer} from "../design/AddLayer"; import {defaultConfig} from "./model";'+
      'window.cfg=defaultConfig();const root=createRoot(document.getElementById("root"));window.unmount=()=>root.unmount();'+
      'root.render(<LayersApp presentation={{AddLayer}}/>);'},
  });
  const dom=new JSDOM('<main id="root"></main>',{url:"https://layers.invalid/",runScripts:"outside-only"});
  const w=dom.window,calls=[];
  // 生产清单来自 Rust 构建产物。这里以插件元数据模拟 IPC，验证无需手动注册即可选层。
  const plugins=[{manifest:{id:"agent-2",name:"第二插件"},slots:[],bindings:{},grants:[]},
    ...Array.from({length:15},(_,i)=>({
      manifest:{id:"ide-"+i,name:"示例 IDE "+i,capabilities:{sessions:true}},
      studio:{runtime:"native",symbol:"ID",color:"#4680E8",setup:"随本机运行",options:{}},
      revision:0,slots:[],bindings:{},grants:[]
    }))];
  Object.assign(w,{isTauri:true,TextEncoder,TextDecoder,structuredClone,__TAURI_INTERNALS__:{
    invoke:async(name,args)=>{
      calls.push(name);
      if(name==="runtime_status")return {platform:"windows"};
      if(name==="read_config")return w.cfg;
      if(name==="community_list")return structuredClone(plugins);
      if(name==="community_register"){
        const entry={manifest:args.manifest,slots:[],bindings:{},grants:[]};
        plugins.push(entry);return entry;
      }
      if(name==="get_layers")return {connected:true,layout:initialLayout(),layer:1,generation:2,epoch:3,message:"已连接"};
      return [];
    },
  }});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  t.after(()=>{w.unmount?.();w.close();});
  w.eval(bundle.outputFiles[0].text);
  async function click(query,label=""){
    for(let i=0;i<30;i++){
      await tick();
      const button=[...w.document.querySelectorAll(query)].find(b=>!b.disabled&&b.textContent.includes(label));
      if(button){button.click();await tick();return;}
    }
    assert.fail(query+label+" 未出现，"+w.document.body.textContent.slice(-300));
  }
  await click(".l-empty");
  const search=w.document.querySelector(".al-search");
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,"value").set.call(search,"ide-14");
  search.dispatchEvent(new w.Event("input",{bubbles:true}));await tick();
  await click(".al-option","示例 IDE 14");
  assert.equal(w.document.querySelector(".al-option[aria-pressed=true] .al-badge").textContent,"ID");
  assert.match(w.document.querySelector(".al-preview").textContent,/随本机运行/);
  await click(".al-actions .primary");
  assert(!calls.includes("community_register"));
  const layer=JSON.parse(w.localStorage.getItem("ai-micro.unified.v1.draft")).layout.layers[1];
  assert.equal(layer.agent,"community-ide-14");
  assert.equal(layer.color,"#4680E8");
  assert.deepEqual(Object.keys(layer).sort(),["agent","color","enabled","keys","name","sessions"]);
  await click(".l-empty");
  await click(".al-option","添加社区 Agent");
  await click(".community-dialog button","确认添加");
  assert.equal(w.document.querySelector(".al-option[aria-pressed=true] .al-name")?.textContent,"OpenClaw");
  await click(".al-actions .primary");
  for(const label of ["DeepSeek Harness","第二插件"]){
    await click(".l-empty");
    assert(![...w.document.querySelectorAll(".al-name")].some(n=>n.textContent==="OpenClaw"));
    await click(".al-option",label);
    await click(".al-actions .primary");
  }
  assert.equal(w.document.querySelectorAll(".l-layer").length,5);
  assert(!calls.some(c=>["write_layers","community_pair","ensure_deepseek_plugin"].includes(c)));
});

const uiCode = buildSync({
  absWorkingDir: directory, platform:"browser", format:"iife", bundle:true, write:false, jsx:"automatic", loader:{".css":"empty"},
  define:{"process.env.NODE_ENV":'"production"'},
  stdin:{ resolveDir:directory, loader:"tsx", contents:
    'import {createRoot} from "react-dom/client"; import {Layers} from "./LayersPage";' +
    'const root=createRoot(document.getElementById("root"));window.unmount=()=>root.unmount();' +
    'root.render(<Layers status={window.testStatus} onAgent={()=>{}} onBack={()=>{}}/>);' },
}).outputFiles[0].text;
const tick = () => new Promise(resolve=>setTimeout(resolve,20));
async function render(t, {connectError, status={platform:"windows"}, blockedSnapshot, settingsError} = {}) {
  // 用独立 jsdom 和模拟的 Tauri 桥验证渲染、冲突和写入顺序，不接触真实键盘或配置。
  const dom = new JSDOM('<main id="root"></main>',{url:"https://layers.invalid/",runScripts:"outside-only"});
  const w=dom.window;
  let state={connected:false,layout:initialLayout(),layer:1,generation:2,epoch:3,message:"未连接"};
  const calls=[];
  let poll;
  Object.assign(w,{testStatus:status,isTauri:true,TextEncoder,structuredClone,setInterval:fn=>{poll=fn;return 1;},
    __TAURI_INTERNALS__:{invoke:async (name,args)=>{
      calls.push({name,args});
      if(name==="list_host_actions") return [];
      if(name==="open_input_monitoring_settings" && settingsError) throw settingsError;
      if(name==="connect_layers" && connectError) throw connectError;
      if(name==="connect_layers" && blockedSnapshot) {
        state={...state,message:blockedSnapshot};
        return structuredClone(state);
      }
      if(name==="disconnect_layers") state={...state,connected:false,message:"已断开连接"};
      if(name==="connect_layers") state={...state,connected:true,generation:state.generation+1};
      if(name==="select_layer") state={...state,layer:args.layer,epoch:state.epoch+1};
      if(name==="write_layers") state={...state,layout:args.layout,generation:state.generation+1};
      return structuredClone(state);
    }}});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  w.eval(uiCode);
  t.after(()=>{w.unmount();w.close();});
  await tick();await tick();
  const get=selector=>w.document.querySelector(selector);
  async function click(selector, text="") {
    const button=[...w.document.querySelectorAll(selector)].find(b=>b.textContent.includes(text));
    assert(button,"找不到 "+selector+" "+text);
    assert(!button.disabled,"按钮被停用 "+text);
    button.click(); await tick();
  }
  const key = id => click(`button[data-key="${id}"]`);
  const escape = async selector => {
    get(selector).dispatchEvent(new w.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
    await tick();
  };
  return {w,calls,get,click,key,escape,refresh:async patch=>{state={...state,...patch};await poll();await tick();}};
}

test("首屏不选中按键，按需展开，Esc 还原焦点，再次点键或切换编辑层时收起",async t=>{
  const {get,key,escape,w,click,refresh,calls}=await render(t);
  assert.equal(get('.key-hit[aria-pressed="true"]'),null);
  assert.equal(get(".l-side"),null);
  assert.equal(get(".l-draft"),null);
  await key("K07");
  assert.equal(get('.key-hit[aria-pressed="true"]').dataset.key,"K07");
  assert.equal(get(".l-side h2").textContent,"K07");
  assert.equal(get(".l-toggle"),null);
  await escape(".l-keys select");
  assert.equal(get(".l-side"),null);
  assert.equal(w.document.activeElement,get('[data-key="K07"]'));
  await key("K01");
  assert(get('[aria-label="上排六键模式"]'));
  await click(".l-toggle button","会话");
  assert.equal(get(".l-draft"),null);
  await key("K01");
  assert.equal(get(".l-side"),null);
  await refresh({connected:true,layout:{...initialLayout(),layers:defaults.slice(0,4)}});
  await key("K06");
  assert(get(".l-toggle"));
  await click(".l-layer","办公快捷键");
  assert.equal(get(".l-side"),null);
  assert.equal(get('.key-hit[aria-pressed="true"]'),null);
  assert.match(get(".l-connection").textContent,/Codex/);
  assert(get(".l-activate"));
  await key("K01");
  assert.equal(get(".l-toggle"),null);
  assert(get(".l-keys select"));
  assert.equal(get(".l-draft"),null);
  assert(!calls.some(c=>c.name==="write_layers" || c.name==="select_layer"));
});

test("上排六键留白，下排七键保留实物图标，切层和改键只更新悬停及朗读提示",async t=>{
  const {get,key,click,refresh,w}=await render(t);
  const cap=id=>get(`.l-keyboard button.key-hit[data-key="${id}"]`);
  function prints() {
    const icons=[];
    for (let n=1;n<=13;n++) {
      const id="K"+String(n).padStart(2,"0");
      const button=cap(id);
      assert.equal(button.textContent,"",id);
      assert.equal(button.getAttribute("aria-label"),button.title,id);
      assert(button.title.includes(id),id);
      assert.equal(button.childElementCount,n<=6 ? 0 : 1,id);
      if (n<=6) continue;
      const image=button.querySelector("img");
      assert(image?.getAttribute("src"),id);
      assert.equal(image.getAttribute("alt"),"",id);
      icons.push(image.src);
    }
    return icons;
  }
  const office={...defaults[3],keys:{...defaults[3].keys,"K07:double":["vol+"]}};
  await refresh({connected:true,layout:{...initialLayout(),layers:[defaults[0],office]}});
  const original=prints();
  assert.equal(new Set(original).size,7);
  assert.match(original[4],/\/keycaps\/microphone\.svg$/);
  assert.match(original[5],/\/keycaps\/edit\.svg$/);
  assert.match(original[6],/\/keycaps\/assistant\.svg$/);
  assert.match(cap("K01").title,/会话 1/);
  assert.match(cap("K07").title,/跟随插件/);
  await click(".l-layer","办公快捷键");
  assert.deepEqual(prints(),original);
  assert.match(cap("K01").title,/Ctrl\+C/);
  assert.match(cap("K07").title,/Ctrl\+X/);
  await key("K07");
  const select=get(".l-keys select");
  select.value="mute";
  select.dispatchEvent(new w.Event("change",{bubbles:true}));
  await tick();
  assert.deepEqual(prints(),original);
  assert.match(cap("K07").title,/静音切换/);
});

test("K11 使用带底部短横的 1U 麦克风生产稿", () => {
  const svg = readFileSync(new URL("../public/keycaps/microphone.svg", import.meta.url), "utf8");
  const { window } = new JSDOM(svg, { contentType: "image/svg+xml" });
  try {
    // 早期 2U 预览图仅有支杆。1U 稿在支杆下端添加了圆角短横。
    const foot = window.document.querySelector("g > g > rect");
    assert.ok(foot, "缺少麦克风底部短横");
    assert.deepEqual(["x", "y", "width", "height", "rx"].map(k => Number(foot.getAttribute(k))),
      [8.4, 21.1, 7.2, 1.8, 0.9]);
  } finally {
    window.close();
  }
});

test("旋钮、摇杆与触摸键按需显示各自设置，不出现上排模式开关",async t=>{
  const {get,key,w,click}=await render(t);
  const tabs=()=>[...w.document.querySelectorAll(".gesture-tabs button")].map(b=>b.textContent);
  await key("ENC");
  assert.deepEqual(tabs(),["顺时针","逆时针","按下"]);
  assert.equal(get(".l-toggle"),null);
  await key("JOY");
  assert.deepEqual(tabs(),["上","下","左","右"]);
  assert.equal(get(".l-toggle"),null);
  await key("TOUCH");
  assert.match(get(".l-hints").textContent,/双击.*三击.*长按/);
  assert.equal(get(".l-toggle, .gesture-tabs, .l-keys select"),null);
  await click('button[aria-label="关闭按键设置"]');
  assert.equal(get(".l-side"),null);
  assert.equal(get(".l-draft"),null);
});

test("连接失败不依赖草稿栏显示，提示可关闭且保留重试入口",async t=>{
  const {get,click,calls}=await render(t,{connectError:"未找到测试键盘"});
  assert.equal(get(".l-message")?.textContent,undefined);
  await click(".l-connect","连接键盘");
  assert.match(get('[role="alert"]').textContent,/未找到测试键盘/);
  assert.equal(get(".l-draft"),null);
  await click('button[aria-label="关闭提示"]');
  assert.equal(get(".l-message")?.textContent,undefined);
  await click(".l-connect","连接键盘");
  assert.equal(calls.filter(c=>c.name==="connect_layers").length,2);
});

test("桌面端断开时，即使 USB 状态晚一帧更新，也不闪现正在重连",async t=>{
  const dom=new JSDOM('<main id="root"></main>',{url:"https://layers.invalid/",runScripts:"outside-only"});
  const w=dom.window;
  t.after(()=>w.close());
  Object.assign(w,{TextEncoder,structuredClone});
  const bundle=await build({
    absWorkingDir:directory,platform:"browser",bundle:true,write:false,jsx:"automatic",loader:{".css":"empty"},
    define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"studio-live",setup(builder){
      builder.onResolve({filter:/^\.\/simulator$/},()=>({path:fileURLToPath(new URL("./studioLive.ts",import.meta.url))}));
    }}],
    stdin:{resolveDir:directory,loader:"tsx",contents:`
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      import {syncDevice} from "./studioLive";
      import {initialLayout} from "./layers";
      import {ConnectionBadge,useConnectionPreview} from "../design/ConnectionPreview";
      const root=createRoot(document.getElementById("root"));
      function Bar({connected}){
        const model=useConnectionPreview({connected,dirty:false,busy:false});
        return <ConnectionBadge m={model} details={()=>{}}/>;
      }
      window.frame=(connected,usb)=>flushSync(()=>{
        syncDevice({transport:"USB HID"},{connected:usb,layout:initialLayout(),layer:1},{});
        root.render(<Bar connected={connected}/>);
      });
      window.unmount=()=>root.unmount();
    `},
  });
  w.eval(bundle.outputFiles[0].text);
  for(let i=0;i<3;i++){
    w.frame(true,true);
    assert.match(w.document.body.textContent,/有线/);
    for(const usb of [true,false]){
      w.frame(false,usb);
      const button=w.document.querySelector(".cp-retry");
      assert.equal(button.textContent,"连接键盘");
      assert(!button.disabled);
    }
  }
  w.unmount();
});

test("手动断开保留草稿，重新连接不自动写入",async t=>{
  const {calls,get,click,w}=await render(t);
  await click(".l-connect","连接键盘");
  await click(".l-empty");await click(".l-presets button","WorkBuddy");await click(".dialog-actions .primary","添加到草稿");
  const draft=()=>w.localStorage.getItem("ai-micro.unified.v1.draft");
  const before=draft();
  assert(before.includes("WorkBuddy"));
  await click(".l-disconnect","断开连接");
  assert.match(get(".l-draft").textContent,/离线草稿/);
  assert.equal(draft(),before);
  await click(".l-connect","连接键盘");
  assert.equal(draft(),before);
  assert.equal(calls.filter(x=>x.name==="disconnect_layers").length,1);
  assert(!calls.some(x=>x.name==="write_layers"));
});

test("冷启动不接管设备，离线添加预设不写入，连接后检查差异，确认后按代次写入，编辑和切层独立",async t=>{
  const {calls,get,click,w}=await render(t);
  assert(!calls.some(c=>c.name==="connect_layers"));
  assert.equal(get(".l-draft"),null);
  await click(".l-empty");await click(".l-presets button","WorkBuddy");await click(".dialog-actions .primary","添加到草稿");
  assert(w.localStorage.getItem("ai-micro.unified.v1.draft").includes("WorkBuddy"));
  assert.match(get(".l-draft").textContent,/离线草稿/);
  assert.equal(get(".l-draft .primary"),null);
  assert(!calls.some(c=>c.name==="write_layers"));
  await click(".l-connect","连接键盘");
  assert.equal(get(".l-activate"),null);
  await click(".l-draft .primary","核对差异");
  assert(!calls.some(c=>c.name==="write_layers"));
  await click(".dialog-actions .primary","确认写入");
  const writes = calls.filter(c=>c.name==="write_layers");
  assert.equal(writes.length,1); assert.equal(writes[0].args.generation,3);
  assert.equal(writes[0].args.layout.layers[1].agent,"workbuddy");
  assert.equal(w.localStorage.getItem("ai-micro.unified.v1.draft"),null);
  assert.equal(get(".l-draft"),null);
  assert.match(get(".l-message").textContent,/已保存到键盘/);
  assert(!calls.some(c=>c.name==="select_layer"));
  await click(".l-activate","切到此层");
  const select=calls.find(c=>c.name==="select_layer");
  assert.equal(select.args.epoch,3); assert.equal(select.args.layer,2);
  assert.match(get(".l-connection").textContent,/WorkBuddy/);
  assert.equal(get(".l-activate"),null);
});

test("层设置中调整顺序和直接删除只改草稿，取消放弃保留修改，确认放弃还原键盘布局",async t=>{
  const {get,click,key,refresh,calls,w}=await render(t);
  const order=()=>[...w.document.querySelectorAll(".l-name")].map(el=>el.textContent);
  await refresh({connected:true,layout:{...initialLayout(),layers:defaults.slice(0,2)}});
  assert.equal(get(".l-draft, .l-properties, .l-danger"),null);
  await click(".l-layer","WorkBuddy");
  await key("K07");
  await click('button[aria-label="层设置"]');
  await click(".l-properties button","前移");
  assert.deepEqual(order(),["WorkBuddy","Codex"]);
  assert.equal(get(".l-side, .l-activate"),null);
  assert.match(get(".l-connection").textContent,/Codex/);
  assert.match(get(".l-draft .primary").textContent,/保存到键盘/);
  await click('button[aria-label="层设置"]');
  await click(".l-properties button","删除这一层");
  assert.deepEqual(order(),["Codex"]);
  assert.equal(get("dialog[open]"),null);
  assert.match(get(".al-receipt").textContent,/已删除「WorkBuddy」/);
  await click(".al-receipt button","撤销");
  assert.deepEqual(order(),["WorkBuddy","Codex"]);
  await click('button[aria-label="层设置"]');
  await click(".l-properties button","删除这一层");
  assert.deepEqual(order(),["Codex"]);
  await click('button[aria-label="层设置"]');
  assert(get('[aria-label="启用此层"]').disabled);
  assert.equal(get(".l-danger"),null);
  assert.equal(get(".l-properties .dialog-actions"),null);
  await click(".l-properties .dialog-close");
  await click(".l-draft button","放弃草稿");
  await click(".dialog-actions button","取消");
  assert(w.localStorage.getItem("ai-micro.unified.v1.draft"));
  await click(".l-draft button","放弃草稿");
  await click(".dialog-actions .primary","放弃草稿");
  assert.deepEqual(order(),["Codex","WorkBuddy"]);
  assert.equal(get(".l-draft"),null);
  assert.equal(w.localStorage.getItem("ai-micro.unified.v1.draft"),null);
  assert(!calls.some(c=>c.name==="write_layers" || c.name==="select_layer"));
});

test("预览期间换机或配置变化，禁止旧对话框写入并保留编辑草稿",async t=>{
  const {calls,get,click,w,refresh,key}=await render(t);
  await click(".l-connect","连接键盘");
  assert.equal(get(".l-draft"),null);
  await key("K01");
  await click(".l-toggle button","功能");
  await click(".l-draft .primary","保存到键盘");
  await refresh({generation:4,layout:{...initialLayout(),brightness:32}});
  await click(".dialog-actions .primary","确认写入");
  assert(!calls.some(c=>c.name==="write_layers"));
  assert(get(".l-error").textContent.includes("变化"));
  assert(w.localStorage.getItem("ai-micro.unified.v1.draft").includes('"sessions":false'));
});

test("上排六键模式整组切换，宏设置在会话模式保留，延时和快捷键按顺序保存",async t=>{
  const {get,w,click,key}=await render(t);
  await key("K01");
  await click(".l-toggle button","功能");
  assert.equal(get(".l-keys option").textContent,"未分配");
  const select = async (selector,value) => {
    const item = get(selector); item.value=value; item.dispatchEvent(new w.Event("change",{bubbles:true})); await tick();
  };
  await click(".gesture-tabs button","双击");
  await select(".l-keys select","macro");
  await click(".shortcut-modifiers button","左 Ctrl");
  await select(".native-fields select","6");
  await click(".l-seq-grid button","延时");
  await click(".l-seq-grid .l-tools button","按键");
  await click(".shortcut-modifiers button","左 Ctrl");
  await select(".native-fields select","25");
  await click(".dialog-actions button","应用到草稿");
  await click(".l-toggle button","会话");
  assert.equal(w.document.querySelectorAll('[data-key-mode="session"]').length,6);
  const draft=JSON.parse(w.localStorage.getItem("ai-micro.unified.v1.draft"));
  assert.deepEqual(draft.layout.layers[0].keys["K01:double"],["01060000000000",100,"01190000000000"]);
  assert.equal(draft.layout.layers[0].sessions,true);
  await click(".l-toggle button","功能");
  assert.equal(w.document.querySelectorAll('[data-key-mode="session"]').length,0);
  assert(get(".l-assignment").textContent.includes("100 ms"));
});

test("提示词拒绝换行和 Tab，内容不写入导出的布局或设备",async t=>{
  const {get,w,click,calls,key,escape}=await render(t);
  await key("K07");
  const select=get(".l-keys select");
  select.value="host"; select.dispatchEvent(new w.Event("change",{bubbles:true})); await tick();
  await escape(".l-dialog textarea");
  assert(get(".l-side"),"弹窗中按 Esc 不应同时关闭按键设置");
  const set=Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,"value").set;
  for(const bad of ["私密内容\n第二行","私密内容\t表格"]){
    const input=get(".l-dialog textarea");
    set.call(input,bad); input.dispatchEvent(new w.Event("input",{bubbles:true}));await tick();
    assert(get(".dialog-actions .primary").disabled);
    assert(get(".l-dialog .native-error").textContent.includes("Tab"));
  }
  await click(".dialog-actions button","取消");
  assert(!calls.some(c=>c.name==="save_host_action" || c.name==="write_layers"));
  assert.equal(w.localStorage.getItem("ai-micro.unified.v1.draft"),null);
});

test("实际导入入口区分整机与单层，预览和取消都不修改草稿，完整恢复需二次确认写入",async t=>{
  const {get,w,click,calls}=await render(t);
  const input = get('input[type=file]');
  const file = async raw => {
    Object.defineProperty(input,"files",{value:[{size:raw.length,text:async()=>raw}],configurable:true});
    input.dispatchEvent(new w.Event("change",{bubbles:true}));
    await tick();
  };
  const single=exportFile("layer",defaults[1],"windows");
  const backup=exportFile("backup",{...initialLayout(),layers:defaults.slice(0,3)},"windows");
  await click(".l-empty"); await click(".l-dialog button","从本地文件");
  await file(backup);
  assert(get(".l-error").textContent.includes("整机备份"));
  await click(".l-empty"); await click(".l-dialog button","从本地文件");
  await file(single);
  assert.equal(get(".l-dialog select").value,"1");
  await click(".dialog-actions button","取消");
  assert.equal(w.localStorage.getItem("ai-micro.unified.v1.draft"),null);
  await click('button[aria-label="设备与备份"]');
  await click(".l-dialog button","恢复全部配置");
  await file(backup);
  assert.equal(w.localStorage.getItem("ai-micro.unified.v1.draft"),null);
  await click(".dialog-actions button","替换全部草稿");
  assert.equal(w.document.querySelectorAll(".l-layer").length,3);
  assert(!calls.some(c=>c.name==="write_layers"));
});
test("系统动作独立编码，保持旧音量码，拒绝保留码",()=>{
  const ids=["vol+","vol-","mute","play-pause", "previous", "next", "bright+", "bright-", "wheel-up", "wheel-down", "wheel-left", "wheel-right", "lock-win", "shot-win", "lock-mac", "shot-mac", "sleep"];
  const ops=[1,2,3,...Array.from({length:14},(_,i)=>32+i)];
  for(const [i,id] of ids.entries()){
    const layout=initialLayout();layout.layers[0].keys.K07=[id];
    const data=codec.encodeCompact(checkedLayout(layout));
    assert.equal(data.at(-1),ops[i]);
    assert.deepEqual(codec.decodeDevice(data).layout,layout);
    data[data.length-1]=46;assert.throws(()=>codec.decodeDevice(data));
  }
});

const permissionError="蓝牙 HID 访问被系统拒绝，原始错误：hidapi error: hid_open_path: failed to open IOHIDDevice from mach entry: (0xE00002E2) (iokit/common) not permitted";
test("分层连接被拒时只显示中文，手动打开系统设置失败也不暴露驱动信息",async t=>{
  const status={platform:"macos",connectionIssue:"hid-access-blocked",deviceConnected:false};
  const {get,click,calls,refresh}=await render(t,{status,blockedSnapshot:permissionError,settingsError:"open failed"});
  assert.equal(get(".l-input-help"),null);
  await click(".l-connect");
  const card=get(".l-input-help");
  assert.match(card.textContent,/连接键盘需要开启/);
  assert.doesNotMatch(card.textContent,/[a-zA-Z]|0x/);
  assert.equal(get(".l-connection").title,"");
  assert.equal(get("details").open,false);
  assert(!calls.some(c=>c.name==="open_input_monitoring_settings"));
  await click("summary");
  assert.match(card.textContent,/重新添加/);
  await click("button","打开输入监控");
  assert.equal(calls.filter(c=>c.name==="open_input_monitoring_settings").length,1);
  assert.match(card.textContent,/请手动前往/);
  assert.doesNotMatch(card.textContent,/[a-zA-Z]/);
  await click('[aria-label="关闭提示"]');
  await refresh({message:permissionError});
  assert.equal(get(".l-message")?.textContent,undefined);
  assert.doesNotMatch(get(".l-connection").title,/[a-zA-Z]/);
  await click(".l-connect");
  assert(get(".l-input-help"));
  await refresh({connected:true,message:"已连接"});
  assert.equal(get(".l-message")?.textContent,undefined);
  assert(!calls.some(c=>c.name==="write_layers"));
});
test("驱动错误先于状态到达也可引导授权",async t=>{
  const {get,click,refresh}=await render(t,{status:{platform:"macos"},connectError:permissionError});
  await click(".l-connect");
  assert(get(".l-input-help"));
  await refresh({connected:true,message:"已连接"});
  assert.equal(get(".l-message")?.textContent,undefined);
});
test("其他系统的驱动错误不显示英文或错误的输入监控入口",async t=>{
  const {get,click}=await render(t,{connectError:permissionError});
  await click(".l-connect");
  assert.equal(get(".l-input-help"),null);
  assert.doesNotMatch(get(".l-message").textContent,/[a-zA-Z]/);
});
test("普通断连提示不引导用户修改系统权限",async t=>{
  const {get,click}=await render(t,{status:{platform:"macos"},blockedSnapshot:"device removed"});
  await click(".l-connect");
  assert.equal(get(".l-input-help"),null);
  assert.match(get(".l-message").textContent,/检查电源和连接/);
});
