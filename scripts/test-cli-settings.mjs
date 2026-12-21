import {test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import {fileURLToPath} from "node:url";

async function mount(t,mock=()=>undefined,keyboard=false){
  const root=fileURLToPath(new URL("../",import.meta.url));
  const bundle=await build({
    absWorkingDir:root,platform:"browser",format:"iife",bundle:true,write:false,
    jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"desktop",setup(b){
      b.onResolve({filter:/^\.\/DevicePanel$/},()=>({path:root+"src/LiveUpdates.tsx"}));
      b.onResolve({filter:/^\.\/AgentDiagnostics$/},()=>({path:root+"src/LiveDiagnostics.tsx"}));
      b.onResolve({filter:/^\.\/simulator$/},()=>({path:root+"src/studioLive.ts"}));
    }}],
    stdin:{resolveDir:root,loader:"tsx",contents:`
      import {createRoot} from "react-dom/client";
      ${keyboard?'import {Layers} from "./src/LayersPage";import {porcelain} from "./design/Porcelain";':""}
      import {SettingsCenter} from "./design/SettingsCenter";
      import {initialLayout} from "./src/layers";
      import {useSessionFeed,syncDevice,getState} from "./src/studioLive";
      window.connect=(version)=>syncDevice({firmware:version,transport:"USB HID"},{layout:initialLayout(),layer:1,connected:!!version},{});
      window.read=getState;
      const root=createRoot(document.getElementById("root"));
      window.unmount=()=>root.unmount();
      function View(){
        useSessionFeed();
        return <SettingsCenter s={{layout:initialLayout(),pos:0,platform:"windows",config:{revision:7},savedBrightness:86,deviceBrightness:86,connected:true}} preview={()=>{}}/>;
      }
      root.render(${keyboard?'<Layers presentation={porcelain} status={{platform:"windows",transport:"USB HID"}} onAgent={()=>{}} onBack={()=>{}}/>':'<View/>'});
    `},
  });
  const {window:w}=new JSDOM('<main id="root"></main>',{url:"https://studio.invalid/",pretendToBeVisual:true,runScripts:"outside-only"});
  t.after(()=>{w.unmount?.();w.close();});
  const calls=[];
  Object.assign(w,{isTauri:true,TextEncoder,structuredClone,__TAURI_EVENT_PLUGIN_INTERNALS__:{unregisterListener(){}},__TAURI_INTERNALS__:{transformCallback:cb=>cb,invoke:async(name,args)=>{
    if(name==="plugin:event|listen"&&args.event==="studio-editor"){w.editorRequest=args.handler;return 1;}
    calls.push({name,args});
    if(name.endsWith("_session_slots"))return {slots:[]};
    return mock(name,args);
  }}});
  const timers=new Map();
  const schedule=w.setTimeout.bind(w);
  w.setTimeout=(fn,ms,...args)=>{
    if(![5000,12000,900000,21600000].includes(ms))return schedule(fn,ms,...args);
    const id=Symbol();timers.set(id,{fn,ms});return id;
  };
  const clear=w.clearTimeout.bind(w);
  w.clearTimeout=id=>typeof id==="symbol"?timers.delete(id):clear(id);
  async function fire(ms){
    for(let i=0;i<50;i++){
      for(const [id,job] of timers)if(job.ms===ms){
        timers.delete(id);await job.fn();return;
      }
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail("未找到计时器 "+ms);
  }
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  if(keyboard){
    w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
    w.ResizeObserver=class{observe(){} disconnect(){}};
    w.requestAnimationFrame=fn=>w.setTimeout(fn,1);
    w.cancelAnimationFrame=w.clearTimeout;
    w.HTMLElement.prototype.scrollTo=()=>{};
    w.HTMLElement.prototype.scrollIntoView=()=>{};
    w.setInterval=fn=>{w.poll=fn;return 1;};
  }
  w.eval(bundle.outputFiles[0].text);
  const find=async selector=>{
    for(let i=0;i<50;i++){
      const el=w.document.querySelector(selector);
      if(el)return el;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail("未找到 "+selector);
  };
  await find(".pd-gear");
  return {w,find,calls,fire};
}
test("滑动实时发送临时音量、亮度，取消释放预览且不写入",async t=>{
  const {w,find,calls}=await mount(t,name=>name==="read_device_volume"
    ?{deviceId:"usb-test",revision:3,buzzerEnabled:true,previewSupported:true,volumePercent:50,sleepMinutes:15}:undefined);
  w.connect("0.3.0-beta.7");
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const change=(el,n)=>{
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,"value").set.call(el,String(n));
    el.dispatchEvent(new w.Event("input",{bubbles:true}));
  };
  const sent=name=>calls.filter(c=>c.name===name).map(c=>c.args);
  (await find('[aria-label="设置"]')).click();
  const volume=await find("#buzzer-volume:enabled");
  assert.equal(sent("preview_device_volume").length,0);
  assert.doesNotMatch(w.document.body.textContent,/模拟试听|^试听$/m);
  change(volume,22);change(volume,33);change(volume,44);
  for(let i=0;i<100&&sent("preview_device_volume").length<2;i++)await pause(10);
  assert.deepEqual(sent("preview_device_volume").map(c=>c.volume),[22,44]);
  // 上一次发送 44 后有 300 ms 节流。等窗口结束再开始下一次拖动，避免 12 也被静音取消。
  await pause(320);
  change(volume,12);change(volume,18);change(volume,0);
  await pause(360);
  assert.deepEqual(sent("preview_device_volume").map(c=>c.volume),[22,44,12]);
  (await find('[aria-label="灯光设置"]')).click();
  const level=await find("#level");
  change(level,16);await pause(170);
  const light=sent("preview_brightness").at(-1);
  assert.equal(light.value,16);assert.equal(light.revision,7);
  change(level,0);await pause(175);
  assert.equal(sent("preview_brightness").at(-1).value,0);
  Array.from(w.document.querySelectorAll(".st-center button")).find(b=>b.textContent==="取消").click();
  await pause(90);
  assert.equal(sent("preview_brightness").at(-1).value,null);
  assert.equal(sent("preview_brightness").at(-1).owner,light.owner);
  assert.ok(!calls.some(c=>["save_device_volume","write_layers","save_config"].includes(c.name)));
});
test("配置页只管理图层与备份，不显示或读取 CLI 历史",async t=>{
  const {w,find,calls}=await mount(t);
  (await find('[aria-label="设置"]')).click();
  (await find('[aria-label="通用设置"]')).click();
  assert.equal((await find(".st-center .st-check")).textContent,"检查更新");
  assert.match(w.document.body.textContent,/软件与固件/);
  (await find('[aria-label="配置管理"]')).click();
  await find(".st-center h4");
  const content=w.document.querySelector(".st-center").textContent;
  for(const label of ["导入或替换层","导出当前层","备份全部图层","恢复图层备份"])assert.ok(content.includes(label));
  assert.doesNotMatch(content,/CLI|aimicro guide|修改记录/);
  assert(!calls.some(c=>["cli_toggle","cli_settings","cli_undo"].includes(c.name)));
});
test("官方版没有分层 HID 时仍能从 USB 检查固件，明确确认后才安装",async t=>{
  let firmware={phase:"idle",version:"",current:""};
  const {w,find,calls}=await mount(t,name=>{
    if(name==="check_firmware_update")firmware={phase:"available",current:"v0.1.13-ai-micro-reference",version:"0.3.0"};
    if(name==="update_status")return {app:{phase:"idle"},firmware,busy:false};
  });
  (await find(".pd-gear")).click();
  (await find('[aria-label="通用设置"]')).click();
  (await find(".st-check")).click();
  (await find(".pd-tabs button:nth-child(2)")).click();
  await find('.pd-tabs button:nth-child(2)[aria-pressed="true"]');
  const press=async label=>{
    for(let i=0;i<60;i++){
      const btn=[...w.document.querySelectorAll(".preview-device button")].find(b=>b.textContent===label&&!b.disabled);
      if(btn){btn.click();await new Promise(resolve=>setTimeout(resolve,15));return;}
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    assert.fail("未找到按钮 "+label);
  };
  await press("检查更新");
  assert.match((await find(".preview-device [role=alert]")).textContent,/Input.*不提供回退/);
  assert.match(w.document.body.textContent,/官方版 0\.1\.13/);
  await press("更新固件");
  await press("取消");
  assert(!calls.some(c=>c.name==="install_firmware_update"));
  await press("更新固件");
  await press("确认更新");
  assert.equal(calls.filter(c=>c.name==="install_firmware_update").length,1);
});
test("层设置直接删除只改草稿，关闭弹窗并可单独撤销，保留原编辑层和按键",async t=>{
  const codex={name:"Codex",enabled:true,agent:"codex-desktop",sessions:true,color:"#FFFFFF",keys:{K11:["09000000000000"]}};
  const claude={...codex,name:"Claude Code",agent:"claude-desktop",keys:{}};
  const layout={v:1,brightness:86,follow:false,remind:true,layers:[codex,claude]};
  const snapshot={connected:true,layer:1,epoch:1,generation:1,message:"",layout};
  const {find,w,calls}=await mount(t,(name,args)=>{
    if(name==="get_layers")return structuredClone(snapshot);
    if(name==="list_host_actions"||name==="list_layer_apps")return [];
    if(name==="write_layers"){snapshot.layout=args.layout;snapshot.generation++;return structuredClone(snapshot);}
  },true);
  const click=async selector=>{(await find(selector)).click();await new Promise(resolve=>setTimeout(resolve,40));};
  const doc=w.document,selected=()=>doc.querySelector(".l-tab[data-selected=true] .l-name").textContent;
  const writes=()=>calls.filter(c=>c.name==="write_layers").length;
  await click(".l-tab:nth-child(2) .l-layer");
  await click(".l-tab:nth-child(2) .l-more");await click(".lm-remove");
  assert.equal(doc.querySelector("dialog[open]"),null);
  assert.equal(selected(),"Codex");
  assert.match((await find(".al-receipt")).textContent,/已删除「Claude Code」/);
  assert.equal(writes(),0);
  await click(".al-receipt .l-quiet");
  assert.equal(selected(),"Claude Code");
  assert.equal(doc.querySelector(".ps-save"),null);
  await click(".l-tab:first-child .l-more");await click(".lm-remove");
  assert.equal(selected(),"Claude Code");
  assert.equal(doc.querySelector(".l-layer[aria-current=true]"),null);
  await click(".l-more");
  assert.equal((await find(".lm-remove")).disabled,true);
  await click(".dialog-close");
  await click(".al-receipt .l-quiet");
  assert.equal(selected(),"Claude Code");
  await click(".l-tab:nth-child(2) .l-more");await click(".lm-remove");
  assert.equal(writes(),0);
  await click(".ps-save");
  assert.equal(writes(),1);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.layout.layers)),[codex]);
});

