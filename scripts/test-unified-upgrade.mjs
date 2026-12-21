import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

const load=name=>{
  const built=buildSync({entryPoints:[fileURLToPath(new URL("../src/"+name+".ts",import.meta.url))],
    bundle:true,write:false,format:"esm",platform:"browser"});
  return import("data:text/javascript;base64,"+Buffer.from(built.outputFiles[0].contents).toString("base64"));
};
const {importFile,initialLayout}=await load("layers");
const {connectWeb,changeWeb,crc32,checkWebBindings,isLayeredFirmware}=await load("webLayers");
test("网页识别旧分层固件、beta 和正式版，排除旧板卡与无效版本",()=>{
  for(const version of ["0.3.0-unified-dev.7","0.3.0-unified","0.3.0-beta.7","0.3.0","1.0.0"])
    assert.equal(isLayeredFirmware(version),true,version);
  for(const version of ["0.2.19-ai-micro-agent","0.2.99","0.3.0-beta","0.3.0-beta.07","0.3.0-other",""])
    assert.equal(isLayeredFirmware(version),false,version);
});
const create=()=>Array.from({length:20},(_,i)=>({mode:i<14?"native":"disabled",modifiers:0,keys:[]}));
const file=(bindings,agentKeysMode="task")=>JSON.stringify({device:"AI Micro",kind:"codex-keymap",version:1,
  platform:"browser",content:{version:4,revision:0,agentKeysMode,bindings}});
test("旧版键位按实体位置映射，保留未启用的六键和原生模式",()=>{
  const bindings=create();
  assert.deepEqual(importFile("layer",file(bindings)).content,initialLayout().layers[0]);
  bindings[0]={mode:"keyboard",modifiers:1,keys:[6]};
  bindings[11]={mode:"consumer",keys:[233],modifiers:0};
  bindings[14]={mode:"keyboard",keys:[25],modifiers:1};
  const layer=importFile("layer",file(bindings,"custom")).content;
  assert.equal(layer.sessions,false);
  assert.deepEqual(layer.keys.K07,["01060000000000"]);
  assert.deepEqual(layer.keys.ENC_CW,["vol+"]);
  assert.deepEqual(layer.keys.K01,["01190000000000"]);
  assert.deepEqual(layer.keys.K06,["off"]);
  assert.throws(()=>importFile("backup",file(bindings)));
});
test("旧版媒体与滚动保持方向",()=>{
  for(const [mode,code,id] of [["consumer",205,"play-pause"],["consumer",181,"next"],["consumer",182,"previous"],
    ["wheel",1,"wheel-up"],["wheel",2,"wheel-down"],["wheel",3,"wheel-left"],["wheel",4,"wheel-right"]]){
    const bindings=create();bindings[1]={mode,keys:[code],modifiers:0};
    assert.deepEqual(importFile("layer",file(bindings)).content.keys.K08,[id]);
  }
});
test("旧版文件带不兼容动作或非法数据时整层停止",()=>{
  for(const item of [{mode:"apple_fn",keys:[]},{mode:"wheel",keys:[5]}, {mode:"keyboard",keys:[4,4]},
      {mode:"keyboard",keys:[256]}, {mode:"consumer",keys:[255]}, {mode:"host",keys:[]}]){
    const bindings=create();bindings[1]={modifiers:0,...item};
    assert.throws(()=>importFile("layer",file(bindings)));
  }
  assert.throws(()=>importFile("layer",file(create().slice(1))));
});

