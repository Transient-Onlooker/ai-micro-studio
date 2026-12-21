// 仅使用独立的模拟设备和浏览器下载目录。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const origin="http://127.0.0.1:14326";
const variants=["A 快捷菜单","B 右侧面板","C 独立窗口"];
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5500);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),d=f.locator("dialog.st-center[open]");
  const button=(name,root=d)=>root.getByRole("button",{name,exact:true});
  const click=(name,root)=>button(name,root).click();
  const slider=d.getByRole("slider",{name:"全局亮度"});
  const shot=async name=>{
    await page.mouse.move(2,2);
    const box=await d.boundingBox(),board=await f.locator(".l-board").boundingBox();
    assert(box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=height+1,name+" 面板越界");
    if(name.startsWith("B"))assert(board.x+board.width<box.x,name+" 键盘被遮挡");
    assert(await d.evaluate(e=>[e,...e.querySelectorAll(".st-content")].every(x=>x.scrollWidth<=x.clientWidth+1)),name+" 横向溢出");
    if(dir)await page.screenshot({path:path.join(dir,"settings-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    for(const variant of variants){
      const id=variant[0];
      await page.goto(origin+"/?desktop&settings="+id);await d.waitFor();
      assert.equal(await d.getAttribute("data-view"),id);
      assert.equal(await d.locator("nav button").count(),5);
      if(id==="A"){await shot("A-menu");await click("灯光设置");}
      assert.equal(await d.getByRole("group",{name:"模拟任务状态"}).count(),0);
      const color=d.getByLabel("第 2 层切层提示色");
      assert.equal(await color.inputValue(),"#4294ff");
      await slider.fill("43");
      await click("试闪第 2 层");
      await f.locator("body.preview-light").waitFor();
      await shot(id+"-light");
      await f.locator("body.preview-light").waitFor({state:"hidden"});
      await color.fill("#a725de");
      await slider.fill("0");
      assert.ok(await button("试闪第 2 层").isDisabled());
      await slider.fill("38");
      if(id==="A")await click("返回设置菜单");
      await click("Agent 设置");
      const follow=d.getByRole("switch",{name:"跟随前台应用"});
      await follow.click();await shot(id+"-agent");
      if(id==="A")await click("返回设置菜单");
      await click("设备设置");await click("蓝牙");await click("USB");
      await shot(id+"-device");
      assert.equal(await d.locator(".st-device").count(),0);
      if(id==="A")await click("返回设置菜单");
      await click("配置管理");await shot(id+"-config");
      if(id==="A")await click("返回设置菜单");
      await click("通用设置");await click("深色");await shot(id+"-dark");
      await click("取消");await d.waitFor({state:"hidden"});
      assert.equal(await f.locator("body.dark,.ps-save").count(),0);
    }
    await page.goto(origin+"/?desktop&settings=B");
    await slider.fill("48");
    await d.getByLabel("第 2 层切层提示色").fill("#12a567");
    for(const v of [variants[2],variants[0],variants[1]]){
      await click(v);
      assert.equal(await slider.inputValue(),"48");
      assert.equal(await d.getByLabel("第 2 层切层提示色").inputValue(),"#12a567");
    }
    await click("取消");
    await page.goto(origin+"/?desktop");
    await f.locator('[data-key="K09"]').click();
    await click("设置",f);await d.waitFor();
    assert.equal(await d.getAttribute("data-view"),"B");
    assert.equal(await d.locator(".st-variants").count(),0);
    assert.equal(await d.locator("nav button").count(),5);
    await shot("B-default");
    assert.equal(await d.locator(".st-footer").count(),0);
    await click("灯光设置");
    await slider.fill("48");
    await d.getByLabel("第 2 层切层提示色").fill("#12a567");
    await click("Agent 设置");
    await d.getByRole("switch",{name:"跨层提醒"}).click();
    await click("配置管理");
    assert.equal(await d.locator('nav [data-edited=true]').count(),2);
    await click("备份全部图层");
    await click("返回设置");await click("备份全部图层");
    const [file]=await Promise.all([page.waitForEvent("download"),click("完成并继续")]);
    await f.locator(".ps-save").waitFor();await f.locator(".ps-panel").waitFor();
    const backup=JSON.parse(require("node:fs").readFileSync(await file.path(),"utf8"));
    assert.equal(backup.content.brightness,48);
    assert.equal(backup.content.layers[1].color,"#12A567");
    await click("设置",f);await click("Agent 设置");await click("WorkBuddy");
    await f.locator(".app #config").waitFor();await f.locator(".app #config .back").click();
    await f.locator(".ps-panel").waitFor();
    await click("保存到键盘",f);
    await f.locator(".ps-save").waitFor({state:"hidden"});
    await page.goto(origin+"/");
    const task=page.getByLabel("模拟任务状态");
    const active=f.locator("body.preview-light");
    const hue=()=>active.evaluate(el=>el.style.getPropertyValue("--ring-color"));
    await task.selectOption("running");
    await active.waitFor();
    assert.equal(await hue(),"#398aff");
    const tab=f.locator(".l-layer").nth(1);
    await tab.click();
    assert.equal(await hue(),"#398aff");
    await tab.dblclick();
    await f.locator('body[style*="--ring-color: #12A567"]').waitFor();
    await task.selectOption("approval");
    await f.locator('body[style*="--ring-color: #f2a423"]').waitFor();
    await page.getByLabel("模拟触摸",{exact:true}).selectOption("2");
    await f.locator('body[style*="--ring-color: #EF8854"]').waitFor();
    await f.locator('body[style*="--ring-color: #f2a423"]').waitFor();
    await task.selectOption("idle");
    await active.waitFor({state:"hidden"});
    assert.deepEqual(errors,[]);
    console.log("设置三版、亮度、提示色保存、双击和模拟触摸短闪、恢复最新任务色、取消回退、备份与应用跳转通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>run(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