test("不开设置也能发现更新，网络错误静默重试，断开仅清除固件提示",async t=>{
  let attempts=0;
  const {w,find,calls,fire}=await mount(t,(name,args)=>{
    if(name==="discover_update"){
      if(args.kind==="firmware"){
        assert.equal(args.currentFirmware,"0.3.0-beta.7");
        return "0.3.0";
      }
      if(++attempts===1)throw Error("offline");
      return attempts===2?"0.3.1":null;
    }
    if(name==="update_status")return {app:{phase:"idle"},firmware:{phase:"idle"},busy:false};
  });
  await fire(12000);
  assert.equal(w.read().updates.app,false);
  assert.equal(w.document.querySelectorAll("dialog[open]").length,0);
  await fire(900000);
  const gear=await find('.pd-gear[data-notify=true]');
  assert.match(gear.title,/软件可更新/);
  w.connect("0.3.0-beta.7");await fire(5000);
  await find('.pd-gear[title*="2 项更新"]');
  assert.equal(w.document.querySelectorAll("dialog[open]").length,0);
  assert(!calls.some(c=>/^(check_|install_|update_status)/.test(c.name)));
  gear.click();
  (await find(".pd-alert")).click();
  await find(".preview-device .pd-line");
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.match(w.document.querySelector(".pd-line").textContent,/发现新版本0.3.1/);
  assert.equal(w.document.querySelectorAll(".pd-tabs i").length,2);
  (await find(".preview-device .dialog-close")).click();
  w.connect("");
  await find('.pd-gear[title*="软件可更新"]');
  await fire(21600000);
  await find('.pd-gear[data-notify=false]');
  assert(!calls.some(c=>c.name.startsWith("install_")));
});

