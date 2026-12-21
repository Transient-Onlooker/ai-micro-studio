// 在隔离的模拟设备上比较连接展示。不会访问实体 USB、蓝牙或日常客户端。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 极简顶栏","B 设备胶囊","C 离线提示条"];
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const generation=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")||"{}").generation??1);
  async function shot(name){
    await page.mouse.move(1,1);
    assert.ok(await f.locator(".l-header").evaluate(el=>{
      const boxes=[...el.children].map(x=>x.getBoundingClientRect());
      return el.scrollWidth<=el.clientWidth+1&&boxes.every((b,i)=>i===0||b.left>=boxes[i-1].right-1);
    }),name+" 顶栏溢出");
    if(dir)await page.screenshot({path:path.join(dir,"connection-"+name+"-"+width+".png"),animations:"disabled"});
  }
  try{
    await page.goto(origin+"/?desktop");
    await f.locator(".ls-live").waitFor();
    const toggle=button("断开连接");
    await toggle.getByText("有线",{exact:true}).waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"),null);
    const power=toggle.locator(".cp-power");
    // 复用当前预览加载的模拟器，保留 Vite 热更新的时间戳。
    const simulator=await power.evaluate(()=>performance.getEntriesByType("resource")
      .find(r=>new URL(r.name).pathname==="/simulator.ts").name);
    for(const percent of [100,50,21,20,5,0,86]){
      await power.evaluate(async(_,{url,n})=>(await import(url)).simulateBattery(n),{url:simulator,n:percent});
      await toggle.getByText(percent+"%",{exact:true}).waitFor();
      const bar=await power.locator("svg.battery-level rect").last().evaluate(el=>({
        width:el.getBBox().width,fill:getComputedStyle(el).fill
      }));
      assert.ok(Math.abs(bar.width-15*percent/100)<.001);
      const [r,g]=bar.fill.match(/\d+/g).map(Number);
      assert.ok(percent<=20?r>g:g>r,"电量颜色 "+percent);
      if(dir&&width===1120)await toggle.screenshot({path:path.join(dir,"battery-"+percent+".png")});
    }
    await toggle.click();
    await button("重新连接").waitFor();
    assert.equal(await f.locator(".cp-popup,.cp-power,.ls-live").count(),0);
    await click("重新连接");
    await toggle.getByText("有线",{exact:true}).waitFor();
    assert.equal(await f.locator(".cp-demo").count(),0);
    await f.locator(".cp-inline").waitFor();
    await page.goto(origin+"/?desktop&connection=A");await f.locator(".ls-live").waitFor();
    await shot("A-usb");
    await click("模拟蓝牙");
    await toggle.getByText("蓝牙",{exact:true}).waitFor();
    await click(modes[1]);
    await shot("B-online");
    await toggle.click();
    const offline=async()=>{
      assert.equal(await f.locator(".ls-live,.l-tab [aria-current=true],.ps-save,.cp-power").count(),0);
    };
    await offline();
    await f.locator('.l-board [data-key=K07]').click();await click("双击");await click("系统控制");
    await f.getByRole("button",{name:/^静音切换/}).click();
    await f.getByText("离线草稿",{exact:true}).waitFor();
    for(const mode of modes){
      await click(mode);await offline();
      await shot(mode[0]+"-offline");
      await click("重新连接");
      await f.getByText("正在重连…",{exact:true}).first().waitFor();
      await offline();
      await f.locator(".ps-save").waitFor();
      await f.locator(".l-tab [aria-current=true]").waitFor();
      assert.equal(await button("模拟蓝牙").getAttribute("aria-pressed"),"true");
      assert.equal(await generation(),1);
      await f.locator(".cp-popup").waitFor({state:"hidden"});
      await shot(mode[0]+"-reconnected");
      assert.ok(await f.locator(".ps-panel").isVisible());
      await toggle.getByText("蓝牙",{exact:true}).waitFor();
      await toggle.click();await offline();
    }
    await click("模拟USB");await f.locator(".ps-save").waitFor();
    await click("退出连接对比");await f.locator(".ls-live").waitFor();
    await page.goto(origin+"/?connection=A");
    await f.locator(".ps-save").waitFor();
    await click("模拟断开");
    await page.getByRole("button",{name:"模拟另一台电脑修改"}).click();
    await click("重新连接");await button("核对差异").waitFor();
    assert.equal(await generation(),2);
    await click("核对差异");await f.getByRole("table").waitFor();
    await click("取消");assert.equal(await generation(),2);
    assert.deepEqual(errors,[]);
    console.log("三种连接展示、USB 与蓝牙、离线编辑、原通道重连、冲突保护通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"chrome"});
  try{await Promise.all([[1120,680],[800,560]].map(size=>run(browser,...size)));}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
