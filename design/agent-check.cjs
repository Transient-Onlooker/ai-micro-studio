// 只操作隔离的模拟键盘。不会唤起真实应用或提交审批。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const dir=process.env.AI_MICRO_DESIGN_EVIDENCE,origin="http://127.0.0.1:14326";
const variants=["A 分组列表","B 分类网格","C 详情预览"];
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(6000);
  const f=page.frameLocator("#studio"),picker=f.locator(".ag-root");
  const btn=(name,scope=f)=>scope.getByRole("button",{name,exact:true});
  const click=name=>btn(name).click();
  const action=name=>btn(name,picker.locator(".ag-list"));
  const key=id=>f.locator('.l-board [data-key="'+id+'"]').click();
  const layer=i=>f.locator(".l-layer").nth(i).click();
  const search=picker.getByRole("searchbox");
  const shot=async name=>{
    await page.mouse.move(1,1);
    const b=await picker.boundingBox();
    assert(b&&b.y>=0&&b.y+b.height<=height+1&&b.x+b.width<=width+1,"面板超出窗口");
    assert(await picker.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1));
    if(dir)await page.screenshot({path:path.join(dir,"agent-"+name+"-"+width+".png"),animations:"disabled"});
  };
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  try{
    const switcher=picker.getByRole("group",{name:"专属动作方案"});
    await page.goto(origin+"/?desktop");
    await layer(2);await key("K11");await click("Claude Code");await picker.waitFor();
    assert.equal(await picker.getAttribute("data-view"),"A");
    assert.equal(await switcher.count(),0);
    await action("打开模型菜单").waitFor();
    for(const variant of variants){
      await page.goto(origin+"/?desktop&agent="+variant[0]);
      await picker.waitFor();
      assert.equal(await picker.getAttribute("data-view"),variant[0]);
      assert.equal(await switcher.count(),variant[0]==="A"?0:1);
      assert.equal(await picker.locator("strong").first().innerText(),"Claude Code");
      assert.equal(await action("Claude 语音").getAttribute("aria-pressed"),"true");
      assert.equal(await f.locator(".ps-save").count(),0);
      assert.match(await f.locator(".ls-live").innerText(),/Codex/);
      await shot(variant[0]);
      if(variant[0]==="B")await click("工具");
      if(variant[0]==="A")await search.fill("Ctrl+Shift+I");
      await action("打开模型菜单").click();
      if(variant[0]==="C"){
        assert.equal(await f.locator(".ps-save").count(),0);
        assert.match(await picker.locator(".ag-info").innerText(),/Ctrl\+Shift\+I/);
        await shot("C-detail");await click("使用此动作");
      }
      await click("试按");assert.equal(await f.getByLabel("试按结果").innerText(),"打开模型菜单");
      await click("完成");await click("撤销上一步");assert.equal(await f.locator(".ps-save").count(),0);
    }
    await click("Claude Code");await click(variants[0]);await click("双击");
    await picker.waitFor();
    assert.equal(await action("Claude 语音").count(),0);
    assert.equal(await action("批准选中的请求").count(),0);
    await click("单击");await search.fill("无匹配动作");await picker.getByRole("status").waitFor();
    await search.press("Escape");assert.equal(await search.inputValue(),"");
    await search.press("Escape");await f.locator(".orbit").waitFor();
    assert.equal(await f.locator(".orbit button").count(),7);
    assert.equal(await btn("键盘控制").count(),0);
    await layer(1);await key("K11");
    assert.equal(await f.locator(".orbit button").count(),7);
    await click("WorkBuddy");
    await action("定位当前任务").waitFor();assert.equal(await action("打开模型菜单").count(),0);
    await action("按住说话").waitFor();await click("长按");await picker.waitFor();
    assert.equal(await action("按住说话").count(),0);
    await action("语音录制开关").waitFor();
    await click(variants[1]);await click("工具");await shot("workbuddy");
    await action("定位当前任务").click();await click("保存到键盘");
    await f.locator(".ls-saved").waitFor();assert.match(await f.locator(".ls-live").innerText(),/Codex/);
    await key("ENC");await click("WorkBuddy");await click(variants[0]);await picker.waitFor();
    assert.equal(await action("按住说话").count(),0);
    await click("按下");await action("按住说话").waitFor();
    await key("JOY");await click("WorkBuddy");await picker.waitFor();
    assert.equal(await action("按住说话").count(),0);
    assert.equal(await action("发送").count(),0);
    await layer(0);
    const dial=f.locator(".orbit");
    for(const control of ["JOY","ENC","K11"]){
      await key(control);await dial.waitFor();
      await page.mouse.move(1,1);await dial.getByText("跟随插件").waitFor();
      assert.equal(await dial.locator("button").count(),6);
      assert.equal(await dial.locator("[data-sector=agent]").count(),0);
      assert.equal(await picker.count(),0);
    }
    await page.mouse.move(1,1);
    await dial.getByText("Codex Micro").waitFor();
    await click("搜索全部动作");
    const global=f.getByRole("searchbox",{name:"搜索动作"});
    for(const term of ["定位当前任务","派生对话","按住说话","快速模式","键盘控制","键位速查","切到第","键盘亮度","沿用插件设置"]){
      await global.fill(term);assert.equal(await f.locator(".combo-row").count(),0);
    }
    await global.press("Escape");assert.equal(await global.inputValue(),"");
    await global.press("Escape");await dial.waitFor();
    await click("长按");await click("搜索全部动作");await global.fill("临时切到");
    assert.equal(await f.locator(".combo-row").count(),0);
    await click("返回分类");await click("单击");
    await click("系统控制");await f.getByRole("button",{name:/^静音切换/}).click();
    await click("恢复跟随插件");await dial.getByText("Codex Micro").waitFor();
    assert.equal(await f.locator(".ps-save").count(),0);
    await layer(3);await key("K07");await dial.waitFor();
    assert.equal(await dial.locator("button").count(),6);
    assert.equal(await dial.locator("[data-sector=agent]").count(),0);
    await click("系统控制");await f.getByRole("button",{name:/^静音切换/}).click();
    await click("试按");assert.equal(await f.getByLabel("试按结果").innerText(),"静音切换");
    await page.goto(origin+"/?desktop&agent=A&layer=codex-desktop");
    await dial.getByText("Codex Micro").waitFor();
    assert.equal(await picker.count(),0);
    await page.goto(origin+"/");
    await page.getByRole("combobox",{name:"模拟触摸"}).waitFor();
    assert.equal(await page.getByRole("button",{name:"键位速查"}).count(),0);
    await key("TOUCH");await f.getByText("单击无操作。深睡时轻触仅唤醒。").waitFor();
    assert.deepEqual(errors,[]);
    console.log("Agent 三版、切层、按法过滤、搜索、试按、手动保存、六及七扇区、无桌面速查通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>run(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