test("旧设备断开以后返回的版本不会污染新设备",async t=>{
  let finish;
  const {w,find,fire}=await mount(t,(name,args)=>{
    if(name==="discover_update"&&args.kind==="firmware"&&args.currentFirmware==="0.3.0-beta.7")
      return new Promise(resolve=>{finish=resolve;});
    return null;
  });
  w.connect("0.3.0-beta.7");
  const first=fire(5000);
  for(let i=0;!finish&&i<80;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(typeof finish,"function");
  w.connect("0.3.0");
  await fire(5000);
  finish("0.3.0");
  await first;
  assert.equal(w.read().updates.firmware,false);
  await find('.pd-gear[data-notify=false]');
});

test("浏览 K10 和按法时允许 CLI，回读更新圆环，编辑中和草稿仍受保护",async t=>{
  const layer={name:"Codex",enabled:true,agent:"codex-desktop",sessions:true,color:"#FFFFFF",keys:{K10:["002A0000000000"]}};
  const snapshot={connected:true,layer:1,epoch:1,generation:1,message:"",layout:{v:1,brightness:86,follow:false,remind:true,layers:[layer]}};
  const {find,w,calls}=await mount(t,name=>{
    if(name==="get_layers")return structuredClone(snapshot);
    if(name==="list_host_actions"||name==="list_layer_apps")return [];
  },true);
  const blocked=()=>calls.findLast(c=>c.name==="cli_editor_state"&&"dirty" in c.args)?.args.dirty;
  const settle=()=>new Promise(resolve=>setTimeout(resolve,40));
  const click=async selector=>{(await find(selector)).click();await settle();};
  await click('[data-key="K10"]');
  await find('.combo[data-page="home"]');
  assert.equal(blocked(),false);
  for(const label of ["双击","长按","单击"]){
    await click('.gs-tabs [aria-label="'+label+'"]');
    assert.equal(blocked(),false);
  }
  assert.match((await find(".combo-home")).textContent,/退格/);
  layer.keys={};snapshot.generation++;
  await w.poll();await settle();
  assert.match((await find(".combo-home")).textContent,/跟随插件/);
  assert.equal(blocked(),false);
  await click('[data-sector="shortcut"]');
  assert.equal(blocked(),true);
  await click(".combo-back");
  assert.equal(blocked(),false);
  await click('[aria-label="停用此动作"]');
  await find(".ps-save");
  assert.equal(blocked(),true);
  await click('[aria-label="关闭按键设置"]');
  assert.equal(blocked(),true);
});
test("CLI 接续当前录入、拒绝过期编辑、保存失败保留草稿、撤销与丢弃",async t=>{
  const layer={name:"Codex",enabled:true,agent:"codex-desktop",sessions:true,color:"#FFFFFF",keys:{}};
  const snapshot={connected:true,layer:1,epoch:1,generation:1,message:"",layout:{v:1,brightness:86,follow:false,remind:true,layers:[layer]}};
  let request,reply,fail=true,writes=0,pause;
  const {find,w}=await mount(t,async(name,args)=>{
    if(name==="get_layers")return structuredClone(snapshot);
    if(name==="list_host_actions"||name==="list_layer_apps")return [];
    if(name==="cli_take")return request;
    if(name==="cli_reply")reply=args;
    if(name==="cli_stage"){
      const next=structuredClone(args.before);
      if(args.patch.brightness!=null)next.brightness=args.patch.brightness;
      if(args.patch.layers){
        const keys=args.patch.layers[0].keys;
        assert.equal(keys["K10:double"],"Ctrl+Shift+S");
        next.layers[0].keys["K10:double"]=["03160000000000"];
      }
      if(pause)await pause();
      return next;
    }
    if(name==="write_layers"){
      writes++;
      if(fail)throw Error("保存失败");
      snapshot.layout=structuredClone(args.layout);snapshot.generation++;
      return structuredClone(snapshot);
    }
  },true);
  const settle=()=>new Promise(resolve=>setTimeout(resolve,45));
  const click=async selector=>{(await find(selector)).click();await settle();};
  const send=async(op,fields={},error)=>{
    request={op,...fields};reply=null;await w.editorRequest({payload:"test"});
    if(error)assert.match(reply.error,error);else assert(!reply.error,reply.error);
    return reply.data;
  };
  await settle();
  const {revision}=await send("editor");
  const focused=await send("focus",{revision,layer:1,key:"K10:double"});
  assert.equal(focused.key,"K10:double");
  await click('[data-sector="shortcut"]');
  await click('.sc-mods>button');
  const editing=await send("editor");
  assert.equal(editing.shortcut.chord,"Ctrl");
  await send("append",{value:"Shift+S",revision:focused.revision},/已变化/);
  pause=()=>click('.sc-mods>button:nth-of-type(2)');
  await send("append",{value:"Shift+S",revision:editing.revision},/已变化/);
  pause=null;await click('.sc-mods>button:nth-of-type(2)');
  await send("append",{value:"Shift+S",revision:(await send("editor")).revision});
  await find('.combo[data-page="home"]');
  const draft=await send("draft");
  assert.equal(draft.dirty,true);
  assert.equal(draft.layout.layers[0].keys["K10:double"][0],"03160000000000");
  await send("brightness",{value:70,revision:draft.revision});
  assert.equal((await send("diff")).edits.length,2);
  assert.equal(writes,0);
  await send("undo",{revision:(await send("editor")).revision});
  const diff=await send("diff");
  assert.equal(diff.edits.length,1);
  await send("save",{revision:diff.revision},/保存失败/);
  await settle();assert.equal((await send("editor")).dirty,true);
  fail=false;
  assert.equal((await send("save",{revision:(await send("editor")).revision})).verified,true);
  await settle();assert.equal((await send("editor")).dirty,false);
  await send("brightness",{value:80,revision:(await send("editor")).revision});
  await send("discard",{revision:(await send("editor")).revision});
  assert.equal((await send("draft")).layout.brightness,86);
  assert.equal(writes,2);
});

test("三个通道分别恢复草稿，不把相同的布局当作同一通道",async t=>{
  const layer={name:"Codex",enabled:true,agent:"codex-desktop",sessions:true,color:"#FFFFFF",keys:{}};
  const snapshot={connected:true,layer:1,channel:1,epoch:1,generation:1,message:"",layout:{v:1,brightness:86,follow:false,remind:true,layers:[layer]}};
  const {find,w,calls}=await mount(t,name=>{
    if(name==="get_layers")return structuredClone(snapshot);
    if(name==="list_host_actions"||name==="list_layer_apps")return [];
  },true);
  await find('[data-key="K10"]');
  const key="ai-micro.unified.v1.draft.channel2";
  w.localStorage.setItem(key, JSON.stringify({layout:{...snapshot.layout,brightness:38},base:snapshot.layout}));
  for(const channel of [2,3,1,2]){
    snapshot.channel=channel;snapshot.generation++;
    await w.poll();
    await new Promise(resolve=>setTimeout(resolve,60));
    assert.match((await find(".cp-inline")).textContent,new RegExp("#"+channel));
    assert.equal(!!w.document.querySelector(".ps-save"),channel===2);
    assert.equal(JSON.parse(w.localStorage.getItem(key)).layout.brightness,38);
  }
  assert.equal(calls.some(c=>c.name==="write_layers"),false);
});
