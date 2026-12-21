// 在独立浏览器中验证提示音草稿及模拟试听，保持系统音量不变。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
async function check(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.addInitScript(()=>{
    window.starts=[];
    const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(...args){window.starts.push(this.frequency.value);return start.apply(this,args);};
  });
  const f=page.frameLocator("#studio"),d=f.locator("dialog.st-center[open]");
  const btn=name=>f.getByRole("button",{name,exact:true});
  const click=name=>btn(name).click();
  const volume=f.getByRole("slider",{name:"提示音音量"});
  const sleep=f.getByRole("combobox",{name:"自动休眠时间"});
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")));
  const enter=async()=>{await click("设置");await click("设备设置");await volume.waitFor();};
  const save=async()=>{await click("保存到键盘");await f.locator(".ps-save").waitFor({state:"hidden"});};
  try{
    await page.goto(origin+"/?desktop");
    await enter();
    await d.locator("#buzzer-volume:enabled").waitFor();
    assert.equal(await volume.inputValue(),"50");
    assert.equal(await sleep.inputValue(),"15");
    assert.equal(await f.getByText(/预览不支持此操作/).count(),0);
    if(dir)await page.screenshot({path:path.join(dir,"auto-sleep-"+width+".png")});
    await sleep.selectOption("0");
    await d.getByText(/增加耗电/).waitFor();
    await volume.fill("0");assert.equal(await btn("模拟试听").count(),0);
    assert.deepEqual(await f.locator("body").evaluate(()=>window.starts),[]);
    await volume.fill("64");
    await page.waitForFunction(()=>document.querySelector("#studio").contentWindow.starts.length===2);
    assert.deepEqual(await f.locator("body").evaluate(()=>window.starts),[2400,3000]);
    assert.equal(await saved(),null);
    await page.mouse.move(1,1);
    if(dir)await page.screenshot({path:path.join(dir,"volume-"+width+".png")});
    await click("蓝牙");assert.ok(await sleep.isDisabled());assert.ok(await volume.isDisabled());
    await click("断开");assert.equal(await btn("模拟试听").count(),0);
    await click("USB");await click("取消");await d.waitFor({state:"hidden"});
    assert.equal(await f.locator(".ps-save").count(),0);
    await enter();await d.locator("#device-auto-sleep:enabled").waitFor();assert.equal(await sleep.inputValue(),"15");await sleep.selectOption("30");await volume.fill("80");await click("完成");
    await f.locator(".ps-save").waitFor();assert.equal(await saved(),null);
    await page.reload();await f.locator(".ps-save").waitFor();await save();
    const first=await saved();
    assert.equal(first.sleepMinutes,30);assert.equal(first.layout.sleepMinutes,undefined);
    assert.equal(first.generation,1);assert.equal(first.volumePercent,80);
    assert.equal(first.layout.brightness,86);assert.equal(first.layout.layers.length,4);
    assert.equal(first.layout.volumePercent,undefined);
    await enter();assert.equal(await volume.inputValue(),"80");await volume.fill("25");
    await click("完成");await page.keyboard.press("Control+z");await f.locator(".ps-save").waitFor({state:"hidden"});
    await enter();await volume.fill("0");await click("灯光设置");await d.locator("#level").fill("45");await click("完成");
    await save();const second=await saved();
    assert.equal(second.sleepMinutes,30);assert.equal(second.volumePercent,0);assert.equal(second.generation,2);assert.equal(second.layout.brightness,45);
    assert.deepEqual(second.layout.layers,first.layout.layers);
    await enter();await sleep.selectOption("0");await click("完成");await save();
    const last=await saved();
    assert.equal(last.sleepMinutes,0);assert.equal(last.volumePercent,0);
    assert.equal(last.generation,second.generation);assert.deepEqual(last.layout,second.layout);
    await page.evaluate(()=>{const key="ai-micro.design.v1";const saved=JSON.parse(localStorage.getItem(key));saved.sleepMinutes=23;localStorage.setItem(key,JSON.stringify(saved));});
    await page.reload();await enter();await d.locator("#device-auto-sleep:enabled").waitFor();
    assert.equal(await sleep.inputValue(),"23");
    await volume.fill("30");await click("完成");await save();
    assert.equal((await saved()).sleepMinutes,23);
    assert.deepEqual(errors,[]);
    console.log("休眠、提示音读取、试听、静音、断线、取消、撤销、草稿恢复、单独及混合保存通过",width,height);
  }finally{await page.close()}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"chrome",args:["--mute-audio"]});
  try{await Promise.all([[1120,680],[800,560]].map(size=>check(browser,...size)));}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
