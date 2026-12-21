// 只使用隔离浏览器里的模拟会话，不打开本机 Agent。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 就地选择","B 侧边面板","C 拖拽绑定","D 六键总览"];
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(4500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),panel=f.locator(".sb"),tab=i=>f.locator(".l-layer").nth(i-1);
  const btn=name=>f.getByRole("button",{name,exact:true}),click=name=>btn(name).click();
  const key=i=>f.locator('.l-board [data-key="K0'+i+'"]');
  const card=i=>panel.locator(".sb-grid button").nth(i-1);
  const item=i=>panel.locator('[data-id="demo-workbuddy-'+i+'"]');
  const code=i=>"K0"+i;
  const status=async i=>assert.equal(await tab(i).getAttribute("aria-current"),"true");
  const shot=async name=>{
    await page.mouse.move(2,2);
    const r=await panel.boundingBox(),bar=await f.locator(".l-list").boundingBox();
    assert.ok(r&&r.x>=0&&r.y>=0&&r.x+r.width<=width+1&&r.y+r.height<=height+1,name+" 面板越界");
    if(name[0]!=="D")assert.ok(r.y+r.height<=bar.y,name+" 遮住层栏");
    assert.ok(await panel.evaluate(e=>e.scrollHeight<=e.clientHeight+2&&e.scrollWidth<=e.clientWidth+2),name+" 面板溢出");
    if(dir)await page.screenshot({path:path.join(dir,"binding-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    await page.addInitScript(()=>localStorage.setItem("ai-micro.preview.session-binding","D"));
    await page.goto(origin+"/?desktop");
    await key(1).click();await f.getByText(/会话由 Codex 管理/).waitFor();
    assert.equal(await panel.count(),0);await click("关闭按键设置");
    const recent=panel.locator(".recent-rows button");
    for(const index of [2,3]){
      await tab(index).click();await key(3).click();await recent.first().waitFor();
      assert.equal(await recent.count(),6);
      assert.equal(await panel.locator(".sb-picker,.sb-pin,.sb-search,[draggable=true]").count(),0);
      assert.equal(await recent.nth(2).getAttribute("aria-pressed"),"true");
      const before=await recent.locator("b").allTextContents();
      await recent.nth(4).click();assert.equal(await key(5).getAttribute("aria-pressed"),"true");
      assert.deepEqual(await recent.locator("b").allTextContents(),before);
      await key(1).click();await shot("recent-"+index);
      assert.equal(await recent.first().getAttribute("aria-pressed"),"true");
      await status(1);assert.equal(await f.locator(".l-draft").count(),0);
      await click("关闭按键设置");
    }
    await page.goto(origin+"/?desktop&sessions=recent");await recent.first().waitFor();
    await page.goto(origin+"/?desktop&sessions=A");await btn(modes[0]).waitFor();
    await shot("A");assert.equal(await panel.locator(".sb-item").count(),2);
    await item(7).click();await panel.locator(".sb-current").getByText("优化设置页文案").waitFor();
    await click("取消固定");await panel.locator(".sb-current").getByText("改进键盘层切换").waitFor();
    await click("撤销绑定");await click("查看全部会话");
    assert.equal(await panel.locator(".sb-item").count(),8);await shot("A-all");
    await item(2).click();await panel.locator(".sb-current").getByText("整理本周需求").waitFor();
    await click(modes[1]);await shot("B");
    assert.equal(await item(7).getAttribute("data-origin"),"1");
    const search=f.getByRole("searchbox",{name:"搜索会话"});
    await search.fill("无此项目");await panel.getByText("没有匹配的会话").waitFor();
    await search.fill("设备测试");assert.equal(await panel.locator(".sb-item").count(),2);
    await item(8).click();await key(3).click();await item(7).click();
    assert.equal(await item(7).getAttribute("data-origin"),"2");
    await click(modes[2]);await shot("C");
    for(let i=1;i<=6;i++){
      assert.equal(await key(i).getAttribute("data-slot"),code(i));
      await item(1).dragTo(key(i));
      assert.equal(await item(1).getAttribute("data-origin"),String(i-1));
      assert.equal(await key(i).getAttribute("data-bound"),"改进键盘层切换");
    }
    await click(modes[3]);await shot("D");
    assert.equal(await key(1).getAttribute("data-slot"),null);
    const prior=await card(3).locator("b").innerText();
    await card(6).dragTo(card(3));
    assert.equal(await card(3).locator("b").innerText(),"改进键盘层切换");
    assert.equal(await card(6).locator("b").innerText(),prior);
    await click("撤销绑定");assert.equal(await card(3).locator("b").innerText(),prior);
    await click("全部自动分配");assert.equal(await card(1).locator("b").innerText(),"改进键盘层切换");
    await card(2).click();await item(7).click();await click("完成");
    await panel.waitFor({state:"hidden"});await status(1);
    assert.equal(await f.locator(".l-draft").count(),0);
    await tab(3).click();await key(2).click();
    assert.equal(await card(2).locator("b").innerText(),"整理本周需求");
    await click(modes[0]);await panel.locator(".sb-current").getByText("整理本周需求").waitFor();
    for(let i=1;i<=6;i++){
      await click("完成");await key(i).click();
      const box=await key(i).boundingBox(),popup=await panel.boundingBox();
      assert.ok(popup.x>=box.x+box.width || popup.x+popup.width<=box.x,"浮窗挡住 "+code(i));
    }
    await click("功能");await f.locator(".ps-panel").waitFor();await click("会话");
    await click("完成");await tab(2).click();await key(2).click();
    await panel.locator(".sb-current").getByText("优化设置页文案").waitFor();
    await page.keyboard.press("Escape");await panel.waitFor({state:"hidden"});await status(1);
    for(const mode of modes){
      await page.goto(origin+"/?desktop&sessions="+mode[0]);
      await panel.waitFor();assert.equal(await btn(mode).getAttribute("aria-pressed"),"true");
      await status(1);assert.equal(await tab(2).getAttribute("aria-pressed"),"true");
      await shot(mode[0]+"-link");
    }
    assert.deepEqual(errors,[]);
    console.log("四种绑定、六键落点、交换、搜索、自动分配、独立会话与模式恢复通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>run(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
