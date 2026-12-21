// 仅操作独立浏览器上下文中的模拟设备，避免污染日常预览。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs/promises");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 快捷浮窗","B 批量整理","C 键位对照"];
async function check(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5500);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),d=f.locator("dialog[open]");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const field=name=>d.getByRole("textbox",{name,exact:true});
  const tab=i=>f.locator(".l-layer").nth(i-1);
  const rows=d.locator(".lm-row");
  const open=async()=>{await click("层设置");await d.locator(".lm-body").waitFor();};
  const dismiss=async()=>{await d.locator(".dialog-close").click();await d.waitFor({state:"hidden"});};
  const shot=async name=>{
    await page.mouse.move(2,2);
    const box=await d.boundingBox();
    assert.ok(box && box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height+1,name+" 超出视窗");
    assert.ok(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+2 && el.scrollHeight<=el.clientHeight+2),name+" 滚动溢出");
    if(dir)await page.screenshot({path:path.join(dir,"manage-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    await page.addInitScript(()=>localStorage.setItem("ai-micro.preview.layer-manager","C"));
    await page.goto(origin+"/?desktop");
    // 选中 Codex，悬停其他层，既不能挤动层栏，也不能改变编辑层和设备层。
    const more=i=>tab(i).locator("..").locator(".l-more");
    const opacity=i=>more(i).evaluate(el=>getComputedStyle(el).opacity);
    const codexSelected=async i=>{
      assert.equal(await tab(i).locator(".l-name").innerText(),"Codex");
      assert.equal(await tab(i).getAttribute("aria-pressed"),"true");
      assert.equal(await tab(i).getAttribute("aria-current"),"true");
    };
    await tab(3).waitFor();await page.mouse.move(2,2);
    assert.equal(await opacity(1),"1");assert.equal(await opacity(3),"0");
    const before=await tab(3).boundingBox(),after=await tab(4).boundingBox();
    await tab(3).hover();assert.equal(await opacity(3),"1");
    assert.deepEqual(await tab(3).boundingBox(),before);
    assert.deepEqual(await tab(4).boundingBox(),after);
    if(dir)await page.screenshot({path:path.join(dir,"manage-hover-"+width+".png"),animations:"disabled"});
    await page.mouse.move(2,2);assert.equal(await opacity(3),"0");
    await tab(3).hover();await more(3).click();await d.locator(".lm-body").waitFor();
    assert.equal(await field("层名称").inputValue(),"Claude Code");
    await codexSelected(1);await shot("hover-open");
    const floating=await d.boundingBox();
    assert.ok(Math.abs(floating.x+floating.width/2-before.x-before.width/2)<25);
    assert.equal(await d.getByRole("button",{name:/^(完成|取消)$/}).count(),0);
    await field("层名称").fill("开发");
    assert.equal(await tab(3).locator(".l-name").innerText(),"开发");
    await page.keyboard.press("Escape");await d.waitFor({state:"hidden"});
    assert.equal(await tab(3).locator(".l-name").innerText(),"开发");await codexSelected(1);
    await click("撤销");await tab(3).hover();await more(3).click();
    await click("设为开机默认");await dismiss();await codexSelected(2);
    await click("撤销");await codexSelected(1);
    await tab(2).click();await open();
    assert(await d.evaluate(el=>el.classList.contains("lm-A")));
    assert.equal(await d.locator(".al-picker").count(),0);
    await shot("default");
    const box=await d.boundingBox(),anchor=await tab(2).boundingBox();
    assert.ok(box.y+box.height<=anchor.y && box.x<=anchor.x+anchor.width && box.x+box.width>=anchor.x);
    await field("层名称").fill("试用");
    await page.mouse.click(box.x-5,box.y+10);await d.waitFor({state:"hidden"});
    assert.equal(await tab(2).locator(".l-name").innerText(),"试用");await click("撤销");
    assert.equal(await tab(2).locator(".l-name").innerText(),"WorkBuddy");
    assert.equal(await tab(1).getAttribute("aria-current"),"true");
    for (const mode of modes){
      await page.goto(origin+"/?desktop&manage="+mode[0]);
      await tab(4).click();await open();
      assert.equal(await button(mode).getAttribute("aria-pressed"),"true");
      await shot(mode[0]);
      assert.equal(await button("恢复默认配置").count(),0);
      const name=field(mode===modes[1]?"第 4 层名称":"层名称");
      await name.fill("   ");assert.equal(await name.getAttribute("aria-invalid"),"true");
      await name.fill("剪辑");
      await d.locator(".lm-color").last().fill("#dc8234");
      await click("前移");await dismiss();
      assert.equal(await tab(3).locator(".l-name").innerText(),"剪辑");
      assert.match(await tab(3).locator(".l-number").getAttribute("style"),/dc8234/i);
      assert.equal(await tab(1).getAttribute("aria-current"),"true");
      await click("撤销");
      assert.equal(await tab(4).locator(".l-name").innerText(),"办公快捷键");
      await open();assert.equal(await button(mode).getAttribute("aria-pressed"),"true");
      await click("复制层");await click("复制层");
      assert.equal(await button("复制层").count(),0);
      assert.equal(await field(mode===modes[1]?"第 6 层名称":"层名称").inputValue(),"办公快捷键 副本 2");
      assert(await button("导入或替换层").isVisible());
      await shot(mode[0]+"-full");
      await click("删除这一层");await d.waitFor({state:"hidden"});
      assert.equal(await f.locator(".l-layer").count(),5);
      assert.match(await f.locator(".al-receipt").innerText(),/已删除「办公快捷键 副本 2」/);
      await click("撤销");
      assert.equal(await f.locator(".l-layer").count(),6);
      assert.equal(await tab(6).getAttribute("aria-pressed"),"true");
      await page.keyboard.press("Control+z");
      assert.equal(await f.locator(".l-layer").count(),4);
    }
    await open();await click(modes[0]);await field("层名称").fill("写作");
    await click(modes[1]);assert.equal(await field("第 4 层名称").inputValue(),"写作");
    await field("第 3 层名称").fill("代码");
    await d.getByRole("switch",{name:"启用第 2 层"}).click();
    assert(await button("第 2 层设为开机默认").isDisabled());
    await rows.nth(3).locator(".lm-grip").dragTo(rows.nth(0));
    assert.equal(await field("第 1 层名称").inputValue(),"写作");
    await click(modes[2]);await d.locator(".al-map").getByText("Ctrl+C",{exact:true}).waitFor();
    await click("选择第 2 层");await d.locator(".al-map").getByText("会话 1",{exact:true}).waitFor();
    await click("复制层");await click("确认复制");
    assert.match(await field("层名称").inputValue(),/Codex 副本/);
    assert.equal(await d.locator(".al-map [data-session=true]").count(),0);
    await click("撤销上一步");await click("设为开机默认");
    await rows.nth(1).locator(".lm-grip").dragTo(rows.nth(2));
    assert.equal(await rows.nth(2).getByText("写作").count(),1);
    const download=page.waitForEvent("download");
    await click("导出这一层");
    const file=JSON.parse(await fs.readFile(await (await download).path(),"utf8"));
    assert.equal(file.content.name,"写作");assert.equal(file.kind,"layer");assert(file.content.keys.K01);
    await dismiss();
    assert.equal(await tab(4).locator(".l-name").innerText(),"代码");
    assert.equal(await tab(1).getAttribute("aria-current"),"true");
    await click("撤销");await open();
    await click("选择第 1 层");await d.getByRole("switch",{name:"启用此层"}).click();
    assert.equal(await rows.first().getByText("WorkBuddy").count(),1);
    await page.keyboard.press("Escape");await d.waitFor({state:"hidden"});
    assert.equal(await tab(1).locator(".l-name").innerText(),"WorkBuddy");await click("撤销");
    assert.equal(await tab(1).locator(".l-name").innerText(),"Codex");
    // 在独立上下文准备三个有自定义按法的 Agent 层，核对恢复范围和草稿撤销。
    await open();await click(modes[2]);await click("选择第 1 层");
    assert(await button("恢复默认配置").isDisabled());
    await field("层名称").fill("编程");await dismiss();
    const storage="ai-micro.unified.v1.draft";
    const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),storage);
    const custom=await read();
    for(const [i,l] of custom.layout.layers.entries()){
      if(!l.agent)continue;
      l.sessions=false;l.color="#DF7231";l.enabled=i!==1;
      l.keys={K01:["mute"],"K07:double":["vol+"],"K11:hold":["off"],ENC_CW:["vol-"],JOY_UP:["mute"]};
    }
    await page.evaluate(([key,data])=>localStorage.setItem(key,JSON.stringify(data)),[storage,custom]);
    await page.reload();
    for(const [i,mode] of modes.entries()){
      await tab(i+1).click();await open();await click(mode);
      await shot(mode[0]+"-reset");
      await click("恢复默认配置");
      assert((await d.locator(".lm-confirm strong").innerText()).includes(["Codex","WorkBuddy","Claude Code"][i]));
      await shot(mode[0]+"-confirm");
      await click("取消");assert(await button("恢复默认配置").isEnabled());
      await click("恢复默认配置");await click("确认恢复");
      assert(await button("恢复默认配置").isDisabled());
      if(i===2)assert.equal(await d.locator(".al-map [data-session=true]").count(),6);
      await click("撤销上一步");assert(await button("恢复默认配置").isEnabled());
      await click("恢复默认配置");await click("确认恢复");await dismiss();
      const expected=structuredClone(custom);
      Object.assign(expected.layout.layers[i],{sessions:true,keys:{}});
      assert.deepEqual(await read(),expected);
      await click("撤销");assert.deepEqual(await read(),custom);
    }
    assert.deepEqual(errors,[]);
    console.log("三版层管理、恢复 Agent 默认、拖动、启停、复制、导出、删除、即时草稿和关闭撤销通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>check(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