// 测试设备按 Report 7 分片返回真实格式，不访问本机 USB。
class Board extends EventTarget{
  opened=false;line="";log=[];online=false;generation=3;version="0.3.0-unified-dev.3";corrupt=false;
  bytes=new TextEncoder().encode(JSON.stringify(initialLayout()));
  async open(){this.opened=true;}
  async close(){this.opened=false;}
  reply(message){
    for(let i=0;i<message.length;i+=15){
      const part=message.slice(i,i+15),buf=new Uint8Array(19);
      buf.set([161,(i?0:1)|(i+part.length===message.length?2:0),i/15,part.length]);
      buf.set(new TextEncoder().encode(part),4);
      this.dispatchEvent(Object.assign(new Event("inputreport"),{reportId:7,data:new DataView(buf.buffer)}));
    }
  }
  async sendReport(id,buf){
    assert.equal(id,7);assert.equal(buf[0],161);
    if(buf[1]&1)this.line="";
    this.line+=String.fromCharCode(...buf.slice(4,4+buf[3]));
    if(!(buf[1]&2))return;
    const [verb,session,seq,payload]=this.line.split("\t");this.log.push(verb);
    if(verb==="AMSTATUS")return this.reply("AMSTATUS\t"+JSON.stringify({layer:1,epoch:2,online:this.online,
      channel:this.channel,savedBrightness:this.savedBrightness,generation:this.generation,configSize:this.bytes.length,configCrc:crc32(this.bytes),firmwareVersion:this.version}));
    if(verb==="AMHELLO"){
      this.online=true;
      return this.reply("AMHELLO\t"+JSON.stringify({session,protocol:"ai-micro-agent-v1",hardware:"AI Micro",
        version:this.version,slots:6,capabilities:["unified-layers-v1"]}));
    }
    if(verb==="AMREAD"){
      const piece=Buffer.from(this.bytes.slice(+payload,+payload+256));
      if(this.corrupt)piece[0]^=1;
      return this.reply(["AMDATA",seq,payload,piece.toString("hex")].join("\t"));
    }
    if(verb==="AMBEGIN"){
      this.next=[];this.header=payload.split(":").map(Number);
      if(this.channel)assert.equal(this.header.shift(),this.channel);
      assert.equal(this.header[0],this.generation);
    }
    if(verb==="AMCHUNK"){
      const [offset,hex]=payload.split(":");assert.equal(+offset,this.next.length);
      this.next.push(...Buffer.from(hex,"hex"));
    }
    if(verb==="AMCOMMIT"){
      this.bytes=new Uint8Array(this.next);
      if(this.channel)this.savedBrightness=JSON.parse(new TextDecoder().decode(this.bytes)).brightness;
      assert.equal(this.header[1],this.bytes.length);assert.equal(this.header[2],crc32(this.bytes));this.generation++;
    }
    if(verb==="AMBYE")this.online=false;
    this.reply("AMACK\t"+seq);
  }
}
const board=new Board();
globalThis.window=globalThis;
Object.defineProperty(globalThis,"navigator",{configurable:true,value:{hid:{requestDevice:async()=>[board]}}});
test("网页遇到旧固件、设备被 Studio 占用时只查询状态，不抢占会话",async()=>{
  const v=board.version;board.version="0.1.80-ai-micro-idf-nimble";
  await assert.rejects(connectWeb(),/导出/);
  board.version=v;board.online=true;
  await assert.rejects(connectWeb(),/正在使用/);
  assert.deepEqual(board.log,["AMSTATUS","AMSTATUS"]);board.online=false;
});
test("网页手动保存后回读，其他客户端改动时拒绝覆盖，损坏分片也会释放连接",async()=>{
  assert.equal(crc32(new TextEncoder().encode("123456789")),0xcbf43926);
  const {layout,generation}=await connectWeb();assert.equal(board.online,false);
  const modern=structuredClone(layout);modern.layers[0].keys.K07=["next"];
  const start=board.log.length;
  await assert.rejects(changeWeb({layout:modern,generation}),/更新键盘固件/);
  assert.equal(board.log.length,start);
  const next=structuredClone(layout);next.brightness=37;next.layers[0].name="我的应用";
  const done=await changeWeb({layout:next,generation});
  assert.equal(done.generation,generation+1);assert.deepEqual(done.layout,next);
  board.generation++;
  await assert.rejects(changeWeb({layout,generation:done.generation}),/布局已变化/);
  assert.equal(board.log.filter(v=>v==="AMCOMMIT").length,1);
  board.corrupt=true;await assert.rejects(connectWeb(),/校验失败/);
  assert.equal(board.online,false);board.corrupt=false;
});

test("网页以原层号保护同名层、电脑端动作和宏，只接受明确的替换、重排与删除",()=>{
  const base=initialLayout();
  const first={...base.layers[0],agent:"",sessions:false,name:"办公",keys:{K08:["host:12345678-1234-1234-1234-123456789abc"]}};
  const second={...first,keys:{K08:["01060000000000",100,"01190000000000"]}};
  const before={...base,layers:[first,second]};
  const edits={origins:[1,0],removed:[],reset:[]};
  const check=(layers,changes=edits,assigned)=>checkWebBindings(before,{...base,layers},changes,assigned);
  check([second,first]);
  assert.throws(()=>check([first,second]),/电脑端/);
  assert.throws(()=>check([first,first],{...edits,origins:[0,0]}),/电脑端/);
  assert.throws(()=>check([second,first,first],{...edits,origins:[1,0,-1]}),/电脑端/);
  assert.throws(()=>check([second],{...edits,origins:[1]}),/电脑端/);
  check([second],{...edits,origins:[1],removed:[0]});
  const replaced=[second,{...first,keys:{K08:["mute"]}}];
  assert.throws(()=>check(replaced,edits,new Map([["1/K08","mute"]])),/电脑端/);
  assert.throws(()=>check(replaced,edits,new Map([["0/K08","vol+"]])),/电脑端/);
  check(replaced,edits,new Map([["0/K08","mute"]]));
});

test("网页核对配置通道，同内容同代次也拒绝跨通道写入并沿用全局亮度",async()=>{
  board.channel=1;board.savedBrightness=49;board.version="0.3.0-beta.11";
  const start=await connectWeb();
  assert.equal(start.channel,1);
  assert.equal(start.layout.brightness,49);
  board.channel=2;
  const index=board.log.length;
  await assert.rejects(changeWeb({channel:start.channel,layout:{...start.layout,brightness:38},generation:start.generation}),/通道已变化/);
  assert(!board.log.slice(index).includes("AMBEGIN"));
  const current=await connectWeb();
  assert.equal(current.channel,2);
  const next=await changeWeb({channel:current.channel,layout:{...current.layout,brightness:38},generation:current.generation});
  assert.equal(next.layout.brightness,38);assert.equal(next.channel,2);
  board.channel=4;
  await assert.rejects(connectWeb(),/通道信息异常/);
  board.channel=undefined;board.savedBrightness=undefined;
});
