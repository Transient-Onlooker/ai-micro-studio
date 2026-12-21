// 用独立模拟设备区分编辑位置与设备回读，不读取日常客户端的草稿。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || "playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326";
const dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["tab","header","pair"];

async function check(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.setDefaultTimeout(5500);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const tab=i=>f.locator(".l-layer").nth(i-1);
  const active=f.locator('.l-layer[aria-current=true]');
  const edit=f.locator('.l-layer[aria-pressed=true]');
  const visible=async(name)=>f.locator(".ls-live").getByText(name,{exact:true}).waitFor();
  const verify=async(live,selected,chip=live)=>{
    await visible(live);
    assert.equal(await active.count(),1);
    assert.equal(await active.locator(".l-name").innerText(),chip);
    assert.equal(await edit.locator(".l-name").innerText(),selected);
    const quiet=await f.locator(".l-workspace").getAttribute("data-indicator")==="quiet";
    assert.equal(await f.locator(".ls-edit").count(),quiet || live===selected?0:1);
    if(!quiet && live!==selected) {
      assert.equal(await f.locator(".ls-edit b").innerText(),selected);
      for(const span of [".ls-live",".ls-edit"])assert.ok(await f.locator(span).evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>0));
    }
  };
  const choose=async style=>{
    for(let i=0;i<4 && await f.locator(".l-workspace").getAttribute("data-indicator")!==style;i++)
      await page.keyboard.press("Alt+l");
    await f.locator('.l-workspace[data-indicator="'+style+'"]').waitFor();
    await f.locator(".ls-notice").waitFor({state:"hidden"});
  };
  const shot=async name=>{
    const action=f.locator(".ls-bubble,.ls-pair,.ls-head[data-indicator=header]");
    const rect=await action.boundingBox();
    assert.ok(rect && rect.x>=0 && rect.x+rect.width<=width && rect.y>=0 && rect.y+rect.height<=height);
    const footer=f.locator(".ps-panel-actions");
    const panel=await footer.isVisible()?await footer.boundingBox():null;
    if(panel)assert.ok(panel.y+panel.height<=rect.y || panel.y>=rect.y+rect.height || panel.x>rect.x+rect.width || panel.x+panel.width<rect.x,"切层与面板重叠");
    if(!dir)return;
    await page.mouse.move(2,2);
    await page.screenshot({path:path.join(dir,"ls-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    await page.goto(origin+"/?desktop&indicator");
    await verify("Codex","Codex");
    await tab(2).click();
    for(const mode of modes){
      await choose(mode);await verify("Codex","WorkBuddy");
      await shot(mode);
    }
    await click("回到 Codex 编辑");await verify("Codex","Codex");
    for(const mode of modes){
      await choose(mode);
      await tab(2).click();await click("键盘切到 WorkBuddy");await verify("WorkBuddy","WorkBuddy");
      assert.equal(await f.locator(".ls-switch").count(),0);
      await tab(1).click();await click("键盘切到 Codex");await verify("Codex","Codex");
    }
    await tab(2).click();
    await f.locator('[data-key="K07"]').click();
    await click("双击");await click("系统控制");await click("静音切换");
    for(const mode of modes){
      await choose(mode);await verify("Codex","WorkBuddy");
      assert.equal(await f.locator(".ls-reason").innerText(),"保存后可切换");
      assert.equal(await f.locator(".ls-switch").count(),0);
      await shot("draft-"+mode);
    }
    await click("关闭按键设置");
    await click("设置");await click("切层提示");await click("B 顶部对照");
    await click("模拟双击切层");await verify("WorkBuddy","WorkBuddy");
    assert.ok(await button("保存到键盘").isEnabled());
    await tab(3).click();await verify("WorkBuddy","Claude Code");
    await click("保存到键盘");
    await button("键盘切到 Claude Code").waitFor();await verify("WorkBuddy","Claude Code");
    await page.reload();await visible("WorkBuddy");
    assert.equal(await f.locator(".l-workspace").getAttribute("data-indicator"),"header");
    await tab(2).click();await click("层设置");await click("后移");await page.keyboard.press("Escape");
    await verify("WorkBuddy","WorkBuddy");
    assert.equal(await active.locator(".l-number").innerText(),"3");
    await click("层设置");await f.getByRole("textbox",{name:"层名称"}).fill("工作台");await page.keyboard.press("Escape");
    await verify("WorkBuddy","工作台","工作台");
    assert.equal(await f.locator(".ls-reason").innerText(),"名称待保存");
    await click("放弃草稿");await f.getByRole("dialog").getByRole("button",{name:"放弃草稿"}).click();
    await tab(4).click();await click("键盘切到 办公快捷键");await verify("办公快捷键","办公快捷键");
    await click("添加层");await f.getByRole("dialog").getByRole("button",{name:/自定义快捷键/}).click();
    await click("添加到草稿");await click("层设置");
    await f.getByRole("textbox",{name:"层名称"}).fill("办公快捷键");await page.keyboard.press("Escape");
    assert.equal(await active.count(),0,"不能猜测同名快捷键层");
    await click("添加层");await f.getByRole("dialog").getByRole("button",{name:/自定义快捷键/}).click();
    await click("添加到草稿");await shot("six");
    await click("层设置");await f.getByRole("switch",{name:"启用此层"}).click();await page.keyboard.press("Escape");
    await f.getByRole("dialog").waitFor({state:"hidden"});
    assert.equal(await f.locator(".ls-reason").innerText(),"此层已停用");
    // 常规窗口固定 D，即使对比窗口先前选过 B，也保留草稿和模拟设备状态。
    await page.goto(origin+"/?desktop");
    await f.locator('.l-workspace[data-indicator="quiet"]').waitFor();
    await click("设置");
    assert.equal(await button("切层提示").count(),0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Alt+l");
    assert.equal(await f.locator(".l-workspace").getAttribute("data-indicator"),"quiet");
    await tab(6).dblclick();await f.locator(".ls-notice").getByText("此层已停用").waitFor();
    await tab(2).dblclick();await f.locator(".ls-notice").getByText("保存后可切换").waitFor();
    await visible("4 · 办公快捷键");
    await f.locator(".ls-notice").waitFor({state:"hidden"});
    if(dir)await page.screenshot({path:path.join(dir,"ls-quiet-six-"+width+".png")});
    await click("放弃草稿");await f.getByRole("dialog").getByRole("button",{name:"放弃草稿"}).click();
    await tab(1).dblclick();await verify("Codex","Codex");
    const original=await tab(2).boundingBox();
    await tab(2).click();await tab(2).click();await verify("Codex","WorkBuddy");
    assert.ok(Math.abs(original.x-(await tab(2).boundingBox()).x)<1);
    assert.equal(await f.locator("dialog[open],.ls-pair,.ls-bubble,.ls-switch").count(),0);
    await tab(2).locator("..").locator(".l-more").click();
    await f.locator("dialog[open] .lm-body").waitFor();
    assert.equal(await f.locator(".ls-menu").count(),0);
    await page.keyboard.press("Escape");await verify("Codex","WorkBuddy");
    await tab(2).dblclick({delay:80});await verify("WorkBuddy","WorkBuddy");
    await tab(1).dblclick({delay:80});await verify("Codex","Codex");
    await tab(2).click();await f.locator('[data-key="K08"]').click();
    await click("双击");await click("系统控制");await click("静音切换");
    await click("保存到键盘");
    const receipt=f.locator(".ls-saved");
    await receipt.getByText("WorkBuddy 已保存，键盘仍在使用 Codex").waitFor();
    await verify("Codex","WorkBuddy");
    const toast=await receipt.boundingBox(),panel=await f.locator(".ps-panel-actions").boundingBox();
    assert.ok(toast.y>=panel.y+panel.height && toast.y+toast.height<=(await tab(2).boundingBox()).y);
    if(dir)await page.screenshot({path:path.join(dir,"ls-quiet-saved-"+width+".png")});
    await click("切到 WorkBuddy");await verify("WorkBuddy","WorkBuddy");
    await receipt.waitFor({state:"hidden"});
    await click("关闭按键设置");await click("层设置");
    await f.getByRole("textbox",{name:"层名称"}).fill("工作台");await page.keyboard.press("Escape");
    await click("保存到键盘");
    await receipt.getByText("已保存到键盘").waitFor();
    assert.equal(await receipt.locator(".ls-apply").count(),0);
    await receipt.waitFor({state:"hidden"});
    await verify("工作台","工作台");
    await page.goto(origin+"/?desktop&compare");
    await f.locator('.l-workspace[data-indicator="header"]').waitFor();
    await click("设置");await click("切层提示");
    await button("D 极简提示").waitFor();
    assert.deepEqual(errors,[]);
    console.log("切层提示通过",width,height);
  } finally {await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER || "msedge"});
  try {
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>check(browser,...size)));
    for(const result of results)if(result.status==="rejected"){console.error(result.reason);process.exitCode=1;}
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
