// 仅在隔离的模拟设备上测试，保持日常预览中的草稿和键盘状态不变。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326";
const output=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 快捷菜单","B 预设画廊","C 布局预览"];
async function check(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),dialog=f.locator("dialog[open]");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const option=name=>dialog.locator(".al-option").filter({hasText:name}).click();
  const verifyOptions=async (...available)=>assert.deepEqual(
    await dialog.locator(".al-option .al-name").allTextContents(),["自定义快捷键","办公快捷键",...available,"导入单层"]);
  const layer=i=>f.locator(".l-layer").nth(i-1);
  const title=dialog.getByRole("textbox",{name:"层名称"});
  const assertCount=async n=>{
    assert.equal(await f.locator(".l-layer").count(),n);
    assert.equal(await button("添加层").count(),n===6?0:1);
    assert.equal(await layer(1).getAttribute("aria-current"),"true");
  };
  const shot=async name=>{
    await page.mouse.move(2,2);
    const box=await dialog.boundingBox();
    assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=height+1,name+" 超出窗口");
    assert.ok(await dialog.evaluate(el=>el.scrollHeight<=el.clientHeight+2 && el.scrollWidth<=el.clientWidth+2),name+" 内容溢出");
    if(output)await page.screenshot({path:path.join(output,"layer-add-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    await page.addInitScript(()=>localStorage.setItem("ai-micro.preview.add-layer","A"));
    await page.goto(origin+"/?desktop");
    const verifyDefault=async ()=>{
      await dialog.locator(".al-map").getByText("Ctrl+C",{exact:true}).waitFor();
      assert.equal(await dialog.locator(".al-picker").count(),0);
      await verifyOptions();
    };
    await click("添加层");await verifyDefault();await shot("default");
    await option("自定义快捷键");
    assert.equal(await dialog.locator(".al-map i").count(),13);
    await click("添加到草稿");await assertCount(5);
    await click("添加层");await verifyDefault();await click("添加到草稿");await assertCount(6);
    await click("设置");await click("配置管理");await click("导入或替换层");await verifyDefault();await shot("default-full");
    assert(await button("替换草稿中的这一层").isDisabled());
    await click("取消");await click("撤销");await assertCount(5);
    await page.keyboard.press("Control+z");await assertCount(4);
    await page.goto(origin+"/?desktop&add=A");
    await click("添加层");await button("A 快捷菜单").waitFor();await click("取消");
    await layer(2).click();await assertCount(4);
    assert.equal(await layer(2).getAttribute("aria-pressed"),"true");
    for(const mode of modes){
      await click("添加层");await click(mode);await verifyOptions();await shot(mode[0]);
      await option("自定义快捷键");
      await title.fill(" ");assert(await button("添加到草稿").isDisabled());
      await title.fill("剪辑");await click("粉色");await shot(mode[0]+"-form");
      await click("添加到草稿");await assertCount(5);
      assert.equal(await layer(5).locator(".l-name").innerText(),"剪辑");
      assert.equal(await layer(5).getAttribute("aria-pressed"),"true");
      assert.match(await layer(5).locator(".l-number").getAttribute("style"),/E782AB/i);
      await click("撤销");await assertCount(4);
      assert.equal(await layer(2).getAttribute("aria-pressed"),"true");
    }
    await click("添加层");await option("办公快捷键");
    assert.equal(await title.inputValue(),"办公快捷键 2");
    await title.fill("办公备用");await click("橙色");
    for(const mode of modes){
      await click(mode);assert.equal(await title.inputValue(),"办公备用");
      assert.equal(await button("橙色").getAttribute("aria-pressed"),"true");
    }
    await dialog.locator(".al-map").getByText("Ctrl+C",{exact:true}).waitFor();
    await click("添加到草稿");await assertCount(5);
    await click("添加层");await option("自定义快捷键");await click("添加到草稿");await assertCount(6);
    await click("设置");await click("配置管理");await click("导入或替换层");await verifyOptions();await option("办公快捷键");
    const target=dialog.getByRole("combobox");
    assert.equal(await target.inputValue(),"-1");
    assert(await button("替换草稿中的这一层").isDisabled());
    await target.selectOption("0");await dialog.getByText(/此层将成为开机默认层/).waitFor();await shot("full");
    await click("取消");await assertCount(6);
    await click("设置");await click("配置管理");await click("导入或替换层");await option("办公快捷键");
    await target.selectOption("5");await click("替换草稿中的这一层");await assertCount(6);
    await click("撤销");await assertCount(6);
    assert.equal(await layer(6).locator(".l-name").innerText(),"自定义快捷键");
    await page.keyboard.press("Control+z");await assertCount(5);
    await click("添加层");
    const choosing=page.waitForEvent("filechooser");
    await click("从本地文件导入单层");
    const file={device:"AI Micro",version:1,kind:"layer",platform:"windows",content:{
      agent:"",name:"导入测试",enabled:true,sessions:false,color:"#4294FF",keys:{K07:["mute"]}}};
    await (await choosing).setFiles({name:"layer.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(file))});
    await dialog.getByText(/导入「导入测试」/).waitFor();await click("添加到草稿");await assertCount(6);
    assert.equal(await layer(6).locator(".l-name").innerText(),"导入测试");
    await click("撤销");await assertCount(5);
    await layer(2).click();
    await click("层设置");
    await title.fill("工作台");await page.keyboard.press("Escape");
    await click("添加层");await verifyOptions();await click("取消");
    await click("层设置");
    await click("删除这一层");await page.frameLocator("#studio").locator("dialog[open]").waitFor({state:"hidden"});await assertCount(4);
    for(const mode of modes){
      await click("添加层");await click(mode);await verifyOptions("WorkBuddy");
      await shot(mode[0]+"-unbound");
      await option("WorkBuddy");await click("添加到草稿");await assertCount(5);
      assert.equal(await layer(5).locator(".l-name").innerText(),"WorkBuddy");
      await click("添加层");await verifyOptions();await click("取消");
      await page.keyboard.press("Control+z");await assertCount(4);
    }
    await page.keyboard.press("Control+z");await assertCount(5);
    assert.equal(await layer(2).locator(".l-name").innerText(),"工作台");
    await click("添加层");await verifyOptions();await click("取消");
    assert.deepEqual(errors,[]);
    console.log("三种新增层方案、Agent 过滤和恢复、取消、撤销、六层替换和导入通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>check(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
